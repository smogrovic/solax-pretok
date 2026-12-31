// Ověření: bazén — denní řada (Solinátor, filtrace, teplota vody a venku) a ruční
// zápisy pH, chloru a nastavení Solinátoru.
const { between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('bazén');

const CODE = between('// ---------- Bazén: denní řada a zápisy vody', '// ---------- Bazén: rady a učení');

function build() {
  const h = { state: { bazenDny: [], bazenZapisy: [] }, routy: {}, log: [], zpravy: [] };
  h.api = new Function('state', 'pragueDateString', 'cerstve', 'solinatorTargetMs', 'app', 'requireAuth', 'addLog',
    'storeUlozBrzy', 'broadcast',
    CODE + '\n; return { bazenVzorek, bazenDen, zapisBazenDen, bazenSolinatorPct };'
  )(h.state, t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(t), () => true, () => 2 * 3600000,
    { post: (c, f) => { h.routy['POST ' + c] = f; }, get: (c, f) => { h.routy['GET ' + c] = f; } }, () => true,
    t => h.log.push(t), () => {}, (typ, d) => h.zpravy.push(typ));
  h.zapis = body => {
    let out = null;
    const res = { status(s) { this.s = s; return this; }, json(j) { out = { s: this.s || 200, ...j }; return this; } };
    h.routy['POST /api/bazen/zapis']({ body }, res);
    return out;
  };
  return h;
}

nadpis('1) Teplota přes den a zápis dne');
{
  const h = build();
  const T = Date.UTC(2026, 6, 10, 10, 0);
  for (const [c, venku] of [[26, 22], [27, 30], [28, 26]]) {
    h.state.poolTemp = { c, at: T };
    h.state.weather = { tempC: venku };
    h.api.bazenVzorek(T);
  }
  const den = h.api.bazenDen('2026-07-10', { solinator: 3 * 3600000 + 20000, pool: 8 * 3600000 }, T);
  check('Solinátor a filtrace v minutách', den.solinatorMin + ' ' + den.filtraceMin, '180 480');
  check('  cíl Solinátoru', den.solinatorCilMin, 120);
  check('  voda průměr / min / max', [den.vodaC, den.vodaMinC, den.vodaMaxC].join(' '), '27 26 28');
  check('  venku min / max', den.venkuMinC + ' ' + den.venkuMaxC, '22 30');
  check('  den v týdnu (10. 7. 2026 = pátek)', den.denTydne, 5);
  h.api.zapisBazenDen('2026-07-10', { solinator: 3600000, pool: 0 });
  h.api.zapisBazenDen('2026-07-10', { solinator: 7200000, pool: 0 });
  check('den jen jednou (přepíše se)', h.state.bazenDny.length + ' ' + h.state.bazenDny[0].solinatorMin, '1 120');
}

nadpis('2) Ruční zápis');
{
  const h = build();
  check('prázdný → 400', h.zapis({}).s, 400);
  check('pH mimo rozsah → 400', h.zapis({ ph: '15' }).s, 400);
  const r = h.zapis({ ph: '7,2', cl: '1', solPct: '' });
  check('pH s čárkou a chlor', r.s + ' ' + JSON.stringify(r.zapisy.map(z => [z.ph, z.cl, z.solPct])), '200 [[7.2,1,null]]');
  check('  prázdné pole se neukládá', 'solPct' in h.state.bazenZapisy[0], false);
  check('  v logu', h.log[0], 'Bazén: zapsáno pH 7.2, Cl 1 mg/l');
  h.zapis({ solPct: 60 });
  check('nastavení Solinátoru platí pro den', h.api.bazenSolinatorPct(), 60);
  check('  a den si ho vezme', h.api.bazenDen('2026-07-11', {}).solinatorPct, 60);
}

konec();
