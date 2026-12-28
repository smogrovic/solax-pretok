// Co dům udělá (/api/plan) a Proč to běží (důvod přepnutí relé).
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('plán a důvody');
const MIN = 60000, H = 3600000;
const T0 = Date.UTC(2026, 11, 28, 9);           // po 28. 12. 2026 10:00 v Praze
const praha = (d, h, m = 0) => Date.UTC(2026, 11, d, h - 1, m);

function plan(uprav = {}) {
  const state = { calendar: { fetchedAt: new Date(T0).toISOString(), kalendare: [{ nazev: 'Miky' }, { nazev: 'Elenka' }],
    days: [{ d: '2026-12-29', udalosti: [{ kalendar: 'Miky', nazev: 'Škola' }, { cesta: true, od: praha(29, 5), nazev: 'Cesta do práce' }] }] },
    aquareaProgram: { zapnuto: true, topeni: [{ od: '00:00', posun: 0 }, { od: '11:00', posun: 1 }, { od: '17:00', posun: 1 }],
      voda: [{ od: '00:00', teplota: 43 }, { od: '06:00', teplota: null }, { od: '11:00', teplota: 45, slunce: '14:00' }] }, ...(uprav.state || {}) };
  const zap = 16 * 60 + 5;
  const kroky = [{ cil: 'Kuchyň', akce: 'down', hodnota: 100 }, { cil: 'Miky', akce: 'down', hodnota: 100 }, { cil: 'Obývák Dveře', akce: 'poloha', hodnota: 15 }];
  const VSE = Array(7).fill(true);
  const g = {
    state, POPELNICE_OKNO: { push: 450 }, POPELNICE_NAZVY: { popelnice: 'popelnici' }, popelniceNevyndane: () => (uprav.popelnice ? ['popelnice'] : []),
    pragueDateString: at => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(at),
    zonaNaMs: (y, m, d, h, mi) => Date.UTC(y, m - 1, d, h - 1, mi), autoRunning: () => uprav.auto !== false, awayActive: () => !!uprav.pryc,
    rozvrhDenIndex: at => (new Date(at).getUTCDay() + 6) % 7, prazdninyDuvod: () => null, rozvrhMinuta: p => (p.kdy.typ === 'zapad' ? zap : 400),
    blindRules: [{ zapnuto: true, dny: VSE, kdy: { typ: 'zapad' }, kroky }, { zapnuto: false, dny: VSE, kdy: { typ: 'cas' }, kroky },
      { zapnuto: true, dny: VSE, kdy: { typ: 'cas' }, kroky: [{ cil: 'Miky', akce: 'tilt', hodnota: 50, jenSkola: true }, { cil: 'Elenka', akce: 'tilt', hodnota: 50, jenSkola: true }] }],
    lozniceZavrenoPlati: () => false, lozniceOtevira: () => false, diteZCile: c => ({ Miky: 'mik', Elenka: 'elenk' })[c] || null, diteMaSkolu: d => d === 'mik',
    OBEH_ROZVRH: { pracovni: [['06:15', '07:15']], vikend: [] }, obehPracovniDen: () => true, naMinuty: s => +s.slice(0, 2) * 60 + +s.slice(3),
    aquareaPrvni: () => ({}), aquareaZona: () => ({ on: true }), isWinter: () => true, POOL_GUARANTEE_FROM_HOUR: 13,
    tvPrahaMinuta: at => ({ den: new Date(at).getUTCDay() || 7 }), tvRozvrhData: () => ({ miky: [{ zap: true, dny: [1, 2], cas: '07:30', akce: 'on' }, { zap: true, dny: [1, 2], cas: '20:00', akce: 'off' }], elenka: [{ zap: true, dny: [2], cas: '08:00', akce: 'on' }] }),
    TV_DETI: [{ klic: 'miky', jmeno: 'Miky', rele: 'tvMiky' }, { klic: 'elenka', jmeno: 'Elenka', rele: 'tvElenka' }], DEVICES: { tvMiky: {} },
    relayTimers: [{ name: 'Bojler', time: '22:00', action: 'off' }, { name: 'Bazén', time: '08:00', action: 'on' }], airconTimers: [], blindTimers: [],
    timerNextRun: (c, od) => { const t = praha(28, +c.slice(0, 2)); return t > od ? t : t + 24 * H; },
    saunaTimers: [{ teplota: 80, zapneV: praha(28, 17, 20), jdu: praha(28, 19) }], wallboxEnabled: true,
    evPayload: () => ({ auto: 'BMW i5', vyhled: [{ od: praha(28, 23), do: praha(29, 2), mode: 'fast' }] }), HDO_NT: [[0, 8]]
  };
  const k = Object.keys(g);
  return new Function(...k, between('const PLAN_KROK', "if (typeof app !== 'undefined') app.get('/api/plan'") + '\nreturn domPlan;')(...k.map(x => g[x]));
}
const cas = t => new Intl.DateTimeFormat('cs-CZ', { timeZone: 'Europe/Prague', hour: 'numeric', minute: '2-digit' }).format(t);
const vypis = o => o.polozky.map(p => `${cas(p.t)} ${p.nazev}`).join(', ');

nadpis('1) Plán');
{
  const d = plan()(false, T0), z = plan({ popelnice: true })(true, T0);
  check('dnes v pořadí, časovač 8:00 je až zítra', vypis(d), '6:15 Oběhové čerpadlo, 6:40 Žaluzie, 7:30 Televize Miky, 11:00 Topení, 11:00 Teplá voda, 16:05 Žaluzie, 17:20 Sauna, 19:00 Sauna, 20:00 Televize Miky, 22:00 Bojler, 23:00 BMW i5'.replace('6:15', '0:00 Topení, 0:00 Teplá voda, 6:00 Teplá voda, 6:15'));
  check('nabíjení přes půlnoc se rozdělí', z.polozky.filter(p => p.druh === 'auto').map(p => cas(p.t) + '–' + cas(p.do)).join(), '0:00–2:00');
  check('zítra cesta, popelnice a časovač', ['Cesta do práce', 'Popelnice', 'Bazén'].every(n => z.polozky.some(p => p.nazev === n)), true);
  check('  televize bez Shelly chybí', z.polozky.some(p => p.nazev === 'Televize Elenka'), false);
  check('stejné kroky žaluzií dohromady', d.polozky.find(p => cas(p.t) === '16:05').text, 'Kuchyň, Miky zatáhnout; Obývák Dveře sjet do 15 %');
  check('  dítě bez školy se vynechá', z.polozky.find(p => cas(p.t) === '6:40').text, 'Miky naklopit na 50 %');
  check('voda ze slunce je odhad', JSON.stringify((x => [x.text, x.cca])(d.polozky.find(p => cas(p.t) === '11:00' && p.druh === 'voda'))), JSON.stringify(['na 45 °C ze slunce, nejpozději v 14:00', true]));
  check('stejný posun topení se neopakuje', d.polozky.some(p => p.druh === 'topeni' && cas(p.t) === '17:00'), false);
  const p = plan({ pryc: true })(false, T0);
  check('jsme pryč: nic samo, televize se jen vypne', vypis(p), '17:20 Sauna, 19:00 Sauna, 20:00 Televize Miky, 22:00 Bojler, 23:00 BMW i5');
  check('automatika vypnutá: jen časovače, sauna a auto', vypis(plan({ auto: false })(false, T0)), '17:20 Sauna, 19:00 Sauna, 22:00 Bojler, 23:00 BMW i5');
}

nadpis('2) Proč to běží');
{
  const state = { devices: { pool: { online: true, isOn: true } } }, lastCmd = {};
  const a = new Function('state', 'lastCmd', fn('function noteDuvod(') + fn('function duvodZPollu(') + '\nreturn { noteDuvod, duvodZPollu };')(state, lastCmd);
  const p = () => state.duvody.pool;
  a.duvodZPollu('pool', T0);
  check('první čtení: nevíme od kdy', p().druh + ' ' + p().od, 'nevim null');
  a.noteDuvod('pool', true, 'přetok 2,4 kW', 'auto', T0); a.noteDuvod('pool', false, 'západ slunce', 'auto', T0 + H);
  a.noteDuvod('pool', false, 'západ slunce', 'auto', T0 + 2 * H);
  check('opakovaný povel čas neposune', p().duvod + ' ' + (p().od - T0) / H, 'západ slunce 1');
  lastCmd.pool = { turn: 'off', at: T0 + 2 * H };
  a.duvodZPollu('pool', T0 + 2 * H + MIN);
  check('minutu po povelu se cloudu nevěří', p().druh, 'auto');
  a.duvodZPollu('pool', T0 + 3 * H);
  check('později jiný stav = přepnuto mimo appku', p().druh + ' ' + p().on, 'mimo true');
  a.duvodZPollu('pool', T0 + 4 * H);
  check('  a čas drží', (p().od - T0) / H, 3);
  state.devices.pool = { online: false, isOn: false };
  a.duvodZPollu('pool', T0 + 5 * H);
  check('offline relé se nesoudí', p().on, true);
}
konec();
