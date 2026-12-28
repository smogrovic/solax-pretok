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
state.topeni.zaznamy.push({ t: t0, saunaW: 8000, importW: 6000, wallboxW: 0 }, { t: t0 + H, saunaW: 4000, importW: 9000, wallboxW: 6000 }, { t: t0 - 40 * 24 * H, saunaW: 9000, importW: 9000 }, { t: t0 - 12 * 24 * H, saunaW: 9000 });
let d = api.historieDny('sauna', now);
check('jen posledních 31 dní a jen kde se síť měří (od 14. 12. 2026)', d.map(x => x.d).join(), '2026-12-20');
check('síť napřed autu, zbytek slunce; NT podle hodiny', [d[0].grid, d[0].gridNt, d[0].pv].join(' '), '9000 6000 3000');
state.saunaDays = [{ d: '2026-12-20', wh: 6000 }, { d: '2026-12-21', wh: 4000 }];
d = api.historieDny('sauna', now);
check('celkem z měřáku, poměr z hodin', [d[0].grid, d[0].gridNt, d[0].pv].join(' '), '4500 3000 1500');
check('den bez hodin: ze sítě, tarif podle času', [d[1].grid, d[1].gridNt, d[1].pv].join(' '), '4000 3000 0');
state.poolDays = [{ d: '2026-12-09', grid: 5, pv: 95 }, { d: '2026-12-16', grid: 100, pv: 900, gridNt: 80 }];
check('bazén z denní řady', JSON.stringify(api.historieDny('bazen', now)), '[{"d":"2026-12-16","grid":100,"gridNt":80,"pv":900}]');

nadpis('Měsíce');
state.months = [{ m: '2026-12', sauna: 12000, pool: 1000, poolGrid: 100 }];
const m = api.historieMesice('sauna', now);
check('tabulka i měřené měsíce', m.map(x => x.m + ' ' + x.kwh).join(), '2026-10 100,2026-12 12');
check('ruční měsíc: podíl sítě domu, označený odhad', [m[0].fveKwh, m[0].sitNtKwh, m[0].sitVtKwh, m[0].cenaKc, m[0].odhad].join(' '), '40 45 15 195 true');
check('měsíc pokrytý hodinami: poměr z nich', [m[1].fveKwh, m[1].sitNtKwh, m[1].sitVtKwh, m[1].odhad, m[1].neuplny].join(' '), '3 6 3  true');
check('bazén: změřené dělení', api.historieMesice('bazen', now).find(x => x.m === '2026-12').fveKwh, 0.9);
nadpis('Celý dům ve čtyřech částech');
{
  const st = { topeni: { zaznamy: [] }, wbDays: [], poolDays: [], usageDays: [], saunaDays: [], months: [], klimaSpotreba: {} };
  const D = '2026-12-20', z0 = Date.UTC(2026, 11, 20, 0);
  // 24 hodin: dům 2 kW, z toho topení 1 kW; síť 1 kW v noci (12 h), ve dne ze slunce; auto 5 kW v 0–2 h ze sítě
  for (let i = 0; i < 24; i++) st.topeni.zaznamy.push({ t: z0 + i * H, dumW: 2000, topeniW: 1000, wallboxW: i < 2 ? 5000 : 0, bazenW: 0, importW: i < 2 ? 6000 : i < 12 ? 1000 : 0 });
  let tcDny = [{ d: D, topeniKwh: 20 }], klima = [{ d: D, kwh: 4 }];
  const mk = () => new Function('state', 'pragueDateString', 'hdoNizky', 'SPOTREBA_HISTORIE', 'CENIK', 'HDO_VT_PODIL', 'topeniZaklad', 'topeniHodinaW', 'topeniTcDny', 'klimaDny', KOD + '\n; return historieDum;')(
    st, t => den(t === undefined ? now : t), t => new Date(t).getUTCHours() !== 5, [], { vt: 4, nt: 3 }, 0.25, () => ({ w: 400 }), z => z.topeniW, () => tcDny, () => klima)(now);
  let x = mk()[0];
  const suma = o => ['auta', 'bs', 'tk', 'dum'].reduce((a, k) => a + o[k][0] + o[k][2], 0);
  check('auta ze sítě', x.auta.join(), '10000,10000,0');
  check('součet částí = celý den', suma(x), 58000);
  check('topení + klima = 24 kWh z cloudu, dělení podle hodin topení', x.tk[0] + x.tk[2] + ' ' + x.tk[0], '24000 6000');
  check('dům je zbytek', x.dum[0] + x.dum[2], 24000);
  check('NT nikdy víc než síť', ['auta', 'bs', 'tk', 'dum'].every(k => x[k][1] <= x[k][0] && x[k].every(v => v >= 0)), true);
  tcDny = [{ d: D, topeniKwh: 90 }]; x = mk()[0];
  check('topení nikdy víc než celý dům', x.tk[0] + x.tk[2] + ' ' + (x.dum[0] + x.dum[2]) + ' ' + suma(x), '48000 0 58000');
  tcDny = []; klima = []; x = mk()[0];
  check('bez cloudu odhad topení z hodin', x.tk[0] + x.tk[2], 24000);
  st.saunaDays = [{ d: D, wh: 8000 }]; st.poolDays = [{ d: D, grid: 500, gridNt: 400, pv: 1500 }]; x = mk()[0];
  check('bazén + sauna; sauna ubere z domu', x.bs[0] + x.bs[2] + ' ' + (x.dum[0] + x.dum[2]), '10000 16000');
  st.topeni.zaznamy.splice(12, 4); st.saunaDays = []; x = mk()[0];
  check('chybějící hodiny průměrem', x.dum[0] + x.dum[2] + x.tk[0] + x.tk[2], 48000);
}
{
  // Hodiny bez změřeného odběru (před 13. 12. 2026) se nesmí tvářit jako slunce
  const st = { topeni: { zaznamy: [] }, wbDays: [{ d: '2026-12-08', grid: 9000, pv: 0 }], poolDays: [], usageDays: [], saunaDays: [], months: [{ m: '2026-12', sauna: 90000 }] };
  for (let i = 0; i < 24; i++) st.topeni.zaznamy.push({ t: Date.UTC(2026, 11, 8, i), dumW: 2000, saunaW: 1000 });
  const h = new Function('state', 'pragueDateString', 'hdoNizky', 'SPOTREBA_HISTORIE', 'CENIK', 'HDO_VT_PODIL', 'topeniZaklad', 'topeniHodinaW', 'topeniTcDny', KOD + '\n; return { historieDum, historieDny, historieMesice };')(
    st, t => den(t === undefined ? now : t), () => true, [], { vt: 4, nt: 3 }, 0.25, () => ({ w: 400 }), () => 0, () => []);
  check('den bez měření sítě se neukáže', JSON.stringify([h.historieDum(now), h.historieDny('sauna', now)]), '[[],[]]');
  check('  a měsíc z něj nebere poměr slunce', h.historieMesice('sauna', now)[0].fveKwh, 0);
}
konec();
