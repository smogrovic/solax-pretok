// Ověření: trvalé úložiště (Upstash). Balení dat, whitelist cest, přímé hodnoty
// a hlavně pojistka „bez načtení se neukládá" — ta chrání čtyři dny historie.
const zlib = require('zlib');
const { between, fn, findLine, LINES, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('úložiště');

// Konec bloku je Diagnostika, ne Keep-alive: mezi úložiště a start se Diagnostika
// vložila později a s ní i `app.get`, který tahle sada nemá čím nakrmit.
const CODE = between('// ---------- Trvalé úložiště', '// ---------- Diagnostika ----------');
// Skutečné pomocné funkce a konstanty odjinud ze serveru, na které záloha sahá
const konst = n => LINES[findLine(`const ${n} =`)];
const POMOCNE = [konst('PRACKY_MIN_MS'), konst('PRACKY_DNU'), konst('HODINY24_MAX'), konst('PRILET_DO_H'), konst('PUSH_REZIMY'),
  fn('function saunaTopeniZaloha('), fn('function saunaTopeniObnov('), fn('function pushZaznam(')].join('\n') + '\n';

// Server si to bere z modulu; tady to nasypeme dovnitř jako parametry.
function build({ env = {}, state: st, kv = {} } = {}) {
  const puvodni = { ...process.env };
  for (const k of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'STORE_PREFIX']) delete process.env[k];
  Object.assign(process.env, env);

  const state = st || vzorovyStav();
  const pushSubscriptions = new Map();
  const volani = [];                 // co odešlo na „Upstash"
  const posty = [];                  // co se poslalo do vlastních /restore endpointů
  const timery = [];
  const lastCmd = (st && st.__lastCmd) || {};
  const DEVICES = { pool: {}, solinator: {}, shelly: {} };
  const RELAY_AUTO_OFF_MS = 15 * 60 * 1000;
  const tahoma = {};                 // tahomaSpinace — poslední ON/OFF světel z TaHomy

  const fakeFetch = async (url, init = {}) => {
    if (String(url).includes('127.0.0.1')) {
      posty.push({ cesta: String(url).replace(/^http:\/\/127\.0\.0\.1:\d+/, ''), telo: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    volani.push({ url: String(url), init });
    if (kv.chyba) throw new Error('síť');
    // Měření sauny mají vlastní klíč (kv.nahrev), všechno ostatní jde do hlavního
    const nahrev = String(url).includes('saunaNahrev');
    if (nahrev && kv.nahrevChyba) throw new Error('síť');
    // Data o topení taky (kv.topeni)
    const topeni = String(url).includes('%3Atopeni');
    if (topeni && kv.topeniChyba) throw new Error('síť');
    if (String(url).includes('/set/')) {
      if (nahrev) kv.nahrev = init.body; else if (topeni) kv.topeni = init.body; else kv.hodnota = init.body;
      return { ok: true, json: async () => ({ result: 'OK' }) };
    }
    const v = nahrev ? kv.nahrev : (topeni ? kv.topeni : kv.hodnota);
    return { ok: true, json: async () => ({ result: v === undefined ? null : v }) };
  };

  const api = new Function(
    'state', 'zlib', 'fetch', 'pushSubscriptions', 'relayTimers', 'blindTimers',
    'airconTimers', 'blindRules', 'blindRulesAt', 'zavlahaNazvy', 'zavlahaSkryte', 'zavlahaVolbaMinut',
    'fmtPragueTime', 'broadcast', 'console', 'setInterval', 'process', 'AbortController',
    'lastCmd', 'DEVICES', 'RELAY_AUTO_OFF_MS', 'saunaTimers', 'tahomaSpinace', 'nahrevObnov', 'topeniObnov', 'NAKUP_OBLIBENE_DOPLNENI',
    'PRACKY', 'VNITRNI_KLIC', 'topeniBeziciObnov',
    POMOCNE + CODE + `\n; return { storeEnabled, storeSnapshot, storeApplyPrimo, storeEncode, storeDecode,
      storeSave, storeLoad, storeStart, storeOtisk, storePayload, STORE_POSTS, STORE_KEY, storeUlozBrzy,
      storeNahrevUloz, STORE_NAHREV_KEY, storeTopeniUloz, STORE_TOPENI_KEY,
      nactenoFlag: () => storeLoaded, lastCmd };`
  )(state, zlib, fakeFetch, pushSubscriptions, [], [], [],
    [{ id: 1, zapnuto: true, dny: [true, true, true, true, true, false, false],
       kdy: { typ: 'cas', cas: '06:15' }, cil: 'Ložnice', akce: 'up', naklopeni: null }],
    1758000000000,
    { 1: 'Trávník dole' },
    [8],
    { 1: 20 },
    () => '12:00', () => {}, { log() {}, error() {} },
    (fn, ms) => { timery.push({ fn, ms }); return 0; }, process, AbortController,
    lastCmd, DEVICES, RELAY_AUTO_OFF_MS,
    [{ id: 1, time: '18:00', teplota: 85 }], tahoma,
    // Stejné slučování jako na serveru: podle startu, nic neubere
    telo => {
      const n = state.saunaNahrev;
      const m = new Map(n.zaznamy.map(r => [r.start, r]));
      for (const r of telo.zaznamy) if (!m.has(r.start)) m.set(r.start, r);
      n.zaznamy = [...m.values()].sort((a, b) => a.start - b.start);
      return true;
    },
    telo => {
      const t = state.topeni;
      const m = new Map(t.zaznamy.map(r => [r.t, r]));
      for (const r of telo.zaznamy) if (!m.has(r.t)) m.set(r.t, r);
      t.zaznamy = [...m.values()].sort((a, b) => a.t - b.t);
      return true;
    }, 2,
    { pracka: {}, susicka: {} }, 'vnitrni', b => { state.topeni.bezici = b || null; });

  process.env = puvodni;
  return { api, state, kv, volani, posty, pushSubscriptions, timery, tahoma };
}

function vzorovyStav() {
  const t = Date.now() - 60000;
  return {
    topeni: { bezici: null, zaznamy: [] },
    autoMode: 'winter',
    sauna: {}, terminy: { karty: [] }, tvRozvrh: { miky: [] },
    tempAutoOn: 23, tempAutoOnRooms: { obyvak: 24 },
    tempAutoWinter: 21, tempAutoWinterRooms: { obyvak: 20 },
    saunaLimitW: 700, saunaHoldMin: 45,
    saunaZapnuto: { od: t - 3600000, naposledy: t },
    saunaNahrev: { bezici: null, zaznamy: [
      { start: t, konec: t + 2400000, duvod: 'odber', venkuC: 8, odC: 22, cilC: 79,
        prahy: { 60: { min: 18, c: 61 } }, body: [{ min: 0, c: 22 }, { min: 2, c: 31 }], maxC: 79 }
    ] },
    poolForce: { until: 0 },
    poolTemp: { c: 26.4, at: t, bezOd: 0 },
    away: { since: t },
    prazdniny: '2026-09-02',
    zapadDelayMin: 35,
    history: [{ t, kw: 1.2, soc: 80, pv: 3 }],
    wallboxHistory: [{ t, w: 3400 }],
    boilerHistory: [{ t, b1: 55, b2: 48 }],
    airconHistory: [{ t, temps: {}, sens: { obyvak: 23 } }],
    wbModeHistory: [{ t, mode: 'eco' }],
    log: [{ t, msg: 'něco' }],
    timeline: { shelly: [], pool: [{ from: t, to: t + 1000 }], solinator: [], wallbox: [], wbPlugged: [], sauna: [] },
    pvDays: [{ d: '2026-08-30', fcAm: 20, fcPm: 22, actual: 21 }],
    wbDays: [{ d: '2026-08-30', grid: 100, pv: 900 }],
    poolDays: [{ d: '2026-08-30', grid: 50, pv: 450 }],
    usageDays: [{ d: '2026-08-30', grid: 4000, pv: 9000 }],
    saunaDays: [{ d: '2026-08-30', wh: 8000, ms: 7200000 }],
    siteDny: [{ d: '2026-08-30', feed: 1000, imp: 2000, b1: 1500, b2: 500 }],
    zavlahaDny: [{ d: '2026-08-30', zony: { 3: 600000 } }],
    months: [{ m: '2026-08', sauna: 40000, pool: 12000, wb: 300000, dum: 500000,
               poolGrid: 4000, poolPv: 8000 }],
    tcSpotreba: { dny: [{ d: '2026-08-30', topeni: 6.4, voda: 2.1, chlazeni: 0 }], ts: t, chyba: null },
    solinator: { date: '2026-08-31', bonusMs: 3600000, boostMs: 0, carryMs: 0, disabledUntil: 0 },
    runtime: { date: '2026-08-31', ms: { shelly: 1, pool: 2, solinator: 3 }, wh: { feed: 4 }, yesterday: null },
    wbDayType: { manual: 'weekend', until: Date.now() + 3600000 },
    wbLowSoc: { until: Date.now() + 12 * 3600000 },
    wbAuto: false,
    tempAuto: { obyvak: true, loznice: false, elenka: false, miky: false },
    manualHold: {},
    assistantLog: []
  };
}

const UPSTASH = { UPSTASH_REDIS_REST_URL: 'https://fake.upstash.io/', UPSTASH_REDIS_REST_TOKEN: 'tok' };

nadpis('1) Zapnutí');
{
  check('bez proměnných je úložiště vypnuté', build().api.storeEnabled, false);
  check('se samotnou URL taky', build({ env: { UPSTASH_REDIS_REST_URL: 'https://x' } }).api.storeEnabled, false);
  check('s URL i tokenem se zapne', build({ env: UPSTASH }).api.storeEnabled, true);
  check('klíč má výchozí prefix', build({ env: UPSTASH }).api.STORE_KEY, 'solax:state');
  check('  a dá se přepsat',
    build({ env: { ...UPSTASH, STORE_PREFIX: 'chata' } }).api.STORE_KEY, 'chata:state');
}

nadpis('2) Balení');
{
  const h = build({ env: UPSTASH });
  const snap = h.api.storeSnapshot();
  const chybi = h.api.STORE_POSTS.filter(c => !(c in snap.posts));
  check('každá cesta ze seznamu má svoje tělo', chybi.join(',') || 'žádná', 'žádná');
  const navic = Object.keys(snap.posts).filter(c => !h.api.STORE_POSTS.includes(c));
  check('a nic navíc se neukládá', navic.join(',') || 'nic', 'nic');
  // Saunování přes nasazení: bez tohohle by „Zapnuto v" po každém deployi zmizelo
  check('zapnutí sauny je v záloze', JSON.stringify(snap.posts['/api/sauna/zapnuto/restore']),
    JSON.stringify({ od: h.state.saunaZapnuto.od, naposledy: h.state.saunaZapnuto.naposledy }));
  check('historie jde jako points', snap.posts['/api/history/restore'].points.length, 1);
  check('log jako entries', snap.posts['/api/log/restore'].entries.length, 1);
  // Teplota bazénu se měří jen za chodu čerpadla; bez zálohy by po deployi svítila
  // pomlčka, dokud se bazén znovu nerozběhne — tedy klidně do druhého dne
  check('teplota bazénu se ukládá', snap.posts['/api/pool/temp/restore'].c, 26.4);
  // Bez zálohy by deploy uprostřed odchodu z domu nechal barák odemčený
  check('„nejsme doma" se ukládá taky', typeof snap.posts['/api/away/restore'].since, 'number');
  check('  i s časem měření', typeof snap.posts['/api/pool/temp/restore'].at, 'number');
  check('odkud bral bazén taky', snap.posts['/api/pool-days/restore'].poolDays[0].grid, 50);
  check('odkud šla spotřeba taky', snap.posts['/api/usage-days/restore'].usageDays[0].pv, 9000);
  check('runtime nese datum', snap.posts['/api/runtime/restore'].date, '2026-08-31');
  check('měsíční rozpad na síť se ukládá', snap.posts['/api/months/restore'].months[0].poolGrid, 4000);
  check('spotřeba TČ po dnech se ukládá', JSON.stringify(snap.posts['/api/aquarea/spotreba/restore'].dny), '[{"d":"2026-08-30","topeni":6.4,"voda":2.1,"chlazeni":0}]');
  check('zimní režim se ukládá', snap.posts['/api/automation/restore'].mode, 'winter');
  check('meze sauny se už neukládají (jsou natvrdo)', '/api/sauna/limits/restore' in snap.posts, false);
  check('časovače mají razítko', typeof snap.posts['/api/timers/restore'].savedAt, 'number');
  check('přepínač wallboxu jde mimo endpointy', snap.primo.wbAuto, false);
  check('poslední povely relé taky', typeof snap.primo.lastCmd, 'object');
  check('a FAST západka po vybité baterce', snap.primo.wbLowSocUntil > Date.now(), true);
}
{
  const h = build({ env: UPSTASH });
  const txt = h.api.storeEncode(h.api.storeSnapshot());
  check('zabalené má značku formátu', txt.slice(0, 4), 'gz1:');
  const zpet = h.api.storeDecode(txt);
  check('a rozbalí se zpátky', zpet.posts['/api/months/restore'].months[0].sauna, 40000);
  check('gzip se vejde do zlomku původního', txt.length < JSON.stringify(h.api.storeSnapshot()).length, true);
  check('rozbité se tváří jako prázdno', h.api.storeDecode('gz1:xxx'), null);
  check('prázdný řetězec taky', h.api.storeDecode(''), null);
  check('a null taky', h.api.storeDecode(null), null);
  check('holé JSON bez značky projde', h.api.storeDecode('{"v":1}').v, 1);
  check('pole není platná záloha', h.api.storeDecode('[1,2]'), null);
}

nadpis('3) Ukládání');
{
  const h = build({ env: UPSTASH });
  (async () => {
    check('bez načtení se NEUKLÁDÁ', await h.api.storeSave(), false);
    // Měření sauny i data o topení mají vlastní klíč a vlastní pojistku (oddíl 7) — tady jde o hlavní
    check('  a do hlavního klíče nic neodešlo', h.volani.filter(v => !/saunaNahrev|%3Atopeni|:topeni/.test(v.url)).length, 0);
    await h.api.storeLoad(3000);
    check('načtení prázdného klíče projde', h.api.nactenoFlag(), true);
    check('teď už se uloží', await h.api.storeSave(), true);
    check('  a v úložišti něco je', typeof h.kv.hodnota, 'string');
    check('beze změny se podruhé neposílá', await h.api.storeSave(), false);
    // Časovače si do zálohy berou razítko Date.now(). Kdyby se počítalo do otisku,
    // lišila by se každá dvě volání a do Upstashe by se psalo pořád dokola.
    const otisk1 = h.api.storeOtisk(h.api.storeSnapshot());
    await new Promise(r => setTimeout(r, 3));
    check('  razítko časovačů se do porovnání nepočítá',
      h.api.storeOtisk(h.api.storeSnapshot()) === otisk1, true);
    check('  ale ukládá se s ním', h.api.storeSnapshot().posts['/api/timers/restore'].savedAt > 0, true);
    // Rozvrh žaluzií je nastavení od člověka — bez něj v záloze by ho nasazení smazalo
    const rozvrh = h.api.storeSnapshot().posts['/api/blinds/schedule/restore'];
    check('rozvrh žaluzií je v záloze', rozvrh.rules.length, 1);
    check('  i s časem poslední změny', rozvrh.savedAt, 1758000000000);
    // Prázdniny se zaškrtávají večer předem a zpoždění po západu se nastavuje jednou
    // za rok — nasazení mezitím by obojí smazalo
    check('prázdniny jsou v záloze taky',
      h.api.storeSnapshot().posts['/api/prazdniny/restore'].datum, '2026-09-02');
    check('  a zpoždění po západu s nimi',
      h.api.storeSnapshot().posts['/api/zapad-delay/restore'].minut, 35);
    // Přejmenované zóny závlahy jsou taky ruční nastavení — po nasazení by se
    // jinak zahrada vrátila k „Zóna 1" až „Zóna 8"
    const zavlaha = h.api.storeSnapshot().posts['/api/zavlaha/zony/restore'];
    check('jména zón závlahy jsou v záloze', zavlaha.nazvy[1], 'Trávník dole');
    check('  i schované zóny', zavlaha.skryte.join(','), '8');
    check('  i navolené minuty', zavlaha.minuty[1], 20);
    check('  a naměřené časy taky',
      h.api.storeSnapshot().posts['/api/zavlaha/dny/restore'].dny.length, 1);
    h.state.months[0].sauna = 41000;
    check('po změně zase ano', await h.api.storeSave(), true);
    // Po důležité změně se uloží hned (jednou, i když přijde víc změn za sebou)
    const pred = h.volani.filter(v => v.url.includes('/set/')).length;
    h.state.nakup = [{ id: 'n_brzy0001', text: 'změna', t: 1 }];
    check('uložit brzy: naplánuje', h.api.storeUlozBrzy(20) + ' ' + h.api.storeUlozBrzy(20), 'true false');
    await new Promise(r => setTimeout(r, 80));
    check('  po chvíli jedno uložení', h.volani.filter(v => v.url.includes('/set/')).length - pred >= 1 && h.volani.filter(v => v.url.includes('/set/')).length - pred <= 3, true);

  })();
}
{
  const h = build({ env: UPSTASH, kv: { chyba: true } });
  (async () => {
    await h.api.storeLoad(3000);
    check('když načtení selže, ukládání zůstane zamčené', h.api.nactenoFlag(), false);
    check('  a záloha se nepřepíše', await h.api.storeSave(), false);
  })();
}
{
  const h = build({});
  (async () => {
    check('vypnuté úložiště neukládá', await h.api.storeSave(), false);
    await h.api.storeLoad(3000);
    check('  ani nenačítá', h.volani.length, 0);
  })();
}

nadpis('4) Obnova');
{
  // Uložíme jeden stav a nalijeme ho do druhého, prázdného
  const zdroj = build({ env: UPSTASH });
  const kv = zdroj.kv;
  const cil = build({ env: UPSTASH, kv, state: prazdnyStav() });
  (async () => {
    await zdroj.api.storeLoad(3000);
    await zdroj.api.storeSave();
    await cil.api.storeLoad(3111);
    const cesty = cil.posty.map(p => p.cesta);
    check('obnoví se všechny série', cesty.length, cil.api.STORE_POSTS.length);
    check('režim automatiky jde první', cesty[0], '/api/automation/restore');
    check('typ dne wallboxu poslední', cesty[cesty.length - 1], '/api/wallbox/daytype/restore');
    check('runtime až po historii',
      cesty.indexOf('/api/runtime/restore') > cesty.indexOf('/api/history/restore'), true);
    const hist = cil.posty.find(p => p.cesta === '/api/history/restore');
    check('historie dorazila v celku', hist.telo.points.length, 1);
    check('  a se stejnými čísly', hist.telo.points[0].kw, 1.2);
    check('přímé hodnoty se přenesou', cil.state.wbAuto, false);
    check('  včetně přepínačů klimatizace', cil.state.tempAuto.obyvak, true);
  })();
}
{
  // Podvržená záloha nesmí serveru poslat POST kamkoli
  const kv = {};
  const zly = build({ env: UPSTASH, kv });
  (async () => {
    kv.hodnota = zly.api.storeEncode({
      posts: { '/api/pool/set': { on: true }, '/api/history/restore': { points: [] } }
    });
    await zly.api.storeLoad(3000);
    const cesty = zly.posty.map(p => p.cesta);
    check('cizí cesta se zahodí', cesty.includes('/api/pool/set'), false);
    check('  a povolená projde', cesty.includes('/api/history/restore'), true);
  })();
}

nadpis('5) Přímé hodnoty');
{
  // Po nasazení server neví, kdy naposledy poslal ON — bez toho by odpojené relé
  // hned počítal jako vypnuté, i když ho ještě drží jeho vlastní časovač
  const h = build({ env: UPSTASH, state: prazdnyStav() });
  const now = Date.now();
  h.api.storeApplyPrimo({ lastCmd: {
    pool: { turn: 'on', at: now - 60000 },
    solinator: { turn: 'off', at: now - 60000 },
    shelly: { turn: 'on', at: now - 60 * 60000 },     // starší než časovač
    cizi: { turn: 'on', at: now - 1000 },
    budouci: { turn: 'on', at: now + 60000 }
  } });
  check('čerstvý ON se vrátí', h.api.lastCmd.pool.turn, 'on');
  check('  i s časem', h.api.lastCmd.pool.at, now - 60000);
  check('OFF se vrátí taky', h.api.lastCmd.solinator.turn, 'off');
  check('povel starší než časovač se zahodí', 'shelly' in h.api.lastCmd, false);
  check('neznámé relé se zahodí', 'cizi' in h.api.lastCmd, false);
  check('povel z budoucnosti taky', 'budouci' in h.api.lastCmd, false);
}
{
  // Světla na RTS stav nehlásí — poslední povel z appky musí přežít nasazení
  const h = build({ env: UPSTASH });
  const now = Date.now();
  h.tahoma['rts://terasa'] = { on: true, at: now - 1000 };
  h.state.saunaNahrev.bezici = { start: now - 60000, body: [{ min: 0, c: 30 }], prahy: {} };
  check('rozběhnuté nahřívání sauny jde do zálohy',
    (h.api.storeSnapshot().posts['/api/sauna/nahrev/restore'].bezici || {}).start, now - 60000);
  check('stav světla jde do zálohy', h.api.storeSnapshot().primo.tahomaSpinace['rts://terasa'].on, true);
  const h2 = build({ env: UPSTASH, state: prazdnyStav() });
  h2.tahoma['rts://pergola'] = { on: false, at: now };
  h2.api.storeApplyPrimo({ tahomaSpinace: {
    'rts://terasa': { on: true, at: now - 1000 },
    'rts://pergola': { on: true, at: now - 5000 },      // mezitím přišel novější povel
    'rts://budouci': { on: true, at: now + 60000 },
    'rts://nesmysl': { on: 'ano', at: now }
  } });
  check('  a vrátí se', h2.tahoma['rts://terasa'].on, true);
  check('  novější povel záloha nepřebije', h2.tahoma['rts://pergola'].on, false);
  check('  budoucí se zahodí', 'rts://budouci' in h2.tahoma, false);
  check('  nesmysl taky', 'rts://nesmysl' in h2.tahoma, false);
}
{
  const h = build({ env: UPSTASH, state: prazdnyStav() });
  h.api.lastCmd.pool = { turn: 'off', at: Date.now() };
  h.api.storeApplyPrimo({ lastCmd: { pool: { turn: 'on', at: Date.now() - 1000 } } });
  check('živý povel záloha nepřebije', h.api.lastCmd.pool.turn, 'off');
}
{
  const h = build({ env: UPSTASH, state: prazdnyStav() });
  const now = Date.now();
  h.api.storeApplyPrimo({
    wbAuto: false,
    tempAuto: { loznice: true, cizi: true },
    manualHold: { pool: now + 3600000, stary: now - 1000, daleky: now + 48 * 3600000 },
    assistantLog: [{ t: now - 1000, text: 'zapnuto' }, { t: now - 40 * 3600000, text: 'staré' }],
    push: [{ endpoint: 'https://push.example/1', keys: { p256dh: 'a', auth: 'b' } },
           { endpoint: 'http://nezabezpecene/2', keys: {} },
           { endpoint: 'https://push.example/3' }]
  });
  check('přepínač wallboxu se převezme', h.state.wbAuto, false);
  check('přepínač pokoje taky', h.state.tempAuto.loznice, true);
  check('cizí pokoj se ignoruje', 'cizi' in h.state.tempAuto, false);
  check('platný ruční zásah se vrátí', h.state.manualHold.pool > now, true);
  check('  prošlý ne', 'stary' in h.state.manualHold, false);
  check('  a nesmyslně daleký taky ne', 'daleky' in h.state.manualHold, false);
  check('log asistenta se ořízne na 24 h', h.state.assistantLog.length, 1);
  check('push se vrátí jen přes https s klíči', h.pushSubscriptions.size, 1);
  check('  a je to ten správný', h.pushSubscriptions.has('https://push.example/1'), true);
}
{
  // Bez západky by nasazení večer poslalo auto zpátky na GREEN, i když se odpoledne
  // rozhodlo jinak. Horní mez brání poškozené záloze držet FAST donekonečna.
  const now = Date.now();
  const h = build({ env: UPSTASH, state: prazdnyStav() });
  h.api.storeApplyPrimo({ wbLowSocUntil: now + 12 * 3600000 });
  check('FAST západka se vrátí', h.state.wbLowSoc.until, now + 12 * 3600000);
  const p = build({ env: UPSTASH, state: prazdnyStav() });
  p.api.storeApplyPrimo({ wbLowSocUntil: now - 1000 });
  check('  prošlá ne', p.state.wbLowSoc.until, 0);
  const d = build({ env: UPSTASH, state: prazdnyStav() });
  d.api.storeApplyPrimo({ wbLowSocUntil: now + 90 * 3600000 });
  check('  a nesmyslně daleká taky ne', d.state.wbLowSoc.until, 0);
}
{
  const h = build({ env: UPSTASH, state: prazdnyStav() });
  h.state.assistantLog = [{ t: Date.now(), text: 'živé' }];
  h.api.storeApplyPrimo({ assistantLog: [{ t: Date.now() - 1000, text: 'ze zálohy' }] });
  check('rozjetý log asistenta záloha nepřebije', h.state.assistantLog[0].text, 'živé');
  h.api.storeApplyPrimo(null);
  check('prázdná záloha nic nerozbije', h.state.wbAuto, true);
}

{
  // Saunování přežije nasazení — jinak by příprava ložnici vytáhla znovu
  const st = prazdnyStav();
  st.saunaRelace = { od: 0, konec: 0 };
  st.saunaNahrev = { bezici: null, zaznamy: [] };
  st.saunaZapnuto = { od: 0, naposledy: 0 };
  const h = build({ state: st });
  const od = Date.now() - 3600000;
  h.api.storeApplyPrimo({ saunaRelace: { od, konec: 0, loznice: true, svetla: false } });
  check('saunování se vrátí i s tím, co už příprava udělala',
    JSON.stringify(h.state.saunaRelace), JSON.stringify({ od, konec: 0, loznice: true, svetla: false, zahrada: false, zahradaZhasnuta: false }));
  check('  a jde do zálohy', h.api.storeSnapshot().primo.saunaRelace.od, od);
  h.api.storeApplyPrimo({ saunaRelace: { od: od - 5000, konec: 0, loznice: false } });
  check('  novější stav po startu záloha nepřepíše', h.state.saunaRelace.od, od);
  const s2 = prazdnyStav();
  s2.saunaNahrev = { bezici: null, zaznamy: [] };
  s2.saunaZapnuto = { od: 0, naposledy: 0 };
  s2.saunaRelace = { od: 0, konec: 0 };
  const h2 = build({ state: s2 });
  h2.api.storeApplyPrimo({ saunaRelace: { od, konec: 0, loznice: true, svetla: true, zahrada: true } });
  check('  rozsvícená zahrada se ze zálohy vrátí (nerozsvítí se znovu)', h2.state.saunaRelace.zahrada, true);
  s2.saunaRelace = { od: 0, konec: 0 };
  h2.api.storeApplyPrimo({ saunaRelace: { od, konec: 0, loznice: true, svetla: true, zahrada: true, zahradaZhasnuta: true } });
  check('  zhasnutá po sauně se ze zálohy vrátí (nezhasíná se znovu)', h2.state.saunaRelace.zahradaZhasnuta, true);
  s2.saunaRelace = { od: 0, konec: 0 };
  h2.api.storeApplyPrimo({ saunaRelace: { od, konec: 0, loznice: true, svetla: true } });
  check('  stará záloha bez zahrady: svítila se světlem v sauně', h2.state.saunaRelace.zahrada, true);
}

{
  // Od kdy sekačka mlčí — po nasazení se hodina nesmí počítat znovu
  const st = prazdnyStav();
  st.saunaNahrev = { bezici: null, zaznamy: [] };
  st.saunaZapnuto = { od: 0, naposledy: 0 };
  st.sekacka = { stin: null, kdy: 0, potiz: null };
  const h = build({ state: st });
  const od = Date.now() - 45 * 60000;
  h.api.storeApplyPrimo({ sekackaOfflineOd: od });
  check('odmlka sekačky se vrátí ze zálohy', h.state.sekacka.offlineOd, od);
  check('  a jde do zálohy', h.api.storeSnapshot().primo.sekackaOfflineOd, od);
  const st2 = prazdnyStav();
  st2.sekacka = { stin: {}, kdy: Date.now(), potiz: null, offlineOd: 0 };
  const h2 = build({ state: st2 });
  h2.api.storeApplyPrimo({ sekackaOfflineOd: od });
  check('  čerstvé čtení po startu záloha nepřepíše', h2.state.sekacka.offlineOd, 0);
}

{
  // Kdy sekačka posekala + poslední součty — po nasazení se datum neztratí
  // a první čtení nevydává nasazení za posečení
  const zaloha = { kdy: Date.now() - 3 * 3600000, plocha: 900, sekundy: 7200 };
  const st = prazdnyStav();
  st.saunaNahrev = { bezici: null, zaznamy: [] };
  st.saunaZapnuto = { od: 0, naposledy: 0 };
  st.sekacka = { stin: null, kdy: 0, potiz: null };
  const h = build({ state: st });
  h.api.storeApplyPrimo({ sekackaPosekano: zaloha });
  check('posečení se vrátí ze zálohy', JSON.stringify(h.state.sekacka.posekano), JSON.stringify(zaloha));
  check('  a jde do zálohy', JSON.stringify(h.api.storeSnapshot().primo.sekackaPosekano), JSON.stringify(zaloha));
  h.api.storeApplyPrimo({ sekackaPosekano: { kdy: Date.now() + 3600000, plocha: 'x', sekundy: -1 } });
  check('  nesmysly ze zálohy přes platná data nejdou', h.state.sekacka.posekano.plocha, 900);
  // Čtení po startu už proběhlo a součty sedí → datum ze zálohy platí
  const st2 = prazdnyStav();
  st2.saunaNahrev = { bezici: null, zaznamy: [] };
  st2.saunaZapnuto = { od: 0, naposledy: 0 };
  st2.sekacka = { stin: {}, kdy: Date.now(), potiz: null, posekano: { kdy: 0, plocha: 900, sekundy: 7200 } };
  const h2 = build({ state: st2 });
  h2.api.storeApplyPrimo({ sekackaPosekano: zaloha });
  check('  po čtení se stejnými součty se datum doplní', h2.state.sekacka.posekano.kdy, zaloha.kdy);
  // Součty se mezitím pohnuly → sekala během nasazení, staré datum neplatí
  const st3 = prazdnyStav();
  st3.saunaNahrev = { bezici: null, zaznamy: [] };
  st3.saunaZapnuto = { od: 0, naposledy: 0 };
  st3.sekacka = { stin: {}, kdy: Date.now(), potiz: null, posekano: { kdy: 0, plocha: 1150, sekundy: 7200 } };
  const h3 = build({ state: st3 });
  h3.api.storeApplyPrimo({ sekackaPosekano: zaloha });
  check('  jiné součty staré datum nevezmou', h3.state.sekacka.posekano.kdy, 0);
  check('  a čerstvé součty zůstanou', h3.state.sekacka.posekano.plocha, 1150);
  const st5 = prazdnyStav();
  st5.saunaNahrev = { bezici: null, zaznamy: [] };
  st5.saunaZapnuto = { od: 0, naposledy: 0 };
  st5.sekacka = { stin: {}, kdy: Date.now(), potiz: null, posekano: { kdy: 0, plocha: 900, sekundy: 9000 } };
  const h5 = build({ state: st5 });
  h5.api.storeApplyPrimo({ sekackaPosekano: zaloha });
  check('  jiné minuty taky ne', h5.state.sekacka.posekano.kdy, 0);
  // Čerstvé datum po startu záloha nepřepíše
  const st4 = prazdnyStav();
  st4.saunaNahrev = { bezici: null, zaznamy: [] };
  st4.saunaZapnuto = { od: 0, naposledy: 0 };
  const cerstve = { kdy: Date.now(), plocha: 900, sekundy: 7200 };
  st4.sekacka = { stin: {}, kdy: Date.now(), potiz: null, posekano: { ...cerstve } };
  const h4 = build({ state: st4 });
  h4.api.storeApplyPrimo({ sekackaPosekano: zaloha });
  check('  čerstvé posečení záloha nepřepíše', JSON.stringify(h4.state.sekacka.posekano), JSON.stringify(cerstve));
}

{
  // Verze úprav rozvrhu přežije nasazení — jinak by se smazané skupiny dětí vracely
  const st = prazdnyStav();
  st.saunaNahrev = { bezici: null, zaznamy: [] };
  st.saunaZapnuto = { od: 0, naposledy: 0 };
  st.rozvrhVerze = 0;
  const h = build({ state: st });
  h.api.storeApplyPrimo({ rozvrhVerze: 2 });
  check('verze rozvrhu se vrátí ze zálohy', h.state.rozvrhVerze, 2);
  h.api.storeApplyPrimo({ saunaPoMin: 7 });
  check('minuty po sauně se vrátí ze zálohy', h.state.saunaPoMin, 7);
  check('  a jdou do zálohy', h.api.storeSnapshot().primo.saunaPoMin, 7);
  h.api.storeApplyPrimo({ saunaPoMin: 40 });
  check('  nesmysl ze zálohy neprojde', h.state.saunaPoMin, 7);
  check('  a jde do zálohy', h.api.storeSnapshot().primo.rozvrhVerze, 2);
}

nadpis('6) Plánování');
{
  const h = build({ env: UPSTASH });
  h.api.storeStart();
  check('ukládá se po deseti minutách', h.timery[0] && h.timery[0].ms, 10 * 60 * 1000);
  const v = build({});
  v.api.storeStart();
  check('vypnuté úložiště žádný časovač nezakládá', v.timery.length, 0);
}

nadpis('7) Měření nahřívání sauny — vlastní klíč, nic se neztratí');
{
  const zaznam = (start, c) => ({ start, body: [{ min: 0, c }, { min: 2, c: c + 5 }], prahy: {} });
  (async () => {
    // V úložišti už je historie tří měření, server po startu zná jen jedno nové
    const kv = {};
    const st = prazdnyStav();
    st.saunaNahrev = { bezici: null, zaznamy: [zaznam(9000, 30)] };
    const h = build({ env: UPSTASH, state: st, kv });
    kv.nahrev = h.api.storeEncode({ zaznamy: [zaznam(1000, 20), zaznam(2000, 21), zaznam(3000, 22)] });
    check('vlastní klíč vedle hlavního', h.api.STORE_NAHREV_KEY, 'solax:saunaNahrev');
    await h.api.storeNahrevUloz();
    const ulozeno = h.api.storeDecode(kv.nahrev).zaznamy.map(z => z.start).join(',');
    check('před zápisem se načte a sloučí — nic nezmizí', ulozeno, '1000,2000,3000,9000');
    check('  a server má celou historii taky', h.state.saunaNahrev.zaznamy.length, 4);

    // Když načtení selže, klíč se nepřepíše kratší historií
    const kv2 = { nahrevChyba: true };
    const st2 = prazdnyStav();
    st2.saunaNahrev = { bezici: null, zaznamy: [zaznam(9000, 30)] };
    const h2 = build({ env: UPSTASH, state: st2, kv: kv2 });
    check('bez načtení se klíč nepřepíše', await h2.api.storeNahrevUloz(), false);
    check('  nic se nezapsalo', kv2.nahrev, undefined);
  })();
}

nadpis('8) Data o topení — vlastní klíč, nic se neztratí');
{
  (async () => {
    const kv = {};
    const st = prazdnyStav();
    st.topeni = { bezici: null, zaznamy: [{ t: 9 * 3600000, n: 30 }] };
    const h = build({ env: UPSTASH, state: st, kv });
    kv.topeni = h.api.storeEncode({ zaznamy: [{ t: 3600000, n: 30 }, { t: 2 * 3600000, n: 30 }] });
    check('vlastní klíč vedle hlavního', h.api.STORE_TOPENI_KEY, 'solax:topeni');
    await h.api.storeTopeniUloz();
    check('před zápisem se načte a sloučí', h.api.storeDecode(kv.topeni).zaznamy.map(z => z.t / 3600000).join(','), '1,2,9');
    check('  hlavní klíč zůstal netknutý', kv.hodnota, undefined);
    check('beze změny se znovu neposílá', await h.api.storeTopeniUloz(), false);

    const kv2 = { topeniChyba: true };
    const st2 = prazdnyStav();
    st2.topeni = { bezici: null, zaznamy: [{ t: 9 * 3600000, n: 30 }] };
    const h2 = build({ env: UPSTASH, state: st2, kv: kv2 });
    check('bez načtení se klíč nepřepíše', await h2.api.storeTopeniUloz(), false);
    check('  nic se nezapsalo', kv2.topeni, undefined);
  })();
}

function prazdnyStav() {
  return {
    sauna: {}, saunaNahrev: { bezici: null, zaznamy: [] }, saunaZapnuto: { od: 0, naposledy: 0 },
    autoMode: 'on', tempAutoOn: 22, tempAutoOnRooms: { obyvak: 22 },
    tempAutoWinter: 21, tempAutoWinterRooms: { obyvak: 21 },
    saunaLimitW: 500, saunaHoldMin: 30, poolForce: { until: 0 },
    poolTemp: { c: null, at: 0, bezOd: 0 },
    away: { since: 0 },
    history: [], wallboxHistory: [], boilerHistory: [], airconHistory: [],
    wbModeHistory: [], log: [], timeline: {}, pvDays: [], wbDays: [], poolDays: [], saunaDays: [], siteDny: [],
    zavlahaDny: [],
    months: [], solinator: {}, runtime: { date: '', ms: {}, wh: {}, yesterday: null },
    tcSpotreba: { dny: [], ts: 0, chyba: null },
    usageDays: [],
    wbDayType: { manual: null, until: 0 }, wbLowSoc: { until: 0 }, wbAuto: true,
    tempAuto: { obyvak: false, loznice: false, elenka: false, miky: false },
    manualHold: {}, assistantLog: [],
    topeni: { bezici: null, zaznamy: [] }
  };
}

nadpis('9) Nasazená verze');
{
  const h = build({ env: { ...UPSTASH, RENDER_GIT_COMMIT: 'b950250abcdef' } });
  check('verze z Renderu, zkrácená', h.api.storePayload().verze, 'b950250');
  check('  i čas spuštění', typeof h.api.storePayload().spusteno, 'number');
  const h2 = build({ env: UPSTASH });
  check('bez Renderu prázdná', h2.api.storePayload().verze, '');
}

setTimeout(konec, 200);   // asynchronní bloky výš musí doběhnout
