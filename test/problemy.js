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
nadpis('4) Shelly: každé zařízení svůj řádek, výpadek se sám uzavře');
{
  const problemy = [], ok = [];
  const SH = between('function shellyNazev(deviceId) {', 'async function fetchShellyStatus(');
  const f = new Function('DEVICES', 'DEVICE_LABELS', 'TEMP_SENSORS', 'shellyHost', 'problem', SH + '; return shellyProblemStavu;')(
    { bojler: { deviceId: 'b1' } }, { bojler: 'Bojler' }, { miky: { deviceId: 'm1' } }, u => u, (k, i) => problemy.push([k, i.zprava]));
  f('h', 'm1', 400, '{"errors":{"device_not_found":"x"}}');
  f('h', 'b1', 401, '');
  check('různé klíče', problemy.map(p => p[0]).join(), 'shelly-stav:m1,shelly-stav:b1');
  check('čidlo jménem a co s tím', /čidlo miky.*není připojené ke cloudu/.test(problemy[0][1]), true);
  check('relé jménem', problemy[1][1], 'Bojler (b1): stav nejde přečíst (HTTP 401)');
  const CS = between('const ztlumeneVypadky', '// ---------- Udržovací ON');
  const label = 'Noční světlo koupelna s hodně dlouhým názvem (relé)';
  const h = build();
  h.addLog(label + ': neodpovídá', 'error');
  const spust = bad => new Function('SERVER_START_TS', 'OUTAGE_MS', 'outageSources', 'outageLog', 'broadcast', 'pushEnabled', 'problemOk', 'addLog', 'state', CS + '; checkSources();')(
    0, 1000, () => [{ key: 'x', label, on: true, badSince: bad }], {}, () => {}, false, h.problemOk, () => ({}), h.state);
  spust(Date.now() - 5000);
  check('dokud neodpovídá, trvá', !!h.state.problemy[0].vyreseno, false);
  spust(0);
  check('zase odpovídá (i po restartu) → vyřešeno', !!h.state.problemy[0].vyreseno, true);
  h.addLog(label + ': neodpovídá', 'error');
  new Function('SERVER_START_TS', 'OUTAGE_MS', 'outageSources', 'outageLog', 'broadcast', 'pushEnabled', 'problemOk', 'addLog', 'state', CS + '; checkSources();')(
    0, 1000, () => [{ key: 'x', label, on: false, badSince: 5 }], {}, () => {}, false, h.problemOk, () => ({}), h.state);
  check('přestal se hlídat → vyřešeno', !!h.state.problemy[0].vyreseno, true);
}
nadpis('4b) Bazén v zimě: jen log, žádná notifikace');
{
  const CS = between('const ztlumeneVypadky', '// ---------- Udržovací ON');
  const push = [], log = [];
  let zima = true;
  const T = Date.now() - 5000, z = [{ key: 'pm_a', label: 'Měřák bazén 1', on: true, rele: true, badSince: T }];
  const kolo = new Function('SERVER_START_TS', 'OUTAGE_MS', 'outageSources', 'outageLog', 'broadcast', 'pushEnabled', 'addLog', 'isWinter', 'sendPushToAll', 'state',
    CS + '; return checkSources;')(0, 1000, () => z, {}, () => {}, true, (t, u) => { log.push(u + ' ' + t); return {}; }, () => zima, (n, t) => push.push(t), {});
  kolo(); kolo();
  check('zapíše se, na telefon nic', log.join() + ' | ' + push.length, 'error Měřák bazén 1: neodpovídá | 0');
  z.push({ key: 'solax', label: 'Solax', on: true, badSince: T });
  kolo();
  check('  jiný výpadek přijde, bez bazénu', push.length + ' ' + /^Solax\./.test(push[0]), '1 true');
  zima = false; kolo(); kolo();
  check('  po zimě se trvající výpadek bazénu ohlásí jednou', push.length + ' ' + /^Měřák bazén 1\./.test(push[1]), '2 true');
}
nadpis('4c) Každý výpadek přijde jen jednou');
{
  const CS = between('const ztlumeneVypadky', '// ---------- Udržovací ON'), H = 3600000, push = [], z = { key: 'rele_x', label: 'Zahrada', on: true, rele: true, badSince: 0 };
  let T = 1e12, state = {};
  // start = nové nasazení: paměť procesu je prázdná, `state` se vrátí ze zálohy
  const start = () => { state = JSON.parse(JSON.stringify(state)); const od = T; T += H / 2;
    return new Function('SERVER_START_TS', 'OUTAGE_MS', 'outageSources', 'outageLog', 'broadcast', 'pushEnabled', 'addLog', 'isWinter', 'sendPushToAll', 'state', 'Date',
      CS + '; return checkSources;')(od, 900000, () => [z], {}, () => {}, true, () => ({}), () => false, (n, t) => push.push(t), state, { now: () => T }); };
  let kolo = start(); kolo();
  z.badSince = T; T += H; kolo(); kolo();
  check('nový výpadek se ohlásí', push.length, 1);
  kolo = start(); kolo(); kolo = start(); kolo();
  check('  po dvou nasazeních znovu ne', push.length, 1);
  z.badSince = 0; T += H; kolo(); T += H; kolo(); z.badSince = T; T += H; kolo();
  check('  krátce naskočí a zase spadne: ne', push.length, 1);
  z.badSince = 0; T += H; kolo(); T += 7 * H; kolo(); z.badSince = T; T += H; kolo();
  check('  po delším bezvadném běhu je to nový výpadek', push.length, 2);
  state = { problemy: [{ klic: 'log:Zahrada', od: T - 50 * H }] }; push.length = 0; kolo = start(); kolo();
  check('co trvalo už před touhle verzí, se neopakuje', push.length, 0);
}
nadpis('4d) Služba (Infigy, Solax…): čerstvá data = v pořádku, řádek se uzavře');
{
  const OS = between('const OUTAGE_MS = 15 * 60 * 1000;', '// Teplotní čidla se schválně nehlídají');
  const T = 1e12, state = { devices: {}, infigy: {} };
  const zdroje = new Function('state', 'DEVICES', 'DEVICE_LABELS', 'POOL_PM_IDS', 'SHELLY_AUTH_KEY', 'wallboxEnabled', 'infigyEnabled', 'panasonicEnabled', 'OWM_API_KEY', 'saunaEnabled', 'cerstve', 'Date',
    OS + '; return outageSources;')(state, {}, {}, [], '', false, true, false, '', false, () => false, class extends Date { static now() { return T; } });
  const infigy = min => { state.infigy.fetchedAt = min === null ? null : new Date(T - min * 60000).toISOString(); return zdroje().find(s => s.key === 'infigy').badSince; };
  check('data před 2 min → 0', infigy(2), 0);
  check('data před 20 min → mimo od té doby', infigy(20), T - 20 * 60000);
  check('zatím nic nedorazilo → neví se od teď', infigy(null), T);
  const mer = zima => new Function('state', 'DEVICES', 'DEVICE_LABELS', 'POOL_PM_IDS', 'SHELLY_AUTH_KEY', 'wallboxEnabled', 'infigyEnabled', 'panasonicEnabled', 'OWM_API_KEY', 'saunaEnabled', 'cerstve', 'isWinter',
    OS + '; return outageSources();')({ devices: {} }, {}, {}, ['a', 'b'], 'k', false, false, false, '', false, () => false, () => zima).filter(s => /^pm_/.test(s.key)).map(s => s.on).join();
  check('měřák bazénu 1 je na zimu vypnutý → nehlídá se, v létě ano', mer(true) + ' ' + mer(false), 'false,true true,true');
}
nadpis('5) Hlášky z karet jdou do logu');
{
  const Z = between('function problemyZeStavu(', 'scheduleEvery(() => { problemyZeStavu');
  const h = build();
  const beh = (zive, chyba) => {
    h.state.wallbox = { error: chyba }; h.state.heatpump = { error: 'Tuya: vypršela' }; h.state.sekacka = { potiz: chyba };
    new Function('state', 'problem', 'problemOk', 'wallboxEnabled', 'bmwPrihlasen', 'bmwChyba', 'autoStav', 'vysavacKdy', 'vysavacZive', 'zavlahaKdy', 'zavlahaZive',
      'autoKdy', 'autoZive', 'kameryMostKdy', 'kameryZive', Z + '; problemyZeStavu();')(h.state, h.problem, h.problemOk, true, () => true, null, null, 1, () => zive, 0, () => false, 1, () => true, 1, () => true);
  };
  beh(false, 'HTTP 500');
  check('wallbox, sekačka, mlčící most (Tuya má svůj řádek)', h.state.problemy.map(p => p.klic).join(), 'stav:wallbox,stav:sekacka,most:vysavac');
  beh(true, null);
  check('když to zase jde, vyřeší se', h.state.problemy.every(p => p.vyreseno), true);
}
nadpis('6) Aktualizovat');
{
  const A = between('function problemyAktualizuj(', "app.post('/api/problemy/aktualizovat'");
  const h = build(), T = Date.now(), H = 3600000;
  h.problem('tuya', { zprava: 'trvá' }, T);
  h.problem('shelly-povel', { zprava: 'x' }, T); h.problemOk('shelly-povel');
  h.problem('log:Bojler (relé)', { zprava: 'zase jede' }, T - 5 * H);
  h.problem('log:Bazén (relé)', { zprava: 'pořád mimo' }, T - 5 * H);
  h.problem('log:Časovač', { zprava: 'stará jednorázová' }, T - 2 * H);
  h.problem('log:Sauna', { zprava: 'čerstvá jednorázová' }, T - H / 2);
  new Function('state', 'problemyZeStavu', 'outageSources', 'problemOk', A + '; problemyAktualizuj();')(h.state, () => {},
    () => [{ on: true, label: 'Bojler (relé)', badSince: 0 }, { on: true, label: 'Bazén (relé)', badSince: T - 5 * H }], h.problemOk);
  check('zůstane jen to, co trvá nebo je čerstvé', h.state.problemy.map(p => p.klic).join(), 'tuya,log:Bazén (relé),log:Sauna');
}
konec();
