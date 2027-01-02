// Data o topení: hodinové průměry venku, v pokojích a odhad topení ze spotřeby domu.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('topení');

const CODE = [
  fn('function pragueTime(at) {'),
  fn('function pragueDateString(at) {'),
  fn('function cerstve(ts, maxAgeMs = DATA_MAX_AGE_MS) {'),
  between('// ---------- Topení v domě', '// ---------- Sauna ----------')
].join('\n');

const HOD = 3600000;
function build(now) {
  const state = { topeni: { bezici: null, zaznamy: [] }, sensors: {}, weather: null, aircon: null };
  const zpravy = [];
  const routy = {};
  const realNow = Date.now;
  const api = new Function('state', 'broadcast', 'app', 'requireAuth', 'SENSOR_SILENCE_LOG_MS', 'DATA_MAX_AGE_MS',
    CODE + '\n; return { topeniOdhadW, topeniVzorek, topeniUzavri, topeniSouhrn, topeniPayload, topeniObnov, topeniBeziciObnov,'
         + ' topeniNavod, topeniTcDny, topeniZaklad, topeniAnalyza, topeniExportZaznamy, topeniModel, TOPENI_ZMENY, topeniZmeny, topeniVodaVzorek, topeniVodaDny, topeniCop, topeniCopSouhrn, topeniPorovnani, TOPENI_ZAKLAD_W, TOPENI_VARENI_W, TOPENI_MIN_VZORKU, TOPENI_DNU };'
  )(state, (u, d) => zpravy.push({ u, d }), { get: (c, f) => { routy[c] = f; } }, () => true,
    6 * HOD, 10 * 60000);
  return { state, zpravy, api, routy, realNow };
}

nadpis('1) Odhad topení');
{
  const { api } = build();
  check('přes den: dům − bojlery − sauna − 400', api.topeniOdhadW(3000, 1000, 0, 10), 1600);
  check('večer se odečte i vaření', api.topeniOdhadW(3000, 1000, 0, 18), 1100);
  check('  od 17 h', api.topeniOdhadW(3000, 0, 0, 17), 2100);
  check('  ve 20 h už ne', api.topeniOdhadW(3000, 0, 0, 20), 2600);
  check('  v 16 h ještě ne', api.topeniOdhadW(3000, 0, 0, 16), 2600);
  check('sauna se odečte', api.topeniOdhadW(9000, 0, 6000, 10), 2600);
  check('pod nulu nejde', api.topeniOdhadW(300, 0, 0, 10), 0);
  check('bez spotřeby není odhad', api.topeniOdhadW(null, 0, 0, 10), 'null');
  check('pračka + sušička se odečtou', api.topeniOdhadW(3000, 0, 0, 10, 400, 900), 1700);
}

nadpis('1b) Nasazení uprostřed hodiny');
{
  const T = Math.floor(Date.now() / HOD) * HOD, B = { t: T, s: { dumW: 8000, tcNadrzC: 400 }, c: { dumW: 8, tcNadrzC: 8 }, nadrzPrvni: 50, nadrzPosledni: 48, nadrzMin: 48, nadrzMax: 50 };
  const { state, api } = build();
  state.topeni.bezici = { t: T, s: { dumW: 9000 }, c: { dumW: 3 }, nadrzPrvni: 47, nadrzPosledni: 46, nadrzMin: 46, nadrzMax: 47 };
  api.topeniBeziciObnov(B, T + 40 * 60000);
  const b = state.topeni.bezici;
  check('vzorky před a po se sečtou', [b.s.dumW, b.c.dumW, b.nadrzPrvni, b.nadrzPosledni, b.nadrzMin, b.nadrzMax].join(' '), '17000 11 50 46 46 50');
  const c = build(); c.state.topeni.bezici = { t: T, s: {}, c: {} };
  c.api.topeniBeziciObnov({ t: T - HOD, s: { dumW: 20000 }, c: { dumW: 20 } }, T + 60000);
  check('hodina, co mezitím skončila, se zapíše', c.state.topeni.zaznamy.length + ' ' + c.state.topeni.zaznamy[0].dumW + ' ' + (c.state.topeni.bezici.t === T), '1 1000 true');
  c.api.topeniBeziciObnov({ t: T - HOD, s: { dumW: 1 }, c: { dumW: 20 } }, T + 60000);
  check('  podruhé ne, stará ani nesmysl taky ne', [c.state.topeni.zaznamy.length, c.api.topeniBeziciObnov({ ...B, t: T - 5 * HOD }, T), c.api.topeniBeziciObnov({ t: 'x' }, T)].join(' '), '1 false false');
}

nadpis('2) Hodina se sbírá a uzavře');
{
  const { state, zpravy, api } = build();
  const T0 = Math.floor(Date.now() / HOD) * HOD - 3 * HOD;   // před třemi hodinami
  // Slunce nad obzorem od 15. do 24. vzorku (v rámci jedné hodiny, bez přechodu přes půlnoc)
  state.weather = { tempC: 4, oblacnost: 75, vlhkostVenku: 93, vitrMs: 3.4, srazkyMm: 0.2, kod: 741,
    sunriseMs: T0 + 15 * 120000, sunsetMs: T0 + 25 * 120000, fetchedAt: new Date().toISOString() };
  state.sensors = { obyvak: { tempC: 21.5, humidity: 48, reportedAt: Date.now() }, miky: { tempC: 20.5, reportedAt: Date.now() },
    loznice: { tempC: 30, humidity: 70, reportedAt: T0 - 7 * HOD } };
  state.aircon = { fetchedAt: new Date().toISOString(),
    devices: [{ power: true, mode: 'heat' }, { power: true, mode: 'cool' }, { power: false, mode: 'heat' }],
    aquarea: [{ venku: 3.4, tankTemp: 45, tankTarget: 50, zones: [{ on: true, temp: 34, target: -1, pouzita: true }, { on: false, temp: 20, target: 0, pouzita: false }] }] };
  state.solax = { fetchedAt: new Date().toISOString(), fveKw: 1.2, batterySoc: 64 };
  state.infigy = { fetchedAt: new Date().toISOString(), hwTemp: 52.5 };
  state.poolTemp = { c: 27.3, at: Date.now() };
  state.huum = { fetchedAt: new Date().toISOString(), temperature: 18 };
  for (let i = 0; i < 30; i++) {
    state.aircon.aquarea[0].tankTemp = 45 + i * 0.1;   // nádrž se ohřívá
    api.topeniVzorek({ dumW: i < 15 ? 2000 : 3000, bojleryW: 0, saunaW: null, prackyW: i < 15 ? 0 : 400, b1W: 0, b2W: 2000, wallboxW: 7000,
      bazenW: null, importW: 1000, pretokW: 0 }, T0 + i * 120000);
  }
  check('během hodiny se nic nezapíše', state.topeni.zaznamy.length, 0);
  api.topeniVzorek({ dumW: 500, bojleryW: 0, saunaW: 0 }, T0 + HOD + 1000);
  const z = state.topeni.zaznamy[0];
  check('přechod hodiny ji uzavře', state.topeni.zaznamy.length, 1);
  check('  čas = začátek hodiny', z.t, T0);
  check('  průměr spotřeby', z.dumW, 2500);
  check('  počet vzorků', z.n, 30);
  check('  venku', z.venkuC, 4);
  check('  oblačnost a podíl hodiny se sluncem nad obzorem', z.oblacnost + ' ' + z.slunceNahore, '75 0.33');
  check('  pokoje jen s čerstvým čidlem', JSON.stringify(z.pokoje), '{"obyvak":21.5,"miky":20.5}');
  check('  venku: vlhkost, vítr, srážky, mlha', [z.vlhkostVenku, z.vitrMs, z.srazkyMm, z.mlha].join(' '), '93 3.4 0.2 1');
  check('  vlhkost v pokojích (jen čerstvé čidlo s vlhkostí)', JSON.stringify(z.pokojeVlhkost), '{"obyvak":48}');
  check('  topící klimatizace', z.klimaTopi, 1);
  check('  zapnuté klimatizace', z.klimaBezi >= z.klimaTopi, true);
  check('  Aquarea topí', z.aqTopi, 1);
  check('  čidla TČ: venku, topná voda, posun (jen používaná zóna)', [z.tcVenkuC, z.tcVodaC, z.tcPosun].join(' '), '3.4 34 -1');
  check('  nádrž: průměr, cíl a nárůst za hodinu (ohřev vody)', [z.tcNadrzC, z.tcNadrzCil, z.tcNadrzNarust].join(' '), '46.5 50 2.9');
  check('  nádrž: nejnižší a nejvyšší teplota v hodině', z.tcNadrzMin + ' ' + z.tcNadrzMax, '45 47.9');
  check('  výroba FVE (oslunění)', z.fveW, 1200);
  check('  sauna bez dat chybí', 'saunaW' in z, false);
  check('  pračky, bojlery zvlášť, wallbox, síť', [z.prackyW, z.b1W, z.b2W, z.wallboxW, z.importW, z.pretokW, 'bazenW' in z].join(' '), '200 0 2000 7000 1000 0 false');
  check('  bojler 2, bazén, sauna, baterie', [z.bojler2C, z.bazenC, z.saunaC, z.baterieSoc].join(' '), '52.5 27.3 18 64');
  const hodPraha = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', hour: '2-digit', hour12: false }).format(T0)) % 24;
  check('  odhad topení podle pražské hodiny', z.topeniW, api.topeniOdhadW(2500, 0, null, hodPraha, undefined, 200));
  check('appka dostala souhrn', zpravy.some(m => m.u === 'topeni' && m.d.topeni.hodin === 1), true);
  check('nová hodina běží', state.topeni.bezici.t, T0 + HOD);

  // Hodina s pár vzorky (restart, výpadek střídače) se zahodí
  const { state: s2, api: a2 } = build();
  for (let i = 0; i < 5; i++) a2.topeniVzorek({ dumW: 2000 }, T0 + i * 60000);
  for (let i = 0; i < 20; i++) a2.topeniVzorek({ dumW: null }, T0 + 600000 + i * 60000);
  a2.topeniVzorek({ dumW: 2000 }, T0 + HOD);
  check('málo vzorků spotřeby = hodina se zahodí', s2.topeni.zaznamy.length, 0);
}

nadpis('3) Souhrn, ořez a obnova');
{
  const { state, api } = build();
  const ted = Date.now();
  const h0 = Math.floor(ted / HOD) * HOD;
  state.topeni.zaznamy = [
    { t: h0 - (api.TOPENI_DNU + 1) * 24 * HOD, n: 30, dumW: 1000, topeniW: 600 },
    { t: h0 - 2 * HOD, n: 30, dumW: 1400, topeniW: 1000, venkuC: 2, pokoje: { obyvak: 21, miky: 23 } },
    { t: h0 - HOD, n: 30, dumW: 1900, topeniW: 1500, venkuC: 4, pokoje: { obyvak: 21 } }
  ];
  for (let i = 0; i < 12; i++) api.topeniVzorek({ dumW: 1000 }, h0 + i * 60000);
  api.topeniVzorek({ dumW: 1000 }, h0 + HOD);
  check('drží se dva roky', api.TOPENI_DNU, 730);
  check('starší než dva roky vypadne', state.topeni.zaznamy.every(r => r.t > ted - api.TOPENI_DNU * 24 * HOD), true);
  check('souhrn sečte kWh', api.topeniSouhrn([{ t: h0, topeniW: 1000 }, { t: h0 + 0, topeniW: 1500 }])[0].topeniKwh, 2.5);
  check('  průměr venku', api.topeniSouhrn([{ t: h0, venkuC: 2 }, { t: h0, venkuC: 4 }])[0].venkuC, 3);
  check('  průměr doma přes pokoje', api.topeniSouhrn([{ t: h0, pokoje: { a: 21, b: 23 } }, { t: h0, pokoje: { a: 21 } }])[0].pokojeC, 21.5);
  check('  počet hodin', api.topeniSouhrn([{ t: h0 }, { t: h0 }])[0].hodin, 2);
  const mnoho = [];
  for (let d = 0; d < 30; d++) mnoho.push({ t: h0 - d * 24 * HOD, topeniW: 100 });
  check('souhrn jen 14 dní', api.topeniSouhrn(mnoho.reverse()).length, 14);
  {
    // Skutečná spotřeba TČ z Comfort Cloudu se k dni přidá, odhad zůstane
    const d0 = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date(h0));
    const bez = api.topeniSouhrn([{ t: h0, topeniW: 1000 }])[0];
    check('bez dat TČ jen odhad', 'tcTopeniKwh' in bez, false);
    state.tcSpotreba = { dny: [{ d: d0, topeni: 7.25, voda: 1.9, chlazeni: null }] };
    const s = api.topeniSouhrn([{ t: h0, topeniW: 1000 }])[0];
    check('  s daty TČ: topení, voda i odhad', [s.tcTopeniKwh, s.tcVodaKwh, s.topeniKwh].join(' '), '7.25 1.9 1');
    state.tcSpotreba = { dny: [{ d: '2025-01-10', topeni: 20.5, voda: 2.1, chlazeni: 0, venku: -3.2 }, { d: d0, topeni: null, voda: 1 }] };
    check('denní spotřeba TČ do exportu i zpětně', JSON.stringify(api.topeniTcDny()),
      JSON.stringify([{ d: '2025-01-10', topeniKwh: 20.5, vodaKwh: 2.1, venkuC: -3.2 }, { d: d0, vodaKwh: 1 }]));
    delete state.tcSpotreba;
    check('  bez dat prázdné', JSON.stringify(api.topeniTcDny()), '[]');
  }

  const pred = state.topeni.zaznamy.length;
  api.topeniObnov({ zaznamy: [
    { t: h0 - 2 * HOD, n: 10, dumW: 1 },            // méně vzorků — nepřepíše
    { t: h0 - 5 * HOD, n: 25, dumW: 1200 },         // nová hodina
    { t: h0 - 3 * HOD + 5, n: 25 },                 // necelá hodina — nesmysl
    { t: h0 + 5 * HOD, n: 25 },                     // budoucnost
    { t: h0 - 4 * HOD }                             // bez vzorků
  ] });
  check('obnova přidá jen platnou novou hodinu', state.topeni.zaznamy.length, pred + 1);
  check('  méně vzorků nepřepíše', state.topeni.zaznamy.find(r => r.t === h0 - 2 * HOD).dumW, 1400);
  check('  řazeno podle času', state.topeni.zaznamy.every((r, i, a) => !i || a[i - 1].t < r.t), true);
  api.topeniObnov({ zaznamy: [{ t: h0 - 2 * HOD, n: 40, dumW: 1450 }] });
  check('víc vzorků přepíše', state.topeni.zaznamy.find(r => r.t === h0 - 2 * HOD).dumW, 1450);
  check('obnova bez zaznamy selže', api.topeniObnov({}), false);
}

nadpis('3b) Stálý odběr z dat, rozbor, export');
{
  const { state, api } = build();
  // Noc v Praze: 1:00 = 0:00 UTC v zimě
  const noc = d => Date.UTC(2026, 10, d, 0, 0);
  check('málo nocí → pevných 400 W', JSON.stringify(api.topeniZaklad([{ t: noc(1), dumW: 300 }])), JSON.stringify({ w: 400, zDat: false, hodin: 1 }));
  const zaz = [];
  for (let d = 1; d <= 25; d++) zaz.push({ t: noc(d), n: 30, dumW: 280 + d * 10, bojleryW: 0, saunaW: 0 });
  zaz.push({ t: noc(26), n: 30, dumW: 100, bojleryW: 2000, saunaW: 0 });       // bojler — nepočítá se
  zaz.push({ t: Date.UTC(2026, 10, 27, 12), n: 30, dumW: 50, bojleryW: 0 });  // poledne — nepočítá se
  check('z nočních hodin: 10. percentil, bez bojlerů a dne', JSON.stringify(api.topeniZaklad(zaz)), JSON.stringify({ w: 310, zDat: true, hodin: 25 }));
  check('  meze 150–800 W', api.topeniZaklad(zaz.map(z => ({ ...z, dumW: 50 }))).w, 150);
  state.topeni.zaznamy = zaz;
  check('model nese stálý odběr z dat', JSON.stringify([api.topeniModel().zakladW, api.topeniModel().zakladZDat]), '[310,true]');
  check('souhrn i export přepočítají topení s ním', api.topeniExportZaznamy()[0].topeniW, 290 - 310 < 0 ? 0 : 290 - 310);
  check('  i bez topeniW v záznamu', api.topeniExportZaznamy()[10].topeniW, 390 - 310);
  check('  návod říká, že je spočítaný z dat', /spočítaný z dat/.test(api.topeniNavod().join(' ')), true);
  // Hodinová spotřeba TČ se přidá k hodině podle pražského času
  const k = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date(noc(3))) + ' 01';
  state.tcSpotreba = { dny: [], hodiny: [{ k, topeni: 0.85, voda: null }] };
  const e = api.topeniExportZaznamy();
  check('hodinová spotřeba TČ k hodině', JSON.stringify([e[2].tcTopeniWh, 'tcVodaWh' in e[2], 'tcTopeniWh' in e[1]]), '[850,false,false]');

  // Rozbor: topení = 2 kWh × (16 − venku), teplé dny se do přímky nepočítají
  const H = 86400000, now = Date.UTC(2026, 10, 20, 12);
  const den = i => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date(now - i * H));
  const dny = [];
  for (let i = 1; i <= 20; i++) { const venku = i % 13; dny.push({ d: den(i), topeni: Math.max(0, 2 * (16 - venku)), voda: 2, venku }); }
  dny.push({ d: den(0), topeni: 99, voda: 1, venku: 0 });                    // dnešek — neúplný, nepočítá se
  dny.push({ d: den(3) + 'x', topeni: 1, venku: 20 });
  state.tcSpotreba = { dny: dny.slice(0, -1).concat({ d: den(25), topeni: 0.5, venku: 19 }) };
  const a = api.topeniAnalyza(now);
  check('rozbor ze změřených dnů TČ', a.zdroj, 'tc');
  check('  kWh na °C a bod zlomu', [a.kwhNaK, a.bodZlomuC, a.wNaK].join(' '), '2 16 83');
  check('  dnešek ani teplé dny v regresi nejsou', a.regreseDnu, 20 - 0);
  const ds = t => t.reduce((s, x) => s + Math.max(0, 18 - x.venku), 0);
  const t1 = dny.slice(0, 7), t2 = dny.slice(7, 14);
  check('  týden na denostupeň', a.tyden.kwhNaDenostupen, Math.round(t1.reduce((s, x) => s + x.topeni, 0) / ds(t1) * 100) / 100);
  check('  minulý týden', a.minuly.kwhNaDenostupen, Math.round(t2.reduce((s, x) => s + x.topeni, 0) / ds(t2) * 100) / 100);
  check('  přesná přímka: rozptyl 0, týden přesně podle počasí', [a.rozptylKwhDen, a.tyden.pocasiPct, 'slunceKwhNaKwhFve' in a].join(' '), '0 0 false');
  // Slunce: topení = 2·(16 − venku) − 0,5·FVE (kWh) → regrese ho najde a přímku zpřesní
  state.pvDays = dny.slice(0, 20).map((x, i) => ({ d: x.d, actual: (i * 7) % 11 }));
  for (let i = 0; i < 20; i++) dny[i].topeni = Math.max(0, 2 * (16 - dny[i].venku) - 0.5 * state.pvDays[i].actual);
  state.tcSpotreba = { dny: dny.slice(0, 20) };
  const s = api.topeniAnalyza(now);
  check('se sluncem: kWh na °C a na kWh FVE', [s.kwhNaK, s.slunceKwhNaKwhFve, s.rozptylKwhDen].join(' '), '2 0.5 0');
  // Týden, kdy dům topil o 10 % víc, než odpovídá počasí
  const p10 = api.topeniAnalyza(now);
  state.tcSpotreba = { dny: dny.slice(0, 20).map((x, i) => i < 7 ? { ...x, topeni: x.topeni * 1.1 } : x) };
  check('týden o 10 % nad počasím', api.topeniAnalyza(now).tyden.pocasiPct > 5 && p10.tyden.pocasiPct === 0, true);
  state.pvDays = [];
  state.tcSpotreba = { dny: [] };
  check('bez dat TČ se bere odhad', api.topeniAnalyza(now).zdroj, 'odhad');
}

nadpis('4) Návod pro AI');
{
  const { api } = build();
  const t = api.topeniNavod().join('\n');
  check('je to pole řádků', Array.isArray(api.topeniNavod()), true);
  check('stálý odběr z modelu', t.includes(api.TOPENI_ZAKLAD_W + ' W stálý odběr'), true);
  check('vaření z modelu', t.includes(api.TOPENI_VARENI_W + ' W v hodinách 17:00–20:00'), true);
  check('minimum vzorků z kódu', t.includes('méně než ' + api.TOPENI_MIN_VZORKU + ' vzorky'), true);
  check('zmiňuje cyklování', /cykluje/.test(t), true);
  check('radí denní součty', /denními součty/.test(t), true);
  check('upozorní na COP', /COP/.test(t), true);
  check('popisuje tcDny a čidla TČ', /`tcDny`/.test(t) && /tcVenkuC/.test(t) && /tcVodaC/.test(t), true);
  check('časové pásmo', /Europe\/Prague/.test(t), true);
}

nadpis('5) Teplá voda po dnech');
{
  const { state, api } = build();
  // Praha = UTC+1 (listopad)
  const P = (d, h, m = 0) => Date.UTC(2026, 10, d, h - 1, m);
  const v = (d, h, m, t) => api.topeniVodaVzorek(t, P(d, h, m));
  v(16, 4, 0, 39.5); v(16, 6, 28, 47.6); v(16, 6, 31, 47.2); v(16, 6, 40, 46.9);
  v(16, 7, 10, 31.4); v(16, 9, 0, 33); v(16, 10, 58, 34.1); v(16, 11, 2, 36); v(16, 13, 0, 50.3);
  v(16, 18, 5, 46); v(16, 18, 20, 44); v(16, 23, 0, 41);
  api.topeniVodaVzorek(null, P(16, 23, 30));
  check('den: 6:30, nejníž do 11:00, před 11:00, 18:00, maximum', JSON.stringify(state.topeni.voda),
    JSON.stringify([{ d: '2026-11-16', max: 50.3, v0630: 47.2, minRano: 31.4, pred11: 34.1, v1800: 46 }]));
  v(17, 8, 0, 40);
  check('bez vzorku v 6:30–7:00 hodnota 6:30 chybí', ('v0630' in state.topeni.voda[1]) + ' ' + state.topeni.voda[1].minRano, 'false 40');
  check('do appky posledních 7 dní', api.topeniPayload().voda.map(x => x.d).join(), '2026-11-16,2026-11-17');
  for (let i = 0; i < 100; i++) api.topeniVodaVzorek(45, P(18, 12) + i * 86400000);
  check('drží se nejvýš 90 dní', state.topeni.voda.length, 90);
  // Obnova: chybějící den se převezme, u známého se doplní jen chybějící pole
  const { state: s2, api: a2 } = build();
  const ted = P(17, 12);
  a2.topeniVodaVzorek(40, P(17, 8));
  a2.topeniObnov({ zaznamy: [], voda: [{ d: '2026-11-16', v0630: 47.2, minRano: 31.4 }, { d: '2026-11-17', v0630: 46, minRano: 20 },
    { d: 'nesmysl', v0630: 1 }, { d: '2026-11-18', v0630: 44 }, { d: '2026-11-15', v0630: 'x', max: 500 }] }, ted);
  check('obnova vody', JSON.stringify(s2.topeni.voda), JSON.stringify([{ d: '2026-11-15' }, { d: '2026-11-16', v0630: 47.2, minRano: 31.4 },
    { d: '2026-11-17', minRano: 40, pred11: 40, max: 40, v0630: 46 }]));
}

nadpis('6) Odhad účinnosti (COP)');
{
  const { state, api } = build();
  check('voda 28 °C při 0 °C venku', api.topeniCop(28, 0), 4.11);
  check('teplejší voda = horší účinnost', api.topeniCop(42, 0) < api.topeniCop(28, 0), true);
  check('mráz = horší účinnost', api.topeniCop(28, -10) < api.topeniCop(28, 0), true);
  check('meze 1,5–7 a bez teplot nic', [api.topeniCop(60, -30) >= 1.5, api.topeniCop(25, 12) <= 7, api.topeniCop(null, 0), api.topeniCop(20, 25)].join(' '), 'true true  ');
  const now = Date.UTC(2026, 10, 20, 12);
  const h = (i, o) => ({ t: now - (i + 1) * HOD, n: 30, aqTopi: 1, tcVodaC: 28, tcVenkuC: 0, ...o });
  state.topeni.zaznamy = Array.from({ length: 11 }, (_, i) => h(i));
  check('málo hodin → bez souhrnu', api.topeniCopSouhrn(now), 'null');
  state.topeni.zaznamy.push(h(11), h(12, { aqTopi: 0 }), h(13, { tcNadrzNarust: 12, tcVodaC: 42 }), h(14, { tcVodaC: undefined }), { ...h(15), t: now - 9 * 86400000 });
  const c = api.topeniCopSouhrn(now);
  check('souhrn jen z hodin, kdy topilo do domu', JSON.stringify(c), JSON.stringify({ cop: 4.11, hodin: 12, vodaC: 28, venkuC: 0, usporaNaStupenPct: 2.4 }));
  const e = api.topeniExportZaznamy();
  check('export: odhad u hodiny, ohřev nádrže a netopení bez něj', [e[0].copOdhad, 'copOdhad' in e[12], 'copOdhad' in e[13]].join(' '), '4.11 false false');
  check('rozbor ho nese', api.topeniAnalyza(now).cop.cop, 4.11);
}

nadpis('7) Porovnání před změnou a po ní');
{
  const { state, api } = build();
  const D = n => '2026-11-' + String(n).padStart(2, '0');
  const dny = [];
  // Před 13. 11.: 20 kWh při 2 °C; po: 14 kWh při 4 °C; voda 3 → 2,5 kWh
  for (let d = 6; d <= 12; d++) dny.push({ d: D(d), topeni: 20, voda: 3, venku: 2 });
  dny.push({ d: D(13), topeni: 99, voda: 9, venku: 0 });   // den změny se nepočítá
  for (let d = 14; d <= 21; d++) dny.push({ d: D(d), topeni: 14, voda: 2.5, venku: 4 });
  state.tcSpotreba = { dny };
  // Pokoje: obývák 23 před, 22 po (hodinové záznamy, aspoň 12 za den)
  for (let d = 6; d <= 21; d++) for (let hh = 0; hh < 14; hh++) {
    state.topeni.zaznamy.push({ t: Date.UTC(2026, 10, d, hh + 2), n: 30, pokoje: { obyvak: d < 13 ? 23 : 22, loznice: d < 13 ? 22 : 20 } });
  }
  const p3 = api.topeniPorovnani(Date.UTC(2026, 10, 17, 12))[0];
  check('po 3 dnech: zatím neúplné, dnešek se nepočítá', p3.po.dnu + ' ' + p3.hotovo, '3 false');
  const p = api.topeniPorovnani(Date.UTC(2026, 10, 25, 12));
  check('skupina pro každý den změny, se všemi změnami toho dne', (p.length === new Set(api.TOPENI_ZMENY.filter(x => !x.udalost).map(x => x.d)).size) + ' ' + p[0].d + ' ' + p[0].zmeny.length, 'true 2026-11-13 ' + api.TOPENI_ZMENY.filter(x => x.d === '2026-11-13').length);
  check('před: 7 dní', JSON.stringify(p[0].pred), JSON.stringify({ dnu: 7, kwhDen: 20, venkuC: 2, kwhNaDenostupen: 1.25, vodaKwhDen: 3, pokoje: { obyvak: 23, loznice: 22 } }));
  check('po: 7 dní (14.–20.), hotovo', JSON.stringify(p[0].po) + ' ' + p[0].hotovo, JSON.stringify({ dnu: 7, kwhDen: 14, venkuC: 4, kwhNaDenostupen: 1, vodaKwhDen: 2.5, pokoje: { obyvak: 22, loznice: 20 } }) + ' true');
  check('den po změně: ještě nic k porovnání', api.topeniPorovnani(Date.UTC(2026, 10, 14, 12))[0].po, 'null');
  check('rozbor ho nese', api.topeniAnalyza(Date.UTC(2026, 10, 25, 12)).porovnani[0].po.kwhNaDenostupen, 1);
  // Proti počasí: přímka 22 − 2·venku → před čekáno 18 (bylo 20 = +11 %), po čekáno 14 (bylo 14 = 0 %)
  const m = { a: 22, b: -2, c: 0, fvePrumer: 0, sd: 0.5, n: 20 };
  const q = api.topeniPorovnani(Date.UTC(2026, 10, 25, 12), m)[0];
  check('proti počasí před a po', [q.pred.ocekavanoKwhDen, q.pred.pocasiPct, q.po.ocekavanoKwhDen, q.po.pocasiPct].join(' '), '18 11 14 0');
  check('účinek změny očištěný o počasí', JSON.stringify(q.ucinek), JSON.stringify({ pct: -10, kwhDen: -2, jiste: true }));
  const q2 = api.topeniPorovnani(Date.UTC(2026, 10, 25, 12), { ...m, sd: 3 })[0];
  check('  velký rozptyl → nejistý', q2.ucinek.jiste, false);
  check('bez modelu bez účinku', 'ucinek' in p[0], false);
}

nadpis('4) Napojení');
{
  const SRC = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  check('vzorek se bere v updateRuntimes', /topeniVzorek\(\{\s*dumW: podil \? podil\.dumW : null/.test(SRC), true);
  check('do appky jde souhrn', /topeni: topeniProStream\(\),/.test(SRC), true);
  check('ukládá se do vlastního klíče', /storeTopeniUloz\(\)/.test(SRC) && /:topeni`/.test(SRC), true);
  check('po startu se načte', /await storeTopeniNacti\(\)/.test(SRC), true);
  check('návod jde v odpovědi první, se změnami nastavení a vodou po dnech', /res\.json\(\{ navod: topeniNavod\(\), model: topeniModel\(\), analyza: topeniAnalyza\(\), zmenyNastaveni: topeniZmeny\(\), program: state\.aquareaProgram \|\| null, vodaDny: topeniVodaDny\(\), tcDny: topeniTcDny\(\), zaznamy: topeniExportZaznamy\(\)/.test(SRC), true);
  check('voda po dnech se ukládá s topením', /storeEncode\(\{ at: Date\.now\(\), zaznamy: z, voda: state\.topeni\.voda \|\| \[\], auta: state\.auta \|\| null, dum5: state\.dum5 \|\| \[\] \}\)/.test(SRC), true);
  const { api: az } = build();
  check('změny nastavení: datum a popis, seřazené', az.TOPENI_ZMENY.length > 0 && az.TOPENI_ZMENY.every((x, i, a) => /^\d{4}-\d{2}-\d{2}$/.test(x.d) && x.co.length > 10 && (!i || a[i - 1].d <= x.d)), true);
  check('  jednorázová událost (krb) nemá porovnání před/po', az.TOPENI_ZMENY.some(x => x.udalost) && !az.topeniPorovnani(Date.UTC(2026, 11, 20, 12)).some(p => az.TOPENI_ZMENY.some(x => x.udalost && x.d === p.d)), true);
  const sam = build(); sam.state.aquareaZmeny = [{ t: Date.UTC(2027, 0, 5, 8, 5), co: 'změněn program', pred: {} }];
  check('  změna zapsaná appkou jde do seznamu i do porovnání', JSON.stringify(sam.api.topeniZmeny().slice(-1)[0]) + ' ' + sam.api.topeniPorovnani(Date.UTC(2027, 0, 9)).slice(-1)[0].d,
    '{"d":"2027-01-05","co":"V 9:05 změněn program","auto":true} 2027-01-05');
  check('  návod o nich ví', az.topeniNavod().some(t => t.startsWith('ZMĚNY NASTAVENÍ') && t.includes('zmenyNastaveni')), true);
  check('  návod popisuje min/max nádrže', az.topeniNavod().some(t => t.includes('tcNadrzMin / tcNadrzMax')), true);
  check('celá řada jen přes zámek', /app\.get\('\/api\/topeni', \(req, res\) => \{\s*if \(!requireAuth/.test(SRC), true);
}

konec();
