// Ověření: wallbox s BMW i5 — kolik se nabije, hlídá auto svým limitem; cesta do práce (NT napřed,
// co nejpozději), zima jen NT, léto přebytky podle odhadu FVE, ruční režim do odpojení auta
// a ruční přepnutí přímo na wallboxu.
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

function build({ now, soc = 50, socT = null, zima = false, pryc = false, cesta = null, status = 2, mode = 'fast', energy = 0, limit = null, fve = null } = {}) {
  const h = { log: [], zpravy: [], prikazy: [], routy: {} };
  let ted = now;
  h.state = {
    bmwOauth: { vinEv: 'X' },
    wallbox: { status, mode, energy },
    solax: { batterySoc: 50 }, weather: { sunriseMs: now - 5 * H, sunsetMs: now + 5 * H },
    calendar: { days: cesta ? [{ udalosti: [{ cesta: true, od: cesta, do: cesta + 90 * MIN }] }] : [] }
  };
  h.push = []; h.problemy = []; h.soc = soc; h.fve = fve; h.limit = limit;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...a) { super(...(a.length ? a : [ted])); }
    static now() { return ted; }
  }
  h.api = new Function('state', 'hdoNizky', 'HDO_NT', 'evSoc', 'awayActive', 'isWinter', 'addLog', 'WB_MODE_LABELS',
    'broadcast', 'wbSwitchPayload', 'wbSetMode', 'recordWbMode', 'app', 'requireAuth', 'wallboxEnabled',
    'fmtPragueTime', 'storeUlozBrzy', 'runEnergyControl', 'Date', 'bmwShrnutiEv', 'forecastBand', 'wallboxWatts', 'sendPushToAll', 'problem', 'problemOk',
    CODE + '\n; return { evTarget, evPlan, evPayload, evRizeni, evHlidejRucne, evSocOdhad, evPristiCesta, evAktivni };'
  )(h.state, hdoNizky, HDO_NT, () => (h.soc === null ? null : { pct: h.soc, t: socT === null ? ted : socT }), () => pryc, () => zima,
    t => h.log.push(t), { fast: 'FAST', eco: 'ECO', green: 'GREEN', stop: 'STOP' },
    (typ, d) => h.zpravy.push(typ), () => ({}), async m => { h.prikazy.push(m); }, () => {},
    { post: (c, f) => { h.routy[c] = f; } }, () => true, true, t => new RealDate(t).toISOString(), () => {}, () => {}, FakeDate,
    () => ({ cilAutaPct: h.limit }), () => ({ volny: h.fve }), () => h.w ?? 0, (n, x) => h.push.push(x), k => h.problemy.push(k), k => h.problemy.push(k + ' ok'));
  h.posun = ms => { ted += ms; };
  h.ted = () => ted;
  return h;
}

(async () => {
nadpis('1) Zima / léto');
{
  check('zima v NT (22:00) → FAST', build({ now: zitra('22:00'), zima: true }).api.evTarget().mode, 'fast');
  check('zima ve VT (19:30) → STOP', build({ now: zitra('19:30'), zima: true }).api.evTarget().mode, 'stop');
  check('na limitu appka nevypíná, hlídá to auto', build({ now: zitra('22:00'), zima: true, soc: 80 }).api.evTarget().mode, 'fast');
  check('  ukáže Nabito', build({ now: zitra('22:00'), zima: true, soc: 80 }).api.evPayload().nabito, true);
  check('  wallbox „dokončeno" u limitu taky, po STOP na 50 % ne', build({ now: zitra('22:00'), soc: 77, status: 3 }).api.evPayload().nabito + ' ' + build({ now: zitra('22:00'), soc: 50, status: 3 }).api.evPayload().nabito, 'true false');
  check('limit z auta má přednost před 80 %', JSON.stringify([build({ now: zitra('22:00') }), build({ now: zitra('22:00'), limit: 100 }), build({ now: zitra('22:00'), limit: 0 })].map(h => { const p = h.api.evPayload(); return [p.limit, p.limitZAuta]; })), '[[80,false],[100,true],[80,false]]');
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
  check('85 % večer: ještě čeká (GREEN)', h5.api.evTarget().mode, 'green');
  const h6 = build({ now: zitra('03:45'), soc: 85, limit: 100, cesta: zitra('05:00', zitra('03:45')) });
  check('  limit v autě 100 % → na cestu dobíjí do 100', h6.api.evTarget().proc, 'cesta');
  const h7 = build({ now: zitra('03:45'), soc: 77, status: 3, cesta: zitra('05:00', zitra('03:45')) });
  check('dobité na 80 %: před cestou drží FAST (rezerva do 100 %, kdyby se limit zvedl)', h7.api.evTarget().proc, 'cesta');
  // Rezerva do 100 % jen z NT: v 8:15 (VT), odjezd 9:00
  const vt = zitra('08:15'), h9 = build({ now: vt, soc: 80, cesta: zitra('09:00', vt) });
  check('  kvůli rezervě se VT nekupuje', h9.api.evTarget().mode + ' ' + h9.api.evPayload().plan, 'green null');
  const h10 = build({ now: vt, soc: 80, limit: 100, cesta: zitra('09:00', vt) });
  check('  limit 100 % poslaný z auta ano', h10.api.evTarget().proc, 'cesta');
  // 60 %: na 80 % by stačilo začít ve 2:15, na 100 % se začíná v 1:00
  const h11 = build({ now: vecer, soc: 60, cesta });
  check('60 % a odjezd 5:00 → začne v 1:00', (cesta - h11.api.evPayload().plan.od) / H, 4);
  // Zima, odjezd večer ve 20:00: přes den ve VT stojí, v NT nabíjí a stihne to
  const h8 = build({ now: zitra('12:30'), soc: 40, zima: true, cesta: zitra('20:00', zitra('12:30')) });
  check('zima, odjezd večer: ve VT stojí', h8.api.evTarget().mode + ' ' + h8.api.evPayload().plan.stihne, 'stop true');
  check('  a celé to vyjde do NT', h8.api.evPlan(h8.ted(), 40, 80, h8.state.calendar.days[0].udalosti[0].od).sloty.every(hdoNizky), true);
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

nadpis('3b) Ručně → po dobití na limit zpět do automatiky');
{
  const beh = async (mode, soc, w, status = 2) => {
    const h = build({ now: zitra('11:00'), soc: 60, mode, limit: 80 });
    h.state.wbRucne = { mode, od: h.ted(), zdroj: 'appka' }; h.state.wbLastTarget = mode;
    const krok = async (min, s, v, st) => { h.posun(min * MIN); h.soc = s; h.w = v; h.state.wallbox.status = st; await h.api.evRizeni(h.ted()); };
    await krok(2, 60, 11000, 2); await krok(60, soc, w, status); await krok(2, soc, w, status);
    h.hned = !h.state.wbRucne; await krok(3, soc, w, status);
    return h;
  };
  const h = await beh('fast', 80, 0, 3);
  check('dobito, 5 min nebere → automatika (GREEN)', [h.hned, h.state.wbRucne, h.prikazy.join()].join(' '), 'false  green');
  check('  v logu proč', h.log.some(t => /dobito na limit/.test(t)), true);
  check('na 80 %, ale pořád bere → drží', !!(await beh('fast', 80, 5000)).state.wbRucne, true);
  check('GREEN bez slunce pod limitem → drží', !!(await beh('green', 65, 0)).state.wbRucne, true);
  check('ruční STOP drží i na limitu', !!(await beh('stop', 80, 0, 3)).state.wbRucne, true);
}

nadpis('4) Léto: režim podle odhadu výroby');
{
  // 60 → 80 % = 18 kWh ze sítě
  const h = build({ now: zitra('10:00'), soc: 60, fve: 25 });
  const krok = async fve => { h.fve = fve; await h.api.evRizeni(h.ted()); return h.api.evTarget().mode; };
  check('slunce stačí → GREEN', await krok(25), 'green');
  check('nestačí → ECO v NT', await krok(10) + ' ' + h.api.evTarget().proc, 'eco leto-eco');
  check('  kolem hranice necvaká', [await krok(19), await krok(17), await krok(20)].join(), 'eco,eco,eco');
  check('  s rezervou zpátky GREEN', await krok(22), 'green');
  check('  wallbox dostal jen změny', h.prikazy.join(), 'green,eco,green');
  const vt = build({ now: zitra('12:15'), soc: 60, fve: 5 });
  await vt.api.evRizeni(vt.ted());
  check('ve VT jen přebytek (GREEN)', vt.api.evTarget().mode, 'green');
  const noc = build({ now: zitra('22:00'), soc: 60, fve: 5 });
  noc.state.weather.sunsetMs = noc.ted() - H;
  await noc.api.evRizeni(noc.ted());
  check('v noci čeká (GREEN)', noc.api.evTarget().mode, 'green');
  const bez = build({ now: zitra('10:00'), soc: 60, fve: null });
  await bez.api.evRizeni(bez.ted());
  check('bez odhadu výroby GREEN', bez.api.evTarget().mode, 'green');
}

nadpis('4a) Výhled nabíjení na 24 h');
{
  const kdy = (h, t0) => h.api.evPayload().vyhled.map(x => [(x.od - t0) / MIN, Math.round((x.do - t0) / MIN), x.mode].join(':')).join(' ');
  // 18:00, 50 → 80 % = 27 kWh = 147 min; 19–20 je VT
  const t0 = zitra('18:00');
  check('zima: přeruší se ve VT, skončí na limitu', kdy(build({ now: t0, soc: 50, zima: true }), t0), '0:60:fast 120:207:fast');
  const rez = (h, t0) => h.api.evPayload().rezimy.map(x => [(x.od - t0) / H, (x.do - t0) / H, x.mode].join(':')).join(' ');
  check('odhad režimu běží dál i po dobití', rez(build({ now: t0, soc: 80, zima: true }), t0), '0:1:fast 1:2:stop 2:14:fast 14:15:stop 15:18:fast 18:19:stop 19:21:fast 21:22:stop 22:24:fast');
  check('  i bez připojeného auta', rez(build({ now: t0, soc: null, zima: true, status: 0 }), t0).startsWith('0:1:fast 1:2:stop'), true);
  check('  léto GREEN celý den', rez(build({ now: t0, soc: 70 }), t0), '0:24:green');
  check('nabito → nic, i když má plán do 100 %', kdy(build({ now: t0, soc: 80, zima: true, cesta: t0 + 10 * H }), t0), '');
  check('auto není připojené → nic', kdy(build({ now: t0, soc: 50, zima: true, status: 0 }), t0), '');
  const r = build({ now: t0, soc: 50, zima: true }); r.state.wbRucne = { mode: 'fast', zdroj: 'appka', od: t0 };
  check('ručně FAST jede i přes VT', kdy(r, t0), '0:147:fast');
  r.state.wbRucne.mode = 'stop';
  check('ručně STOP → nic', kdy(r, t0), '');
  // Léto v 10:00, slunce 5:00–21:00: GREEN jen 7:00–19:00
  const d = zitra('10:00'), l = build({ now: d, soc: 60 });
  l.state.weather = { sunriseMs: d - 5 * H, sunsetMs: d + 11 * H };
  const v = l.api.evPayload().vyhled;
  check('léto: GREEN do limitu', v.length + ' ' + v[0].mode + ' ' + (v[0].do <= d + 9 * H), '1 green true');
}

nadpis('4a2) Zvednutý limit v autě → režim se pošle znovu');
{
  const h = build({ now: zitra('22:00'), soc: 70, zima: true, limit: 70 });
  await h.api.evRizeni(h.ted());
  h.state.wallbox = { ...h.state.wallbox, mode: 'stop', status: 3 };   // dobito, wallbox spadl do STOP
  await h.api.evRizeni(h.ted());
  check('beze změny limitu nic neposílá', h.prikazy.join(), 'fast');
  h.limit = 80;
  await h.api.evRizeni(h.ted()); await h.api.evRizeni(h.ted());
  check('70 → 80 %: FAST znovu, jednou', h.prikazy.join(), 'fast,fast');
  h.limit = 70;
  await h.api.evRizeni(h.ted());
  check('snížení nic neposílá', h.prikazy.join(), 'fast,fast');
}

nadpis('4a3) Má nabíjet, ale nebere → upozornění');
{
  const jed = async (h, min) => { for (let m = 0; m < min; m += 2) { await h.api.evRizeni(h.ted()); h.posun(2 * MIN); } };
  const h = build({ now: zitra('22:00'), soc: 50, zima: true, limit: 80 });
  h.w = 11000; await jed(h, 40);
  h.prikazy.length = 0;
  check('nabíjí → ticho', h.push.length, 0);
  h.w = 0; await jed(h, 16);
  check('15 min pauza → ještě ticho', h.push.length, 0);
  await jed(h, 60);
  check('přes 20 min → jedno upozornění', h.push.length + ' ' + h.push[0], '1 Baterie 50 %, limit 80 %, wallbox je ve FAST, ale auto nebere proud.');
  check('  předtím to zkusí sama: FAST, STOP + FAST, FAST a dost', h.prikazy.join(), 'fast,stop,fast,fast');
  check('  na kartě i v Logu problémů', !!h.api.evPayload().chyba + ' ' + h.problemy.join(), 'true i5-nabijeni');
  h.w = 11000; await jed(h, 4);
  check('  rozjede se → zmizí', h.api.evPayload().chyba + ' ' + h.problemy.join(), 'null i5-nabijeni,i5-nabijeni ok');
  const r = build({ now: zitra('22:00'), soc: 50, zima: true, limit: 80 });
  r.state.wbRucne = { mode: 'fast', od: r.ted(), zdroj: 'appka' }; r.state.wbLastTarget = 'fast'; await jed(r, 18);
  check('ručně → appka nic neposílá', r.prikazy.length, 0);
  const a = build({ now: zitra('22:00'), soc: 50, zima: true, limit: 80 });
  await jed(a, 4);
  a.state.bmwHodnotyEv = { 'vehicle.drivetrain.electricEngine.charging.status': { v: 'CHARGINGERROR', t: a.ted() } };
  await jed(a, 6);
  check('auto hlásí chybu → nečeká 20 min', a.push.length + ' ' + /Auto hlásí chybu/.test(a.push[0]), '1 true');
  for (const [co, o] of [['ve VT', { now: zitra('19:00') }], ['na limitu', { soc: 79 }], ['bez limitu z auta', { limit: null }], ['odpojené', { status: 0 }], ['léto GREEN', { zima: false, soc: 60 }]]) {
    const t = build({ now: zitra('22:00'), soc: 50, zima: true, limit: 80, ...o });
    await jed(t, 50);
    check('  ' + co + ' → ticho', t.push.length, 0);
    check('    a nic se neposílá znovu', t.prikazy.length, 1);
  }
}

nadpis('4a4) Procenta na kartě: napřed z auta');
{
  const t0 = zitra('22:00'), h = build({ now: t0, soc: 50, socT: t0 });
  h.state.wallboxHistory = Array.from({ length: 31 }, (_, i) => ({ t: t0 + i * 2 * MIN, w: 10800 }));
  const p = () => { const x = h.api.evPayload(); return x.soc + ' ' + x.socOdhad; };
  h.posun(8 * MIN);
  check('8 min starý údaj z auta platí', p(), '50 false');
  h.posun(22 * MIN);
  check('půl hodiny mlčí → dopočet', p(), '56 true');
  h.state.wallboxHistory = [{ t: t0, w: 0 }, { t: t0 + 29 * MIN, w: 0 }];
  check('nenabíjí se → starší údaj z auta není odhad', p(), '50 false');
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
  // Údaj z dotazu může být hodinu starý — počítá se od času měření, ne od doručení
  const t0 = zitra('22:00');
  const h = build({ now: t0, soc: 50, socT: t0 - 60 * MIN });
  h.state.wallboxHistory = Array.from({ length: 31 }, (_, i) => ({ t: t0 - 60 * MIN + i * 2 * MIN, w: 10800 }));
  check('hodinu starý údaj + 10,8 kWh = 62 %', Math.round(h.api.evSocOdhad().pct), 62);
  h.limit = 60; h.w = 11000;
  check('dopočet nepřeleze limit v autě, dokud nabíjí (59 %, není nabito)', h.api.evSocOdhad().pct + ' ' + h.api.evPayload().nabito, '59 false');
  h.w = 0;
  check('  dobito → limit', h.api.evSocOdhad().pct, 60);
}

konec();
})();
