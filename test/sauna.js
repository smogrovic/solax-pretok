// Ověření: sauna sráží bazén a solinátor, drží je 30 min po dotopení, počítá denní
// spotřebu a po dvou hodinách topení upozorní.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('sauna');

const MIN = 60000, H = 60 * MIN;

// Kus serveru se saunou (konstanty bereme z hlavičky souboru)
const KONST = between('const SAUNA_DEVICE_ID', 'const SAUNA_DAYS_MAX = 7;') + '\nconst SAUNA_DAYS_MAX = 7;';
const CODE = KONST + '\n'
  + fn('function saunaLimitW() { return state.saunaLimitW; }').replace(/^.*$/m, m => m) + '\n'
  + 'function saunaHoldMs() { return state.saunaHoldMin * 60000; }\n'
  + fn('function saunaTopi() {') + '\n'
  + fn('function saunaBlokuje() {') + '\n'
  + fn('function saunaPayload() {') + '\n'
  + fn('function saunaOmyl(now) {') + '\n'
  + fn('function saunaTopeniZaloha() {') + '\n' + fn('function saunaTopeniObnov(') + '\n'
  + fn('function updateSauna(powerW) {') + '\n'
  + 'const SAUNA_ALERT_NATOP_MS = 20 * 60000;\n'
  + fn('function saunaKamnaZapnuta(now = Date.now()) {') + '\n'
  + fn('function checkSaunaForgotten() {') + '\n'
  + fn('function saunaOznameniZrus() {') + '\n'
  + fn('function recordSaunaDay(w, dtH) {') + '\n'
  // Měření nahřívání visí na týchž hranách odběru, takže patří do téže sady
  + between('// ---------- Měření nahřívání sauny ----------',
            '// ---------- Připomínky ----------');

// K sauně patří i to, co na ni reaguje: vypínání relé a udržovací ON
const CODE2 = CODE + '\n'
  + fn('async function enforceSaunaOff() {') + '\n'
  + 'const RELAY_AUTO_OFF_MS = 15 * 60 * 1000;\n'
  + between('const KEEPALIVE_KEYS', 'async function sendKeepalive') + '\n'
  + fn('async function sendKeepalive() {');

function build({ prah = 500, drzeni = 30, pool = false, solinator = false,
                 venku = 8, huum = { temperature: 22, targetTemperature: 79 } } = {}) {
  let now = Date.UTC(2026, 6, 15, 14, 0, 0);
  const log = [], pushes = [], broadcasts = [], povely = [], ulozeni = [];
  const state = {
    sauna: { powerW: null, fetchedAt: null, since: 0, alertAt: 0, error: null },
    saunaLimitW: prah,
    saunaHoldMin: drzeni,
    saunaBlockUntil: 0,
    saunaDays: [],
    saunaNahrev: { bezici: null, zaznamy: [] },
    saunaZapnuto: { od: 0, naposledy: 0 },
    weather: { tempC: venku, vitrMs: 3.5, srazkyMm: 0, fetchedAt: new Date(now).toISOString() },
    huum: huum === null ? {} : huum,
    devices: {
      pool: pool === null ? { online: true, isOn: null } : { online: true, isOn: pool },
      solinator: solinator === null ? { online: true, isOn: null } : { online: true, isOn: solinator },
      shelly: { online: true, isOn: true }
    }
  };
  const env = { SAUNA_DEVICE_ID: 'abc', SAUNA_ON_W: String(prah) };
  const api = new Function(
    'process', 'state', 'SHELLY_AUTH_KEY', 'SHELLY_SERVER_URI', 'cerstve', 'addLog',
    'sendPushToAll', 'broadcast', 'pragueDateString', 'fmtDur', 'autoSet', 'DEVICES',
    'setShellyState', 'Date', 'storeNahrevUloz',
    CODE2 + '\n; return { saunaTopeniZaloha, saunaTopeniObnov, saunaTopi, saunaBlokuje, saunaPayload, updateSauna, recordSaunaDay,'
          + ' enforceSaunaOff, sendKeepalive, noteCmd, lastCmd, saunaLimitW, saunaHoldMs,'
          + ' SAUNA_ON_W, SAUNA_HOLD_MIN, SAUNA_ALERT_MS, SAUNA_ALERT_AGAIN_MS, SAUNA_DAYS_MAX, saunaEnabled,'
          + ' nahrevStart, nahrevVzorek, nahrevKonec, nahrevObnov, NAHREV_PRAHY, pocasiSrazky, nahrevCil, nahrevCilZdrojNastav,'
          + ' odhadNabehu, saunaOdhad, SAUNA_TERMOSTAT,'
          + ' NAHREV_BODU_MAX, NAHREV_STROP_MS, saunaZapnutoTopi, saunaZapnutoKontrola,'
          + ' saunaZapnutoObnov, SAUNA_ZAPNUTO_RESET_MS };'
  )(
    { env }, state, 'key', 'shelly-x.cloud',
    ts => !!ts && now - new Date(ts).getTime() <= 10 * MIN,
    m => log.push(m),
    (t, b) => pushes.push(t + ' — ' + b),
    (ev, d) => broadcasts.push(ev),
    () => '2026-07-15',
    ms => `${Math.floor(ms / H)}:${String(Math.round((ms % H) / MIN)).padStart(2, '0')}`,
    async (key, turn, duvod, opts) => {
      povely.push({ key, turn, duvod, force: !!(opts && opts.force) });
      state.devices[key] = { ...state.devices[key], isOn: turn === 'on' };
      return true;
    },
    { pool: { serverUri: 'u', deviceId: 'p' }, solinator: { serverUri: 'u', deviceId: 's' },
      shelly: { serverUri: 'u', deviceId: 'b' } },
    async (uri, id, turn) => { povely.push({ key: 'keepalive_' + id, turn }); },
    class extends Date {
      constructor(...a) { super(...(a.length ? a : [now])); }
      static now() { return now; }
    },
    async () => { ulozeni.push(now); }
  );
  return {
    api, state, log, pushes, broadcasts, povely, ulozeni,
    posun: min => { now += min * MIN; },
    get now() { return now; }
  };
}

(async () => {
nadpis('1) Práh a semafor');
{
  const h = build();
  check('výchozí práh je 500 W', h.api.SAUNA_ON_W, 500);
  check('výchozí okno po dotopení je 30 min', h.api.SAUNA_HOLD_MIN, 30);
  h.api.updateSauna(120);
  check('malý odběr saunu nezapne', h.api.saunaTopi(), 'false');
  check('  a nic neblokuje', h.api.saunaBlokuje(), 'false');
  h.api.updateSauna(6000);
  check('6 kW = topí', h.api.saunaTopi(), 'true');
  check('  a blokuje bazén se solinátorem', h.api.saunaBlokuje(), 'true');
  check('  do logu se to zapíše', /Sauna: topí .* bazén a solinátor jdou dolů/.test(h.log.join('|')), 'true');
  check('  appka se to dozví hned', h.broadcasts.includes('sauna'), 'true');
  h.api.updateSauna(500);
  check('přesně na prahu ještě netopí', h.api.saunaTopi(), 'false');
}
{
  const h = build({ prah: 2000 });
  h.api.updateSauna(1500);
  check('práh jde nastavit z prostředí', h.api.saunaTopi(), 'false');
  h.api.updateSauna(2500);
  check('  nad ním se topí', h.api.saunaTopi(), 'true');
}

nadpis('2) Po dotopení se drží ještě půl hodiny');
{
  const h = build();
  h.api.updateSauna(6000);
  h.posun(10); h.api.updateSauna(50);
  check('deset minut po poklesu pořád drží', h.api.saunaBlokuje(), 'true');
  check('  ale netopí', h.api.saunaTopi(), 'false');
  h.posun(19); h.api.updateSauna(50);
  check('po 29 min ještě drží', h.api.saunaBlokuje(), 'true');
  h.posun(2); h.api.updateSauna(50);
  check('po 31 min je konec', h.api.saunaBlokuje(), 'false');
  check('  a je o tom řádek v logu', /dotopeno/.test(h.log.join('|')), 'true');
  check('  topení se uzavřelo', h.state.sauna.since, 0);
}
{
  const h = build();
  h.api.updateSauna(6000);
  h.posun(15); h.api.updateSauna(80);    // termostat vypnul mezi nátopy
  h.posun(5); h.api.updateSauna(6000);   // a zase zatopil
  check('nátop mezi pauzami okno prodlouží', h.api.saunaBlokuje(), 'true');
  h.posun(25); h.api.updateSauna(0);
  check('  a počítá se od posledního nátopu', h.api.saunaBlokuje(), 'true');
  check('  topení pořád běží (jedno sezení)', h.state.sauna.since > 0, 'true');
}

nadpis('2b) Omylem zapnutá sauna (do 2 min) bazén nedrží');
{
  const h = build();
  h.api.updateSauna(6000);
  check('krátké zapnutí bazén shodí', h.api.saunaBlokuje(), 'true');
  h.posun(2); h.api.updateSauna(0);
  check('vypnutí hned dalším čtením blokaci pustí', h.api.saunaBlokuje(), 'false');
  check('  topení se uzavřelo', h.state.sauna.since, 0);
  check('  a v logu je proč', /jen krátce zapnutá \(120 s\)/.test(h.log.join('|')), 'true');
  check('  nahřívání se zapsalo jako bliknutí', h.state.saunaNahrev.zaznamy.length === 1 && h.state.saunaNahrev.zaznamy[0].kratke, 'true');
}
{
  const h = build();
  h.api.updateSauna(6000);
  h.posun(2); h.api.updateSauna(6000);   // dvě čtení nad prahem = topila aspoň 2 min
  h.posun(2); h.api.updateSauna(0);
  check('topila přes 2 min → drží jako dřív', h.api.saunaBlokuje(), 'true');
  h.posun(27); h.api.updateSauna(0);
  check('  29 min po posledním nátopu pořád drží', h.api.saunaBlokuje(), 'true');
  h.posun(2); h.api.updateSauna(0);
  check('  pak konec', h.api.saunaBlokuje(), 'false');
}
{
  const h = build();
  h.api.updateSauna(6000);
  h.posun(2); h.api.updateSauna(null);
  check('měřák mlčí → nic se nepouští', h.api.saunaBlokuje(), 'true');
  h.posun(2); h.api.updateSauna(0);
  check('  a vypadlé čtení = nevíme, jak dlouho topila → drží', h.api.saunaBlokuje(), 'true');
}
{
  const h = build();
  h.api.updateSauna(6000);
  h.posun(3); h.api.updateSauna(0);
  check('vypnutí se zpožděním do 3 min (fronta dotazů) ještě pustí', h.api.saunaBlokuje(), 'false');
}
{
  // Horká sauna znovu zapnutá: termostat cvakne do minuty, ale kamna jsou pořád zapnutá
  const h = build();
  h.state.huum.heating = true;
  h.api.updateSauna(6000);
  h.posun(2); h.api.updateSauna(0);
  check('kamna pořád zapnutá (jen termostat) → drží', h.api.saunaBlokuje(), 'true');
  h.state.huum.heating = false;
  h.posun(2); h.api.updateSauna(0);
  check('  a vypnutí kamen po delší době už omyl není', h.api.saunaBlokuje(), 'true');
}
{
  // Rychlá cesta ze Shelly zapíše začátek dřív, než ho vidí poller
  const h = build();
  h.state.sauna.since = h.now;
  h.state.saunaBlockUntil = h.now + 30 * MIN;
  h.posun(1.5); h.api.updateSauna(0);
  check('rychlá cesta a hned vypnuto → pustí', h.api.saunaBlokuje(), 'false');
  const h2 = build();
  h2.state.sauna.since = h2.now;
  h2.state.saunaBlockUntil = h2.now + 30 * MIN;
  h2.posun(1.5); h2.api.updateSauna(6000);
  h2.posun(2); h2.api.updateSauna(0);
  check('rychlá cesta a topení ještě po 1,5 min → pustí (pod 2 min)', h2.api.saunaBlokuje(), 'false');
  const h3 = build();
  h3.state.sauna.since = h3.now;
  h3.state.saunaBlockUntil = h3.now + 30 * MIN;
  h3.posun(2); h3.api.updateSauna(6000);
  h3.posun(2); h3.api.updateSauna(0);
  check('rychlá cesta a topení ještě po 2 min → drží', h3.api.saunaBlokuje(), 'true');
}

nadpis('3) Hlídání zapomenuté sauny');
{
  // Upozornění pro všechny (červený box na iPadu) — stejné funkce jako na serveru
  const oz = [];
  globalThis.oznameniNastav = (text, now) => { h.state.oznameni = { id: 'o_' + oz.length, text, od: now }; oz.push(text); return { ok: true }; };
  globalThis.oznameniZrus = id => { if (h.state.oznameni && h.state.oznameni.id === id) h.state.oznameni = null; };
  const h = build();
  h.state.oznameni = null;
  h.api.updateSauna(6000);
  h.posun(179); h.api.updateSauna(6000);
  check('po 2:59 se ještě mlčí', h.pushes.length, 0);
  h.posun(2); h.api.updateSauna(6000);
  check('po třech hodinách přijde hláška', h.pushes.length, 1);
  check('  a je o saune', /Sauna pořád topí/.test(h.pushes[0]), 'true');
  h.posun(28); h.api.updateSauna(6000);
  check('za 28 min se neopakuje', h.pushes.length, 1);
  check('  ani červené upozornění (3:29)', h.state.oznameni, 'null');
  h.posun(3); h.api.updateSauna(6000);
  check('po 30 min znovu', h.pushes.length, 2);
  check('po 3:30 červené upozornění pro iPad', /Sauna topí už 3:3\d h/.test(h.state.oznameni && h.state.oznameni.text), true);
  h.posun(31); h.api.updateSauna(6000);
  check('další po dalších 30 min', h.pushes.length, 3);
  check('  upozornění jen jednou', oz.length, 1);
  h.posun(31); h.api.updateSauna(0);
  check('po dotopení je klid', h.state.sauna.alertAt, 0);
  check('  a červené upozornění zmizí samo', h.state.oznameni, 'null');
  h.api.updateSauna(6000);
  h.posun(181); h.api.updateSauna(6000);
  check('další topení hlídá znovu od nuly', h.pushes.length, 4);
  // Ruční zpráva, která už svítí, se nepřepíše ani nesmaže
  h.state.oznameni = { id: 'o_rucni', text: 'Večeře', od: 1 };
  h.posun(40); h.api.updateSauna(6000);
  check('ruční zprávu sauna nepřepíše', h.state.oznameni.id, 'o_rucni');
  h.posun(31); h.api.updateSauna(0);
  check('  ani po dotopení nesmaže', h.state.oznameni && h.state.oznameni.id, 'o_rucni');
  delete globalThis.oznameniNastav; delete globalThis.oznameniZrus;
}
{
  // Skutečnost z 22. 11.: poslední nátop ve 2:35, blokace bazénu doběhla až 3:05 —
  // ve 3:00 přišlo „pořád topí", i když sauna jen chladla
  const h = build();
  h.api.updateSauna(6000);
  for (let t = 0; t < 155; t += 5) { h.posun(5); h.api.updateSauna(6000); }
  for (let t = 0; t < 28; t += 2) { h.posun(2); h.api.updateSauna(30); }
  check('vypnutá kamna, jen dobíhá blokace → bez hlášky', h.pushes.length, 0);
  check('  topení (blokace) přitom pořád běží', h.state.sauna.since > 0, 'true');
}
{
  // Termostat u horké sauny: pauza 18 min, kamna dál zapnutá → hlásí se
  const h = build();
  h.api.updateSauna(6000);
  for (let t = 0; t < 165; t += 5) { h.posun(5); h.api.updateSauna(6000); }
  h.posun(16); h.api.updateSauna(30);
  check('pauza termostatu (bez HUUM) se bere jako zapnutá kamna', h.pushes.length, 1);
}
{
  // HUUM rozhoduje, když je čerstvý: kamna vypnutá → nic, i kdyby odběr chvíli běžel
  const oz = [];
  globalThis.oznameniNastav = (text, now) => { h.state.oznameni = { id: 'o_' + oz.length, text, od: now }; oz.push(text); return { ok: true }; };
  globalThis.oznameniZrus = id => { if (h.state.oznameni && h.state.oznameni.id === id) h.state.oznameni = null; };
  const h = build();
  h.state.oznameni = null;
  h.state.huum.heating = true;
  h.api.updateSauna(6000);
  for (let t = 0; t < 215; t += 5) { h.posun(5); h.state.huum.fetchedAt = new Date(h.now).toISOString(); h.api.updateSauna(6000); }
  check('HUUM zapnutá → po 3:35 push i červené upozornění', h.pushes.length >= 1 && !!h.state.oznameni, 'true');
  const pred = h.pushes.length;
  h.state.huum.heating = false;
  h.posun(1); h.state.huum.fetchedAt = new Date(h.now).toISOString(); h.api.updateSauna(30);
  check('  HUUM vypnutá → červené upozornění zmizí hned', h.state.oznameni, 'null');
  h.posun(40); h.state.huum.fetchedAt = new Date(h.now).toISOString(); h.api.updateSauna(30);
  check('  a další push už nepřijde', h.pushes.length, pred);
  delete globalThis.oznameniNastav; delete globalThis.oznameniZrus;
}

nadpis('4) Denní spotřeba');
{
  const h = build();
  h.api.recordSaunaDay(6000, 0.1);          // 6 kW po 6 min
  h.api.recordSaunaDay(6000, 0.1);
  const den = h.state.saunaDays[0];
  check('sčítá se kWh', Math.round(den.wh), 1200);
  check('  i doba topení (min)', Math.round(den.ms / MIN), 12);
  h.api.recordSaunaDay(100, 0.1);           // klidový odběr pod prahem
  check('klidový odběr se počítá do kWh', Math.round(h.state.saunaDays[0].wh), 1210);
  check('  ale ne do doby topení', Math.round(h.state.saunaDays[0].ms / MIN), 12);
  check('drží se sedm dní', h.api.SAUNA_DAYS_MAX, 7);
  for (let i = 0; i < 9; i++) h.state.saunaDays.push({ d: '2026-07-0' + i, wh: 1, ms: 1 });
  h.api.recordSaunaDay(1000, 0.1);
  check('  starší dny vypadnou', h.state.saunaDays.length, 7);
}

nadpis('5) Vypínání relé a udržovací ON');
{
  const h = build({ pool: true, solinator: true });
  h.api.updateSauna(6000);
  await h.api.enforceSaunaOff();
  const off = h.povely.filter(p => p.turn === 'off');
  check('bazén i solinátor dostanou OFF', off.map(p => p.key).join(','), 'pool,solinator');
  check('  a jde to natvrdo (přebije ruční zásah)', off.every(p => p.force), 'true');
  check('  s důvodem v logu', off[0].duvod, 'sauna topí');
}
{
  const h = build({ pool: null, solinator: false });   // stav bazénu neznámý
  h.api.updateSauna(6000);
  await h.api.enforceSaunaOff();
  check('neznámý stav se taky srazí', h.povely.some(p => p.key === 'pool' && p.turn === 'off'), 'true');
  check('  ale co je prokazatelně vypnuté, se neřeší', h.povely.some(p => p.key === 'solinator'), 'false');
}
{
  const h = build({ pool: true, solinator: true });
  h.api.updateSauna(20);                 // sauna netopí
  await h.api.sendKeepalive();
  const ka = h.povely.filter(p => p.key.startsWith('keepalive_'));
  check('bez sauny chodí udržovací ON normálně', ka.length >= 2, 'true');
}
{
  const h = build({ pool: true, solinator: true });
  h.state.devices.pool.isOn = true;      // appka si ještě myslí, že bazén běží
  h.state.devices.solinator.isOn = true;
  h.api.updateSauna(6000);               // skript je zrovna shodil, appka to neví
  h.povely.length = 0;
  await h.api.sendKeepalive();
  const ka = h.povely.filter(p => p.key.startsWith('keepalive_'));
  check('během sauny se udržovací ON neposílá', ka.map(p => p.key).join(','), 'keepalive_b');
  check('  (bojler ho dostane dál)', ka.length, 1);
}

nadpis('6) Nastavitelné meze');
{
  const h = build({ prah: 2500, drzeni: 45 });
  h.api.updateSauna(2000);
  check('pod nastaveným prahem netopí', h.api.saunaTopi(), 'false');
  h.api.updateSauna(3000);
  check('nad ním topí', h.api.saunaTopi(), 'true');
  h.posun(40); h.api.updateSauna(0);
  check('okno drží 45 min podle nastavení', h.api.saunaBlokuje(), 'true');
  h.posun(6); h.api.updateSauna(0);
  check('  a pak skončí', h.api.saunaBlokuje(), 'false');
  check('meze jdou do appky', `${h.api.saunaPayload().limitW}/${h.api.saunaPayload().holdMin}`, '2500/45');
}
{
  const h = build();
  h.state.saunaLimitW = 1200;            // jiný práh za běhu
  h.api.updateSauna(1000);
  check('změna prahu platí hned', h.api.saunaTopi(), 'false');
  h.api.recordSaunaDay(1000, 1);
  check('  a počítá se podle ní i doba topení', h.state.saunaDays[0].ms, 0);
}

nadpis('7) Když měřák mlčí');
{
  const h = build();
  h.api.updateSauna(6000);
  h.api.updateSauna(null);
  check('bez dat se netvrdí, že topí', h.api.saunaTopi(), 'false');
  check('  ale blokace z posledního nátopu doběhne', h.api.saunaBlokuje(), 'true');
  check('  a je o tom chyba ve stavu', /neodpověděl/.test(h.state.sauna.error), 'true');
  h.posun(31); h.api.updateSauna(null);
  check('po půl hodině se bazén může vrátit', h.api.saunaBlokuje(), 'false');
}

nadpis('Měření nahřívání — počasí, dveře, příkon');
{
  // Počasí, které se nepodařilo stáhnout, se nesmí zapsat jako dnešní
  const h = build({ venku: 8 });
  h.state.weather.fetchedAt = new Date(h.now - 3 * 3600000).toISOString();
  h.api.updateSauna(6000);
  const b = () => h.state.saunaNahrev.bezici;
  check('staré počasí se na startu nezapíše', b().venkuC, 'null');
  check('  ani vítr', b().vitrMs, 'null');
  check('  ani do bodu', 'venkuC' in b().body[0], false);
  check('srážky ze starého počasí: null v hlavičce', b().srazkyMm, 'null');
  check('  i v bodě (klíč je, hodnota null)', 'srazkyMm' in b().body[0] && b().body[0].srazkyMm === null, true);
  // Zpátky čerstvé a dveře otevřené
  h.state.weather = { tempC: 5, vitrMs: 6, srazkyMm: 1.2, fetchedAt: new Date(h.now).toISOString() };
  h.state.huum.doorClosed = false;
  h.posun(2); h.api.nahrevVzorek(40, h.now);
  const bod = b().body[b().body.length - 1];
  check('čerstvé počasí jde do bodu', bod.venkuC + '/' + bod.vitrMs + '/' + bod.srazkyMm, '5/6/1.2');
  // Čerstvé počasí, ale hodinový údaj o srážkách chybí → null, ne 0
  h.state.weather.srazkyMm = null;
  h.posun(1); h.api.nahrevVzorek(42, h.now);
  check('chybějící srážky v čerstvém počasí = null', b().body[b().body.length - 1].srazkyMm, 'null');
  h.state.weather.srazkyMm = 1.2;
  check('otevřené dveře se poznamenají', bod.otevreno, true);
  h.state.huum.doorClosed = true;
  h.posun(2); h.api.nahrevVzorek(45, h.now);
  check('zavřené dveře bez poznámky', 'otevreno' in b().body[b().body.length - 1], false);
  h.state.weather.tempC = 3;
  const zaznam = b();
  h.api.nahrevKonec(h.now);
  check('na konci se zapíše venkovní teplota', zaznam.venkuKonecC, 3);
}

nadpis('Srážky z OpenWeatherMap');
{
  const h = build();
  const sr = h.api.pocasiSrazky;
  check('déšť za hodinu', sr({ rain: { '1h': 0.84 } }), 0.8);
  check('déšť + sníh se sečtou', sr({ rain: { '1h': 0.5 }, snow: { '1h': 1.2 } }), 1.7);
  check('bez srážek (pole chybí) = 0', sr({ main: { temp: 5 } }), 0);
  check('jen tříhodinový údaj = null', sr({ rain: { '3h': 2 } }), 'null');
  check('hlavička nese srážky při startu', (() => {
    const g = build({ venku: 8 });
    g.state.weather.srazkyMm = 2.4;
    g.api.updateSauna(6000);
    return g.state.saunaNahrev.bezici.srazkyMm;
  })(), 2.4);
  // Data, co už máme, se nesmí ztratit: staré body bez srážek zůstanou, jak byly
  const g = build({ huum: { temperature: 64, targetTemperature: 80 } });
  const T = g.now;
  const stare = { start: T - 900000000, body: [{ min: 0, c: 20, topi: true }, { min: 30, c: 70 }], prahy: {} };
  const nove = { start: T - 800000000, body: [{ min: 0, c: 21, srazkyMm: 0.3 }, { min: 30, c: 71, srazkyMm: null }], prahy: {} };
  g.api.nahrevObnov({ zaznamy: [stare, nove] }, T);
  const z = g.state.saunaNahrev.zaznamy;
  check('obnova: staré body beze změny', JSON.stringify(z[0].body), JSON.stringify(stare.body));
  check('  nové si srážky ponechají', JSON.stringify(z[1].body.map(x => x.srazkyMm)), '[0.3,null]');
}

nadpis('Měření nahřívání');
{
  // Začátek se bere z odběru i ze stisku ON. Z odběru proto, že sauna jde pustit
  // i z appky HUUM nebo z panelu na kamnech — a odběr je fyzická pravda.
  const h = build({ venku: 8, huum: { temperature: 22, targetTemperature: 79 } });
  h.api.updateSauna(6000);
  const b = () => h.state.saunaNahrev.bezici;
  check('odběr nad prahem založí měření', !!b(), 'true');
  check('  s důvodem', b().duvod, 'odber');
  check('  s venkovní teplotou', b().venkuC, 8);
  check('  s teplotou v sauně', b().odC, 22);
  check('  a s cílem z kamen', b().cilC, 79);
  check('  s větrem', b().vitrMs, 3.5);
  // Ke každému bodu počasí a skutečný příkon kamen — kvůli ztrátám
  check('  teplota na startu je první bod', JSON.stringify(b().body),
    '[{"min":0,"c":22,"topi":true,"cilC":79,"venkuC":8,"vitrMs":3.5,"srazkyMm":0,"w":6000}]');

  // Vzorky chodí z dotazů na kamna, po dvou minutách
  h.posun(2); h.api.nahrevVzorek(31, h.now);
  h.posun(2); h.api.nahrevVzorek(45, h.now);
  check('vzorky se sbírají', b().body.length, 3);
  check('  s časem v minutách', b().body[2].min, 4);
  check('  a drží se nejvyšší teplota', b().maxC, 45);
  check('pod prahem se práh nezapíše', Object.keys(b().prahy).length, 0);

  h.posun(14); h.api.nahrevVzorek(61, h.now);
  check('nad 60 se práh zapíše', b().prahy[60].min, 18);
  check('  i se skutečnou teplotou', b().prahy[60].c, 61);
  // Práh se zapisuje při PRVNÍM vzorku nad hranicí — jinak by čas lezl nahoru
  // s každým dalším dotazem
  h.posun(2); h.api.nahrevVzorek(64, h.now);
  check('  a další vzorek s ním nehne', b().prahy[60].min, 18);

  // Dotazy chodí po dvou minutách, takže se dá práh přeskočit. Ze zapsané
  // teploty (c: 72 u prahu 70) je to poznat.
  h.posun(8); h.api.nahrevVzorek(72, h.now);
  check('přeskočený práh se zapíše taky', b().prahy[70].min, 28);
  check('  a je vidět, že se přeskočil', b().prahy[70].c, 72);

  h.posun(10); h.api.nahrevVzorek(79, h.now);
  check('cíl je práh navíc', b().prahy.cil && b().prahy.cil.min, 38);
  check('  a 80 se nezapsalo', b().prahy[80], 'undefined');
}
{
  // Stisk ON i odběr dorazí těsně po sobě — měření se nesmí založit dvakrát
  const h = build();
  h.api.nahrevStart('appka', h.now);
  const start = h.state.saunaNahrev.bezici.start;
  h.api.updateSauna(6000);
  check('appka a odběr nezaloží dvě měření', h.state.saunaNahrev.zaznamy.length, 0);
  check('  a drží se to první', h.state.saunaNahrev.bezici.start, start);
  check('  i s jeho důvodem', h.state.saunaNahrev.bezici.duvod, 'appka');
}
{
  // Konec je tam, kde končí `since` — tedy až doběhne okno po posledním nátopu
  const h = build({ drzeni: 30 });
  h.api.updateSauna(6000);
  h.posun(20); h.api.nahrevVzorek(65, h.now);
  h.api.updateSauna(50);
  check('pokles odběru měření hned neukončí', !!h.state.saunaNahrev.bezici, 'true');
  h.posun(31); h.api.updateSauna(50);
  check('po doběhnutí okna se zapíše', h.state.saunaNahrev.zaznamy.length, 1);
  check('  a běžící už není', h.state.saunaNahrev.bezici, 'null');
  const z = h.state.saunaNahrev.zaznamy[0];
  check('  má konec', typeof z.konec, 'number');
  check('  i prahy', z.prahy[60].c, 65);
  check('  a je to v logu', h.log.some(t => /nahřívání zapsáno/.test(t)), 'true');
}
{
  // Termostat u cílové teploty cykluje. Kdyby se měření zakládalo na každý
  // náběh odběru, byla by z jednoho použití sauny desítka falešných měření.
  const h = build({ drzeni: 30 });
  h.state.huum.heating = true;           // kamna zapnutá, cvaká jen termostat
  h.api.updateSauna(6000);
  h.posun(2); h.api.updateSauna(50);     // termostat vypnul
  h.posun(2); h.api.updateSauna(6000);   // a zase zapnul
  h.posun(2); h.api.updateSauna(50);
  h.posun(2); h.api.updateSauna(6000);
  check('cyklování termostatu nevyrobí další měření', h.state.saunaNahrev.zaznamy.length, 0);
  check('  pořád běží to jedno', !!h.state.saunaNahrev.bezici, 'true');
}
{
  // Krátké bliknutí odběru není nahřívání — ale nic se nemaže, jen se označí
  const h = build({ drzeni: 30, huum: {} });
  h.api.updateSauna(6000);
  h.posun(31); h.api.updateSauna(50);
  h.posun(31); h.api.updateSauna(50);
  check('bliknutí bez vzorků se zapíše jako bliknutí', h.state.saunaNahrev.zaznamy.map(z => z.kratke).join(','), 'true');
}
{
  // Zapomenutá sauna by jinak sbírala vzorky do nekonečna
  const h = build();
  h.api.updateSauna(6000);
  h.posun(20); h.api.nahrevVzorek(65, h.now);
  h.posun(4 * 60 + 1); h.api.nahrevVzorek(70, h.now);
  check('po čtyřech hodinách se měření uzavře', h.state.saunaNahrev.zaznamy.length, 1);
  check('  a běžící končí', h.state.saunaNahrev.bezici, 'null');
  check('  pozdní vzorek se už nezapočítal',
    h.state.saunaNahrev.zaznamy[0].body.every(bd => bd.c < 70), 'true');
}
{
  const h = build();
  h.api.updateSauna(6000);
  for (let i = 0; i < h.api.NAHREV_BODU_MAX + 20; i++) {
    h.posun(1); h.api.nahrevVzorek(30 + i * 0.1, h.now);
  }
  check('vzorků se drží nejvýš strop',
    h.state.saunaNahrev.bezici.body.length, h.api.NAHREV_BODU_MAX);
}
{
  // Kamna můžou být nedostupná — měření se má založit i bez teplot
  const h = build({ venku: null, huum: {} });
  h.api.updateSauna(6000);
  const b = h.state.saunaNahrev.bezici;
  check('bez kamen se měření přesto založí', !!b, 'true');
  check('  teploty jsou prázdné, ne NaN', [b.venkuC, b.odC, b.cilC].join(','), ',,');
  check('  a křivka začíná prázdná', b.body.length, 0);
}
{
  // Nic se nemaže: každé nahřátí zůstane, dokud analýza nerozhodne jinak
  const h = build({ drzeni: 1 });
  for (let i = 0; i < 50; i++) {
    h.api.updateSauna(6000);
    h.posun(1); h.api.nahrevVzorek(40 + i, h.now);
    h.posun(3); h.api.updateSauna(50);
  }
  check('padesát nahřátí = padesát měření', h.state.saunaNahrev.zaznamy.length, 50);
  // Na desetiminutovou zálohu se nečeká — nasazení mezitím by měření ztratilo
  check('  každé se hned uloží do vlastního klíče', h.ulozeni.length, 50);
  check('  nejstarší pořád je', h.state.saunaNahrev.zaznamy[0].body[1].c, 40);
  check('  nejnovější taky', h.state.saunaNahrev.zaznamy[49].body[1].c, 89);
}
{
  // Po restartu uprostřed saunování kamna už hřála na 72 °C — takové měření o
  // nahřívání nic neříká, ale nezahodí se, jen se označí
  const h = build({ drzeni: 1, huum: { temperature: 72, targetTemperature: 76 } });
  h.api.updateSauna(6000);
  h.posun(2); h.api.nahrevVzorek(74, h.now);
  h.posun(3); h.api.updateSauna(50);
  check('teplý start se zapíše', h.state.saunaNahrev.zaznamy.length, 1);
  check('  s příznakem', h.state.saunaNahrev.zaznamy[0].teplyStart, 'true');
  check('  a v logu je to vidět', h.log.some(t => /začalo už teplé/.test(t)), 'true');
  const s = build({ drzeni: 1, huum: { temperature: 30, targetTemperature: 76 } });
  s.api.updateSauna(6000);
  s.posun(2); s.api.nahrevVzorek(34, s.now);
  s.posun(3); s.api.updateSauna(50);
  check('  studený bez příznaku', s.state.saunaNahrev.zaznamy[0].teplyStart, 'undefined');
  // Bliknutí odběru bez vzorku — taky zůstane, s příznakem
  const b = build({ drzeni: 1, huum: {} });
  b.api.updateSauna(6000);
  b.posun(3); b.api.updateSauna(50);
  check('bliknutí se zapíše s příznakem', b.state.saunaNahrev.zaznamy.length + ' ' + b.state.saunaNahrev.zaznamy[0].kratke, '1 true');
}

nadpis('Model náběhu');
{
  const h = build();
  const T = Date.UTC(2026, 8, 24, 16, 0, 0);
  const o = (v, s0, c) => h.api.odhadNabehu(v, s0, c, T);
  const blizko = (x, y) => x !== null && Math.abs(x - y) <= 0.5;
  // Pevný vzorec (2. 12. 2026): rozjezd 7 + τ 108 · ln(…) − 2 min (hotovo = 2 °C pod cílem; 2. 1. 2027 o 4 min kratší), T_max = 142,5 (venku nehraje roli)
  check('venku 14,94, start 27, cíl 60 → ~41 min', blizko(o(14.94, 27, 60).minut, 41.3), 'true');
  check('venku 14,94, start 27, cíl 80 → ~71 min', blizko(o(14.94, 27, 80).minut, 71.3), 'true');
  check('venku −20, start 10, cíl 85 → ~95 min', blizko(o(-20, 10, 85).minut, 95.2), 'true');
  check('venku −20, start −20, cíl 85 → ~117 min', blizko(o(-20, -20, 85).minut, 117.2), 'true');
  check('venku 10, start 20, cíl 80 → 77,7 min', o(10, 20, 80).minut.toFixed(1), '77.7');
  check('rozjezd i dojezd se připočítají (7 + 1,8 − 2 min)', blizko(o(10, 20, 22.01).minut, 6.8), 'true');
  check('dva stupně pod cílem = hotovo', o(10, 78, 80).minut + ' ' + o(10, 78, 80).dosazitelne + ' ' + (o(10, 77, 80).minut > 0), '0 true true');
  check('těsně před hotovem pár minut, ne minus', h.api.odhadNabehu(10, 78.5, 81, T, 0).minut > 0, 'true');
  check('cíl 90 (konec stupnice) je dosažitelný', o(10, 20, 90).dosazitelne, 'true');
  check('cíl 91 je nedosažitelný (strop)', JSON.stringify(o(10, 20, 91)), '{"minut":null,"hotovoV":null,"dosazitelne":false}');
  check('venkovní teplota odhad nemění (mráz kamna nezpomalí)', o(-20, 10, 80).minut === o(20, 10, 80).minut, 'true');
  check('cíl pod startem = hned', o(10, 70, 60).minut + ' ' + o(10, 70, 60).dosazitelne, '0 true');
  check('chybí venkovní teplota → null', o(null, 20, 80), 'null');
  check('chybí start → null', o(10, undefined, 80), 'null');
  check('hotovo v = teď + minuty, na minutu', o(14.94, 27, 60).hotovoV, T + Math.round(o(14.94, 27, 60).minut) * 60000);
  // Běžící topení: odhad na cíl z kamen, nebo na prahy, když cíl chybí
  const s = build({ venku: 10, huum: { temperature: 40, targetTemperature: 80, heating: true,
    fetchedAt: new Date(h.now).toISOString() } });
  const od = s.api.saunaOdhad(s.now);
  check('při topení odhad na cíl z kamen', od.cile.map(c => c.c).join(','), '80');
  check('  ze skutečné teploty v sauně', od.tStartC, 40);
  const bezCile = build({ venku: 10, huum: { temperature: 65, heating: true, fetchedAt: new Date(h.now).toISOString() } });
  check('bez cíle prahy 60/70/80/85, jen nedosažené',
    bezCile.api.saunaOdhad(bezCile.now).cile.map(c => c.c).join(','), '70,80,85');
  const netopi = build({ venku: 10, huum: { temperature: 20, heating: false, fetchedAt: new Date(h.now).toISOString() } });
  const n = netopi.api.saunaOdhad(netopi.now);
  check('když netopí, jen vstupy a model', n.cile.length + ' ' + n.tStartC + ' ' + n.venkuC + ' ' + n.model.tau + ' ' + n.model.rozjezd + ' ' + n.model.dojezd, '0 20 10 108 7 -2');
  // Kamna už hřejí: z rozjezdu zbývá jen to, co ještě neuběhlo
  const hreje = build({ venku: 10, huum: { temperature: 40, targetTemperature: 80, heating: true,
    fetchedAt: new Date(h.now).toISOString() } });
  const bezRozjezdu = hreje.api.odhadNabehu(10, 40, 80, hreje.now, 0).minut;
  hreje.state.saunaNahrev.bezici = { start: hreje.now - 3 * MIN, body: [], prahy: {} };
  check('topí 3 min → zbývají 4 min rozjezdu (dojezd celý)', blizko(hreje.api.saunaOdhad(hreje.now).cile[0].minut, bezRozjezdu + 4), 'true');
  hreje.state.saunaNahrev.bezici.start = hreje.now - 30 * MIN;
  check('topí 30 min → rozjezd už nic', blizko(hreje.api.saunaOdhad(hreje.now).cile[0].minut, bezRozjezdu), 'true');
  const bezCidla = build({ venku: 10, huum: {} });
  check('bez teploty v sauně se bere venkovní', bezCidla.api.saunaOdhad(bezCidla.now).tStartC, 10);
}
{
  // Data pro přefitování: odC doplněné z prvního vzorku a u bodů, jestli topí
  // (kamna zapnutá — pokles odběru je termostat, ne omylem zapnutá sauna)
  const h = build({ huum: { heating: true } });
  h.api.updateSauna(6000);
  h.posun(2); h.api.nahrevVzorek(24, h.now);
  const b = h.state.saunaNahrev.bezici;
  check('chybějící odC se doplní z prvního vzorku', b.odC, 24);
  check('  bod nese, jestli kamna topí', b.body[0].topi, 'true');
  h.api.updateSauna(50);
  h.posun(2); h.api.nahrevVzorek(26, h.now);
  check('  i když netopí', b.body[1].topi, 'false');
}

nadpis('Měření nahřívání přežije nasazení');
{
  const h = build();
  const T = h.now;
  const zal = { start: T - 30 * 60000, duvod: 'appka', venkuC: 9, odC: 25, cilC: 80,
    prahy: { 60: { min: 24, c: 61 } }, body: [{ min: 0, c: 25 }, { min: 24, c: 61 }], maxC: 61 };
  const tepla = { start: T - 900000000, body: [{ min: 0.5, c: 72 }, { min: 2.5, c: 73 }], prahy: { 60: { min: 0.5, c: 72 } } };
  const studena = { start: T - 800000000, body: [{ min: 0, c: 20 }, { min: 30, c: 70 }], prahy: {} };
  check('obnova projde', h.api.nahrevObnov({ zaznamy: [tepla, studena], bezici: zal }, T), 'true');
  check('ze zálohy se vezme všechno, i teplý start', h.state.saunaNahrev.zaznamy.length, 2);
  check('  seřazené podle času', h.state.saunaNahrev.zaznamy.map(r => r.body[0].c).join(','), '72,20');
  check('rozběhnuté měření se vrátí', h.state.saunaNahrev.bezici && h.state.saunaNahrev.bezici.start, T - 30 * 60000);
  h.posun(2); h.api.nahrevVzorek(66, h.now);
  check('  a měří se dál od původního startu', h.state.saunaNahrev.bezici.body.slice(-1)[0].min, 32);
}
{
  // Server po startu uviděl odběr a založil vlastní měření dřív, než přišla záloha
  const h = build({ huum: { temperature: 64, targetTemperature: 80 } });
  const T = h.now;
  h.api.updateSauna(6000);
  h.posun(2); h.api.nahrevVzorek(71, h.now);
  const zal = { start: T - 30 * 60000, duvod: 'appka', venkuC: 9, odC: 25, cilC: 80,
    prahy: { 60: { min: 24, c: 61 } }, body: [{ min: 0, c: 25 }, { min: 24, c: 61 }], maxC: 61 };
  h.api.nahrevObnov({ zaznamy: [], bezici: zal }, h.now);
  const b = h.state.saunaNahrev.bezici;
  check('vyhraje dřívější měření ze zálohy', b.start, T - 30 * 60000);
  check('  s původní startovní teplotou', b.odC, 25);
  check('  vzorky nového se připojí s přepočtenými minutami', JSON.stringify(b.body.slice(-2)),
    '[{"min":30,"c":64,"topi":true,"cilC":80,"venkuC":8,"vitrMs":3.5,"srazkyMm":0,"w":6000},{"min":32,"c":71,"topi":true,"cilC":80,"venkuC":8,"vitrMs":3.5,"srazkyMm":0,"w":6000}]');
  check('  práh 60 zůstane z původního měření', b.prahy[60].min, 24);
  check('  práh 70 se doplní z nového', b.prahy[70].min, 32);
  check('  a maximum sedí', b.maxC, 71);
}
{
  const h = build();
  const stare = { start: h.now - 5 * 3600000, body: [{ min: 0, c: 25 }], prahy: {} };
  h.api.nahrevObnov({ zaznamy: [], bezici: stare }, h.now);
  check('měření starší než 4 h se neobnoví', h.state.saunaNahrev.bezici, 'null');
  check('bez zaznamy obnova neprojde', h.api.nahrevObnov({ bezici: stare }, h.now), 'false');
}

{
  // Sloučení: záloha nic nepřepíše a nic z ní nezmizí, i když má míň záznamů
  const h = build();
  const r = (start, n) => ({ start, body: Array.from({ length: n }, (_, i) => ({ min: i * 2, c: 20 + i })), prahy: {} });
  h.state.saunaNahrev.zaznamy = [r(1000, 3), r(3000, 3), r(5000, 3)];
  h.api.nahrevObnov({ zaznamy: [r(2000, 3), r(3000, 5)] }, h.now);
  check('záloha s méně záznamy se přesto sloučí', h.state.saunaNahrev.zaznamy.map(z => z.start).join(','), '1000,2000,3000,5000');
  check('  stejné měření jednou, to delší', h.state.saunaNahrev.zaznamy[2].body.length, 5);
  h.api.nahrevObnov({ zaznamy: [r(3000, 2)] }, h.now);
  check('  kratší verze delší nepřepíše', h.state.saunaNahrev.zaznamy[2].body.length, 5);
  h.api.nahrevObnov({ zaznamy: [] }, h.now);
  check('prázdná záloha nic nesmaže', h.state.saunaNahrev.zaznamy.length, 4);
}

nadpis('Zapnuto v');
{
  const h = build({ drzeni: 30 });
  const z = () => h.state.saunaZapnuto;
  const start = h.now;
  h.api.updateSauna(6000);
  check('první topení zapíše čas', z().od, start);
  check('  a pošle se do appky', h.broadcasts.includes('saunaZapnuto'), 'true');

  // Termostat vypíná a zapíná, ale čas prvního zapnutí se nemění
  h.posun(10); h.api.updateSauna(50);
  h.posun(5);  h.api.updateSauna(6000);
  h.posun(20); h.api.updateSauna(50);
  h.posun(5);  h.api.updateSauna(6000);
  check('cyklování termostatu ho nepřepíše', z().od, start);
  const posledni = h.now;
  check('  ale poslední topení se posouvá', z().naposledy, posledni);

  // 3 h se počítají od POSLEDNÍHO topení, ne od prvního zapnutí
  h.posun(2 * 60 + 59); h.api.updateSauna(50);
  check('2 h 59 min po posledním topení ještě drží', z().od, start);
  h.posun(2); h.api.updateSauna(50);
  check('po 3 h zmizí', z().od, 0);
  check('  i s posledním topením', z().naposledy, 0);

  const znovu = h.now + 60000;
  h.posun(1); h.api.updateSauna(6000);
  check('další topení začne nové saunování', z().od, znovu);
}
{
  // Zapnutí z kamen i z měřáku se nezaloží dvakrát
  const h = build();
  const start = h.now;
  h.api.saunaZapnutoTopi(start);
  h.posun(2); h.api.updateSauna(6000);
  check('kamna a odběr nezaloží dvě saunování', h.state.saunaZapnuto.od, start);
}
{
  // Kontrola musí běžet i bez topení — jinak by ráno svítilo včerejší zapnutí
  const h = build();
  h.api.saunaZapnutoTopi(h.now);
  h.api.saunaZapnutoKontrola(h.now + h.api.SAUNA_ZAPNUTO_RESET_MS + 1);
  check('samotná kontrola po 3 h vynuluje', h.state.saunaZapnuto.od, 0);
}
{
  // Obnova po nasazení
  const h = build();
  const now = h.now;
  check('rozbité tělo se odmítne', h.api.saunaZapnutoObnov({}, now), false);
  h.api.saunaZapnutoObnov({ od: now - 5 * 3600000, naposledy: now - 4 * 3600000 }, now);
  check('vypršelé saunování se neobnoví', h.state.saunaZapnuto.od, 0);
  h.api.saunaZapnutoObnov({ od: now - 3600000, naposledy: now - 600000 }, now);
  check('běžící se obnoví', h.state.saunaZapnuto.od, now - 3600000);
  h.api.saunaZapnutoObnov({ od: now - 7200000, naposledy: now - 600000 }, now);
  check('  a když už server něco má, nepřepíše ho', h.state.saunaZapnuto.od, now - 3600000);
}

nadpis('Cílová teplota během saunování');
{
  const h = build({ venku: 8, huum: { temperature: 22, targetTemperature: 64 } });
  h.api.nahrevCilZdrojNastav(64, 'appka', h.now);
  h.api.nahrevStart('appka', h.now);
  const b = () => h.state.saunaNahrev.bezici;
  check('při zapnutí: cíl, cíl na startu a první změna z appky', JSON.stringify([b().cilC, b().cilStartC, b().zmenyCile]),
    JSON.stringify([64, 64, [{ min: 0, cilC: 64, zdroj: 'appka' }]]));
  check('  bod nese cíl platný v tu chvíli', b().body[0].cilC, 64);
  h.posun(60); h.api.nahrevVzorek(64.5, h.now);
  check('dosažený cíl (zatím konečný) = práh cil', JSON.stringify(b().prahy.cil), JSON.stringify({ min: 60, c: 64.5 }));
  // Změna na kamnech (appka o ní neví) → manual; dřívější cíl se přesune na cil1
  h.posun(38.5);
  h.state.huum.targetTemperature = 75;
  h.api.nahrevCil(75, h.now);
  h.api.nahrevVzorek(65, h.now);
  check('změna cíle: hlavička = nový cíl, start zůstane', [b().cilC, b().cilStartC].join(' '), '75 64');
  check('  záznam změny s minutou a zdrojem', JSON.stringify(b().zmenyCile[1]), JSON.stringify({ min: 98.5, cilC: 75, zdroj: 'manual' }));
  check('  dřívější dosažený cíl je cil1, cil zatím není', JSON.stringify([b().prahy.cil1, b().prahy.cil || null]), JSON.stringify([{ min: 60, c: 64.5 }, null]));
  check('  další body nesou nový cíl', b().body[b().body.length - 1].cilC, 75);
  h.api.nahrevCil(75, h.now);
  check('  stejný cíl znovu nic nepřidá', b().zmenyCile.length, 2);
  h.posun(30); h.api.nahrevVzorek(75.2, h.now);
  check('dosažení konečného cíle = cil', b().prahy.cil.c, 75.2);
  // Časovač nastaví nový cíl → zdroj casovac; dosažený 75 → cil2
  h.api.nahrevCilZdrojNastav(80, 'casovac', h.now);
  h.posun(1); h.api.nahrevCil(80, h.now);
  check('změna z časovače se pozná, dosažený cíl → cil2', [b().zmenyCile[2].zdroj, b().prahy.cil2.c, 'cil' in b().prahy].join(' '), 'casovac 75.2 false');
  h.api.nahrevKonec(h.now);
  const z = h.state.saunaNahrev.zaznamy[h.state.saunaNahrev.zaznamy.length - 1];
  check('hotový záznam: konečný cíl, start a všechny změny', [z.cilC, z.cilStartC, z.zmenyCile.map(x => x.cilC).join('>')].join(' '), '80 64 64>75>80');
}
{
  // Cíl při startu neznámý (kamna neodpověděla) → první známý se zapíše jako startovní v min 0
  const h = build({ huum: { temperature: 22 } });
  h.api.nahrevStart('odber', h.now);
  h.posun(4); h.api.nahrevCil(70, h.now);
  const b = h.state.saunaNahrev.bezici;
  check('neznámý cíl na startu: první známý = start', JSON.stringify([b.cilStartC, b.zmenyCile]), JSON.stringify([70, [{ min: 0, cilC: 70, zdroj: 'manual' }]]));
}

nadpis('Nasazení uprostřed topení');
{
  const T = 1.8e12, z = { since: T - 95 * MIN, lastHeatAt: T - 3 * MIN, scriptAt: T - 95 * MIN, alertAt: 0, oznameniId: null, blockUntil: T + 27 * MIN };
  const po = (zal, uprav) => { const h = build(); if (uprav) uprav(h.state); h.api.saunaTopeniObnov(zal, T); return h; };
  const a = po(z);
  check('topení, skript i blokace pokračují', [T - a.state.sauna.since, T - a.state.sauna.scriptAt, a.state.saunaBlockUntil - T].map(x => x / MIN).join(' '), '95 95 27');
  check('  po prvním čtení před obnovou platí starší začátek', (T - po(z, s => { s.sauna.since = T - MIN; s.saunaBlockUntil = T + 29 * MIN; }).state.sauna.since) / MIN, 95);
  const b = po({ ...z, blockUntil: T - MIN });
  check('dotopená sauna se neoživí, čas skriptu zůstane', [b.state.sauna.since, b.state.saunaBlockUntil, (T - b.state.sauna.scriptAt) / MIN].join(' '), '0 0 95');
  check('záloha tam a zpět', JSON.stringify(a.api.saunaTopeniZaloha()), JSON.stringify(z));
  check('nesmysl nic nerozbije', po({ since: 'x', blockUntil: 9e15 }).state.sauna.since, 0);
}
konec();
})().catch(err => {
  // Bez tohohle by výjimka sadu tiše ukončila: summary by se nevypsal, návratový
  // kód by byl nula a „0 chyb" by znamenalo „nic se nedoběhlo".
  check('sada doběhla bez výjimky', err && err.stack, '(nic)');
konec();
});
