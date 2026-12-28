// Historie auta, bazénu a sauny pro velká okna: dny (31) a měsíce s dělením FVE / NT / VT.
const { between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('historie spotřeby');
const KOD = between('// ---------- Historie spotřeby auta, bazénu a sauny', "app.get('/api/spotreba/historie'");
const H = 3600000, now = Date.UTC(2026, 11, 28, 12), den = t => new Date(t).toISOString().slice(0, 10);
const state = { topeni: { zaznamy: [] }, poolDays: [], saunaDays: [], months: [] };
const TAB = [{ m: '2026-10', celkova: 1000, sit: 600, sauna: 100, bazen: 50 }];
const api = new Function('state', 'pragueDateString', 'hdoNizky', 'SPOTREBA_HISTORIE', 'CENIK', 'HDO_VT_PODIL', KOD + '\n; return { historieDny, historieMesice };')(
  state, t => den(t === undefined ? now : t), t => new Date(t).getUTCHours() !== 19, TAB, { vt: 4, nt: 3 }, 0.25);

nadpis('Dny z hodinových záznamů');
const t0 = Date.UTC(2026, 11, 20, 18);
state.topeni.zaznamy.push({ t: t0, saunaW: 8000, importW: 6000, wallboxW: 0 }, { t: t0 + H, saunaW: 4000, importW: 9000, wallboxW: 6000 }, { t: t0 - 40 * 24 * H, saunaW: 9000, importW: 9000 });
let d = api.historieDny('sauna', now);
check('jen posledních 31 dní', d.map(x => x.d).join(), '2026-12-20');
check('síť napřed autu, zbytek slunce; NT podle hodiny', [d[0].grid, d[0].gridNt, d[0].pv].join(' '), '9000 6000 3000');
state.saunaDays = [{ d: '2026-12-20', wh: 6000 }, { d: '2026-12-21', wh: 4000 }];
d = api.historieDny('sauna', now);
check('celkem z měřáku, poměr z hodin', [d[0].grid, d[0].gridNt, d[0].pv].join(' '), '4500 3000 1500');
check('den bez hodin: ze sítě, tarif podle času', [d[1].grid, d[1].gridNt, d[1].pv].join(' '), '4000 3000 0');
state.poolDays = [{ d: '2026-12-10', grid: 100, pv: 900, gridNt: 80 }];
check('bazén z denní řady', JSON.stringify(api.historieDny('bazen', now)), '[{"d":"2026-12-10","grid":100,"gridNt":80,"pv":900}]');

nadpis('Měsíce');
state.months = [{ m: '2026-12', sauna: 12000, pool: 1000, poolGrid: 100 }];
const m = api.historieMesice('sauna', now);
check('tabulka i měřené měsíce', m.map(x => x.m + ' ' + x.kwh).join(), '2026-10 100,2026-12 12');
check('ruční měsíc: podíl sítě domu, označený odhad', [m[0].fveKwh, m[0].sitNtKwh, m[0].sitVtKwh, m[0].cenaKc, m[0].odhad].join(' '), '40 45 15 195 true');
check('měsíc pokrytý hodinami: poměr z nich', [m[1].fveKwh, m[1].sitNtKwh, m[1].sitVtKwh, m[1].odhad, m[1].neuplny].join(' '), '3 6 3  true');
check('bazén: změřené dělení', api.historieMesice('bazen', now).find(x => x.m === '2026-12').fveKwh, 0.9);
konec();
