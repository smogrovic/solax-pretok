// Data k analýze (Log/Nastavení): jeden balíček — návod pro AI, topení, sauna, měsíce,
// denní řady (i pračka + sušička) a hodinové záznamy; endpoint jen se zámkem.
const { fn, between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('data k analýze');

const CODE = between('// ---------- Data k analýze (Log/Nastavení)', "app.post('/api/sauna/nahrev/restore'");

function build(odemceno = true) {
  const routy = {};
  const state = {
    saunaNahrev: { zaznamy: [{ start: 1, prahy: { cil: { min: 40 } } }] }, aquareaProgram: { zapnuto: true },
    siteDny: [{ d: '2026-12-12', imp: 5 }], pvDays: [{ d: '2026-12-12', actual: 2 }], wbDays: [], poolDays: [],
    usageDays: [], saunaDays: [{ d: '2026-12-12', wh: 9000 }], prackyDny: [{ d: '2026-12-13', pracka: 900, susicka: 0 }],
    pracky: { pracka: { powerW: 1800, fetchedAt: 'x' } }
  };
  const api = new Function('state', 'app', 'requireAuth', 'spotrebaPayload', 'topeniNavod', 'topeniModel', 'topeniAnalyza',
    'topeniZmeny', 'topeniVodaDny', 'topeniTcDny', 'saunaOdhad', 'saunaAnalyza', 'topeniExportZaznamy', 'PRACKY', 'cerstve', 'nabijeniPayload', 'NAB_MAX', 'dumDny', 'pragueTime', 'pragueDateString',
    CODE + '\n; return { analyzaPayload, analyzaNavod, prackyPayload };')(
    state, { get: (c, f) => { routy[c] = f; } }, (req, res) => { if (!odemceno) res.status(401).json({}); return odemceno; },
    () => ({ mesice: [{ m: '2026-11', pracky: 36 }], cenik: { vt: 4 } }), () => ['topení návod'], () => ({ zakladW: 500 }),
    () => ({ kwhNaK: 2.5 }), () => [{ d: '2026-12-01', co: 'x' }], () => [{ d: '2026-12-12' }], () => [{ d: '2026-12-12', topeniKwh: 20 }],
    () => ({ model: { tau: 118 } }), () => ({ prumer: { pocet: 3 } }), () => [{ t: 0, dumW: 2000, prackyW: 0 }],
    { pracka: {}, susicka: {} }, at => at === 'x', n => ({ cenik: { nt: 3 }, nabijeni: [{ kwh: n }] }), 600, () => [{ d: '2026-12-12', zbytekKwh: 21 }],
    t => ({ hour: new Date(t + 3600000).getUTCHours(), minute: new Date(t).getUTCMinutes() }), t => new Date(t + 3600000).toISOString().slice(0, 10));
  return { api, routy, state };
}

nadpis('Balíček');
{
  const { api, state } = build();
  const p = api.analyzaPayload(Date.UTC(2026, 11, 13, 10));
  check('oddíly', Object.keys(p).join(','), 'navod,vytvoreno,topeni,sauna,spotreba,dny,nabijeni,bazen,auta,dum,zaznamy');
  check('nabíjení auta: všechna (NAB_MAX) s ceníkem a popsaná v návodu', [p.nabijeni.nabijeni[0].kwh, p.nabijeni.cenik.nt, /NABÍJENÍ AUTA/.test(p.navod.join(' '))].join(' '), '600 3 true');
  check('  návod jde první a zmíní hlavní analýzy', /topení domu/.test(p.navod[0]) && /náběh a spotřeba sauny/.test(p.navod[0]), true);
  check('  návod popíše nová pole', ['prackyW', 'b1W', 'wallboxW', 'bojler2C', 'baterieSoc'].every(k => p.navod.join(' ').includes(k)), true);
  check('topení: návod, model, rozbor, změny, program, voda, TČ', Object.keys(p.topeni).join(','), 'navod,model,analyza,zmenyNastaveni,program,vodaDny,tcDny');
  check('sauna: měření, model a rozbor', [p.sauna.zaznamy.length, p.sauna.model.tau, p.sauna.analyza.prumer.pocet].join(' '), '1 118 3');
  check('  měření jsou kopie (balíček nemění stav)', p.sauna.zaznamy[0] !== state.saunaNahrev.zaznamy[0], true);
  check('měsíce se sloupcem pračky', p.spotreba.mesice[0].pracky, 36);
  check('denní řady vč. pračky a sauny', Object.keys(p.dny).join(',') + ' ' + p.dny.pracky[0].pracka, 'site,fve,auto,bazen,dum,sauna,pracky,vwZasuvka,klima 900');
  check('žrouti v domě: dny a návod', p.dum.dny[0].zbytekKwh + ' ' + Array.isArray(p.dum.po5min) + ' ' + /ŽROUTI V DOMĚ/.test(p.navod.join(' ')), '21 true true');
  check('hodinové záznamy', p.zaznamy[0].dumW, 2000);
}

nadpis('Endpoint a appka');
{
  const { routy } = build(false);
  let kod = 200;
  const res = { status: c => { kod = c; return res; }, json: () => res };
  routy['/api/analyza']({}, res);
  check('zamčené → 401', kod, 401);
  const o = build();
  let telo;
  const res2 = { json: x => { telo = x; } };
  o.routy['/api/analyza']({ query: {} }, res2);
  check('dá úplná data', telo.zaznamy[0].dumW, 2000);
  const { api } = build();
  check('do appky jen 14 dní a příkon teď (čerstvý)', JSON.stringify(api.prackyPayload()),
    '{"dny":[{"d":"2026-12-13","pracka":900,"susicka":0}],"ted":{"pracka":1800,"susicka":null},"bezi":{"pracka":null,"susicka":null}}');
}

konec();
