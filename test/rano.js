// Ráno podle služeb: noční přílet, teplá voda před cestou, tiché ráno s nočními světly.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('ráno podle služeb');
const MIN = 60000, H = 3600000;
const praha = (d, h, m = 0) => Date.UTC(2026, 11, d, h - 1, m);
const pragueTime = at => { const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', hour: '2-digit', minute: '2-digit', hour12: false }).format(at).split(':'); return { hour: +p[0] % 24, minute: +p[1] }; };
const pragueDateString = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(at);
const fmtPragueTime = at => { const p = pragueTime(at); return p.hour + ':' + String(p.minute).padStart(2, '0'); };

function build(udalosti, uprav = {}) {
  const povely = [], state = { calendar: { days: [{ udalosti }, { udalosti }] }, devices: { lightNocni: { online: true, isOn: false } }, parkovani: { bmw: true, odBMW: 1 }, ...(uprav.state || {}) };
  const g = { state, pragueTime, pragueDateString, fmtPragueTime, CESTA_KALENDAR: 'Flying', jeDomaPrace: n => /\bCBT\b/.test(n), autoRunning: () => uprav.auto !== false,
    awayOn: () => !!uprav.pryc, addLog: () => {}, LOZNICE_ZAVRENO_DO_H: 12,
    obehPracovniDen: at => ![0, 6].includes(new Date(at).getUTCDay()), naMinuty: s => +s.slice(0, 2) * 60 + +s.slice(3), OBEH_ROZVRH: { pracovni: [['06:15', '07:15']], vikend: [] },
    actuateRelay: async (k, on, d) => { if (uprav.selze) throw new Error('x'); povely.push(`${k}:${on ? 'on' : 'off'}`); state.devices[k].isOn = on; } };
  const k = Object.keys(g);
  const api = new Function(...k, between('// ---------- Ráno podle služeb', '// ---------- Co dům udělá') + fn('function lozniceZavrenoPlati(') + fn('function obehOknoNyni(')
    + '\nreturn { nocniPrilet, nocniPrilety, cestaObeh, ticheRanoTik, nocniRanaUc, nocniNormalne, lozniceZavrenoPlati, obehOknoNyni };')(...k.map(x => g[x]));
  return { api, state, povely };
}
const let_ = (nazev, od, do_, dal) => ({ uid: nazev, nazev, od, do: do_, puvod: 'Flying', ...dal });
const cesta = od => ({ uid: 'c', cesta: true, nazev: 'Cesta do práce', od, do: od + 90 * MIN, puvod: 'Flying' });

(async () => {
  nadpis('1) Noční přílet');
  {
    const p = u => build([u]).api;
    const a = p(let_('1235 HRG-PRG', praha(28, 20), praha(29, 1, 20)));
    check('přílet v 1:20 → ložnice ráno zavřená', a.lozniceZavrenoPlati(praha(29, 7)), true);
    check('  v poledne už ne', a.lozniceZavrenoPlati(praha(29, 12)), false);
    check('  další den už ne', a.lozniceZavrenoPlati(praha(30, 7)), false);
    check('  appka ví kdy', a.nocniPrilety().join(), praha(29, 1, 20));
    check('přílet ve 23:10 nevadí', p(let_('1235 HRG-PRG', praha(28, 18), praha(28, 23, 10))).lozniceZavrenoPlati(praha(29, 7)), false);
    check('ranní přílet v 6:30 nevadí', p(let_('1235 HRG-PRG', praha(29, 2), praha(29, 6, 30))).lozniceZavrenoPlati(praha(29, 7)), false);
    check('noční let z Prahy nevadí', p(let_('1234 PRG-HRG', praha(28, 21), praha(29, 1, 20))).lozniceZavrenoPlati(praha(29, 7)), false);
    check('cizí kalendář nevadí', p(let_('XX HRG-PRG', praha(28, 20), praha(29, 1), { puvod: 'Family' })).lozniceZavrenoPlati(praha(29, 7)), false);
    const t = build([], { state: { lozniceZavrenoRano: '2026-12-29' } }).api;
    check('tlačítko „zavřeno do rána" platí dál', t.lozniceZavrenoPlati(praha(29, 7)) + ' ' + t.lozniceZavrenoPlati(praha(30, 7)), 'true false');
  }
  nadpis('2) Teplá voda před cestou');
  {
    const a = build([cesta(praha(29, 4, 10))]).api;
    check('30 min předem jede', a.obehOknoNyni(praha(29, 3, 40)), 'před cestou do práce v 4:10');
    check('  o minutu dřív ne, po odjezdu ne', a.obehOknoNyni(praha(29, 3, 39)) + ' ' + a.obehOknoNyni(praha(29, 4, 10)), 'null null');
    check('v okně rozvrhu platí rozvrh', build([cesta(praha(29, 7))]).api.obehOknoNyni(praha(29, 6, 40)), '06:15–07:15');
  }
  nadpis('3) Tiché ráno');
  {
    const h = build([cesta(praha(29, 4, 10))]);
    await h.api.ticheRanoTik(praha(29, 3, 24)); check('46 min předem nic', h.povely.join(), '');
    await h.api.ticheRanoTik(praha(29, 3, 25)); await h.api.ticheRanoTik(praha(29, 3, 26));
    check('45 min předem rozsvítí, jednou', h.povely.join(), 'lightNocni:on');
    await h.api.ticheRanoTik(praha(29, 4, 11)); check('auto ještě stojí → svítí', h.povely.length, 1);
    h.state.parkovani = { bmw: false, odBMW: praha(29, 4, 13) };
    await h.api.ticheRanoTik(praha(29, 4, 14)); await h.api.ticheRanoTik(praha(29, 4, 15));
    check('po odjezdu i5 zhasne, jednou', h.povely.join(), 'lightNocni:on,lightNocni:off');

    const k = build([cesta(praha(29, 4, 10))]);
    await k.api.ticheRanoTik(praha(29, 3, 30)); await k.api.ticheRanoTik(praha(29, 4, 39)); const pred = k.povely.length; await k.api.ticheRanoTik(praha(29, 4, 40));
    check('bez kamery zhasne půl hodiny po odjezdu', pred + ' ' + k.povely.length, '1 2');

    const p = build([cesta(praha(29, 7, 30))]);
    await p.api.ticheRanoTik(praha(29, 6, 50)); check('po normálním rozsvícení nedělá nic', p.povely.length, 0);
    const n = build([cesta(praha(29, 6, 0))]);
    await n.api.ticheRanoTik(praha(29, 5, 20)); await n.api.ticheRanoTik(praha(29, 6, 31));
    check('odjezd až po normálním rozsvícení → nechá svítit', n.povely.join(), 'lightNocni:on');

    const s = build([cesta(praha(29, 4, 10))]); s.state.devices.lightNocni.isOn = true;
    await s.api.ticheRanoTik(praha(29, 3, 30)); await s.api.ticheRanoTik(praha(29, 4, 45));
    check('svítila už předtím → nechá být', s.povely.length, 0);
    const b = build([cesta(praha(29, 4, 10))]); b.state.devices.lightNocni.isOn = true; b.state.zkratky = { posledni: { probuzeni: { kdy: praha(29, 3, 20) } } };
    await b.api.ticheRanoTik(praha(29, 3, 30)); await b.api.ticheRanoTik(praha(29, 4, 45));
    check('rozsvítil je budík → po odjezdu zhasnou', b.povely.join(), 'lightNocni:off');
    for (const [co, u] of [['automatika vypnutá', { auto: false }], ['jsme pryč', { pryc: true }]]) {
      const x = build([cesta(praha(29, 4, 10))], u); await x.api.ticheRanoTik(praha(29, 3, 30)); check(co + ': nic', x.povely.length, 0);
    }
    const f = build([cesta(praha(29, 4, 10))], { selze: true }); await f.api.ticheRanoTik(praha(29, 3, 30));
    check('nepovedené rozsvícení se zkusí znovu', f.state.ticheRano.rozsviceno, 0);
  }
  nadpis('4) Kdy se normálně rozsvěcují');
  {
    const h = build([cesta(praha(24, 4))]);
    check('bez dat začátek ranního oběhu', h.api.nocniNormalne(praha(29, 5)), 375);
    for (const [d, hh, m] of [[21, 5, 50], [22, 5, 40], [23, 5, 45], [24, 3, 10]]) {
      h.state.devices.lightNocni.isOn = false; h.api.nocniRanaUc(praha(d, hh, m) - MIN);
      h.state.devices.lightNocni.isOn = true; h.api.nocniRanaUc(praha(d, hh, m));
    }
    check('den s brzkou cestou se nepočítá', h.state.nocniRana.length, 3);
    check('  medián pracovních dní', h.api.nocniNormalne(praha(29, 5)), 345);
    check('  víkend zvlášť', h.api.nocniNormalne(praha(27, 5)), 375);
  }
  konec();
})();
