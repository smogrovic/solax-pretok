// Ověření: log problémů — sčítání, vyřešení a návrat, čištění tajných hodnot, chyby z logu.
const { between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('log problémů');
const CODE = between('function addLog(msg, level, at, sk) {', '// Závlaha, sekačka a vysavač hlásí každou změnu stavu');

function build() {
  const state = { log: [] };
  const env = { SHELLY_AUTH_KEY: 'TAJNYKLIC123', KAMERY_KLIC: 'kamklic9' };
  const api = new Function('state', 'pruneHistory', 'broadcast', 'process',
    CODE + '\n; return { addLog, problem, problemOk, problemCisti };')(state, () => {}, () => {}, { env });
  return { state, ...api };
}

nadpis('1) Sčítání a vyřešení');
{
  const h = build();
  h.problem('tuya', { zdroj: 'Tuya', zprava: 'x', http: 200, kod: '28841002' }, 1000);
  h.problem('tuya', { zdroj: 'Tuya', zprava: 'y' }, 2000);
  const p = h.state.problemy[0];
  check('jeden řádek, počet 2', [h.state.problemy.length, p.pocet].join(), '1,2');
  check('drží poprvé a kód', [p.od, p.kdy, p.kod].join(), '1000,2000,28841002');
  h.problemOk('tuya', 3000);
  check('vyřešeno', p.vyreseno, 3000);
  h.problem('tuya', { zprava: 'zas' }, 4000);
  check('vrátí se jako nový výskyt', [p.vyreseno, p.od, p.pocet].join(), ',4000,1');
}
nadpis('2) Tajné hodnoty ven');
{
  const h = build();
  check('hodnota klíče', h.problemCisti('id=1&auth_key=TAJNYKLIC123'), 'id=1&auth_key=***');
  check('klíč i mimo parametr', h.problemCisti('x TAJNYKLIC123 kamklic9').includes('TAJNY'), false);
  check('e-mail', h.problemCisti('uzivatel nekdo@example.com'), 'uzivatel ***@***');
  check('token v JSON', h.problemCisti({ access_token: 'abcdef', msg: 'ok' }).includes('abcdef'), false);
  check('VIN', h.problemCisti('auto WBA12345678901234 nic').includes('WBA123'), false);
}
nadpis('3) Chyby z logu');
{
  const h = build();
  h.addLog('Klima: přihlášení selhalo', 'error');
  h.addLog('Bazén: zapnuto');
  check('jen chybové', h.state.problemy.map(p => p.zdroj + '|' + p.zprava).join(), 'Klima|přihlášení selhalo');
}
konec();
