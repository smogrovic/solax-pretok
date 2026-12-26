// Nabíjení auta pro jinou appku: VT/NT ze sítě po dnech a GET /api/auto/nabijeni s klíčem.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('nabíjení auta');

const CODE_DNY = between('// ---------- Odkud co bralo', '// ---------- Sauna ----------');
const CODE_API = between('// ---------- Nabíjení auta pro jinou appku', '// ---------- Nabíjení auta pro Moje finance');
const CENIK_SRC = between('const CENIK = {', 'function spotrebaPredMesic(');

function dny(nt) {
  const state = { wbDays: [], poolDays: [], usageDays: [] };
  let dnes = '2026-11-09';
  const api = new Function('state', 'pragueDateString', 'pruneHistory', 'hdoNizky', 'pragueTime',
    CODE_DNY + '\n; return { recordWbDay, recordGridSplit, recordNabijeni };')(state, () => dnes, () => {}, () => nt.v,
    at => ({ hour: new Date(at).getUTCHours(), minute: new Date(at).getUTCMinutes() }));
  return { api, state, den: d => { dnes = d; } };
}

nadpis('1) Ze sítě podle tarifu');
{
  const nt = { v: true };
  const h = dny(nt);
  h.api.recordWbDay(10000, 4000, 1);          // 10 kW, ze sítě 4 kW, nízký tarif
  nt.v = false;
  h.api.recordWbDay(10000, 2000, 0.5);        // vysoký tarif: ze sítě 1 kWh
  const r = h.state.wbDays[0];
  check('síť celkem a v NT', [r.grid, r.gridNt, r.pv].join(' '), '5000 4000 10000');
  // Den, který odebíral ještě bez měření tarifu, zůstane bez gridNt
  const s = dny({ v: null });
  s.api.recordWbDay(5000, 5000, 1);
  s.state.wbDays[0].gridNt = undefined; delete s.state.wbDays[0].gridNt;
  const t = dny({ v: true });
  t.state.wbDays.push({ d: '2026-11-09', grid: 3000, pv: 0 });
  t.api.recordWbDay(5000, 5000, 1);
  check('rozběhnutý den bez měření tarifu zůstane odhadem', 'gridNt' in t.state.wbDays[0], false);
}

nadpis('1c) Tarif i pro dům a bazén');
{
  const h = dny({ v: true });
  h.api.recordGridSplit({ wbW: 2000, poolW: 1000, loadW: 3000, importW: 4000, dtH: 1 });
  check('v NT se počítá i domu a bazénu', [h.state.poolDays[0].gridNt, h.state.usageDays[0].gridNt].join(' '), '1000 1000');
  // Starý den: 24 h po 1 kW ze sítě, NT 0–20 h; auto vzalo 6 kWh v NT → zbytek 18 kWh, z toho 14 v NT
  const st = h.state, D = Date.UTC(2026, 11, 20);
  st.topeni = { zaznamy: Array.from({ length: 24 }, (_, i) => ({ t: D + i * 3600000, importW: 1000 })) };
  st.wbDays = [{ d: '2026-12-20', grid: 6000, gridNt: 6000, pv: 0 }];
  st.usageDays = [{ d: '2026-12-20', grid: 18000, pv: 500 }, { d: '2026-12-19', grid: 5000, pv: 0 }]; st.poolDays = [];
  const n = new Function('state', 'pragueDateString', 'hdoNizky', fn('function gridNtDopln()') + '\nreturn gridNtDopln();')(st, t => new Date(t).toISOString().slice(0, 10), t => new Date(t).getUTCHours() < 20);
  check('starší den se dopočítá, bez hodin ne', [n, st.usageDays[0].gridNt, 'gridNt' in st.usageDays[1]].join(' '), '1 14000 false');
}

nadpis('1a) Zásuvka VW: do součtu aut, ne do nabíjení wallboxu');
{
  const h = dny({ v: true });
  h.state.wbNabijeni = [];
  // wallbox 2 kW + zásuvka VW 3 kW, dům bez auta 1 kW, ze sítě 6 kW
  const p = h.api.recordGridSplit({ wbW: 5000, nabW: 2000, poolW: 0, loadW: 1000, importW: 6000, dtH: 1 });
  check('auta celkem 5 kWh, ze sítě 5 kWh', [h.state.wbDays[0].grid, p.auto].join(' '), '5000 5000');
  check('  nabíjení wallboxu jen 2 kWh', h.state.wbNabijeni[0].nt + h.state.wbNabijeni[0].pv + h.state.wbNabijeni[0].vt, 2000);
  check('  dům dostane jen zbytek ze sítě', p.dum, 1000);
}

nadpis('1b) Jednotlivá nabíjení (kdy, FVE / NT / VT po hodinách)');
{
  const h = dny({ v: true });
  const T = Date.UTC(2026, 11, 10, 18, 0), M = 60000;
  const st = h.state;
  st.wbNabijeni = [];
  h.api.recordNabijeni(7000, 7000, 0.5, false, T);               // 18:00 VT, celé ze sítě 3,5 kWh
  h.api.recordNabijeni(7000, 3000, 0.5, true, T + 30 * M);       // 18:30 NT: 1,5 kWh síť, 2 kWh FVE
  h.api.recordNabijeni(100, 100, 0.1, true, T + 36 * M);         // pod prahem → nic
  h.api.recordNabijeni(7000, 7000, 0.25, true, T + 45 * M);      // 18:45 pořád totéž nabíjení
  check('jedno nabíjení přes mezeru do 20 min', st.wbNabijeni.length, 1);
  const n = st.wbNabijeni[0];
  check('  od/do', [n.od, n.do].join(' '), [T - 30 * M, T + 45 * M].join(' '));
  check('  Wh FVE / NT / VT', [n.pv, n.nt, n.vt].join(' '), '2000 3250 3500');
  check('  po hodinách', JSON.stringify(n.hod), '{"18":[2000,3250,3500]}');
  h.api.recordNabijeni(7000, 0, 0.25, true, T + 90 * M);          // od 19:15, po 30 min ticha nové, z FVE
  check('po delší pauze nové nabíjení', [st.wbNabijeni.length, st.wbNabijeni[1].pv, st.wbNabijeni[1].nt].join(' '), '2 1750 0');
  h.api.recordNabijeni(4000, 4000, 0.25, null, T + 105 * M);      // tarif neznámý → počítá se jako VT
  check('neznámý tarif = VT', st.wbNabijeni[1].vt, 1000);
  // Podrobnosti k analýze: minuty, režim wallboxu, teplota, křivka
  st.wallbox = { mode: 'fast' };
  st.weather = null;
  const n1 = st.wbNabijeni[0];
  check('minuty nabíjení (bez pauz)', Math.round(n1.min), 75);
  check('  křivka po 5 min', n1.krivka.length >= 2 && n1.krivka[0][1], 7000);
  h.api.recordNabijeni(4000, 4000, 0.25, true, T + 120 * M);
  // GREEN: 4 kW do auta, 1 kW ze sítě, domácí baterie dává 1,5 kW → slunce 1,5
  st.wallbox = { mode: 'green' };
  st.solax = { batPowerKw: -1.5, feedinKw: -1, fetchedAt: 1 };
  globalThis.cerstve = () => true;
  h.api.recordNabijeni(4000, 1000, 0.5, true, T + 150 * M);
  delete globalThis.cerstve;
  check('  GREEN: slunce / domácí baterie / síť, h, min W, přebytek', JSON.stringify(st.wbNabijeni[st.wbNabijeni.length - 1].zdroj.green), '[750,750,500,0.5,4000,750]');
  check('  režim wallboxu v minutách', Math.round(st.wbNabijeni[1].rez.fast), 15);
  // Na wallboxu VW (i5 není doma): zvlášť nabíjení, bez baterie i5
  let kdo = 'vw';
  globalThis.wbKdo = () => kdo;
  st.wbNaCem = { auto: 'vw', od: T + 155 * M };
  h.api.recordNabijeni(3500, 3500, 0.1, true, T + 160 * M);
  const v = st.wbNabijeni[st.wbNabijeni.length - 1];
  check('VW na wallboxu = nové nabíjení, patří VW', [st.wbNabijeni.length, v.auto, 'socOd' in v].join(' '), '3 vw false');
  kdo = 'i5';
  h.api.recordNabijeni(11000, 11000, 0.1, true, T + 166 * M);
  check('  upřesnění při stejném připojení záznam neroztrhne', st.wbNabijeni.length + ' ' + v.auto, '3 i5');
  st.wbNaCem = { auto: 'i5', od: T + 168 * M, nove: true };
  h.api.recordNabijeni(3500, 3500, 0.1, true, T + 172 * M);
  check('  nové zapojení = nové nabíjení, i když se auto ještě neví', st.wbNabijeni.length, 4);
  delete globalThis.wbKdo;
}

const HOD = 3600000;
function build(o = {}) {
  const routy = {};
  const state = { wbDays: o.dny || [], months: o.mesice || [] };
  const api = new Function('state', 'app', 'process', 'pragueDateString', 'safeEqual', 'pragueTime', 'SPOTREBA_HISTORIE',
    CENIK_SRC + '\n' + CODE_API + '\n; return { autoNabijeniDny, autoNabijeniMesice, CENIK, HDO_VT_PODIL };')(
    state, { get: (c, f) => { routy[c] = f; } }, { env: { AUTO_KLIC: o.klic === undefined ? 'tajny-klic' : o.klic } },
    at => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(at === undefined ? new Date() : new Date(at)),
    (a, b) => a === b, () => ({ hour: 0, minute: 0 }), o.tabulka || []);
  const volej = (query, klic) => {
    let out, kod = 200;
    const res = { setHeader() {}, json: v => { out = v; return res; }, status: c => { kod = c; return res; } };
    routy['/api/auto/nabijeni']({ query: query || {}, get: h => (h === 'X-Klic' ? klic : undefined) }, res);
    return { kod, out };
  };
  return { api, volej, state };
}

nadpis('2) Cena po dnech');
{
  const { api } = build({ dny: [
    { d: '2026-10-01', grid: 10000, pv: 20000, gridNt: 8000 },
    { d: '2026-10-02', grid: 6000, pv: 0 },
    { d: '2026-10-03', grid: 0, pv: 0 },
    { d: '2026-09-30', grid: 0, pv: 5000, gridNt: 0 }] });
  const d = api.autoNabijeniDny('2026-09-01', '2026-10-31', Date.UTC(2026, 10, 9));
  check('jen dny s nabíjením, seřazené', d.map(x => x.d).join(), '2026-09-30,2026-10-01,2026-10-02');
  const r = d[1];
  check('kWh z FVE a ze sítě, VT/NT', [r.kwh, r.fveKwh, r.sitKwh, r.sitVtKwh, r.sitNtKwh].join(' '), '30 20 10 2 8');
  check('  cena = VT × 4,33 + NT × 3,42, FVE zdarma', r.cenaKc, Math.round((2 * api.CENIK.vt + 8 * api.CENIK.nt) * 100) / 100);
  check('  změřený tarif bez příznaku odhadu', 'odhadTarifu' in r, false);
  const o = d[2];
  check('starší den: tarif podle podílu času a příznak', [o.sitVtKwh, o.odhadTarifu].join(' '), [Math.round(6000 * api.HDO_VT_PODIL / 10) / 100, true].join(' '));
  check('jen z FVE = 0 Kč', d[0].cenaKc, 0);
}

nadpis('2b) Po měsících od ledna 2025');
{
  const { api } = build({
    tabulka: [
      { m: '2025-02', celkova: 1000, sit: 400, auto: 100 },        // jen tabulka → odhad dělení
      { m: '2025-03', celkova: 0, sit: 0, auto: 50 },              // bez spotřeby domu nejde → vynechat
      { m: '2026-10', celkova: 1400, sit: 800, auto: 300 }         // změřeno appkou jen zčásti
    ],
    mesice: [
      { m: '2026-10', wb: 100000, wbGrid: 60000, wbPv: 40000 },    // 100 kWh < 90 % z 300
      { m: '2026-11', wb: 200000, wbGrid: 50000, wbPv: 150000 },   // změřeno celé
      { m: '2026-12', wb: 10000 }                                  // bez rozpadu → neznámo, vynechat
    ],
    dny: [{ d: '2026-11-03', grid: 50000, pv: 0, gridNt: 40000 }]
  });
  const m = api.autoNabijeniMesice(Date.UTC(2026, 11, 15));
  check('měsíce: tabulka i změřené, bez neznámých', m.map(x => x.m).join(), '2025-02,2026-10,2026-11');
  check('starý měsíc z tabulky: síť podle podílu sítě v domě, odhad', [m[0].kwh, m[0].sitKwh, m[0].fveKwh, m[0].odhadDeleni, m[0].odhadTarifu].join(' '), '100 40 60 true true');
  check('  cena z odhadu VT/NT podle času', m[0].cenaKc, Math.round((40 * api.HDO_VT_PODIL * api.CENIK.vt + 40 * (1 - api.HDO_VT_PODIL) * api.CENIK.nt) * 100) / 100);
  check('zčásti změřený měsíc: celkem z tabulky, poměr ze změřené části', [m[1].kwh, m[1].sitKwh, m[1].odhadDeleni].join(' '), '300 180 true');
  check('změřený měsíc s tarifem ze dnů: přesné VT/NT, bez odhadu', [m[2].kwh, m[2].fveKwh, m[2].sitKwh, m[2].sitNtKwh, m[2].sitVtKwh, 'odhadDeleni' in m[2], 'odhadTarifu' in m[2]].join(' '), '200 150 50 40 10 false false');
  check('  cena = 10 × VT + 40 × NT', m[2].cenaKc, Math.round((10 * api.CENIK.vt + 40 * api.CENIK.nt) * 100) / 100);
}

nadpis('3) Adresa s klíčem');
{
  const dnes = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date());
  const h = build({ dny: [{ d: '2026-10-05', grid: 1000, pv: 1000, gridNt: 1000 }, { d: dnes, grid: 0, pv: 2000, gridNt: 0 }] });
  check('bez klíče 401', h.volej({}, undefined).kod, 401);
  check('špatný klíč 401', h.volej({}, 'jiny').kod, 401);
  const r = h.volej({ od: '2026-10-01', do: dnes }, 'tajny-klic');
  check('správný klíč: dny i ceník', [r.kod, r.out.dny.length, r.out.mena, r.out.cenik.fveKcKwh].join(' '), '200 2 CZK 0');
  check('  i měsíční přehled', Array.isArray(r.out.mesice), true);
  check('  dnešek označený jako neúplný', r.out.dny[1].neuplny, true);
  check('  výchozí: posledních 31 dní', h.volej({}, 'tajny-klic').out.od < dnes, true);
  check('od po do → 400', h.volej({ od: '2026-10-05', do: '2026-10-01' }, 'tajny-klic').kod, 400);
  check('víc než 400 dní → 400', h.volej({ od: '2024-01-01', do: '2026-10-01' }, 'tajny-klic').kod, 400);
  check('nesmyslné datum se ignoruje', h.volej({ od: 'x' }, 'tajny-klic').kod, 200);
  check('bez AUTO_KLIC na serveru adresa nefunguje (503)', build({ klic: '' }).volej({}, '').kod, 503);
}
konec();
