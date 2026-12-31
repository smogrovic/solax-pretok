// Ověření: bazén — rady po zápisu pH a chloru, potvrzení změny %, úprava času Solinátoru a učení z měření.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('bazén: rady a učení');

const H = 3600000, DEN = 24 * H;
const CODE = between('// ---------- Bazén: denní řada a zápisy vody', '// ---------- Wallbox s BMW i5');
const datum = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(t);
const cas = t => { const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', hour: '2-digit', minute: '2-digit' }).format(t).split(':').map(Number); return { hour: h % 24, minute: m }; };
let ted = Date.UTC(2027, 6, 14, 8, 0);              // 10:00 v Praze
class Hodiny extends Date { constructor(...a) { super(...(a.length ? a : [ted])); } static now() { return ted; } }

function build({ zima = false, max = 28, bonus = 2 * H, dny = [], zapisy = [] } = {}) {
  const h = { log: [], routy: {}, zima };
  h.state = { bazenDny: dny, bazenZapisy: zapisy, runtime: { date: datum(ted), ms: { solinator: 0, pool: 0 } }, poolTemp: { c: 27, at: ted }, weather: null,
    solinator: { date: datum(ted), bonusMs: bonus, bonusTempC: max, boostMs: 0 } };
  h.api = new Function('state', 'Date', 'process', 'pragueDateString', 'pragueTime', 'cerstve', 'app', 'requireAuth', 'addLog', 'broadcast', 'isWinter', 'SOLINATOR_BASE_MS',
    'solinatorRanMs', 'solinatorTargetMs', 'forecastTodayTemp', 'broadcastSolinator', 'fmtDur',
    CODE + '\n; return { bazenVzorek, bazenDen, zapisBazenDen, bazenSolinatorPct, bazenPotreba, bazenModel, bazenUpravCas, bazenPayload, bazenSoustava, BAZEN_VYCHOZI };')(
    h.state, Hodiny, { env: {} }, (t = ted) => datum(t), (t = ted) => cas(t), () => true,
    { post: (c, f) => { h.routy[c] = f; }, get() {} }, () => true, t => h.log.push(t), () => {}, () => h.zima, H,
    () => h.state.runtime.ms.solinator, () => H + h.state.solinator.bonusMs + (h.state.solinator.upravaMs || 0), () => max, () => {},
    new Function(fn('function fmtDur(') + '\n; return fmtDur;')());
  h.volej = (cesta, body) => { let out; const res = { status(s) { this.s = s; return this; }, json(j) { out = { s: this.s || 200, ...j }; return this; } }; h.routy[cesta]({ body }, res); return out; };
  h.zapis = b => { ted += 1000; return h.volej('/api/bazen/zapis', b); };
  h.api.bazenVzorek(ted);
  h.uprava = () => (h.state.solinator.upravaMs || 0) / 60000;
  return h;
}
const texty = r => r.rady.map(x => x.text).join(' | ');

nadpis('1) Rada a čas po zápisu');
{
  const h = build();
  let r = h.zapis({ ph: '7,2', cl: '0,3' });
  check('bez známého % si o něj řekne, čas nechá', /Zapiš, kolik %/.test(texty(r)) + ' ' + h.uprava(), 'true 0');
  r = h.zapis({ ph: '7,2', cl: '0,2', solPct: '60' });
  check('nízký chlor čas přidá', h.uprava() > 0 && h.uprava() <= 60, true);
  check('  rada: nedělej nic, srovná to čas', texty(r), 'Chlor 0,2 mg/l je nízko: Solinátor dnes pojede o 45 min déle, ty nedělej nic.');
  check('  v logu s důvodem', h.log.some(t => /^Solinátor: podle vody dnes \+.*chlor 0,2 mg\/l, voda 27 °C, venku až 28 °C/.test(t)), true);
  check('  a v datech', h.state.bazenUpravy.length + ' ' + h.state.bazenUpravy[0].min + ' ' + h.state.bazenUpravy[0].pct, '1 ' + h.uprava() + ' 60');
  h.api.bazenUpravCas(ted); h.api.bazenUpravCas(ted);
  check('  další cykly nic nepřidávají', h.state.bazenUpravy.length, 1);
}
{
  const h = build();
  h.zapis({ solPct: '60' });
  h.zapis({ cl: '1,4' });
  check('vyšší chlor čas ubere', h.uprava() < 0, true);
  const r = h.zapis({ cl: '2,5' });
  check('nad 2 mg/l Solinátor stojí', h.uprava() + ' ' + /nepojede/.test(texty(r)), '-180 true');
  check('  nad 3 nekoupat', /Nekoupat/.test(texty(h.zapis({ cl: '3,5' }))), true);
}
{
  const h = build();
  h.zapis({ solPct: '60' });
  check('voda v pořádku', texty(h.zapis({ ph: 7.2, cl: 0.8 })), 'Voda je v pořádku, nedělej nic.');
}
{
  const h = build({ zima: true });
  h.zapis({ ph: 6.5, cl: 0, solPct: 50 });
  check('v zimě nic neradí ani neupravuje', (h.state.bazenRady.length + h.state.bazenUpravy.length) + ' ' + h.uprava(), '0 0');
}

nadpis('2) Už odběhnutý čas');
{
  const h = build();
  h.zapis({ solPct: 60 });
  h.state.runtime.ms.solinator = 2 * H;
  h.zapis({ cl: 2.5 });
  check('cíl nespadne pod to, co už odběhl', H + 2 * H + h.uprava() * 60000, 2 * H);
}

nadpis('3) pH a potvrzení');
{
  const h = build();
  const r = h.zapis({ ph: '7,8' });
  check('vysoké pH: dávka na 25 m³, nejvýš o 0,3', /přidej asi 750 g pH minus/.test(texty(r)), true);
  const r2 = h.volej('/api/bazen/rada', { id: r.rady[0].id, hotovo: true });
  check('  po potvrzení zmizí a je v datech', r2.rady.length + ' ' + h.state.bazenRady[0].stav + ' ' + h.state.bazenRady[0].g, '0 hotovo 750');
  check('  podruhé už neplatí', h.volej('/api/bazen/rada', { id: r.rady[0].id, hotovo: true }).s, 400);
  check('nízké pH: pH plus', /pH 6,9 je nízké: přidej asi 750 g pH plus/.test(texty(h.zapis({ ph: 6.9 }))), true);
}

nadpis('4) Změna % platí až po potvrzení');
{
  const h = build({ max: 34 });
  h.zapis({ solPct: '20' });
  h.state.runtime.ms.solinator = H;                    // hodina na 20 % = 12 plných minut
  const r = h.zapis({ cl: '0,3' });
  const rada = r.rady.find(x => x.typ === 'pct');
  check('málo %: poradí zvednout', !!rada && /Nastav Solinátor z 20 % na [3-9]0 %/.test(rada.text), true);
  check('  do potvrzení platí staré', h.api.bazenSolinatorPct(), 20);
  h.volej('/api/bazen/rada', { id: rada.id, hotovo: true });
  const na = h.state.bazenRady.find(x => x.typ === 'pct').na;
  check('  po potvrzení nové', h.api.bazenSolinatorPct(), na);
  check('  zápis ví, že byl z rady', h.state.bazenZapisy[h.state.bazenZapisy.length - 1].zRady, rada.id);
  h.state.runtime.ms.solinator = 2 * H;
  h.api.bazenVzorek(ted);
  check('  plné minuty: starý čas starým %, nový novým', h.api.bazenDen(datum(ted), h.state.runtime.ms).davkaMin, 12 + 60 * na / 100);
  h.zapis({ solPct: '20' });
  const dalsi = h.zapis({ cl: '0,3' }).rady.find(x => x.typ === 'pct');
  h.zapis({ solPct: '50' });
  check('ruční zápis jiného % radu uzavře', h.state.bazenRady.find(x => x.id === dalsi.id).stav, 'jinak');
  h.zapis({ solPct: '20' }); h.zapis({ cl: '0,3' }); h.zapis({ cl: '0,3' });
  check('nové měření nepotvrzenou radu označí', h.state.bazenRady.some(x => x.typ === 'pct' && x.stav === 'neprovedeno'), true);
}

nadpis('5) Učení');
// Skutečný bazén: menší výroba a větší úbytek, než appka čeká; měření po 3 dnech se šumem
function simuluj(n) {
  const S = [0.2, 0.3, 0.2, 0.08, 0.12], dny = [], zapisy = [{ t: ted - 200 * DEN, solPct: 60 }];
  let cl = 0.8, k = 7;
  const nah = () => (k = (k * 16807) % 2147483647) / 2147483647;
  for (let i = n * 3; i >= 1; i--) {
    const t = ted - i * DEN, min = Math.round(60 + 240 * nah()), voda = 22 + 7 * nah(), venku = 20 + 14 * nah(), otev = Math.round(400 * nah());
    if (i % 3 === 0) zapisy.push({ t, cl: Math.max(0, Math.round((cl + (nah() - 0.5) * 0.2) * 10) / 10), davkaDnes: 0, solDnes: 0, otevDnes: 0 });
    dny.push({ d: datum(t), solinatorMin: min, solinatorPct: 60, davkaMin: min * 0.6, vodaC: voda, venkuMaxC: venku, otevrenoMin: otev });
    // Den se počítá od měření v 10:00 stejně jako v appce (zbytek dne + začátek dalšího vyjde na celý den)
    const u = S[1] + S[2] * Math.max(0, voda - 20) / 10 + S[3] * otev / 60 + S[4] * Math.max(0, venku - 20) / 10;
    for (let j = 0; j < 200; j++) cl += (S[0] * min * 0.6 / 60 - cl * u) / 200;
  }
  return { dny, zapisy };
}
{
  check('soustava rovnic', build().api.bazenSoustava([[0, 2], [1, 1]], [4, 5]).join(), '3,2');
  const m = build(simuluj(25)).api.bazenModel();
  check('dvojice měření se použijí', m.mereni, 24);
  check('odhad je po učení lepší', m.chyba < m.chybaVychozi, true);
  check('  výroba míří ke skutečné (0,2)', Math.abs(m.p[0] - 0.2) < 0.08, true);
  console.log('     model', JSON.stringify(m));
  const malo = build(simuluj(3)), hodne = build(simuluj(25));
  malo.zapis({ cl: 0 }); hodne.zapis({ cl: 0 });
  check('meze: s málo měřeními nejvýš 1 h, pak 2 h', malo.uprava() + ' ' + hodne.uprava(), '60 120');
  const d = simuluj(25);
  d.zapisy[10].cl = 6;
  check('ručně nasypaný chlor se neučí', build(d).api.bazenModel().mereni < 24, true);
  const s = simuluj(25);
  s.zapisy.pop(); s.zapisy.pop();
  check('staré měření (přes 5 dní) čas neřídí', build(s).api.bazenPotreba({ venkuMax: 28, zakladMs: 3 * H }), null);
}

nadpis('6) Další den bez měření');
{
  const h = build();
  h.zapis({ cl: 0.3, solPct: 60 });
  const prvni = h.uprava();
  h.state.runtime.ms.solinator = 4 * H;
  h.api.bazenVzorek(ted);
  h.api.zapisBazenDen(datum(ted), h.state.runtime.ms);
  ted += DEN;
  h.state.runtime = { date: datum(ted), ms: { solinator: 0, pool: 0 } };
  Object.assign(h.state.solinator, { date: datum(ted), upravaMs: 0 });
  h.api.bazenVzorek(ted);
  h.api.bazenUpravCas(ted);
  const r = h.api.bazenPotreba({ venkuMax: 28, zakladMs: 3 * H });
  check('odhaduje chlor dál a čas počítá znovu', (r.cl > 0.3) + ' ' + (h.uprava() < prvni) + ' ' + h.state.solinator.upravaKlic.startsWith(datum(ted)), 'true true true');
  // Nasazení: úprava dne se vezme ze zálohy a nezapíše se podruhé
  const n = h.state.bazenUpravy.length, u = h.uprava();
  h.state.solinator = { date: datum(ted), bonusMs: 2 * H, bonusTempC: 28, boostMs: 0 };
  h.api.bazenUpravCas(ted);
  check('po nasazení naváže bez dalšího záznamu', h.uprava() + ' ' + h.state.bazenUpravy.length, u + ' ' + n);
}
konec();
