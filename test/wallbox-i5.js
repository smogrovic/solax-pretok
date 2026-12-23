// Ověření: wallbox s BMW i5 — cíl 80 % (Jsme pryč 60 %), cesta do práce (NT napřed,
// co nejpozději), zima jen NT, léto přebytky, ruční režim do odpojení auta, ruční
// přepnutí přímo na wallboxu a tlačítka „Do práce 100 %" / „100 % hned".
const { between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('wallbox i5');

const MIN = 60000, H = 3600000;
const CODE = between('// ---------- Wallbox s BMW i5 ----------', '// ---------- AI asistent');

// VT 8–9, 12–13, 15–16, 19–20 (jako výchozí HDO_NT na serveru)
const HDO_NT = [[0, 8], [9, 12], [13, 15], [16, 19], [20, 24]];
const hodina = t => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', hour: '2-digit', hour12: false }).format(t)) % 24;
const hdoNizky = t => HDO_NT.some(([od, doo]) => hodina(t) >= od && hodina(t) < doo);
// Pražský čas zítra v hh:mm
// Pražský čas hh:mm — první po `od` (výchozí: zítra)
function zitra(hhmm, od = null) {
  const [h, m] = hhmm.split(':').map(Number);
  const base = od !== null ? od + 15 * MIN : Math.floor(Date.now() / (15 * MIN)) * 15 * MIN + 12 * H;
  for (let i = 0; i < 4 * 96; i++) {
    const t = base + i * 15 * MIN;
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(t);
    if (Number(p.find(x => x.type === 'hour').value) % 24 === h && Number(p.find(x => x.type === 'minute').value) === m) return t;
  }
  throw new Error('nenalezeno ' + hhmm);
}

function build({ now, soc = 50, socT = null, zima = false, pryc = false, cesta = null, status = 2, mode = 'fast', energy = 0 } = {}) {
  const h = { log: [], zpravy: [], prikazy: [], routy: {} };
  let ted = now;
  h.state = {
    bmwOauth: { vinEv: 'X' },
    wallbox: { status, mode, energy },
    calendar: { days: cesta ? [{ udalosti: [{ cesta: true, od: cesta, do: cesta + 90 * MIN }] }] : [] }
  };
  h.soc = soc;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...a) { super(...(a.length ? a : [ted])); }
    static now() { return ted; }
  }
  h.api = new Function('state', 'hdoNizky', 'HDO_NT', 'evSoc', 'awayActive', 'isWinter', 'addLog', 'WB_MODE_LABELS',
    'broadcast', 'wbSwitchPayload', 'wbSetMode', 'recordWbMode', 'app', 'requireAuth', 'wallboxEnabled',
    'fmtPragueTime', 'storeUlozBrzy', 'runEnergyControl', 'Date',
    CODE + '\n; return { evTarget, evPlan, evPayload, evRizeni, evHlidejRucne, evSocOdhad, evPristiCesta, evAktivni };'
  )(h.state, hdoNizky, HDO_NT, () => (h.soc === null ? null : { pct: h.soc, t: socT === null ? ted : socT }), () => pryc, () => zima,
    t => h.log.push(t), { fast: 'FAST', eco: 'ECO', green: 'GREEN', stop: 'STOP' },
    (typ, d) => h.zpravy.push(typ), () => ({}), async m => { h.prikazy.push(m); }, () => {},
    { post: (c, f) => { h.routy[c] = f; } }, () => true, true, t => new RealDate(t).toISOString(), () => {}, () => {}, FakeDate);
  h.posun = ms => { ted += ms; };
  h.ted = () => ted;
  h.volej = async body => {
    let out = null;
    const res = { status(s) { this.s = s; return this; }, json(j) { out = { s: this.s || 200, ...j }; return this; } };
    await h.routy['/api/wallbox/cil']({ body }, res);
    return out;
  };
  return h;
}

(async () => {
nadpis('1) Cíl a zima / léto');
{
  check('zima v NT (22:00) → FAST', build({ now: zitra('22:00'), zima: true }).api.evTarget().mode, 'fast');
  check('zima ve VT (19:30) → STOP', build({ now: zitra('19:30'), zima: true }).api.evTarget().mode, 'stop');
  check('na 80 % → STOP', build({ now: zitra('22:00'), zima: true, soc: 80 }).api.evTarget().proc, 'cil');
  check('Jsme pryč: 65 % už stačí', build({ now: zitra('22:00'), zima: true, soc: 65, pryc: true }).api.evTarget().mode, 'stop');
  check('  bez Jsme pryč na 65 % nabíjí', build({ now: zitra('22:00'), zima: true, soc: 65 }).api.evTarget().mode, 'fast');
  check('léto přes den → GREEN (jen přebytek)', build({ now: zitra('11:00'), soc: 60 }).api.evTarget().mode, 'green');
  check('léto pod 50 % v NT → FAST', build({ now: zitra('22:00'), soc: 40 }).api.evTarget().proc, 'leto-min');
  check('léto pod 50 % ve VT → GREEN', build({ now: zitra('19:30'), soc: 40 }).api.evTarget().mode, 'green');
  check('bez baterie z auta: zima v NT FAST', build({ now: zitra('22:00'), zima: true, soc: null }).api.evTarget().mode, 'fast');
}

nadpis('2) Cesta do práce: co nejpozději, NT napřed');
{
  // 30 % → 80 % = 45 kWh ze sítě ≈ 4 h 6 min + 30 min rezerva = 19 čtvrthodin
  const vecer = zitra('20:00');
  const cesta = zitra('05:00', vecer);
  const h = build({ now: vecer, soc: 30, cesta });
  const plan = h.api.evPlan(h.ted(), 30, 80, cesta);
  check('potřeba ~45 kWh', Math.round(plan.kwh), 45);
  check('  19 čtvrthodin', plan.sloty.length, 19);
  check('  končí těsně před cestou', plan.sloty[plan.sloty.length - 1] + 15 * MIN, cesta);
  check('  večer ještě nenabíjí (léto, 30 % → pod 50 % ale v NT)', h.api.evTarget().proc, 'leto-min');
  const h2 = build({ now: vecer, soc: 60, cesta });
  check('60 % večer: čeká (GREEN)', h2.api.evTarget().mode, 'green');
  const h3 = build({ now: zitra('03:45'), soc: 60, cesta: zitra('05:00', zitra('03:45')) });
  check('  v 3:45 už musí → FAST kvůli cestě', h3.api.evTarget().proc, 'cesta');
  // VT jen když NT nestačí: cesta v 9:00, nabíjí se 7:00–9:00, ale 8–9 je VT
  const rano = zitra('07:00'), devet = zitra('09:00', zitra('07:00'));
  const h4 = build({ now: rano, soc: 55, cesta: devet });
  const p4 = h4.api.evPlan(h4.ted(), 55, 80, devet);
  check('nestačí NT → přibere VT', p4.sloty.some(t => !hdoNizky(t)), true);
  check('  a jede hned', h4.api.evTarget().proc, 'cesta');
  const h5 = build({ now: vecer, soc: 85, cesta });
  check('nad 80 % před cestou nic', h5.api.evTarget().mode, 'stop');
}

nadpis('3) Ručně do odpojení auta, i z wallboxu');
{
  const h = build({ now: zitra('11:00'), soc: 60, mode: 'green' });
  await h.api.evRizeni(h.ted());
  check('automatika poslala GREEN', h.prikazy.join(), 'green');
  h.state.wbLastSetAt = h.ted();
  h.state.wallbox.mode = 'fast';          // někdo zmáčkl FAST na wallboxu
  h.posun(2 * MIN);
  await h.api.evRizeni(h.ted());
  check('hned po vlastním přepnutí se wallboxu věří', h.state.wbRucne || null, null);
  h.posun(4 * MIN);
  await h.api.evRizeni(h.ted());
  check('  jednou nestačí', h.state.wbRucne || null, null);
  h.posun(2 * MIN);
  await h.api.evRizeni(h.ted());
  check('  podruhé = ručně z wallboxu', h.state.wbRucne && h.state.wbRucne.zdroj + ' ' + h.state.wbRucne.mode, 'wallbox fast');
  check('  v logu', h.log.some(t => /na wallboxu/.test(t)), true);
  h.posun(60 * MIN);
  await h.api.evRizeni(h.ted());
  check('automatika do toho nesahá', h.prikazy.join(), 'green');
  check('  payload: ručně z wallboxu', h.api.evPayload().rucne.zdroj, 'wallbox');
  h.state.wallbox.status = 0;             // auto odpojené
  await h.api.evRizeni(h.ted());
  check('odpojením zpět v automatice', h.state.wbRucne, null);
  check('  a automatika zase posílá', h.prikazy.join(), 'green,green');
}
{
  const h = build({ now: zitra('11:00'), soc: 60, status: 3, mode: 'stop' });
  h.state.wbLastTarget = 'green';
  for (let i = 0; i < 3; i++) { h.posun(10 * MIN); h.api.evHlidejRucne(h.ted()); }
  check('STOP od wallboxu (dobito) není ruční', h.state.wbRucne || null, null);
}

nadpis('4) Tlačítka 100 %');
{
  const vecer = zitra('20:00');
  const cesta = zitra('05:00', vecer);
  const h = build({ now: vecer, soc: 85, cesta });
  check('bez tlačítka na 85 % stojí', h.api.evTarget().mode, 'stop');
  const r = await h.volej({ cil: 'prace100' });
  check('Do práce 100 %', r.s + ' ' + h.api.evPayload().cilCesta, '200 100');
  const plan = h.api.evPlan(h.ted(), 85, 100, cesta);
  check('  dobije se těsně před cestou', plan.sloty[plan.sloty.length - 1] + 15 * MIN, cesta);
  check('  teď ještě ne', h.api.evTarget().mode, 'stop');
  await h.volej({ cil: 'prace100' });
  check('  druhé zmáčknutí vrátí 80 %', h.api.evPayload().cilCesta, 80);
  const bez = build({ now: zitra('20:00') });
  check('bez cesty v kalendáři → chyba', (await bez.volej({ cil: 'prace100' })).s, 400);
}
{
  const h = build({ now: zitra('19:30'), soc: 85, zima: true });
  await h.volej({ cil: 'hned100' });
  check('100 % hned: FAST i ve VT nad 80 %', h.prikazy.join() + ' ' + h.api.evTarget().proc, 'fast hned');
  h.state.wallbox.status = 3;             // dobito
  await h.api.evRizeni(h.ted());
  check('  auto dobito → zpět v automatice', h.state.wbRucne, null);
}

nadpis('4a) Cíl posunutý na ose');
{
  const vecer = zitra('22:00'), cesta = zitra('05:00', vecer);
  const h = build({ now: vecer, soc: 72, zima: true, cesta });
  check('výchozí 80 % → nabíjí', h.api.evPayload().cil + ' ' + h.api.evTarget().mode, '80 fast');
  check('posun na 70 %', (await h.volej({ cil: 70 })).s + ' ' + h.api.evPayload().cil, '200 70');
  check('  72 % je dost → STOP', h.api.evTarget().mode + ' ' + h.api.evTarget().proc, 'stop cil');
  check('  platí i pro cestu do práce', h.api.evPayload().cilCesta, 70);
  await h.volej({ cil: 95 });
  check('posun na 95 % → zase nabíjí', h.api.evTarget().mode, 'fast');
  await h.volej({ cil: 'prace100' });
  await h.volej({ cil: 85 });
  check('posun zruší „Do práce 100 %"', h.api.evPayload().prace100 + ' ' + h.api.evPayload().cilCesta, 'false 85');
  await h.volej({ cil: 'hned100' });
  await h.volej({ cil: 75 });
  check('  i „100 % hned"', h.state.wbRucne, null);
  check('  v logu', h.log.some(t => /cíl nabíjení 75 %/.test(t)), true);
  for (const x of [20, 101, 77.5, '80', null]) check('neplatný cíl ' + x + ' → 400', (await h.volej({ cil: x })).s, 400);
  check('  a nic se nezmění', h.api.evPayload().cil, 75);
}
{
  const h = build({ now: zitra('22:00'), soc: 50, pryc: true });
  check('Jsme pryč: výchozí 60 %', h.api.evPayload().cil, 60);
  await h.volej({ cil: 70 });
  check('  posun platí jen pro pryč', h.api.evPayload().cil + ' ' + h.state.evCil, '70 undefined');
}

nadpis('4a2) Rezerva 5 % po dosažení cíle');
{
  const h = build({ now: zitra('22:00'), soc: 78, zima: true });
  const krok = async soc => { h.soc = soc; await h.api.evRizeni(h.ted()); return h.api.evTarget().mode; };
  check('78 % před dosažením cíle → nabíjí', await krok(78), 'fast');
  check('80 % → STOP', await krok(80), 'stop');
  check('klesne na 79, 77, 76 → pořád stojí', [await krok(79), await krok(77), await krok(76)].join(), 'stop,stop,stop');
  check('  appka ví, kdy zase začne', h.api.evPayload().proc + ' ' + h.api.evPayload().znovuOd, 'cil 75');
  check('75 % → zase nabíjí', await krok(75), 'fast');
  check('  a dojede až na cíl', [await krok(77), await krok(79), await krok(80)].join(), 'fast,fast,stop');
  check('  wallbox dostal jen změny', h.prikazy.join(), 'fast,stop,fast,stop');
  await krok(78);
  await h.volej({ cil: 85 });
  check('zvednutý cíl rezervu zruší', h.api.evTarget().mode, 'fast');
  await krok(85); await krok(83);
  await h.volej({ cil: 80 });
  check('snížený cíl: 83 % stojí, 77 % taky', h.api.evTarget().mode + ' ' + await krok(77), 'stop stop');
}
{
  const vecer = zitra('22:00'), cesta = zitra('05:00', vecer);
  const h = build({ now: vecer, soc: 80, zima: true, cesta });
  await h.api.evRizeni(h.ted());
  h.soc = 77;
  check('kvůli 3 % se nezapne ani před cestou', h.api.evTarget(cesta - 30 * MIN).mode + ' ' + h.api.evPayload().plan, 'stop null');
  await h.volej({ cil: 'prace100' });
  check('  Do práce 100 % ano', h.api.evTarget(cesta - 30 * MIN).proc, 'cesta');
}

nadpis('4b) Wallbox je jen pro BMW i5');
{
  const h = build({ now: zitra('22:00') });
  delete h.state.wbAutoU;
  check('nová logika vždy zapnutá (přepínač VW | i5 zrušen)', h.api.evAktivni(), true);
}

nadpis('5) Baterie dopočítaná z wallboxu');
{
  const t0 = zitra('22:00');
  const h = build({ now: t0, soc: 50, socT: t0, energy: 10 });
  check('čerstvá z auta', h.api.evSocOdhad().pct, 50);
  h.state.wallbox.energy = 26.2;           // +16,2 kWh × 0,9 / 81 = +18 %
  h.posun(2 * H);
  check('auto 2 h mlčí → dopočet', Math.round(h.api.evSocOdhad().pct) + ' ' + h.api.evSocOdhad().odhad, '68 true');
}
{
  // BMW poslalo 78 % a pak mlčí; wallbox jede 11 kW. Cíl 80 % nesmí přejet o půl hodiny.
  const t0 = zitra('22:00');
  const h = build({ now: t0, soc: 78, socT: t0, zima: true });
  h.state.wallboxHistory = [];
  let stop = null;
  for (let m = 0; m <= 40 && stop === null; m += 2) {
    h.state.wallboxHistory.push({ t: t0 + m * MIN, w: 11000 });
    await h.api.evRizeni(h.ted());
    if (h.api.evTarget().mode === 'stop') stop = m;
    h.posun(2 * MIN);
  }
  check('zastaví podle dopočtu asi po 10 min, nečeká 30', stop >= 8 && stop <= 12, true);
  h.state.wallboxHistory.push({ t: h.ted(), w: 0 });
  h.posun(60 * MIN);
  check('  po zastavení se nepřičítá dál', Math.round(h.api.evSocOdhad().pct), 80);
  h.soc = 79;
  h.api.evSocOdhad();
  check('  skutečný údaj z auta dopočet opraví', h.state.evSocRef.pct + ' ' + h.api.evTarget().mode, '79 stop');
}
{
  // Údaj z dotazu může být hodinu starý — počítá se od času měření, ne od doručení
  const t0 = zitra('22:00');
  const h = build({ now: t0, soc: 50, socT: t0 - 60 * MIN });
  h.state.wallboxHistory = Array.from({ length: 31 }, (_, i) => ({ t: t0 - 60 * MIN + i * 2 * MIN, w: 10800 }));
  check('hodinu starý údaj + 10,8 kWh = 62 %', Math.round(h.api.evSocOdhad().pct), 62);
}

konec();
})();
