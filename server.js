// Na Renderu jdou proměnné z prostředí; na NASu/lokálně z volitelného .env souboru
try { require('dotenv').config(); } catch {}

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const webpush = require('web-push');

const app = express();
app.set('trust proxy', 1); // Render běží za proxy — ať req.ip je skutečná IP klienta
const PORT = process.env.PORT || 3000;

const SOLAX_TOKEN_ID = process.env.SOLAX_TOKEN_ID;
const SOLAX_SN = process.env.SOLAX_SN;
const SOLAX_URL = 'https://global.solaxcloud.com/proxyApp/proxy/api/getRealtimeInfo.do';

// Při kopírování z aplikace Shelly se snadno přilepí mezera, nový řádek nebo
// „https://" a lomítko na konci — klíč pak Shelly odmítne (401) a adresa nejde.
// Proto se obojí očistí; adresa serveru je jen host (shelly-133-eu.shelly.cloud).
const shellyHost = u => String(u || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
const SHELLY_AUTH_KEY = (process.env.SHELLY_AUTH_KEY || '').trim() || undefined;
const SHELLY_SERVER_URI = shellyHost(process.env.SHELLY_SERVER_URI) || undefined; // e.g. shelly-133-eu.shelly.cloud

// KONVENCE PRO VŠECHNA SHELLY ZAŘÍZENÍ: Device ID téhle instalace je v kódu,
// proměnná ho může přebít. Klíč a adresa serveru zůstávají naopak JEN v prostředí —
// auth key je heslo a do gitu nepatří; Device ID heslo není, bez klíče je k ničemu.
// Důvod: ID drženo jen v prostředí nejde dohledat v gitu, historie neřekne, kdy se
// změnilo, a při ztrátě proměnné zařízení z appky tiše zmizí (fetchShellyStatus hodí
// „Server není nakonfigurován pro toto zařízení"). Přesně to se stalo při výměně
// bazénového relé — přišlo nové ID a v repozitáři nebylo co přepsat.
// Hlídá to test/staticka.js: každé ID musí mít proměnnou, dvanáct hex znaků a být jedinečné.
const SHELLY_DEVICE_ID    = process.env.SHELLY_DEVICE_ID    || '5432045837c8'; // bojler
const POOL_DEVICE_ID      = process.env.POOL_DEVICE_ID      || 'dcb4d9cb7b44'; // bazén
const SOLINATOR_DEVICE_ID = process.env.SOLINATOR_DEVICE_ID || 'dcda0ce01f40';

const POOL_SERVER_URI = process.env.POOL_SERVER_URI || SHELLY_SERVER_URI;
const SOLINATOR_SERVER_URI = process.env.SOLINATOR_SERVER_URI || SHELLY_SERVER_URI;

// Oběhové čerpadlo (Shelly Plug S Gen3). Žádná automatika ho neřídí — spouští se ručně
// z Ovládání nebo časovačem a vypíná ho VLASTNÍ auto-off v relé po 15 minutách. Proto
// taky nesmí být v KEEPALIVE_KEYS: udržovací ON by ten časovač pořád natahoval.
const OBEH_DEVICE_ID  = process.env.OBEH_DEVICE_ID  || '543204663bf4';
const OBEH_SERVER_URI = process.env.OBEH_SERVER_URI || SHELLY_SERVER_URI;

// Televize v Mikyho pokoji (Shelly 1PM Mini Gen3). Obyčejné ON/OFF z Ovládání a časovačů,
// žádná automatika ani auto-off v relé — proto ani odhad „samo se vypne".
const TV_MIKY_DEVICE_ID  = process.env.TV_MIKY_DEVICE_ID  || '34b7dac919a4';
const TV_MIKY_SERVER_URI = process.env.TV_MIKY_SERVER_URI || SHELLY_SERVER_URI;
// Televize u Elenky: Shelly zatím NENÍ. Až bude, stačí v Render → Environment vyplnit
// TV_ELENKA_DEVICE_ID — relé, tlačítka v appce i rozvrh se zapnou samy.
const TV_ELENKA_DEVICE_ID  = process.env.TV_ELENKA_DEVICE_ID  || '';
const TV_ELENKA_SERVER_URI = process.env.TV_ELENKA_SERVER_URI || SHELLY_SERVER_URI;
const TV_BEZI_W = 5;   // nad tímhle odběrem televize opravdu jede (relé samo neříká nic)

// Tři samostatné měřáky spotřeby bazénu (ne relé). Proměnná je seznam oddělený čárkami.
const POOL_PM_IDS = (process.env.POOL_PM_IDS || '54320470d17c,5432046cb538,543204702434')
  .split(',').map(s => s.trim()).filter(Boolean);

// Sauna: Shelly 3EM za jističem sauny. Měří jen spotřebu, nespíná nic — vypínání
// bazénu a solinátoru dělá tahle appka (a pro rychlost i skript přímo v tom Shelly,
// viz SAUNA.md). Bez SAUNA_DEVICE_ID se stránka sauny v appce ani neukáže.
const SAUNA_DEVICE_ID = process.env.SAUNA_DEVICE_ID || process.env.SAUNA_PM_ID || 'd885ac0cfb80';
const SAUNA_SERVER_URI = process.env.SAUNA_SERVER_URI || SHELLY_SERVER_URI;
const saunaEnabled = !!(SAUNA_DEVICE_ID && SHELLY_AUTH_KEY);
// Pračka a sušička: dva Shelly PM Mini Gen3 na zásuvkách (jen měření, nespínají).
// Spotřeba se bere z počítadla energie v měřáku (aenergy.total), ne ze vzorků po
// 2 min — pračka hřeje v krátkých špičkách a vzorky by je trefovaly náhodně.
// Počítadlo navíc pokryje i dobu, kdy server neběžel.
const PRACKA_DEVICE_ID  = process.env.PRACKA_DEVICE_ID  || 'ecda3bc61cb4';
const SUSICKA_DEVICE_ID = process.env.SUSICKA_DEVICE_ID || 'ecda3bc138c8';
const PRACKY_SERVER_URI = process.env.PRACKY_SERVER_URI || SHELLY_SERVER_URI;
const PRACKY = { pracka: { deviceId: PRACKA_DEVICE_ID, nazev: 'Pračka' }, susicka: { deviceId: SUSICKA_DEVICE_ID, nazev: 'Sušička' } };
// Větší skok počítadla mezi dvěma čteními je chyba (výměna měřáku), ne spotřeba
const PRACKY_MAX_SKOK_WH = 60000;
// VW na zásuvce: Shelly Plug M Gen3, do které se zapojuje druhá nabíječka VW (od
// 19. 12. 2026). Zatím jen měří, nic nespíná. Její příkon se přičítá k nabíjení aut
// (denní součty „Wallbox", Přehled, Spotřeba) a odečítá ze zbytku domu — střídač ho
// jinak počítá do domu. Jednotlivá nabíjení (wbNabijeni) zůstávají jen z wallboxu.
const VW_ZASUVKA_DEVICE_ID = process.env.VW_ZASUVKA_DEVICE_ID || '70af09fab148';
const VW_ZASUVKA_SERVER_URI = process.env.VW_ZASUVKA_SERVER_URI || SHELLY_SERVER_URI;
// Kamna HUUM s jednotkou UKU WiFi. Vlastní cloudové API (lokální jednotka nemá),
// přihlášení je stejné jméno a heslo jako do appky HUUM. Zatím JEN ČTENÍ — start/stop
// (POST /start s targetTemperature, POST /stop, GET /light) se schválně nezapojuje.
// POZOR: hlídání jističe zůstává na měření 3EM. To je fyzická pravda a reaguje do
// vteřiny; „HUUM říká, že topí" jen opisuje termostat a chodí z cloudu po dvou minutách.
const HUUM_USER = process.env.HUUM_USER || '';
const HUUM_PASS = process.env.HUUM_PASS || '';
const HUUM_URL = (process.env.HUUM_URL || 'https://sauna.huum.eu/action/home').replace(/\/+$/, '');
const huumEnabled = !!(HUUM_USER && HUUM_PASS);

// Tepelné čerpadlo bazénu (Fairland) přes Tuya cloud. Appka FairlandSmartPool jede
// na Tuyi, ne na vlastním Fairland API — a lokální protokoly (LocalTuya, Modbus) jsou
// odsud nepoužitelné, protože appka běží na Renderu, ne na domácí síti. Stejně jako HUUM.
// Klíče JEN z prostředí (jsou to hesla), Device ID podle konvence výš natvrdo.
const TUYA_ACCESS_ID = process.env.TUYA_ACCESS_ID || '';
const TUYA_ACCESS_SECRET = process.env.TUYA_ACCESS_SECRET || '';
const TUYA_API_URL = (process.env.TUYA_API_URL || 'https://openapi.tuyaeu.com').replace(/\/+$/, '');
const TUYA_HEATPUMP_ID = process.env.TUYA_HEATPUMP_ID || '281020088caab5e8f028';
const tuyaEnabled = !!(TUYA_ACCESS_ID && TUYA_ACCESS_SECRET && TUYA_HEATPUMP_ID);

// Výchozí meze; obojí se dá přenastavit z appky (stránka Logika automatiky)
const SAUNA_ON_W = 500;       // nad tímhle sauna „topí" (natvrdo, v appce se nenastavuje)
const SAUNA_HOLD_MIN = 30;    // držet vypnuté po posledním nátopu
// Omylem zapnutá sauna: topila kratší dobu, než je jeden dotaz na měřák (2 min),
// a vypnutí potvrdilo hned další čtení → bazén se nedrží 30 min, pustí se hned.
// Mezera je dotaz + rezerva na frontu dotazů; když čtení vypadla, neví se, jak
// dlouho topila, a platí plné držení.
const SAUNA_OMYL_MS = 2 * 60000;
const SAUNA_OMYL_MEZERA_MS = 3 * 60000;
const SAUNA_ALERT_MS = 3 * 60 * 60 * 1000;       // po třech hodinách topení notifikace
const SAUNA_ALERT_AGAIN_MS = 30 * 60 * 1000;     // a pak připomínka každých 30 min
const SAUNA_OZNAMENI_MS = 3.5 * 60 * 60 * 1000;  // po 3:30 červené upozornění přes iPad
const SAUNA_DAYS_MAX = 7;
const SITE_DNY_MAX = 7;

const LIGHT_ZAHRADA_DOLE_ID   = process.env.LIGHT_ZAHRADA_DOLE_ID   || '34b7dacb5f6c';
const LIGHT_ZAHRADA_NAHORE_ID = process.env.LIGHT_ZAHRADA_NAHORE_ID || '34b7daca6dc8';
const LIGHT_BAZEN_ID          = process.env.LIGHT_BAZEN_ID          || '34b7daca4150';
const LIGHT_NOCNI_ID          = process.env.LIGHT_NOCNI_ID          || 'dcda0cea454c';
// Noční světlo v koupelně (Shelly 1 Mini Gen3) — vlastní vypínač v appce nemá,
// přepíná se vždy spolu s nočními světly (viz SPOLU)
const LIGHT_KOUPELNA_ID       = process.env.LIGHT_KOUPELNA_ID       || 'e4b323254078';

// Teplotní čidla (Shelly H&T) — jen ke čtení, proto stranou od DEVICES: nemají ON/OFF
// endpointy ani stav relé. Klíč pokoje je stejný jako v TEMP_AUTO_RULES.
// Všechny čtyři pokoje mají nástěnné Shelly H&T G3. Nástěnné čidlo je jediný zdroj,
// podle kterého se pokoj řídí — čidlo v klimatizaci visí u stropu a ukazuje o ~2 °C víc.
const TEMP_SENSORS = {
  obyvak:  { deviceId: process.env.SHELLY_TEMP_OBYVAK_ID  || '08927250b96c', serverUri: SHELLY_SERVER_URI },
  loznice: { deviceId: process.env.SHELLY_TEMP_LOZNICE_ID || '70af09e40198', serverUri: SHELLY_SERVER_URI },
  elenka:  { deviceId: process.env.SHELLY_TEMP_ELENKA_ID  || '9070694e6010', serverUri: SHELLY_SERVER_URI },
  miky:    { deviceId: process.env.SHELLY_TEMP_MIKY_ID    || '9070695ad278', serverUri: SHELLY_SERVER_URI }
};
// Jak dlouhé ticho čidla stojí za zmínku v logu. NEurčuje platnost dat — podle čidla se
// jede dál i po delším tichu, protože ticho znamená stabilní teplotu.
const SENSOR_SILENCE_LOG_MS = 6 * 60 * 60 * 1000;
const SENSOR_LOW_BATTERY = 15;

// Všechna relé, která obchází centrální poller; klíče odpovídají zařízením ve frontendu
const DEVICES = {
  shelly:      { apiPath: '/api/shelly',              serverUri: SHELLY_SERVER_URI,    deviceId: SHELLY_DEVICE_ID },
  pool:        { apiPath: '/api/pool',                serverUri: POOL_SERVER_URI,      deviceId: POOL_DEVICE_ID },
  solinator:   { apiPath: '/api/solinator',           serverUri: SOLINATOR_SERVER_URI, deviceId: SOLINATOR_DEVICE_ID },
  lightDole:   { apiPath: '/api/light/zahradadole',   serverUri: SHELLY_SERVER_URI,    deviceId: LIGHT_ZAHRADA_DOLE_ID },
  lightNahore: { apiPath: '/api/light/zahradanahore', serverUri: SHELLY_SERVER_URI,    deviceId: LIGHT_ZAHRADA_NAHORE_ID },
  lightBazen:  { apiPath: '/api/light/bazen',         serverUri: SHELLY_SERVER_URI,    deviceId: LIGHT_BAZEN_ID },
  lightNocni:  { apiPath: '/api/light/nocni',         serverUri: SHELLY_SERVER_URI,    deviceId: LIGHT_NOCNI_ID },
  lightKoupelna: { apiPath: '/api/light/koupelna',    serverUri: SHELLY_SERVER_URI,    deviceId: LIGHT_KOUPELNA_ID },
  obeh:        { apiPath: '/api/obeh',                serverUri: OBEH_SERVER_URI,      deviceId: OBEH_DEVICE_ID },
  tvMiky:      { apiPath: '/api/tv/miky',             serverUri: TV_MIKY_SERVER_URI,   deviceId: TV_MIKY_DEVICE_ID },
  // Jen když má Elenka Shelly — jinak by ho poller každé dvě minuty hledal naprázdno
  ...(TV_ELENKA_DEVICE_ID ? {
    tvElenka:  { apiPath: '/api/tv/elenka',           serverUri: TV_ELENKA_SERVER_URI, deviceId: TV_ELENKA_DEVICE_ID }
  } : {})
};

const shellyCache = new Map();
const CACHE_TTL_MS = 5000; // 5s cache, ať se nezahlcuje Shelly cloud při rychlém sledu dotazů

// Globální fronta: každý dotaz i příkaz na Shelly cloud jde po jednom
// s minimálně sekundovým rozestupem — poller, automatika ani ruční
// přepnutí se tak nikdy nepotkají a nenarazí na rate limit
let shellyQueueTail = Promise.resolve();
let lastShellyCallTs = 0;

function shellyQueued(fn) {
  const run = shellyQueueTail.then(async () => {
    const wait = lastShellyCallTs + SHELLY_GAP_MS - Date.now();
    if (wait > 0) await delay(wait);
    try {
      return await fn();
    } finally {
      lastShellyCallTs = Date.now();
    }
  });
  shellyQueueTail = run.catch(() => {}); // fronta pokračuje i po chybě
  return run;
}

const POLL_INTERVAL_MS = 2 * 60 * 1000; // jak často poller obchází Solax i Shelly
const SHELLY_GAP_MS = 1000;             // rozestup mezi dotazy na Shelly cloud (rate limit)
// Grafy se dají posouvat prstem čtyři dny zpátky, takže tolik dat se i drží.
const HISTORY_MAX_AGE_MS = 4 * 24 * 60 * 60 * 1000;
// V plném rozlišení (vzorek po 2 min) by to byly tisíce bodů v každém snapshotu
// i v záloze v telefonu. Co je starší než den, se proto slučuje do 6min kbelíků —
// na 24h okně grafu je to pořád hladká křivka.
const THIN_AFTER_MS = 24 * 60 * 60 * 1000;
const THIN_BUCKET_MS = 6 * 60 * 1000;

// Z každého kbelíku zůstane jeden vzorek — který, o tom rozhoduje `pick(a, b)`.
// Kbelíky jsou zarovnané na absolutní čas, takže opakované volání už nic neubere.
// Očekává body seřazené podle času (tak je všechny řady drží).
function thinPoints(points, pick, now = Date.now()) {
  const hranice = now - THIN_AFTER_MS;
  const out = [];
  let bucket = null, best = null;
  const flush = () => { if (best) out.push(best); bucket = null; best = null; };
  for (const p of points) {
    if (p.t >= hranice) { flush(); out.push(p); continue; }
    const b = Math.floor(p.t / THIN_BUCKET_MS);
    if (b !== bucket) { flush(); bucket = b; best = p; }
    else best = pick(best, p);
  }
  flush();
  return out;
}

// Špička kbelíku, ať se krátké nabíjení nebo špička přetoku neztratí; u teplot
// (mění se pomalu) stačí poslední vzorek.
const PICK_MAX_KW = (a, b) => (Math.abs(b.kw) > Math.abs(a.kw) ? b : a);
const PICK_MAX_W = (a, b) => (b.w > a.w ? b : a);
const PICK_LAST = (a, b) => b;
// Log si na rozdíl od grafů pamatuje týden. Strop na počet záznamů je pojistka,
// ať se pár tisíc řádků nemůže vymknout (den dělá řádově desítky).
// Log si pamatuje dva dny. Delší historie stejně nikdo nečetl a v záloze i v telefonu
// to byly stovky řádků. Co kdy běželo, ukazuje časová osa na Přehledu.
const LOG_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const LOG_MAX_ENTRIES = 500;

// Centrální stav — jediný zdroj pravdy pro všechny připojené klienty
const DEVICE_LABELS = {
  shelly: 'Bojler',
  pool: 'Bazén',
  solinator: 'Solinátor',
  lightDole: 'Zahrada dole',
  lightNahore: 'Zahrada nahoře',
  lightBazen: 'Světlo bazén',
  lightNocni: 'Noční světla',
  lightKoupelna: 'Noční světlo koupelna',
  obeh: 'Oběhové čerpadlo',
  tvMiky: 'Televize Miky',
  tvElenka: 'Televize Elenka'
};

// Světla se cvakají pořád dokola a v logu by přebila věci, na kterých záleží.
// Jejich stav je vidět na Ovládání, běh na časové ose.
const LIGHT_KEYS = ['lightDole', 'lightNahore', 'lightBazen', 'lightNocni', 'lightKoupelna'];
const jeSvetlo = key => LIGHT_KEYS.includes(key);
// Relé, která jdou vždy s jiným: noční světlo v koupelně s nočními světly.
// Přepne se po hlavním; jeho chyba hlavní povel nezruší, jen se zapíše do logu.
const SPOLU = { lightNocni: ['lightKoupelna'] };
async function spoluPrepni(key, stateOn, reason) {
  for (const k of SPOLU[key] || []) {
    const dev = DEVICES[k];
    if (!dev || !dev.serverUri || !dev.deviceId) continue;
    try {
      await setShellyState(dev.serverUri, dev.deviceId, stateOn ? 'on' : 'off');
      const prev = state.devices[k] || {};
      state.devices[k] = { ...prev, online: true, isOn: stateOn, fetchedAt: new Date().toISOString() };
      noteCmd(k, stateOn ? 'on' : 'off');
      broadcast('device', { key: k, status: devicePayload(k) });
    } catch (err) {
      addLog(`${DEVICE_LABELS[k]}: ${stateOn ? 'zapnutí' : 'vypnutí'} se nepovedlo${reason ? ` (${reason})` : ''} — ${String(err.message).slice(0, 80)}`, 'error');
    }
  }
}

const state = {
  solax: null,       // poslední úspěšná data ze střídače
  devices: {},       // key -> { online, isOn, powerW, fetchedAt }
  poolPowerW: null,  // součet 3 PM měření bazénu
  poolPowerAt: null, // kdy se ten součet naposledy povedl (co je staré, se nepředstírá)
  pmStatus: {},      // id měřáku -> { ok, at } — každý PM se hlídá zvlášť, součet výpadek schová
  // Tlačítko „+24 h": bazén jede natvrdo do tohohle času, bez ohledu na přebytek,
  // okno, SOC i zimní režim. Sčítá se po 24 h do stropu 72 h.
  poolForce: { until: 0 },
  // Poslední teplota bazénu naměřená za PROUDÍCÍ vody — viz blok „Teplota bazénu"
  // u tepelného čerpadla. `bezOd` = odkdy voda koluje (kvůli proplachu trubky).
  poolTemp: { c: null, at: 0, bezOd: 0 },
  // „Nejsme doma": `since` = kdy se to zapnulo. Zamyká se až po AWAY_DELAY_MS,
  // ať se stihne odejít. 0 = jsme doma.
  away: { since: 0 },
  lozniceZavrenoRano: null,  // ráno, kdy ložnici žádná automatika neotevře (tlačítko na Asistentovi)
  rozvrhVerze: 0,            // které úpravy uloženého rozvrhu už proběhly (rozvrhMigrace)
  prazdniny: null,   // datum, které se má počítat jako víkend (z tlačítka na Asistentovi)
  zapadDelayMin: 20, // o kolik po západu slunce jede rozvrh žaluzií
  saunaPoMin: 15,    // za kolik minut po konci sauny se zatáhne ložnice a zhasne zahrada (5–15)
  // Kalendář z iCloudu: sedm dní dopředu. Nezálohuje se — pravda je venku.
  calendar: { days: [], kalendare: [], fetchedAt: null, error: null },
  history: [],       // { t, kw, soc, pv } — přetok, nabití baterie a výroba FVE (4 dny)
  log: [],           // { t, msg } — záznamy zapínání/vypínání za 24 h
  // Hlavní přepínač automatiky (jezdec na stránce Asistent): vypnuto / zapnuto / zima.
  // Zima = bazén a solinátor spí, bojler se odpojí od bazénu, wallbox jede pořád FAST
  // a klimatizace drží teplotu v režimu AUTO.
  autoMode: 'on',
  manualHold: {},    // key -> dokdy (ms) má ruční zásah přednost před automatikou
  weather: null,     // { tempC, sunsetMs, fetchedAt } pro zobrazení v appce
  // dnešní doba běhu (ms) + denní energie (Wh) + snapshot včerejška
  runtime: {
    date: '',
    ms: { shelly: 0, pool: 0, solinator: 0 },
    wh: { feed: 0, import: 0, wb: 0, b1: 0, b2: 0 },
    yesterday: null, // { ms:{...}, wh:{...} }
    lastTs: Date.now()
  },
  // segmenty { from, to } za 48 h; wbPlugged = kdy bylo auto připojené (graf režimů)
  timeline: { shelly: [], pool: [], solinator: [], wallbox: [], wbPlugged: [], sauna: [], obeh: [], tvMiky: [], tvElenka: [] },
  aircon: { devices: [], error: null }, // Panasonic klimatizace
  wallbox: { power: null, energy: null, mode: null, status: null, error: null }, // Solax EV charger
  wallboxHistory: [], // { t, w } — výkon nabíječky za poslední 4 dny
  wbAuto: true,       // režim wallboxu: true = automatika (green/fast), false = pevně FAST
  // Typ dne pro wallbox: null = podle kalendáře, jinak ruční volba s platností
  wbDayType: { manual: null, until: 0 },  // ruční „pracovní den / víkend" do zítřejších 12:00
  wbLowSoc: { until: 0 },  // odpolední vybitá baterka drží FAST do zítřejšího ranního okna
  wbModeHistory: [],  // { t, mode } — kdy byl jaký režim (4 dny, jako graf)
  wbLastTarget: null, // poslední režim nastavený automatikou (aby zbytečně necvakal dokola)
  infigy: { error: null }, // data z Infigy (teplota bojleru atd.)
  boilerHistory: [],  // { t, b1, b2 } — teploty bojlerů za poslední 4 dny
  tempAuto: { obyvak: false, loznice: false, elenka: false, miky: false }, // teplotní automatika klimatizace (zap/vyp per pokoj)
  tempAutoOn: 22,    // společná spínací teplota (18–25 °C, jezdec v appce) — Ložnice, Elenka, Miky
  // Pokoje s vlastní mezí. Obývák se řídí podle Shelly čidla v obytné zóně, které ukazuje
  // níž než čidla v klimatizacích, takže jedna společná hodnota by u něj znamenala něco jiného.
  tempAutoOnRooms: { obyvak: 22 },
  // Zimní režim klimatizace drží CÍLOVOU teplotu (ne spínací mez jako v létě), proto
  // vlastní čísla: zapne se při rozdílu 2 °C na kteroukoli stranu, vypne do 1 °C.
  tempAutoWinter: 21,
  tempAutoWinterRooms: { obyvak: 21 },
  // Solinátor jede na denní rozpočet hodin: cíl = základ + bonus za teplotu + boost.
  // Odběhnutý čas se bere z state.runtime.ms.solinator (nuluje se o pražské půlnoci).
  // carryMs je JEN informativní: kolik z boostMs pochází z přenosu předchozího dne.
  // Do výpočtu cíle nevstupuje (ten je základ + bonusMs + boostMs), slouží k rozpisu v appce.
  // bonusTempC/bonusSrc ('fc' = předpověď, 'now' = naměřeno) drží DŮVOD přirážky,
  // ať appka nepíše k číslu teplotu dopočítanou o hodiny později
  solinator: { date: '', bonusMs: 0, bonusTempC: null, bonusSrc: null, bonusFloored: false, boostMs: 0, carryMs: 0, disabledUntil: 0 },
  pvDays: [],        // { d, fcAm, fcPm, actual } — denní odhad vs. skutečná výroba (graf za 10 dní)
  // Odkud si co vzalo ze sítě a kolik z FVE (Wh, po dnech). Pořadí, ve kterém si
  // spotřebiče „berou" z importu, je auto → bazén → zbytek domu; tři pole se pak dají
  // sečíst na celý odběr ze sítě, viz recordGridSplit.
  wbDays: [],        // { d, grid, pv } — auto
  // Jednotlivá nabíjení auta (kvůli analýze, kdy nabíjet): od/do (ms), Wh z FVE, ze sítě
  // v NT a ve VT a totéž po hodinách pražského času (hod: { "18": [pv, nt, vt] }). Viz recordNabijeni.
  wbNabijeni: [],
  poolDays: [],      // { d, grid, pv } — celý okruh bazénu (čerpadlo i solinátor)
  usageDays: [],     // { d, grid, pv } — zbytek domu: oba bojlery, sauna a barák
  // Sauna: aktuální odběr, kdy začalo topení a dokdy kvůli ní drží bazén a solinátor vypnuté
  // scriptAt = kdy naposledy ozval skript ze Shelly (ten shazuje relé do vteřiny);
  // fetchedAt = kdy naposledy dorazilo měření z cloudu (poller po 2 min)
  sauna: { powerW: null, fetchedAt: null, since: 0, alertAt: 0, scriptAt: 0, error: null },
  saunaLimitW: SAUNA_ON_W,     // od kolika W se bere, že sauna topí
  saunaHoldMin: SAUNA_HOLD_MIN, // jak dlouho po posledním nátopu držet relé dole
  saunaBlockUntil: 0,
  saunaDays: [],     // { d, wh, ms } — spotřeba a doba topení po dnech (7 dní)
  saunaRelace: { od: 0, konec: 0 },  // saunování podle HUUM: od zapnutí kamen/světla do vypnutí obojího
  saunaNahrev: { bezici: null, zaznamy: [] },
  topeni: { bezici: null, zaznamy: [] },        // hodinové průměry pro analýzu topení (stránka FVE)  // jak dlouho se sauna nahřívá (podklad pro předpověď)
  saunaZapnuto: { od: 0, naposledy: 0 },  // kdy se dnešní saunování poprvé zaplo (reset 3 h po posledním topení)
  pripominky: pripominkyVychozi(),
  hodiny24: [],      // FVE: Wh po hodinách za posledních ~26 h (viz hodinyPricti)
  terminy: null,     // stránka Termíny: { karty, upozorneno } — null = výchozí (terminyVychozi)
  nakup: [],         // nákupní seznam: { id, text, t }
  nakupOblibene: null, // pravidelně kupované (výchozí doplní nakupOblibeneVychozi)
  oznameni: null,    // upozornění přes celou appku: { id, text, od }
  rohlikVyber: {},   // zapamatované výrobky z Rohlíku: „mléko" → { productId, nazev, … }
  bmwOauth: null,   // přihlášení k BMW CarData: Client ID, tokeny, VIN — nikdy nejde do appky
  rohlikOauth: null, // přihlášení k Rohlíku (OAuth): klient, tokeny — nikdy nejde do appky  // kdy se co naposledy odťuklo + přepínače popelnic
  // { d, feed, imp, b1, b2 } — přetok, odběr ze sítě a oba bojlery po dnech.
  // Zbytek appky má denní řady pro wallbox, bazén, saunu a dům; tyhle čtyři
  // hodnoty se dosud držely jen za dnešek a včerejšek, takže sedmidenní součet
  // z nich nešel poskládat.
  siteDny: [],
  zavlahaDny: [],    // { d, zony: { '3': ms } } — kolik která zóna zalévala (7 dní)
  sekacka: { stin: null, kdy: 0, potiz: null },  // poslední stav z cloudu Anthbotu
  huum: { error: null },  // kamna HUUM (teplota, cíl, dveře, vlhkost, meze jednotky)
  huumSyrove: null,  // poslední odpověď z HUUM tak, jak přišla — jen do diagnostiky
  heatpump: { error: null },  // tepelné čerpadlo bazénu (teplota vody, cíl, režim, příkon)
  months: [],        // { m: '2026-08', sauna, pool, wb } — spotřeba po měsících (Wh)
  tcSpotreba: { dny: [], ts: 0, chyba: null },
  spotreba: { citace: {}, pv: {} },  // stránka Spotřeba: počítadla elektroměru a výroba po dnech  // TČ Aquarea po dnech { d, topeni, voda, chlazeni } kWh
  assistantLog: [],  // { t, text } — co asistent provedl, za 24 h
  sensors: {},       // pokoj -> { tempC, humidity, battery, online, reportedAt, fetchedAt } (Shelly H&T)
  pracky: {},        // pracka|susicka -> { powerW, totalWh, fetchedAt } (Shelly PM, poslední čtení)
  prackyCitac: {},   // pracka|susicka -> stav počítadla (Wh), od kterého se počítá další přírůstek
  prackyDny: [],     // { d, pracka, susicka } Wh po dnech (do Dat k analýze)
  // teploty v pokojích za 24 h pro graf: temps = podle guid klimatizace, sens = Shelly čidla
  airconHistory: []  // { t, temps: { guid: °C }, sens: { pokoj: °C } }
};

const TIMELINE_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const TIMELINE_GAP_MS = 6 * 60 * 1000; // vzorky ~2 min od sebe → menší díra = pořád jeden běh

function mergeSegments(segs) {
  segs.sort((a, b) => a.from - b.from);
  const out = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && s.from - last.to <= TIMELINE_GAP_MS) {
      if (s.to > last.to) last.to = s.to;
    } else {
      out.push({ from: s.from, to: s.to });
    }
  }
  return out;
}

// VW na svém místě podle kamery (čerstvé rozpoznání, snímek je každých 5 min)
function vwStojiDoma(now = Date.now()) {
  const p = state.parkovani;
  return !!(p && p.vw === true && now - (p.kdy || 0) <= 15 * 60000);
}

// Spodní půlka pruhu VW: zásuvka zapnutá. Při výpadku Wi-Fi platí poslední známý stav (relé se
// samo nepřepne), nejvýš 6 h.
function vwZasOnZapis(now = Date.now()) {
  const z = state.vwZasuvka;
  if (!z || z.zapnuto !== true || !(now - Date.parse(z.fetchedAt) < 6 * 3600000)) return;
  pruhZapis('vwZasOn', now);
}
// Horní půlka pruhu BMW: i5 stojí na místě podle kamery (nebo zrovna nabíjí z wallboxu)
function bmwDomaZapis(now = Date.now(), wbW = 0) {
  const p = state.parkovani;
  const wb = state.wallbox || {}, kabel = [1, 2, 3].includes(wb.status) && !wb.error;   // zapojené = stojí tam
  if (kabel || wbW > 300 || (p && p.bmw === true && now - (p.kdy || 0) <= 15 * 60000)) pruhZapis('bmwDoma', now);
}
// Mezera do 6 min se spojí. Prvních 10 min po startu serveru až 25 min: záloha pruhů je po
// nasazení až 10 min stará a v grafu by po každém zůstala díra.
const PRUH_PO_STARTU_MS = 10 * 60000, PRUH_MEZERA_STARTU_MS = 25 * 60000;
function pruhZapis(klic, now) {
  if (!state.timeline[klic]) state.timeline[klic] = [];
  const segs = state.timeline[klic], last = segs[segs.length - 1];
  const poStartu = typeof SERVER_START_TS === 'number' && now - SERVER_START_TS < PRUH_PO_STARTU_MS;
  if (last && now - last.to <= (poStartu ? PRUH_MEZERA_STARTU_MS : TIMELINE_GAP_MS)) last.to = now;
  else segs.push({ from: now, to: now });
}

// Po startu: pruhy VW a BMW zpětně z hodinových záznamů (vwStoji / bmwStoji = podíl hodiny, od
// 21. 12. 2026; na místě BMW stálo do 21. 12. 420d). Neúplná hodina se přilepí k sousední, kde
// auto stálo; osamocená se vynechá.
function vwPruhDopln() {
  pruhDoplnZHodin('vwStoji', 'vwZas');
  pruhDoplnZHodin('bmwStoji', 'bmwDoma', Date.UTC(2026, 11, 21, 23));
  // Než se zapnutí začalo zapisovat, byla zásuvka VW zapnutá pořád (potvrdil uživatel 24. 12. 2026).
  // Starší než 4 dny se maže samo, po 28. 12. tohle nic nedělá.
  const oprav = (klic, od, doT) => {
    const odT = Math.max(od, Date.now() - HISTORY_MAX_AGE_MS);
    if (odT < doT) state.timeline[klic] = mergeSegments((state.timeline[klic] || []).concat({ from: odT, to: doT }));
  };
  oprav('vwZasOn', Date.UTC(2026, 11, 19, 12), Date.UTC(2026, 11, 24, 12, 25));
  // 24. 12. stálo BMW doma celý den i s kabelem (uživatel); díry udělala nasazení
  oprav('bmwDoma', Date.UTC(2026, 11, 23, 22, 20), Date.UTC(2026, 11, 24, 14, 55));
  oprav('wbPlugged', Date.UTC(2026, 11, 23, 22, 20), Date.UTC(2026, 11, 24, 14, 55));
  // Kabel ve wallboxu = i5 stojí na místě
  const kabel = (state.timeline.wbPlugged || []).filter(s => s.from >= Date.UTC(2026, 11, 21, 23));
  if (kabel.length) state.timeline.bmwDoma = mergeSegments((state.timeline.bmwDoma || []).concat(kabel));
}
function pruhDoplnZHodin(pole, klic, odT = 0) {
  const H = 3600000;
  const hod = new Map(((state.topeni && state.topeni.zaznamy) || [])
    .filter(z => typeof z[pole] === 'number' && z.t >= odT).map(z => [z.t, z[pole]]));
  const cela = t => hod.get(t) >= 0.95;
  const segs = [];
  for (const [t, podil] of hod) {
    if (cela(t)) segs.push({ from: t, to: t + H });
    else if (podil > 0 && cela(t - H)) segs.push({ from: t, to: Math.round(t + podil * H) });
    else if (podil > 0 && cela(t + H)) segs.push({ from: Math.round(t + H - podil * H), to: t + H });
  }
  if (segs.length) state.timeline[klic] = mergeSegments((state.timeline[klic] || []).concat(segs));
}

// Data starší než tohle už neúčtujeme — zmrzlá hodnota z mrtvého zdroje by jinak
// „vyráběla" kilowatthodiny a hodiny běhu dál (stejná mez, jakou má runAutomation).
const DATA_MAX_AGE_MS = 10 * 60 * 1000;
function cerstve(ts, maxAgeMs = DATA_MAX_AGE_MS) {
  if (!ts) return false;
  const t = typeof ts === 'number' ? ts : new Date(ts).getTime();
  return Number.isFinite(t) && Date.now() - t <= maxAgeMs;
}

// Výkon wallboxu ve W. Solax hlásí občas 0 i při nabíjení, Infigy zase někdy nabíjení
// nevidí vůbec a vrátí poctivou nulu. Dřív měla Infigy přednost, takže její nula přebila
// tři kilowaty ze Solaxu a wallbox pak chyběl na časové ose i v denních kWh. Bereme toho,
// kdo něco naměřil; null = nemá to ani jeden.
function wallboxWatts() {
  const inf = state.infigy || {};
  const wb = state.wallbox || {};
  const merene = [];
  if (typeof inf.wbPower === 'number' && cerstve(inf.fetchedAt)) merene.push(inf.wbPower * 1000);
  if (typeof wb.power === 'number' && cerstve(wb.fetchedAt)) merene.push(wb.power);
  return merene.length ? Math.max(...merene) : null;
}

// Dolepení časové osy wallboxu z historie výkonu — je to tentýž údaj, jaký kreslí graf
// na stránce Wallbox, a po restartu se do serveru vrátí z telefonu. Díra po nasazení
// (nebo po chvíli, kdy jeden ze zdrojů hlásil nulu) se tím zacelí zpětně.
function backfillWallboxTimeline() {
  const nabijelo = state.wallboxHistory.filter(p => p && typeof p.w === 'number' && p.w > 0);
  if (!nabijelo.length) return;
  const segs = nabijelo.map(p => ({ from: p.t, to: p.t }));
  state.timeline.wallbox = mergeSegments(state.timeline.wallbox.concat(segs));
}

// Dráha „připojeno" se kreslí v posouvacím grafu wallboxu, takže se drží stejně
// dlouho jako jeho data; ostatní dráhy stačí na 48 h (osa na Přehledu kreslí 24 h).
function timelineMaxAge(key) {
  return ['wbPlugged', 'bmwDoma', 'vwZas', 'vwZasOn'].includes(key) ? HISTORY_MAX_AGE_MS : TIMELINE_MAX_AGE_MS;
}

function pruneTimeline() {
  const now = Date.now();
  for (const k of Object.keys(state.timeline)) {
    const cutoff = now - timelineMaxAge(k);
    state.timeline[k] = state.timeline[k].filter(s => s.to >= cutoff);
    for (const s of state.timeline[k]) {
      if (s.from < cutoff) s.from = cutoff;
    }
  }
}

function delay(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ---------- Přihlášení (Google účet nebo jednorázový odkaz e-mailem, přes Firebase) ----------
// Do appky se jednou na zařízení přihlásí přes Firebase Authentication: Google účtem,
// nebo jednorázovým odkazem poslaným e-mailem (jde s jakoukoli adresou, i iCloud).
// Server ověří podpis Firebase ID tokenu (veřejné klíče Googlu), poskytovatele,
// ověřený e-mail ze seznamu povolených, a vydá vlastní dlouhodobou cookie
// (HMAC, 400 dní, průběžně se prodlužuje) — Firebase pak už není potřeba.
// Dokud na serveru chybí FIREBASE_PROJECT_ID, FIREBASE_API_KEY nebo AUTH_SESSION_SECRET,
// přihlášení je vypnuté a appka jede jako dřív (nasazení nikoho nezamkne).
const FIREBASE_PROJECT_ID = (process.env.FIREBASE_PROJECT_ID || '').trim();
const FIREBASE_API_KEY = (process.env.FIREBASE_API_KEY || '').trim();
const FIREBASE_AUTH_DOMAIN = (process.env.FIREBASE_AUTH_DOMAIN || '').trim();   // jinak vlastní doména appky (proxy /__/auth)
const AUTH_SESSION_SECRET = (process.env.AUTH_SESSION_SECRET || '').trim();
const AUTH_EMAILY_VYCHOZI = ['smogrovic@gmail.com', 'zuzana.smogrovicova@gmail.com', 'mikulas.smogrovic@icloud.com', 'elena.smogrovicova@icloud.com'];
const AUTH_EMAILY = ((process.env.AUTH_EMAILY || '').trim() ? process.env.AUTH_EMAILY.split(/[,\s]+/) : AUTH_EMAILY_VYCHOZI)
  .map(e => e.trim().toLowerCase()).filter(Boolean);
const prihlaseniZapnute = !!(FIREBASE_PROJECT_ID && FIREBASE_API_KEY && AUTH_SESSION_SECRET);
if (!prihlaseniZapnute) console.log('Přihlášení vypnuté (chybí FIREBASE_PROJECT_ID / FIREBASE_API_KEY / AUTH_SESSION_SECRET).');
const AUTH_COOKIE = 'solinator_prihlaseni';
// Google účet, nebo odkaz z e-mailu (Firebase ho v tokenu hlásí jako password/emailLink)
const AUTH_POSKYTOVATELE = ['google.com', 'password', 'emailLink'];
const AUTH_PLATNOST_MS = 400 * 86400000;          // nejdelší, co prohlížeče u cookie dovolí
const AUTH_OBNOVIT_PO_MS = 30 * 86400000;         // starší přihlášení se při použití prodlouží
// Obnova dat po startu volá vlastní /restore endpointy — ty projdou s tímhle klíčem
const VNITRNI_KLIC = crypto.randomBytes(24).toString('hex');

const authEmailPovolen = email => typeof email === 'string' && AUTH_EMAILY.includes(email.trim().toLowerCase());
const b64url = buf => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const b64urlDecode = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

function authPodpis(data) { return b64url(crypto.createHmac('sha256', AUTH_SESSION_SECRET).update(data).digest()); }
function authVydej(email, now = Date.now()) {
  const data = b64url(JSON.stringify({ e: email.trim().toLowerCase(), t: now }));
  return data + '.' + authPodpis(data);
}
// → { email, t } nebo null. E-mail se kontroluje proti seznamu i u platné cookie:
// kdo ze seznamu vypadne, přestane mít přístup.
function authOver(token, now = Date.now()) {
  if (!AUTH_SESSION_SECRET || typeof token !== 'string') return null;
  const [data, podpis, nic] = token.split('.');
  if (!data || !podpis || nic !== undefined || !safeEqual(podpis, authPodpis(data))) return null;
  let o;
  try { o = JSON.parse(b64urlDecode(data).toString('utf8')); } catch { return null; }
  if (!o || typeof o.e !== 'string' || !Number.isFinite(o.t) || o.t > now + 60000 || now - o.t > AUTH_PLATNOST_MS) return null;
  if (!authEmailPovolen(o.e)) return null;
  return { email: o.e, t: o.t };
}
function authCookieZ(req) {
  const h = req.get ? req.get('cookie') : '';
  for (const kus of String(h || '').split(';')) {
    const i = kus.indexOf('=');
    if (i > 0 && kus.slice(0, i).trim() === AUTH_COOKIE) return decodeURIComponent(kus.slice(i + 1).trim());
  }
  return null;
}
function authNastavCookie(res, token) {
  res.append('Set-Cookie', `${AUTH_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${Math.floor(AUTH_PLATNOST_MS / 1000)}; HttpOnly; Secure; SameSite=Lax`);
}
function authSmazCookie(res) {
  res.append('Set-Cookie', `${AUTH_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
}

// Veřejné klíče, kterými Firebase podepisuje ID tokeny (rotují se; cache podle max-age)
const FIREBASE_KLICE_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let firebaseKlice = { do: 0, klice: {} };
async function firebaseKliceNacti(now = Date.now()) {
  if (now < firebaseKlice.do && Object.keys(firebaseKlice.klice).length) return firebaseKlice.klice;
  const r = await fetch(FIREBASE_KLICE_URL, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('Klíče Firebase: HTTP ' + r.status);
  const m = /max-age=(\d+)/.exec(r.headers.get('cache-control') || '');
  firebaseKlice = { do: now + (m ? +m[1] * 1000 : 3600000), klice: await r.json() };
  return firebaseKlice.klice;
}
// Ověření Firebase ID tokenu bez knihovny: RS256 podpis klíčem podle `kid`,
// aud = projekt, iss = securetoken, platnost, poskytovatel a ověřený e-mail.
async function firebaseOverToken(idToken, { now = Date.now(), klice = null } = {}) {
  if (typeof idToken !== 'string' || idToken.length > 5000) throw new Error('Chybí token.');
  const casti = idToken.split('.');
  if (casti.length !== 3) throw new Error('Neplatný token.');
  let hlava, telo;
  try { hlava = JSON.parse(b64urlDecode(casti[0])); telo = JSON.parse(b64urlDecode(casti[1])); } catch { throw new Error('Neplatný token.'); }
  if (!hlava || hlava.alg !== 'RS256' || typeof hlava.kid !== 'string') throw new Error('Neplatný token.');
  const k = (klice || await firebaseKliceNacti(now))[hlava.kid];
  if (!k) throw new Error('Neznámý klíč tokenu.');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(casti[0] + '.' + casti[1]), crypto.createPublicKey(k), b64urlDecode(casti[2]));
  if (!ok) throw new Error('Neplatný podpis tokenu.');
  const s = Math.floor(now / 1000);
  if (telo.aud !== FIREBASE_PROJECT_ID || telo.iss !== 'https://securetoken.google.com/' + FIREBASE_PROJECT_ID) throw new Error('Token je pro jiný projekt.');
  if (!(telo.exp > s) || !(telo.iat <= s + 60) || !(telo.auth_time <= s + 60) || typeof telo.sub !== 'string' || !telo.sub) throw new Error('Token vypršel.');
  if (!telo.firebase || !AUTH_POSKYTOVATELE.includes(telo.firebase.sign_in_provider)) throw new Error('Přihlas se Google účtem nebo odkazem z e-mailu.');
  if (typeof telo.email !== 'string' || !telo.email) throw new Error('Účet nemá e-mail.');
  // Odkaz z e-mailu i Google e-mail ověřují; bez ověření by šlo jen zadat cizí adresu
  if (telo.email_verified !== true) throw new Error('E-mail není ověřený — přihlas se odkazem z e-mailu.');
  return { email: telo.email.trim().toLowerCase() };
}

// Adresy pro stroje bez přihlášení: mají vlastní klíč, nebo je volá zařízení,
// které se přihlásit neumí (most na NASu, Shelly, naplánovaná úloha jídelníčku)
const AUTH_VEREJNE_API = [
  'POST /api/zkratka', 'POST /api/jidelnicek/import', 'GET /api/jidelnicek/historie', 'GET /api/auto/nabijeni',
  // Moje finance (jiná doména, vlastní přihlášení Firebase přes Bearer token + CORS)
  'GET /api/auto/nabijeni/fin', 'OPTIONS /api/auto/nabijeni/fin',
  'POST /api/zavlaha/stav', 'POST /api/vysavac/stav', 'POST /api/auto/stav', 'POST /api/sauna/active',
  // Most kamer na NASu (vlastní klíč KAMERY_KLIC, viz kameryMostOk)
  'GET /api/kamery/most/cekej', 'POST /api/kamery/most/seznam', 'POST /api/kamery/most/snimek'
];
const PRIHLASENI_HTML_CESTA = path.join(__dirname, 'public', 'prihlaseni.html');
function prihlaseniBrana(req, res, next) {
  if (!prihlaseniZapnute) return next();
  const cesta = req.path;
  const sezeni = authOver(authCookieZ(req));
  if (sezeni) {
    req.prihlasen = sezeni.email;
    if (Date.now() - sezeni.t > AUTH_OBNOVIT_PO_MS) authNastavCookie(res, authVydej(sezeni.email));   // jednou přihlásit = napořád
    return next();
  }
  if (cesta === '/' || cesta === '/index.html') {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.sendFile(PRIHLASENI_HTML_CESTA);
  }
  if (!cesta.startsWith('/api/')) return next();               // ikony, manifest, sw.js, skripty pro NAS, /__/auth
  if (cesta.startsWith('/api/auth/')) return next();
  if (AUTH_VEREJNE_API.includes(req.method + ' ' + cesta)) return next();
  const vnitrni = req.get('X-Vnitrni');
  if (typeof vnitrni === 'string' && safeEqual(vnitrni, VNITRNI_KLIC)) return next();
  res.setHeader('X-Prihlaseni', 'nutne');
  res.status(401).json({ error: 'Nejsi přihlášený — otevři appku a přihlas se.' });
}
app.use(prihlaseniBrana);

// Firebase přihlašování přes přesměrování potřebuje stránky /__/auth/* na stejné
// doméně jako appka (jinak ho Safari na iPhonu rozbije blokováním cizích cookies).
// Proto je appka přeposílá na <projekt>.firebaseapp.com. Návratová adresa pro Google
// je pak https://<doména appky>/__/auth/handler.
app.all(['/__/auth/*', '/__/firebase/*'], express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
  if (!FIREBASE_PROJECT_ID) return res.status(404).end();
  try {
    const hlavicky = {};
    for (const h of ['content-type', 'accept', 'accept-language', 'user-agent', 'cookie', 'origin', 'referer']) {
      if (req.get(h)) hlavicky[h] = req.get(h);
    }
    const telo = ['GET', 'HEAD'].includes(req.method) ? undefined
      : (Buffer.isBuffer(req.body) ? req.body : (req.body && typeof req.body === 'object' ? JSON.stringify(req.body) : undefined));
    const r = await fetch(`https://${FIREBASE_PROJECT_ID}.firebaseapp.com${req.originalUrl}`, {
      method: req.method, headers: hlavicky, body: telo, redirect: 'manual', signal: AbortSignal.timeout(15000)
    });
    res.status(r.status);
    for (const h of ['content-type', 'cache-control', 'location', 'content-security-policy', 'x-frame-options']) {
      if (r.headers.get(h)) res.setHeader(h, r.headers.get(h));
    }
    const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
    if (cookies.length) res.setHeader('Set-Cookie', cookies);
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (err) {
    res.status(502).send('Přihlašovací služba Firebase neodpovídá.');
  }
});

// ---------- Otisk verze (lišta „nová verze" v appce) ----------
// Build krok appka nemá, takže otisk vzniká při startu serveru = při každém nasazení:
// prvních 12 znaků SHA-256 obsahu index.html. Mění se jen při skutečné změně stránky.
// Do stránky jde jako window.APP_BUILD, na /version.json jako {"build": …}.
// Appka si version.json stahuje a při rozdílu nabídne „Načíst".
const APP_HTML_CESTA = path.join(__dirname, 'public', 'index.html');
function appVerzeNacti() {
  const html = require('fs').readFileSync(APP_HTML_CESTA, 'utf8');
  const build = crypto.createHash('sha256').update(html).digest('hex').slice(0, 12);
  return { build, html: appHtmlZmensi(html).replace('</head>', `<script>window.APP_BUILD = "${build}";</script>\n</head>`) };
}
// Do telefonu jdou jen řádky, které něco dělají: bez celořádkových // komentářů ve skriptu,
// bez /* */ v CSS a <!-- --> v HTML. Kód se nemění — test/verze.js porovnává tokeny skriptu.
function appHtmlZmensi(html) {
  return html.split(/(<script>[\s\S]*?<\/script>|<style>[\s\S]*?<\/style>)/).map((kus, i) => {
    if (i % 2 === 0) return kus.replace(/<!--[\s\S]*?-->/g, '');
    return kus.startsWith('<style>') ? kus.replace(/\/\*[\s\S]*?\*\//g, '') : kus.replace(/^[ \t]*\/\/.*\n/gm, '');
  }).join('');
}
let appVerze = null;
try { appVerze = appVerzeNacti(); } catch (err) { console.error('index.html se nepodařilo načíst:', err.message); }
const BEZ_CACHE = 'no-cache, no-store, must-revalidate';
app.get(['/', '/index.html'], (req, res, next) => {
  if (!appVerze) return next();
  // Prohlížeč si stránku (835 kB) smí uložit, ale při každém otevření se zeptá, jestli
  // je pořád aktuální (no-cache + ETag = otisk buildu). Beze změny dostane 304 a nic
  // nestahuje; po nasazení se otisk změní a přijde nová. Dřív no-store = pokaždé celá.
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('ETag', `"${appVerze.build}"`);
  // Podle téhle hlavičky service worker pozná stránku appky (přihlašovací stránku neukládá)
  res.setHeader('X-Appka-Build', appVerze.build);
  res.type('html');
  // Zabalená předem (940 kB → brotli ~160 kB, gzip ~196 kB); 304 beze změny vyřeší send() podle ETagu
  res.setHeader('Vary', 'Accept-Encoding');
  if (/\bbr\b/.test(req.get('Accept-Encoding') || '')) {
    if (!appVerze.br) appVerze.br = require('zlib').brotliCompressSync(appVerze.html);
    res.setHeader('Content-Encoding', 'br');
    return res.send(appVerze.br);
  }
  if (!/\bgzip\b/.test(req.get('Accept-Encoding') || '')) return res.send(appVerze.html);
  if (!appVerze.gz) appVerze.gz = require('zlib').gzipSync(appVerze.html, { level: 9 });
  res.setHeader('Content-Encoding', 'gzip');
  res.send(appVerze.gz);
});
app.get('/version.json', (req, res) => {
  res.setHeader('Cache-Control', BEZ_CACHE);
  res.json({ build: appVerze ? appVerze.build : null });
});

app.use(express.static(path.join(__dirname, 'public'), {
  // HTML a service worker nikdy necachovat, ať se po deployi appka vždy načte čerstvá
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('sw.js')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
  }
}));
// Týdenní log z telefonu se do výchozích 100 kB nevejde. Obnova ze souboru zálohy
// má vlastní, větší limit (viz /api/zaloha/obnovit) — obecný parser ji přeskočí.
const jsonBezne = express.json({ limit: '512kb' });
app.use((req, res, next) => (req.path === '/api/zaloha/obnovit' ? next() : jsonBezne(req, res, next)));

// Přihlášení: stav (veřejný — přihlašovací stránka z něj bere nastavení Firebase),
// výměna Firebase tokenu za cookie, odhlášení a párovací kód pro další zařízení.
app.get('/api/auth/stav', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const sezeni = prihlaseniZapnute ? authOver(authCookieZ(req)) : null;
  res.json({
    zapnuto: prihlaseniZapnute,
    prihlasen: !prihlaseniZapnute || !!sezeni,
    email: sezeni ? sezeni.email : null,
    firebase: prihlaseniZapnute ? { apiKey: FIREBASE_API_KEY, projectId: FIREBASE_PROJECT_ID,
      authDomain: FIREBASE_AUTH_DOMAIN || req.get('host') } : null
  });
});

app.post('/api/auth/firebase', async (req, res) => {
  if (!prihlaseniZapnute) return res.status(503).json({ error: 'Přihlášení není na serveru nastavené.' });
  if (tooManyAttempts(req.ip)) return res.status(429).json({ error: 'Příliš mnoho pokusů, zkus to za chvíli.' });
  let u;
  try { u = await firebaseOverToken(req.body && req.body.idToken); }
  catch (err) { registerFailedAttempt(req.ip); return res.status(401).json({ error: err.message }); }
  if (!authEmailPovolen(u.email)) {
    registerFailedAttempt(req.ip);
    addLog(`Přihlášení odmítnuto: ${u.email} není mezi povolenými`, 'error');
    return res.status(403).json({ error: `Účet ${u.email} do appky přístup nemá.` });
  }
  unlockAttempts.delete(req.ip);
  authNastavCookie(res, authVydej(u.email));
  addLog(`Přihlášení: ${u.email}`);
  res.json({ ok: true, email: u.email });
});

app.post('/api/auth/odhlasit', (req, res) => {
  authSmazCookie(res);
  res.json({ ok: true });
});

// Kód pro další zařízení: přihlášený si vyžádá 6 číslic (10 min, jednou), nové
// zařízení ho zadá místo přihlášení — hlavně appka na ploše iPhonu: odkaz z e-mailu
// se tam otevře v Safari, ne v appce, a přesměrování na Google nemusí projít.
const AUTH_KOD_PLATI_MS = 10 * 60000;
const authKody = new Map();   // kód → { email, do }
app.post('/api/auth/kod', (req, res) => {
  if (!prihlaseniZapnute) return res.status(503).json({ error: 'Přihlášení není na serveru nastavené.' });
  const sezeni = authOver(authCookieZ(req));
  if (!sezeni) return res.status(401).json({ error: 'Nejsi přihlášený.' });
  const now = Date.now();
  for (const [k, v] of authKody) if (v.do < now) authKody.delete(k);
  let kod;
  do { kod = String(crypto.randomInt(0, 1000000)).padStart(6, '0'); } while (authKody.has(kod));
  authKody.set(kod, { email: sezeni.email, do: now + AUTH_KOD_PLATI_MS });
  res.json({ ok: true, kod, platiDo: now + AUTH_KOD_PLATI_MS });
});
app.post('/api/auth/kod/pouzit', (req, res) => {
  if (!prihlaseniZapnute) return res.status(503).json({ error: 'Přihlášení není na serveru nastavené.' });
  if (tooManyAttempts(req.ip)) return res.status(429).json({ error: 'Příliš mnoho pokusů, zkus to za chvíli.' });
  const kod = String((req.body && req.body.kod) || '').replace(/\D/g, '');
  const z = authKody.get(kod);
  if (!z || z.do < Date.now() || !authEmailPovolen(z.email)) {
    registerFailedAttempt(req.ip);
    return res.status(401).json({ error: 'Kód neplatí — vyžádej si nový.' });
  }
  authKody.delete(kod);
  unlockAttempts.delete(req.ip);
  authNastavCookie(res, authVydej(z.email));
  addLog(`Přihlášení kódem: ${z.email} (další zařízení)`);
  res.json({ ok: true, email: z.email });
});

// ---------- SSE stream pro živé aktualizace ----------

const sseClients = new Set();

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(msg);
    } catch {
      sseClients.delete(res);
    }
  }
}

// Hlášky, které se do logu už nezapisují (automatické přepínání wallboxu, cíl
// solinátoru, spínání klimatizací, ticho čidel, cvakání světel, návrat zdroje po
// výpadku). Zápis jsme odstranili, jenže staré kusy pořád leží v paměti, v telefonu
// i v záloze — a telefon je serveru vrací. Tenhle filtr je při každém úklidu vyhodí,
// takže z appky zmizí hned a nečeká se, až po dvou dnech vypadnou samy.
const LOG_ZASTARALE = [
  /^Wallbox: režim .+ \((automatika|FAST)\)$/,   // „ručně" a „(asistent)" zůstávají
  /^Wallbox: přebytek /,
  /^Solinátor: .+→ dnešní cíl /,
  /^Solinátor: .+(boostu se přenáší|zkrácen o|nedoběhl o|čekám na dopočet)/,
  /^Teplotní automatika — /,
  /^Čidlo .+: (nehlásí|zatím nehlásí|zase hlásí)/,
  /: (zase odpovídá|data znovu naskočila)$/,
  // Diagnostika tepelného čerpadla: našla, co bylo potřeba (WInTemp, SpeedPercentage),
  // a od té doby byly ty řádky jen šum. Zůstává na /api/heatpump/raw a na kartě.
  /^Čerpadlo \(/,
  /^Čerpadlo: diagnostiku /,
  // Schválně úzké na `kód=hodnota`: hláška o čerpadle nesoucí větu se vymetat nemá
  /^Tepelné čerpadlo: \w+=/,
  // „Vše v pořádku" do logu nepatří. Pozor na sousední „připojenÍ … selhalo", které
  // je chybové a zůstat musí — proto se vzor váže na celé „připojeno k Panasonic".
  /^Klima: připojeno k Panasonic/,
  // Světla podle jejich vlastních názvů, ať se seznam nepíše dvakrát
  new RegExp('^(' + LIGHT_KEYS.map(k => DEVICE_LABELS[k]).join('|') + '): ')
];
function logZastaraly(msg) {
  return typeof msg === 'string' && LOG_ZASTARALE.some(re => re.test(msg));
}

function pruneHistory() {
  const cutoff = Date.now() - HISTORY_MAX_AGE_MS;
  const logCutoff = Date.now() - LOG_MAX_AGE_MS;
  while (state.history.length && state.history[0].t < cutoff) state.history.shift();
  while (state.log.length && state.log[0].t < logCutoff) state.log.shift();
  if (state.log.some(e => logZastaraly(e.msg))) state.log = state.log.filter(e => !logZastaraly(e.msg));
  if (state.log.length > LOG_MAX_ENTRIES) state.log = state.log.slice(-LOG_MAX_ENTRIES);
  while (state.wallboxHistory.length && state.wallboxHistory[0].t < cutoff) state.wallboxHistory.shift();
  state.history = thinPoints(state.history, PICK_MAX_KW);
  state.wallboxHistory = thinPoints(state.wallboxHistory, PICK_MAX_W);
  if (Array.isArray(state.vwZasuvkaHistory)) {
    state.vwZasuvkaHistory = thinPoints(state.vwZasuvkaHistory.filter(p => p.t >= cutoff), PICK_MAX_W);
  }
  state.boilerHistory = thinPoints(state.boilerHistory.filter(p => p.t >= cutoff), PICK_LAST);
}

// level: 'error' se v appce vykreslí tučně červeně. Chybové záznamy si navíc drží
// `tEnd` — dokud výpadek trvá, neroste počet řádků, jen se posouvá konec rozsahu.
// `at` = kdy se to STALO (ne kdy jsme na to přišli). Používá to hlídač výpadků: řádek
// má pokrývat celý výpadek, ne jen tu část od jeho odhalení.
function addLog(msg, level, at, sk) {
  const entry = { t: at || Date.now(), msg };
  if (level) entry.level = level;
  if (sk) entry.sk = sk;
  state.log.push(entry);
  pruneHistory();
  broadcast('log', { entry });
  if (level === 'error' && typeof msg === 'string' && typeof problem === 'function') try {
    const i = msg.indexOf(': ');
    problem('log:' + (i > 0 ? msg.slice(0, i) : msg).slice(0, 40), { zdroj: i > 0 ? msg.slice(0, i) : 'Server', zprava: i > 0 ? msg.slice(i + 2) : msg });
  } catch {}
  return entry;
}

// ---------- Log problémů (Log/Nastavení → Log problémů) ----------
// Co nejde (Tuya, Shelly, vysavač, chyby z logu…) i s API voláním, HTTP stavem a
// odpovědí — ať se to dá z appky zkopírovat a poslat Claudovi. Jeden řádek na
// problém (klíč), opakování jen zvýší počet. Tajné hodnoty se vždy vyčistí.
const PROBLEMY_MAX = 60;
const PROBLEMY_STARI_MS = 14 * 24 * 3600000;
const PROBLEM_TAJNE_ENV = ['TUYA_ACCESS_SECRET', 'TUYA_ACCESS_ID', 'SHELLY_AUTH_KEY', 'ICLOUD_APPLE_ID', 'ICLOUD_APP_PASSWORD',
  'DUTY_ICS_URL', 'ANTHBOT_EMAIL', 'ANTHBOT_HESLO', 'HUUM_USER', 'HUUM_PASS', 'ROHLIK_EMAIL', 'ROHLIK_HESLO',
  'AUTH_SESSION_SECRET', 'AUTO_KLIC', 'ZKRATKY_KLIC', 'JIDELNICEK_KLIC', 'KAMERY_KLIC', 'I5_VIN', 'KAMERY_MISTNI_URL'];
function problemCisti(v, max = 500) {
  let s = typeof v === 'string' ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })();
  if (!s) return null;
  for (const k of PROBLEM_TAJNE_ENV) {
    const t = String(process.env[k] || '').trim();
    if (t.length >= 4) s = s.split(t).join('***');
  }
  s = s.replace(/((?:auth_key|access_token|refresh_token|token|password|heslo|secret|sign|client_id|ssecurity|serviceToken|userId)["']?\s*[:=]\s*["']?)[^"'&\s,}]+/gi, '$1***')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '***@***')
    .replace(/\b[A-HJ-NPR-Z0-9]{17}\b/g, '***VIN***');
  return s.length > max ? s.slice(0, max) + '…' : s;
}
function problem(klic, info = {}, at = Date.now()) {
  if (!Array.isArray(state.problemy)) state.problemy = [];
  let p = state.problemy.find(x => x.klic === klic);
  const zprava = problemCisti(info.zprava, 300) || 'neznámá chyba';
  if (!p) {
    p = { klic, zdroj: String(info.zdroj || klic).slice(0, 40), od: at, pocet: 0 };
    state.problemy.push(p);
  } else if (p.vyreseno) {
    // Vrátilo se to → nový výskyt
    p.od = at; p.pocet = 0; delete p.vyreseno;
  }
  p.kdy = at;
  p.pocet++;
  p.zprava = zprava;
  for (const k of ['api', 'http', 'kod', 'odpoved']) {
    if (info[k] !== undefined && info[k] !== null) p[k] = k === 'http' ? Number(info[k]) || null : problemCisti(info[k], k === 'odpoved' ? 600 : 200);
  }
  state.problemy = state.problemy.filter(x => at - (x.kdy || 0) < PROBLEMY_STARI_MS).slice(-PROBLEMY_MAX);
  return p;
}
// Zase to jde → řádek zůstane (ať je vidět, že to bylo), ale označí se jako vyřešený
function problemOk(klic, at = Date.now()) {
  const p = Array.isArray(state.problemy) && state.problemy.find(x => x.klic === klic && !x.vyreseno);
  if (p) p.vyreseno = at;
}

// Závlaha, sekačka a vysavač hlásí každou změnu stavu a za den by z toho bylo
// desítky řádků. Každé z nich proto patří jeden řádek na den: další stavy se k němu
// jen připisují s časem a posouvá se konec rozsahu (`tEnd`). `sk` je skupina —
// podle ní appka i obnova ze zálohy řádek poznají, i když se mu mění text.
// Chyby se sem neposílají, ty mají vlastní řádky.
const LOG_DEN_SKUPINY = ['zavlaha', 'sekacka', 'vysavac'];
const LOG_DEN_MAX_ZNAKU = 300;   // víc neprojde obnovou ze zálohy v telefonu
function pragueHM(at) {
  const { hour, minute } = pragueTime(at);
  return `${hour}:${String(minute).padStart(2, '0')}`;
}
function addLogDen(sk, msg, at = Date.now()) {
  const i = msg.indexOf(': ');
  const prefix = i > 0 ? msg.slice(0, i) : msg;
  const kus = `${pragueHM(at)} ${i > 0 ? msg.slice(i + 2) : ''}`.trim();
  const den = pragueDateString(at);
  let e = null;
  for (let j = state.log.length - 1; j >= 0; j--) {
    const x = state.log[j];
    if (pragueDateString(x.t) < den) break;
    if (x.sk === sk && x.level !== 'error' && pragueDateString(x.t) === den) { e = x; break; }
  }
  if (!e) {
    return addLog(`${prefix}: ${kus}`, undefined, at, sk);
  }
  const hlava = prefix + ': ';
  const telo = e.msg.startsWith(hlava) ? e.msg.slice(hlava.length) : e.msg;
  const kusy = telo.split(' · ').filter(k => k !== '…');
  kusy.push(kus);
  // Přeteklý řádek ztratí nejstarší stavy, nejnovější zůstanou
  let zkraceno = telo.startsWith('… · ');
  const sloz = () => hlava + (zkraceno ? '… · ' : '') + kusy.join(' · ');
  while (sloz().length > LOG_DEN_MAX_ZNAKU && kusy.length > 1) { kusy.shift(); zkraceno = true; }
  e.msg = sloz().slice(0, LOG_DEN_MAX_ZNAKU);
  if (at > e.t) e.tEnd = at;
  broadcast('logUpdate', { entry: e });
  return e;
}

function addAssistantLog(text) {
  if (!text) return;
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  state.assistantLog = state.assistantLog.filter(e => e.t >= cutoff);
  state.assistantLog.push({ t: Date.now(), text });
  if (state.assistantLog.length > 30) state.assistantLog = state.assistantLog.slice(-30);
  broadcast('assistantLog', { log: state.assistantLog });
}

// Jede automatika vůbec, a jede v zimním režimu? Zbytek kódu se ptá jen přes tyhle dvě.
const AUTO_MODES = ['off', 'on', 'winter'];
function autoRunning() { return state.autoMode !== 'off'; }
function isWinter() { return state.autoMode === 'winter'; }

// Stav relé pro appku i s tím, dokdy ho ještě drží časovač v relé. Bez `offBy` by
// u nedostupného relé nebylo poznat, jestli ještě běží, nebo už dávno zhaslo.
function devicePayload(key) {
  const d = state.devices[key];
  if (!d) return d;
  const offBy = releDobehDo(key);
  return offBy ? { ...d, offBy } : d;
}
function devicesPayload() {
  return Object.fromEntries(Object.keys(state.devices).map(k => [k, devicePayload(k)]));
}

// Souhrn topení se mění jednou za hodinu (a pak se rozešle) → pro otevření appky stačí
// nejvýš 5 minut starý výpočet
let topeniStream = { kdy: 0, data: null };
function topeniProStream(now = Date.now()) {
  if (now - topeniStream.kdy > 5 * 60000) topeniStream = { kdy: now, data: topeniPayload() };
  return topeniStream.data;
}
function snapshot() {
  pruneHistory();
  return {
    solax: state.solax,
    devices: devicesPayload(),
    poolPowerW: state.poolPowerW,
    poolPowerAt: state.poolPowerAt,
    poolForce: state.poolForce,
    history: state.history,
    log: state.log,
    autoMode: state.autoMode,
    autoEnabled: autoRunning(),   // starší klienti čtou jen tohle
    manualHold: state.manualHold,
    weather: state.weather,
    pocasiDnes: state.pocasiDnes || null,
    pocasiPoloha: { lat: WEATHER_LAT, lon: WEATHER_LON },
    aquareaProgram: state.aquareaProgram,
    aquareaProgramStav: state.aquareaProgramStav || null,
    zkratky: zkratkyPayload(),
    jidelnicek: state.jidelnicek,
    runtime: runtimePayload(),
    pvDays: state.pvDays,
    wbDays: state.wbDays.slice(-DEN_MAX),
    wbNabijeni: nabijeniPayload(),
    poolDays: state.poolDays,
    bazen: typeof bazenPayload === 'function' ? bazenPayload() : null,
    usageDays: state.usageDays,
    saunaEnabled,
    sauna: saunaPayload(),
    huum: huumPayload(),
    heatpump: heatpumpPayload(),
    saunaDays: state.saunaDays,
    saunaNahrev: state.saunaNahrev,
    saunaAnalyza: saunaAnalyza(),
    topeni: topeniProStream(),
    pracky: prackyPayload(),
    garaz: garazPayload(),
    vwZasuvka: typeof vwZasuvkaPayload === 'function' ? vwZasuvkaPayload() : null,
    saunaZapnuto: state.saunaZapnuto,
    pripominky: state.pripominky,
    terminy: terminyPayload(),
    hodiny24: state.hodiny24 || [],
    nakup: state.nakup,
    nakupOblibene: state.nakupOblibene,
    oznameni: state.oznameni,
    rohlik: rohlikPayload(),
    saunaTimers,
    siteDny: state.siteDny,
    months: state.months,
    tcSpotreba: tcSpotrebaPayload(),
    spotreba: spotrebaPayload(),
    timeline: state.timeline,
    // Rozvrh čerpadla jde do appky odsud, ať se popisek v kartě nemůže rozejít
    // se skutečnými časy
    obehRozvrh: OBEH_ROZVRH,
    tvRozvrh: tvRozvrhPayload(),
    blindsEnabled: tahomaEnabled,
    blindTimers,
    blindRules,
    blindRulesAt,
    prazdniny: prazdninyPayload(),
    lozniceZavreno: lozniceZavrenoPayload(),
    zapadDelayMin: state.zapadDelayMin,
    saunaPoMin: saunaPoMin(),
    relayTimers,
    aircon: state.aircon,
    airconEnabled: panasonicEnabled,
    airconTimers,
    tempAuto: state.tempAuto,
    ...thresholdPayload(),
    solinator: state.solinator,
    solinatorPlan: solinatorPlan(),
    solinatorCatchup: !runtimeKnown(),
    wallbox: state.wallbox,
    wallboxEnabled,
    wallboxHistory: state.wallboxHistory,
    vwZasuvkaHistory: state.vwZasuvkaHistory || [],
    parkovani: typeof parkPayload === 'function' ? parkPayload() : null,
    ...wbSwitchPayload(),
    wbModeHistory: state.wbModeHistory,
    infigy: state.infigy,
    infigyEnabled,
    boilerHistory: state.boilerHistory,
    assistantEnabled: !!process.env.ANTHROPIC_API_KEY,
    assistantLog: state.assistantLog,
    sceny: SCENY,
    calendar: calendarPayload(),
    ...awayPayload(),
    store: storePayload(),
    nukiEnabled,
    zavlaha: zavlahaPayload(),
    vysavac: vysavacPayload(),
    auto: autoPayload(),
    bmw: bmwPayload(),
    sekacka: sekackaPayload(),
    pushEnabled,
    lockEnabled,
    sensors: state.sensors,
    airconHistory: state.airconHistory
  };
}

app.get('/api/stream', (req, res) => {
  // Zabalené gzipem: odchozí data Renderu mají strop 5 GB za měsíc a celý stav má stovky kB.
  // ?gz=0 = nezabalené (appka si o něj řekne, když zabalený stream nepřijde).
  const gz = (req.query || {}).gz !== '0' && /\bgzip\b/.test(req.get('Accept-Encoding') || '');
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    ...(gz ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {})
  });
  res.flushHeaders();
  const klient = gz ? sseGzip(res) : res;
  klient.write(`event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`);
  sseClients.add(klient);
  req.on('close', () => { sseClients.delete(klient); if (gz) klient.konec(); });
});

// Klient streamu s gzipem: každá zpráva se hned vyprázdní (sync flush), nečeká na další
function sseGzip(res) {
  const zl = require('zlib');
  const g = zl.createGzip({ level: 6, flush: zl.constants.Z_SYNC_FLUSH });
  g.on('error', () => {});
  g.pipe(res);
  return { write: msg => g.write(msg), konec: () => { g.unpipe(res); g.destroy(); } };
}

// Heartbeat, ať spojení nezabije proxy kvůli nečinnosti
setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 25000);

// ---------- Solax ----------

async function fetchSolax() {
  if (!SOLAX_TOKEN_ID || !SOLAX_SN) {
    throw Object.assign(new Error('Server není nakonfigurován (chybí SOLAX_TOKEN_ID / SOLAX_SN).'), { status: 500 });
  }

  const url = `${SOLAX_URL}?tokenId=${encodeURIComponent(SOLAX_TOKEN_ID)}&sn=${encodeURIComponent(SOLAX_SN)}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });

  if (!response.ok) {
    throw Object.assign(new Error(`Solax API HTTP ${response.status}`), { status: 502 });
  }

  const data = await response.json();

  if (!data.success) {
    throw Object.assign(new Error(data.exception || 'Solax API vrátilo chybu.'), { status: 502 });
  }

  const r = data.result;
  const dc1 = typeof r.powerdc1 === 'number' ? r.powerdc1 : 0;
  const dc2 = typeof r.powerdc2 === 'number' ? r.powerdc2 : 0;
  const dc3 = typeof r.powerdc3 === 'number' ? r.powerdc3 : 0;
  const dc4 = typeof r.powerdc4 === 'number' ? r.powerdc4 : 0;
  const fveKw = (dc1 + dc2 + dc3 + dc4) / 1000;
  const feedinKw = (r.feedinpower || 0) / 1000;

  // batPower: kladné = baterie se nabíjí (odebírá výkon), záporné = baterie se vybíjí (dodává výkon)
  const batPower = typeof r.batPower === 'number' ? r.batPower : 0;
  const inf = state.infigy || {};
  // Odběry, které mají vlastní dlaždici — měříme je zvlášť a odečteme, ať nejsou ve
  // "spotřebě domu" započítané dvakrát (Bojler 1 = Shelly, Bojler 2 = Infigy, bazén, wallbox)
  const wallboxW = (state.wallbox && typeof state.wallbox.power === 'number') ? state.wallbox.power : 0;
  // Odečítat se smí jen to, co UMÍME ZMĚŘIT. Odběr nedostupného relé (nebo zmrzlých dat)
  // se do domu započítá — jinak by dům vycházel menší, než je, podle staré hodnoty.
  // Infigy jen dokud jsou její data čerstvá — jinak by zmrzlá výroba rozhodila součet
  const infOk = cerstve(inf.fetchedAt);
  const releW = key => {
    const d = state.devices[key];
    return d && d.online === true && cerstve(d.fetchedAt) && typeof d.powerW === 'number' ? d.powerW : 0;
  };
  const boiler1W = releW('shelly');
  const boiler2W = (infOk && typeof inf.hwPower === 'number') ? inf.hwPower * 1000 : 0;
  const poolW = (typeof state.poolPowerW === 'number' && cerstve(state.poolPowerAt)) ? state.poolPowerW : 0;
  // Saunu měříme zvlášť, takže patří mimo „spotřebu domu" — jinak by v ní zmizelo 6 kW
  const saunaSubW = (state.sauna && typeof state.sauna.powerW === 'number' && cerstve(state.sauna.fetchedAt))
    ? state.sauna.powerW : 0;

  // Spotřeba domu (zbytek baráku) = výroba − do baterie − přetok − oba bojlery − bazén − wallbox.
  // Výrobu a tok baterie bereme přednostně z Infigy (shodné s dlaždicemi, živější), přetok ze Solaxu.
  const pvW = (infOk && typeof inf.pvPower === 'number') ? inf.pvPower * 1000 : (dc1 + dc2 + dc3 + dc4);
  const chargeW = (infOk && typeof inf.batteryPower === 'number') ? (-inf.batteryPower * 1000) : batPower; // kladné = nabíjení
  const wallboxSubW = wallboxWatts() ?? wallboxW;
  const houseKw = Math.max(0, (pvW - chargeW - (r.feedinpower || 0) - wallboxSubW - boiler1W - boiler2W - poolW - saunaSubW) / 1000);
  // Spotřeba celého baráku KROMĚ auta = dům + oba bojlery + bazén + sauna. Schválně
  // se nesčítá z těch pěti měřáků (každý má jinou čerstvost a součet by se rozjel),
  // ale bere se ze střídače: co se vyrobilo, mínus do baterie, mínus přetok, mínus auto.
  const loadKw = Math.max(0, (pvW - chargeW - (r.feedinpower || 0) - wallboxSubW) / 1000);
  const batterySoc = typeof r.soc === 'number' ? r.soc : null;

  return {
    fveKw,
    feedinKw,
    houseKw,
    loadKw,
    wallboxKw: wallboxW / 1000,
    batterySoc,
    batPowerKw: batPower / 1000,
    yieldToday: vyrobaDnes(typeof r.yieldtoday === 'number' ? r.yieldtoday : null), // skutečná výroba FVE za dnešek (kWh)
    // Počítadla elektroměru (kWh celkem): odběr ze sítě a přetok — pro měsíční tabulku
    citace: typeof r.consumeenergy === 'number' && typeof r.feedinenergy === 'number'
      ? { imp: r.consumeenergy, feed: r.feedinenergy } : null,
    uploadTime: r.uploadTime,
    fetchedAt: new Date().toISOString()
  };
}

app.get('/api/solax', async (req, res) => {
  try {
    const data = await fetchSolax();
    res.json(data);
  } catch (err) {
    const status = err.status || 502;
    const message = err.name === 'TimeoutError' ? 'Solax API neodpovědělo včas.' : err.message;
    res.status(status).json({ error: message });
  }
});

async function pollSolax() {
  try {
    const data = await fetchSolax();
    state.solax = data;

    // Bod do historie přidáváme max. jednou za 30 s (ruční refresh nemá plnit graf duplicitami)
    let historyPoint = null;
    const last = state.history[state.history.length - 1];
    if (!last || Date.now() - last.t > 30000) {
      historyPoint = { t: Date.now(), kw: data.feedinKw, soc: data.batterySoc, pv: data.fveKw };
      state.history.push(historyPoint);
      pruneHistory();
    }

    checkBatteryFull(data.batterySoc);
    broadcast('solax', { solax: state.solax, historyPoint });
  } catch (err) {
    const message = err.name === 'TimeoutError' ? 'Solax API neodpovědělo včas.' : err.message;
    broadcast('solaxError', { error: message });
  }
}

// ---------- Shelly ----------

// Jméno zařízení do logu problémů („Čidlo miky (9070…)"), ať se nemusí hledat podle ID
function shellyNazev(deviceId) {
  const rele = Object.keys(DEVICES).find(k => DEVICES[k].deviceId === deviceId);
  if (rele) return `${DEVICE_LABELS[rele]} (${deviceId})`;
  const pokoj = Object.keys(TEMP_SENSORS).find(k => TEMP_SENSORS[k].deviceId === deviceId);
  return pokoj ? `teplotní čidlo ${pokoj} (${deviceId})` : `zařízení ${deviceId}`;
}
function shellyProblemStavu(serverUri, deviceId, http, odpoved) {
  const text = typeof odpoved === 'string' ? odpoved : JSON.stringify(odpoved);
  // Každé zařízení má vlastní řádek: jinak by ho hned „vyřešilo" povedené čtení jiného
  problem('shelly-stav:' + deviceId, { zdroj: 'Shelly cloud',
    zprava: `${shellyNazev(deviceId)}: ` + (/device_not_found/.test(text || '')
      ? 'není připojené ke cloudu Shelly — zkontroluj baterii / Wi-Fi a v aplikaci Shelly zapnutý cloud'
      : `stav nejde přečíst (HTTP ${http})`),
    api: `POST ${shellyHost(serverUri)}/device/status (id=${deviceId}, auth_key)`, http, odpoved });
}

// ---- Čtení stavu: staré API + nové v2 ----
// Po bezpečnostním incidentu Shelly (12/2026) staré /device/status umí o běžícím zařízení
// tvrdit online:false nebo „device_not_found". Proto se v takovém případě zeptáme ještě
// API v2 — to vrací až 10 zařízení na jeden dotaz, takže se ptá po dávkách a nejvýš
// jednou za SHELLY_V2_MS, ať se neucpe fronta.
const SHELLY_V2_MS = 60000;
const shellyV2 = new Map();   // server → { ids: Set, t, stavy: Map, chyba, bezi }
// Po přepnutí je starý stav k ničemu — zahodit z obou pamětí
function shellyZapomen(deviceId) {
  shellyCache.delete(deviceId);
  for (const z of shellyV2.values()) z.t = 0;
}
async function shellyStavV2(serverUri, deviceId) {
  const host = shellyHost(serverUri);
  let z = shellyV2.get(host);
  if (!z) {
    // Rovnou všechna známá zařízení toho serveru, ať první kolo nestojí dotaz na každé zvlášť
    const znama = [...Object.values(DEVICES), ...Object.values(TEMP_SENSORS)]
      .filter(d => d.deviceId && d.serverUri && shellyHost(d.serverUri) === host).map(d => d.deviceId);
    shellyV2.set(host, z = { ids: new Set(znama), t: 0, stavy: new Map(), chyba: null, bezi: null });
  }
  const nove = !z.ids.has(deviceId);
  z.ids.add(deviceId);
  if (z.bezi) await z.bezi;
  if (Date.now() - z.t >= SHELLY_V2_MS || (nove && !z.stavy.has(deviceId))) {
    z.bezi = (async () => {
      const stavy = new Map();
      z.chyba = null;
      const ids = [...z.ids];
      for (let i = 0; i < ids.length; i += 10) {
        try {
          const r = await shellyQueued(() => fetch(`https://${host}/v2/devices/api/get?auth_key=${encodeURIComponent(SHELLY_AUTH_KEY)}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: ids.slice(i, i + 10), select: ['status'] }), signal: AbortSignal.timeout(10000)
          }));
          const text = await r.text();
          if (!r.ok) { z.chyba = `HTTP ${r.status} ${text.slice(0, 150)}`; continue; }
          const j = JSON.parse(text);
          for (const d of (Array.isArray(j) ? j : (j && Array.isArray(j.data) ? j.data : []))) {
            if (d && d.id) stavy.set(String(d.id), { online: d.online === true || d.online === 1, status: d.status || null });
          }
        } catch (e) { z.chyba = String(e.message).slice(0, 150); }
      }
      z.stavy = stavy;
      z.t = Date.now();
    })();
    try { await z.bezi; } finally { z.bezi = null; }
  }
  return z.stavy.get(deviceId) || null;
}

// Odpověď starého API → { online, status }; když tvrdí, že zařízení neběží (nebo selhalo),
// rozhodne v2. Vrací null, když neodpovědělo ani jedno.
async function shellyDopln(serverUri, deviceId, stare) {
  if (stare && stare.online) return stare;
  const nove = await shellyStavV2(serverUri, deviceId).catch(() => null);
  const v = nove && nove.status && (nove.online || !stare) ? nove : stare;
  // U relé je offline důležité: do logu problémů napsat, co řekla obě API
  if (Object.values(DEVICES).some(d => d.deviceId === deviceId)) {
    if (v && v.online) problemOk('shelly-offline:' + deviceId);
    else {
      const z = shellyV2.get(shellyHost(serverUri)) || {};
      problem('shelly-offline:' + deviceId, { zdroj: 'Shelly cloud', zprava: `${shellyNazev(deviceId)}: cloud tvrdí, že je offline`,
        api: 'POST /device/status + POST /v2/devices/api/get',
        odpoved: `staré API: ${stare ? 'online=false' : 'chyba'}; v2: ${nove ? 'online=' + nove.online : z.chyba || 'zařízení nevrátilo'}` });
    }
  }
  return v;
}

async function fetchShellyStatus(serverUri, deviceId) {
  if (!SHELLY_AUTH_KEY || !serverUri || !deviceId) {
    throw Object.assign(new Error('Server není nakonfigurován pro toto zařízení.'), { status: 500 });
  }

  const cacheKey = deviceId;
  const cached = shellyCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.value;
  }

  const url = `https://${shellyHost(serverUri)}/device/status`;
  const body = new URLSearchParams({
    id: deviceId,
    auth_key: SHELLY_AUTH_KEY
  });

  let stare = null, chyba = null;
  try {
    const response = await shellyQueued(() => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(10000)
    }));
    if (response.status === 429) {
      // Pokud máme starší cache, raději vrátíme ji než tvrdou chybu
      if (cached) return cached.value;
      // 429 propouštíme dál, ať volající ví, že má počkat a zkusit to znovu
      throw Object.assign(new Error('Shelly API HTTP 429'), { status: 429 });
    }
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (response.ok && data && data.isok) stare = { online: !!data.data?.online, status: data.data?.device_status };
    else chyba = { http: response.status, odpoved: text };
  } catch (err) {
    if (err.status === 429) throw err;
    chyba = { http: null, odpoved: String(err.message) };
  }
  const stav = await shellyDopln(serverUri, deviceId, stare);
  if (!stav) {
    shellyProblemStavu(serverUri, deviceId, chyba.http, chyba.odpoved);
    if (cached) return cached.value;
    throw Object.assign(new Error(chyba.http ? `Shelly API HTTP ${chyba.http}` : chyba.odpoved), { status: 502 });
  }
  problemOk('shelly-stav:' + deviceId);
  const { status, online } = stav;

  // Gen1 relé má klíč "relays": [{ ison: true/false }], Gen2+/Gen3 má "switch:0": { output: true/false }
  let isOn = null;
  let powerW = null;
  if (status?.relays && Array.isArray(status.relays) && status.relays.length > 0) {
    isOn = status.relays[0].ison;
    if (typeof status.relays[0].power === 'number') powerW = status.relays[0].power;
  } else if (status?.['switch:0']) {
    isOn = status['switch:0'].output;
    if (typeof status['switch:0'].apower === 'number') powerW = status['switch:0'].apower;
  }

  // Teplota/vlhkost/baterie — hlásí je H&T čidlo. POZOR: `temperature:0` posílá i relé,
  // ale to je jeho VNITŘNÍ teplota. Jako teplotu v pokoji to smí vzít jen volající,
  // který ví, že jde o čidlo z TEMP_SENSORS (viz pollSensor).
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const tempC = num(status?.['temperature:0']?.tC) ?? num(status?.tmp?.value);
  const humidity = num(status?.['humidity:0']?.rh) ?? num(status?.hum?.value);
  const battery = num(status?.['devicepower:0']?.battery?.percent) ?? num(status?.bat?.value);
  // Cloud přikládá čas poslední aktualizace ve tvaru "2026-08-10 19:30:29" (UTC)
  const updatedRaw = status?._updated;
  const updatedTs = typeof updatedRaw === 'string' ? Date.parse(updatedRaw.replace(' ', 'T') + 'Z') : NaN;

  const result = {
    online: !!online, isOn, powerW,
    tempC, humidity, battery,
    updatedAt: Number.isFinite(updatedTs) ? updatedTs : null
  };
  shellyCache.set(cacheKey, { value: result, ts: Date.now() });
  return result;
}

async function fetchShellyPowerW(deviceId, serverUri = SHELLY_SERVER_URI) {
  const cacheKey = 'pm_' + deviceId;
  const cached = shellyCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.value;

  try {
    const url = `https://${shellyHost(serverUri)}/device/status`;
    const body = new URLSearchParams({ id: deviceId, auth_key: SHELLY_AUTH_KEY });
    const response = await shellyQueued(() => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(10000)
    }));
    const data = response.ok ? await response.json() : null;
    const stav = await shellyDopln(serverUri, deviceId, data && data.isok
      ? { online: data.data?.online !== false, status: data.data?.device_status } : null);
    if (!stav) return null;
    const status = stav.status;
    let powerW = null;
    if (typeof status?.['switch:0']?.apower === 'number') powerW = status['switch:0'].apower;
    else if (typeof status?.['pm1:0']?.apower === 'number') powerW = status['pm1:0'].apower;
    else if (typeof status?.['em:0']?.act_power === 'number') powerW = status['em:0'].act_power;
    // 3EM (tři fáze) hlásí každou fázi zvlášť a k tomu součet
    else if (typeof status?.['em:0']?.total_act_power === 'number') powerW = status['em:0'].total_act_power;
    else if (status?.meters?.[0] && typeof status.meters[0].power === 'number') powerW = status.meters[0].power;

    shellyCache.set(cacheKey, { value: powerW, ts: Date.now() });
    return powerW;
  } catch {
    return null;
  }
}

// Shelly PM: okamžitý příkon a počítadlo energie (Wh celkem). null = nevíme.
async function fetchShellyPm(deviceId, serverUri = SHELLY_SERVER_URI) {
  try {
    const url = `https://${shellyHost(serverUri)}/device/status`;
    const body = new URLSearchParams({ id: deviceId, auth_key: SHELLY_AUTH_KEY });
    const response = await shellyQueued(() => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(10000)
    }));
    const data = response.ok ? await response.json() : null;
    const stav = await shellyDopln(serverUri, deviceId, data && data.isok
      ? { online: data.data?.online !== false, status: data.data?.device_status } : null);
    if (!stav) return null;
    const pm = stav.status?.['pm1:0'] || stav.status?.['switch:0'];
    if (!pm) return null;
    const cislo = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return { powerW: cislo(pm.apower), totalWh: cislo(pm.aenergy && pm.aenergy.total), online: stav.online,
      // Zásuvka (switch:0) hlásí i to, jestli je sepnutá; měřák (pm1:0) ne
      zapnuto: typeof pm.output === 'boolean' ? pm.output : null };
  } catch {
    return null;
  }
}

// Přírůstek počítadla pračky/sušičky do měsíce a dne. První čtení (nebo po výměně
// měřáku, kdy počítadlo spadne) jen nastaví výchozí stav.
function prackyZapocti(klic, totalWh, now = Date.now()) {
  if (!PRACKY[klic] || typeof totalWh !== 'number' || !(totalWh >= 0)) return 0;
  if (!state.prackyCitac || typeof state.prackyCitac !== 'object') state.prackyCitac = {};
  const pred = state.prackyCitac[klic];
  state.prackyCitac[klic] = totalWh;
  if (typeof pred !== 'number') return 0;
  const delta = totalWh - pred;
  if (!(delta > 0) || delta > PRACKY_MAX_SKOK_WH) return 0;
  recordMonth(klic, delta, 1);
  if (!Array.isArray(state.prackyDny)) state.prackyDny = [];
  const d = pragueDateString(now);
  let r = state.prackyDny.find(x => x.d === d);
  if (!r) { r = { d, pracka: 0, susicka: 0 }; state.prackyDny.push(r); }
  r[klic] = Math.round(((r[klic] || 0) + delta) * 10) / 10;
  state.prackyDny.sort((a, b) => a.d.localeCompare(b.d));
  if (state.prackyDny.length > PRACKY_DNU) state.prackyDny = state.prackyDny.slice(-PRACKY_DNU);
  return delta;
}
const PRACKY_DNU = 400;

// Běží pračka / sušička? Začátek = příkon nad 15 W. Konec = 6 min klidu: ani okamžitý příkon,
// ani průměr z počítadla (mezi obrátkami bubnu je chvíli nula, počítadlo ale přibývá).
// Hlásí se jen skutečné praní (aspoň 10 min a 0,1 kWh) a jen čerstvý konec (ne po výpadku).
const PRACKY_BEZI_W = 15, PRACKY_PRUMER_W = 10, PRACKY_KLID_MS = 6 * 60000;
const PRACKY_MIN_MS = 10 * 60000, PRACKY_MIN_WH = 100, PRACKY_STARE_MS = 30 * 60000;
function prackyBeh(klic, r, now = Date.now()) {
  if (typeof r.powerW !== 'number' || r.online === false) return null;    // offline drží poslední příkon
  if (!state.prackyBehy || typeof state.prackyBehy !== 'object') state.prackyBehy = {};
  const wh = typeof r.totalWh === 'number' ? r.totalWh : null;
  const b = state.prackyBehy[klic];
  if (!b) {
    if (r.powerW >= PRACKY_BEZI_W) state.prackyBehy[klic] = { od: now, bral: now, t: now, wh, wh0: wh };
    return null;
  }
  const prumer = wh !== null && b.wh !== null && now > b.t ? (wh - b.wh) / ((now - b.t) / 3600000) : 0;
  const mezera = now - b.t;
  b.t = now; b.wh = wh;
  if (r.powerW >= PRACKY_BEZI_W || prumer >= PRACKY_PRUMER_W) { b.bral = now; return null; }
  if (now - b.bral < PRACKY_KLID_MS) return null;
  delete state.prackyBehy[klic];
  const delka = b.bral - b.od, kolik = wh !== null && b.wh0 !== null ? wh - b.wh0 : 0;
  if (delka < PRACKY_MIN_MS || kolik < PRACKY_MIN_WH || mezera > PRACKY_STARE_MS) return null;
  const min = Math.round(delka / 60000), h = Math.floor(min / 60);
  const text = `Běžela ${h ? h + ' h ' : ''}${min % 60} min, ${(kolik / 1000).toFixed(1).replace('.', ',')} kWh.`;
  sendPushToAll(klic === 'pracka' ? '🧺 Pračka doprala' : '🧺 Sušička dosušila', text).catch(() => {});
  return text;
}

async function pollPracky(now = Date.now()) {
  for (const [klic, cfg] of Object.entries(PRACKY)) {
    const r = await fetchShellyPm(cfg.deviceId, PRACKY_SERVER_URI);
    if (!r) { if (state.pracky[klic]) state.pracky[klic].online = false; continue; }
    state.pracky[klic] = { ...r, fetchedAt: new Date(now).toISOString() };
    prackyZapocti(klic, r.totalWh, now);
    prackyBeh(klic, r, now);
  }
  if (typeof prackyPayload === 'function') broadcast('pracky', { pracky: prackyPayload() });
  // Zásuvka s nabíječkou VW (jeden dotaz navíc za cyklus)
  const z = await fetchShellyPm(VW_ZASUVKA_DEVICE_ID, VW_ZASUVKA_SERVER_URI);
  if (z) {
    // Přírůstek počítadla v klidu (vlastní spotřeba zásuvky) se do kWh nepočítá
    const klid = (state.vwZasuvka && typeof state.vwZasuvka.powerW === 'number' ? state.vwZasuvka.powerW : 0) < VW_ZASUVKA_KLID_W
      && !(typeof z.powerW === 'number' && z.powerW >= VW_ZASUVKA_KLID_W);
    state.vwZasuvka = { ...z, fetchedAt: new Date(now).toISOString() };
    if (klid) state.vwZasuvkaCitac = z.totalWh;
    else vwZasuvkaZapocti(z.totalWh, now);
  } else if (state.vwZasuvka) state.vwZasuvka.online = false;
  // Bod do grafu výkonu (oranžová čára VW vedle modré BMW)
  let bod = null;
  const w = vwZasuvkaW();
  if (w !== null) {
    if (!Array.isArray(state.vwZasuvkaHistory)) state.vwZasuvkaHistory = [];
    bod = { t: now, w: Math.round(w) };
    state.vwZasuvkaHistory.push(bod);
    pruneHistory();
  }
  broadcast('vwZasuvka', { vwZasuvka: vwZasuvkaPayload(now), point: bod });
}

// Přírůstek počítadla zásuvky VW do dne (stejně jako u pračky)
const VW_ZASUVKA_DNU = 800;
function vwZasuvkaZapocti(totalWh, now = Date.now()) {
  if (typeof totalWh !== 'number' || !(totalWh >= 0)) return 0;
  const pred = state.vwZasuvkaCitac;
  state.vwZasuvkaCitac = totalWh;
  if (typeof pred !== 'number') return 0;
  const delta = totalWh - pred;
  if (!(delta > 0) || delta > PRACKY_MAX_SKOK_WH) return 0;
  if (!Array.isArray(state.vwZasuvkaDny)) state.vwZasuvkaDny = [];
  const d = pragueDateString(now);
  let r = state.vwZasuvkaDny.find(x => x.d === d);
  if (!r) { r = { d, wh: 0 }; state.vwZasuvkaDny.push(r); }
  r.wh = Math.round((r.wh + delta) * 10) / 10;
  state.vwZasuvkaDny.sort((a, b) => a.d.localeCompare(b.d));
  if (state.vwZasuvkaDny.length > VW_ZASUVKA_DNU) state.vwZasuvkaDny = state.vwZasuvkaDny.slice(-VW_ZASUVKA_DNU);
  return delta;
}
// Zásuvka VW teď (W), jen z čerstvého čtení; null = nevíme
// Pod VW_ZASUVKA_KLID_W je to jen vlastní spotřeba zásuvky (~4 W) a nabíječky v klidu:
// ukazuje se nula a nic se nepřičítá k autům ani neodečítá z domu.
const VW_ZASUVKA_KLID_W = 10;
function vwZasuvkaW() {
  const z = state.vwZasuvka;
  if (!(z && z.online !== false && typeof z.powerW === 'number' && cerstve(z.fetchedAt))) return null;
  return z.powerW < VW_ZASUVKA_KLID_W ? 0 : z.powerW;
}
function vwZasuvkaPayload(now = Date.now()) {
  const dny = state.vwZasuvkaDny || [];
  const dnes = pragueDateString(now);
  const od7 = pragueDateString(now - 6 * 86400000);
  const kwh = wh => Math.round(wh / 100) / 10;
  return {
    powerW: vwZasuvkaW(),
    zapnuto: state.vwZasuvka && typeof state.vwZasuvka.zapnuto === 'boolean' ? state.vwZasuvka.zapnuto : null,
    online:!!(state.vwZasuvka && state.vwZasuvka.online !== false && cerstve(state.vwZasuvka.fetchedAt)),
    fetchedAt: state.vwZasuvka ? state.vwZasuvka.fetchedAt : null,
    dnesKwh: kwh((dny.find(x => x.d === dnes) || { wh: 0 }).wh),
    tydenKwh: kwh(dny.filter(x => x.d >= od7).reduce((a, x) => a + x.wh, 0)),
    dny: dny.slice(-7)
  };
}
// Pračka + sušička teď (W), jen z čerstvého čtení; null = nevíme
function prackyW() {
  let sum = 0, nekde = false;
  for (const klic of Object.keys(PRACKY)) {
    const p = state.pracky && state.pracky[klic];
    // Offline měřák: Shelly cloud vrací poslední známý příkon (22. 12. 2026 „674 W" celou noc)
    if (p && p.online !== false && typeof p.powerW === 'number' && cerstve(p.fetchedAt)) { sum += Math.max(0, p.powerW); nekde = true; }
  }
  return nekde ? sum : null;
}

async function pollDevice(key) {
  const dev = DEVICES[key];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const status = await fetchShellyStatus(dev.serverUri, dev.deviceId);
      state.devices[key] = { ...status, fetchedAt: new Date().toISOString() };
      break;
    } catch (err) {
      if (err.status === 429 && attempt === 0) {
        await delay(2500);
        continue;
      }
      state.devices[key] = { online: false, isOn: null, powerW: null, fetchedAt: new Date().toISOString() };
      break;
    }
  }
  noteRelayPoll(key);   // jen poller smí rozhodnout, jestli relé žije (viz checkSources)
  broadcast('device', { key, status: devicePayload(key) });
}

// Teplotní čidlo. Na rozdíl od relé se neukládá stav zapnutí — jen naměřené hodnoty.
async function pollSensor(room) {
  const cfg = TEMP_SENSORS[room];
  const prev = state.sensors[room] || {};
  try {
    const s = await fetchShellyStatus(cfg.serverUri, cfg.deviceId);
    // Kdy čidlo naposledy hlásilo. Cloud dává `_updated`; když ne, bereme poslední chvíli,
    // kdy bylo online — bateriové čidlo cloud během spánku hlásí jako offline, takže
    // pouhé `online:false` ještě neznamená, že je hodnota k zahození.
    const reportedAt = s.updatedAt || (s.online ? Date.now() : (prev.reportedAt || null));
    state.sensors[room] = {
      tempC: s.tempC, humidity: s.humidity, battery: s.battery,
      online: s.online, reportedAt, fetchedAt: Date.now()
    };
    checkSensorBattery(room, s.battery);
  } catch {
    // Výpadek dotazu není výpadek čidla — poslední známou hodnotu si necháme
    // a jede se dál podle ní (viz sensorTempC).
    state.sensors[room] = { ...prev, online: false, fetchedAt: Date.now() };
  }
  broadcast('sensor', { room, sensor: state.sensors[room] });
}

// Poslední známá teplota z čidla — BEZ ohledu na stáří. Čidlo hlásí jen při změně
// teploty, takže při stabilní teplotě mlčí a „stará" hodnota je ta správná. Kdyby se po
// pár hodinách ticha sáhlo po čidle v klimatizaci (u stropu, ukazuje o ~2 °C víc),
// klimatizace by naskočila bez důvodu. Nepřidávej sem kontrolu stáří.
// null = čidlo nehlásilo ještě nikdy (čerstvý start serveru).
function sensorTempC(room) {
  const s = state.sensors[room];
  return s && typeof s.tempC === 'number' ? s.tempC : null;
}

// Slabá baterie čidla: push nejvýš jednou za 3 dny na čidlo. Kdy naposledy se drží
// ve state (přežije nasazení) — dřív to byla proměnná v paměti a po každém
// nasazení přišel push znovu.
const SENSOR_BATERIE_PUSH_MS = 3 * 24 * 3600 * 1000;
function checkSensorBattery(room, battery, now = Date.now()) {
  if (typeof battery !== 'number') return false;
  if (!state.sensorBaterieVarovano) state.sensorBaterieVarovano = {};
  const posledni = state.sensorBaterieVarovano[room] || 0;
  if (battery <= SENSOR_LOW_BATTERY && now - posledni >= SENSOR_BATERIE_PUSH_MS) {
    state.sensorBaterieVarovano[room] = now;
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
    const label = (TEMP_AUTO_RULES.find(r => r.key === room) || {}).room || room;
    sendPushToAll('🪫 Slabá baterie čidla', `Teplotní čidlo ${label} hlásí ${Math.round(battery)} %.`);
    return true;
  }
  if (battery > SENSOR_LOW_BATTERY + 10 && posledni) {
    delete state.sensorBaterieVarovano[room];   // po výměně baterie se upozornění zase natáhne
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  }
  return false;
}

let shellyPollRunning = false;

async function pollShelly() {
  if (shellyPollRunning) return;
  shellyPollRunning = true;
  try {
    // Rozestupy mezi dotazy hlídá globální fronta shellyQueued
    for (const key of Object.keys(DEVICES)) {
      await pollDevice(key);
    }
    for (const room of Object.keys(TEMP_SENSORS)) {
      await pollSensor(room);
    }

    // Součet by mlčky spadl, kdyby jeden ze tří měřáků umřel — proto si vedle něj
    // držíme i výsledek každého zvlášť (hlídá ho checkSources)
    const powers = [];
    for (let i = 0; i < POOL_PM_IDS.length; i++) {
      const id = POOL_PM_IDS[i];
      const w = await fetchShellyPowerW(id);
      powers.push(w);
      const prev = state.pmStatus[id] || {};
      state.pmStatus[id] = typeof w === 'number' ? { ok: true, at: Date.now() } : { ok: false, at: prev.at || 0 };
    }
    // Sauna (3EM za jističem) — jeden dotaz navíc za cyklus
    if (saunaEnabled) {
      updateSauna(await fetchShellyPowerW(SAUNA_DEVICE_ID, SAUNA_SERVER_URI));
    }
    // Pračka a sušička (dva měřáky, dva dotazy navíc za cyklus)
    if (SHELLY_AUTH_KEY) await pollPracky();

    const valid = powers.filter(p => typeof p === 'number');
    state.poolPowerW = valid.length > 0 ? valid.reduce((a, b) => a + b, 0) : null;
    // Razítko: bez něj by appka i výpočet spotřeby domu bral zmrzlý součet za platný
    state.poolPowerAt = valid.length > 0 ? Date.now() : null;
    broadcast('poolPower', { totalPowerW: state.poolPowerW, at: state.poolPowerAt });

    updateRuntimes();
  } finally {
    shellyPollRunning = false;
  }
}

// ---------- Denní odhad výroby vs. skutečnost (graf „jak se odhad trefil") ----------
// Zapisuje se PRŮBĚŽNĚ, ne až o půlnoci — kdyby se server v noci restartoval,
// dokončený den je už uložený.
const PV_DAYS_MAX = 14;

// Střídač po půlnoci chvíli drží včerejší `yieldtoday`. Protože se u dne bere maximum,
// zůstal by včerejšek v novém dni napořád. Do čtyř ráno nesvítí → 0; potom se nebere
// hodnota, která je pořád přesně ta včerejší poslední (střídač ještě nevynuloval).
let vyrobaCteni = { d: null, v: null }, vyrobaVcera = null;
function vyrobaDnes(kwh, now = Date.now()) {
  if (kwh === null) return null;
  const d = pragueDateString(now);
  if (vyrobaCteni.d && vyrobaCteni.d !== d) vyrobaVcera = vyrobaCteni.v;
  vyrobaCteni = { d, v: kwh };
  if (vyrobaVcera !== null && kwh !== vyrobaVcera) vyrobaVcera = null;
  return pragueTime(now).hour < 4 || vyrobaVcera !== null ? 0 : kwh;
}

// Oprava dnů do 22. 12. 2026, kam se dostala včerejší výroba: skutečnost se vezme z hodinových
// záznamů (jen dny s celým denním světlem). `opr` = opravený den, záloha ho nesmí zase zvednout.
const PV_OPRAVA_DO = '2026-12-22';
function vyrobaOprava() {
  const dny = new Map();
  for (const z of (state.topeni && state.topeni.zaznamy) || []) {
    const d = pragueDateString(z.t);
    if (d > PV_OPRAVA_DO || typeof z.fveW !== 'number') continue;
    const r = dny.get(d) || { wh: 0, h: new Set() };
    r.wh += z.fveW; r.h.add(pragueTime(z.t).hour);
    dny.set(d, r);
  }
  const dnes = pragueDateString();
  let oprav = 0;
  for (const [d, r] of dny) {
    if (d !== dnes && [7, 8, 9, 10, 11, 12, 13, 14, 15, 16].some(h => !r.h.has(h))) continue;
    const kwh = Math.round(r.wh / 100) / 10;
    const moc = v => typeof v === 'number' && v > kwh * 1.3 + 0.7;
    const den = state.pvDays.find(x => x.d === d);
    if (den && moc(den.actual)) { den.actual = kwh; den.opr = true; oprav++; }
    const mes = state.spotreba && state.spotreba.pv && state.spotreba.pv[d.slice(0, 7)];
    if (mes && moc(mes[d.slice(8)])) { mes[d.slice(8)] = kwh; oprav++; }
  }
  return oprav;
}

function recordPvDay() {
  const d = pragueDateString();
  let rec = state.pvDays.find(r => r.d === d);
  if (!rec) { rec = { d, fcAm: null, fcPm: null, actual: null }; state.pvDays.push(rec); }
  const fc = state.infigy && typeof state.infigy.forecastPv === 'number' ? state.infigy.forecastPv : null;
  const act = state.solax && typeof state.solax.yieldToday === 'number' ? state.solax.yieldToday : null;
  if (fc !== null && fc > 0) {
    // Ranní odhad: první hodnota po 7:00, dál se nepřepisuje (poctivá předpověď dne dopředu)
    if (rec.fcAm === null && pragueTime().hour >= 7) rec.fcAm = fc;
    rec.fcPm = fc; // Večerní odhad: poslední viděná hodnota dne
  }
  // Maximum chrání před restartem serveru, po kterém Solax krátce hlásí 0
  if (act !== null) rec.actual = Math.max(rec.actual || 0, act);
  if (state.pvDays.length > PV_DAYS_MAX) {
    state.pvDays.sort((a, b) => a.d.localeCompare(b.d));
    state.pvDays = state.pvDays.slice(-PV_DAYS_MAX);
  }
}

// ---------- Odkud co bralo: ze sítě vs. z FVE ----------
// Ze sítě je kvůli autu jen to MENŠÍ z odběru ze sítě a výkonu wallboxu: když auto bere
// 1,4 kW a barák zrovna tahá 3 kW, kvůli autu je jen těch 1,4 kW; když auto bere 7 kW
// a ze sítě jde 2 kW, ze sítě jsou 2 kW a zbytek jede z FVE. Co nešlo ze sítě, počítáme
// jako FVE — i když to zrovna teklo z baterky, protože ta se nabíjí ze slunce.
// Počítá se ze vzorků, které už poller stahuje (po 2 min), žádné dotazy navíc.
const DEN_MAX = 14;
// Auto se drží déle: z jeho dnů se počítá cena nabíjení pro jiné appky (FVE/síť, VT/NT).
// Do telefonu (snímek, živé zprávy) jde dál jen posledních DEN_MAX dní.
const WB_DAYS_MAX = 400;
const USAGE_DAYS_MAX = DEN_MAX;
const denMax = pole => (pole === 'wbDays' ? WB_DAYS_MAX : DEN_MAX);

// Společné tělo pro auto, bazén i dům. Každý dostane, kolik importu na něj ještě
// zbylo, a vezme si z toho nejvýš tolik, kolik sám bere.
function recordDen(pole, w, zbylyImportW, dtH, nt = null) {
  if (!(w > 0) || !(dtH > 0)) return;            // nic nebere → den se ani nezakládá
  // Kdyby se ze sítě zrovna dobíjela baterie, nesmí „ze sítě" přerůst spotřebu —
  // ten zbytek do daného okruhu nešel a jako jeho spotřeba se nezapočítá.
  const zeSite = Math.min(w, Math.max(0, zbylyImportW));
  const d = pragueDateString();
  let rec = state[pole].find(r => r.d === d);
  if (!rec) { rec = { d, grid: 0, pv: 0 }; state[pole].push(rec); }
  // Kolik ze sítě šlo v nízkém tarifu (HDO) — kvůli ceně; jen kde se to ví (auto).
  // Den, který už odebíral bez měření tarifu, zůstane bez něj (jinak by NT chybělo).
  if (nt !== null && rec.gridNt === undefined && rec.grid === 0) rec.gridNt = 0;
  if (nt === true && typeof rec.gridNt === 'number') rec.gridNt += zeSite * dtH;
  rec.grid += zeSite * dtH;
  rec.pv += (w - zeSite) * dtH;                  // grid + pv vždy sedne na denní kWh
  if (state[pole].length > denMax(pole)) {
    state[pole].sort((a, b) => a.d.localeCompare(b.d));
    state[pole] = state[pole].slice(-denMax(pole));
  }
}

// wbW = všechna auta (wallbox + zásuvka VW), nabW = jen wallbox (jednotlivá nabíjení)
function recordWbDay(wbW, importW, dtH, nabW = wbW) {
  const nt = typeof hdoNizky === 'function' ? hdoNizky(Date.now()) : null;
  recordDen('wbDays', wbW, importW, dtH, nt);
  recordNabijeni(nabW, importW, dtH, nt);
}

// ---------- Jednotlivá nabíjení auta ----------
// Nabíjení = souvislý úsek, kdy wallbox bere aspoň NAB_PRAH_W. Přestávka do NAB_MEZERA_MS
// (GREEN čeká na slunce, auto si dá pauzu) je pořád totéž nabíjení. Ze sítě je, stejně jako
// u dnů, jen menší z odběru ze sítě a výkonu wallboxu; zbytek je FVE (i z baterky).
const NAB_PRAH_W = 300;
const NAB_MEZERA_MS = 20 * 60 * 1000;
const NAB_MAX = 600;                     // ~2 roky i při denním nabíjení
function recordNabijeni(wbW, importW, dtH, nt, now = Date.now()) {
  if (!(wbW >= NAB_PRAH_W) || !(dtH > 0)) return;
  const zeSite = Math.min(wbW, Math.max(0, importW)) * dtH;
  const pv = Math.max(0, wbW * dtH - zeSite);
  if (!Array.isArray(state.wbNabijeni)) state.wbNabijeni = [];
  let n = state.wbNabijeni[state.wbNabijeni.length - 1];
  if (!n || now - dtH * 3600000 - n.do > NAB_MEZERA_MS) {    // přestávka = od konce minulého vzorku
    n = { od: Math.round(now - dtH * 3600000), do: now, pv: 0, nt: 0, vt: 0, maxW: 0, hod: {} };
    state.wbNabijeni.push(n);
    if (state.wbNabijeni.length > NAB_MAX) state.wbNabijeni = state.wbNabijeni.slice(-NAB_MAX);
  }
  n.do = now;
  n.maxW = Math.max(n.maxW || 0, Math.round(wbW));
  // BMW i5: baterie na začátku a na konci nabíjení (kWh do auta vs. z wallboxu = ztráty)
  const ev = typeof evAktivni === 'function' && evAktivni();
  const soc = ev ? evSocOdhad(now) : null;
  if (soc) {
    if (typeof n.socOd !== 'number') n.socOd = Math.round(soc.pct);
    n.socDo = Math.round(soc.pct);
    // Účinnost jen ze skutečných údajů z auta (dopočet z wallboxu by vrátil předpokládaných
    // 90 %): první a poslední procento, které během nabíjení přišlo, a kolik Wh do té doby teklo
    if (!n.mer) n.mer = [];
    const m = state.evSocRef;
    if (m && m.t >= n.od && !(n.mer.length && n.mer[n.mer.length - 1][0] === m.t)) {
      const bod = [m.t, m.pct, n.pv + n.nt + n.vt];
      if (n.mer.length < 2) n.mer.push(bod); else n.mer[1] = bod;
    }
  }
  // Podrobnosti k analýze (od 12/2026): které auto, proč se nabíjelo, jak dlouho,
  // při jaké teplotě, v jakém režimu wallboxu a křivka výkonu a baterie
  if (!n.auto) { n.auto = 'i5'; n.proc = ev ? evTarget(now).proc : null; }   // wallbox = jen BMW i5
  n.min = (n.min || 0) + dtH * 60;
  const pocasi = state.weather;
  if (pocasi && typeof pocasi.tempC === 'number' && typeof cerstve === 'function' && cerstve(pocasi.fetchedAt, 2 * 3600000)) {
    n.tSum = (n.tSum || 0) + pocasi.tempC * dtH; n.tH = (n.tH || 0) + dtH;
  }
  const tBat = ev ? evTeplotaBaterie() : null;
  if (tBat !== null) { n.bSum = (n.bSum || 0) + tBat * dtH; n.bH = (n.bH || 0) + dtH; }
  const rezim = state.wallbox && state.wallbox.mode;
  if (rezim) { if (!n.rez) n.rez = {}; n.rez[rezim] = (n.rez[rezim] || 0) + dtH * 60; }
  // Z čeho se v kterém režimu nabíjí: slunce / domácí baterie (její vybíjení) / síť, plus hodiny,
  // nejnižší výkon a přebytek před autem — jak se doopravdy chová GREEN a ECO
  const sx = state.solax;
  if (rezim && sx && typeof sx.batPowerKw === 'number' && typeof cerstve === 'function' && cerstve(sx.fetchedAt)) {
    if (!n.zdroj) n.zdroj = {};
    const z = n.zdroj[rezim] || (n.zdroj[rezim] = [0, 0, 0, 0, Math.round(wbW), 0]);
    const bat = Math.min(pv, Math.max(0, -sx.batPowerKw) * 1000 * dtH);
    z[0] += pv - bat; z[1] += bat; z[2] += zeSite; z[3] += dtH;
    z[4] = Math.min(z[4], Math.round(wbW));
    z[5] += ((sx.feedinKw || 0) + sx.batPowerKw) * 1000 * dtH + wbW * dtH;
  }
  if (!n.krivka) n.krivka = [];
  const odZac = Math.round((now - n.od) / 60000);
  const posl = n.krivka[n.krivka.length - 1];
  if ((!posl || odZac - posl[0] >= 5) && n.krivka.length < 300) {
    n.krivka.push([odZac, Math.round(wbW), soc ? Math.round(soc.pct) : null]);
  }
  // Bez známého tarifu (nemělo by nastat) se síť počítá jako VT — dražší, ať odhad nepodceňuje
  const kam = nt === true ? 'nt' : 'vt';
  n.pv += pv; n[kam] += zeSite;
  const h = String(pragueTime(now).hour);
  const hh = n.hod[h] || (n.hod[h] = [0, 0, 0]);
  hh[0] += pv; hh[kam === 'nt' ? 1 : 2] += zeSite;
}
// Pro appku a export: Wh zaokrouhlené, cena podle ceníku (FVE zdarma)
function nabijeniVen(n, podrobne = false) {
  const WB_I5_OD = Date.UTC(2026, 11, 21, 23);       // 22. 12. 2026 0:00 v Praze
  const r = x => Math.round(x);
  const hod = {};
  for (const [h, v] of Object.entries(n.hod || {})) hod[h] = v.map(r);
  const kwh = (n.pv + n.nt + n.vt) / 1000;
  const out = { od: n.od, do: n.do, kwh: Math.round(kwh * 100) / 100, pvWh: r(n.pv), ntWh: r(n.nt), vtWh: r(n.vt), maxW: n.maxW || 0,
    cenaKc: Math.round((n.nt / 1000 * CENIK.nt + n.vt / 1000 * CENIK.vt) * 100) / 100, hod,
    ...(typeof n.socOd === 'number' ? { socOd: n.socOd, socDo: n.socDo } : {}),
    // Do 21. 12. 2026 nabíjelo z wallboxu VW (max 3,5 kW), i když je u 19. 12. zapsané i5
    auto: n.od < WB_I5_OD ? 'vw' : n.auto || 'i5' };
  if (!podrobne) return out;
  // Jen do analýzy (křivka je dlouhá): auto, proč, minuty nabíjení, průměrný výkon,
  // teploty, režimy wallboxu a kolik kWh skončilo v baterii (účinnost)
  if (n.auto) out.proc = n.proc || null;
  if (n.min) { out.nabijeloMin = r(n.min); out.prumW = r(kwh * 1000 / (n.min / 60)); }
  if (n.tH) out.venkuC = Math.round(n.tSum / n.tH * 10) / 10;
  if (n.bH) out.baterieC = Math.round(n.bSum / n.bH * 10) / 10;
  if (n.rez) out.rezimyMin = Object.fromEntries(Object.entries(n.rez).map(([k, v]) => [k, r(v)]));
  if (n.zdroj) {
    out.podleRezimu = Object.fromEntries(Object.entries(n.zdroj).filter(([, z]) => z[3] > 0).map(([k, z]) => [k,
      { slunceWh: r(z[0]), baterieWh: r(z[1]), sitWh: r(z[2]), min: r(z[3] * 60), minW: z[4], prebytekW: r(z[5] / z[3]) }]));
  }
  if (Array.isArray(n.mer)) {
    const [a, b] = n.mer;
    if (a && b && b[1] - a[1] >= 5 && b[2] > a[2]) {
      out.kwhDoBaterie = Math.round((b[1] - a[1]) / 100 * EV_KAPACITA_KWH * 100) / 100;
      out.ucinnost = Math.round(out.kwhDoBaterie / ((b[2] - a[2]) / 1000) * 100) / 100;
    }
  } else if (typeof n.socOd === 'number' && n.auto === 'i5') {
    out.kwhDoBaterie = Math.round((n.socDo - n.socOd) / 100 * EV_KAPACITA_KWH * 100) / 100;
    if (kwh > 0.5 && out.kwhDoBaterie > 0) out.ucinnost = Math.round(out.kwhDoBaterie / kwh * 100) / 100;
  }
  if (n.krivka && n.krivka.length) out.krivka = n.krivka;
  return out;
}
function nabijeniPayload(pocet = 30, podrobne = false) {
  return { cenik: { vt: CENIK.vt, nt: CENIK.nt, nazev: CENIK.nazev, hdoNt: HDO_NT },
    nabijeni: (state.wbNabijeni || []).slice(-pocet).map(n => nabijeniVen(n, podrobne)) };
}
function recordPoolDay(poolW, zbylyImportW, dtH) { recordDen('poolDays', poolW, zbylyImportW, dtH); }
function recordUsageDay(loadW, zbylyImportW, dtH) { recordDen('usageDays', loadW, zbylyImportW, dtH); }

// Pořadí, ve kterém si spotřebiče „berou" ze sítě, je pravidlo, ne náhoda:
// AUTO → BAZÉN → ZBYTEK DOMU. Auto i bazén jsou velké spotřebiče, které se pouštějí
// schválně, takže když zrovna teče proud ze sítě, je to kvůli nim; dům jede pořád.
// Součet těch tří podílů se vždycky rovná celému odběru ze sítě, takže se karty dají
// sečíst a nic se nepočítá dvakrát. Na téhle zásadě to stojí od začátku.
//
// `loadW` je spotřeba všeho kromě auta (ze střídače), `poolW` z měřáků bazénu —
// dvě různá měření, proto se rozdíl ořezává na nulu.
function recordGridSplit({ wbW, poolW, loadW, importW, dtH, nabW = wbW }) {
  const imp = Math.max(0, importW);
  const auto = Math.min(Math.max(0, wbW), imp);
  recordWbDay(wbW, imp, dtH, nabW);

  const poAutu = imp - auto;
  const bazen = Math.min(Math.max(0, poolW), poAutu);
  recordPoolDay(poolW, poAutu, dtH);

  const dumW = Math.max(0, loadW - Math.max(0, poolW));
  const poBazenu = poAutu - bazen;
  recordUsageDay(dumW, poBazenu, dtH);

  return { auto, bazen, dumW, dum: Math.min(dumW, poBazenu) };
}

// ---------- Posledních 24 h po hodinách (FVE: Přehled spotřeby) ----------
// Denní řady umí jen „dnes" a uzavřené dny; klouzavých 24 h z nich nejde. Tady se
// ze stejných vzorků sčítají Wh do hodinových košů (start hodiny v ms). Appka si
// z nich poskládá posledních 24 h (nejstarší koš poměrem). Klíče:
// feed/imp = přetok/odběr, wb/pool/dum = spotřeba okruhů a *Grid jejich díl ze sítě
// (týž řetěz auto → bazén → dům jako denní karty), b1/b2/sauna = bojlery a sauna.
const HODINY24_MAX = 26;
function hodinyPricti(v, dtH, now = Date.now()) {
  if (!(dtH > 0) || !v) return;
  if (!Array.isArray(state.hodiny24)) state.hodiny24 = [];
  const h = Math.floor(now / 3600000) * 3600000;
  let r = state.hodiny24[state.hodiny24.length - 1];
  if (!r || r.h !== h) {
    r = { h };
    state.hodiny24.push(r);
    state.hodiny24 = state.hodiny24.filter(x => x.h > h - HODINY24_MAX * 3600000);
  }
  for (const [k, w] of Object.entries(v)) {
    if (typeof w === 'number' && w > 0) r[k] = Math.round(((r[k] || 0) + w * dtH) * 10) / 10;
  }
}

// ---------- Topení v domě (podklad pro analýzu) ----------
// Stejně jako nahřívání sauny se tu jen sbírají data, ze kterých se pak dá zjistit,
// jak dům topí v závislosti na venkovní teplotě. Jeden záznam = jedna hodina:
// průměr venku, v pokojích (nástěnná čidla), spotřeba domu (bez auta a bazénu)
// a z ní odhad topení. Topení samo měřák nemá, takže se odhaduje: od spotřeby domu
// se odečtou bojlery a sauna (ty měřené jsou), stálý odběr domu (~400 W) a večer
// vaření. Surová čísla se ukládají taky — odhad jde v analýze přepočítat jinak.
const TOPENI_ZAKLAD_W = 400;
const TOPENI_VARENI_W = 500;      // průměr přes večerní hodiny, ne špička plotny
const TOPENI_VARENI_OD = 17;      // včetně (Praha)
const TOPENI_VARENI_DO = 20;      // bez
// Hodinové záznamy (Data k analýze) se drží dva roky — ať jde porovnat stejné měsíce
// meziročně. Dva roky ≈ 17 500 hodin, v Upstash gzipem ~1–2 MB (vlastní klíč).
const TOPENI_DNU = 730;
const TOPENI_MIN_VZORKU = 10;     // hodina s menším pokrytím (výpadek, restart) se zahodí
const TOPENI_SOUHRN_DNU = 14;
const TOPENI_POKOJE = ['obyvak', 'loznice', 'elenka', 'miky'];

// prackyW = pračka + sušička (Shelly PM), měří se od 13. 12. 2026
function topeniOdhadW(dumW, bojleryW, saunaW, hodina, zakladW = TOPENI_ZAKLAD_W, prackyW = 0) {
  if (typeof dumW !== 'number' || !Number.isFinite(dumW)) return null;
  const vareni = hodina >= TOPENI_VARENI_OD && hodina < TOPENI_VARENI_DO ? TOPENI_VARENI_W : 0;
  return Math.max(0, Math.round(dumW - (bojleryW || 0) - (saunaW || 0) - (prackyW || 0) - zakladW - vareni));
}

// Stálý odběr domu z naměřených dat místo pevných 400 W: noční hodiny (0–5 Praha)
// bez bojlerů a sauny, 10. percentil spotřeby — v takové hodině čerpadlo stojí
// nebo jen dobíhá. Málo nocí → pevný odhad.
const TOPENI_ZAKLAD_MIN_HODIN = 20;
function topeniZaklad(zaznamy = state.topeni.zaznamy) {
  const noc = zaznamy.filter(z => typeof z.dumW === 'number' && !(z.bojleryW > 50) && !(z.saunaW > 50) && !(z.prackyW > 50)
    && pragueTime(z.t).hour < 5).map(z => z.dumW).sort((a, b) => a - b);
  if (noc.length < TOPENI_ZAKLAD_MIN_HODIN) return { w: TOPENI_ZAKLAD_W, zDat: false, hodin: noc.length };
  const w = noc[Math.floor(noc.length * 0.1)];
  return { w: Math.round(Math.min(800, Math.max(150, w))), zDat: true, hodin: noc.length };
}
// Odhad topení hodiny s aktuálním stálým odběrem (starší záznamy mají topeniW se starým)
const topeniHodinaW = (z, zakladW) => (typeof z.dumW === 'number'
  ? topeniOdhadW(z.dumW, z.bojleryW, z.saunaW, pragueTime(z.t).hour, zakladW, z.prackyW) : z.topeniW);

// Volá se z updateRuntimes s tím, co se tam zrovna spočítalo. Nevědět se smí cokoli —
// chybějící hodnota se do průměru prostě nepočítá.
// Další výkony do hodinového záznamu (W, průměr hodiny) — podklad pro Data k analýze
const TOPENI_DALSI_W = ['b1W', 'b2W', 'wallboxW', 'vwZasuvkaW', 'bazenW', 'importW', 'pretokW', 'obehW', 'tvW', 'svetlaW'];

// ---- Žrouti v domě: spotřeba domu po 5 minutách (od 25. 12. 2026) ----
// Dům bez aut a bazénu mínus všechno, co má vlastní měřák (bojlery, sauna, pračka, sušička,
// oběhové čerpadlo, televize, světla). Zůstává tepelné čerpadlo (živě ho nic neměří — odečte se
// po dnech) a neměřené spotřebiče; podle skoků a hodin se z toho dají hledat. Po dnech
// { d, w: 288 čísel ve wattech zaokrouhlených na 10, null = nevíme }.
const DUM5_DNU = 60, DUM5_MS = 5 * 60000;
let dum5Ted = null;           // rozběhnutých pět minut { t, s, n }
function dum5Vzorek(w, now = Date.now()) {
  const t = Math.floor(now / DUM5_MS) * DUM5_MS;
  if (dum5Ted && dum5Ted.t !== t) {
    const { hour, minute } = pragueTime(dum5Ted.t), d = pragueDateString(dum5Ted.t);
    if (!Array.isArray(state.dum5)) state.dum5 = [];
    let r = state.dum5.find(x => x.d === d);
    if (!r) { r = { d, w: Array(288).fill(null) }; state.dum5.push(r); state.dum5 = state.dum5.slice(-DUM5_DNU); }
    r.w[hour * 12 + Math.floor(minute / 5)] = Math.round(dum5Ted.s / dum5Ted.n / 10) * 10;
    dum5Ted = null;
  }
  if (typeof w !== 'number' || !Number.isFinite(w)) return;
  if (!dum5Ted) dum5Ted = { t, s: 0, n: 0 };
  dum5Ted.s += Math.max(0, w); dum5Ted.n++;
}
function dum5Obnov(z) {
  if (!Array.isArray(z)) return;
  const dny = new Map(z.filter(r => r && /^\d{4}-\d{2}-\d{2}$/.test(r.d) && Array.isArray(r.w) && r.w.length === 288).map(r => [r.d, { d: r.d, w: r.w.slice() }]));
  for (const r of state.dum5 || []) {
    const s = dny.get(r.d);
    if (!s) dny.set(r.d, r); else r.w.forEach((v, i) => { if (v !== null) s.w[i] = v; });
  }
  state.dum5 = [...dny.values()].sort((a, b) => a.d.localeCompare(b.d)).slice(-DUM5_DNU);
}
// Dům po dnech: co je změřené zvlášť a co zbývá. Topení se kontroluje proti venkovní teplotě
// (přímka kWh podle °C z ostatních dnů). Jen dny s aspoň 22 hodinami; chybějící hodiny průměrem.
const dumBezZnamych = z => z.dumW - (z.bojleryW || 0) - (z.saunaW || 0) - (z.prackyW || 0) - (z.obehW || 0) - (z.tvW || 0) - (z.svetlaW || 0);
function dumDny() {
  const tc = new Map(topeniTcDny().map(x => [x.d, x])), dny = new Map();
  for (const z of state.topeni.zaznamy) {
    if (typeof z.dumW !== 'number') continue;
    const d = pragueDateString(z.t);
    if (!dny.has(d)) dny.set(d, []);
    dny.get(d).push(z);
  }
  const out = [];
  for (const [d, h] of dny) {
    const t = tc.get(d);
    if (h.length < 22 || !t || typeof t.topeniKwh !== 'number') continue;
    const kwh = f => Math.round(h.reduce((a, z) => a + (f(z) || 0), 0) / h.length * 24 / 10) / 100;
    const venku = h.filter(z => typeof z.venkuC === 'number'), noc = h.filter(z => { const x = pragueTime(z.t).hour; return x >= 1 && x < 5; }).map(dumBezZnamych);
    const o = { d, venkuC: venku.length ? Math.round(venku.reduce((a, z) => a + z.venkuC, 0) / venku.length * 10) / 10 : null,
      dumKwh: kwh(z => z.dumW), bojleryKwh: kwh(z => z.bojleryW), saunaKwh: kwh(z => z.saunaW), prackyKwh: kwh(z => z.prackyW),
      obehKwh: kwh(z => z.obehW), tvKwh: kwh(z => z.tvW), svetlaKwh: kwh(z => z.svetlaW), topeniKwh: t.topeniKwh, vodaKwh: t.vodaKwh || 0,
      nocMinW: noc.length ? Math.round(Math.min(...noc)) : null };
    o.zbytekKwh = Math.round((kwh(dumBezZnamych) - o.topeniKwh - o.vodaKwh) * 100) / 100;
    out.push(o);
  }
  const p = out.filter(o => o.venkuC !== null && o.venkuC < 15);
  if (p.length >= 10) {
    const pr = f => p.reduce((a, o) => a + f(o), 0) / p.length, mx = pr(o => o.venkuC), my = pr(o => o.topeniKwh);
    const sxx = pr(o => (o.venkuC - mx) ** 2), k = sxx > 0.5 ? pr(o => (o.venkuC - mx) * (o.topeniKwh - my)) / sxx : 0;
    for (const o of p) o.topeniCekanoKwh = Math.round(Math.max(0, my + k * (o.venkuC - mx)) * 10) / 10;
  }
  return out;
}
// Karta „Kam mizí proud v domě" (Spotřeba): průměrný den z posledních 30 celých dnů
const DUM_KARTA_DNU = 30;
function dumSouhrn(now = Date.now()) {
  const dnes = pragueDateString(now), dny = dumDny().filter(o => o.d < dnes).slice(-DUM_KARTA_DNU);
  if (dny.length < 5) return null;
  const pr = k => Math.round(dny.reduce((a, o) => a + (o[k] || 0), 0) / dny.length * 10) / 10;
  const od = dny[0].d, okno = new Set(dny.map(o => o.d));
  const hod = state.topeni.zaznamy.filter(z => typeof z.dumW === 'number' && okno.has(pragueDateString(z.t)));
  const prumH = (a, b) => { const x = hod.filter(z => { const h = pragueTime(z.t).hour; return h >= a && h < b; }).map(dumBezZnamych); return x.length ? x.reduce((s, v) => s + v, 0) / x.length : 0; };
  // Stálý odběr = spodních 5 % (tehdy čerpadlo stojí a nikdo nic nepouští); po 5 min, až jich bude týden
  const po5 = (state.dum5 || []).filter(r => r.d < dnes && r.d >= od).flatMap(r => r.w.filter(v => v !== null));
  const rada = (po5.length >= 7 * 200 ? po5 : hod.map(dumBezZnamych)).sort((a, b) => a - b);
  const zbytek = pr('zbytekKwh'), stalyW = rada[Math.floor(rada.length * 0.05)];
  const staly = Math.min(zbytek, Math.round(stalyW * 24 / 100) / 10);
  // Večer navíc proti hodinám těsně předtím a potom (topení se tím z velké části odečte)
  const vecer = Math.min(zbytek - staly, Math.max(0, Math.round((prumH(18, 21) - (prumH(15, 18) + prumH(21, 23)) / 2) * 3 / 100) / 10));
  const tyden = dny.slice(-7).filter(o => typeof o.topeniCekanoKwh === 'number'), p7 = k => Math.round(tyden.reduce((a, o) => a + o[k], 0) / tyden.length * 10) / 10;
  return { od, do: dny[dny.length - 1].d, dnu: dny.length, zbytek, topeni: pr('topeniKwh'), voda: Math.round((pr('vodaKwh') + pr('bojleryKwh')) * 10) / 10,
    sauna: pr('saunaKwh'), pracky: pr('prackyKwh'), obeh: pr('obehKwh'), tv: pr('tvKwh'), svetla: pr('svetlaKwh'),
    stalyW: Math.round(stalyW / 10) * 10, staly, vecer, ostatni: Math.max(0, Math.round((zbytek - staly - vecer) * 10) / 10),
    kontrola: tyden.length >= 3 ? { dnu: tyden.length, skutecne: p7('topeniKwh'), cekano: p7('topeniCekanoKwh') } : null };
}
function topeniVzorek({ dumW, bojleryW, saunaW, prackyW, ...dalsi }, now = Date.now()) {
  const t = state.topeni;
  const hodina = Math.floor(now / 3600000) * 3600000;   // Praha má celé hodiny posunu
  if (t.bezici && t.bezici.t !== hodina) topeniUzavri();
  if (!t.bezici) t.bezici = { t: hodina, s: {}, c: {} };
  const b = t.bezici;
  const pridej = (k, v) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return;
    b.s[k] = (b.s[k] || 0) + v;
    b.c[k] = (b.c[k] || 0) + 1;
  };
  pridej('dumW', dumW);
  pridej('bojleryW', bojleryW);
  pridej('saunaW', saunaW);
  pridej('prackyW', prackyW);
  for (const k of TOPENI_DALSI_W) pridej(k, dalsi[k]);
  // Teploty: druhý bojler (Infigy), bazén, sauna; baterie FVE (%)
  const inf = state.infigy;
  if (inf && cerstve(inf.fetchedAt)) pridej('bojler2C', inf.hwTemp);
  const pt = state.poolTemp;
  if (pt && typeof pt.at === 'number' && now - pt.at <= 2 * 3600000) pridej('bazenC', pt.c);
  if (typeof bazenVzorek === 'function') bazenVzorek(now);
  // Bazén po hodinách: podíl hodiny, kdy běžel Solinátor a filtrace (relé Bazén)
  // a kdy bylo otevřené zastřešení (z kamery, jen čerstvé rozpoznání)
  const zap = k => {
    const d = state.devices && state.devices[k];
    return d && typeof d.isOn === 'boolean' && cerstve(d.fetchedAt, 15 * 60000) ? (d.isOn ? 1 : 0) : undefined;
  };
  pridej('solinatorZap', zap('solinator'));
  pridej('filtraceZap', zap('pool'));
  const kr = state.bazenKryt;
  if (kr && kr.stav && now - (kr.kdy || 0) <= 15 * 60000) pridej('krytOtevreno', kr.stav === 'otevreno' ? 1 : 0);
  const pk = state.parkovani;
  if (pk && now - (pk.kdy || 0) <= 15 * 60000) {
    if (typeof pk.vw === 'boolean') pridej('vwStoji', pk.vw ? 1 : 0);
    if (typeof pk.bmw === 'boolean') pridej('bmwStoji', pk.bmw ? 1 : 0);
  }
  const hu = state.huum;
  if (hu && cerstve(hu.fetchedAt)) pridej('saunaC', hu.temperature);
  const sol = state.solax;
  if (sol && cerstve(sol.fetchedAt)) pridej('baterieSoc', sol.batterySoc);
  // BMW i5: baterie (z posledních 6 h), najeto a dojezd — spotřeba podle teploty
  if (state.bmwOauth && state.bmwOauth.vinEv) {
    const ev = bmwShrnutiEv();
    if (ev.socKdy && now - ev.socKdy <= 6 * 3600000) pridej('i5Soc', ev.socPct);
    pridej('i5Km', ev.km);
    pridej('i5DojezdKm', ev.dojezdKm);
    if (typeof evTeplotaBaterie === 'function') pridej('i5BaterieC', evTeplotaBaterie(now) ?? undefined);
  }
  // VW z mostu na NASu (jen čerstvé): baterie, palivo, dojezdy a najeto
  if (typeof autoZive === 'function' && autoZive(now) && autoStav) {
    pridej('vwSoc', autoStav.soc);
    pridej('vwPalivoPct', autoStav.palivoPct);
    pridej('vwElDojezdKm', autoStav.elDojezdKm);
    pridej('vwDojezdKm', autoStav.dojezdKm);
    pridej('vwKm', autoStav.km);
  }
  const w = state.weather;
  if (w && cerstve(w.fetchedAt, 2 * 3600000)) {
    pridej('venkuC', w.tempC);
    // Oblačnost (0–100 %) a jestli je slunce nad obzorem: slunce okny ohřívá pokoje
    pridej('oblacnost', w.oblacnost);
    // Vlhkost, vítr, srážky a mlha: za vlhka kolem nuly čerpadlo namrzá a odtává,
    // vítr zvyšuje tepelnou ztrátu domu
    pridej('vlhkostVenku', w.vlhkostVenku);
    pridej('vitrMs', w.vitrMs);
    pridej('srazkyMm', w.srazkyMm);
    if (typeof w.kod === 'number') pridej('mlha', w.kod >= 700 && w.kod < 800 ? 1 : 0);
    if (Number.isFinite(w.sunriseMs) && Number.isFinite(w.sunsetMs)) {
      // Časy východu a západu jsou z dneška — porovná se čas dne, ne datum
      const den = 86400000, cas = x => ((x % den) + den) % den;
      pridej('slunceNahore', cas(now) >= cas(w.sunriseMs) && cas(now) < cas(w.sunsetMs) ? 1 : 0);
    }
  }
  for (const k of TOPENI_POKOJE) {
    const c = state.sensors[k];
    // Čidlo hlásí jen při změně — ticho do šesti hodin je pořád platná teplota
    if (c && c.reportedAt && now - c.reportedAt <= SENSOR_SILENCE_LOG_MS) {
      pridej('p_' + k, c.tempC);
      pridej('h_' + k, c.humidity);   // vlhkost v pokoji: prudký pokles = větrání
    }
  }
  const ac = state.aircon;
  if (ac && cerstve(ac.fetchedAt, 30 * 60000)) {
    // Kolik klimatizací zrovna topí a jestli topí Aquarea — ať jde topení rozpadnout
    pridej('klimaTopi', (ac.devices || []).filter(d => d.power === true && d.mode === 'heat').length);
    const aq = (ac.aquarea || [])[0];
    if (aq && Array.isArray(aq.zones)) pridej('aqTopi', aq.zones.some(z => z.on) ? 1 : 0);
    // Čidla tepelného čerpadla: venkovní teplota, teplota topné vody a posun křivky zóny
    if (aq) pridej('tcVenkuC', aq.venku);
    const zona = aq && Array.isArray(aq.zones) ? (aq.zones.find(z => z.pouzita !== false) || aq.zones[0]) : null;
    if (zona) { pridej('tcVodaC', zona.temp); pridej('tcPosun', zona.target); }
    // Nádrž na teplou vodu: teplota a cíl; nárůst teploty během hodiny = ohřev vody čerpadlem
    if (aq) {
      pridej('tcNadrzC', aq.tankTemp);
      pridej('tcNadrzCil', aq.tankTarget);
      if (typeof aq.tankTemp === 'number' && Number.isFinite(aq.tankTemp)) {
        if (b.nadrzPrvni === undefined) b.nadrzPrvni = aq.tankTemp;
        b.nadrzPosledni = aq.tankTemp;
        // Nejnižší a nejvyšší teplota v hodině: odběr (sprcha) a dohřev jsou vidět i uvnitř hodiny
        b.nadrzMin = b.nadrzMin === undefined ? aq.tankTemp : Math.min(b.nadrzMin, aq.tankTemp);
        b.nadrzMax = b.nadrzMax === undefined ? aq.tankTemp : Math.max(b.nadrzMax, aq.tankTemp);
        topeniVodaVzorek(aq.tankTemp, now);
      }
    }
  }
  // Výroba FVE jako míra oslunění (sluneční teplo okny)
  const sx = state.solax;
  if (sx && cerstve(sx.fetchedAt) && typeof sx.fveKw === 'number') pridej('fveW', Math.max(0, sx.fveKw * 1000));
}

// ---- Teplá voda po dnech ----
// Jeden záznam na den: kolik měla nádrž v 6:30 (ranní sprcha), kam nejníž spadla
// do 11:00, kolik měla těsně před poledním ohřevem a v 18:00. Podle toho jde poznat,
// jestli program vody stačí, nebo se dá ubrat.
const TOPENI_VODA_DNU = 90;
const TOPENI_VODA_RANO = 6 * 60 + 30, TOPENI_VODA_POLEDNE = 11 * 60, TOPENI_VODA_VECER = 18 * 60;
function topeniVodaVzorek(tempC, now = Date.now()) {
  if (typeof tempC !== 'number' || !Number.isFinite(tempC)) return;
  const t = state.topeni;
  if (!Array.isArray(t.voda)) t.voda = [];
  const d = pragueDateString(now), pt = pragueTime(now), m = pt.hour * 60 + pt.minute;
  let r = t.voda.find(x => x.d === d);
  if (!r) {
    r = { d };
    t.voda.push(r);
    t.voda.sort((a, c) => a.d.localeCompare(c.d));
    if (t.voda.length > TOPENI_VODA_DNU) t.voda.splice(0, t.voda.length - TOPENI_VODA_DNU);
  }
  const v = Math.round(tempC * 10) / 10;
  if (m >= TOPENI_VODA_RANO && m < TOPENI_VODA_RANO + 30 && r.v0630 === undefined) r.v0630 = v;
  if (m >= TOPENI_VODA_RANO && m < TOPENI_VODA_POLEDNE) {
    r.minRano = r.minRano === undefined ? v : Math.min(r.minRano, v);
    r.pred11 = v;   // poslední vzorek před 11:00
  }
  if (m >= TOPENI_VODA_VECER && m < TOPENI_VODA_VECER + 30 && r.v1800 === undefined) r.v1800 = v;
  r.max = r.max === undefined ? v : Math.max(r.max, v);
}
const TOPENI_VODA_POLE = ['v0630', 'minRano', 'pred11', 'v1800', 'max'];
function topeniVodaDny(pocet = TOPENI_VODA_DNU) {
  return (state.topeni.voda || []).slice(-pocet).map(r => ({ ...r }));
}

// ---- Odhad účinnosti čerpadla (COP) ----
// Teplo, které čerpadlo dodá, se neměří (chybí průtok). COP se proto odhaduje z teplot:
// polovina Carnotovy účinnosti mezi kondenzací (topná voda + 3 K) a výparem (venku − 6 K).
// Pro vzduch-voda to sedí na ±15 % a hlavně správně ukazuje, co udělá každý stupeň vody.
function topeniCop(vodaC, venkuC) {
  if (![vodaC, venkuC].every(x => typeof x === 'number' && Number.isFinite(x))) return null;
  const tk = vodaC + 3 + 273.15, tv = venkuC - 6 + 273.15;
  if (tk - tv < 8) return null;
  return Math.round(Math.min(7, Math.max(1.5, 0.5 * tk / (tk - tv))) * 100) / 100;
}
// Hodina, kdy čerpadlo topilo do domu (ne do nádrže) a známe teploty
function topeniCopHodiny(z) {
  if (!(z.aqTopi >= 0.5) || z.tcNadrzNarust > 3) return null;
  return topeniCop(z.tcVodaC, typeof z.tcVenkuC === 'number' ? z.tcVenkuC : z.venkuC);
}
const TOPENI_COP_MIN_HODIN = 12;
function topeniCopSouhrn(now = Date.now(), dnu = 7) {
  const od = now - dnu * 86400000;
  const h = state.topeni.zaznamy.filter(z => z.t >= od).map(z => ({ z, cop: topeniCopHodiny(z) })).filter(x => x.cop !== null);
  if (h.length < TOPENI_COP_MIN_HODIN) return null;
  const prumer = f => h.reduce((s, x) => s + f(x), 0) / h.length;
  const voda = prumer(x => x.z.tcVodaC), venku = prumer(x => (typeof x.z.tcVenkuC === 'number' ? x.z.tcVenkuC : x.z.venkuC));
  const cop = topeniCop(voda, venku), nizsi = topeniCop(voda - 1, venku);
  if (cop === null) return null;
  return { cop, hodin: h.length, vodaC: Math.round(voda * 10) / 10, venkuC: Math.round(venku * 10) / 10,
    // o kolik procent méně elektřiny na stejné teplo, když je topná voda o 1 °C nižší
    usporaNaStupenPct: nizsi ? Math.round((1 - cop / nizsi) * 1000) / 10 : null };
}

function topeniUzavri() {
  const t = state.topeni;
  const b = t.bezici;
  t.bezici = null;
  if (!b || (b.c.dumW || 0) < TOPENI_MIN_VZORKU) return null;
  const prumer = k => (b.c[k] ? b.s[k] / b.c[k] : null);
  const zaokr = (v, d) => Math.round(v * d) / d;
  const z = { t: b.t, n: b.c.dumW };
  const venku = prumer('venkuC');
  if (venku !== null) z.venkuC = zaokr(venku, 10);
  const mraky = prumer('oblacnost');
  if (mraky !== null) z.oblacnost = Math.round(mraky);
  const slunce = prumer('slunceNahore');
  if (slunce !== null) z.slunceNahore = zaokr(slunce, 100);
  const vlhko = prumer('vlhkostVenku');
  if (vlhko !== null) z.vlhkostVenku = Math.round(vlhko);
  const vitr = prumer('vitrMs');
  if (vitr !== null) z.vitrMs = zaokr(vitr, 10);
  const srazky = prumer('srazkyMm');
  if (srazky !== null) z.srazkyMm = zaokr(srazky, 10);
  const mlha = prumer('mlha');
  if (mlha !== null) z.mlha = zaokr(mlha, 100);
  const pokoje = {}, pokojeVlhkost = {};
  for (const k of TOPENI_POKOJE) {
    const v = prumer('p_' + k);
    if (v !== null) pokoje[k] = zaokr(v, 10);
    const h = prumer('h_' + k);
    if (h !== null) pokojeVlhkost[k] = Math.round(h);
  }
  if (Object.keys(pokoje).length) z.pokoje = pokoje;
  if (Object.keys(pokojeVlhkost).length) z.pokojeVlhkost = pokojeVlhkost;
  for (const k of ['dumW', 'bojleryW', 'saunaW', 'prackyW', ...TOPENI_DALSI_W]) {
    const v = prumer(k);
    if (v !== null) z[k] = Math.round(v);
  }
  for (const k of ['bojler2C', 'bazenC', 'saunaC', 'baterieSoc', 'i5Soc', 'i5Km', 'i5DojezdKm', 'i5BaterieC',
    'vwSoc', 'vwPalivoPct', 'vwElDojezdKm', 'vwDojezdKm', 'vwKm']) {
    const v = prumer(k);
    if (v !== null) z[k] = zaokr(v, 10);
  }
  for (const k of ['solinatorZap', 'filtraceZap', 'krytOtevreno', 'vwStoji', 'bmwStoji']) {
    const v = prumer(k);
    if (v !== null) z[k] = zaokr(v, 100);
  }
  const klima = prumer('klimaTopi');
  if (klima !== null) z.klimaTopi = zaokr(klima, 10);
  const aq = prumer('aqTopi');
  if (aq !== null) z.aqTopi = zaokr(aq, 100);
  for (const k of ['tcVenkuC', 'tcVodaC', 'tcPosun', 'tcNadrzC', 'tcNadrzCil']) {
    const v = prumer(k);
    if (v !== null) z[k] = zaokr(v, 10);
  }
  if (typeof b.nadrzPrvni === 'number') z.tcNadrzNarust = zaokr(b.nadrzPosledni - b.nadrzPrvni, 10);
  if (typeof b.nadrzMin === 'number') { z.tcNadrzMin = zaokr(b.nadrzMin, 10); z.tcNadrzMax = zaokr(b.nadrzMax, 10); }
  const fve = prumer('fveW');
  if (fve !== null) z.fveW = Math.round(fve);
  z.topeniW = topeniOdhadW(z.dumW, z.bojleryW, z.saunaW, pragueTime(b.t).hour, topeniZaklad(t.zaznamy).w, z.prackyW);
  t.zaznamy.push(z);
  const od = Date.now() - TOPENI_DNU * 86400000;
  t.zaznamy = t.zaznamy.filter(r => r.t >= od);
  broadcast('topeni', { topeni: topeniPayload() });
  if (typeof storeTopeniUloz === 'function') storeTopeniUloz().catch(() => {});
  return z;
}

// Do appky jde jen denní souhrn — celá řada má stovky kilobajtů a stahuje se
// až tlačítkem (GET /api/topeni)
function topeniSouhrn(zaznamy = state.topeni.zaznamy) {
  const dny = new Map();
  const zakladW = topeniZaklad(zaznamy).w;
  for (const z of zaznamy) {
    const d = pragueDateString(z.t);
    let r = dny.get(d);
    if (!r) { r = { d, hodin: 0, wh: 0, venku: [], pokoje: [] }; dny.set(d, r); }
    r.hodin++;
    const w = topeniHodinaW(z, zakladW);
    if (typeof w === 'number') r.wh += w;
    if (typeof z.venkuC === 'number') r.venku.push(z.venkuC);
    const p = Object.values(z.pokoje || {});
    if (p.length) r.pokoje.push(p.reduce((a, b) => a + b, 0) / p.length);
  }
  const prumer = a => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length * 10) / 10 : null);
  return [...dny.values()].sort((a, b) => a.d.localeCompare(b.d)).slice(-TOPENI_SOUHRN_DNU)
    .map(r => {
      const out = { d: r.d, hodin: r.hodin, topeniKwh: Math.round(r.wh / 100) / 10,
        venkuC: prumer(r.venku), pokojeC: prumer(r.pokoje) };
      // Skutečná spotřeba TČ z Comfort Cloudu, když ji den má — odhad zůstává vedle
      const tc = ((state.tcSpotreba && state.tcSpotreba.dny) || []).find(x => x.d === r.d);
      if (tc && typeof tc.topeni === 'number') out.tcTopeniKwh = tc.topeni;
      if (tc && typeof tc.voda === 'number') out.tcVodaKwh = tc.voda;
      return out;
    });
}

// Denní spotřeba TČ z Comfort Cloudu za celou dobu, co ji appka má (od ledna 2025)
function topeniTcDny() {
  return ((state.tcSpotreba && state.tcSpotreba.dny) || []).map(x => {
    const o = { d: x.d };
    if (typeof x.topeni === 'number') o.topeniKwh = x.topeni;
    if (typeof x.voda === 'number') o.vodaKwh = x.voda;
    if (typeof x.chlazeni === 'number' && x.chlazeni > 0) o.chlazeniKwh = x.chlazeni;
    if (typeof x.venku === 'number') o.venkuC = x.venku;
    return o;
  });
}

// Hodinové záznamy do exportu: topeniW s aktuálním stálým odběrem a hodinová
// spotřeba TČ z Comfort Cloudu, pokud ji pro tu hodinu máme
function topeniExportZaznamy() {
  const zakladW = topeniZaklad().w;
  const hod = new Map(((state.tcSpotreba && state.tcSpotreba.hodiny) || []).map(x => [x.k, x]));
  return state.topeni.zaznamy.map(z => {
    const o = { ...z, topeniW: topeniHodinaW(z, zakladW) };
    const cop = topeniCopHodiny(z);
    if (cop !== null) o.copOdhad = cop;
    const tc = hod.get(pragueDateString(z.t) + ' ' + String(pragueTime(z.t).hour).padStart(2, '0'));
    if (tc && typeof tc.topeni === 'number') o.tcTopeniWh = Math.round(tc.topeni * 1000);
    if (tc && typeof tc.voda === 'number') o.tcVodaWh = Math.round(tc.voda * 1000);
    return o;
  });
}

function topeniModel() {
  const z = topeniZaklad();
  return { zakladW: z.w, zakladZDat: z.zDat, zakladHodin: z.hodin,
    vareniW: TOPENI_VARENI_W, vareniOd: TOPENI_VARENI_OD, vareniDo: TOPENI_VARENI_DO };
}

// Rozbor po dnech: kolik kWh topení přibude na každý stupeň chladněji, od jaké
// venkovní teploty se topí, a týden proti minulému přepočtený na denostupně.
// Přednostně změřená spotřeba TČ (Comfort Cloud, teplota z čidla TČ), jinak odhad.
const TOPENI_ANALYZA_DNU = 60, TOPENI_DENOSTUPNE_ZAKLAD = 18;
function topeniAnalyza(now = Date.now()) {
  const dnes = pragueDateString(now);
  const od = pragueDateString(now - TOPENI_ANALYZA_DNU * 86400000);
  let dny = ((state.tcSpotreba && state.tcSpotreba.dny) || [])
    .filter(x => x.d >= od && x.d < dnes && typeof x.topeni === 'number' && typeof x.venku === 'number')
    .map(x => ({ d: x.d, kwh: x.topeni, venku: x.venku }));
  let zdroj = 'tc';
  if (dny.length < 5) {
    zdroj = 'odhad';
    dny = topeniSouhrn().filter(x => x.d < dnes && x.hodin >= 20 && typeof x.venkuC === 'number')
      .map(x => ({ d: x.d, kwh: x.topeniKwh, venku: x.venkuC }));
  }
  const out = { zdroj, dnu: dny.length };
  const model = topeniRegrese(dny);
  if (model) {
    out.kwhNaK = Math.round(-model.b * 100) / 100;
    out.bodZlomuC = Math.round(-(model.a + model.c * model.fvePrumer) / model.b * 10) / 10;
    out.wNaK = Math.round(-model.b * 1000 / 24);
    out.regreseDnu = model.n;
    out.rozptylKwhDen = Math.round(model.sd * 10) / 10;
    if (model.c) out.slunceKwhNaKwhFve = Math.round(-model.c * 100) / 100;
  }
  const tyden = (odDni, doDni) => {
    const a = pragueDateString(now - odDni * 86400000), b = pragueDateString(now - doDni * 86400000);
    const t = dny.filter(x => x.d >= a && x.d < b);
    if (t.length < 4) return null;
    const kwh = t.reduce((s, x) => s + x.kwh, 0);
    const ds = t.reduce((s, x) => s + Math.max(0, TOPENI_DENOSTUPNE_ZAKLAD - x.venku), 0);
    return { dnu: t.length, kwhDen: Math.round(kwh / t.length * 10) / 10,
      venkuC: Math.round(t.reduce((s, x) => s + x.venku, 0) / t.length * 10) / 10,
      kwhNaDenostupen: ds > 0 ? Math.round(kwh / ds * 100) / 100 : null,
      ...topeniProtiPocasi(model, t) };
  };
  out.tyden = tyden(7, 0);
  out.minuly = tyden(14, 7);
  const cop = topeniCopSouhrn(now);
  if (cop) out.cop = cop;
  const porovnani = topeniPorovnani(now, model);
  if (porovnani.length) out.porovnani = porovnani;
  return out;
}

// Regrese denní spotřeby topení: kWh = a + b·venku (+ c·výroba FVE v kWh, pokud slunce
// přímku zpřesní — sluneční teplo okny ubírá topení). Jen dny, kdy se topí; teplé dny
// by přímku zploštily. sd = rozptyl skutečných dní kolem přímky (kWh/den).
const TOPENI_REGRESE_MIN_DNU = 5, TOPENI_SLUNCE_MIN_DNU = 10;
function topeniRegrese(dny) {
  const r = dny.filter(x => x.venku < 15 && x.kwh > 0);
  if (r.length < TOPENI_REGRESE_MIN_DNU) return null;
  const fit = (body, sloupcu) => {   // nejmenší čtverce, normální rovnice + Gaussova eliminace
    const k = sloupcu + 1;
    const M = Array.from({ length: k }, () => new Array(k + 1).fill(0));
    for (const p of body) {
      const x = [1, p.venku, p.fve].slice(0, k);
      for (let i = 0; i < k; i++) { for (let j = 0; j < k; j++) M[i][j] += x[i] * x[j]; M[i][k] += x[i] * p.kwh; }
    }
    for (let i = 0; i < k; i++) {
      let piv = i;
      for (let j = i + 1; j < k; j++) if (Math.abs(M[j][i]) > Math.abs(M[piv][i])) piv = j;
      if (Math.abs(M[piv][i]) < 1e-9) return null;
      [M[i], M[piv]] = [M[piv], M[i]];
      for (let j = 0; j < k; j++) if (j !== i) {
        const f = M[j][i] / M[i][i];
        for (let l = i; l <= k; l++) M[j][l] -= f * M[i][l];
      }
    }
    const beta = M.map((row, i) => row[k] / row[i]);
    const zbytky = body.map(p => p.kwh - (beta[0] + beta[1] * p.venku + (k > 2 ? beta[2] * p.fve : 0)));
    const sd = body.length > k ? Math.sqrt(zbytky.reduce((s, z) => s + z * z, 0) / (body.length - k)) : 0;
    return { a: beta[0], b: beta[1], c: k > 2 ? beta[2] : 0, sd, n: body.length };
  };
  let m = fit(r, 1);
  if (!m || m.b >= 0) return null;
  m.fvePrumer = 0;
  // Slunce: jen pokud je k dispozici dost dní s výrobou FVE a přímku opravdu zpřesní
  const pv = new Map((state.pvDays || []).filter(x => typeof x.actual === 'number').map(x => [x.d, x.actual]));
  const sFve = r.filter(x => pv.has(x.d)).map(x => ({ ...x, fve: pv.get(x.d) }));
  if (sFve.length >= TOPENI_SLUNCE_MIN_DNU) {
    const jenTeplota = fit(sFve, 1), sSluncem = fit(sFve, 2);
    if (jenTeplota && sSluncem && sSluncem.b < 0 && sSluncem.c < 0 && sSluncem.sd < jenTeplota.sd * 0.95) {
      m = sSluncem;
      m.fvePrumer = sFve.reduce((s, x) => s + x.fve, 0) / sFve.length;
      m.fve = pv;
    }
  }
  return m;
}

// Kolik by dům při takovém počasí topil podle regrese a o kolik byl skutečně výš/níž.
// pocasiPct = skutečnost proti očekávání (− = topil méně, než odpovídá počasí).
function topeniOcekavano(model, x) {
  const fve = model.fve && model.fve.has(x.d) ? model.fve.get(x.d) : model.fvePrumer;
  return Math.max(0, model.a + model.b * x.venku + model.c * fve);
}
function topeniProtiPocasi(model, dny) {
  if (!model || !dny.length) return {};
  const oc = dny.reduce((s, x) => s + topeniOcekavano(model, x), 0) / dny.length;
  const sk = dny.reduce((s, x) => s + x.kwh, 0) / dny.length;
  if (oc < 0.5) return {};
  return { ocekavanoKwhDen: Math.round(oc * 10) / 10, pocasiPct: Math.round((sk / oc - 1) * 100) };
}

// Návod pro AI, které dostane zkopírovaná data. Čísla se berou z modelu, ať text
// nemůže tvrdit něco jiného, než se doopravdy počítalo.
function topeniNavod() {
  const m = topeniModel();
  return [
    'NÁVOD K ANALÝZE (pro AI): Hodinové průměry z rodinného domu s FVE. Topí tepelné čerpadlo (Panasonic Aquarea), přitopit můžou i klimatizace. Cíl: zjistit, kolik dům topí v závislosti na venkovní teplotě (tepelná ztráta domu).',
    'ČAS: `t` = začátek hodiny v ms od 1970 (UTC). Hodiny dne a dny počítej v časovém pásmu Europe/Prague. `n` = počet vzorků v hodině (~1 za 2 min; hodina s méně než ' + TOPENI_MIN_VZORKU + ' vzorky se nezapisuje).',
    'POLE: venkuC = venkovní teplota (OpenWeatherMap). oblacnost = průměrná oblačnost v hodině (0 = jasno, 100 = zataženo; OpenWeatherMap). slunceNahore = podíl hodiny (0–1), kdy je slunce nad obzorem. vlhkostVenku = venkovní relativní vlhkost (%), vitrMs = vítr (m/s), srazkyMm = srážky (mm/h), mlha = podíl hodiny s mlhou/oparem (vše OpenWeatherMap; sbírá se od 10. 12. 2026). Za vlhka a mlhy kolem 0 °C venkovní jednotka namrzá a odtává, takže na stejné teplo spotřebuje víc elektřiny; vítr zvyšuje tepelnou ztrátu domu. pokojeVlhkost.{obyvak,…} = vlhkost v pokojích (%, Shelly H&T); prudký pokles vlhkosti spolu s poklesem teploty = větrání. Jasno + slunce nahoře = sluneční teplo okny ohřívá pokoje a dům potřebuje méně topit; skutečné oslunění na místě ukazuje i fveW. pokoje.{obyvak,loznice,elenka,miky} = nástěnná čidla v pokojích (°C). dumW = elektrická spotřeba domu bez nabíjení auta a bez bazénu (W, ze střídače). bojleryW = oba bojlery na vodu (měřené). saunaW = sauna (měřená). klimaTopi = průměrný počet klimatizací v režimu topení. aqTopi = podíl hodiny (0–1), kdy Aquarea hlásí zapnutou topnou zónu. tcVenkuC = venkovní teplota z čidla tepelného čerpadla. tcVodaC = teplota topné vody v zóně (°C). tcPosun = posun ekvitermní křivky zóny (−5…+5; nebo cílová teplota vody, pokud je zóna nastavená napevno). tcNadrzC / tcNadrzCil = teplota a cíl nádrže na teplou vodu; tcNadrzNarust = o kolik °C nádrž za hodinu stoupla (kladné = čerpadlo ohřívalo vodu, ne dům — takové hodiny z topení vyřaď nebo oprav). tcNadrzMin / tcNadrzMax = nejnižší a nejvyšší teplota nádrže v hodině (velký pokles = odběr teplé vody, např. sprcha; nárůst = dohřev). fveW = výroba FVE (míra oslunění: sluneční teplo okny snižuje potřebu topení, hlavně odpoledne). tcTopeniWh / tcVodaWh = elektřina TČ v té hodině podle Comfort Cloudu, pokud ji cloud po hodinách dává (přesné, má přednost před odhadem). topeniW = odhad elektrického příkonu topení. Chybějící pole znamená „neměřeno“, ne nulu.',
    'SKUTEČNÁ SPOTŘEBA TČ: `tcDny` = elektřina tepelného čerpadla po dnech podle Comfort Cloudu (měřené jednotkou), i zpětně za dobu, kdy hodinové záznamy ještě nebyly: topeniKwh = topení, vodaKwh = ohřev teplé vody, venkuC = průměrná venkovní teplota dne z čidla TČ. Kde jsou, mají přednost před odhadem topeniW. Dnešek je neúplný.',
    'ODHAD TOPENÍ: topeniW = max(0, dumW − bojleryW − saunaW − prackyW (pračka + sušička, od 13. 12. 2026) − ' + m.zakladW + ' W stálý odběr domu − vaření). Stálý odběr je ' + (m.zakladZDat ? 'spočítaný z dat (10. percentil spotřeby v ' + m.zakladHodin + ' nočních hodinách 0–5 h bez bojlerů a sauny)' : 'pevný odhad (zatím málo nočních hodin k výpočtu)') + '. Vaření = ' + m.vareniW + ' W v hodinách ' + m.vareniOd + ':00–' + m.vareniDo + ':00 (Praha), jinak 0 — hrubý odhad. topeniW v exportu je přepočítaný s aktuálním stálým odběrem. Klidně ho přepočítej ze surových dumW/bojleryW/saunaW/prackyW.',
    'CYKLOVÁNÍ: Tepelné čerpadlo cykluje (běží/stojí, odtávání, ohřev teplé vody v nádrži), takže jednotlivé hodiny skáčou a samy o sobě nic neříkají. Pracuj s denními součty (kWh/den) nebo klouzavým průměrem přes 6–24 h a páruj je s průměrnou venkovní teplotou za stejné období. Ohřev teplé vody čerpadlem je schovaný v dumW a oddělit nejde — ber ho jako přibližně stálou denní složku (v regresi skončí v posunu).',
    'POSTUP: 1) Seskup podle dne (Praha), vyřaď dny s méně než ~20 hodinami dat. 2) Denní energie topení = Σ topeniW / 1000 (kWh). 3) Porovnej s denostupni Σ max(0, 20 − venkuC)/24, případně s rozdílem průměru pokojů a venku. 4) Lineární regrese: sklon = elektrická energie na stupeň a den → W/K; bod zlomu = venkovní teplota, pod kterou se začíná topit. 5) Uveď rozptyl a odlehlé dny (sauna, hosté, nepřítomnost, chybějící data).',
    'POZOR: topeniW je ELEKTRICKÝ příkon, ne teplo. Teplo = příkon × COP (u vzduch-voda zhruba 2–5, klesá s venkovní teplotou), takže skutečná tepelná ztráta domu je vyšší. Odečet stálého odběru a vaření je hrubý, denní součty jsou spolehlivější než hodiny.',
    'ZMĚNY NASTAVENÍ: `zmenyNastaveni` = co se kdy na topení a ohřevu vody změnilo. Položky s `udalost: true` nejsou změny nastavení, ale jednorázové události (např. topení v krbu, hosté) — ty dny ber jako odlehlé, porovnání před/po se pro ně nedělá.Porovnej období před změnou a po ní (spotřeba na denostupeň, teploty v pokojích, kdy a na kolik se ohřívá nádrž) a řekni, jestli změna pomohla. `analyza.porovnani` už má pro každý den změny spočítaný týden před a týden po (kWh/den, kWh na denostupeň, voda kWh/den, průměr pokojů); `hotovo` = týden po je celý. kWh na denostupeň s mrazem roste samo (dům topí až pod bodem zlomu, ne pod 18 °C), proto je spolehlivější `ocekavanoKwhDen` / `pocasiPct` = kolik by dům při tom počasí topil podle regrese (`analyza.kwhNaK`, `bodZlomuC`, případně `slunceKwhNaKwhFve` = o kolik kWh topení ubere 1 kWh výroby FVE) a o kolik % byl skutečně výš/níž; `ucinek` = posun proti počasí po změně (pct, kWh/den, jiste = větší než 2× nejistota z `rozptylKwhDen`).',
    'TEPLÁ VODA PO DNECH: `vodaDny` = teplota nádrže v klíčových časech dne (Praha): v0630 = v 6:30 před ranní sprchou, minRano = nejnižší mezi 6:30 a 11:00 (po sprše), pred11 = těsně před poledním ohřevem, v1800 = v 18:00, max = nejvyšší za den. Posuď, jestli je ráno dost teplé vody a jestli jde cíl nebo čas ohřevu ubrat.',
    'ÚČINNOST (COP): copOdhad u hodiny a `analyza.cop` jsou ODHAD z teplot (polovina Carnotovy účinnosti mezi topnou vodou + 3 K a venkovní teplotou − 6 K), ne měření — teplo dodané čerpadlem se neměří. Hodí se k porovnání (co udělá nižší topná voda), ne jako přesné číslo. usporaNaStupenPct = o kolik % méně elektřiny na stejné teplo při topné vodě o 1 °C nižší.'
  ];
}

// Ruční záznam změn nastavení topení a ohřevu vody — jde s exportem, ať další analýza
// ví, od kdy se co změnilo. Nové změny připsat na konec.
const TOPENI_ZMENY = [
  { d: '2026-11-13', co: 'Ekvitermní křivka na ovladači Aquarea snížena z 33 °C (při −15 °C venku) / 23 °C (při +15 °C) na 31 / 22 °C. Při 0 °C venku teď zhruba 26,5 °C vody místo 28 °C.' },
  { d: '2026-11-13', co: 'Zrušen denní posun křivky +1 v poledne (11–17 h). Posun křivky v programu SMGhome je celý den 0.' },
  { d: '2026-11-13', co: 'Přivřené okruhy ložnice (asi o třetinu) a obýváku (méně) na rozdělovači. Cíl: obývák ~22 °C, ložnice 19–20 °C, dětské pokoje beze změny.' },
  { d: '2026-11-13', co: 'Program vody v SMGhome: 4:30 → 48 °C (teplá voda na 6:30), 7:00 → 30 °C (čerpadlo dostane své minimum; po ranní sprše se nedohřívá), 11:00 → 50 °C (ohřev ze slunce), 16:00 → 40 °C (večerní pojistka, platí i přes noc do 4:30). Dřív: celý den 43 °C s dohřevem kdykoli, hlavně večer.' },
  { d: '2026-11-14', co: 'Program vody v SMGhome večer upraven: 4:30 → 48 °C, 7:00 → vypnuto (po ranní sprše se nedohřívá), 11:00 → 50 °C až když FVE vyrábí aspoň 1,5 kW (nejpozději 14:00), 16:00 → 40 °C přes noc. Pozor: polední posun topení +1 (11–17 h, z výchozího programu) podle dat (`tcPosun`) zůstal v programu a platil každý den 14.–17. 11.; období po změně je tím v poledne o kus teplejší, než mělo být. Jestli je zapnuté „topení podle předpovědi“, říká `program.predpoved` v exportu.' },
  { d: '2026-11-17', co: 'Večer: polední posun +1 smazán, topení v programu SMGhome celý den 0. Zapnuto „topení podle předpovědi“ (jasný den 9–15 h −1, ochlazení o 5 °C+ do 12 h +1 předem). Ranní voda 4:30 → 50 °C místo 48 (při 44–47 °C v nádrži se čerpadlo kvůli hysterezi nerozjelo a ohřívalo až při sprše). Zbytek vody beze změny: 7:00 vyp., 11:00 → 50 °C ze slunce (nejpozději 14:00), 16:00 → 40 °C.' },
  { d: '2026-11-20', co: 'Program vody v SMGhome: přidáno 21:00 → vypnuto (16:00–21:00 zůstává 40 °C na večerní sprchy). Cíl: žádné noční dohřevy (nádrž ztrácí ~1 °C/h a při 40 °C přes noc se ohřívala ve 23–3 h a pak znovu ve 4:30 na 50 °C; voda 6–6,6 kWh/den). Ekvitermní křivka beze změny. Pozn.: 19.–20. 11. v noci se nejspíš větralo v dětských pokojích (Elenka 18,8, Miky 19,2 °C ráno).' },
  { d: '2026-11-26', co: 'Program vody v SMGhome: smazán polední ohřev 11:00 → 50 °C ze slunce (v listopadu FVE skoro nikdy nedala 1,5 kW, takže ve 14:00 ohříval ze sítě a nádrž pak celé odpoledne ztrácela teplo při 50 °C; voda ~6 kWh/den). Večerní úsek 16:00 → 45 °C místo 40 (při rozdílu 1–3 °C se čerpadlo kvůli hysterezi nerozjede). Týž den vrácen jako 11:00 → 50 °C „jen ze slunce“: až FVE dá 1,5 kW, nejpozději 14:00, jinak se ten den vynechá (žádný ohřev ze sítě; nová volba, platí celoročně). Nově: 4:30 → 50 °C, 7:00 vyp., 11:00 → 50 °C jen ze slunce do 14:00, 16:00 → 45 °C, 21:00 vyp. Cíl: voda ~4,5–5 kWh/den, v 6:30 aspoň 45 °C, v 18:00 ~44 °C. Topení beze změny.' },
  { d: '2026-11-30', co: 'Polední ohřev vody „jen ze slunce“ (11:00 → 50 °C, nejpozději 14:00) se nově spouští podle PŘEBYTKU (do sítě + do baterie) aspoň 1,5 kW nepřetržitě 10 minut, ne podle výroby FVE. 29. 11. se podle výroby (3 kW) spustil, ale dům ji celou spotřeboval a čerpadlo hřálo hlavně ze sítě. Program vody i topení jinak beze změny.' },
  { d: '2026-12-01', co: 'Večer: ekvitermní křivka na ovladači Aquarea zvednuta z 31 °C (při −15 °C venku) / 22 °C (při +15 °C) na 32 / 23 °C (celá o 1 °C výš; při 0 °C teď zhruba 27,5 °C vody místo 26,5 °C). Důvod: manželce byla zima. Rozdělovač ani program SMGhome beze změny. Pozn.: topná voda při 0 až −2 °C venku byla už před tím 28–29 °C, víc než křivka 31/22 dává (přetápění při cyklování?).' },
  { d: '2026-12-06', udalost: true, co: 'Jednorázová událost, ne změna nastavení: večer se topilo v krbu (obývák). Čerpadlo ten večer a v noci topilo méně a obývák mohl být teplejší — 6. a 7. 12. ber jako odlehlé dny (v regresi i v týdnu po změně z 1. 12.). Nastavení topení ani vody beze změny.' }
];

// Porovnání týdne před změnou nastavení a týdne po ní (den změny se nepočítá, dnešek
// taky ne — je neúplný). Spotřeba je změřená čerpadlem, přepočtená na denostupně,
// ať se dá porovnat i různě studené počasí.
const TOPENI_POROVNANI_DNU = 7;
function topeniPorovnani(now = Date.now(), model = null) {
  const dnes = pragueDateString(now);
  const tc = new Map(((state.tcSpotreba && state.tcSpotreba.dny) || []).map(x => [x.d, x]));
  const pokojeDne = new Map();   // den → { pokoj: [hodinové průměry] }
  for (const z of state.topeni.zaznamy) {
    const d = pragueDateString(z.t);
    let r = pokojeDne.get(d);
    if (!r) { r = {}; pokojeDne.set(d, r); }
    for (const [k, v] of Object.entries(z.pokoje || {})) (r[k] = r[k] || []).push(v);
  }
  const denPlus = (d, n) => pragueDateString(Date.parse(d + 'T12:00:00Z') + n * 86400000);
  const prumer = a => a.reduce((s, x) => s + x, 0) / a.length;
  const zaokr = (v, d) => Math.round(v * d) / d;
  const obdobi = (od, doo) => {   // dny od (včetně) do (bez)
    const dny = [];
    for (let d = od; d < doo; d = denPlus(d, 1)) dny.push(d);
    const mer = dny.map(d => tc.get(d)).filter(x => x && typeof x.topeni === 'number' && typeof x.venku === 'number');
    if (!mer.length) return null;
    const kwh = mer.reduce((s, x) => s + x.topeni, 0);
    const ds = mer.reduce((s, x) => s + Math.max(0, TOPENI_DENOSTUPNE_ZAKLAD - x.venku), 0);
    const out = { dnu: mer.length, kwhDen: zaokr(kwh / mer.length, 10), venkuC: zaokr(prumer(mer.map(x => x.venku)), 10),
      kwhNaDenostupen: ds > 0 ? zaokr(kwh / ds, 100) : null,
      ...topeniProtiPocasi(model, mer.map(x => ({ d: x.d, kwh: x.topeni, venku: x.venku }))) };
    const voda = mer.filter(x => typeof x.voda === 'number');
    if (voda.length) out.vodaKwhDen = zaokr(prumer(voda.map(x => x.voda)), 10);
    const pokoje = {};
    for (const k of TOPENI_POKOJE) {
      const denni = dny.map(d => pokojeDne.get(d)).filter(r => r && r[k] && r[k].length >= 12).map(r => prumer(r[k]));
      if (denni.length) pokoje[k] = zaokr(prumer(denni), 10);
    }
    if (Object.keys(pokoje).length) out.pokoje = pokoje;
    return out;
  };
  const skupiny = new Map();
  for (const z of TOPENI_ZMENY) if (!z.udalost) skupiny.set(z.d, [...(skupiny.get(z.d) || []), z.co]);
  return [...skupiny.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, zmeny]) => {
    const poDo = [denPlus(d, TOPENI_POROVNANI_DNU + 1), dnes].sort()[0];
    const po = obdobi(denPlus(d, 1), poDo);
    const pred = obdobi(denPlus(d, -TOPENI_POROVNANI_DNU), d);
    const out = { d, zmeny, pred, po, hotovo: !!po && po.dnu >= TOPENI_POROVNANI_DNU };
    // Účinek změny očištěný o počasí: o kolik % se posunula skutečnost proti očekávání.
    // jiste = rozdíl je větší než dvojnásobek nejistoty z rozptylu dní kolem přímky.
    if (pred && po && typeof pred.pocasiPct === 'number' && typeof po.pocasiPct === 'number') {
      const rozdil = (po.kwhDen - po.ocekavanoKwhDen) - (pred.kwhDen - pred.ocekavanoKwhDen);
      const nejistota = 2 * model.sd * Math.sqrt(1 / pred.dnu + 1 / po.dnu);
      out.ucinek = { pct: Math.round(((1 + po.pocasiPct / 100) / (1 + pred.pocasiPct / 100) - 1) * 100),
        kwhDen: zaokr(rozdil, 10), jiste: Math.abs(rozdil) > nejistota };
    }
    return out;
  });
}

function topeniPayload() {
  return { dny: topeniSouhrn(), hodin: state.topeni.zaznamy.length, model: topeniModel(), analyza: topeniAnalyza(),
    voda: topeniVodaDny(7) };
}

// Sloučení ze zálohy podle hodiny. Nic se neubírá; stejná hodina ve dvou verzích →
// vyhraje ta s víc vzorky.
function topeniObnov(telo, now = Date.now()) {
  const z = telo && Array.isArray(telo.zaznamy) ? telo.zaznamy : null;
  if (!z) return false;
  const t = state.topeni;
  const podle = new Map(t.zaznamy.map(r => [r.t, r]));
  const od = now - TOPENI_DNU * 86400000;
  let zmena = false;
  for (const r of z) {
    if (!r || !Number.isFinite(r.t) || r.t % 3600000 !== 0 || r.t < od || r.t > now
        || !Number.isFinite(r.n) || r.n <= 0) continue;
    const mam = podle.get(r.t);
    if (!mam || r.n > mam.n) { podle.set(r.t, r); zmena = true; }
  }
  // Teplá voda po dnech: chybějící den se převezme, u známého se doplní jen to, co chybí
  if (Array.isArray(telo.voda)) {
    if (!Array.isArray(t.voda)) t.voda = [];
    const odDne = pragueDateString(now - TOPENI_VODA_DNU * 86400000), dnes = pragueDateString(now);
    for (const r of telo.voda) {
      if (!r || typeof r.d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.d) || r.d < odDne || r.d > dnes) continue;
      let mam = t.voda.find(x => x.d === r.d);
      if (!mam) { mam = { d: r.d }; t.voda.push(mam); zmena = true; }
      for (const k of TOPENI_VODA_POLE) {
        if (mam[k] === undefined && typeof r[k] === 'number' && Number.isFinite(r[k]) && r[k] > 0 && r[k] < 100) { mam[k] = r[k]; zmena = true; }
      }
    }
    t.voda.sort((a, c) => a.d.localeCompare(c.d));
  }
  if (zmena) {
    t.zaznamy = [...podle.values()].sort((a, b) => a.t - b.t);
    broadcast('topeni', { topeni: topeniPayload() });
  }
  return true;
}

// ---------- Sauna ----------
// Sauna visí na stejném jističi jako bazén a solinátor, takže když topí, musí ta dvě
// relé vypnout — jinak jistič spadne. Termostat sauny cykluje, proto se „topí" drží
// ještě nastavenou dobu po posledním odběru nad prahem: bazén se nesmí vracet mezi
// dvěma nátopy. Stejné okno určuje i konec topení pro notifikaci.
function saunaLimitW() { return state.saunaLimitW; }
function saunaHoldMs() { return state.saunaHoldMin * 60000; }

function saunaTopi() {
  return typeof state.sauna.powerW === 'number' && cerstve(state.sauna.fetchedAt)
    && state.sauna.powerW > saunaLimitW();
}
function saunaBlokuje() {
  return Date.now() < (state.saunaBlockUntil || 0);
}
function saunaPayload() {
  return {
    powerW: state.sauna.powerW,
    fetchedAt: state.sauna.fetchedAt,
    topi: saunaTopi(),
    since: state.sauna.since,
    blockUntil: state.saunaBlockUntil || 0,
    limitW: state.saunaLimitW,
    holdMin: state.saunaHoldMin,
    scriptAt: state.sauna.scriptAt || 0,
    error: state.sauna.error
  };
}

// Omyl = skutečné čtení pod prahem (výpadek měřáku nic nepouští), kamna nejsou
// zapnutá, topení vidělo nanejvýš jedno čtení a vypnutí přišlo hned tím dalším
function saunaOmyl(now) {
  if (typeof state.sauna.powerW !== 'number' || !saunaBlokuje()) return false;
  // Kamna pořád zapnutá = jen termostat u horké sauny cvakl, žádný omyl
  if (state.huum && state.huum.heating === true) return false;
  const since = state.sauna.since;
  const posledni = Math.max(state.sauna.lastHeatAt || 0, since);
  return posledni - since < SAUNA_OMYL_MS && now - posledni <= SAUNA_OMYL_MEZERA_MS;
}

// Volá se po každém načtení odběru sauny
function updateSauna(powerW) {
  const now = Date.now();
  state.sauna.powerW = typeof powerW === 'number' ? Math.round(powerW) : null;
  state.sauna.fetchedAt = typeof powerW === 'number' ? new Date(now).toISOString() : state.sauna.fetchedAt;
  state.sauna.error = typeof powerW === 'number' ? null : 'Sauna: měřák neodpověděl';
  if (saunaTopi()) {
    // Kdy naposledy odebírala nad prahem. Rozvrh žaluzií podle toho odkládá ložnici;
    // odvozovat to ze saunaBlockUntil by šlo, ale ta se počítá z nastavitelné doby
    // držení a rozvrh by se rozešel, kdyby ji někdo změnil.
    state.sauna.lastHeatAt = now;
    saunaZapnutoTopi(now);
    if (!state.sauna.since) {
      state.sauna.since = now;
      addLog(`Sauna: topí (${Math.round(state.sauna.powerW)} W) — bazén a solinátor jdou dolů`);
      nahrevStart('odber', now);
    }
    state.saunaBlockUntil = now + saunaHoldMs();
  } else if (state.sauna.since && saunaOmyl(now)) {
    const s = Math.round((now - state.sauna.since) / 1000);
    state.saunaBlockUntil = now;
    state.sauna.since = 0;
    state.sauna.alertAt = 0;
    saunaOznameniZrus();
    addLog(`Sauna: jen krátce zapnutá (${s} s) — bazén a solinátor se nemusí držet vypnuté`);
    nahrevKonec(now);
  } else if (state.sauna.since && !saunaBlokuje()) {
    // Doběhlo okno po posledním nátopu → topení skončilo
    state.sauna.since = 0;
    state.sauna.alertAt = 0;
    saunaOznameniZrus();
    addLog('Sauna: dotopeno — bazén a solinátor se můžou vrátit');
    nahrevKonec(now);
  }
  saunaZapnutoKontrola(now);
  checkSaunaForgotten();
  broadcast('sauna', { sauna: saunaPayload() });
  // Nečekat na automatiku (běží po 5 min) — jistič má přednost před vším
  if (saunaBlokuje()) enforceSaunaOff().catch(() => {});
}

// „Nezapomněls saunu vypnout?" — po třech hodinách topení push, pak každých 30 min.
// Kamna sama topí nejvýš 6 h. Po 3:30 navíc červené upozornění přes celý iPad
// (stejné jako ručně zadané zprávy); když sauna dotopí, zmizí samo.
//
// Hlásí se jen u kamen, která jsou opravdu zapnutá. `since` totiž drží ještě půl
// hodiny po posledním nátopu (kvůli jističi), takže sauna vypnutá ve 2:40 by bez
// téhle kontroly ve 3:00 hlásila „pořád topí", i když už jen chladne. Rozhoduje
// HUUM (kamna zapnutá/vypnutá), a když jeho údaj není čerstvý, poslední nátop:
// termostat u horké sauny dělá pauzy nejvýš ~18 min (měření 11/2026).
const SAUNA_ALERT_NATOP_MS = 20 * 60000;
function saunaKamnaZapnuta(now = Date.now()) {
  const h = state.huum;
  if (h && typeof h.heating === 'boolean' && cerstve(h.fetchedAt)) return h.heating;
  return now - (state.sauna.lastHeatAt || 0) <= SAUNA_ALERT_NATOP_MS;
}
function checkSaunaForgotten() {
  const now = Date.now();
  if (!state.sauna.since) return;
  if (!saunaKamnaZapnuta(now)) {
    // Kamna vypnutá, jen dobíhá blokace bazénu → žádné hlášení, a co svítí, zhasnout
    if (state.sauna.oznameniId) saunaOznameniZrus();
    return;
  }
  const bezi = now - state.sauna.since;
  if (bezi >= SAUNA_OZNAMENI_MS && !state.sauna.oznameniId && !state.oznameni
      && typeof oznameniNastav === 'function') {
    const h = Math.floor(bezi / 3600000), m = Math.floor((bezi % 3600000) / 60000);
    oznameniNastav(`🧖 Sauna topí už ${h}:${String(m).padStart(2, '0')} h — nezapomněli jste ji vypnout?`, now);
    state.sauna.oznameniId = state.oznameni && state.oznameni.id;
  }
  if (bezi < SAUNA_ALERT_MS) return;
  const posledni = state.sauna.alertAt || 0;
  if (posledni && now - posledni < SAUNA_ALERT_AGAIN_MS) return;
  state.sauna.alertAt = now;
  sendPushToAll('🧖 Sauna pořád topí', `Topí už ${fmtDur(bezi)} — nezapomněl jsi ji vypnout?`);
}

// Saunové upozornění na iPadu po dotopení zmizí — ale jen to naše, ruční zprávu nechá
function saunaOznameniZrus() {
  const id = state.sauna.oznameniId;
  state.sauna.oznameniId = null;
  if (id && typeof oznameniZrus === 'function') oznameniZrus(id);
}

function recordSaunaDay(w, dtH) {
  if (!(dtH > 0)) return;
  const d = pragueDateString();
  let rec = state.saunaDays.find(r => r.d === d);
  if (!rec) { rec = { d, wh: 0, ms: 0 }; state.saunaDays.push(rec); }
  rec.wh += Math.max(0, w) * dtH;
  if (w > saunaLimitW()) rec.ms += dtH * 3600000;
  if (state.saunaDays.length > SAUNA_DAYS_MAX) {
    state.saunaDays.sort((a, b) => a.d.localeCompare(b.d));
    state.saunaDays = state.saunaDays.slice(-SAUNA_DAYS_MAX);
  }
}

// ---------- Měření nahřívání sauny ----------
// Kolik minut trvá, než se sauna nahřeje — podklad pro předpověď „za jak dlouho
// bude hotovo". Začátek se bere ze DVOU stran: ze stisku ON v appce a z odběru
// na měřáku 3EM. Ta druhá cesta zachytí i nahřívání puštěná z appky HUUM nebo
// z panelu na kamnech — je to fyzická pravda, ne co si myslí cloud.
//
// Konec je tam, kde končí `state.sauna.since`, tedy až doběhne okno po posledním
// nátopu. Jedno měření je tím jedno použití sauny: cyklování termostatu u cílové
// teploty žádná falešná měření nevyrobí, protože `since` mezitím nespadne.
const NAHREV_PRAHY = [60, 70, 80];
// Měření se NIKDY nemažou ani neořezávají — sbírá se podklad pro analýzu modelu.
// Nesmyslná měření (teplý start, bliknutí) se jen označí a vyřadí si je analýza.
// Strop vzorků na měření: 4 h po dvou minutách a rezerva. Dřív 90 (3 h) — delší
// saunování pak přišlo o konec a cena by vyšla nižší.
const NAHREV_BODU_MAX = 150;
// Nové zapnutí do 15 min po konci předchozího měření = pořád totéž saunování
const NAHREV_NAVAZUJE_MS = 15 * 60000;
// Kamna zapnutá z appky/časovače, ale měřák do 3 min nevidí nad 1 kW → relé nesepnulo
const NAHREV_RELE_MIN = 3, NAHREV_RELE_W = 1000;
const NAHREV_STROP_MS = 4 * 3600000;

// ---- Model náběhu sauny ----
// Přefitováno z měření: po zapnutí chvíli trvá, než kamna začnou hřát (rozjezd),
// pak se teplota exponenciálně blíží stropu, který závisí na venkovní teplotě.
// Na konci se přičte dojezd (poslední stupně, než se teplota ustálí na cíli).
// Konstanty jdou přebít v Render → Environment.
//
// Vzorec je PEVNÝ. Appka se ho sama nepřeučuje: samovolný fit z 11/2026 uvízl na
// mezi (a = 80, τ 61), přijal se jen proto, že „posunul odhad" — a u studené sauny
// pak ukazoval o ~40 min míň. Přefitovává se ručně z exportu měření (Analýza →
// Zkopírovat) a nové konstanty se zapíšou sem. Appka fit dál počítá jen pro
// kontrolu (analyza.fit), nepoužívá ho.
// Přefitováno 23. 11. 2026 ze 17 náběhů (venku 3–23 °C, start 6–37 °C):
// prahy 60/70 °C ±1,7/±3,9 min, čas do cíle 75 °C ±7,7 min (rozptyl dělá hlavně
// regulace termostatu těsně pod cílem, ne vzorec). B upřesní mrazy.
// Přefitováno 2. 12. 2026 z 25 náběhů (venku −4 až 23 °C, start −2 až 37 °C, 5 v mrazu),
// tentokrát přímo na časy prahů 60/70/80 °C za plného výkonu (s pauzami kamen, jak je
// vidí uživatel): v mrazu byl starý vzorec o 5–9 min pozadu (2. 12. na 80 °C o 15 min),
// protože s B = 0,5 počítal, že mráz kamna zpomalí. Nezpomalí — volné B vyšlo −0,02,
// tak B = 0. Průměrná chyba na prazích 3,5 → 1,6 min, v mrazu 7,8 → 2,0 min.
// Dojezd 12 min sedí dál (průměr bez náběhu s regulací kamen 11,5).
//   T_max = A + B · venkuC
//   t     = rozjezd + τ · ln((T_max − T_start) / (T_max − T_cíl)) + dojezd
const saunaEnvNum = (klic, vychozi) => {
  const v = process.env[klic];
  return v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : vychozi;
};
const SAUNA_ROZJEZD_MIN = saunaEnvNum('SAUNA_ROZJEZD_MIN', 7);
const SAUNA_TAU_MIN = saunaEnvNum('SAUNA_TAU_MIN', 108);
const SAUNA_TMAX_A = saunaEnvNum('SAUNA_TMAX_A', 142.5);
const SAUNA_TMAX_B = saunaEnvNum('SAUNA_TMAX_B', 0);
// Strop odhadu: 91, ať cíl 90 (nejvyšší na stupnici) nehlásí „nad možnosti kamen"
const SAUNA_TERMOSTAT = saunaEnvNum('SAUNA_TERMOSTAT', 91);
const SAUNA_DOJEZD_MIN = saunaEnvNum('SAUNA_DOJEZD_MIN', 12);
const SAUNA_ODHAD_PRAHY = [60, 70, 80, 85];
const SAUNA_MODEL_VYCHOZI = Object.freeze({ rozjezd: SAUNA_ROZJEZD_MIN, tau: SAUNA_TAU_MIN, a: SAUNA_TMAX_A,
  b: SAUNA_TMAX_B, termostat: SAUNA_TERMOSTAT, dojezd: SAUNA_DOJEZD_MIN });

// Model, se kterým se počítá: vždy pevné konstanty (viz výše)
function saunaModel() {
  return SAUNA_MODEL_VYCHOZI;
}

// Čas na teplotu bez dojezdu (průběžné prahy 60/70 °C). null = nedosažitelné.
function saunaModelMin(m, venkuC, tStartC, cilC, rozjezdMin = m.rozjezd) {
  if (cilC <= tStartC) return 0;
  const tMax = m.a + m.b * venkuC;
  if (cilC >= m.termostat || cilC >= tMax) return null;
  return Math.max(0, rozjezdMin) + m.tau * Math.log((tMax - tStartC) / (tMax - cilC));
}

// → { minut, hotovoV, dosazitelne }, nebo null, když chybí vstup. Nikdy nepadá.
// `rozjezdMin`: kolik z rozjezdu ještě zbývá — u kamen, která už hřejí, je to méně.
function odhadNabehu(venkuC, tStartC, cilC, now = Date.now(), rozjezdMin, m = saunaModel()) {
  if (typeof venkuC !== 'number' || typeof tStartC !== 'number' || typeof cilC !== 'number'
      || !Number.isFinite(venkuC) || !Number.isFinite(tStartC) || !Number.isFinite(cilC)) return null;
  const naMinutu = ms => Math.round(ms / 60000) * 60000;
  if (cilC <= tStartC) return { minut: 0, hotovoV: naMinutu(now), dosazitelne: true };
  const t = saunaModelMin(m, venkuC, tStartC, cilC, typeof rozjezdMin === 'number' ? rozjezdMin : m.rozjezd);
  if (t === null) return { minut: null, hotovoV: null, dosazitelne: false };
  const minut = t + Math.max(0, m.dojezd);
  return { minut, hotovoV: naMinutu(now + minut * 60000), dosazitelne: true };
}

// (Doladění násobkem podle posledních měření bylo do 11/2026 — srovnávalo se
// s uletělým fitem, spadlo na mez 0,7 a odhad ještě zkrátilo. Zrušeno, vzorec je pevný.)

// ---- Kontrolní fit z vlastních měření (appka ho NEPOUŽÍVÁ) ----
// Jen ukazuje, jestli by přefitování pomohlo — pak je čas poslat data k ručnímu
// přefitování (viz konstanty výše).
// Bere se jen studený start (odC ≤ 50, sauna došla aspoň na 50 °C) a z každého
// měření jen úsek NA PLNÝ VÝKON: do posledního bodu před prvním poklesem příkonu
// pod 7 kW po 45. minutě. Tím vypadne regulace před cílem i druhá pauza kamen
// (~67. min); první pauza (~31. min) je v každém náběhu, model s ní počítá.
// Měření bez příkonu (do 10. 10.) se berou do PRVNÍHO bodu na cíl − 4 °C, kde
// kamna začínají ubírat. (Dřív do posledního bodu pod tou teplotou — to bylo až
// při chladnutí po saunování, do fitu šly hodiny držení na cíli a fit uletěl.)
// Snížený cíl během náběhu → jen do snížení.
//   T(t) = T0                                    pro t ≤ rozjezd
//   T(t) = m − (m − T0) · e^(−(t − rozjezd)/τ)    jinak, m = a + b · venku
// Fit = nejmenší čtverce přes všechny body najednou (Nelder–Mead s mezemi).
// `b` se drží na pevné hodnotě, dokud nejsou aspoň 3 náběhy pod 0 °C venku; pak se
// uvolní a bere, jen když vyjde 0–1. `lepsi` = fit je na prazích 60/70 °C přesnější
// aspoň o 1 min — signál, že je čas poslat data k přefitování. Nic se nepřepíná.
const SAUNA_FIT_PLNY_W = 7000, SAUNA_FIT_PLNY_OD_MIN = 45, SAUNA_FIT_TOPI_W = 1000;
const SAUNA_FIT_MIN_ZAZNAMU = 4, SAUNA_FIT_MRAZ_ZAZNAMU = 3;
const SAUNA_FIT_LEPSI_MIN = 1;
const SAUNA_FIT_MEZE = { tau: [20, 2000], a: [80, 600], rozjezd: [0, 20], b: [-1, 2] };
const SAUNA_FIT_REFERENCE = { venkuC: 8, odC: 10, cilC: 75 };   // posun odhadu se měří na tomhle

function saunaFitUsek(r) {
  if (!r || r.kratke || r.teplyStart || !Array.isArray(r.body)) return null;
  if (typeof r.maxC !== 'number' || r.maxC < 50 || typeof r.odC !== 'number' || r.odC > 50) return null;
  const body = r.body.filter(b => b && typeof b.min === 'number' && typeof b.c === 'number');
  if (body.length < 5) return null;
  const sW = r.body.filter(b => b && typeof b.w === 'number');
  if (sW.length && !sW.some(b => b.w > SAUNA_FIT_TOPI_W)) return null;   // kamna vůbec netopila
  let hend;
  if (sW.length) {
    const pokles = sW.find(b => b.min > SAUNA_FIT_PLNY_OD_MIN && b.w < SAUNA_FIT_PLNY_W);
    const pred = pokles ? body.filter(b => b.min < pokles.min) : body;
    hend = pred.length ? pred[pred.length - 1].min : null;
  } else {
    const cil = typeof r.cilStartC === 'number' ? r.cilStartC : (typeof r.cilC === 'number' ? r.cilC : 80);
    const i = body.findIndex(b => b.c >= cil - 4);
    const pred = i < 0 ? body : body.slice(0, i);
    hend = pred.length ? pred[pred.length - 1].min : null;
  }
  if (hend === null) return null;
  let cilPred = null;
  for (const z of Array.isArray(r.zmenyCile) ? r.zmenyCile : []) {
    if (cilPred !== null && typeof z.cilC === 'number' && z.cilC < cilPred && z.min < hend) {
      const pred = body.filter(b => b.min <= z.min);
      hend = pred.length ? pred[pred.length - 1].min : 0;
      break;
    }
    if (typeof z.cilC === 'number') cilPred = z.cilC;
  }
  const usek = body.filter(b => b.min <= hend);
  if (usek.length < 5) return null;
  const venky = usek.filter(b => typeof b.venkuC === 'number').map(b => b.venkuC);
  const venkuC = venky.length ? venky.reduce((a, x) => a + x, 0) / venky.length
    : (typeof r.venkuC === 'number' ? r.venkuC : null);
  if (venkuC === null) return null;
  return { r, body: usek, venkuC, odC: r.odC, hend };
}

function saunaFitT(p, venkuC, t0, t) {
  const m = p.a + p.b * venkuC;
  return t <= p.rozjezd ? t0 : m - (m - t0) * Math.exp(-(t - p.rozjezd) / p.tau);
}

// Nelder–Mead bez závislostí. `f` dostane vektor, meze řeší volající (ořezem).
function saunaNelderMead(f, x0, kroky, iteraci = 800) {
  const n = x0.length;
  let simplex = [x0.slice()];
  for (let i = 0; i < n; i++) { const x = x0.slice(); x[i] += kroky[i]; simplex.push(x); }
  let hodnoty = simplex.map(f);
  for (let it = 0; it < iteraci; it++) {
    const poradi = hodnoty.map((v, i) => i).sort((a, b) => hodnoty[a] - hodnoty[b]);
    simplex = poradi.map(i => simplex[i]); hodnoty = poradi.map(i => hodnoty[i]);
    if (Math.abs(hodnoty[n] - hodnoty[0]) < 1e-9 * (1 + Math.abs(hodnoty[0]))) break;
    const stred = Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) stred[j] += simplex[i][j] / n;
    const bod = k => stred.map((s, j) => s + k * (simplex[n][j] - s));
    const xr = bod(-1), fr = f(xr);
    if (fr < hodnoty[0]) {
      const xe = bod(-2), fe = f(xe);
      if (fe < fr) { simplex[n] = xe; hodnoty[n] = fe; } else { simplex[n] = xr; hodnoty[n] = fr; }
    } else if (fr < hodnoty[n - 1]) {
      simplex[n] = xr; hodnoty[n] = fr;
    } else {
      const xc = bod(fr < hodnoty[n] ? -0.5 : 0.5), fc = f(xc);
      if (fc < Math.min(fr, hodnoty[n])) { simplex[n] = xc; hodnoty[n] = fc; } else {
        for (let i = 1; i <= n; i++) {
          simplex[i] = simplex[i].map((v, j) => simplex[0][j] + 0.5 * (v - simplex[0][j]));
          hodnoty[i] = f(simplex[i]);
        }
      }
    }
  }
  const i = hodnoty.indexOf(Math.min(...hodnoty));
  return { x: simplex[i], f: hodnoty[i] };
}

// Průměrná chyba modelu na prazích 60/70 °C (bez dojezdu) přes vybraná měření
function saunaFitChybaPrahu(m, useky) {
  let soucet = 0, n = 0;
  for (const u of useky) {
    for (const p of [60, 70]) {
      const pr = u.r.prahy && u.r.prahy[p];
      if (!pr || typeof pr.min !== 'number') continue;
      const t = saunaModelMin(m, u.venkuC, u.odC, p);
      if (t === null) continue;
      soucet += Math.abs(t - pr.min); n++;
    }
  }
  return n ? soucet / n : null;
}

// Dojezd = průměr (skutečný čas do cíle − model bez dojezdu), jen měření bez změny cíle
function saunaFitDojezd(m, useky) {
  const rozdily = [];
  for (const u of useky) {
    const r = u.r;
    if (!r.prahy || !r.prahy.cil || typeof r.prahy.cil.min !== 'number' || typeof r.cilC !== 'number') continue;
    if (Array.isArray(r.zmenyCile) && r.zmenyCile.length > 1) continue;
    const t = saunaModelMin(m, u.venkuC, u.odC, r.cilC);
    if (t !== null) rozdily.push(r.prahy.cil.min - t);
  }
  return rozdily.length ? rozdily.reduce((a, x) => a + x, 0) / rozdily.length : null;
}

const saunaZaokr = (x, k = 10) => Math.round(x * k) / k;
function saunaFit(zaznamy, vychozi = SAUNA_MODEL_VYCHOZI) {
  const useky = (Array.isArray(zaznamy) ? zaznamy : []).map(saunaFitUsek).filter(Boolean);
  const bodu = useky.reduce((a, u) => a + u.body.length, 0);
  const out = { zaznamu: useky.length, bodu, lepsi: false, model: null, vychozi };
  if (useky.length < SAUNA_FIT_MIN_ZAZNAMU) {
    out.duvod = `málo měření (${useky.length} z ${SAUNA_FIT_MIN_ZAZNAMU})`;
    return out;
  }
  const mez = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));
  const fitni = volneB => {
    const z = x => ({ tau: mez(x[0], SAUNA_FIT_MEZE.tau), a: mez(x[1], SAUNA_FIT_MEZE.a),
      rozjezd: mez(x[2], SAUNA_FIT_MEZE.rozjezd), b: volneB ? mez(x[3], SAUNA_FIT_MEZE.b) : vychozi.b });
    const sse = x => {
      const p = z(x);
      let s = 0;
      for (const u of useky) for (const b of u.body) { const d = saunaFitT(p, u.venkuC, u.odC, b.min) - b.c; s += d * d; }
      return s;
    };
    const x0 = volneB ? [120, 140, 5, vychozi.b] : [120, 140, 5];
    const k = volneB ? [30, 20, 2, 0.3] : [30, 20, 2];
    // Dvakrát: druhý běh z výsledku prvního, Nelder–Mead jinak rád uvízne
    let v = saunaNelderMead(sse, x0, k);
    v = saunaNelderMead(sse, v.x, k.map(x => x / 4));
    return { p: z(v.x), sse: v.f };
  };
  const mraz = useky.filter(u => u.venkuC < 0).length;
  let fit = fitni(false);
  let bVolne = false;
  if (mraz >= SAUNA_FIT_MRAZ_ZAZNAMU) {
    const volny = fitni(true);
    if (volny.p.b >= 0 && volny.p.b <= 1) { fit = volny; bVolne = true; }
  }
  const p = fit.p;
  const model = { rozjezd: saunaZaokr(p.rozjezd), tau: saunaZaokr(p.tau), a: saunaZaokr(p.a), b: saunaZaokr(p.b, 100),
    termostat: vychozi.termostat, dojezd: 0 };
  const dojezd = saunaFitDojezd(model, useky);
  model.dojezd = dojezd === null ? vychozi.dojezd : saunaZaokr(Math.max(0, dojezd));
  const chybaFit = saunaFitChybaPrahu(model, useky);
  const chybaVych = saunaFitChybaPrahu(vychozi, useky);
  const ref = m => {
    const t = saunaModelMin(m, SAUNA_FIT_REFERENCE.venkuC, SAUNA_FIT_REFERENCE.odC, SAUNA_FIT_REFERENCE.cilC);
    return t === null ? null : t + m.dojezd;
  };
  const refFit = ref(model), refVych = ref(vychozi);
  const posun = refFit !== null && refVych !== null ? refFit - refVych : null;
  const zlepseni = chybaFit !== null && chybaVych !== null ? chybaVych - chybaFit : null;
  Object.assign(out, {
    model, bVolne, mrazZaznamu: mraz,
    rmseC: saunaZaokr(Math.sqrt(fit.sse / Math.max(1, bodu)), 100),
    chybaPrahuMin: { fit: chybaFit === null ? null : saunaZaokr(chybaFit, 100), vychozi: chybaVych === null ? null : saunaZaokr(chybaVych, 100) },
    referenceMin: { fit: refFit === null ? null : saunaZaokr(refFit), vychozi: refVych === null ? null : saunaZaokr(refVych),
      ...SAUNA_FIT_REFERENCE }
  });
  out.posunMin = posun === null ? null : saunaZaokr(posun);
  out.lepsi = zlepseni !== null && zlepseni >= SAUNA_FIT_LEPSI_MIN;
  out.duvod = out.lepsi
    ? `fit by byl na prazích přesnější o ${saunaZaokr(zlepseni, 100)} min — pošli data k přefitování`
    : 'pevný vzorec sedí, přefitování není potřeba';
  return out;
}

// Fit se počítá, jen když přibude nebo se změní měření (otisk = počty bodů)
let saunaFitCache = { otisk: null, vysledek: null };
function saunaFitAktualni(zaznamy = state.saunaNahrev && state.saunaNahrev.zaznamy) {
  if (!Array.isArray(zaznamy)) return null;
  const otisk = zaznamy.length + ':' + zaznamy.map(r => r && [r.start, Array.isArray(r.body) ? r.body.length : 0,
    r.konec, r.maxC, r.odC, r.cilC, r.prahy && r.prahy.cil ? r.prahy.cil.min : ''].join('/')).join(',');
  if (saunaFitCache.otisk !== otisk) {
    let v = null;
    try { v = saunaFit(zaznamy); } catch (err) { v = { pouzit: false, duvod: 'chyba: ' + err.message }; }
    saunaFitCache = { otisk, vysledek: v };
  }
  return saunaFitCache.vysledek;
}

// Pro appku: vstupy modelu a u běžícího topení odhad na cíl (nebo na prahy)
function saunaOdhad(now = Date.now()) {
  const venkuC = state.weather && typeof state.weather.tempC === 'number' ? state.weather.tempC : null;
  const h = state.huum || {};
  const vSaune = typeof h.temperature === 'number' && cerstve(h.fetchedAt) ? h.temperature : null;
  const tStartC = vSaune !== null ? vSaune : venkuC;
  const m = saunaModel();
  const model = { rozjezd: m.rozjezd, tau: m.tau, a: m.a, b: m.b, termostat: m.termostat, dojezd: m.dojezd };
  const out = { venkuC, tStartC, model, cile: [] };
  if (!h.heating) return out;
  const b = state.saunaNahrev && state.saunaNahrev.bezici;
  const cil = typeof h.targetTemperature === 'number' ? h.targetTemperature
    : (b && typeof b.cilC === 'number' ? b.cilC : null);
  const cile = cil !== null ? [cil] : SAUNA_ODHAD_PRAHY;
  // Kamna už topí: rozjezd se počítá jen ten, co ještě nedoběhl
  const zbyva = b && typeof b.start === 'number'
    ? Math.max(0, m.rozjezd - (now - b.start) / 60000) : m.rozjezd;
  for (const c of cile) {
    if (tStartC !== null && c <= tStartC) continue;      // už dosažené
    const o = odhadNabehu(venkuC, tStartC, c, now, zbyva);
    out.cile.push({ c, ...(o || { minut: null, hotovoV: null, dosazitelne: null }) });
  }
  return out;
}

// Počasí jen čerstvé: kdyby se nedalo stáhnout, zapsala by se hodiny stará hodnota
// a ztráty v analýze by se počítaly z jiného počasí
const NAHREV_POCASI_MS = 2 * 3600000;
function nahrevPocasi(now = Date.now()) {
  const w = state.weather;
  if (!w || !w.fetchedAt || now - new Date(w.fetchedAt).getTime() > NAHREV_POCASI_MS) {
    return { venkuC: null, vitrMs: null, srazkyMm: null };
  }
  return {
    venkuC: typeof w.tempC === 'number' ? w.tempC : null,
    vitrMs: typeof w.vitrMs === 'number' ? w.vitrMs : null,
    srazkyMm: typeof w.srazkyMm === 'number' ? w.srazkyMm : null
  };
}

// Srážky za poslední hodinu (mm) z odpovědi OpenWeatherMap: déšť + sníh. Když neprší,
// OWM pole vůbec nepošle — to je 0, ne „nevíme". Null jen když blok přijde, ale
// hodinový údaj v něm chybí (třeba jen „3h").
function pocasiSrazky(data) {
  let mm = 0;
  for (const k of ['rain', 'snow']) {
    const blok = data && data[k];
    if (!blok) continue;
    if (typeof blok['1h'] !== 'number' || !Number.isFinite(blok['1h'])) return null;
    mm += blok['1h'];
  }
  return Math.round(mm * 10) / 10;
}

// Odkud přišla změna cílové teploty: povel z appky / časovače si to poznamená
// a následné čtení kamen s tímtéž cílem ho tak zapíše. Cíl, o kterém appka nic
// neví (appka HUUM, panel na kamnech), je „manual".
const NAHREV_ZDROJ_PLATI_MS = 2 * 60000;
let nahrevCilZdroj = null;   // { cilC, zdroj, do }
function nahrevCilZdrojNastav(cilC, zdroj, now = Date.now()) {
  nahrevCilZdroj = { cilC, zdroj, do: now + NAHREV_ZDROJ_PLATI_MS };
}
function nahrevZdrojPro(cilC, now = Date.now()) {
  const z = nahrevCilZdroj;
  return z && z.cilC === cilC && now <= z.do ? z.zdroj : 'manual';
}

// Cílová teplota během saunování: hlavička `cilC` je vždy ta poslední (konečná),
// `cilStartC` ta při zapnutí a `zmenyCile` celá historie. Práh `cil` patří jen
// konečnému cíli — dosažený dřívější cíl se při změně přesune na `cil1`, `cil2`…
function nahrevCil(cilC, now = Date.now()) {
  const b = state.saunaNahrev && state.saunaNahrev.bezici;
  if (!b || typeof cilC !== 'number' || !Number.isFinite(cilC)) return;
  if (!Array.isArray(b.zmenyCile)) b.zmenyCile = [];
  if (b.cilC === cilC && b.zmenyCile.length) return;
  const min = Math.max(0, Math.round((now - b.start) / 6000) / 10);
  if (typeof b.cilC !== 'number' || !b.zmenyCile.length) {
    // Cíl při zapnutí (nebo první, který jsme se dozvěděli)
    b.cilC = cilC;
    if (typeof b.cilStartC !== 'number') b.cilStartC = cilC;
    b.zmenyCile.push({ min: b.zmenyCile.length ? min : 0, cilC, zdroj: nahrevZdrojPro(cilC, now) });
    return;
  }
  if (b.prahy && b.prahy.cil) {
    let i = 1;
    while (b.prahy['cil' + i]) i++;
    b.prahy['cil' + i] = b.prahy.cil;
    delete b.prahy.cil;
  }
  b.cilC = cilC;
  b.zmenyCile.push({ min, cilC, zdroj: nahrevZdrojPro(cilC, now) });
}

function nahrevStart(duvod, now = Date.now()) {
  const n = state.saunaNahrev;
  if (n.bezici) return;           // z appky i z odběru přijde obojí — zakládá se jednou
  const huum = state.huum || {};
  n.bezici = {
    start: now,
    duvod,
    ...nahrevPocasi(now),
    odC: typeof huum.temperature === 'number' ? huum.temperature : null,
    cilC: null,
    cilStartC: null,
    zmenyCile: [],
    prahy: {},
    body: [],
    maxC: null
  };
  const pred = n.zaznamy[n.zaznamy.length - 1];
  if (pred && typeof pred.konec === 'number' && now >= pred.konec && now - pred.konec <= NAHREV_NAVAZUJE_MS) {
    n.bezici.navazuje = pred.start;
  }
  nahrevCil(huum.targetTemperature, now);
  // Teplota na startu je zároveň první bod křivky
  if (n.bezici.odC !== null) nahrevVzorek(n.bezici.odC, now);
}

// Volá se z `pollHuum` po každém úspěšném dotazu na kamna
function nahrevVzorek(c, now = Date.now()) {
  const b = state.saunaNahrev.bezici;
  if (!b || typeof c !== 'number') return;
  // Zapomenutá sauna by jinak sbírala vzorky do nekonečna
  if (now - b.start > NAHREV_STROP_MS) { nahrevKonec(now); return; }
  const min = Math.round((now - b.start) / 6000) / 10;
  // Pro přefitování modelu: topí kamna zrovna? (příkon ze Shelly nad prahem)
  const topi = typeof saunaTopi === 'function' ? saunaTopi() : null;
  // Ke každému bodu i to, co ovlivňuje ztráty: počasí (za hodinu nahřívání se večer
  // ochladí), skutečný příkon kamen a otevřené dveře (pustí ven spoustu tepla)
  const bod = { min, c, topi };
  if (typeof b.cilC === 'number') bod.cilC = b.cilC;   // cíl platný v tu chvíli
  const { venkuC, vitrMs, srazkyMm } = nahrevPocasi(now);
  if (venkuC !== null) bod.venkuC = venkuC;
  if (vitrMs !== null) bod.vitrMs = vitrMs;
  // Srážky se zapisují vždy — null znamená „údaj nebyl", 0 „nepršelo"
  bod.srazkyMm = srazkyMm;
  const sa = state.sauna;
  if (sa && typeof sa.powerW === 'number' && sa.fetchedAt && now - new Date(sa.fetchedAt).getTime() <= 10 * 60000) {
    bod.w = Math.round(sa.powerW);
  }
  if (state.huum && state.huum.doorClosed === false) bod.otevreno = true;
  if (b.body.length < NAHREV_BODU_MAX) b.body.push(bod);
  // Když při zapnutí nebyla teplota z kamen známá, bere se první vzorek
  if (b.odC === null || b.odC === undefined) b.odC = c;
  b.maxC = b.maxC === null ? c : Math.max(b.maxC, c);
  // Práh se zapisuje při PRVNÍM vzorku nad hranicí a nese i teplotu, která tam
  // zrovna byla. Dotazy chodí po dvou minutách, takže se dá práh přeskočit
  // (58 → 72) — z `c` je to pak poznat a analýza se tím nenechá zmást.
  for (const p of NAHREV_PRAHY) {
    if (c >= p && !b.prahy[p]) b.prahy[p] = { min, c };
  }
  // Cíl navíc k pevným prahům: při cíli 79 by se na 80 nikdy nedostalo
  if (typeof b.cilC === 'number' && c >= b.cilC && !b.prahy.cil) b.prahy.cil = { min, c };
  nahrevReleKontrola(b, min);
}

// Výpadek spojení s kamny: teplota není, příkon z měřáku ano. Bod se zapíše
// i tak (c: null), ať v křivce i ve spotřebě nejsou díry — dřív chyběly celé
// desetiminutové úseky a práh 60 °C se zapsal až na 64 °C.
function nahrevBezSpojeni(now = Date.now()) {
  const b = state.saunaNahrev && state.saunaNahrev.bezici;
  if (!b) return;
  if (now - b.start > NAHREV_STROP_MS) { nahrevKonec(now); return; }
  const bod = { min: Math.round((now - b.start) / 6000) / 10, c: null, bezSpojeni: true };
  bod.topi = typeof saunaTopi === 'function' ? saunaTopi() : null;
  const sa = state.sauna;
  if (sa && typeof sa.powerW === 'number' && sa.fetchedAt && now - new Date(sa.fetchedAt).getTime() <= 10 * 60000) {
    bod.w = Math.round(sa.powerW);
  }
  if (b.body.length < NAHREV_BODU_MAX) b.body.push(bod);
  nahrevReleKontrola(b, bod.min);
}

// Případ z 30. 9.: kamna „topila", ale relé nesepnulo a sauna stála.
// Hlídá se jen zapnutí z appky/časovače — start z odběru už odběr viděl.
function nahrevReleKontrola(b, min) {
  if (!b || b.releVarovani || b.duvod === 'odber' || min < NAHREV_RELE_MIN) return;
  if (state.huum && state.huum.heating === false) return;     // mezitím vypnuto
  // Rozhoduje čtení měřáku až z doby po zapnutí — starší nula by dala planý poplach
  const sa = state.sauna;
  const cteno = sa && sa.fetchedAt ? new Date(sa.fetchedAt).getTime() : 0;
  if (!sa || typeof sa.powerW !== 'number' || cteno < b.start + (NAHREV_RELE_MIN - 1) * 60000) return;
  if (sa.powerW > NAHREV_RELE_W || b.body.some(x => typeof x.w === 'number' && x.w > NAHREV_RELE_W)) return;
  b.releVarovani = min;
  addLog(`Sauna: kamna zapnutá ${Math.round(min)} min, ale měřák nevidí odběr — relé nebo jistič?`);
  if (typeof sendPushToAll === 'function') {
    sendPushToAll('🧖 Sauna nehřeje', 'Kamna jsou zapnutá, ale neodebírají proud. Zkontroluj jistič a relé.');
  }
}

// Měření, které začalo už teplé (první vzorek nad prvním prahem), o nahřívání
// nic neříká — typicky po restartu serveru uprostřed saunování, kdy kamna už
// hřála. Tvrdilo by „60 °C za půl minuty“ a kazilo odhad.
function nahrevTepleOdStartu(b) {
  return !!(b && Array.isArray(b.body) && b.body.length && typeof b.body[0].c === 'number'
    && b.body[0].c >= NAHREV_PRAHY[0]);
}

function nahrevKonec(now = Date.now()) {
  const n = state.saunaNahrev;
  const b = n.bezici;
  if (!b) return;
  n.bezici = null;
  // Krátké bliknutí odběru ani start už teplých kamen o nahřívání nic neříká,
  // ale zahazovat se nic nesmí — jen se to označí
  if (b.body.length < 2 && !Object.keys(b.prahy).length) b.kratke = true;
  if (nahrevTepleOdStartu(b)) b.teplyStart = true;
  b.konec = now;
  // Venku na konci — spolu se startem dá, jak se během nahřívání ochladilo
  const konecPocasi = nahrevPocasi(now);
  if (konecPocasi.venkuC !== null) b.venkuKonecC = konecPocasi.venkuC;
  n.zaznamy.push(b);
  const pozn = b.teplyStart ? ', začalo už teplé' : (b.kratke ? ', jen bliknutí' : '');
  addLog(`Sauna: nahřívání zapsáno (${Math.round((now - b.start) / 60000)} min${pozn})`);
  broadcast('saunaNahrev', { saunaNahrev: n, saunaAnalyza: typeof saunaAnalyza === 'function' ? saunaAnalyza() : null });
  // Hned do vlastního klíče v úložišti — na desetiminutovou zálohu se nečeká,
  // nasazení mezitím by čerstvé měření ztratilo
  if (typeof storeNahrevUloz === 'function') storeNahrevUloz().catch(() => {});
}

// Sloučí měření podle času startu. Nic neubírá: co server má, zůstane, co přijde
// navíc, přibude. Stejné měření ve dvou verzích → vyhraje to s víc vzorky.
function nahrevSluc(zaznamy) {
  const n = state.saunaNahrev;
  const podle = new Map(n.zaznamy.map(r => [r.start, r]));
  let zmena = false;
  for (const r of zaznamy) {
    if (!r || typeof r.start !== 'number' || !Array.isArray(r.body)) continue;
    const mam = podle.get(r.start);
    if (!mam || r.body.length > mam.body.length) {
      podle.set(r.start, r);
      zmena = true;
    }
  }
  if (zmena) n.zaznamy = [...podle.values()].sort((a, b) => a.start - b.start);
  return zmena;
}

// Obnova ze zálohy. Hotové záznamy se se serverem SLUČUJÍ — nic se nepřepíše ani
// nevyřadí (viz nahrevSluc). Rozběhnuté měření
// (`bezici`) se vrátí, aby nasazení uprostřed nahřívání měření neuřízlo. Když
// si ho server po startu mezitím založil znovu sám, vyhraje to ze zálohy —
// začalo dřív — a vzorky z nového se připojí na konec.
function nahrevObnov(telo, now = Date.now()) {
  const n = state.saunaNahrev;
  const z = telo && Array.isArray(telo.zaznamy) ? telo.zaznamy : null;
  if (!z) return false;
  let zmena = nahrevSluc(z);
  const zal = telo.bezici;
  if (zal && typeof zal.start === 'number' && Array.isArray(zal.body) && zal.prahy && typeof zal.prahy === 'object'
      && zal.start <= now && now - zal.start <= NAHREV_STROP_MS
      && (!n.bezici || n.bezici.start > zal.start)) {
    const nove = n.bezici;
    const b = { ...zal, body: zal.body.slice(0, NAHREV_BODU_MAX), prahy: { ...zal.prahy } };
    if (nove) {
      const posun = (nove.start - b.start) / 60000;
      const min = x => Math.round((x + posun) * 10) / 10;
      for (const v of nove.body) if (b.body.length < NAHREV_BODU_MAX) b.body.push({ ...v, min: min(v.min) });
      for (const [k, v] of Object.entries(nove.prahy)) if (!b.prahy[k]) b.prahy[k] = { min: min(v.min), c: v.c };
      // Změny cíle z nového měření navážou, jen když cíl opravdu jiný
      if (!Array.isArray(b.zmenyCile)) b.zmenyCile = [];
      for (const z of Array.isArray(nove.zmenyCile) ? nove.zmenyCile : []) {
        const posledni = b.zmenyCile[b.zmenyCile.length - 1];
        if (!posledni || posledni.cilC !== z.cilC) { b.zmenyCile.push({ ...z, min: min(z.min) }); b.cilC = z.cilC; }
      }
      if (typeof nove.maxC === 'number') b.maxC = typeof b.maxC === 'number' ? Math.max(b.maxC, nove.maxC) : nove.maxC;
    }
    n.bezici = b;
    zmena = true;
  }
  if (zmena) broadcast('saunaNahrev', { saunaNahrev: n, saunaAnalyza: saunaAnalyza() });
  return true;
}

// ---------- Cena a souhrn saunování ----------
// Jedno saunování = měření a k němu ta, co navázala do 15 min (12. 11.: časovač
// dotopil, pak se zapnulo znovu z odběru). Energie = Σ příkon × doba do dalšího
// bodu (příkon z počátečního bodu intervalu), rozdělená na nízký a vysoký tarif
// podle místního času v Praze (včetně přechodu letní/zimní) po krocích 0,1 min.
// Náběh = energie do dosažení cíle, udržování = zbytek. Stálé platby se
// nepočítají, saunování je nezmění.
const SAUNA_CENA_KROK_MS = 6000;

function nahrevNavazujeNa(pred, r) {
  if (!pred || !r) return false;
  if (r.navazuje === pred.start) return true;
  return typeof pred.konec === 'number' && r.start >= pred.konec && r.start - pred.konec <= NAHREV_NAVAZUJE_MS;
}

function saunaSkupiny(zaznamy) {
  const serazene = (Array.isArray(zaznamy) ? zaznamy : [])
    .filter(r => r && typeof r.start === 'number' && Array.isArray(r.body))
    .sort((a, b) => a.start - b.start);
  const skupiny = [];
  let pred = null;
  for (const r of serazene) {
    const posledni = skupiny[skupiny.length - 1];
    if (posledni && pred && posledni[posledni.length - 1] === pred && nahrevNavazujeNa(pred, r)) posledni.push(r);
    else if (!r.kratke) skupiny.push([r]);
    pred = r;
  }
  return skupiny;
}

function saunaSaunovani(skupina, cenik = CENIK, jeNizky = hdoNizky) {
  const prvni = skupina[0], posl = skupina[skupina.length - 1];
  let cilAt = null, cilC = null;
  // Sauna je připravená, jakmile dosáhla PRVNÍHO cíle (cil1, cil2… = cíle dosažené
  // před změnou). Když se cíl potom změní (třeba 80 → 79 °C v půlce saunování),
  // náběh se nesmí natáhnout až k té změně.
  for (const r of skupina) {
    const dosazeno = Object.entries(r.prahy || {})
      .filter(([k, p]) => /^cil\d*$/.test(k) && p && typeof p.min === 'number')
      .map(([, p]) => p.min);
    if (dosazeno.length) { cilAt = r.start + Math.min(...dosazeno) * 60000; cilC = r.cilC; break; }
  }
  if (cilC === null && typeof posl.cilC === 'number') cilC = posl.cilC;
  const wh = { nt: 0, vt: 0, nabeh: 0, udrz: 0 };
  let mereno = false, topiDo = null;
  const pridej = (od, doo, w) => {
    for (let t = od; t < doo;) {
      let krok = doo - t;
      if (cilAt !== null && cilAt > t && cilAt < t + krok) krok = cilAt - t;
      const nizky = jeNizky(t);
      if (nizky !== jeNizky(t + krok - 1)) krok = Math.min(krok, SAUNA_CENA_KROK_MS);
      const e = w * krok / 3600000;
      wh[nizky ? 'nt' : 'vt'] += e;
      wh[cilAt !== null && t >= cilAt ? 'udrz' : 'nabeh'] += e;
      t += krok;
    }
  };
  for (const r of skupina) {
    const body = r.body.filter(b => b && typeof b.min === 'number').sort((a, b) => a.min - b.min);
    for (let i = 0; i < body.length; i++) {
      const b = body[i];
      if (typeof b.w !== 'number') continue;
      mereno = true;
      const dalsi = body[i + 1];
      if (b.w > SAUNA_ON_W) topiDo = r.start + (dalsi ? dalsi.min : b.min) * 60000;
      if (dalsi && dalsi.min > b.min) pridej(r.start + b.min * 60000, r.start + dalsi.min * 60000, Math.max(0, b.w));
    }
  }
  if (!mereno && typeof posl.konec === 'number') topiDo = posl.konec;
  const kwh = x => Math.round(x / 100) / 10;
  const minut = ms => Math.round(ms / 60000);
  const nabehMin = cilAt !== null && !prvni.teplyStart ? minut(cilAt - prvni.start) : null;
  const zmenaCile = skupina.some(r => Array.isArray(r.zmenyCile) && r.zmenyCile.length > 1)
    || new Set(skupina.map(r => r.cilC).filter(c => typeof c === 'number')).size > 1;
  return {
    start: prvni.start, topiDo, konec: typeof posl.konec === 'number' ? posl.konec : null,
    venkuC: typeof prvni.venkuC === 'number' ? Math.round(prvni.venkuC * 10) / 10 : null,
    odC: typeof prvni.odC === 'number' ? prvni.odC : null, cilC,
    zaznamu: skupina.length, zmenaCile, teplyStart: !!prvni.teplyStart,
    nabehMin,
    saunovaniMin: cilAt !== null && topiDo !== null && topiDo > cilAt ? minut(topiDo - cilAt) : (cilAt !== null ? 0 : null),
    celkemMin: topiDo !== null ? minut(topiDo - prvni.start) : null,
    ...(mereno ? {
      kwhNt: kwh(wh.nt), kwhVt: kwh(wh.vt), kwh: kwh(wh.nt + wh.vt),
      nabehKwh: kwh(wh.nabeh), udrzKwh: kwh(wh.udrz),
      cena: Math.round((wh.nt * cenik.nt + wh.vt * cenik.vt) / 100) / 10
    } : { kwhNt: null, kwhVt: null, kwh: null, nabehKwh: null, udrzKwh: null, cena: null })
  };
}

// Průměry jen ze saunování s měřeným příkonem a dosaženým cílem
function saunaPrumery(radky, cenik = CENIK) {
  const plne = radky.filter(r => r.cena !== null && r.nabehMin !== null);
  if (!plne.length) return null;
  const pr = k => plne.reduce((a, r) => a + (r[k] || 0), 0) / plne.length;
  const p = { pocet: plne.length };
  for (const k of ['cena', 'kwh', 'nabehKwh', 'udrzKwh', 'nabehMin', 'saunovaniMin', 'celkemMin']) p[k] = pr(k);
  p.hodinaNavicKc = p.saunovaniMin > 0 ? p.udrzKwh / p.saunovaniMin * 60 * cenik.nt : null;
  for (const k of Object.keys(p)) if (typeof p[k] === 'number' && k !== 'pocet') p[k] = Math.round(p[k] * 10) / 10;
  return p;
}

let saunaAnalyzaCache = { otisk: null, vysledek: null };
function saunaAnalyza(zaznamy = state.saunaNahrev && state.saunaNahrev.zaznamy) {
  if (!Array.isArray(zaznamy)) return null;
  const otisk = zaznamy.map(r => r && [r.start, Array.isArray(r.body) ? r.body.length : 0, r.konec, r.maxC, r.cilC,
    r.prahy && r.prahy.cil ? r.prahy.cil.min : ''].join('/')).join(',')
    + '|' + (typeof HDO_NT !== 'undefined' ? HDO_NT.join(';') : '');
  if (saunaAnalyzaCache.otisk === otisk) return saunaAnalyzaCache.vysledek;
  let v;
  try {
    const saunovani = saunaSkupiny(zaznamy).map(s => saunaSaunovani(s));
    const fit = saunaFitAktualni(zaznamy);
    v = {
      saunovani,
      prumer: saunaPrumery(saunovani),
      cenik: { nt: CENIK.nt, vt: CENIK.vt, nazev: CENIK.nazev, hdoNt: HDO_NT },
      fit: fit ? { lepsi: !!fit.lepsi, duvod: fit.duvod || null, zaznamu: fit.zaznamu, bodu: fit.bodu,
        model: fit.model, vychozi: fit.vychozi, bVolne: fit.bVolne, mrazZaznamu: fit.mrazZaznamu,
        rmseC: fit.rmseC, chybaPrahuMin: fit.chybaPrahuMin, referenceMin: fit.referenceMin, posunMin: fit.posunMin } : null,
      poznamka: 'saunovani = jedno saunování (měření navázaná do 15 min se sčítají). Časy v ms (UTC), minuty od zapnutí. '
        + 'Energie = Σ příkon × doba do dalšího bodu, VT/NT podle HDO v Praze, cena bez stálých plateb. '
        + 'nabehMin = do dosažení cíle, saunovaniMin = od cíle do posledního topení. prumer jen z měřených saunování s dosaženým cílem. '
        + 'fit = kontrolní přefitování náběhu, appka s ním NEPOČÍTÁ (vychozi = pevný vzorec v appce; '
        + 'lepsi = fit by byl na prazích 60/70 °C přesnější aspoň o 1 min).'
    };
  } catch (err) {
    v = { chyba: err.message };
  }
  saunaAnalyzaCache = { otisk, vysledek: v };
  return v;
}

// ---------- Kdy se saunování zaplo ----------
// Řádek „Zapnuto v 17:42" pod teplotou. Platí pro celé jedno saunování:
// termostat mezitím vypíná a zapíná, ale čas prvního zapnutí se nemění.
// Vynuluje se teprve 3 h po posledním topení — pak další zapnutí začne nové
// saunování. „Topí" se bere z měřáku 3EM i z kamen HUUM, ať se zachytí
// i zapnutí z appky HUUM nebo z panelu na kamnech.
const SAUNA_ZAPNUTO_RESET_MS = 3 * 3600000;

function saunaZapnutoTopi(now = Date.now()) {
  const z = state.saunaZapnuto;
  saunaZapnutoKontrola(now);
  z.naposledy = now;
  if (!z.od) {
    z.od = now;
    broadcast('saunaZapnuto', { saunaZapnuto: z });
  }
}

// Volá se u každého pollu, i když netopí — jinak by se po saunování nikdy
// nevynulovalo a druhý den by ráno svítilo včerejší „Zapnuto v".
function saunaZapnutoKontrola(now = Date.now()) {
  const z = state.saunaZapnuto;
  if (z.od && now - z.naposledy > SAUNA_ZAPNUTO_RESET_MS) {
    z.od = 0;
    z.naposledy = 0;
    broadcast('saunaZapnuto', { saunaZapnuto: z });
  }
}

// Obnova po nasazení (Render jinak paměť smaže uprostřed saunování). Bere se
// jen saunování, které ještě nevypršelo, a jen když server sám nic nemá.
function saunaZapnutoObnov(b, now = Date.now()) {
  const od = Number(b && b.od), naposledy = Number(b && b.naposledy);
  if (!Number.isFinite(od) || !Number.isFinite(naposledy)) return false;
  if (!(od > 0) || naposledy < od || naposledy > now) return true;
  if (now - naposledy > SAUNA_ZAPNUTO_RESET_MS || state.saunaZapnuto.od) return true;
  state.saunaZapnuto.od = od;
  state.saunaZapnuto.naposledy = naposledy;
  broadcast('saunaZapnuto', { saunaZapnuto: state.saunaZapnuto });
  return true;
}

// ---------- Připomínky ----------
// Kytky, vysavač, popelnice, pes, sekačka. Server drží jen to, kdy se co naposledy
// odťuklo, a přepínač, kterým jde každou připomínku vypnout. Kdy připomínka svítí, si počítá appka podle hodin — v neděli
// ve 12:00 se tak nemusí nic nikam posílat.
const PRIPOMINKY_IDS = ['kytky', 'vysavac', 'bio', 'popelnice', 'pesRano', 'pesVecer', 'sekacka', 'trava', 'povleceni'];
// Připomínky s nastavitelným intervalem (ve dnech): rozsah a krok voliče v appce
const PRIPOMINKY_INTERVAL = {
  kytky: { od: 3, do: 14, krok: 1 },
  vysavac: { od: 3, do: 14, krok: 1 },
  trava: { od: 3, do: 14, krok: 1 },
  povleceni: { od: 7, do: 28, krok: 7 }     // 1–4 týdny
};
// Odťuknutí s datem v minulosti („udělal jsem to včera") — dál než tohle ne
const PRIPOMINKY_ZPETNE_MS = 60 * 86400000;
// Vypnout jde každá připomínka (třeba pes na dovolené, kytky v zimě)
const PRIPOMINKY_S_PREPINACEM = PRIPOMINKY_IDS;

// Vlastní připomínky z appky. Leží ve stejném objektu jako pevné, takže na ně platí
// stejné Hotovo, Aktivovat, přepínač i záloha. Opakovaná = každých N dní (jako
// kytky), jednorázová = svítí od data a po Hotovo zmizí.
const PRIPOMINKY_VLASTNI_MAX = 20;
const PRIPOMINKY_VLASTNI_DNI = { od: 1, do: 365 };
const PRIPOMINKY_JEDNOU_UKLID_MS = 2 * 86400000;   // hotová jednorázová ještě dva dny pro „Zpět"
const jeVlastni = id => typeof id === 'string' && /^v_[a-z0-9]{8}$/.test(id)
  && Object.prototype.hasOwnProperty.call(state.pripominky, id);
const maPrepinac = id => PRIPOMINKY_S_PREPINACEM.includes(id) || jeVlastni(id);

// Ověří zadání z appky (i ze zálohy) → { vlastni, dni } nebo { chyba }
function pripominkaVlastniOver(b, now = Date.now()) {
  if (!b || typeof b !== 'object') return { chyba: 'Chybí zadání.' };
  const nazev = typeof b.nazev === 'string' ? b.nazev.trim() : '';
  if (!nazev || nazev.length > 40) return { chyba: 'Název musí mít 1–40 znaků.' };
  const ikona = typeof b.ikona === 'string' && b.ikona.trim() && [...b.ikona.trim()].length <= 8 ? b.ikona.trim() : '📌';
  if (b.typ === 'opak') {
    const dni = Number(b.dni);
    if (!Number.isInteger(dni) || dni < PRIPOMINKY_VLASTNI_DNI.od || dni > PRIPOMINKY_VLASTNI_DNI.do) {
      return { chyba: `Interval musí být ${PRIPOMINKY_VLASTNI_DNI.od}–${PRIPOMINKY_VLASTNI_DNI.do} dní.` };
    }
    return { vlastni: { nazev, ikona, typ: 'opak' }, dni };
  }
  if (b.typ === 'jednou') {
    const m = typeof b.datum === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(b.datum);
    const t = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
    if (!m || !Number.isFinite(t) || new Date(t).getUTCDate() !== +m[3]) return { chyba: 'Neplatné datum.' };
    if (t > now + 2 * 365 * 86400000) return { chyba: 'Datum nejvýš dva roky dopředu.' };
    return { vlastni: { nazev, ikona, typ: 'jednou', datum: b.datum } };
  }
  return { chyba: 'Neznámý typ připomínky.' };
}

function pripominkaVlastniVytvor(b, now = Date.now()) {
  const v = pripominkaVlastniOver(b, now);
  if (v.chyba) return v;
  const pocet = Object.keys(state.pripominky).filter(jeVlastni).length;
  if (pocet >= PRIPOMINKY_VLASTNI_MAX) return { chyba: `Vlastních připomínek může být nejvýš ${PRIPOMINKY_VLASTNI_MAX}.` };
  let id;
  do { id = 'v_' + Math.random().toString(36).slice(2, 10).padEnd(8, '0'); } while (state.pripominky[id]);
  state.pripominky[id] = { vlastni: v.vlastni, zapnuto: true, hotovo: 0, predtim: 0, aktivovano: 0, vytvoreno: now,
    ...(v.dni ? { dni: v.dni } : {}) };
  broadcast('pripominky', { pripominky: state.pripominky });
  return { id };
}

function pripominkaVlastniSmaz(id) {
  if (!jeVlastni(id)) return false;
  delete state.pripominky[id];
  broadcast('pripominky', { pripominky: state.pripominky });
  return true;
}

// Hotová jednorázová po dvou dnech zmizí úplně (do té doby ji appka jen nekreslí)
function pripominkyUklid(now = Date.now()) {
  let zmena = false;
  for (const id of Object.keys(state.pripominky)) {
    const p = state.pripominky[id];
    if (!jeVlastni(id) || p.vlastni.typ !== 'jednou') continue;
    if (p.hotovo && p.hotovo > (p.aktivovano || 0) && now - p.hotovo > PRIPOMINKY_JEDNOU_UKLID_MS) {
      delete state.pripominky[id];
      zmena = true;
    }
  }
  return zmena;
}

function pripominkyVychozi() {
  return {
    // `aktivovano` = ručně rozsvíceno („Aktivovat teď“) — svítí, dokud se neodťukne
    kytky: { zapnuto: true, hotovo: 0, predtim: 0, aktivovano: 0, dni: 7 },
    vysavac: { zapnuto: true, hotovo: 0, predtim: 0, aktivovano: 0, dni: 7 },
    bio: { zapnuto: true, hotovo: 0, predtim: 0, aktivovano: 0 },
    popelnice: { zapnuto: true, hotovo: 0, predtim: 0, aktivovano: 0 },
    // Krmení psa: ráno od 5:00, večer od 16:00, den se láme ve 3:00 (počítá appka)
    pesRano: { zapnuto: true, hotovo: 0, predtim: 0, aktivovano: 0 },
    pesVecer: { zapnuto: true, hotovo: 0, predtim: 0, aktivovano: 0 },
    // Vysvobodit sekačku: svítí, když sekačka hodinu není na příjmu (počítá appka
    // z `offlineOd` sekačky). Přepínač se vypíná, když je sekačka vypnutá schválně.
    sekacka: { zapnuto: true, hotovo: 0, predtim: 0, aktivovano: 0 },
    // Posekat trávu: po 10 dnech od posledního odťuknutí (počítá appka)
    trava: { zapnuto: true, hotovo: 0, predtim: 0, aktivovano: 0, dni: 10 },
    // Vyprat povlečení: výchozí po 4 týdnech
    povleceni: { zapnuto: true, hotovo: 0, predtim: 0, aktivovano: 0, dni: 28 }
  };
}

// Odťuknutí. `zpet` vrací omylem odťuknuté na předchozí čas. `kdy` = kdy se to
// doopravdy udělalo (z kalendáře v appce, třeba včera) — ne v budoucnu a nejvýš
// dva měsíce zpátky; jinak platí teď.
function pripominkaHotovo(id, zpet, now = Date.now(), kdy) {
  if (!Object.prototype.hasOwnProperty.call(state.pripominky, id)) return false;
  pripominkyUklid(now);
  const p = state.pripominky[id];
  if (!p) return false;
  const cas = Number.isFinite(kdy) && kdy <= now && kdy >= now - PRIPOMINKY_ZPETNE_MS ? kdy : now;
  if (zpet) {
    p.hotovo = p.predtim || 0; p.predtim = 0;
    if (p.aktivovanoPred) { p.aktivovano = p.aktivovanoPred; p.aktivovanoPred = 0; }
  } else {
    p.predtim = p.hotovo; p.hotovo = cas;
    // Odťuknutí ruší ruční „Aktivovat teď" — i když je datum v minulosti (včera),
    // jinak by aktivace (dnes) byla novější a připomínka by svítila dál
    p.aktivovanoPred = p.aktivovano || 0; p.aktivovano = 0;
  }
  broadcast('pripominky', { pripominky: state.pripominky });
  return true;
}

// „Aktivovat teď“: připomínka se rozsvítí hned, bez ohledu na čas
function pripominkaAktivuj(id, now = Date.now()) {
  if (!Object.prototype.hasOwnProperty.call(state.pripominky, id)) return false;
  const p = state.pripominky[id];
  if (!p) return false;
  p.aktivovano = now;
  broadcast('pripominky', { pripominky: state.pripominky });
  return true;
}

// Interval ve dnech (volič vedle přepínače). Jen připomínky, které ho mají, a jen
// v jejich rozsahu a kroku.
function pripominkaInterval(id, dni) {
  const r = jeVlastni(id) && state.pripominky[id].vlastni.typ === 'opak'
    ? { ...PRIPOMINKY_VLASTNI_DNI, krok: 1 } : PRIPOMINKY_INTERVAL[id];
  if (!r || !state.pripominky[id]) return false;
  if (!Number.isInteger(dni) || dni < r.od || dni > r.do || (dni - r.od) % r.krok) return false;
  state.pripominky[id].dni = dni;
  broadcast('pripominky', { pripominky: state.pripominky });
  return true;
}

function pripominkaZapnuto(id, zapnuto) {
  if (!maPrepinac(id)) return false;
  state.pripominky[id].zapnuto = zapnuto;
  // Kdo na přepínač sáhl sám, rozhodl — konec zimy ani začátek sezóny ho už nepřepne
  delete state.pripominky[id].zimaVypnulo;
  delete state.pripominky[id].sezonaVypnulo;
  broadcast('pripominky', { pripominky: state.pripominky });
  return true;
}

// V zimě tráva ani sekačka nemají co připomínat. Do zimy se jejich přepínač vypne
// (zůstanou v seznamu, jen vypnuté), po zimě se zapnou zpátky — ale jen ty, které
// vypnula zima. Co měl člověk vypnuté už předtím, nechá se být.
const PRIPOMINKY_ZIMNI = ['trava', 'sekacka'];
const PRIPOMINKY_ZIMNI_NAZVY = { trava: 'posekat trávu', sekacka: 'vysvobodit sekačku' };

// Sezónní připomínky: BIO popelnice se sváží jen od 1. 4. do 31. 10. Mimo sezónu se
// přepínač sám vypne, na začátku sezóny sám zapne — ale jen na PŘECHODU (pamatuje si,
// co viděl naposledy). Kdo si ji mimo sezónu ručně zapne (mimořádný svoz), tomu ji
// další běh nevypne; kdo ji měl vypnutou sám, tomu ji jaro nezapne.
const PRIPOMINKY_SEZONA = { bio: { od: '04-01', do: '10-31', nazev: 'popelnice BIO' } };
const pripPrahaDen = now => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date(now));
function vSezone(id, now = Date.now()) {
  const s = PRIPOMINKY_SEZONA[id];
  if (!s) return true;
  const md = pripPrahaDen(now).slice(5);   // MM-DD v Praze
  return md >= s.od && md <= s.do;
}
function pripominkySezona(now = Date.now()) {
  const zmeny = [];
  for (const id of Object.keys(PRIPOMINKY_SEZONA)) {
    const p = state.pripominky[id];
    if (!p) continue;
    const ted = vSezone(id, now) ? 'v' : 'mimo';
    if (p.sezona === ted) continue;
    p.sezona = ted;
    if (ted === 'mimo' && p.zapnuto !== false) {
      p.zapnuto = false;
      p.sezonaVypnulo = true;
      zmeny.push(`${PRIPOMINKY_SEZONA[id].nazev} vypnuta mimo sezónu`);
    } else if (ted === 'v' && p.sezonaVypnulo) {
      p.zapnuto = true;
      delete p.sezonaVypnulo;
      zmeny.push(`${PRIPOMINKY_SEZONA[id].nazev} zapnuta na sezónu`);
    }
  }
  if (zmeny.length) addLog(`Připomínky: ${zmeny.join(', ')}`);
  broadcast('pripominky', { pripominky: state.pripominky });
  return zmeny;
}

function pripominkyZima(zima) {
  const zmeneno = [];
  for (const id of PRIPOMINKY_ZIMNI) {
    const p = state.pripominky[id];
    if (!p) continue;
    if (zima && p.zapnuto !== false) {
      p.zapnuto = false;
      p.zimaVypnulo = true;
      zmeneno.push(PRIPOMINKY_ZIMNI_NAZVY[id]);
    } else if (!zima && p.zimaVypnulo) {
      p.zapnuto = true;
      delete p.zimaVypnulo;
      zmeneno.push(PRIPOMINKY_ZIMNI_NAZVY[id]);
    }
  }
  if (!zmeneno.length) return;
  addLog(`Připomínky: ${zmeneno.join(', ')} ${zima ? 'vypnuty na zimu' : 'zapnuty po zimě'}`);
  broadcast('pripominky', { pripominky: state.pripominky });
}

// Obnova po nasazení. Bere se jen platné a novější odťuknutí serveru se nepřepíše —
// kdo mezi startem a načtením zálohy odťukl, má pravdu on.
function pripominkyObnov(b) {
  if (!b || typeof b !== 'object' || !b.pripominky || typeof b.pripominky !== 'object') return false;
  for (const id of PRIPOMINKY_IDS) {
    const z = b.pripominky[id], p = state.pripominky[id];
    if (!z || typeof z !== 'object') continue;
    const hotovo = Number(z.hotovo);
    if (Number.isFinite(hotovo) && hotovo > p.hotovo) {
      p.hotovo = hotovo;
      const predtim = Number(z.predtim);
      p.predtim = Number.isFinite(predtim) && predtim >= 0 ? predtim : 0;
    }
    const aktivovano = Number(z.aktivovano);
    if (Number.isFinite(aktivovano) && aktivovano > (p.aktivovano || 0)) p.aktivovano = aktivovano;
    if (PRIPOMINKY_S_PREPINACEM.includes(id) && typeof z.zapnuto === 'boolean') p.zapnuto = z.zapnuto;
    if (z.zimaVypnulo === true) p.zimaVypnulo = true;
    if (PRIPOMINKY_SEZONA[id]) {
      if (z.sezona === 'v' || z.sezona === 'mimo') p.sezona = z.sezona;
      if (z.sezonaVypnulo === true) p.sezonaVypnulo = true;
    }
    const r = PRIPOMINKY_INTERVAL[id], dni = Number(z.dni);
    if (r && Number.isInteger(dni) && dni >= r.od && dni <= r.do && !((dni - r.od) % r.krok)) p.dni = dni;
  }
  // Vlastní připomínky: chybějící se převezmou (po nasazení server začíná bez nich),
  // existující se sloučí jako pevné. Co neprojde kontrolou, se zahodí.
  const cislo = v => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  for (const [id, z] of Object.entries(b.pripominky)) {
    if (!/^v_[a-z0-9]{8}$/.test(id) || !z || typeof z !== 'object' || !z.vlastni) continue;
    const p = state.pripominky[id];
    if (!p) {
      if (Object.keys(state.pripominky).filter(jeVlastni).length >= PRIPOMINKY_VLASTNI_MAX) continue;
      const v = pripominkaVlastniOver({ ...z.vlastni, dni: z.dni });
      if (v.chyba) continue;
      state.pripominky[id] = { vlastni: v.vlastni, zapnuto: z.zapnuto !== false, hotovo: cislo(z.hotovo),
        predtim: cislo(z.predtim), aktivovano: cislo(z.aktivovano), vytvoreno: cislo(z.vytvoreno),
        ...(v.dni ? { dni: v.dni } : {}) };
      continue;
    }
    if (cislo(z.hotovo) > p.hotovo) { p.hotovo = cislo(z.hotovo); p.predtim = cislo(z.predtim); }
    if (cislo(z.aktivovano) > (p.aktivovano || 0)) p.aktivovano = cislo(z.aktivovano);
  }
  pripominkyUklid();
  broadcast('pripominky', { pripominky: state.pripominky });
  return true;
}

app.post('/api/pripominky/restore', (req, res) => {
  if (!pripominkyObnov(req.body)) return res.status(400).json({ error: 'Chybí pripominky.' });
  res.json({ ok: true });
});

app.post('/api/pripominky/:id/hotovo', (req, res) => {
  const zpet = !!(req.body && req.body.zpet === true);
  const kdy = req.body && Number(req.body.kdy);
  if (!pripominkaHotovo(req.params.id, zpet, Date.now(), Number.isFinite(kdy) ? kdy : undefined)) {
    return res.status(404).json({ error: 'Neznámá připomínka.' });
  }
  // Vyndaná popelnice → ranní upozornění na iPadu hned zmizí
  if (typeof popelniceHlidej === 'function') popelniceHlidej();
  res.json({ ok: true, pripominky: state.pripominky });
});

app.post('/api/pripominky/:id/aktivovat', (req, res) => {
  if (!pripominkaAktivuj(req.params.id)) return res.status(404).json({ error: 'Neznámá připomínka.' });
  res.json({ ok: true, pripominky: state.pripominky });
});

app.post('/api/pripominky/:id/interval', (req, res) => {
  const r = PRIPOMINKY_INTERVAL[req.params.id];
  if (!r) return res.status(404).json({ error: 'Tahle připomínka interval nemá.' });
  const dni = Number(req.body && req.body.dni);
  if (!pripominkaInterval(req.params.id, dni)) {
    return res.status(400).json({ error: `Interval musí být ${r.od}–${r.do} dní.` });
  }
  res.json({ ok: true, pripominky: state.pripominky });
});

app.post('/api/pripominky/vlastni', (req, res) => {
  const r = pripominkaVlastniVytvor(req.body);
  if (r.chyba) return res.status(400).json({ error: r.chyba });
  res.json({ ok: true, id: r.id, pripominky: state.pripominky });
});

app.post('/api/pripominky/:id/smazat', (req, res) => {
  if (!pripominkaVlastniSmaz(req.params.id)) return res.status(404).json({ error: 'Smazat jde jen vlastní připomínku.' });
  res.json({ ok: true, pripominky: state.pripominky });
});

app.post('/api/pripominky/:id/zapnuto', (req, res) => {
  if (!maPrepinac(req.params.id)) return res.status(404).json({ error: 'Tahle připomínka přepínač nemá.' });
  const z = req.body && req.body.zapnuto;
  if (typeof z !== 'boolean') return res.status(400).json({ error: 'Chybí zapnuto (true/false).' });
  pripominkaZapnuto(req.params.id, z);
  res.json({ ok: true, pripominky: state.pripominky });
});

// Sezóna BIO: jednou za hodinu, poprvé až po načtení zálohy (ta nese, co se viděla naposledy)
if (typeof scheduleEvery === 'function') scheduleEvery(() => pripominkySezona(), 3600000, 6 * 60000);

// ---------- Termíny (auta, motorka, pes, očkování…) ----------
// Stránka Termíny: karty (auto, pes…) s volným textem (údaje) a termíny s datem
// (STK, dálniční známka, pojistka, očkování). Push 14 dní předem a v den termínu.
// Repo je veřejné — výchozí data proto nesou JEN data a názvy, žádné VIN, SPZ
// ani čísla karet; ty si člověk dopíše v appce a drží se jen v záloze (Upstash).
const TERMINY_PREDEM_DNI = 14;
const TERMINY_PUSH_OD_H = 8, TERMINY_PUSH_DO_H = 20;     // v noci se nepípá
const TERMINY_MEZE = { karet: 30, terminu: 40, nazev: 80, udaje: 3000, pozn: 300, ikona: 8, opakovani: 120,
  skupin: 12, skupina: 40 };

function terminyVychozi() {
  const t = (id, nazev, datum, opakovani = 0, pozn = '') => ({ id, nazev, datum, opakovani, pozn });
  return {
    karty: [
      { id: 'vw', nazev: 'VW Multivan', ikona: '🚐',
        udaje: 'Pojišťovna: Generali (Pastell)',
        terminy: [terminStk('vw', '2028-01-29'), t('vw-znamka', 'Dálniční známka', '2027-01-28'),
          t('vw-poj', 'Pojištění', null, 0, 'Pastell – Generali'), terminOlej('vw', '2027-05-20', '20. 5. 2026, 51 000 km')] },
      terminyKartaI5(),
      { id: 'gs', nazev: 'BMW R 1300 GS', ikona: '🏍️',
        udaje: 'Pojišťovna: povinné + havarijní Generali\nServis: každých 10 000 km nebo po roce',
        terminy: [terminStk('gs', '2031-05-01'), t('gs-poj', 'Pojištění', '2027-09-03', 0, 'Generali'),
          terminOlej('gs', '2027-09-07', '7. 9. 2026')] },
      { id: 'eso', nazev: 'Eso — očkování', ikona: '🐕', udaje: '',
        terminy: [t('eso-vzteklina', 'Vzteklina', '2028-01-20'), t('eso-nobivac', 'Kombinace Nobivac', '2027-05-22', 12)] },
      { id: 'ockovani', nazev: 'Naše očkování', ikona: '💉', udaje: '',
        terminy: [{ ...t('my-tetanus', 'Tetanus', '2037-02-01'), skupina: 'Lukáš' }], skupiny: TERMINY_OSOBY.slice() }
    ],
    upozorneno: {},
    migrace: Object.keys(TERMINY_MIGRACE)
  };
}
// Pododdíly karty očkování: kdo
// BMW i5: elektro — olej ani dálniční známku nemá. První STK nového auta po 4 letech
// od registrace, pak po 2. Data doplní uživatel v appce (VIN do repozitáře nepatří).
function terminyKartaI5() {
  return { id: 'i5', nazev: 'BMW i5', ikona: '🚗',
    udaje: 'Pojišťovna: Direct\nElektro — bez oleje a bez dálniční známky',
    terminy: [{ ...terminStk('i5', null), pozn: 'první po 4 letech od registrace, pak každé 2 roky' },
      { id: 'i5-poj', nazev: 'Pojištění', datum: '2027-12-22', opakovani: 0, pozn: 'Direct' }] };
}
const TERMINY_OSOBY = ['Lukáš', 'Zuzka', 'Miky', 'Elenka'];
// Olej: po roce (nebo po kilometrech — ty hlídá člověk). Hotovo zapíše do údajů
// „Poslední olej: datum, km“ a další termín dá rok od toho dne.
const TERMIN_OLEJ_ZAPIS = 'Poslední olej';
function terminOlej(karta, datum, naposledy) {
  const x = { id: karta + '-olej', nazev: 'Olej', datum, opakovani: 12, pozn: 'po roce nebo po kilometrech',
    posledni: TERMIN_OLEJ_ZAPIS, km: true };
  if (naposledy) x.naposledy = naposledy;
  return x;
}

// STK: nové auto 4 roky, pak každé 2; motorka 6 let, pak každé 4. Datum první STK
// je v termínu, Hotovo se zeptá, kdy byla, a další dá o interval „pak“ dál.
const TERMIN_STK_ZAPIS = 'Poslední STK';
const TERMIN_STK_MESICU = { vw: 24, i5: 24, gs: 48 };
function terminStk(karta, datum) {
  const m = TERMIN_STK_MESICU[karta] || 24;
  return { id: karta + '-stk', nazev: 'STK', datum, opakovani: m, pozn: `pak každé ${m / 12} roky`, posledni: TERMIN_STK_ZAPIS };
}

// Jednorázové úpravy uložených dat (mají se stát jednou, i když je člověk pak změní)
const TERMINY_MIGRACE = {
  // (pořadí = pořadí spuštění; „naposledy“ až po olej a STK, ať přesune i to, co ty zapsaly)
  stk(t) { terminyMigraceStk(t); },
  olej(t) { terminyMigraceOlej(t); },
  // „Poslední olej/STK: …“ z hlavičky karty k termínu (naposledy)
  naposledy(t) {
    for (const k of t.karty) {
      for (const x of k.terminy) {
        if (!x.posledni || x.naposledy) continue;
        const klic = x.posledni.toLowerCase();
        const radky = (k.udaje || '').split('\n');
        const i = radky.findIndex(r => r.split(':')[0].trim().toLowerCase() === klic);
        if (i < 0) continue;
        x.naposledy = radky[i].slice(radky[i].indexOf(':') + 1).trim().slice(0, TERMINY_MEZE.nazev);
        radky.splice(i, 1);
        k.udaje = radky.join('\n');
      }
    }
  },
  // Karta BMW i5 (12/2026) — za VW, když ji tam někdo nemá
  i5(t) {
    if (t.karty.some(k => k.id === 'i5' || /\bi5\b/i.test(k.nazev || ''))) return;
    const i = t.karty.findIndex(k => k.id === 'vw');
    t.karty.splice(i >= 0 ? i + 1 : t.karty.length, 0, terminyKartaI5());
  },
  // Pojištění i5: Direct do 22. 12. 2027 (uživatel 22. 12. 2026)
  i5pojisteni(t) {
    const k = t.karty.find(x => x.id === 'i5');
    if (!k) return;
    let x = k.terminy.find(y => y.id === 'i5-poj' || /^pojištění$/i.test(y.nazev));
    if (!x) k.terminy.push(x = { id: 'i5-poj', nazev: 'Pojištění', opakovani: 0 });
    x.datum = '2027-12-22';
    x.pozn = 'Direct';
    k.udaje = terminyUdajNastav(k.udaje, 'Pojišťovna', 'Direct');
  },
  // BMW 420d z appky pryč i s termíny (uživatel 24. 12. 2026)
  bmw4pryc(t) {
    const pryc = t.karty.filter(k => k.id === 'bmw4' || /^\s*bmw\s*(4\b|420)/i.test(k.nazev || ''));
    t.karty = t.karty.filter(k => !pryc.includes(k));
    if (pryc.length) t.smazane = pryc;      // odložené (ručně dopsané údaje): appka je ukáže v Termínech s tlačítkem „Smazat nadobro“
    const ids = new Set(pryc.flatMap(k => k.terminy.map(x => x.id)));
    for (const kl of Object.keys(t.upozorneno || {})) if (ids.has(kl.split('|')[0])) delete t.upozorneno[kl];
  },
};
// STK jako opakovaný termín (2 roky auta, 4 motorka) se zápisem „Poslední STK“
const TERMINY_MIGRACE_FN = {
  stk(t) {
    for (const id of Object.keys(TERMIN_STK_MESICU)) {
      const k = t.karty.find(x => x.id === id);
      const x = k && k.terminy.find(y => y.id === id + '-stk' || /^stk$/i.test(y.nazev));
      if (!x || x.posledni) continue;
      Object.assign(x, { ...terminStk(id, x.datum), id: x.id, nazev: x.nazev });
    }
  },
  // Olej do termínů: auta rok od posledního oleje v údajích, motorka od 7. 9. 2026
  olej(t) {
    for (const id of ['vw', 'gs']) {
      const k = t.karty.find(x => x.id === id);
      if (!k || k.terminy.some(x => x.posledni === TERMIN_OLEJ_ZAPIS)) continue;
      let datum = null;
      if (id === 'gs') {
        k.terminy = k.terminy.filter(x => x.id !== 'gs-servis');
        k.udaje = terminyUdajNastav(k.udaje, TERMIN_OLEJ_ZAPIS, '7. 9. 2026');
        datum = '2026-09-07';
      } else {
        const m = /posledn[ií] olej:\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/i.exec(k.udaje || '');
        if (m) datum = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      }
      k.terminy.push(terminOlej(id, datum ? terminyPosun(datum, 12) : null));
    }
  }
};
function terminyMigraceStk(t) { TERMINY_MIGRACE_FN.stk(t); }
function terminyMigraceOlej(t) { TERMINY_MIGRACE_FN.olej(t); }

// Řádek „Klíč: hodnota“ v údajích: přepíše ten se stejným klíčem, jinak přidá nahoru
function terminyUdajNastav(udaje, klic, hodnota) {
  const radky = (udaje || '').split('\n').filter(Boolean);
  const k = klic.toLowerCase();
  const i = radky.findIndex(r => r.split(':')[0].trim().toLowerCase() === k);
  const novy = `${klic}: ${hodnota}`;
  if (i >= 0) radky[i] = novy; else radky.unshift(novy);
  return radky.join('\n');
}

function terminyData() {
  if (!state.terminy) state.terminy = terminyVychozi();
  const t = state.terminy;
  if (!t.upozorneno || typeof t.upozorneno !== 'object') t.upozorneno = {};
  // Karta očkování z doby před pododdíly (i ze zálohy): dostane osoby a tetanus patří Lukášovi
  if (!Array.isArray(t.migrace)) t.migrace = [];
  for (const [nazev, uprav] of Object.entries(TERMINY_MIGRACE)) {
    if (t.migrace.includes(nazev)) continue;
    try { uprav(t); } catch {}
    t.migrace.push(nazev);
  }
  // VIN i5 z Render → Environment (I5_VIN) do údajů karty, ať jde kopírovat jako
  // u ostatních aut. Do repozitáře VIN nepatří (je veřejný). Jen když tam ještě není.
  // Bez proměnné se vezme VIN, který BMW CarData vrátilo k napojenému i5.
  const vinI5 = String(process.env.I5_VIN || (state.bmwOauth && state.bmwOauth.vinEv) || '').trim().toUpperCase();
  const i5 = /^[A-HJ-NPR-Z0-9]{17}$/.test(vinI5) && t.karty.find(k => k.id === 'i5');
  if (i5 && !/^\s*VIN\s*:/im.test(i5.udaje || '')) i5.udaje = terminyUdajNastav(i5.udaje, 'VIN', vinI5);
  const ock = t.karty.find(k => k.id === 'ockovani');
  if (ock && !Array.isArray(ock.skupiny)) {
    ock.skupiny = TERMINY_OSOBY.slice();
    for (const x of ock.terminy) if (x.id === 'my-tetanus' && !x.skupina) x.skupina = 'Lukáš';
  }
  return t;
}

function terminyPayload() {
  const t = terminyData();
  return { karty: t.karty, predemDni: TERMINY_PREDEM_DNI, ...(t.smazane && t.smazane.length ? { smazane: t.smazane } : {}) };
}

// Ověří karty z appky. → { karty } nebo { chyba }
function terminyOver(karty) {
  if (!Array.isArray(karty)) return { chyba: 'Chybí karty.' };
  if (karty.length > TERMINY_MEZE.karet) return { chyba: `Nejvýš ${TERMINY_MEZE.karet} karet.` };
  const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const ids = new Set();
  const noveId = p => { let id; do { id = p + Math.random().toString(36).slice(2, 9); } while (ids.has(id)); return id; };
  const platneId = v => typeof v === 'string' && /^[a-z0-9-]{1,24}$/i.test(v) && !ids.has(v);
  const out = [];
  for (const k of karty) {
    if (!k || typeof k !== 'object') return { chyba: 'Vadná karta.' };
    const nazev = text(k.nazev, TERMINY_MEZE.nazev);
    if (!nazev) return { chyba: 'Karta musí mít název.' };
    const id = platneId(k.id) ? k.id : noveId('k');
    ids.add(id);
    const terminy = [];
    const vstup = Array.isArray(k.terminy) ? k.terminy : [];
    if (vstup.length > TERMINY_MEZE.terminu) return { chyba: `Nejvýš ${TERMINY_MEZE.terminu} termínů na kartu.` };
    for (const x of vstup) {
      if (!x || typeof x !== 'object') return { chyba: 'Vadný termín.' };
      const tn = text(x.nazev, TERMINY_MEZE.nazev);
      if (!tn) return { chyba: 'Termín musí mít název.' };
      let datum = null;
      if (x.datum !== null && x.datum !== undefined && x.datum !== '') {
        if (typeof x.datum !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x.datum)
            || Number.isNaN(Date.parse(x.datum + 'T12:00:00Z'))
            || new Date(x.datum + 'T12:00:00Z').toISOString().slice(0, 10) !== x.datum) return { chyba: `Špatné datum u „${tn}“.` };
        datum = x.datum;
      }
      const op = Number(x.opakovani) || 0;
      if (!Number.isInteger(op) || op < 0 || op > TERMINY_MEZE.opakovani) return { chyba: `Špatné opakování u „${tn}“.` };
      const tid = platneId(x.id) ? x.id : noveId('t');
      ids.add(tid);
      const tx = { id: tid, nazev: tn, datum, opakovani: op, pozn: text(x.pozn, TERMINY_MEZE.pozn) };
      const sk = text(x.skupina, TERMINY_MEZE.skupina);
      if (sk) tx.skupina = sk;
      // Hotovo zapíše „<posledni>: datum[, km]“ do údajů (olej)
      const po = text(x.posledni, TERMINY_MEZE.skupina);
      if (po) { tx.posledni = po; if (x.km === true) tx.km = true; }
      // Kdy se to dělalo naposledy (u oleje i km) — ukazuje se u termínu
      const nap = text(x.naposledy, TERMINY_MEZE.nazev);
      if (nap) tx.naposledy = nap;
      terminy.push(tx);
    }
    const karta = { id, nazev, ikona: text(k.ikona, TERMINY_MEZE.ikona), udaje: text(k.udaje, TERMINY_MEZE.udaje), terminy };
    // Pododdíly (u očkování osoby): pořadí, jak je člověk napsal, bez prázdných a dvojic
    if (Array.isArray(k.skupiny)) {
      if (k.skupiny.length > TERMINY_MEZE.skupin) return { chyba: `Nejvýš ${TERMINY_MEZE.skupin} pododdílů.` };
      karta.skupiny = [...new Set(k.skupiny.map(s => text(s, TERMINY_MEZE.skupina)).filter(Boolean))];
    }
    out.push(karta);
  }
  return { karty: out };
}

// Dny od dneška (Praha) do data 'YYYY-MM-DD'; záporné = prošlo
function terminyDni(datum, now = Date.now()) {
  const d = s => Date.parse(s + 'T00:00:00Z');
  return Math.round((d(datum) - d(pragueDateString(now))) / 86400000);
}

// Posune datum o měsíce (31. 1. + 1 měsíc → 28./29. 2.)
function terminyPosun(datum, mesicu) {
  const [r, m, d] = datum.split('-').map(Number);
  const cil = new Date(Date.UTC(r, m - 1 + mesicu, 1));
  const posledni = new Date(Date.UTC(cil.getUTCFullYear(), cil.getUTCMonth() + 1, 0)).getUTCDate();
  cil.setUTCDate(Math.min(d, posledni));
  return cil.toISOString().slice(0, 10);
}

function terminyDatumCz(datum) {
  const [r, m, d] = datum.split('-').map(Number);
  return `${d}. ${m}. ${r}`;
}

// Hodinová kontrola: 14 dní předem jedna zpráva, v den termínu druhá. Klíč nese
// i datum, takže po obnovení (nové datum) se upozorní znovu. Co prošlo dřív, než
// se o tom appka dozvěděla, ohlásí jednou jako „prošlo“.
function terminyKontrola(now = Date.now()) {
  const { hour } = pragueTime(now);
  if (hour < TERMINY_PUSH_OD_H || hour >= TERMINY_PUSH_DO_H) return [];
  const t = terminyData();
  const poslano = [];
  for (const k of t.karty) {
    for (const x of k.terminy) {
      if (!x.datum) continue;
      const dni = terminyDni(x.datum, now);
      if (dni > TERMINY_PREDEM_DNI) continue;
      const klic = x.id + '|' + x.datum + '|' + (dni <= 0 ? 'den' : 'predem');
      if (t.upozorneno[klic]) continue;
      // Den D, když už odešlo i „předem“, se hlásí; jinak prošlé hlásí jen jednou
      if (dni < 0 && t.upozorneno[x.id + '|' + x.datum + '|predem']) { t.upozorneno[klic] = now; continue; }
      t.upozorneno[klic] = now;
      const kdy = dni > 1 ? `za ${dni} dní` : dni === 1 ? 'zítra' : dni === 0 ? 'dnes' : `prošlo před ${-dni} dny`;
      const nadpis = `📅 ${k.nazev}${x.skupina ? ' – ' + x.skupina : ''}: ${x.nazev}`;
      const telo = `${kdy[0].toUpperCase() + kdy.slice(1)} (${terminyDatumCz(x.datum)})${x.pozn ? ' · ' + x.pozn : ''}`;
      poslano.push(nadpis + ' — ' + telo);
      if (typeof sendPushToAll === 'function') sendPushToAll(nadpis, telo);
    }
  }
  if (poslano.length) {
    addLog(`Termíny: upozornění (${poslano.length})`);
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  }
  return poslano;
}

app.post('/api/terminy', (req, res) => {
  const o = terminyOver(req.body && req.body.karty);
  if (o.chyba) return res.status(400).json({ error: o.chyba });
  const t = terminyData();
  t.karty = o.karty;
  state.terminyUpraveno = true;
  // Upozornění na termíny, které už neexistují nebo mají jiné datum, se zahodí
  const plati = new Set(o.karty.flatMap(k => k.terminy.map(x => x.id + '|' + x.datum)));
  for (const kl of Object.keys(t.upozorneno)) if (!plati.has(kl.split('|').slice(0, 2).join('|'))) delete t.upozorneno[kl];
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  broadcast('terminy', { terminy: terminyPayload() });
  res.json({ ok: true, terminy: terminyPayload() });
});

// Odložené karty smazaných aut (BMW 420d) nadobro pryč, až si je člověk opíše
app.post('/api/terminy/smazane/smazat', (req, res) => {
  if (!requireAuth(req, res)) return;
  delete terminyData().smazane;
  state.terminyUpraveno = true;
  addLog('Termíny: odložené údaje smazané nadobro');
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  broadcast('terminy', { terminy: terminyPayload() });
  res.json({ ok: true, terminy: terminyPayload() });
});

// Hotovo u termínu:
//  - { datum: 'YYYY-MM-DD' } → nové datum (třeba nová STK), jde u kteréhokoli
//  - olej (`posledni`): další termín rok OD DNEŠKA a do údajů „Poslední olej: dnes, km“
//  - ostatní opakované: posun o interval od původního data (očkování psa)
app.post('/api/terminy/:id/hotovo', (req, res) => {
  const t = terminyData();
  const telo = req.body || {};
  for (const k of t.karty) {
    const x = k.terminy.find(y => y.id === req.params.id);
    if (!x) continue;
    if (telo.datum !== undefined) {
      const o = terminyOver([{ nazev: 'x', terminy: [{ nazev: 'x', datum: telo.datum }] }]);
      if (o.chyba || !o.karty[0].terminy[0].datum) return res.status(400).json({ error: 'Špatné datum.' });
      x.datum = o.karty[0].terminy[0].datum;
    } else if (x.posledni) {
      // Kdy se to udělalo: výchozí dnes, jde zadat i zapomenuté starší datum (ne budoucí)
      let dnes = pragueDateString();
      if (telo.kdy !== undefined && telo.kdy !== null && telo.kdy !== '') {
        const o = terminyOver([{ nazev: 'x', terminy: [{ nazev: 'x', datum: telo.kdy }] }]);
        const kdy = !o.chyba && o.karty[0].terminy[0].datum;
        if (!kdy || kdy > dnes) return res.status(400).json({ error: 'Datum musí být dnes nebo dřív.' });
        dnes = kdy;
      }
      let km = null;
      if (telo.km !== undefined && telo.km !== null && telo.km !== '') {
        km = Number(String(telo.km).replace(/\s/g, ''));
        if (!Number.isInteger(km) || km < 0 || km > 2000000) return res.status(400).json({ error: 'Kilometry musí být celé číslo.' });
      }
      const kmText = km === null ? '' : ', ' + km.toLocaleString('cs-CZ').replace(/\s/g, ' ') + ' km';
      x.naposledy = terminyDatumCz(dnes) + kmText;
      x.datum = terminyPosun(dnes, x.opakovani || 12);
    } else if (x.datum && x.opakovani) {
      x.datum = terminyPosun(x.datum, x.opakovani);
    } else {
      return res.status(400).json({ error: 'Termín se neopakuje — nastav nové datum.' });
    }
    state.terminyUpraveno = true;
    addLog(`Termíny: ${k.nazev} — ${x.nazev} hotovo, další ${x.datum ? terminyDatumCz(x.datum) : '?'}`);
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
    broadcast('terminy', { terminy: terminyPayload() });
    return res.json({ ok: true, terminy: terminyPayload() });
  }
  res.status(404).json({ error: 'Termín nenalezen.' });
});

app.post('/api/terminy/restore', (req, res) => {
  const z = req.body && req.body.terminy;
  const o = terminyOver(z && z.karty);
  if (o.chyba) return res.status(400).json({ error: o.chyba });
  if (!state.terminyUpraveno) {
    const upozorneno = {};
    if (z.upozorneno && typeof z.upozorneno === 'object') {
      for (const [k, v] of Object.entries(z.upozorneno)) {
        if (typeof k === 'string' && k.length <= 80 && Number.isFinite(v)) upozorneno[k] = v;
      }
    }
    const migrace = Array.isArray(z.migrace) ? z.migrace.filter(m => typeof m === 'string' && m.length <= 40).slice(0, 50) : [];
    const sm = Array.isArray(z.smazane) ? terminyOver(z.smazane).karty : null;
    state.terminy = { karty: o.karty, upozorneno, migrace, ...(sm && sm.length ? { smazane: sm } : {}) };
    broadcast('terminy', { terminy: terminyPayload() });
  }
  res.json({ ok: true });
});

// Hodinově; poprvé až po načtení zálohy (ta nese, co už se ohlásilo)
if (typeof scheduleEvery === 'function') scheduleEvery(() => terminyKontrola(), 3600000, 8 * 60000);

// ---------- Nákupní seznam ----------
// Odrážky „co koupit". Zámek se neuplatňuje (stránku Připomínky vidí i děti).
// Odškrtnutím položka zmizí; „Zpět" ji pošle znovu se stejným id a časem, takže
// se vrátí na své místo.
const NAKUP_MAX = 120;             // nekoupených (jídelníček na týden dá i přes 60 surovin)
const NAKUP_CELKEM_MAX = 200;      // i s koupenými, ať se seznam nenafoukne
const NAKUP_TEXT_MAX = 80;
// Koupené (vyškrtnuté) zůstanou hodinu přeškrtnuté na konci seznamu — omyl jde
// napravit; pak zmizí samy
const NAKUP_KOUPENO_MS = 3600000;

function nakupUklid(now = Date.now()) {
  const pred = state.nakup.length;
  state.nakup = state.nakup.filter(x => !x.koupeno || now - x.koupeno <= NAKUP_KOUPENO_MS);
  return state.nakup.length !== pred;
}

function nakupKoupeno(id, koupeno, now = Date.now()) {
  const x = state.nakup.find(y => y.id === id);
  if (!x) return false;
  if (koupeno) x.koupeno = now; else delete x.koupeno;
  nakupUklid(now);
  broadcast('nakup', { nakup: state.nakup });
  return true;
}

function nakupPridej(b, now = Date.now()) {
  const text = b && typeof b.text === 'string' ? b.text.trim().replace(/\s+/g, ' ') : '';
  if (!text) return { chyba: 'Napiš, co koupit.' };
  nakupUklid(now);
  if (state.nakup.filter(x => !x.koupeno).length >= NAKUP_MAX || state.nakup.length >= NAKUP_CELKEM_MAX) {
    return { chyba: `Na seznamu může být nejvýš ${NAKUP_MAX} položek.` };
  }
  const vraceni = b && typeof b.id === 'string' && /^n_[a-z0-9]{8}$/.test(b.id)
    && Number.isFinite(b.t) && b.t > 0 && b.t <= now;
  if (vraceni && state.nakup.some(x => x.id === b.id)) return { ok: true };
  let id = vraceni ? b.id : null;
  while (!id || state.nakup.some(x => x.id === id)) id = 'n_' + Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  const polozka = { id, text: text.slice(0, NAKUP_TEXT_MAX), t: vraceni ? b.t : now };
  // Vrácená jde před položky se stejným nebo pozdějším časem — tam, kde byla
  const i = vraceni ? state.nakup.findIndex(x => x.t >= b.t) : -1;
  if (i >= 0) state.nakup.splice(i, 0, polozka); else state.nakup.push(polozka);
  broadcast('nakup', { nakup: state.nakup });
  return { ok: true, id };
}

function nakupSmaz(id) {
  const i = state.nakup.findIndex(x => x.id === id);
  if (i < 0) return false;
  state.nakup.splice(i, 1);
  broadcast('nakup', { nakup: state.nakup });
  return true;
}

// Záloha po nasazení — jen do prázdného seznamu. Co se mezitím přidalo nebo
// odškrtlo, je novější než záloha.
function nakupObnov(b, now = Date.now()) {
  if (!b || !Array.isArray(b.nakup)) return false;
  if (state.nakup.length) return true;
  for (const x of b.nakup.slice(0, NAKUP_CELKEM_MAX)) {
    if (!x || typeof x.id !== 'string' || !/^n_[a-z0-9]{8}$/.test(x.id) || typeof x.text !== 'string'
        || !x.text.trim() || !Number.isFinite(x.t) || state.nakup.some(y => y.id === x.id)) continue;
    const p = { id: x.id, text: x.text.trim().slice(0, NAKUP_TEXT_MAX), t: x.t };
    if (Number.isFinite(x.koupeno) && x.koupeno > 0 && x.koupeno <= now) p.koupeno = x.koupeno;
    if (Number.isFinite(x.kosik) && x.kosik > 0 && x.kosik <= now) p.kosik = x.kosik;
    const v = nakupVyberOver(x.vyber);
    if (v) p.vyber = v;
    if (Number.isInteger(x.kusu) && x.kusu >= 1 && x.kusu <= 20) p.kusu = x.kusu;
    if (p.kusu && x.kusuRucne === true) p.kusuRucne = true;
    if (typeof x.vyprodano === 'string') p.vyprodano = x.vyprodano.slice(0, 120);
    // Položky z jídelníčku nesou název bez množství (klíč pro Rohlík), množství a kategorii
    if (x.zdroj === 'jidelnicek' && typeof x.nazev === 'string' && x.nazev.trim()) {
      Object.assign(p, { zdroj: 'jidelnicek', nazev: x.nazev.trim().slice(0, 80),
        mnozstvi: typeof x.mnozstvi === 'string' ? x.mnozstvi.slice(0, 40) : '', kategorie: typeof x.kategorie === 'string' ? x.kategorie.slice(0, 60) : '' });
    }
    state.nakup.push(p);
  }
  state.nakup.sort((a, c) => a.t - c.t);
  nakupUklid(now);
  broadcast('nakup', { nakup: state.nakup });
  return true;
}

// Pravidelně kupované položky: klepnutím do pole „Co koupit…" se nabídnou k výběru.
// Upravují se v Logice automatiky (pod zámkem — je to nastavení).
const NAKUP_OBLIBENE_MAX = 30;
function nakupOblibeneVychozi() {
  return [{ text: 'Vajíčka', ikona: '🥚' }, { text: 'Banány', ikona: '🍌' }, { text: 'Šunka', ikona: '🥓' },
    { text: 'Sýr', ikona: '🧀' }, { text: 'Mléko', ikona: '🥛' }, { text: 'Toaletní papír', ikona: '🧻' },
    ...NAKUP_OBLIBENE_NOVE];
}
// Přidané později — do už uloženého seznamu se doplní jednou (záloha si pamatuje „doplneno")
const NAKUP_OBLIBENE_NOVE = [{ text: 'Jogurt', ikona: '🥣' }, { text: 'Maso', ikona: '🥩' },
  { text: 'Rýže', ikona: '🍚' }, { text: 'Tvaroh', ikona: '🫙' }];
const NAKUP_OBLIBENE_DOPLNENI = 2;
function nakupOblibeneDopln(seznam) {
  const out = [...seznam];
  for (const n of NAKUP_OBLIBENE_NOVE) {
    if (out.length >= NAKUP_OBLIBENE_MAX) break;
    if (!out.some(x => x.text.toLowerCase() === n.text.toLowerCase())) out.push({ ...n });
  }
  return out;
}
// Ověří seznam z appky / ze zálohy → pole, nebo null
function nakupOblibeneOver(vstup) {
  if (!Array.isArray(vstup) || vstup.length > NAKUP_OBLIBENE_MAX) return null;
  const out = [];
  for (const x of vstup) {
    const text = x && typeof x.text === 'string' ? x.text.trim().replace(/\s+/g, ' ') : '';
    if (!text || text.length > 40) return null;
    const ikona = x && typeof x.ikona === 'string' && x.ikona.trim() && [...x.ikona.trim()].length <= 8 ? x.ikona.trim() : '🛒';
    if (out.some(y => y.text.toLowerCase() === text.toLowerCase())) continue;
    out.push({ text, ikona });
  }
  return out;
}
if (!state.nakupOblibene) state.nakupOblibene = nakupOblibeneVychozi();
function nakupOblibeneUloz(vstup) {
  const p = nakupOblibeneOver(vstup);
  if (!p) return false;
  state.nakupOblibene = p;
  state.nakupOblibeneUpraveno = true;
  broadcast('nakupOblibene', { nakupOblibene: state.nakupOblibene });
  return true;
}
app.post('/api/nakup/oblibene', (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!nakupOblibeneUloz(req.body && req.body.polozky)) {
    return res.status(400).json({ error: `Nejvýš ${NAKUP_OBLIBENE_MAX} položek, každá s názvem do 40 znaků.` });
  }
  res.json({ ok: true, nakupOblibene: state.nakupOblibene });
});
// Záloha: jen když tady ještě nikdo nic neupravil (po startu jsou výchozí)
app.post('/api/nakup/oblibene/restore', (req, res) => {
  const p = nakupOblibeneOver(req.body && req.body.polozky);
  if (!p) return res.status(400).json({ error: 'Chybí polozky.' });
  if (!state.nakupOblibeneUpraveno) {
    const doplneno = Number(req.body.doplneno) || 0;
    state.nakupOblibene = doplneno < NAKUP_OBLIBENE_DOPLNENI ? nakupOblibeneDopln(p) : p;
    state.nakupOblibeneUpraveno = true;
    broadcast('nakupOblibene', { nakupOblibene: state.nakupOblibene });
  }
  res.json({ ok: true });
});

app.post('/api/nakup', (req, res) => {
  const r = nakupPridej(req.body);
  if (r.chyba) return res.status(400).json({ error: r.chyba });
  res.json({ ok: true, nakup: state.nakup });
});
app.post('/api/nakup/restore', (req, res) => {
  if (!nakupObnov(req.body)) return res.status(400).json({ error: 'Chybí nakup.' });
  res.json({ ok: true, polozek: state.nakup.length });
});
app.post('/api/nakup/:id/koupeno', (req, res) => {
  const k = req.body && req.body.koupeno;
  if (typeof k !== 'boolean') return res.status(400).json({ error: 'Chybí koupeno (true/false).' });
  if (!nakupKoupeno(req.params.id, k)) return res.status(404).json({ error: 'Položka už na seznamu není.' });
  res.json({ ok: true, nakup: state.nakup });
});
// Koupené mizí po 24 h samy, i když na seznam nikdo nesáhne
if (typeof scheduleEvery === 'function') {
  scheduleEvery(() => { if (nakupUklid()) broadcast('nakup', { nakup: state.nakup }); }, 5 * 60000, 7 * 60000);
}
// Rozpracovaný výběr výrobku z Rohlíku u položky seznamu (průvodce košíkem). Drží se,
// i když se okno zavře. Do paměti výrobků („známe") jde hned při výběru — stačí,
// že byl někdy vybrán, i když se nakonec do košíku nepřidal.
function nakupVyberOver(v) {
  if (v === null) return null;
  if (!v || typeof v !== 'object') return undefined;
  const id = v.productId;
  if (!(typeof id === 'number' || (typeof id === 'string' && id.length && id.length <= 40))) return undefined;
  const text = (x, n) => (typeof x === 'string' ? x.slice(0, n) : null);
  return { productId: id, nazev: text(v.nazev, 120) || '', cena: typeof v.cena === 'number' && v.cena >= 0 ? v.cena : null,
    obrazek: typeof v.obrazek === 'string' && /^https:\/\//.test(v.obrazek) && v.obrazek.length <= 500 ? v.obrazek : null,
    jednotka: text(v.jednotka, 30) };
}
function nakupVyber(id, b) {
  const x = state.nakup.find(y => y.id === id);
  if (!x) return { kod: 404, chyba: 'Položka už na seznamu není.' };
  const v = nakupVyberOver(b && b.vyber);
  if (v === undefined) return { kod: 400, chyba: 'Neplatný výrobek.' };
  if (v) {
    x.vyber = v; delete x.vyprodano;
    if (typeof rohlikZapamatuj === 'function') rohlikZapamatuj(x.nazev || x.text, v);
  } else delete x.vyber;
  const k = b && b.kusu;
  if (Number.isInteger(k) && k >= 1 && k <= 20) x.kusu = k;
  else if (k !== undefined) return { kod: 400, chyba: 'Počet kusů 1–20.' };
  // Počet změněný ručně (+/−) má přednost před výpočtem podle receptu
  if (b && b.rucne === true && x.kusu) x.kusuRucne = true;
  else if (b && b.rucne === false) delete x.kusuRucne;
  broadcast('nakup', { nakup: state.nakup });
  return { kod: 200 };
}
app.post('/api/nakup/:id/vyber', (req, res) => {
  const r = nakupVyber(req.params.id, req.body);
  if (r.chyba) return res.status(r.kod).json({ error: r.chyba });
  res.json({ ok: true, nakup: state.nakup });
});

// Smazat celý seznam (i přeškrtnuté) — tlačítko pod seznamem, s potvrzením v appce
function nakupVymaz() {
  const n = state.nakup.length;
  state.nakup = [];
  broadcast('nakup', { nakup: state.nakup });
  return n;
}
app.post('/api/nakup/vymazat', (req, res) => {
  res.json({ ok: true, smazano: nakupVymaz(), nakup: state.nakup });
});
app.post('/api/nakup/:id/smazat', (req, res) => {
  if (!nakupSmaz(req.params.id)) return res.status(404).json({ error: 'Položka už na seznamu není.' });
  res.json({ ok: true, nakup: state.nakup });
});

// ---------- Upozornění pro všechny ----------
// Text z Logiky automatiky, který appka ukáže přes celou obrazovku na všech
// zařízeních (i přes kalendář na iPadu), dokud ho někdo neodklikne. Odkliknutí
// platí pro všechny — ale jen to upozornění, které dotyčný viděl (id).
const OZNAMENI_MAX = 200;
// `jenIpad`: upozornění jen pro velkou obrazovku (hlídač popelnic) — telefony mají notifikaci
function oznameniNastav(text, now = Date.now(), { jenIpad = false } = {}) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t || t.length > OZNAMENI_MAX) return { chyba: `Upozornění musí mít 1–${OZNAMENI_MAX} znaků.` };
  state.oznameni = { id: 'o_' + now.toString(36), text: t, od: now, ...(jenIpad ? { jenIpad: true } : {}) };
  broadcast('oznameni', { oznameni: state.oznameni });
  return { ok: true };
}
function oznameniZrus(id) {
  if (!state.oznameni || state.oznameni.id !== id) return false;
  state.oznameni = null;
  broadcast('oznameni', { oznameni: null });
  return true;
}
function oznameniObnov(o, now = Date.now()) {
  if (state.oznameni || !o || typeof o !== 'object') return;
  if (typeof o.id !== 'string' || !/^o_[a-z0-9]{1,12}$/.test(o.id) || typeof o.text !== 'string'
      || !o.text.trim() || o.text.length > OZNAMENI_MAX || !Number.isFinite(o.od) || o.od > now) return;
  state.oznameni = { id: o.id, text: o.text.trim(), od: o.od, ...(o.jenIpad === true ? { jenIpad: true } : {}) };
}

app.post('/api/oznameni', (req, res) => {
  const r = oznameniNastav(req.body && req.body.text);
  if (r.chyba) return res.status(400).json({ error: r.chyba });
  // I jako notifikace — všem včetně dětí, kromě iPadu (tam svítí přes obrazovku)
  if (typeof sendPushToAll === 'function') sendPushToAll('📢 Upozornění', state.oznameni.text, { kategorie: 'oznameni' }).catch(() => {});
  res.json({ ok: true, oznameni: state.oznameni });
});
app.post('/api/oznameni/zrusit', (req, res) => {
  // Už odkliknuté někým jiným není chyba — výsledek je stejný
  oznameniZrus(req.body && req.body.id);
  res.json({ ok: true, oznameni: state.oznameni });
});

// ---------- Spotřeba po měsících ----------
// Sauna, bazén a wallbox si vedle denních čísel drží i měsíční součty, ať je za rok
// vidět, co který okruh spotřeboval. Sčítá se ze stejných vzorků jako denní kWh
// (jednou za cyklus pollu, s dt zastropovaným na 10 min).
const MONTHS_MAX = 13;
// Celkové součty i rozpad na síť a FVE. Sauna rozpad nemá — sedí uvnitř „domu"
// a vlastní místo v řetězu dělení sítě nedostala.
const MONTH_CELKEM = ['sauna', 'pool', 'wb', 'dum'];
const MONTH_SPLIT = ['pool', 'wb', 'dum'];
// Tepelné čerpadlo: měsíční součty z Comfort Cloudu (viz tcMesice), v „domu" jsou obsažené
const MONTH_TC = ['tc', 'tcTopeni', 'tcVoda'];
// Pro stránku Spotřeba: oba bojlery, odběr ze sítě a přetok (Wh ze vzorků)
const MONTH_OSTATNI = ['b1', 'b2', 'imp', 'feed', 'impVt', 'impNt', 'pracka', 'susicka'];
const MONTH_KEYS = MONTH_CELKEM.concat(MONTH_SPLIT.flatMap(k => [k + 'Grid', k + 'Pv']), MONTH_TC, MONTH_OSTATNI);

function pragueMonthString(at) {
  return pragueDateString(at).slice(0, 7);
}

function recordMonth(kus, w, dtH) {
  if (!MONTH_KEYS.includes(kus) || !(w > 0) || !(dtH > 0)) return;
  const m = pragueMonthString();
  let rec = state.months.find(r => r.m === m);
  if (!rec) { rec = { m, sauna: 0, pool: 0, wb: 0, dum: 0 }; state.months.push(rec); }
  rec[kus] = (rec[kus] || 0) + w * dtH;
  if (state.months.length > MONTHS_MAX) {
    state.months.sort((a, b) => a.m.localeCompare(b.m));
    state.months = state.months.slice(-MONTHS_MAX);
  }
}

// Celkem + rozpad naráz. Klíče rozpadu se zakládají VŽDY, když má měsíc co počítat —
// i když ze sítě zrovna nešlo nic. Jinak by dokonale solární měsíc neměl klíč `poolGrid`
// vůbec a appka by ho musela ukázat jako „neznámo" místo poctivé nuly. Měsíce z doby
// před touhle změnou klíče nemají a neznámé zůstat MAJÍ — to je ten rozdíl.
function recordMonthSplit(kus, w, gridW, dtH) {
  if (!MONTH_SPLIT.includes(kus) || !(w > 0) || !(dtH > 0)) return;
  recordMonth(kus, w, dtH);
  const rec = state.months.find(r => r.m === pragueMonthString());
  if (!rec) return;
  const zeSite = Math.min(Math.max(0, gridW), w);
  rec[kus + 'Grid'] = (rec[kus + 'Grid'] || 0) + zeSite * dtH;
  rec[kus + 'Pv'] = (rec[kus + 'Pv'] || 0) + (w - zeSite) * dtH;
}

// ---------- Stránka Spotřeba (měsíční tabulka) ----------
// Stejné sloupce jako ručně vedená tabulka: celková spotřeba, bazén, sauna, auto,
// TČ topení / voda, dohřev bojleru 1 (Shelly), bojler 2 (Infigy), zbytek domu,
// odběr ze sítě a přetok. Měsíce do října 2026 jsou z té tabulky (data/), další
// se skládají samy:
//  - ze sítě a přetok z počítadel elektroměru ve střídači (consumeenergy /
//    feedinenergy, kWh celkem), bez nich z dvouminutových vzorků;
//  - celková = výroba FVE (denní yieldtoday) + ze sítě − přetok, tak jako v appce
//    Solax; bez výroby součet měřených okruhů;
//  - zbytek domu = celková − všechno měřené.
const SPOTREBA_HISTORIE = (() => {
  try { return require('./data/spotreba-historie.json').mesice || []; } catch { return []; }
})();
const SPOTREBA_MESICU = 14;

// Ceník ČEZ „Elektřina – na 2 roky v akci“, sazba D56d (tepelné čerpadlo), ceny s DPH.
// POZE se platí podle nižšího z obou výpočtů; podle jističe je 0 Kč, takže odpadá.
// Měsíčně: stálá platba 163,35 + jistič 3×25 A 671,55 + nesíťová infrastruktura 15,57.
const CENIK = { vt: 4.32625, nt: 3.42394, mesicne: 163.35 + 671.55 + 15.57, nazev: 'ČEZ D56d, jistič 3×25 A',
  // Zálohy a začátek zúčtovacího období (vyúčtování vždy od 1. 9.) — odhad doplatku na stránce Spotřeba
  // `zaloha` platí do první změny v `zalohyZmeny` (od měsíce, Kč/měs.); novou změnu připsat na konec
  zaloha: 4500, zalohyZmeny: [{ od: '2027-01', kc: 6000 }], obdobiOd: 9,
  // Odhady do výpočtu záloh (uživatel 24. 12. 2026), než budou vlastní data: BMW i5 od 22. 12. 2026
  // 2000 km měsíčně po 20 kWh/100 km (+ 10 % ztráty nabíjení), sauna v létě napůl proti zimě,
  // jaro a podzim postupně (leden … prosinec)
  i5: { od: '2026-12-22', kmMesicne: 2000, kwhNa100: 20, ucinnost: 0.9 },
  saunaSezona: [1, 1, 0.9, 0.75, 0.6, 0.5, 0.5, 0.5, 0.65, 0.8, 1, 1] };
// Nízký tarif (HDO) — stejné časy každý den; VT jen 8–9, 12–13, 15–16 a 19–20 h
// (Mariánovice, signál EVV2, ověřeno 28. 10. – 3. 11. 2026). ČEZ Distribuce časy
// na jaře a na podzim mění — pak stačí v Render → Environment nastavit HDO_NT,
// třeba „0-8,9-12,13-15,16-19,20-24“ (hodiny, i s desetinami: „6.5-8“).
function hdoZTextu(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const useky = [];
  for (const kus of text.split(',')) {
    const m = /^\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*$/.exec(kus);
    if (!m) return null;
    const od = Number(m[1]), doo = Number(m[2]);
    if (!(od >= 0 && doo <= 24 && od < doo)) return null;
    useky.push([od, doo]);
  }
  return useky.length ? useky : null;
}
const HDO_NT = hdoZTextu(process.env.HDO_NT) || [[0, 8], [9, 12], [13, 15], [16, 19], [20, 24]];
function hdoNizky(at) {
  const { hour, minute } = pragueTime(at);
  const h = hour + minute / 60;
  return HDO_NT.some(([od, doo]) => h >= od && h < doo);
}
// Podíl VT na odběru ze sítě, když ho měsíc nemá změřený (ruční tabulka): podle času
const HDO_VT_PODIL = (24 - HDO_NT.reduce((a, [od, doo]) => a + doo - od, 0)) / 24;

function spotrebaPredMesic(m) {
  const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 2, 1));
  return d.toISOString().slice(0, 7);
}

function spotrebaStav() {
  if (!state.spotreba || typeof state.spotreba !== 'object') state.spotreba = {};
  const s = state.spotreba;
  if (!s.citace || typeof s.citace !== 'object') s.citace = {};
  if (!s.pv || typeof s.pv !== 'object') s.pv = {};
  return s;
}

function spotrebaOrizni(obj) {
  const klice = Object.keys(obj).sort();
  for (const k of klice.slice(0, Math.max(0, klice.length - SPOTREBA_MESICU))) delete obj[k];
}

// Jednou za cyklus pollu: výroba dne a stav počítadel elektroměru
function spotrebaVzorek(now = Date.now()) {
  const s = spotrebaStav();
  const sol = state.solax;
  if (!sol || !cerstve(sol.fetchedAt)) return;
  const den = pragueDateString(now);
  const m = den.slice(0, 7);
  if (typeof sol.yieldToday === 'number' && sol.yieldToday >= 0) {
    const dny = s.pv[m] || (s.pv[m] = {});
    // Maximum: po restartu Solax chvíli hlásí 0
    dny[den.slice(8)] = Math.max(dny[den.slice(8)] || 0, sol.yieldToday);
    spotrebaOrizni(s.pv);
  }
  const c = sol.citace;
  if (!c || typeof c.imp !== 'number' || typeof c.feed !== 'number') return;
  let rec = s.citace[m];
  if (rec && (c.imp < rec.od.imp || c.feed < rec.od.feed)) rec = null;   // vynulované počítadlo
  if (!rec) {
    const pred = s.citace[spotrebaPredMesic(m)];
    if (pred && pred.do && now - (pred.doTs || 0) < 6 * 3600000 && c.imp >= pred.do.imp && c.feed >= pred.do.feed) {
      // Navazuje na konec minulého měsíce — přesně
      rec = { od: { ...pred.do }, odhad: false };
    } else {
      // První čtení uprostřed měsíce: začátek se dopočítá z toho, co se v měsíci
      // už nasčítalo ze vzorků
      const mo = state.months.find(r => r.m === m) || {};
      rec = { od: { imp: c.imp - (mo.imp || 0) / 1000, feed: c.feed - (mo.feed || 0) / 1000 }, odhad: true };
    }
    s.citace[m] = rec;
    spotrebaOrizni(s.citace);
  }
  rec.do = { imp: c.imp, feed: c.feed };
  rec.doTs = now;
}

// Po startu: měsíc, který ještě nemá vlastní součty sítě a bojlerů (první nasazení),
// se doplní z denní řady a z dneška. Výroba z denní řady FVE.
function spotrebaPoStartu(now = Date.now()) {
  const s = spotrebaStav();
  const dnes = pragueDateString(now);
  const m = dnes.slice(0, 7);
  let rec = state.months.find(r => r.m === m);
  if (!rec) { rec = { m, sauna: 0, pool: 0, wb: 0, dum: 0 }; state.months.push(rec); }
  // Jen jednou za měsíc (příznak jde do zálohy) — jinak by každé nasazení přičetlo
  // denní řadu znovu
  if (s.doplneno !== m) {
    s.doplneno = m;
    const sum = { imp: 0, feed: 0, b1: 0, b2: 0 };
    for (const d of state.siteDny || []) {
      if (!d.d.startsWith(m) || d.d >= dnes) continue;
      sum.imp += d.imp || 0; sum.feed += d.feed || 0; sum.b1 += d.b1 || 0; sum.b2 += d.b2 || 0;
    }
    const wh = state.runtime && state.runtime.date === dnes ? state.runtime.wh || {} : {};
    // Větší vyhrává: co už měsíc nasčítal sám, se nesníží
    rec.imp = Math.max(rec.imp || 0, sum.imp + (wh.import || 0));
    rec.feed = Math.max(rec.feed || 0, sum.feed + (wh.feed || 0));
    rec.b1 = Math.max(rec.b1 || 0, sum.b1 + (wh.b1 || 0));
    rec.b2 = Math.max(rec.b2 || 0, sum.b2 + (wh.b2 || 0));
  }
  const dny = s.pv[m] || (s.pv[m] = {});
  for (const d of state.pvDays || []) {
    if (d.d.startsWith(m) && typeof d.actual === 'number') dny[d.d.slice(8)] = Math.max(dny[d.d.slice(8)] || 0, d.actual);
  }
}

// Jeden měsíc ze zapsaných dat (kWh, celá čísla)
function spotrebaMesic(m, dnes = pragueDateString()) {
  const s = spotrebaStav();
  const mo = state.months.find(r => r.m === m);
  if (!mo) return null;
  const kwh = v => (typeof v === 'number' && Number.isFinite(v) ? v / 1000 : 0);
  const c = s.citace[m];
  let sit, pretok, zdrojSite;
  if (c && c.do) {
    sit = c.do.imp - c.od.imp; pretok = c.do.feed - c.od.feed; zdrojSite = c.odhad ? 'citace-odhad' : 'citace';
  } else {
    sit = kwh(mo.imp); pretok = kwh(mo.feed); zdrojSite = 'vzorky';
  }
  const bazen = kwh(mo.pool), sauna = kwh(mo.sauna), auto = kwh(mo.wb);
  const tcTopeni = kwh(mo.tcTopeni), tcVoda = kwh(mo.tcVoda), b1 = kwh(mo.b1), b2 = kwh(mo.b2);
  const pvDny = Object.values(s.pv[m] || {});
  const pv = pvDny.reduce((a, b) => a + b, 0);
  let celkova, zdrojCelkem;
  if (pvDny.length && ('imp' in mo || (c && c.do))) {
    celkova = pv + sit - pretok; zdrojCelkem = 'vyroba';
  } else {
    celkova = kwh(mo.dum) + bazen + sauna + auto + b1 + b2; zdrojCelkem = 'okruhy';
  }
  const voda = tcVoda + b1 + b2;
  const r = Math.round;
  const radek = {
    m, celkova: r(celkova), bazen: r(bazen), sauna: r(sauna), auto: r(auto),
    tcTopeni: r(tcTopeni), tcVoda: r(tcVoda), b1: r(b1), b2: r(b2), voda: r(voda),
    sit: r(sit), pretok: r(pretok), vyroba: r(pv), zdroj: { site: zdrojSite, celkem: zdrojCelkem }, samo: true
  };
  if ((mo.impVt || 0) + (mo.impNt || 0) > 0) radek.vtPodil = Math.round(mo.impVt / (mo.impVt + mo.impNt) * 1000) / 1000;
  radek.zbytek = Math.max(0, radek.celkova - radek.bazen - radek.sauna - radek.auto - radek.tcTopeni - radek.voda);
  if (m === dnes.slice(0, 7)) radek.bezi = true;
  return radek;
}

// Pračka + sušička: export z appky Shelly (do 13. 12. 2026) + co od té doby napočítal
// server z počítadel. Odečítají se ze zbytku domu. Měsíc bez dat (2025) zůstane bez nich.
const PRACKY_HISTORIE = (() => {
  try { return require('./data/pracky-historie.json').mesice || {}; } catch { return {}; }
})();
function spotrebaPracky(r) {
  const h = PRACKY_HISTORIE[r.m];
  const mo = state.months.find(x => x.m === r.m) || {};
  const zmereno = (mo.pracka || 0) + (mo.susicka || 0);
  if (!h && !zmereno) return r;
  const pracka = ((h && h.pracka) || 0) + (mo.pracka || 0), susicka = ((h && h.susicka) || 0) + (mo.susicka || 0);
  const pracky = Math.round((pracka + susicka) / 1000);
  return { ...r, pracky, prackaKwh: Math.round(pracka / 100) / 10, susickaKwh: Math.round(susicka / 100) / 10,
    zbytek: Math.max(0, (r.zbytek || 0) - pracky) };
}

function spotrebaPayload(now = Date.now()) {
  const dnes = pragueDateString(now);
  const rucne = SPOTREBA_HISTORIE.map(x => ({ ...x, rucne: true }));
  const posledni = rucne.length ? rucne[rucne.length - 1].m : '';
  const samo = state.months.map(x => x.m).filter(m => m > posledni && m <= dnes.slice(0, 7)).sort()
    .map(m => spotrebaMesic(m, dnes)).filter(Boolean);
  // Průměrná venkovní teplota měsíce: přednostně z archivu Open-Meteo (stejný zdroj
  // pro všechny měsíce, dá se srovnávat), jinak z denních údajů tepelného čerpadla
  // (Comfort Cloud ji drží jen pár měsíců zpátky)
  const teploty = new Map();
  for (const d of (state.tcSpotreba && state.tcSpotreba.dny) || []) {
    if (typeof d.venku !== 'number') continue;
    const t = teploty.get(d.d.slice(0, 7)) || { s: 0, n: 0 };
    t.s += d.venku; t.n++;
    teploty.set(d.d.slice(0, 7), t);
  }
  const archiv = (state.spotreba && state.spotreba.teploty) || {};
  const mesice = rucne.concat(samo).map(spotrebaPracky).map(r => {
    const a = archiv[r.m];
    if (a && a.n) return { ...r, venku: Math.round(a.s / a.n * 10) / 10 };
    const t = teploty.get(r.m);
    return t && t.n ? { ...r, venku: Math.round(t.s / t.n * 10) / 10 } : r;
  });
  return { mesice, rucneDo: posledni || null, cenik: { ...CENIK, vtPodilCas: Math.round(HDO_VT_PODIL * 1000) / 1000 } };
}

// ---------- Týdenní report (neděle večer) ----------
// V neděli ve 20:00 jedna notifikace za týden pondělí–neděle: celková spotřeba
// (dům + bazén + auto) a srovnání s minulým týdnem, ze sítě, výroba FVE, kolik
// ušetřila (vlastní spotřeba z FVE × průměrná cena podle ceníku), auto, TČ a sauna.
// Neděle je do 20:00 — proti celému minulému týdnu to dělá ~2 %, na přehled stačí.
// Denní řady drží 14 dní, takže minulý týden je vždycky celý; sauna jen 7 (bez srovnání).
const TYDEN_REPORT_DEN = 0;           // neděle
const TYDEN_REPORT_HODINA = 20;
const TYDEN_REPORT_TIK_MS = 5 * 60000;

function tydenDny(nedele) {
  const [r, m, d] = nedele.split('-').map(Number);
  return Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(r, m - 1, d - 6 + i)).toISOString().slice(0, 10));
}

function tydenSouhrn(dny) {
  const v = new Set(dny);
  const sum = (pole, f) => (state[pole] || []).filter(x => v.has(x.d)).reduce((a, x) => a + (f(x) || 0), 0);
  const okruh = pole => ({ grid: sum(pole, x => x.grid), pv: sum(pole, x => x.pv) });
  const dum = okruh('usageDays'), bazen = okruh('poolDays'), auto = okruh('wbDays');
  const tc = ((state.tcSpotreba && state.tcSpotreba.dny) || []).filter(x => v.has(x.d));
  const pokryto = ['usageDays', 'poolDays', 'wbDays'].some(p => (state[p] || []).some(x => v.has(x.d)));
  return {
    pokryto,
    celkem: (dum.grid + dum.pv + bazen.grid + bazen.pv + auto.grid + auto.pv) / 1000,
    sit: (dum.grid + bazen.grid + auto.grid) / 1000,
    zFve: (dum.pv + bazen.pv + auto.pv) / 1000,
    auto: (auto.grid + auto.pv) / 1000,
    vyroba: sum('pvDays', x => x.actual),
    sauna: sum('saunaDays', x => x.wh) / 1000,
    tcTopeni: tc.reduce((a, x) => a + (x.topeni || 0), 0),
    tcVoda: tc.reduce((a, x) => a + (x.voda || 0), 0),
    tcDnu: tc.length
  };
}

function tydenText(nedele) {
  const dny = tydenDny(nedele);
  const minule = tydenDny(new Date(Date.UTC(+nedele.slice(0, 4), +nedele.slice(5, 7) - 1, +nedele.slice(8, 10) - 7)).toISOString().slice(0, 10));
  const t = tydenSouhrn(dny), m = tydenSouhrn(minule);
  if (!t.pokryto) return null;
  const kwh = v => Math.round(v).toLocaleString('cs-CZ').replace(/\s/g, ' ') + ' kWh';
  const datum = d => Number(d.slice(8, 10)) + '. ' + Number(d.slice(5, 7)) + '.';
  const podil = CENIK.vt * HDO_VT_PODIL + CENIK.nt * (1 - HDO_VT_PODIL);
  const zmena = m.pokryto && m.celkem > 0 ? Math.round((t.celkem - m.celkem) / m.celkem * 100) : null;
  const casti = [
    `Spotřeba ${kwh(t.celkem)}` + (zmena === null ? '' : ` (${zmena > 0 ? '+' : zmena < 0 ? '−' : '±'}${Math.abs(zmena)} % proti minulému týdnu)`),
    `ze sítě ${kwh(t.sit)}, z FVE ${kwh(t.zFve)}`,
    `výroba FVE ${kwh(t.vyroba)}, ušetřeno ~${Math.round(t.zFve * podil / 10) * 10} Kč`
  ];
  const dalsi = [];
  if (t.auto >= 1) dalsi.push(`auto ${kwh(t.auto)}`);
  if (t.tcDnu) dalsi.push(`TČ ${kwh(t.tcTopeni + t.tcVoda)} (topení ${kwh(t.tcTopeni)}, voda ${kwh(t.tcVoda)})`);
  if (t.sauna >= 1) dalsi.push(`sauna ${kwh(t.sauna)}`);
  if (dalsi.length) casti.push(dalsi.join(', '));
  return { titul: `📊 Týden ${datum(dny[0])} – ${datum(dny[6])}`, text: casti.join(' · ') + '.', casti };
}

// Pro appku: poslední hotový týden (od neděle 20:00) a ten před ním. Počítá se znovu
// z denních řad, takže se nic navíc neukládá; starší týdny řady nedrží.
function tydenPrehled(now = Date.now()) {
  const dnes = pragueDateString(now);
  const den = new Date(dnes + 'T12:00:00Z').getUTCDay();
  const zpet = (den - TYDEN_REPORT_DEN + 7) % 7 || (pragueTime(now).hour < TYDEN_REPORT_HODINA ? 7 : 0);
  const nedele = d => new Date(Date.parse(dnes + 'T12:00:00Z') - d * 86400000).toISOString().slice(0, 10);
  return [nedele(zpet), nedele(zpet + 7)].map(n => ({ nedele: n, ...(tydenText(n) || {}) })).filter(t => t.titul);
}
app.get('/api/tyden', (req, res) => { res.json({ tydny: tydenPrehled() }); });

async function tydenReportTik(now = Date.now()) {
  const dnes = pragueDateString(now);
  const den = new Date(dnes + 'T12:00:00Z').getUTCDay();
  if (den !== TYDEN_REPORT_DEN || pragueTime(now).hour < TYDEN_REPORT_HODINA) return false;
  if (state.tydenReport === dnes) return false;
  const r = tydenText(dnes);
  state.tydenReport = dnes;          // i bez dat — ať se to každých 5 min nezkouší znovu
  if (!r) return false;
  addLog(`${r.titul}: ${r.text}`);     // ať se dá přečíst i v appce (Log)
  await sendPushToAll(r.titul, r.text);
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  return true;
}

// ---------- Měsíční shrnutí ----------
// Prvního v měsíci (od 9 h) jedna notifikace za minulý měsíc; karta na stránce Spotřeba
// ukazuje kterýkoli měsíc. Peníze: odběr × ceník + stálé platby (stejně jako appka).
const MESIC_REPORT_HODINA = 9;
const predMesic = m => { const [r, mm] = m.split('-').map(Number); return new Date(Date.UTC(r, mm - 2, 1)).toISOString().slice(0, 7); };
function mesicShrnuti(m, now = Date.now()) {
  const mesice = spotrebaPayload(now).mesice, r = mesice.find(x => x.m === m);
  if (!r) return null;
  const loni = mesice.find(x => x.m === (Number(m.slice(0, 4)) - 1) + m.slice(4));
  const podil = typeof r.vtPodil === 'number' ? r.vtPodil : HDO_VT_PODIL;
  const dnu = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
  const stale = CENIK.mesicne * (r.bezi ? Number(pragueDateString(now).slice(8, 10)) / dnu : 1);
  const naklady = Math.round(r.sit * (podil * CENIK.vt + (1 - podil) * CENIK.nt) + stale);
  const zaloha = CENIK.zalohyZmeny.reduce((a, z) => (m >= z.od ? z.kc : a), CENIK.zaloha);
  const o = { m, bezi: !!r.bezi, naklady, zaloha, celkova: r.celkova, sit: r.sit, zeSlunce: Math.max(0, r.celkova - r.sit),
    zmena: loni && loni.celkova > 0 && !r.bezi ? Math.round((r.celkova / loni.celkova - 1) * 100) : null,
    topeniVoda: (r.tcTopeni || 0) + (r.voda || 0), auto: r.auto || 0, sauna: r.sauna || 0, bazen: r.bazen || 0, pracky: r.pracky || 0 };
  // i5 = nabíjení z wallboxu zapsaná u i5, zbytek aut je VW
  const i5 = (state.wbNabijeni || []).filter(n => nabijeniVen(n).auto === 'i5' && pragueMonthString(n.od) === m).reduce((a, n) => a + ((n.pv || 0) + (n.nt || 0) + (n.vt || 0)) / 1000, 0);
  o.i5 = Math.min(o.auto, Math.round(i5)); o.vw = o.auto - o.i5;
  const hod = ((state.topeni && state.topeni.zaznamy) || []).filter(x => pragueMonthString(x.t) === m);
  const km = hod.map(x => x.i5Km).filter(v => typeof v === 'number' && v > 0);
  o.i5Km = km.length ? Math.round(Math.max(...km) - Math.min(...km)) : null;
  o.saunCelkem = saunaSkupiny((state.saunaNahrev && state.saunaNahrev.zaznamy) || [])
    .filter(s => s.length && pragueMonthString(s[0].start) === m && s.some(z => z.maxC >= 50)).length;
  // Nejdražší den z hodinového odběru ze sítě (bez stálých plateb); jen dny s většinou hodin
  const dny = {};
  for (const x of hod) {
    if (typeof x.importW !== 'number') continue;
    const d = dny[pragueDateString(x.t)] || (dny[pragueDateString(x.t)] = { kc: 0, n: 0 });
    d.kc += x.importW / 1000 * (hdoNizky(x.t) ? CENIK.nt : CENIK.vt); d.n++;
  }
  const nej = Object.entries(dny).filter(([, d]) => d.n >= 18).sort((a, b) => b[1].kc - a[1].kc)[0];
  o.nejDen = nej ? { d: nej[0], kc: Math.round(nej[1].kc) } : null;
  return o;
}
app.get('/api/spotreba/mesic', (req, res) => {
  const m = String((req.query && req.query.m) || '');
  const o = /^\d{4}-\d{2}$/.test(m) ? mesicShrnuti(m) : null;
  if (!o) return res.status(404).json({ error: 'Pro tenhle měsíc nejsou data.' });
  res.json(o);
});
app.get('/api/spotreba/dum', (req, res) => {
  const o = dumSouhrn();
  if (!o) return res.status(404).json({ error: 'Zatím málo dat.' });
  res.json(o);
});
const MESICE_CZ = ['Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen', 'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec'];
async function mesicReportTik(now = Date.now()) {
  const dnes = pragueDateString(now), m = predMesic(dnes.slice(0, 7));
  if (dnes.slice(8) !== '01' || pragueTime(now).hour < MESIC_REPORT_HODINA || state.mesicReport === m) return false;
  state.mesicReport = m;
  const o = mesicShrnuti(m, now);
  if (!o) return false;
  const c = v => Math.round(v).toLocaleString('cs-CZ').replace(/\s/g, ' ');
  const text = `Náklady ${c(o.naklady)} Kč (záloha ${c(o.zaloha)} Kč), spotřeba ${c(o.celkova)} kWh`
    + (o.zmena === null ? '' : ` (${o.zmena > 0 ? '+' : o.zmena < 0 ? '−' : '±'}${Math.abs(o.zmena)} % proti loňsku)`)
    + `, ze sítě ${c(o.sit)} kWh, ze slunce ${c(o.zeSlunce)} kWh.`;
  await sendPushToAll(`📊 ${MESICE_CZ[+m.slice(5) - 1]} ${m.slice(0, 4)}`, text);
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  return true;
}

// ---------- Neobvyklá noční spotřeba ----------
// Dům mezi 1. a 5. hodinou proti nocím za posledních 60 dní při stejné venkovní teplotě
// (přímka W podle °C). Tři hodiny po sobě o 800 W víc → push, nejvýš jednou za noc.
// Na datech 5. 10. – 22. 12. 2026 by to přišlo jednou (19. 11.).
const NOC_NAVIC_W = 800, NOC_HODIN = 3, NOC_DNU = 60, NOC_MIN_VZORKU = 60;
const nocW = r => r.dumW - (r.saunaW || 0) - (r.prackyW || 0);   // dumW už bojlery obsahuje
function nocniSpotreba(now = Date.now()) {
  const noc = ((state.topeni && state.topeni.zaznamy) || []).filter(r => {
    const h = pragueTime(r.t).hour;
    return h >= 1 && h < 5 && typeof r.dumW === 'number' && typeof r.venkuC === 'number' && r.t > now - NOC_DNU * 86400000;
  });
  const ted = noc.filter(r => r.t > now - 12 * 3600000).slice(-NOC_HODIN), drive = noc.filter(r => r.t <= now - 12 * 3600000);
  if (ted.length < NOC_HODIN || drive.length < NOC_MIN_VZORKU) return null;
  if (now - ted[ted.length - 1].t > 2.5 * 3600000 || ted[ted.length - 1].t - ted[0].t !== (NOC_HODIN - 1) * 3600000) return null;
  const pr = f => drive.reduce((a, r) => a + f(r), 0) / drive.length;
  const mx = pr(r => r.venkuC), my = pr(nocW), sxx = pr(r => (r.venkuC - mx) ** 2);
  const k = sxx > 0.5 ? pr(r => (r.venkuC - mx) * (nocW(r) - my)) / sxx : 0;
  const cekano = r => Math.max(0, my + k * (r.venkuC - mx));
  if (!ted.every(r => nocW(r) - cekano(r) > NOC_NAVIC_W)) return null;
  const p = f => ted.reduce((a, r) => a + f(r), 0) / ted.length;
  return { bere: p(nocW), bezne: p(cekano), venkuC: p(r => r.venkuC) };
}
function nocniTik(now = Date.now()) {
  const dnes = pragueDateString(now);
  if (state.nocHlaseno === dnes) return false;
  const o = nocniSpotreba(now);
  if (!o) return false;
  state.nocHlaseno = dnes;
  const kw = w => (w / 1000).toFixed(1).replace('.', ',') + ' kW';
  sendPushToAll('⚡ Dům bere v noci víc než obvykle', `Poslední ${NOC_HODIN} hodiny ${kw(o.bere)}, při ${Math.round(o.venkuC)} °C bývá ${kw(o.bezne)}.`).catch(() => {});
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  return true;
}

// Odkud se běžící měsíc skládá — počítadla elektroměru nejsou tajná
app.get('/api/spotreba/diagnostika', (req, res) => {
  const s = spotrebaStav();
  const sol = state.solax || {};
  const m = pragueMonthString();
  res.json({ citaceZeStridace: sol.citace || null, mesic: m, citace: s.citace[m] || null,
    dnuVyroby: Object.keys(s.pv[m] || {}).length, radek: spotrebaMesic(m) });
});

// Venkovní teplota po dnech z archivu Open-Meteo (zdarma, bez klíče) → součty po měsících.
// Archiv má zpoždění pár dní; běžící měsíc se doplňuje postupně.
const SPOTREBA_TEPLOTY_OD = '2025-01-01';
function spotrebaTeplotyRozeber(j) {
  const dny = (j && j.daily && Array.isArray(j.daily.time)) ? j.daily.time : [];
  const hodnoty = (j && j.daily && Array.isArray(j.daily.temperature_2m_mean)) ? j.daily.temperature_2m_mean : [];
  const out = {};
  dny.forEach((d, i) => {
    const v = hodnoty[i];
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d) || typeof v !== 'number' || !Number.isFinite(v)) return;
    const m = d.slice(0, 7);
    const t = out[m] || (out[m] = { s: 0, n: 0 });
    t.s = Math.round((t.s + v) * 10) / 10; t.n++;
  });
  return out;
}
async function spotrebaTeplotyNacti(now = Date.now()) {
  const vcera = pragueDateString(now - 86400000);
  const url = 'https://archive-api.open-meteo.com/v1/archive?latitude=' + WEATHER_LAT + '&longitude=' + WEATHER_LON
    + '&start_date=' + SPOTREBA_TEPLOTY_OD + '&end_date=' + vcera + '&daily=temperature_2m_mean&timezone=Europe%2FPrague';
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('Open-Meteo HTTP ' + res.status);
  const nove = spotrebaTeplotyRozeber(await res.json());
  if (!Object.keys(nove).length) return false;
  spotrebaStav().teploty = nove;
  broadcast('spotreba', { spotreba: spotrebaPayload() });
  return true;
}

// Obnova počítadel a denní výroby po nasazení
app.post('/api/spotreba/restore', (req, res) => {
  const b = req.body || {};
  const s = spotrebaStav();
  const cislo = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  let zmena = false;
  for (const [m, rec] of Object.entries(b.citace && typeof b.citace === 'object' ? b.citace : {})) {
    if (!/^\d{4}-\d{2}$/.test(m) || s.citace[m] || !rec || !rec.od || !cislo(rec.od.imp) || !cislo(rec.od.feed)) continue;
    const ok = rec.do && cislo(rec.do.imp) && cislo(rec.do.feed);
    s.citace[m] = { od: { imp: rec.od.imp, feed: rec.od.feed }, odhad: !!rec.odhad,
      ...(ok ? { do: { imp: rec.do.imp, feed: rec.do.feed }, doTs: cislo(rec.doTs) ? rec.doTs : 0 } : {}) };
    zmena = true;
  }
  for (const [m, dny] of Object.entries(b.pv && typeof b.pv === 'object' ? b.pv : {})) {
    if (!/^\d{4}-\d{2}$/.test(m) || !dny || typeof dny !== 'object') continue;
    const cil = s.pv[m] || (s.pv[m] = {});
    for (const [d, v] of Object.entries(dny)) {
      if (!/^\d{2}$/.test(d) || !cislo(v) || v > 500) continue;
      if (!(cil[d] >= v)) { cil[d] = v; zmena = true; }
    }
  }
  if (b.teploty && typeof b.teploty === 'object' && !Object.keys(s.teploty || {}).length) {
    const t = {};
    for (const [m, v] of Object.entries(b.teploty)) {
      if (/^\d{4}-\d{2}$/.test(m) && v && typeof v.s === 'number' && Number.isFinite(v.s) && Number.isInteger(v.n) && v.n > 0 && v.n <= 31) t[m] = { s: v.s, n: v.n };
    }
    if (Object.keys(t).length) { s.teploty = t; zmena = true; }
  }
  if (typeof b.doplneno === 'string' && /^\d{4}-\d{2}$/.test(b.doplneno) && !(s.doplneno >= b.doplneno)) s.doplneno = b.doplneno;
  spotrebaOrizni(s.citace);
  spotrebaOrizni(s.pv);
  if (zmena) broadcast('spotreba', { spotreba: spotrebaPayload() });
  res.json({ ok: true });
});

function emptyWh() { return { feed: 0, import: 0, wb: 0, b1: 0, b2: 0 }; }

// Uzavřený den se odloží do denní řady. Volá se jen při přetočení přes půlnoc,
// takže se přepisuje nanejvýš jednou za den — ale `find` tam je schválně,
// aby opakované volání (restart těsně po půlnoci) nezaložilo den dvakrát.
function zapisSiteDen(d, wh) {
  if (!d || !wh) return;
  const zaznam = { d, feed: wh.feed || 0, imp: wh.import || 0, b1: wh.b1 || 0, b2: wh.b2 || 0 };
  const i = state.siteDny.findIndex(r => r.d === d);
  if (i >= 0) state.siteDny[i] = zaznam;
  else state.siteDny.push(zaznam);
  state.siteDny.sort((a, b) => a.d.localeCompare(b.d));
  state.siteDny = state.siteDny.slice(-SITE_DNY_MAX);
}
function runtimePayload() {
  return { date: state.runtime.date, ms: state.runtime.ms, wh: state.runtime.wh, yesterday: state.runtime.yesterday };
}

// Dnešní doba běhu + denní energie; o pražské půlnoci se dnešek uloží jako včerejšek a vynuluje
function updateRuntimes() {
  const today = pragueDateString();
  const now = Date.now();
  const dt = Math.min(now - state.runtime.lastTs, 10 * 60 * 1000);
  if (state.runtime.date !== today) {
    if (state.runtime.date) {
      state.runtime.yesterday = { ms: state.runtime.ms, wh: state.runtime.wh };
      zapisSiteDen(state.runtime.date, state.runtime.wh);
      if (typeof zapisBazenDen === 'function') zapisBazenDen(state.runtime.date, state.runtime.ms);
    }
    // Po půlnoci začíná den od nuly doopravdy — na dopočet z telefonu se nečeká
    if (state.runtime.date) runtimeCatchupDone = true;
    state.runtime.date = today;
    state.runtime.ms = { shelly: 0, pool: 0, solinator: 0 };
    state.runtime.wh = emptyWh();
  }
  for (const k of Object.keys(state.runtime.ms)) {
    // Bez čerstvé pravdy z cloudu rozhoduje časovač v relé — viz releBezi. Zamrzlý
    // stav by dobu běhu i pruh na časové ose natahoval donekonečna.
    if (releBezi(k)) {
      state.runtime.ms[k] += dt;
      // Časová osa: prodloužíme běžící segment, nebo začneme nový
      const segs = state.timeline[k];
      const last = segs[segs.length - 1];
      if (last && now - last.to <= TIMELINE_GAP_MS) {
        last.to = now;
      } else {
        segs.push({ from: now, to: now });
      }
    }
  }
  // Sauna: pruh podle odběru nad prahem — relé nemá, do doby běhu se nepočítá
  if (saunaEnabled && saunaTopi()) {
    if (!state.timeline.sauna) state.timeline.sauna = [];
    const segs = state.timeline.sauna;
    const last = segs[segs.length - 1];
    if (last && now - last.to <= TIMELINE_GAP_MS) last.to = now;
    else segs.push({ from: now, to: now });
  }
  // Oběhové čerpadlo a Mikyho televize: jen pruh „kdy běželo" do karty na Ovládání.
  // Do doby běhu (runtime.ms) schválně nepatří — ta je o spotřebičích, které řídí automatika.
  for (const k of ['obeh', 'tvMiky', 'tvElenka']) {
    if (!DEVICES[k] || !releBezi(k)) continue;
    // Televize: relé může být zapnuté a televize vypnutá — „běží" až nad TV_BEZI_W
    if (k.startsWith('tv') && !(releZname(k) && state.devices[k].powerW > TV_BEZI_W)) continue;
    if (!state.timeline[k]) state.timeline[k] = [];
    const segs = state.timeline[k];
    const last = segs[segs.length - 1];
    if (last && now - last.to <= TIMELINE_GAP_MS) last.to = now;
    else segs.push({ from: now, to: now });
  }
  // Wallbox: aktivní kdykoli výkon > 0 (nepočítá se do doby běhu relé)
  const wbW = wallboxWatts() ?? 0;
  if (wbW > 0) {
    const segs = state.timeline.wallbox;
    const last = segs[segs.length - 1];
    if (last && now - last.to <= TIMELINE_GAP_MS) {
      last.to = now;
    } else {
      segs.push({ from: now, to: now });
    }
  }
  // Denní energie (Wh): přetok/odběr ze sítě, wallbox, oba bojlery. Každý sčítanec si
  // hlídá stáří SVÉHO zdroje — z mrtvého zdroje se nepřičítá nic. Jinak by appka zrovna
  // ve chvíli výpadku (kdy o něm křičí v logu) tiše dopočítávala kilowatthodiny z hodinu
  // staré hodnoty.
  const dtH = dt / 3600000;
  const wh = state.runtime.wh;
  const solaxOk = !!(state.solax && cerstve(state.solax.fetchedAt));
  const feedKw = solaxOk && typeof state.solax.feedinKw === 'number' ? state.solax.feedinKw : null;
  if (feedKw !== null) {
    if (feedKw >= 0) wh.feed += feedKw * 1000 * dtH; else wh.import += -feedKw * 1000 * dtH;
  }
  // Auta celkem = wallbox + zásuvka s nabíječkou VW (ta je ve spotřebě domu ze střídače)
  const zasW = typeof vwZasuvkaW === 'function' ? (vwZasuvkaW() ?? 0) : 0;
  const autoW = Math.max(0, wbW) + zasW;
  wh.wb += autoW * dtH;
  // Pruh „VW" v grafu Wallboxu: kdy VW stojí doma (kamera Parkování) — tehdy má nejspíš
  // zastrčený kabel. Když nabíječka bere, doma je určitě, i kdyby kamera nešla.
  if (typeof vwZasOnZapis === 'function') { vwZasOnZapis(now); bmwDomaZapis(now, wbW); }
  if (zasW > 0 || vwStojiDoma(now)) {
    pruhZapis('vwZas', now);
  }
  // Rozdělení „ze sítě / z FVE" potřebuje OBA zdroje najednou. Když o odběru ze sítě
  // nevíme, vzorek se přeskočí — tvrdit, že to bylo z FVE, by byla lež. Denní součet
  // v přehledu pak může být o ten kus nižší než wh.wb; to je poctivější než smyšlené číslo.
  const importW = feedKw !== null && feedKw < 0 ? -feedKw * 1000 : 0;
  // Dělení odběru ze sítě mezi auto, bazén a zbytek domu. Bazén se počítá jen
  // z čerstvého měření — ze zmrzlé hodnoty by se vyráběly kilowatthodiny.
  const loadKw = solaxOk && typeof state.solax.loadKw === 'number' ? state.solax.loadKw : null;
  const poolW = (typeof state.poolPowerW === 'number' && cerstve(state.poolPowerAt))
    ? Math.max(0, state.poolPowerW) : 0;
  let podil = null;
  if (feedKw !== null && loadKw !== null) {
    podil = recordGridSplit({ wbW: autoW, nabW: Math.max(0, wbW), poolW, loadW: Math.max(0, loadKw * 1000 - zasW), importW, dtH });
  } else if (feedKw !== null) {
    // Bez spotřeby ze střídače se aspoň auto zaúčtuje, jako to bylo dřív
    recordWbDay(autoW, importW, dtH, Math.max(0, wbW));
  }
  // Čas dopočítat umíme (relé má napájení), příkon ne — kilowatthodiny se proto
  // přičítají JEN ze živého měření. Bez `online` tady zmrzlý příkon z odpojeného
  // relé přičítal watthodiny i po hodinách ticha.
  const boiler = releZname('shelly') ? state.devices.shelly : null;
  const b1W = (boiler && typeof boiler.powerW === 'number') ? boiler.powerW : 0;
  wh.b1 += Math.max(0, b1W) * dtH;
  const inf = state.infigy || {};
  const b2Kw = (typeof inf.hwPower === 'number' && cerstve(inf.fetchedAt)) ? inf.hwPower : 0;
  wh.b2 += Math.max(0, b2Kw) * 1000 * dtH;

  const saunaW = (typeof state.sauna.powerW === 'number' && cerstve(state.sauna.fetchedAt))
    ? state.sauna.powerW : null;
  if (saunaW !== null) recordSaunaDay(saunaW, dtH);
  // Posledních 24 h: totéž po hodinách
  hodinyPricti({
    feed: feedKw !== null && feedKw > 0 ? feedKw * 1000 : 0,
    imp: importW,
    wb: autoW,
    wbGrid: podil ? podil.auto : (feedKw !== null ? Math.min(autoW, importW) : 0),
    pool: podil ? poolW : 0,
    poolGrid: podil ? podil.bazen : 0,
    dum: podil ? podil.dumW : 0,
    dumGrid: podil ? podil.dum : 0,
    b1: Math.max(0, b1W),
    b2: Math.max(0, b2Kw) * 1000,
    sauna: saunaW !== null ? Math.max(0, saunaW) : 0
  }, dtH, now);
  if (typeof broadcast === 'function') broadcast('hodiny24', { hodiny24: state.hodiny24 });
  // Topení: spotřeba domu jen ze čerstvých dat střídače, jinak hodina zůstane bez ní
  const relW = (...klice) => {
    const v = klice.filter(k => DEVICES[k] && releZname(k) && typeof state.devices[k].powerW === 'number').map(k => Math.max(0, state.devices[k].powerW));
    return v.length ? v.reduce((a, b) => a + b, 0) : null;
  };
  const okruhy = { bojleryW: (boiler ? Math.max(0, b1W) : 0) + Math.max(0, b2Kw) * 1000, saunaW, prackyW: prackyW(),
    obehW: relW('obeh'), tvW: relW('tvMiky', 'tvElenka'), svetlaW: relW('lightDole', 'lightNahore', 'lightBazen', 'lightNocni', 'lightKoupelna') };
  if (typeof dum5Vzorek === 'function') dum5Vzorek(podil ? dumBezZnamych({ dumW: podil.dumW, ...okruhy }) : null, now);
  topeniVzorek({
    dumW: podil ? podil.dumW : null,
    ...okruhy,
    // Do Dat k analýze: okruhy zvlášť, wallbox, bazén a síť (jen čerstvá měření)
    b1W: boiler ? Math.max(0, b1W) : null,
    b2W: cerstve(inf.fetchedAt) && typeof inf.hwPower === 'number' ? Math.max(0, inf.hwPower) * 1000 : null,
    wallboxW: Math.max(0, wbW),
    vwZasuvkaW: typeof vwZasuvkaW === 'function' ? vwZasuvkaW() : null,
    bazenW: (typeof state.poolPowerW === 'number' && cerstve(state.poolPowerAt)) ? poolW : null,
    importW: feedKw !== null ? importW : null,
    pretokW: feedKw !== null ? Math.max(0, feedKw) * 1000 : null
  }, now);

  // Měsíční součty — každý okruh jen z čerstvého měření. Rozpad na síť a FVE se bere
  // z téhož řetězu jako denní karty, aby se ta dvě místa nikdy nerozešla.
  if (saunaW !== null) recordMonth('sauna', saunaW, dtH);
  if (feedKw !== null) recordMonth(feedKw >= 0 ? 'feed' : 'imp', Math.abs(feedKw) * 1000, dtH);
  // Odběr ze sítě podle tarifu (HDO) — kvůli ceně na stránce Spotřeba
  if (feedKw !== null && feedKw < 0) recordMonth(hdoNizky(now) ? 'impNt' : 'impVt', -feedKw * 1000, dtH);
  if (boiler) recordMonth('b1', Math.max(0, b1W), dtH);
  recordMonth('b2', Math.max(0, b2Kw) * 1000, dtH);
  if (podil) {
    recordMonthSplit('pool', poolW, podil.bazen, dtH);
    recordMonthSplit('wb', autoW, podil.auto, dtH);
    recordMonthSplit('dum', podil.dumW, podil.dum, dtH);
  } else {
    // Bez dat ze střídače se rozpad spočítat nedá; celkové součty ale nesmí vypadnout
    if (poolW > 0) recordMonth('pool', poolW, dtH);
    recordMonth('wb', autoW, dtH);
  }

  state.runtime.lastTs = now;
  recordPvDay();
  spotrebaVzorek(now);
  backfillWallboxTimeline();
  pruneTimeline();
  broadcast('runtime', { runtime: runtimePayload() });
  broadcast('timeline', { timeline: state.timeline });
  broadcast('pvDays', { pvDays: state.pvDays });
  broadcast('wbDays', { wbDays: state.wbDays.slice(-DEN_MAX) });
  broadcast('wbNabijeni', nabijeniPayload());
  broadcast('poolDays', { poolDays: state.poolDays });
  broadcast('usageDays', { usageDays: state.usageDays });
  if (saunaEnabled) broadcast('saunaDays', { saunaDays: state.saunaDays });
  broadcast('months', { months: state.months });
  broadcast('spotreba', { spotreba: spotrebaPayload() });
}

// ---------- REST endpointy (stav se servíruje z centrálního stavu) ----------

function registerStatusEndpoint(key) {
  const dev = DEVICES[key];
  app.get(dev.apiPath, async (req, res) => {
    if (state.devices[key]) {
      return res.json(state.devices[key]);
    }
    try {
      const result = await fetchShellyStatus(dev.serverUri, dev.deviceId);
      res.json({ ...result, fetchedAt: new Date().toISOString() });
    } catch (err) {
      const status = err.status || 502;
      const message = err.name === 'TimeoutError' ? 'Shelly API neodpovědělo včas.' : err.message;
      res.status(status).json({ error: message });
    }
  });
}

async function setShellyState(serverUri, deviceId, turn) {
  if (!SHELLY_AUTH_KEY || !serverUri || !deviceId) {
    throw Object.assign(new Error('Server není nakonfigurován pro toto zařízení.'), { status: 500 });
  }

  // Od 18. 12. 2026 Shelly cloud na starý povel /device/relay/control odpovídá 401
  // (po jejich bezpečnostním incidentu), nové API v2 se stejným klíčem funguje.
  // Napřed v2 (JSON, auth_key v query), starý povel jen jako záloha.
  const urlV2 = `https://${shellyHost(serverUri)}/v2/devices/api/set/switch?auth_key=${encodeURIComponent(SHELLY_AUTH_KEY)}`;
  const bodyV2 = JSON.stringify({ id: deviceId, channel: 0, on: turn === 'on' });
  const url = `https://${shellyHost(serverUri)}/device/relay/control`;
  const body = new URLSearchParams({
    id: deviceId,
    auth_key: SHELLY_AUTH_KEY,
    channel: '0',
    turn
  });
  const zkusV2 = async () => {
    try {
      const r = await shellyQueued(() => fetch(urlV2, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: bodyV2, signal: AbortSignal.timeout(10000)
      }));
      const text = await r.text().catch(() => '');
      v2Posledni = { http: r.status, odpoved: text };
      if (!r.ok) return false;
      // Tělo bývá prázdné; když je JSON s chybou, je to neúspěch
      if (!text) return true;
      try { const j = JSON.parse(text); return !(j && (j.isok === false || j.error)); } catch { return true; }
    } catch (e) { v2Posledni = { http: null, odpoved: e.message }; return false; }
  };
  let v2Posledni = null;
  const zapisProblem = (posl) => problem('shelly-povel', { zdroj: 'Shelly cloud', zprava: `Přepnutí (${turn}) zařízení ${deviceId} selhalo: ${lastErr ? lastErr.message : ''}`,
    api: `POST ${shellyHost(serverUri)}/v2/devices/api/set/switch {id:${deviceId},channel:0,on:${turn === 'on'}} → v2 HTTP ${v2Posledni ? v2Posledni.http : '?'}; záloha POST /device/relay/control → HTTP ${posl || '?'}`,
    http: v2Posledni && v2Posledni.http, odpoved: v2Posledni && v2Posledni.odpoved });

  // Shelly Cloud občas příkaz přechodně odmítne (401 při throttlu, 429, 5xx).
  // Manuální i asistentův příkaz jdou stejnou cestou — pár pokusů s odstupem
  // to spolehlivě dotáhne, místo aby to asistent rovnou vzdal.
  const TRANSIENT = [401, 408, 429, 500, 502, 503, 504];
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await delay(1200 * attempt);
    if (await zkusV2()) {
      problemOk('shelly-povel');
      shellyZapomen(deviceId);
      return;
    }
    let response;
    try {
      response = await shellyQueued(() => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(10000)
      }));
    } catch (err) {
      lastErr = Object.assign(new Error(err.name === 'TimeoutError' ? 'Shelly API neodpovědělo včas.' : err.message), { status: 502 });
      continue; // síťová chyba/timeout — zkusit znovu
    }

    if (response.ok) {
      const data = await response.json();
      if (data.isok) {
        problemOk('shelly-povel');
        // Po úspěšném přepnutí zneplatníme cache, ať se hned ukáže nový stav
        shellyZapomen(deviceId);
        return;
      }
      lastErr = Object.assign(new Error('Shelly API odmítlo příkaz.'), { status: 502 });
      continue; // isok=false bývá taky přechodné — zkusit znovu
    }

    lastErr = Object.assign(new Error(`Shelly API HTTP ${response.status}`), { status: 502, http: response.status });
    if (!TRANSIENT.includes(response.status)) break; // trvalá chyba — nemá smysl opakovat
  }
  zapisProblem(lastErr && lastErr.http);
  throw lastErr;
}

function registerSetEndpoint(key) {
  const dev = DEVICES[key];
  app.post(dev.apiPath + '/set', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const { turn } = req.body || {};
    if (turn !== 'on' && turn !== 'off') {
      return res.status(400).json({ error: 'Parametr turn musí být "on" nebo "off".' });
    }
    try {
      await setShellyState(dev.serverUri, dev.deviceId, turn);

      // Optimistická aktualizace, ať klienti vidí nový stav okamžitě
      const prev = state.devices[key] || {};
      state.devices[key] = { ...prev, online: true, isOn: turn === 'on', fetchedAt: new Date().toISOString() };
      noteCmd(key, turn);
      broadcast('device', { key, status: devicePayload(key) });
      setManualHold(key);   // automatika to půl hodiny nepřebije
      // Vypnout bazén ručně a nechat ho +24 h za dvě minuty zase rozsvítit by bylo horší
      // než kdyby tlačítko nefungovalo vůbec — OFF je novější rozhodnutí, tak override padá
      const zrusenoForce = key === 'pool' && turn === 'off' && poolForceActive();
      if (zrusenoForce) clearPoolForce();
      if (!jeSvetlo(key)) {
        addLog(`${DEVICE_LABELS[key]}: ${turn === 'on' ? 'zapnuto' : 'vypnuto'} ručně`
          + (AUTOMATED_KEYS.includes(key) ? ` (automatika převezme v ${fmtPragueTime(state.manualHold[key])})` : '')
          + (zrusenoForce ? ' · zrušeno +24 h' : ''));
      }

      res.json({ success: true, turn });
      await spoluPrepni(key, turn === 'on', 'ručně');

      // Za chvíli ověříme skutečný stav ze Shelly cloudu
      setTimeout(() => { pollDevice(key); }, 1500);
    } catch (err) {
      const status = err.status || 502;
      const message = err.name === 'TimeoutError' ? 'Shelly API neodpovědělo včas.' : err.message;
      res.status(status).json({ error: message });
    }
  });
}

for (const key of Object.keys(DEVICES)) {
  registerStatusEndpoint(key);
  registerSetEndpoint(key);
}

app.get('/api/pool/power', (req, res) => {
  res.json({ totalPowerW: state.poolPowerW });
});

// Obnova historie grafu po restartu/deployi: klient pošle svou kopii z localStorage
// a server si doplní body, které mu chybí
app.post('/api/history/restore', (req, res) => {
  const points = req.body && Array.isArray(req.body.points) ? req.body.points : null;
  if (!points) return res.status(400).json({ error: 'Chybí points.' });

  const now = Date.now();
  const cutoff = now - HISTORY_MAX_AGE_MS;
  const clean = points
    .filter(p => p && typeof p.t === 'number' && typeof p.kw === 'number'
      && p.t >= cutoff && p.t <= now && p.kw > -100 && p.kw < 100)
    .slice(0, 4000);
  if (!clean.length) return res.json({ added: 0 });

  const before = state.history.length;
  const all = state.history.concat(clean).sort((a, b) => a.t - b.t);
  const merged = [];
  for (const p of all) {
    if (!merged.length || p.t - merged[merged.length - 1].t > 30000) merged.push(p);
  }
  state.history = merged;
  pruneHistory();
  const added = state.history.length - before;
  if (added > 0) broadcast('history', { history: state.history });
  res.json({ added });
});

// Obnova historie výkonu wallboxu po restartu/deployi — stejný princip jako u přetoku
app.post('/api/wallbox-history/restore', (req, res) => {
  const points = req.body && Array.isArray(req.body.points) ? req.body.points : null;
  if (!points) return res.status(400).json({ error: 'Chybí points.' });

  const now = Date.now();
  const cutoff = now - HISTORY_MAX_AGE_MS;
  const clean = points
    .filter(p => p && typeof p.t === 'number' && typeof p.w === 'number'
      && p.t >= cutoff && p.t <= now && p.w >= 0 && p.w < 100000)
    .slice(0, 4000);
  if (!clean.length) return res.json({ added: 0 });

  const before = state.wallboxHistory.length;
  const all = state.wallboxHistory.concat(clean).sort((a, b) => a.t - b.t);
  const merged = [];
  for (const p of all) {
    if (!merged.length || p.t - merged[merged.length - 1].t > 30000) merged.push(p);
  }
  state.wallboxHistory = merged;
  pruneHistory();
  const added = state.wallboxHistory.length - before;
  if (added > 0) broadcast('wallboxHistory', { history: state.wallboxHistory });
  res.json({ added });
});

// Obnova historie teplot bojlerů po restartu/deployi (klient drží zálohu v localStorage)
// Historie teplot v pokojích ze zálohy v telefonu — po deployi server startuje s prázdnou
app.post('/api/aircon-history/restore', (req, res) => {
  const points = req.body && Array.isArray(req.body.points) ? req.body.points : null;
  if (!points) return res.status(400).json({ error: 'Chybí points.' });

  const now = Date.now();
  const cutoff = now - AIRCON_HISTORY_MAX_AGE_MS;
  // Teploty v pokoji: cokoli mimo tenhle rozsah je zjevně nesmysl, ne data
  const okMap = m => m && typeof m === 'object' && !Array.isArray(m)
    && Object.values(m).every(v => typeof v === 'number' && v > -30 && v < 60);
  const clean = points
    .filter(p => p && typeof p.t === 'number' && p.t >= cutoff && p.t <= now
      && okMap(p.temps || {}) && okMap(p.sens || {})
      && (Object.keys(p.temps || {}).length || Object.keys(p.sens || {}).length))
    .map(p => ({ t: p.t, temps: p.temps || {}, sens: p.sens || {} }))
    .slice(0, 2000);
  if (!clean.length) return res.json({ added: 0 });

  const before = state.airconHistory.length;
  const all = state.airconHistory.concat(clean).sort((a, b) => a.t - b.t);
  const merged = [];
  for (const p of all) {
    if (!merged.length || p.t - merged[merged.length - 1].t > 30000) merged.push(p);
  }
  state.airconHistory = merged.filter(p => p.t >= cutoff);
  const added = state.airconHistory.length - before;
  if (added > 0) broadcast('airconHistory', { history: state.airconHistory });
  res.json({ added });
});

app.post('/api/boiler-history/restore', (req, res) => {
  const points = req.body && Array.isArray(req.body.points) ? req.body.points : null;
  if (!points) return res.status(400).json({ error: 'Chybí points.' });

  const now = Date.now();
  const cutoff = now - HISTORY_MAX_AGE_MS;
  const okTemp = v => v === null || (typeof v === 'number' && v > -60 && v < 150);
  const cislo = v => (typeof v === 'number' ? v : null);
  const clean = points
    .filter(p => p && typeof p.t === 'number' && p.t >= cutoff && p.t <= now
      && okTemp(p.b1) && okTemp(p.b2)
      && (typeof p.b1 === 'number' || typeof p.b2 === 'number'))
    .map(p => ({ t: p.t, b1: cislo(p.b1), b2: cislo(p.b2) }))
    .slice(0, 4000);
  if (!clean.length) return res.json({ added: 0 });

  const before = state.boilerHistory.length;
  const all = state.boilerHistory.concat(clean).sort((a, b) => a.t - b.t);
  const merged = [];
  for (const p of all) {
    if (!merged.length || p.t - merged[merged.length - 1].t > 30000) merged.push(p);
  }
  state.boilerHistory = thinPoints(merged.filter(p => p.t >= now - HISTORY_MAX_AGE_MS), PICK_LAST);
  const added = state.boilerHistory.length - before;
  if (added > 0) broadcast('boilerHistory', { history: state.boilerHistory });
  res.json({ added });
});

// Obnova historie režimů wallboxu po restartu/deployi (jen změny nastaveného režimu)
app.post('/api/wb-mode-history/restore', (req, res) => {
  const entries = req.body && Array.isArray(req.body.entries) ? req.body.entries : null;
  if (!entries) return res.status(400).json({ error: 'Chybí entries.' });

  const now = Date.now();
  const cutoff = now - HISTORY_MAX_AGE_MS;
  const validModes = ['stop', 'fast', 'eco', 'green'];
  const clean = entries
    .filter(e => e && typeof e.t === 'number' && validModes.includes(e.mode) && e.t >= cutoff && e.t <= now)
    .slice(0, 1000);
  if (!clean.length) return res.json({ added: 0 });

  const before = state.wbModeHistory.length;
  const all = state.wbModeHistory.concat(clean).sort((a, b) => a.t - b.t);
  const merged = [];
  for (const e of all) {
    const last = merged[merged.length - 1];
    if (!last || last.mode !== e.mode) merged.push({ t: e.t, mode: e.mode }); // po sobě jdoucí stejné sloučíme
  }
  state.wbModeHistory = merged.filter(e => e.t >= now - HISTORY_MAX_AGE_MS);
  const added = state.wbModeHistory.length - before;
  if (added > 0) broadcast('wbModeHistory', { history: state.wbModeHistory });
  res.json({ added });
});

// Obnova logu po restartu/deployi — stejný princip jako u historie grafu
app.post('/api/log/restore', (req, res) => {
  const entries = req.body && Array.isArray(req.body.entries) ? req.body.entries : null;
  if (!entries) return res.status(400).json({ error: 'Chybí entries.' });

  const now = Date.now();
  const cutoff = now - LOG_MAX_AGE_MS;
  const clean = entries
    .filter(e => e && typeof e.t === 'number' && typeof e.msg === 'string'
      && e.msg.length > 0 && e.msg.length <= 300 && e.t >= cutoff && e.t <= now
      && !logZastaraly(e.msg))   // telefon si je pamatuje dýl než server, sem nepatří
    .slice(-LOG_MAX_ENTRIES);
  if (!clean.length) return res.json({ added: 0 });

  const before = state.log.length;
  const seen = new Set();
  // Vlastní záznamy jdou do nového pole beze změny (ne jako kopie) — na běžící výpadek
  // drží odkaz checkSources a prodlužuje mu rozsah
  const merged = [];
  // Denní řádek závlahy/sekačky/vysavače mění text — pozná se podle skupiny, jinak
  // by se ze zálohy vrátila jeho starší verze jako druhý řádek
  const klic = e => e.t + '|' + (LOG_DEN_SKUPINY.includes(e.sk) ? 'sk:' + e.sk : e.msg);
  for (const e of state.log) {
    seen.add(klic(e));
    merged.push(e);
  }
  for (const e of clean) {
    const key = klic(e);
    if (seen.has(key)) continue;
    seen.add(key);
    // Červené výpadky si nesou `level` a rozsah `tEnd` — bez nich by se po každém
    // deployi vrátily z telefonu jako obyčejné šedé řádky
    const zaznam = { t: e.t, msg: e.msg };
    if (e.level === 'error' || e.level === 'notif') zaznam.level = e.level;
    if (typeof e.tEnd === 'number' && e.tEnd > e.t && e.tEnd <= now) zaznam.tEnd = e.tEnd;
    if (LOG_DEN_SKUPINY.includes(e.sk)) zaznam.sk = e.sk;
    merged.push(zaznam);
  }
  merged.sort((a, b) => a.t - b.t);
  state.log = merged;
  pruneHistory();
  const added = state.log.length - before;
  if (added > 0) broadcast('logAll', { log: state.log });
  res.json({ added });
});

// Obnova dnešní doby běhu po restartu/deployi — klient pošle svou kopii,
// server si vezme vyšší hodnoty (jen pro dnešní pražské datum)
app.post('/api/runtime/restore', (req, res) => {
  const { date, ms, wh, yesterday } = req.body || {};
  if (typeof date !== 'string' || !ms || typeof ms !== 'object') {
    return res.status(400).json({ error: 'Chybí date/ms.' });
  }
  let changed = false;
  // Včerejšek: když ho po deployi nemáme a telefon ho má, převezmeme
  if (yesterday && typeof yesterday === 'object' && !state.runtime.yesterday) {
    state.runtime.yesterday = yesterday;
    changed = true;
  }
  if (date === pragueDateString()) {
    if (state.runtime.date !== date) {
      state.runtime.date = date;
      state.runtime.ms = { shelly: 0, pool: 0, solinator: 0 };
      state.runtime.wh = emptyWh();
    }
    for (const k of Object.keys(state.runtime.ms)) {
      const v = Number(ms[k]);
      if (Number.isFinite(v) && v > state.runtime.ms[k] && v <= 24 * 60 * 60 * 1000) { state.runtime.ms[k] = v; changed = true; }
    }
    if (wh && typeof wh === 'object') {
      for (const k of Object.keys(state.runtime.wh)) {
        const v = Number(wh[k]);
        if (Number.isFinite(v) && v > state.runtime.wh[k] && v <= 500000) { state.runtime.wh[k] = v; changed = true; }
      }
    }
  }
  if (date === pragueDateString()) runtimeCatchupDone = true;   // teď už server ví svoje
  if (changed) {
    broadcast('runtime', { runtime: runtimePayload() });
    // Odhad na zítřek stojí na odběhnutém čase — po deployi je na serveru nula a bez
    // tohohle by se do dalšího dne tvářil jako dluh čas, který se dnes dávno odběhl
    broadcastSolinator();
  }
  res.json({ ok: true });
  // Solinátor může mít rozpočet dávno hotový — ať zhasne hned, ne až za pět minut
  runAutomation().catch(() => {});
});

// Obnova denní historie výroby po deployi — telefon drží zálohu.
// Doplňujeme jen chybějící (živé hodnoty serveru nepřepisujeme), u výroby bereme vyšší.
app.post('/api/pvdays/restore', (req, res) => {
  const days = req.body && Array.isArray(req.body.pvDays) ? req.body.pvDays : null;
  if (!days) return res.status(400).json({ error: 'Chybí pvDays.' });
  const num = v => (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 200 ? v : null);
  let changed = false;
  for (const inc of days.slice(0, PV_DAYS_MAX)) {
    if (!inc || typeof inc.d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(inc.d)) continue;
    const am = num(inc.fcAm), pm = num(inc.fcPm), ac = num(inc.actual);
    if (am === null && pm === null && ac === null) continue; // samé nesmysly → nezakládat prázdný den
    let rec = state.pvDays.find(r => r.d === inc.d);
    if (!rec) { rec = { d: inc.d, fcAm: null, fcPm: null, actual: null }; state.pvDays.push(rec); changed = true; }
    if (rec.fcAm === null && am !== null) { rec.fcAm = am; changed = true; }
    if (rec.fcPm === null && pm !== null) { rec.fcPm = pm; changed = true; }
    // Opravený den (vyrobaOprava) starší záloha z telefonu nezvedne
    if (inc.opr === true && !rec.opr) { rec.opr = true; rec.actual = ac; changed = true; }
    else if (!rec.opr && ac !== null && ac > (rec.actual || 0)) { rec.actual = ac; changed = true; }
  }
  if (changed) {
    state.pvDays.sort((a, b) => a.d.localeCompare(b.d));
    state.pvDays = state.pvDays.slice(-PV_DAYS_MAX);
    broadcast('pvDays', { pvDays: state.pvDays });
  }
  res.json({ ok: true, days: state.pvDays.length });
});

// Obnova přehledu „odkud auto bralo" — po restartu má telefon novější součty
// Tři denní řady (auto, bazén, dům) se obnovují úplně stejně, tak ať to je na jednom
// místě. `strop` je horní mez Wh na den, nad kterou už to není měření, ale nesmysl.
function denniRestore(pole, strop) {
  return (req, res) => {
    const days = req.body && Array.isArray(req.body[pole]) ? req.body[pole] : null;
    if (!days) return res.status(400).json({ error: `Chybí ${pole}.` });
    const dnes = pragueDateString();
    const num = v => (typeof v === 'number' && isFinite(v) && v >= 0 && v <= strop ? v : null);
    let changed = false;
    for (const inc of days.slice(-denMax(pole))) {
      if (!inc || typeof inc.d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(inc.d)) continue;
      if (inc.d > dnes) continue;                       // z budoucnosti se nic nepřijímá
      const grid = num(inc.grid), pv = num(inc.pv), gridNt = num(inc.gridNt);
      if (grid === null && pv === null) continue;       // prázdný den nezakládat
      let rec = state[pole].find(r => r.d === inc.d);
      if (!rec) { rec = { d: inc.d, grid: 0, pv: 0 }; state[pole].push(rec); changed = true; }
      // Bere se vyšší hodnota: server po restartu začíná od nuly, telefon má celý den
      if (grid !== null && grid > rec.grid) { rec.grid = grid; changed = true; }
      if (pv !== null && pv > rec.pv) { rec.pv = pv; changed = true; }
      if (gridNt !== null && gridNt <= rec.grid && !(gridNt <= rec.gridNt)) { rec.gridNt = gridNt; changed = true; }
    }
    if (changed) {
      state[pole].sort((a, b) => a.d.localeCompare(b.d));
      state[pole] = state[pole].slice(-denMax(pole));
      broadcast(pole, { [pole]: state[pole].slice(-DEN_MAX) });
    }
    res.json({ ok: true, days: state[pole].length });
  };
}

// Víc než 300 kWh za den z jedné nabíječky ani z okruhu bazénu nedává smysl;
// u celého domu je mez vyšší, 500 kWh je 20 kW nepřetržitě.
app.post('/api/wbdays/restore', denniRestore('wbDays', 300000));

// Podrobnosti k analýze (auto, proč, křivka, baterie…) musí přežít nasazení — dřív je
// obnova ze zálohy zahodila
function nabijeniPodrobnosti(x) {
  const out = {};
  const cislo = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6;
  for (const k of ['socOd', 'socDo', 'min', 'tSum', 'tH', 'bSum', 'bH']) if (cislo(x[k])) out[k] = x[k];
  if (x.auto === 'i5' || x.auto === 'vw') out.auto = x.auto;
  if (typeof x.proc === 'string') out.proc = x.proc.slice(0, 200);
  if (Array.isArray(x.mer)) out.mer = x.mer.filter(b => Array.isArray(b) && b.length === 3 && b.every(Number.isFinite)).slice(0, 2);
  if (x.rez && typeof x.rez === 'object' && !Array.isArray(x.rez)) {
    const rez = Object.entries(x.rez).filter(([k, v]) => k.length <= 30 && cislo(v)).slice(0, 10);
    if (rez.length) out.rez = Object.fromEntries(rez);
  }
  if (x.zdroj && typeof x.zdroj === 'object' && !Array.isArray(x.zdroj)) {
    const z = Object.entries(x.zdroj).filter(([k, v]) => k.length <= 30 && Array.isArray(v) && v.length === 6 && v.every(cislo)).slice(0, 10);
    if (z.length) out.zdroj = Object.fromEntries(z.map(([k, v]) => [k, v.slice()]));
  }
  if (Array.isArray(x.krivka)) {
    const k = x.krivka.filter(b => Array.isArray(b) && b.length === 3 && cislo(b[0]) && cislo(b[1]) && (b[2] === null || cislo(b[2])));
    if (k.length) out.krivka = k.slice(0, 300).map(b => b.slice());
  }
  return out;
}

// Obnova nabíjení ze zálohy (Upstash) — slučuje se podle začátku, bere se delší záznam
app.post('/api/wb-nabijeni/restore', (req, res) => {
  const pole = req.body && Array.isArray(req.body.nabijeni) ? req.body.nabijeni : null;
  if (!pole) return res.status(400).json({ error: 'Chybí nabijeni.' });
  const num = v => (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 300000 ? v : null);
  const ted = Date.now();
  if (!Array.isArray(state.wbNabijeni)) state.wbNabijeni = [];
  let changed = false;
  for (const x of pole.slice(-NAB_MAX)) {
    if (!x) continue;
    const od = Number(x.od), doo = Number(x.do);
    if (!(od > 0) || !(doo >= od) || doo > ted + 60000) continue;
    const pv = num(x.pv), nt = num(x.nt), vt = num(x.vt);
    if (pv === null || nt === null || vt === null) continue;
    const hod = {};
    if (x.hod && typeof x.hod === 'object') {
      for (const [h, v] of Object.entries(x.hod)) {
        if (/^\d{1,2}$/.test(h) && +h < 24 && Array.isArray(v) && v.length === 3 && v.every(y => num(y) !== null)) hod[h] = v.slice();
      }
    }
    const rec = { od, do: doo, pv, nt, vt, maxW: num(x.maxW) || 0, hod, ...nabijeniPodrobnosti(x) };
    const i = state.wbNabijeni.findIndex(n => n.od === od);
    const suma = n => n.pv + n.nt + n.vt;
    if (i < 0) { state.wbNabijeni.push(rec); changed = true; }
    else if (suma(rec) > suma(state.wbNabijeni[i])) { state.wbNabijeni[i] = rec; changed = true; }
  }
  if (changed) {
    state.wbNabijeni.sort((a, b) => a.od - b.od);
    state.wbNabijeni = state.wbNabijeni.slice(-NAB_MAX);
    broadcast('wbNabijeni', nabijeniPayload());
  }
  res.json({ ok: true, nabijeni: state.wbNabijeni.length });
});
app.post('/api/pool-days/restore', denniRestore('poolDays', 300000));
app.post('/api/usage-days/restore', denniRestore('usageDays', 500000));

// Rychlá cesta ze Shelly: webhook (nebo skript) u sauny sem střelí, jakmile odběr
// přeskočí práh, a blokace naskočí hned — nečeká se na poller (až 2 min). Bez tokenu,
// stejně jako ostatní /restore endpointy: nic to nezapíná, jen to vypíná bazén.
app.post('/api/sauna/active', (req, res) => {
  if (!saunaEnabled) return res.status(404).json({ error: 'Sauna není nakonfigurována.' });
  const now = Date.now();
  if (!state.sauna.since) {
    state.sauna.since = now;
    addLog('Sauna: topí (hlásí to samo Shelly) — bazén a solinátor jdou dolů');
  }
  state.sauna.scriptAt = now;   // appka tím ukáže, že rychlá vrstva doopravdy jede
  state.saunaBlockUntil = now + saunaHoldMs();
  broadcast('sauna', { sauna: saunaPayload() });
  enforceSaunaOff().catch(() => {});   // ať se nečeká na další kolo automatiky
  res.json({ ok: true, blockUntil: state.saunaBlockUntil });
});

// Obnova měsíčních součtů po deployi — vyšší hodnota vyhrává (server po restartu
// začíná měsíc od nuly, telefon má nastřádáno)
app.post('/api/months/restore', (req, res) => {
  const mesice = req.body && Array.isArray(req.body.months) ? req.body.months : null;
  if (!mesice) return res.status(400).json({ error: 'Chybí months.' });
  const ted = pragueMonthString();
  const num = v => (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 5000000 ? v : null);
  let changed = false;
  for (const inc of mesice.slice(-MONTHS_MAX)) {
    if (!inc || typeof inc.m !== 'string' || !/^\d{4}-\d{2}$/.test(inc.m)) continue;
    if (inc.m > ted) continue;
    let rec = state.months.find(r => r.m === inc.m);
    if (!rec) { rec = { m: inc.m, sauna: 0, pool: 0, wb: 0, dum: 0 }; state.months.push(rec); changed = true; }
    for (const k of MONTH_KEYS) {
      const v = num(inc[k]);
      // rec[k] je u starých měsíců undefined a `v > undefined` je vždycky false —
      // bez téhle nuly by se rozpad ze zálohy nikdy nepřevzal
      if (v !== null && v > (rec[k] || 0)) { rec[k] = v; changed = true; }
    }
  }
  if (changed) {
    state.months.sort((a, b) => a.m.localeCompare(b.m));
    state.months = state.months.slice(-MONTHS_MAX);
    broadcast('months', { months: state.months });
  }
  res.json({ ok: true, months: state.months.length });
});

// Obnova denní spotřeby sauny po deployi — stejný princip jako u wallboxu
app.post('/api/sauna-days/restore', (req, res) => {
  const days = req.body && Array.isArray(req.body.saunaDays) ? req.body.saunaDays : null;
  if (!days) return res.status(400).json({ error: 'Chybí saunaDays.' });
  const dnes = pragueDateString();
  const num = (v, max) => (typeof v === 'number' && isFinite(v) && v >= 0 && v <= max ? v : null);
  let changed = false;
  for (const inc of days.slice(-SAUNA_DAYS_MAX)) {
    if (!inc || typeof inc.d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(inc.d)) continue;
    if (inc.d > dnes) continue;
    const wh = num(inc.wh, 300000), ms = num(inc.ms, 24 * 3600000);
    if (wh === null && ms === null) continue;
    let rec = state.saunaDays.find(r => r.d === inc.d);
    if (!rec) { rec = { d: inc.d, wh: 0, ms: 0 }; state.saunaDays.push(rec); changed = true; }
    if (wh !== null && wh > rec.wh) { rec.wh = wh; changed = true; }
    if (ms !== null && ms > rec.ms) { rec.ms = ms; changed = true; }
  }
  if (changed) {
    state.saunaDays.sort((a, b) => a.d.localeCompare(b.d));
    state.saunaDays = state.saunaDays.slice(-SAUNA_DAYS_MAX);
    broadcast('saunaDays', { saunaDays: state.saunaDays });
  }
  res.json({ ok: true, days: state.saunaDays.length });
});

// Obnova měření nahřívání. Je to seznam událostí, slučuje se podle startu —
// ze zálohy se nic neztratí a na serveru se nic nepřepíše.
app.post('/api/sauna/zapnuto/restore', (req, res) => {
  if (!saunaZapnutoObnov(req.body)) return res.status(400).json({ error: 'Chybí od a naposledy.' });
  res.json({ ok: true, od: state.saunaZapnuto.od || 0 });
});

// Celá hodinová řada o topení — stahuje se až tlačítkem „Zkopírovat data" na FVE
app.get('/api/topeni', (req, res) => {
  if (!requireAuth(req, res)) return;
  // Návod jde první — kdo data vloží do AI, uvidí ho hned nahoře
  res.json({ navod: topeniNavod(), model: topeniModel(), analyza: topeniAnalyza(), zmenyNastaveni: TOPENI_ZMENY, program: state.aquareaProgram || null, vodaDny: topeniVodaDny(), tcDny: topeniTcDny(), zaznamy: topeniExportZaznamy() });
});

// ---------- Data k analýze (Log/Nastavení) ----------
// Jeden balíček se vším, co server sbírá: hodinové záznamy domu (topení, pokoje, počasí,
// bojlery, wallbox, bazén, síť, pračka+sušička, sauna), denní řady, měsíce a nahřívání
// sauny. Hlavní analýzy: topení domu a náběh + spotřeba sauny. Stahuje se jen tlačítkem.
function analyzaNavod() {
  return [
    'DATA K ANALÝZE (pro AI): jeden balíček ze SMGhome — rodinný dům s FVE a baterií, tepelné čerpadlo Panasonic Aquarea (topení + teplá voda), druhý bojler (Infigy), venkovní sauna (měřák Shelly 3EM, kamna HUUM), bazén, wallbox, pračka a sušička (Shelly PM). Hlavní analýzy: (1) topení domu v závislosti na počasí a změnách nastavení — oddíl `topeni` + hodinové `zaznamy`, (2) náběh a spotřeba sauny — oddíl `sauna`. Ostatní oddíly jsou podklad pro další otázky.',
    'ČAS: `t` v hodinových záznamech = začátek hodiny v ms (UTC); dny (`d`, YYYY-MM-DD) a hodiny dne počítej v Europe/Prague. Chybějící pole = neměřeno, ne nula.',
    'HODINOVÉ ZÁZNAMY (`zaznamy`, až 2 roky): pole popisuje `topeni.navod` a k tomu: b1W / b2W = bojler 1 (dohřev nádrže TČ, Shelly) a bojler 2 (Infigy) zvlášť, bojler2C = teplota bojleru 2; tcNadrzC = teplota nádrže TČ (bojler 1). wallboxW = nabíjení auta wallboxem, vwZasuvkaW = druhá nabíječka VW ze zásuvky (Shelly Plug, od 19. 12. 2026; v denních řadách `dny.vwZasuvka` Wh/den a v `dny.auto` je od té doby součet wallbox + zásuvka, dumW ji neobsahuje), bazenW = bazén (čerpadla, TČ bazénu), bazenC = teplota bazénu, saunaC = teplota v sauně (HUUM), prackyW = pračka + sušička, importW / pretokW = odběr ze sítě / přetok do sítě, baterieSoc = baterie FVE (%), i5Soc / i5Km / i5DojezdKm = BMW i5: baterie (%), najeto a dojezd (od 12/2026, až bude auto; u nabíjení auta socOd / socDo = baterie i5 na začátku a konci). Pole přidaná 13. 12. 2026 (b1W, b2W, wallboxW, bazenW, importW, pretokW, bojler2C, bazenC, saunaC, baterieSoc, prackyW) a 10. 12. 2026 (vlhkost, vítr, srážky, mlha, vlhkost pokojů) jsou jen v novějších hodinách. dumW = spotřeba domu bez auta a bazénu (bojlery, sauna, pračky a TČ v ní jsou).',
    'DENNÍ ŘADY (`dny`): site = odběr ze sítě a přetok + oba bojlery (Wh), fve = výroba FVE (kWh, actual), auto / bazen / dum = spotřeba okruhu rozdělená na ze sítě (grid) a z FVE (pv) ve Wh, sauna = Wh a doba topení, pracky = pračka a sušička (Wh). Denní řady drží jen pár týdnů (auto déle).',
    'MĚSÍCE (`spotreba.mesice`): měsíční tabulka spotřeby v kWh (stejná jako stránka Spotřeba). Do 10/2026 ručně vedená, pak se skládá sama. pracky = pračka + sušička (export z appky Shelly do 13. 12. 2026, pak z počítadla v měřáku), odečtené ze zbytku domu (`zbytek`).',
    'SAUNA (`sauna`): `zaznamy` = každé nahřívání (start, teplota venku a v sauně na začátku, cíl, časy dosažení prahů 60/70/80 °C a cíle v `prahy`, vítr, srážky), `model` = vzorec náběhu, se kterým appka počítá (pevný; přefitovat jen, když analýza ukáže lepší), `analyza` = saunování s náběhem, energií (kWh, z toho VT), cenou a průměry. Úkol: sedí odhad náběhu na skutečnost (podle venkovní teploty, větru, startovní teploty)? Kolik stojí saunování a co ho prodražuje?',
    'BAZÉN (`bazen`, od 18. 12. 2026): `dny` = každý den solinatorMin = kolik minut běžel Solinátor (elektrolýza soli → chlor), filtraceMin = relé Bazén (filtrace), solinatorCilMin = denní cíl Solinátoru podle automatiky, solinatorPct = ručně nastavený výkon Solinátoru (%) platný ten den, vodaC / vodaMinC / vodaMaxC = teplota vody, venkuMinC / venkuMaxC = venku, otevrenoMin = kolik minut bylo zastřešení bazénu otevřené (rozpoznáno z kamery každých 5 min; null = ještě se nerozpoznávalo); poslední den s neuplny = dnešek. `zapisy` = ruční měření (t v ms UTC, ph, cl = volný chlor mg/l, solPct = nové nastavení Solinátoru %). Hodinově je v `zaznamy` bazenC a bazenW. Úkol: navrhnout nastavení Solinátoru (% a hodiny) podle teploty vody a používání, aby chlor a pH držely v normě (pH 7,0–7,4, volný chlor 0,5–1,5 mg/l). Chlor ubývá hlavně UV zářením (slunce na otevřenou hladinu), teplem vody a koupáním — proto otevrenoMin, vodaMaxC a venkuMaxC. objemM3 = objem vody v bazénu (dávky pH+/pH− a chloru počítej na něj), denTydne 1 = pondělí … 7 = neděle (o víkendu bývá bazén otevřený déle). Po hodinách je v `zaznamy` navíc solinatorZap / filtraceZap = podíl hodiny, kdy běžel Solinátor / filtrace, krytOtevreno = podíl hodiny s otevřeným zastřešením (0–1). Úkoly: (1) najít, kolik minut Solinátoru je potřeba na den podle teploty vody, venkovního maxima, oblačnosti a minut otevřeno; (2) predikce na další dny podle předpovědi počasí a dne v týdnu; (3) doporučit změnu nastavení Solinátoru (%) a případnou úpravu pH s dávkou pro objemM3.',
    'NABÍJENÍ AUTA (`nabijeni`, od 13. 12. 2026): `nabijeni` = každé nabíjení z wallboxu (od/do v ms UTC, kwh, pvWh = ze slunce/baterie zdarma, ntWh / vtWh = ze sítě v nízkém / vysokém tarifu, maxW, cenaKc, `hod` = totéž po hodinách pražského času [pv, nt, vt] Wh). Ze sítě je jen menší z odběru ze sítě a výkonu wallboxu. `cenik` = Kč/kWh vč. distribuce a DPH bez stálých plateb, hdoNt = hodiny nízkého tarifu. Úkol: kdy nabíjet nejlevněji (FVE, NT, kolik jde zbytečně ve VT). Od 17. 12. 2026 navíc: auto (vw = VW Multivan plug-in, i5 = BMW i5), proc = proč automatika nabíjela (zima-nt, cesta = kvůli cestě do práce, leto-fve, leto-eco = slunce ten den nestačí, leto-min, rucne; do 23. 12. 2026 i hned; od 23. 12. 2026 končí nabíjení limit v autě, ne appka), nabijeloMin = minuty skutečného nabíjení (od–do zahrnuje pauzy), prumW = průměrný výkon, venkuC = průměrná venkovní teplota, baterieC = teplota baterie auta (jen když ji auto posílá), rezimyMin = minuty v režimech wallboxu, podleRezimu (od 24. 12. 2026) = pro každý režim z čeho se nabíjelo: slunceWh, baterieWh = z domácí baterie, sitWh, min = minuty nabíjení, minW = nejnižší výkon, prebytekW = průměrný přebytek FVE bez auta (záporný = dům bral víc, než střecha dávala). Úkol: bere si auto v GREEN a ECO z domácí baterie nebo ze sítě a od jakého přebytku GREEN jede?kwhDoBaterie = (socDo − socOd) × kapacita, ucinnost = kwhDoBaterie / kwh, krivka = [minuta od začátku, W, baterie %] po 5 min. Úkol navíc: rychlost a účinnost nabíjení podle teploty a stavu baterie, zpomalování ke konci.',
    'AUTA (`auta`, od 23. 12. 2026): všechno, co auta posílají — i5 = BMW i5, vw = VW Multivan (plug-in hybrid). U každého `pole` = seznam údajů (nazev, jednotka, ted = poslední hodnota, zmereno = kdy, ms UTC) a `rady` = změny [čas ms UTC, pořadí v `pole` od 0, nová hodnota]; mezi řádky platí poslední hodnota, číslo je nejvýš jednou za 10 minut. Názvy u BMW jsou z BMW CarData bez začátku „vehicle.“ (…batteryManagement.header = baterie v %). `zpravyDny` = kolikrát se auto ten den ozvalo: i5 = samo auto (stream), i5Dotaz = dotaz serveru, vw = nová data z cloudu VW. Hodinově v `zaznamy`: i5Soc, i5Km, i5DojezdKm, i5BaterieC, vwSoc (%), vwPalivoPct, vwElDojezdKm, vwDojezdKm, vwKm. Poloha se nesbírá. Úkol: spotřeba i5 a VW na 100 km podle teploty, ztráta baterie stáním, kdy se jezdí a kolik nabíjet.',
    'ŽROUTI V DOMĚ (`dum`): `dny` = každý den spotřeba domu bez aut a bazénu rozdělená na změřené části (kWh): bojleryKwh, saunaKwh, prackyKwh, obehKwh (oběhové čerpadlo), tvKwh, svetlaKwh, topeniKwh a vodaKwh (tepelné čerpadlo z Comfort Cloudu), zbytekKwh = co zůstalo neměřené; topeniCekanoKwh = kolik topení odpovídá venkovní teplotě (kontrola), nocMinW = nejnižší hodina mezi 1. a 5. (stálý odběr + případně TČ). `po5min` (od 25. 12. 2026, 60 dní) = { d, w: 288 hodnot po 5 minutách od půlnoci, W zaokrouhlené na 10, null = nevíme }, dům bez aut, bazénu a všeho s vlastním měřákem, ale S tepelným čerpadlem. obehW, tvW a svetlaW jsou od 25. 12. 2026 i hodinově v `zaznamy`. Úkol: najít největší neměřené žrouty — stálý odběr (lednice, mrazák, síť, čerpadla), opakované cykly, večerní vaření, skoky podle velikosti a hodiny; navrhnout, co změřit zásuvkou.',
    'PARKOVÁNÍ (od 21. 12. 2026, hodinově v `zaznamy`): vwStoji / bmwStoji = podíl hodiny, kdy na svém místě stálo VW / BMW i5 (rozpoznáno z kamery Parkování, učené vzorky, od 24. 12. 2026 každých 30 s, od 22. 12. každou minutu, dřív po 5 min). Úkol: kdy auta bývají doma (podle dne v týdnu a hodiny) — podklad pro plánování nabíjení VW ze zásuvky.'
  ];
}
function analyzaPayload(now = Date.now()) {
  const kopie = a => (Array.isArray(a) ? a.map(x => ({ ...x })) : []);
  const sp = spotrebaPayload(now);
  return {
    navod: analyzaNavod(),
    vytvoreno: new Date(now).toISOString(),
    topeni: { navod: topeniNavod(), model: topeniModel(), analyza: topeniAnalyza(now), zmenyNastaveni: TOPENI_ZMENY,
      program: state.aquareaProgram || null, vodaDny: topeniVodaDny(), tcDny: topeniTcDny() },
    sauna: { zaznamy: kopie(state.saunaNahrev && state.saunaNahrev.zaznamy), model: saunaOdhad(now).model,
      analyza: saunaAnalyza() },
    spotreba: { mesice: sp.mesice, cenik: sp.cenik },
    dny: { site: kopie(state.siteDny), fve: kopie(state.pvDays), auto: kopie(state.wbDays), bazen: kopie(state.poolDays),
      dum: kopie(state.usageDays), sauna: kopie(state.saunaDays), pracky: kopie(state.prackyDny),
      vwZasuvka: kopie(state.vwZasuvkaDny) },
    nabijeni: nabijeniPayload(NAB_MAX, true),
    bazen: { objemM3: typeof BAZEN_OBJEM_M3 !== 'undefined' ? BAZEN_OBJEM_M3 : null, dny: [...(state.bazenDny || []),
      ...(state.bazenDnes ? [{ ...bazenDen(state.bazenDnes.d, state.runtime && state.runtime.ms), neuplny: true }] : [])],
      zapisy: kopie(state.bazenZapisy) },
    auta: typeof autaExport === 'function' ? autaExport() : null,
    dum: { dny: dumDny(), po5min: kopie(state.dum5) },
    zaznamy: topeniExportZaznamy()
  };
}
app.get('/api/analyza', (req, res) => {
  if (!requireAuth(req, res)) return;
  res.json(analyzaPayload());
});
// Do appky jen malé: pračka a sušička po dnech (karta Data k analýze)
function prackyPayload() {
  return { dny: (state.prackyDny || []).slice(-14), ted: Object.fromEntries(Object.keys(PRACKY).map(k => [k,
    state.pracky[k] && cerstve(state.pracky[k].fetchedAt) ? state.pracky[k].powerW : null])),
  // Od kdy běží (null = neběží) — „Teď doma" na Ovládání
  bezi: Object.fromEntries(Object.keys(PRACKY).map(k => [k, ((state.prackyBehy || {})[k] || {}).od || null])) };
}

app.post('/api/sauna/nahrev/restore', (req, res) => {
  if (!nahrevObnov(req.body)) return res.status(400).json({ error: 'Chybí zaznamy.' });
  res.json({ ok: true, zaznamu: state.saunaNahrev.zaznamy.length, bezi: !!state.saunaNahrev.bezici });
});

// Obnova denní řady sítě a bojlerů po deployi — stejný princip jako u sauny
app.post('/api/site-dny/restore', (req, res) => {
  const dny = req.body && Array.isArray(req.body.siteDny) ? req.body.siteDny : null;
  if (!dny) return res.status(400).json({ error: 'Chybí siteDny.' });
  const dnes = pragueDateString();
  const num = v => (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 500000 ? v : null);
  let zmena = false;
  for (const inc of dny.slice(-SITE_DNY_MAX)) {
    if (!inc || typeof inc.d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(inc.d)) continue;
    // Dnešek se neobnovuje — ten se pořád načítá a z telefonu by přišel starší
    if (inc.d >= dnes) continue;
    let rec = state.siteDny.find(r => r.d === inc.d);
    if (!rec) { rec = { d: inc.d, feed: 0, imp: 0, b1: 0, b2: 0 }; state.siteDny.push(rec); zmena = true; }
    for (const k of ['feed', 'imp', 'b1', 'b2']) {
      const v = num(inc[k]);
      if (v !== null && v > rec[k]) { rec[k] = v; zmena = true; }
    }
  }
  if (zmena) {
    state.siteDny.sort((a, b) => a.d.localeCompare(b.d));
    state.siteDny = state.siteDny.slice(-SITE_DNY_MAX);
    broadcast('siteDny', { siteDny: state.siteDny });
  }
  res.json({ ok: true, dny: state.siteDny.length });
});

// Obnova časové osy po restartu/deployi — sloučení segmentů z telefonu
app.post('/api/timeline/restore', (req, res) => {
  const tl = req.body && req.body.timeline;
  if (!tl || typeof tl !== 'object') {
    return res.status(400).json({ error: 'Chybí timeline.' });
  }
  const now = Date.now();
  let changed = false;
  // Klíče: pevná zařízení + dynamické klimatizace (ac_<guid>)
  const validKey = k => /^(shelly|pool|solinator|wallbox|wbPlugged|bmwDoma|vwZas|vwZasOn|sauna|obeh|tvMiky|tvElenka|ac_[\w+/=.:-]{1,64})$/.test(k);
  const keys = new Set([...Object.keys(state.timeline), ...Object.keys(tl).filter(validKey)]);
  for (const k of Array.from(keys).slice(0, 24)) {
    if (!state.timeline[k]) state.timeline[k] = [];
    const cutoff = now - timelineMaxAge(k);
    const incoming = Array.isArray(tl[k]) ? tl[k] : [];
    const clean = incoming
      .filter(s => s && typeof s.from === 'number' && typeof s.to === 'number'
        && s.to > s.from && s.to <= now && s.to >= cutoff)
      .slice(0, 500)
      .map(s => ({ from: Math.max(s.from, cutoff), to: s.to }));
    if (!clean.length) continue;
    const before = JSON.stringify(state.timeline[k]);
    state.timeline[k] = mergeSegments(state.timeline[k].concat(clean));
    if (JSON.stringify(state.timeline[k]) !== before) changed = true;
  }
  if (changed) {
    pruneTimeline();
    broadcast('timeline', { timeline: state.timeline });
  }
  res.json({ ok: true });
});

const AUTO_MODE_LABELS = { off: 'vypnuta', on: 'zapnuta', winter: 'zimní režim' };

function automationPayload() {
  return { autoMode: state.autoMode, enabled: autoRunning() };
}
// Sáhl někdo na režim od startu procesu? Pak už ho telefon obnovou nepřebije.
let autoModeTouched = false;
function setAutoMode(mode, why) {
  autoModeTouched = true;
  if (state.autoMode === mode) return;
  const bylaZima = state.autoMode === 'winter';
  state.autoMode = mode;
  if (bylaZima !== (mode === 'winter')) pripominkyZima(mode === 'winter');
  addLog(`Automatika: ${AUTO_MODE_LABELS[mode]}${why ? ` (${why})` : ''}`);
  broadcast('automation', automationPayload());
  broadcast('tempAutoOn', thresholdPayload());   // appka přepne na zimní jezdec
  if (wallboxEnabled) broadcast('wbAuto', wbSwitchPayload());
  // Ať se přepnutí projeví hned — hlavně cesta do zimy, kde má bazén zhasnout
  state.wbLastTarget = null;
  runAutomation().catch(() => {});
  runEnergyControl().catch(() => {});
}

// Hlavní přepínač automatiky (vyžaduje odemčení stejně jako ovládání relé).
// Bere `mode` (vypnuto/zapnuto/zima) i staré `enabled` — kvůli asistentovi a starším klientům.
app.post('/api/automation', (req, res) => {
  if (!requireAuth(req, res)) return;
  const { mode, enabled } = req.body || {};
  let next;
  if (mode !== undefined) {
    if (!AUTO_MODES.includes(mode)) {
      return res.status(400).json({ error: 'Parametr mode musí být off, on nebo winter.' });
    }
    next = mode;
  } else if (typeof enabled === 'boolean') {
    // Zapnutí ze starého klienta nesmí shodit zimu na obyčejné „on"
    next = enabled ? (isWinter() ? 'winter' : 'on') : 'off';
  } else {
    return res.status(400).json({ error: 'Chybí mode (off/on/winter).' });
  }
  setAutoMode(next, 'ručně');
  res.json(automationPayload());
});

// Obnova po deployi: zimní režim je nastavení na měsíce, po restartu by se jinak vrátil
// na „zapnuto" a spustil bazén. Telefon drží zálohu a nabídne ji, dokud na režim
// od startu procesu nikdo nesáhl.
app.post('/api/automation/restore', (req, res) => {
  const { mode } = req.body || {};
  if (AUTO_MODES.includes(mode) && !autoModeTouched) {
    if (state.autoMode !== mode) {
      state.autoMode = mode;
      addLog(`Automatika: ${AUTO_MODE_LABELS[mode]} (obnoveno z telefonu)`);
      broadcast('automation', automationPayload());
    }
    autoModeTouched = true;   // ať druhý telefon se starší zálohou první nepřebije
  }
  res.json(automationPayload());
});

// Teplotní automatika klimatizace — přepínač per pokoj (ložnice/elenka/miky)
app.post('/api/tempauto', (req, res) => {
  if (!requireAuth(req, res)) return;
  const { key, enabled } = req.body || {};
  if (!Object.prototype.hasOwnProperty.call(state.tempAuto, key) || typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'Neplatný požadavek.' });
  }
  if (state.tempAuto[key] !== enabled) {
    state.tempAuto[key] = enabled;
    const rule = TEMP_AUTO_RULES.find(r => r.key === key);
    addLog(`Teplotní automatika ${rule ? rule.room : key}: ${enabled ? 'zapnuta' : 'vypnuta'}`);
    broadcast('tempAuto', { tempAuto: state.tempAuto });
    if (enabled) {
      delete tempAutoOffAt[key]; // ruční zapnutí automatiky ruší blokaci minimálního klidu
      if (panasonicEnabled) setTimeout(pollAircon, 500); // hned vyhodnotit
    } else if (panasonicEnabled && rule) {
      // Vypnutí přepínače = vypnout i klimatizaci, ne ji nechat běžet v aktuálním stavu
      tempAutoTurnOff(rule);
    }
  }
  res.json({ tempAuto: state.tempAuto });
});

function thresholdPayload() {
  return {
    tempAutoOn: state.tempAutoOn,
    tempAutoOnRooms: state.tempAutoOnRooms,
    tempAutoWinter: state.tempAutoWinter,
    tempAutoWinterRooms: state.tempAutoWinterRooms,
    // Meze jezdců posílá server, ať je appka nemá napsané zvlášť a nenabídne hodnotu,
    // kterou by pak endpoint odmítl
    tempAutoLimits: {
      shared: tempAutoLimits(),
      rooms: Object.fromEntries(Object.keys(state.tempAutoOnRooms).map(k => [k, tempAutoLimits(k)]))
    },
    tempAutoWinterLimits: { min: TEMP_AUTO_WINTER_MIN, max: TEMP_AUTO_WINTER_MAX }
  };
}
// Rozsah je per pokoj — obývák má vlastní (22–26 °C), zbytek společný (18–25 °C)
const validThreshold = (t, roomKey) => {
  const { min, max } = tempAutoLimits(roomKey);
  return Number.isInteger(t) && t >= min && t <= max;
};
// Zimní cíl má jeden rozsah pro všechny pokoje
const validWinterTarget = t =>
  Number.isInteger(t) && t >= TEMP_AUTO_WINTER_MIN && t <= TEMP_AUTO_WINTER_MAX;

// Spínací teplota. Bez `key` jde o společnou mez (Ložnice, Elenka, Miky),
// s `key` o mez pokoje, který má vlastní jezdec (obývák).
// S `winter: true` se nastavuje zimní CÍLOVÁ teplota, ne letní spínací mez.
app.post('/api/tempauto/threshold', (req, res) => {
  if (!requireAuth(req, res)) return;
  const temp = Number(req.body && req.body.temp);
  const key = req.body && req.body.key;
  const winter = !!(req.body && req.body.winter);
  const rooms = winter ? state.tempAutoWinterRooms : state.tempAutoOnRooms;
  if (key !== undefined && !Object.prototype.hasOwnProperty.call(rooms, key)) {
    return res.status(400).json({ error: 'Tenhle pokoj nemá vlastní mez.' });
  }
  if (winter ? !validWinterTarget(temp) : !validThreshold(temp, key)) {
    const { min, max } = winter
      ? { min: TEMP_AUTO_WINTER_MIN, max: TEMP_AUTO_WINTER_MAX }
      : tempAutoLimits(key);
    return res.status(400).json({ error: `Teplota musí být celé číslo ${min}–${max} °C.` });
  }
  const current = key !== undefined ? rooms[key] : (winter ? state.tempAutoWinter : state.tempAutoOn);
  if (current !== temp) {
    if (key !== undefined) rooms[key] = temp;
    else if (winter) state.tempAutoWinter = temp;
    else state.tempAutoOn = temp;
    const rule = key !== undefined ? TEMP_AUTO_RULES.find(r => r.key === key) : null;
    const kde = `Teplotní automatika${rule ? ' ' + rule.room : ''}`;
    if (winter) {
      addLog(`${kde}: zima — držet na ${temp} °C`
        + ` (zapnout při rozdílu ${TEMP_AUTO_WINTER_ON_DIFF} °C, vypnout do ${TEMP_AUTO_WINTER_OFF_DIFF} °C)`);
    } else {
      const l = tempAutoLevels(key);
      addLog(`${kde}: spínat při ${l.onTemp} °C (vypínat při ${l.offTemp} °C)`);
    }
    broadcast('tempAutoOn', thresholdPayload());
    if (panasonicEnabled) setTimeout(pollAircon, 500); // hned přehodnotit podle nové meze
  }
  res.json(thresholdPayload());
});

// Obnova nastavených mezí po deployi (telefon drží zálohu) — jen hodnoty, ne přepínače
app.post('/api/tempauto/restore', (req, res) => {
  const b = req.body || {};
  let changed = false;
  const temp = Number(b.tempAutoOn);
  if (validThreshold(temp) && state.tempAutoOn !== temp) {
    state.tempAutoOn = temp; changed = true;
  }
  const rooms = b.tempAutoOnRooms;
  if (rooms && typeof rooms === 'object') {
    for (const key of Object.keys(state.tempAutoOnRooms)) {
      const v = Number(rooms[key]);
      if (validThreshold(v, key) && state.tempAutoOnRooms[key] !== v) {
        state.tempAutoOnRooms[key] = v; changed = true;
      }
    }
  }
  const zima = Number(b.tempAutoWinter);
  if (validWinterTarget(zima) && state.tempAutoWinter !== zima) {
    state.tempAutoWinter = zima; changed = true;
  }
  const zimaRooms = b.tempAutoWinterRooms;
  if (zimaRooms && typeof zimaRooms === 'object') {
    for (const key of Object.keys(state.tempAutoWinterRooms)) {
      const v = Number(zimaRooms[key]);
      if (validWinterTarget(v) && state.tempAutoWinterRooms[key] !== v) {
        state.tempAutoWinterRooms[key] = v; changed = true;
      }
    }
  }
  if (changed) broadcast('tempAutoOn', thresholdPayload());
  res.json(thresholdPayload());
});

// Ruční refresh z appky („Aktualizovat"): vynutí načtení VŠECH zdrojů.
// Dlouhé pollery (Shelly fronta 1 dotaz/s, Panasonic po zařízeních, Infigy socket)
// běží na pozadí a do appky se propíšou přes SSE, jak dorazí — tlačítko na ně nečeká.
app.post('/api/refresh', async (req, res) => {
  pollShelly();
  if (panasonicEnabled) pollAircon();   // Panasonic klimatizace + tepelné čerpadlo
  if (infigyEnabled) pollInfigy();      // Infigy (bojler 2, výroba, baterie, wallbox)
  blindsCache = { ts: 0, list: [] };    // rolety se přečtou čerstvé při dalším dotazu
  weatherCache.ts = 0;                  // vynuť čerstvé počasí (jinak drží cache)

  const jobs = [pollSolax(), fetchWeather()];
  if (wallboxEnabled) jobs.push(pollWallbox());
  await Promise.allSettled(jobs);
  res.json({ ok: true });
});

// ---------- Zámek ovládání (PIN) ----------

// Zamykání appky je vypnuté (na přání) — appka jede vždy odemčená, nezávisle na APP_PIN.
const APP_PIN = process.env.APP_PIN;
const lockEnabled = false;
// Token je odvozený z PINu — přežije restart serveru a při změně PINu přestane platit
const UNLOCK_TOKEN = lockEnabled
  ? crypto.createHmac('sha256', APP_PIN).update('solax-unlock-v1').digest('hex')
  : null;

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Ochrana proti hádání PINu: max 10 pokusů za 15 minut na IP
const unlockAttempts = new Map();
const ATTEMPT_LIMIT = 10;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

function registerFailedAttempt(ip) {
  const rec = unlockAttempts.get(ip);
  if (!rec || Date.now() > rec.resetAt) {
    unlockAttempts.set(ip, { count: 1, resetAt: Date.now() + ATTEMPT_WINDOW_MS });
  } else {
    rec.count++;
  }
}

function tooManyAttempts(ip) {
  const rec = unlockAttempts.get(ip);
  return !!rec && Date.now() <= rec.resetAt && rec.count >= ATTEMPT_LIMIT;
}

app.post('/api/unlock', (req, res) => {
  if (!lockEnabled) return res.json({ token: null, lockEnabled: false });
  if (tooManyAttempts(req.ip)) {
    return res.status(429).json({ error: 'Příliš mnoho pokusů, zkus to za chvíli.' });
  }
  const { pin } = req.body || {};
  if (typeof pin === 'string' && safeEqual(pin, APP_PIN)) {
    unlockAttempts.delete(req.ip);
    return res.json({ token: UNLOCK_TOKEN, lockEnabled: true });
  }
  registerFailedAttempt(req.ip);
  res.status(401).json({ error: 'Nesprávný kód.' });
});

// PIN na přepnutí režimu appky (full / Miky / Elenka). S APP_PIN nesouvisí:
// zamykání appky je vypnuté, tohle je zvlášť a jen na ten přepínač. Počítadlo
// pokusů je ale společné — jeden rozpočet hádání na IP.
//
// Nedělá to ze živého plotu zámek: režim se drží v prohlížeči, takže kdo umí
// otevřít vývojářské nástroje, si ho přepíše i bez kódu. PIN je na to, aby se
// přepínač nedal odklepnout omylem nebo ze zvědavosti.
const REZIM_PIN = process.env.REZIM_PIN || '8423';

app.post('/api/rezim/pin', (req, res) => {
  if (tooManyAttempts(req.ip)) {
    return res.status(429).json({ error: 'Příliš mnoho pokusů, zkus to za chvíli.' });
  }
  const { pin } = req.body || {};
  if (typeof pin === 'string' && safeEqual(pin, REZIM_PIN)) {
    unlockAttempts.delete(req.ip);
    return res.json({ ok: true });
  }
  registerFailedAttempt(req.ip);
  res.status(401).json({ error: 'Nesprávný kód.' });
});

app.post('/api/unlock/check', (req, res) => {
  const { token } = req.body || {};
  const valid = !lockEnabled || (typeof token === 'string' && token.length > 0 && safeEqual(token, UNLOCK_TOKEN));
  res.json({ valid, lockEnabled });
});

function requireAuth(req, res) {
  if (!lockEnabled) return true;
  const token = req.get('X-Auth-Token');
  if (typeof token === 'string' && token.length > 0 && safeEqual(token, UNLOCK_TOKEN)) return true;
  res.status(401).json({ error: 'Ovládání je zamčené — odemkni appku kódem.' });
  return false;
}

// ---------- Push notifikace (plná baterie) ----------

const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY;
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:smogrovic@gmail.com';
const pushEnabled = !!(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);

if (pushEnabled) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
} else {
  console.log('Push notifikace vypnuty (chybí VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).');
}

// Subscriptions jsou jen v paměti — klient se proto při každém otevření appky přihlásí znovu
const pushSubscriptions = new Map();

app.get('/api/push/vapid-key', (req, res) => {
  if (!pushEnabled) {
    return res.status(503).json({ error: 'Push není na serveru nastaven (chybí VAPID klíče).' });
  }
  res.json({ key: VAPID_PUBLIC_KEY });
});

// Ke každému zařízení si pamatujeme režim appky (full / miky / elenka) a jestli je to
// iPad: dětem chodí jen garáž, popelnice a upozornění pro všechny, iPadu upozornění ne (to na
// něm svítí přes celou obrazovku). Staré tělo (jen subscription) = full, ne iPad.
const PUSH_REZIMY = ['full', 'miky', 'elenka'];
const PUSH_PRO_DETI = ['garaz', 'oznameni', 'popelnice'];
function pushZaznam(telo) {
  const sub = telo && telo.sub && typeof telo.sub === 'object' ? telo.sub : telo;
  if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || typeof sub.keys !== 'object') return null;
  return { sub: { endpoint: sub.endpoint, keys: sub.keys, ...(sub.expirationTime ? { expirationTime: sub.expirationTime } : {}) },
    rezim: PUSH_REZIMY.includes(telo && telo.rezim) ? telo.rezim : 'full', ipad: !!(telo && telo.ipad === true) };
}
// Má tohle zařízení dostat hlášku dané kategorie?
function pushProZarizeni(z, kategorie) {
  if (z.rezim !== 'full' && !PUSH_PRO_DETI.includes(kategorie)) return false;
  if (z.ipad && (kategorie === 'oznameni' || kategorie === 'popelnice')) return false;
  return true;
}

app.post('/api/push/subscribe', (req, res) => {
  const z = pushZaznam(req.body);
  if (!z) return res.status(400).json({ error: 'Neplatná subscription.' });
  pushSubscriptions.set(z.sub.endpoint, z);
  res.json({ ok: true, rezim: z.rezim, ipad: z.ipad });
});

// Každá hláška se zapíše i do logu (tučně) — ať se dá zpětně dohledat, co přišlo na
// telefon a kdy. Zapisuje se i s vypnutými pushi: do logu to patří tak jako tak.
// `log: false` je jen pro výpadky dat, které mají svoje červené řádky a souhrn by je
// jen duplikoval.
async function sendPushToAll(title, bodyText, { log = true, kategorie = null } = {}) {
  if (log) addLog(`${title} — ${bodyText}`, 'notif');
  if (!pushEnabled) return;
  const payload = JSON.stringify({ title, body: bodyText });
  for (const [endpoint, z] of pushSubscriptions) {
    if (!pushProZarizeni(z, kategorie)) continue;
    try {
      await webpush.sendNotification(z.sub, payload);
    } catch (err) {
      // 404/410 = subscription už neplatí
      if (err.statusCode === 404 || err.statusCode === 410) {
        pushSubscriptions.delete(endpoint);
      }
    }
  }
}

// Hláška o plné baterce chodila po každém nasazení znovu: příznak „už jsem hlásil"
// žije jen v paměti, a když je baterka zrovna plná, vypadá to po startu jako čerstvé
// nabití. Proto `null` = ještě nevíme: první vzorek jen nastaví výchozí stav a mlčí.
// Hlásí se tak jen náběžná hrana, kterou appka opravdu viděla — a nejvýš jednou za den.
let batteryFullNotified = null;
let batteryFullDay = '';

function checkBatteryFull(soc) {
  if (typeof soc !== 'number') return;
  if (batteryFullNotified === null) {          // první vzorek po startu
    batteryFullNotified = soc >= 99;           // plná už při startu → bereme za nahlášené
    return;
  }
  if (soc >= 99 && !batteryFullNotified) {
    batteryFullNotified = true;
    const dnes = pragueDateString();
    if (batteryFullDay === dnes) return;       // víc než jednou za den to není zpráva
    batteryFullDay = dnes;
    sendPushToAll('🔋 Baterie je plná', `Baterie je nabitá na ${Math.round(soc)} %.`);
  } else if (soc <= 90) {
    batteryFullNotified = false;
  }
}

// ---------- Hlídače a notifikace ----------
// Každá hláška se pošle jednou a odjistí se, teprve až stav pomine (jako u plné baterie),
// takže telefon nespamuje opakovaně tím samým.

const SERVER_START_TS = Date.now();
const GARAGE_OPEN_ALERT_MS = 10 * 60 * 1000; // garáž otevřená déle → hláška

const notif = {
  garageOpenSince: 0,
  garageNotified: false,
  // null = po startu ještě nevíme; první vzorek jen nastaví výchozí stav, aby nasazení
  // nové verze nevypadalo jako čerstvě dobité auto / čerstvě vyhřátý bojler
  carDoneNotified: null,
  boilerHotNotified: null
};

// Garáž otevřená moc dlouho. Rolety se čtou jen na vyžádání, tak si je doptáme sami.
async function checkGarageOpen() {
  if (!tahomaEnabled) return;
  const pred = garazPayload();
  try {
    const blinds = await getBlinds();
    const garage = blinds.find(b => b.uiClass === 'GarageDoor'
      || cz(b.label).includes('garaz') || cz(b.room).includes('garaz'));
    if (!garage || typeof garage.closure !== 'number') return;
    notif.garageKdy = Date.now();
    if (garage.closure >= 50) { // zavřeno → odjistit
      notif.garageOpenSince = 0;
      notif.garageNotified = false;
      return;
    }
    if (!notif.garageOpenSince) notif.garageOpenSince = Date.now();
    const openMs = Date.now() - notif.garageOpenSince;
    if (openMs >= GARAGE_OPEN_ALERT_MS && !notif.garageNotified) {
      notif.garageNotified = true;
      const mins = Math.round(openMs / 60000);
      sendPushToAll('🚪 Garáž je otevřená', `Garáž je otevřená už ${mins} min.`, { kategorie: 'garaz' });
    }
  } catch {} finally {
    const ted = garazPayload();
    if (JSON.stringify(ted) !== JSON.stringify(pred)) broadcast('garaz', { garaz: ted });
  }
}
// Pro appku („Teď doma", noční iPad): od kdy je garáž otevřená; null = zatím nevíme
function garazPayload() {
  return notif.garageKdy ? { otevrenaOd: notif.garageOpenSince || null } : null;
}

// Auto dobito — stav wallboxu přešel na „Dokončeno". `null` po startu: když auto stojí
// dobité od včerejška, nasazení nové verze není důvod to hlásit znovu.
function checkCarCharged(status) {
  if (typeof status !== 'number') return;
  if (notif.carDoneNotified === null) {
    notif.carDoneNotified = status === 3;
    return;
  }
  if (status === 3 && !notif.carDoneNotified) {
    notif.carDoneNotified = true;
    sendPushToAll('🔌 Auto je dobité', 'Nabíjení auta je dokončeno.');
  } else if (status === 0 || status === 1) {
    notif.carDoneNotified = false; // odpojeno/připraveno → odjistit
  }
}

// ---------- Hlídání zdrojů dat: červený řádek v logu + push ----------
// Každé relé a každý měřák se hlídá ZVLÁŠŤ. Dřív se Shelly bralo jako jeden celek podle
// nejčerstvějšího razítka ze všech relé, takže se výpadek jednoho schoval za ostatní —
// solinátor kvůli tomu jednou běžel deset hodin, aniž by o tom appka cekla. U relé se
// navíc nedá věřit stáří dat: relé odpojené od wifi cloud ochotně vrátí, jen s
// `online:false`, a `fetchedAt` tím pádem vypadá čerstvě. Pravdu říká jen `online`.
//
// Dokud výpadek trvá, NEPŘIBÝVÁ řádek: posouvá se jen `tEnd` toho stávajícího, takže
// v logu je „11:15–12:10" místo dvanácti řádků. Push chodí jednou na začátku výpadku
// a při víc zdrojích naráz jeden společný — při výpadku Shelly cloudu by jinak přišlo
// deset hlášek za sebou.
const OUTAGE_MS = 15 * 60 * 1000;   // tak dlouho musí být zdroj mimo, než se hlásí
const outageLog = {};       // key -> záznam v state.log, který se zrovna prodlužuje
const relayBadSince = {};   // key relé -> odkdy nehlásí online (0 = v pořádku)

// Volá JEN poller. Povely (autoSet, ruční přepnutí, časovač) si do state.devices zapisují
// optimistické `online: true`; kdyby přepisovaly i tohle, výpadek by se sám umazal —
// a s keepalive níž by se umazával spolehlivě každou čtvrthodinu.
function noteRelayPoll(key) {
  const zive = (state.devices[key] || {}).online === true;
  relayBadSince[key] = zive ? 0 : (relayBadSince[key] || Date.now());
}

// Seznam sledovaných věcí. `badSince` = odkdy je zdroj mimo (0 = v pořádku); výpadek
// se hlásí, až když to trvá celých OUTAGE_MS, takže jeden vynechaný dotaz nic nespustí.
// Zdroj bez razítka (ještě nikdy nic nedodal, nebo o razítko přišel) není „mimo od
// startu serveru" — to by po patnácté minutě běhu hlásilo výpadek okamžitě. Počítá se
// od chvíle, kdy si toho appka všimla.
const unknownSince = {};

function outageSources() {
  const now = Date.now();
  const ms = ts => (typeof ts === 'number' ? ts : (ts ? new Date(ts).getTime() : 0));
  const podle = (key, ts) => {
    const t = ms(ts);
    if (t) { unknownSince[key] = 0; return t; }
    if (!unknownSince[key]) unknownSince[key] = now;
    return unknownSince[key];
  };
  const src = [];

  for (const key of Object.keys(DEVICES)) {
    const d = state.devices[key] || {};
    src.push({
      key: 'rele_' + key,
      label: `${DEVICE_LABELS[key]} (relé)`,
      on: !!(DEVICES[key].serverUri && DEVICES[key].deviceId),
      rele: true,
      // Nedostupné relé, které naposledy svítilo, je něco úplně jiného než zhasnuté:
      // může topit nebo chlorovat dál a appka mu nemá jak poslat stop.
      note: d.isOn === true ? 'naposledy ZAPNUTO' : '',
      // `online` plní jen poller — kdyby se zasekl celý, příznak by zamrzl na „živé".
      // Druhá podmínka na stáří razítka takový případ pochytá.
      badSince: relayBadSince[key] || (cerstve(d.fetchedAt, OUTAGE_MS) ? 0 : podle('rele_' + key, d.fetchedAt))
    });
  }
  POOL_PM_IDS.forEach((id, i) => {
    const pm = (state.pmStatus || {})[id] || {};
    src.push({
      key: 'pm_' + id,
      label: `Měřák bazén ${i + 1}`,
      on: !!SHELLY_AUTH_KEY,
      rele: true,
      // Součet poolPowerW mlčky spadne, když jeden ze tří měřáků umře — proto se
      // hlídá každý zvlášť podle svého posledního povedeného čtení.
      badSince: pm.ok ? 0 : podle('pm_' + id, pm.at)
    });
  });

  // Ostatní integrace: `fetchedAt` si každá razítkuje JEN po povedeném dotazu, takže
  // stáří dat je poctivá míra výpadku (u Infigy se to muselo srovnat — razítkovala si ho
  // i při chybě, čímž vypadala čerstvě s daty půl hodiny starými).
  const data = [
    { key: 'solax', label: 'Solax', on: true, ts: (state.solax || {}).fetchedAt },
    { key: 'wallbox', label: 'Wallbox', on: wallboxEnabled, ts: (state.wallbox || {}).fetchedAt },
    { key: 'infigy', label: 'Infigy', on: infigyEnabled, ts: (state.infigy || {}).fetchedAt },
    { key: 'aircon', label: 'Klimatizace', on: panasonicEnabled, ts: (state.aircon || {}).fetchedAt },
    { key: 'weather', label: 'Počasí', on: !!OWM_API_KEY, ts: (state.weather || {}).fetchedAt },
    // Mlčící měřák sauny znamená, že appka neví o topení — a jistič by pak hlídal jen
    // skript v Shelly. Proto se hlásí jako každý jiný zdroj.
    { key: 'sauna', label: 'Měřák sauny', on: saunaEnabled, ts: (state.sauna || {}).fetchedAt }
  ];
  for (const s of data) src.push({ key: s.key, label: s.label, on: s.on, badSince: podle(s.key, s.ts) });

  return src;
}

// Teplotní čidla se schválně nehlídají: jsou bateriová a cloud je během spánku běžně
// hlásí jako offline. Jejich ticho se pozná jinak (SENSOR_SILENCE_LOG_MS, stav „ticho").
function checkSources() {
  const now = Date.now();
  // Po startu dáme integracím čas naběhnout, ať nehlásíme planý poplach
  if (now - SERVER_START_TS < OUTAGE_MS) return;
  const nove = [];
  for (const s of outageSources()) {
    if (!s.on) continue;
    const mimo = s.badSince > 0 && now - s.badSince >= OUTAGE_MS;
    // Zdroj zase odpovídá → vyřešit i v logu problémů. Nezávisle na outageLog, ten
    // restart serveru nepřežije a řádek by tam svítil „trvá" napořád.
    if (!s.badSince && typeof problemOk === 'function') problemOk(('log:' + s.label).slice(0, 44));
    if (mimo) {
      if (outageLog[s.key]) {
        // Výpadek pokračuje — jen posuneme konec rozsahu, nový řádek nepřibývá
        outageLog[s.key].tEnd = now;
        outageLog[s.key].open = true;
        broadcast('logUpdate', { entry: outageLog[s.key] });
      } else {
        // Řádek začíná časem, kdy výpadek začal — ne kdy jsme si ho všimli. Jinak by
        // dvacetiminutový výpadek v logu vypadal jako pětiminutový.
        outageLog[s.key] = addLog(
          s.rele ? `${s.label}: neodpovídá${s.note ? ` (${s.note})` : ''}` : `${s.label}: nedorazila data`,
          'error', s.badSince);
        // Rozsah rovnou ukazuje, jak dlouho už to trvá (řádek vznikl 15 min po začátku).
        // `open` = pořád to trvá → appka místo konce napíše „nyní".
        outageLog[s.key].tEnd = now;
        outageLog[s.key].open = true;
        broadcast('logUpdate', { entry: outageLog[s.key] });
        nove.push(s.note ? `${s.label} — ${s.note}` : s.label);
      }
    } else if (outageLog[s.key]) {
      // Konec výpadku jen uzavře rozsah — druhý řádek „zase odpovídá" k tomu netřeba
      outageLog[s.key].open = false;
      outageLog[s.key].tEnd = now;
      broadcast('logUpdate', { entry: outageLog[s.key] });
      outageLog[s.key] = null;
    }
  }
  // Návrat zdroje push neposílá — v appce je vidět hned a nemá cenu z toho dělat spam
  if (nove.length && pushEnabled) {
    const mins = Math.round(OUTAGE_MS / 60000);
    sendPushToAll(
      nove.length === 1 ? '⚠️ Výpadek dat' : `⚠️ Výpadek dat (${nove.length})`,
      `${nove.join('; ')}. ${nove.length === 1 ? 'Neodpovídá' : 'Neodpovídají'} přes ${mins} min, automatika může jet naslepo.`,
      { log: false }   // červené řádky výš už to říkají podrobněji
    );
  }
}

// ---------- Udržovací ON, aby časovač v relé nezhasl to, co má běžet ----------
// V Shelly relé je nastavené automatické vypnutí. To je jediná pojistka, která funguje
// i bez sítě: relé odpojené od wifi se vypne samo a nemůže se opakovat solinátor běžící
// deset hodin. Aby to nekazilo normální dlouhý běh, posíláme zapnutému relé ON znovu —
// každý ON ten časovač v relé natáhne od začátku. Relé už zapnuté je, takže se nic
// nerozepne: žádné cvaknutí OFF/ON, žádný záznam do logu, běh se nepřeruší.
// POZOR: tohle číslo musí odpovídat tomu, co je nastavené v samotných relé. Je to ta
// kratší z hodnot (bazén a bojler 15 min, solinátor smí mít delší) — podle ní se počítá,
// jak často se udržovací ON posílá.
const RELAY_AUTO_OFF_MS = 15 * 60 * 1000;
const KEEPALIVE_KEYS = ['solinator', 'pool', 'shelly'];
// Čtyři pokusy, než časovač v relé doběhne: tři ztracené povely za sebou (zaseknutý
// cloud) běh ještě neshodí. Kratší časovač v relé = častější udržovací ON.
const KEEPALIVE_MS = Math.round(RELAY_AUTO_OFF_MS / 4);
const KEEPALIVE_QUIET_MS = 60 * 1000;   // po čerstvém povelu chvíli mlčíme (závod s ručním OFF)
// key -> { turn, at }: co appka relé naposledy poručila a kdy. Směr je podstatný —
// relé, kterému jsme řekli „vypni" a ono drží (ztracený povel, zaseknutý cloud), nesmí
// dostávat udržovací ON: natahoval by mu ten časovač a appka by tak držela naživu
// zrovna to, co chce vypnout.
const lastCmd = {};
function noteCmd(key, turn) { lastCmd[key] = { turn, at: Date.now() }; }

// ---------- Běží to relé teď? ----------
// Odpojené relé cloud pořád obslouží: vrátí `online:false` a k tomu POSLEDNÍ ZNÁMÝ
// stav, a razítko `fetchedAt` je přitom čerstvé (ptali jsme se právě teď). Brát to
// jako pravdu znamenalo, že relé, které naposledy svítilo, si navěky připisovalo dobu
// běhu a pruh na časové ose — solinátor si tak uměl propálit celý denní rozpočet
// hodin, aniž by chloroval. Opačný extrém (spadlý dotaz → hned nula) je taky lež:
// relé má napájení dál a doopravdy běží, dokud mu nedoběhne vlastní časovač.
// Rozhoduje proto tvrdý časovač v relé: nejpozději RELAY_AUTO_OFF_MS po posledním
// ÚSPĚŠNĚ odeslaném ON zhasne samo. `noteCmd` se volá až po úspěšném setShellyState,
// takže `lastCmd` je přesně to „naposledy odesláno".
function releZname(key) {
  const d = state.devices[key];
  return !!d && d.online === true && (d.isOn === true || d.isOn === false) && cerstve(d.fetchedAt);
}
// Dokdy nejpozději může relé běžet bez dalšího ON. 0 = nevíme o žádném ON.
// Relé bez časovače vypnutí: u nich se z posledního ON nedá odhadnout, kdy zhasne
const RELE_BEZ_AUTO_OFF = ['tvMiky', 'tvElenka'];
function releDobehDo(key) {
  if (RELE_BEZ_AUTO_OFF.includes(key)) return 0;
  const cmd = lastCmd[key];
  return cmd && cmd.turn === 'on' ? cmd.at + RELAY_AUTO_OFF_MS : 0;
}
function releBezi(key, at = Date.now()) {
  if (releZname(key)) return state.devices[key].isOn === true;
  return at < releDobehDo(key);
}

async function sendKeepalive() {
  for (const key of KEEPALIVE_KEYS) {
    const dev = DEVICES[key];
    if (!dev || !dev.serverUri || !dev.deviceId) continue;
    const d = state.devices[key] || {};
    const cmd = lastCmd[key];
    if (d.isOn !== true) continue;        // co neběží, není co udržovat
    // Sauna topí → bazén a solinátor mají být dole. Udržovací ON by křísil zrovna
    // to, co před chvílí shodil skript v Shelly (appka o tom ví až za dvě minuty).
    if (saunaBlokuje() && (key === 'pool' || key === 'solinator')) continue;
    if (cmd && cmd.turn === 'off') continue;  // řekli jsme „vypni" → ať dojede na svůj časovač
    if (d.online === false) continue;     // odpojenému relé nemá smysl posílat nic
    if (Date.now() - ((cmd && cmd.at) || 0) < KEEPALIVE_QUIET_MS) continue;
    try {
      await setShellyState(dev.serverUri, dev.deviceId, 'on');
      noteCmd(key, 'on');
    } catch {
      // Nedostupnost nahlásí checkSources, tady se mlčky zkusí příště znovu
    }
    // POZOR: schválně se nesahá na state.devices[key] — ani na `online`, ani na `isOn`.
    // Optimistické „online: true" by tomuhle relé každou čtvrthodinu smazalo výpadek.
  }
}

// Hlídače pouštíme po 5 min (garáž si musí doptat TaHomu, proto ne častěji)
setTimeout(() => { checkGarageOpen(); checkSources(); }, 60000);
setInterval(() => { checkGarageOpen(); checkSources(); }, 5 * 60 * 1000);
scheduleEvery(sendKeepalive, KEEPALIVE_MS, 90000);   // 90 s po startu, pak čtvrtina časovače v relé

// ---------- Oběhové čerpadlo: rozvrh ----------
// Čerpadlo jezdí v pevných oknech, pracovní dny a víkend zvlášť. Typ dne rozhoduje
// jen kalendář — přepínač pracovní den/víkend od wallboxu se tu schválně nepoužívá,
// ať je čerpadlo na autě nezávislé.
//
// HLAVNÍ PAST: relé má vlastní auto-off po 15 minutách, ale nejkratší okno je 45.
// Jedno ON by tedy nestačilo a čerpadlo by se v 6:30 zavřelo samo. Uvnitř okna se
// proto ON posílá dokola — každý další natáhne časovač v relé od začátku a nic
// necvakne, protože relé už zapnuté je (totéž dělá sendKeepalive). Auto-off tím
// zůstává pojistkou, která funguje i bez sítě: když spadne server nebo wifi,
// čerpadlo se do čtvrt hodiny zavře.
//
// Do KEEPALIVE_KEYS ale čerpadlo nepatří ani teď: tam by se držel nažhavený
// i RUČNÍ ON, který má naopak doběhnout na svých 15 minut. Udržovací ON se posílá
// jen uvnitř okna a jen z rozvrhu.
const OBEH_ROZVRH = {
  pracovni: [['06:15', '07:15'], ['18:45', '19:30']],
  vikend:   [['18:30', '19:30']]
};
// Vlastní tik po minutě. Automatika přebytků jede po pěti minutách a okraje jako
// 6:15 by rozmazala až o pět minut. Tik je levný — Shelly se volá jen při změně
// nebo po uplynutí klidové doby.
const OBEH_TICK_MS = 60 * 1000;
// Jak často se uvnitř okna připomíná ON. Čtvrtina časovače v relé, stejně jako
// u ostatních relé — musí to zůstat výrazně pod RELAY_AUTO_OFF_MS.
const OBEH_KEEPALIVE_MS = Math.round(RELAY_AUTO_OFF_MS / 4);

const naMinuty = hhmm => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

function obehPracovniDen(at = Date.now()) {
  const den = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Prague', weekday: 'short' }).format(at);
  return den !== 'Sat' && den !== 'Sun';
}

// Okno je zleva uzavřené, zprava otevřené: v 7:15 už neběží, takže „6:15–7:15"
// je přesně hodina.
function obehOknoNyni(at = Date.now()) {
  const okna = OBEH_ROZVRH[obehPracovniDen(at) ? 'pracovni' : 'vikend'];
  const p = pragueTime(at);
  const ted = p.hour * 60 + p.minute;
  for (const [od, do_] of okna) {
    if (ted >= naMinuty(od) && ted < naMinuty(do_)) return `${od}–${do_}`;
  }
  return null;
}

let obehOkno = null;          // okno, ve kterém jsme byli minulý tik (kvůli hranám)
let obehKeepaliveAt = 0;      // kdy naposledy odešlo připomenutí ON
let obehOknoPreskoc = null;   // okno zrušené zamčením domu — do jeho konce se nezapíná

// Zamčení domu (zkratka iPhonu): běžící okno rozvrhu se dnes už nedojede.
// Další okno jede normálně — mezi okny se přeskočení samo zapomene.
function obehOknoPreskocit(now = Date.now()) {
  obehOknoPreskoc = obehOknoNyni(now);
  return obehOknoPreskoc;
}

// Připomenutí ON jde NÍZKOU CESTOU, ne přes autoSet: logAutoSet počítá opakování
// a po pár cyklech by začal hlásit „opakovaně" a plnil log. Stav relé se schválně
// nepřepisuje — optimistické „online: true" by každou čtvrthodinu smazalo výpadek.
async function obehPripomenON(now) {
  if (now - obehKeepaliveAt < OBEH_KEEPALIVE_MS) return;
  const dev = DEVICES.obeh;
  if (!dev.serverUri || !dev.deviceId) return;
  obehKeepaliveAt = now;
  try {
    await setShellyState(dev.serverUri, dev.deviceId, 'on');
    noteCmd('obeh', 'on');
  } catch {
    // Nedostupnost hlásí checkSources; tady se mlčky zkusí příští tik
  }
}

// Při saunování se protáčí: od chvíle, kdy je sauna nahřátá, 10 min zapnuto a
// 10 min vypnuto dokola — dokud platí to, co drží ložnici otevřenou: kamna nebo
// světlo v sauně zapnuté, a pak ještě SAUNA_LOZNICE_MIN minut. 10 min je pod
// časovačem relé (15 min), takže se ON nemusí připomínat.
const OBEH_SAUNA_FAZE_MS = 10 * 60000;
let obehSaunaFaze = null;       // co naposledy poslalo protáčení: 'on' | 'off' | null

// → 'on' | 'off' (co má čerpadlo teď dělat kvůli sauně), nebo null (sauna nic nechce)
function obehSaunaChce(now = Date.now()) {
  const r = state.saunaRelace;
  if (!r || !r.nahrataAt || r.nahrataAt < (r.od || 0)) return null;
  const aktivni = saunaAktivni(state.huum);
  const dobiha = !aktivni && !!r.konec && now < r.konec + (state.saunaPoMin || SAUNA_LOZNICE_MIN) * 60000;
  if (!aktivni && !dobiha) return null;
  return Math.floor((now - r.nahrataAt) / OBEH_SAUNA_FAZE_MS) % 2 === 0 ? 'on' : 'off';
}

// Povel jen na hraně fáze — mezi hranami se relé nechá být
async function obehSaunaTik(chce) {
  if (chce === obehSaunaFaze) return;
  const pred = obehSaunaFaze;
  obehSaunaFaze = chce;
  if (chce === 'on') {
    await autoSet('obeh', 'on', 'sauna — protáčení', { force: true, tichy: true });
  } else if ((chce === 'off' || pred === 'on') && !manualHeld('obeh')) {
    // Jednotlivé cykly se do Logu nepíšou; konec protáčení ano (jeden řádek)
    await autoSet('obeh', 'off', chce ? 'sauna — pauza' : 'konec saunování', { force: true, tichy: !!chce });
  }
}

async function runObehSchedule(now = Date.now()) {
  // Hlavní vypínač automatiky platí i tady. Okno se zapomene, takže po zapnutí
  // automatiky uprostřed okna naskočí náběžná hrana a čerpadlo se rozjede.
  // „Nejsme doma" stejně: teplou vodu nikdo nepotřebuje, vypnutí drží enforceAway.
  if (!autoRunning() || awayActive(now)) {
    obehOkno = null;
    return;
  }
  const oknoRozvrh = obehOknoNyni(now);
  if (oknoRozvrh !== obehOknoPreskoc) obehOknoPreskoc = null;
  const okno = obehOknoPreskoc ? null : oknoRozvrh;
  // Okno rozvrhu má přednost; protáčení kvůli sauně jede mimo něj
  const sauna = okno ? null : obehSaunaChce(now);
  if (okno && okno !== obehOkno) {
    // Náběžná hrana. `force` je schválně: rozvrh je nastavení uživatele, ne
    // konkurenční automatika, a ruční odklad by mu jinak okno sebral.
    obehKeepaliveAt = now;
    await autoSet('obeh', 'on', `rozvrh ${okno}`, { force: true });
  } else if (okno) {
    await obehPripomenON(now);
  } else if (obehOkno && !sauna) {
    // Sestupná hrana. Kdo zmáčkl ON na konci okna, má dostat svých 15 minut —
    // vypnutí o minutu později by bylo horší než nic. Při sauně rozhodne protáčení.
    if (!manualHeld('obeh')) await autoSet('obeh', 'off', `konec rozvrhu ${obehOkno}`, { force: true });
  }
  if (okno) obehSaunaFaze = null;          // po okně se fáze sauny pošle znovu
  else await obehSaunaTik(sauna);
  obehOkno = okno;
}

scheduleEvery(() => { runObehSchedule().catch(() => {}); }, OBEH_TICK_MS, 45000);

// ---------- Televize dětí: rozvrh ----------
// Dřív ho měla každá televize ve svém Shelly (aplikace Shelly → Schedule). Teď ho
// řídí appka: pravidla „ve dny X v HH:MM zapni/vypni", stejně jako v Shelly, a
// nastavují se v Log/Nastavení. V Shelly se pak plán vypne (aktualizace firmwaru
// tam zůstává). Elenka Shelly zatím nemá — její pravidla jdou uložit, ale spouštět
// se začnou, až bude relé (TV_ELENKA_DEVICE_ID).
// Dny: 1 = pondělí … 7 = neděle.
const TV_DETI = [
  { klic: 'miky', jmeno: 'Miky', rele: 'tvMiky' },
  { klic: 'elenka', jmeno: 'Elenka', rele: 'tvElenka' }
];
// Výchozí = to, co bylo v Mikyho Shelly (11/2026)
const TV_ROZVRH_VYCHOZI = {
  miky: [
    { dny: [1, 2, 3, 4, 5], cas: '07:30', akce: 'on', zap: true },
    { dny: [1, 2, 3, 4, 5], cas: '20:00', akce: 'off', zap: true },
    { dny: [6, 7], cas: '06:30', akce: 'on', zap: true },
    { dny: [6, 7], cas: '22:00', akce: 'off', zap: true }
  ],
  elenka: []
};
const TV_ROZVRH_MAX = 20;          // pravidel na jednu televizi
const TV_TIK_MS = 60 * 1000;
const TV_DOHANI_MIN = 10;          // výpadek tiku do 10 min se dožene, delší ne

// null = nic neuloženo → výchozí. Vrací vždy kopii.
function tvRozvrhData() {
  return JSON.parse(JSON.stringify(state.tvRozvrh || TV_ROZVRH_VYCHOZI));
}

// Kontrola toho, co přijde z appky nebo ze zálohy → { rozvrh } nebo { chyba }
function tvRozvrhOver(vstup) {
  if (!vstup || typeof vstup !== 'object' || Array.isArray(vstup)) return { chyba: 'Chybí rozvrh.' };
  const out = {};
  for (const { klic, jmeno } of TV_DETI) {
    const pravidla = vstup[klic] === undefined ? [] : vstup[klic];
    if (!Array.isArray(pravidla)) return { chyba: `${jmeno}: rozvrh musí být seznam.` };
    if (pravidla.length > TV_ROZVRH_MAX) return { chyba: `${jmeno}: nejvýš ${TV_ROZVRH_MAX} pravidel.` };
    out[klic] = [];
    for (const p of pravidla) {
      if (!p || typeof p !== 'object') return { chyba: `${jmeno}: špatné pravidlo.` };
      if (!validTimerTime(p.cas)) return { chyba: `${jmeno}: špatný čas „${p.cas}".` };
      if (p.akce !== 'on' && p.akce !== 'off') return { chyba: `${jmeno}: akce musí být zapnout nebo vypnout.` };
      const dny = Array.isArray(p.dny) ? [...new Set(p.dny.map(Number))].filter(d => Number.isInteger(d) && d >= 1 && d <= 7).sort() : [];
      if (!dny.length) return { chyba: `${jmeno} ${p.cas}: vyber aspoň jeden den.` };
      out[klic].push({ dny, cas: p.cas, akce: p.akce, zap: p.zap !== false });
    }
    out[klic].sort((a, b) => a.cas.localeCompare(b.cas) || a.dny[0] - b.dny[0]);
  }
  return { rozvrh: out };
}

function tvRozvrhPayload() {
  return {
    rozvrh: tvRozvrhData(),
    deti: TV_DETI.map(t => ({ klic: t.klic, jmeno: t.jmeno, rele: t.rele, pripojeno: !!DEVICES[t.rele] }))
  };
}

// Den v týdnu (1 = Po … 7 = Ne) a HH:MM v Praze
const TV_DNY_EN = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
function tvPrahaMinuta(at) {
  const den = TV_DNY_EN[new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Prague', weekday: 'short' }).format(at)];
  const p = pragueTime(at);
  return { den, cas: String(p.hour).padStart(2, '0') + ':' + String(p.minute).padStart(2, '0') };
}

// Pravidla, jejichž čas padl do (od, do] — po minutách, nejvýš TV_DOHANI_MIN zpátky.
// Vrací [{ dite, pravidlo }] v časovém pořadí; nepřipojené televize vynechá.
function tvRozvrhSplatne(od, do_, rozvrh = tvRozvrhData()) {
  const out = [];
  const MIN = 60000;
  let t = Math.max(Math.floor(od / MIN) * MIN + MIN, Math.floor(do_ / MIN) * MIN - (TV_DOHANI_MIN - 1) * MIN);
  for (; t <= do_; t += MIN) {
    const { den, cas } = tvPrahaMinuta(t);
    for (const dite of TV_DETI) {
      if (!DEVICES[dite.rele]) continue;
      for (const p of rozvrh[dite.klic] || []) {
        if (p.zap && p.cas === cas && p.dny.includes(den)) out.push({ dite, pravidlo: p });
      }
    }
  }
  return out;
}

let tvTikPosledni = 0;   // 0 = první tik po startu: nic zpětně nedohánět
async function runTvRozvrh(now = Date.now()) {
  const od = tvTikPosledni || now;
  tvTikPosledni = now;
  // Hlavní vypínač automatiky platí i tady; „nejsme doma" nic nezapíná
  if (!autoRunning()) return;
  for (const { dite, pravidlo } of tvRozvrhSplatne(od, now)) {
    if (pravidlo.akce === 'on' && awayActive(now)) continue;
    // `force`: rozvrh je nastavení od člověka, ruční odklad mu nemá sebrat vypnutí
    await autoSet(dite.rele, pravidlo.akce, `rozvrh televize ${pravidlo.cas}`, { force: true });
  }
}

scheduleEvery(() => { runTvRozvrh().catch(() => {}); }, TV_TIK_MS, 50000);

app.post('/api/tv-rozvrh', (req, res) => {
  if (!requireAuth(req, res)) return;
  const o = tvRozvrhOver(req.body && req.body.rozvrh);
  if (o.chyba) return res.status(400).json({ error: o.chyba });
  state.tvRozvrh = o.rozvrh;
  addLog('Rozvrh televize dětí uložen');
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  const p = tvRozvrhPayload();
  broadcast('tvRozvrh', p);
  res.json(p);
});

// Záloha: bere se jen platný rozvrh; neplatný nechá to, co je
app.post('/api/tv-rozvrh/restore', (req, res) => {
  const o = tvRozvrhOver(req.body && req.body.rozvrh);
  if (!o.chyba) {
    state.tvRozvrh = o.rozvrh;
    broadcast('tvRozvrh', tvRozvrhPayload());
  }
  res.json({ ok: !o.chyba });
});

// ---------- Automatika přebytků (nahrazuje skripty v Shelly aplikaci) ----------

const OWM_API_KEY = process.env.OWM_API_KEY;
// Na západu slunce visí vypínání bazénu i solinátoru, takže po přenosu appky jinam
// se souřadnice musí dát změnit. Výchozí hodnoty = původní místo.
const WEATHER_LAT = Number(process.env.WEATHER_LAT) || 49.765;
const WEATHER_LON = Number(process.env.WEATHER_LON) || 14.688;
const AUTOMATION_INTERVAL_MS = 5 * 60 * 1000;

// Bazén: spíná při velkém přebytku (přetok do sítě + nabíjení baterie)
const POOL_ON_THRESHOLD_W = 1850;
const POOL_OFF_THRESHOLD_W = -200;
const POOL_MIN_RUN_MS = 30 * 60 * 1000;

// Filtrace musí odběhnout svoje bez ohledu na počasí. Když do 13:00 nevyjde z přebytku
// aspoň POOL_MIN_DAILY_MS, appka bazén ve 13:00 pustí natvrdo a nechá ho běžet, dokud
// deficit nedožene — nejdéle do 15:00 (okno je přesně tak dlouhé jako celý denní cíl).
// Přebíjí to přebytkovou logiku i SOC prahy. NEpřebíjí ruční OFF (ten drží svých 30 min)
// a už vůbec ne saunu — jistič má přednost před vším.
const POOL_MIN_DAILY_MS = 2 * 3600000;
const POOL_GUARANTEE_FROM_HOUR = 13;
const POOL_GUARANTEE_TO_HOUR = 15;

// Auto má přednost, ale rezervujeme mu headroom (do 3,4 kW) JEN když se reálně rozjíždí
// (přidává výkon oproti minule). Když jede ustáleně, klesá nebo stojí, rezerva = 0 —
// takže bazén/bojler dostanou přebytek NAD tím, co si auto reálně bere, a neblokujeme je
// zbytečně, když auto víc nechce (např. dobíjí na 1,4 kW a už se nerozjede). Volá se
// 1× za automatický cyklus (jinak by se wbPrevDraw přepsal mezi bazénem a bojlerem).
const CAR_MAX_KW = 3.4;
let wbPrevDraw = 0;
function carReserveW() {
  const st = state.wallbox && typeof state.wallbox.status === 'number' ? state.wallbox.status : null;
  if (st !== 1 && st !== 2) { wbPrevDraw = 0; return 0; } // odpojeno/dokončeno → bez rezervy
  const draw = (state.infigy && typeof state.infigy.wbPower === 'number')
    ? state.infigy.wbPower
    : (state.wallbox && typeof state.wallbox.power === 'number' ? state.wallbox.power / 1000 : 0);
  const ramping = draw > wbPrevDraw + 0.3; // auto ještě přidává výkon (rozjíždí se)
  wbPrevDraw = draw;
  return ramping ? Math.round(Math.max(0, CAR_MAX_KW - draw) * 1000) : 0;
}

const poolAuto = { overCount: 0, underCount: 0, lastOnTime: 0 };
// ---------- Solinátor: denní rozpočet hodin ----------
// Místo spouštění v přesné hodiny (kde se pravidlo při jakékoli překážce ztratilo)
// si appka počítá, kolik hodin má solinátor za den celkem odběhnout, a podle toho
// ho sama zapíná i vypíná. Boost i přenos do dalšího dne jsou pak jen číslo navíc.
const SOLINATOR_START_HOUR = 11;              // dřív nezapínáme
const HARD_OFF_HOUR = 20;                     // záložní mez, když není počasí (jinak západ − 1 h)
const SOLINATOR_BASE_MS = 1 * 3600000;        // základ každý den
const SOLINATOR_BONUS_WARM_MS = 1 * 3600000;  // + nad 20 °C
const SOLINATOR_BONUS_HOT_MS = 2 * 3600000;   // + nad 25 °C (celkem, ne navíc k teplému)
const SOLINATOR_MAX_MS = 8 * 3600000;         // strop ručního boostu (tlačítka po hodině)
// Strop přenosu na další den, na obě strany (dluh i namačkané ubrání). Musí být tak
// nízko, aby se denní cíl (1 + 2 + dluh = 6 h) vešel do okna 11:00 → západ − 1 h
// (v létě ~7,5 h). Jinak zůstane nesplněný zbytek i po dokonalém dni, přenese se,
// a dluh se donekonečna obnovuje sám.
const SOLINATOR_CARRY_MAX_MS = 3 * 3600000;
// Strop zákazu: −1 den se dá namačkat, ale dál než tři dny dopředu ne
const SOLINATOR_DISABLE_MAX_MS = 3 * 24 * 3600000;

// Kolik z boostMs je přenos ze včerejška (zbytek je namačkaný ručně). Ořez drží obě
// čísla v jednom směru, aby rozpis v appce vždycky sedl i po opačném stisku.
function solinatorCarryPart(boostMs, carryMs) {
  return boostMs >= 0
    ? Math.min(Math.max(carryMs, 0), boostMs)
    : Math.max(Math.min(carryMs, 0), boostMs);
}

// Čas (a datum, když nejde o dnešek) v pražském čase — do logu a hlášek
function fmtPragueTime(ts) {
  return new Date(ts).toLocaleString('cs-CZ', {
    timeZone: 'Europe/Prague', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

function fmtDur(ms) {
  const m = Math.round(ms / 60000);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}:${String(m % 60).padStart(2, '0')}` : `${m} min`;
}

// Kolik má solinátor dnes celkem odběhnout. boostMs může být i záporný (tlačítko −1 h
// ubírá i ze základu a přirážky), pod nulu ale cíl nikdy nejde.
function solinatorRawTargetMs() {
  return SOLINATOR_BASE_MS + state.solinator.bonusMs + state.solinator.boostMs;
}
function solinatorTargetMs() {
  return Math.max(0, solinatorRawTargetMs());
}

// O kolik se tlačítky ubralo víc, než dnešek unesl (záporné číslo, jinak 0). Tohle jediné
// se přenáší na další den — dokud má dnešek z čeho ubírat, minus zůstane na něm.
function solinatorOverdraftMs() {
  return Math.min(0, solinatorRawTargetMs());
}

// Po restartu je počítadlo doby běhu na nule a pravdu má telefon — vrátí ji přes
// /api/runtime/restore, jakmile se appka připojí. Do té doby solinátor NEZAPÍNÁME:
// jinak po každém nasazení odběhne celý rozpočet znovu (a appka přitom ukazuje správné
// číslo, protože bere vyšší ze serveru a telefonu — pak to vypadá jako „hotovo, a přesto
// jede"). Vypínat se smí pořád. Čeká se nejvýš čtvrt hodiny, ať se chlorování nezasekne,
// když je appka celý den zavřená.
const RUNTIME_CATCHUP_MS = 15 * 60 * 1000;
let runtimeCatchupDone = false;
let catchupLogged = false;
function runtimeKnown() {
  // Server nastartoval před otevřením okna? Pak je nula pravdivá a čekat není na co.
  // (Počítá se až tady, ne při načtení souboru — pragueTime je o kus níž.)
  if (!runtimeCatchupDone && pragueTime(SERVER_START_TS).hour < SOLINATOR_START_HOUR) {
    runtimeCatchupDone = true;
  }
  return runtimeCatchupDone || Date.now() - SERVER_START_TS > RUNTIME_CATCHUP_MS;
}

// Kolik dnes už odběhl (měří updateRuntimes, nuluje se o pražské půlnoci)
function solinatorRanMs() {
  return (state.runtime && state.runtime.ms && state.runtime.ms.solinator) || 0;
}

// Kolik z dnešního boostu je opravdu namačkané dnes. Zbytek přišel přenosem ze
// včerejška a znova se přenášet nesmí, jinak by jeden stisk putoval dopředu napořád.
function solinatorManualBoostMs() {
  const s = state.solinator;
  return s.boostMs - solinatorCarryPart(s.boostMs, s.carryMs);
}

// Přelom dne: teplotní bonus se nuluje a dopředu jde jen to, co se ručně namačkalo.
// Kladný směr: **nevyužitý boost**. Co nedoběhl základ ani přirážka za teplotu,
// propadá — jinak by se dluh dělal sám ve dnech, kdy se nic nemačkalo (mraky, vypnuté
// relé, restart serveru, po kterém je odběhnutý čas chvíli nula).
// Záporný směr: namačkané ubrání, které dnešek neunesl — kdo večer zmáčkne −2 h, chce
// míň chlorovat i zítra.
// Při aktivním zákazu se nepřenáší nic — „nechloruj" nemá vyrábět dluh.
// Používá to přelom dne i odhad na zítřek, jen s jiným „nedoběhnutým zbytkem"
// (skutečným vs. očekávaným), ať se ta dvě místa nerozejdou. Kladný i záporný případ
// najednou nastat nemůže: když se přeubralo, je dnešní cíl nula a není co nedoběhnout.
function solinatorCarryFor(unmet, disabled) {
  if (disabled) return 0;
  const over = solinatorOverdraftMs();
  if (over < 0) return Math.max(-SOLINATOR_CARRY_MAX_MS, over);
  const boost = Math.max(0, solinatorManualBoostMs());
  return Math.min(SOLINATOR_CARRY_MAX_MS, Math.max(0, Math.min(unmet, boost)));
}

// Kolik solinátor odběhl VČERA. Past: počítadlo nuluje updateRuntimes z polleru (po
// 2 min), kdežto přelom dne řeší automatika (po 5 min) — kdo bude o půlnoci první, je
// věc fáze obou intervalů. Když je první poller, ukazuje živé počítadlo nulu, včerejšek
// se tváří jako vůbec neodběhnutý a přenesl by se celý boost, i když se celý vyčerpal.
// Po přelomu proto bereme včerejší snapshot z runtime. Když chybí (čerstvá instalace),
// vrátíme null a nepřenáší se nic — radši nic než vymyšlený dluh.
function solinatorRanYesterdayMs(today) {
  if (state.runtime.date !== today) return solinatorRanMs();   // počítadlo ještě drží včerejšek
  const y = state.runtime.yesterday;
  return y && y.ms && typeof y.ms.solinator === 'number' ? y.ms.solinator : null;
}

function solinatorRollDay(today) {
  if (state.solinator.date === today) return;
  if (state.solinator.date) {
    const ranVcera = solinatorRanYesterdayMs(today);
    const unmet = ranVcera === null ? 0 : Math.max(0, solinatorTargetMs() - ranVcera);
    const disabled = Date.now() < state.solinator.disabledUntil;
    const carry = solinatorCarryFor(unmet, disabled);
    state.solinator.boostMs = carry;
    state.solinator.carryMs = carry;   // kolik z boostMs je přenos (jen pro rozpis)
    // Přenos ani dluh se do logu nepíšou — celý rozpis je vidět na stránce Asistent
  }
  state.solinator.date = today;
  state.solinator.bonusMs = 0;
  state.solinator.bonusTempC = null;
  state.solinator.bonusSrc = null;
  state.solinator.bonusFloored = false;
}

// Zimní přelom dne: den se jen přepíše, nic se nepřenáší a nikde se o tom nepíše.
// Po návratu ze zimy tak solinátor začíná s čistým štítem.
function solinatorFreezeDay(today) {
  const s = state.solinator;
  if (s.date === today && !s.bonusMs && !s.boostMs && !s.carryMs) return;
  s.date = today;
  s.bonusMs = 0;
  s.bonusTempC = null;
  s.bonusSrc = null;
  s.bonusFloored = false;
  s.boostMs = 0;
  s.carryMs = 0;
  broadcastSolinator();
}

// Odhad, kolik solinátor pojede zítra — ať je po stisku boostu hned vidět, co to
// s dalším dnem udělá. Přenos se počítá stejným pravidlem jako o půlnoci, jen
// s odhadem, kolik se do konce dnešního okna ještě stihne odběhnout.
// (Přechody letního času posunou hranice o hodinu; na odhad to nevadí.)
function solinatorPlan() {
  const now = Date.now();
  const prague = pragueTime();
  const minutesIn = prague.hour * 3600000 + prague.minute * 60000;
  const hoursMs = h => h * 3600000;

  // Konec dnešního okna: hodina před západem, bez počasí záložní HARD_OFF_HOUR
  const sunset = state.weather && typeof state.weather.sunsetMs === 'number' ? state.weather.sunsetMs : null;
  const cutoff = sunset !== null ? sunset - hoursMs(1) : now - minutesIn + hoursMs(HARD_OFF_HOUR);
  const start = Math.max(now, now - minutesIn + hoursMs(SOLINATOR_START_HOUR));
  const windowLeft = Math.max(0, cutoff - start);

  const target = solinatorTargetMs();
  const ran = solinatorRanMs();
  const expectedRan = ran + Math.min(Math.max(0, target - ran), windowLeft);
  const carryMs = solinatorCarryFor(target - expectedRan, now < state.solinator.disabledUntil);

  const maxTempC = forecastTomorrowTemp();
  const bonusMs = maxTempC === null ? null
    : (maxTempC > 25 ? SOLINATOR_BONUS_HOT_MS : (maxTempC > 20 ? SOLINATOR_BONUS_WARM_MS : 0));

  // Zákaz platný ještě zítra v poledne = zítra se neběží vůbec
  const disabled = state.solinator.disabledUntil > now - minutesIn + hoursMs(24 + SOLINATOR_START_HOUR);
  const targetMs = disabled ? 0 : Math.max(0, SOLINATOR_BASE_MS + (bonusMs || 0) + carryMs);

  return { date: pragueDateString(now + hoursMs(24)), targetMs, bonusMs, carryMs, maxTempC, disabled };
}

// ---------- Korekce prahů podle předpovědi výroby (Infigy SP_FORECAST_PV) ----------
// Neptáme se „kolik se dnes ještě vyrobí" (to večer klesá k nule i po skvělém dni),
// ale „kolik zbyde, až se nabije baterie" — to se samo přizpůsobuje denní době:
//   volny = (odhad výroby − už vyrobeno) − (kolik chybí do plné baterie)
// Silný den → pustíme bazén/bojler dřív. Slabý den → přednost má nabití baterie.
const BATTERY_KWH = Number(process.env.BATTERY_KWH) || 11.6;
const FC_STRONG_KWH = 15;   // volný přebytek nad tímto = silný den
const FC_WEAK_KWH = 5;      // volný přebytek pod tímto = slabý den
const FC_SOC_NO_TIGHTEN = 85; // nad tímto SOC už neutahujeme (baterie je skoro plná)

// Vrátí { band, volny } — band: 'strong' | 'weak' | null (normální/bez dat)
function forecastBand(soc) {
  const forecast = state.infigy && typeof state.infigy.forecastPv === 'number' ? state.infigy.forecastPv : null;
  const produced = state.solax && typeof state.solax.yieldToday === 'number' ? state.solax.yieldToday : null;
  if (forecast === null || produced === null || typeof soc !== 'number') return { band: null, volny: null };
  const zbyva = forecast - produced;                       // kolik se dnes ještě vyrobí (kWh)
  const potreba = ((100 - soc) / 100) * BATTERY_KWH;       // kolik chybí do plné baterie (kWh)
  const volny = Math.round((zbyva - potreba) * 10) / 10;   // co zbyde na bojler a bazén
  if (volny >= FC_STRONG_KWH) return { band: 'strong', volny };
  // Utahujeme jen když má baterie ještě co dohánět — u skoro plné není co chránit
  if (volny <= FC_WEAK_KWH && soc < FC_SOC_NO_TIGHTEN) return { band: 'weak', volny };
  return { band: null, volny };
}

function forecastLabel(band) {
  return band === 'strong' ? 'silný den' : (band === 'weak' ? 'slabý den' : null);
}

let weatherCache = { ts: 0, data: null };

async function fetchWeather() {
  if (!OWM_API_KEY) return null;
  // Cache 5 min — ať i venkovní teplota (a časy slunce) jsou nejvýš 5 min staré
  if (weatherCache.data && Date.now() - weatherCache.ts < 5 * 60 * 1000) {
    return weatherCache.data;
  }
  try {
    const url = `https://api.openweathermap.org/data/2.5/weather?lat=${WEATHER_LAT}&lon=${WEATHER_LON}&appid=${OWM_API_KEY}&units=metric&lang=cz`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return weatherCache.data;
    const data = await res.json();
    if (!data.sys || data.sys.sunset === undefined) return weatherCache.data;
    weatherCache = { ts: Date.now(), data };

    // Uložíme i pro zobrazení v appce (teplota venku + kdy automatika vypíná)
    const tempC = data.main && typeof data.main.temp === 'number' ? data.main.temp : null;
    // Východ slunce se ukládá kvůli rozvrhu žaluzií — západ appka používala už dřív
    state.weather = {
      tempC,
      // Vítr kvůli ztrátám sauny (stojí venku) — ochlazuje stěny víc než samotná teplota
      vitrMs: data.wind && typeof data.wind.speed === 'number' ? data.wind.speed : null,
    // Venkovní vlhkost (%) — kolem nuly ve vlhku čerpadlo namrzá a víc odtává
    vlhkostVenku: data.main && typeof data.main.humidity === 'number' ? data.main.humidity : null,
      // Srážky za hodinu — mokré stěny sauny ztrácejí víc tepla
      srazkyMm: pocasiSrazky(data),
      sunsetMs: data.sys.sunset * 1000,
      sunriseMs: typeof data.sys.sunrise === 'number' ? data.sys.sunrise * 1000 : null,
      // Pro počasí na kalendáři (ráno na iPadu)
      ...pocasiPopis(data),
      fetchedAt: new Date().toISOString()
    };
    broadcast('weather', { weather: state.weather });
    pocasiDnesObnov();

    return data;
  } catch {
    return weatherCache.data;
  }
}

// Předpověď — podle ní se nastaví dnešní čas solinátoru a odhadne zítřejší. Zajímá nás
// nejvyšší teplota v okně, kdy solinátor vůbec jezdí (11:00 → 20:00), protože přirážka
// za teplo patří k němu. Dotaz nejvýš jednou za hodinu, výpadek nevadí — pak se jede
// podle aktuální teploty jako dřív.
//
// POZOR na past: OpenWeather posílá sloty po 3 h a JEN DOPŘEDU, uplynulé z odpovědi
// zmizí. Kdybychom denní maximum skládali pokaždé znovu jen z toho, co v odpovědi je,
// scvrkávalo by se během dne samo — ráno 26 °C (slot ve 14:00), večer už jen 16 °C
// (zbylý slot ve 20:00). Proto se drží JEDNOTLIVÉ SLOTY: co v odpovědi je, se přepíše
// (budoucnost se smí revidovat), co z ní vypadlo, si podrží poslední známou hodnotu.
let forecastCache = { ts: 0, slots: {} };   // 'YYYY-MM-DD' -> { '14': 26.1, '17': 24 }
// Všechny sloty předpovědi bez omezení na hodiny solinátoru — pro časovač sauny,
// který potřebuje teplotu ve chvíli zapnutí (typicky večer)
let forecastVse = [];                        // [{ ms, t }] podle času

// Teplota podle předpovědi v daném okamžiku: lineárně mezi sloty po 3 h.
// Mimo rozsah předpovědi (nebo bez ní) null.
function predpovedTeplota(ms, sloty = forecastVse) {
  if (!Array.isArray(sloty) || !sloty.length || !Number.isFinite(ms)) return null;
  for (let i = 0; i < sloty.length; i++) {
    const b = sloty[i];
    if (b.ms === ms) return b.t;
    if (b.ms > ms) {
      const a = sloty[i - 1];
      if (!a) return ms >= b.ms - 3 * 3600000 ? b.t : null;   // kousek před prvním slotem
      return a.t + (b.t - a.t) * (ms - a.ms) / (b.ms - a.ms);
    }
  }
  const z = sloty[sloty.length - 1];
  return ms <= z.ms + 3 * 3600000 ? z.t : null;
}
const FORECAST_TTL_MS = 60 * 60 * 1000;

function forecastMaxFor(dateStr) {
  const den = forecastCache.slots[dateStr];
  if (!den) return null;
  const hodnoty = Object.values(den).filter(v => typeof v === 'number');
  return hodnoty.length ? Math.max(...hodnoty) : null;
}
function forecastTodayTemp() { return forecastMaxFor(pragueDateString()); }
function forecastTomorrowTemp() { return forecastMaxFor(pragueDateString(Date.now() + 24 * 3600000)); }

async function refreshForecast() {
  if (!OWM_API_KEY) return;
  const tomorrow = pragueDateString(Date.now() + 24 * 3600000);
  // Po půlnoci se sice „dnešek" posune, ale ten už v předpovědi stejně je — hlídáme
  // jen to, aby v cache byl zítřek a aby nebyla starší než hodinu
  if (forecastCache.slots[tomorrow] !== undefined && Date.now() - forecastCache.ts < FORECAST_TTL_MS) return;
  try {
    const url = `https://api.openweathermap.org/data/2.5/forecast?lat=${WEATHER_LAT}&lon=${WEATHER_LON}&appid=${OWM_API_KEY}&units=metric`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return;
    const data = await res.json();
    if (!data || !Array.isArray(data.list)) return;
    // Staré dny zahodit, ať mapa neroste; zbytek si necháme i pro sloty mimo odpověď
    const dnes = pragueDateString();
    const slots = {};
    for (const d of Object.keys(forecastCache.slots)) {
      if (d >= dnes) slots[d] = { ...forecastCache.slots[d] };
    }
    for (const slot of data.list) {
      const t = slot && slot.main && slot.main.temp;
      if (typeof t !== 'number' || typeof slot.dt !== 'number') continue;
      const ms = slot.dt * 1000;
      const hour = pragueTime(ms).hour;
      if (hour < SOLINATOR_START_HOUR || hour > HARD_OFF_HOUR) continue;
      const d = pragueDateString(ms);
      if (d < dnes) continue;              // minulé dny nezajímají (OWM je sice neposílá)
      if (!slots[d]) slots[d] = {};
      slots[d][String(hour)] = t;
    }
    forecastCache = { ts: Date.now(), slots };
    forecastVse = data.list
      .filter(x => x && typeof x.dt === 'number' && x.main && typeof x.main.temp === 'number')
      .map(x => ({ ms: x.dt * 1000, t: x.main.temp }))
      .sort((a, b) => a.ms - b.ms);
    pocasiSlotyUloz(data.list, dnes);
    pocasiDnesObnov();
  } catch {
    // necháme starou hodnotu; když žádná není, jede se podle aktuální teploty
  }
}

// ---------- Počasí na dnešek (kalendář na iPadu) ----------
// Pocitová teplota, oblačnost a kód počasí z odpovědi OWM (aktuální i slot předpovědi)
function pocasiPopis(x) {
  const cislo = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const w = x && Array.isArray(x.weather) && x.weather[0] ? x.weather[0] : {};
  return {
    pocitC: cislo(x && x.main && x.main.feels_like),
    oblacnost: cislo(x && x.clouds && x.clouds.all),
    kod: cislo(w.id),
    noc: typeof w.icon === 'string' ? w.icon.endsWith('n') : false,
    popis: typeof w.description === 'string' ? w.description.slice(0, 60) : null
  };
}

// Sloty po 3 h pro dnešek a zítřek. Stejná past jako u teplot solinátoru: uplynulé
// sloty z odpovědi OWM mizí, tak se drží poslední známé — jinak by ráno minimum
// i ranní hodiny „ujížděly".
let pocasiSloty = {};   // 'YYYY-MM-DD' -> { '9': { t, tempC, pocitC, pop, mm, oblacnost, kod, noc } }
function pocasiSlotyUloz(list, dnes = pragueDateString()) {
  const zitra = pragueDateString(Date.parse(dnes + 'T12:00:00Z') + 24 * 3600000);
  const nove = {};
  for (const d of Object.keys(pocasiSloty)) if (d >= dnes) nove[d] = { ...pocasiSloty[d] };
  for (const slot of list || []) {
    if (!slot || typeof slot.dt !== 'number' || !slot.main || typeof slot.main.temp !== 'number') continue;
    const t = slot.dt * 1000;
    const d = pragueDateString(t);
    if (d !== dnes && d !== zitra) continue;
    const mm = ((slot.rain && slot.rain['3h']) || 0) + ((slot.snow && slot.snow['3h']) || 0);
    const p = pocasiPopis(slot);
    if (!nove[d]) nove[d] = {};
    nove[d][String(pragueTime(t).hour)] = { t, tempC: slot.main.temp, pocitC: p.pocitC,
      pop: typeof slot.pop === 'number' ? Math.round(slot.pop * 100) : null,
      mm: Math.round(mm * 10) / 10, oblacnost: p.oblacnost, kod: p.kod, noc: p.noc };
  }
  pocasiSloty = nove;
}

// → souhrn na dnešek pro appku, nebo null, když nic nevíme
function pocasiDnes(now = Date.now()) {
  const w = state.weather;
  const dnes = pragueDateString(now);
  const sloty = Object.values(pocasiSloty[dnes] || {}).sort((a, b) => a.t - b.t);
  // Během dne: následujících 24 h, přes půlnoc i ze zítřka
  const vse = Object.values(pocasiSloty).flatMap(d => Object.values(d)).sort((a, b) => a.t - b.t);
  const ted = w && typeof w.tempC === 'number'
    ? { tempC: w.tempC, pocitC: w.pocitC ?? null, oblacnost: w.oblacnost ?? null, kod: w.kod ?? null, noc: !!w.noc, popis: w.popis || null }
    : null;
  if (!ted && !sloty.length) return null;
  const teploty = sloty.map(s => s.tempC).concat(ted ? [ted.tempC] : []);
  // Od teď: i slot, který právě běží (začal před méně než 3 h), na 24 h dopředu
  const dalsi = vse.filter(s => s.t > now - 3 * 3600000 && s.t < now + 24 * 3600000);
  const srazkove = dalsi.filter(s => typeof s.pop === 'number');
  const prvni = srazkove.find(s => s.pop >= 30);
  return {
    ted,
    minC: Math.min(...teploty),
    maxC: Math.max(...teploty),
    hodiny: dalsi.slice(0, 8).map(s => ({ t: s.t, tempC: s.tempC, pop: s.pop, mm: s.mm, kod: s.kod, noc: s.noc })),
    srazky: {
      pop: srazkove.length ? Math.max(...srazkove.map(s => s.pop)) : null,
      mm: Math.round(dalsi.reduce((a, s) => a + (s.mm || 0), 0) * 10) / 10,
      od: prvni ? prvni.t : null
    },
    vychodMs: w ? w.sunriseMs || null : null,
    zapadMs: w ? w.sunsetMs || null : null,
    fetchedAt: w ? w.fetchedAt || null : null,
    zdroj: 'owm'
  };
}

// Open-Meteo stahuje přímo appka (iPad, telefon) ze své adresy: limit zdarma je na IP
// a sdílenou adresu Renderu vyčerpají cizí aplikace (429 „Daily API request limit").
// Server dodává OpenWeather jako zálohu.
function pocasiDnesObnov(now = Date.now()) {
  state.pocasiDnes = pocasiDnes(now);
  broadcast('pocasiDnes', { pocasiDnes: state.pocasiDnes });
}

// Bez zámku: nic tajného tu není (zdroj, stav, text chyby) a otevře se rovnou v prohlížeči
app.get('/api/pocasi/diagnostika', (req, res) => {
  res.json({ zdroj: state.pocasiDnes ? state.pocasiDnes.zdroj : null,
    pozn: 'Open-Meteo stahuje přímo iPad/telefon; tady je jen záloha z OpenWeather.' });
});

// Server na Renderu běží v UTC — všechny časové podmínky počítáme v Europe/Prague.
// Bez argumentu platí pro teď, s časem v ms pro ten okamžik (předpověď po slotech).
function pragueTime(at) {
  // Formátovač se vyrobí jednou: jeho založení stojí víc než samotný převod a volá se to
  // tisíckrát (souhrn topení při každém otevření appky trval kvůli tomu vteřiny)
  const f = pragueTime.f || (pragueTime.f = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Prague', hour: '2-digit', minute: '2-digit', hour12: false
  }));
  const parts = f.formatToParts(at === undefined ? new Date() : new Date(at));
  const get = type => Number(parts.find(p => p.type === type).value);
  return { hour: get('hour') % 24, minute: get('minute') };
}

function pragueDateString(at) {
  const f = pragueDateString.f || (pragueDateString.f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }));
  return f.format(at === undefined ? new Date() : new Date(at));
}

// Čas časovače HH:MM — kontroluje i rozsah. Samotný formát nestačí: „25:99" by prošlo,
// ale takový časovač by se nikdy netrefil do reálného času a tiše by nikdy nespustil.
function validTimerTime(t) {
  if (typeof t !== 'string' || !/^\d{2}:\d{2}$/.test(t)) return false;
  const [h, m] = t.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

function formatKwLog(w) {
  return (w / 1000).toFixed(1).replace('.', ',') + ' kW';
}

// Automatika posílá „on" jen když vidí vypnuto a „off" jen když vidí zapnuto, takže dva
// stejné povely po sobě vždycky znamenají, že relé neposlechlo. Log se tím dřív zaplavil
// desítkami stejných řádků — teď se zapíše první povel a pak už jen jedno upozornění,
// že zařízení nereaguje. Posílat povel se nepřestane.
const autoRepeat = new Map();   // key -> { turn, n, warned }
const AUTO_REPEAT_WARN = 6;     // ~30 min při pětiminutovém cyklu

function logAutoSet(key, turn, reason) {
  const label = DEVICE_LABELS[key];
  const word = turn === 'on' ? 'zapnuto' : 'vypnuto';
  const prev = autoRepeat.get(key);
  if (!prev || prev.turn !== turn) {
    autoRepeat.set(key, { turn, n: 1, warned: false });
    addLog(`${label}: ${word} (${reason})`);
    return;
  }
  prev.n++;
  if (prev.n >= AUTO_REPEAT_WARN && !prev.warned) {
    prev.warned = true;
    // Tohle je jediná chvíle, kdy appka VÍ, že něco nefunguje — půl hodiny marných
    // povelů. Přesně tak běžel solinátor deset hodin, tak ať se to dozvíš hned.
    sendPushToAll('⚠️ Relé nereaguje', `${label} ignoruje povel „${word}" (${prev.n}× za sebou).`);
  }
}

// Ruční zásah má na půl hodiny přednost před automatikou. Bez toho by appka zapnutí
// tlačítkem do pěti minut zase shodila (solinátor kvůli rozpočtu, bojler kvůli přebytku)
// a nedalo by se nic pustit „natruc". Po vypršení automatika převezme řízení a když
// podmínky nesedí, vypne to — proto je to jen odklad, ne trvalé vyřazení.
const MANUAL_HOLD_MS = 30 * 60 * 1000;
// Zařízení, do kterých automatika mluví — jen u nich má odklad co odkládat
const AUTOMATED_KEYS = ['shelly', 'pool', 'solinator'];

function setManualHold(key) {
  if (!state.manualHold) state.manualHold = {};
  state.manualHold[key] = Date.now() + MANUAL_HOLD_MS;
  broadcast('manualHold', { manualHold: state.manualHold });
}
function clearManualHold(key) {
  if (!state.manualHold || !state.manualHold[key]) return;
  delete state.manualHold[key];
  broadcast('manualHold', { manualHold: state.manualHold });
}
function manualHeld(key) {
  return Date.now() < ((state.manualHold || {})[key] || 0);
}

// Sauna topí → bazén i solinátor dolů, ať jistič vydrží. Je to pojistka hardwaru,
// takže přebíjí i ruční zapnutí a bazénové „+24 h" (force). Držet se to má ještě
// půl hodiny po dotopení — o to se stará saunaBlokuje().
async function enforceSaunaOff() {
  if (!saunaEnabled || !saunaBlokuje()) return;
  for (const key of ['pool', 'solinator']) {
    const d = state.devices[key];
    // I neznámý stav (poller zrovna selhal) se pošle dolů — dokud nevíme, že je
    // vypnuto, nemůžeme spoléhat, že relé neběží. Povedený povel `isOn` srovná.
    if (d && d.isOn !== false) await autoSet(key, 'off', 'sauna topí', { force: true });
  }
}

// force = tvrdá pojistka (přehřátá nádrž), kterou ruční zásah přebít nesmí
// tichy = nezapisovat do Logu (protáčení čerpadla při sauně cvaká po 10 min a Log by zaplevelilo)
async function autoSet(key, turn, reason, { force = false, tichy = false } = {}) {
  const dev = DEVICES[key];
  if (!force && manualHeld(key)) return false;   // ruční zásah drží, automatika počká
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await setShellyState(dev.serverUri, dev.deviceId, turn);
      state.devices[key] = { ...(state.devices[key] || {}), online: true, isOn: turn === 'on', fetchedAt: new Date().toISOString() };
      noteCmd(key, turn);
      broadcast('device', { key, status: devicePayload(key) });
      if (!tichy) logAutoSet(key, turn, reason);
      return true;
    } catch (err) {
      if (attempt === 0) {
        await delay(2500);
        continue;
      }
      addLog(`${DEVICE_LABELS[key]}: příkaz automatiky selhal (${err.message})`, 'error');
      return false;
    }
  }
  return false;
}

// Bazén (podle samostatného Shelly skriptu): zapíná z přetoku (2× nad 1850 W),
// vypíná 3× pod −200 W po min. 30 min běhu, s ochranou baterie podle hodiny a SOC.
async function runPoolAutomation(now, prague, weather, totalW, soc, reserveW) {
  if (isWinter()) return;                 // v zimě bazén spí (vypíná ho enforceWinterOff)
  if (saunaBlokuje()) return;             // sauna topí → drží se vypnuto (enforceSaunaOff)
  if (poolForceActive()) return;          // +24 h jede bez ohledu na přebytek, okno i SOC
  // Zaručené 2 h denně drží enforcePoolMinRun — během jeho okna se sem nesmí sáhnout,
  // jinak by první tři cykly pod prahem bazén zase vypnuly.
  if (poolGuaranteeActive(now, prague, weather)) return;
  const pool = state.devices.pool;
  if (!pool || pool.isOn === null || pool.isOn === undefined) return; // stav neznámý → beze změny
  const isOn = pool.isOn;

  // Hodinu před západem slunce se vypíná natvrdo
  if (afterSunsetCutoff(now, prague, weather)) {
    if (isOn) await autoSet('pool', 'off', 'západ slunce');
    poolAuto.overCount = 0;
    poolAuto.underCount = 0;
    return;
  }

  if (prague.hour < 8) return;

  // Fix po restartu serveru: bazén už běží, ale nemáme čas zapnutí
  if (poolAuto.lastOnTime === 0 && isOn) poolAuto.lastOnTime = now;

  // Ochrana baterie: čím později odpoledne, tím nabitější musí být
  let minSoc = 0;
  if (prague.hour >= 17) minSoc = 90;
  else if (prague.hour >= 16) minSoc = 85;
  else if (prague.hour >= 15) minSoc = 80;
  else if (prague.hour >= 14) minSoc = 70;
  else if (prague.hour >= 13) minSoc = 60;
  else if (prague.hour >= 12) minSoc = 50;

  // Korekce podle předpovědi: silný den → pustíme dřív, slabý → přednost baterii
  const fc = forecastBand(soc);
  if (fc.band === 'strong') minSoc -= 15;
  else if (fc.band === 'weak') minSoc += 10;
  minSoc = Math.max(0, Math.min(95, minSoc));

  if (typeof soc === 'number' && soc < minSoc) {
    if (isOn) await autoSet('pool', 'off', `nízké nabití baterie (${Math.round(soc)} %)`);
    poolAuto.overCount = 0;
    poolAuto.underCount = 0;
    return;
  }

  // Zapnutí: 2× po sobě nad prahem (+ rezerva na auto — bazén jen z přebytku nad autem)
  if (totalW > POOL_ON_THRESHOLD_W + reserveW) {
    poolAuto.overCount++;
    if (poolAuto.overCount >= 2 && !isOn) {
      const why = forecastLabel(fc.band);
      await autoSet('pool', 'on', `přetok ${formatKwLog(totalW)}`
        + (why ? ` · ${why} (volný přebytek ${fc.volny} kWh, SOC práh ${minSoc} %)` : ''));
      poolAuto.lastOnTime = now;
      poolAuto.overCount = 0;
      poolAuto.underCount = 0;
      return;
    }
  } else {
    poolAuto.overCount = 0;
  }

  // Vypnutí: 3× po sobě pod prahem a minimálně 30 min běhu
  if (totalW < POOL_OFF_THRESHOLD_W) {
    poolAuto.underCount++;
  } else {
    poolAuto.underCount = 0;
  }

  if (poolAuto.underCount >= 3 && isOn && now - poolAuto.lastOnTime >= POOL_MIN_RUN_MS) {
    // Počítadla nulujeme jen když povel opravdu odešel. Když ho zdrží ruční zásah,
    // zůstanou naplněná a bazén se vypne hned prvním cyklem po vypršení odkladu.
    if (await autoSet('pool', 'off', `odběr ze sítě ${formatKwLog(totalW)}`)) {
      poolAuto.overCount = 0;
      poolAuto.underCount = 0;
    }
  }
}

// Bojler (podle samostatného Shelly skriptu): topí jen ve dne, jen když běží bazén,
// z dostatečného přetoku podle nabití baterie. Nad 70 °C v nádrži vždy vypne.
async function runBoilerAutomation(now, prague, weather, totalW, soc, reserveW) {
  const boiler = state.devices.shelly;
  if (!boiler || boiler.isOn === null || boiler.isOn === undefined) return;
  const isOn = boiler.isOn;

  // Ochrana: nad 70 °C v nádrži (Aquarea) vždy vypnout — má přednost
  const aq = (state.aircon && state.aircon.aquarea || [])[0];
  const tankTemp = aq && typeof aq.tankTemp === 'number' ? aq.tankTemp : null;
  // První vzorek po startu jen zaznamená stav — vyhřátá nádrž po nasazení nové verze
  // není čerstvá událost. Od druhého vzorku už se hlásí normálně.
  if (tankTemp !== null && notif.boilerHotNotified === null) notif.boilerHotNotified = tankTemp >= 70;
  if (tankTemp !== null && tankTemp >= 70) {
    // Jediná mez, kterou ruční zapnutí nepřebije — přehřátou nádrž nikdo „natruc" netopí
    if (isOn) await autoSet('shelly', 'off', `nádrž ${Math.round(tankTemp)} °C (nad 70)`, { force: true });
    if (!notif.boilerHotNotified) { // hláška jednou, odjistí se pod 65 °C
      notif.boilerHotNotified = true;
      sendPushToAll('🔥 Bojler 1 je vyhřátý', `Nádrž má ${Math.round(tankTemp)} °C — topení vypnuto.`);
    }
    return;
  }
  if (tankTemp !== null && tankTemp < 65) notif.boilerHotNotified = false;

  // Hodinu před západem slunce nebo ráno před 10:00 → vypnout natvrdo
  const sunsetMs = weather.sys.sunset * 1000;
  if (now >= sunsetMs - 3600000 || prague.hour < 10) {
    if (isOn) await autoSet('shelly', 'off', prague.hour < 10 ? 'ráno' : 'západ slunce');
    return;
  }

  // Bojler smí topit jen když běží bazén — bazén je levný ukazatel, že je opravdový
  // přebytek. V zimě ale bazén nejede vůbec, takže by se bojler nikdy nezapnul; tam se
  // rozhoduje jen podle přebytku (prahy níž zůstávají stejné).
  if (!isWinter()) {
    const pool = state.devices.pool;
    if (!pool || pool.isOn === null || pool.isOn === undefined) return; // stav neznámý → beze změny
    if (!pool.isOn) {
      if (isOn) await autoSet('shelly', 'off', 'bazén neběží');
      return;
    }
  }

  // Rychlá ochrana: odběr ze sítě pod −300 W → vypnout
  if (totalW < -300) {
    if (isOn) await autoSet('shelly', 'off', `odběr ze sítě ${formatKwLog(totalW)}`);
    return;
  }

  // Dynamický práh přetoku podle nabití baterie
  let threshold = 1400;
  if (typeof soc === 'number' && soc < 50) threshold = 2600;
  else if (typeof soc === 'number' && soc < 80) threshold = 2000;
  // Korekce podle předpovědi: silný den → pustíme dřív, slabý → přednost baterii
  const fc = forecastBand(soc);
  if (fc.band === 'strong') threshold -= 400;
  else if (fc.band === 'weak') threshold += 400;
  threshold = Math.max(500, threshold);
  // Rezerva na auto se přičítá AŽ NAKONEC — auto si tak drží přednost i v silný den
  threshold += reserveW;

  // Když nejsme doma, teplá voda nikomu nechybí — topit se nezačne. Co už topí, se
  // nechá dojet: vyhřátá nádrž nikomu nevadí a vypínat to je zbytečné cvakání.
  if (awayActive()) return;

  // Zapnutí (jinak drží stav)
  if (totalW > threshold && !isOn) {
    const why = forecastLabel(fc.band);
    await autoSet('shelly', 'on', `přetok ${formatKwLog(totalW)}`
      + (why ? ` · ${why} (volný přebytek ${fc.volny} kWh, práh ${formatKwLog(threshold)})` : ''));
  }
}

// Konec dne pro spotřebiče, které mají jet jen za světla: hodina před západem.
// Bez počasí (výpadek OWM) padáme na pevnou hodinu — ať nikdy nezůstane bez meze.
function afterSunsetCutoff(now, prague, weather) {
  if (weather && weather.sys && typeof weather.sys.sunset === 'number') {
    return now >= weather.sys.sunset * 1000 - 3600000;
  }
  return prague.hour >= HARD_OFF_HOUR;
}

// Konec dnešního okna: hodina před západem, bez počasí záložní HARD_OFF_HOUR.
// Stejný zdroj jako afterSunsetCutoff, ať se ta dvě místa nerozejdou.
function solinatorCutoffMs(now, prague, weather) {
  if (weather && weather.sys && typeof weather.sys.sunset === 'number') {
    return weather.sys.sunset * 1000 - 3600000;
  }
  return now - (prague.hour * 3600000 + prague.minute * 60000) + HARD_OFF_HOUR * 3600000;
}

// Automatika běží po pěti minutách, takže „poslední šance" musí mít rezervu — jinak
// by se okamžik, kdy se zbytek cíle přestane vejít, dal přeskočit.
const SOLINATOR_LAST_CHANCE_MS = 10 * 60 * 1000;

// Solinátor má jezdit SPOLU s bazénem. Relé sice spíná čerpadlo samo (viz poznámka
// u runSolinatorAutomation), ale chceme, aby oboje běželo v jednom okně.
// Zapnout smí, když (a) jede bazén, (b) je 13:00 a víc — tedy nejpozději od chvíle,
// kdy se otevírá zaručené okno bazénu, nebo (c) by se zbytek cíle jinak do dnešního
// okna už nevešel. Bod (c) je pojistka pro velké cíle: boost na 8 h by se od 13:00
// v žádném ročním období nestihl, a rozpočet hodin musí platit dál.
// Vypínání tímhle netknuté — rozhoduje o něm dál jen naplněný rozpočet a okno.
function solinatorMuzeStartovat(now, prague, weather, zbyva) {
  if (releBezi('pool')) return true;
  if (prague.hour >= POOL_GUARANTEE_FROM_HOUR) return true;
  return solinatorCutoffMs(now, prague, weather) - now <= zbyva + SOLINATOR_LAST_CHANCE_MS;
}

function outsideSolinatorWindow(now, prague, weather) {
  return prague.hour < SOLINATOR_START_HOUR || afterSunsetCutoff(now, prague, weather);
}

// Pojistka pro bazén: po západu musí být vypnutý i tehdy, když střídač nehlásí data
// a hlavní automatika se kvůli tomu vůbec neprovede (v noci spí → bazén by jel do rána).
// Normální rozhodování bazénu zůstává v runPoolAutomation.
async function enforcePoolOffWindow(now, prague, weather) {
  if (isWinter()) return;                 // v zimě to řeší enforceWinterOff
  if (poolForceActive()) return;          // západ slunce +24 h nepřebije
  const pool = state.devices.pool;
  if (!pool || pool.isOn !== true) return;
  if (!afterSunsetCutoff(now, prague, weather)) return;
  await autoSet('pool', 'off', 'západ slunce');
  poolAuto.overCount = 0;
  poolAuto.underCount = 0;
}

// Zima: bazén, solinátor i světlo u bazénu spí. Vypíná se běžným autoSet (bez `force`),
// takže půlhodinový odklad po ručním zásahu platí i tady — filtraci si na chvíli pustíš,
// když zazimováváš.
//
// Světlo je v seznamu kvůli zakrytému bazénu: pod plachtou nemá co svítit. Zhasne se
// i to, co někdo zapnul MIMO appku (Shelly aplikace, vypínač) — o tom appka žádný
// odklad neví, takže na nejbližším cyklu automatiky zhasne. Kdo ho zapne z Ovládání,
// má svých třicet minut a teprve pak zhasne taky.
async function enforceWinterOff() {
  if (!isWinter()) return;
  for (const key of ['pool', 'solinator', 'lightBazen']) {
    // Bazén puštěný natvrdo tlačítkem +24 h běží i v zimě; solinátor spí dál
    if (key === 'pool' && poolForceActive()) continue;
    const dev = state.devices[key];
    if (dev && dev.isOn === true) await autoSet(key, 'off', 'zimní režim');
  }
  poolAuto.overCount = 0;
  poolAuto.underCount = 0;
}

// ---------- Bazén natvrdo (tlačítko +24 h) ----------
const POOL_FORCE_STEP_MS = 24 * 3600000;
const POOL_FORCE_MAX_MS = 72 * 3600000;

function poolForceActive() { return Date.now() < ((state.poolForce && state.poolForce.until) || 0); }
function poolForceLeftMs() { return Math.max(0, ((state.poolForce && state.poolForce.until) || 0) - Date.now()); }
function poolForcePayload() { return { poolForce: { until: poolForceActive() ? state.poolForce.until : 0 } }; }
function clearPoolForce() {
  if (!state.poolForce.until) return;
  state.poolForce.until = 0;
  broadcast('poolForce', poolForcePayload());
}

// Drží bazén zapnutý. Patří do časové části runAutomation — v noci střídač spí a bez
// jeho dat by se sem řízení vůbec nedostalo. `force` proto, že +24 h je novější
// rozhodnutí než případný půlhodinový odklad po dřívějším ručním vypnutí.
async function enforcePoolForce() {
  if (!poolForceActive()) return;
  if (saunaBlokuje()) return;   // jistič je přednější než „+24 h"; vrátí se po dotopení
  const pool = state.devices.pool;
  if (pool && pool.isOn !== true) await autoSet('pool', 'on', 'ruční +24 h', { force: true });
}

// ---------- Bazén: zaručené 2 h denně ----------
// Kolik bazénu do denního minima ještě chybí. Počítadlo vede updateRuntimes a nuluje
// se o pražské půlnoci, takže deficit je vždycky za dnešek.
function poolDeficitMs() {
  const ran = (state.runtime && state.runtime.ms && state.runtime.ms.pool) || 0;
  return Math.max(0, POOL_MIN_DAILY_MS - ran);
}

// Běží zrovna zaručené okno? Platí i pro runPoolAutomation, která se v něm nesmí
// pokoušet bazén vypnout podle přebytku.
function poolGuaranteeActive(now, prague, weather) {
  if (isWinter()) return false;              // v zimě filtrace spí, dno neplatí
  if (saunaBlokuje()) return false;          // jistič má přednost před vším
  if (afterSunsetCutoff(now, prague, weather)) return false;
  if (prague.hour < POOL_GUARANTEE_FROM_HOUR || prague.hour >= POOL_GUARANTEE_TO_HOUR) return false;
  // Po restartu je počítadlo na nule a pravdu má telefon. Bez téhle podmínky by
  // nasazení ve 13:30 pustilo bazén na další dvě hodiny, i když už dávno odběhl.
  // Stejnou past řeší i solinátor — je to týž helper schválně.
  if (!runtimeKnown()) return false;
  return poolDeficitMs() > 0;
}

// Dotahuje denní minimum. Patří do časové části runAutomation ze stejného důvodu jako
// enforcePoolForce: rozhoduje se podle hodin a odběhnutého času, ne podle střídače.
// Bez `force` — ruční OFF má pořád svých 30 min přednost; „natvrdo" se tu vztahuje
// na přebytek a SOC prahy, ne na tvůj vlastní zásah.
async function enforcePoolMinRun(now, prague, weather) {
  if (poolForceActive()) return;             // +24 h už bazén drží, není co dotahovat
  if (!poolGuaranteeActive(now, prague, weather)) return;
  const pool = state.devices.pool;
  if (pool && pool.isOn === true) return;
  if (await autoSet('pool', 'on', `zaručené 2 h denně — zbývá ${fmtDur(poolDeficitMs())}`)) {
    // Ať přebytková logika po 15:00 nezačne rovnou počítat třetí `underCount` od nuly:
    // z jejího pohledu bazén právě naskočil.
    poolAuto.lastOnTime = now;
    poolAuto.overCount = 0;
    poolAuto.underCount = 0;
  }
}

// Přirážka za teplo se bere z NEJVYŠŠÍ dnešní teploty podle předpovědi, takže dnešní čas
// je hotový hned ráno a nečeká se, až se venku doopravdy oteplí. Aktuální teplota slouží
// jako pojistka, kdyby bylo tepleji, než se čekalo.
// Dokud se dnes nic neodběhlo, smí přirážka i klesnout (dopolední předpověď se upřesňuje).
// Jakmile solinátor začne běžet, už jen roste — jinak by cíl spadl pod odběhnutý čas
// a solinátor by se vypnul předčasně.
function applyTempBonus(weather) {
  const nowTemp = weather && weather.main && typeof weather.main.temp === 'number' ? weather.main.temp : null;
  const fcTemp = forecastTodayTemp();
  if (nowTemp === null && fcTemp === null) return;
  const temp = Math.max(nowTemp === null ? -Infinity : nowTemp, fcTemp === null ? -Infinity : fcTemp);
  const bonus = temp > 25 ? SOLINATOR_BONUS_HOT_MS : (temp > 20 ? SOLINATOR_BONUS_WARM_MS : 0);
  // Přirážka smí klesnout, když se předpověď zpřesní dolů — ale ne tak, aby cíl spadl
  // pod už odběhnutý čas; to by solinátor uprostřed běhu vypnulo. Cíl je
  // max(0, základ + přirážka + boost), takže při ran > 0 je dno ran − základ − boost.
  let next = bonus;
  if (next < state.solinator.bonusMs) {
    const ran = solinatorRanMs();
    // Math.min proti současné přirážce: kdyby odběhnutý čas cíl přerostl, vyšlo by dno
    // nad ni a přirážku by to omylem ZVEDLO. Při ran = 0 neomezuje nic — jinak by velké
    // záporné ubrání (cíl je stejně 0) vyrobilo nesmyslné dno.
    const dno = ran > 0 ? ran - SOLINATOR_BASE_MS - state.solinator.boostMs : -Infinity;
    next = Math.max(next, Math.min(state.solinator.bonusMs, dno));
  }
  if (next === state.solinator.bonusMs) return;
  // Když je ubráno pod nulu, přirážka napřed umaže to „přeubráno" a cíl se zvedne
  // až z toho, co zbyde — o dorovnávání se starat nemusíme
  state.solinator.bonusMs = next;
  // Podrželo dno přirážku nad tím, co by teplota dala? Pak by popisek v rozpisu ukazoval
  // nižší teplotu, než k přirážce sedí — appka to musí umět dovysvětlit.
  state.solinator.bonusFloored = next > bonus;
  // Uložíme i DŮVOD. Rozhodnout může předpověď i naměřená teplota, a appka bez toho
  // psala k přirážce živě dopočítanou předpověď — vedle poctivých +2 h pak svítilo
  // scvrklých 16 °C, protože z odpovědi OWM mezitím vypadly polední sloty.
  const zPredpovedi = fcTemp !== null && fcTemp >= (nowTemp === null ? -Infinity : nowTemp);
  state.solinator.bonusTempC = zPredpovedi ? fcTemp : nowTemp;
  state.solinator.bonusSrc = zPredpovedi ? 'fc' : 'now';
  const zdroj = zPredpovedi
    ? `dnes až ${Math.round(fcTemp)} °C (předpověď)`
    : `venku ${Math.round(nowTemp)} °C`;
  // Cíl ani jeho rozpis do logu nepatří — celý výpočet je vidět na stránce Asistent
}

// POZOR na zapojení: solinátorové relé spíná i bazénové čerpadlo (nezávisle na relé
// „bazén"), takže průtok cely je zajištěný a rozpočet hodin nemusí na bazén čekat.
async function runSolinatorAutomation(now, prague, weather) {
  const sol = state.devices.solinator;
  const isOn = sol && sol.isOn;              // null = stav neznámý (Shelly nedostupné)
  const today = pragueDateString();

  // Sauna topí → solinátor se nezapíná (vypnutí obstarává enforceSaunaOff). Rozpočet
  // hodin se tím neztrácí, jen se dožene, až sauna dotopí.
  if (saunaBlokuje()) return;

  // Zima: rozpočet se vůbec nepočítá. Kdyby se počítal, přenášel by se každý den
  // nesplněný cíl (strop 3 h) — log by se přes zimu zaplnil hláškami o přenosu a na jaře
  // by první den začal se třemi hodinami dluhu. Vypnutí řeší enforceWinterOff.
  if (isWinter()) {
    solinatorFreezeDay(today);
    return;
  }

  // Přelom dne: nevyužitý boost ze včerejška se přenese do dnešního
  solinatorRollDay(today);
  // Předpověď (dotaz nejvýš jednou za hodinu). Je tu nahoře schválně: dnešní cíl i
  // odhad na zítřek se mají znát od rána, ne až od poledne.
  await refreshForecast();
  applyTempBonus(weather);
  broadcastSolinator();

  // −1d/−2d: úplně zakázáno (ať klesne chlor) — rozpočet se ten den vůbec neřeší
  if (now < state.solinator.disabledUntil) {
    if (isOn === true) await autoSet('solinator', 'off', 'solinátor dočasně vypnut (vysoký chlor)');
    return;
  }

  // Povolené okno: od 11:00 do hodiny před západem. Mimo něj solinátor NIKDY nejede —
  // vypínáme natvrdo, ne jen "return". Jinak by cokoliv, co jede o půlnoci, jelo dál
  // až do poledne: večerní mez se totiž po půlnoci zase rozpojí (západ už je zítřejší)
  // a odběhnutý čas se o půlnoci nuluje, takže ani rozpočet by to nezastavil.
  if (outsideSolinatorWindow(now, prague, weather)) {
    if (isOn === true) await autoSet('solinator', 'off', 'mimo denní okno');
    return;
  }

  const target = solinatorTargetMs();
  const ran = solinatorRanMs();

  // Rozpočet naplněn → vypnout (řídíme i vypnutí, časovač v relé je jen pojistka)
  if (ran >= target) {
    if (isOn === true) await autoSet('solinator', 'off', `hotovo ${fmtDur(ran)} z ${fmtDur(target)}`);
    return;
  }

  // Zbývá odběhnout
  if (isOn === false) {
    // Dokud nevíme, kolik dnes odběhl, nezapínáme — po restartu je počítadlo na nule
    if (!runtimeKnown()) {
      if (!catchupLogged) {
        catchupLogged = true;
      
      }
      return;
    }
    // Přednostně se jede s bazénem; mimo to nejpozději od 13:00 (a vždy, když by se
    // zbytek cíle jinak do okna nevešel)
    if (!solinatorMuzeStartovat(now, prague, weather, target - ran)) return;
    await autoSet('solinator', 'on', `zbývá ${fmtDur(target - ran)} z ${fmtDur(target)}`);
  }
}

// Solinátor: podle měření chloru — boost (+2h/+4h) při nízkém, vypnutí (−1d/−2d) při vysokém
// Plán na zítřek se posílá spolu se stavem, ať se řádek přepíše hned po stisku tlačítka
function broadcastSolinator() {
  broadcast('solinator', {
    solinator: state.solinator,
    solinatorPlan: solinatorPlan(),
    solinatorCatchup: !runtimeKnown()   // po restartu se čeká na dobu běhu z telefonu
  });
}

// Sdílená logika (používají ji endpointy i asistent). Stav se nastaví hned (synchronně),
// povel do relé odletí na pozadí — ať endpoint odpovídá už aktuálním stavem.
// Večerní vypnutí (hodinu před západem) z posledních dat o počasí; null = neznáme
// Boost jen zvýší dnešní cíl — kdy se odběhne, si už řídí rozpočtová smyčka.
// Co se z něj do dnešního večera nevyužije, se při přelomu dne přenese na další den
// (jako jediné — základ ani přirážka za teplotu se nepřenášejí).
// Kladné hodiny přidávají, záporné ubírají — i ze základu a přirážky. Cíl pod nulu
// nejde, ale ubírat se dá i dál: co dnešek nespolkne, se přenese na zítřek.
// Mačkat jde opakovaně, hodiny se sčítají. Do logu se boost nepíše — mačká se po
// hodině a zaplavilo by to všechno ostatní.
function solinatorBoost(hours) {
  solinatorRollDay(pragueDateString());
  const before = state.solinator.boostMs;
  state.solinator.boostMs = Math.max(-SOLINATOR_MAX_MS,
    Math.min(SOLINATOR_MAX_MS, before + hours * 3600000));
  const delta = state.solinator.boostMs - before;
  if (delta === 0) return state.solinator;   // už na dorazu
  state.solinator.carryMs = solinatorCarryPart(state.solinator.boostMs, state.solinator.carryMs);
  // Ubrat hodinu nesmí zrušit „vypnuto na den", přidat ano
  if (delta > 0) state.solinator.disabledUntil = 0;
  broadcastSolinator();
  return state.solinator;
}

// Dny se sčítají (−1 den jde namačkat), dál než tři dny dopředu ale ne
function solinatorDisable(days) {
  solinatorRollDay(pragueDateString());
  const now = Date.now();
  const from = Math.max(now, state.solinator.disabledUntil || 0);
  state.solinator.disabledUntil = Math.min(
    now + SOLINATOR_DISABLE_MAX_MS,
    from + days * 24 * 3600000
  );
  // Zákaz ruší i boost — jinak by si appka protiřečila („vypni na dva dny"
  // a zároveň „ještě dlužíme hodiny navíc")
  state.solinator.boostMs = 0;
  state.solinator.carryMs = 0;
  // Po namačkání víc dnů je „na 1 den" matoucí — píšeme, dokdy to nakonec platí
  addLog(`Solinátor: vypnut do ${fmtPragueTime(state.solinator.disabledUntil)} (vysoký chlor)`);
  broadcastSolinator();
  const sol = state.devices.solinator;
  // „−1 den" je novější rozhodnutí než dřívější ruční zapnutí, tak ho odklad nedrží
  clearManualHold('solinator');
  if (sol && sol.isOn) autoSet('solinator', 'off', 'vypnut (vysoký chlor)').catch(() => {});
  return state.solinator;
}

function solinatorClear() {
  solinatorRollDay(pragueDateString());
  state.solinator.boostMs = 0;
  state.solinator.carryMs = 0;
  state.solinator.disabledUntil = 0;
  addLog('Solinátor: boost i vypnutí zrušeno');
  broadcastSolinator();
  return state.solinator;
}

app.post('/api/solinator/boost', (req, res) => {
  if (!requireAuth(req, res)) return;
  const hours = Number(req.body && req.body.hours);
  // Celé hodiny, kladné i záporné, nanejvýš osm — appka posílá ±1
  if (!Number.isInteger(hours) || hours === 0 || Math.abs(hours) > 8) {
    return res.status(400).json({ error: 'hours musí být celé číslo −8 až 8 (bez nuly).' });
  }
  res.json({ solinator: solinatorBoost(hours), solinatorPlan: solinatorPlan() });
});

// Bazén natvrdo: +24 h se sčítá do stropu 72 h. Strop se počítá od TEĎ, ne od
// posledního stisku — jinak by se dalo mačkáním doplazit dál, než na kolik je limit.
app.post('/api/pool/force', (req, res) => {
  if (!requireAuth(req, res)) return;
  const hours = Number(req.body && req.body.hours);
  if (!Number.isInteger(hours) || hours <= 0 || hours > 72) {
    return res.status(400).json({ error: 'hours musí být celé číslo 1 až 72.' });
  }
  const now = Date.now();
  const from = Math.max(now, state.poolForce.until || 0);
  state.poolForce.until = Math.min(from + hours * 3600000, now + POOL_FORCE_MAX_MS);
  clearManualHold('pool');   // +24 h je novější rozhodnutí než dřívější ruční vypnutí
  addLog(`Bazén: +${hours} h natvrdo (do ${fmtPragueTime(state.poolForce.until)})`);
  broadcast('poolForce', poolForcePayload());
  res.json(poolForcePayload());
  runAutomation().catch(() => {});   // ať se rozsvítí hned, ne až za pět minut
});

app.post('/api/pool/force/clear', (req, res) => {
  if (!requireAuth(req, res)) return;
  if (poolForceActive()) {
    clearPoolForce();
    addLog('Bazén: +24 h zrušeno, jede zase automatika');
  } else {
    clearPoolForce();
  }
  res.json(poolForcePayload());
  runAutomation().catch(() => {});   // automatika ho podle podmínek klidně hned vypne
});

// Až 72 h je na paměťový stav Renderu věčnost — telefon drží zálohu a po deployi ji vrátí
app.post('/api/pool/force/restore', (req, res) => {
  const until = Number(req.body && req.body.until);
  if (Number.isFinite(until) && until > Date.now() && until > (state.poolForce.until || 0)
      && until <= Date.now() + POOL_FORCE_MAX_MS) {
    state.poolForce.until = until;
    addLog(`Bazén: +24 h obnoveno z telefonu (do ${fmtPragueTime(until)})`);
    broadcast('poolForce', poolForcePayload());
    runAutomation().catch(() => {});
  }
  res.json(poolForcePayload());
});

app.post('/api/solinator/disable', (req, res) => {
  if (!requireAuth(req, res)) return;
  const days = Number(req.body && req.body.days);
  if (![1, 2].includes(days)) return res.status(400).json({ error: 'days musí být 1 nebo 2.' });
  res.json({ solinator: solinatorDisable(days), solinatorPlan: solinatorPlan() });
});

app.post('/api/solinator/clear', (req, res) => {
  if (!requireAuth(req, res)) return;
  res.json({ solinator: solinatorClear(), solinatorPlan: solinatorPlan() });
});

// Obnova stavu solinátoru po deployi (telefon drží zálohu). Přebíráme jen hodnoty
// pro dnešní den a jen když jsou dál od nuly — server po restartu startuje s nulami.
// U boostu a přenosu se porovnává velikost, ať se neztratí ani namačkané ubrání.
app.post('/api/solinator/restore', (req, res) => {
  const now = Date.now();
  const b = req.body || {};
  let changed = false;
  const du = Number(b.disabledUntil);
  if (Number.isFinite(du) && du > now && du > (state.solinator.disabledUntil || 0)) {
    state.solinator.disabledUntil = du; changed = true;
  }
  // Rozpočet dává smysl jen pro tentýž den — jinak by se dnešek naplnil včerejškem
  if (b.date === pragueDateString()) {
    if (!state.solinator.date) state.solinator.date = b.date;
    for (const k of ['bonusMs', 'boostMs', 'carryMs']) {
      const v = Number(b[k]);
      if (!Number.isFinite(v) || v === 0 || Math.abs(v) > SOLINATOR_MAX_MS) continue;
      // Přirážka za teplotu je vždy kladná, boost a přenos můžou jít i do minusu
      if (k === 'bonusMs' ? v > state.solinator[k] : Math.abs(v) > Math.abs(state.solinator[k])) {
        state.solinator[k] = v; changed = true;
        // S přirážkou se vrátí i důvod, jinak by po deployi popisek zase neseděl
        if (k === 'bonusMs') {
          state.solinator.bonusTempC = Number.isFinite(Number(b.bonusTempC)) ? Number(b.bonusTempC) : null;
          state.solinator.bonusSrc = b.bonusSrc === 'fc' || b.bonusSrc === 'now' ? b.bonusSrc : null;
          state.solinator.bonusFloored = !!b.bonusFloored;
        }
      }
    }
  }
  if (changed) broadcastSolinator();
  res.json({ ok: true, solinator: state.solinator, solinatorPlan: solinatorPlan() });
});

let automationRunning = false;
let weatherProblemLogged = false;

async function runAutomation() {
  if (automationRunning) return;
  automationRunning = true;
  try {
    const weather = await fetchWeather();
    if (!weather) {
      if (!weatherProblemLogged) {
        weatherProblemLogged = true;
        // Bazén a bojler bez času západu nerozhodujeme; solinátor jede dál na náhradní mez 20:00
        addLog(OWM_API_KEY
          ? 'Automatika: počasí se nepodařilo načíst — bazén a bojler stojí, solinátor jede do 20:00'
          : 'Automatika bez počasí — na serveru chybí OWM_API_KEY');
      }
    } else {
      weatherProblemLogged = false;
    }
    // Předpověď i pro zobrazení (počasí na kalendáři) — nezávisle na zimě, sauně
    // i hlavním vypínači; solinátor ji pak bere z cache (dotaz nejvýš jednou za hodinu)
    await refreshForecast();
    // Program tepelného čerpadla je jeho vlastní plán — běží i s vypnutou automatikou
    try { await runAquareaProgram(); } catch (err) { addLog(`Tepelné čerpadlo (program): ${err.message}`, 'error'); }

    // „Nejsme doma" jede i při vypnuté automatice — je to tvoje jednorázové rozhodnutí,
    // ne automatika na pozadí, a zamčený dům se nesmí ztratit kvůli poloze vypínače
    await enforceAway();

    // Hlavní vypínač: počasí se stahuje dál (kvůli zobrazení), ale zařízení nesaháme
    if (!autoRunning()) return;

    const now = Date.now();
    const prague = pragueTime();

    // Nejdřív to, co se řídí jen časem — solinátor střídač vůbec nepotřebuje a vypnutí
    // po západu se nesmí ztratit, když střídač v noci spí a jeho data zestárnou.
    // Zimní vypnutí patří sem ze stejného důvodu: v noci střídač spí a bazén by jinak
    // zůstal běžet do rána.
    await enforceSaunaOff();
    await enforceWinterOff();
    await enforcePoolForce();
    await enforcePoolMinRun(now, prague, weather);
    await runSolinatorAutomation(now, prague, weather);
    await enforcePoolOffWindow(now, prague, weather);

    // Zbytek se rozhoduje podle přebytku → bez čerstvých dat ze střídače (a bez
    // počasí kvůli západu) nerozhodujeme
    if (!weather) return;
    if (!state.solax || !cerstve(state.solax.fetchedAt)) return;

    // "Přebytek" = přetok do sítě + výkon nabíjející baterii (feed + bat)
    const totalW = Math.round((state.solax.feedinKw + state.solax.batPowerKw) * 1000);
    const soc = state.solax.batterySoc;
    const reserveW = carReserveW(); // rezerva na auto — spočítá se jednou za cyklus

    await runPoolAutomation(now, prague, weather, totalW, soc, reserveW);
    await runBoilerAutomation(now, prague, weather, totalW, soc, reserveW);
  } catch (err) {
    console.error('Automatika:', err.message);
  } finally {
    automationRunning = false;
  }
}

// První běh až poté, co Shelly poller (start ve 20 s, ~9 dotazů po 1 s) načte stavy
scheduleEvery(runAutomation, AUTOMATION_INTERVAL_MS, 110000); // offset 110 s

// ---------- TaHoma (Somfy rolety přes Overkiz cloud) ----------

const TAHOMA_EMAIL = process.env.TAHOMA_EMAIL;
const TAHOMA_PASSWORD = process.env.TAHOMA_PASSWORD;
const TAHOMA_BASE = 'https://ha101-1.overkiz.com/enduser-mobile-web/enduserAPI';
const tahomaEnabled = !!(TAHOMA_EMAIL && TAHOMA_PASSWORD);

let tahomaCookie = null;

async function tahomaLogin() {
  const body = new URLSearchParams({ userId: TAHOMA_EMAIL, userPassword: TAHOMA_PASSWORD });
  const res = await fetch(`${TAHOMA_BASE}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) {
    throw Object.assign(new Error(`TaHoma přihlášení selhalo (HTTP ${res.status})`), { status: 502 });
  }
  const setCookie = res.headers.get('set-cookie') || '';
  const m = setCookie.match(/JSESSIONID=[^;]+/);
  if (!m) throw Object.assign(new Error('TaHoma nevrátila session cookie.'), { status: 502 });
  tahomaCookie = m[0];
}

async function tahomaFetch(path, options = {}, retried) {
  if (!tahomaEnabled) {
    throw Object.assign(new Error('TaHoma není nakonfigurována (chybí TAHOMA_EMAIL / TAHOMA_PASSWORD).'), { status: 500 });
  }
  if (!tahomaCookie) await tahomaLogin();
  const res = await fetch(`${TAHOMA_BASE}${path}`, {
    ...options,
    headers: { ...(options.headers || {}), Cookie: tahomaCookie },
    signal: AbortSignal.timeout(15000)
  });
  if (res.status === 401 && !retried) {
    tahomaCookie = null; // session vypršela → přihlásíme se znovu
    return tahomaFetch(path, options, true);
  }
  if (!res.ok) {
    throw Object.assign(new Error(`TaHoma API HTTP ${res.status}`), { status: 502 });
  }
  // Některé endpointy (refreshStates) vrací prázdné tělo
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

let blindsCache = { ts: 0, list: [] };

// Světla na RTS (terasa) stav nehlásí — RTS je jednosměrné rádio, přijímač nikdy
// neodpoví. Pamatujeme si proto poslední ON/OFF, který jsme TaHomě poslali sami
// (tlačítka, scény, asistent — všechno jde přes tahomaExec). Vypínač na zdi ani
// dálkový ovladač Somfy se tím nezachytí, proto appka ukazuje, že je to odhad.
let tahomaSpinace = {};   // deviceURL -> { on, at }

function tahomaSpinacZapis(deviceURL, commands, now = Date.now()) {
  for (const c of commands || []) {
    if (c && (c.name === 'on' || c.name === 'off')) tahomaSpinace[deviceURL] = { on: c.name === 'on', at: now };
  }
}

// Stav spínače: co hlásí TaHoma, jinak poslední náš povel (s příznakem odhadu)
function tahomaSpinacStav(deviceURL, stavZTahomy) {
  if (stavZTahomy === 'on') return { onState: true, onStateOdhad: false };
  if (stavZTahomy === 'off') return { onState: false, onStateOdhad: false };
  const z = tahomaSpinace[deviceURL];
  return z ? { onState: z.on, onStateOdhad: true } : { onState: null, onStateOdhad: false };
}

// Dokud se po našem povelu něco hýbe (nebo čeká naklopení), drží se seznam jen
// chvilku — jinak by obnova uprostřed jízdy zamrazila polohu na celou minutu.
const BLINDS_CACHE_MS = 60 * 1000;
const BLINDS_CACHE_POHYB_MS = 5 * 1000;
const BLINDS_POHYB_OKNO_MS = 2 * 60 * 1000;
function blindsCacheMs(now = Date.now()) {
  const jizdy = typeof tahomaJizda === 'object' ? Object.values(tahomaJizda) : [];
  const ceka = typeof tahomaNaklopeniCeka === 'object' && Object.keys(tahomaNaklopeniCeka).length > 0;
  return ceka || jizdy.some(j => now - j.at < BLINDS_POHYB_OKNO_MS) ? BLINDS_CACHE_POHYB_MS : BLINDS_CACHE_MS;
}

async function getBlinds() {
  if (blindsCache.list.length && Date.now() - blindsCache.ts < blindsCacheMs()) {
    return blindsCache.list;
  }

  // Cloud drží stavy naposledy nahlášené bránou — když roletou pohnul ovladač
  // nebo sluneční automatika, jsou zastaralé. Požádáme o obnovu a chvíli počkáme.
  try {
    await tahomaFetch('/setup/devices/refreshStates', { method: 'POST' });
    await delay(1500);
  } catch {}

  const devices = await tahomaFetch('/setup/devices');

  // Názvy místností: strom míst z TaHomy → mapa placeOID -> label
  const placeMap = {};
  try {
    const flatten = place => {
      if (!place || !place.oid) return;
      placeMap[place.oid] = place.label;
      for (const sub of place.subPlaces || []) flatten(sub);
    };
    flatten(await tahomaFetch('/setup/places'));
  } catch {}

  // Bereme všechno, co umí jezdit (up/down/open/close/deploy) — rolety, screeny,
  // markýzy, pergoly… — a vylučujeme jen centrálu, ovladače a senzory
  const EXCLUDED_UI = ['Pod', 'ProtocolGateway', 'NetworkComponent', 'RemoteController',
    'ElectricitySensor', 'TemperatureSensor', 'LightSensor', 'HumiditySensor',
    'ContactSensor', 'OccupancySensor', 'Alarm', 'Siren'];
  const list = devices
    .map(d => {
      // RTS rolety umí up/down/stop/my, io open/close/stop, pergoly deploy/undeploy
      const cmds = new Set(((d.definition && d.definition.commands) || []).map(c => c.commandName));
      // Poloha a naklopení: io zařízení je hlásí ve states, RTS ne (jednosměrný protokol)
      const states = {};
      for (const s of d.states || []) states[s.name] = s.value;
      const closure = typeof states['core:ClosureState'] === 'number'
        ? states['core:ClosureState']
        : (typeof states['core:DeploymentState'] === 'number' ? states['core:DeploymentState'] : null);
      const orientation = typeof states['core:SlateOrientationState'] === 'number'
        ? states['core:SlateOrientationState']
        : null;
      const { onState, onStateOdhad } = tahomaSpinacStav(d.deviceURL, states['core:OnOffState']);
      const commands = {
        up: cmds.has('up') ? 'up' : (cmds.has('open') ? 'open' : (cmds.has('deploy') ? 'deploy' : null)),
        down: cmds.has('down') ? 'down' : (cmds.has('close') ? 'close' : (cmds.has('undeploy') ? 'undeploy' : null)),
        stop: cmds.has('stop') ? 'stop' : (cmds.has('my') ? 'my' : null),
        my: cmds.has('my') ? 'my' : null,
        on: cmds.has('on') ? 'on' : null,
        off: cmds.has('off') ? 'off' : null,
        orientation: cmds.has('setOrientation') ? 'setOrientation' : null,
        closureOrientation: cmds.has('setClosureAndOrientation') ? 'setClosureAndOrientation' : null,
        // Jízda do konkrétní polohy (0 % = vytaženo, 100 % = zataženo)
        closure: cmds.has('setClosure') ? 'setClosure'
          : (cmds.has('setPosition') ? 'setPosition'
          : (cmds.has('setDeployment') ? 'setDeployment' : null))
      };
      // cover = jezdí nahoru/dolů; switch = spíná (světlo na terase apod.)
      // Světla jsou vždy spínač, i když umí up/down (stmívání) — v appce mají ON/OFF
      const type = (d.uiClass === 'Light' && commands.on && commands.off) ? 'switch'
        : ((commands.up && commands.down) ? 'cover'
        : ((commands.on && commands.off) ? 'switch' : null));
      return {
        deviceURL: d.deviceURL,
        label: d.label,
        uiClass: d.uiClass,
        type,
        room: placeMap[d.placeOID] || 'Ostatní',
        closure,
        orientation,
        onState,
        onStateOdhad,
        commands
      };
    })
    .filter(d => !EXCLUDED_UI.includes(d.uiClass) && d.type)
    .sort((a, b) => a.room.localeCompare(b.room, 'cs') || a.label.localeCompare(b.label, 'cs'));
  blindsCache = { ts: Date.now(), list };
  return list;
}

// Diagnostika: co všechno TaHoma vrací (typy a povely) — pro ladění filtru
app.get('/api/blinds/all', async (req, res) => {
  if (!tahomaEnabled) return res.json({ enabled: false });
  try {
    const devices = await tahomaFetch('/setup/devices');
    res.json(devices.map(d => ({
      label: d.label,
      uiClass: d.uiClass,
      controllableName: d.controllableName,
      commands: ((d.definition && d.definition.commands) || []).map(c => c.commandName),
      states: Object.fromEntries((d.states || [])
        .filter(s => s.name.startsWith('core:'))
        .map(s => [s.name, s.value]))
    })));
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
});

async function tahomaExec(label, deviceURL, commands) {
  const out = await tahomaFetch('/exec/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label, actions: [{ deviceURL, commands }] })
  });
  // Až když TaHoma povel přijala — neodeslaný povel stav nemění
  tahomaSpinacZapis(deviceURL, commands);
  if ((commands || []).some(c => c && TAHOMA_JIZDNI.has(c.name))) {
    tahomaJizda[deviceURL] = { execId: out && out.execId ? out.execId : null, at: Date.now() };
  }
  return out && out.execId ? out.execId : null;
}

// Počká, až běh dojede (zmizí z /exec/current). Když se dotaz nepovede nebo to trvá
// moc dlouho, radši se pokračuje dál — poslat druhý povel se zpožděním je pořád lepší
// než ho zahodit.
const EXEC_WAIT_MAX_MS = 90 * 1000;
async function waitForExec(execId) {
  if (!execId) { await delay(5000); return; }
  const until = Date.now() + EXEC_WAIT_MAX_MS;
  while (Date.now() < until) {
    await delay(2000);
    try {
      const running = await tahomaFetch('/exec/current');
      if (!Array.isArray(running) || !running.some(e => e && e.id === execId)) return;
    } catch {
      return; // nevíme → nečekáme donekonečna
    }
  }
}

// ---- Naklopení až po dojetí ----
// Změnit polohu a hned po ní naklopení: povel naklopení by rozjetou žaluzii
// zastavil (TaHoma nový povel na stejném zařízení bere jako přerušení). Pamatujeme
// si proto poslední vlastní jízdu každé žaluzie, a když ještě běží, naklopení se
// odloží a pošle až po dojetí. Víc naklopení za sebou se slije — platí poslední.
const TAHOMA_JIZDNI = new Set(['up', 'down', 'open', 'close', 'deploy', 'undeploy',
  'setClosure', 'setPosition', 'setDeployment', 'setClosureAndOrientation']);
const tahomaJizda = {};           // deviceURL -> { execId, at }
const tahomaNaklopeniCeka = {};   // deviceURL -> { label, cmd, hodnota }

async function tahomaJizdaBezi(deviceURL) {
  const j = tahomaJizda[deviceURL];
  if (!j || Date.now() - j.at > EXEC_WAIT_MAX_MS) return false;
  // Bez execId nevíme, jestli jede — pár vteřin po povelu to bereme, že ano
  if (!j.execId) return Date.now() - j.at < 5000;
  try {
    const running = await tahomaFetch('/exec/current');
    return Array.isArray(running) && running.some(e => e && e.id === j.execId);
  } catch {
    return false;   // nevíme → radši naklopit hned, než nenaklopit vůbec
  }
}

async function tahomaNaklopPoDojeti(deviceURL) {
  try {
    while (await tahomaJizdaBezi(deviceURL)) await delay(2000);
    const c = tahomaNaklopeniCeka[deviceURL];
    delete tahomaNaklopeniCeka[deviceURL];
    if (!c) return;       // mezitím zrušeno (stop, jízda s vlastním naklopením)
    await tahomaExec(c.label, deviceURL, [{ name: c.cmd, parameters: [c.hodnota] }]);
    blindsCache = { ts: 0, list: [] };
  } catch (err) {
    delete tahomaNaklopeniCeka[deviceURL];
    console.error('Naklopení po dojetí selhalo:', err.message);
  }
}

// action: up / down / stop / on / off / orientation / closure
// value:  u 'orientation' a 'closure' cílová hodnota, u pohybů cílové naklopení
// tilt:   naklopení k akci 'closure' (u ostatních akcí ho nese už `value`)
// Appka se o povelu dozví hned — i když ho poslal rozvrh, časovač nebo sauna, ne
// ona sama. Posune si podle něj ukazatel polohy a naklopení a pak si načte
// skutečnost, až žaluzie dojede. Bez toho by ukazatel stál do ruční obnovy.
function blindPovelOznam(deviceURL, action, value, tilt) {
  if (typeof broadcast !== 'function') return;
  broadcast('blindPovel', {
    deviceURL, action,
    value: Number.isFinite(value) ? value : null,
    tilt: Number.isFinite(tilt) ? tilt : null
  });
}

async function blindCommand(deviceURL, action, value, tilt) {
  const blinds = await getBlinds();
  const blind = blinds.find(b => b.deviceURL === deviceURL);
  if (!blind) throw Object.assign(new Error('Neznámá roleta.'), { status: 400 });
  const cmd = blind.commands[action];
  if (!cmd) throw Object.assign(new Error(`${blind.label}: povel není podporován.`), { status: 400 });

  const label = `SMGhome: ${blind.label} ${action}`;
  const num = v => Math.round(Math.min(100, Math.max(0, v)));

  if (action === 'orientation' && await tahomaJizdaBezi(deviceURL)) {
    const uzCeka = !!tahomaNaklopeniCeka[deviceURL];
    tahomaNaklopeniCeka[deviceURL] = { label, cmd, hodnota: num(value) };
    if (!uzCeka) tahomaNaklopPoDojeti(deviceURL);   // v pozadí, odpověď se nezdržuje
    blindPovelOznam(deviceURL, action, value, tilt);
    return { ...blind, ceka: true };
  }
  // Povel, který nese vlastní naklopení (nebo zastavení), čekající naklopení ruší
  if (action === 'stop' || ((action === 'up' || action === 'down') && Number.isFinite(value))
      || (action === 'closure' && Number.isFinite(tilt))) {
    delete tahomaNaklopeniCeka[deviceURL];
  }

  if (action === 'closure') {
    // Zatažení na konkrétní %. Když je zadané i naklopení, musí se to udělat tak, aby
    // se ty dva povely nevyrušily — buď jedním atomickým povelem, nebo až po dojetí.
    const hasTilt = Number.isFinite(tilt) && blind.commands.orientation;
    if (hasTilt && blind.commands.closureOrientation) {
      await tahomaExec(label, deviceURL, [
        { name: blind.commands.closureOrientation, parameters: [num(value), num(tilt)] }
      ]);
    } else {
      const execId = await tahomaExec(label, deviceURL, [{ name: cmd, parameters: [num(value)] }]);
      if (hasTilt) {
        // Zřetězit hned by pohyb přerušilo — počkáme, až žaluzie dojede
        await waitForExec(execId);
        await tahomaExec(label + ' tilt', deviceURL, [
          { name: blind.commands.orientation, parameters: [num(tilt)] }
        ]);
      }
    }
    blindsCache = { ts: 0, list: [] };
    blindPovelOznam(deviceURL, action, value, tilt);
    return blind;
  }

  let commandList = [{ name: cmd, parameters: action === 'orientation' ? [num(value)] : [] }];
  if ((action === 'up' || action === 'down') && Number.isFinite(value) && blind.commands.closureOrientation) {
    // Žaluzie: jeden atomický povel „jeď do krajní polohy s tímto naklopením" —
    // jede kontinuálně (zřetězené up+setOrientation by pohyb hned přerušilo)
    const closure = action === 'down' ? 100 : 0;
    commandList = [{ name: blind.commands.closureOrientation, parameters: [closure, num(value)] }];
  } else if (action === 'stop' && blind.commands.orientation && Number.isFinite(value)) {
    // Po zastavení v mezipoloze se žaluzie ještě naklopí na hodnotu z posuvníku
    commandList = [
      { name: cmd, parameters: [] },
      { name: blind.commands.orientation, parameters: [num(value)] }
    ];
  }

  await tahomaExec(label, deviceURL, commandList);
  // Zneplatníme cache, ať se po dojetí načte čerstvá poloha (jinak by /api/blinds
  // vracelo starý closure z 60s cache a ukazatel by se neaktualizoval)
  blindsCache = { ts: 0, list: [] };
  blindPovelOznam(deviceURL, action, value, tilt);
  return blind;
}

app.get('/api/blinds', async (req, res) => {
  if (!tahomaEnabled) return res.json({ enabled: false, blinds: [] });
  try {
    const blinds = await getBlinds();
    res.json({
      enabled: true,
      blinds: blinds.map(b => ({
        deviceURL: b.deviceURL,
        label: b.label,
        room: b.room,
        type: b.type,
        uiClass: b.uiClass,
        closure: b.closure,
        orientation: b.orientation,
        onState: b.onState,
        onStateOdhad: !!b.onStateOdhad,
        hasStop: !!b.commands.stop,
        hasOrientation: !!b.commands.orientation,
        hasClosure: !!b.commands.closure
      }))
    });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
});

const BLIND_ACTION_LABELS = {
  up: 'nahoru', down: 'dolů', stop: 'stop', my: 'moje pozice',
  on: 'zapnuto', off: 'vypnuto', orientation: 'naklopení', closure: 'zatažení'
};

app.post('/api/blinds/command', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const { deviceURL, action, value, tilt } = req.body || {};
  if (typeof deviceURL !== 'string' || !BLIND_ACTION_LABELS[action]) {
    return res.status(400).json({ error: 'Chybí deviceURL nebo neznámá action.' });
  }
  const pct = (v, what) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      throw Object.assign(new Error(`${what} musí být 0–100.`), { status: 400 });
    }
    return n;
  };
  const movesWithTilt = ['up', 'down', 'stop'];
  let v = null, t = null;
  try {
    if (action === 'closure') {
      v = pct(value, 'Zatažení');
      if (tilt !== undefined && tilt !== null) t = pct(tilt, 'Naklopení');
    } else if (action === 'orientation' || (movesWithTilt.includes(action) && value !== undefined && value !== null)) {
      v = pct(value, 'Naklopení');
    }
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  try {
    // Ovládání rolet/žaluzií se do logu nezapisuje
    const vysledek = await blindCommand(deviceURL, action, v, t);
    res.json({ success: true, ceka: !!(vysledek && vysledek.ceka) });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
});

// ---------- Časovače žaluzií (jednorázové vytažení/zatažení v daný čas) ----------

let blindTimers = [];
let blindTimerSeq = 1;

app.post('/api/blinds/timer', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const { deviceURL, deviceURLs, time, action, orientation, label } = req.body || {};
  // Časovač může ovládat i skupinu rolet najednou (Miky/Elenka mají po dvou)
  const urls = Array.isArray(deviceURLs)
    ? deviceURLs.filter(u => typeof u === 'string' && u).slice(0, 20)
    : (typeof deviceURL === 'string' && deviceURL ? [deviceURL] : []);
  if (!urls.length || !validTimerTime(time) || !['up', 'down', 'tilt'].includes(action)) {
    return res.status(400).json({ error: 'Chybí rolety, time (HH:MM) nebo action (up/down/tilt).' });
  }
  let tilt = null;
  if (orientation !== undefined && orientation !== null) {
    tilt = Number(orientation);
    if (!Number.isFinite(tilt) || tilt < 0 || tilt > 100) {
      return res.status(400).json({ error: 'Naklopení musí být 0–100.' });
    }
  }
  // "tilt" = jen naklopení lamel (nehýbe roletou nahoru/dolů) → naklopení je povinné
  if (action === 'tilt' && tilt === null) {
    return res.status(400).json({ error: 'Pro naklopení zadej hodnotu naklopení 0–100.' });
  }
  if (blindTimers.length >= 10) {
    return res.status(400).json({ error: 'Maximálně 10 časovačů.' });
  }
  let name = typeof label === 'string' && label.trim() ? label.trim().slice(0, 60) : '';
  if (!name) {
    try {
      const blind = (await getBlinds()).find(b => b.deviceURL === urls[0]);
      name = blind ? blind.label : 'Roleta';
      if (urls.length > 1) name += ` +${urls.length - 1}`;
    } catch {
      name = 'Roleta';
    }
  }
  const timer = { id: blindTimerSeq++, deviceURLs: urls, name, time, action, orientation: tilt };
  blindTimers.push(timer);
  blindTimers.sort((a, b) => a.time.localeCompare(b.time));
  const actWord = action === 'up' ? 'vytáhnout' : (action === 'down' ? 'zatáhnout' : `naklopit na ${tilt} %`);
  addLog(`Časovač: ${name} ${actWord} v ${time}`);
  broadcast('blindTimers', { timers: blindTimers });
  res.json({ timers: blindTimers });
});

app.post('/api/blinds/timer/delete', (req, res) => {
  if (!requireAuth(req, res)) return;
  const { id } = req.body || {};
  const timer = blindTimers.find(t => t.id === id);
  if (timer) {
    blindTimers = blindTimers.filter(t => t.id !== id);
    addLog(`Časovač zrušen: ${timer.name} v ${timer.time}`);
    broadcast('blindTimers', { timers: blindTimers });
  }
  res.json({ timers: blindTimers });
});

setInterval(async () => {
  if (!blindTimers.length) return;
  const p = pragueTime();
  const pad2 = n => String(n).padStart(2, '0');
  const current = `${pad2(p.hour)}:${pad2(p.minute)}`;
  const due = blindTimers.filter(t => t.time === current);
  if (!due.length) return;
  blindTimers = blindTimers.filter(t => t.time !== current);
  broadcast('blindTimers', { timers: blindTimers });
  for (const t of due) {
    let ok = 0;
    // "tilt" = jen naklopení lamel → posíláme orientation (nehýbe roletou nahoru/dolů)
    const cmd = t.action === 'tilt' ? 'orientation' : t.action;
    for (const url of t.deviceURLs || []) {
      try {
        await blindCommand(url, cmd, t.orientation);
        ok++;
      } catch (err) {
        addLog(`Časovač ${t.name}: roleta selhala (${err.message.slice(0, 100)})`, 'error');
      }
      await delay(500);
    }
    if (ok > 0) {
      const done = t.action === 'up' ? 'vytaženo' : (t.action === 'down' ? 'zataženo' : `naklopeno na ${t.orientation} %`);
      addLog(`${t.name}: ${done} (časovač ${t.time})`);
    }
  }
}, 30000);

// ---------- Rozvrh žaluzií (opakovaná pravidla místo scénářů v TaHomě) ----------
// Časovače výš jsou jednorázové: „dnes v 18:00 zatáhni" a zmizí. Tohle je rozvrh —
// platí pořád dokola, dokud ho někdo nezruší, a nastavuje se v appce.
//
// Cíl se ukládá JMÉNEM, ne adresou zařízení. Adresy se v TaHomě po přepárování mění
// a rozvrh má vydržet roky; párování jmen umí matchBlinds, takže „Obývák" chytne obě
// obývákové a „Kuchyň" jen tu jednu.
//
// Zavřeno je 100 %. Vytažení i zatažení se posílá i s naklopením jedním povelem —
// blindCommand to u žaluzií umí atomicky, zřetězené povely by si pohyb přerušily.
const ZALUZIE_ZAVRENO = 100;
// Ložnice po sauně: kolik minut po vypnutí kamen i světla (co zhasne později).
// Jedna hodnota pro všechna pravidla — starší záloha s jiným číslem se převede.
const SAUNA_LOZNICE_MIN = 15;   // výchozí; nastavuje se v Logice automatiky (5–15)
const SAUNA_PO_MIN = 5, SAUNA_PO_MAX = 15;
// Za kolik minut po konci sauny se zatáhne ložnice, zhasne zahrada (když ji
// rozsvítila sauna) a doběhne protáčení čerpadla
function saunaPoMin() {
  const m = Math.round(Number(state.saunaPoMin));
  return Number.isFinite(m) && m >= SAUNA_PO_MIN && m <= SAUNA_PO_MAX ? m : SAUNA_LOZNICE_MIN;
}
const ROZVRH_MAX = 20;
// Po nasazení se pravidlo dožene, ale jen chvíli zpátky. Render appku restartuje při
// každém nasazení a čekání na přesnou minutu (jako u časovačů) by ranní pravidlo tiše
// spolklo. Dvacet minut stačí na restart a je málo na to, aby večerní pravidlo spadlo
// ráno.
const ROZVRH_DOHNAT_MS = 20 * 60 * 1000;
const ROZVRH_TICK_MS = 60 * 1000;
// „poloha" = sjet do X % dráhy (0 vytaženo, 100 zataženo); „tilt" jen naklopí lamely.
// U obou je to jedno číslo, jen znamená pokaždé něco jiného — proto se jmenuje hodnota.
const ROZVRH_AKCE = ['up', 'down', 'tilt', 'poloha'];
const ROZVRH_AKCE_CMD = { up: 'up', down: 'down', tilt: 'orientation', poloha: 'closure' };
const ROZVRH_KDY = ['cas', 'vychod', 'zapad'];
const ROZVRH_POSUN_MAX = 180;
// „Západ slunce" v rozvrhu neznamená přesný okamžik západu, ale západ + tohle
// zpoždění. Venku je ještě dlouho vidět a zatáhnout přesně při západu je brzy.
// Nastavuje se na stránce Logika automatiky, po pěti minutách do hodiny.
const ZAPAD_DELAY_MAX = 60;
const ZAPAD_DELAY_KROK = 5;
// Kolik kroků unese jedna skupina. Víc než deset žaluzií naráz stejně nemáme.
const ROZVRH_KROKU_MAX = 10;

// Rozvrh opsaný z TaHomy. Nasadí se JEN když v úložišti nic není: `blindRulesAt`
// zůstane nula, takže první záloha z telefonu (savedAt > 0) ho přebije a vlastní
// úpravy se po nasazení neztratí.
const PRAC = [true, true, true, true, true, false, false];
const VIKEND = [false, false, false, false, false, true, true];
const VSE = [true, true, true, true, true, true, true];
const krok = (cil, akce, hodnota = null, volby = {}) => ({ cil, akce, hodnota, ...volby });
// Volby kroku: `jenSkola` — žaluzie dítěte jen tehdy, když má ten den v kalendáři
// Školu; `jenOtevrit` — naklopit jen tehdy, když to žaluzii otevře (menší číslo
// vyhraje): ručně víc otevřenou dopoledne rozvrh zase nepřivře.
const SKOLA = { jenSkola: true }, OTEVRIT = { jenOtevrit: true };
const ROZVRH_VYCHOZI = [
  // Děti ve všední den v 6:40 na 50 % — každé jen v den, kdy má Školu
  { nazev: 'Děti ráno', dny: PRAC, kdy: { typ: 'cas', cas: '06:40' }, kroky: [
    krok('Miky', 'tilt', 50, SKOLA), krok('Elenka', 'tilt', 50, SKOLA)] },
  // V 10:00 se pokoje jen otevírají na 25 %
  { nazev: 'Pokoje dopoledne', dny: PRAC, kdy: { typ: 'cas', cas: '10:00' }, kroky: [
    krok('Ložnice', 'tilt', 25, OTEVRIT), krok('Hosté', 'tilt', 25, OTEVRIT),
    krok('Miky', 'tilt', 25, OTEVRIT), krok('Elenka', 'tilt', 25, OTEVRIT)] },
  // Víkend = prázdniny (prázdninový den se počítá jako neděle). Ložnici nechá být
  // tlačítko „Zavřené žaluzie v ložnici".
  { nazev: 'Víkend a prázdniny', dny: VIKEND, kdy: { typ: 'cas', cas: '10:00' }, kroky: [
    krok('Miky', 'tilt', 25, OTEVRIT), krok('Elenka', 'tilt', 25, OTEVRIT), krok('Ložnice', 'tilt', 25, OTEVRIT)] },
  // Kuchyň a obývák v 7:00, nejdřív ale při východu slunce (v zimě po sedmé)
  { nazev: 'Dopoledne', dny: PRAC, kdy: { typ: 'vychod', posunMin: 0, nejdrive: '07:00' }, kroky: [
    krok('Kuchyň', 'tilt', 25), krok('Obývák Okno', 'tilt', 25), krok('Obývák Dveře', 'up')] },
  { nazev: 'Ráno', dny: VIKEND, kdy: { typ: 'cas', cas: '08:00' }, kroky: [
    krok('Kuchyň', 'tilt', 25), krok('Obývák Okno', 'tilt', 25), krok('Obývák Dveře', 'up')] },
  { nazev: 'Garáž', dny: VSE, kdy: { typ: 'cas', cas: '23:00' }, kroky: [
    krok('Garáž', 'down')] },
  { nazev: 'Po západu', dny: VSE, kdy: { typ: 'zapad', posunMin: 0 }, kroky: [
    krok('Kuchyň', 'down', 100), krok('Obývák Okno', 'down', 100), krok('Miky', 'down', 100),
    krok('Elenka', 'down', 100), krok('Hosté', 'down', 100), krok('Obývák Dveře', 'poloha', 15)] },
  // Ložnice má vlastní skupinu kvůli odkladu: při sauně se čeká, až dotopí
  { nazev: 'Ložnice po západu', dny: VSE, kdy: { typ: 'zapad', posunMin: 0 },
    odloz: { typ: 'sauna', minut: SAUNA_LOZNICE_MIN }, kroky: [krok('Ložnice', 'down', 100)] }
];

// Skupiny, které v doporučeném rozvrhu už nejsou, ale staré migrace (v2–v5) je
// ve starých zálohách doplňují v podobě z té doby
const ROZVRH_DRIVE = [
  { nazev: 'Děti po ránu', dny: PRAC, kdy: { typ: 'vychod', posunMin: 0, nejdrive: '07:00' }, kroky: [
    krok('Miky', 'tilt', 25), krok('Elenka', 'tilt', 25)] },
  { nazev: 'Ložnice a hosté', dny: PRAC, kdy: { typ: 'cas', cas: '10:00' }, kroky: [
    krok('Ložnice', 'tilt', 25), krok('Hosté', 'tilt', 25)] }
];
function rozvrhVzor(nazev) {
  return ROZVRH_DRIVE.find(v => v.nazev === nazev) || ROZVRH_VYCHOZI.find(v => v.nazev === nazev);
}

let blindRuleSeq = 1;
let blindRules = [];

function rozvrhNasadVychozi() {
  state.rozvrhVerze = 7;
  blindRules = ROZVRH_VYCHOZI.map(p => ({ id: blindRuleSeq++, zapnuto: true, odloz: null, ...JSON.parse(JSON.stringify(p)), spustenoDne: null }));
  // Odklad po sauně podle nastavení v Logice automatiky
  for (const p of blindRules) if (p.odloz && p.odloz.typ === 'sauna') p.odloz.minut = saunaPoMin();
  return rozvrhSerad();
}

// Předvyplnění se nasadí jen tehdy, když úložiště nic nepřineslo. Kdo si všechna
// pravidla smaže, nedostane je po nasazení zpátky — a naopak: záloha z telefonu
// (savedAt > 0) má vždycky přednost.
function rozvrhVychoziPoStartu() {
  if (blindRules.length || blindRulesAt) return false;
  rozvrhNasadVychozi();
  addLog(`Rozvrh žaluzií: nasazen doporučený rozvrh (${blindRules.length} skupin)`);
  return true;
}
let blindRulesAt = 0;         // kdy se rozvrh naposledy měnil (kvůli obnově ze zálohy)

// Úprava uloženého rozvrhu po startu. Ráno dětí mají nové skupiny („Děti ráno",
// „Děti dopoledne", „Víkend a prázdniny"); ty staré by se s nimi tloukly, proto se
// uklidí — ale jen ty PŘESNĚ výchozí, upravenou si tu někdo nechal schválně:
//  * „Pokoje" (So–Ne 10:00, děti 50 %) a „Ráno pokoje" (Po–Pá 6:40, děti 50 %) se smažou,
//  * „Dopoledne" (Po–Pá 8:00) přijde jen o kroky Miky a Elenka.
const MIGRACE_PRAC = [true, true, true, true, true, false, false];
const MIGRACE_VIKEND = [false, false, false, false, false, true, true];
function rozvrhJeVychozi(p, nazev, dny, cas, kroky) {
  return !!p && p.nazev === nazev && p.kdy && p.kdy.typ === 'cas' && p.kdy.cas === cas
    && JSON.stringify(p.dny) === JSON.stringify(dny) && Array.isArray(p.kroky)
    && JSON.stringify(p.kroky.map(k => [k.cil, k.akce, k.hodnota])) === JSON.stringify(kroky);
}
function rozvrhMigrace(now = Date.now()) {
  const zmeny = [];
  const zbyle = [];
  for (const p of blindRules) {
    if (rozvrhJeVychozi(p, 'Pokoje', MIGRACE_VIKEND, '10:00', [['Elenka', 'tilt', 50], ['Miky', 'tilt', 50]])) {
      zmeny.push('„Pokoje" smazány'); continue;
    }
    if (rozvrhJeVychozi(p, 'Ráno pokoje', MIGRACE_PRAC, '06:40', [['Miky', 'tilt', 50], ['Elenka', 'tilt', 50]])) {
      zmeny.push('„Ráno pokoje" smazáno'); continue;
    }
    if (rozvrhJeVychozi(p, 'Dopoledne', MIGRACE_PRAC, '08:00', [['Miky', 'tilt', 25], ['Elenka', 'tilt', 25],
      ['Hosté', 'tilt', 25], ['Kuchyň', 'tilt', 25], ['Obývák Okno', 'tilt', 25], ['Obývák Dveře', 'up', null]])) {
      p.kroky = p.kroky.filter(k => k.cil !== 'Miky' && k.cil !== 'Elenka');
      zmeny.push('z „Dopoledne" vyndány děti');
    }
    zbyle.push(p);
  }
  // Verze 2: ráno dětí a víkend přešly z vestavěného kódu do rozvrhu, ať je vidět,
  // co dělají, a jdou pozastavit nebo smazat. Doplní se jednou — kdo je pak smaže,
  // nedostane je zpátky.
  if ((state.rozvrhVerze || 0) < 2 && zbyle.length) {
    for (const v of ['Děti ráno', 'Děti po ránu', 'Ložnice a hosté', 'Víkend a prázdniny'].map(rozvrhVzor).filter(Boolean)) {
      if (zbyle.some(p => p.nazev === v.nazev)) continue;
      zbyle.push({ id: blindRuleSeq++, zapnuto: true, odloz: null, ...JSON.parse(JSON.stringify(v)), spustenoDne: null });
      zmeny.push(`přidáno „${v.nazev}"`);
    }
  }
  // Verze 3: v 10:00 ve všední den už jen ložnice. Upraví se jen skupiny, které mají
  // tvar z verze 2 — ručně předělané zůstanou.
  const jenDeti = p => Array.isArray(p.kroky) && p.kroky.length
    && p.kroky.every(k => (k.cil === 'Miky' || k.cil === 'Elenka') && k.akce === 'tilt');
  const vsedni = p => JSON.stringify(p.dny) === JSON.stringify(MIGRACE_PRAC);
  if ((state.rozvrhVerze || 0) < 3) {
    for (const p of zbyle) {
      if (p.nazev === 'Děti dopoledne' && vsedni(p) && p.kdy && p.kdy.typ === 'cas' && p.kdy.cas === '10:00' && jenDeti(p)) {
        p.nazev = 'Ložnice dopoledne';
        p.kroky = [{ cil: 'Ložnice', akce: 'tilt', hodnota: 25 }];
        zmeny.push('„Děti dopoledne" → „Ložnice dopoledne" (jen ložnice 25 %)');
      }
    }
  }
  // Verze 4: děti ráno 50 % a v 7:00 (nejdřív při východu) 25 %
  if ((state.rozvrhVerze || 0) < 4 && zbyle.length) {
    const rano = zbyle.find(p => p.nazev === 'Děti ráno' && vsedni(p) && jenDeti(p)
      && p.kdy && p.kdy.typ === 'vychod' && p.kdy.nejdrive === '06:40');
    if (rano && rano.kroky.some(k => k.hodnota !== 50)) {
      rano.kroky = rano.kroky.map(k => ({ ...k, hodnota: 50 }));
      zmeny.push('„Děti ráno" na 50 %');
    }
    if (!zbyle.some(p => p.nazev === 'Děti po ránu')) {
      const v = rozvrhVzor('Děti po ránu');
      zbyle.push({ id: blindRuleSeq++, zapnuto: true, odloz: null, ...JSON.parse(JSON.stringify(v)), spustenoDne: null });
      zmeny.push('přidáno „Děti po ránu" (25 % v 7:00)');
    }
  }
  // Verze 5: „Dopoledne" v 7:00 nebo při východu (co je později) a bez Hostů;
  // Hosté jdou do 10:00 k ložnici („Ložnice dopoledne" → „Ložnice a hosté")
  if ((state.rozvrhVerze || 0) < 5 && zbyle.length) {
    const kroky = p => JSON.stringify((p.kroky || []).map(k => [k.cil, k.akce, k.hodnota]));
    const dop = zbyle.find(p => p.nazev === 'Dopoledne' && vsedni(p) && p.kdy && p.kdy.typ === 'cas'
      && p.kdy.cas === '08:00' && kroky(p) === JSON.stringify([['Hosté', 'tilt', 25], ['Kuchyň', 'tilt', 25],
        ['Obývák Okno', 'tilt', 25], ['Obývák Dveře', 'up', null]]));
    if (dop) {
      dop.kdy = { typ: 'vychod', posunMin: 0, nejdrive: '07:00' };
      dop.kroky = dop.kroky.filter(k => k.cil !== 'Hosté');
      zmeny.push('„Dopoledne" v 7:00 nebo při východu, bez Hostů');
    }
    const loz = zbyle.find(p => p.nazev === 'Ložnice dopoledne' && vsedni(p) && p.kdy && p.kdy.typ === 'cas'
      && p.kdy.cas === '10:00' && kroky(p) === JSON.stringify([['Ložnice', 'tilt', 25]]));
    // Hosté se do 10:00 přesunou jen tehdy, když opravdu odešli z „Dopoledne"
    if (loz && dop) {
      loz.nazev = 'Ložnice a hosté';
      loz.kroky = [...loz.kroky, { cil: 'Hosté', akce: 'tilt', hodnota: 25 }];
      zmeny.push('Hosté přesunuti do 10:00 („Ložnice a hosté")');
    } else if (dop && !zbyle.some(p => p.nazev === 'Ložnice a hosté')) {
      const v = rozvrhVzor('Ložnice a hosté');
      zbyle.push({ id: blindRuleSeq++, zapnuto: true, odloz: null, ...JSON.parse(JSON.stringify(v)), spustenoDne: null });
      zmeny.push('přidáno „Ložnice a hosté" (10:00)');
    }
  }
  state.rozvrhVerze = Math.max(state.rozvrhVerze || 0, 5);
  if (!zmeny.length) return false;
  blindRules = zbyle;
  rozvrhSerad(now);
  blindRulesAt = now;
  addLog(`Rozvrh žaluzií: ${zmeny.join(', ')}`);
  broadcast('blindRules', { rules: blindRules, savedAt: blindRulesAt });
  return true;
}

// Verze 6: jednou znovu nahrát celý doporučený rozvrh (uživatel si o to řekl —
// dílčí úpravy v1–v5 upravené skupiny schválně nechávaly, tady se přepíše vše).
// Verze se zálohuje, takže další nasazení už rozvrh nepřepíše; smazaný (prázdný)
// rozvrh zůstane prázdný.
function rozvrhMigraceV6(now = Date.now()) {
  if ((state.rozvrhVerze || 0) >= 6) return false;
  if (!blindRules.length) { state.rozvrhVerze = 6; return false; }
  rozvrhNasadVychozi();
  blindRulesAt = now;
  addLog(`Rozvrh žaluzií: znovu nahrán doporučený rozvrh (${blindRules.length} skupin)`);
  broadcast('blindRules', { rules: blindRules, savedAt: blindRulesAt });
  return true;
}

// Verze 7: dveře v obýváku po západu jen do 15 % (dřív 20). Mění se jen přesně
// výchozích 20 — vlastní hodnotu si tam někdo dal schválně.
function rozvrhMigraceV7(now = Date.now()) {
  if ((state.rozvrhVerze || 0) >= 7) return false;
  state.rozvrhVerze = 7;
  let zmena = false;
  for (const p of blindRules) {
    if (p.nazev !== 'Po západu') continue;
    for (const k of p.kroky || []) {
      if (k.cil === 'Obývák Dveře' && k.akce === 'poloha' && k.hodnota === 20) { k.hodnota = 15; zmena = true; }
    }
  }
  if (!zmena) return false;
  blindRulesAt = now;
  addLog('Rozvrh žaluzií: Obývák Dveře po západu jen do 15 %');
  broadcast('blindRules', { rules: blindRules, savedAt: blindRulesAt });
  return true;
}

// Pondělí = 0. Anglické zkratky z Intl jsou stabilní napříč verzemi Node, české ne.
const ROZVRH_DNY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// O prázdninách se den počítá jako NEDĚLE: pravidla Po–Pá tím nespadnou, víkendová
// ano a „každý den" jede pořád. Jinak by musel mít každý rozvrh druhou sadu dnů.
function rozvrhDenIndex(at = Date.now()) {
  if (prazdninyPlati(at)) return ROZVRH_DNY.indexOf('Sun');
  const den = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Prague', weekday: 'short' }).format(at);
  return ROZVRH_DNY.indexOf(den);
}

// Prázdniny = den se v rozvrhu žaluzií počítá jako neděle, ať se dětem ráno
// neroztahují žaluzie. Tři cesty, stačí kterákoli:
//  * ručně tlačítkem „Zítra jsou prázdniny" (drží se datum — prošlý den přestane
//    platit sám a není co uklízet),
//  * letní prázdniny: celý červenec a srpen,
//  * v kalendáři ani Miki, ani Elenka nemají na ten den „Škola" (musí platit oba).
// → 'rucne' | 'leto' | 'skola' | null
function prazdninyDuvod(at = Date.now()) {
  const den = pragueDateString(at);
  if (state.prazdniny && state.prazdniny === den) return 'rucne';
  // Samy přicházejí jen v pracovní dny — víkend je víkend a zářijová sobota bez
  // Školy v kalendáři nemá tlačítko hlásit jako „prázdniny"
  const denTydne = new Date(den + 'T12:00:00Z').getUTCDay();
  if (denTydne === 0 || denTydne === 6) return null;
  const mesic = Number(den.slice(5, 7));
  if (mesic === 7 || mesic === 8) return 'leto';
  if (prazdninyBezSkoly(den, at)) return 'skola';
  return null;
}
function prazdninyPlati(at = Date.now()) {
  return !!prazdninyDuvod(at);
}

// Kalendáře dětí (Miki/Miky, Elenka) a událost „Škola" v nich. Když kalendář chybí,
// je v chybě nebo je starý, neví se nic — a pak se jede jako do školy: otevřít
// dětem žaluzie o prázdninách je menší zlo než zaspat do školy.
const PRAZDNINY_DETI = ['mik', 'elenk'];
const PRAZDNINY_KAL_STARI_MS = 24 * 3600000;
// Má dítě (prefix z PRAZDNINY_DETI) ten den v kalendáři „Školu"? → true / false,
// null = neví se (kalendář chybí, je v chybě, starý, den v něm není, dítě nemá kalendář)
function diteMaSkolu(dite, den, at = Date.now()) {
  const c = state.calendar;
  if (!c || c.error || !Array.isArray(c.days) || !Array.isArray(c.kalendare)) return null;
  if (!c.fetchedAt || at - Date.parse(c.fetchedAt) > PRAZDNINY_KAL_STARI_MS) return null;
  const d = c.days.find(x => x.d === den);
  if (!d) return null;
  if (!c.kalendare.some(k => cz(k.nazev || '').startsWith(dite))) return null;
  return (d.udalosti || []).some(u =>
    cz(u.kalendar || '').startsWith(dite) && cz(u.nazev || '').includes('skola'));
}
// Žaluzie dítěte podle jména cíle („Miky" → 'mik'), jinak null
function diteZCile(cil) {
  const n = cz(cil || '');
  return PRAZDNINY_DETI.find(p => n.startsWith(p)) || null;
}
function prazdninyBezSkoly(den, at = Date.now()) {
  return PRAZDNINY_DETI.every(dite => diteMaSkolu(dite, den, at) === false);
}
function prazdninyZitra(at = Date.now()) {
  return pragueDateString(at + 86400000);
}
// `zitra` je ruční tlačítko; `zitraDuvod`/`dnesDuvod` řeknou, proč den platí jako
// prázdniny i bez něj (léto, bez školy v kalendáři)
function prazdninyPayload(at = Date.now()) {
  return {
    datum: state.prazdniny || null,
    zitra: state.prazdniny === prazdninyZitra(at),
    dnes: prazdninyPlati(at),
    dnesDuvod: prazdninyDuvod(at),
    zitraDuvod: prazdninyDuvod(at + 86400000)
  };
}

app.post('/api/prazdniny', (req, res) => {
  if (!requireAuth(req, res)) return;
  const zapnout = !(req.body && req.body.zapnout === false);
  state.prazdniny = zapnout ? prazdninyZitra() : null;
  addLog(zapnout ? `Zítra jsou prázdniny (${state.prazdniny}) — rozvrh pojede jako o víkendu`
                 : 'Prázdniny zrušeny — zítra pojede rozvrh všedního dne');
  broadcast('prazdniny', prazdninyPayload());
  res.json(prazdninyPayload());
});

app.post('/api/prazdniny/restore', (req, res) => {
  const d = req.body && req.body.datum;
  // Ze zálohy se bere jen datum, které ještě nebylo — jinak by po nasazení obživly
  // prázdniny z minulého týdne
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= pragueDateString()) {
    state.prazdniny = d;
    broadcast('prazdniny', prazdninyPayload());
  }
  res.json({ ok: true, datum: state.prazdniny || null });
});

// Minuta dne, kdy má pravidlo dnes spadnout. U slunce se vezme čas z počasí a posune
// se o zadané minuty. Když počasí ještě nedorazilo, vrátí null a pravidlo se dnes
// nespustí — radši nic než v náhodný čas.
function rozvrhMinuta(p, at = Date.now()) {
  if (p.kdy.typ === 'cas') return naMinuty(p.kdy.cas);
  const w = state.weather || {};
  const zapad = p.kdy.typ === 'zapad';
  const zaklad = zapad ? w.sunsetMs : w.sunriseMs;
  const nejdrive = p.kdy.nejdrive ? naMinuty(p.kdy.nejdrive) : null;
  // Bez počasí platí aspoň „nejdřív v" — ráno dětí nesmí propadnout kvůli výpadku
  if (typeof zaklad !== 'number') return nejdrive;
  // Společné zpoždění se počítá jen u západu — u východu by se s ním čekalo na světlo
  const delay = zapad ? (state.zapadDelayMin || 0) : 0;
  const t = pragueTime(zaklad);
  const m = Math.min(1439, Math.max(0, t.hour * 60 + t.minute + delay + (Number(p.kdy.posunMin) || 0)));
  return nejdrive === null ? m : Math.max(m, nejdrive);
}

app.post('/api/zapad-delay', (req, res) => {
  if (!requireAuth(req, res)) return;
  const minut = Math.round(Number(req.body && req.body.minut));
  if (!Number.isFinite(minut) || minut < 0 || minut > ZAPAD_DELAY_MAX || minut % ZAPAD_DELAY_KROK) {
    return res.status(400).json({ error: `Zpoždění musí být 0–${ZAPAD_DELAY_MAX} min po ${ZAPAD_DELAY_KROK} minutách.` });
  }
  state.zapadDelayMin = minut;
  addLog(`Rozvrh žaluzií: západ slunce znamená +${minut} min`);
  broadcast('zapadDelay', { minut });
  res.json({ minut });
});

app.post('/api/zapad-delay/restore', (req, res) => {
  const minut = Math.round(Number(req.body && req.body.minut));
  if (Number.isFinite(minut) && minut >= 0 && minut <= ZAPAD_DELAY_MAX && !(minut % ZAPAD_DELAY_KROK)) {
    state.zapadDelayMin = minut;
    broadcast('zapadDelay', { minut });
  }
  res.json({ ok: true, minut: state.zapadDelayMin });
});

// Za kolik minut po konci sauny se zatáhne ložnice a zhasne zahrada (Logika automatiky)
app.post('/api/sauna-po', (req, res) => {
  if (!requireAuth(req, res)) return;
  const minut = Number(req.body && req.body.minut);
  if (!Number.isInteger(minut) || minut < SAUNA_PO_MIN || minut > SAUNA_PO_MAX) {
    return res.status(400).json({ error: `Musí to být ${SAUNA_PO_MIN}–${SAUNA_PO_MAX} min.` });
  }
  state.saunaPoMin = minut;
  // Pravidla s odkladem po sauně nesou číslo i pro výpis v appce („čeká X min po sauně")
  let zmena = false;
  for (const p of blindRules) {
    if (p.odloz && p.odloz.typ === 'sauna' && p.odloz.minut !== minut) { p.odloz.minut = minut; zmena = true; }
  }
  if (zmena) {
    blindRulesAt = Date.now();
    broadcast('blindRules', { rules: blindRules, savedAt: blindRulesAt });
  }
  addLog(`Po sauně: ložnice a zahrada ${minut} min po konci saunování`);
  broadcast('saunaPo', { minut });
  res.json({ minut });
});

// Odklad: pravidlo je sice na řadě, ale ještě se nemá provést. Dokud od posledního
// nátopu sauny neuplynulo zadaných pár minut, tik pravidlo přeskočí a NEZAPÍŠE ho
// jako splněné — zkusí to zas za minutu. Ložnice se tím po západu zavře jen tehdy,
// když se zrovna nesaunuje, jinak až po sauně.
//
// S kamny HUUM se čeká, dokud jsou zapnutá kamna nebo světlo v sauně, a pak ještě
// zadané minuty od toho, co z nich zhaslo později. Bez HUUM zbývá jen odběr z měřáku.
function rozvrhOdlozeno(p, at = Date.now()) {
  if (!p.odloz || p.odloz.typ !== 'sauna') return false;
  // Délka je jedna společná z Logiky automatiky (5–15 min), ne z pravidla
  const cekej = saunaPoMin() * 60000;
  if (huumEnabled) {
    const h = state.huum || {};
    // Po restartu, dokud kamna neodpověděla, se čeká — radši o chvíli později než do sauny
    if (!h.fetchedAt) return true;
    if (saunaAktivni(h)) return true;
    const konec = (state.saunaRelace && state.saunaRelace.konec) || 0;
    return !!konec && at < konec + cekej;
  }
  const naposled = (state.sauna && state.sauna.lastHeatAt) || 0;
  if (!naposled) return false;
  return at < naposled + cekej;
}

// Po sauně znovu: když saunování začalo AŽ po tom, co pravidlo proběhlo (příprava
// sauny ložnici vytáhne), pravidlo se po sauně pustí ještě jednou — i po půlnoci.
// Okno hlídá, aby ranní sauna nezatáhla ložnici podle včerejšího večera.
const ROZVRH_PO_SAUNE_OKNO_MS = 8 * 3600000;
function rozvrhPoSaune(p) {
  if (!p.zapnuto || !p.odloz || p.odloz.typ !== 'sauna' || !p.spustenoAt) return false;
  const r = state.saunaRelace;
  return !!(r && r.od > p.spustenoAt && r.od - p.spustenoAt <= ROZVRH_PO_SAUNE_OKNO_MS);
}

// Pořadí v appce je chronologické, ne podle toho, jak pravidla vznikla. Čas u slunce
// se během roku posouvá (v prosinci zapadá v 16:00, v červnu ve 21:00), takže se
// řadí podle toho, kdy pravidlo vyjde DNES, a rovná se to při každém tiku.
// Bez počasí se sáhne po hrubém odhadu — je to jen na řazení, ne na spouštění.
const ROZVRH_ODHAD = { vychod: 6 * 60, zapad: 20 * 60 };
function rozvrhPoradi(p, at = Date.now()) {
  const m = rozvrhMinuta(p, at);
  if (m !== null) return m;
  return ROZVRH_ODHAD[p.kdy.typ] + (state.zapadDelayMin || 0) + (Number(p.kdy.posunMin) || 0);
}

function rozvrhSerad(at = Date.now()) {
  blindRules.sort((a, b) => rozvrhPoradi(a, at) - rozvrhPoradi(b, at) || a.id - b.id);
  return blindRules;
}

function rozvrhSpustit(p, at = Date.now()) {
  if (!p.zapnuto) return false;
  if (rozvrhPoSaune(p)) return !rozvrhOdlozeno(p, at);
  const den = rozvrhDenIndex(at);
  if (den < 0 || !p.dny[den]) return false;
  if (p.spustenoDne === pragueDateString(at)) return false;
  const plan = rozvrhMinuta(p, at);
  if (plan === null) return false;
  const t = pragueTime(at);
  const zpozdeni = (t.hour * 60 + t.minute - plan) * 60000;
  if (zpozdeni < 0) return false;
  if (rozvrhOdlozeno(p, at)) return false;
  // Odložené pravidlo se nemůže řídit oknem na dohánění — čekání na saunu je delší
  // než dvacet minut. Platí tedy do konce dne.
  if (p.odloz) return true;
  return zpozdeni <= ROZVRH_DOHNAT_MS;
}

// ---- Zavřená ložnice ----
// Tlačítko „Zavřené žaluzie v ložnici" na Asistentovi: ložnici hned zatáhne a to
// ráno ji žádná automatika neotevře (prázdninové ráno, rozvrh, návrat domů).
// Drží se datum rána — stisk večer platí pro zítřek, stisk mezi půlnocí a 10:00
// pro dnešek. Prošlé datum přestane platit samo.
const LOZNICE_ZAVRENO_DO_H = 12;
function lozniceZavrenoPlati(at = Date.now()) {
  return !!state.lozniceZavrenoRano && state.lozniceZavrenoRano === pragueDateString(at)
    && pragueTime(at).hour < LOZNICE_ZAVRENO_DO_H;
}
function lozniceZavrenoPayload(at = Date.now()) {
  const d = state.lozniceZavrenoRano || null;
  // Aktivní = na dnešní nebo zítřejší ráno a ještě neprošlé
  const aktivni = !!d && (d > pragueDateString(at) || lozniceZavrenoPlati(at));
  return { datum: d, aktivni };
}
const jeLoznice = cil => cz(cil || '').includes('loznice');
// Krok, který by ložnici otevřel, se při zavřené ložnici přeskočí; zatažení ne
const lozniceOtevira = (cil, akce) => jeLoznice(cil) && akce !== 'down';

app.post('/api/loznice-zavreno', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const zapnout = !(req.body && req.body.zapnout === false);
  const now = Date.now();
  if (!zapnout) {
    state.lozniceZavrenoRano = null;
    addLog('Ložnice: zavřeno do rána zrušeno');
    broadcast('lozniceZavreno', lozniceZavrenoPayload(now));
    return res.json(lozniceZavrenoPayload(now));
  }
  state.lozniceZavrenoRano = pragueTime(now).hour < 10 ? pragueDateString(now) : pragueDateString(now + 86400000);
  let chyba = null;
  try {
    await assistantControlBlinds({ target: 'ložnice', action: 'down', orientation: ZALUZIE_ZAVRENO });
  } catch (err) { chyba = String(err.message).slice(0, 80); }
  addLog(`Ložnice: zavřeno do rána (${state.lozniceZavrenoRano})${chyba ? ` — zatažení selhalo (${chyba})` : ''}`);
  broadcast('lozniceZavreno', lozniceZavrenoPayload(now));
  res.json({ ...lozniceZavrenoPayload(now), chyba });
});

app.post('/api/loznice-zavreno/restore', (req, res) => {
  const d = req.body && req.body.datum;
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= pragueDateString()) {
    state.lozniceZavrenoRano = d;
    broadcast('lozniceZavreno', lozniceZavrenoPayload());
  }
  res.json({ ok: true, datum: state.lozniceZavrenoRano || null });
});

const ROZVRH_AKCE_SLOVY = { up: 'vytáhnout', down: 'zatáhnout', tilt: 'naklopit', poloha: 'sjet do' };

function rozvrhKdyPopis(p) {
  if (p.kdy.typ === 'cas') return p.kdy.cas;
  const jm = p.kdy.typ === 'zapad' ? 'západ' : 'východ';
  return `${jm} slunce${p.kdy.posunMin ? ` ${p.kdy.posunMin > 0 ? '+' : ''}${p.kdy.posunMin} min` : ''}`
    + (p.kdy.nejdrive ? `, nejdřív ${p.kdy.nejdrive}` : '');
}

function rozvrhKrokPopis(k) {
  const volby = (k.jenSkola ? ' (jen se školou)' : '') + (k.jenOtevrit ? ' (jen otevřít)' : '');
  if (k.akce === 'poloha') return `${k.cil} sjet do ${k.hodnota} %${volby}`;
  const bez = k.hodnota === null || k.hodnota === undefined;
  return `${k.cil} ${ROZVRH_AKCE_SLOVY[k.akce]}${bez ? '' : ` na ${k.hodnota} %`}${volby}`;
}

// Krok „jen se školou": dítě, které ten den v kalendáři Školu nemá, se přeskočí.
// Když se neví (kalendář chybí nebo je starý), jede se jako do školy.
function rozvrhKrokBezSkoly(k, at = Date.now()) {
  if (!k.jenSkola) return false;
  const dite = diteZCile(k.cil);
  return !!dite && diteMaSkolu(dite, pragueDateString(at), at) === false;
}

// Krok „jen otevřít": přeskočí se, když jsou všechny jeho žaluzie už otevřené
// stejně nebo víc (menší číslo). Naklopení u naklápění, poloha u polohy; žaluzie,
// která stav nehlásí, se bere jako zavřená a povel dostane.
async function rozvrhKrokUzOtevreno(k) {
  if (!k.jenOtevrit || typeof getBlinds !== 'function' || typeof matchBlinds !== 'function') return false;
  let zaluzie;
  try { zaluzie = matchBlinds((await getBlinds()).filter(b => b.type === 'cover'), k.cil); } catch { return false; }
  const pole = k.akce === 'poloha' ? 'closure' : 'orientation';
  return zaluzie.length > 0 && zaluzie.every(b => typeof b[pole] === 'number' && b[pole] <= k.hodnota);
}

function rozvrhPopis(p) {
  const kroky = p.kroky.map(rozvrhKrokPopis).join(', ');
  return `${p.nazev ? p.nazev + ' ' : ''}(${rozvrhKdyPopis(p)}): ${kroky}`;
}

// Kroky jdou po jednom a v pořadí, ve kterém je člověk naklikal — „vytáhni a pak
// zaklop" dává jiný výsledek než obráceně. Pád jednoho kroku nesmí zastavit zbytek:
// když neodpoví jedna žaluzie, ostatní se hýbat mají.
async function rozvrhProved(p, at = Date.now()) {
  let ok = 0;
  const chyby = [];
  const vynechano = [];
  // Ruční naklopení ovladačem cloud nezná, dokud si o stav neřekne — u „jen otevřít"
  // se proto stav načte čerstvý (jednou za skupinu, ne podle minutové mezipaměti)
  if (p.kroky.some(k => k.jenOtevrit) && typeof blindsCache === 'object' && blindsCache) blindsCache.ts = 0;
  for (const k of p.kroky) {
    const akce = ROZVRH_AKCE_CMD[k.akce];
    const hodnota = k.hodnota === null ? undefined : k.hodnota;
    // Zavřená do rána: ložnici nic neotevře (zatáhnout ji jde dál)
    if (lozniceZavrenoPlati(at) && lozniceOtevira(k.cil, k.akce)) { ok++; continue; }
    if (rozvrhKrokBezSkoly(k, at)) { ok++; vynechano.push(`${k.cil} bez školy`); continue; }
    if (await rozvrhKrokUzOtevreno(k)) { ok++; vynechano.push(`${k.cil} už otevřená víc`); continue; }
    try {
      await assistantControlBlinds({ target: k.cil, action: akce, orientation: hodnota });
      ok++;
    } catch (err) {
      chyby.push(`${k.cil}: ${String(err.message).slice(0, 60)}`);
    }
  }
  return { ok, celkem: p.kroky.length, chyby, vynechano };
}

// Po sauně zhasne zahradu dole — za stejných podmínek, za jakých se zatahuje
// ložnice (15 min po konci saunování), a jen když ji rozsvítila sauna. Jednou za
// saunování; ručně zhasnutou jen označí.
async function saunaZahradaPoSaune(at = Date.now()) {
  const r = state.saunaRelace;
  if (!r || r.zahrada !== true || r.zahradaZhasnuta || !r.konec) return false;
  if (saunaAktivni(state.huum)) return false;
  if (at < r.konec + saunaPoMin() * 60000) return false;
  r.zahradaZhasnuta = true;
  const d = (state.devices || {}).lightDole;
  if (d && d.isOn === false) return false;
  try {
    await actuateRelay('lightDole', false, 'po sauně');
    addLog(`Sauna: ${saunaPoMin()} min po konci — zahrada dole zhasnuta`);
  } catch (err) {
    addLog(`Sauna: zahradu dole se po sauně nepodařilo zhasnout (${String(err.message).slice(0, 80)})`, 'error');
  }
  return true;
}

async function runBlindSchedule(at = Date.now()) {
  // Slunce se za den posune o minuty, za půl roku o hodiny — pořadí se proto
  // srovnává při každém tiku, ne jen když někdo pravidlo uloží
  rozvrhSerad(at);
  // Hlavní vypínač platí i tady: „vypnuto" znamená, že se nic nehýbe samo
  if (!autoRunning()) return;
  // Když jsme pryč, dům je zavřený a takový má zůstat — ranní „vytáhni" by ho otevřel
  if (awayActive()) return;
  await saunaZahradaPoSaune(at);
  const dnes = pragueDateString(at);
  let neco = false;
  for (const p of blindRules) {
    const poSaune = rozvrhPoSaune(p);
    if (!rozvrhSpustit(p, at)) continue;
    // Zapsat PŘED povelem: TaHoma odpovídá pomalu a další tik by pravidlo pustil znovu.
    // Opakování po sauně den neodškrtává — po půlnoci by jinak propadl dnešní večer.
    if (!poSaune) p.spustenoDne = dnes;
    p.spustenoAt = at;
    neco = true;
    const v = await rozvrhProved(p, at);
    const kdy = poSaune ? ' po sauně' : '';
    const vyn = v.vynechano && v.vynechano.length ? `; vynecháno: ${v.vynechano.join(', ')}` : '';
    if (v.chyby.length) {
      addLog(`Rozvrh žaluzií${kdy}: ${rozvrhPopis(p)} — ${v.ok} z ${v.celkem}, chyby: ${v.chyby.join('; ')}${vyn}`, 'error');
    } else {
      addLog(`Rozvrh žaluzií${kdy}: ${rozvrhPopis(p)} — hotovo (${v.ok})${vyn}`);
    }
  }
  if (neco) broadcast('blindRules', { rules: blindRules, savedAt: blindRulesAt });
}

// Návrat z „jsme pryč": žaluzie se nastaví tak, jak by stály, kdyby rozvrh jel celou
// dobu. Vezme se včerejšek celý a dnešek do teď a pro každý cíl jen VÝSLEDEK —
// poslední poloha a naklopení po ní. Přehrát celý den by žaluzie honilo nahoru
// a dolů a zřetězené povely by si pohyb přerušily.
async function rozvrhStavTed(at = Date.now()) {
  rozvrhSerad(at);
  const ted = pragueTime(at);
  const minutaTed = ted.hour * 60 + ted.minute;
  const vcera = rozvrhDenIndex(at - 86400000);
  const dnes = rozvrhDenIndex(at);
  const pouzite = [];
  const cile = new Map();      // cíl → { poloha, naklon }
  const zapis = (p, denAt) => {
    for (const k of p.kroky) {
      if (rozvrhKrokBezSkoly(k, denAt)) continue;
      const c = cile.get(k.cil) || { poloha: null, naklon: null };
      if (k.akce === 'tilt') c.naklon = k;
      else { c.poloha = k; c.naklon = null; }
      cile.set(k.cil, c);
    }
  };
  for (const p of blindRules) if (p.zapnuto && vcera >= 0 && p.dny[vcera]) zapis(p, at - 86400000);
  // Dnešek v pořadí, jak šel čas
  const dnesni = [];
  for (const p of blindRules) {
    if (!p.zapnuto || dnes < 0 || !p.dny[dnes]) continue;
    const plan = rozvrhMinuta(p, at);
    if (plan === null || plan > minutaTed) continue;
    // Odložené saunou dožene běžný tik, až bude po sauně
    if (rozvrhOdlozeno(p, at)) continue;
    dnesni.push({ minuta: plan, poradi: 0, p });
  }
  const den = pragueDateString(at);
  dnesni.sort((a, b) => a.minuta - b.minuta || a.poradi - b.poradi);
  for (const x of dnesni) {
    zapis(x.p, at);
    if (x.poradi === 0) pouzite.push(x.p);
  }
  // Zapsat PŘED povely, stejně jako tik — ten by jinak pustil dnešní pravidla znovu
  for (const p of pouzite) { p.spustenoDne = den; p.spustenoAt = at; }
  let ok = 0;
  const chyby = [];
  for (const [cil, { poloha, naklon }] of cile) {
    const posledni = naklon || poloha;
    if (lozniceZavrenoPlati(at) && lozniceOtevira(cil, posledni && (naklon ? 'tilt' : poloha.akce))) continue;
    let povel;
    if (poloha && naklon && (poloha.akce === 'up' || poloha.akce === 'down')) {
      povel = { target: cil, action: poloha.akce, orientation: naklon.hodnota };
    } else {
      const k = poloha || naklon;
      povel = { target: cil, action: ROZVRH_AKCE_CMD[k.akce], orientation: k.hodnota === null ? undefined : k.hodnota };
    }
    try {
      await assistantControlBlinds(povel);
      ok++;
    } catch (err) {
      chyby.push(`${cil}: ${String(err.message).slice(0, 60)}`);
    }
  }
  if (pouzite.length) broadcast('blindRules', { rules: blindRules, savedAt: blindRulesAt });
  return { ok, celkem: cile.size, chyby };
}

// Očistí pravidlo z appky. Vrací null, když je nepoužitelné — tiše opravovat by
// znamenalo, že se v domě děje něco jiného, než co je v appce vidět.
function rozvrhOcisti(v) {
  if (!v || typeof v !== 'object') return null;
  const dny = Array.isArray(v.dny) && v.dny.length === 7 ? v.dny.map(x => !!x) : null;
  if (!dny || !dny.some(Boolean)) return null;
  const kdyIn = v.kdy || {};
  if (!ROZVRH_KDY.includes(kdyIn.typ)) return null;
  let kdy;
  if (kdyIn.typ === 'cas') {
    if (!validTimerTime(kdyIn.cas)) return null;
    kdy = { typ: 'cas', cas: kdyIn.cas };
  } else {
    const posun = Math.round(Number(kdyIn.posunMin) || 0);
    // „Nejdřív v": slunce, ale ne dřív než tenhle čas (děti ráno: východ −15, nejdřív 6:40)
    if (kdyIn.nejdrive !== undefined && kdyIn.nejdrive !== null && kdyIn.nejdrive !== ''
        && !validTimerTime(kdyIn.nejdrive)) return null;
    if (!Number.isFinite(posun) || Math.abs(posun) > ROZVRH_POSUN_MAX) return null;
    kdy = { typ: kdyIn.typ, posunMin: posun };
    if (kdyIn.nejdrive) kdy.nejdrive = kdyIn.nejdrive;
  }
  // Záloha z telefonu může být z doby, kdy pravidlo mělo jen jeden cíl a akci —
  // udělá se z ní skupina o jednom kroku. Bez tohohle by se tiše zahodila.
  const krokyIn = Array.isArray(v.kroky) ? v.kroky : [{ cil: v.cil, akce: v.akce, naklopeni: v.naklopeni }];
  if (!krokyIn.length || krokyIn.length > ROZVRH_KROKU_MAX) return null;
  const kroky = [];
  for (const k of krokyIn) {
    const ocisteny = rozvrhKrok(k);
    if (!ocisteny) return null;
    kroky.push(ocisteny);
  }
  const nazev = typeof v.nazev === 'string' ? v.nazev.trim().slice(0, 40) : '';
  let odloz = null;
  if (v.odloz && v.odloz.typ === 'sauna') {
    // Délka se v appce nenastavuje, platí jedna společná (záloha mohla nést starých 30)
    const minut = saunaPoMin();
    if (!Number.isFinite(minut) || minut < 0 || minut > 240) return null;
    odloz = { typ: 'sauna', minut };
  }
  return { nazev, dny, kdy, kroky, odloz, zapnuto: v.zapnuto !== false };
}

function rozvrhKrok(k) {
  if (!k || typeof k !== 'object') return null;
  const cil = typeof k.cil === 'string' ? k.cil.trim().slice(0, 60) : '';
  if (!cil) return null;
  if (!ROZVRH_AKCE.includes(k.akce)) return null;
  // `naklopeni` je starý název ze zálohy v telefonu
  const surova = k.hodnota === undefined ? k.naklopeni : k.hodnota;
  let hodnota = surova === null || surova === undefined ? null : Number(surova);
  if (hodnota !== null && (!Number.isFinite(hodnota) || hodnota < 0 || hodnota > 100)) return null;
  if (hodnota !== null) hodnota = Math.round(hodnota);
  // Naklopení ani poloha bez čísla by byl povel bez obsahu
  if ((k.akce === 'tilt' || k.akce === 'poloha') && hodnota === null) return null;
  const out = { cil, akce: k.akce, hodnota };
  // Volby se ukládají jen zapnuté, ať se staré zálohy a kroky bez nich nemění
  if (k.jenSkola === true && diteZCile(cil)) out.jenSkola = true;
  if (k.jenOtevrit === true && (k.akce === 'tilt' || k.akce === 'poloha')) out.jenOtevrit = true;
  return out;
}

function rozvrhPosli(res) {
  rozvrhSerad();
  blindRulesAt = Date.now();
  broadcast('blindRules', { rules: blindRules, savedAt: blindRulesAt });
  res.json({ rules: blindRules, savedAt: blindRulesAt });
}

app.get('/api/blinds/schedule', (req, res) => {
  res.json({ rules: blindRules, savedAt: blindRulesAt });
});

app.post('/api/blinds/schedule', (req, res) => {
  if (!requireAuth(req, res)) return;
  const b = req.body || {};
  const ocisteno = rozvrhOcisti(b);
  if (!ocisteno) return res.status(400).json({ error: 'Pravidlo nedává smysl — zkontroluj dny, čas a cíl.' });
  const stare = b.id ? blindRules.find(x => x.id === b.id) : null;
  if (stare) {
    // Úprava: běh z dneška se zahodí, ať se změněné pravidlo může dnes ještě chytit
    Object.assign(stare, ocisteno, { spustenoDne: null });
    addLog(`Rozvrh žaluzií upraven: ${rozvrhPopis(stare)}`);
  } else {
    if (blindRules.length >= ROZVRH_MAX) {
      return res.status(400).json({ error: `Maximálně ${ROZVRH_MAX} pravidel.` });
    }
    const pravidlo = { id: blindRuleSeq++, ...ocisteno, spustenoDne: null };
    blindRules.push(pravidlo);
    addLog(`Rozvrh žaluzií: ${rozvrhPopis(pravidlo)}`);
  }
  rozvrhPosli(res);
});

app.post('/api/blinds/schedule/delete', (req, res) => {
  if (!requireAuth(req, res)) return;
  const { id } = req.body || {};
  const p = blindRules.find(x => x.id === id);
  if (p) {
    blindRules = blindRules.filter(x => x.id !== id);
    addLog(`Rozvrh žaluzií zrušen: ${rozvrhPopis(p)}`);
  }
  rozvrhPosli(res);
});

// Obnova NEslučuje, ale přepisuje: rozvrh je jeden celek a slučováním by smazané
// pravidlo obživlo ze zálohy. Rozhoduje, kdo je novější.
app.post('/api/blinds/schedule/restore', (req, res) => {
  const b = req.body || {};
  const savedAt = Number(b.savedAt);
  if (!Number.isFinite(savedAt) || savedAt <= 0 || savedAt > Date.now()) {
    return res.status(400).json({ error: 'Chybí savedAt.' });
  }
  if (savedAt <= blindRulesAt) return res.json({ ok: true, prevzato: 0 });
  const prislo = (Array.isArray(b.rules) ? b.rules : []).slice(0, ROZVRH_MAX);
  const nova = [];
  for (const v of prislo) {
    const ocisteno = rozvrhOcisti(v);
    if (ocisteno) nova.push({ id: blindRuleSeq++, ...ocisteno, spustenoDne: null });
  }
  // Prázdná záloha nenese nic, kvůli čemu by se vyplatilo mazat hotový rozvrh.
  // Tudy zmizel předvyplněný rozvrh a protože se to hned uložilo do Upstashe,
  // opakovalo se to po každém nasazení — a nikde o tom nebylo slovo.
  if (!nova.length && blindRules.length) {
    addLog(`Rozvrh žaluzií: záloha bez pravidel (${prislo.length} přišlo, 0 prošlo) — rozvrh zůstal`, 'error');
    return res.json({ ok: true, prevzato: 0, odmitnuto: true });
  }
  const zahozeno = prislo.length - nova.length;
  blindRules = nova;
  blindRulesAt = savedAt;
  rozvrhSerad();
  broadcast('blindRules', { rules: blindRules, savedAt: blindRulesAt });
  addLog(`Rozvrh žaluzií obnoven ze zálohy (${nova.length})`
    + (zahozeno ? `, ${zahozeno} pravidel neprošlo` : ''));
  res.json({ ok: true, prevzato: nova.length });
});

// Nahrání doporučeného rozvrhu z appky. Razítko se nastaví na teď, takže výsledek
// přebije i starou zálohu v telefonu — jinak by ji příští připojení zase přepsalo.
app.post('/api/blinds/schedule/default', (req, res) => {
  if (!requireAuth(req, res)) return;
  rozvrhNasadVychozi();
  addLog(`Rozvrh žaluzií: nahrán doporučený rozvrh (${blindRules.length} skupin)`);
  rozvrhPosli(res);
});

// Vlastní tik po minutě — automatika přebytků jede po pěti a rozmazala by čas
// pravidla až o pět minut.
scheduleEvery(() => { runBlindSchedule().catch(() => {}); }, ROZVRH_TICK_MS, 25000);

// ---------- Časovače relé (bojler, bazén, solinátor, světla) ----------

let relayTimers = [];
let relayTimerSeq = 1;

async function actuateRelay(key, stateOn, reason) {
  const dev = DEVICES[key];
  await setShellyState(dev.serverUri, dev.deviceId, stateOn ? 'on' : 'off');
  const prev = state.devices[key] || {};
  state.devices[key] = { ...prev, online: true, isOn: stateOn, fetchedAt: new Date().toISOString() };
  noteCmd(key, stateOn ? 'on' : 'off');
  broadcast('device', { key, status: devicePayload(key) });
  setManualHold(key);   // časovač i asistent jsou tvoje rozhodnutí, ne automatika
  if (!jeSvetlo(key)) {
    addLog(`${DEVICE_LABELS[key]}: ${stateOn ? 'zapnuto' : 'vypnuto'}${reason ? ` (${reason})` : ''}`);
  }
  await spoluPrepni(key, stateOn, reason);
  setTimeout(() => pollDevice(key), 1500);
}

app.post('/api/relay/timer', (req, res) => {
  if (!requireAuth(req, res)) return;
  const { key, time, action } = req.body || {};
  if (!DEVICES[key] || !validTimerTime(time) || !['on', 'off'].includes(action)) {
    return res.status(400).json({ error: 'Chybí zařízení, time (HH:MM) nebo action (on/off).' });
  }
  if (relayTimers.length >= 10) {
    return res.status(400).json({ error: 'Maximálně 10 časovačů.' });
  }
  const timer = { id: relayTimerSeq++, key, name: DEVICE_LABELS[key], time, action };
  relayTimers.push(timer);
  relayTimers.sort((a, b) => a.time.localeCompare(b.time));
  addLog(`Časovač: ${timer.name} ${action === 'on' ? 'zapnout' : 'vypnout'} v ${time}`);
  broadcast('relayTimers', { timers: relayTimers });
  res.json({ timers: relayTimers });
});

app.post('/api/relay/timer/delete', (req, res) => {
  if (!requireAuth(req, res)) return;
  const { id } = req.body || {};
  const timer = relayTimers.find(t => t.id === id);
  if (timer) {
    relayTimers = relayTimers.filter(t => t.id !== id);
    addLog(`Časovač zrušen: ${timer.name} v ${timer.time}`);
    broadcast('relayTimers', { timers: relayTimers });
  }
  res.json({ timers: relayTimers });
});

setInterval(async () => {
  if (!relayTimers.length) return;
  const p = pragueTime();
  const pad2 = n => String(n).padStart(2, '0');
  const current = `${pad2(p.hour)}:${pad2(p.minute)}`;
  const due = relayTimers.filter(t => t.time === current);
  if (!due.length) return;
  relayTimers = relayTimers.filter(t => t.time !== current);
  broadcast('relayTimers', { timers: relayTimers });
  for (const t of due) {
    try {
      await actuateRelay(t.key, t.action === 'on', `časovač ${t.time}`);
    } catch (err) {
      addLog(`Časovač ${t.name}: příkaz selhal (${err.message.slice(0, 100)})`);
    }
    await delay(500);
  }
}, 30000);

// ---------- Panasonic Comfort Cloud (klimatizace) ----------
// Neoficiální API appky Comfort Cloud — stejné používá Home Assistant a Homebridge.
// Přihlášení: Auth0 PKCE flow, pak accsmart.panasonic.com s podepsanými hlavičkami.

const PANASONIC_EMAIL = process.env.PANASONIC_EMAIL;
const PANASONIC_PASSWORD = process.env.PANASONIC_PASSWORD;
const panasonicEnabled = !!(PANASONIC_EMAIL && PANASONIC_PASSWORD);

const PCC_AUTH_BASE = 'https://authglb.digital.panasonic.com';
const PCC_ACC_BASE = 'https://accsmart.panasonic.com';
const PCC_CLIENT_ID = 'Xmy6xIYIitMxngjB2rHvlm6HSDNnaMJx';
const PCC_AUTH0_CLIENT = 'eyJuYW1lIjoiQXV0aDAuQW5kcm9pZCIsImVudiI6eyJhbmRyb2lkIjoiMzAifSwidmVyc2lvbiI6IjIuOS4zIn0=';
const PCC_REDIRECT_URI = 'panasonic-iot-cfc://authglb.digital.panasonic.com/android/com.panasonic.ACCsmart/callback';
const PCC_SCOPE = 'openid offline_access comfortcloud.control a2w.control';
const PCC_API_UA = 'okhttp/4.10.0';
const PCC_BROWSER_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/113.0.0.0 Mobile Safari/537.36';
const PCC_INVALID_TEMP = 126;

const pcc = {
  accessToken: null,
  refreshToken: null,
  expiresAt: 0,
  scope: PCC_SCOPE,
  clientId: null,
  appVersion: process.env.PANASONIC_APP_VERSION || '1.21.0',
  appVersionTs: 0
};

// Jeden požadavek po druhém — Panasonic je citlivý na souběh
let pccQueueTail = Promise.resolve();
function pccQueued(fn) {
  const run = pccQueueTail.then(fn);
  pccQueueTail = run.catch(() => {});
  return run;
}

function pccRandomString(len) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function pccStoreCookies(res, jar) {
  let cookies = [];
  if (typeof res.headers.getSetCookie === 'function') {
    cookies = res.headers.getSetCookie();
  } else {
    const sc = res.headers.get('set-cookie');
    if (sc) cookies = sc.split(/,(?=[^;=]+=)/);
  }
  for (const c of cookies) {
    const kv = c.split(';')[0];
    const i = kv.indexOf('=');
    if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
  }
}

function pccCookieHeader(jar) {
  return Array.from(jar, ([k, v]) => `${k}=${v}`).join('; ');
}

function pccAbsUrl(location) {
  if (location.startsWith('http')) return location;
  return PCC_AUTH_BASE + (location.startsWith('/') ? '' : '/') + location;
}

function pccParam(url, name) {
  const q = (url.split('?')[1] || '').split('#')[0];
  return new URLSearchParams(q).get(name);
}

function pccDecodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function pccParseHiddenInputs(html) {
  const params = {};
  for (const tag of html.match(/<input[^>]*type="hidden"[^>]*>/g) || []) {
    const name = tag.match(/name="([^"]*)"/);
    const value = tag.match(/value="([^"]*)"/);
    if (name && name[1]) params[name[1]] = pccDecodeEntities(value ? value[1] : '');
  }
  return params;
}

// Aktuální verze appky z Play Store — API odmítá zastaralé verze (chyba 4106)
async function pccUpdateAppVersion(force) {
  if (!force && Date.now() - pcc.appVersionTs < 24 * 60 * 60 * 1000) return;
  try {
    const res = await fetch('https://play.google.com/store/apps/details?id=com.panasonic.ACCsmart', {
      signal: AbortSignal.timeout(15000)
    });
    const text = await res.text();
    const m = text.match(/\["(\d+\.\d+\.\d+)"\]/);
    if (m) pcc.appVersion = m[1];
    pcc.appVersionTs = Date.now();
  } catch {}
}

function pccApiHeaders(includeClientId = true) {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const ts = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())} `
    + `${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`;
  const tsMs = String(Math.floor(now.getTime() / 1000) * 1000);
  const hash = crypto.createHash('sha256')
    .update('Comfort Cloud' + '521325fb2dd486bf4831b47644317fca' + tsMs + 'Bearer ' + pcc.accessToken)
    .digest('hex');
  // Stejné hlavičky jako aktuální knihovna pro Home Assistant (aio-panasonic-comfort-cloud)
  const headers = {
    accept: 'application/json; charset=utf-8',
    'content-type': 'application/json',
    'user-agent': 'G-RAC',
    'x-app-name': 'Comfort Cloud',
    'x-app-timestamp': ts,
    'x-app-type': '1',
    'x-app-version': pcc.appVersion,
    'x-cfc-api-key': hash.slice(0, 9) + 'cfc' + hash.slice(9),
    'x-user-authorization-v2': 'Bearer ' + pcc.accessToken
  };
  if (includeClientId && pcc.clientId) headers['x-client-id'] = pcc.clientId;
  return headers;
}

function pccSetTokens(tokenResponse) {
  pcc.accessToken = tokenResponse.access_token;
  if (tokenResponse.refresh_token) pcc.refreshToken = tokenResponse.refresh_token;
  if (tokenResponse.scope) pcc.scope = tokenResponse.scope;
  pcc.expiresAt = Date.now() + Math.max(60, (tokenResponse.expires_in || 3600) - 120) * 1000;
}

async function pccAuthenticate() {
  await pccUpdateAppVersion();
  const jar = new Map();
  const verifier = pccRandomString(43);
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

  // 1) authorize → 302 (nová session) nebo rovnou code
  const authorizeParams = new URLSearchParams({
    scope: PCC_SCOPE,
    audience: `https://digital.panasonic.com/${PCC_CLIENT_ID}/api/v1/`,
    protocol: 'oauth2',
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    auth0Client: PCC_AUTH0_CLIENT,
    client_id: PCC_CLIENT_ID,
    redirect_uri: PCC_REDIRECT_URI,
    state: pccRandomString(20)
  });
  let res = await fetch(`${PCC_AUTH_BASE}/authorize?${authorizeParams}`, {
    headers: { 'user-agent': PCC_API_UA },
    redirect: 'manual',
    signal: AbortSignal.timeout(20000)
  });
  pccStoreCookies(res, jar);
  if (res.status !== 302) throw new Error(`Panasonic authorize selhal (HTTP ${res.status})`);
  let location = res.headers.get('location') || '';
  let code;

  if (location.startsWith(PCC_REDIRECT_URI)) {
    code = pccParam(location, 'code');
  } else {
    // 2) přihlašovací stránka → _csrf cookie
    const state = pccParam(location, 'state');
    res = await fetch(pccAbsUrl(location), {
      headers: { 'user-agent': PCC_API_UA, cookie: pccCookieHeader(jar) },
      redirect: 'manual',
      signal: AbortSignal.timeout(20000)
    });
    pccStoreCookies(res, jar);
    if (res.status !== 200) throw new Error(`Panasonic login page selhala (HTTP ${res.status})`);
    const csrf = jar.get('_csrf');
    if (!csrf) throw new Error('Panasonic nevrátil _csrf cookie.');

    // 3) jméno + heslo
    res = await fetch(`${PCC_AUTH_BASE}/usernamepassword/login`, {
      method: 'POST',
      headers: {
        'Auth0-Client': PCC_AUTH0_CLIENT,
        'user-agent': PCC_API_UA,
        'content-type': 'application/json',
        cookie: pccCookieHeader(jar)
      },
      body: JSON.stringify({
        client_id: PCC_CLIENT_ID,
        redirect_uri: PCC_REDIRECT_URI,
        tenant: 'pdpauthglb-a1',
        response_type: 'code',
        scope: PCC_SCOPE,
        audience: `https://digital.panasonic.com/${PCC_CLIENT_ID}/api/v1/`,
        _csrf: csrf,
        state,
        _intstate: 'deprecated',
        username: PANASONIC_EMAIL,
        password: PANASONIC_PASSWORD,
        lang: 'en',
        connection: 'PanasonicID-Authentication'
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(20000)
    });
    pccStoreCookies(res, jar);
    if (res.status !== 200) {
      throw new Error(`Panasonic přihlášení odmítnuto (HTTP ${res.status}) — zkontroluj PANASONIC_EMAIL/PASSWORD`);
    }

    // 4) callback s hodnotami ze skrytého formuláře
    const formParams = pccParseHiddenInputs(await res.text());
    if (formParams.mfa_token) {
      throw new Error('Panasonic vyžaduje 2FA potvrzení — přihlas se jednou v Comfort Cloud appce tímto účtem.');
    }
    res = await fetch(`${PCC_AUTH_BASE}/login/callback`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': PCC_BROWSER_UA,
        cookie: pccCookieHeader(jar)
      },
      body: new URLSearchParams(formParams).toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(20000)
    });
    pccStoreCookies(res, jar);
    if (res.status !== 302) throw new Error(`Panasonic callback selhal (HTTP ${res.status})`);

    // 5) poslední redirect nese autorizační kód
    res = await fetch(pccAbsUrl(res.headers.get('location') || ''), {
      headers: { 'user-agent': PCC_BROWSER_UA, cookie: pccCookieHeader(jar) },
      redirect: 'manual',
      signal: AbortSignal.timeout(20000)
    });
    pccStoreCookies(res, jar);
    if (res.status !== 302) throw new Error(`Panasonic redirect selhal (HTTP ${res.status})`);
    code = pccParam(res.headers.get('location') || '', 'code');
  }

  if (!code) throw new Error('Panasonic nevrátil autorizační kód.');

  // 6) výměna kódu za tokeny
  res = await fetch(`${PCC_AUTH_BASE}/oauth/token`, {
    method: 'POST',
    headers: { 'Auth0-Client': PCC_AUTH0_CLIENT, 'user-agent': PCC_API_UA, 'content-type': 'application/json' },
    body: JSON.stringify({
      scope: 'openid',
      client_id: PCC_CLIENT_ID,
      grant_type: 'authorization_code',
      code,
      redirect_uri: PCC_REDIRECT_URI,
      code_verifier: verifier
    }),
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`Panasonic token selhal (HTTP ${res.status})`);
  pccSetTokens(await res.json());

  // 7) přihlášení do ACC → x-client-id
  res = await fetch(`${PCC_ACC_BASE}/auth/v2/login`, {
    method: 'POST',
    headers: pccApiHeaders(false),
    body: JSON.stringify({ language: 0 }),
    signal: AbortSignal.timeout(20000)
  });
  if (res.status === 401 && (await res.clone().text()).includes('4106')) {
    await pccUpdateAppVersion(true);
    res = await fetch(`${PCC_ACC_BASE}/auth/v2/login`, {
      method: 'POST',
      headers: pccApiHeaders(false),
      body: JSON.stringify({ language: 0 }),
      signal: AbortSignal.timeout(20000)
    });
  }
  if (!res.ok) throw new Error(`Panasonic ACC login selhal (HTTP ${res.status})`);
  const clientId = (await res.json().catch(() => ({}))).clientId;
  // Bez clientId by API odmítalo každý požadavek („Missing required header")
  if (!clientId) throw new Error('Panasonic po přihlášení nevrátil clientId.');
  pcc.clientId = clientId;
}

async function pccRefreshTokens() {
  const res = await fetch(`${PCC_AUTH_BASE}/oauth/token`, {
    method: 'POST',
    headers: { 'Auth0-Client': PCC_AUTH0_CLIENT, 'user-agent': PCC_API_UA, 'content-type': 'application/json' },
    body: JSON.stringify({
      scope: pcc.scope,
      client_id: PCC_CLIENT_ID,
      refresh_token: pcc.refreshToken,
      grant_type: 'refresh_token'
    }),
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`Panasonic refresh selhal (HTTP ${res.status})`);
  pccSetTokens(await res.json());
}

async function pccEnsureToken() {
  if (!panasonicEnabled) {
    throw Object.assign(new Error('Panasonic není nakonfigurován (chybí PANASONIC_EMAIL / PANASONIC_PASSWORD).'), { status: 500 });
  }
  if (pcc.accessToken && Date.now() < pcc.expiresAt) return;
  if (pcc.refreshToken) {
    try {
      await pccRefreshTokens();
      return;
    } catch (err) {
      console.error('Panasonic:', err.message);
    }
  }
  await pccAuthenticate();
}

async function pccApiFetch(path, options = {}) {
  await pccEnsureToken();
  const doFetch = () => fetch(PCC_ACC_BASE + path, {
    ...options,
    headers: { ...pccApiHeaders(), ...(options.headers || {}) },
    signal: AbortSignal.timeout(20000)
  });
  let res = await doFetch();
  if (res.status === 401) {
    const text = await res.text();
    if (text.includes('4106')) {
      await pccUpdateAppVersion(true);
    } else {
      pcc.accessToken = null;
      await pccEnsureToken();
    }
    res = await doFetch();
  } else if (res.status === 400) {
    // 4000 „Missing required header": hlavičky z relace (clientId, verze) už
    // neplatí — jednou plné přihlášení načisto a pokus znovu
    const text = await res.clone().text();
    if (/4000|header/i.test(text)) {
      pcc.accessToken = null;
      pcc.refreshToken = null;
      pcc.clientId = null;
      await pccUpdateAppVersion(true);
      await pccAuthenticate();
      res = await doFetch();
    }
  }
  if (!res.ok) {
    throw new Error(`Panasonic API HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`
      + ` (verze appky ${pcc.appVersion}, clientId ${pcc.clientId ? 'ano' : 'ne'})`);
  }
  return res.json();
}

let pccDevCache = { ts: 0, list: [], aquarea: [] };

async function pccGetDevices() {
  if (pccDevCache.list.length && Date.now() - pccDevCache.ts < 10 * 60 * 1000) return pccDevCache;
  const groups = await pccApiFetch('/device/group');
  const list = [];
  const aquarea = [];
  for (const g of (groups && groups.groupList) || []) {
    // Skupina má buď deviceList, nebo (typicky u Aquarea) deviceIdList
    const groupDevices = ('deviceList' in g ? g.deviceList : g.deviceIdList) || [];
    for (const d of groupDevices) {
      if (!d || !d.deviceGuid) continue;
      // Klimatizace mají parameters; zařízení bez nich je Aquarea (tepelné čerpadlo)
      if (d.parameters) {
        list.push({ guid: d.deviceGuid, name: d.deviceName || d.deviceGuid });
      } else {
        // Stav Aquarey (nádrž, zóny) je v záznamu skupiny jen zčásti — cíle a rozsahy
        // (heatSet, heatMin, heatMax) přijdou až z detailu zařízení
        const detail = await pccAquareaDetail(d.deviceGuid);
        aquarea.push({ guid: d.deviceGuid, name: d.deviceName || 'Tepelné čerpadlo', ...pccAquareaFromGroup({ ...d, ...(detail || {}) }) });
      }
    }
  }
  pccDevCache = { ts: Date.now(), list, aquarea };
  return pccDevCache;
}

function aquaNum(v) {
  return typeof v === 'number' && v !== PCC_INVALID_TEMP && v !== 255 ? v : null;
}

// Detail Aquarey jako integrace pro Home Assistant: živý stav (deviceDirect=1),
// při chybě uložený (0). Volá se uvnitř fronty (pccGetDevices), proto bez pccQueued.
// Selže-li obojí, zůstanou data ze skupiny.
async function pccAquareaDetail(guid) {
  for (const direct of [1, 0]) {
    try {
      const j = await pccApiFetch('/remote/v1/app/common/transfer', {
        method: 'POST',
        body: JSON.stringify({ apiName: `/remote/v1/api/devices?gwid=${guid}&deviceDirect=${direct}`, requestMethod: 'GET' })
      });
      const st = j && (Array.isArray(j.status) ? j.status[0] : j.status);
      if (st && typeof st === 'object') return st;
    } catch {}
  }
  return null;
}

// Dům má jedinou topnou zónu. Comfort Cloud hlásí i zónu 2, která nic netopí —
// v appce se neukazuje a povely režimu ji nechávají, jak je.
const AQ_ZONY = [1];

function pccAquareaFromGroup(d) {
  const tankRaw = Array.isArray(d.tankStatus) ? d.tankStatus[0] : d.tankStatus;
  const zonesRaw = Array.isArray(d.zoneStatus) ? d.zoneStatus : [];
  const t = tankRaw || {};
  const cislo = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    online: d.connectionStatus === undefined ? null : d.connectionStatus === 1 || d.connectionStatus === '1',
    // Celé zařízení (kvůli režimu v boxu na Klimě)
    zapnuto: d.operationStatus === undefined ? null : d.operationStatus === 1,
    rezimKod: cislo(d.operationMode),
    ohrevVody: d.forceDHW === undefined ? null : d.forceDHW === 1,
    tankTemp: aquaNum(t.temperatureNow !== undefined ? t.temperatureNow : t.temparatureNow),
    tankTarget: aquaNum(t.heatSet),
    tankOn: t.operationStatus === 1,
    tankMin: cislo(t.heatMin),
    tankMax: cislo(t.heatMax),
    // Venkovní teplota z čidla jednotky (detail zařízení) — zatím jen pro srovnání na počasí
    venku: (v => (typeof v === 'number' && Number.isFinite(v) && v > -60 && v < 60 ? v : null))(typeof d.outdoorNow === 'string' && d.outdoorNow.trim() !== '' ? Number(d.outdoorNow) : d.outdoorNow),
    zones: zonesRaw.map((z, i) => {
      const target = aquaNum(z.heatSet);
      const min = cislo(z.heatMin), max = cislo(z.heatMax);
      // Ekvitermní křivka: heatSet je posun −5…+5. Když rozsah nepřijde, pozná se
      // to podle hodnoty — absolutní cíl topné vody v tomhle rozsahu nebývá.
      const relativni = min !== null && max !== null ? min >= -10 && max <= 10 : (target !== null && target >= -5 && target <= 5);
      return {
        zoneId: cislo(z.zoneId) ?? i + 1,
        name: z.zoneName || ('Zóna ' + (z.zoneId !== undefined ? z.zoneId : '')),
        temp: aquaNum(z.temperatureNow !== undefined ? z.temperatureNow : z.temparatureNow),
        target,
        on: z.operationStatus === 1,
        min, max, relativni,
        pouzita: AQ_ZONY.includes(cislo(z.zoneId) ?? i + 1)
      };
    })
  };
}

// ---------- Ovládání tepelného čerpadla (Aquarea) z boxu na Klimě ----------
// Stejné povely jako integrace pro Home Assistant (aio-panasonic-comfort-cloud):
// vše jde přes common/transfer na /remote/v1/api/devices.
const AQ_REZIMY = {
  topeni: { zona: true, nadrz: false, popis: 'topení' },
  voda: { zona: false, nadrz: true, popis: 'ohřev vody' },
  oboji: { zona: true, nadrz: true, popis: 'topení + voda' },
  vypnuto: { zona: false, nadrz: false, popis: 'vypnuto' }
};
const AQ_MODE_HEAT = 2;   // AquareaUpdateOperationMode.Heat

// Režim podle toho, co je zapnuté (pro zobrazení v appce)
function aquareaRezim(aq) {
  if (!aq) return null;
  const zona = (aq.zones || []).some(z => z.pouzita !== false && z.on);
  if (aq.zapnuto === false || (!zona && !aq.tankOn)) return 'vypnuto';
  return zona && aq.tankOn ? 'oboji' : zona ? 'topeni' : 'voda';
}

// Režim = jeden povel s CELÝM stavem: zóny i nádrž se v Comfort Cloudu nahrazují,
// co se nepošle, samo se přepne zpátky (tak to popisuje i knihovna pro HA)
function aquareaTeloRezimu(aq, rezim) {
  const r = AQ_REZIMY[rezim];
  const cokoli = r.zona || r.nadrz;
  const telo = {
    operationStatus: cokoli ? 1 : 0,
    // Nepoužitá zóna dostane svůj dosavadní stav — posílat se musí, ale měnit ne
    zoneStatus: (aq.zones || []).map(z => ({ zoneId: z.zoneId, operationStatus: z.pouzita === false ? (z.on ? 1 : 0) : (r.zona ? 1 : 0) })),
    tankStatus: { operationStatus: r.nadrz ? 1 : 0 }
  };
  if (cokoli) telo.operationMode = AQ_MODE_HEAT;
  return telo;
}

async function aquareaPovel(guid, bodyParam) {
  await pccQueued(() => pccApiFetch('/remote/v1/app/common/transfer', {
    method: 'POST',
    body: JSON.stringify({ apiName: '/remote/v1/api/devices', requestMethod: 'POST', bodyParam: { gwid: guid, ...bodyParam } })
  }));
  pccDevCache.ts = 0;   // příští načtení vezme čerstvý stav
}

// Jedna akce (režim, posun zóny, voda, ohřát hned) → { telo, uprav, log } nebo { chyba }.
// Stejné pro box na Klimě, program i „Nejsme doma".
function aquareaAkce(aq, b) {
  const cele = v => (Number.isInteger(Number(v)) && v !== '' && v !== null ? Number(v) : null);
  if (b.rezim !== undefined) {
    if (!AQ_REZIMY[b.rezim]) return { chyba: 'Neznámý režim.' };
    const r = AQ_REZIMY[b.rezim];
    return {
      telo: aquareaTeloRezimu(aq, b.rezim),
      uprav: () => { for (const z of aq.zones || []) if (z.pouzita !== false) z.on = r.zona; aq.tankOn = r.nadrz; aq.zapnuto = r.zona || r.nadrz; },
      log: `Tepelné čerpadlo: ${r.popis}`
    };
  }
  if (b.zona !== undefined) {
    const z = (aq.zones || []).find(x => x.zoneId === Number(b.zona && b.zona.zoneId) && x.pouzita !== false);
    if (!z) return { chyba: 'Neznámá zóna.' };
    const v = cele(b.zona.heatSet);
    const min = z.min ?? (z.relativni ? -5 : 20), max = z.max ?? (z.relativni ? 5 : 55);
    if (v === null || v < min || v > max) {
      return { chyba: z.relativni ? `Posun musí být ${min} až +${max} °C.` : `Teplota musí být ${min}–${max} °C.` };
    }
    return { telo: { zoneStatus: [{ zoneId: z.zoneId, heatSet: v }] }, uprav: () => { z.target = v; }, log: null };
  }
  if (b.nadrz !== undefined) {
    const v = cele(b.nadrz);
    const min = aq.tankMin ?? 40, max = aq.tankMax ?? 65;
    if (v === null || v < min || v > max) return { chyba: `Teplota vody musí být ${min}–${max} °C.` };
    return { telo: { tankStatus: { heatSet: v } }, uprav: () => { aq.tankTarget = v; }, log: null };
  }
  if (b.ohrevVody !== undefined) {
    const zap = b.ohrevVody === true;
    return { telo: { forceDHW: zap ? 1 : 0 }, uprav: () => { aq.ohrevVody = zap; },
      log: zap ? 'Tepelné čerpadlo: ohřát vodu hned' : 'Tepelné čerpadlo: ohřev vody hned zrušen' };
  }
  return { chyba: 'Žádná změna.' };
}

// Provede akci: povel, úprava stavu, appka, log. `log: false` = log píše volající.
async function aquareaProvest(aq, b, { log = true } = {}) {
  const a = aquareaAkce(aq, b);
  if (a.chyba) throw Object.assign(new Error(a.chyba), { status: 400 });
  await aquareaPovel(aq.guid, a.telo);
  a.uprav();
  broadcast('aircon', { aircon: state.aircon });
  if (log && a.log) addLog(a.log);
}

const aquareaPrvni = () => ((state.aircon && state.aircon.aquarea) || [])[0] || null;
const aquareaZona = aq => (aq && (aq.zones || []).find(z => z.pouzita !== false)) || null;

app.post('/api/aquarea', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const b = req.body || {};
  const seznam = (state.aircon && state.aircon.aquarea) || [];
  const aq = seznam.find(x => x.guid === b.guid);
  if (!aq) return res.status(400).json({ error: 'Neznámé tepelné čerpadlo.' });
  try {
    await aquareaProvest(aq, b);
  } catch (err) {
    return res.status(err.status || 502).json({ error: err.message });
  }
  res.json({ success: true, aquarea: aq });
});

// ---------- Program tepelného čerpadla (místo plánu v appce Panasonic) ----------
// Stejný každý den. Úsek platí od svého času do začátku dalšího, poslední úsek dne
// pokračuje přes půlnoc až do prvního (úsek v 00:00 není povinný). Povel jde jen
// při přechodu do nového úseku — ruční změna v boxu tak platí do dalšího úseku
// a s programem se nic nepere. Výchozí podle plánu, který byl v Panasonicu.
// Po nasazení vypnutý: plán v Panasonicu se musí nejdřív vypnout.
const AQ_PROGRAM_MAX = 12;
const AQ_VODA_MIN = 30, AQ_VODA_MAX = 65;   // co jde do programu uložit; čerpadlo může mít užší rozsah
function aquareaProgramVychozi() {
  return {
    zapnuto: false,
    topeni: [{ od: '00:00', posun: 0 }, { od: '11:00', posun: 1 }, { od: '17:00', posun: 0 }],
    voda: [{ od: '00:00', teplota: 43 }, { od: '06:00', teplota: null }, { od: '09:00', teplota: 43 }]
  };
}
if (!state.aquareaProgram) state.aquareaProgram = aquareaProgramVychozi();
let aquareaProgramKlic = '';   // den + úseky, které už se provedly

// Ověří program z appky/zálohy → { program } nebo { chyba }
function aquareaProgramOver(p) {
  if (!p || typeof p !== 'object') return { chyba: 'Chybí program.' };
  const seznam = (rady, hodnota, nazev) => {
    if (!Array.isArray(rady) || !rady.length || rady.length > AQ_PROGRAM_MAX) return { chyba: `${nazev}: 1–${AQ_PROGRAM_MAX} úseků.` };
    const out = [];
    for (const r of rady) {
      const m = /^([01]\d|2[0-3]):(00|15|30|45)$/.exec(String(r && r.od || ''));
      if (!m) return { chyba: `${nazev}: čas musí být po čtvrthodinách (HH:MM).` };
      const v = hodnota(r);
      if (v === undefined) return { chyba: `${nazev}: neplatná hodnota v ${r.od}.` };
      out.push({ od: r.od, v });
    }
    out.sort((a, b) => a.od.localeCompare(b.od));
    // Úsek v 00:00 není povinný: před prvním úsekem dne platí poslední z předchozího večera
    if (out.some((r, i) => i && r.od === out[i - 1].od)) return { chyba: `${nazev}: dva úseky ve stejný čas.` };
    return { out };
  };
  const t = seznam(p.topeni, r => (Number.isInteger(r.posun) && r.posun >= -5 && r.posun <= 5 ? r.posun : undefined), 'Topení');
  if (t.chyba) return t;
  const v = seznam(p.voda, r => (r.teplota === null ? null : Number.isInteger(r.teplota) && r.teplota >= AQ_VODA_MIN && r.teplota <= AQ_VODA_MAX ? r.teplota : undefined), 'Voda');
  if (v.chyba) return v;
  // Úsek vody „podle slunce": čeká na výrobu FVE, nejpozději do zadaného času
  // `jenSlunce`: když do toho času nezasvítí, úsek se ten den vynechá (žádný ohřev ze sítě)
  const slunce = {}, jenSlunce = {};
  for (const r of p.voda) {
    if (!r || r.slunce === undefined || r.slunce === null) continue;
    if (!/^([01]\d|2[0-3]):(00|15|30|45)$/.test(String(r.slunce)) || r.teplota === null || String(r.slunce) <= String(r.od)) {
      return { chyba: `Voda: „podle slunce" v ${r.od} potřebuje teplotu a čas „nejpozději" po začátku úseku.` };
    }
    slunce[r.od] = r.slunce;
    if (r.jenSlunce === true) jenSlunce[r.od] = true;
  }
  return { program: { zapnuto: p.zapnuto === true, predpoved: p.predpoved === true,
    topeni: t.out.map(r => ({ od: r.od, posun: r.v })),
    voda: v.out.map(r => ({ od: r.od, teplota: r.v,
      ...(slunce[r.od] ? { slunce: slunce[r.od] } : {}), ...(jenSlunce[r.od] ? { jenSlunce: true } : {}) })) } };
}

// ---- Ohřev vody podle slunce a posun topení podle předpovědi ----
// Úsek vody se `slunce: 'HH:MM'` nezačne hned: do té doby platí předchozí úsek a čeká
// se, až je přebytek (co jde do sítě nebo do baterie, tedy nad spotřebu domu) aspoň
// AQ_SLUNCE_W nepřetržitě AQ_SLUNCE_MIN minut — samotná výroba nestačí, v zimě ji
// spolkne dům a čerpadlo by pak hřálo ze sítě; krátké probliknutí slunce taky ne.
// Nejpozději v zadaný čas začne tak jako tak — s `jenSlunce` se místo toho ten
// den vynechá a dál platí předchozí úsek (v zimě bez slunce žádný ohřev ze sítě, takže
// úsek může zůstat celý rok). Jednou začatý platí do konce.
const AQ_SLUNCE_W = 1500, AQ_SLUNCE_MIN = 10;
// Předpověď: jasný den (9–15 h, oblačnost ≤ 30 %) → posun −1, slunce okny dům ohřeje;
// večer a v noci, když má během 12 h přijít ochlazení aspoň o 5 °C → posun +1 předem
// (podlahovka reaguje pomalu).
const AQ_JASNO_OBLACNOST = 30, AQ_OCHLAZENI_C = 5;
function aquareaPredpovedKorekce(now = Date.now(), sloty = pocasiSloty, w = state.weather) {
  const h = pragueTime(now).hour;
  const vse = Object.values(sloty || {}).flatMap(d => Object.values(d || {}));
  if (h >= 9 && h < 15) {
    const dnes = pragueDateString(now);
    const den = vse.filter(s => pragueDateString(s.t) === dnes && [9, 12, 15].includes(pragueTime(s.t).hour) && typeof s.oblacnost === 'number');
    const ted = w && typeof w.oblacnost === 'number' ? w.oblacnost : null;
    if (den.length >= 2 && den.reduce((a, s) => a + s.oblacnost, 0) / den.length <= AQ_JASNO_OBLACNOST && (ted === null || ted <= 50)) {
      return { korekce: -1, duvod: 'jasno' };
    }
  }
  if ((h >= 18 || h < 6) && w && typeof w.tempC === 'number') {
    const dalsi = vse.filter(s => s.t > now && s.t <= now + 12 * 3600000 && typeof s.tempC === 'number');
    if (dalsi.length && Math.min(...dalsi.map(s => s.tempC)) <= w.tempC - AQ_OCHLAZENI_C) return { korekce: 1, duvod: 'ochlazeni' };
  }
  return { korekce: 0, duvod: null };
}
function aquareaPrebytekW() {
  const sx = state.solax;
  if (!sx || !cerstve(sx.fetchedAt) || typeof sx.feedinKw !== 'number') return null;
  return Math.round((Math.max(0, sx.feedinKw) + Math.max(0, typeof sx.batPowerKw === 'number' ? sx.batPowerKw : 0)) * 1000);
}
// Od kdy přebytek nepřetržitě drží nad prahem (null = teď ne / bez dat). Mezera mezi
// kontrolami delší než 5 min = nevíme, co bylo mezitím → počítá se znovu.
let aqPrebytekOd = null, aqPrebytekNaposled = 0;
function aquareaSviti(prebytekW, now) {
  const mezera = now - aqPrebytekNaposled > 5 * 60000 || now < aqPrebytekNaposled;
  aqPrebytekNaposled = now;
  if (typeof prebytekW !== 'number' || prebytekW < AQ_SLUNCE_W) { aqPrebytekOd = null; return false; }
  if (aqPrebytekOd === null || mezera) aqPrebytekOd = now;
  return now - aqPrebytekOd >= AQ_SLUNCE_MIN * 60000;
}

// Aktuální úsek obou seznamů (pražský čas) → { topeni, voda, klic, stav }
// `kontext` jde v testech podvrhnout: { prebytekW, korekce }.
function aquareaProgramUsek(program, now = Date.now(), kontext = null) {
  const pt = pragueTime(now);
  const ted = String(pt.hour).padStart(2, '0') + ':' + String(pt.minute).padStart(2, '0');
  const den = pragueDateString(now);
  // Před prvním úsekem dne pokračuje poslední úsek z předchozího večera
  const index = rady => { let i = -1; rady.forEach((r, j) => { if (r.od <= ted) i = j; }); return i < 0 ? rady.length - 1 : i; };
  const ti = index(program.topeni), vi = index(program.voda);
  const topeniUsek = program.topeni[ti];
  let voda = program.voda[vi];
  const stav = { korekce: 0, duvod: null, vodaCeka: null };
  let vynechano = false;
  // Voda podle slunce: dokud nezačne, platí předchozí úsek
  if (voda.slunce && vi >= 0) {
    const zacal = state.aquareaSlunce && state.aquareaSlunce.den === den && state.aquareaSlunce.od === voda.od;
    const sviti = aquareaSviti(kontext && 'prebytekW' in kontext ? kontext.prebytekW : aquareaPrebytekW(), now);
    if (!zacal && voda.jenSlunce && ted >= voda.slunce && ted >= voda.od) {
      // Nezasvítilo včas → dnes bez ohřevu, platí předchozí úsek
      vynechano = true;
      stav.vodaVynechano = { od: voda.od, teplota: voda.teplota };
      voda = program.voda[(vi - 1 + program.voda.length) % program.voda.length];
    } else if (zacal || sviti || ted >= voda.slunce || ted < voda.od) {
      if (!zacal && ted >= voda.od) state.aquareaSlunce = { den, od: voda.od };
    } else {
      stav.vodaCeka = { od: voda.od, nejpozdeji: voda.slunce, teplota: voda.teplota, ...(voda.jenSlunce ? { jenSlunce: true } : {}) };
      voda = program.voda[(vi - 1 + program.voda.length) % program.voda.length];
    }
  }
  // Posun topení podle předpovědi
  let topeni = topeniUsek;
  if (program.predpoved) {
    const k = kontext && kontext.korekce ? kontext.korekce : aquareaPredpovedKorekce(now);
    if (k.korekce) {
      stav.korekce = k.korekce; stav.duvod = k.duvod;
      topeni = { ...topeniUsek, posun: Math.max(-5, Math.min(5, topeniUsek.posun + k.korekce)) };
    }
  }
  return { topeni, voda, stav,
    klic: `${den} ${topeniUsek.od} ${program.voda[vi].od}${stav.vodaCeka || vynechano ? ' cekam' : ''}${stav.korekce ? ' k' + stav.korekce : ''}` };
}

// Co udělat, aby čerpadlo odpovídalo úseku → seznam akcí pro aquareaProvest
function aquareaProgramKroky(aq, usek) {
  const kroky = [];
  const zona = aquareaZona(aq);
  const topi = !!(zona && zona.on);
  const vodaChci = usek.voda.teplota !== null;
  // Voda: zapnout/vypnout nádrž jde přes režim (zóny a nádrž se posílají spolu)
  if (vodaChci !== !!aq.tankOn) {
    kroky.push({ rezim: vodaChci ? (topi ? 'oboji' : 'voda') : (topi ? 'topeni' : 'vypnuto') });
  }
  // Teplota mimo rozsah čerpadla (např. 30 °C, když dovolí nejníž 40) se srovná na jeho mez
  const vodaCil = vodaChci ? Math.min(aq.tankMax ?? 65, Math.max(aq.tankMin ?? 40, usek.voda.teplota)) : null;
  if (vodaChci && aq.tankTarget !== vodaCil) kroky.push({ nadrz: vodaCil });
  // Topení jen když topí — v létě je vypnuté a program na něj nesahá
  if (topi && zona.target !== usek.topeni.posun) kroky.push({ zona: { zoneId: zona.zoneId, heatSet: usek.topeni.posun } });
  return kroky;
}

async function runAquareaProgram(now = Date.now()) {
  const program = state.aquareaProgram;
  const aq = aquareaPrvni();
  if (!program || !program.zapnuto || !aq || awayActive(now)) return;
  const usek = aquareaProgramUsek(program, now);
  // Co program právě dělá navíc (čeká na slunce, posun podle předpovědi) — pro appku
  const stavJson = JSON.stringify(usek.stav);
  if (stavJson !== JSON.stringify(state.aquareaProgramStav || null)) {
    state.aquareaProgramStav = usek.stav;
    broadcast('aquareaProgramStav', { aquareaProgramStav: usek.stav });
  }
  if (usek.klic === aquareaProgramKlic) return;
  aquareaProgramKlic = usek.klic;
  const kroky = aquareaProgramKroky(aq, usek);
  if (!kroky.length) return;
  const hotovo = [];
  for (const k of kroky) {
    try {
      await aquareaProvest(aq, k, { log: false });
      hotovo.push(k.rezim ? AQ_REZIMY[k.rezim].popis : k.nadrz !== undefined ? `voda ${k.nadrz} °C`
        : `topení ${k.zona.heatSet > 0 ? '+' : ''}${k.zona.heatSet} °C`);
    } catch (err) {
      hotovo.push(`chyba (${String(err.message).slice(0, 60)})`);
      aquareaProgramKlic = '';   // zkusí se znovu při dalším běhu
      break;
    }
  }
  const pozn = [];
  if (usek.stav.korekce) pozn.push(usek.stav.duvod === 'jasno' ? 'jasno, posun −1' : 'přijde ochlazení, posun +1');
  if (usek.stav.vodaCeka) pozn.push(`voda čeká na slunce, ${usek.stav.vodaCeka.jenSlunce ? 'jinak se vynechá v' : 'nejpozději'} ${usek.stav.vodaCeka.nejpozdeji}`);
  if (usek.stav.vodaVynechano) pozn.push(`ohřev vody z ${usek.stav.vodaVynechano.od} vynechán, nesvítilo`);
  addLog(`Tepelné čerpadlo (program): ${hotovo.join(', ')}${pozn.length ? ` (${pozn.join('; ')})` : ''}`);
}

app.post('/api/aquarea/program', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const o = aquareaProgramOver(req.body && req.body.program);
  if (o.chyba) return res.status(400).json({ error: o.chyba });
  const zapnul = o.program.zapnuto && !(state.aquareaProgram && state.aquareaProgram.zapnuto);
  state.aquareaProgram = o.program;
  state.aquareaProgramUpraveno = true;
  aquareaProgramKlic = '';   // nový program se hned dorovná
  // Hned do zálohy: restart před pravidelným uložením by jinak vrátil starý program
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  broadcast('aquareaProgram', { aquareaProgram: state.aquareaProgram });
  if (zapnul) addLog('Tepelné čerpadlo: program zapnut');
  try { await runAquareaProgram(); } catch {}
  res.json({ ok: true, aquareaProgram: state.aquareaProgram });
});

app.post('/api/aquarea/program/restore', (req, res) => {
  const o = aquareaProgramOver(req.body && req.body.program);
  if (o.chyba) return res.status(400).json({ error: o.chyba });
  if (!state.aquareaProgramUpraveno) {
    state.aquareaProgram = o.program;
    broadcast('aquareaProgram', { aquareaProgram: state.aquareaProgram });
  }
  res.json({ ok: true });
});

// ---- „Nejsme doma" a tepelné čerpadlo ----
// Odchod: voda vypnutá; topí-li se, posun křivky na minimum (−5). Netopí-li se
// (léto), zůstane vypnuté. Návrat: zpátky, jak bylo.
function aquareaOdchodPlan(aq) {
  const zona = aquareaZona(aq);
  const pred = { guid: aq.guid, rezim: aquareaRezim(aq), posun: zona && typeof zona.target === 'number' ? zona.target : null };
  const kroky = [];
  if (pred.rezim === 'oboji' || pred.rezim === 'topeni') {
    if (pred.rezim === 'oboji') kroky.push({ rezim: 'topeni' });
    const min = zona ? (zona.min ?? -5) : -5;
    if (zona && zona.target !== min) kroky.push({ zona: { zoneId: zona.zoneId, heatSet: min } });
  } else if (pred.rezim === 'voda') {
    kroky.push({ rezim: 'vypnuto' });
  }
  return { pred, kroky };
}

// Návrat: topení jak bylo (i s posunem), voda VŽDY zapnutá na 43 °C — i když byla
// při odchodu zrovna vypnutá (např. v programovém okně 6–9), po návratu se má mýt
const AQ_NAVRAT_VODA = 43;
function aquareaNavratPlan(pred, aq) {
  const kroky = [];
  if (!pred || !AQ_REZIMY[pred.rezim]) return kroky;
  const topi = pred.rezim === 'oboji' || pred.rezim === 'topeni';
  const rezim = topi ? 'oboji' : 'voda';
  if (aquareaRezim(aq) !== rezim) kroky.push({ rezim });
  if (aq.tankTarget !== AQ_NAVRAT_VODA) kroky.push({ nadrz: AQ_NAVRAT_VODA });
  const zona = aquareaZona(aq);
  if (zona && topi && typeof pred.posun === 'number' && zona.target !== pred.posun) {
    kroky.push({ zona: { zoneId: zona.zoneId, heatSet: pred.posun } });
  }
  return kroky;
}

// Provede kroky jeden po druhém → popis pro log, nebo null když nebylo co dělat
async function aquareaKrokyProvest(aq, kroky) {
  if (!kroky.length) return null;
  const hotovo = [];
  for (const k of kroky) {
    await aquareaProvest(aq, k, { log: false });
    hotovo.push(k.rezim ? AQ_REZIMY[k.rezim].popis : k.nadrz !== undefined ? `voda ${k.nadrz} °C`
      : `topení ${k.zona.heatSet > 0 ? '+' : ''}${k.zona.heatSet} °C`);
  }
  return `tepelné čerpadlo: ${hotovo.join(', ')}`;
}

// Diagnostika: struktura skupin a zařízení z Comfort Cloudu (bez parametrů a celých GUID)
// + surové odpovědi Aquarea stavu pro ladění Tepelka
app.get('/api/aircon/debug', async (req, res) => {
  if (!panasonicEnabled) return res.json({ enabled: false });
  try {
    const groups = await pccQueued(() => pccApiFetch('/device/group'));
    const groupsOut = (groups.groupList || []).map(g => ({
      groupName: g.groupName,
      keys: Object.keys(g),
      devices: (('deviceList' in g ? g.deviceList : g.deviceIdList) || []).map(d => ({
        name: d.deviceName,
        guidPrefix: String(d.deviceGuid || '').slice(0, 10) + '…',
        deviceType: d.deviceType,
        hasParameters: !!d.parameters,
        keys: Object.keys(d),
        // Aquarea: surové zóny a nádrž (kvůli heatMin/heatMax a režimům)
        ...(d.parameters ? {} : { operationStatus: d.operationStatus, operationMode: d.operationMode, forceDHW: d.forceDHW,
          zoneStatus: d.zoneStatus, tankStatus: d.tankStatus })
      }))
    }));

    const aquaTests = [];
    for (const g of groups.groupList || []) {
      for (const d of (('deviceList' in g ? g.deviceList : g.deviceIdList) || [])) {
        if (!d || !d.deviceGuid || d.parameters) continue;
        for (const direct of [1, 0]) {
          try {
            const raw = await pccQueued(() => pccApiFetch('/remote/v1/app/common/transfer', {
              method: 'POST',
              body: JSON.stringify({
                apiName: `/remote/v1/api/devices?gwid=${d.deviceGuid}&deviceDirect=${direct}`,
                requestMethod: 'GET'
              })
            }));
            aquaTests.push({ device: d.deviceName, direct, data: raw });
          } catch (err) {
            aquaTests.push({ device: d.deviceName, direct, error: err.message });
          }
        }
      }
    }

    res.json({ groups: groupsOut, aquarea: aquaTests });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});


const PCC_MODES = { auto: 0, dry: 1, cool: 2, heat: 3, fan: 4 };
const PCC_MODE_NAMES = ['auto', 'dry', 'cool', 'heat', 'fan'];

function pccTemp(v) {
  return typeof v === 'number' && v !== PCC_INVALID_TEMP ? v : null;
}

async function pccGetStatus(guid) {
  const data = await pccApiFetch('/deviceStatus/' + encodeURIComponent(guid));
  const p = (data && data.parameters) || {};
  return {
    power: p.operate === 1,
    mode: PCC_MODE_NAMES[p.operationMode] || null,
    eco: typeof p.ecoMode === 'number' ? p.ecoMode : null, // 0 auto, 1 výkonný, 2 tichý
    targetTemp: pccTemp(p.temperatureSet),
    insideTemp: pccTemp(p.insideTemperature),
    outsideTemp: pccTemp(p.outTemperature)
  };
}

// Teplotní automatika: když teplota v pokoji stoupne na onTemp, zapne chlazení
// na coolTemp °C; vypne, až klesne pod offTemp °C (hystereze). Mezi přepnutími platí
// minimální doba chodu i klidu (TEMP_AUTO_MIN_ON_MS / TEMP_AUTO_MIN_OFF_MS).
const TEMP_AUTO_RULES = [
  // Obývák je denní místnost — nemá smysl ho brzdit tichým režimem, ať chladí naplno
  { key: 'obyvak', room: 'Obývák', quiet: false },
  { key: 'loznice', room: 'Ložnice', quiet: true },
  { key: 'elenka', room: 'Elenka', quiet: true },
  { key: 'miky', room: 'Miky', quiet: true }
];

// Spínací teplota je jedna společná pro všechny pokoje (jezdec v appce, 18–25 °C).
// Poslední stav zapnutí, který o klimatizaci víme — buď z pollu, nebo protože jsme ho sami
// nastavili. Slouží k rozpoznání změny, kterou udělal někdo jiný (dálkový ovladač, appka
// Panasonic): poller ji pak zapíše do logu.
const airconLastPower = new Map(); // guid -> true/false

// Jediná cesta, kudy jdou povely do klimatizace. Díky tomu si vlastní akci zapamatujeme
// a poller ji nehlásí jako zásah zvenčí.
async function pccControl(guid, parameters) {
  await pccQueued(() => pccApiFetch('/deviceStatus/control', {
    method: 'POST',
    body: JSON.stringify({ deviceGuid: guid, parameters })
  }));
  if (parameters.operate !== undefined) airconLastPower.set(guid, parameters.operate === 1);
}

// Zapíše do logu změnu zapnutí, kterou appka neudělala — dálkový ovladač, appka Panasonic,
// nebo náš povel neprošel. Vlastní akce se sem nedostanou, ty si pamatuje pccControl.
function noteAirconExternalChanges(devices) {
  for (const d of devices) {
    if (typeof d.power !== 'boolean') continue;   // stav neznámý → nehádat
    const prev = airconLastPower.get(d.guid);
    // Poprvé po startu jen zapamatovat, ať se nehlásí „změna" proti prázdnu
    if (prev !== undefined && prev !== d.power) {
      addLog(`${d.name}: ${d.power ? 'zapnuto' : 'vypnuto'} (mimo appku)`);
      tempAutoDisableByHand(d.name, 'zásah mimo appku');
    }
    airconLastPower.set(d.guid, d.power);
  }
}

// Odvozené hodnoty drží stejné rozestupy jako původní napevno psané pravidlo (22/20,5/20):
//   vypnout  = zapnout − 1 °C
//   chladit na = zapnout − 2 °C  (o kus pod vypínací mezí, ať klima opravdu dochladí)
const TEMP_AUTO_ON_MIN = 18;
const TEMP_AUTO_ON_MAX = 25;
// Obývák má vlastní rozsah jezdce a strop chlazení: i při vysoké mezi se má dochladit
// pořádně, ne jen o dva stupně (26 → 22, ne 26 → 24)
const TEMP_AUTO_ROOM_LIMITS = { obyvak: { min: 22, max: 26, coolMax: 22 } };
function tempAutoLimits(roomKey) {
  return TEMP_AUTO_ROOM_LIMITS[roomKey]
    || { min: TEMP_AUTO_ON_MIN, max: TEMP_AUTO_ON_MAX, coolMax: null };
}
function tempAutoLevels(roomKey) {
  const own = roomKey !== undefined ? state.tempAutoOnRooms[roomKey] : undefined;
  const onTemp = own !== undefined ? own : state.tempAutoOn;
  const { coolMax } = tempAutoLimits(roomKey);
  const coolTemp = coolMax === null ? onTemp - 2 : Math.min(coolMax, onTemp - 2);
  return { onTemp, offTemp: onTemp - 1, coolTemp };
}
// Zima: jezdec je CÍLOVÁ teplota, ne spínací mez. Zapne se při rozdílu 2 °C na
// kteroukoli stranu (topení i chlazení — o to se v režimu AUTO postará jednotka),
// vypne, jakmile je pokoj do 1 °C od cíle. Rozsah je pro všechny pokoje stejný:
// cílová teplota znamená totéž bez ohledu na to, kde se měří.
const TEMP_AUTO_WINTER_MIN = 18;
const TEMP_AUTO_WINTER_MAX = 24;
const TEMP_AUTO_WINTER_ON_DIFF = 2;
const TEMP_AUTO_WINTER_OFF_DIFF = 1;
function tempAutoWinterTarget(roomKey) {
  const own = roomKey !== undefined ? state.tempAutoWinterRooms[roomKey] : undefined;
  return own !== undefined ? own : state.tempAutoWinter;
}
// Minimální doby chodu i klidu — ať kompresor necyklu je po pár minutách
const TEMP_AUTO_MIN_OFF_MS = 20 * 60 * 1000; // po vypnutí drž vypnuté aspoň 20 min
const TEMP_AUTO_MIN_ON_MS = 20 * 60 * 1000;  // po zapnutí nech běžet aspoň 20 min
const tempAutoOffAt = {}; // key -> čas posledního vypnutí automatikou
const tempAutoOnAt = {};  // key -> čas posledního zapnutí automatikou

// Vypnutí přepínače teplotní automatiky vypne i samotnou klimatizaci —
// jinak by v pokoji zůstala běžet v tom stavu, v jakém ji automatika nechala.
async function tempAutoTurnOff(rule) {
  const dev = findAircon(rule.room);
  if (!dev || dev.power !== true) return; // nenašli jsme ji, nebo už je vypnutá
  try {
    await pccControl(dev.guid, { operate: 0 });
    dev.power = false;
    addLog(`${dev.name}: vypnuto (teplotní automatika vypnuta)`);
    broadcast('aircon', { aircon: state.aircon });
  } catch (err) {
    addLog(`Teplotní automatika ${rule.room}: vypnutí klimatizace selhalo (${err.message.slice(0, 100)})`, 'error');
  }
}

// Podle čeho se v pokoji rozhoduje: přednost má Shelly čidlo (měří v obytné zóně),
// náhradou je čidlo v klimatizaci (u stropu, ukazuje víc). Přepnutí zdroje se zapisuje
// jen při změně — jinak by to při každém cyklu přidalo řádek do logu.
// Ticho čidla není chyba (hlásí jen při změně), ale dlouhé ticho může znamenat i vybitou
// baterku — zapíše se proto jednou při změně stavu, ne každý cyklus.
const sensorStateLogged = {};
function noteSensorState(roomKey) {
  const s = state.sensors[roomKey];
  const st = !s || typeof s.tempC !== 'number' ? 'bez dat'
    : (s.reportedAt && Date.now() - s.reportedAt > SENSOR_SILENCE_LOG_MS ? 'ticho' : 'ok');
  if (sensorStateLogged[roomKey] === st) return;
  const first = sensorStateLogged[roomKey] === undefined;
  sensorStateLogged[roomKey] = st;
  if (first && st === 'ok') return;   // běžný start, není co hlásit
  const label = (TEMP_AUTO_RULES.find(r => r.key === roomKey) || {}).room || roomKey;
  // Ticho čidla není chyba (hlásí jen při změně teploty), takže do logu nepatří.
  // Že pokoj zrovna nemá podle čeho jet, je vidět na Klimatu — chybí tam teplota.
  void label;
}

// Pokoj s čidlem se řídí VÝHRADNĚ podle něj — žádný náhradní zdroj. Pokoje bez čidla
// jedou podle čidla v klimatizaci.
function roomTemp(roomKey, dev) {
  if (TEMP_SENSORS[roomKey]) {
    noteSensorState(roomKey);
    return { temp: sensorTempC(roomKey), source: 'čidlo' };
  }
  return { temp: dev && typeof dev.insideTemp === 'number' ? dev.insideTemp : null, source: 'klimatizace' };
}

// Teploty v pokojích pro graf na stránce Klima. Bere jen to, co poll právě přinesl —
// žádné dotazy navíc. Vzorek po 5 min stačí, tak často se teploty stejně obnovují.
const AIRCON_HISTORY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
function recordAirconTemps(devices) {
  const now = Date.now();
  const temps = {};
  for (const d of devices || []) {
    if (typeof d.insideTemp === 'number') temps[d.guid] = d.insideTemp;
  }
  const sens = {};
  for (const room of Object.keys(TEMP_SENSORS)) {
    const s = state.sensors[room];
    if (s && typeof s.tempC === 'number') sens[room] = s.tempC;
  }
  if (!Object.keys(temps).length && !Object.keys(sens).length) return;
  state.airconHistory.push({ t: now, temps, sens });
  state.airconHistory = state.airconHistory.filter(x => now - x.t <= AIRCON_HISTORY_MAX_AGE_MS);
  broadcast('airconHistory', { history: state.airconHistory });
}

// Zásah do klimatizace od člověka (tlačítka v appce, dálkový ovladač, časovač,
// asistent) shodí přepínač
// teplotní automatiky toho pokoje — ať automatika nepřepíše, co si člověk právě nastavil.
//
// POZOR: na rozdíl od ručního vypnutí přepínače tady klimatizací NEHÝBEME. Vypnutí
// přepínače jinak klimatizaci zhasne (viz /api/tempauto) — což by tady bylo obráceně:
// zapneš ji ručně a appka by ti ji hned zase vypnula.
function tempAutoDisableByHand(deviceName, why) {
  const n = cz(deviceName || '');
  if (!n) return;
  const rule = TEMP_AUTO_RULES.find(r => n.includes(cz(r.room)) || cz(r.room).includes(n));
  if (!rule || !state.tempAuto[rule.key]) return;
  state.tempAuto[rule.key] = false;
  addLog(`Teplotní automatika ${rule.room}: vypnuta (${why})`);
  broadcast('tempAuto', { tempAuto: state.tempAuto });
}

async function evaluateTempAuto(devices) {
  for (const rule of TEMP_AUTO_RULES) {
    if (!state.tempAuto[rule.key]) continue;
    // Mez se bere per pokoj — obývák má vlastní, zbytek společnou
    const { onTemp, offTemp, coolTemp } = tempAutoLevels(rule.key);
    const rn = cz(rule.room);
    const dev = (devices || []).find(d => cz(d.name).includes(rn) || rn.includes(cz(d.name)));
    if (!dev) continue;
    const { temp, source } = roomTemp(rule.key, dev);
    if (typeof temp !== 'number') continue;
    const src = TEMP_SENSORS[rule.key] ? ` (${source})` : '';
    // Po restartu nevíme, jak dlouho už jednotka běží. Bereme to, jako by se právě zapnula —
    // nechat ji chvíli běžet navíc je menší zlo než ji po pár minutách zase shodit.
    if (dev.power === true && !tempAutoOnAt[rule.key]) tempAutoOnAt[rule.key] = Date.now();

    let parameters = null, msg = null;
    const now = Date.now();
    const canTurnOn = now >= (tempAutoOffAt[rule.key] || 0) + TEMP_AUTO_MIN_OFF_MS;
    const canTurnOff = now >= (tempAutoOnAt[rule.key] || 0) + TEMP_AUTO_MIN_ON_MS;
    if (isWinter()) {
      // Zima: pásmo kolem cílové teploty, jednotka si v AUTO topení i chlazení řídí sama
      const cil = tempAutoWinterTarget(rule.key);
      const rozdil = Math.abs(temp - cil);
      if (rozdil >= TEMP_AUTO_WINTER_ON_DIFF && dev.power !== true && canTurnOn) {
        parameters = { operate: 1, operationMode: PCC_MODES.auto, temperatureSet: cil, ecoMode: rule.quiet ? 2 : 0 };
        msg = `${dev.name}: zapnuto AUTO na ${cil} °C (v pokoji ${temp} °C${src})`;
      } else if (rozdil <= TEMP_AUTO_WINTER_OFF_DIFF && dev.power === true && canTurnOff) {
        parameters = { operate: 0 };
        msg = `${dev.name}: vypnuto (v pokoji ${temp} °C${src}, cíl ${cil} °C)`;
      }
    } else if (temp >= onTemp && dev.power !== true && canTurnOn) {
      parameters = { operate: 1, operationMode: PCC_MODES.cool, temperatureSet: coolTemp, ecoMode: rule.quiet ? 2 : 0 };
      msg = `${dev.name}: zapnuto chlazení ${coolTemp} °C (v pokoji ${temp} °C${src}, mez ${onTemp} °C)`;
    } else if (temp <= offTemp && dev.power === true && canTurnOff) {
      parameters = { operate: 0 };
      msg = `${dev.name}: vypnuto (v pokoji ${temp} °C${src})`;
    }
    if (!parameters) continue;
    try {
      await pccControl(dev.guid, parameters);
      dev.power = parameters.operate === 1;
      // Start minimální doby klidu, resp. chodu
      if (parameters.operate === 0) { tempAutoOffAt[rule.key] = Date.now(); delete tempAutoOnAt[rule.key]; }
      else tempAutoOnAt[rule.key] = Date.now();
      if (parameters.temperatureSet !== undefined) dev.targetTemp = parameters.temperatureSet;
      if (parameters.operationMode !== undefined) dev.mode = isWinter() ? 'auto' : 'cool';
      if (parameters.ecoMode !== undefined) dev.eco = parameters.ecoMode;
      // Spínání klimatizace automatikou se do logu nepíše — je vidět na časové ose
      broadcast('aircon', { aircon: state.aircon });
    } catch (err) {
      addLog(`Teplotní automatika ${rule.room}: příkaz selhal (${err.message.slice(0, 100)})`, 'error');
    }
  }
}

let airconPollRunning = false;
// Selhání Panasonicu se do logu zapíše jednou. Povedené připojení se nezapisuje
// vůbec — hláška „vše v pořádku" do logu hlavních událostí nepatří, a hlavně by
// tenhle příznak zvedla a pozdější chybu by tím spolkla.
let airconChybaZalogovana = false;

async function pollAircon() {
  if (!panasonicEnabled || airconPollRunning) return;
  airconPollRunning = true;
  try {
    // Skupiny čteme čerstvé — nesou i aktuální stav Aquarey (nádrž, zóny)
    pccDevCache.ts = 0;
    const { list: devices, aquarea } = await pccQueued(() => pccGetDevices());
    const out = [];
    for (const d of devices) {
      try {
        const status = await pccQueued(() => pccGetStatus(d.guid));
        out.push({ guid: d.guid, name: d.name, ...status });
      } catch {
        out.push({ guid: d.guid, name: d.name, power: null });
      }
      await delay(500);
    }

    noteAirconExternalChanges(out);
    recordAirconTemps(out);

    // Časová osa: segmenty běhu klimatizací (dynamické klíče ac_<guid>)
    const nowTs = Date.now();
    for (const d of out) {
      const key = 'ac_' + d.guid;
      if (!state.timeline[key]) state.timeline[key] = [];
      if (d.power === true) {
        const segs = state.timeline[key];
        const last = segs[segs.length - 1];
        if (last && nowTs - last.to <= TIMELINE_GAP_MS) last.to = nowTs;
        else segs.push({ from: nowTs, to: nowTs });
      }
    }
    pruneTimeline();
    broadcast('timeline', { timeline: state.timeline });

    state.aircon = { devices: out, aquarea, error: null, fetchedAt: new Date().toISOString() };
    broadcast('aircon', { aircon: state.aircon });

    // Teplotní automatika vyhodnotíme z čerstvých teplot
    await evaluateTempAuto(out);
  } catch (err) {
    // Razítko posledního POVEDENÉHO dotazu si necháme (stejně jako wallbox a Infigy) —
    // bez něj by hlídač neměl podle čeho počítat stáří a jeden neúspěšný dotaz na
    // Panasonic (vypršelý token, zaseknutý cloud) by hlásil výpadek okamžitě.
    state.aircon = { devices: state.aircon.devices || [], aquarea: state.aircon.aquarea || [],
      error: err.message, fetchedAt: state.aircon.fetchedAt };
    if (!airconChybaZalogovana) {
      airconChybaZalogovana = true;
      addLog('Klima: připojení k Panasonic selhalo — ' + err.message.slice(0, 140), 'error');
    }
    broadcast('aircon', { aircon: state.aircon });
  } finally {
    airconPollRunning = false;
  }
}

if (panasonicEnabled) {
  // Panasonic (klimatizace + nádrž TČ = bojler 1) zůstává na 5 min — Comfort Cloud
  // je na četnost dotazů citlivý a bojlery mají mít 5 min tak jako tak
  scheduleEvery(pollAircon, 5 * 60 * 1000, 80000); // offset 80 s
}

// ---------- Spotřeba tepelného čerpadla (Aquarea) ----------
// Comfort Cloud vede spotřebu TČ po dnech: topení, chlazení a ohřev vody v kWh.
// Jde přes stejný proxy common/transfer jako stav (apiName /remote/v1/api/consumption,
// dataMode 1 = jeden záznam za každý den měsíce z `date`). Živý příkon cloud nemá,
// dnešek se doplňuje zhruba po hodinách. -255 = den, který ještě data nemá.
const TC_SPOTREBA_API = '/remote/v1/api/consumption';
// Dva roky: venkovní teplota a TČ ke srovnání se stejným měsícem loni
const TC_SPOTREBA_DNU = 800;
const TC_HISTORIE_OD = '2025-01';
const TC_SPOTREBA_TIK_MS = 60 * 60 * 1000;
const TC_NEZNAMO = -255;

function tcPosunPrahy(datum) {
  // Pražský posun v poledne toho dne: "+01:00" v zimě, "+02:00" v létě
  const poledne = Date.UTC(+datum.slice(0, 4), +datum.slice(5, 7) - 1, +datum.slice(8, 10), 12);
  const h = pragueTime(poledne).hour - 12;
  return `${h >= 0 ? '+' : '-'}${String(Math.abs(h)).padStart(2, '0')}:00`;
}

function tcSpotrebaTelo(guid, datum) {
  return {
    apiName: TC_SPOTREBA_API,
    requestMethod: 'POST',
    bodyParam: { gwid: guid, dataMode: 1, date: datum.replace(/-/g, ''), osTimezone: tcPosunPrahy(datum) }
  };
}

// Hodinová spotřeba: dataMode 0 = hodiny jednoho dne. Comfort Cloud ji dávat nemusí —
// co nejde rozebrat jako hodiny daného dne, se zahodí. Klíč 'YYYY-MM-DD HH' (Praha).
const TC_HODINY_DNU = 40;
function tcSpotrebaHodinyTelo(guid, datum) {
  const t = tcSpotrebaTelo(guid, datum);
  return { ...t, bodyParam: { ...t.bodyParam, dataMode: 0 } };
}
function aquareaHodinyRozeber(j, datum) {
  const kwh = v => {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) && n !== TC_NEZNAMO && n >= 0 && n < 50 ? Math.round(n * 1000) / 1000 : null;
  };
  const seznam = j && Array.isArray(j.historyDataList) ? j.historyDataList : [];
  const out = [];
  seznam.forEach((z, i) => {
    const dt = String((z && z.dataTime) || '');
    let h = null, m;
    if ((m = /^(\d{4})(\d{2})(\d{2})(\d{2})$/.exec(dt))) { if (`${m[1]}-${m[2]}-${m[3]}` === datum) h = +m[4]; }
    else if (/^\d{1,2}$/.test(dt)) h = +dt;
    else if (!dt && seznam.length === 24) h = i;
    if (h === null || h < 0 || h > 23) return;
    const topeni = kwh(z.heatConsumption), voda = kwh(z.tankConsumption);
    if (topeni === null && voda === null) return;
    out.push({ k: datum + ' ' + String(h).padStart(2, '0'), topeni, voda });
  });
  return out;
}
function tcHodinySluc(nove, now = Date.now()) {
  const t = state.tcSpotreba;
  const od = pragueDateString(now - TC_HODINY_DNU * 86400000);
  const mapa = new Map((t.hodiny || []).map(x => [x.k, x]));
  for (const x of nove) mapa.set(x.k, x);
  t.hodiny = [...mapa.values()].filter(x => x.k >= od).sort((a, b) => a.k.localeCompare(b.k));
}
// Dnešek každou hodinu, včerejšek jednou (ať se dopíše jeho konec)
async function tcHodinyPoll(guid, now = Date.now()) {
  const t = state.tcSpotreba;
  const dnes = pragueDateString(now), vcera = pragueDateString(now - 86400000);
  const dny = t.hodinyVcera === vcera ? [dnes] : [vcera, dnes];
  let nalezeno = 0;
  for (const d of dny) {
    const j = await pccQueued(() => pccApiFetch('/remote/v1/app/common/transfer', {
      method: 'POST', body: JSON.stringify(tcSpotrebaHodinyTelo(guid, d))
    }));
    if (tcOdmitnuti(j)) return 0;
    const h = aquareaHodinyRozeber(j, d);
    nalezeno += h.length;
    tcHodinySluc(h, now);
  }
  t.hodinyVcera = vcera;
  if (nalezeno) t.hodinyOk = true;
  return nalezeno;
}

// Odmítnutí od Aquarey chodí jako HTTP 200 se seznamem `message`
function tcOdmitnuti(j) {
  if (!j || typeof j !== 'object') return null;
  const seznam = Array.isArray(j.message) ? j.message : [j.message];
  for (const m of seznam) {
    if (m && typeof m === 'object' && (m.errorCode || m.errorMessage)) {
      return `Aquarea odmítla dotaz na spotřebu${m.errorCode ? ` (${String(m.errorCode).slice(0, 40)})` : ''}: ${String(m.errorMessage || '').slice(0, 120)}`;
    }
  }
  return null;
}

function aquareaSpotrebaRozeber(j) {
  const kwh = v => {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) && n !== TC_NEZNAMO && n >= 0 ? Math.round(n * 100) / 100 : null;
  };
  const dny = [];
  for (const z of (j && Array.isArray(j.historyDataList)) ? j.historyDataList : []) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String((z && z.dataTime) || ''));
    if (!m) continue;
    const den = { d: `${m[1]}-${m[2]}-${m[3]}`, topeni: kwh(z.heatConsumption), voda: kwh(z.tankConsumption), chlazeni: kwh(z.coolConsumption) };
    if (den.topeni === null && den.voda === null && den.chlazeni === null) continue;
    // Průměrná venkovní teplota dne, jak ji změřila jednotka
    const t = typeof z.outdoorTemp === 'string' && z.outdoorTemp.trim() !== '' ? Number(z.outdoorTemp) : z.outdoorTemp;
    if (typeof t === 'number' && Number.isFinite(t) && t > -60 && t < 60) den.venku = Math.round(t * 10) / 10;
    dny.push(den);
  }
  return dny.sort((a, b) => a.d.localeCompare(b.d));
}

const tcCelkem = den => (den.topeni || 0) + (den.voda || 0) + (den.chlazeni || 0);

function tcSpotrebaSluc(nove, dnes = pragueDateString()) {
  const t = state.tcSpotreba;
  for (const den of nove) {
    if (den.d > dnes) continue;
    const i = t.dny.findIndex(r => r.d === den.d);
    if (i >= 0) t.dny[i] = den;
    else t.dny.push(den);
  }
  t.dny.sort((a, b) => a.d.localeCompare(b.d));
  t.dny = t.dny.slice(-TC_SPOTREBA_DNU);
}

// Měsíční součty TČ do spotřeby po měsících (Wh). Nastavují se z dnů, nesčítají —
// opakované načtení tak nic nezdvojí.
function tcMesice() {
  const mesice = new Map();
  for (const den of state.tcSpotreba.dny) {
    const m = den.d.slice(0, 7);
    const r = mesice.get(m) || { tc: 0, tcTopeni: 0, tcVoda: 0 };
    r.tc += tcCelkem(den) * 1000;
    r.tcTopeni += (den.topeni || 0) * 1000;
    r.tcVoda += (den.voda || 0) * 1000;
    mesice.set(m, r);
  }
  let zmena = false;
  for (const [m, r] of mesice) {
    let rec = state.months.find(x => x.m === m);
    if (!rec) {
      // Starší měsíce, které se už do řady nevejdou, se nezakládají
      const nejstarsi = state.months.length >= MONTHS_MAX ? state.months.map(x => x.m).sort()[0] : null;
      if (nejstarsi && m < nejstarsi) continue;
      rec = { m, sauna: 0, pool: 0, wb: 0, dum: 0 };
      state.months.push(rec);
    }
    for (const k of MONTH_TC) {
      const v = Math.round(r[k]);
      if (rec[k] !== v) { rec[k] = v; zmena = true; }
    }
  }
  if (zmena) {
    state.months.sort((a, b) => a.m.localeCompare(b.m));
    state.months = state.months.slice(-MONTHS_MAX);
  }
  return zmena;
}

function tcSpotrebaPayload(now = Date.now()) {
  const t = state.tcSpotreba;
  const dnes = pragueDateString(now);
  const vcera = pragueDateString(now - 86400000);
  const mesic = dnes.slice(0, 7);
  const predMesic = (() => { const d = new Date(Date.UTC(+mesic.slice(0, 4), +mesic.slice(5, 7) - 2, 1)); return d.toISOString().slice(0, 7); })();
  const soucet = m => {
    const dny = t.dny.filter(r => r.d.startsWith(m));
    if (!dny.length) return null;
    const zaokr = v => Math.round(v * 100) / 100;
    return {
      topeni: zaokr(dny.reduce((s, r) => s + (r.topeni || 0), 0)),
      voda: zaokr(dny.reduce((s, r) => s + (r.voda || 0), 0)),
      celkem: zaokr(dny.reduce((s, r) => s + tcCelkem(r), 0))
    };
  };
  const den = d => {
    const r = t.dny.find(x => x.d === d);
    return r ? { topeni: r.topeni, voda: r.voda, celkem: Math.round(tcCelkem(r) * 100) / 100 } : null;
  };
  return {
    dnes: den(dnes), vcera: den(vcera),
    mesic: soucet(mesic), minulyMesic: soucet(predMesic),
    dny: t.dny.slice(-14), ts: t.ts || 0, chyba: t.chyba || null
  };
}

async function aquareaSpotrebaNacti(guid, datum) {
  const j = await pccQueued(() => pccApiFetch('/remote/v1/app/common/transfer', {
    method: 'POST', body: JSON.stringify(tcSpotrebaTelo(guid, datum))
  }));
  const odmitnuti = tcOdmitnuti(j);
  if (odmitnuti) throw new Error(odmitnuti);
  return j;
}

// Které měsíce načíst: běžící, a prvních 5 dní i minulý (ať se dopíše jeho konec)
function tcMesiceKNacteni(now = Date.now()) {
  const dnes = pragueDateString(now);
  const out = [dnes];
  if (+dnes.slice(8, 10) <= 5) {
    const d = new Date(Date.UTC(+dnes.slice(0, 4), +dnes.slice(5, 7) - 1, 0));
    out.unshift(d.toISOString().slice(0, 10));
  }
  return out;
}

// Jednou: starší měsíce (od ledna 2025) kvůli venkovní teplotě a srovnání s loňskem.
// Od nejnovějšího dozadu; dva prázdné měsíce za sebou = dál cloud nic nemá.
async function tcHistorieDotahni(guid, now = Date.now()) {
  const t = state.tcSpotreba;
  let m = spotrebaPredMesic(spotrebaPredMesic(pragueDateString(now).slice(0, 7)));
  let prazdnych = 0;
  while (m >= TC_HISTORIE_OD && prazdnych < 2) {
    const dny = aquareaSpotrebaRozeber(await aquareaSpotrebaNacti(guid, m + '-15'));
    tcSpotrebaSluc(dny);
    prazdnych = dny.length ? 0 : prazdnych + 1;
    m = spotrebaPredMesic(m);
    if (typeof delay === 'function') await delay(2000);
  }
  t.historie = true;
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
}

let tcSpotrebaBezi = false;
async function tcSpotrebaPoll() {
  if (!panasonicEnabled || tcSpotrebaBezi) return;
  const aq = ((state.aircon && state.aircon.aquarea) || [])[0];
  if (!aq || !aq.guid) return;
  tcSpotrebaBezi = true;
  const t = state.tcSpotreba;
  try {
    for (const datum of tcMesiceKNacteni()) {
      tcSpotrebaSluc(aquareaSpotrebaRozeber(await aquareaSpotrebaNacti(aq.guid, datum)));
    }
    if (t.chyba) addLog('Tepelné čerpadlo: spotřeba z Comfort Cloudu zase chodí');
    t.chyba = null;
    t.ts = Date.now();
    if (tcMesice()) broadcast('months', { months: state.months });
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
    if (!t.historie) await tcHistorieDotahni(aq.guid);
    // Hodinová spotřeba je pokus navíc — její chyba denní data nezastaví ani nehlásí
    try { await tcHodinyPoll(aq.guid); } catch { /* cloud hodiny nedává */ }
  } catch (err) {
    const text = String(err.message || err).replace(aq.guid, '…').slice(0, 160);
    if (!t.chyba) addLog('Tepelné čerpadlo: spotřebu se nepodařilo načíst — ' + text, 'error');
    t.chyba = text;
  } finally {
    tcSpotrebaBezi = false;
  }
  broadcast('tcSpotreba', { tcSpotreba: tcSpotrebaPayload() });
  if (typeof topeniPayload === 'function') broadcast('topeni', { topeni: topeniPayload() });
}

if (panasonicEnabled && typeof scheduleEvery === 'function') {
  // Po startu za 2 min (stav Aquarey už je načtený), pak jednou za hodinu
  scheduleEvery(() => tcSpotrebaPoll().catch(() => {}), TC_SPOTREBA_TIK_MS, 2 * 60 * 1000 + 20000);
}

// Co Comfort Cloud ke spotřebě vrací — bez GUID a tokenů, jen tvar a první dny
app.get('/api/aquarea/spotreba/diagnostika', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const aq = ((state.aircon && state.aircon.aquarea) || [])[0];
  if (!panasonicEnabled || !aq) return res.json({ ok: false, chyba: 'Tepelné čerpadlo není načtené.' });
  try {
    const j = await aquareaSpotrebaNacti(aq.guid, pragueDateString());
    const seznam = Array.isArray(j && j.historyDataList) ? j.historyDataList : [];
    res.json({
      ok: true,
      klice: j && typeof j === 'object' ? Object.keys(j) : [],
      dateString: j && j.dateString,
      zaznamu: seznam.length,
      prvni: seznam.slice(0, 3),
      rozebrano: aquareaSpotrebaRozeber(j).slice(-3),
      hodinove: await (async () => {
        try {
          const d = pragueDateString();
          const h = await pccQueued(() => pccApiFetch('/remote/v1/app/common/transfer', {
            method: 'POST', body: JSON.stringify(tcSpotrebaHodinyTelo(aq.guid, d)) }));
          const s = Array.isArray(h && h.historyDataList) ? h.historyDataList : [];
          return { odmitnuti: tcOdmitnuti(h), klice: h && typeof h === 'object' ? Object.keys(h) : [], zaznamu: s.length,
            prvni: s.slice(0, 3), rozebrano: aquareaHodinyRozeber(h, d).slice(-3), ulozeno: (state.tcSpotreba.hodiny || []).length };
        } catch (err) { return { chyba: String(err.message || err).replace(aq.guid, '…').slice(0, 200) }; }
      })(),
      stav: { dnu: state.tcSpotreba.dny.length, ts: state.tcSpotreba.ts, chyba: state.tcSpotreba.chyba }
    });
  } catch (err) {
    res.json({ ok: false, chyba: String(err.message || err).replace(aq.guid, '…').slice(0, 200) });
  }
});

// Obnova dnů po nasazení — novější data z cloudu je stejně přepíšou
app.post('/api/aquarea/spotreba/restore', (req, res) => {
  const dny = req.body && Array.isArray(req.body.dny) ? req.body.dny : null;
  if (!dny) return res.status(400).json({ error: 'Chybí dny.' });
  if (req.body.historie === true) state.tcSpotreba.historie = true;
  // Hodinová spotřeba: jen platné záznamy, novější z cloudu má přednost
  if (Array.isArray(req.body.hodiny)) {
    const cislo = v => (v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 50));
    const mam = new Set((state.tcSpotreba.hodiny || []).map(x => x.k));
    tcHodinySluc(req.body.hodiny.filter(x => x && typeof x.k === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}$/.test(x.k)
      && !mam.has(x.k) && cislo(x.topeni) && cislo(x.voda)).map(x => ({ k: x.k, topeni: x.topeni, voda: x.voda })));
  }
  const kwh = v => (v === null || v === undefined ? null : typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 500 ? v : undefined);
  const dnes = pragueDateString();
  let pridano = 0;
  for (const z of dny.slice(-TC_SPOTREBA_DNU)) {
    if (!z || typeof z.d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(z.d) || z.d > dnes) continue;
    const den = { d: z.d, topeni: kwh(z.topeni), voda: kwh(z.voda), chlazeni: kwh(z.chlazeni) };
    if ([den.topeni, den.voda, den.chlazeni].some(v => v === undefined)) continue;
    if (typeof z.venku === 'number' && Number.isFinite(z.venku) && z.venku > -60 && z.venku < 60) den.venku = z.venku;
    if (den.topeni === null && den.voda === null && den.chlazeni === null) continue;
    if (state.tcSpotreba.dny.some(r => r.d === den.d)) continue;
    state.tcSpotreba.dny.push(den);
    pridano++;
  }
  if (pridano) {
    state.tcSpotreba.dny.sort((a, b) => a.d.localeCompare(b.d));
    state.tcSpotreba.dny = state.tcSpotreba.dny.slice(-TC_SPOTREBA_DNU);
    if (typeof req.body.ts === 'number' && !state.tcSpotreba.ts) state.tcSpotreba.ts = req.body.ts;
    if (tcMesice()) broadcast('months', { months: state.months });
    broadcast('tcSpotreba', { tcSpotreba: tcSpotrebaPayload() });
  }
  res.json({ ok: true, pridano });
});

app.post('/api/aircon/set', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const { guid, power, temperature, mode } = req.body || {};
  if (typeof guid !== 'string') return res.status(400).json({ error: 'Chybí guid.' });

  const parameters = {};
  const actions = [];
  if (power === 'on' || power === 'off') {
    parameters.operate = power === 'on' ? 1 : 0;
    actions.push(power === 'on' ? 'zapnuto' : 'vypnuto');
  }
  if (temperature !== undefined) {
    const t = Number(temperature);
    if (!Number.isFinite(t) || t < 8 || t > 32) return res.status(400).json({ error: 'Teplota musí být 8–32 °C.' });
    parameters.temperatureSet = t;
    // Změny teploty se do logu nezapisují
  }
  if (mode !== undefined) {
    if (PCC_MODES[mode] === undefined) return res.status(400).json({ error: 'Neznámý režim.' });
    parameters.operationMode = PCC_MODES[mode];
    actions.push(`režim ${mode}`);
  }
  const PCC_ECO = { auto: 0, powerful: 1, quiet: 2 };
  const eco = req.body && req.body.eco;
  if (eco !== undefined) {
    if (PCC_ECO[eco] === undefined) return res.status(400).json({ error: 'Neznámý eco režim.' });
    parameters.ecoMode = PCC_ECO[eco];
    // tichý/výkonný režim se do logu nezapisuje
  }
  if (!Object.keys(parameters).length) return res.status(400).json({ error: 'Žádný parametr ke změně.' });

  try {
    await pccControl(guid, parameters);

    // Optimistická aktualizace, ověření proběhne příštím pollem
    const dev = state.aircon.devices.find(d => d.guid === guid);
    if (dev) {
      if (parameters.operate !== undefined) dev.power = parameters.operate === 1;
      if (parameters.temperatureSet !== undefined) dev.targetTemp = parameters.temperatureSet;
      if (parameters.operationMode !== undefined) dev.mode = mode;
      if (parameters.ecoMode !== undefined) dev.eco = parameters.ecoMode;
      broadcast('aircon', { aircon: state.aircon });
      if (actions.length) addLog(`${dev.name}: ${actions.join(', ')}`);
      tempAutoDisableByHand(dev.name, 'ruční ovládání');
    }
    res.json({ success: true });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ---------- Časovače klimatizací (jednorázové zapnutí/vypnutí v daný čas) ----------

let airconTimers = [];
let airconTimerSeq = 1;

app.post('/api/aircon/timer', (req, res) => {
  if (!requireAuth(req, res)) return;
  const { guid, time, action, quiet } = req.body || {};
  if (typeof guid !== 'string' || !validTimerTime(time) || !['on', 'off'].includes(action)) {
    return res.status(400).json({ error: 'Chybí guid, time (HH:MM) nebo action (on/off).' });
  }
  if (airconTimers.length >= 10) {
    return res.status(400).json({ error: 'Maximálně 10 časovačů.' });
  }
  // guid "all" = hromadný časovač; ukládá se jako JEDEN záznam (ne N samostatných),
  // ať se nevyčerpá limit 10 časovačů a seznam zůstane přehledný
  const dev = state.aircon.devices.find(d => d.guid === guid);
  const name = guid === 'all' ? 'Všechny klimatizace' : ((dev && dev.name) || 'Klima');
  const timer = { id: airconTimerSeq++, guid, name, time, action, quiet: action === 'on' && !!quiet };
  airconTimers.push(timer);
  airconTimers.sort((a, b) => a.time.localeCompare(b.time));
  addLog(`Časovač: ${timer.name} ${action === 'on' ? 'zapnout' : 'vypnout'} v ${time}`);
  broadcast('airconTimers', { timers: airconTimers });
  res.json({ timers: airconTimers });
});

app.post('/api/aircon/timer/delete', (req, res) => {
  if (!requireAuth(req, res)) return;
  const { id } = req.body || {};
  const timer = airconTimers.find(t => t.id === id);
  if (timer) {
    airconTimers = airconTimers.filter(t => t.id !== id);
    addLog(`Časovač zrušen: ${timer.name} v ${timer.time}`);
    broadcast('airconTimers', { timers: airconTimers });
  }
  res.json({ timers: airconTimers });
});

setInterval(async () => {
  if (!airconTimers.length) return;
  const p = pragueTime();
  const pad2 = n => String(n).padStart(2, '0');
  const current = `${pad2(p.hour)}:${pad2(p.minute)}`;
  const due = airconTimers.filter(t => t.time === current);
  if (!due.length) return;
  // Odebrat před vykonáním, ať se v rámci minuty nespustí dvakrát
  airconTimers = airconTimers.filter(t => t.time !== current);
  broadcast('airconTimers', { timers: airconTimers });
  for (const t of due) {
    const params = { operate: t.action === 'on' ? 1 : 0 };
    // Při zapnutí s tichým režimem rovnou nastavíme ecoMode = tichý (2)
    if (t.action === 'on' && t.quiet) params.ecoMode = 2;
    // „all" = obejít všechny jednotky; pccQueued je serializuje, takže na Panasonic
    // nepřijde nával naráz
    const targets = t.guid === 'all'
      ? (state.aircon.devices || []).map(d => d.guid)
      : [t.guid];
    let ok = 0;
    for (const guid of targets) {
      try {
        await pccControl(guid, params);
        const dev = state.aircon.devices.find(d => d.guid === guid);
        if (dev) {
          dev.power = t.action === 'on';
          if (t.action === 'on' && t.quiet) dev.eco = 2;
          // Časovač je taky pokyn od člověka — jinak by automatika po nočním vypnutí
          // klimatizaci hned zase nahodila. Jméno bereme z jednotky, ne z časovače:
          // hromadný časovač se jmenuje „Všechny klimatizace" a na pokoj by nesedl.
          tempAutoDisableByHand(dev.name, `časovač ${t.time}`);
        }
        ok++;
      } catch (err) {
        addLog(`Časovač ${t.name}: selhal (${err.message.slice(0, 100)})`);
      }
    }
    if (ok > 0) {
      broadcast('aircon', { aircon: state.aircon });
      addLog(`${t.name}: ${t.action === 'on' ? 'zapnuto' : 'vypnuto'}${t.action === 'on' && t.quiet ? ' (tichý)' : ''} (časovač ${t.time})`);
    }
  }
}, 30000);

// ---------- Obnova časovačů po restartu ----------
// Časovače byly jediný stav, který deploy (a ten je po každém pushi) tiše smazal:
// nastavíš ráno zatáhnout žaluzie v 18:00, v poledne se nasadí nová verze a v 18:00
// se nestane nic. Telefon si je proto zálohuje a po připojení je vrátí.
//
// Časovače nemají datum, jen HH:MM, takže by se po delší odmlce telefonu daly „vzkřísit"
// i ty, které mezitím doběhly. Klient proto posílá i `savedAt` (kdy naposledy viděl
// serverový seznam) a bereme jen ty, jejichž nejbližší výskyt od té chvíle je pořád
// v budoucnu.
function timerNextRun(time, from) {
  const [h, m] = time.split(':').map(Number);
  const p = pragueTime(from);
  const d = new Date(from);
  const zacatekDne = from - (p.hour * 3600000 + p.minute * 60000)
    - (d.getSeconds() * 1000 + d.getMilliseconds());
  const t = zacatekDne + h * 3600000 + m * 60000;
  return t > from ? t : t + 24 * 3600000;
}

app.post('/api/timers/restore', (req, res) => {
  const b = req.body || {};
  const savedAt = Number(b.savedAt);
  if (!Number.isFinite(savedAt) || savedAt > Date.now()) {
    return res.status(400).json({ error: 'Chybí savedAt.' });
  }
  const now = Date.now();
  const platny = t => t && typeof t.time === 'string' && validTimerTime(t.time)
    && ['on', 'off', 'up', 'down', 'tilt'].includes(t.action)
    && timerNextRun(t.time, savedAt) > now;   // mezitím už doběhl → nekřísit
  const jmeno = (v, zaloha) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : zaloha);
  const pridano = { relay: 0, blinds: 0, aircon: 0, sauna: 0 };

  for (const t of (Array.isArray(b.relay) ? b.relay : []).slice(0, 10)) {
    if (!platny(t) || !DEVICES[t.key] || !['on', 'off'].includes(t.action)) continue;
    if (relayTimers.length >= 10) break;
    if (relayTimers.some(x => x.key === t.key && x.time === t.time && x.action === t.action)) continue;
    relayTimers.push({ id: relayTimerSeq++, key: t.key, name: DEVICE_LABELS[t.key], time: t.time, action: t.action });
    pridano.relay++;
  }
  for (const t of (Array.isArray(b.blinds) ? b.blinds : []).slice(0, 10)) {
    if (!platny(t) || !['up', 'down', 'tilt'].includes(t.action)) continue;
    const urls = Array.isArray(t.deviceURLs) ? t.deviceURLs.filter(u => typeof u === 'string' && u).slice(0, 20) : [];
    if (!urls.length) continue;
    const tilt = t.orientation === null || t.orientation === undefined ? null : Number(t.orientation);
    if (tilt !== null && (!Number.isFinite(tilt) || tilt < 0 || tilt > 100)) continue;
    if (t.action === 'tilt' && tilt === null) continue;
    if (blindTimers.length >= 10) break;
    const klic = urls.join(',');
    if (blindTimers.some(x => (x.deviceURLs || []).join(',') === klic && x.time === t.time
      && x.action === t.action && (x.orientation ?? null) === tilt)) continue;
    blindTimers.push({ id: blindTimerSeq++, deviceURLs: urls, name: jmeno(t.name, 'Roleta'), time: t.time, action: t.action, orientation: tilt });
    pridano.blinds++;
  }
  for (const t of (Array.isArray(b.aircon) ? b.aircon : []).slice(0, 10)) {
    if (!platny(t) || typeof t.guid !== 'string' || !t.guid || !['on', 'off'].includes(t.action)) continue;
    if (airconTimers.length >= 10) break;
    if (airconTimers.some(x => x.guid === t.guid && x.time === t.time && x.action === t.action)) continue;
    const dev = (state.aircon.devices || []).find(d => d.guid === t.guid);
    const name = t.guid === 'all' ? 'Všechny klimatizace' : jmeno(dev && dev.name, jmeno(t.name, 'Klima'));
    airconTimers.push({ id: airconTimerSeq++, guid: t.guid, name, time: t.time, action: t.action, quiet: t.action === 'on' && !!t.quiet });
    pridano.aircon++;
  }

  // Sauna nemá `action`, tak si platnost hlídá sama — jinak by ji společná
  // podmínka výš vyhodila vždycky
  for (const t of (Array.isArray(b.sauna) ? b.sauna : []).slice(0, 10)) {
    if (!t || !validTimerTime(t.time) || timerNextRun(t.time, savedAt) <= now) continue;
    const cil = Number(t.teplota);
    if (!Number.isFinite(cil)) continue;
    if (saunaTimers.length >= 10) break;
    if (saunaTimers.some(x => x.time === t.time)) continue;
    if (t.zapnuto === true) continue;
    // Co už před nasazením proběhlo (zapnutí, příprava), se nesmí pustit znovu
    saunaTimerPridej(t.time, cil, now, { jdu: timerNextRun(t.time, savedAt),
      zapnuto: t.zapnuto === true });
    pridano.sauna++;
  }

  if (pridano.relay) {
    relayTimers.sort((a, b2) => a.time.localeCompare(b2.time));
    broadcast('relayTimers', { timers: relayTimers });
  }
  if (pridano.blinds) {
    blindTimers.sort((a, b2) => a.time.localeCompare(b2.time));
    broadcast('blindTimers', { timers: blindTimers });
  }
  if (pridano.aircon) {
    airconTimers.sort((a, b2) => a.time.localeCompare(b2.time));
    broadcast('airconTimers', { timers: airconTimers });
  }
  if (pridano.sauna) {
    saunaTimers.sort((a, b2) => a.time.localeCompare(b2.time));
    broadcast('saunaTimers', { timers: saunaTimers });
  }
  const celkem = pridano.relay + pridano.blinds + pridano.aircon;
  if (celkem) addLog(`Časovače obnoveny z telefonu (${celkem})`);
  res.json({ ok: true, pridano });
});

// ---------- Solax wallbox (EV charger přes SolaxCloud pileInfo/pileCmd) ----------

const WALLBOX_SN = process.env.WALLBOX_SN;
const wallboxEnabled = !!(WALLBOX_SN && SOLAX_TOKEN_ID);
const WB_HOST = 'https://www.solaxcloud.com';

const WB_MODES = { stop: 0, fast: 1, eco: 2, green: 3 };
const WB_MODE_NAMES = ['stop', 'fast', 'eco', 'green'];
const WB_MODE_LABELS = { stop: 'STOP', fast: 'FAST', eco: 'ECO', green: 'GREEN' };
// chargerStatus (Solax): 0 nepřipojeno, 1 připraveno, 2 nabíjí, 3 dokončeno, 4 porucha, 5 nedostupné
const WB_STATUS_LABELS = { 0: 'Nepřipojeno', 1: 'Připraveno', 2: 'Nabíjí', 3: 'Dokončeno', 4: 'Porucha', 5: 'Nedostupné' };

// Čtení stavu: getPileInfo (GET, tokenId + pileSn v query)
async function wbFetchStatus() {
  const url = `${WB_HOST}/proxyApp/proxy/api/getPileInfo?tokenId=${encodeURIComponent(SOLAX_TOKEN_ID)}&pileSn=${encodeURIComponent(WALLBOX_SN)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`getPileInfo HTTP ${res.status}`);
  const data = await res.json();
  if (!data || data.success === false || !data.result) {
    throw new Error((data && data.exception) || 'getPileInfo bez výsledku.');
  }
  return data.result;
}

function wbParseResult(r) {
  const num = v => (typeof v === 'number' ? v : null);
  return {
    power: num(r.chargingPower),
    energy: num(r.chargeEnergy),
    mode: WB_MODE_NAMES[r.chargingMode] || null,
    status: typeof r.chargerStatus === 'number' ? r.chargerStatus : null
  };
}

// Zaznamená změnu režimu wallboxu do historie (pro graf „kdy jaký režim")
function recordWbMode(mode) {
  if (!mode) return;
  const last = state.wbModeHistory[state.wbModeHistory.length - 1];
  if (last && last.mode === mode) return; // beze změny
  const cutoff = Date.now() - HISTORY_MAX_AGE_MS;
  state.wbModeHistory = state.wbModeHistory.filter(e => e.t >= cutoff);
  state.wbModeHistory.push({ t: Date.now(), mode });
  broadcast('wbModeHistory', { history: state.wbModeHistory });
}

// Kdy bylo auto připojené — vlastní dráha na časové ose (graf režimů ji kreslí nad
// FAST/ECO/GREEN). Připojeno = připraveno / nabíjí / dokončeno; nepřipojeno, porucha
// a nedostupné se nekreslí. Veze se to ve `state.timeline`, takže se o mazání po 48 h,
// rozeslání klientům i zálohu v telefonu stará stávající mašinerie.
function recordWbPlugged(status) {
  const pripojeno = status === 1 || status === 2 || status === 3;
  if (!pripojeno) return;
  pruhZapis('wbPlugged', Date.now());
  pruneTimeline();
  broadcast('timeline', { timeline: state.timeline });
}

let wallboxPollRunning = false;

async function pollWallbox() {
  if (!wallboxEnabled || wallboxPollRunning) return;
  wallboxPollRunning = true;
  try {
    const result = await wbFetchStatus();
    state.wallbox = { ...wbParseResult(result), error: null, fetchedAt: new Date().toISOString() };
    checkCarCharged(state.wallbox.status); // notifikace „auto dobito"
    recordWbPlugged(state.wallbox.status);  // dráha „připojeno" v grafu režimů
    // Do grafu režimů NEzaznamenáváme skutečný stav nabíječky (ta se sama dá do STOP,
    // když auto není připojené / je dobito). Zaznamenáváme jen změny NASTAVENÉHO režimu
    // (viz runEnergyControl a /api/wallbox/set), ať čára FAST/ECO/GREEN běží dál i přes STOP.
    broadcast('wallbox', { wallbox: state.wallbox });
    // Bod do historie výkonu (max. 1× za 30 s), ať máme graf za 24 h
    if (typeof state.wallbox.power === 'number') {
      const last = state.wallboxHistory[state.wallboxHistory.length - 1];
      if (!last || Date.now() - last.t > 30000) {
        const point = { t: Date.now(), w: state.wallbox.power };
        state.wallboxHistory.push(point);
        pruneHistory();
        broadcast('wallboxHistory', { point });
      }
    }
  } catch (err) {
    state.wallbox = { ...state.wallbox, error: err.message };
    broadcast('wallbox', { wallbox: state.wallbox });
  } finally {
    wallboxPollRunning = false;
  }
}

if (wallboxEnabled) {
  // Wallbox sjednocen na 2 min jako ostatní dlaždice diagramu (limit je 10 dotazů/min)
  scheduleEvery(pollWallbox, POLL_INTERVAL_MS, 40000); // offset 40 s
}

// Přepnutí režimu: pileCmd (POST, rwType 2 = zápis, cmdType 1 = režim nabíjení)
async function wbSetMode(mode) {
  // tokenId musí být v URL (a pro jistotu i v hlavičce) — jinak Solax hlásí „token is empty!"
  const url = `${WB_HOST}/proxyApp/proxy/api/pileCmd?tokenId=${encodeURIComponent(SOLAX_TOKEN_ID)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', tokenId: SOLAX_TOKEN_ID, token: SOLAX_TOKEN_ID },
    body: JSON.stringify({
      tokenId: SOLAX_TOKEN_ID,
      rwType: '2',
      cmdType: '1',
      cmdValue: String(WB_MODES[mode]),
      sns: [WALLBOX_SN],
      callbackUrl: ''
    }),
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`pileCmd HTTP ${res.status}`);
  const data = await res.json();
  if (!data || data.success === false) {
    throw new Error((data && data.exception) || 'SolaxCloud příkaz odmítl.');
  }
  return data;
}

app.post('/api/wallbox/set', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!wallboxEnabled) return res.status(500).json({ error: 'Wallbox není nakonfigurován (chybí WALLBOX_SN).' });
  const { mode } = req.body || {};
  if (WB_MODES[mode] === undefined) {
    return res.status(400).json({ error: 'Režim musí být stop/fast/eco/green.' });
  }
  try {
    await wbSetMode(mode);
    state.wallbox = { ...state.wallbox, mode };
    state.wbLastTarget = null;
    recordWbMode(mode);
    broadcast('wallbox', { wallbox: state.wallbox });
    if (typeof evAktivni === 'function' && evAktivni()) {
      // S i5 drží ruční režim do odpojení auta (ne 3 h)
      state.wbRucne = { mode, od: Date.now(), zdroj: 'appka' };
      state.wbLastTarget = mode;
      state.wbLastSetAt = Date.now();
      addLog(`Wallbox: režim ${WB_MODE_LABELS[mode]} ručně (drží do odpojení auta)`);
      broadcast('wbAuto', wbSwitchPayload());
      res.json({ success: true });
      setTimeout(pollWallbox, 3000);
      return;
    }
    setWbManualHold();   // automatika ho 3 h nepřepíše
    addLog(`Wallbox: režim ${WB_MODE_LABELS[mode]} ručně`
      + ` (automatika převezme v ${fmtPragueTime(state.wbManualUntil)})`);
    res.json({ success: true });
    // Po 3 s obnovíme stav, ať se ukáže potvrzený režim
    setTimeout(pollWallbox, 3000);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ---------- Řízení režimu wallboxu ----------
// V režimu AUTO rozhoduje hodina a typ dne, odpoledne pak přebytek z FVE:
//
//              pracovní den      víkend
//   GREEN      00:00–04:00       00:00–08:00      (jen přebytek)
//   FAST       04:00–07:00       08:00–10:00      (dobití naplno)
//   hystereze  07:00–24:00       10:00–24:00      (ECO ↔ FAST podle přebytku)
//
// Hystereze: z ECO na FAST, když je přebytek 10 minut v kuse nad 3,5 kW; z FASTu na
// ECO, když je 10 minut pod 2,5 kW. Mezi tím se nechává, co jede — jinak by režim
// cvakal s každým mrakem. Do okna se vstupuje z FASTu (předchozí fáze).
//
// PŘEBYTEK SE POČÍTÁ PŘED AUTEM: přetok + nabíjení baterie + co si zrovna bere
// wallbox. Kdyby se bral až po autě, FAST by si vlastní přebytek sežral, spadl na ECO,
// přebytek by vyskočil a celé by to každých deset minut oscilovalo.
//
// Zima: pořád FAST. Ruční přepnutí režimu drží 3 h a automatika ho nepřepisuje.
//
// MIMO KÓD (ručně v appce střídače/wallboxu):
//  - Wallbox: ECO i GREEN na 6 A  (nejnižší možný proud)
//  - Střídač: "Battery charge EVC" = Enable  (jinak si auto z baterky nevezme)
//  - Střídač: Min SOC nízko (např. 10 %)
const WB_PLAN = {
  weekday: { green: 4, fast: 7 },   // GREEN do 4:00, FAST do 7:00, pak hystereze
  weekend: { green: 8, fast: 10 }
};
// Vybitá baterka odpoledne = FVE dnes nevyrábí a auto se stejně dobije ze sítě.
// Nemá tedy cenu čekat na přebytek — jede se FAST rovnou, a to až do zítřejšího
// ranního FAST okna. Schválně se to nepouští, když se baterka mezitím dobije:
// jednou za odpoledne rozhodnuto, ať režim v podvečer necvaká sem a tam.
const WB_LOW_SOC_PCT = 20;
const WB_LOW_SOC_FROM_HOUR = 12;

const WB_HYST_UP_KW = 3.5;             // z ECO na FAST
const WB_HYST_DOWN_KW = 2.5;           // z FASTu na ECO
const WB_HYST_MS = 10 * 60 * 1000;     // jak dlouho musí práh vydržet
const WB_DAYTYPE_HOUR = 12;            // ruční přepnutí typu dne platí do zítřejších 12:00

let wbControlRunning = false;

// Pražská celá hodina toho dne, do kterého spadá `ms`
function wbHourOnDayOf(ms, hour) {
  const p = pragueTime(ms);
  return ms - (p.hour * 3600000 + p.minute * 60000) + hour * 3600000;
}

// Typ dne: pracovní den, nebo víkend. Ruční přepnutí platí od té chvíle do zítřejších
// 12:00, pak zase rozhoduje kalendář.
function wbDayTypeManual(at = Date.now()) {
  const d = state.wbDayType || {};
  return (d.manual === 'weekday' || d.manual === 'weekend') && at < (d.until || 0);
}
function wbDayType(at = Date.now()) {
  if (wbDayTypeManual(at)) return state.wbDayType.manual;
  const den = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Prague', weekday: 'short' }).format(at);
  return den === 'Sat' || den === 'Sun' ? 'weekend' : 'weekday';
}
// Dokdy bude ruční přepnutí platit, když ho někdo zmáčkne teď
function wbDayTypeUntil(at = Date.now()) {
  return wbHourOnDayOf(at, WB_DAYTYPE_HOUR) + 24 * 3600000;
}

// Stojí auto u nabíječky? (připraveno / nabíjí)
function wbCarReady() {
  const st = state.wallbox && typeof state.wallbox.status === 'number' ? state.wallbox.status : null;
  return st === 1 || st === 2;
}

// Přebytek PŘED autem: co by z FVE zbylo nad barákem, kdyby wallbox nenabíjel.
// null = střídač nemá čerstvá data (pak se hystereze neposouvá).
function wbPrebytekW() {
  const s = state.solax;
  if (!s || !cerstve(s.fetchedAt)) return null;
  if (typeof s.feedinKw !== 'number' || typeof s.batPowerKw !== 'number') return null;
  return Math.round((s.feedinKw + s.batPowerKw) * 1000) + Math.max(0, wallboxWatts() ?? 0);
}

// Hystereze mezi ECO a FAST. Posouvá se jednou za cyklus z runEnergyControl.
let wbHyst = { mode: 'fast', overSince: 0, underSince: 0 };

function wbUpdateHyst(at = Date.now()) {
  const w = wbPrebytekW();
  if (w === null) { wbHyst.overSince = 0; wbHyst.underSince = 0; return; }
  const nad = w >= WB_HYST_UP_KW * 1000;
  const pod = w <= WB_HYST_DOWN_KW * 1000;
  wbHyst.overSince = nad ? (wbHyst.overSince || at) : 0;
  wbHyst.underSince = pod ? (wbHyst.underSince || at) : 0;
  if (wbHyst.mode !== 'fast' && wbHyst.overSince && at - wbHyst.overSince >= WB_HYST_MS) {
    wbHyst = { mode: 'fast', overSince: 0, underSince: 0 };
    // Do logu se to nepíše — automatické přepínání režimu je vidět v grafu na Wallboxu
  } else if (wbHyst.mode !== 'eco' && wbHyst.underSince && at - wbHyst.underSince >= WB_HYST_MS) {
    wbHyst = { mode: 'eco', overSince: 0, underSince: 0 };

  }
}

// Začátek zítřejšího FAST okna = hodina, kdy zítra končí GREEN. Typ dne se bere
// pro ZÍTŘEK, ať pátek → sobota (4:00 → 8:00) i neděle → pondělí sedí.
function wbLowSocNextFastMs(at = Date.now()) {
  const zitra = at + 24 * 3600000;
  return wbHourOnDayOf(zitra, WB_PLAN[wbDayType(zitra)].green);
}

function wbLowSocHeld(at = Date.now()) { return at < ((state.wbLowSoc && state.wbLowSoc.until) || 0); }

// Posouvá se jednou za cyklus z runEnergyControl, vedle hystereze.
function wbUpdateLowSoc(at = Date.now()) {
  if (wbLowSocHeld(at)) return;                       // už drží, znovu se nerozhoduje
  if (pragueTime(at).hour < WB_LOW_SOC_FROM_HOUR) return;
  const s = state.solax;
  if (!s || !cerstve(s.fetchedAt)) return;            // ze zmrzlého SOC se nerozhoduje
  if (typeof s.batterySoc !== 'number' || s.batterySoc >= WB_LOW_SOC_PCT) return;
  state.wbLowSoc.until = wbLowSocNextFastMs(at);
  addLog(`Wallbox: baterie ${Math.round(s.batterySoc)} % — FAST do ${fmtPragueTime(state.wbLowSoc.until)}`);
  broadcast('wbAuto', wbSwitchPayload());
}

// Do hysterezního okna se vstupuje z FASTu (fáze těsně před ním)
function wbHystReset() {
  wbHyst = { mode: 'fast', overSince: 0, underSince: 0 };
}

// Ve které fázi dne jsme: 'green' | 'fast' | 'hyst'
function wbFaze(at = Date.now()) {
  const plan = WB_PLAN[wbDayType(at)];
  const h = pragueTime(at).hour;
  if (h < plan.green) return 'green';
  if (h < plan.fast) return 'fast';
  return 'hyst';
}

// Cílový režim wallboxu (jen v AUTO; v FAST režimu pevně FAST)
function ecWallboxTarget(at = Date.now()) {
  if (!state.wbAuto) return 'fast';
  if (isWinter()) return 'fast';        // v zimě se na slunce nečeká
  if (wbLowSocHeld(at)) return 'fast';  // odpoledne došla baterka — na slunce se nečeká taky
  const faze = wbFaze(at);
  if (faze === 'green') return 'green';
  if (faze === 'fast') return 'fast';
  return wbHyst.mode;
}

// Ruční přepnutí režimu wallboxu drží 3 hodiny. Bez toho by ho automatika přepsala do
// dvou minut (ruční zásah nuluje wbLastTarget) — a v zimě, kde je cíl pořád FAST, by
// ruční ECO/GREEN nešlo nastavit vůbec. Relé mají svůj odklad v manualHold; wallbox
// není v DEVICES, tak má vlastní razítko.
const WB_MANUAL_HOLD_MS = 3 * 60 * 60 * 1000;
function wbManualHeld() { return Date.now() < (state.wbManualUntil || 0); }
function setWbManualHold() {
  state.wbManualUntil = Date.now() + WB_MANUAL_HOLD_MS;
  broadcast('wbAuto', wbSwitchPayload());
}
function clearWbManualHold() {
  if (!state.wbManualUntil) return;
  state.wbManualUntil = 0;
  broadcast('wbAuto', wbSwitchPayload());
}

let wbPrevStatus = null;
let wbPrevMorningState = null;  // ať se přepínač i nápověda v appce samy přepnou

async function runEnergyControl() {
  if (!wallboxEnabled || wbControlRunning) return;
  if (!autoRunning()) return; // hlavní vypínač automatiky
  wbControlRunning = true;
  try {
    // Když se auto právě PŘIPOJILO (odpojeno/dokončeno → připraveno/nabíjí), vynutíme
    // znovunastavení režimu. V STOP/idle totiž wallbox nemusí dřív nastavený režim držet,
    // takže by po připojení nebyl "ready" ve správném režimu.
    const st = state.wallbox && typeof state.wallbox.status === 'number' ? state.wallbox.status : null;
    const carReady = st === 1 || st === 2; // připraveno / nabíjí
    const wasReady = wbPrevStatus === 1 || wbPrevStatus === 2;
    if (carReady && !wasReady) state.wbLastTarget = null; // auto se připojilo → přenastav režim
    wbPrevStatus = st;

    // S BMW i5 řídí wallbox jeho vlastní logika (sekce „Wallbox s BMW i5")
    if (typeof evAktivni === 'function' && evAktivni()) { await evRizeni(); return; }

    // Fáze dne i ranní rozhodnutí se mění samy (vypršením, přelomem do víkendu,
    // rozjezdem výroby) — dej vědět appce, ať přepínač a nápověda sedí
    // Hystereze se posouvá jen tady, jednou za cyklus. V pevných fázích (GREEN/FAST
    // podle hodin) se drží na FASTu — do okna se pak vstupuje z něj.
    if (wbFaze() === 'hyst') wbUpdateHyst(); else wbHystReset();
    wbUpdateLowSoc();

    const morningState = `${wbDayType()}|${wbFaze()}|${ecWallboxTarget()}`;
    if (wbPrevMorningState !== morningState) {
      if (wbPrevMorningState !== null) broadcast('wbAuto', wbSwitchPayload());
      wbPrevMorningState = morningState;
    }

    const target = ecWallboxTarget();
    if (wbManualHeld()) return;   // ruční režim drží, automatika ho nepřepisuje
    if (target && state.wbLastTarget !== target) {
      await wbSetMode(target);
      state.wbLastTarget = target;
      state.wallbox = { ...state.wallbox, mode: target };
      recordWbMode(target);
      broadcast('wallbox', { wallbox: state.wallbox });
      // Do logu se to nepíše — kdy jaký režim jel, ukazuje graf na stránce Wallbox
    }
  } catch (err) {
    addLog(`Wallbox automatika: ${err.message.slice(0, 120)}`, 'error');
  } finally {
    wbControlRunning = false;
  }
}

// Do appky chodí oba přepínače pohromadě — patří k sobě. Ranní rozhodnutí posílá server
// rovnou vyhodnocené (appka neví, kdy se otevírá okno ani jaký je výchozí stav dne).
function wbSwitchPayload() {
  const typ = wbDayType();
  return {
    wbAuto: state.wbAuto,
    // Typ dne (pracovní den / víkend) a plán, který z něj plyne
    wbDayType: typ,
    wbDayTypeManual: wbDayTypeManual(),
    wbDayTypeUntil: wbDayTypeManual() ? state.wbDayType.until : 0,
    wbPlan: WB_PLAN[typ],
    wbFaze: state.wbAuto && !isWinter() ? wbFaze() : null,
    wbHystMode: wbHyst.mode,
    wbHystUpKw: WB_HYST_UP_KW,
    wbHystDownKw: WB_HYST_DOWN_KW,
    wbPrebytekW: wbPrebytekW(),
    wbCarReady: wbCarReady(),
    // Zima jede pořád FAST; ruční režim drží 3 h — appka z obojího skládá nápovědu
    wbWinter: isWinter(),
    wbManualUntil: wbManualHeld() ? state.wbManualUntil : 0,
    // Dokud drží, appka umí říct, PROČ jede FAST místo čekání na přebytek
    wbLowSocUntil: wbLowSocHeld() ? state.wbLowSoc.until : 0,
    // Kam automatika míří teď — appka tím rozsvítí tlačítko režimu, dokud
    // nabíječka nenahlásí, co doopravdy jede
    wbTarget: typeof evAktivni === 'function' && evAktivni() ? evTarget().mode : ecWallboxTarget(),
    // Wallbox = BMW i5: baterie, cíl, plán a ruční režim
    ev: typeof evAktivni === 'function' && evAktivni() ? evPayload() : null
  };
}

app.post('/api/wallbox/auto', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!wallboxEnabled) return res.status(500).json({ error: 'Wallbox není nakonfigurován.' });
  const { auto } = req.body || {};
  if (typeof auto !== 'boolean') return res.status(400).json({ error: 'auto musí být true/false.' });
  if (typeof evAktivni === 'function' && evAktivni()) {
    // S i5: Automatika | Ručně. Ručně bez volby = drž, co právě jede.
    state.wbAuto = true;
    state.wbManualUntil = 0;
    if (auto) evRucneZrus('z appky');
    else if (!state.wbRucne) {
      const mode = (state.wallbox && state.wallbox.mode) || state.wbLastTarget || 'fast';
      state.wbRucne = { mode, od: Date.now(), zdroj: 'appka' };
      state.wbLastTarget = mode;
      state.wbLastSetAt = Date.now();
      addLog(`Wallbox: ručně ${WB_MODE_LABELS[mode] || mode} (drží do odpojení auta)`);
    }
    broadcast('wbAuto', wbSwitchPayload());
    res.json(wbSwitchPayload());
    runEnergyControl();
    return;
  }
  state.wbAuto = auto;
  // Přepnutí celého wallboxu je novější rozhodnutí než dřívější ruční režim — odklad padá
  state.wbManualUntil = 0;
  broadcast('wbAuto', wbSwitchPayload());
  addLog(`Wallbox: přepnuto na ${auto ? 'AUTO' : 'FAST'}`);
  res.json(wbSwitchPayload());
  state.wbLastTarget = null; // ruční přepnutí = vynuť okamžité nastavení
  runEnergyControl();
});

// Přepínač „pracovní den / víkend". Sám se řídí kalendářem; ruční přepnutí platí od
// té chvíle do zítřejších 12:00, pak zase rozhoduje den v týdnu.
app.post('/api/wallbox/daytype', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!wallboxEnabled) return res.status(500).json({ error: 'Wallbox není nakonfigurován.' });
  const { dayType } = req.body || {};
  if (dayType !== 'weekday' && dayType !== 'weekend') {
    return res.status(400).json({ error: 'dayType musí být weekday/weekend.' });
  }
  const until = wbDayTypeUntil();
  state.wbDayType = { manual: dayType, until };
  wbHystReset();
  broadcast('wbAuto', wbSwitchPayload());
  addLog(`Wallbox: ručně ${dayType === 'weekday' ? 'pracovní den' : 'víkend'}`
    + ` (do ${fmtPragueTime(until)})`);
  res.json(wbSwitchPayload());
  state.wbLastTarget = null; // vynuť okamžité přepnutí režimu
  runEnergyControl();
});

// Po deployi startuje server bez ruční volby — telefon mu ji vrátí (bez tokenu,
// stejně jako ostatní /restore)
app.post('/api/wallbox/daytype/restore', (req, res) => {
  const b = req.body || {};
  const until = Number(b.until);
  const typ = b.dayType;
  if ((typ === 'weekday' || typ === 'weekend') && Number.isFinite(until) && until > Date.now()
      && !wbDayTypeManual()) {
    state.wbDayType = { manual: typ, until };
    broadcast('wbAuto', wbSwitchPayload());
    state.wbLastTarget = null;
    runEnergyControl();
  }
  res.json(wbSwitchPayload());
});

if (wallboxEnabled) {
  // Nedělá dotazy na data, jen občas přepne režim wallboxu — 2 min stačí
  scheduleEvery(runEnergyControl, POLL_INTERVAL_MS, 50000); // offset 50 s
}

// ---------- Bazén: denní řada a zápisy vody ----------
// K analýze nastavení Solinátoru podle teploty a používání bazénu: každý den kolik
// minut běžel Solinátor a filtrace (relé Bazén), cíl Solinátoru, teplota vody a venku.
// Ručně zapsané hodnoty (pH, volný chlor, nastavení Solinátoru v %) jsou zvlášť
// v state.bazenZapisy; den si bere poslední nastavení Solinátoru platné ten den.
const BAZEN_DNY_MAX = 800;
const BAZEN_OBJEM_M3 = 25;               // objem vody (od uživatele 19. 12. 2026) — pro dávky pH±
const BAZEN_ZAPISU_MAX = 1000;
if (!Array.isArray(state.bazenDny)) state.bazenDny = [];
if (!Array.isArray(state.bazenZapisy)) state.bazenZapisy = [];

// Teplota vody a venku přes den — volá se s každým vzorkem (topeniVzorek)
function bazenVzorek(now = Date.now()) {
  const d = pragueDateString(now);
  if (!state.bazenDnes || state.bazenDnes.d !== d) {
    state.bazenDnes = { d, vN: 0, vSum: 0, vMin: null, vMax: null, tMin: null, tMax: null };
  }
  const x = state.bazenDnes;
  const pt = state.poolTemp;
  if (pt && typeof pt.c === 'number' && typeof pt.at === 'number' && now - pt.at <= 2 * 3600000) {
    x.vN++; x.vSum += pt.c;
    x.vMin = x.vMin === null ? pt.c : Math.min(x.vMin, pt.c);
    x.vMax = x.vMax === null ? pt.c : Math.max(x.vMax, pt.c);
  }
  const w = state.weather;
  if (w && typeof w.tempC === 'number' && typeof cerstve === 'function' && cerstve(w.fetchedAt, 2 * 3600000)) {
    x.tMin = x.tMin === null ? w.tempC : Math.min(x.tMin, w.tempC);
    x.tMax = x.tMax === null ? w.tempC : Math.max(x.tMax, w.tempC);
  }
}

// Poslední ručně zapsané nastavení Solinátoru (%) platné do `doKdy`
function bazenSolinatorPct(doKdy = Date.now()) {
  for (let i = state.bazenZapisy.length - 1; i >= 0; i--) {
    const z = state.bazenZapisy[i];
    if (z.t <= doKdy && typeof z.solPct === 'number') return z.solPct;
  }
  return null;
}

// Jeden den bazénu (pro řadu i pro „dnes" v exportu)
function bazenDen(datum, ms, kdy = Date.now()) {
  const x = state.bazenDnes && state.bazenDnes.d === datum ? state.bazenDnes : null;
  const r = v => (v === null || v === undefined ? null : Math.round(v * 10) / 10);
  const min = v => (typeof v === 'number' ? Math.round(v / 60000) : null);
  return {
    d: datum,
    // Den v týdnu (1 = pondělí … 7 = neděle): o víkendu bývá bazén otevřený déle
    denTydne: ((new Date(datum + 'T12:00:00Z').getUTCDay() + 6) % 7) + 1,
    solinatorMin: min(ms && ms.solinator),
    filtraceMin: min(ms && ms.pool),
    solinatorCilMin: typeof solinatorTargetMs === 'function' ? Math.round(solinatorTargetMs() / 60000) : null,
    solinatorPct: bazenSolinatorPct(kdy),
    vodaC: x && x.vN ? r(x.vSum / x.vN) : null, vodaMinC: r(x && x.vMin), vodaMaxC: r(x && x.vMax),
    venkuMinC: r(x && x.tMin), venkuMaxC: r(x && x.tMax),
    // Zastřešení otevřené (z kamery); null = rozpoznání ještě neběží
    otevrenoMin: x && typeof x.otevrenoMin === 'number' ? Math.round(x.otevrenoMin)
      : (state.bazenKryt && state.bazenKryt.kdy ? 0 : null)
  };
}

// O pražské půlnoci (updateRuntimes) se den zapíše do řady
function zapisBazenDen(datum, ms) {
  const den = bazenDen(datum, ms);
  state.bazenDny = state.bazenDny.filter(x => x.d !== datum);
  state.bazenDny.push(den);
  if (state.bazenDny.length > BAZEN_DNY_MAX) state.bazenDny = state.bazenDny.slice(-BAZEN_DNY_MAX);
}

function bazenPayload() {
  return { zapisy: state.bazenZapisy.slice(-10), solPct: bazenSolinatorPct(), kryt:typeof krytPayload === 'function' ? krytPayload() : null };
}

// Ruční zápis: pH, volný chlor (mg/l) a nastavení Solinátoru (%). Stačí vyplnit cokoli.
app.post('/api/bazen/zapis', (req, res) => {
  if (!requireAuth(req, res)) return;
  const b = req.body || {};
  const cislo = (v, min, max) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    return Number.isFinite(n) && n >= min && n <= max ? Math.round(n * 100) / 100 : undefined;
  };
  const z = { t: Date.now(), ph: cislo(b.ph, 0, 14), cl: cislo(b.cl, 0, 20), solPct: cislo(b.solPct, 0, 100) };
  if (z.ph === undefined || z.cl === undefined || z.solPct === undefined) {
    return res.status(400).json({ error: 'pH 0–14, chlor 0–20 mg/l, Solinátor 0–100 %.' });
  }
  if (z.ph === null && z.cl === null && z.solPct === null) return res.status(400).json({ error: 'Vyplň aspoň jednu hodnotu.' });
  for (const k of ['ph', 'cl', 'solPct']) if (z[k] === null) delete z[k];
  state.bazenZapisy.push(z);
  if (state.bazenZapisy.length > BAZEN_ZAPISU_MAX) state.bazenZapisy = state.bazenZapisy.slice(-BAZEN_ZAPISU_MAX);
  const txt = [z.ph !== undefined && `pH ${z.ph}`, z.cl !== undefined && `Cl ${z.cl} mg/l`,
    z.solPct !== undefined && `Solinátor ${z.solPct} %`].filter(Boolean).join(', ');
  addLog(`Bazén: zapsáno ${txt}`);
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  broadcast('bazen', bazenPayload());
  res.json(bazenPayload());
});
app.get('/api/bazen', (req, res) => {
  if (!requireAuth(req, res)) return;
  res.json(bazenPayload());
});

// ---------- Wallbox s BMW i5 ----------
// Zapne se samo, jakmile BMW CarData ukáže v účtu elektrické auto (state.bmwOauth.vinEv).
// Do té doby jede wallbox po staru (VW): okna podle dne a hystereze výš.
//
// Pořadí (první, co platí, vyhrává):
//  0. Ručně — režim z appky nebo přepnutý přímo na wallboxu drží, dokud se auto
//     neodpojí nebo se v appce nevrátí automatika.
//  1. Cesta do práce (z kalendáře): auto má být v čase odjezdu na svém limitu. Začátek se
//     počítá, jako by se nabíjelo do 100 % (rezerva) — čtvrthodiny NT těsně před cestou,
//     VT jen když NT nestačí ani na limit.
//  2. Zima: v NT FAST, ve VT STOP.
//  3. Léto: pod 50 % FAST v NT, jinak GREEN (jen přebytek); když dnešní slunce podle odhadu
//     výroby na zbytek nestačí, přes den v NT ECO.
// Kolik se nabije, hlídá AUTO svým limitem (80 %, od 23. 12. 2026). Appka podle procent
// nevypíná, jen z nich počítá, kdy před cestou začít.
const EV_KAPACITA_KWH = Number(process.env.EV_KAPACITA_KWH) || 81;
const EV_UCINNOST = 0.9;                       // ze sítě do baterie
const EV_WB_KW = Number(process.env.WB_MAX_KW) || 11;
const EV_LIMIT_PCT = 80, EV_LETO_MIN_PCT = 50;
const EV_REZERVA_MIN = 30;
const EV_SLOT_MS = 15 * 60000;
const EV_SOC_CERSTVE_MS = 30 * 60000;
const EV_CIZI_GRACE_MS = 5 * 60000;            // po vlastním přepnutí se wallboxu chvíli věří
let evCizi = 0;

// Přepínač VW | BMW i5 byl zrušen 19. 12. 2026: wallbox nabíjí jen BMW i5, VW se nabíjí
// druhou nabíječkou v zásuvce se Shelly (jen měření, sekce „VW ze zásuvky"). Stará
// logika wallboxu (okna podle dne) zůstává v kódu, ale nepoužívá se.
function evJeI5() { return !!(state.bmwOauth && state.bmwOauth.vinEv); }
// Wallbox nabíjí jen BMW i5 (od 19. 12. 2026; VW má vlastní nabíječku v zásuvce)
function evAktivni() { return true; }
function evAuto() { return { id: 'i5', nazev: 'BMW i5', kapacita: EV_KAPACITA_KWH, kw: EV_WB_KW }; }
// Limit nabíjení nastavený v autě, když ho BMW posílá; jinak se počítá s 80 %
function evLimit() {
  const v = typeof bmwShrnutiEv === 'function' && evJeI5() ? bmwShrnutiEv().cilAutaPct : null;
  return typeof v === 'number' && v >= 20 && v <= 100 ? { pct: v, zAuta: true } : { pct: EV_LIMIT_PCT, zAuta: false };
}
// Baterie i5 z BMW CarData (dokud není napojené, null)
function evSocZdroj() { return typeof evSoc === 'function' ? evSoc() : null; }
// Teplota trakční baterie (jen i5, jen když ji auto posílá; 12V baterie ne)
function evTeplotaBaterie(at = Date.now()) {
  if (!evJeI5()) return null;
  for (const [k, x] of Object.entries(state.bmwHodnotyEv || {})) {
    if (/electricalSystem/.test(k) || !/batter/i.test(k) || !/temp/i.test(k)) continue;
    if (x && typeof x.v === 'number' && x.v > -40 && x.v < 80 && at - x.t <= 3600000) return x.v;
  }
  return null;
}
function evNt(t) { return typeof hdoNizky === 'function' ? !!hdoNizky(t) : true; }

// Baterie auta: poslední údaj z CarData + kWh, které od něj prošly wallboxem. Dopočítává se
// pořád, ne až po výpadku — při 11 kW přibude za půl hodiny 6 % a cíl by se přejel.
function evSocOdhad(at = Date.now()) {
  const s = evSocZdroj();
  const energie = state.wallbox && typeof state.wallbox.energy === 'number' ? state.wallbox.energy : null;
  if (s && !(state.evSocRef && state.evSocRef.t === s.t && state.evSocRef.pct === s.pct)) {
    state.evSocRef = { pct: s.pct, t: s.t, kwh: energie };      // nový údaj z auta + stav počítadla k němu
  }
  const r = state.evSocRef;
  if (!r) return null;
  let kwh = 0;
  if (at - r.t < 24 * 3600000) {
    kwh = evKwhOd(r.t, at);
    if (kwh === null) kwh = energie !== null && typeof r.kwh === 'number' && energie >= r.kwh ? energie - r.kwh : 0;
  } else if (!s) return null;
  const pct = Math.min(100, r.pct + kwh * EV_UCINNOST / evAuto().kapacita * 100);
  return { pct, odhad: pct - r.pct >= 0.5 || at - r.t > EV_SOC_CERSTVE_MS, auto: r.pct, t: r.t };
}
// Kolik kWh dal wallbox od času `od` (z historie výkonu, vzorek po ~2 min); null = historie chybí
function evKwhOd(od, at) {
  const body = (state.wallboxHistory || []).filter(p => p && p.t > od - 10 * 60000 && p.t <= at && typeof p.w === 'number');
  if (!body.length || body[body.length - 1].t < od) return null;
  let wh = 0;
  for (let i = 0; i < body.length; i++) {
    const zac = Math.max(od, body[i].t);
    const kon = Math.min(i + 1 < body.length ? body[i + 1].t : at, body[i].t + 10 * 60000);
    if (kon > zac) wh += Math.max(0, body[i].w) * (kon - zac) / 3600000;
  }
  return wh / 1000;
}

// Začátek nejbližší cesty do práce z kalendáře (null = žádná)
function evPristiCesta(at = Date.now()) {
  let best = null;
  for (const d of ((state.calendar && state.calendar.days) || [])) {
    for (const u of (d.udalosti || [])) if (u.cesta && u.od > at && (best === null || u.od < best)) best = u.od;
  }
  return best;
}

// Nabito = baterie na limitu, nebo wallbox hlásí „dokončeno" a dopočet je do 5 % pod ním
// (samotné „dokončeno" nestačí, wallbox ho může hlásit i po STOP)
function evNabite(soc, limit) {
  // Nad předpokládaným limitem a pořád bere proud = limit je v autě výš, než víme
  if (typeof wallboxWatts === 'function' && wallboxWatts() > 300 && !evLimit().zAuta) return false;
  return soc !== null && (soc >= limit || (!!state.wallbox && state.wallbox.status === 3 && soc >= limit - 5));
}

// Léto: stačí dnešní slunce na zbytek do limitu? Odhad výroby (forecastBand: co dnes zbyde po
// nabití domácí baterie) proti chybějícím kWh. Zpátky na GREEN až s rezervou 3 kWh, ať režim necvaká.
const EV_FVE_REZERVA_KWH = 3;
let evSlunceNestaci = false;
function evSlunceHlidej(at = Date.now()) {
  const s = evSocOdhad(at), w = state.weather;
  const den = !!w && typeof w.sunriseMs === 'number' && typeof w.sunsetMs === 'number' && at >= w.sunriseMs && at < w.sunsetMs;
  const fve = typeof forecastBand === 'function' && state.solax ? forecastBand(state.solax.batterySoc).volny : null;
  if (!s || !den || fve === null) { evSlunceNestaci = false; return; }
  const chybi = Math.max(0, evLimit().pct - s.pct) / 100 * evAuto().kapacita / EV_UCINNOST;
  evSlunceNestaci = chybi > 0 && fve < chybi + (evSlunceNestaci ? EV_FVE_REZERVA_KWH : 0);
}

// Čtvrthodiny, kdy nabíjet, aby bylo v `deadline` `cil` %: co nejpozději, NT napřed.
// VT se přibere, jen když NT nestačí ani na `cilVt` % (rezerva do 100 % se drahým proudem nekupuje).
function evPlan(at, soc, cil, deadline, cilVt = cil) {
  if (soc === null || soc === undefined || !deadline || deadline <= at) return null;
  const auto = evAuto();
  const potreba = c => Math.max(0, c - soc) / 100 * auto.kapacita / EV_UCINNOST;
  const slotu = k => (k > 0 ? Math.ceil((k / auto.kw * 60 + EV_REZERVA_MIN) / 15) : 0);
  const kwh = potreba(cil);
  if (kwh <= 0) return { kwh: 0, sloty: [], nabijTed: false, stihne: true };
  const n = slotu(kwh), nVt = slotu(potreba(cilVt));
  const start = Math.floor(at / EV_SLOT_MS) * EV_SLOT_MS;
  const vse = [];
  for (let t = start; t < deadline && vse.length < 7 * 96; t += EV_SLOT_MS) vse.push(t);
  const nt = vse.filter(evNt), vt = vse.filter(t => !evNt(t));
  const sloty = (nt.length >= n ? nt.slice(nt.length - n)
    : nt.concat(vt.slice(vt.length - Math.min(vt.length, Math.max(0, nVt - nt.length))))).sort((a, b) => a - b);
  return { kwh, sloty, nabijTed: sloty[0] === start, stihne: vse.length >= nVt };
}

// Cílový režim + proč (pro nápovědu v appce)
function evTarget(at = Date.now()) {
  const r = state.wbRucne;
  if (r && r.mode) return { mode: r.mode, proc: 'rucne', plan: null };
  const s = evSocOdhad(at);
  const soc = s ? s.pct : null, limit = evLimit().pct;
  // Vždy do 100 %: když si uživatel zvedne limit v My BMW, stihne se to bez dalšího kroku.
  // Při limitu 80 % se auto zastaví samo a FAST už nic nebere.
  const plan = evPlan(at, soc, 100, evPristiCesta(at), evNabite(soc, limit) ? 0 : limit);
  if (plan && plan.nabijTed) return { mode: 'fast', proc: 'cesta', plan };
  if (isWinter()) return evNt(at) ? { mode: 'fast', proc: 'zima-nt', plan } : { mode: 'stop', proc: 'zima-vt', plan };
  if (soc !== null && soc < EV_LETO_MIN_PCT && evNt(at)) return { mode: 'fast', proc: 'leto-min', plan };
  if (evSlunceNestaci && evNt(at)) return { mode: 'eco', proc: 'leto-eco', plan };
  return { mode: 'green', proc: 'leto-fve', plan };
}

// Výhled na 24 h pro proužek v appce: kdy a v jakém režimu bude wallbox opravdu nabíjet — jen dokud
// auto nedojde na svůj limit (rezerva do 100 % se nekreslí, nic se při ní nebere).
// GREEN a ECO jsou odhad: slunce od 2 h po východu do 2 h před západem, výkon 6 A = 4,1 kW.
const EV_VYHLED_MS = 24 * 3600000, EV_ECO_KW = 4.1;
function evVyhled(at, soc, limit, plan) {
  const st = state.wallbox && state.wallbox.status, r = state.wbRucne;
  // `rezimy` = jaký režim bude nastavený (i bez auta a po dobití), `nabijeni` = kdy opravdu poteče proud
  const nabiji = soc !== null && (st === 1 || st === 2 || st === 3) && !evNabite(soc, limit);
  const rezimy = [], pridej = (pole, od, konec, mode) => {
    const p = pole[pole.length - 1];
    if (p && p.mode === mode && p.do === od) p.do = konec; else pole.push({ od, do: konec, mode });
  };
  const w = state.weather, D = 24 * 3600000, vPlanu = new Set(plan ? plan.sloty : []), out = [];
  const slunce = !!w && typeof w.sunriseMs === 'number' && typeof w.sunsetMs === 'number';
  // Východ a západ jsou dnešní; na zítra stačí posun o den
  const sviti = (t, okraj) => slunce && [0, D].some(d => t >= w.sunriseMs + d + okraj && t < w.sunsetMs + d - okraj);
  for (let t = Math.floor(at / EV_SLOT_MS) * EV_SLOT_MS; t < at + EV_VYHLED_MS; t += EV_SLOT_MS) {
    let mode;
    if (r && r.mode) mode = r.mode;
    else if (vPlanu.has(t)) mode = 'fast';
    else if (isWinter()) mode = evNt(t) ? 'fast' : 'stop';
    else if (soc !== null && soc < EV_LETO_MIN_PCT && evNt(t)) mode = 'fast';
    else mode = evSlunceNestaci && evNt(t) && t < w.sunsetMs ? 'eco' : 'green';
    const od = Math.max(t, at);
    pridej(rezimy, od, t + EV_SLOT_MS, mode);
    if (!nabiji || soc >= limit || mode === 'stop' || (mode === 'green' && !sviti(t, 2 * 3600000))) continue;
    const hodPct = (mode === 'fast' ? evAuto().kw : EV_ECO_KW) * EV_UCINNOST / evAuto().kapacita * 100;
    const konec = Math.min(t + EV_SLOT_MS, Math.round(od + (limit - soc) / hodPct * 3600000));
    soc += (konec - od) / 3600000 * hodPct + 1e-6;
    pridej(out, od, konec, mode);
  }
  return { nabijeni: out, rezimy };
}

function evPayload(at = Date.now()) {
  const s = evSocOdhad(at);
  const limit = evLimit();
  const t = evTarget(at);
  const r = state.wbRucne;
  // Na kartě přednostně číslo z auta; dopočet, jen když od něj přiteklo aspoň 1 % a je starší 10 min
  const odhad = !!s && at - s.t > 10 * 60000 && s.pct - s.auto >= 1;
  const vyhled = evVyhled(at, s ? s.pct : null, limit.pct, t.plan);
  return {
    soc: s ? Math.round(odhad ? s.pct : s.auto) : null, socOdhad: odhad, chyba: state.evChyba ? state.evChyba.text : null,
    limit: limit.pct, limitZAuta: limit.zAuta, nabito: evNabite(s ? s.pct : null, limit.pct), cesta: evPristiCesta(at),
    rucne: r ? { mode: r.mode, zdroj: r.zdroj, od: r.od } : null,
    mode: t.mode, proc: t.proc,
    plan: t.plan && t.plan.sloty.length ? { kwh: Math.round(t.plan.kwh * 10) / 10, od: t.plan.sloty[0],
      do: t.plan.sloty[t.plan.sloty.length - 1] + EV_SLOT_MS, stihne: t.plan.stihne } : null,
    vyhled: vyhled.nabijeni, rezimy: vyhled.rezimy,
    nt: evNt(at), hdoNt: typeof HDO_NT !== 'undefined' ? HDO_NT : null,
    auto: evAuto().nazev, kapacita: evAuto().kapacita
  };
}

function evRucneZrus(proc) {
  if (!state.wbRucne) return;
  state.wbRucne = null;
  state.wbLastTarget = null;          // automatika hned přenastaví
  addLog(`Wallbox: zpět v automatice (${proc})`);
}

// Přepnul někdo režim přímo na wallboxu? Wallbox hlásí jiný režim, než jaký mu
// appka poslala — dvakrát po sobě a ne hned po vlastním přepnutí. STOP se nebere:
// do něj se wallbox dává sám (dobito, odpojeno).
function evHlidejRucne(at = Date.now()) {
  const wb = state.wallbox || {};
  if (state.wbRucne || !(wb.status === 1 || wb.status === 2) || !wb.mode || wb.mode === 'stop'
      || !state.wbLastTarget || wb.mode === state.wbLastTarget) { evCizi = 0; return false; }
  if (at - (state.wbLastSetAt || 0) < EV_CIZI_GRACE_MS) return false;
  if (++evCizi < 2) return false;
  evCizi = 0;
  state.wbRucne = { mode: wb.mode, od: at, zdroj: 'wallbox' };
  addLog(`Wallbox: ručně ${WB_MODE_LABELS[wb.mode] || wb.mode} na wallboxu — drží do odpojení auta`);
  return true;
}

// Má nabíjet, ale nebere: upozornění na telefon, červeně na kartě a řádek v Logu problémů. Jen když
// wallbox stojí ve FAST, auto je připojené a pod limitem, který samo poslalo — STOP ve VT, dobito
// ani GREEN bez slunce chyba není. Hlásí-li chybu i auto (důvod ukončení, stav), nečeká se 20 min.
const EV_STOJI_MS = 20 * 60000, EV_STOJI_CHYBA_MS = 4 * 60000;
let evStojiOd = 0;
function evHlidejNenabiji(at, t, limit) {
  const wb = state.wallbox || {}, s = evSocOdhad(at);
  const w = typeof wallboxWatts === 'function' ? wallboxWatts() : null;
  const porucha = wb.status === 4 && !wb.error;
  const ma = porucha || (t.mode === 'fast' && state.wbLastTarget === 'fast' && [1, 2, 3].includes(wb.status) && !wb.error
    && w !== null && !!s && limit.zAuta && s.pct < limit.pct - 3);
  if (!ma || w > 300) {
    evStojiOd = 0;
    if (state.evChyba) { state.evChyba = null; if (typeof problemOk === 'function') problemOk('i5-nabijeni', at); }
    return;
  }
  if (!evStojiOd) evStojiOd = at;
  const h = state.bmwHodnotyEv || {};
  const zAuta = ['hvpmFinishReason', 'status'].map(k => h['vehicle.drivetrain.electricEngine.charging.' + k])
    .filter(x => x && typeof x.v === 'string' && x.t > evStojiOd - 30 * 60000).map(x => x.v.slice(0, 60));
  const chybaAuta = zAuta.some(x => /ERR|FAULT|FAIL|ABORT/i.test(x));
  if (state.evChyba || at - evStojiOd < (porucha || chybaAuta ? EV_STOJI_CHYBA_MS : EV_STOJI_MS)) return;
  const text = porucha ? 'Wallbox hlásí poruchu.'
    : `Baterie ${Math.round(s.pct)} %, limit ${limit.pct} %, wallbox je ve FAST, ale auto nebere proud.${chybaAuta ? ' Auto hlásí chybu.' : ''}`;
  state.evChyba = { text, od: at };
  if (typeof problem === 'function') problem('i5-nabijeni', { zdroj: 'BMW i5 – nabíjení', zprava: text, kod: zAuta.join(' / ') || null }, at);
  if (typeof sendPushToAll === 'function') sendPushToAll('⚠️ BMW i5 nenabíjí', text);
}

let evPrevKlic = null, evLimitMinule = null;
async function evRizeni(at = Date.now()) {
  const st = state.wallbox && typeof state.wallbox.status === 'number' ? state.wallbox.status : null;
  if (state.wbRucne && st === 0) evRucneZrus('auto odpojené');
  // Po dobití na limit spadne wallbox sám do STOP. Zvedne-li se limit v My BMW, poslat režim znovu,
  // jinak by auto čekalo až na další změnu tarifu.
  const limit = evLimit();
  if (limit.zAuta) {
    if (evLimitMinule !== null && limit.pct > evLimitMinule && !state.wbRucne) state.wbLastTarget = null;
    evLimitMinule = limit.pct;
  }
  evHlidejRucne(at);
  evSlunceHlidej(at);
  const t = evTarget(at);
  evHlidejNenabiji(at, t, limit);
  const p = evPayload(at);
  const klic = `${!!p.chyba}|${p.socOdhad}|${p.mode}|${p.proc}|${p.soc}|${!!p.rucne}|${p.plan && p.plan.od}|${p.cesta}|${p.limit}|${p.nabito}|${p.vyhled.map(x => x.mode).join()}`;
  if (klic !== evPrevKlic) { evPrevKlic = klic; broadcast('wbAuto', wbSwitchPayload()); }
  if (state.wbRucne) return;          // ručně: automatika nic neposílá
  if (t.mode && state.wbLastTarget !== t.mode) {
    await wbSetMode(t.mode);
    state.wbLastTarget = t.mode;
    state.wbLastSetAt = at;
    state.wallbox = { ...state.wallbox, mode: t.mode };
    recordWbMode(t.mode);
    broadcast('wallbox', { wallbox: state.wallbox });
  }
}

// ---------- AI asistent (Claude API, ovládání v přirozené řeči) ----------

const Anthropic = require('@anthropic-ai/sdk');
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const assistantEnabled = !!ANTHROPIC_API_KEY;
const anthropic = assistantEnabled ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null;

function cz(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Relé: klíč DEVICES -> česká synonyma pro rozpoznání
const RELAY_ALIASES = {
  shelly: ['bojler'],
  pool: ['bazen', 'bazén', 'filtrace'],
  solinator: ['solinator', 'solinátor'],
  lightDole: ['zahrada dole', 'svetlo zahrada dole', 'dolni zahrada'],
  lightNahore: ['zahrada nahore', 'svetlo zahrada nahore', 'horni zahrada'],
  lightBazen: ['svetlo bazen', 'světlo bazén', 'bazenove svetlo'],
  lightNocni: ['nocni', 'noční', 'nocni svetla', 'noční světla']
};

function findRelayKey(name) {
  const n = cz(name);
  for (const [key, aliases] of Object.entries(RELAY_ALIASES)) {
    if (aliases.some(a => cz(a).includes(n) || n.includes(cz(a)))) return key;
    if (cz(DEVICE_LABELS[key]).includes(n) || n.includes(cz(DEVICE_LABELS[key]))) return key;
  }
  return null;
}

// Světlo u pergoly/terasy je TaHoma spínač (ne Shelly relé)
async function assistantSetTerasaLight(on) {
  const blinds = await getBlinds();
  const sw = blinds.find(b => b.type === 'switch' && (cz(b.label).includes('terasa') || cz(b.label).includes('pergola')));
  if (!sw) return 'Světlo u pergoly jsem nenašel.';
  await blindCommand(sw.deviceURL, on ? 'on' : 'off');
  addLog(`${sw.label}: ${on ? 'zapnuto' : 'vypnuto'} (asistent)`);
  return `${sw.label}: ${on ? 'rozsvíceno' : 'zhasnuto'}.`;
}

async function assistantSetRelay(name, stateOn) {
  const n = cz(name);
  // Skupina „všechna světla": všechna venkovní + noční + pergola
  if (n === 'svetla' || n.includes('vsechna svetla') || n.includes('vsechny svetla') || n.includes('vsechno svetla') || n.includes('vse svetla')) {
    for (const key of ['lightNahore', 'lightDole', 'lightBazen', 'lightNocni']) await actuateRelay(key, stateOn, 'asistent');
    try { await assistantSetTerasaLight(stateOn); } catch {}
    return `Všechna světla: ${stateOn ? 'rozsvíceno' : 'zhasnuto'}.`;
  }
  // Skupina „komplet venek": zahrada nahoře + dole + bazén + pergola
  if (n.includes('venek') || n.includes('venku') || n.includes('venkov')) {
    for (const key of ['lightNahore', 'lightDole', 'lightBazen']) await actuateRelay(key, stateOn, 'asistent');
    try { await assistantSetTerasaLight(stateOn); } catch {}
    return `Venek (zahrada, bazén, pergola): ${stateOn ? 'rozsvíceno' : 'zhasnuto'}.`;
  }
  // Skupina „zahrada": nahoře + dole (pokud není určeno dole/nahoře zvlášť)
  if (n.includes('zahrad') && !n.includes('dole') && !n.includes('nahor')) {
    for (const key of ['lightNahore', 'lightDole']) await actuateRelay(key, stateOn, 'asistent');
    return `Zahrada (nahoře i dole): ${stateOn ? 'rozsvíceno' : 'zhasnuto'}.`;
  }
  // Světlo u pergoly/terasy (TaHoma spínač)
  if (n.includes('terasa') || n.includes('pergola')) return assistantSetTerasaLight(stateOn);
  // Jednotlivé Shelly relé
  const key = findRelayKey(name);
  if (!key) return `Zařízení „${name}" neznám.`;
  await actuateRelay(key, stateOn, 'asistent');
  return `${DEVICE_LABELS[key]} ${stateOn ? 'zapnuto' : 'vypnuto'}.`;
}

function assistantAddRelayTimer({ device, time, action }) {
  const key = findRelayKey(device || '');
  if (!key) return `Zařízení „${device}" neznám.`;
  if (!validTimerTime(time) || !['on', 'off'].includes(action)) return 'Neplatný čas nebo akce časovače.';
  if (relayTimers.length >= 10) return 'Je nastaveno maximum časovačů (10).';
  const timer = { id: relayTimerSeq++, key, name: DEVICE_LABELS[key], time, action };
  relayTimers.push(timer);
  relayTimers.sort((a, b) => a.time.localeCompare(b.time));
  addLog(`Časovač: ${timer.name} ${action === 'on' ? 'zapnout' : 'vypnout'} v ${time}`);
  broadcast('relayTimers', { timers: relayTimers });
  return `Časovač: ${timer.name} ${action === 'on' ? 'zapnout' : 'vypnout'} v ${time}.`;
}

function findAircon(room) {
  let n = cz(room);
  // Kuchyň je otevřeně spojená s obývákem — klima Obývák řeší i kuchyň
  if (n.includes('kuchyn')) n = 'obyvak';
  return (state.aircon.devices || []).find(d => cz(d.name).includes(n) || n.includes(cz(d.name)));
}

async function assistantSetAircon({ room, power, mode, temperature, quiet }) {
  const dev = findAircon(room);
  if (!dev) return `Klimatizaci „${room}" nenašel.`;
  const parameters = {};
  const done = [];
  const turningOn = power === 'on';
  if (power === 'on' || power === 'off') { parameters.operate = power === 'on' ? 1 : 0; done.push(power === 'on' ? 'zapnuto' : 'vypnuto'); }
  if (typeof temperature === 'number') {
    const t = Math.min(30, Math.max(16, temperature));
    parameters.temperatureSet = t; done.push(`${t} °C`);
  } else if (turningOn) {
    // Defaultně 22 °C, pokud teplotu neurčí
    parameters.temperatureSet = 22; done.push('22 °C');
  }
  if (mode && PCC_MODES[mode] !== undefined) { parameters.operationMode = PCC_MODES[mode]; done.push(`režim ${mode}`); }
  if (typeof quiet === 'boolean') { parameters.ecoMode = quiet ? 2 : 0; }
  else if (turningOn && cz(dev.name).includes('loznice')) {
    // Klima v ložnici defaultně v tichém režimu
    parameters.ecoMode = 2;
  }
  if (!Object.keys(parameters).length) return `U ${dev.name} nebylo co nastavit.`;
  await pccControl(dev.guid, parameters);
  if (parameters.operate !== undefined) dev.power = parameters.operate === 1;
  if (parameters.temperatureSet !== undefined) dev.targetTemp = parameters.temperatureSet;
  if (parameters.operationMode !== undefined) dev.mode = mode;
  if (parameters.ecoMode !== undefined) dev.eco = parameters.ecoMode;
  broadcast('aircon', { aircon: state.aircon });
  tempAutoDisableByHand(dev.name, 'pokyn asistentovi');
  if (parameters.operate !== undefined || parameters.operationMode !== undefined) {
    addLog(`${dev.name}: ${done.filter(x => !x.includes('°C')).join(', ') || 'nastaveno'} (asistent)`);
  }
  return `${dev.name}: ${done.join(', ')}.`;
}

// Vybere žaluzie podle cíle. Párování po slovech na štítek: cíl musí být
// podmnožinou štítku, takže "Obývák" chytne obě obývákové žaluzie ("Obývák
// Okno" + "Obývák Dveře"), "Kuchyň" jen kuchyňskou a "Obývák Dveře" jen tu
// jednu. Fallback na název pokoje pro místnosti bez popisného štítku.
function matchBlinds(covers, target) {
  const n = cz(target || '');
  if (['vse', 'vsechno', 'vsechny', 'cely dum'].some(a => n.includes(cz(a)))) return covers;
  const words = n.split(/[^a-z0-9]+/).filter(Boolean);
  if (!words.length) return [];
  // 1) štítek obsahuje VŠECHNA slova cíle
  let m = covers.filter(b => { const lab = cz(b.label); return words.every(w => lab.includes(w)); });
  if (m.length) return m;
  // 2) cíl obsahuje celý štítek (např. „žaluzie obývák dveře")
  m = covers.filter(b => cz(b.label) && n.includes(cz(b.label)));
  if (m.length) return m;
  // 3) fallback na název pokoje
  return covers.filter(b => cz(b.room).includes(n) || n.includes(cz(b.room)));
}

async function assistantControlBlinds({ target, action, orientation }) {
  const blinds = await getBlinds();
  const covers = blinds.filter(b => b.type === 'cover');
  const matched = matchBlinds(covers, target);
  if (!matched.length) return `Žaluzie „${target}" nenašel.`;
  const tilt = typeof orientation === 'number' ? orientation : null;
  let ok = 0;
  for (const b of matched) {
    // Pergola má nahoru/dolů obráceně — prohodíme povel (stop zůstává)
    let act = action;
    if ((act === 'up' || act === 'down') && cz(b.label).includes('pergola')) {
      act = act === 'up' ? 'down' : 'up';
    }
    try { await blindCommand(b.deviceURL, act, tilt); ok++; } catch {}
    await delay(400);
  }
  const label = matched.length > 1 ? `${matched.length} žaluzií` : matched[0].label;
  const act = action === 'up' ? 'vytaženo' : (action === 'down' ? 'zataženo' : 'zastaveno');
  return `${label}: ${act}${tilt !== null ? `, naklopení ${tilt} %` : ''}.`;
}

async function assistantSetWallbox(mode) {
  if (!wallboxEnabled) return 'Wallbox není nastaven.';
  if (WB_MODES[mode] === undefined) return `Režim „${mode}" neznám.`;
  await wbSetMode(mode);
  state.wallbox = { ...state.wallbox, mode };
  state.wbLastTarget = null;
  broadcast('wallbox', { wallbox: state.wallbox });
  setWbManualHold();   // i pokyn asistentovi je ruční zásah
  addLog(`Wallbox: režim ${WB_MODE_LABELS[mode]} (asistent)`);
  setTimeout(pollWallbox, 3000);
  return `Wallbox: režim ${WB_MODE_LABELS[mode]}.`;
}

// Přepnutí wallboxu mezi automatikou (ECO/FAST dle slunce) a pevným FAST
function assistantSetWallboxAuto(auto) {
  if (!wallboxEnabled) return 'Wallbox není nastaven.';
  state.wbAuto = !!auto;
  state.wbManualUntil = 0;   // novější rozhodnutí ruší odklad ručního režimu
  broadcast('wbAuto', wbSwitchPayload());
  addLog(`Wallbox: přepnuto na ${state.wbAuto ? 'AUTO' : 'FAST'} (asistent)`);
  state.wbLastTarget = null; // vynuť okamžité nastavení režimu
  runEnergyControl();
  return `Wallbox: ${state.wbAuto ? 'automatika (ECO ve dne, FAST v noci)' : 'pevně FAST'}.`;
}

// Solinátor podle chloru: boost při nízkém, vypnutí na dny při vysokém
function assistantSetSolinator({ action, hours, days }) {
  const fmt = fmtPragueTime;
  if (action === 'boost') {
    const n = Math.round(Number(hours));
    const h = Number.isFinite(n) && n !== 0 ? Math.max(-8, Math.min(8, n)) : 2;
    const s = solinatorBoost(h);
    const ran = solinatorRanMs(), target = solinatorTargetMs();
    return `Solinátor má dnes odběhnout ${fmtDur(target)}, zatím ${fmtDur(ran)}.`
      + ` Zbývá ${fmtDur(Math.max(0, target - ran))}; co se do večera nevejde, přejde na další den.`;
  }
  if (action === 'disable') {
    const d = [1, 2].includes(Number(days)) ? Number(days) : 1;
    const s = solinatorDisable(d);
    // Dny se sčítají, takže hlásíme výsledný konec, ne zadaný počet
    return `Solinátor vypnutý do ${fmt(s.disabledUntil)}.`;
  }
  if (action === 'clear') {
    solinatorClear();
    return 'Solinátor: boost i vypnutí zrušeno, jede podle běžné automatiky.';
  }
  return 'U solinátoru neznám tuhle akci (boost / disable / clear).';
}

function assistantAddAirconTimer({ room, time, action, quiet }) {
  if (!validTimerTime(time) || !['on', 'off'].includes(action)) return 'Neplatný čas nebo akce časovače.';
  const dev = findAircon(room);
  const timer = { id: airconTimerSeq++, guid: dev ? dev.guid : room, name: dev ? dev.name : room, time, action, quiet: action === 'on' && !!quiet };
  airconTimers.push(timer);
  airconTimers.sort((a, b) => a.time.localeCompare(b.time));
  addLog(`Časovač: ${timer.name} ${action === 'on' ? 'zapnout' : 'vypnout'} v ${time}`);
  broadcast('airconTimers', { timers: airconTimers });
  return `Časovač: ${timer.name} ${action === 'on' ? 'zapnout' : 'vypnout'} v ${time}.`;
}

async function assistantAddBlindTimer({ target, time, action, orientation }) {
  if (!validTimerTime(time) || !['up', 'down'].includes(action)) return 'Neplatný čas nebo akce časovače.';
  const blinds = await getBlinds();
  const covers = blinds.filter(b => b.type === 'cover');
  const matched = matchBlinds(covers, target);
  if (!matched.length) return `Žaluzie „${target}" nenašel.`;
  const tilt = typeof orientation === 'number' ? orientation : null;
  const name = matched.length > 1 ? `${matched[0].room} +${matched.length - 1}` : matched[0].label;
  const timer = { id: blindTimerSeq++, deviceURLs: matched.map(b => b.deviceURL), name, time, action, orientation: tilt };
  blindTimers.push(timer);
  blindTimers.sort((a, b) => a.time.localeCompare(b.time));
  addLog(`Časovač: ${name} ${action === 'up' ? 'vytáhnout' : 'zatáhnout'} v ${time}`);
  broadcast('blindTimers', { timers: blindTimers });
  return `Časovač: ${name} ${action === 'up' ? 'vytáhnout' : 'zatáhnout'} v ${time}.`;
}

const ASSISTANT_TOOLS = [
  {
    name: 'set_relay',
    description: 'Zapne/vypne spotřebiče a světla: bojler, bazén (filtrace), solinátor, jednotlivá světla (zahrada dole, zahrada nahoře, světlo bazén, noční světla, světlo terasa/pergola). Umí i skupiny: "zahrada" = obě zahradní světla; "komplet venek" = zahradní světla + bazén + pergola.',
    input_schema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: 'Název zařízení nebo skupiny, např. "bojler", "zahrada dole", "světlo terasa", "zahrada" (obě zahradní), "komplet venek" (všechna venkovní světla vč. pergoly).' },
        state: { type: 'string', enum: ['on', 'off'], description: 'on = zapnout, off = vypnout.' }
      },
      required: ['device', 'state']
    }
  },
  {
    name: 'set_aircon',
    description: 'Nastaví klimatizaci v pokoji (Obývák, Ložnice, Miky, Elenka). Lze zapnout/vypnout, změnit režim, teplotu, tichý režim.',
    input_schema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Pokoj: obývák, ložnice, miky, elenka.' },
        power: { type: 'string', enum: ['on', 'off'] },
        mode: { type: 'string', enum: ['cool', 'heat', 'auto', 'dry', 'fan'], description: 'cool=chlazení, heat=topení, auto, dry=vysoušení, fan=ventilátor.' },
        temperature: { type: 'number', description: 'Cílová teplota 16–30 °C.' },
        quiet: { type: 'boolean', description: 'true = zapnout tichý režim.' }
      },
      required: ['room']
    }
  },
  {
    name: 'control_blinds',
    description: 'Ovládá žaluzie/rolety v pokoji (Obývák, Terasa, Garáž, Ložnice, Miky, Elenka, Hosté) nebo "vše" pro celý dům. Akce nahoru/dolů/stop, volitelně naklopení lamel 0–100 %.',
    input_schema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Pokoj nebo "vše".' },
        action: { type: 'string', enum: ['up', 'down', 'stop'], description: 'up=vytáhnout/nahoru, down=zatáhnout/dolů, stop.' },
        orientation: { type: 'number', description: 'Naklopení lamel 0–100 % (nepovinné).' }
      },
      required: ['target', 'action']
    }
  },
  {
    name: 'set_wallbox',
    description: 'Nastaví režim nabíječky auta (wallbox): stop, fast (rychlý), eco, green (zelený – jen z přebytku FVE).',
    input_schema: {
      type: 'object',
      properties: { mode: { type: 'string', enum: ['stop', 'fast', 'eco', 'green'] } },
      required: ['mode']
    }
  },
  {
    name: 'add_aircon_timer',
    description: 'Naplánuje jednorázový časovač pro klimatizaci na daný čas.',
    input_schema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        time: { type: 'string', description: 'Čas HH:MM (24h).' },
        action: { type: 'string', enum: ['on', 'off'] },
        quiet: { type: 'boolean' }
      },
      required: ['room', 'time', 'action']
    }
  },
  {
    name: 'add_blind_timer',
    description: 'Naplánuje jednorázový časovač pro žaluzie na daný čas.',
    input_schema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Pokoj nebo "vše".' },
        time: { type: 'string', description: 'Čas HH:MM (24h).' },
        action: { type: 'string', enum: ['up', 'down'] },
        orientation: { type: 'number' }
      },
      required: ['target', 'time', 'action']
    }
  },
  {
    name: 'add_relay_timer',
    description: 'Naplánuje jednorázový časovač pro relé/světla (bojler, bazén, solinátor, zahrada dole, zahrada nahoře, světlo bazén, noční světla) na daný čas.',
    input_schema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: 'Název zařízení, např. "bojler", "noční světla", "zahrada dole".' },
        time: { type: 'string', description: 'Čas HH:MM (24h).' },
        action: { type: 'string', enum: ['on', 'off'] }
      },
      required: ['device', 'time', 'action']
    }
  },
  {
    name: 'set_wallbox_auto',
    description: 'Přepne nabíječku auta mezi automatikou a pevným rychlým nabíjením. auto=true → automatika (ECO ve dne z přebytku, FAST v noci), auto=false → pořád FAST.',
    input_schema: {
      type: 'object',
      properties: { auto: { type: 'boolean', description: 'true = automatika, false = pevně FAST.' } },
      required: ['auto']
    }
  },
  {
    name: 'set_solinator',
    description: 'Řídí solinátor bazénu podle naměřeného chloru. action "boost" = přidá hodiny navíc při NÍZKÉM chloru, se zápornými hodinami naopak ubere z dnešního plánu (relé se samo po hodině vypne, appka ho zapíná znovu). action "disable" = při VYSOKÉM chloru úplně zakáže spouštění na dny dopředu, aby chlor klesl. action "clear" = zruší boost i zákaz.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['boost', 'disable', 'clear'] },
        hours: { type: 'number', description: 'Jen pro boost: kolik hodin přidat (−8 až 8; záporné ubere).' },
        days: { type: 'number', enum: [1, 2], description: 'Jen pro disable: 1 nebo 2 dny (sčítá se, nejvýš tři dny dopředu).' }
      },
      required: ['action']
    }
  },
  {
    name: 'lock_house',
    description: 'Zamkne vchodové dveře domu (Nuki zámek) — např. "zamkni dům", "zamkni dveře".',
    input_schema: { type: 'object', properties: {} }
  }
];

async function runAssistantTool(name, input) {
  switch (name) {
    case 'set_relay': return assistantSetRelay(input.device, input.state === 'on');
    case 'set_aircon': return assistantSetAircon(input);
    case 'control_blinds': return assistantControlBlinds(input);
    case 'set_wallbox': return assistantSetWallbox(input.mode);
    case 'set_wallbox_auto': return assistantSetWallboxAuto(input.auto);
    case 'set_solinator': return assistantSetSolinator(input);
    case 'add_aircon_timer': return assistantAddAirconTimer(input);
    case 'add_blind_timer': return assistantAddBlindTimer(input);
    case 'add_relay_timer': return assistantAddRelayTimer(input);
    case 'lock_house': return nukiEnabled ? nukiLock() : 'Zámek není nastaven.';
    default: return `Neznámý nástroj ${name}.`;
  }
}

app.post('/api/assistant', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!assistantEnabled) return res.status(503).json({ error: 'Asistent není nastaven (chybí ANTHROPIC_API_KEY).' });
  const text = (req.body && req.body.text || '').toString().slice(0, 500).trim();
  if (!text) return res.status(400).json({ error: 'Chybí text.' });

  const prague = pragueTime();
  const system = `Jsi hlasový asistent chytré domácnosti "SMGhome". Uživatel mluví česky. `
    + `Aktuální čas je ${String(prague.hour).padStart(2, '0')}:${String(prague.minute).padStart(2, '0')}. `
    + `Podle jeho pokynu zavolej správné nástroje a proveď akci. Můžeš zavolat i více nástrojů najednou (např. "zhasni všechna světla"). `
    + `Zařízení: bojler, bazén (filtrace), solinátor, světla (zahrada dole, zahrada nahoře, světlo bazén, noční světla), `
    + `klimatizace v pokojích Obývák/Ložnice/Miky/Elenka, žaluzie v pokojích Obývák/Terasa/Garáž/Ložnice/Miky/Elenka/Hosté, wallbox (nabíječka auta). `
    + `DŮLEŽITÉ – dispozice: Kuchyň je otevřeně spojená s Obývákem. Klimatizace "Obývák" chladí i topí i v kuchyni — ať uživatel řekne kuchyň nebo obývák, jde o stejnou klimatizaci (target "Obývák"). `
    + `Žaluzie: v obýváku jsou dvě se štítky "Obývák Okno" a "Obývák Dveře", kuchyňská žaluzie má štítek "Kuchyň". Pro obývák použij target "Obývák" (ovládne obě obývákové), pro kuchyň target "Kuchyň" (jen kuchyňskou), pro jednu konkrétní použij přesný štítek, např. "Obývák Dveře". `
    + `PERGOLA: Na terase je pergola (lamelová/markýzová střecha) — ovládáš ji jako žaluzii přes control_blinds, target "pergola". action "up" = otevřít/vytáhnout, "down" = zavřít/zatáhnout. Pergola má i vlastní SVĚTLO: "rozsviť/zhasni pergolu" nebo "světlo u pergoly" → set_relay device "světlo terasa" (NE zahradní světla!). Rozliš: "zatáhni/otevři pergolu" = žaluzie (control_blinds), "rozsviť pergolu" = světlo (set_relay). `
    + `SVĚTLA VENKU: "rozsviť/zhasni zahradu" → set_relay device "zahrada" (obě zahradní světla nahoře i dole). "rozsviť/zhasni komplet venek" (celý venek) → set_relay device "komplet venek" (zahrada nahoře + dole + světlo bazén + pergola). Platí i pro zhasínání. `
    + `Umíš taky zamknout dům/vchodové dveře (lock_house). `
    + `SOLINÁTOR A CHLOR: Když uživatel řekne, že je v bazénu MÁLO chloru (nebo „pusť solinátor o hodinu/dvě víc"), zavolej set_solinator action "boost" s hours podle zadání. `
    + `„Ať dnes běží o hodinu míň" → stejný nástroj se zápornými hours (−1). `
    + `Když řekne, že je chloru MOC (nebo „vypni solinátor na den/dva"), zavolej set_solinator action "disable" s days 1 nebo 2. `
    + `„Zruš boost / ať jede solinátor normálně" → set_solinator action "clear". Když neurčí počet, zvol 2 hodiny resp. 1 den. `
    + `WALLBOX: „dej wallbox na automatiku" → set_wallbox_auto auto=true; „nabíjej pořád rychle / natvrdo fast" → set_wallbox_auto auto=false. `
    + `Konkrétní režim (stop/eco/fast/green) nastav přes set_wallbox. `
    + `LOCKDOWN: Když uživatel řekne "lockdown" (nebo "zabezpeč dům", "odcházím a zabezpeč"), proveď najednou: zhasni všechna světla (set_relay device "všechna světla", state "off"), zatáhni všechny žaluzie (control_blinds target "vše", action "down") a zamkni dům (lock_house). `
    + `Jednej podle situace: když uživatel popíše stav (svítí slunce, je horko, je zima, je tma), sám zvol a proveď vhodnou akci. `
    + `Např. "svítí na mě slunce v kuchyni a je mi teplo" → zatáhni žaluzie v Obýváku a zapni chlazení klimatizace Obývák (třeba na 23 °C). `
    + `SPANÍ: Když uživatel řekne, že jde spát do nějakého pokoje, defaultně v tom pokoji zataženě žaluzie DOLŮ a nakloň lamely do zavření (control_blinds action "down", orientation 100). `
    + `Pokud neřekne jinak, u spaní NESAHEJ na noční světla ani na klimatizaci. `
    + `Výjimka: když jde spát konkrétně do LOŽNICE, navíc vypni noční světla (set_relay noční světla off). `
    + `PŘÍCHOD DOMŮ: Když uživatel řekne, že je/jsou doma (např. "jsem doma", "jsme doma", "přišel jsem domů"), proveď: `
    + `1) všechny žaluzie nakloň na 30 % (control_blinds target "vše", action "down", orientation 30), `
    + `2) pak žaluzii u dveří do obýváku vytáhni nahoru (control_blinds target "Obývák Dveře", action "up"), `
    + `3) zapni noční světla (set_relay noční světla on). `
    + `Nedoptávej se, pokud si dokážeš rozumně poradit — rovnou proveď akci. Zeptej se jen když je pokyn opravdu nejasný nebo zařízení vůbec neexistuje. `
    + `Po provedení odpověz jednou krátkou větou česky, co jsi udělal.`;

  try {
    const messages = [{ role: 'user', content: text }];
    let finalText = '';
    for (let step = 0; step < 4; step++) {
      const response = await anthropic.messages.create({
        model: 'claude-haiku-4-5',
        max_tokens: 1024,
        system,
        tools: ASSISTANT_TOOLS,
        messages
      });
      const toolUses = response.content.filter(b => b.type === 'tool_use');
      const textBlocks = response.content.filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
      if (textBlocks) finalText = textBlocks;
      if (response.stop_reason !== 'tool_use' || !toolUses.length) break;

      messages.push({ role: 'assistant', content: response.content });
      const results = [];
      for (const tu of toolUses) {
        let out;
        try { out = await runAssistantTool(tu.name, tu.input || {}); }
        catch (err) { out = 'Chyba: ' + err.message; }
        addAssistantLog(String(out));
        results.push({ type: 'tool_result', tool_use_id: tu.id, content: String(out) });
      }
      messages.push({ role: 'user', content: results });
    }
    res.json({ reply: finalText || 'Hotovo.' });
  } catch (err) {
    console.error('Asistent:', err.message);
    res.status(502).json({ error: 'Asistent selhal: ' + err.message });
  }
});

// ---------- Infigy (řízení energie) — teplota bojleru atd. ----------
// Přihlášení jde přes Supabase (login → sb-auth-token cookie → /portal/enter
// vrátí portal cookie → socket.io /core/socket.io pošle 'store:snapshot').
// Heslo je jen z env; anon klíč a ID zařízení nejsou tajné (jsou i v appce).

const INFIGY_EMAIL = process.env.INFIGY_EMAIL;
const INFIGY_PASSWORD = process.env.INFIGY_PASSWORD;
const INFIGY_REF = process.env.INFIGY_SUPABASE_REF || 'jclxwzbylxakraflrdje';
const INFIGY_DEVICE_ID = process.env.INFIGY_DEVICE_ID || '100000003b293bd8';
const INFIGY_ANON = process.env.INFIGY_SUPABASE_ANON
  || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpjbHh3emJ5bHhha3JhZmxyZGplIiwicm9sZSI6ImFub24iLCJpYXQiOjE2NjY2MzYxMzgsImV4cCI6MTk4MjIxMjEzOH0.o9rDmjPAJhRKgM9Ddaw69jej0LEDntR9bPhxmRaY7ZY';
const infigyEnabled = !!(INFIGY_EMAIL && INFIGY_PASSWORD);

const INFIGY_UA = 'Mozilla/5.0 (compatible; SmogyFVE/1.0)';

async function infigyLogin() {
  const r = await fetch(`https://${INFIGY_REF}.supabase.co/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: INFIGY_ANON, Authorization: `Bearer ${INFIGY_ANON}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: INFIGY_EMAIL, password: INFIGY_PASSWORD, gotrue_meta_security: {} }),
    signal: AbortSignal.timeout(15000)
  });
  const session = await r.json().catch(() => null);
  if (!r.ok || !session || !session.access_token) {
    throw new Error(`Infigy přihlášení selhalo (HTTP ${r.status}${session && session.error_description ? ': ' + session.error_description : ''}).`);
  }
  return session;
}

async function infigyPortalEnter(sbCookie) {
  const r = await fetch(`https://app.infigy.cz/portal/enter/${INFIGY_DEVICE_ID}?t=${Date.now()}`, {
    headers: { Cookie: sbCookie, 'User-Agent': INFIGY_UA }, redirect: 'manual', signal: AbortSignal.timeout(15000)
  });
  const cookies = (r.headers.getSetCookie && r.headers.getSetCookie()) || [];
  const portal = cookies.map(c => /^portal=([^;]+)/.exec(c)).find(Boolean);
  if (!portal) throw new Error(`Infigy: nepodařilo se otevřít portál zařízení (HTTP ${r.status}).`);
  return portal[1];
}

function infigyFetchSnapshot(cookieHeader) {
  const { io } = require('socket.io-client');
  return new Promise((resolve, reject) => {
    const socket = io('https://app.infigy.cz', {
      path: '/core/socket.io',
      extraHeaders: { Cookie: cookieHeader, 'User-Agent': INFIGY_UA },
      reconnection: false, timeout: 20000, forceNew: true
    });
    const done = (err, store) => {
      clearTimeout(timer);
      try { socket.disconnect(); } catch {}
      err ? reject(err) : resolve(store);
    };
    const timer = setTimeout(() => done(new Error('Infigy: snapshot nedorazil včas.')), 25000);
    socket.on('store:snapshot', (payload) => done(null, (payload && payload.store) || payload || {}));
    socket.on('connect_error', (e) => done(new Error('Infigy socket: ' + (e && e.message || e))));
    socket.on('error', (e) => done(new Error('Infigy socket chyba: ' + (e && e.message || e))));
  });
}

let infigyPollRunning = false;

async function pollInfigy() {
  if (!infigyEnabled || infigyPollRunning) return;
  infigyPollRunning = true;
  try {
    const session = await infigyLogin();
    const sbCookie = `sb-auth-token=${encodeURIComponent(JSON.stringify(session))}`;
    const portal = await infigyPortalEnter(sbCookie);
    const store = await infigyFetchSnapshot(`${sbCookie}; portal=${portal}`);
    const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
    const round1 = v => (typeof v === 'number' && isFinite(v) ? Math.round(v * 10) / 10 : null);
    state.infigy = {
      hwTemp: round1(store.HW_TEMP),
      hwSetTemp: num(store.HW_SET_TEMP),
      hwCapacity: num(store.HW_CAPACITY),
      hwOn: !!store.HW_ON,
      hwHeat: !!store.HW_HEAT,
      hwPower: round1(store.HW_ACTUAL_POWER), // aktuální odběr bojleru 2 (kW)
      // FVE data z Infigy (na porovnání se Solaxem) — vše v kW / %
      pvPower: round1(store.PV_ACTUAL_POWER),            // výroba FVE
      batteryPower: round1(store.PV_ACTUAL_POWER_BATTERY), // tok baterie (záporné = nabíjení)
      homePower: round1(store.HOME_ACTUAL_POWER),        // spotřeba domu
      soc: round1(store.PV_ACTUAL_SOC),                  // nabití baterie (%)
      // Přetok Infigy pro tento systém neposílá (nemá elektroměr sítě) — nedopočítáváme ho,
      // dopočet z „PV + baterie − dům" byl zavádějící, když dům občas lagne na 0.
      hwEnergyTotal: round1(store.HW_ENERGY_PRODUCED_TOTAL),
      status: typeof store.STATUS_INFO === 'string' ? store.STATUS_INFO : null,
      spotPrice: num(store.SP_ACTUAL_PRICE),
      // Předpokládaná výroba FVE dnes (kWh)
      forecastPv: round1(store.SP_FORECAST_PV),
      // Wallbox z pohledu Infigy
      wbOn: !!store.WB_ON,
      wbPower: round1(store.WB_ACTUAL_POWER),
      wbState: num(store.WB_STATE),
      wbStateSolax: num(store.WB_STATE_SOLAX),
      wbMaxCurrent: num(store.WB_MAX_CURRENT),
      error: null,
      fetchedAt: new Date().toISOString()
    };
    broadcast('infigy', { infigy: state.infigy });
  } catch (err) {
    // Razítko se schválně NEobnovuje: fetchedAt znamená „kdy naposledy dorazila data",
    // ne „kdy jsme se naposledy ptali". Jinak by chybující Infigy vypadala čerstvě
    // (a hlídač výpadků i pvPower by na to skočily).
    state.infigy = { ...state.infigy, error: err.message };
    broadcast('infigy', { infigy: state.infigy });
  } finally {
    infigyPollRunning = false;
  }
}

if (infigyEnabled) {
  // Infigy zůstává na 5 min — každý dotaz je login + portál + socket (trvá i 25 s)
  // a po přesunu diagramu na Solax z něj bereme jen bojler 2 (ten má mít 5 min)
  scheduleEvery(pollInfigy, 5 * 60 * 1000, 60000); // offset 60 s
}

// ---------- Historie teplot bojlerů (graf na stránce FVE) ----------
// Bojler 1 = nádrž tepelného čerpadla (Panasonic Aquarea), Bojler 2 = Infigy (HW_TEMP).
// Teplota bazénu se sem SCHVÁLNĚ neukládá: graf ji nikde nekreslí (je jen na kartě
// tepelného čerpadla), takže by to byla mrtvá data putující do zálohy i do telefonu.
function recordBoilerTemps() {
  const aq = (state.aircon && state.aircon.aquarea || [])[0];
  const b1 = aq && typeof aq.tankTemp === 'number' ? aq.tankTemp : null;
  const b2 = state.infigy && typeof state.infigy.hwTemp === 'number' ? state.infigy.hwTemp : null;
  if (b1 === null && b2 === null) return; // ještě nemáme co ukládat
  const cutoff = Date.now() - HISTORY_MAX_AGE_MS;
  state.boilerHistory = thinPoints(state.boilerHistory.filter(p => p.t >= cutoff), PICK_LAST);
  const point = { t: Date.now(), b1, b2 };
  state.boilerHistory.push(point);
  broadcast('boilerHistory', { point });
}

// Vzorkujeme po 5 min — stejně jako se obnovují teploty samotné (Panasonic + Infigy),
// častější zápis by jen kopíroval tu samou hodnotu. Nedělá žádné dotazy, čte jen stav.
scheduleEvery(recordBoilerTemps, 5 * 60 * 1000, 100000); // offset 100 s

// ---------- Kamna HUUM (UKU WiFi) ----------
// API je cloudové a HUUM ho pro cizí aplikace sám povoluje (stojí na něm i integrace
// v Home Assistantu). Odpověď /status je mělká a teploty v ní chodí jako ŘETĚZCE.
const HUUM_STAVY = {
  230: 'offline',
  231: 'topí',
  232: 'připravená',
  233: 'ovládá ji někdo jiný',
  400: 'nouzové zastavení'
};
// config: co má jednotka osazené
const HUUM_VYBAVA = { 1: 'parní vyvíječ', 2: 'světlo', 3: 'vyvíječ i světlo' };

function huumStavText(code) {
  return HUUM_STAVY[code] || (code === null || code === undefined ? null : `neznámý stav (${code})`);
}

// Číslo z hodnoty, která může přijít jako text ("23") i jako číslo. Prázdno → null,
// ať se z chybějící cílové teploty nestane NaN (API ji nevrací, dokud sauna netopí).
function huumNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function huumMap(d) {
  const cfg = d.saunaConfig || {};
  const code = huumNum(d.statusCode);
  return {
    statusCode: code,
    statusText: huumStavText(code),
    heating: code === 231,
    temperature: huumNum(d.temperature),
    targetTemperature: huumNum(d.targetTemperature),
    // POZOR na význam: `door: true` znamená ZAVŘENÉ. S otevřenými dveřmi nejde spustit.
    doorClosed: typeof d.door === 'boolean' ? d.door : null,
    humidity: huumNum(d.humidity),
    targetHumidity: huumNum(d.targetHumidity),
    light: huumNum(d.light),
    steamerError: huumNum(d.steamerError),
    config: huumNum(d.config),
    configText: HUUM_VYBAVA[huumNum(d.config)] || null,
    startDate: huumNum(d.startDate),
    endDate: huumNum(d.endDate),
    duration: huumNum(d.duration),
    saunaName: typeof d.saunaName === 'string' ? d.saunaName : null,
    limits: {
      minTemp: huumNum(cfg.minTemp),
      maxTemp: huumNum(cfg.maxTemp),
      minHeatingTime: huumNum(cfg.minHeatingTime),
      maxHeatingTime: huumNum(cfg.maxHeatingTime),
      minTimer: huumNum(cfg.minTimer),
      maxTimer: huumNum(cfg.maxTimer),
      childLock: cfg.childLock === undefined ? null : cfg.childLock
    }
  };
}

// Jedno volání na /status. Vrací i SYROVÉ tělo — z přeloženého tvaru se nepozná,
// jestli HUUM přejmenoval pole, nebo je jen nevrátil, a to je přesně ta otázka,
// která při ladění napojení vychází. Heslo jde v hlavičce, ta se nikam nezapisuje.
async function huumStatus() {
  const auth = Buffer.from(`${HUUM_USER}:${HUUM_PASS}`).toString('base64');
  const res = await fetch(`${HUUM_URL}/status`, {
    headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(10000)
  });
  return { stav: res.status, ok: res.ok, text: await res.text() };
}

// Kus těla do hlášky. Samotné „HTTP 500" neřekne nic, kdežto to samé s kouskem
// odpovědi (třeba hláškou o údržbě) rovnou poví, kde to vázne.
function huumChyba(stav, text) {
  if (stav === 401 || stav === 403) return 'HUUM: neplatné jméno nebo heslo.';
  const kus = String(text || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  return `HUUM API HTTP ${stav}` + (kus ? `: ${kus}` : '');
}

function huumTelo(text) {
  let data = null;
  try { data = JSON.parse(text); } catch { data = null; }
  // Pole projde `typeof 'object'`, ale žádný `statusCode` v něm není — bez téhle
  // podmínky by se z toho stala tichá karta s pomlčkami místo hlášky.
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('HUUM: nečekaná odpověď.');
  }
  return data;
}

async function fetchHuum() {
  const { stav, ok, text } = await huumStatus();
  // Syrové tělo si necháme pro výpis diagnostiky. Obal kolem `fetch` ho sice
  // zapisuje taky, ale ořezaný na 300 znaků — odpověď z HUUM je delší.
  state.huumSyrove = { kdy: new Date().toISOString(), stav, telo: String(text).slice(0, 2000) };
  if (!ok) throw new Error(huumChyba(stav, text));
  return huumMap(huumTelo(text));
}

// Světlo v sauně. HUUM umí jen PŘEPNOUT (GET /light), ne „zapni" a „vypni" —
// takže se nejdřív přečte skutečný stav a přepíná se, jen když je to potřeba.
// Bez toho by tlačítko ON u rozsvíceného světla zhaslo.
//
// Uložit a rozeslat se musí i stav ZE ČTENÍ: karta v appce může být o dvě minuty
// pozadu a po klepnutí na tlačítko má ukazovat pravdu, i když se nic nepřepínalo.
// Saunování podle kamen HUUM: začne zapnutím kamen NEBO světla a skončí, až je
// vypnuté obojí. Termostat mezitím kamna nechává i dvě hodiny odpočívat (sauna drží
// teplo setrvačností) — proto se konec nebere z odběru, ale z vypnutí kamen/světla.
//
// Sauna BĚŽÍ, když topí kamna, nebo když svítí světlo a je v ní aspoň 60 °C —
// kamna po dotopení odpočívají, ale v sauně se pořád sedí. Samotné světlo ve
// studené sauně (úklid) saunování není. Kdo už běží, drží se do 58 °C, ať se
// saunování kolem šedesátky nezačíná a nekončí dokola.
const SAUNA_BEZI_C = 60;
const SAUNA_BEZI_DRZI_C = 58;
function saunaAktivni(h, byla = !!(state.saunaRelace && state.saunaRelace.od && !state.saunaRelace.konec)) {
  if (!h) return false;
  if (h.heating === true) return true;
  return !!h.light && typeof h.temperature === 'number'
    && h.temperature >= (byla ? SAUNA_BEZI_DRZI_C : SAUNA_BEZI_C);
}
function saunaRelaceSleduj(pred, po, now = Date.now()) {
  const byla = saunaAktivni(pred);
  const je = saunaAktivni(po, byla);
  if (je && !byla) state.saunaRelace = { od: now, konec: 0, loznice: false, svetla: false, zahrada: false, zahradaZhasnuta: false };
  else if (!je && byla) state.saunaRelace = { ...(state.saunaRelace || { od: 0 }), konec: now };
}

function huumUloz(d) {
  saunaRelaceSleduj(state.huum, d);
  state.huum = { ...d, error: null, fetchedAt: new Date().toISOString() };
  if (typeof nahrevCil === 'function') nahrevCil(d && d.targetTemperature);
  if (typeof saunaPripravaTik === 'function') saunaPripravaTik(state.huum).catch(() => {});
  broadcast('huum', { huum: huumPayload() });
  return d;
}

// Světlo se změnilo a neudělala to naše appka (ta po povelu uloží nový stav hned,
// takže další čtení rozdíl nevidí). Zapisuje se, ať je z Logu poznat, kdy a za
// jaké situace ho rozsvěcí nebo zhasíná appka HUUM nebo sama jednotka — třeba
// s koncem saunování.
function huumSvetloZmenaMimo(pred, po, now = Date.now()) {
  if (!pred || !po || typeof pred.light !== 'number' || typeof po.light !== 'number') return;
  if (!!pred.light === !!po.light) return;
  const co = [po.heating ? 'sauna topí' : 'sauna netopí'];
  if (typeof po.temperature === 'number') co.push(`${Math.round(po.temperature)} °C`);
  const konec = typeof po.endDate === 'number' ? po.endDate * 1000 : 0;
  if (konec && konec <= now && now - konec <= 10 * 60000) {
    co.push('konec saunování ' + new Date(konec).toLocaleTimeString('cs-CZ',
      { timeZone: 'Europe/Prague', hour: '2-digit', minute: '2-digit' }));
  }
  addLog(`Sauna: světlo ${po.light ? 'se rozsvítilo' : 'zhaslo'} mimo appku (${co.join(', ')})`);
}

async function huumSvetlo(chci) {
  const pred = state.huum;
  const ted = huumUloz(await fetchHuum());
  huumSvetloZmenaMimo(pred, ted);
  if (ted.light === null) throw new Error('HUUM neřekl, jestli světlo svítí.');
  if (!!ted.light === chci) return ted;      // už je, jak má být — přepnout by ho vyplo

  const auth = Buffer.from(`${HUUM_USER}:${HUUM_PASS}`).toString('base64');
  const res = await fetch(`${HUUM_URL}/light`, {
    headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(10000)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(huumChyba(res.status, text));
  // Odpověď na přepnutí je mělká a podle jednotky se liší. Pravdu má až
  // další /status — tudy se pozná, jestli se to opravdu stalo.
  const po = huumUloz(await fetchHuum());
  if (po.light === null) throw new Error('HUUM neřekl, jestli světlo svítí.');
  if (!!po.light !== chci) {
    throw new Error(`Povel odešel, ale světlo je pořád ${po.light ? 'rozsvícené' : 'zhasnuté'}.`);
  }
  return po;
}

let huumPollRunning = false;
async function pollHuum() {
  if (!huumEnabled || huumPollRunning) return;
  huumPollRunning = true;
  try {
    const pred = state.huum;
    state.huum = { ...(await fetchHuum()), error: null, fetchedAt: new Date().toISOString() };
    saunaRelaceSleduj(pred, state.huum);
    huumSvetloZmenaMimo(pred, state.huum);
    if (typeof saunaPripravaTik === 'function') saunaPripravaTik(state.huum).catch(() => {});
    checkHuumNahrata(state.huum);
    if (typeof nahrevCil === 'function') nahrevCil(state.huum.targetTemperature);   // před vzorkem, ať bod nese nový cíl
    nahrevVzorek(state.huum.temperature);
    // Zapnutí z appky HUUM nebo z panelu na kamnech měřák nemusí vidět hned
    if (state.huum.heating) saunaZapnutoTopi(); else saunaZapnutoKontrola();
  } catch (err) {
    // Razítko se schválně NEobnovuje — stejně jako u Infigy znamená „kdy naposledy
    // dorazila data", ne „kdy jsme se ptali". Zmrzlá teplota nesmí vypadat čerstvě.
    state.huum = { ...state.huum, error: err.message };
    if (typeof nahrevBezSpojeni === 'function') nahrevBezSpojeni();
  } finally {
    huumPollRunning = false;
  }
  broadcast('huum', { huum: huumPayload() });
}

function huumPayload() {
  const odhad = typeof saunaOdhad === 'function' ? saunaOdhad() : null;
  return { ...state.huum, enabled: huumEnabled, odhad, vypnoutV: state.saunaVypnoutV || null };
}

// ---------- Časovač sauny: „Půjdu do sauny v“ ----------
// Nastavuje se čas PŘÍCHODU, ne zapnutí. Kamna se pustí o odhad náběhu dřív
// (model výš podle teploty v sauně a venku). Světlo, ložnici a zahradu pak
// obstará saunaPripravaTik podle teploty v sauně.
// Vypnout si kamna umí sama, mají vlastní limit doby topení.
// Teplota se bere z číselníku v appce a uloží se s časovačem — kdyby se brala
// až při spuštění, pozdější posun číselníku by změnil i naplánované topení.
const SAUNA_REZERVA_MIN = 120;      // když model nemá z čeho počítat
const SAUNA_NEDOSAZ_CIL = 85;       // nedosažitelný cíl se plánuje jako tenhle
let saunaTimers = [];
let saunaTimerSeq = 1;

// `obnova` = stav ze zálohy (po nasazení): kdy se jde a co už proběhlo
function saunaTimerPridej(time, teplota, now = Date.now(), obnova = null) {
  const { min, max } = huumMezeTeplot();
  const t = Math.round(Math.min(max, Math.max(min, teplota)));
  const o = obnova || {};
  const timer = { id: saunaTimerSeq++, time, teplota: t,
    jdu: Number.isFinite(o.jdu) ? o.jdu : timerNextRun(time, now),
    zapnuto: !!o.zapnuto, zapneV: null, kontrola: null };
  saunaTimerPlan(timer, now);
  timer.puvodneV = timer.zapneV;   // první plán — od něj se počítá kontrola a ukazuje posun
  saunaTimers.push(timer);
  saunaTimers.sort((a, b) => a.jdu - b.jdu);
  return timer;
}

// Kolik minut před příchodem pustit kamna — a z čeho se to spočítalo.
// Počítá se s teplotou VE CHVÍLI ZAPNUTÍ, ne s tou teď: časovač nastavený v poledne
// na večer by jinak počítal s teplým odpolednem. Venku se bere z předpovědi; studená
// sauna (bez topení sleduje okolí) se ochladí o stejný kus jako venek. Čas zapnutí
// závisí na odhadu a odhad na čase zapnutí — proto pár kol.
const SAUNA_STUDENA_C = 15;        // sauna do 15 °C nad venkem = netopená, sleduje okolí
function saunaTimerNabeh(cil, now = Date.now(), jdu = null) {
  const venkuTed = state.weather && typeof state.weather.tempC === 'number' ? state.weather.tempC : null;
  const h = state.huum || {};
  const vSaune = typeof h.temperature === 'number' && cerstve(h.fetchedAt) ? h.temperature : null;
  const spocitej = (venkuC, odC) => {
    let o = odhadNabehu(venkuC, odC, cil, now);
    if (o && !o.dosazitelne) o = odhadNabehu(venkuC, odC, SAUNA_NEDOSAZ_CIL, now);
    return o && typeof o.minut === 'number' ? o : null;
  };
  let venkuC = venkuTed;
  let odC = vSaune !== null ? vSaune : venkuTed;
  let o = spocitej(venkuC, odC);
  let zPredpovedi = false;
  if (Number.isFinite(jdu) && venkuTed !== null) {
    for (let kolo = 0; kolo < 3; kolo++) {
      const zapnuti = Math.max(now, jdu - (o ? o.minut : SAUNA_REZERVA_MIN) * 60000);
      const p = typeof predpovedTeplota === 'function' ? predpovedTeplota(zapnuti) : null;
      if (p === null || zapnuti - now < 30 * 60000) break;    // za chvíli = platí aktuální teplota
      zPredpovedi = true;
      venkuC = p;
      const studena = vSaune === null || vSaune - venkuTed < SAUNA_STUDENA_C;
      odC = vSaune === null ? p : (studena && p < venkuTed ? Math.max(p, vSaune + (p - venkuTed)) : vSaune);
      o = spocitej(venkuC, odC);
    }
  }
  const minut = o ? Math.ceil(o.minut) : SAUNA_REZERVA_MIN;
  const zaokr = v => (typeof v === 'number' ? Math.round(v * 10) / 10 : v);
  return { minut, odC: zaokr(odC), venkuC: zaokr(venkuC), zModelu: !!o, zPredpovedi };
}

// Přepočítá čas zapnutí. Vrací true, když se posunul o minutu a víc.
function saunaTimerPlan(t, now = Date.now()) {
  if (t.zapnuto) return false;
  const n = saunaTimerNabeh(t.teplota, now, t.jdu);
  const zapneV = Math.round((t.jdu - n.minut * 60000) / 60000) * 60000;
  const zmena = t.zapneV === null || Math.abs(zapneV - t.zapneV) >= 60000;
  t.zapneV = zapneV;
  t.nabeh = n;
  return zmena;
}

// Časovač „Půjdu do sauny v" myslí vždycky dnešek. Čas, který už dnes byl, by
// timerNextRun tiše posunul na zítřek — za uplynulý se bere, když vyjde na zítřek
// víc než 6 h dopředu (23:30 → 0:30 je pořád „dnes v noci").
const SAUNA_ZITRA_MS = 6 * 3600000;
// → null, když se stihne; jinak { minut, hotovoV, jdu, probehl, text }
function saunaTimerNestihne(time, teplota, now = Date.now()) {
  const jdu = timerNextRun(time, now);
  const probehl = pragueDateString(jdu) !== pragueDateString(now) && jdu - now > SAUNA_ZITRA_MS;
  const n = saunaTimerNabeh(teplota, now, probehl ? null : jdu);
  const hotovoV = Math.round((now + n.minut * 60000) / 60000) * 60000;
  if (!probehl && jdu - n.minut * 60000 > now) return null;
  const nabeh = n.minut >= 60 ? `${Math.floor(n.minut / 60)} h ${n.minut % 60} min` : `${n.minut} min`;
  const text = probehl
    ? `${time} už dnes bylo. Kdybys saunu zapnul teď, bude nahřátá asi v ${fmtPragueTime(hotovoV)}.`
    : `Sauna se do ${time} nestihne nahřát — potřebuje asi ${nabeh}. Kdybys ji zapnul teď, bude nahřátá asi v ${fmtPragueTime(hotovoV)}.`;
  return { minut: n.minut, hotovoV, jdu, probehl, text };
}

app.post('/api/sauna/timer', (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!huumEnabled) return res.status(503).json({ error: 'Kamna HUUM nejsou nastavená.' });
  const { time, teplota } = req.body || {};
  const cil = Number(teplota);
  if (!validTimerTime(time) || !Number.isFinite(cil)) {
    return res.status(400).json({ error: 'Chybí čas (HH:MM) nebo teplota.' });
  }
  if (saunaTimers.length >= 10) return res.status(400).json({ error: 'Maximálně 10 časovačů.' });
  // Nestihne se? Časovač platí pro dnešek: když by kamna měla jet už teď (nebo
  // čas dnes už byl), nezakládá se — appka ukáže okno s nabídkou zapnout hned
  const ns = saunaTimerNestihne(time, cil);
  if (ns) return res.status(409).json({ error: ns.text, nestihne: ns });
  const t = saunaTimerPridej(time, cil);
  const n = t.nabeh;
  addLog(`Sauna: časovač — půjdeš v ${t.time}, zapnu v ${fmtPragueTime(t.zapneV)} (odhad ${n.minut} min`
    + (n.zModelu ? ` z ${Math.round(n.odC)} °C, venku ${Math.round(n.venkuC)} °C${n.zPredpovedi ? ' podle předpovědi na dobu zapnutí' : ''})` : ', bez venkovní teploty)')
    + `, ${t.teplota} °C`);
  broadcast('saunaTimers', { timers: saunaTimers });
  res.json({ timers: saunaTimers });
});

app.delete('/api/sauna/timer/:id', (req, res) => {
  if (!requireAuth(req, res)) return;
  const id = Number(req.params.id);
  if (saunaTimers.some(t => t.id === id)) {
    saunaTimers = saunaTimers.filter(t => t.id !== id);
    broadcast('saunaTimers', { timers: saunaTimers });
  }
  res.json({ timers: saunaTimers });
});

// Kontrola 20 min před zapnutím: čerstvá teplota přímo z kamen (stav z pollu může být
// starý), přepočet a zápis do logu. Jen jednou a jen když je ještě co posouvat.
const SAUNA_KONTROLA_MIN = 20;
async function saunaTimerKontrola(t, now = Date.now()) {
  t.kontrola = { kdy: now };   // označit předem, ať ji další tik nespustí podruhé
  try { await pollHuum(); } catch { /* počítá se s tím, co je */ }
  const pred = t.zapneV;
  saunaTimerPlan(t, now);
  const h = state.huum || {};
  const vSaune = typeof h.temperature === 'number' ? Math.round(h.temperature * 10) / 10 : null;
  const posunMin = Math.round((t.zapneV - (t.puvodneV ?? pred)) / 60000);
  t.kontrola = { kdy: now, vSaune, venkuC: t.nabeh.venkuC, minut: t.nabeh.minut, posunMin };
  const kdy = t.zapneV <= now ? 'zapnu hned' : `zapnu v ${fmtPragueTime(t.zapneV)}`;
  addLog(`Sauna: kontrola ${SAUNA_KONTROLA_MIN} min před zapnutím (časovač ${t.time}) — `
    + (vSaune !== null ? `v sauně ${Math.round(vSaune)} °C, ` : 'teplota v sauně neznámá, ')
    + (typeof t.nabeh.venkuC === 'number' ? `venku ${Math.round(t.nabeh.venkuC)} °C, ` : '')
    + `náběh ${t.nabeh.minut} min → ${kdy}`
    + (posunMin ? ` (o ${Math.abs(posunMin)} min ${posunMin < 0 ? 'dřív' : 'později'} než původní plán)` : ' (beze změny)'));
}

// Tik každých 30 s. Zapnutí a příprava jsou dva samostatné kroky jednoho
// časovače; označí se PŘED provedením, ať je další tik nespustí podruhé.
let saunaTimerTikBezi = false;
async function saunaTimerTik(now = Date.now()) {
  if (!saunaTimers.length || !huumEnabled || saunaTimerTikBezi) return;
  saunaTimerTikBezi = true;
  try {
    let zmena = false;
    for (const t of saunaTimers.slice()) {
      if (!t.zapnuto) {
        if (saunaTimerPlan(t, now)) zmena = true;
        const hranice = Math.min(t.zapneV, t.puvodneV ?? t.zapneV) - SAUNA_KONTROLA_MIN * 60000;
        if (!t.kontrola && now >= hranice && now < t.zapneV) {
          await saunaTimerKontrola(t, now);
          zmena = true;
        }
        if (now >= t.zapneV) {
          t.zapnuto = true;
          zmena = true;
          if (awayActive(now)) {
            addLog(`Sauna: časovač ${t.time} — nejsme doma, nezapínám`);
          } else if (state.huum && state.huum.heating) {
            addLog(`Sauna: časovač ${t.time} — kamna už topí, nezapínám znovu`);
          } else {
            try {
              if (typeof nahrevCilZdrojNastav === 'function') nahrevCilZdrojNastav(t.teplota, 'casovac');
              await huumPovel('start', { targetTemperature: t.teplota });
              addLog(`Sauna: zapnuta na ${t.teplota} °C (časovač, příchod v ${t.time}, odhad ${t.nabeh.minut} min)`);
              nahrevStart('casovac');
              const po = await huumOverStav(true);
              if (!po || !po.heating) addLog(`Sauna: časovač ${t.time} — kamna se nerozjela`);
            } catch (err) {
              addLog(`Sauna: časovač ${t.time} selhal (${err.message.slice(0, 100)})`);
            }
          }
        }
      }
    }
    // Přípravu (ložnice, světla) dělá saunaPripravaTik podle teploty — časovač
    // tím, že zapnul kamna, skončil
    const zbyva = saunaTimers.filter(t => !t.zapnuto);
    if (zbyva.length !== saunaTimers.length) { saunaTimers = zbyva; zmena = true; }
    if (zmena) broadcast('saunaTimers', { timers: saunaTimers });
  } finally {
    saunaTimerTikBezi = false;
  }
  saunaTimerBudik(now);
}
setInterval(() => { saunaTimerTik().catch(() => {}); }, 30000);

// Tik jde po 30 s — zapnutí by tak mohlo ujet až o půl minuty. Budík se proto
// natáhne přesně na nejbližší zapnutí (nebo kontrolu), když je do 10 minut.
// Vzdálenější časy hlídá tik, který budík po každém přepočtu natáhne znovu.
let saunaBudik = null;
const SAUNA_BUDIK_MS = 10 * 60000;
function saunaTimerBudik(now = Date.now()) {
  if (saunaBudik) { clearTimeout(saunaBudik); saunaBudik = null; }
  let nejdriv = null;
  for (const t of saunaTimers) {
    if (t.zapnuto || typeof t.zapneV !== 'number') continue;
    const kontrolaV = t.kontrola ? null : Math.min(t.zapneV, t.puvodneV ?? t.zapneV) - SAUNA_KONTROLA_MIN * 60000;
    for (const kdy of [t.zapneV, kontrolaV]) {
      if (kdy !== null && kdy > now && (nejdriv === null || kdy < nejdriv)) nejdriv = kdy;
    }
  }
  if (nejdriv === null || nejdriv - now > SAUNA_BUDIK_MS) return null;
  saunaBudik = setTimeout(() => {
    saunaBudik = null;
    // Vlastní čas budíku, ne hodiny serveru — timeout umí přijít o pár ms dřív
    saunaTimerTik(Math.max(Date.now(), nejdriv)).catch(() => {});
  }, nejdriv - now);
  if (saunaBudik && typeof saunaBudik.unref === 'function') saunaBudik.unref();
  return nejdriv;
}

// Kolik stupňů pod cílem se považuje za „už tam skoro je". Pět proto, že
// poslední stupně lezou nejpomaleji a než dojdeš, je dotopeno.
const HUUM_NAHRATA_C = 5;
// null = po startu ještě nevíme. Kdyby se začínalo od `false`, restart serveru
// nad rozpálenou saunou by rovnou poslal zprávu o něčem, co appka neviděla.
let huumNahrataNahlaseno = null;

function checkHuumNahrata(d) {
  const t = d.temperature, cil = d.targetTemperature;
  if (typeof t !== 'number' || typeof cil !== 'number') return;
  // Offline jednotka drží poslední teplotu — z té by vznikla zpráva o ničem
  if (d.statusCode !== 231 && d.statusCode !== 232) return;
  const dosazeno = t >= cil - HUUM_NAHRATA_C;
  if (huumNahrataNahlaseno === null) {   // první vzorek po startu jen nastaví výchozí stav
    huumNahrataNahlaseno = dosazeno;
    return;
  }
  if (dosazeno && !huumNahrataNahlaseno) {
    huumNahrataNahlaseno = true;
    addLog(`Sauna: nahřátá na ${Math.round(t)} °C (cíl ${Math.round(cil)} °C)`);
    sendPushToAll('🧖 Sauna je nahřátá',
      `Je v ní ${Math.round(t)} °C, cíl ${Math.round(cil)} °C.`);
  } else if (t < cil - HUUM_NAHRATA_C - 2) {
    // Odjistí se až o dva stupně níž. Přesně na hraně by kolísání kolem cíle
    // posílalo zprávu každé dvě minuty.
    huumNahrataNahlaseno = false;
  }
}

// Zapnutí a vypnutí topení. Do téhle chvíle uměla appka do kamen leda rozsvítit;
// tohle je jediné místo, kde umí rozpálit něco na devadesát stupňů. Proto:
//  * teplota se ořízne na meze, které hlásí sama jednotka (ne na naše domněnky),
//  * s otevřenými dveřmi se to ani nezkouší — to je pojistka v jednotce a mlhavá
//    chyba z cloudu by o ní neřekla nic,
//  * povel se ověřuje dalším /status. „Přijato" není „topí".
//
// Co appka ohlídat NEUMÍ: co na kamnech leží. Dálkový start je věc jednotky
// s bezpečnostním čidlem dveří, ne appky z Renderu.
const HUUM_TEPLOTA_MIN = 40;
const HUUM_TEPLOTA_MAX = 110;      // strop pro případ, že jednotka své meze nehlásí
// Cloud si povel musí předat jednotce, takže hned po odeslání se stav ještě nezmění
const HUUM_OVERENI_MS = [800, 3000];

function huumMezeTeplot() {
  const l = (state.huum && state.huum.limits) || {};
  return {
    min: typeof l.minTemp === 'number' ? l.minTemp : HUUM_TEPLOTA_MIN,
    max: typeof l.maxTemp === 'number' ? l.maxTemp : HUUM_TEPLOTA_MAX
  };
}

async function huumPovel(cesta, telo) {
  const auth = Buffer.from(`${HUUM_USER}:${HUUM_PASS}`).toString('base64');
  const res = await fetch(`${HUUM_URL}/${cesta}`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(telo || {}),
    signal: AbortSignal.timeout(10000)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(huumChyba(res.status, text));
  return text;
}

// Vrací poslední přečtený stav, i když se nepovedlo — volající se pak rozhodne,
// jestli je to úspěch. Neúspěšné čtení není důkaz, že povel selhal.
async function huumOverStav(chciTopit) {
  let posledni = null;
  for (const cekej of HUUM_OVERENI_MS) {
    await delay(cekej);
    try {
      posledni = huumUloz(await fetchHuum());
      if (posledni.heating === chciTopit) return posledni;
    } catch { /* zkusí se ještě jednou */ }
  }
  return posledni;
}

app.post('/api/sauna/huum-start', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!huumEnabled) return res.status(503).json({ error: 'Kamna HUUM nejsou nastavená.' });
  const chtena = Number((req.body || {}).teplota);
  if (!Number.isFinite(chtena)) return res.status(400).json({ error: 'Chybí cílová teplota.' });
  const { min, max } = huumMezeTeplot();
  const teplota = Math.round(Math.min(max, Math.max(min, chtena)));
  // `doorClosed: false` znamená otevřené. HUUM by to odmítl sám, ale tohle to
  // řekne srozumitelně a bez čekání na cloud.
  if (state.huum && state.huum.doorClosed === false) {
    return res.status(409).json({
      error: 'Sauna má otevřené dveře — zavři je a zkus to znovu.', huum: huumPayload()
    });
  }
  const uzTopila = !!(state.huum && state.huum.heating);
  try {
    if (typeof nahrevCilZdrojNastav === 'function') nahrevCilZdrojNastav(teplota, 'appka');
    await huumPovel('start', { targetTemperature: teplota });
    addLog(uzTopila ? `Sauna: teplota změněna na ${teplota} °C` : `Sauna: zapnuta na ${teplota} °C`);
    const po = await huumOverStav(true);
    if (!po || !po.heating) {
      return res.status(502).json({
        error: 'Povel odešel, ale kamna se do pár vteřin nerozjela.', huum: huumPayload()
      });
    }
    nahrevStart('appka');
    res.json({ ok: true, huum: huumPayload(), teplota });
  } catch (err) {
    res.status(502).json({ error: err.message, huum: huumPayload() });
  }
});

app.post('/api/sauna/huum-stop', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!huumEnabled) return res.status(503).json({ error: 'Kamna HUUM nejsou nastavená.' });
  try {
    await huumPovel('stop', {});
    addLog('Sauna: vypnuta');
    const po = await huumOverStav(false);
    if (!po || po.heating) {
      return res.status(502).json({
        error: 'Povel odešel, ale kamna pořád topí.', huum: huumPayload()
      });
    }
    res.json({ ok: true, huum: huumPayload() });
  } catch (err) {
    res.status(502).json({ error: err.message, huum: huumPayload() });
  }
});

// ---------- Časovač vypnutí sauny: „vypnout za 5–30 min" ----------
// Jen když kamna topí. Kontrola každých 30 s; když je kamna mezitím vypnutá jinak
// (appka HUUM, panel, vlastní limit kamen), časovač se tiše zruší.
const SAUNA_VYPNOUT_MIN = [5, 10, 15, 20, 25, 30];
app.post('/api/sauna/vypnout-za', (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!huumEnabled) return res.status(503).json({ error: 'Kamna HUUM nejsou nastavená.' });
  const minut = Number((req.body || {}).minut);
  if (minut === 0) {
    if (state.saunaVypnoutV) addLog('Sauna: časovač vypnutí zrušen');
    state.saunaVypnoutV = null;
  } else {
    if (!SAUNA_VYPNOUT_MIN.includes(minut)) return res.status(400).json({ error: 'Vypnout jde za 5–30 min po 5 min.' });
    if (!(state.huum && state.huum.heating)) return res.status(409).json({ error: 'Kamna netopí.' });
    state.saunaVypnoutV = Date.now() + minut * 60000;
    addLog(`Sauna: vypnu v ${fmtPragueTime(state.saunaVypnoutV)} (za ${minut} min)`);
  }
  broadcast('huum', { huum: huumPayload() });
  res.json({ ok: true, huum: huumPayload() });
});

let saunaVypnoutBezi = false;
async function saunaVypnoutTik(now = Date.now()) {
  if (!state.saunaVypnoutV || saunaVypnoutBezi) return false;
  if (!(state.huum && state.huum.heating)) {
    // Vypnutá jinak — časovač nemá co dělat
    state.saunaVypnoutV = null;
    broadcast('huum', { huum: huumPayload() });
    return false;
  }
  if (now < state.saunaVypnoutV) return false;
  saunaVypnoutBezi = true;
  try {
    state.saunaVypnoutV = null;
    await huumPovel('stop', {});
    addLog('Sauna: vypnuta (časovač vypnutí)');
    await huumOverStav(false);
    return true;
  } catch (err) {
    addLog(`Sauna: časovač vypnutí selhal (${String(err.message).slice(0, 100)})`, 'error');
    return false;
  } finally {
    saunaVypnoutBezi = false;
    broadcast('huum', { huum: huumPayload() });
  }
}
setInterval(() => { saunaVypnoutTik().catch(() => {}); }, 30000);

// Světlo z appky. Stav se vrací až po ověření, takže tlačítko neřekne „hotovo",
// když se nic nestalo — u světla je to hned vidět, ale mlčet o tom je horší.
app.post('/api/sauna/huum-svetlo', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!huumEnabled) return res.status(503).json({ error: 'Kamna HUUM nejsou nastavená.' });
  const chci = !!(req.body || {}).on;
  // `config` říká, co je osazené. 1 = jen parní vyvíječ, tam nemá povel kam jít.
  // Neznámé vybavení nebrzdíme — to by tlačítko umlčelo i tam, kde světlo je.
  if (state.huum && state.huum.config === 1) {
    return res.status(400).json({ error: 'Jednotka nemá osazené světlo.' });
  }
  try {
    const po = await huumSvetlo(chci);
    addLog(`Sauna: světlo ${chci ? 'zapnuto' : 'vypnuto'}`);
    res.json({ ok: true, huum: huumPayload(), light: po.light });
  } catch (err) {
    res.status(502).json({ error: err.message, huum: huumPayload() });
  }
});

if (huumEnabled) {
  // Vlastní služba, se Shelly nemá nic společného. Offset 70 s je mezi ostatními volný.
  scheduleEvery(pollHuum, POLL_INTERVAL_MS, 70000);
}

// ---------- Teplota bazénu: platí jen při proudící vodě ----------
// Čidlo je v čerpadle, ne v bazénu. Když bazén ani solinátor neběží, voda v trubce
// stojí a její teplota rychle padá k okolí — karta pak ukazovala teplotu trubky, ne
// bazénu. Proto se drží poslední hodnota naměřená ZA CHODU a ta se ukazuje, dokud
// voda znovu nezačne proudit.
//
// Stejná past platí i obráceně: první minuty po rozběhu teče kolem čidla pořád ta
// vychladlá voda z trubky, takže se po startu chvíli ještě ukazuje zapamatovaná
// hodnota a teprve pak se přebírá živá.
const POOL_TEMP_GRACE_MS = 5 * 60 * 1000;    // než se trubka propláchne
// Starší číslo už není informace, ale dohad — hlavně po zimě, kdy by se jinak
// ukazovala loňská podzimní teplota, dokud se bazén poprvé nerozběhne.
const POOL_TEMP_MAX_AGE_MS = 48 * 3600000;

// HP_VODA_MIN/MAX jsou meze rozumné teploty vody ze sekce čerpadla pod tímhle blokem.
// Používají se až v těle routy, takže na pořadí deklarací nezáleží.
function vodaProudi(now = Date.now()) {
  return releBezi('pool', now) || releBezi('solinator', now);
}

function recordPoolTemp(tempC, now = Date.now()) {
  // V zimě je bazén vypuštěný a nic se neměří; `bezOd` se nuluje, ať se po přepnutí
  // na léto nepřeskočí proplach trubky
  if (isWinter() || !vodaProudi(now)) {
    state.poolTemp.bezOd = 0;
    return;
  }
  if (!state.poolTemp.bezOd) state.poolTemp.bezOd = now;
  if (now - state.poolTemp.bezOd < POOL_TEMP_GRACE_MS) return;
  if (typeof tempC !== 'number') return;
  state.poolTemp = { c: tempC, at: now, bezOd: state.poolTemp.bezOd };
}

// `zive` říká, jestli číslo právě teď měří proudící voda. `duvod` je pro appku:
// proč místo teploty stojí pomlčka.
function poolTempPayload(now = Date.now()) {
  if (isWinter()) return { c: null, at: null, zive: false, duvod: 'zima' };
  const { c, at, bezOd } = state.poolTemp;
  if (typeof c !== 'number' || !at || now - at > POOL_TEMP_MAX_AGE_MS) {
    return { c: null, at: null, zive: false, duvod: 'zatim' };
  }
  const zive = vodaProudi(now) && bezOd > 0 && now - bezOd >= POOL_TEMP_GRACE_MS;
  return { c, at, zive, duvod: null };
}

// Relé se přepne kdykoli, ale tenhle payload jde ven s dotazem na čerpadlo (2 min).
// Vadit to nemůže: zapamatované ČÍSLO se tím nemění, jen poznámka „voda nekoluje"
// doskočí o cyklus později.
app.post('/api/pool/temp/restore', (req, res) => {
  const c = Number(req.body && req.body.c);
  const at = Number(req.body && req.body.at);
  // Vyhrává novější měření. Zálohu píše server sám sobě po restartu, takže se sem
  // nesmí dostat nic, co by neprošlo i při měření naostro.
  if (Number.isFinite(c) && c >= HP_VODA_MIN && c <= HP_VODA_MAX
      && Number.isFinite(at) && at > 0 && at <= Date.now() && at > state.poolTemp.at) {
    state.poolTemp = { c, at, bezOd: 0 };
    broadcast('heatpump', { heatpump: heatpumpPayload() });
  }
  res.json({ c: state.poolTemp.c, at: state.poolTemp.at });
});

// ---------- Tepelné čerpadlo bazénu (Fairland přes Tuya cloud) ----------
// Tuya podepisuje každý dotaz HMAC-SHA256. Podpis je jediné místo, kde se dá tiše
// minout — Tuya na chybu odpoví kódem 1004 („sign invalid") a nic víc neřekne, takže
// se to musí trefit napoprvé a hlídat sadou.

// Ekvivalent HUUM: čte se, neovládá. Zapínání čerpadla z appky by dávalo smysl až
// s automatikou podle přebytku, a to je samostatné zadání.
const TUYA_TOKEN_REZERVA_MS = 5 * 60 * 1000;   // token obnovíme s předstihem, ne na hraně
let tuyaToken = { value: null, until: 0 };

function tuyaSign(str) {
  return crypto.createHmac('sha256', TUYA_ACCESS_SECRET).update(str, 'utf8').digest('hex').toUpperCase();
}

// stringToSign = METODA \n SHA256(tělo) \n hlavičky \n cesta. Hlavičky nepoužíváme,
// takže ten řádek zůstává prázdný — ale zůstat MUSÍ, jinak podpis nesedí.
function tuyaStringToSign(method, path, body = '') {
  const hash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
  return `${method}\n${hash}\n\n${path}`;
}

// Token se do podpisu vkládá jen u business volání; u /v1.0/token tam nepatří.
function tuyaHlavicky(method, path, { token = '', body = '' } = {}) {
  const t = String(Date.now());
  const nonce = crypto.randomUUID();
  const sign = tuyaSign(TUYA_ACCESS_ID + token + t + nonce + tuyaStringToSign(method, path, body));
  const h = { client_id: TUYA_ACCESS_ID, sign, t, nonce, sign_method: 'HMAC-SHA256' };
  if (token) h.access_token = token;
  return h;
}

async function tuyaFetch(path, { token = '' } = {}) {
  const res = await fetch(TUYA_API_URL + path, {
    headers: tuyaHlavicky('GET', path, { token }),
    signal: AbortSignal.timeout(15000)
  });
  const api = 'GET ' + TUYA_API_URL.replace(/^https?:\/\//, '') + path;
  if (!res.ok) {
    problem('tuya', { zdroj: 'Tuya (bazén)', zprava: `HTTP ${res.status}`, api, http: res.status, odpoved: await res.text().catch(() => '') });
    throw new Error(`Tuya HTTP ${res.status}`);
  }
  const data = await res.json();
  // Tuya vrací HTTP 200 i na chybu; pravda je v poli success
  if (!data.success) {
    problem('tuya', { zdroj: 'Tuya (bazén)', zprava: data.msg || 'neznámá chyba', api, http: res.status, kod: String(data.code),
      odpoved: { success: data.success, code: data.code, msg: data.msg } });
  } else if (!path.startsWith('/v1.0/token')) problemOk('tuya');   // přihlášení projde i s vypršelou službou
  // 28841002: vypršela (zkušební) služba IoT Core na iot.tuya.com — prodlužuje se tam, ne tady
  if (!data.success && String(data.code) === '28841002') {
    throw new Error('Tuya: vypršela služba IoT Core — prodluž ji na iot.tuya.com (Cloud → Cloud Services → IoT Core)');
  }
  if (!data.success) throw new Error(`Tuya: ${data.msg || 'neznámá chyba'} (${data.code})`);
  return data.result;
}

async function tuyaAccessToken() {
  if (tuyaToken.value && Date.now() < tuyaToken.until) return tuyaToken.value;
  const r = await tuyaFetch('/v1.0/token?grant_type=1');
  const platnost = (Number(r.expire_time) || 7200) * 1000;
  tuyaToken = { value: r.access_token, until: Date.now() + Math.max(0, platnost - TUYA_TOKEN_REZERVA_MS) };
  return tuyaToken.value;
}

// Kódy datových bodů se u Fairlandu liší model od modelu a Tuya je nedokumentuje
// jednotně. Bereme první kód, který zařízení opravdu hlásí — co se nenajde, zůstane
// null, NE nula: v grafu má být díra, ne ledová voda.
const HP_KODY = {
  // tempC = voda na VSTUPU, tedy skutečná teplota bazénu (Fairland ji ukazuje se šipkou
  // dovnitř). Výstup je zvlášť: během topení je o pár stupňů vyšší a jako „teplota
  // bazénu" by lhal.
  // `WInTemp` je vlastní číslovaný bod (dp 102) — ten je ten správný a sedí s Fairland
  // appkou. `temp_current` ze standardní sady hlásí u tohohle kusu −22 a je na nic,
  // proto je až za ním: kdyby WInTemp jednou zmizel, ať se nesáhne po nesmyslu.
  tempC:    ['WInTemp', 'WaterInTemp', 'temp_current', 'temp_current_f', 'water_temp',
             'temp_in', 'inlet_temp', 'inlet_water_temp', 'in_water_temp', 'cur_temp'],
  // Fairland má žádanou teplotu často zvlášť pro topení a pro chlazení — topná první
  targetC:  ['temp_set_heat', 'heat_temp_set', 'temp_set', 'temp_set_f', 'set_temp', 'target_temp'],
  outC:     ['WOutTemp', 'WaterOutTemp', 'temp_out', 'outlet_temp', 'water_out_temp',
             'outlet_water_temp', 'out_water_temp'],
  // Výkon kompresoru v procentech (Fairland appka to ukazuje jako „61 %" u ikonky M).
  // `SpeedPercentage` je dp 104, taky mimo standardní sadu.
  vykonPct: ['SpeedPercentage', 'compressor_percentage', 'compressor_capacity', 'power_percent',
             'capacity_set', 'run_percent', 'speed_percent', 'frequency_percent'],
  powerW:   ['cur_power', 'power', 'active_power'],
  on:       ['switch', 'switch_1', 'Power', 'power_switch'],
  mode:     ['mode', 'work_mode', 'run_mode'],
  fault:    ['fault', 'error', 'alarm']
};

// Bazén nemá −22 °C ani 200 °C. Hodnota mimo tohle rozmezí znamená, že jsme sáhli na
// špatný datový bod — a to se má projevit jako „nevíme", ne jako sebevědomé číslo.
// Přesně tohle appka poprvé neuměla a ukazovala −22 °C, když čerpadlo hlásilo 29.
const HP_VODA_MIN = -5;
const HP_VODA_MAX = 60;
function hpVoda(v) {
  const t = hpTeplota(v);
  return t !== null && t >= HP_VODA_MIN && t <= HP_VODA_MAX ? t : null;
}

// Režim chodí jako text z pevného číselníku; české popisky jen pro ty obvyklé.
const HP_REZIMY = { heat: 'topí', hot: 'topí', cool: 'chladí', cold: 'chladí', auto: 'auto', smart: 'auto' };

function hpRezimText(v) {
  if (v === null || v === undefined || v === '') return null;
  return HP_REZIMY[String(v).toLowerCase()] || String(v);
}

// Teploty chodí často jako desetiny stupně (245 = 24,5 °C). Poznáme to podle scale
// z definice, tu ale ve status odpovědi nemáme — proto heuristika: nad 100 °C bazén
// nebude, takže to jsou desetiny.
function hpTeplota(v) {
  // POZOR: Number(null) je nula a Number.isFinite(0) je true — bez téhle první řádky
  // by z nehlášené teploty vyšlo 0 °C a graf by kreslil ledovou vodu místo díry.
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.abs(n) > 100 ? n / 10 : n;
}

// `shadow` = odpověď z /v2.0/cloud/thing/{id}/shadow/properties. Standardní status vrací
// jen čtyři pojmenované body, kdežto tenhle i vlastní číslované — a mezi nimi je teplota
// vody (WInTemp) a výkon kompresoru (SpeedPercentage). Slučuje se do jednoho seznamu,
// shadow má přednost: je bohatší a čerstvější.
function heatpumpMap(dev, shadow) {
  const status = Array.isArray(dev && dev.status) ? dev.status : [];
  const props = Array.isArray(shadow && shadow.properties) ? shadow.properties : [];
  const vse = status.concat(props.map(p => ({ code: p.code, value: p.value })));
  const mapa = new Map(vse.map(d => [d.code, d.value]));
  const prvni = klice => {
    for (const k of klice) if (mapa.has(k)) return mapa.get(k);
    return null;
  };
  const cislo = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  return {
    online: dev && dev.online === true,
    name: (dev && dev.name) || null,
    tempC: hpVoda(prvni(HP_KODY.tempC)),
    targetC: hpVoda(prvni(HP_KODY.targetC)),
    outC: hpVoda(prvni(HP_KODY.outC)),
    vykonPct: cislo(prvni(HP_KODY.vykonPct)),
    powerW: cislo(prvni(HP_KODY.powerW)),
    on: (() => { const v = prvni(HP_KODY.on); return typeof v === 'boolean' ? v : null; })(),
    mode: hpRezimText(prvni(HP_KODY.mode)),
    fault: cislo(prvni(HP_KODY.fault)),
    // Co čerpadlo doopravdy hlásí. Když se teplota nenajde, appka to vypíše přímo na
    // kartě — jinak se kódy musí lovit přes /api/heatpump/raw nebo v logu.
    dp: vse.map(d => ({ code: d.code, value: d.value }))
  };
}

// Dva dotazy za cyklus. /v1.0/devices/{id} je jediný zdroj příznaku `online`;
// shadow properties zase jediný zdroj teploty vody a výkonu kompresoru. Když selže
// shadow, karta pořád ví, jestli čerpadlo žije, a ukáže aspoň cíl — proto se jeho
// chyba polyká a nešíří se dál.
async function fetchHeatpump() {
  const token = await tuyaAccessToken();
  const id = encodeURIComponent(TUYA_HEATPUMP_ID);
  const dev = await tuyaFetch(`/v1.0/devices/${id}`, { token });
  let shadow = null;
  try {
    shadow = await tuyaFetch(`/v2.0/cloud/thing/${id}/shadow/properties`, { token });
  } catch { /* teplota vody chybí, zbytek karty funguje dál */ }
  return heatpumpMap(dev, shadow);
}

// Běžný status endpoint vrací u tohohle čerpadla jen čtyři pojmenované body, kdežto
// Fairland appka jich ukazuje víc — teplotu vody mezi nimi. Tuya má totiž vedle
// standardní (pojmenované) sady i vlastní ČÍSLOVANÉ datové body, které se přes
// /v1.0/devices/{id}/status vůbec neobjeví. Tyhle tři zdroje je mají odhalit.
//
// Je to JEN DIAGNOSTIKA a do logu se nezapisuje: svoje si odvedla (našla WInTemp
// a SpeedPercentage) a čtyři obří řádky navíc už log jen zavalovaly. Zůstává
// dostupná na vyžádání přes /api/heatpump/raw. Každý dotaz se zkouší zvlášť a jeho
// chyba se jen zaznamená — nesmí shodit čtení stavu, na kterém stojí cíl i stav.
const HP_DIAG_ZDROJE = [
  ['specifikace', id => `/v1.0/devices/${id}/specifications`],
  ['iot-03 status', id => `/v1.0/iot-03/devices/${id}/status`],
  ['shadow properties', id => `/v2.0/cloud/thing/${id}/shadow/properties`]
];

async function fetchHeatpumpDiag() {
  const token = await tuyaAccessToken();
  const id = encodeURIComponent(TUYA_HEATPUMP_ID);
  const out = {};
  for (const [jmeno, cesta] of HP_DIAG_ZDROJE) {
    try {
      out[jmeno] = await tuyaFetch(cesta(id), { token });
    } catch (err) {
      out[jmeno] = { chyba: err.message };
    }
  }
  return out;
}

let hpPollRunning = false;
async function pollHeatpump() {
  if (!tuyaEnabled || hpPollRunning) return;
  hpPollRunning = true;
  try {
    const hp = await fetchHeatpump();
    state.heatpump = { ...hp, error: null, fetchedAt: new Date().toISOString() };
    // Zapamatovat se smí jen to, co měřila proudící voda — jinak by se uložila trubka
    if (hp.online === true) recordPoolTemp(hp.tempC);
  } catch (err) {
    // Razítko se schválně NEobnovuje — znamená „kdy dorazila data", ne „kdy jsme se
    // ptali". Čerpadlo visí na SMG_zahrada se slabým signálem, takže výpadky budou
    // a zmrzlá teplota nesmí vypadat čerstvě.
    tuyaToken = { value: null, until: 0 };   // po chybě si radši řekneme o nový token
    state.heatpump = { ...state.heatpump, error: err.message };
  } finally {
    hpPollRunning = false;
  }
  broadcast('heatpump', { heatpump: heatpumpPayload() });
}

function heatpumpPayload() {
  return { ...state.heatpump, enabled: tuyaEnabled, poolTemp: poolTempPayload() };
}

// Syrová odpověď z Tuyi. Kódy datových bodů Fairland nedokumentuje a liší se model
// od modelu — bez tohohle se mapování v HP_KODY nedá dotáhnout podle skutečnosti.
app.get('/api/heatpump/raw', async (req, res) => {
  if (!tuyaEnabled) return res.json({ enabled: false });
  try {
    const token = await tuyaAccessToken();
    const device = await tuyaFetch(`/v1.0/devices/${encodeURIComponent(TUYA_HEATPUMP_ID)}`, { token });
    res.json({ enabled: true, device, diag: await fetchHeatpumpDiag() });
  } catch (err) {
    res.status(502).json({ enabled: true, error: err.message });
  }
});

if (tuyaEnabled) {
  // Vlastní služba, se Shelly ani HUUM (offset 70 s) nemá nic společného
  scheduleEvery(pollHeatpump, POLL_INTERVAL_MS, 95000);
}

// ---------- Kalendář z iCloudu (CalDAV) ----------
// Sedm dní dopředu, jen ke čtení. Apple žádné veřejné API nemá, takže se jede přes
// CalDAV: Basic auth s Apple ID a HESLEM PRO APLIKACI (běžné heslo neprojde).
//
// Tři pasti, kvůli kterým to napoprvé nechodí:
//  1) hlavička Depth je povinná a iCloud bez ní odpoví chybou,
//  2) jmenné prefixy v odpovědi nejsou zaručené (`d:`, `D:`, `A:`, někdy žádný),
//     takže se z XML tahá nezávisle na nich,
//  3) `calendar-home-set` vrací ABSOLUTNÍ adresu na správný shard (pNN-caldav) —
//     jde se po ní, ne po přesměrování z caldav.icloud.com.
//
// Data se schválně nikam nezálohují: pravda je v iCloudu a po restartu se stáhnou
// znovu. Je to jediná řada v celé appce, která zálohu nepotřebuje.
// trim: při kopírování do Renderu se snadno přilepí mezera nebo nový řádek → 401
const ICLOUD_ID = (process.env.ICLOUD_APPLE_ID || '').trim();
const ICLOUD_PASS = (process.env.ICLOUD_APP_PASSWORD || '').trim();
const ICLOUD_URL = (process.env.ICLOUD_CALDAV_URL || 'https://caldav.icloud.com').replace(/\/+$/, '');
// Nepovinné omezení na konkrétní kalendáře (názvy oddělené čárkou). Prázdné = všechny.
const ICLOUD_ONLY = (process.env.ICLOUD_CALENDARS || '').split(',').map(s => s.trim()).filter(Boolean);
const calendarEnabled = !!(ICLOUD_ID && ICLOUD_PASS);
// Odebíraný rozpis z DutyLogu (DUTY_ICS_URL) je odpojený — létání chodí z iOS
// kalendáře „Flying" (viz KAL_SLOUCIT). Proměnnou na Renderu kód už nečte.
// Pořadí sloupců v denním přehledu. Co v seznamu není, se přidá za ně podle abecedy.
const KAL_PORADI = (process.env.ICLOUD_PORADI || 'Family,Lukáš,Zuzka,Miki,Elenka')
  .split(',').map(x => x.trim()).filter(Boolean);
const KAL_DNU = 14;          // listuje se dva týdny dopředu (a stejně tolik ukáže Přehled)
const KAL_POLL_MS = 5 * 60 * 1000;
// Kalendáře, které se slijí do jiného sloupce. Událost si nese, odkud je (`puvod`),
// a appka ji kreslí barvou svého kalendáře — jako kolečka v Kalendáři na telefonu.
// „Flying" a „LPC/OPC" (přezkoušení) jsou Lukášovy, „Zuzka Škola"
// jde k Zuzce. Formát: „Zdroj>Cíl", víc párů oddělených čárkou.
// Názvy se porovnávají volně (velikost písmen, diakritika, mezery, lomítka) —
// „LPC/OPC", „Lpc / opc" i „lpc-opc" je pro to totéž.
const kalKlic = nazev => String(nazev || '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
const KAL_SLOUCIT = new Map((process.env.ICLOUD_SLOUCIT || 'Flying>Lukáš,LPC/OPC>Lukáš,Zuzka Škola>Zuzka').split(',')
  .map(x => x.split('>').map(y => y.trim())).filter(x => x.length === 2 && x[0] && x[1])
  .map(([z, c]) => [kalKlic(z), c]));

// ---- XML bez parseru ----
// Odpovědi CalDAVu jsou předvídatelné, ale prefix jmenného prostoru ne. Proto se
// hledá jen podle lokálního jména značky.
//
// POZOR na SAMOUZAVÍRACÍ prvky. iCloud u každé kolekce vrací dva bloky `propstat`:
// jeden s 200 a skutečnými hodnotami, druhý se 404 a prázdnými prvky jako
// `<displayname xmlns="DAV:"/>`. Kdyby se prázdný prvek bral jako otevírací značka,
// posbíral by se obsah až k nejbližší SKUTEČNÉ zavírací značce — klidně o několik
// kolekcí dál. Nespadne to, jen se tiše vrátí cizí data; přesně tak se do hlášky
// o chybějících kalendářích dostal kus XML mezi jejich názvy.
//
// Proto část s atributy nesmí skončit lomítkem a za ní nesmí následovat `/>`.
function xmlTagy(xml, jmeno) {
  const re = new RegExp(
    `<(?:[A-Za-z0-9_.-]+:)?${jmeno}(?:\\s[^>]*[^/>])?\\s*>([\\s\\S]*?)</(?:[A-Za-z0-9_.-]+:)?${jmeno}>`,
    'gi');
  return [...String(xml || '').matchAll(re)].map(m => m[1]);
}
function xmlTag(xml, jmeno) {
  const v = xmlTagy(xml, jmeno);
  return v.length ? v[0] : null;
}
function xmlText(xml) {
  return String(xml || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .trim();
}
// `<C:comp name="VEVENT"/>` — tady nejde o obsah značky, ale o atribut
function maVevent(xml) {
  return /<[^>]*\bcomp\b[^>]*name\s*=\s*["']VEVENT["']/i.test(String(xml || ''));
}

// Je ta kolekce kalendář s událostmi?
//
// ROZHODUJE `resourcetype`, ne seznam komponent. Seznam komponent totiž server
// vracet NEMUSÍ — a když se na něm trvalo, filtr zahodil úplně všechno a appka
// hlásila „nenašel jsem žádný kalendář", přestože přihlášení i výpis prošly.
// Komponenty se proto berou jen jako upřesnění: když je server řekne, musí mezi
// nimi být VEVENT; když mlčí, bereme kalendář jako kalendář.
//
// Přesná značka je schválně: `\bcalendar\b` by chytlo i `calendar-proxy-read`
// a podobné kolekce, které události nemají.
function jeKalendarUdalosti(resp) {
  const rt = xmlTag(resp, 'resourcetype') || '';
  // iCloud nepoužívá prefixy, ale xmlns atributy: `<calendar xmlns="urn:…:caldav"/>`.
  // Atributy se tedy musí povolit — ale jméno značky zůstává přesné, jinak by se
  // chytil i `<calendar-color/>` nebo `<calendar-proxy-read/>`.
  if (!/<(?:[A-Za-z0-9_.-]+:)?calendar(?:\s[^>]*)?\/?>/i.test(rt)) return false;
  const komp = xmlTag(resp, 'supported-calendar-component-set');
  return komp === null || maVevent(komp);
}
// Odpověď vrací cesty; server je potřeba doplnit z adresy, na kterou se ptalo
function absUrl(base, href) {
  const h = xmlText(href);
  if (!h) return null;
  if (/^https?:\/\//i.test(h)) return h;
  const m = String(base).match(/^(https?:\/\/[^/]+)/i);
  return m ? m[1] + (h.startsWith('/') ? h : '/' + h) : null;
}

async function caldav(url, { method, depth = 0, body = null, typ = 'application/xml; charset=utf-8', hlavicky = {} }) {
  const auth = Buffer.from(`${ICLOUD_ID}:${ICLOUD_PASS}`).toString('base64');
  const r = await fetch(url, {
    method,
    headers: {
      Authorization: 'Basic ' + auth,
      'Content-Type': typ,
      Depth: String(depth),
      'User-Agent': 'solax-pretok',
      ...hlavicky
    },
    body,
    signal: AbortSignal.timeout(20000)
  });
  const text = await r.text();
  if (!r.ok) {
    // Zápis, který neprošel, patří do logu problémů (bez adresy — nese číslo účtu)
    if (['PUT', 'DELETE'].includes(method) && r.status !== 404 && typeof problem === 'function') {
      problem('caldav-zapis', { zdroj: 'Kalendář (iCloud)', zprava: `Zápis do kalendáře: HTTP ${r.status}`,
        api: `${method} caldav.icloud.com/…/udalost.ics`, http: r.status, odpoved: text.replace(/\d{6,}/g, '***') });
    }
    // 401 znamená skoro vždycky obyčejné heslo místo hesla pro aplikaci
    throw new Error(r.status === 401
      ? 'iCloud odmítl přihlášení (je to heslo pro aplikaci?)'
      : `CalDAV HTTP ${r.status}`);
  }
  return text;
}

const PROP = (vnitrek) =>
  `<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><prop>${vnitrek}</prop></propfind>`;

// Objevovací řetěz. Výsledek se drží v paměti — adresy se nemění, takže běžný cyklus
// je pak jediný REPORT na kalendář.
let kalKalendare = null;
async function kalObjev() {
  if (kalKalendare) return kalKalendare;
  const koren = await caldav(ICLOUD_URL + '/', { method: 'PROPFIND', depth: 0, body: PROP('<current-user-principal/>') });
  const principal = absUrl(ICLOUD_URL, xmlTag(xmlTag(koren, 'current-user-principal'), 'href'));
  if (!principal) throw new Error('iCloud nevrátil principal (účet bez kalendáře?)');

  const dom = await caldav(principal, { method: 'PROPFIND', depth: 0, body: PROP('<c:calendar-home-set/>') });
  const home = absUrl(principal, xmlTag(xmlTag(dom, 'calendar-home-set'), 'href'));
  if (!home) throw new Error('iCloud nevrátil domovskou složku kalendářů');

  const seznam = await caldav(home, {
    method: 'PROPFIND', depth: 1,
    body: PROP('<displayname/><resourcetype/><c:supported-calendar-component-set/><calendar-color xmlns="http://apple.com/ns/ical/"/>')
  });
  const out = [];
  for (const resp of xmlTagy(seznam, 'response')) {
    if (!jeKalendarUdalosti(resp)) continue;          // schránka, připomínky ani adresář nechceme
    const url = absUrl(home, xmlTag(resp, 'href'));
    const nazev = xmlText(xmlTag(resp, 'displayname')) || 'Kalendář';
    if (!url) continue;
    if (ICLOUD_ONLY.length && !ICLOUD_ONLY.some(j => j.toLowerCase() === nazev.toLowerCase())) continue;
    out.push({ url, nazev, barva: xmlText(xmlTag(resp, 'calendar-color')) || null });
  }
  if (!out.length) {
    // Ať je z karty poznat, jestli iCloud nevrátil nic, nebo jestli to zahodil filtr
    const kolik = xmlTagy(seznam, 'response').length;
    const jmena = xmlTagy(seznam, 'displayname').map(xmlText).filter(Boolean).slice(0, 8);
    throw new Error(`Nenašel jsem žádný kalendář s událostmi (odpovědí: ${kolik}`
      + (jmena.length ? `, názvy: ${jmena.join(', ')}` : '') + ')');
  }
  kalKalendare = out;
  return out;
}

function kalCasUTC(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

// Dotaz na okno. `expand` prosí server, ať opakované události rozvine sám.
//
// POZOR: CalDAV server ho podporovat NEMUSÍ a nemusí ho ani mlčky přejít — může celý
// dotaz odmítnout. Proto se při chybě zkusí ještě jednou bez něj: to je dotaz, který
// umí každý server, a opakování si pak rozvine kalRozvin sám. Bez téhle pojistky by
// jedna nepodporovaná značka shodila celý kalendář a na kartě by svítila jen chyba.
function kalDotazTelo(s, e, sExpandem) {
  return `<?xml version="1.0" encoding="utf-8"?>`
    + `<c:calendar-query xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><prop>`
    + (sExpandem
      ? `<c:calendar-data><c:expand start="${s}" end="${e}"/></c:calendar-data>`
      : `<c:calendar-data/>`)
    + `</prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">`
    + `<c:time-range start="${s}" end="${e}"/>`
    + `</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
}

let kalBezExpandu = false;    // jakmile se ukáže, že to server neumí, už se o to neprosí

async function kalStahni(kal, od, doKdy) {
  const s = kalCasUTC(od), e = kalCasUTC(doKdy);
  let xml;
  if (!kalBezExpandu) {
    try {
      xml = await caldav(kal.url, { method: 'REPORT', depth: 1, body: kalDotazTelo(s, e, true) });
    } catch {
      kalBezExpandu = true;
    }
  }
  if (xml === undefined) {
    xml = await caldav(kal.url, { method: 'REPORT', depth: 1, body: kalDotazTelo(s, e, false) });
  }
  return xmlTagy(xml, 'calendar-data').map(xmlText);
}

// ---- Čtení ICS ----
// PRVNÍ krok musí být rozbalení řádků: ICS láme dlouhé hodnoty a pokračování začíná
// mezerou nebo tabulátorem. Bez toho se dlouhé názvy událostí rozsypou.
function icsRozbal(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '');
}

function icsOdescapuj(v) {
  return String(v || '').replace(/\\n/gi, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}

// Jeden řádek „NÁZEV;PARAM=hodnota:obsah" → { jmeno, param, hodnota }
function icsRadek(radek) {
  const i = radek.indexOf(':');
  if (i < 0) return null;
  const hlava = radek.slice(0, i);
  const hodnota = radek.slice(i + 1);
  const casti = hlava.split(';');
  const param = {};
  for (const p of casti.slice(1)) {
    const j = p.indexOf('=');
    if (j > 0) param[p.slice(0, j).toUpperCase()] = p.slice(j + 1).replace(/^"|"$/g, '');
  }
  return { jmeno: casti[0].toUpperCase(), param, hodnota };
}

// Rozebere VEVENT bloky. Opakovaná pole (EXDATE) se sbírají do seznamu.
function icsUdalosti(text) {
  const radky = icsRozbal(text).split('\n');
  const out = [];
  let ev = null, alarm = false;
  for (const r of radky) {
    // Upozornění má v sobě vlastní UID a DESCRIPTION — nesmí přepsat ty od události
    if (r === 'BEGIN:VALARM') { alarm = true; continue; }
    if (r === 'END:VALARM') { alarm = false; continue; }
    if (alarm) continue;
    if (r === 'BEGIN:VEVENT') { ev = { exdate: [] }; continue; }
    if (r === 'END:VEVENT') { if (ev) out.push(ev); ev = null; continue; }
    if (!ev) continue;
    const p = icsRadek(r);
    if (!p) continue;
    if (p.jmeno === 'EXDATE') ev.exdate.push(p);
    else ev[p.jmeno] = p;
  }
  return out;
}

// Wall-clock v pojmenované zóně → timestamp. Dvouprůchodově kvůli přechodu na letní
// čas: posun zóny se v ten okamžik sám mění, takže první odhad se musí opravit.
function zonaPosunMs(ms, tz) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const c = {};
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') c[p.type] = Number(p.value);
  return Date.UTC(c.year, c.month - 1, c.day, c.hour % 24, c.minute, c.second) - ms;
}
function zonaNaMs(y, mo, d, h, mi, tz) {
  const odhad = Date.UTC(y, mo - 1, d, h, mi);
  const prvni = odhad - zonaPosunMs(odhad, tz);
  return odhad - zonaPosunMs(prvni, tz);
}

// DTSTART chodí ve třech tvarech: celodenní (VALUE=DATE), UTC (končí Z) a místní
// čas v zóně (TZID). Bez TZID a bez Z je to „plovoucí" čas — bereme ho jako pražský.
function icsCas(pole) {
  if (!pole || !pole.hodnota) return null;
  const v = String(pole.hodnota).trim();
  const den = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (den || (pole.param && pole.param.VALUE === 'DATE')) {
    const m = den || v.match(/^(\d{4})(\d{2})(\d{2})/);
    if (!m) return null;
    return { ms: zonaNaMs(+m[1], +m[2], +m[3], 0, 0, 'Europe/Prague'), celodenni: true };
  }
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!m) return null;
  if (m[7]) return { ms: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]), celodenni: false };
  const tz = (pole.param && pole.param.TZID) || 'Europe/Prague';
  let ms;
  try { ms = zonaNaMs(+m[1], +m[2], +m[3], +m[4], +m[5], tz); }
  catch { ms = zonaNaMs(+m[1], +m[2], +m[3], +m[4], +m[5], 'Europe/Prague'); }
  return { ms, celodenni: false };
}

const RRULE_DNY = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function rruleRozbor(hodnota) {
  const out = {};
  for (const kus of String(hodnota || '').split(';')) {
    const i = kus.indexOf('=');
    if (i > 0) out[kus.slice(0, i).toUpperCase()] = kus.slice(i + 1);
  }
  return out;
}

// Rozvine opakování do okna. Protože je okno jen týden, nerozvíjí se od DTSTART
// donekonečna — hledají se výskyty uvnitř okna a strop kroků je pojistka proti
// nesmyslnému pravidlu.
function kalRozvin(zacatek, trvani, rrule, od, doKdy) {
  const r = rruleRozbor(rrule);
  const freq = String(r.FREQ || '').toUpperCase();
  if (!freq) return [zacatek];
  const krok = Math.max(1, Number(r.INTERVAL) || 1);
  const count = Number(r.COUNT) || 0;
  const until = r.UNTIL ? (icsCas({ hodnota: r.UNTIL, param: {} }) || {}).ms : null;
  const dny = String(r.BYDAY || '').split(',').map(d => RRULE_DNY[d.slice(-2).toUpperCase()])
    .filter(d => d !== undefined);

  const out = [];
  let t = zacatek, n = 0;
  const posun = ms => {
    const d = new Date(ms);
    if (freq === 'DAILY') d.setUTCDate(d.getUTCDate() + krok);
    else if (freq === 'WEEKLY') d.setUTCDate(d.getUTCDate() + 7 * krok);
    else if (freq === 'MONTHLY') d.setUTCMonth(d.getUTCMonth() + krok);
    else if (freq === 'YEARLY') d.setUTCFullYear(d.getUTCFullYear() + krok);
    else return null;
    return d.getTime();
  };
  for (let i = 0; i < 2000; i++) {
    if (until !== null && t > until) break;
    if (count && n >= count) break;
    if (t + trvani > od && t < doKdy) {
      // BYDAY u týdenního pravidla: v každém týdnu může být víc dnů
      if (freq === 'WEEKLY' && dny.length) {
        const zaklad = new Date(t);
        for (const dw of dny) {
          const posunDnu = (dw - zaklad.getUTCDay() + 7) % 7;
          const kdy = t + posunDnu * 86400000;
          if (kdy + trvani > od && kdy < doKdy) out.push(kdy);
        }
      } else {
        out.push(t);
      }
    }
    n++;
    const dalsi = posun(t);
    if (dalsi === null || dalsi <= t) break;
    t = dalsi;
    if (t >= doKdy + 7 * 86400000) break;
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

// Z ICS textů udělá seznam výskytů v okně. `RECURRENCE-ID` je přepsaný jednotlivý
// výskyt — ten vyhrává nad tím, co by vyšlo z pravidla.
function kalUdalosti(texty, od, doKdy, kal = {}) {
  const vysledek = [];
  const prepsane = new Set();
  const vse = [];
  for (const t of texty) for (const ev of icsUdalosti(t)) vse.push(ev);

  for (const ev of vse) {
    if (ev['RECURRENCE-ID']) {
      const c = icsCas(ev['RECURRENCE-ID']);
      const uid = ev.UID ? ev.UID.hodnota : '';
      if (c) prepsane.add(`${uid}|${c.ms}`);
    }
  }
  for (const ev of vse) {
    if (ev.STATUS && /CANCELLED/i.test(ev.STATUS.hodnota)) continue;
    const zac = icsCas(ev.DTSTART);
    if (!zac) continue;
    const kon = icsCas(ev.DTEND);
    const trvani = kon && kon.ms > zac.ms ? kon.ms - zac.ms : (zac.celodenni ? 86400000 : 3600000);
    const uid = ev.UID ? ev.UID.hodnota : '';
    const vyskyty = ev.RRULE && !ev['RECURRENCE-ID']
      ? kalRozvin(zac.ms, trvani, ev.RRULE.hodnota, od, doKdy)
      : [zac.ms];
    // Vynechané termíny (EXDATE) i ručně přesunuté výskyty se z pravidla škrtnou
    const ex = new Set();
    for (const e of (ev.exdate || [])) {
      for (const kus of String(e.hodnota).split(',')) {
        const c = icsCas({ hodnota: kus.trim(), param: e.param });
        if (c) ex.add(c.ms);
      }
    }
    for (const ms of vyskyty) {
      if (ex.has(ms)) continue;
      if (!ev['RECURRENCE-ID'] && prepsane.has(`${uid}|${ms}`)) continue;
      if (ms + trvani <= od || ms >= doKdy) continue;
      vysledek.push({
        uid, od: ms, do: ms + trvani,
        celodenni: zac.celodenni,
        nazev: icsOdescapuj(ev.SUMMARY ? ev.SUMMARY.hodnota : '') || '(bez názvu)',
        // Cestu do práce zapisuje appka sama — kreslí se modře šrafovaně
        cesta: uid.startsWith(CESTA_UID),
        misto: icsOdescapuj(ev.LOCATION ? ev.LOCATION.hodnota : '').slice(0, 200) || null,
        // Pro mazání: opakovaná událost a původní začátek tohohle výskytu
        opakovana: !!(ev.RRULE || ev['RECURRENCE-ID']),
        vyskyt: (ev['RECURRENCE-ID'] && (icsCas(ev['RECURRENCE-ID']) || {}).ms) || ms,
        kalendar: kal.nazev || null,
        barva: kal.barva || null,
        // Odkud událost je: 'slouceno' = ze slitého kalendáře (Flying u Lukáše)
        zdroj: kal.zdroj || null,
        // U slitých kalendářů (Flying → Lukáš) jméno toho původního — podle něj barva
        puvod: kal.puvod || null
      });
    }
  }
  return vysledek;
}

// Poskládá výskyty do sedmi dnů. Vícedenní událost se objeví v každém dni, kterého
// se dotkne — jinak by týdenní dovolená byla vidět jen v den odjezdu.
// Hranice dnů jsou pražské půlnoci, ne násobky 24 h: přes změnu času (konec října)
// by jinak každý další den začínal ve 23:00 předchozího a ranní události by
// padaly o den vedle.
function kalDenOd(od, i) {
  return kalZacatek(od + i * 86400000 + 12 * 3600000);
}
function kalDoDnu(udalosti, od) {
  const dny = [];
  for (let i = 0; i < KAL_DNU; i++) {
    const zac = kalDenOd(od, i);
    dny.push({ d: pragueDateString(zac), od: zac, do: kalDenOd(od, i + 1), udalosti: [] });
  }
  for (const u of udalosti) {
    for (const den of dny) {
      if (u.od < den.do && u.do > den.od) den.udalosti.push(u);
    }
  }
  for (const den of dny) {
    den.udalosti.sort((a, b) => (a.celodenni === b.celodenni ? a.od - b.od : (a.celodenni ? -1 : 1)));
    den.udalosti = den.udalosti.slice(0, 40);
  }
  return dny;
}

// Půlnoc dnešního dne v Praze — okno začíná tam, ne „před sedmi dny od teď"
function kalZacatek(at = Date.now()) {
  const d = pragueDateString(at).split('-').map(Number);
  return zonaNaMs(d[0], d[1], d[2], 0, 0, 'Europe/Prague');
}


// Sloupce mají pevné pořadí (Family, Lukáš, …), ať se nepřehazují podle toho,
// v jakém pořadí je zrovna vrátil iCloud.
function kalSerad(kalendare) {
  const poradi = j => {
    const i = KAL_PORADI.findIndex(x => x.toLowerCase() === String(j || '').toLowerCase());
    return i < 0 ? KAL_PORADI.length : i;
  };
  return kalendare.slice().sort((a, b) =>
    poradi(a.nazev) - poradi(b.nazev) || String(a.nazev).localeCompare(String(b.nazev), 'cs'));
}

// ---- Cesta do práce ----
// Do pracovního kalendáře (Flying) appka sama zapisuje „Cesta do práce" — 1:30
// před nástupem. Nástup = služba, která začíná v Praze: let „1234 PRG-HRG",
// školení „CRM PRG-PRG", „ATT PRG-PRG" ap. Cesta jde jen před PRVNÍ službu bloku:
// „1235 HRG-PRG" po „1234 PRG-HRG" je zpáteční let, ne nový nástup, a lety
// odjinud (pobyt v Egyptě, „… HRG-SSH") z Prahy nezačínají vůbec. CBT se dělá
// doma na počítači — na to se nejezdí, ani když má v názvu PRG.
// Události se poznají podle UID (CESTA_UID), takže je appka umí posunout, když se
// služba přesune, a smazat, když zmizí. Zbytek kalendáře se nikdy nemění.
// Vypnout jde přes CESTA_DO_PRACE=0, kalendář jinak nastavit přes KAL_PRACE.
const CESTA_ZAPNUTA = process.env.CESTA_DO_PRACE !== '0';
const CESTA_KALENDAR = process.env.KAL_PRACE || 'Flying';
const CESTA_UID = 'smghome-cesta-';
const CESTA_NAZEV = 'Cesta do práce';
const CESTA_PRED_MS = 90 * 60000;
// Služba, která skončila před méně než tolika hodinami, patří ke stejnému bloku
const CESTA_MEZERA_MS = 8 * 3600000;
const jeCesta = u => String((u && u.uid) || '').startsWith(CESTA_UID);
const jeDomaPrace = nazev => /\bCBT\b/i.test(nazev);
const zacinaVPraze = nazev => /\bPRG\s*[-–]\s*[A-Z]{3}\b/.test(nazev);

// Z událostí pracovního kalendáře spočítá, kde mají být cesty: [{uid, od, do, pred}]
function cestyPlan(udalosti) {
  const sluzby = udalosti
    .filter(u => !u.celodenni && !jeCesta(u) && !jeDomaPrace(u.nazev))
    .sort((a, b) => a.od - b.od);
  const out = [];
  const naDen = {};
  for (const s of sluzby) {
    if (!zacinaVPraze(s.nazev)) continue;
    const predtim = sluzby.some(x => x !== s && x.od < s.od && x.do > s.od - CESTA_MEZERA_MS);
    if (predtim) continue;
    const den = pragueDateString(s.od);
    naDen[den] = (naDen[den] || 0) + 1;
    out.push({ uid: `${CESTA_UID}${den}-${naDen[den]}`, od: s.od - CESTA_PRED_MS, do: s.od, pred: s.nazev });
  }
  return out;
}

const icsText = v => String(v).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
function cestaIcs(c, ted = Date.now()) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SMGhome//Cesta do prace//CS', 'BEGIN:VEVENT',
    `UID:${c.uid}`, `DTSTAMP:${kalCasUTC(ted)}`, `DTSTART:${kalCasUTC(c.od)}`, `DTEND:${kalCasUTC(c.do)}`,
    `SUMMARY:${icsText(CESTA_NAZEV)}`, `DESCRIPTION:${icsText('Před: ' + c.pred + ' (přidává SMGhome)')}`,
    'TRANSP:OPAQUE', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}

// Porovná plán s tím, co v kalendáři je, a dorovná to. Minulost se nechává být.
// Vrací seznam cest, jak teď v kalendáři jsou (pro okamžité zobrazení v appce).
async function cestySynchronizuj(kal, udalosti, ted = Date.now()) {
  const plan = cestyPlan(udalosti);
  const stavajici = new Map(udalosti.filter(jeCesta).map(u => [u.uid, u]));
  const vysledek = [];
  const adresa = uid => kal.url.replace(/\/?$/, '/') + encodeURIComponent(uid) + '.ics';
  let zmen = 0;
  // Cesty, které člověk v appce smazal, se znovu nezapisují (dokud se služba nepřesune)
  const smazane = state.cestySmazane || {};
  for (const c of plan) {
    if (smazane[c.uid] === c.od) continue;
    const je = stavajici.get(c.uid);
    stavajici.delete(c.uid);
    if (je && je.od === c.od && je.do === c.do) { vysledek.push(je); continue; }
    if (c.od <= ted) { if (je) vysledek.push(je); continue; }
    if (zmen >= 20) continue;                       // pojistka proti zaplavení kalendáře
    zmen++;
    await caldav(adresa(c.uid), { method: 'PUT', body: cestaIcs(c, ted), typ: 'text/calendar; charset=utf-8' });
    vysledek.push({ uid: c.uid, od: c.od, do: c.do, celodenni: false, nazev: CESTA_NAZEV });
    addLog(`Kalendář: ${je ? 'posunuta' : 'přidána'} cesta do práce ${pragueDateString(c.od)} před „${c.pred}"`);
  }
  for (const [uid, u] of stavajici) {
    if (u.od <= ted) { vysledek.push(u); continue; }
    try {
      await caldav(adresa(uid), { method: 'DELETE' });
    } catch (err) {
      if (!/HTTP 404/.test(err.message)) throw err;  // už je pryč — to je v pořádku
    }
    addLog(`Kalendář: smazána cesta do práce ${pragueDateString(u.od)} (služba zmizela)`);
  }
  return vysledek;
}

let cestaChybaZalogovana = false;
let kalPollRunning = false;
async function pollKalendar() {
  if (!calendarEnabled || kalPollRunning) return;
  kalPollRunning = true;
  try {
    const od = kalZacatek();
    const doKdy = kalDenOd(od, KAL_DNU);
    kalKrok = 'hledání kalendářů';
    const vsechny = kalSerad(await kalObjev());
    // Slité kalendáře (Flying → Lukáš) vlastní sloupec nemají
    const kalendare = vsechny.filter(k => !KAL_SLOUCIT.has(kalKlic(k.nazev)));
    const vse = [];
    for (const kal of vsechny) {
      kalKrok = `stahování kalendáře „${kal.nazev}"`;
      const texty = await kalStahni(kal, od, doKdy);
      const doSloupce = KAL_SLOUCIT.get(kalKlic(kal.nazev));
      if (doSloupce) {
        const cilKal = kalendare.find(k => k.nazev === doSloupce) || { nazev: doSloupce, barva: null };
        let udal = kalUdalosti(texty, od, doKdy,
          { nazev: cilKal.nazev, barva: kal.barva, zdroj: 'slouceno', puvod: kal.nazev });
        if (CESTA_ZAPNUTA && kalKlic(kal.nazev) === kalKlic(CESTA_KALENDAR)) {
          // Chyba zápisu nesmí shodit čtení kalendáře — jen se zaloguje
          try {
            const cesty = await cestySynchronizuj(kal, udal);
            cestaChybaZalogovana = false;
            udal = udal.filter(u => !u.cesta).concat(cesty.map(c => ({ ...c,
              cesta: true, kalendar: cilKal.nazev, barva: kal.barva, zdroj: 'slouceno', puvod: kal.nazev })));
          } catch (err) {
            if (!cestaChybaZalogovana) addLog(`Kalendář: cestu do práce se nepodařilo zapsat (${err.message})`, 'error');
            cestaChybaZalogovana = true;
          }
        }
        vse.push(...udal);
        if (!kalendare.some(k => k.nazev === cilKal.nazev)) kalendare.push(cilKal);
      } else {
        vse.push(...kalUdalosti(texty, od, doKdy, kal));
      }
    }
    state.calendar = {
      days: kalDoDnu(vse, od),
      kalendare: kalendare.map(k => ({ nazev: k.nazev, barva: k.barva })),
      // Kam jde přidat událost: všechny kalendáře, i ty slité do jiného sloupce
      kalendareZapis: vsechny.map(k => ({ nazev: k.nazev, barva: k.barva })),
      fetchedAt: new Date().toISOString(),
      error: null
    };
  } catch (err) {
    // Adresy kalendářů mohly zastarat (nový shard) — příště se objeví znovu
    kalKalendare = null;
    state.calendar = { ...state.calendar, error: `${kalKrok}: ${err.message}` };
    if (!kalChybaZalogovana) {
      kalChybaZalogovana = true;
      addLog(`Kalendář: ${err.message}`, 'error');
    }
  } finally {
    kalPollRunning = false;
  }
  if (!state.calendar.error) kalChybaZalogovana = false;
  broadcast('calendar', { calendar: calendarPayload() });
  // Škola v kalendáři rozhoduje o prázdninách — tlačítko na Asistentovi to má vidět
  if (typeof prazdninyPayload === 'function') broadcast('prazdniny', prazdninyPayload());
}
let kalChybaZalogovana = false;
let kalKrok = 'hledání kalendářů';   // do hlášky, ať je vidět, kde to uvázlo

function calendarPayload() {
  return { ...state.calendar, enabled: calendarEnabled, dnu: KAL_DNU };
}

// ---- Přidání a smazání události z appky ----
// Zapisuje se rovnou do iCloudu (CalDAV PUT / DELETE), takže je událost hned i v iPhonech.
// Časy z formuláře jsou pražské hodiny na zdi („2026-12-24T18:00"), ne čas zařízení.
const KAL_OPAKOVANI = { nikdy: null, denne: 'FREQ=DAILY', tydne: 'FREQ=WEEKLY', '2tydny': 'FREQ=WEEKLY;INTERVAL=2',
  mesicne: 'FREQ=MONTHLY', rocne: 'FREQ=YEARLY' };
const KAL_UPOZORNENI = { zadne: null, '0': 'PT0S', '15': '-PT15M', '30': '-PT30M', '60': '-PT1H', '120': '-PT2H', '1440': '-P1D' };
const KAL_VTIMEZONE = ['BEGIN:VTIMEZONE', 'TZID:Europe/Prague',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19810329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19961027T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
  'END:VTIMEZONE'];

// ICS řádek smí mít nejvýš 75 bajtů, pokračování začíná mezerou
function icsZalom(radek) {
  const out = [];
  let kus = '', bajtu = 0;
  for (const z of radek) {
    const b = Buffer.byteLength(z);
    if (bajtu + b > 73) { out.push(kus); kus = ' '; bajtu = 1; }
    kus += z; bajtu += b;
  }
  out.push(kus);
  return out.join('\r\n');
}

// Tělo z appky → ověřená událost, nebo { chyba }
function kalNovaUdalost(t) {
  const text = (v, max) => (typeof v === 'string' ? v.replace(/\r/g, '').trim().slice(0, max) : '');
  if (!t || typeof t !== 'object') return { chyba: 'Chybí událost.' };
  const nazev = text(t.nazev, 200).replace(/\n/g, ' ');
  if (!nazev) return { chyba: 'Chybí název.' };
  const celodenni = t.celodenni === true;
  const rozeber = v => {
    const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/);
    if (!m || (!celodenni && m[4] === undefined)) return null;
    const c = { y: +m[1], mo: +m[2], d: +m[3], h: celodenni ? 0 : +m[4], mi: celodenni ? 0 : +m[5] };
    const k = new Date(Date.UTC(c.y, c.mo - 1, c.d));
    if (k.getUTCMonth() !== c.mo - 1 || k.getUTCDate() !== c.d || c.h > 23 || c.mi > 59 || c.y < 2020 || c.y > 2100) return null;
    return { ...c, ms: zonaNaMs(c.y, c.mo, c.d, c.h, c.mi, 'Europe/Prague') };
  };
  const od = rozeber(t.od), doKdy = rozeber(t.do);
  if (!od || !doKdy) return { chyba: 'Neplatné datum nebo čas.' };
  if (celodenni ? doKdy.ms < od.ms : doKdy.ms <= od.ms) return { chyba: 'Konec musí být po začátku.' };
  if (doKdy.ms - od.ms > 366 * 86400000) return { chyba: 'Událost je moc dlouhá.' };
  const opakovani = t.opakovani === undefined ? 'nikdy' : String(t.opakovani);
  const upozorneni = t.upozorneni === undefined ? 'zadne' : String(t.upozorneni);
  if (!Object.hasOwn(KAL_OPAKOVANI, opakovani)) return { chyba: 'Neznámé opakování.' };
  if (!Object.hasOwn(KAL_UPOZORNENI, upozorneni)) return { chyba: 'Neznámé upozornění.' };
  return { nazev, misto: text(t.misto, 200).replace(/\n/g, ' '), poznamka: text(t.poznamka, 2000), celodenni, od, do: doKdy,
    opakovani, upozorneni };
}

function kalIcs(u, uid, ted = Date.now()) {
  const n2 = x => String(x).padStart(2, '0');
  const datum = c => `${c.y}${n2(c.mo)}${n2(c.d)}`;
  const cas = c => `${datum(c)}T${n2(c.h)}${n2(c.mi)}00`;
  const r = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SMGhome//Kalendar//CS'];
  if (!u.celodenni) r.push(...KAL_VTIMEZONE);
  r.push('BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${kalCasUTC(ted)}`);
  if (u.celodenni) {
    // Konec celodenní události je v ICS den PO posledním dni
    const k = new Date(Date.UTC(u.do.y, u.do.mo - 1, u.do.d + 1));
    r.push(`DTSTART;VALUE=DATE:${datum(u.od)}`,
      `DTEND;VALUE=DATE:${datum({ y: k.getUTCFullYear(), mo: k.getUTCMonth() + 1, d: k.getUTCDate() })}`);
  } else {
    r.push(`DTSTART;TZID=Europe/Prague:${cas(u.od)}`, `DTEND;TZID=Europe/Prague:${cas(u.do)}`);
  }
  r.push(`SUMMARY:${icsText(u.nazev)}`);
  if (u.misto) r.push(`LOCATION:${icsText(u.misto)}`);
  if (u.poznamka) r.push(`DESCRIPTION:${icsText(u.poznamka)}`);
  if (KAL_OPAKOVANI[u.opakovani]) r.push(`RRULE:${KAL_OPAKOVANI[u.opakovani]}`);
  r.push(u.celodenni ? 'TRANSP:TRANSPARENT' : 'TRANSP:OPAQUE');
  if (KAL_UPOZORNENI[u.upozorneni]) {
    r.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(u.nazev)}`, `TRIGGER:${KAL_UPOZORNENI[u.upozorneni]}`, 'END:VALARM');
  }
  r.push('END:VEVENT', 'END:VCALENDAR');
  return r.map(icsZalom).join('\r\n') + '\r\n';
}

// Vynechá z opakované události jeden výskyt: EXDATE k pravidlu, případný ručně
// upravený výskyt (RECURRENCE-ID) pryč. Zbytek souboru zůstává, jak byl.
// Vrací null, když v souboru žádné pravidlo není.
function icsVynech(text, vyskyt) {
  let mame = false;
  const out = String(text).replace(/BEGIN:VEVENT\r?\n[\s\S]*?END:VEVENT\r?\n?/g, blok => {
    const ev = icsUdalosti(blok)[0];
    if (!ev) return blok;
    if (ev['RECURRENCE-ID']) return (icsCas(ev['RECURRENCE-ID']) || {}).ms === vyskyt ? '' : blok;
    if (!ev.RRULE || !ev.DTSTART) return blok;
    mame = true;
    const v = ev.DTSTART.hodnota.trim();
    const tzid = ev.DTSTART.param.TZID;
    let radek;
    if (/Z$/.test(v)) radek = `EXDATE:${kalCasUTC(vyskyt)}`;
    else {
      // Stejný tvar a stejná zóna jako DTSTART, jinak se výskyt nespáruje
      let posun;
      try { posun = zonaPosunMs(vyskyt, tzid || 'Europe/Prague'); } catch { posun = zonaPosunMs(vyskyt, 'Europe/Prague'); }
      const mistni = kalCasUTC(vyskyt + posun).replace('Z', '');
      radek = /^\d{8}$/.test(v) ? `EXDATE;VALUE=DATE:${mistni.slice(0, 8)}`
        : `EXDATE${tzid ? `;TZID=${/[:;,]/.test(tzid) ? `"${tzid}"` : tzid}` : ''}:${mistni}`;
    }
    return blok.replace(/END:VEVENT(\r?\n?)$/, `${radek}\r\nEND:VEVENT$1`);
  });
  return mame ? out : null;
}

// Najde v kalendáři soubor s událostí daného UID (kolem času, kdy v appce je)
async function kalNajdiSoubor(kal, uid, od, doKdy) {
  const xml = await caldav(kal.url, { method: 'REPORT', depth: 1,
    body: kalDotazTelo(kalCasUTC(od - 86400000), kalCasUTC(doKdy + 86400000), false).replace('<prop>', '<prop><getetag/>') });
  for (const resp of xmlTagy(xml, 'response')) {
    const data = xmlText(xmlTag(resp, 'calendar-data'));
    if (!icsUdalosti(data).some(e => e.UID && e.UID.hodnota === uid)) continue;
    const url = absUrl(kal.url, xmlTag(resp, 'href'));
    if (url) return { url, etag: xmlText(xmlTag(resp, 'getetag')) || null };
  }
  return null;
}

// Po zápisu stáhnout kalendář znovu; když zrovna běží pravidelné stažení, počkat na něj
// (mohlo začít ještě před zápisem)
async function kalPoZapisu() {
  for (let i = 0; i < 60 && kalPollRunning; i++) await new Promise(r => setTimeout(r, 500));
  await pollKalendar();
}
const kalChybaZapisu = err => (/HTTP 403/.test(err.message) ? 'Do tohohle kalendáře se zapisovat nedá (je jen pro čtení).'
  : /HTTP 412/.test(err.message) ? 'Událost se mezitím změnila — zkus to znovu.' : err.message);

app.post('/api/calendar/udalost', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!calendarEnabled) return res.status(503).json({ error: 'Kalendář není nastavený.' });
  const u = kalNovaUdalost(req.body);
  if (u.chyba) return res.status(400).json({ error: u.chyba });
  try {
    const kal = (await kalObjev()).find(k => k.nazev === req.body.kalendar);
    if (!kal) return res.status(400).json({ error: 'Neznámý kalendář.' });
    const uid = `smghome-${crypto.randomUUID()}`;
    await caldav(kal.url.replace(/\/?$/, '/') + uid + '.ics', { method: 'PUT', body: kalIcs(u, uid),
      typ: 'text/calendar; charset=utf-8', hlavicky: { 'If-None-Match': '*' } });
    if (typeof problemOk === 'function') problemOk('caldav-zapis');
    addLog(`Kalendář: přidáno „${u.nazev}" ${u.od.d}. ${u.od.mo}. (${kal.nazev})`);
    await kalPoZapisu();
    // Mimo zobrazené dva týdny událost v appce vidět nebude — ať to appka řekne
    res.json({ ok: true, uid, mimoOkno: u.od.ms >= kalDenOd(kalZacatek(), KAL_DNU) || u.do.ms < kalZacatek(), calendar: calendarPayload() });
  } catch (err) {
    res.status(502).json({ error: kalChybaZapisu(err) });
  }
});

app.post('/api/calendar/smazat', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!calendarEnabled) return res.status(503).json({ error: 'Kalendář není nastavený.' });
  const { uid, kalendar, od, vyskyt, rozsah } = req.body || {};
  const doKdy = (req.body || {}).do;
  if (typeof uid !== 'string' || !uid || ![od, doKdy, vyskyt].every(Number.isFinite) || !['tato', 'vsechny'].includes(rozsah)) {
    return res.status(400).json({ error: 'Chybí údaje o události.' });
  }
  try {
    const kal = (await kalObjev()).find(k => k.nazev === kalendar);
    if (!kal) return res.status(400).json({ error: 'Neznámý kalendář.' });
    const soubor = await kalNajdiSoubor(kal, uid, od, doKdy);
    if (!soubor) return res.status(404).json({ error: 'Událost v iCloudu už není.' });
    const ics = await caldav(soubor.url, { method: 'GET' });
    const hlavicky = soubor.etag ? { 'If-Match': soubor.etag } : {};
    const udal = icsUdalosti(ics);
    const nazev = icsOdescapuj(((udal.find(e => e.SUMMARY) || {}).SUMMARY || {}).hodnota) || '(bez názvu)';
    if (rozsah === 'tato' && udal.some(e => e.RRULE || e['RECURRENCE-ID'])) {
      const novy = icsVynech(ics, vyskyt);
      // Nic se nesmí smazat víc, než člověk chtěl
      if (!novy) return res.status(409).json({ error: 'Jen tento výskyt smazat nejde — smaž ho v Kalendáři na telefonu.' });
      await caldav(soubor.url, { method: 'PUT', body: novy, typ: 'text/calendar; charset=utf-8', hlavicky });
    } else {
      await caldav(soubor.url, { method: 'DELETE', hlavicky });
    }
    if (uid.startsWith(CESTA_UID)) {
      const st = Object.entries(state.cestySmazane || {}).filter(([, t]) => t > Date.now() - 86400000);
      state.cestySmazane = { ...Object.fromEntries(st), [uid]: od };
      if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
    }
    if (typeof problemOk === 'function') problemOk('caldav-zapis');
    addLog(`Kalendář: smazáno „${nazev}" ${pragueDateString(od)} (${kal.nazev})`);
    await kalPoZapisu();
    res.json({ ok: true, calendar: calendarPayload() });
  } catch (err) {
    res.status(502).json({ error: kalChybaZapisu(err) });
  }
});

// Syrové odpovědi z iCloudu. Bez přihlašovacích údajů se napojení odsud otestovat
// nedá, takže tohle je po nasazení jediná cesta, jak zjistit, co Apple vrací.
app.get('/api/calendar/raw', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!calendarEnabled) return res.status(503).json({ error: 'Kalendář není nastavený.' });
  const out = {};
  try {
    out.korenPropfind = await caldav(ICLOUD_URL + '/', { method: 'PROPFIND', depth: 0, body: PROP('<current-user-principal/>') });
    kalKalendare = null;
    out.kalendare = await kalObjev();
    const od = kalZacatek();
    out.prvniKalendar = (await kalStahni(out.kalendare[0], od, kalDenOd(od, KAL_DNU))).slice(0, 3);
  } catch (err) {
    out.chyba = err.message;
  }
  res.json(out);
});

// Ruční „Aktualizovat" z appky. Schválně bez zámku: je to přesně to, co poller dělá
// sám dokola, jen dřív — a iPad na zdi bývá zamčený. Když už stahování běží,
// pollKalendar se sám vrátí a odpověď nese to, co je právě v paměti.
app.post('/api/calendar/refresh', async (req, res) => {
  if (!calendarEnabled) return res.status(503).json({ error: 'Kalendář není nastavený.' });
  await pollKalendar();
  res.json({ ok: true, calendar: calendarPayload() });
});

if (calendarEnabled) scheduleEvery(() => { pollKalendar().catch(() => {}); }, KAL_POLL_MS, 30000);

// ---------- Nuki zámek ----------
// Tajné údaje jen z env — nikdy v kódu/repu.

const NUKI_TOKEN = process.env.NUKI_TOKEN;
let nukiLockId = process.env.NUKI_SMARTLOCK_ID || null;
const nukiEnabled = !!NUKI_TOKEN;

// ---- Nuki Web API (oficiální) ----
async function nukiSmartlockId() {
  if (nukiLockId) return nukiLockId;
  const r = await fetch('https://api.nuki.io/smartlock', {
    headers: { Authorization: `Bearer ${NUKI_TOKEN}` }, signal: AbortSignal.timeout(15000)
  });
  if (!r.ok) throw new Error(`Nuki HTTP ${r.status}`);
  const list = await r.json();
  if (!Array.isArray(list) || !list.length) throw new Error('Nuki nevrátil žádný zámek.');
  nukiLockId = String(list[0].smartlockId);
  return nukiLockId;
}

async function nukiLock() {
  const id = await nukiSmartlockId();
  const r = await fetch(`https://api.nuki.io/smartlock/${id}/action/lock`, {
    method: 'POST', headers: { Authorization: `Bearer ${NUKI_TOKEN}` }, signal: AbortSignal.timeout(15000)
  });
  if (!r.ok && r.status !== 204) throw new Error(`Nuki HTTP ${r.status}`);
  return 'Zamčeno.';
}

// Otevřít dveře = stáhnout západku (unlatch, action 3). Zkratku jako /action/lock
// na to Nuki nemá, jde to jen obecnou cestou. Zámek to umí, jen když dveře mají
// západku, kterou dokáže stáhnout — jinak vrátí chybu a ta se ukáže v appce.
async function nukiOtevri() {
  const id = await nukiSmartlockId();
  const r = await fetch(`https://api.nuki.io/smartlock/${id}/action`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${NUKI_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 3, option: 0 }),
    signal: AbortSignal.timeout(15000)
  });
  if (!r.ok && r.status !== 204) throw new Error(`Nuki HTTP ${r.status}`);
  return 'Dveře otevřeny.';
}

app.post('/api/nuki/lock', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!nukiEnabled) return res.status(503).json({ error: 'Nuki není nastaven.' });
  try {
    const msg = await nukiLock();
    addLog('Nuki: zamčeno (ručně)');
    res.json({ success: true, message: msg });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ---------- Kamery (most na NASu, Surveillance Station) ----------
// Kamery Hikvision nahrává Surveillance Station na NASu. Appka na Renderu na ně
// nevidí, takže snímky nosí most na NASu (public/nas/kamery-most.js). Spojení
// navazuje VŽDYCKY on, doma se nic neotevírá a heslo k NASu zůstává na NASu.
//
// Snímky tečou, JEN když se někdo dívá: appka si o snímek řekne, tím vznikne
// „zájem" na pár sekund a most si ho vyzvedne dlouhým dotazem (/most/cekej).
// Když se nikdo nedívá, most nic neposílá a server žádné snímky nedrží.
// Nic se neukládá do úložiště ani do zálohy — jen poslední snímek v paměti.
//
// Dívat se smí jen přihlášený účet ze seznamu KAMERY_EMAILY (výchozí: rodiče).
// Bez zapnutého přihlášení kamery nejdou vůbec: obraz z domu nesmí být veřejný.
// Ořezat: při kopírování z terminálu se snadno přibere mezera nebo konec řádku
const KAMERY_KLIC = (process.env.KAMERY_KLIC || '').trim();
const KAMERY_EMAILY = ((process.env.KAMERY_EMAILY || '').trim()
  ? process.env.KAMERY_EMAILY.split(/[,\s]+/) : AUTH_EMAILY_VYCHOZI.slice(0, 2))
  .map(e => e.trim().toLowerCase()).filter(Boolean);
const KAMERY_ZAJEM_MS = 5000;          // jak dlouho po posledním dotazu appky most ještě posílá
const KAMERY_SNIMEK_PLATI_MS = 15000;  // starší snímek se appce nedá (a pak se smaže)
const KAMERY_MOST_ZIVY_MS = 90000;     // tak dlouho bez ozvání = most je pryč
const KAMERY_CEKANI_MS = 25000;        // dlouhý dotaz mostu, pak prázdná odpověď
const KAMERY_SNIMEK_MAX_B = 3 * 1024 * 1024;
const KAMERY_MAX = 16;

let kameryMostKdy = 0;
let kamerySeznam = [];                 // [{ id, nazev, stav }] jak je hlásí most
let kamerySeznamKdy = 0;               // 0 = od startu serveru most seznam ještě neposlal
const kameryZajem = new Map();         // id → { t, n }: kdy (a kolikátý) byl poslední dotaz appky
const kamerySnimky = new Map();        // id → { jpeg, t, n }
let kameryPoradi = 0;                  // pořadí událostí (ms nestačí, dotaz i snímek bývají ve stejné)
let kameryCekajici = [];               // otevřené dlouhé dotazy mostu

const kameryZive = (now = Date.now()) => now - kameryMostKdy < KAMERY_MOST_ZIVY_MS;
const kameryZname = id => kamerySeznam.some(k => k.id === id);

// Doma po domácí síti: appka bere snímky přímo z NASu (most poslouchá za reverzní
// proxy DSM na https://<doména>:8443). Adresa je jen v Render env, ne v repu.
// Most pustí jen s krátkodobým klíčem, který vydá tenhle server přihlášenému rodiči:
// "<platnost ms>.<HMAC-SHA256(KAMERY_KLIC, platnost)>" — most ho ověří stejným klíčem.
const KAMERY_MISTNI_URL = (process.env.KAMERY_MISTNI_URL || '').trim().replace(/\/+$/, '');
const KAMERY_TOKEN_PLATI_MS = 15 * 60000;
function kameryMistniToken(now = Date.now()) {
  const do_ = now + KAMERY_TOKEN_PLATI_MS;
  return `${do_}.${crypto.createHmac('sha256', KAMERY_KLIC).update(`kamery-mistni:${do_}`).digest('hex')}`;
}

// Kolik snímků (a bajtů) dnes appka dostala PŘES INTERNET, tj. z tohohle serveru.
// Jen v paměti — po restartu serveru se počítá od nuly (stojí to v Nastavení).
const kameryDen = now => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date(now));
let kameryData = { den: '', bajty: 0, snimku: 0, od: Date.now() };
function kameryZapocti(bajty, now = Date.now()) {
  const den = kameryDen(now);
  if (kameryData.den !== den) kameryData = { den, bajty: 0, snimku: 0, od: now };
  kameryData.bajty += bajty;
  kameryData.snimku++;
}

function kameryId(v) {
  const s = String(v == null ? '' : v).trim();
  return /^[0-9]{1,6}$/.test(s) ? s : null;
}

// Most posílá jen tolik, kolik appka odebírá: kamera je „chtěná", když se na ni appka
// zeptala PO posledním snímku. Mřížka po 3 s tak nedostává (a server nedrží) snímek
// každou sekundu, který by stejně nikdo neviděl.
function kameryChci(now = Date.now()) {
  const ids = [];
  for (const [id, z] of kameryZajem) {
    const s = kamerySnimky.get(id);
    if (now - z.t < KAMERY_ZAJEM_MS && kameryZname(id) && (!s || z.n > s.n)) ids.push(id);
  }
  return ids.sort();
}

// Staré snímky a zájem pryč — nic z domu nemá v paměti ležet déle, než je nutné
function kameryUklid(now = Date.now()) {
  for (const [id, z] of kameryZajem) if (now - z.t >= KAMERY_ZAJEM_MS) kameryZajem.delete(id);
  for (const [id, s] of kamerySnimky) if (now - s.t >= KAMERY_SNIMEK_PLATI_MS) kamerySnimky.delete(id);
}

// `seznam: true` = server seznam kamer nezná (restart po nasazení) → most ho pošle hned,
// ne až za deset minut. Jinak by appka mezitím psala, že žádná kamera není.
function kameryProMost(now = Date.now()) {
  return { chci: kameryChci(now), seznam: !kamerySeznamKdy };
}

function kameryOdpovezMostu(c, now = Date.now()) {
  clearTimeout(c.casovac);
  if (c.res.headersSent) return;
  c.res.json(kameryProMost(now));
}

// Někdo se začal dívat → čekající most hned pustit
function kameryProbud(now = Date.now()) {
  if (!kameryChci(now).length) return;
  const cekajici = kameryCekajici;
  kameryCekajici = [];
  for (const c of cekajici) kameryOdpovezMostu(c, now);
}

function kameryOcistiSeznam(telo) {
  if (!telo || !Array.isArray(telo.kamery)) return null;
  const vystup = [];
  for (const k of telo.kamery.slice(0, KAMERY_MAX)) {
    const id = kameryId(k && k.id);
    if (!id || vystup.some(x => x.id === id)) continue;
    const nazev = String((k && k.nazev) || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) || `Kamera ${id}`;
    vystup.push({ id, nazev, stav: k && k.stav === 'mimo' ? 'mimo' : 'ok' });
  }
  return vystup;
}

// Most se prokazuje klíčem v hlavičce. Bez klíče na serveru kamery nejedou vůbec.
function kameryMostOk(req, res) {
  if (!KAMERY_KLIC) { res.status(503).json({ error: 'Kamery nejsou nastavené (chybí KAMERY_KLIC).' }); return false; }
  const klic = req.get('X-Kamery-Klic');
  if (typeof klic === 'string' && klic.length > 0 && safeEqual(klic, KAMERY_KLIC)) return true;
  res.status(401).json({ error: 'Špatný klíč mostu.' });
  return false;
}

// Dívat se smí jen přihlášený rodič. Vnitřní klíč (X-Vnitrni) ani vypnuté přihlášení nestačí.
function kameryDivakOk(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!prihlaseniZapnute) { res.status(503).json({ error: 'Kamery jdou jen se zapnutým přihlášením.' }); return false; }
  const email = typeof req.prihlasen === 'string' ? req.prihlasen.trim().toLowerCase() : '';
  if (!email || !KAMERY_EMAILY.includes(email)) { res.status(403).json({ error: 'Tenhle účet kamery nevidí.' }); return false; }
  if (!KAMERY_KLIC) { res.status(503).json({ error: 'Kamery nejsou nastavené.' }); return false; }
  return true;
}

app.get('/api/kamery', (req, res) => {
  if (!kameryDivakOk(req, res)) return;
  const now = Date.now();
  const den = kameryDen(now);
  res.json({
    most: kameryZive(now), kdy: kameryMostKdy || null, seznamZnamy: !!kamerySeznamKdy, kamery: kamerySeznam,
    mistni: KAMERY_MISTNI_URL ? { url: KAMERY_MISTNI_URL, token: kameryMistniToken(now) } : null,
    internetDnes: kameryData.den === den ? { bajty: kameryData.bajty, snimku: kameryData.snimku, od: kameryData.od }
      : { bajty: 0, snimku: 0, od: now }
  });
});

app.get('/api/kamery/snimek', (req, res) => {
  if (!kameryDivakOk(req, res)) return;
  const id = kameryId(req.query && req.query.id);
  if (!id || !kameryZname(id)) return res.status(404).json({ error: 'Neznámá kamera.' });
  const now = Date.now();
  kameryZajem.set(id, { t: now, n: ++kameryPoradi });
  kameryProbud(now);
  const s = kamerySnimky.get(id);
  if (!s || now - s.t >= KAMERY_SNIMEK_PLATI_MS) return res.status(204).end();
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('X-Snimek-Stari', String(Math.max(0, now - s.t)));
  kameryZapocti(s.jpeg.length, now);
  res.send(s.jpeg);
});

// Most: seznam kamer (po startu a pak občas)
app.post('/api/kamery/most/seznam', (req, res) => {
  if (!kameryMostOk(req, res)) return;
  const seznam = kameryOcistiSeznam(req.body);
  if (!seznam) return res.status(400).json({ error: 'Chybí seznam kamer.' });
  const bylTicho = !kameryZive();
  kamerySeznam = seznam;
  kameryMostKdy = kamerySeznamKdy = Date.now();
  for (const id of [...kamerySnimky.keys()]) if (!kameryZname(id)) kamerySnimky.delete(id);
  if (bylTicho) addLog(`Kamery: most na NASu se ozval (${seznam.length} kamer)`);
  res.json({ ok: true, chci: kameryChci() });
});

// Most: dlouhý dotaz „chce se někdo dívat?"
app.get('/api/kamery/most/cekej', (req, res) => {
  if (!kameryMostOk(req, res)) return;
  const now = Date.now();
  kameryMostKdy = now;
  kameryUklid(now);
  // Neznámý seznam se NEřeší okamžitou odpovědí: starší most značku `seznam` nezná
  // a točil by se v rychlé smyčce. Dozví se ji v běžné odpovědi (nejpozději za 25 s).
  if (kameryChci(now).length) return res.json(kameryProMost(now));
  const c = { res };
  c.casovac = setTimeout(() => {
    kameryCekajici = kameryCekajici.filter(x => x !== c);
    kameryOdpovezMostu(c);
  }, KAMERY_CEKANI_MS);
  if (c.casovac.unref) c.casovac.unref();
  kameryCekajici.push(c);
  req.on('close', () => {
    clearTimeout(c.casovac);
    kameryCekajici = kameryCekajici.filter(x => x !== c);
  });
});

// Most: jeden snímek (tělo = JPEG). Bere se jen to, o co appka stojí.
app.post('/api/kamery/most/snimek', express.raw({ type: 'image/jpeg', limit: KAMERY_SNIMEK_MAX_B }), (req, res) => {
  if (!kameryMostOk(req, res)) return;
  const id = kameryId(req.query && req.query.id);
  if (!id || !kameryZname(id)) return res.status(404).json({ error: 'Neznámá kamera.' });
  const jpeg = req.body;
  if (!Buffer.isBuffer(jpeg) || jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    return res.status(400).json({ error: 'Není to JPEG.' });
  }
  const now = Date.now();
  kameryMostKdy = now;
  // Snímek pro rozpoznání zastřešení bazénu se vyhodnotí a zahodí
  if (typeof krytSnimek === 'function') krytSnimek(id, jpeg, now);
  if (typeof parkSnimek === 'function') parkSnimek(id, jpeg, now);
  if (!kameryChci(now).includes(id)) return res.json({ ok: true, chci: kameryChci(now) });   // nikdo se nedívá → zahodit
  kamerySnimky.set(id, { jpeg, t: now, n: ++kameryPoradi });
  res.json({ ok: true, chci: kameryChci(now) });
});

const kameryUklidTimer = setInterval(() => kameryUklid(), 30000);
if (kameryUklidTimer.unref) kameryUklidTimer.unref();

// ---------- Bazén: zastřešení z kamery ----------
// Je zastřešení bazénu otevřené? Každých 5 minut si server řekne mostu o jeden
// snímek z kamery Zahrada (stejně, jako když se někdo dívá), zmenší ho na mřížku
// 24 × 14 políček a porovná s naučenými vzorky. Žádná AI, žádné tokeny: jen
// průměrné barvy políček. Snímek se hned zahodí, ukládá se jen ta mřížka.
//
// Učení: v appce „Teď je otevřeno" / „Teď je zavřeno" → vyfotí se snímek a uloží
// jako vzorek. Porovnávají se hrany (kde se mění jas), ne barvy — viz hranyVektor
// (to je bazén); zbytek obrazu (stromy, nebe, světlo) se nepočítá. Čím víc vzorků
// za různého světla (slunce, zataženo, večer), tím spolehlivější.
// Den si sčítá minuty otevřeno (bazenDnes.otevrenoMin → denní řada bazenDny).
const KRYT_KAMERA = (process.env.BAZEN_KAMERA || 'Zahrada').trim().toLowerCase();
const KRYT_INTERVAL_MS = 5 * 60000;
const KRYT_SLOUPCU = 24, KRYT_RADKU = 14;
const KRYT_VZORKU_MAX = 15;              // na každý stav (vzorek ~1,3 kB v záloze)
// Výřez s bazénem v záběru kamery Zahrada (podíly šířky a výšky: vlevo, nahoře, vpravo,
// dole) — podle snímku od uživatele 18. 12. 2026. Mřížka 24 × 14 jde jen přes něj.
// Jiný výřez: BAZEN_VYREZ="0.40,0.08,0.88,0.45" v Render env (pak smazat vzorky).
const KRYT_VYREZ = (() => {
  const v = String(process.env.BAZEN_VYREZ || '').split(',').map(Number);
  return v.length === 4 && v.every(x => x >= 0 && x <= 1) && v[0] < v[2] && v[1] < v[3]
    ? v : [0.40, 0.082, 0.876, 0.445];
})();
const KRYT_VERZE = 2;                    // vzorky ze starší verze (celý záběr) se zahodí
const KRYT_CEKA_MS = 60000;
// Učení: snímek se vyfotí až 30 s po zmáčknutí — zastřešení se mezitím dojede
// a snímek, který už byl na cestě (někdo se díval na kamery), se nepoužije
const KRYT_UCENI_ODKLAD_MS = 30000;
let krytUceni = null;                    // { stav, kdy } — naplánované učení
if (!state.bazenKryt || typeof state.bazenKryt !== 'object') state.bazenKryt = { stav: null, od: 0, kdy: 0 };
if (!Array.isArray(state.bazenKrytVzorky)) state.bazenKrytVzorky = [];
state.bazenKrytVzorky = state.bazenKrytVzorky.filter(v => v.v === KRYT_VERZE);
let krytCeka = null;                    // { id, od, stitek } — čeká se na snímek

function krytKameraId() {
  const k = kamerySeznam.find(x => x.nazev.trim().toLowerCase() === KRYT_KAMERA);
  return k ? k.id : null;
}

// JPEG → mřížka: každé políčko [r, g, b] (0–255), průměr ze vzorku pixelů
function krytMrizka(jpeg) {
  const { decode } = require('jpeg-js');
  const img = decode(jpeg, { useTArray: true, formatAsRGBA: false, maxResolutionInMP: 12, maxMemoryUsageInMB: 96 });
  const { width: w, height: h, data } = img;
  // Jen výřez s bazénem
  const vx = Math.floor(KRYT_VYREZ[0] * w), vy = Math.floor(KRYT_VYREZ[1] * h);
  const vw = Math.floor((KRYT_VYREZ[2] - KRYT_VYREZ[0]) * w), vh = Math.floor((KRYT_VYREZ[3] - KRYT_VYREZ[1]) * h);
  const out = [];
  for (let r = 0; r < KRYT_RADKU; r++) {
    for (let s = 0; s < KRYT_SLOUPCU; s++) {
      const x0 = vx + Math.floor(s * vw / KRYT_SLOUPCU), x1 = vx + Math.floor((s + 1) * vw / KRYT_SLOUPCU);
      const y0 = vy + Math.floor(r * vh / KRYT_RADKU), y1 = vy + Math.floor((r + 1) * vh / KRYT_RADKU);
      const krok = Math.max(1, Math.floor((x1 - x0) / 8));
      let R = 0, G = 0, B = 0, n = 0;
      for (let y = y0; y < y1; y += krok) {
        for (let x = x0; x < x1; x += krok) {
          const i = (y * w + x) * 3;
          R += data[i]; G += data[i + 1]; B += data[i + 2]; n++;
        }
      }
      out.push([Math.round(R / n), Math.round(G / n), Math.round(B / n)]);
    }
  }
  return out;
}

// Vzorek se ukládá úsporně: mřížka jako base64 bajtů r, g, b
const krytZabal = m => Buffer.from(m.flat()).toString('base64');
function krytRozbal(m) {
  if (typeof m !== 'string') return m;
  const b = Buffer.from(m, 'base64'), out = [];
  for (let i = 0; i + 2 < b.length; i += 3) out.push([b[i], b[i + 1], b[i + 2]]);
  return out;
}

// ---- Porovnání podle hran (zastřešení i parkování, od 23. 12. 2026) ----
// Neporovnávají se barvy, ale kde a jak se mění jas mezi sousedními políčky: obrys auta nebo
// krytu je stejný v slunci, mraku i pod lampou. Na datech od uživatele vyšel rozdíl dvou
// snímků téhož stavu většinou do 0,15 a různých stavů nad 0,6 (0 = stejné, 1 = nesouvisí).
const hranyVektor = (mrizka, sirka, pol) => hranyPosuny(mrizka, sirka, pol, 0)[0];
// Tentýž obraz posunutý až o `n` políček všemi směry (auto pokaždé nestojí na centimetr stejně)
function hranyPosuny(mrizka, sirka, pol, n) {
  const L = krytRozbal(mrizka).map(([r, g, b]) => Math.log((r + g + b) / 3 + 8)), vyska = L.length / sirka;
  const h = (x, y) => L[Math.max(0, Math.min(vyska - 1, y)) * sirka + Math.max(0, Math.min(sirka - 1, x))];
  const out = [];
  for (let dy = -n; dy <= n; dy++) for (let dx = -n; dx <= n; dx++) {
    const v = [];
    for (const i of pol) {
      const x = i % sirka + dx, y = Math.floor(i / sirka) + dy;
      v.push(h(x + 1, y) - h(x - 1, y), h(x, y + 1) - h(x, y - 1));
    }
    const prumer = v.reduce((a, x) => a + x, 0) / v.length;
    const sm = Math.sqrt(v.reduce((a, x) => a + (x - prumer) ** 2, 0) / v.length) || 1;
    out.push(v.map(x => (x - prumer) / sm));
  }
  return out;
}
const hranyRozdil = (a, b) => 1 - a.reduce((s, x, i) => s + x * b[i], 0) / a.length;

// Dvě skupiny vzorků (ano / ne) → { ano: true/false/null, jistota, odhad }. Když je pro tohle
// světlo naučený jen jeden stav: podobný snímek = ten stav; úplně jiný snímek = opačný,
// ale jen s `opak` a jako odhad (musí vydržet déle, viz parkZapis).
function hranyRozhodni(vektor, ano, ne, opak = false) {
  const dA = Math.min(...ano.map(v => hranyRozdil(vektor, v))), dN = Math.min(...ne.map(v => hranyRozdil(vektor, v)));
  const nejbliz = Math.max(0.001, Math.min(dA, dN));
  if (!ano.length || !ne.length) {
    if (nejbliz < 0.35) return { ano: ano.length > 0, jistota: 0.7 };
    if (opak && nejbliz > 0.6 && Number.isFinite(nejbliz)) return { ano: !ano.length, jistota: 0.4, odhad: true };
    return { ano: null, jistota: 0 };
  }
  const pomer = Math.max(0.001, dA, dN) / nejbliz;
  if (nejbliz > 0.6 || pomer < 1.3) return { ano: null, jistota: 0 };
  return { ano: dA < dN, jistota: Math.round(Math.min(1, pomer - 1) * 100) / 100 };
}
// Černobílý obraz = noční infračervené světlo kamery
function mrizkaCernobila(mrizka) {
  const m = krytRozbal(mrizka);
  return m.reduce((a, b) => a + (Math.max(...b) - Math.min(...b)) / (Math.max(...b) || 1), 0) / m.length < 0.03;
}

// Základní vzorky od uživatele (18.–22. 12. 2026), jen mřížky barev; platí pro výchozí výřez
const KRYT_ZAKLAD = (() => {
  if (process.env.BAZEN_VYREZ || process.env.KRYT_ZAKLAD === '0') return [];
  try { return require('./data/kryt-vzorky.json'); } catch { return []; }
})();
const KRYT_POLICKA = Array.from({ length: KRYT_SLOUPCU * KRYT_RADKU }, (_, i) => i)
  .filter(i => { const r = Math.floor(i / KRYT_SLOUPCU), s = i % KRYT_SLOUPCU; return r > 1 && r < KRYT_RADKU - 2 && s > 0 && s < KRYT_SLOUPCU - 2; });

// Snímek → { stav, jistota }. Noční (černobílé) snímky jen proti nočním.
function krytRozpoznej(mrizka, vzorky = [...KRYT_ZAKLAD, ...state.bazenKrytVzorky]) {
  const noc = mrizkaCernobila(mrizka), v = m => hranyVektor(m, KRYT_SLOUPCU, KRYT_POLICKA);
  const skup = st => vzorky.filter(x => x.stav === st && mrizkaCernobila(x.m) === noc).map(x => v(x.m));
  const r = hranyRozhodni(v(mrizka), skup('otevreno'), skup('zavreno'));
  return { stav: r.ano === null ? null : r.ano ? 'otevreno' : 'zavreno', jistota: r.jistota };
}

// Rozpoznání beze změny se appce posílá nejvýš jednou za 5 min (ať ví, že je čerstvé) a do
// Upstashe hned neukládá — stačí pravidelná záloha po 10 min. Šetří to limity Renderu
// (odchozí data) i Upstashe.
const ROZPOZNANI_VYSILAT_MS = 5 * 60000 - 5000;
let krytVyslano = 0, parkVyslano = 0;

// ---- Data k úpravě rozpoznávání (Log/Nastavení → Kamery → Zkopírovat) ----
// Poslední změny stavu a nejisté snímky (nejisté nejvýš jednou za půl hodiny): jen mřížka
// barev a co appka řekla. Drží se v paměti, po nasazení začíná prázdná.
const ROZPOZNANI_HISTORIE = 16, ROZPOZNANI_NEJISTE_MS = 30 * 60000;
const rozpoznaniHistorie = [], rozpoznaniNejiste = {};
function rozpoznaniPoznamenej(co, mrizka, vysledek, zmena, nejiste, now) {
  if (!zmena && !(nejiste && now - (rozpoznaniNejiste[co] || 0) >= ROZPOZNANI_NEJISTE_MS)) return;
  if (!zmena) rozpoznaniNejiste[co] = now;
  rozpoznaniHistorie.push({ co, t: now, proc: zmena ? 'zmena' : 'nejiste', vysledek, m: krytZabal(mrizka) });
  if (rozpoznaniHistorie.length > ROZPOZNANI_HISTORIE) rozpoznaniHistorie.shift();
}

// Mřížky zabalené pro zkopírování do chatu (~0,8 kB na snímek místo 2,3 kB): barvy
// zaokrouhlené na 4, tři roviny G, R−G, B−G, v rovině rozdíl od předchozího políčka,
// všechny za sebou a zlib.
function mrizkyZabal(mrizky) {
  const casti = mrizky.map(m => {
    const p = krytRozbal(m), out = Buffer.alloc(p.length * 3), q = x => Math.round(x / 4) * 4;
    for (let c = 0; c < 3; c++) {
      let pred = 0;
      p.forEach((b, i) => {
        const g = q(b[1]), v = (c === 0 ? g : q(b[c === 1 ? 0 : 2]) - g) & 255;
        out[c * p.length + i] = (v - pred) & 255;
        pred = v;
      });
    }
    return out;
  });
  return require('zlib').deflateSync(Buffer.concat(casti), { level: 9 }).toString('base64');
}

function rozpoznaniExport(now = Date.now()) {
  const kryt = state.bazenKrytVzorky, park = state.parkVzorky;
  const hist = co => rozpoznaniHistorie.filter(x => x.co === co);
  // Co by appka řekla na každý naučený snímek, kdyby ho sama neznala
  const bez = (pole, i) => pole.filter((_, j) => j !== i);
  const st = p => ({ vw: p.vw.stoji, bmw: p.bmw.stoji });
  return {
    navod: 'Data z učení kamer v appce SMGhome: podle nich uprav rozpoznávání (parkRozpoznej, krytRozpoznej na serveru). '
      + 'snimky = seznam ve stejném pořadí jako mřížky v poli mrizky; stitek zadal člověk (pravda), appka = co by řekla bez toho snímku; '
      + 'historie nemá štítek, jen co appka řekla. mrizky = base64(zlib(snímky za sebou)); snímek = 3 roviny po sirka×vyska bajtech: G, R−G, B−G (mod 256), '
      + 'v každé rovině je bajt rozdíl od předchozího políčka (mod 256), po řádcích shora.',
    vytvoreno: new Date(now).toISOString(),
    parkovani: {
      sirka: PARK_SLOUPCU, vyska: PARK_RADKU, mista: PARK_MISTA, zakladnich: PARK_ZAKLAD.length,
      ted: { vw: state.parkovani.vw, bmw: state.parkovani.bmw, kdy: state.parkovani.kdy || null },
      snimky: [...park.map((v, i) => ({ t: v.t, stitek: v.stitek, svetlo: parkSvetlo(v.m), appka: st(parkRozpoznej(krytRozbal(v.m), [...PARK_ZAKLAD, ...bez(park, i)])) })),
        ...hist('park').map(x => ({ t: x.t, historie: x.proc, svetlo: parkSvetlo(x.m), appka: x.vysledek }))],
      mrizky: mrizkyZabal([...park, ...hist('park')].map(v => v.m))
    },
    zastreseni: {
      sirka: KRYT_SLOUPCU, vyska: KRYT_RADKU, vyrez: KRYT_VYREZ,
      ted: { stav: state.bazenKryt.stav, kdy: state.bazenKryt.kdy || null },
      snimky: [...kryt.map((v, i) => ({ t: v.t, stitek: v.stav, appka: krytRozpoznej(krytRozbal(v.m), [...KRYT_ZAKLAD, ...bez(kryt, i)]).stav })),
        ...hist('kryt').map(x => ({ t: x.t, historie: x.proc, appka: x.vysledek }))],
      mrizky: mrizkyZabal([...kryt, ...hist('kryt')].map(v => v.m))
    }
  };
}
app.get('/api/kamery/uceni', (req, res) => {
  if (!requireAuth(req, res)) return;
  res.json(rozpoznaniExport());
});

// Výsledek rozpoznání: změna stavu a minuty otevřeno do dneška. Vrací, jestli se stav změnil.
function krytZapis(vysledek, now = Date.now()) {
  const k = state.bazenKryt;
  const dt = k.kdy ? Math.min(now - k.kdy, 2 * KRYT_INTERVAL_MS) : 0;
  // Nejistý snímek (třeba v noci) minuty nepřičítá — jinak by zapomenuté „otevřeno" běželo do rána
  if (k.stav === 'otevreno' && vysledek.stav !== null && dt > 0) {
    const d = pragueDateString(now);
    if (!state.bazenDnes || state.bazenDnes.d !== d) {
      state.bazenDnes = { d, vN: 0, vSum: 0, vMin: null, vMax: null, tMin: null, tMax: null };
    }
    state.bazenDnes.otevrenoMin = (state.bazenDnes.otevrenoMin || 0) + dt / 60000;
  }
  k.kdy = now;
  k.jistota = vysledek.jistota;
  if (vysledek.stav && vysledek.stav !== k.stav) {
    if (k.stav) addLog(`Bazén: zastřešení ${vysledek.stav === 'otevreno' ? 'otevřené' : 'zavřené'} (z kamery)`);
    k.stav = vysledek.stav;
    k.od = now;
    return true;
  }
  return false;
}

// Snímek z mostu, na který se čekalo — volá se z /api/kamery/most/snimek
function krytSnimek(id, jpeg, now = Date.now()) {
  if (!krytCeka || krytCeka.id !== id || now - krytCeka.od > KRYT_CEKA_MS) return false;
  if (krytCeka.stitek && !krytCeka.druhy) {
    // Učení: první snímek mohl být na cestě už před žádostí (někdo se díval) →
    // vyžádat ještě jeden. Až PO uložení tohohle snímku (setImmediate), jinak by
    // ho obsluha mostu hned přebila jako doručený a most by další neposlal.
    krytCeka.druhy = true;
    krytCeka.od = now;
    setImmediate(() => {
      kameryZajem.set(id, { t: Date.now() + 20000, n: ++kameryPoradi });
      kameryProbud();
    });
    return false;
  }
  const stitek = krytCeka.stitek;
  krytCeka = null;
  let mrizka;
  try { mrizka = krytMrizka(jpeg); } catch (err) { state.bazenKryt.chyba = 'snímek nejde přečíst'; return true; }
  state.bazenKryt.chyba = null;
  let zmena = !!stitek;
  if (stitek) {
    state.bazenKrytVzorky.push({ stav: stitek, t: now, m: krytZabal(mrizka), v: KRYT_VERZE });
    const tyhle = state.bazenKrytVzorky.filter(v => v.stav === stitek);
    if (tyhle.length > KRYT_VZORKU_MAX) state.bazenKrytVzorky.splice(state.bazenKrytVzorky.indexOf(tyhle[0]), 1);
    addLog(`Bazén: naučeno „${stitek === 'otevreno' ? 'otevřeno' : 'zavřeno'}" (${tyhle.length}. vzorek)`);
    krytZapis({ stav: stitek, jistota: 1 }, now);
  } else {
    const v = krytRozpoznej(mrizka);
    zmena = krytZapis(v, now);
    rozpoznaniPoznamenej('kryt', mrizka, v.stav, zmena, v.stav === null && state.bazenKrytVzorky.length > 0, now);
  }
  if (zmena && typeof storeUlozBrzy === 'function') storeUlozBrzy();
  if (zmena || now - krytVyslano >= ROZPOZNANI_VYSILAT_MS) {
    krytVyslano = now;
    broadcast('bazen', bazenPayload());
  }
  return true;
}

// Požádá most o jeden snímek kamery Zahrada (stejně jako divák v appce)
function krytVyfot(stitek = null, now = Date.now()) {
  const id = krytKameraId();
  if (!id || !kameryZive(now)) return false;
  // Pravidelný snímek nesmí přebít učení (čekající ani naplánované)
  if (!stitek && ((krytCeka && krytCeka.stitek && now - krytCeka.od <= KRYT_CEKA_MS) || krytUceni)) return true;
  krytCeka = { id, od: now, stitek };
  // Zájem s rezervou: most se probudí hned, snímek ale může jít pár sekund
  kameryZajem.set(id, { t: now + 20000, n: ++kameryPoradi });
  kameryProbud(now);
  return true;
}

function krytPayload(now = Date.now()) {
  const k = state.bazenKryt;
  const n = st => state.bazenKrytVzorky.filter(v => v.stav === st).length;
  return { stav: k.stav, od: k.od || null, kdy: k.kdy || null, jistota: k.jistota ?? null, chyba: k.chyba || null,
    vzorky: { otevreno: n('otevreno'), zavreno: n('zavreno') }, kamera: !!krytKameraId(),
    dnesMin: state.bazenDnes && state.bazenDnes.d === pragueDateString(now) ?Math.round(state.bazenDnes.otevrenoMin || 0) : 0 };
}

app.post('/api/bazen/kryt/uc', (req, res) => {
  if (!requireAuth(req, res)) return;
  const stav = req.body && req.body.stav;
  if (stav === 'smazat') {
    state.bazenKrytVzorky = [];
    state.bazenKryt = { stav: null, od: 0, kdy: 0 };
    addLog('Bazén: vzorky zastřešení smazané');
    broadcast('bazen', bazenPayload());
    return res.json(bazenPayload());
  }
  if (stav === 'zpet') {
    // Omyl: čekající učení se zruší; když už se vyfotilo, smaže se poslední vzorek
    // a stav se zapomene (příští snímek ho rozpozná znovu, bez toho omylu)
    if (krytUceni || (krytCeka && krytCeka.stitek)) {
      krytUceni = null;
      krytCeka = null;
      addLog('Bazén: učení zastřešení zrušené');
      return res.json({ ...bazenPayload(), zruseno: 'ceka' });
    }
    const v = state.bazenKrytVzorky;
    if (!v.length) return res.status(400).json({ error: 'Žádný vzorek není.' });
    let i = 0;
    for (let j = 1; j < v.length; j++) if (v[j].t > v[i].t) i = j;
    const [pryc] = v.splice(i, 1);
    state.bazenKryt = { ...state.bazenKryt, stav: null, od: 0 };
    addLog(`Bazén: smazán poslední vzorek „${pryc.stav === 'otevreno' ? 'otevřeno' : 'zavřeno'}"`);
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
    broadcast('bazen', bazenPayload());
    setTimeout(() => krytVyfot(), 2000);     // hned rozpoznat znovu, bez toho vzorku
    return res.json({ ...bazenPayload(), zruseno: pryc.stav });
  }
  if (stav !== 'otevreno' && stav !== 'zavreno') return res.status(400).json({ error: 'stav musí být otevreno/zavreno.' });
  if (!krytKameraId() || !kameryZive()) return res.status(503).json({ error: 'Kamera Zahrada teď není dostupná (most na NASu?).' });
  // Vyfotí se až za 30 s (zastřešení dojede, žádný starší snímek); další zmáčknutí přeplánuje
  const kdy = Date.now() + KRYT_UCENI_ODKLAD_MS;
  krytUceni = { stav, kdy };
  setTimeout(() => {
    if (!krytUceni || krytUceni.kdy !== kdy) return;
    krytUceni = null;
    krytVyfot(stav);
  }, KRYT_UCENI_ODKLAD_MS);
  res.json({ ...bazenPayload(), ceka: true, zaSekund: KRYT_UCENI_ODKLAD_MS / 1000 });
});

if (KAMERY_KLIC) scheduleEvery(() => { krytVyfot(); }, KRYT_INTERVAL_MS, 75000);

// ---------- Parkování: která auta stojí (kamera Parkování) ----------
// Stejný princip jako zastřešení: každých 30 s jeden snímek, mřížka barev přes celý
// záběr, žádná AI. Dvě místa = dva mnohoúhelníky (podíly šířky/výšky záběru podle
// snímků od uživatele 21. 12. 2026): VW vlevo vpředu (červené pole), BMW i5 vpravo
// vzadu (modré pole). Každé místo se rozpoznává zvlášť — nejbližší vzorek „auto stojí"
// vs. „místo prázdné", porovnávají se jen políčka uvnitř jeho mnohoúhelníku.
// Učení: tlačítka „Ani jedno auto" / „Obě auta" / „Jen VW" / „Jen BMW i5".
// Výsledek (state.parkovani.vw / .bmw) poslouží k řízení nabíjení VW ze zásuvky.
const PARK_KAMERA = (process.env.PARK_KAMERA || 'parkov').trim().toLowerCase();
const PARK_INTERVAL_MS = 30000;         // snímek ~100 kB z NASu, server ho hned zahodí
const PARK_SLOUPCU = 32, PARK_RADKU = 18;
const PARK_VZORKU_MAX = 12;              // na každou kombinaci (4 kombinace × ~1,7 kB)
const PARK_VERZE = 1;
const PARK_CEKA_MS = 60000;
const PARK_UCENI_ODKLAD_MS = 3000;       // auta se nehýbou, stačí chvilka
const parkPolygon = (env, vychozi) => {
  const v = String(process.env[env] || '').split(/[ ,;]+/).filter(Boolean).map(Number);
  if (v.length >= 6 && v.length % 2 === 0 && v.every(x => x >= 0 && x <= 1)) {
    const out = [];
    for (let i = 0; i < v.length; i += 2) out.push([v[i], v[i + 1]]);
    return out;
  }
  return vychozi;
};
const PARK_MISTA = {
  vw: parkPolygon('PARK_VW', [[0.07, 0.54], [0.23, 0.15], [0.80, 0.53], [0.65, 0.99], [0.38, 0.99]]),
  bmw: parkPolygon('PARK_BMW', [[0.36, 0.10], [0.45, 0.04], [0.80, 0.08], [0.84, 0.30], [0.78, 0.42], [0.60, 0.40]]),
};
const PARK_STITKY = { nic: { vw: false, bmw: false }, obe: { vw: true, bmw: true },
  vw: { vw: true, bmw: false }, bmw: { vw: false, bmw: true } };
if (!state.parkovani || typeof state.parkovani !== 'object') state.parkovani = { vw: null, bmw: null, kdy: 0 };
if (!Array.isArray(state.parkVzorky)) state.parkVzorky = [];
state.parkVzorky = state.parkVzorky.filter(v => v.v === PARK_VERZE);
let parkCeka = null, parkUceni = null;

function parkKameraId() {
  const bez = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  const k = kamerySeznam.find(x => bez(x.nazev).includes(bez(PARK_KAMERA)));
  return k ? k.id : null;
}

function bodVPolygonu(x, y, p) {
  let uvnitr = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) uvnitr = !uvnitr;
  }
  return uvnitr;
}
// Políčka mřížky, jejichž střed leží v místě
const PARK_POLICKA = Object.fromEntries(Object.entries(PARK_MISTA).map(([k, p]) => {
  const out = [];
  for (let r = 0; r < PARK_RADKU; r++) for (let s = 0; s < PARK_SLOUPCU; s++) {
    if (bodVPolygonu((s + 0.5) / PARK_SLOUPCU, (r + 0.5) / PARK_RADKU, p)) out.push(r * PARK_SLOUPCU + s);
  }
  return [k, out];
}));

// JPEG → mřížka [r, g, b] přes celý záběr
function parkMrizka(jpeg) {
  const { decode } = require('jpeg-js');
  const { width: w, height: h, data } = decode(jpeg, { useTArray: true, formatAsRGBA: false, maxResolutionInMP: 12, maxMemoryUsageInMB: 96 });
  const out = [];
  for (let r = 0; r < PARK_RADKU; r++) for (let s = 0; s < PARK_SLOUPCU; s++) {
    const x0 = Math.floor(s * w / PARK_SLOUPCU), x1 = Math.floor((s + 1) * w / PARK_SLOUPCU);
    const y0 = Math.floor(r * h / PARK_RADKU), y1 = Math.floor((r + 1) * h / PARK_RADKU);
    const krok = Math.max(1, Math.floor((x1 - x0) / 8));
    let R = 0, G = 0, B = 0, n = 0;
    for (let y = y0; y < y1; y += krok) for (let x = x0; x < x1; x += krok) {
      const i = (y * w + x) * 3;
      R += data[i]; G += data[i + 1]; B += data[i + 2]; n++;
    }
    out.push(n ? [Math.round(R / n), Math.round(G / n), Math.round(B / n)] : [0, 0, 0]);
  }
  return out;
}

// Základní vzorky od uživatele (21.–23. 12. 2026: den, svítání, noc, večer pod lampou), jen mřížky barev.
// Přidávají se k naučeným. Kdyby se kamera posunula: PARK_ZAKLAD=0 a naučit znovu.
const PARK_ZAKLAD = (() => {
  if (process.env.PARK_ZAKLAD === '0') return [];
  try { return require('./data/park-vzorky.json'); } catch { return []; }
})();
// Druh světla: 'den', nebo 'tma' = noční černobílý obraz i barevný večer pod lampou (spíná ji
// pohybové čidlo a kamera s ní přeskočí na barvu a zpátky — pozná se podle tmavé ulice vlevo
// nahoře). Porovnává se jen stejný druh. null = kamera se zrovna přepíná, snímek se nepočítá.
function parkSvetlo(mrizka) {
  const jas = krytRozbal(mrizka).map(([r, g, b]) => (r + g + b) / 3);
  if (jas.reduce((a, x) => a + x, 0) / jas.length < 45) return null;
  if (mrizkaCernobila(mrizka)) return 'tma';
  let ulice = 0;
  for (let r = 1; r <= 5; r++) for (let s = 0; s <= 4; s++) ulice += jas[r * PARK_SLOUPCU + s] / 25;
  return ulice < 60 ? 'tma' : 'den';
}

// VW stojí pokaždé o kus jinde (23. 12. o políčko výš → v noci se posunuly odlesky světlometů a
// vypadalo to jako „odjelo"), proto se jeho vzorky zkoušejí i posunuté. U BMW posun škodí.
const PARK_POSUN = { vw: 2, bmw: 0 };
const PARK_MALO_VZORKU = 2;
// Každé místo zvlášť: { stoji: true/false/null, jistota, odhad }
function parkRozpoznej(mrizka, vzorky = [...PARK_ZAKLAD, ...state.parkVzorky]) {
  const svetlo = parkSvetlo(mrizka);
  const stejne = svetlo ? vzorky.filter(v => parkSvetlo(v.m) === svetlo) : [];
  const misto = m => {
    if (!stejne.length || !PARK_POLICKA[m].length) return { stoji: null, jistota: 0 };
    const vek = v => hranyPosuny(v.m, PARK_SLOUPCU, PARK_POLICKA[m], PARK_POSUN[m]);
    const obraz = hranyVektor(mrizka, PARK_SLOUPCU, PARK_POLICKA[m]), ano = stejne.filter(v => v[m]), ne = stejne.filter(v => !v[m]);
    let r = hranyRozhodni(obraz, ano.flatMap(vek), ne.flatMap(vek), true);
    // Prázdné místo zatím ukázal jen vzorek nebo dva (noc bez VW) → co se nepodobá ani jemu, ani
    // žádnému z mnoha „stojí", se dál odhaduje jako odjezd (~5 min), jinak by zůstalo „nevím"
    if (r.ano === null && ne.length && ne.length <= PARK_MALO_VZORKU && ano.length >= 5) {
      const o = hranyRozhodni(obraz, ano.flatMap(vek), [], true);
      if (o.odhad) r = o;
    }
    return { stoji: r.ano, jistota: r.jistota, ...(r.odhad ? { odhad: true } : {}) };
  };
  return { vw: misto('vw'), bmw: misto('bmw') };
}
// Co zrovna nabíjí, to doma stojí, i kdyby obraz mátl: VW v zásuvce, i5 na wallboxu
function parkPodleNabijeni(v) {
  if (typeof vwZasuvkaW === 'function' && vwZasuvkaW() > 300) v.vw = { stoji: true, jistota: 1 };
  if (typeof wallboxWatts === 'function' && wallboxWatts() > 300) v.bmw = { stoji: true, jistota: 1 };
  return v;
}

// Změna platí až po dvou stejných snímcích (30–60 s) — projíždějící auto, člověk nebo rozsvícené
// světlo v jednom snímku stav nepřepnou. Odhad (jen „vypadá to úplně jinak") musí vydržet deset (~5 min).
// Nejistý snímek mezi nimi se přeskočí. Učení a první rozpoznání platí hned.
const PARK_POTVRDIT = 2, PARK_POTVRDIT_ODHAD = 10;
const parkKandidat = { vw: null, bmw: null };
function parkZapis(vysledek, now = Date.now(), hned = false) {
  const p = state.parkovani;
  let zmena = false;
  p.kdy = now;
  for (const m of ['vw', 'bmw']) {
    const r = vysledek[m];
    p['jistota' + m.toUpperCase()] = r.jistota;
    if (r.stoji === null) continue;
    if (r.stoji === p[m]) { parkKandidat[m] = null; continue; }
    if (!hned && (typeof p[m] === 'boolean' || r.odhad)) {
      const k = parkKandidat[m] && parkKandidat[m].stoji === r.stoji ? parkKandidat[m] : (parkKandidat[m] = { stoji: r.stoji, n: 0 });
      if (++k.n < (r.odhad ? PARK_POTVRDIT_ODHAD : PARK_POTVRDIT)) continue;
    }
    parkKandidat[m] = null;
    zmena = true;
    if (p[m] !== null) addLog(`Parkování: ${m === 'vw' ? 'VW' : 'BMW i5'} ${r.stoji ? 'přijelo' : 'odjelo'} (z kamery)`);
    p[m] = r.stoji;
    p['od' + m.toUpperCase()] = now;
  }
  return zmena;
}

// Snímek z mostu, na který se čekalo — volá se z /api/kamery/most/snimek
function parkSnimek(id, jpeg, now = Date.now()) {
  if (!parkCeka || parkCeka.id !== id || now - parkCeka.od > PARK_CEKA_MS) return false;
  if (parkCeka.stitek && !parkCeka.druhy) {
    // Učení: první snímek mohl být na cestě už dřív → vzít až další (viz krytSnimek)
    parkCeka.druhy = true;
    parkCeka.od = now;
    setImmediate(() => { kameryZajem.set(id, { t: Date.now() + 20000, n: ++kameryPoradi }); kameryProbud(); });
    return false;
  }
  const stitek = parkCeka.stitek;
  parkCeka = null;
  let mrizka;
  try { mrizka = parkMrizka(jpeg); } catch { state.parkovani.chyba = 'snímek nejde přečíst'; return true; }
  state.parkovani.chyba = null;
  let zmena = !!stitek;
  if (stitek) {
    const st = PARK_STITKY[stitek];
    state.parkVzorky.push({ stitek, ...st, t: now, m: krytZabal(mrizka), v: PARK_VERZE });
    const tyhle = state.parkVzorky.filter(v => v.stitek === stitek);
    if (tyhle.length > PARK_VZORKU_MAX) state.parkVzorky.splice(state.parkVzorky.indexOf(tyhle[0]), 1);
    addLog(`Parkování: naučeno „${PARK_NAZVY[stitek]}" (${Math.min(tyhle.length, PARK_VZORKU_MAX)}. vzorek)`);
    parkZapis({ vw: { stoji: st.vw, jistota: 1 }, bmw: { stoji: st.bmw, jistota: 1 } }, now, true);
  } else {
    const v = parkPodleNabijeni(parkRozpoznej(mrizka));
    zmena = parkZapis(v, now);
    rozpoznaniPoznamenej('park', mrizka, { vw: v.vw.stoji, bmw: v.bmw.stoji }, zmena, v.vw.stoji === null || v.bmw.stoji === null, now);
  }
  if (zmena && typeof storeUlozBrzy === 'function') storeUlozBrzy();
  if (zmena || now - parkVyslano >= ROZPOZNANI_VYSILAT_MS) {
    parkVyslano = now;
    broadcast('parkovani', parkPayload());
  }
  return true;
}
const PARK_NAZVY = { nic: 'ani jedno auto', obe: 'obě auta', vw: 'jen VW', bmw: 'jen BMW i5' };

function parkVyfot(stitek = null, now = Date.now()) {
  const id = parkKameraId();
  if (!id || !kameryZive(now)) return false;
  if (!stitek && ((parkCeka && parkCeka.stitek && now - parkCeka.od <= PARK_CEKA_MS) || parkUceni)) return true;
  parkCeka = { id, od: now, stitek };
  kameryZajem.set(id, { t: now + 20000, n: ++kameryPoradi });
  kameryProbud(now);
  return true;
}

function parkPayload() {
  const p = state.parkovani;
  const n = Object.fromEntries(Object.keys(PARK_STITKY).map(k => [k, state.parkVzorky.filter(v => v.stitek === k).length]));
  return { vw: p.vw, bmw: p.bmw, odVW: p.odVW || null, odBMW: p.odBMW || null, kdy: p.kdy || null,
    jistotaVW: p.jistotaVW ?? null, jistotaBMW: p.jistotaBMW ?? null, chyba: p.chyba || null,
    vzorky: n, kamera: !!parkKameraId(), ceka: !!(parkUceni || (parkCeka && parkCeka.stitek)) };
}

app.post('/api/parkovani/uc', (req, res) => {
  if (!requireAuth(req, res)) return;
  const stitek = req.body && req.body.stitek;
  if (stitek === 'smazat') {
    state.parkVzorky = [];
    state.parkovani = { vw: null, bmw: null, kdy: 0 };
    addLog('Parkování: vzorky smazané');
    broadcast('parkovani', parkPayload());
    return res.json(parkPayload());
  }
  if (stitek === 'zpet') {
    if (parkUceni || (parkCeka && parkCeka.stitek)) {
      parkUceni = null; parkCeka = null;
      return res.json({ ...parkPayload(), zruseno: 'ceka' });
    }
    const v = state.parkVzorky;
    if (!v.length) return res.status(400).json({ error: 'Žádný vzorek není.' });
    let i = 0;
    for (let j = 1; j < v.length; j++) if (v[j].t > v[i].t) i = j;
    const [pryc] = v.splice(i, 1);
    state.parkovani = { ...state.parkovani, vw: null, bmw: null };
    addLog(`Parkování: smazán poslední vzorek „${PARK_NAZVY[pryc.stitek] || pryc.stitek}"`);
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
    broadcast('parkovani', parkPayload());
    setTimeout(() => parkVyfot(), 2000);
    return res.json({ ...parkPayload(), zruseno: pryc.stitek });
  }
  if (!PARK_STITKY[stitek]) return res.status(400).json({ error: 'stitek musí být nic/obe/vw/bmw.' });
  if (!parkKameraId() || !kameryZive()) return res.status(503).json({ error: 'Kamera Parkování teď není dostupná (most na NASu?).' });
  const kdy = Date.now() + PARK_UCENI_ODKLAD_MS;
  parkUceni = { stitek, kdy };
  setTimeout(() => {
    if (!parkUceni || parkUceni.kdy !== kdy) return;
    parkUceni = null;
    parkVyfot(stitek);
  }, PARK_UCENI_ODKLAD_MS);
  res.json({ ...parkPayload(), ceka: true, zaSekund: PARK_UCENI_ODKLAD_MS / 1000 });
});

if (KAMERY_KLIC) scheduleEvery(() => { parkVyfot(); }, PARK_INTERVAL_MS, 135000);

// ---------- Log problémů: co zrovna nejde ----------
// Hlášky o chybách se na kartách neukazují (přání uživatele 22. 12. 2026) — karta řekne
// jen „offline" a důvod je tady. Jednou za minutu se projdou stavy všech napojení.
function problemyZeStavu(now = Date.now()) {
  const st = k => (state[k] && state[k].error) || null;
  const tuya = st('heatpump');
  // [klíč, zdroj, co nejde (null = v pořádku)]
  const stavy = [
    ['stav:wallbox', 'Wallbox', wallboxEnabled ? st('wallbox') : null],
    ['stav:infigy', 'Infigy', st('infigy')],
    ['stav:klima', 'Klimatizace (Panasonic)', st('aircon')],
    ['stav:huum', 'Sauna HUUM', st('huum')],
    ['stav:sauna', 'Měřák sauny', st('sauna')],
    // Odpovědi Tuyi si s podrobnostmi zapisuje tuyaFetch; tady jen výpadek spojení
    ['stav:tuya', 'Tuya (bazén)', tuya && !/^Tuya/.test(tuya) ? tuya : null],
    ['log:Kalendář', 'Kalendář (iCloud)', state.calendar && state.calendar.error],
    ['stav:sekacka', 'Sekačka (Anthbot)', state.sekacka && state.sekacka.potiz],
    ['stav:bmw', 'BMW CarData', bmwPrihlasen() ? bmwChyba : null],
    ['stav:vw', 'VW (most na NASu)', autoStav && autoStav.chyba],
    // Mosty na NASu: ozval se od startu serveru a teď mlčí
    ['most:vysavac', 'Vysavač', vysavacKdy && !vysavacZive(now) ? 'most na NASu (vysavac-most.js) se neozývá' : null],
    ['most:zavlaha', 'Závlaha', zavlahaKdy && !zavlahaZive(now) ? 'most na NASu (zavlaha-most.js) se neozývá' : null],
    ['most:vw', 'VW', autoKdy && !autoZive(now) ? 'most na NASu (auto-most.js) se neozývá' : null],
    ['most:kamery', 'Kamery', kameryMostKdy && !kameryZive(now) ? 'most na NASu (kamery-most.js) se neozývá' : null]
  ];
  for (const [klic, zdroj, zprava] of stavy) {
    if (zprava) problem(klic, { zdroj, zprava }, now); else problemOk(klic, now);
  }
}
scheduleEvery(() => { problemyZeStavu(); }, 60000, 60000);

// ---------- Log problémů: čtení a mazání z appky ----------
app.get('/api/problemy', (req, res) => {
  if (!requireAuth(req, res)) return;
  res.json({ problemy: [...(state.problemy || [])].sort((a, b) => (b.kdy || 0) - (a.kdy || 0)) });
});
// „Aktualizovat": znovu projde stavy a vyřešené řádky zahodí. Jednorázové chyby z logu
// (nepovedené přepnutí ap.) se samy vyřešit nemůžou — zmizí, když jsou starší než hodina
// a nejde o výpadek, který pořád trvá.
function problemyAktualizuj(now = Date.now()) {
  problemyZeStavu(now);
  const zdroje = outageSources().filter(s => s.on);
  const klic = s => ('log:' + s.label).slice(0, 44);
  for (const s of zdroje) if (!s.badSince) problemOk(klic(s), now);
  const trva = new Set(zdroje.filter(s => s.badSince).map(klic));
  if (state.calendar && state.calendar.error) trva.add('log:Kalendář');
  state.problemy = (state.problemy || []).filter(p => !p.vyreseno
    && !(p.klic.startsWith('log:') && !trva.has(p.klic) && now - (p.kdy || 0) > 3600000));
}
app.post('/api/problemy/aktualizovat', (req, res) => {
  if (!requireAuth(req, res)) return;
  problemyAktualizuj();
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  res.json({ problemy: [...state.problemy].sort((a, b) => (b.kdy || 0) - (a.kdy || 0)) });
});
app.post('/api/problemy/smazat', (req, res) => {
  if (!requireAuth(req, res)) return;
  const klic = req.body && req.body.klic;
  state.problemy = typeof klic === 'string' ? (state.problemy || []).filter(p => p.klic !== klic) : [];
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  res.json({ problemy: state.problemy });
});

// ---------- Zásuvka VW podle parkování ----------
// Zapne se s příjezdem VW (kamera Parkování), vypne 30 min po odjezdu. Při nejistotě radši
// zapnuto: zbytečně zapnutá zásuvka nevadí, vypnutá by nechala auto nenabité. Proto se nevypíná,
// když zásuvka bere proud, a bez kamery (hodinu žádný snímek) se zapne.
// Povel se dává jen při změně a opakuje se, dokud ho zásuvka nepotvrdí (slabá Wi-Fi). Kdo ji
// potom přepne ručně v aplikaci Shelly, tomu se do toho do dalšího příjezdu/odjezdu nesahá.
const VW_ZAS_ODJEZD_MS = 30 * 60000, VW_ZAS_SLEPA_MS = 60 * 60000, VW_ZAS_ZNOVU_MS = 3 * 60000, VW_ZAS_VAROVAT_MS = 30 * 60000;
let vwZasPovelKdy = 0, vwZasBezi = false, vwZasVarovano = false;
// true = má být zapnutá, false = vypnutá, null = nechat, jak je
function vwZasCil(now = Date.now()) {
  const p = state.parkovani;
  if (!p || !p.kdy) return null;
  if (now - p.kdy > VW_ZAS_SLEPA_MS) return true;
  if (p.vw === true) return true;
  if (p.vw !== false || (vwZasuvkaW() || 0) > 0) return null;
  return p.odVW && now - p.odVW >= VW_ZAS_ODJEZD_MS ? false : null;
}
async function vwZasRizeni(now = Date.now()) {
  if (vwZasBezi || !autoRunning()) return;
  const cil = vwZasCil(now);
  if (cil === null) return;
  if (!state.vwZasAuto || state.vwZasAuto.cil !== cil) {
    state.vwZasAuto = { cil, od: now, hotovo: false };
    vwZasPovelKdy = 0;
    vwZasVarovano = false;
  }
  const a = state.vwZasAuto, z = state.vwZasuvka;
  if (a.hotovo) return;
  const cteni = z && z.online !== false ? Date.parse(z.fetchedAt) : NaN;
  // Potvrzeno až čtením po povelu (nebo už v tom stavu je a čtení je čerstvé)
  if (z && z.zapnuto === cil && cteni > vwZasPovelKdy && now - cteni < 5 * 60000) {
    a.hotovo = true;
    problemOk('vw-zasuvka', now);
    return;
  }
  if (cil && !vwZasVarovano && state.parkovani.vw === true && now - a.od >= VW_ZAS_VAROVAT_MS) {
    vwZasVarovano = true;
    sendPushToAll('🔌 Zásuvka VW se nezapnula', 'VW stojí doma, ale zásuvka na povel neodpovídá.');
  }
  if (now - vwZasPovelKdy < VW_ZAS_ZNOVU_MS) return;
  const poprve = !vwZasPovelKdy;
  vwZasPovelKdy = now;
  vwZasBezi = true;
  try {
    if (poprve) addLog(`Zásuvka VW: ${cil ? 'zapíná se' : 'vypíná se (30 min po odjezdu VW)'}`);
    await vwZasPrepni(cil);
  } catch (err) {
    problem('vw-zasuvka', { zdroj: 'Zásuvka VW', zprava: `${cil ? 'zapnutí' : 'vypnutí'} se nepovedlo: ${err.message}` }, now);
  } finally { vwZasBezi = false; }
}
// Povel zásuvce; semafor v appce se přebarví hned, skutečnost potvrdí příští čtení
async function vwZasPrepni(zap) {
  await setShellyState(VW_ZASUVKA_SERVER_URI, VW_ZASUVKA_DEVICE_ID, zap ? 'on' : 'off');
  state.vwZasuvka = { ...(state.vwZasuvka || {}), zapnuto: zap };
  broadcast('vwZasuvka', { vwZasuvka: vwZasuvkaPayload(), point: null });
}
scheduleEvery(() => { vwZasRizeni().catch(() => {}); }, 60000, 95000);

// Semafor u VW v appce: ruční přepnutí. Platí do dalšího příjezdu nebo 30 min po odjezdu —
// rozdělaný povel automatiky se tím ruší.
app.post('/api/vw-zasuvka/set', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const zap = req.body && req.body.zapnuto;
  if (typeof zap !== 'boolean') return res.status(400).json({ error: 'zapnuto musí být true/false.' });
  try { await vwZasPrepni(zap); }
  catch (err) { return res.status(err.status || 502).json({ error: err.message }); }
  const cil = vwZasCil();
  state.vwZasAuto = { ...(state.vwZasAuto || { od: Date.now() }), ...(cil === null ? {} : { cil }), hotovo: true };
  problemOk('vw-zasuvka');
  addLog(`Zásuvka VW: ručně ${zap ? 'zapnutá' : 'vypnutá'}`);
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  res.json({ vwZasuvka: vwZasuvkaPayload() });
});

// ---------- Závlaha Rain Bird (most na NASu) ----------
// Ovladač ESP-TM2 mluví jen po domácí síti a jen šifrovaně, takže appka na
// Renderu na něj nevidí. Prostředníkem je skript na NASu (public/nas/zavlaha-most.js).
// Spojení navazuje VŽDYCKY on: nic se doma neotevírá do internetu a heslo k závlaze
// zůstává na NASu.
//
// Jedno volání dělá obojí — most pošle, jak to doma vypadá, a rovnou si odveze,
// co se má udělat. Fronta je proto krátká a povel v ní nesmí zestárnout: kdyby
// si most došel pro půl hodiny starý povel, pustil by zónu, na kterou už nikdo
// nečeká. Když se most delší dobu neozve, appka to přizná místo toho, aby
// ukazovala starý stav jako živý.
//
// Rozvrh závlahy zůstává v ovladači Rain Bird. Ten jede i bez NASu a bez Renderu,
// a to je u zavlažování to podstatnější — appka umí stav ukázat a ručně přihodit
// jednu zónu navíc.

const ZAVLAHA_ZON_MAX = 32;
const ZAVLAHA_MINUT_MAX = 120;
const ZAVLAHA_TICHO_MS = 3 * 60 * 1000;      // déle mlčící most bereme jako odpojený
const ZAVLAHA_UKOL_PLATI_MS = 2 * 60 * 1000; // starší povel se zahodí, ať nepřekvapí
const ZAVLAHA_FRONTA_MAX = 5;
const ZAVLAHA_DNU_MAX = 7;
// Delší mezera mezi hlášeními znamená výpadek mostu nebo restart Renderu. Ten
// čas nikdo neměřil, takže se do součtů nesmí domyslet — osminásobek intervalu.
const ZAVLAHA_MEZERA_MAX_MS = 2 * 60 * 1000;

// Osmá zóna v ovladači je, ale není do ničeho zapojená. Schovat jde kterákoli
// a stejně tak ji vrátit — příště na to nebude potřeba nasazení.
const ZAVLAHA_SKRYTE_VYCHOZI = [8];

// Řada zón: pustí se jedna, po doběhnutí další. Ovladač umí povel „zařaď zónu
// do fronty" (0x4B), jenže jestli ho ESP-TM2 sní, se odsud neověří — kdyby ne,
// tiše by se zalila jen první zóna. Řadu proto drží server: je to testovatelné
// a předvídatelné, jen to potřebuje živý most.
const ZAVLAHA_SERIE_MAX = 12;           // kroků v jedné řadě
const ZAVLAHA_SERIE_MINUT_MAX = 360;    // součet minut, ať se nedá spustit půldenní zálivka
// Most se ozývá po patnácti vteřinách a ovladač chvíli trvá, než ventil otevře.
// Bez tohohle odkladu by řada usoudila „zóna neběží, je hotovo" dřív, než se
// vůbec stihla rozběhnout, a proletěla by všemi zónami za pár vteřin.
const ZAVLAHA_ROZJEZD_MS = 90 * 1000;
const ZAVLAHA_PLAN_TIK_MS = 60 * 1000;

// Zóny podle toho, co doopravdy zalévají. Jde přejmenovat v appce; tohle je jen
// první nástřel, ať se nezačíná osmi „Zónami N".
const ZAVLAHA_NAZVY_VYCHOZI = {
  1: 'Trávník dole',
  2: 'Trávník nahoře A',
  3: 'Trávník nahoře B',
  4: 'Trávník vzadu',
  5: 'Kapka záhon zahrada',
  6: 'Kapka záhon před domem',
  7: 'Dopouštění retenčky'
};

let zavlahaStav = null;    // poslední hlášení mostu
let zavlahaKdy = 0;        // kdy dorazilo
let zavlahaFronta = [];    // co si most odveze při nejbližším ozvání
let zavlahaNazvy = { ...ZAVLAHA_NAZVY_VYCHOZI };
let zavlahaSkryte = [...ZAVLAHA_SKRYTE_VYCHOZI];
let zavlahaVolbaMinut = {};   // zóna → kolik minut se u ní posílalo naposledy
let zavlahaPlan = null;       // rozjetá řada: { kroky, index, zacatek, doKdy }

function zavlahaZive(at = Date.now()) {
  return zavlahaKdy > 0 && at - zavlahaKdy < ZAVLAHA_TICHO_MS;
}

function zavlahaNazev(zona) {
  return zavlahaNazvy[zona] || `Zóna ${zona}`;
}

function zavlahaPayload() {
  return {
    stav: zavlahaStav,
    kdy: zavlahaKdy,
    zive: zavlahaZive(),
    nazvy: zavlahaNazvy,
    skryte: zavlahaSkryte,
    minuty: zavlahaVolbaMinut,
    plan: zavlahaPlanPayload(),
    dny: state.zavlahaDny,
    ceka: zavlahaFronta.length,
    minutMax: ZAVLAHA_MINUT_MAX
  };
}

function zavlahaPosli() {
  broadcast('zavlaha', { zavlaha: zavlahaPayload() });
}

function zavlahaCisloZony(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= ZAVLAHA_ZON_MAX ? n : null;
}

function zavlahaMinuty(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= ZAVLAHA_MINUT_MAX ? n : null;
}

// Z hlášení mostu se bere jen to, čemu rozumíme, a v rozsahu, který dává smysl.
// Bez seznamu zón není stav k ničemu — to není hlášení, to je šum.
function zavlahaOcisti(t) {
  if (!t || typeof t !== 'object') return null;
  const zony = zavlahaZony(t.zony);
  if (!zony.length) return null;
  const odklad = Number(t.odklad);
  return {
    model: typeof t.model === 'string' ? t.model.slice(0, 40) : '',
    zony,
    bezi: zavlahaZony(t.bezi),
    zavlazuje: !!t.zavlazuje,
    destak: !!t.destak,
    odklad: Number.isInteger(odklad) && odklad >= 0 && odklad <= 14 ? odklad : 0
  };
}

function zavlahaZony(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    const n = zavlahaCisloZony(x);
    if (n !== null && !out.includes(n)) out.push(n);
  }
  return out.sort((a, b) => a - b).slice(0, ZAVLAHA_ZON_MAX);
}

// Stop ruší i to, co ještě čeká ve frontě. Jinak by se hned po zastavení rozjela
// zóna, kterou si člověk objednal o vteřinu dřív, a vypadalo by to, že stop nefunguje.
function zavlahaZarad(ukol) {
  if (ukol.typ === 'stop') zavlahaFronta = [];
  zavlahaFronta.push({ ...ukol, at: Date.now() });
  if (zavlahaFronta.length > ZAVLAHA_FRONTA_MAX) {
    zavlahaFronta = zavlahaFronta.slice(-ZAVLAHA_FRONTA_MAX);
  }
  zavlahaPosli();
}

function zavlahaVyzvedni(at = Date.now()) {
  const ukoly = zavlahaFronta.filter(u => at - u.at < ZAVLAHA_UKOL_PLATI_MS);
  zavlahaFronta = [];
  return ukoly;
}

function zavlahaSkryta(zona) {
  return zavlahaSkryte.includes(zona);
}

// Schování je jen o tom, co se dá pustit. Kdyby schovaná zóna přesto běžela
// (rozvrh je v ovladači a ten o našem schování neví), stav i historie ji ukážou
// dál — appka nesmí tvrdit, že neteče voda, když teče.
function zavlahaSchovej(vstup, skryt) {
  const zona = zavlahaCisloZony(vstup);
  if (zona === null) return false;
  const uz = zavlahaSkryta(zona);
  if (uz === !!skryt) return false;
  zavlahaSkryte = skryt
    ? [...zavlahaSkryte, zona].sort((a, b) => a - b)
    : zavlahaSkryte.filter(z => z !== zona);
  return true;
}

function zavlahaSeznam(zony) {
  return zony.map(z => zavlahaNazev(z)).join(', ');
}

// Kolik která zóna běžela. Most hlásí každých pár vteřin, kdo běží; server umí
// připsat jen uplynulý čas zónám z hlášení PŘEDCHOZÍHO — to je jediné období,
// o kterém něco ví. Den se bere podle okamžiku hlášení: přes půlnoc spadne na
// špatnou stranu nanejvýš dvouminutový kus a dělit kvůli tomu interval by
// přidalo víc složitosti než přesnosti.
function zavlahaZapisBeh(at = Date.now()) {
  if (!zavlahaStav || !zavlahaKdy) return 0;
  const dt = at - zavlahaKdy;
  if (!(dt > 0) || dt > ZAVLAHA_MEZERA_MAX_MS) return 0;
  if (!zavlahaStav.bezi.length) return 0;
  const d = pragueDateString(at);
  let rec = state.zavlahaDny.find(r => r.d === d);
  if (!rec) { rec = { d, zony: {} }; state.zavlahaDny.push(rec); }
  for (const zona of zavlahaStav.bezi) {
    rec.zony[zona] = (rec.zony[zona] || 0) + dt;
  }
  if (state.zavlahaDny.length > ZAVLAHA_DNU_MAX) {
    state.zavlahaDny.sort((a, b) => a.d.localeCompare(b.d));
    state.zavlahaDny = state.zavlahaDny.slice(-ZAVLAHA_DNU_MAX);
  }
  return dt;
}

// Most se ozývá po pár vteřinách, takže se do logu smí jen to, co se změnilo.
function zavlahaZmena(stary, novy) {
  if (!stary) return `Závlaha: most na NASu se ozval (${novy.model || 'ovladač'}, zón ${novy.zony.length})`;
  const predtim = stary.bezi.join(','), ted = novy.bezi.join(',');
  if (predtim !== ted) {
    return novy.bezi.length ? `Závlaha: běží ${zavlahaSeznam(novy.bezi)}` : 'Závlaha: doběhlo';
  }
  if (stary.destak !== novy.destak) {
    return novy.destak ? 'Závlaha: dešťové čidlo hlásí déšť' : 'Závlaha: dešťové čidlo je suché';
  }
  if (stary.zavlazuje !== novy.zavlazuje) {
    return novy.zavlazuje ? 'Závlaha: zavlažování zapnuto' : 'Závlaha: zavlažování vypnuto';
  }
  return '';
}

function zavlahaPlanPayload(at = Date.now()) {
  if (!zavlahaPlan) return null;
  const krok = zavlahaPlan.kroky[zavlahaPlan.index];
  return {
    kroky: zavlahaPlan.kroky,
    index: zavlahaPlan.index,
    zona: krok.zona,
    minut: krok.minut,
    doKdy: zavlahaPlan.doKdy,
    zbyva: Math.max(0, zavlahaPlan.doKdy - at)
  };
}

// Kroky z appky: pořadí se zachovává, protože v něm je smysl (napřed trávník,
// pak kapka). Zóna se smí opakovat, jen se hlídá délka celé řady.
function zavlahaKroky(vstup) {
  if (!Array.isArray(vstup) || !vstup.length) return { chyba: 'Chybí zóny.' };
  if (vstup.length > ZAVLAHA_SERIE_MAX) return { chyba: `Najednou jde spustit nejvýš ${ZAVLAHA_SERIE_MAX} zón.` };
  const kroky = [];
  let celkem = 0;
  for (const k of vstup) {
    const zona = zavlahaCisloZony(k && k.zona);
    const minut = zavlahaMinuty(k && k.minut);
    if (zona === null) return { chyba: 'Neznámá zóna.' };
    if (minut === null) return { chyba: `Minuty musí být 1 až ${ZAVLAHA_MINUT_MAX}.` };
    if (zavlahaSkryta(zona)) return { chyba: `${zavlahaNazev(zona)} je schovaná.` };
    kroky.push({ zona, minut });
    celkem += minut;
  }
  if (celkem > ZAVLAHA_SERIE_MINUT_MAX) {
    return { chyba: `Celá řada smí trvat nejvýš ${ZAVLAHA_SERIE_MINUT_MAX} min, tahle má ${celkem}.` };
  }
  return { kroky, celkem };
}

function zavlahaZapamatujMinuty(kroky) {
  for (const k of kroky) zavlahaVolbaMinut[k.zona] = k.minut;
}

function zavlahaPlanKrok(at) {
  const krok = zavlahaPlan.kroky[zavlahaPlan.index];
  zavlahaPlan.zacatek = at;
  zavlahaPlan.doKdy = at + krok.minut * 60000;
  zavlahaZarad({ typ: 'spust', zona: krok.zona, minut: krok.minut });
  return krok;
}

function zavlahaPlanStart(kroky, at = Date.now()) {
  zavlahaPlan = { kroky, index: 0, zacatek: at, doKdy: at };
  return zavlahaPlanKrok(at);
}

function zavlahaPlanZrus(duvod) {
  if (!zavlahaPlan) return '';
  zavlahaPlan = null;
  return duvod;
}

// Posun řady. Krok je hotový, když uplynul jeho čas, nebo když zóna neběží
// a od jejího spuštění je víc než rozjezdový odklad.
function zavlahaPlanTik(at = Date.now()) {
  if (!zavlahaPlan) return '';
  const krok = zavlahaPlan.kroky[zavlahaPlan.index];
  const bezi = !!(zavlahaStav && zavlahaStav.bezi.includes(krok.zona));
  const hotovo = at >= zavlahaPlan.doKdy || (!bezi && at - zavlahaPlan.zacatek > ZAVLAHA_ROZJEZD_MS);
  if (!hotovo) return '';
  if (zavlahaPlan.index + 1 >= zavlahaPlan.kroky.length) {
    zavlahaPlan = null;
    return 'Závlaha: řada dozalévala';
  }
  zavlahaPlan.index++;
  const dalsi = zavlahaPlanKrok(at);
  return `Závlaha: řada pokračuje — ${zavlahaNazev(dalsi.zona)} na ${dalsi.minut} min`;
}

// Bez mostu se nedá nic spustit a řada, která by se probrala za dvě hodiny,
// by zalévala v noci. Radši ji zrušit a říct to.
function zavlahaPlanHlidej() {
  if (!zavlahaPlan || zavlahaZive()) return;
  addLog('Závlaha: most se neozývá — řada zrušena', 'error');
  zavlahaPlanZrus('ticho');
  zavlahaPosli();
}

// Most se hlásí sem: pošle stav, odveze si úkoly. Zámek ovládání se tu neuplatňuje —
// je to hlášení stroje z domácí sítě, stejně jako /api/sauna/active ze Shelly.
app.post('/api/zavlaha/stav', (req, res) => {
  const stav = zavlahaOcisti(req.body);
  if (!stav) return res.status(400).json({ error: 'Chybí seznam zón.' });
  const hlaska = zavlahaZmena(zavlahaStav, stav);
  const bylTicho = !zavlahaZive();
  const ted = Date.now();
  zavlahaZapisBeh(ted);   // musí být PŘED přepsáním, počítá se z minulého hlášení
  zavlahaStav = stav;
  zavlahaKdy = ted;
  if (hlaska) addLogDen('zavlaha', hlaska);
  else if (bylTicho) addLogDen('zavlaha', 'Závlaha: most na NASu se zase ozývá');
  const posun = zavlahaPlanTik(ted);
  if (posun) addLogDen('zavlaha', posun);
  const ukoly = zavlahaVyzvedni();
  zavlahaPosli();
  res.json({ ok: true, ukoly });
});

app.post('/api/zavlaha/spust', (req, res) => {
  if (!requireAuth(req, res)) return;
  const zona = zavlahaCisloZony(req.body && req.body.zona);
  const minut = zavlahaMinuty(req.body && req.body.minut);
  if (zona === null) return res.status(400).json({ error: 'Neznámá zóna.' });
  if (minut === null) return res.status(400).json({ error: `Minuty musí být 1 až ${ZAVLAHA_MINUT_MAX}.` });
  // Bez tohohle by schování zónu jen přestalo kreslit, ale povel by prošel dál
  if (zavlahaSkryta(zona)) return res.status(400).json({ error: `${zavlahaNazev(zona)} je schovaná.` });
  if (!zavlahaZive()) return res.status(503).json({ error: 'Most na NASu se neozývá — závlahu teď ovládat nejde.' });
  zavlahaZapamatujMinuty([{ zona, minut }]);
  zavlahaZarad({ typ: 'spust', zona, minut });
  addLogDen('zavlaha', `Závlaha: ${zavlahaNazev(zona)} na ${minut} min (ručně)`);
  res.json({ success: true, message: `${zavlahaNazev(zona)}: pouštím na ${minut} min.` });
});

app.post('/api/zavlaha/serie', (req, res) => {
  if (!requireAuth(req, res)) return;
  const { kroky, celkem, chyba } = zavlahaKroky(req.body && req.body.kroky);
  if (chyba) return res.status(400).json({ error: chyba });
  if (!zavlahaZive()) return res.status(503).json({ error: 'Most na NASu se neozývá — závlahu teď ovládat nejde.' });
  zavlahaZapamatujMinuty(kroky);
  const prvni = zavlahaPlanStart(kroky);
  addLogDen('zavlaha', `Závlaha: řada ${kroky.length} zón na ${celkem} min — začíná ${zavlahaNazev(prvni.zona)}`);
  res.json({
    success: true,
    message: `Řada běží: ${zavlahaSeznam(kroky.map(k => k.zona))}.`,
    plan: zavlahaPlanPayload()
  });
});

app.post('/api/zavlaha/stop', (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!zavlahaZive()) return res.status(503).json({ error: 'Most na NASu se neozývá — závlahu teď ovládat nejde.' });
  zavlahaZarad({ typ: 'stop' });
  addLogDen('zavlaha', zavlahaPlanZrus('Závlaha: řada zrušena (ručně)') || 'Závlaha: zastavit všechno (ručně)');
  res.json({ success: true, message: 'Zastavuji závlahu.' });
});

// Přejmenování zón. Prázdné jméno zónu vrátí na „Zóna N", ne že by ji smazalo.
function zavlahaPrejmenuj(vstup) {
  if (!vstup || typeof vstup !== 'object') return false;
  let zmena = false;
  for (const [klic, hodnota] of Object.entries(vstup)) {
    const zona = zavlahaCisloZony(klic);
    if (zona === null) continue;
    const jmeno = String(hodnota == null ? '' : hodnota).trim().slice(0, 30);
    if (jmeno) {
      if (zavlahaNazvy[zona] !== jmeno) zmena = true;
      zavlahaNazvy[zona] = jmeno;
    } else if (zavlahaNazvy[zona] !== undefined) {
      delete zavlahaNazvy[zona];
      zmena = true;
    }
  }
  return zmena;
}

app.post('/api/zavlaha/skryt', (req, res) => {
  if (!requireAuth(req, res)) return;
  const zona = zavlahaCisloZony(req.body && req.body.zona);
  if (zona === null) return res.status(400).json({ error: 'Neznámá zóna.' });
  const skryt = !!(req.body && req.body.skryt);
  if (!zavlahaSchovej(zona, skryt)) {
    return res.status(400).json({ error: skryt ? 'Zóna je už schovaná.' : 'Zóna schovaná není.' });
  }
  zavlahaPosli();
  res.json({ success: true, skryte: zavlahaSkryte });
});

app.post('/api/zavlaha/nazvy', (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!zavlahaPrejmenuj(req.body && req.body.nazvy)) {
    return res.status(400).json({ error: 'Nic k přejmenování.' });
  }
  zavlahaPosli();
  res.json({ success: true, nazvy: zavlahaNazvy });
});

// Jména i schované zóny jsou ruční nastavení. Obnova je bere obojí najednou —
// je to jedno nastavení zón, jen ve dvou polích.
app.post('/api/zavlaha/zony/restore', (req, res) => {
  const telo = req.body || {};
  let zmena = zavlahaPrejmenuj(telo.nazvy);
  if (Array.isArray(telo.skryte)) {
    const chtene = zavlahaZony(telo.skryte);
    for (const zona of chtene) if (zavlahaSchovej(zona, true)) zmena = true;
    for (const zona of [...zavlahaSkryte]) {
      if (!chtene.includes(zona) && zavlahaSchovej(zona, false)) zmena = true;
    }
  }
  if (telo.minuty && typeof telo.minuty === 'object') {
    for (const [klic, hodnota] of Object.entries(telo.minuty)) {
      const zona = zavlahaCisloZony(klic);
      const minut = zavlahaMinuty(hodnota);
      if (zona === null || minut === null) continue;
      if (zavlahaVolbaMinut[zona] !== minut) { zavlahaVolbaMinut[zona] = minut; zmena = true; }
    }
  }
  if (zmena) zavlahaPosli();
  res.json({ ok: true, nazvy: zavlahaNazvy, skryte: zavlahaSkryte, minuty: zavlahaVolbaMinut });
});

// Obnova naměřených časů po deployi — stejný princip jako u sauny: vyšší
// hodnota vyhrává. Server po restartu začíná od nuly, telefon má nastřádáno.
app.post('/api/zavlaha/dny/restore', (req, res) => {
  const dny = req.body && Array.isArray(req.body.dny) ? req.body.dny : null;
  if (!dny) return res.status(400).json({ error: 'Chybí dny.' });
  const dnes = pragueDateString();
  let zmena = false;
  for (const inc of dny.slice(-ZAVLAHA_DNU_MAX)) {
    if (!inc || typeof inc.d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(inc.d)) continue;
    if (inc.d > dnes || !inc.zony || typeof inc.zony !== 'object') continue;
    let rec = state.zavlahaDny.find(r => r.d === inc.d);
    for (const [klic, hodnota] of Object.entries(inc.zony)) {
      const zona = zavlahaCisloZony(klic);
      const ms = Number(hodnota);
      if (zona === null || !Number.isFinite(ms) || ms <= 0 || ms > 24 * 3600000) continue;
      if (!rec) { rec = { d: inc.d, zony: {} }; state.zavlahaDny.push(rec); zmena = true; }
      if (ms > (rec.zony[zona] || 0)) { rec.zony[zona] = ms; zmena = true; }
    }
  }
  if (zmena) {
    state.zavlahaDny.sort((a, b) => a.d.localeCompare(b.d));
    state.zavlahaDny = state.zavlahaDny.slice(-ZAVLAHA_DNU_MAX);
    zavlahaPosli();
  }
  res.json({ ok: true, dny: state.zavlahaDny.length });
});

// ---------- Vysavač Xiaomi (most na NASu) ----------
// Xiaomi X20+ jde ovládat jen přes cloud Xiaomi a přihlásit se do něj z Renderu
// nejde (captcha / SMS z datového centra). Přihlášení proto drží most na NASu
// (public/nas/vysavac-most.js): čte stav z cloudu, posílá ho sem a odváží si
// frontu povelů. Stejný princip jako závlaha.
const VYSAVAC_TICHO_MS = 3 * 60 * 1000;       // déle mlčící most bereme jako odpojený
const VYSAVAC_UKOL_PLATI_MS = 2 * 60 * 1000;  // starší povel se zahodí, ať nepřekvapí
const VYSAVAC_FRONTA_MAX = 5;
const VYSAVAC_MISTNOSTI_MAX = 60;
const VYSAVAC_TYPY = ['uklid', 'stop', 'dok', 'mistnosti'];
const VYSAVAC_POPIS_TYPU = { uklid: 'vysát vše', stop: 'zastavit', dok: 'do doku', mistnosti: 'vysát místnosti' };

let vysavacStav = null;    // poslední hlášení mostu (očištěné)
let vysavacKdy = 0;        // kdy dorazilo
let vysavacFronta = [];    // co si most odveze při nejbližším ozvání

function vysavacZive(at = Date.now()) {
  return vysavacKdy > 0 && at - vysavacKdy < VYSAVAC_TICHO_MS;
}

function vysavacPayload() {
  return { stav: vysavacStav, kdy: vysavacKdy || null, zive: vysavacZive(), cekaPovelu: vysavacFronta.length };
}

function vysavacPosli() {
  broadcast('vysavac', { vysavac: vysavacPayload() });
}

// Z mostu se bere jen to, co má tvar — cokoli dalšího se zahodí
function vysavacOcisti(t) {
  if (!t || typeof t !== 'object') return null;
  const cislo = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);
  const text = (v, max = 80) => (typeof v === 'string' ? v.slice(0, max) : null);
  const dvojice = v => (v && typeof v === 'object' ? { kod: cislo(v.kod, -1e6, 1e6), popis: text(v.popis) } : { kod: null, popis: null });
  const mistnosti = Array.isArray(t.mistnosti) ? t.mistnosti
    .filter(m => m && (typeof m.id === 'string' || typeof m.id === 'number') && typeof m.jmeno === 'string')
    .slice(0, VYSAVAC_MISTNOSTI_MAX)
    .map(m => ({ id: String(m.id).slice(0, 24), jmeno: m.jmeno.slice(0, 40) })) : [];
  return {
    relaceVyprsela: t.relaceVyprsela === true,
    chyba: text(t.chyba, 200),
    status: dvojice(t.status),
    porucha: dvojice(t.porucha),
    uloha: dvojice(t.uloha),
    baterie: cislo(t.baterie, 0, 100),
    nabiji: typeof t.nabiji === 'boolean' ? t.nabiji : null,
    uklidMin: cislo(t.uklidMin, 0, 1e4),
    uklidM2: cislo(t.uklidM2, 0, 1e4),
    kartac: cislo(t.kartac, 0, 100),
    filtr: cislo(t.filtr, 0, 100),
    mop: cislo(t.mop, 0, 100),
    mistnosti,
    posledniPovel: t.posledniPovel && typeof t.posledniPovel === 'object'
      ? { typ: text(t.posledniPovel.typ, 20), ok: t.posledniPovel.ok === true, zprava: text(t.posledniPovel.zprava, 300) }
      : null
  };
}

// Co stojí za zápis do Logu: změna stavu slovy, nová porucha, výsledek povelu
function vysavacZmena(stary, novy) {
  const zapisy = [];
  if (!novy) return zapisy;
  if (novy.relaceVyprsela && !(stary && stary.relaceVyprsela)) zapisy.push('Vysavač: přihlášení na NASu vypršelo');
  const sPopis = stary && stary.status && stary.status.popis;
  if (novy.status.popis && novy.status.popis !== sPopis) zapisy.push(`Vysavač: ${novy.status.popis}`);
  const sPor = stary && stary.porucha && stary.porucha.kod;
  if (novy.porucha.kod && novy.porucha.kod !== sPor && novy.porucha.popis && !/no ?(error|fault)|žádná/i.test(novy.porucha.popis)) {
    zapisy.push(`Vysavač: porucha — ${novy.porucha.popis}`);
  }
  const p = novy.posledniPovel;
  const sp = stary && stary.posledniPovel;
  if (p && p.typ && (!sp || sp.typ !== p.typ || sp.zprava !== p.zprava || sp.ok !== p.ok)) {
    zapisy.push(p.ok ? `Vysavač: ${VYSAVAC_POPIS_TYPU[p.typ] || p.typ} — provedeno` : `Vysavač: ${VYSAVAC_POPIS_TYPU[p.typ] || p.typ} selhal (${p.zprava || '?'})`);
  }
  return zapisy;
}

function vysavacZarad(ukol, at = Date.now()) {
  if (ukol.typ === 'stop') vysavacFronta = [];
  vysavacFronta.push({ ...ukol, at });
  if (vysavacFronta.length > VYSAVAC_FRONTA_MAX) vysavacFronta = vysavacFronta.slice(-VYSAVAC_FRONTA_MAX);
  vysavacPosli();
}

function vysavacVyzvedni(at = Date.now()) {
  const ukoly = vysavacFronta.filter(u => at - u.at < VYSAVAC_UKOL_PLATI_MS);
  vysavacFronta = [];
  return ukoly.map(({ at: _, ...u }) => u);
}

// Povel z appky → úkol pro most. Místnosti jen ty, které most sám hlásí.
function vysavacUkol(telo) {
  const typ = telo && telo.typ;
  if (!VYSAVAC_TYPY.includes(typ)) return { chyba: 'Neznámý povel.' };
  if (typ !== 'mistnosti') return { ukol: { typ } };
  const zname = new Set(((vysavacStav && vysavacStav.mistnosti) || []).map(m => m.id));
  const ids = Array.isArray(telo.ids) ? [...new Set(telo.ids.map(String))].filter(id => zname.has(id)) : [];
  if (!ids.length) return { chyba: 'Vyber aspoň jednu místnost.' };
  return { ukol: { typ, ids } };
}

app.post('/api/vysavac/stav', (req, res) => {
  const stav = vysavacOcisti(req.body);
  if (!stav) return res.status(400).json({ error: 'Chybí stav.' });
  const bylTicho = !vysavacZive();
  // Porucha a vypršelé přihlášení jsou zprávy samy o sobě, zbytek je průběh dne
  for (const z of vysavacZmena(vysavacStav, stav)) {
    if (/porucha|vypršelo|selhal/.test(z)) addLog(z); else addLogDen('vysavac', z);
  }
  if (bylTicho && vysavacKdy) addLogDen('vysavac', 'Vysavač: most na NASu se zase ozývá');
  // Chyba z mostu (např. „/miotspec/prop/get: HTTP 426") → log problémů
  if (stav.chyba || stav.relaceVyprsela) {
    const m = /(\/[\w/.-]+)\s*:\s*HTTP\s*(\d{3})/.exec(stav.chyba || '');
    problem('vysavac', { zdroj: 'Vysavač (Xiaomi, most na NASu)',
      zprava: (stav.relaceVyprsela ? 'Přihlášení vypršelo — na NASu spusť vysavac-most.js --prihlas. ' : '') + (stav.chyba || ''),
      api: m ? `POST {region}.api.io.mi.com/app${m[1]}` : null, http: m ? Number(m[2]) : null });
  } else problemOk('vysavac');
  if (stav.posledniPovel && stav.posledniPovel.ok === false && !(vysavacStav && vysavacStav.posledniPovel
      && vysavacStav.posledniPovel.zprava === stav.posledniPovel.zprava)) {
    // Chybové kódy cloudu Xiaomi (MIoT) — most posílá jen číslo
    const kod = (/kód (-?\d+)/.exec(stav.posledniPovel.zprava || '') || [])[1];
    const rada = { '-704042011': 'cloud Xiaomi se k vysavači nedovolal; když to trvá, vysavač vypni a zapni',
      '-704083036': 'vysavač neodpověděl včas, zkus to za chvíli znovu' }[kod];
    if (rada) stav.posledniPovel.zprava += ` — ${rada}`;
    problem('vysavac-povel', { zdroj: 'Vysavač — povel', zprava: `${stav.posledniPovel.typ}: ${stav.posledniPovel.zprava || 'selhal'}` });
  }
  vysavacStav = stav;
  vysavacKdy = Date.now();
  const ukoly = vysavacVyzvedni();
  vysavacPosli();
  res.json({ ok: true, ukoly });
});

app.post('/api/vysavac/povel', (req, res) => {
  if (!requireAuth(req, res)) return;
  const { ukol, chyba } = vysavacUkol(req.body);
  if (chyba) return res.status(400).json({ error: chyba });
  if (!vysavacZive()) return res.status(503).json({ error: 'Most na NASu se neozývá — vysavač teď ovládat nejde.' });
  if (vysavacStav && vysavacStav.relaceVyprsela) {
    return res.status(503).json({ error: 'Přihlášení vysavače na NASu vypršelo — spusť tam vysavac-most.js --prihlas.' });
  }
  vysavacZarad(ukol);
  const mistnosti = ukol.ids ? ` (${ukol.ids.map(id => (vysavacStav.mistnosti.find(m => m.id === id) || {}).jmeno || id).join(', ')})` : '';
  addLogDen('vysavac', `Vysavač: ${VYSAVAC_POPIS_TYPU[ukol.typ]}${mistnosti} — odesláno`);
  res.json({ success: true, message: 'Odesláno — vysavač povel dostane do půl minuty.' });
});

// ---------- Auto VW (most na NASu) ----------
// Procenta baterie, dojezd a nabíjení umí jen cloud Volkswagenu. Přihlášení drží
// most na NASu (public/nas/auto-most.py, knihovna CarConnectivity) a posílá sem
// jen stav — heslo k VW ID z domu nikam nejde. Most se ozývá po 3 minutách, VW dodává
// nová data asi po 15.
const AUTO_TICHO_MS = 35 * 60 * 1000;   // tři propadlá kola = most mlčí

let autoStav = null;
let autoKdy = 0;

function autoZive(at = Date.now()) {
  return autoKdy > 0 && at - autoKdy < AUTO_TICHO_MS;
}
function autoPayload() {
  return { stav: autoStav, kdy: autoKdy || null, zive: autoZive() };
}

// Z mostu se bere jen to, co má tvar
function autoOcisti(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
  const cislo = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);
  const text = (v, max = 80) => (typeof v === 'string' && v ? v.slice(0, max) : null);
  const cas = v => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
  return {
    soc: cislo(t.soc, 0, 100),
    dojezdKm: cislo(t.dojezdKm, 0, 2000),
    palivoPct: cislo(t.palivoPct, 0, 100),
    elDojezdKm: cislo(t.elDojezdKm, 0, 1000),
    km: cislo(t.km, 0, 2000000),
    zamek: ['zamčeno', 'odemčeno'].includes(t.zamek) ? t.zamek : null,
    rucniBrzda: typeof t.rucniBrzda === 'boolean' ? t.rucniBrzda : null,
    zapojeno: typeof t.zapojeno === 'boolean' ? t.zapojeno : null,
    servisDatum: cas(t.servisDatum),
    servisKm: cislo(t.servisKm, -100000, 100000),
    olejDatum: cas(t.olejDatum),
    olejKm: cislo(t.olejKm, -100000, 100000),
    nabijeni: text(t.nabijeni, 40),
    nabiji: typeof t.nabiji === 'boolean' ? t.nabiji : null,
    cilSoc: cislo(t.cilSoc, 0, 100),
    vykonKw: cislo(t.vykonKw, 0, 400),
    hotovoV: cas(t.hotovoV),
    zmerenoV: cas(t.zmerenoV),
    model: text(t.model, 60),
    chyba: text(t.chyba, 200)
  };
}

const AUTO_NABIJENI_CZ = {
  off: 'nenabíjí', ready_for_charging: 'připraveno k nabíjení', charging: 'nabíjí se',
  conservation: 'udržuje baterii', error: 'chyba nabíjení', discharging: 'vybíjí se'
};

// Do Logu jen to podstatné: začátek a konec nabíjení, potíž s přihlášením
function autoZmena(stary, novy) {
  const zapisy = [];
  if (!novy) return zapisy;
  if (novy.chyba && novy.chyba !== (stary && stary.chyba)) zapisy.push(`Auto: ${novy.chyba}`);
  if (novy.nabiji !== null && stary && stary.nabiji !== null && novy.nabiji !== stary.nabiji) {
    zapisy.push(novy.nabiji
      ? `Auto: nabíjí se${novy.soc !== null ? ` (${Math.round(novy.soc)} %)` : ''}`
      : `Auto: nabíjení skončilo${novy.soc !== null ? ` (${Math.round(novy.soc)} %)` : ''}`);
  }
  return zapisy;
}

app.post('/api/auto/stav', (req, res) => {
  const stav = autoOcisti(req.body);
  if (!stav) return res.status(400).json({ error: 'Chybí stav.' });
  const bylTicho = !autoZive();
  for (const z of autoZmena(autoStav, stav)) addLog(z);
  if (bylTicho && autoKdy) addLog('Auto: most na NASu se zase ozývá');
  // Chyba bez čísel nepřepíše poslední známá procenta — jen se k nim přidá
  // Chyba nebo samé prázdno nepřepíše poslední známé údaje — chyba se jen přidá
  const bezDat = Object.entries(stav).every(([k, v]) => k === 'chyba' || k === 'model' || v === null);
  if (!bezDat && typeof autaZVw === 'function') autaZVw(stav);
  autoStav = bezDat && autoStav ? { ...autoStav, chyba: stav.chyba } : stav;
  autoKdy = Date.now();
  broadcast('auto', { auto: autoPayload() });
  res.json({ ok: true });
});

// ---------- Data z aut k analýze ----------
// Všechno, co auta posílají (i5, VW), jako řada změn: [čas, číslo pole, hodnota].
// Zapíše se jen změna; číslo se během 10 minut přepisuje na nejnovější, ať jízda nenadělá
// tisíce řádků. Poloha, cíl navigace, VIN a podobné se neukládají vůbec. Jde to do zálohy
// spolu s daty o topení (jednou za hodinu) a ven jen v `/api/analyza`.
const AUTA_IDS = ['i5', 'vw'];
const AUTA_RADKU_MAX = 8000, AUTA_POLI_MAX = 400, AUTA_SLOUCIT_MS = 10 * 60000, AUTA_ZPRAVY_DNU = 90;
const AUTA_NEBRAT = /locat|posit|navig|gps|address|destinat|coordin|latitud|longitud|altitud|heading|\bvin\b|identific|phone|email|account|token|zmerenoV|chyba|model/i;
const autaOtevrene = {};      // auto → pole → { od, r } řádek, který se ještě přepisuje
function autaStav() {
  if (!state.auta || typeof state.auta !== 'object') state.auta = {};
  for (const id of AUTA_IDS) if (!state.auta[id] || !Array.isArray(state.auta[id].rady)) state.auta[id] = { pole: [], rady: [] };
  if (!Array.isArray(state.auta.zpravy)) state.auta.zpravy = [];
  return state.auta;
}
function autaZapis(id, nazev, hodnota, t, jednotka = null) {
  if (AUTA_NEBRAT.test(nazev) || hodnota === null || hodnota === undefined || typeof hodnota === 'object') return false;
  if (typeof hodnota === 'number' && !Number.isFinite(hodnota)) return false;
  const a = autaStav()[id], v = typeof hodnota === 'string' ? hodnota.slice(0, 40) : hodnota;
  let i = a.pole.findIndex(p => p.k === nazev);
  if (i < 0) {
    if (a.pole.length >= AUTA_POLI_MAX) return false;
    i = a.pole.push({ k: nazev, ...(jednotka ? { u: jednotka } : {}) }) - 1;
  }
  const p = a.pole[i];
  if (p.t !== undefined && t < p.t) return false;     // starší údaj než poslední známý
  p.t = t;
  if (p.v === v) return false;
  p.v = v;
  const o = (autaOtevrene[id] || (autaOtevrene[id] = {}))[i];
  if ((typeof v === 'number' || /^\d{4}-\d\d-\d\d/.test(v)) && o && t - o.od < AUTA_SLOUCIT_MS) { o.r[0] = t; o.r[2] = v; return true; }
  const r = [t, i, v];
  a.rady.push(r);
  autaOtevrene[id][i] = { od: t, r };
  if (a.rady.length > AUTA_RADKU_MAX) a.rady.splice(0, a.rady.length - AUTA_RADKU_MAX);
  return true;
}
// Kolikrát se auto ten den ozvalo; u BMW zvlášť stream (posílá auto) a dotaz (ptá se server)
function autaZprava(id, zdroj, now = Date.now()) {
  const z = autaStav().zpravy, d = pragueDateString(now);
  let r = z.find(x => x.d === d);
  if (!r) { r = { d }; z.push(r); if (z.length > AUTA_ZPRAVY_DNU) z.shift(); }
  const k = id + (zdroj === 'dotaz' ? 'Dotaz' : '');
  r[k] = (r[k] || 0) + 1;
}
function autaZBmw(data, now, zdroj) {
  const id = 'i5';
  autaZprava(id, zdroj, now);
  for (const [k, x] of Object.entries(data)) {
    if (!/^[\w.-]{1,160}$/.test(k) || !x || typeof x !== 'object') continue;
    const t = Date.parse(x.timestamp);
    autaZapis(id, k.replace(/^vehicle\./, ''), bmwHodnota(x.value), Number.isFinite(t) ? t : now, typeof x.unit === 'string' && x.unit ? x.unit.slice(0, 12) : null);
  }
}
function autaZVw(stav, now = Date.now()) {
  const t = Date.parse(stav.zmerenoV);
  // Most se ptá častěji, než VW dodává (~15 min) → počítají se jen nová data
  const a = autaStav().vw;
  if (!Number.isFinite(t) || t !== a.mereno) autaZprava('vw', 'most', now);
  if (Number.isFinite(t)) a.mereno = t;
  for (const [k, v] of Object.entries(stav)) autaZapis('vw', k, v, Number.isFinite(t) && t <= now ? t : now);
}
// Ze zálohy: uložené je základ, co mezitím přišlo, se přidá za něj
function autaObnov(z) {
  if (!z || typeof z !== 'object') return;
  const ted = autaStav();
  const nove = {};
  for (const id of AUTA_IDS) {
    const a = z[id];
    if (!a || !Array.isArray(a.pole) || !Array.isArray(a.rady)) { nove[id] = ted[id]; continue; }
    nove[id] = { ...(Number.isFinite(a.mereno) ? { mereno: a.mereno } : {}), pole: a.pole.filter(p => p && typeof p.k === 'string').map(p => ({ ...p })),
      rady: a.rady.filter(r => Array.isArray(r) && r.length === 3 && Number.isFinite(r[0]) && a.pole[r[1]]) };
    if (nove[id].pole.length !== a.pole.length) nove[id] = ted[id];
  }
  // (bmw420* = auto, které už appka nesleduje)
  state.auta = { ...nove, zpravy: Array.isArray(z.zpravy) ? z.zpravy.filter(r => r && typeof r.d === 'string')
    .map(({ bmw420, bmw420Dotaz, ...r }) => r) : [] };
  for (const id of AUTA_IDS) {
    delete autaOtevrene[id];
    if (nove[id] === ted[id]) continue;
    for (const [t, i, v] of ted[id].rady) autaZapis(id, ted[id].pole[i].k, v, t, ted[id].pole[i].u || null);
  }
  for (const r of ted.zpravy) {
    const m = state.auta.zpravy.find(x => x.d === r.d);
    if (!m) state.auta.zpravy.push(r);
    else for (const [k, v] of Object.entries(r)) if (k !== 'd') m[k] = (m[k] || 0) + v;
  }
}
function autaExport() {
  const a = autaStav();
  const auto = id => ({ pole: a[id].pole.map(p => ({ nazev: p.k, ...(p.u ? { jednotka: p.u } : {}), ted: p.v, zmereno: p.t })),
    rady: a[id].rady.map(r => r.slice()) });
  return { i5: auto('i5'), vw: auto('vw'), zpravyDny: a.zpravy.map(r => ({ ...r })) };
}

// ---------- Auto BMW (BMW CarData) ----------
// Oficiální rozhraní BMW pro majitele v EU, zdarma. Klienta (Client ID) si majitel
// vytvoří na webu BMW u auta: BMW CarData → Technický přístup, se zapnutým API
// i Streamingem. Přihlášení je „device flow": appka ukáže kód, člověk ho jednou
// potvrdí na webu BMW, server pak drží tokeny sám (obnova po 45 min).
// Data chodí dvěma cestami:
//   - stream (MQTT): auto posílá změny hned, bez limitu — hlavní zdroj;
//   - dotaz (REST): nejvýš 50 za den, tady jen po startu a pak po 3 h, ať je co
//     ukázat i když auto stojí a stream mlčí.
// Tokeny, VIN a Client ID jsou jen v state.bmwOauth (záloha je vynechá, appka je
// nedostane). Poloha se neukládá vůbec.
const BMW_AUTH = 'https://customer.bmwgroup.com/gcdm/oauth';
const BMW_API = 'https://api-cardata.bmwgroup.com';
const BMW_MQTT_URL = 'mqtts://customer.streaming-cardata.bmwgroup.com:9000';
const BMW_SCOPE = 'authenticate_user openid cardata:api:read cardata:streaming:read';
const BMW_OBNOVA_PRED_MS = 15 * 60 * 1000;    // token se obnoví 15 min před vypršením
const BMW_TIK_MS = 5 * 60 * 1000;
const BMW_DOTAZ_MS = 3 * 3600 * 1000;         // REST telematika nejvýš 8× za den
const BMW_STREAM_PAUZA_MS = [30000, 60000, 120000, 300000];
// Co se z auta bere (stream i dotaz). Poloha schválně ne.
const BMW_BRAT = /^vehicle\.(drivetrain\.(lastRemainingRange|totalRemainingRange|remainingRange|batteryManagement\.|electricEngine\.|avgElectric)|powertrain\.electric\.|body\.chargingPort\.|vehicle\.travelledDistance|cabin\.(door\.|window\.|sunroof\.)|body\.(trunk\.|hood\.)|status\.(serviceDistance|serviceTime|conditionBasedServices)|chassis\.axle\.row\d\.wheel\.(left|right)\.tire\.pressure|electricalSystem\.battery\.)/;
// ---- BMW i5 ----
// Jediné auto z účtu BMW, které appka sleduje (state.bmwOauth.vinEv, hodnoty v
// state.bmwHodnotyEv). Zprávy jiných aut z účtu se zahazují — pozná se to podle VIN:
// stream je posílá pod `gcid/VIN` a s polem `vin`.
// Co se ptá dotazem (kontejner): nejdřív plný seznam, pak kratší.
const BMW_EV_HLEDEJ_MS = 6 * 3600 * 1000;     // seznam aut v účtu po 6 h, dokud i5 chybí
const BMW_EV_SOC = ['vehicle.drivetrain.batteryManagement.header', 'vehicle.drivetrain.electricEngine.charging.level',
  'vehicle.powertrain.electric.battery.stateOfCharge.displayed'];
const BMW_EV_DOJEZD = ['vehicle.drivetrain.electricEngine.kombiRemainingElectricRange',
  'vehicle.drivetrain.electricEngine.remainingElectricRange', 'vehicle.drivetrain.lastRemainingRange',
  'vehicle.drivetrain.totalRemainingRange'];
const BMW_KONTEJNER_EV = [...BMW_EV_SOC, 'vehicle.drivetrain.electricEngine.kombiRemainingElectricRange',
  'vehicle.drivetrain.electricEngine.charging.status', 'vehicle.drivetrain.electricEngine.charging.timeRemaining',
  'vehicle.powertrain.electric.battery.stateOfCharge.target', 'vehicle.body.chargingPort.status',
  'vehicle.vehicle.travelledDistance', 'vehicle.cabin.door.lock.status', 'vehicle.status.conditionBasedServices',
  'vehicle.chassis.axle.row1.wheel.left.tire.pressure', 'vehicle.chassis.axle.row1.wheel.right.tire.pressure',
  'vehicle.chassis.axle.row2.wheel.left.tire.pressure', 'vehicle.chassis.axle.row2.wheel.right.tire.pressure'];
// Kdyby BMW neznalo některý název z plného seznamu: baterie, dojezd a nabíjení bez zbytku.
// Poslední záchrana (OVERENE) baterii nemá.
const BMW_KONTEJNER_EV_BATERIE = ['vehicle.drivetrain.batteryManagement.header', 'vehicle.drivetrain.electricEngine.charging.status',
  'vehicle.drivetrain.electricEngine.kombiRemainingElectricRange', 'vehicle.vehicle.travelledDistance'];
const BMW_KONTEJNER_EV_OVERENE = ['vehicle.vehicle.travelledDistance', 'vehicle.cabin.door.lock.status',
  'vehicle.status.conditionBasedServices', 'vehicle.electricalSystem.battery.stateOfCharge'];
if (!state.bmwHodnotyEv) state.bmwHodnotyEv = {};
// Elektrické auto podle údajů z BMW (pohon BEV, nebo model i4/i5/iX…)
function bmwJeEv(b) {
  if (!b || typeof b !== 'object') return false;
  if (/^(BEV|ELECTRIC)$/i.test(String(b.driveTrain || b.propulsionType || b.drivetrain || ''))) return true;
  return /^i(\d|X)\b|eDrive/.test(String(b.modelName || b.series || ''));
}
// Po startu (po obnově zálohy): zbytky po BMW 420d, které appka od 24. 12. 2026 nesleduje
function bmw420Uklid() {
  const o = state.bmwOauth;
  if (!o || !('vin' in o)) return false;
  delete o.vin; delete o.model; delete o.kontejner;
  state.bmwPopisovace = {};      // seznam polí byl z obou aut dohromady, i5 si ho naplní znovu
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  return true;
}

let bmwCekani = null;          // rozběhnuté přihlášení: { userCode, url, doKdy, ... }
let bmwChyba = null;
let bmwStream = null;          // klient MQTT
let bmwStreamSpojeno = false;
let bmwStreamPokus = 0;
let bmwStreamCasovac = null;
let bmwPosledniDotaz = 0;
let bmwBezi = false;

const bmwPrihlasen = () => !!(state.bmwOauth && state.bmwOauth.refresh);

// Hodnota z BMW přijde často jako text — čísla a ano/ne převést, JSON rozbalit
function bmwHodnota(v) {
  if (typeof v !== 'string') return v;
  const s = v.trim();
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s === 'true' || s === 'false') return s === 'true';
  if (/^[[{]/.test(s)) { try { return JSON.parse(s); } catch { /* text */ } }
  return s;
}

// Data ze streamu i z dotazu: { popisovač: { value, unit, timestamp } } → state.bmwHodnotyEv
// Co auto posílá: jen názvy polí, typ a jednotka, počet a kdy naposledy — žádné
// hodnoty (poloha ani nic jiného). Podle toho se vybere, co ještě přidat do karty.
const BMW_POPISOVACU_MAX = 600;
function bmwZaznamenej(data, now) {
  if (!state.bmwPopisovace) state.bmwPopisovace = {};
  const p = state.bmwPopisovace;
  for (const [k, x] of Object.entries(data)) {
    if (!/^[\w.-]{1,160}$/.test(k)) continue;
    if (!p[k] && Object.keys(p).length >= BMW_POPISOVACU_MAX) continue;
    const v = x && typeof x === 'object' ? bmwHodnota(x.value) : undefined;
    const typ = Array.isArray(v) ? 'seznam' : v === null || v === undefined ? 'prázdné' : typeof v === 'number' ? 'číslo'
      : typeof v === 'boolean' ? 'ano/ne' : typeof v === 'object' ? 'objekt' : 'text';
    const o = p[k] || (p[k] = { n: 0, od: now });
    o.n++;
    o.t = now;
    o.typ = typ;
    if (x && typeof x.unit === 'string' && x.unit) o.u = x.unit.slice(0, 12);
  }
}

function bmwPrijmi(data, now = Date.now(), vin = null, zdroj = 'stream') {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 0;
  if (!vin || !state.bmwOauth || vin !== state.bmwOauth.vinEv) return 0;   // jiné auto z účtu
  bmwZaznamenej(data, now);
  if (typeof autaZBmw === 'function' && Object.keys(data).length) autaZBmw(data, now, zdroj);
  const cil = state.bmwHodnotyEv;
  let n = 0;
  for (const [k, x] of Object.entries(data)) {
    if (!BMW_BRAT.test(k) || !x || typeof x !== 'object') continue;
    const t = Date.parse(x.timestamp);
    const stare = cil[k];
    const kdy = Number.isFinite(t) ? t : now;
    if (stare && stare.t > kdy) continue;   // starší údaj nepřepíše novější
    cil[k] = { v: bmwHodnota(x.value), u: typeof x.unit === 'string' ? x.unit.slice(0, 12) : null, t: kdy };
    n++;
  }
  if (typeof storeUlozBrzy === 'function' && Object.keys(data).length) storeUlozBrzy(5 * 60000);   // za jízdy chodí zprávy pořád → jedno uložení po 5 min
  if (n) broadcast('bmw', { bmw: bmwPayload() });
  return n;
}

// Shrnutí pro appku — jen to, co karta ukazuje
function bmwShrnuti(h) {
  const v = k => (h[k] ? h[k].v : undefined);
  const cislo = k => (typeof v(k) === 'number' && Number.isFinite(v(k)) ? v(k) : null);
  const klice = Object.keys(h);
  const s = {
    km: cislo('vehicle.vehicle.travelledDistance'),
    zamek: null, otevreno: [], servisKm: cislo('vehicle.status.serviceDistance.next'), servis: [], pneu: null, akuPct: cislo('vehicle.electricalSystem.battery.stateOfCharge'),
    kdy: klice.length ? Math.max(...klice.map(k => h[k].t || 0)) : null
  };
  const zamek = v('vehicle.cabin.door.lock.status');
  if (typeof zamek === 'string') {
    const z = zamek.toUpperCase();
    s.zamek = /^(SECURED|LOCKED|DOUBLE_?LOCKED)$/.test(z) ? 'zamčeno' : /UNLOCK|OPEN/.test(z) ? 'odemčeno'
      : /SELECTIVE|PARTIAL/.test(z) ? 'částečně zamčeno' : zamek.toLowerCase().slice(0, 30);
  }
  // Co je otevřené: dveře, kufr, kapota (…isOpen), okna a střecha (…status ≠ CLOSED)
  const MISTA = { 'row1.driver': 'řidič', 'row1.passenger': 'spolujezdec', 'row2.driver': 'vzadu vlevo', 'row2.passenger': 'vzadu vpravo' };
  for (const k of klice.sort()) {
    const x = v(k);
    let m;
    if ((m = /^vehicle\.cabin\.door\.(row\d\.\w+)\.isOpen$/.exec(k)) && x === true) s.otevreno.push(`dveře ${MISTA[m[1]] || m[1]}`);
    else if ((m = /^vehicle\.cabin\.window\.(row\d\.\w+)\.status$/.exec(k)) && typeof x === 'string' && !/CLOSED/i.test(x)) s.otevreno.push(`okno ${MISTA[m[1]] || m[1]}`);
    else if (k === 'vehicle.cabin.sunroof.status' && typeof x === 'string' && !/CLOSED/i.test(x)) s.otevreno.push('střecha');
    else if (/^vehicle\.body\.trunk\.(isOpen|door\.isOpen)$/.test(k) && x === true) s.otevreno.push('kufr');
    else if (k === 'vehicle.body.hood.isOpen' && x === true) s.otevreno.push('kapota');
  }
  // Tlak v pneu → bar (BMW posílá kPa)
  const bar = k => { const p = cislo(`vehicle.chassis.axle.${k}.tire.pressure`); return p === null ? null : Math.round((p > 20 ? p / 100 : p) * 10) / 10; };
  const pneu = { lp: bar('row1.wheel.left'), pp: bar('row1.wheel.right'), lz: bar('row2.wheel.left'), pz: bar('row2.wheel.right') };
  if (Object.values(pneu).some(x => x !== null)) s.pneu = pneu;
  // Servis podle auta (CBS): typ, stav, do kdy / za kolik km
  const cbs = v('vehicle.status.conditionBasedServices');
  if (Array.isArray(cbs)) {
    for (const c of cbs.slice(0, 10)) {
      if (!c || typeof c !== 'object') continue;
      const datum = typeof (c.dateTime || c.date) === 'string' ? String(c.dateTime || c.date).slice(0, 10) : null;
      const km = [c.distance, c.remainingDistance, c.mileage].find(x => typeof x === 'number');
      s.servis.push({ typ: String(c.type || c.typ || '').slice(0, 40), stav: String(c.status || c.state || '').slice(0, 20),
        datum: datum && /^\d{4}-\d{2}-\d{2}$/.test(datum) ? datum : null, km: typeof km === 'number' ? km : null });
    }
  }
  return s;
}

// i5: k obecnému shrnutí (km, zámek, pneu, servis) baterie, dojezd a nabíjení
function bmwShrnutiEv(h = state.bmwHodnotyEv) {
  const s = bmwShrnuti(h);
  const cislo = k => (h[k] && typeof h[k].v === 'number' && Number.isFinite(h[k].v) ? h[k].v : null);
  const socKlic = BMW_EV_SOC.find(k => cislo(k) !== null);
  s.socPct = socKlic ? cislo(socKlic) : null;
  s.socKdy = socKlic ? h[socKlic].t : null;
  const dojezd = BMW_EV_DOJEZD.find(k => cislo(k) !== null);
  s.dojezdKm = dojezd ? cislo(dojezd) : null;
  s.cilAutaPct = cislo('vehicle.powertrain.electric.battery.stateOfCharge.target');
  const st = h['vehicle.drivetrain.electricEngine.charging.status'];
  s.nabijeni = st && typeof st.v === 'string' ? st.v.slice(0, 30) : null;
  s.zbyvaMin = cislo('vehicle.drivetrain.electricEngine.charging.timeRemaining');
  return s;
}
// Baterie i5 pro řízení wallboxu: { pct, t } nebo null
function evSoc() {
  if (!state.bmwOauth || !state.bmwOauth.vinEv) return null;
  const s = bmwShrnutiEv();
  return s.socPct === null ? null : { pct: s.socPct, t: s.socKdy };
}

function bmwPayload() {
  const o = state.bmwOauth;
  return {
    pripojeno: bmwPrihlasen(),
    // i5 — dokud ho BMW nevrátí, karta v appce ukazuje, že se na něj čeká
    ev: o && o.vinEv ? { model: o.modelEv || null,
      stav: Object.keys(state.bmwHodnotyEv || {}).length ? bmwShrnutiEv() : null } : null,
    stream: bmwStreamSpojeno,
    chyba: bmwChyba,
    cekani: bmwCekani ? { userCode: bmwCekani.userCode, url: bmwCekani.url, doKdy: bmwCekani.doKdy } : null
  };
}

function bmwNastavChybu(text) {
  if (text !== bmwChyba && text) addLog(`BMW: ${text}`);
  bmwChyba = text || null;
  broadcast('bmw', { bmw: bmwPayload() });
}

async function bmwPost(url, parametry) {
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(parametry).toString(), signal: AbortSignal.timeout(20000)
  });
  let j = null;
  try { j = await r.json(); } catch { /* bez těla */ }
  return { status: r.status, j };
}

// Z tokenu se vezme gcid (uživatel pro stream): pole v odpovědi, jinak `sub` z id_token
function bmwGcid(j) {
  if (j && typeof j.gcid === 'string' && j.gcid) return j.gcid;
  try {
    const p = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString('utf8'));
    return typeof p.gcid === 'string' ? p.gcid : typeof p.sub === 'string' ? p.sub : null;
  } catch { return null; }
}

function bmwUlozTokeny(j, zaklad, now = Date.now()) {
  state.bmwOauth = { ...zaklad, access: j.access_token, refresh: j.refresh_token || zaklad.refresh,
    id: j.id_token || zaklad.id || null, gcid: bmwGcid(j) || zaklad.gcid || null,
    exp: now + (Number.isFinite(j.expires_in) ? j.expires_in : 3600) * 1000 };
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
}

// Krok 1: kód pro člověka
async function bmwPrihlasitStart(clientId, now = Date.now()) {
  const crypto = require('crypto');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const r = await bmwPost(`${BMW_AUTH}/device/code`, {
    client_id: clientId, response_type: 'device_code', scope: BMW_SCOPE, code_challenge: challenge, code_challenge_method: 'S256'
  });
  if (r.status >= 300 || !r.j || !r.j.device_code) {
    const d = r.j && (r.j.error_description || r.j.error);
    throw new Error(`BMW kód nevydalo${d ? ` (${String(d).slice(0, 120)})` : ` (HTTP ${r.status})`}. Zkontroluj Client ID a že má zapnuté API i Streaming.`);
  }
  bmwCekani = {
    clientId, verifier, deviceCode: r.j.device_code, userCode: r.j.user_code,
    url: r.j.verification_uri_complete || r.j.verification_uri || 'https://customer.bmwgroup.com/oneid/link',
    interval: Math.max(5, Number(r.j.interval) || 5) * 1000,
    doKdy: now + (Number(r.j.expires_in) || 600) * 1000
  };
  bmwChyba = null;
  broadcast('bmw', { bmw: bmwPayload() });
  setTimeout(() => bmwPrihlasitCekej().catch(() => {}), bmwCekani.interval);
  return bmwCekani;
}

// Krok 2: čeká se, až člověk kód na webu BMW potvrdí
async function bmwPrihlasitCekej(now = Date.now()) {
  const c = bmwCekani;
  if (!c) return 'nic';
  if (now > c.doKdy) {
    bmwCekani = null;
    bmwNastavChybu('kód vypršel, než se potvrdil — zkus připojit znovu.');
    return 'vyprselo';
  }
  const r = await bmwPost(`${BMW_AUTH}/token`, {
    client_id: c.clientId, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: c.deviceCode, code_verifier: c.verifier
  });
  if (bmwCekani !== c) return 'zruseno';
  const err = r.j && r.j.error;
  if (r.status < 300 && r.j && r.j.access_token) {
    bmwCekani = null;
    bmwUlozTokeny(r.j, { clientId: c.clientId });
    bmwChyba = null;
    addLog('BMW: auto připojené');
    broadcast('bmw', { bmw: bmwPayload() });
    bmwSpust().catch(() => {});
    return 'hotovo';
  }
  if (err === 'authorization_pending' || err === 'slow_down') {
    if (err === 'slow_down') c.interval += 5000;
    setTimeout(() => bmwPrihlasitCekej().catch(() => {}), c.interval);
    return 'ceka';
  }
  bmwCekani = null;
  bmwNastavChybu(`přihlášení se nepovedlo (${String((r.j && (r.j.error_description || err)) || 'HTTP ' + r.status).slice(0, 120)}).`);
  return 'chyba';
}

// Novější refresh token BMW ze zálohy v Upstash (zapsala ho druhá instance), jinak null.
// Druhá instance ukládá asi 5 s po obnově, proto se při neúspěchu jednou počká.
const BMW_ZALOHA_CEKEJ_MS = 12000;
async function bmwTokenZeZalohy(o, cekejMs = BMW_ZALOHA_CEKEJ_MS) {
  if (typeof storeFetch !== 'function' || !storeEnabled) return null;
  for (let pokus = 0; pokus < 2; pokus++) {
    if (pokus) await new Promise(res => setTimeout(res, cekejMs));
    try {
      const r = await storeFetch(`/get/${encodeURIComponent(STORE_KEY)}`);
      const snap = storeDecode(r && r.result);
      const z = snap && snap.primo && snap.primo.bmwOauth;
      if (z && typeof z.refresh === 'string' && z.refresh && z.refresh !== o.refresh && z.clientId === o.clientId) {
        return { refresh: z.refresh, access: z.access || null, id: z.id || o.id || null, gcid: z.gcid || o.gcid || null };
      }
    } catch (err) {
      console.error('BMW: čtení zálohy selhalo:', err.message);
    }
  }
  return null;
}

async function bmwObnovToken(now = Date.now(), moznaZnovu = true) {
  const o = state.bmwOauth;
  if (!o || !o.refresh) return false;
  if (o.exp && o.exp - now > BMW_OBNOVA_PRED_MS && o.access) return true;
  const r = await bmwPost(`${BMW_AUTH}/token`, { client_id: o.clientId, grant_type: 'refresh_token', refresh_token: o.refresh, scope: BMW_SCOPE });
  if (r.status < 300 && r.j && r.j.access_token) {
    bmwUlozTokeny(r.j, o, now);
    if (bmwChyba) { bmwChyba = null; broadcast('bmw', { bmw: bmwPayload() }); }
    return true;
  }
  const err = r.j && r.j.error;
  if (err === 'invalid_grant' || err === 'invalid_client' || r.status === 400 || r.status === 401) {
    // Při nasazení běží chvíli stará i nová instance. Obnoví-li přihlášení ta druhá,
    // náš refresh token propadne, i když přihlášení žije — novější je v záloze.
    if (moznaZnovu) {
      if (state.bmwOauth !== o) return bmwObnovToken(Date.now(), false);   // mezitím obnoveno tady
      const zeZalohy = await bmwTokenZeZalohy(o);
      if (state.bmwOauth !== o) return bmwObnovToken(Date.now(), false);
      if (zeZalohy) {
        state.bmwOauth = { ...o, ...zeZalohy, exp: 0 };
        addLog('BMW: přihlášení obnovila druhá instance serveru — převzato ze zálohy');
        return bmwObnovToken(Date.now(), false);
      }
    }
    if (state.bmwOauth !== o && state.bmwOauth && state.bmwOauth.refresh !== o.refresh) return false;
    // Přihlášení propadlo — tokeny pryč, auto se musí připojit znovu
    state.bmwOauth = { clientId: o.clientId,
      vinEv: o.vinEv || null, modelEv: o.modelEv || null, kontejnerEv: o.kontejnerEv || null };
    bmwStreamZastav();
    bmwNastavChybu('přihlášení k BMW vypršelo — připoj auto znovu.');
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  }
  return false;
}

async function bmwApi(cesta, init = {}) {
  const r = await fetch(BMW_API + cesta, {
    ...init,
    headers: { Authorization: `Bearer ${state.bmwOauth.access}`, 'x-version': 'v1', Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(20000)
  });
  let j = null;
  try { j = await r.json(); } catch { /* bez těla */ }
  return { status: r.status, j };
}

// VIN a model (jednou), kontejner (jednou), pak telematika
// Najde v účtu elektrické i5 (o.vinEv); ptá se po 6 h, dokud chybí. Vrací počet aut.
async function bmwAuta(now) {
  const o = state.bmwOauth;
  const r = await bmwApi('/customers/vehicles/mappings');
  const seznam = (Array.isArray(r.j) ? r.j : (r.j && (r.j.mappings || r.j.vehicles)) || []).filter(m => m && m.vin);
  o.evHledano = now;
  if (!seznam.length) throw new Error(`BMW nevrátilo žádné auto (HTTP ${r.status}).`);
  const bezUdaju = [];
  let nalez = null;
  for (const m of seznam) {
    const vin = String(m.vin);
    const b = await bmwApi(`/customers/vehicles/${encodeURIComponent(vin)}/basicData`);
    if (bmwJeEv(b.j)) { nalez = { vin, model: String(b.j.modelName || b.j.series || b.j.brand || '').slice(0, 60) || null }; break; }
    if (b.status >= 300) bezUdaju.push(vin);
  }
  // Když BMW údaje o autě nevydá a je takové jediné, je to i5 (jiné elektrické v účtu není)
  if (!nalez && bezUdaju.length === 1) nalez = { vin: bezUdaju[0], model: null };
  if (nalez) {
    o.vinEv = nalez.vin; o.modelEv = nalez.model;
    addLog(`BMW: v účtu je elektrické auto${nalez.model ? ` (${nalez.model})` : ''} — napojeno na wallbox`);
  }
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  return seznam.length;
}

// Kontejner (jednou) a telematika jednoho auta
async function bmwDotazAuto(vin, klic, seznamy, now) {
  const o = state.bmwOauth;
  if (!o[klic]) {
    for (const seznam of seznamy) {
      const r = await bmwApi('/customers/containers', { method: 'POST',
        body: JSON.stringify({ name: 'SMGhome', purpose: 'SMGhome', technicalDescriptors: seznam }) });
      if (r.status < 300 && r.j && r.j.containerId) { o[klic] = String(r.j.containerId); break; }
    }
    if (!o[klic]) throw new Error('BMW nezaložilo kontejner pro dotazy — data půjdou jen ze streamu.');
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  }
  const r = await bmwApi(`/customers/vehicles/${encodeURIComponent(vin)}/telematicData?containerId=${encodeURIComponent(o[klic])}`);
  if (r.status === 403 || r.status === 404) { o[klic] = null; }   // kontejner zmizel → příště nový
  if (r.status >= 300) throw new Error(`dotaz na data auta se nepovedl (HTTP ${r.status}).`);
  bmwPrijmi((r.j && (r.j.telematicData || r.j.data)) || {}, now, vin, 'dotaz');
}

// Najít i5 (když chybí), pak kontejner a telematika
async function bmwDotaz(now = Date.now()) {
  const o = state.bmwOauth;
  if (!o.vinEv && now - (o.evHledano || 0) >= BMW_EV_HLEDEJ_MS) await bmwAuta(now);
  bmwPosledniDotaz = now;
  state.bmwPosledniDotaz = now;
  if (o.vinEv) await bmwDotazAuto(o.vinEv, 'kontejnerEv', [BMW_KONTEJNER_EV, BMW_KONTEJNER_EV_BATERIE, BMW_KONTEJNER_EV_OVERENE], now);
}

function bmwStreamZastav() {
  clearTimeout(bmwStreamCasovac);
  bmwStreamCasovac = null;
  if (bmwStream) { try { bmwStream.end(true); } catch { /* nic */ } }
  bmwStream = null;
  if (bmwStreamSpojeno) { bmwStreamSpojeno = false; broadcast('bmw', { bmw: bmwPayload() }); }
}

// Stream: po výpadku se připojí znovu s čerstvým tokenem (heslo = id_token, hodinu platí)
function bmwStreamPripoj() {
  const o = state.bmwOauth;
  if (!o || !o.id || !o.gcid || bmwStream) return;
  let mqtt;
  try { mqtt = require('mqtt'); } catch { return; }
  const klient = mqtt.connect(BMW_MQTT_URL, { clientId: o.gcid, username: o.gcid, password: o.id,
    protocolVersion: 4, clean: true, keepalive: 30, reconnectPeriod: 0, connectTimeout: 20000 });
  bmwStream = klient;
  klient.on('connect', () => {
    bmwStreamPokus = 0;
    bmwStreamSpojeno = true;
    klient.subscribe(`${o.gcid}/+`);
    broadcast('bmw', { bmw: bmwPayload() });
  });
  klient.on('message', (_t, zprava) => {
    try {
      const j = JSON.parse(zprava.toString('utf8'));
      // VIN je v těle i v topicu (gcid/VIN) — podle něj se pozná i5
      const vin = (j && typeof j.vin === 'string' && j.vin) || String(_t || '').split('/')[1] || null;
      bmwPrijmi(j && j.data, Date.now(), vin);
    } catch { /* nečitelné */ }
  });
  klient.on('error', () => { /* řeší close */ });
  klient.on('close', () => {
    if (bmwStream !== klient) return;
    bmwStream = null;
    const byl = bmwStreamSpojeno;
    bmwStreamSpojeno = false;
    if (byl) broadcast('bmw', { bmw: bmwPayload() });
    const pauza = BMW_STREAM_PAUZA_MS[Math.min(bmwStreamPokus++, BMW_STREAM_PAUZA_MS.length - 1)];
    clearTimeout(bmwStreamCasovac);
    bmwStreamCasovac = setTimeout(() => { bmwTik().catch(() => {}); }, pauza);
  });
}

// Pravidelně: token, stream, občas dotaz
async function bmwTik(now = Date.now()) {
  if (!bmwPrihlasen() || bmwBezi) return;
  bmwBezi = true;
  try {
    if (!(await bmwObnovToken(now))) return;
    if (!bmwStream) bmwStreamPripoj();
    if (now - (bmwPosledniDotaz || state.bmwPosledniDotaz || 0) >= BMW_DOTAZ_MS) {
      try { await bmwDotaz(now); if (bmwChyba) { bmwChyba = null; broadcast('bmw', { bmw: bmwPayload() }); } }
      catch (e) { bmwPosledniDotaz = now; bmwNastavChybu(String(e.message).slice(0, 160)); }
    }
  } catch (e) {
    bmwNastavChybu(`spojení s BMW selhalo (${String(e.message).slice(0, 100)}).`);
  } finally { bmwBezi = false; }
}
// Po přihlášení: zeptat se hned, ne až za 3 h od posledního dotazu
async function bmwSpust() { bmwPosledniDotaz = 0; state.bmwPosledniDotaz = 0; await bmwTik(); }

// Tlačítko „Načíst teď" na kartě i5: najít auto v účtu a stáhnout data hned. Nejvýš
// jednou za minutu — BMW dovolí 50 dotazů za den na celý účet.
const BMW_RUCNE_MS = 60000;
let bmwRucneKdy = 0;
app.post('/api/bmw/nacti', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const now = Date.now();
  if (!bmwPrihlasen()) return res.status(409).json({ error: 'BMW není připojené — připoj ho v kartě i5.' });
  if (bmwBezi || now - bmwRucneKdy < BMW_RUCNE_MS) return res.status(429).json({ error: 'Právě se to zkoušelo, zkus to za minutu.' });
  bmwRucneKdy = now;
  bmwBezi = true;
  let text;
  try {
    if (!(await bmwObnovToken(now))) throw new Error('přihlášení k BMW nejde obnovit — připoj BMW znovu v kartě i5');
    const o = state.bmwOauth;
    let aut = null, chyba = null;
    if (!o.vinEv) aut = await bmwAuta(now);
    try { await bmwDotaz(now); } catch (e) { chyba = String(e.message).slice(0, 160); }
    const soc = evSoc();
    text = !o.vinEv ? `BMW pod tímhle přihlášením vrací aut: ${aut}, i5 mezi nimi není.`
      : soc ? `Načteno, baterie ${Math.round(soc.pct)} %.`
        : 'i5 je napojené, ale stav baterie zatím neposlalo.';
    addLog('BMW i5 – ruční načtení: ' + text + (chyba ? ` (${chyba})` : ''));
    if (chyba !== bmwChyba) bmwNastavChybu(chyba);
  } catch (e) {
    bmwNastavChybu(String(e.message).slice(0, 160));
    bmwBezi = false;
    return res.status(502).json({ error: String(e.message).slice(0, 160), bmw: bmwPayload() });
  }
  bmwBezi = false;
  broadcast('bmw', { bmw: bmwPayload() });
  res.json({ ok: true, text, bmw: bmwPayload() });
});

app.post('/api/bmw/pripojit', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const clientId = String((req.body && req.body.clientId) || (state.bmwOauth && state.bmwOauth.clientId) || '').trim();
  if (!/^[A-Za-z0-9-]{8,64}$/.test(clientId)) return res.status(400).json({ error: 'Vlož Client ID z webu BMW (BMW CarData → Technický přístup).' });
  try {
    await bmwPrihlasitStart(clientId);
    res.json({ ok: true, bmw: bmwPayload() });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// Seznam polí, která auto poslalo (bez hodnot) — pro výběr dalších údajů do karty
app.get('/api/bmw/popisovace', (req, res) => {
  if (!requireAuth(req, res)) return;
  const p = state.bmwPopisovace || {};
  res.json({ popisovace: Object.keys(p).sort().map(k => ({ nazev: k, ...p[k] })) });
});

app.post('/api/bmw/odpojit', (req, res) => {
  if (!requireAuth(req, res)) return;
  bmwCekani = null;
  bmwStreamZastav();
  state.bmwOauth = null;
  state.bmwHodnotyEv = {};
  bmwChyba = null;
  addLog('BMW: auto odpojené');
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  broadcast('bmw', { bmw: bmwPayload() });
  res.json({ ok: true, bmw: bmwPayload() });
});

// ---------- Sekačka Anthbot (cloud) ----------
// Anthbot nemá oficiální API; tvar je odkoukaný z komunitní integrace do Home
// Assistantu (vincentjanv/anthbot_genie_ha). Na rozdíl od závlahy vede všechno
// přes cloud, takže Render dosáhne na sekačku sám — žádný most na NASu.
//
// Cesta ke stavu má čtyři kroky a každý může vypršet zvlášť:
//   heslo → bearer token → seznam sekaček → dočasné AWS klíče → podepsané
//   čtení „shadow" z AWS IoT
// Token i klíče se drží v paměti a obnovují, až když je potřeba. Po nasazení
// se všechno vybuduje znovu; je to pár dotazů a stojí to za to, aby se
// nemuselo řešit ukládání přihlašovacích údajů jinam než do proměnných.
//
// Kdyby podpis SigV4 neseděl, AWS odpoví 403 bez jediného slova vysvětlení.
// Proto ho sada prohání zveřejněnými vzorovými příklady od AWS — viz test/sekacka.js.

const ANTHBOT_EMAIL = process.env.ANTHBOT_EMAIL;
const ANTHBOT_HESLO = process.env.ANTHBOT_HESLO;
const ANTHBOT_AREA = process.env.ANTHBOT_AREA_CODE || '420';
const anthbotEnabled = !!(ANTHBOT_EMAIL && ANTHBOT_HESLO);

const ANTHBOT_HOST = 'api.anthbot.com';
const ANTHBOT_UA = 'LdMower/1581 CFNetwork/3860.400.51 Darwin/25.3.0';
const ANTHBOT_AWS_UA = 'aws-sdk-js/3.1025.0';
const ANTHBOT_SLUZBA = 'iotdata';
const ANTHBOT_CEKANI_MS = 20000;
const ANTHBOT_TIK_MS = 60000;          // jak často se čte stav
const ANTHBOT_KLICE_REZERVA_MS = 300000; // klíče se obnoví pět minut před vypršením
// Jak dlouho se po povelu čeká na změnu stavu, než se to vzdá. Dohromady do
// osmi vteřin — déle by tlačítko vypadalo zaseknuté.
const ANTHBOT_OVERENI_MS = [2500, 5500];

// Stav, který sekačka hlásí. Čísla jsou pořadí v seznamu, jak ho posílá appka.
const ANTHBOT_STAVY_PORADI = [
  'idle', 'pause', 'charge', 'sleep', 'ota', 'position', 'globalmowing',
  'zonemowing', 'pointmowing', 'mapping', 'backtodock', 'resume_point',
  'shutdown', 'remotectrl', 'factory', 'sleep', 'camera_cleaning',
  'gototarget', 'bordermowing', 'regionmowing', 'nestmowing'
];

const ANTHBOT_STAVY_CESKY = {
  idle: 'stojí', pause: 'pauza', charge: 'nabíjí se', sleep: 'spí',
  ota: 'aktualizuje se', position: 'hledá polohu', globalmowing: 'seká',
  zonemowing: 'seká zónu', pointmowing: 'seká místo', mapping: 'mapuje',
  backtodock: 'vrací se do doku', resume_point: 'navazuje', shutdown: 'vypnutá',
  remotectrl: 'ruční řízení', factory: 'servisní režim',
  camera_cleaning: 'čistí kameru', gototarget: 'jede na místo',
  bordermowing: 'seká okraj', regionmowing: 'seká oblast', nestmowing: 'seká u doku'
};

// Povely, které appka posílá na servisní shadow. Víc jich zatím nepotřebujeme.
const ANTHBOT_POVELY = {
  sekat: { cmd: 'mow_start', popis: 'začít sekat' },
  stop: { cmd: 'stop_all_tasks', popis: 'zastavit' },
  dok: { cmd: 'charge_start', popis: 'poslat do doku' }
};

let anthbotToken = null;
let anthbotStroj = null;     // { sn, jmeno, model }
let anthbotKlice = null;     // dočasné AWS klíče + kdy vyprší

// ---------- Podpis SigV4 ----------

function anthbotHmac(klic, text) {
  return crypto.createHmac('sha256', klic).update(text, 'utf8').digest();
}

function anthbotOtisk(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

// Klíč se odvozuje ve čtyřech krocích a na pořadí záleží: datum, region,
// služba, závěrečná konstanta. Prohození kteréhokoli z nich dá jiný podpis.
function anthbotPodpisovyKlic(tajny, den, region, sluzba = ANTHBOT_SLUZBA) {
  const kDatum = anthbotHmac(`AWS4${tajny}`, den);
  const kRegion = anthbotHmac(kDatum, region);
  const kSluzba = anthbotHmac(kRegion, sluzba);
  return anthbotHmac(kSluzba, 'aws4_request');
}

// Kódování podle AWS: co není v `bezpecne`, jde na %XX velkými písmeny.
function anthbotKoduj(text, bezpecne = '-._~/') {
  let out = '';
  for (const bajt of Buffer.from(String(text), 'utf8')) {
    const znak = String.fromCharCode(bajt);
    out += (/[0-9A-Za-z]/.test(znak) || bezpecne.includes(znak))
      ? znak : '%' + bajt.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

// Hlavičky se do podpisu dávají malými písmeny, seřazené a se smrsknutými
// mezerami. Jiné pořadí = jiný podpis = 403.
function anthbotKanonickeHlavicky(hlavicky) {
  const male = {};
  for (const [klic, hodnota] of Object.entries(hlavicky)) {
    male[klic.toLowerCase()] = String(hodnota).trim().split(/\s+/).join(' ');
  }
  const klice = Object.keys(male).sort();
  return {
    kanonicke: klice.map(k => `${k}:${male[k]}\n`).join(''),
    podepsane: klice.join(';')
  };
}

function anthbotAutorizace({ klicId, tajny, region, den, amzDatum, metoda, cesta, dotaz, hlavicky, otiskTela, sluzba = ANTHBOT_SLUZBA }) {
  const { kanonicke, podepsane } = anthbotKanonickeHlavicky(hlavicky);
  const pozadavek = [metoda, cesta, dotaz, kanonicke, podepsane, otiskTela].join('\n');
  const rozsah = `${den}/${region}/${sluzba}/aws4_request`;
  const kPodpisu = ['AWS4-HMAC-SHA256', amzDatum, rozsah, anthbotOtisk(pozadavek)].join('\n');
  const podpis = crypto.createHmac('sha256', anthbotPodpisovyKlic(tajny, den, region, sluzba))
    .update(kPodpisu, 'utf8').digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${klicId}/${rozsah}, SignedHeaders=${podepsane}, Signature=${podpis}`;
}

function anthbotCas(kdy = new Date()) {
  const amz = kdy.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return { amz, den: amz.slice(0, 8) };
}

// ---------- Cloud Anthbotu ----------

// Všechny endpointy odpovídají obálkou { code, data }. Nula znamená v pořádku;
// cokoliv jiného je odmítnutí a nemá smysl číst data.
// `fetch` při selhání spojení vyhodí holé „fetch failed" — ani slovo o tom,
// který krok a který server to byl. Skutečný důvod (ENOTFOUND, ECONNREFUSED,
// ETIMEDOUT) leží v `cause`. Bez tohohle se z hlášky nedá poznat, jestli spadlo
// přihlášení, obnova klíčů, nebo publikace povelu.
async function anthbotSit(kde, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err && err.status !== undefined) throw err;          // HTTP chybu už někdo pojmenoval
    const kod = err && err.cause && (err.cause.code || err.cause.message);
    const duvod = err && err.name === 'TimeoutError'
      ? 'nestihlo se to včas'
      : `spojení selhalo${kod ? ` — ${kod}` : ''}`;
    throw new Error(`${kde}: ${duvod}`);
  }
}

async function anthbotCloud(cesta, { token, metoda = 'GET', telo, dotaz } = {}) {
  const url = new URL(`https://${ANTHBOT_HOST}${cesta}`);
  for (const [k, v] of Object.entries(dotaz || {})) url.searchParams.set(k, v);
  const hlavicky = {
    Accept: 'application/json, text/plain, */*',
    version: 'v2',
    language: 'en',
    'User-Agent': ANTHBOT_UA
  };
  if (token) hlavicky.Authorization = token;
  if (telo) hlavicky['content-type'] = 'application/json';
  const res = await anthbotSit(`${cesta} (${ANTHBOT_HOST})`, () => fetch(url, {
    method: metoda,
    headers: hlavicky,
    body: telo ? JSON.stringify(telo) : undefined,
    signal: AbortSignal.timeout(ANTHBOT_CEKANI_MS)
  }));
  const text = await res.text();
  if (!res.ok) throw new Error(`${cesta}: HTTP ${res.status} — ${text.slice(0, 160)}`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${cesta}: odpověď není JSON`);
  }
  if (!json || json.code !== 0) {
    throw new Error(`${cesta}: cloud odmítl (code ${json && json.code}${json && json.msg ? ', ' + json.msg : ''})`);
  }
  return json.data;
}

// Ověřovací token, na kterém některé endpointy trvají: otisk sériáku s časem
// a ten čas za ním, ať se stejný požadavek nedá donekonečna přehrávat.
function anthbotOverovaciToken(sn, cas) {
  const razitko = String(cas === undefined ? Math.floor(Date.now() / 1000) : cas);
  return crypto.createHash('md5').update(`${sn}${razitko}`, 'utf8').digest('hex') + razitko;
}

async function anthbotPrihlas() {
  const data = await anthbotCloud('/api/v1/login', {
    metoda: 'POST',
    telo: { username: ANTHBOT_EMAIL, password: ANTHBOT_HESLO, areaCode: ANTHBOT_AREA }
  });
  if (!data || typeof data.access_token !== 'string' || !data.access_token) {
    throw new Error('přihlášení prošlo, ale nepřišel token');
  }
  anthbotToken = `Bearer ${data.access_token}`;
  return anthbotToken;
}

function anthbotZeSeznamu(data) {
  if (!Array.isArray(data)) return null;
  for (const p of data) {
    if (p && typeof p.sn === 'string' && p.sn) {
      return {
        sn: p.sn,
        jmeno: (typeof p.alias === 'string' && p.alias) ? p.alias : p.sn,
        model: p.category_id === undefined || p.category_id === null ? '' : String(p.category_id)
      };
    }
  }
  return null;
}

async function anthbotNajdiStroj(token) {
  const stroj = anthbotZeSeznamu(await anthbotCloud('/api/v1/device/bind/list', { token }));
  if (!stroj) throw new Error('na účtu není žádná sekačka');
  return stroj;
}

async function anthbotNoveKlice(token, sn) {
  const data = await anthbotCloud('/api/v1/device/v2/iot/sts/arn', {
    token, metoda: 'POST',
    telo: { sn, verification_token: anthbotOverovaciToken(sn) }
  });
  const chybi = ['access_key_id', 'secret_access_key', 'session_token', 'region_name', 'endpoint']
    .filter(k => typeof (data || {})[k] !== 'string' || !data[k]);
  if (chybi.length) throw new Error(`dočasné klíče neobsahují: ${chybi.join(', ')}`);
  // Vypršení chodí v sekundách; necháváme si rezervu, ať se netrefíme do hrany
  const doKdy = Number(data.expiration) > 0 ? Number(data.expiration) * 1000 : Date.now() + 3600000;
  return {
    klicId: data.access_key_id,
    tajny: data.secret_access_key,
    relace: data.session_token,
    region: data.region_name,
    endpoint: String(data.endpoint).replace(/^https?:\/\//, '').replace(/\/+$/, ''),
    doKdy
  };
}

function anthbotKliceStare(at = Date.now()) {
  return !anthbotKlice || at > anthbotKlice.doKdy - ANTHBOT_KLICE_REZERVA_MS;
}

// Jeden průchod celou cestou. `znovu` znamená, že se zahodí všechno uložené —
// používá se, když cloud řekne, že token nebo klíče už neplatí.
async function anthbotPriprav(znovu = false) {
  if (znovu) { anthbotToken = null; anthbotStroj = null; anthbotKlice = null; }
  if (!anthbotToken) await anthbotPrihlas();
  if (!anthbotStroj) anthbotStroj = await anthbotNajdiStroj(anthbotToken);
  if (anthbotKliceStare()) anthbotKlice = await anthbotNoveKlice(anthbotToken, anthbotStroj.sn);
  return { token: anthbotToken, stroj: anthbotStroj, klice: anthbotKlice };
}

// ---------- Čtení stavu z AWS IoT ----------

function anthbotPodepsanyDotaz(klice, sn, jmenoStinu, kdy = new Date()) {
  const cesta = `/things/${anthbotKoduj(sn, '-._~')}/shadow`;
  const dotaz = `name=${anthbotKoduj(jmenoStinu, '-._~')}`;
  const otiskTela = anthbotOtisk('');
  const { amz, den } = anthbotCas(kdy);
  const kPodpisu = {
    host: klice.endpoint,
    'x-amz-content-sha256': otiskTela,
    'x-amz-date': amz,
    'x-amz-security-token': klice.relace,
    'x-amz-user-agent': ANTHBOT_AWS_UA
  };
  const podpis = anthbotAutorizace({
    klicId: klice.klicId, tajny: klice.tajny, region: klice.region, den, amzDatum: amz,
    metoda: 'GET', cesta: anthbotKoduj(cesta), dotaz, hlavicky: kPodpisu, otiskTela
  });
  return {
    url: `https://${klice.endpoint}${cesta}?${dotaz}`,
    hlavicky: { ...kPodpisu, Accept: '*/*', 'User-Agent': ANTHBOT_AWS_UA, Authorization: podpis }
  };
}

async function anthbotStin(klice, sn, jmenoStinu = 'property') {
  const { url, hlavicky } = anthbotPodepsanyDotaz(klice, sn, jmenoStinu);
  const res = await anthbotSit(`čtení stavu (${klice.endpoint})`,
    () => fetch(url, { headers: hlavicky, signal: AbortSignal.timeout(ANTHBOT_CEKANI_MS) }));
  const text = await res.text();
  if (!res.ok) {
    const chyba = new Error(`stav: HTTP ${res.status} — ${text.slice(0, 160)}`);
    chyba.status = res.status;
    throw chyba;
  }
  const json = JSON.parse(text);
  return (json.state && json.state.reported) || {};
}

// ---------- Povely ----------

// Povel se publikuje na servisní shadow. Appka přitom kanonickou cestu skládá
// po svém, a na to je AWS citlivé — proto se zkouší tři tvary za sebou, jak to
// dělá i komunitní integrace. Když projde první, na další nedojde.
// M5 chce podle komunitní integrace data zabalená do objektu („damit der Mäher
// reagiert"), starší Genie 600 holou hodnotu. Který tvar platí pro tuhle sekačku,
// se dopředu poznat nedá — `category_id` je číslo, ne jméno modelu. Proto se
// tvar předává a endpoint si ho ověří na stínu.
function anthbotTeloPovelu(cmd, hodnota, tvar) {
  return tvar === 'holy' ? hodnota : { [cmd]: hodnota };
}

const ANTHBOT_TVARY = ['zabaleny', 'holy'];

function anthbotPodepsanyPovel(klice, sn, cmd, data, varianta, kdy = new Date()) {
  const topic = `$aws/things/${sn}/shadow/name/service/update`;
  const telo = JSON.stringify({ state: { desired: { cmd, data } } });
  const otiskTela = anthbotOtisk(telo);
  const { amz, den } = anthbotCas(kdy);
  const cestaKodovana = '/topics/' + anthbotKoduj(topic, '-._~');
  const cestaSyra = `/topics/${topic}`;
  const cesta = varianta === 'syra' ? cestaSyra : cestaKodovana;
  // „dvojité" = cesta se pro podpis zakóduje ještě jednou (z % je %25),
  // „prima" = do podpisu jde tak, jak se posílá
  const kanonicka = varianta === 'prima' ? cestaKodovana : anthbotKoduj(cesta);
  const kPodpisu = {
    host: klice.endpoint,
    'content-length': String(Buffer.byteLength(telo)),
    'content-type': 'application/octet-stream',
    'x-amz-content-sha256': otiskTela,
    'x-amz-date': amz,
    'x-amz-security-token': klice.relace,
    'x-amz-user-agent': ANTHBOT_AWS_UA
  };
  const podpis = anthbotAutorizace({
    klicId: klice.klicId, tajny: klice.tajny, region: klice.region, den, amzDatum: amz,
    metoda: 'POST', cesta: kanonicka, dotaz: '', hlavicky: kPodpisu, otiskTela
  });
  // Odesílá se PŘESNĚ to, co se podepsalo. Dřív se `content-type` a
  // `content-length` přidávaly ještě jednou velkými písmeny; v JS jsou to jiné
  // klíče, ale na drátě jedna hlavička — fetch je spojil čárkou a AWS pak
  // porovnávalo jinou hodnotu, než jaká šla do podpisu. Odtud 403 na každý povel.
  return {
    url: `https://${klice.endpoint}${cesta}`,
    telo,
    hlavicky: { ...kPodpisu, Accept: '*/*', 'User-Agent': ANTHBOT_AWS_UA, Authorization: podpis }
  };
}

const ANTHBOT_VARIANTY = ['dvojita', 'prima', 'syra'];

async function anthbotPosliPovel(klice, sn, cmd, data = 1) {
  let posledni = '';
  for (const varianta of ANTHBOT_VARIANTY) {
    const p = anthbotPodepsanyPovel(klice, sn, cmd, data, varianta);
    const res = await anthbotSit(`povel ${cmd} (${klice.endpoint})`, () => fetch(p.url, {
      method: 'POST', headers: p.hlavicky, body: p.telo,
      signal: AbortSignal.timeout(ANTHBOT_CEKANI_MS)
    }));
    if (res.ok) return varianta;
    posledni = `HTTP ${res.status} (${varianta})`;
    // 403 znamená, že se netrefil podpis — má smysl zkusit jiný tvar cesty.
    // Cokoliv jiného je odmítnutí od AWS a opakování nepomůže.
    if (res.status !== 403) break;
  }
  throw new Error(`povel ${cmd} neprošel: ${posledni}`);
}

// Publikace na shadow vrátí 200, jakmile ji AWS přijme — to je „zpráva je ve
// frontě", ne „sekačka to udělala". Jestli se něco stalo, se pozná jedině
// z toho, že se změní stav. Proto se po povelu dvakrát přečte stín.
async function anthbotOverStav(klice, sn, predtim) {
  for (const cekej of ANTHBOT_OVERENI_MS) {
    await delay(cekej);
    try {
      const stin = await anthbotStin(klice, sn);
      const stav = anthbotStavZeStinu(stin);
      if (stav && stav !== predtim) return { stin, stav };
    } catch {
      // Neúspěšné čtení není důkaz, že povel selhal — zkusí se ještě jednou
    }
  }
  return null;
}

// ---------- Čtení hodnot ze stavu ----------

// Pole chodí buď jako holá hodnota, nebo zabalená v { value: … }
function anthbotHodnota(pole) {
  if (pole && typeof pole === 'object' && !Array.isArray(pole) && 'value' in pole) return pole.value;
  return pole;
}

function anthbotCislo(hodnota) {
  const n = Number(anthbotHodnota(hodnota));
  return Number.isFinite(n) ? n : null;
}

function anthbotStavZeStinu(stin) {
  for (const klic of ['robot_sta', 'mode']) {
    const hodnota = anthbotHodnota(stin[klic]);
    if (typeof hodnota === 'string' && hodnota) return hodnota.toLowerCase();
    if (Number.isInteger(hodnota)) {
      return ANTHBOT_STAVY_PORADI[hodnota] || String(hodnota);
    }
  }
  return null;
}

function anthbotPrectiStin(stin) {
  const s = stin || {};
  const vnorene = (klic, pole) => (s[klic] && typeof s[klic] === 'object' ? s[klic][pole] : undefined);
  const stav = anthbotStavZeStinu(s);
  const vyska = vnorene('param_set', 'cutter_height');
  // `online` je nadřazené všemu ostatnímu: když sekačka není na příjmu, jsou
  // všechny hodnoty poslední známé, ne aktuální — a to musí být vidět.
  const online = anthbotCislo(s.online);
  // Pole se vybírají jen ta, která stránka doopravdy ukazuje. Na zbytek stínu
  // je endpoint `/api/sekacka/syrove` — posílat ho do appky při každém čtení
  // by znamenalo tahat obrys pozemku po drátě pro nic.
  return {
    stav,
    popis: stav ? (ANTHBOT_STAVY_CESKY[stav] || stav) : null,
    online: online === null ? null : online !== 0,
    baterie: anthbotCislo(s.elec),
    chyba: anthbotCislo(s.error) || 0,
    travnik: anthbotCislo(vnorene('map', 'map_area')),
    vyska: vyska === undefined ? anthbotCislo(vnorene('mow_remote', 'cutter_height')) : Number(vyska),
    plochaCelkem: anthbotCislo(s.mowing_area),
    minutyCelkem: anthbotCislo(s.mowing_time) === null ? null : Math.round(anthbotCislo(s.mowing_time) / 60)
  };
}

// Do appky jde jen to, co stránka ukazuje. Celý stín je k mání zvlášť na
// `/api/sekacka/syrove` — tam se chodí, když je potřeba něco doladit.
function sekackaPayload() {
  return {
    zapnuto: anthbotEnabled,
    jmeno: anthbotStroj ? anthbotStroj.jmeno : '',
    model: anthbotStroj ? anthbotStroj.model : '',
    kdy: state.sekacka.kdy,
    // `chyba` je chybový kód od sekačky, `potiz` problém se spojením — dvě různé věci
    potiz: state.sekacka.potiz,
    offlineOd: state.sekacka.offlineOd || 0,
    posekanoKdy: (state.sekacka.posekano && state.sekacka.posekano.kdy) || 0,
    ...anthbotPrectiStin(state.sekacka.stin)
  };
}

function sekackaPosli() {
  broadcast('sekacka', { sekacka: sekackaPayload() });
}

async function sekackaNacti(znovu = false) {
  if (!anthbotEnabled) return;
  try {
    const { stroj, klice } = await anthbotPriprav(znovu);
    const stin = await anthbotStin(klice, stroj.sn);
    const drive = anthbotStavZeStinu(state.sekacka.stin || {});
    state.sekacka.stin = stin;
    state.sekacka.kdy = Date.now();
    state.sekacka.potiz = null;
    const ted = anthbotStavZeStinu(stin);
    if (ted && ted !== drive) {
      addLogDen('sekacka', `Sekačka: ${ANTHBOT_STAVY_CESKY[ted] || ted}`);
    }
    // Odpojení je zpráva sama o sobě — příkazy se k sekačce nedostanou
    const bylaOnline = anthbotCislo((state.sekacka.__drive || {}).online);
    const jeOnline = anthbotCislo(stin.online);
    if (bylaOnline !== null && jeOnline !== null && (bylaOnline !== 0) !== (jeOnline !== 0)) {
      addLogDen('sekacka', jeOnline ? 'Sekačka: zase na příjmu' : 'Sekačka: odpojila se');
    }
    state.sekacka.__drive = { online: stin.online };
    sekackaOdmlka(jeOnline);
    sekackaPosekano(stin);
    sekackaPosli();
  } catch (err) {
    // 401 i 403 znamenají „přihlaš se znovu"; jednou to zkusíme, pak to přiznáme
    if (!znovu && /40[13]|cloud odmítl/.test(err.message)) return sekackaNacti(true);
    state.sekacka.potiz = err.message;
    sekackaPosli();
  }
}

// Kdy sekačka naposledy posekala. Stín žádný čas sečení nenese, jen součty
// „celkem posekáno" (plocha, čas) — každé posečení je zvedne, takže změna
// součtu je okamžik, kdy sekačka dosekala a nahlásila výsledek. První čtení
// bez předchozí hodnoty nic nenastaví: jinak by každé nasazení vypadalo jako
// posečení (proto se poslední součty zálohují).
function sekackaPosekano(stin, now = Date.now()) {
  const plocha = anthbotCislo(stin.mowing_area);
  const sekundy = anthbotCislo(stin.mowing_time);
  if (plocha === null && sekundy === null) return;
  const p = state.sekacka.posekano || (state.sekacka.posekano = { kdy: 0, plocha: null, sekundy: null });
  const zmena = (drive, ted) => drive !== null && drive !== undefined && ted !== null && ted !== drive;
  if (zmena(p.plocha, plocha) || zmena(p.sekundy, sekundy)) p.kdy = now;
  if (plocha !== null) p.plocha = plocha;
  if (sekundy !== null) p.sekundy = sekundy;
}

// Od kdy sekačka není na příjmu — z toho appka rozsvítí připomínku „Vysvobodit
// sekačku". Počítá se jen z odpovědi cloudu: když neodpoví cloud (`potiz`), o
// sekačce to nic neříká a volá se to jen při úspěšném čtení.
function sekackaOdmlka(online, now = Date.now()) {
  if (online === null) return;
  if (online === 0) {
    if (!state.sekacka.offlineOd) state.sekacka.offlineOd = now;
    return;
  }
  if (!state.sekacka.offlineOd) return;
  state.sekacka.offlineOd = 0;
  // Vypnutý přepínač znamenal „sekačka je vypnutá schválně". Teď je zpátky, takže
  // připomínka zase hlídá — na jaře se na to nedá zapomenout.
  const p = state.pripominky && state.pripominky.sekacka;
  // V zimě ji má vypnutou zima — jarní zapnutí obstará konec zimy
  if (p && p.zapnuto === false && state.autoMode !== 'winter') {
    pripominkaZapnuto('sekacka', true);
    addLog('Připomínka sekačky znovu zapnutá (sekačka je na příjmu)');
  }
}

app.post('/api/sekacka/povel', async (req, res) => {
  if (!requireAuth(req, res)) return;
  if (!anthbotEnabled) return res.status(503).json({ error: 'Sekačka není nastavená (chybí ANTHBOT_EMAIL a ANTHBOT_HESLO).' });
  const volba = ANTHBOT_POVELY[req.body && req.body.co];
  if (!volba) return res.status(400).json({ error: 'Neznámý povel.' });
  try {
    const { stroj, klice } = await anthbotPriprav();
    const predtim = anthbotStavZeStinu(state.sekacka.stin || {});

    // Appka výrobce před rozjezdem ohlásí, že je u kormidla. Bez toho sekačka
    // `mow_start` podle komunitní integrace ignoruje.
    if (volba.cmd === 'mow_start') {
      await anthbotPosliPovel(klice, stroj.sn, 'app_state',
        anthbotTeloPovelu('app_state', 1, 'zabaleny'));
    }

    let zabralo = null;
    for (const tvar of ANTHBOT_TVARY) {
      await anthbotPosliPovel(klice, stroj.sn, volba.cmd,
        anthbotTeloPovelu(volba.cmd, 1, tvar));
      const zmena = await anthbotOverStav(klice, stroj.sn, predtim);
      if (zmena) {
        state.sekacka.stin = zmena.stin;
        state.sekacka.kdy = Date.now();
        state.sekacka.potiz = null;
        sekackaPosli();
        zabralo = { tvar, stav: zmena.stav };
        break;
      }
    }

    if (!zabralo) {
      // Publikace prošla, ale sekačka se nehnula. Tvrdit „hotovo" by bylo
      // pohodlné a nepravdivé — přesně tohle vypadá jako „nereaguje".
      addLog(`Sekačka: ${volba.popis} — povel odešel, ale sekačka se nehnula`, 'error');
      sekackaNacti().catch(() => {});
      return res.status(502).json({
        error: `Povel odešel, ale sekačka se do osmi vteřin nehnula (zkusil jsem oba tvary: ${ANTHBOT_TVARY.join(', ')}). Je probuzená?`
      });
    }

    addLogDen('sekacka', `Sekačka: ${volba.popis} (ručně, tvar ${zabralo.tvar})`);
    const popisStavu = ANTHBOT_STAVY_CESKY[zabralo.stav] || zabralo.stav;
    res.json({ success: true, message: `Sekačka: ${volba.popis} — ${popisStavu}.` });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Celý stín, ať se dá poslat dál. V kartě se dlouhé hodnoty ořezávají a
// `region_area` s `map` — tedy podklad pro mapu — se přes screenshot nepřenesou.
app.get('/api/sekacka/syrove', (req, res) => {
  res.json({
    kdy: state.sekacka.kdy,
    potiz: state.sekacka.potiz,
    stin: state.sekacka.stin
  });
});

app.post('/api/sekacka/obnov', async (req, res) => {
  if (!anthbotEnabled) return res.status(503).json({ error: 'Sekačka není nastavená.' });
  await sekackaNacti(true);
  res.json({ ok: true, sekacka: sekackaPayload() });
});

// ---------- Tlačítka na Asistentovi (scény) a „nejsme doma" ----------
// Čtyři pevná tlačítka pod polem na instrukce. Schválně NEJDOU přes jazykový model:
// jsou to pokaždé tytéž kroky, takže je lepší, když je dělá kód — spolehlivě,
// bez dotazu do cloudu a testovatelně.
//
// Seznam se posílá do appky, aby se tlačítka nedala naklikat na něco, co server
// neumí. Popisky jsou tedy taky odsud.
const SCENY = [
  { key: 'sauna',  label: 'Zapni saunu' },
  { key: 'zahrada', label: 'Zahrada OFF' },
  { key: 'zamkni', label: 'Zamkni dům' },
  { key: 'sprcha', label: 'Jdu do sprchy' },
  // Otevřít, ne jen odemknout. V appce se na to ptá potvrzovací okno — omylem
  // otevřené dveře jsou horší než omylem cokoliv jiného.
  { key: 'otevri', label: 'Otevři dveře' },
  { key: 'zaluzie', label: 'Zavři všechny žaluzie' }
];

function poZapaduSlunce(at = Date.now()) {
  const w = state.weather;
  return !!(w && typeof w.sunsetMs === 'number' && at >= w.sunsetMs);
}

// Na kolik scéna saunu pustí. Jedno číslo: kdyby bylo i v textu potvrzovacího
// okna v appce, rozešlo by se to při první změně. Hlídá to test/staticka.js.
const SCENA_SAUNA_C = 80;

async function scenaSauna() {
  const kroky = [];
  if (!huumEnabled) {
    kroky.push('Kamna HUUM nejsou nastavená.');
  } else if (state.huum && state.huum.doorClosed === false) {
    // Dveře jsou pojistka v jednotce. Zkoušet to naslepo by skončilo mlhavou
    // chybou z cloudu, ze které by nebylo poznat, co je špatně.
    kroky.push('Sauna se nezapnula — má otevřené dveře.');
  } else {
    try {
      if (typeof nahrevCilZdrojNastav === 'function') nahrevCilZdrojNastav(SCENA_SAUNA_C, 'appka');
      await huumPovel('start', { targetTemperature: SCENA_SAUNA_C });
      addLog(`Sauna: zapnuta na ${SCENA_SAUNA_C} °C (tlačítko)`);
      const po = await huumOverStav(true);
      // „Přijato" není „topí" — když se kamna nerozjela, scéna to řekne
      kroky.push(po && po.heating
        ? `Sauna topí na ${SCENA_SAUNA_C} °C.`
        : 'Povel na saunu odešel, ale kamna se zatím nerozjela.');
    } catch (err) {
      kroky.push(`Saunu se nepodařilo zapnout (${err.message}).`);
    }
  }
  // Ložnici, světlo a zahradu dodělá saunaPripravaTik podle teploty v sauně
  if (kroky.length && /topí/.test(kroky[0])) {
    kroky.push(`Ložnice se vytáhne na ${SCENA_SAUNA_C - SAUNA_LOZNICE_NAHORU_C} °C, světla na ${SCENA_SAUNA_C - SAUNA_SVETLA_C} °C.`);
  }
  return kroky.join(' ');
}

// Příchod do sauny podle teploty, ne podle hodin: když se sauna blíží cíli, vytáhne
// se ložnice (cíl −15 °C) a pak se rozsvítí světlo v sauně a po západu slunce
// zahrada dole (cíl −10 °C). Platí pro jakékoli zapnutí — tlačítko, časovač, appku
// i appku HUUM nebo panel. Každý krok jednou za saunování; teplý start je udělá hned.
const SAUNA_LOZNICE_NAHORU_C = 15;
const SAUNA_SVETLA_C = 10;
let saunaPripravaBezi = false;

async function saunaPripravaTik(h, now = Date.now()) {
  const r = state.saunaRelace;
  if (!h || !r) return;
  const t = h.temperature;
  if (typeof t !== 'number') return;
  // Kamna netopí, ale svítí světlo a je horko → v sauně se sedí: ložnice nahoru
  // a po západu zahrada hned, bez ohledu na cíl (ten u vypnutých kamen nemusí být)
  const sedi = h.heating !== true && saunaAktivni(h);
  if (h.heating !== true && !sedi) return;
  const cil = sedi ? t : h.targetTemperature;
  if (typeof cil !== 'number') return;
  // Když jsme pryč, drží se všechno zhasnuté a zavřené
  if (awayActive(now)) return;
  // Nahřátá (stejná mez jako notifikace „Sauna je nahřátá") — od teď se protáčí
  // oběhové čerpadlo (runObehSchedule)
  if (!sedi && !r.nahrataAt && t >= cil - HUUM_NAHRATA_C) {
    r.nahrataAt = now;
    addLog(`Sauna: nahřátá na ${Math.round(t)} °C — oběhové čerpadlo se bude protáčet 10 min / 10 min`);
  }
  const proc = sedi ? `${Math.round(t)} °C, svítí světlo` : `${Math.round(t)} °C (cíl ${Math.round(cil)})`;
  if (saunaPripravaBezi) return;
  saunaPripravaBezi = true;
  try {
    if (!r.loznice && t >= cil - SAUNA_LOZNICE_NAHORU_C) {
      r.loznice = true;
      try {
        await assistantControlBlinds({ target: 'ložnice', action: 'up' });
        addLog(`Sauna: ${proc} — ložnice nahoru`);
      } catch (err) {
        addLog(`Sauna: ložnici se nepodařilo vytáhnout (${String(err.message).slice(0, 80)})`);
      }
    }
    const kusy = [];
    const nahrivaSe = t >= cil - SAUNA_SVETLA_C;
    const svetloTed = !r.svetla && nahrivaSe;
    if (svetloTed) {
      r.svetla = true;
      if (!h.light) {
        try { await huumSvetlo(true); kusy.push('světlo v sauně'); } catch (err) {
          kusy.push(`světlo v sauně selhalo (${String(err.message).slice(0, 60)})`);
        }
      }
    }
    // Zahrada má vlastní příznak: ve dne by se svítilo zbytečně, ale když slunce
    // zapadne až během saunování, rozsvítí se v tu chvíli. Jednou za saunování —
    // zhasnutou (Zahrada OFF) už znovu nerozsvěcuje.
    if (!r.zahrada && nahrivaSe && poZapaduSlunce()) {
      r.zahrada = true;
      try {
        await actuateRelay('lightDole', true, 'sauna se nahřívá');
        kusy.push(svetloTed ? 'zahrada dole' : 'zahrada dole (po západu)');
      } catch (err) {
        kusy.push(`zahrada dole selhala (${String(err.message).slice(0, 60)})`);
      }
    }
    if (kusy.length) addLog(`Sauna: ${proc} — ${kusy.join(', ')}`);
  } finally {
    saunaPripravaBezi = false;
  }
}

// Zhasne celý venek: zahradu dole i nahoře, světlo u bazénu, pergolu a světlo
// v sauně. NOČNÍ SVĚTLA zůstávají — ta svítí schválně a tohle tlačítko se mačká
// při odchodu ze zahrady, ne při odchodu z domu.
//
// Každý krok stojí sám za sebe: pergola visí na TaHomě a sauna na cloudu HUUM,
// takže výpadek jednoho z nich nesmí sebrat zhasnutí zbytku.
const ZAHRADA_RELE = ['lightNahore', 'lightDole', 'lightBazen'];

async function scenaZahrada() {
  const kroky = [];
  const zhaslo = [];
  for (const key of ZAHRADA_RELE) {
    try {
      await actuateRelay(key, false, 'tlačítko Zahrada OFF');
      zhaslo.push(DEVICE_LABELS[key] || key);
    } catch (err) {
      kroky.push(`${DEVICE_LABELS[key] || key} se nepodařilo zhasnout (${err.message}).`);
    }
  }
  try {
    await assistantSetTerasaLight(false);
    zhaslo.push('pergola');
  } catch (err) {
    kroky.push(`Pergolu se nepodařilo zhasnout (${err.message}).`);
  }
  // Kamna bez přihlašovacích údajů se mlčky přeskočí — u vypínací scény je
  // hláška o nenastavení jen šum
  if (huumEnabled) {
    try {
      await huumSvetlo(false);
      zhaslo.push('sauna');
    } catch (err) {
      kroky.push(`Světlo v sauně se nepodařilo zhasnout (${err.message}).`);
    }
  }
  if (zhaslo.length) kroky.unshift(`Zhasnuto: ${zhaslo.join(', ')}.`);
  kroky.push('Noční světla zůstala.');
  return kroky.join(' ');
}

// Všechny žaluzie dolů a lamely zavřít — jedním povelem na žaluzii (blindCommand
// pošle zatažení i naklopení atomicky, zřetězené povely by si pohyb přerušily)
async function scenaZaluzie() {
  if (!tahomaEnabled) return 'Žaluzie nejsou nastavené.';
  return assistantControlBlinds({ target: 'vše', action: 'down', orientation: ZALUZIE_ZAVRENO });
}

async function scenaZamkni() {
  if (!nukiEnabled) return 'Zámek není nastavený.';
  const msg = await nukiLock();
  addLog('Nuki: zamčeno (tlačítko)');
  return msg;
}

async function scenaSprcha() {
  // Konec si pohlídá auto-off v relé (15 min) — přesně na jednu sprchu
  await actuateRelay('obeh', true, 'jdu do sprchy');
  return 'Oběhové čerpadlo běží, za čtvrt hodiny se vypne samo.';
}

async function scenaOtevri() {
  if (!nukiEnabled) return 'Zámek není nastavený.';
  const msg = await nukiOtevri();
  addLog('Nuki: dveře otevřeny (tlačítko)');
  return msg;
}

const SCENA_FN = { sauna: scenaSauna, zahrada: scenaZahrada, zamkni: scenaZamkni,
                   sprcha: scenaSprcha, otevri: scenaOtevri, zaluzie: scenaZaluzie };

app.post('/api/scene', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const key = req.body && req.body.scene;
  const scena = SCENY.find(s => s.key === key);
  if (!scena) return res.status(400).json({ error: 'Neznámé tlačítko.' });
  try {
    const reply = await SCENA_FN[key]();
    addAssistantLog(`${scena.label}: ${reply}`);
    res.json({ reply });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ---------- Nejsme doma ----------
// Zaškrtnutím se spustí patnáctiminutový odpočet, ať se stihne odejít. Teprve pak se
// dům zamkne, zhasnou světla, vypne klimatizace a zatáhnou žaluzie — a dokud je to
// zaškrtnuté, světla se drží zhasnutá a bojler se nezapíná.
//
// SCHVÁLNĚ to nezávisí na hlavním vypínači automatiky: „nejsme doma" je jednorázové
// rozhodnutí, které jsi právě udělal, ne automatika běžící na pozadí. Kdyby se to
// řídilo vypínačem, dům by tiše zůstal odemčený.
const AWAY_DELAY_MS = 15 * 60 * 1000;

function awayOn() { return ((state.away && state.away.since) || 0) > 0; }
function awayActive(at = Date.now()) {
  return awayOn() && at >= state.away.since + AWAY_DELAY_MS;
}
function awayPayload() {
  return {
    away: awayOn(),
    awaySince: (state.away && state.away.since) || 0,
    awayAt: awayOn() ? state.away.since + AWAY_DELAY_MS : 0,
    awayActive: awayActive()
  };
}

let awayDoneAt = 0;    // kdy se odjezdové kroky odbavily (ať neběží dokola)

// Jednorázové kroky při odchodu. Chyba jednoho kroku nesmí shodit ostatní — zamknout
// dům je důležitější než žaluzie.
async function awayOdchod() {
  // Které pokoje měly zapnutou teplotní automatiku — vypnutí klimy přepínač shodí
  // a po návratu se mají vrátit
  state.away.tempAutoPred = Object.keys(state.tempAuto || {}).filter(k => state.tempAuto[k]);
  const kroky = [];
  const zkus = async (popis, fn) => {
    try { kroky.push(await fn() || popis); } catch (err) { kroky.push(`${popis} selhalo (${err.message})`); }
  };
  if (nukiEnabled) await zkus('zamčeno', async () => { await nukiLock(); return 'zamčeno'; });
  await zkus('světla zhasnuta', async () => { await assistantSetRelay('všechna světla', false); return 'světla zhasnuta'; });
  const obeh = state.devices.obeh;
  if (obeh && obeh.isOn === true) {
    await zkus('oběhové čerpadlo vypnuto', async () => { await autoSet('obeh', 'off', 'nejsme doma', { force: true }); return 'oběhové čerpadlo vypnuto'; });
  }
  if (huumEnabled) {
    if (state.huum && state.huum.heating) {
      await zkus('sauna vypnuta', async () => { await huumPovel('stop', {}); return 'sauna vypnuta'; });
    }
    await zkus('světlo v sauně zhasnuto', async () => { await huumSvetlo(false); return 'světlo v sauně zhasnuto'; });
  }
  for (const dev of (state.aircon.devices || [])) {
    if (dev.power) await zkus(`${dev.name} vypnuta`, async () => { await assistantSetAircon({ room: dev.name, power: 'off' }); return `${dev.name} vypnuta`; });
  }
  // Tepelné čerpadlo: voda vypnout, topení (když topí) na −5; po návratu zpátky
  const aqOd = aquareaPrvni();
  if (aqOd) {
    const plan = aquareaOdchodPlan(aqOd);
    state.away.aquareaPred = plan.pred;
    if (plan.kroky.length) await zkus('tepelné čerpadlo', () => aquareaKrokyProvest(aqOd, plan.kroky));
  }
  // Zatáhnout a zaklopit do zavřeno jde jedním povelem — blindCommand to u žaluzií
  // pošle atomicky, zřetězené povely by si pohyb přerušily
  if (tahomaEnabled) await zkus('žaluzie zataženy', async () => { await assistantControlBlinds({ target: 'vše', action: 'down', orientation: ZALUZIE_ZAVRENO }); return 'žaluzie zataženy a zaklopeny'; });
  addLog(`Nejsme doma: ${kroky.join(', ')}`);
}

async function enforceAway() {
  if (!awayActive()) {
    awayDoneAt = 0;
    return;
  }
  if (!awayDoneAt) {
    awayDoneAt = Date.now();
    await awayOdchod();
    return;
  }
  // Dokud jsme pryč, světla, oběhové čerpadlo i sauna se drží vypnuté — kdyby je
  // někdo (nebo časovač) zapnul. Každý krok zvlášť: výpadek HUUM nebo TaHomy
  // nesmí nechat svítit zahradu.
  const drz = async (popis, fn) => {
    try { await fn(); } catch (err) { addLog(`Nejsme doma: ${popis} se nepodařilo (${String(err.message).slice(0, 80)})`, 'error'); }
  };
  for (const key of [...LIGHT_KEYS, 'obeh']) {
    const d = state.devices[key];
    if (d && d.isOn === true) await drz(`vypnout ${key}`, () => autoSet(key, 'off', 'nejsme doma', { force: true }));
  }
  if (huumEnabled && state.huum) {
    if (state.huum.heating) {
      await drz('vypnout saunu', async () => { await huumPovel('stop', {}); addLog('Sauna: vypnuta (nejsme doma)'); });
    }
    if (state.huum.light === true) {
      await drz('zhasnout světlo v sauně', async () => { await huumSvetlo(false); addLog('Sauna: světlo vypnuto (nejsme doma)'); });
    }
  }
  // Pergola je RTS: stav je jen náš poslední povel, vypínač na zdi se nezachytí
  if (tahomaEnabled) {
    await drz('zhasnout pergolu', async () => {
      const sw = (await getBlinds()).find(b => b.type === 'switch'
        && (cz(b.label).includes('terasa') || cz(b.label).includes('pergola')));
      if (sw && sw.onState === true) await assistantSetTerasaLight(false);
    });
  }
}

// Po návratu se dům nastaví, jako by automatika jela celou dobu: žaluzie podle
// rozvrhu, klima zpátky do teplotní automatiky, relé hned (ne až za pět minut).
// Zámek, světla a sauna se nevrací — ty automatika sama nezapíná.
const AWAY_NAVRAT_CEKANI_MS = 5000;

async function awayNavrat(pred) {
  // Jezdec posílá „doma" a režim dvěma povely — na Vypnuto se nic obnovovat nemá
  await delay(AWAY_NAVRAT_CEKANI_MS);
  if (awayOn()) return;
  const kroky = [];
  const zkus = async (popis, fn) => {
    try { const r = await fn(); if (r) kroky.push(r); } catch (err) { kroky.push(`${popis} selhalo (${String(err.message).slice(0, 60)})`); }
  };
  // Tepelné čerpadlo zpátky i s vypnutou automatikou — je to tvoje nastavení,
  // ne automatika. Voda se zapne na 43 °C; program to v běžícím úseku nepřebije
  // a ozve se až při přechodu do dalšího.
  const aqZpet = aquareaPrvni();
  if (aqZpet && pred.aquareaPred && pred.aquareaPred.guid === aqZpet.guid) {
    await zkus('tepelné čerpadlo', async () => {
      const r = await aquareaKrokyProvest(aqZpet, aquareaNavratPlan(pred.aquareaPred, aqZpet));
      if (state.aquareaProgram) aquareaProgramKlic = aquareaProgramUsek(state.aquareaProgram).klic;
      return r ? r.replace('tepelné čerpadlo:', 'tepelné čerpadlo zpátky:') : null;
    });
  }
  if (!autoRunning()) {
    if (kroky.length) addLog(`Jsme doma: ${kroky.join(', ')}`);
    return;
  }
  const vratit = (pred.tempAutoPred || []).filter(k => state.tempAuto && state.tempAuto[k] === false);
  if (vratit.length) {
    await zkus('klima', async () => {
      for (const k of vratit) state.tempAuto[k] = true;
      broadcast('tempAuto', { tempAuto: state.tempAuto });
      return `teplotní automatika zpátky (${vratit.length})`;
    });
  }
  if (tahomaEnabled) {
    await zkus('žaluzie', async () => {
      const v = await rozvrhStavTed();
      if (!v.celkem) return null;
      return `žaluzie podle rozvrhu ${v.ok} z ${v.celkem}${v.chyby.length ? ` (${v.chyby.join('; ')})` : ''}`;
    });
  }
  await zkus('čerpadlo', async () => { await runObehSchedule(); return null; });
  await zkus('automatika', async () => { await runAutomation(); return 'automatika spuštěna'; });
  addLog(`Jsme doma: ${kroky.join(', ') || 'nic k obnově'}`);
}

app.post('/api/away', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const on = !!(req.body && req.body.away);
  if (on === awayOn()) return res.json(awayPayload());
  // Obnova jen po skutečném odjezdu — zrušení v odpočtu nic nezměnilo
  const navrat = !on && awayActive() ? { ...state.away } : null;
  state.away = { since: on ? Date.now() : 0 };
  awayDoneAt = 0;
  if (navrat) awayNavrat(navrat).catch(err => addLog(`Jsme doma: obnova selhala (${err.message})`, 'error'));
  addLog(on
    ? `Nejsme doma: zapnuto, dům se zavře v ${fmtPragueTime(state.away.since + AWAY_DELAY_MS)}`
    : 'Nejsme doma: vypnuto');
  broadcast('away', awayPayload());
  res.json(awayPayload());
});

// Po restartu serveru se stav vrací ze zálohy. Odpočet se schválně NEPRODLUŽUJE —
// čas odchodu je ten původní, takže nasazení uprostřed odpočtu ho neshodí zpátky.
app.post('/api/away/restore', (req, res) => {
  const since = Number(req.body && req.body.since);
  if (Number.isFinite(since) && since > 0 && since <= Date.now() && !awayOn()) {
    const pred = Array.isArray(req.body.tempAutoPred)
      ? req.body.tempAutoPred.filter(k => typeof k === 'string' && Object.prototype.hasOwnProperty.call(state.tempAuto || {}, k))
      : undefined;
    state.away = pred ? { since, tempAutoPred: pred } : { since };
    const aqp = req.body.aquareaPred;
    if (aqp && typeof aqp === 'object' && typeof aqp.guid === 'string' && AQ_REZIMY[aqp.rezim]) {
      state.away.aquareaPred = { guid: aqp.guid.slice(0, 100), rezim: aqp.rezim,
        posun: Number.isInteger(aqp.posun) && aqp.posun >= -10 && aqp.posun <= 60 ? aqp.posun : null };
    }
    broadcast('away', awayPayload());
  }
  res.json(awayPayload());
});

// ---------- Pokyny ze zkratek iPhonu ----------
// Zkratka v telefonu jen oznámí „jdu spát" nebo „probuzení" a co se stane, řeší
// appka (nastavení na stránce Logika automatiky). Klíč ke Shelly tak v telefonu
// není. Volitelný ZKRATKY_KLIC v Render → Environment: když je vyplněný, zkratka
// ho musí poslat v hlavičce X-Klic. Při „Nejsme doma" se pokyn ignoruje celý —
// pojistka navíc k podmínce na polohu ve zkratce.
const ZKRATKY_KLIC = (process.env.ZKRATKY_KLIC || '').trim();
const ZKRATKY_OPAKOVANI_MS = 30 * 60000;
const ZKRATKY_TIK_MS = 30000;
const ZKRATKY_OBEH_MINUTY = [0, 5, 10, 15, 20, 30, 45, 60];
const ZKRATKY_UDALOSTI = { probuzeni: 'Probuzení', spanek: 'Jdu spát', zamceni: 'Zamčení', odemceni: 'Odemčení' };
// Zamyká a odemyká se víckrát denně — tam jen pojistka proti dvojímu spuštění
const ZKRATKY_OPAKOVANI_KRATCE_MS = 2 * 60000;
const ZKRATKY_KRATCE = new Set(['zamceni', 'odemceni']);
function zkratkyVychozi() {
  return { probuzeni: { nocniSvetla: true, obehMin: 15 }, spanek: { nocniSvetla: true },
    zamceni: { obeh: true, zaluzie: true }, odemceni: { nocniSvetla: true },
    posledni: { probuzeni: null, spanek: null, zamceni: null, odemceni: null }, obehDo: 0 };
}
if (!state.zkratky) state.zkratky = zkratkyVychozi();

// Nastavení z appky/zálohy → { nastaveni } nebo { chyba }
function zkratkyOver(n) {
  if (!n || typeof n !== 'object') return { chyba: 'Chybí nastavení.' };
  const p = n.probuzeni || {}, sp = n.spanek || {};
  const min = Number(p.obehMin);
  if (!ZKRATKY_OBEH_MINUTY.includes(min)) return { chyba: 'Oběhové čerpadlo: neplatný počet minut.' };
  // Záloha z doby před zamčením/odemčením je nemá — pak platí výchozí
  const v = zkratkyVychozi(), za = n.zamceni || v.zamceni, od = n.odemceni || v.odemceni;
  return { nastaveni: { probuzeni: { nocniSvetla: p.nocniSvetla === true, obehMin: min }, spanek: { nocniSvetla: sp.nocniSvetla === true },
    zamceni: { obeh: za.obeh === true, zaluzie: za.zaluzie === true }, odemceni: { nocniSvetla: od.nocniSvetla === true } } };
}

const zkratkyPayload = () => ({ ...state.zkratky, klic: !!ZKRATKY_KLIC });

// `zkouska`: tlačítko Vyzkoušet v appce — neblokuje se opakováním a nepočítá se jako proběhlé
async function zkratkaProvest(udalost, kdo, now = Date.now(), { zkouska = false } = {}) {
  const z = state.zkratky;
  const nazev = ZKRATKY_UDALOSTI[udalost] + (kdo ? ` (${kdo})` : '');
  if (awayOn()) {
    addLog(`${nazev}: nejsme doma — pokyn ignorován`);
    return 'Nejsme doma — pokyn se ignoruje.';
  }
  const pred = z.posledni && z.posledni[udalost];
  const opakovani = ZKRATKY_KRATCE.has(udalost) ? ZKRATKY_OPAKOVANI_KRATCE_MS : ZKRATKY_OPAKOVANI_MS;
  if (!zkouska && pred && now - pred.kdy < opakovani) return `Už proběhlo v ${fmtPragueTime(pred.kdy)}.`;
  const kroky = [];
  const zkus = async (popis, fn) => {
    try { await fn(); kroky.push(popis); } catch (err) { kroky.push(`${popis} — chyba (${String(err.message).slice(0, 60)})`); }
  };
  if (udalost === 'spanek') {
    if (z.spanek.nocniSvetla) await zkus('noční světla zhasnuta', () => actuateRelay('lightNocni', false, 'jdu spát'));
  } else if (udalost === 'zamceni') {
    // Bez ručního podržení a bez „Nejsme doma": automatika jede dál, jen běžící okno rozvrhu se nedojede
    if (z.zamceni.obeh) {
      await zkus('oběhové čerpadlo vypnuto', async () => {
        z.obehDo = 0;
        obehOknoPreskocit(now);
        if (!(await autoSet('obeh', 'off', 'zamčení', { force: true }))) throw new Error('relé neodpovídá');
      });
    }
    if (z.zamceni.zaluzie) {
      await zkus('žaluzie zataženy', () => { if (!tahomaEnabled) throw new Error('nejsou nastavené'); return scenaZaluzie(); });
    }
  } else if (udalost === 'odemceni') {
    if (z.odemceni.nocniSvetla) await zkus('noční světla rozsvícena', () => actuateRelay('lightNocni', true, 'odemčení'));
  } else {
    if (z.probuzeni.nocniSvetla) await zkus('noční světla rozsvícena', () => actuateRelay('lightNocni', true, 'probuzení'));
    if (z.probuzeni.obehMin > 0) {
      await zkus(`oběhové čerpadlo na ${z.probuzeni.obehMin} min`, async () => {
        await actuateRelay('obeh', true, 'probuzení');
        z.obehDo = now + z.probuzeni.obehMin * 60000;
      });
    }
  }
  const vysledek = kroky.length ? kroky.join(', ') : 'nic nastaveno';
  if (!zkouska) z.posledni = { ...(z.posledni || {}), [udalost]: { kdy: now, kdo: kdo || null, vysledek } };
  addLog(`${nazev}: ${vysledek}`);
  broadcast('zkratky', { zkratky: zkratkyPayload() });
  return vysledek.charAt(0).toUpperCase() + vysledek.slice(1) + '.';
}

app.post('/api/zkratka', async (req, res) => {
  if (ZKRATKY_KLIC) {
    const k = req.get('X-Klic');
    if (typeof k !== 'string' || !k || !safeEqual(k, ZKRATKY_KLIC)) return res.status(401).json({ error: 'Špatný klíč.' });
  }
  const b = req.body || {};
  if (!ZKRATKY_UDALOSTI[b.udalost]) return res.status(400).json({ error: 'Neznámá událost (' + Object.keys(ZKRATKY_UDALOSTI).join(' / ') + ').' });
  const kdo = typeof b.kdo === 'string' ? b.kdo.trim().slice(0, 30) : '';
  try {
    res.json({ reply: await zkratkaProvest(b.udalost, kdo) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post('/api/zkratky/zkouska', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const u = req.body && req.body.udalost;
  if (!ZKRATKY_UDALOSTI[u]) return res.status(400).json({ error: 'Neznámá událost.' });
  try { res.json({ reply: await zkratkaProvest(u, 'zkouška z appky', Date.now(), { zkouska: true }) }); }
  catch (err) { res.status(502).json({ error: err.message }); }
});

app.post('/api/zkratky/nastaveni', (req, res) => {
  if (!requireAuth(req, res)) return;
  const o = zkratkyOver(req.body && req.body.nastaveni);
  if (o.chyba) return res.status(400).json({ error: o.chyba });
  Object.assign(state.zkratky, o.nastaveni);
  state.zkratkyUpraveno = true;
  broadcast('zkratky', { zkratky: zkratkyPayload() });
  res.json({ ok: true, zkratky: zkratkyPayload() });
});

app.post('/api/zkratky/restore', (req, res) => {
  const b = req.body || {};
  const o = zkratkyOver(b.nastaveni);
  if (o.chyba) return res.status(400).json({ error: o.chyba });
  if (!state.zkratkyUpraveno) Object.assign(state.zkratky, o.nastaveni);
  const cas = v => (Number.isFinite(v) && v > 0 ? v : 0);
  if (!state.zkratky.obehDo && cas(b.obehDo) > Date.now()) state.zkratky.obehDo = cas(b.obehDo);
  for (const u of Object.keys(ZKRATKY_UDALOSTI)) {
    const p = b.posledni && b.posledni[u];
    if (!state.zkratky.posledni[u] && p && cas(p.kdy)) {
      state.zkratky.posledni[u] = { kdy: p.kdy, kdo: typeof p.kdo === 'string' ? p.kdo.slice(0, 30) : null,
        vysledek: typeof p.vysledek === 'string' ? p.vysledek.slice(0, 200) : '' };
    }
  }
  broadcast('zkratky', { zkratky: zkratkyPayload() });
  res.json({ ok: true });
});

// Oběhové čerpadlo po probuzení: po nastavených minutách vypnout — ale ne uprostřed
// okna rozvrhu, to si dojede samo
async function zkratkyObehHlidej(now = Date.now()) {
  const z = state.zkratky;
  if (!z.obehDo || now < z.obehDo) return;
  z.obehDo = 0;
  if (obehOknoNyni(now)) return;
  await autoSet('obeh', 'off', 'konec probuzení', { force: true });
}

// ---------- Jídelníček na týden ----------
// Jídelníček vytváří v pátek ráno naplánovaná úloha Claude Code (v rámci předplatného,
// ne přes API) podle jidelnicek/PROMPT.md a pošle ho sem hotový. Appka ho jen ověří,
// uloží, ukáže na stránce Nákup a jeho suroviny dá na nákupní seznam.
const JIDELNICEK_KLIC = (process.env.JIDELNICEK_KLIC || '').trim();
const JIDELNICEK_WEBY = ['maruskaveg.com', 'buchtavtroube.cz', 'receptyodanicky.cz', 'karolinafour.cz'];
const JIDELNICEK_KATEGORIE = ['vecere', 'peceni', 'snidane'];
const JIDELNICEK_TYPY = ['pracovni', 'vikend', 'bez_vareni', 'peceni', 'pracovni_snidane', 'vikend_snidane'];
const JIDELNICEK_STITKY = ['maso', 'vegan', 'ryba', 'tortilla', 'brambory', 'mozzarella', 'cottage', 'tvaroh'];

const JIDELNICEK_NAKUP_KATEGORIE = ['Maso, ryby, tofu a další bílkoviny', 'Mléčné výrobky a sýry', 'Zelenina', 'Ovoce',
  'Pečivo a přílohy', 'Mouky, vločky a suché potraviny', 'Ořechy, semínka a sladké suroviny', 'Dochucovadla a ostatní'];
const JIDELNICEK_RECEPTU_MAX = 20;
const JIDELNICEK_NAKUP_MAX = 120;
const JIDELNICEK_HISTORIE_TYDNU = 6;
const JIDELNICEK_UPOZORNENI_MAX = 3;
const JIDELNICEK_HOTOVO_SKRYT_MS = 12 * 3600000;   // odškrtnuté jídlo zmizí z appky po 12 h
// Doma je vždycky — na nákupní seznam nepatří
const JIDELNICEK_DOMA = ['sul', 'pepr', 'voda', 'studena voda', 'tepla voda', 'horka voda'];
const jidKlic = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

if (!Array.isArray(state.jidelnicekHistorie)) state.jidelnicekHistorie = [];
if (state.jidelnicek === undefined) state.jidelnicek = null;

const jidText = (v, max) => (typeof v === 'string' ? v.trim().replace(/[ \t]+/g, ' ').slice(0, max) : '');
const jidCislo = v => (Number.isFinite(v) && v >= 0 && v < 100000 ? Math.round(v * 10) / 10 : null);

// Odkaz jen na povolené weby (i www.). Kvůli MaruškaVeg i http — jiný její web nemá.
// `kdekoli`: rychlá večeře bez vaření smí být i z jiného webu (na povolených
// webech jich je málo) — pořád jen http(s) odkaz, žádné jiné schéma
function jidelnicekUrl(u, { kdekoli = false } = {}) {
  if (typeof u !== 'string' || u.length > 400) return null;
  let url;
  try { url = new URL(u); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  return kdekoli || JIDELNICEK_WEBY.includes(host) ? url.href : null;
}

// Fotka receptu: jen z povolených webů (a jejich CDN na subdoménách) a z obrázků Bloggeru (MaruškaVeg)
function jidelnicekFotoUrl(u) {
  if (typeof u !== 'string' || u.length > 600) return null;
  let url;
  try { url = new URL(u); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  const ok = JIDELNICEK_WEBY.some(w => host === w || host.endsWith('.' + w))
    || host === 'blogger.googleusercontent.com' || host.endsWith('.bp.blogspot.com');
  return ok ? url.href : null;
}

// Fotka jídla ze stránky receptu: JSON-LD, pak og:image (u Karoliny Four je to logo), pak první obrázek článku
function jidelnicekFotoZeStranky(html) {
  if (typeof html !== 'string') return null;
  const neLogo = u => u && !/logo|cropped|avatar|gravatar|emoji/i.test(u);
  const odesc = u => String(u || '').replace(/\\\//g, '/').replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&amp;/g, '&');
  const kandidati = [];
  for (const m of html.matchAll(/"image"\s*:\s*\{\s*"@type"\s*:\s*"ImageObject"[^}]*?"url"\s*:\s*"([^"]+)"/g)) kandidati.push(odesc(m[1]));
  for (const m of html.matchAll(/"@type"\s*:\s*"Recipe"[\s\S]{0,4000}?"image"\s*:\s*\[?\s*"([^"]+)"/g)) kandidati.push(odesc(m[1]));
  const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
  if (og) kandidati.push(odesc(og[1]));
  for (const m of html.matchAll(/<img[^>]+src=["']([^"']*wp-content\/uploads[^"']+)["']/gi)) kandidati.push(odesc(m[1]));
  for (const u of kandidati) if (neLogo(u) && jidelnicekFotoUrl(u)) return jidelnicekFotoUrl(u);
  return null;
}

const JIDELNICEK_FOTO_ZNOVU_MS = 6 * 3600000;
let jidelnicekFotkyBezi = false;
async function jidelnicekDoplnFotky(now = Date.now()) {
  const j = state.jidelnicek;
  if (!j || jidelnicekFotkyBezi) return 0;
  jidelnicekFotkyBezi = true;
  let nove = 0;
  try {
    for (const r of j.recepty) {
      if (r.foto || !r.zdroj || !r.zdroj.url || (r.fotoPokus && now - r.fotoPokus < JIDELNICEK_FOTO_ZNOVU_MS)) continue;
      r.fotoPokus = now;
      try {
        const res = await fetch(r.zdroj.url, { headers: { 'User-Agent': 'Mozilla/5.0 (SMGhome; recept)' }, signal: AbortSignal.timeout(10000) });
        if (!res.ok) continue;
        const foto = jidelnicekFotoZeStranky((await res.text()).slice(0, 1500000));
        if (foto && state.jidelnicek === j) { r.foto = foto; nove++; }
      } catch { /* web neodpověděl — zkusí se za 6 h */ }
    }
  } finally { jidelnicekFotkyBezi = false; }
  if (nove) {
    broadcast('jidelnicek', { jidelnicek: state.jidelnicek });
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  }
  return nove;
}
if (typeof scheduleEvery === 'function') scheduleEvery(() => { jidelnicekDoplnFotky().catch(() => {}); }, 30 * 60000, 2 * 60000);

function jidelnicekSurovina(s) {
  const nazev = jidText(s && s.nazev, 80);
  if (!nazev) return null;
  return { nazev, mnozstvi: jidCislo(s.mnozstvi), jednotka: jidText(s.jednotka, 20), poznamka: jidText(s.poznamka, 120),
    ...(JIDELNICEK_NAKUP_KATEGORIE.includes(s.kategorie) ? { kategorie: s.kategorie } : {}) };
}

// Ověří plán z úlohy → { plan } nebo { chyba }
// `bezOdkazu`: ruční vložení — převzatý recept, jehož odkaz se nepodařilo ověřit, smí být bez URL
function jidelnicekOver(b, { bezOdkazu = false, now = Date.now(), maxReceptu = JIDELNICEK_RECEPTU_MAX } = {}) {
  if (!b || typeof b !== 'object') return { chyba: 'Chybí jídelníček.' };
  const nakupHotovo = b.nakupHotovo === true;
  const tyden = typeof b.tyden === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.tyden) ? b.tyden : null;
  if (!tyden) return { chyba: 'Chybí tyden (YYYY-MM-DD, pondělí).' };
  if (!Array.isArray(b.recepty) || !b.recepty.length || b.recepty.length > maxReceptu) return { chyba: 'Recepty: 1 až ' + maxReceptu + '.' };
  const recepty = [];
  for (const [i, r] of b.recepty.entries()) {
    const nazev = jidText(r && r.nazev, 120);
    if (!nazev) return { chyba: `Recept ${i + 1}: chybí název.` };
    if (!JIDELNICEK_KATEGORIE.includes(r.kategorie)) return { chyba: `${nazev}: neznámá kategorie.` };
    if (!JIDELNICEK_TYPY.includes(r.typ)) return { chyba: `${nazev}: neznámý typ.` };
    const vlastni = r.vlastni === true;
    let zdroj = null;
    if (!vlastni) {
      const url = jidelnicekUrl(r.zdroj && r.zdroj.url, { kdekoli: r.typ === 'bez_vareni' });
      const bez = bezOdkazu && r.zdroj && !r.zdroj.url && jidText(r.zdroj.web, 60);
      if (!url && !bez) return { chyba: `${nazev}: odkaz musí vést na jeden z povolených webů (${JIDELNICEK_WEBY.join(', ')}).` };
      zdroj = { web: jidText(r.zdroj.web, 60), autor: jidText(r.zdroj.autor, 60), url: url || null };
    }
    const suroviny = (Array.isArray(r.suroviny) ? r.suroviny : []).slice(0, 40).map(jidelnicekSurovina).filter(Boolean);
    if (!suroviny.length) return { chyba: `${nazev}: chybí suroviny.` };
    const v = r.vyziva || {};
    recepty.push({
      kategorie: r.kategorie, typ: r.typ, nazev, vlastni, zdroj, upraveno: jidText(r.upraveno, 300) || null,
      porce: jidText(String(r.porce ?? ''), 80), cas: jidText(String(r.cas ?? ''), 80), suroviny,
      postup: (Array.isArray(r.postup) ? r.postup : []).slice(0, 25).map(x => jidText(x, 600)).filter(Boolean),
      predem: jidText(r.predem, 300), skladovani: jidText(r.skladovani, 300), ohrev: jidText(r.ohrev, 300), forma: jidText(r.forma, 120),
      vyziva: { kcal: jidCislo(v.kcal), bilkoviny: jidCislo(v.bilkoviny), sacharidy: jidCislo(v.sacharidy), tuky: jidCislo(v.tuky) },
      stitky: (Array.isArray(r.stitky) ? r.stitky : []).filter(s => JIDELNICEK_STITKY.includes(s)),
      ...(Number.isFinite(r.hotovo) && r.hotovo > 0 && r.hotovo <= now ? { hotovo: r.hotovo } : {}),
      ...(jidelnicekFotoUrl(r.foto) ? { foto: jidelnicekFotoUrl(r.foto) } : {}),
      ...(r.nahradni === true ? { nahradni: true } : {}),
      // Které suroviny jídla koupit (okno se surovinami u jídla). Bez výběru platí
      // výchozí: nové jídlo všechny, jídlo z minulého týdne žádnou.
      ...(Array.isArray(r.nakupit) ? { nakupit: r.nakupit.filter(x => typeof x === 'string').map(x => jidText(x, 120)).filter(Boolean).slice(0, 40) } : {}),
      ...(typeof r.zMinula === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.zMinula) ? { zMinula: r.zMinula } : {}),
      // Výrobek z Rohlíku vybraný předem v okně u jídla: { surovina: výrobek }
      ...(jidelnicekRohlikOver(r.rohlik, suroviny) ? { rohlik: jidelnicekRohlikOver(r.rohlik, suroviny) } : {}),
      ...(Number.isFinite(r.fotoPokus) && r.fotoPokus > 0 && r.fotoPokus <= now ? { fotoPokus: r.fotoPokus } : {})
    });
  }
  const nakupVstup = Array.isArray(b.nakup) ? b.nakup : [];
  if ((!nakupHotovo && !nakupVstup.length) || nakupVstup.length > JIDELNICEK_NAKUP_MAX) return { chyba: 'Nákup: 1 až ' + JIDELNICEK_NAKUP_MAX + ' položek.' };
  const nakup = [];
  for (const n of nakupVstup) {
    const s = jidelnicekSurovina(n);
    if (!s) return { chyba: 'Nákup: položka bez názvu.' };
    if (!JIDELNICEK_NAKUP_KATEGORIE.includes(n.kategorie)) return { chyba: `Nákup „${s.nazev}": neznámá kategorie.` };
    if (JIDELNICEK_DOMA.includes(jidKlic(s.nazev))) continue;
    nakup.push({ ...s, kategorie: n.kategorie, odhad: n.odhad === true });
  }
  const kontrola = (Array.isArray(b.kontrola) ? b.kontrola : []).slice(0, 40)
    .map(k => ({ bod: jidText(k && k.bod, 160), ok: !!(k && k.ok === true), poznamka: jidText(k && k.poznamka, 300) })).filter(k => k.bod);
  // Žlutý box v appce: jen to nejnutnější, pár krátkých bodů
  const upozorneni = (Array.isArray(b.upozorneni) ? b.upozorneni : []).map(x => jidText(x, 160)).filter(Boolean).slice(0, JIDELNICEK_UPOZORNENI_MAX);
  return { plan: { tyden, recepty, nakup, kontrola, upozorneni, ...(nakupHotovo ? { nakupHotovo: true } : {}),
    ...(b.nakupPotvrzeno === false && !nakupHotovo ? { nakupPotvrzeno: false } : {}) } };
}

// „375 g", „2 ks (odhad)" — co se ukáže u položky na seznamu
function jidelnicekMnozstvi(n) {
  const cislo = n.mnozstvi === null ? '' : String(n.mnozstvi).replace('.', ',');
  const m = [cislo, n.jednotka].filter(Boolean).join(' ');
  return (m || '') + (n.odhad ? (m ? ' (odhad)' : 'odhad') : '');
}

// Suroviny z jídelníčku na nákupní seznam: staré nekoupené z minulého jídelníčku pryč,
// ruční položky a už odškrtnuté zůstanou
function jidelnicekNaSeznam(plan, now = Date.now()) {
  state.nakup = state.nakup.filter(x => x.zdroj !== 'jidelnicek' || x.koupeno);
  let t = now;
  for (const n of plan.nakup) {
    if (state.nakup.filter(x => !x.koupeno).length >= NAKUP_MAX || state.nakup.length >= NAKUP_CELKEM_MAX) break;
    let id;
    while (!id || state.nakup.some(x => x.id === id)) id = 'n_' + Math.random().toString(36).slice(2, 10).padEnd(8, '0');
    const mnozstvi = jidelnicekMnozstvi(n);
    state.nakup.push({ id, text: (n.nazev + (mnozstvi ? ' ' + mnozstvi : '')).slice(0, NAKUP_TEXT_MAX), t: t++,
      nazev: n.nazev, mnozstvi, kategorie: n.kategorie, zdroj: 'jidelnicek', ...(n.vyber ? { vyber: n.vyber } : {}) });
  }
  broadcast('nakup', { nakup: state.nakup });
}


// Neuvařená jídla z minulého jídelníčku zůstávají (nakoupeno na ně už je) a nová
// přibudou před ně. Starší než 14 dní se dál nevláčí. Stejný týden = oprava, přepíše vše.
const JIDELNICEK_PREVOD_DNI = 14;
function jidelnicekZbyva(plan) {
  const st = state.jidelnicek;
  if (!st || st.tyden === plan.tyden) return [];
  const den = t => Date.parse(t + 'T12:00:00Z') / 86400000;
  return st.recepty.filter(r => !r.hotovo && !r.nahradni)
    // Nový týden: výběr surovin k dokoupení začíná načisto
    .map(({ nakupit, ...r }) => ({ ...r, zMinula: r.zMinula || st.tyden }))
    .filter(r => den(plan.tyden) - den(r.zMinula) <= JIDELNICEK_PREVOD_DNI);
}

// Do historie jdou jen opravdu vybraná (nenáhradní) nová jídla
function jidelnicekDoHistorie(tyden, recepty) {
  const vybrane = recepty.filter(r => !r.nahradni && !r.zMinula);
  const zaznam = { tyden, nazvy: vybrane.map(r => r.nazev), ryba: vybrane.some(r => r.stitky.includes('ryba')) };
  state.jidelnicekHistorie = [zaznam, ...state.jidelnicekHistorie.filter(h => h.tyden !== tyden)]
    .sort((a, c) => (a.tyden < c.tyden ? 1 : -1)).slice(0, JIDELNICEK_HISTORIE_TYDNU);
}

// Nový jídelníček z úlohy čeká na výběr (✕ smazat, aktivovat náhradní) — na seznam
// jde až po „Přidat na nákupní seznam". Ručně vložený týden (nakupHotovo) je rovnou hotový.
function jidelnicekUloz(plan, now = Date.now()) {
  const zbyva = jidelnicekZbyva(plan);
  const potvrzeno = !!plan.nakupHotovo;
  state.jidelnicek = { ...plan, recepty: [...plan.recepty, ...zbyva], vytvoreno: now, nakupPotvrzeno: potvrzeno };
  jidelnicekDoHistorie(plan.tyden, plan.recepty);
  if (potvrzeno) jidelnicekNaSeznam({ nakup: [] }, now);
  broadcast('jidelnicek', { jidelnicek: state.jidelnicek });
}

// Nákup ze surovin vybraných jídel: sloučit stejný název a jednotku (kg→g, l→ml),
// sůl a pepř vynechat. Kategorie, poznámka a odhad z nákupu úlohy, jinak ze suroviny.
const JIDELNICEK_PREVOD = { kg: ['g', 1000], l: ['ml', 1000], dl: ['ml', 100] };
function jidelnicekSecti(recepty, nakupUlohy = []) {
  const jedn = (m, j) => { const p = JIDELNICEK_PREVOD[jidKlic(j)]; return p && m !== null ? [m * p[1], p[0]] : [m, j || '']; };
  const zUlohy = new Map(nakupUlohy.map(n => { const [, j] = jedn(n.mnozstvi, n.jednotka); return [jidKlic(n.nazev) + '|' + jidKlic(j), n]; }));
  const out = new Map();
  for (const r of recepty) for (const x of r.suroviny) {
    if (JIDELNICEK_DOMA.includes(jidKlic(x.nazev))) continue;
    const [m, j] = jedn(x.mnozstvi, x.jednotka);
    const k = jidKlic(x.nazev) + '|' + (m === null ? '?' + jidKlic(j) : jidKlic(j));
    const u = zUlohy.get(jidKlic(x.nazev) + '|' + jidKlic(j));
    const p = out.get(k);
    const vyber = r.rohlik && r.rohlik[x.nazev];
    if (p) {
      if (m !== null) p.mnozstvi = Math.round((p.mnozstvi + m) * 1000) / 1000;
      if (vyber && !p.vyber) p.vyber = vyber;
      continue;
    }
    out.set(k, { nazev: x.nazev, mnozstvi: m, jednotka: m === null ? '' : j, odhad: m === null || !!(u && u.odhad),
      poznamka: (u && u.poznamka) || (m === null ? j : x.poznamka) || '',
      kategorie: (u && u.kategorie) || x.kategorie || 'Dochucovadla a ostatní', ...(vyber ? { vyber } : {}) });
  }
  // Když součet sedí na položku úlohy, ponechat její jednotku („0,5 l", ne „500 ml")
  return [...out.values()].map(n => {
    if (n.mnozstvi === null) return n;
    const u = zUlohy.get(jidKlic(n.nazev) + '|' + jidKlic(n.jednotka));
    if (!u || u.mnozstvi === null) return n;
    const [m] = jedn(u.mnozstvi, u.jednotka);
    return Math.abs(m - n.mnozstvi) <= Math.max(0.01 * n.mnozstvi, 0.001) ? { ...n, mnozstvi: u.mnozstvi, jednotka: u.jednotka } : n;
  });
}

// Výrobky z Rohlíku vybrané u surovin jídla: jen platné a jen k surovinám toho jídla
function jidelnicekRohlikOver(v, suroviny) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof nakupVyberOver !== 'function') return null;
  const nazvy = new Set(suroviny.map(x => x.nazev));
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (!nazvy.has(k)) continue;
    const vy = nakupVyberOver(x);
    if (vy) out[k] = vy;
  }
  return Object.keys(out).length ? out : null;
}

// Suroviny jídla, které se mají koupit: výběr z okna u jídla, jinak výchozí —
// nové jídlo všechny, jídlo z minulého týdne (na to už je nakoupeno) žádnou.
function jidelnicekVybraneSuroviny(r) {
  if (Array.isArray(r.nakupit)) return r.suroviny.filter(x => r.nakupit.includes(x.nazev));
  return r.zMinula ? [] : r.suroviny;
}
// Co jde na nákup: vybrané suroviny neuvařených jídel. Náhradní a uvařená nikdy.
function jidelnicekKNakupu(recepty) {
  return recepty.filter(r => !r.nahradni && !r.hotovo)
    .map(r => ({ ...r, suroviny: jidelnicekVybraneSuroviny(r) }))
    .filter(r => r.suroviny.length);
}

const jidelnicekNepotvrzeny = res => {
  const j = state.jidelnicek;
  if (!j) { res.status(404).json({ error: 'Jídelníček není.' }); return null; }
  if (j.nakupPotvrzeno !== false) { res.status(409).json({ error: 'Výběr už je potvrzený a na nákupním seznamu.' }); return null; }
  return j;
};

// ✕ smazat / aktivovat náhradní — jen před potvrzením a jen u nových jídel
app.post('/api/jidelnicek/recept', (req, res) => {
  if (!requireAuth(req, res)) return;
  const j = jidelnicekNepotvrzeny(res);
  if (!j) return;
  const b = req.body || {};
  const r = Number.isInteger(b.index) ? j.recepty[b.index] : null;
  if (!r || r.nazev !== b.nazev) return res.status(404).json({ error: 'Recept se mezitím změnil — obnov stránku.' });
  if (r.zMinula) return res.status(400).json({ error: 'Jídlo z minulého týdne se tu nemaže.' });
  if (b.akce === 'smazat') j.recepty.splice(b.index, 1);
  else if (b.akce === 'aktivovat' && r.nahradni) delete r.nahradni;
  else return res.status(400).json({ error: 'Neznámá akce.' });
  broadcast('jidelnicek', { jidelnicek: j });
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  res.json({ ok: true, jidelnicek: j });
});

// „Přidat na nákupní seznam": suroviny vybraných nových jídel na seznam, náhradní pryč
// Okno se surovinami u jídla: které koupit. Platí i po potvrzení výběru — nově
// zaškrtnuté suroviny se pak rovnou přidají na seznam (k tomu, co tam je).
app.post('/api/jidelnicek/nakup-jidla', (req, res) => {
  if (!requireAuth(req, res)) return;
  const j = state.jidelnicek;
  if (!j) return res.status(404).json({ error: 'Jídelníček není.' });
  const b = req.body || {};
  const r = Number.isInteger(b.index) ? j.recepty[b.index] : null;
  if (!r || r.nazev !== b.nazev) return res.status(404).json({ error: 'Recept se mezitím změnil — obnov stránku.' });
  if (r.nahradni) return res.status(400).json({ error: 'Náhradní jídlo nejdřív aktivuj.' });
  if (!Array.isArray(b.nakupit)) return res.status(400).json({ error: 'Chybí výběr surovin.' });
  const nazvy = new Set(r.suroviny.map(x => x.nazev));
  const vyber = [...new Set(b.nakupit.filter(x => typeof x === 'string' && nazvy.has(x)))];
  // Jen se uloží — na nákupní seznam to jde až tlačítkem „Přidat na nákupní seznam"
  r.nakupit = vyber;
  // Výrobky z Rohlíku vybrané předem (bez pole = beze změny)
  if (b.rohlik !== undefined) {
    const v = jidelnicekRohlikOver(b.rohlik, r.suroviny);
    if (v) r.rohlik = v; else delete r.rohlik;
    // Vybraný výrobek je od teď „známý", i kdyby se nakonec nekoupil
    if (typeof rohlikZapamatuj === 'function') for (const [sur, vy] of Object.entries(v || {})) rohlikZapamatuj(sur, vy);
    // Už je to na nákupním seznamu: výběr se promítne i tam (u nekoupených položek)
    let zmena = false;
    for (const [sur, vy] of Object.entries(v || {})) {
      for (const x of state.nakup || []) {
        if (x.zdroj !== 'jidelnicek' || x.koupeno || x.kosik || jidKlic(x.nazev) !== jidKlic(sur)) continue;
        if (x.vyber && x.vyber.productId === vy.productId) continue;
        x.vyber = vy; delete x.vyprodano; zmena = true;
      }
    }
    if (zmena) broadcast('nakup', { nakup: state.nakup });
  }
  broadcast('jidelnicek', { jidelnicek: j });
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  res.json({ ok: true, jidelnicek: j });
});

app.post('/api/jidelnicek/potvrdit', (req, res) => {
  if (!requireAuth(req, res)) return;
  const j0 = state.jidelnicek;
  // Už potvrzený: znovu přidat uložený součet (např. po smazání seznamu); bez duplicit,
  // protože jidelnicekNaSeznam nejdřív odebere nekoupené položky jídelníčku
  if (j0 && j0.nakupPotvrzeno !== false) {
    if (!j0.nakup || !j0.nakup.length) return res.status(400).json({ error: 'V jídelníčku nejsou suroviny k přidání.' });
    // Přepočítat jen z vybraných neuvařených jídel — na uvařená (s fajfkou) se už nekupuje
    const nakup = jidelnicekSecti(jidelnicekKNakupu(j0.recepty), j0.nakup);
    if (!nakup.length) {
      const vse = j0.recepty.filter(r => !r.nahradni).every(r => r.hotovo);
      return res.status(400).json({ error: vse ? 'Všechna jídla jsou uvařená — není co přidat.' : 'Není vybrané žádné jídlo k nákupu.' });
    }
    jidelnicekNaSeznam({ nakup }, Date.now());
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
    return res.json({ ok: true, polozek: nakup.length, znovu: true, jidelnicek: j0 });
  }
  const j = jidelnicekNepotvrzeny(res);
  if (!j) return;
  const nove = j.recepty.filter(r => !r.nahradni && !r.zMinula);
  const vybrane = jidelnicekKNakupu(j.recepty);
  const nakup = jidelnicekSecti(vybrane, j.nakup);
  // Nic vybraného (všechno odškrtnuté): nepotvrzovat naprázdno
  if (!nakup.length) return res.status(400).json({ error: 'Není vybraná žádná surovina — u jídla otevři 🛒 a zaškrtni, co koupit.' });
  j.recepty = j.recepty.filter(r => !r.nahradni);
  j.nakup = nakup;
  j.nakupPotvrzeno = true;
  jidelnicekDoHistorie(j.tyden, j.recepty);
  jidelnicekNaSeznam({ nakup }, Date.now());
  broadcast('jidelnicek', { jidelnicek: j });
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  addLog(`Jídelníček: vybráno ${nove.length} jídel, nakupuje se na ${vybrane.length}, ${nakup.length} položek na nákupní seznam`);
  res.json({ ok: true, polozek: nakup.length, jidelnicek: j });
});

app.post('/api/jidelnicek/import', (req, res) => {
  if (JIDELNICEK_KLIC) {
    const k = req.get('X-Klic');
    if (typeof k !== 'string' || !k || !safeEqual(k, JIDELNICEK_KLIC)) return res.status(401).json({ error: 'Špatný klíč.' });
  }
  const o = jidelnicekOver(req.body, { bezOdkazu: req.body && req.body.nakupHotovo === true });
  if (o.chyba) return res.status(400).json({ error: o.chyba });
  jidelnicekUloz(o.plan);
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  jidelnicekDoplnFotky().catch(() => {});
  const vecere = o.plan.recepty.filter(r => r.kategorie === 'vecere').length;
  const nahr = o.plan.recepty.filter(r => r.nahradni).length;
  addLog(`Jídelníček na týden od ${o.plan.tyden}: ${o.plan.recepty.length - nahr} jídel + ${nahr} náhradních, čeká na výběr`);
  if (!o.plan.nakupHotovo) sendPushToAll('🍽️ Jídelníček na příští týden', `${vecere - o.plan.recepty.filter(r => r.nahradni && r.kategorie === 'vecere').length} večeří je hotových — vyber jídla a přidej je na nákupní seznam.`, { log: false }).catch(() => {});
  res.json({ ok: true, receptu: o.plan.recepty.length, polozek: o.plan.nakup.length });
});

// Odškrtnuté (uvařené) jídlo: v appce přeškrtnuté, po 12 h zmizí
app.post('/api/jidelnicek/hotovo', (req, res) => {
  if (!requireAuth(req, res)) return;
  const j = state.jidelnicek;
  const b = req.body || {};
  if (!j || !Number.isInteger(b.index) || !j.recepty[b.index]) return res.status(404).json({ error: 'Recept už v jídelníčku není.' });
  if (typeof b.hotovo !== 'boolean') return res.status(400).json({ error: 'Chybí hotovo (true/false).' });
  if (b.hotovo) j.recepty[b.index].hotovo = Date.now(); else delete j.recepty[b.index].hotovo;
  broadcast('jidelnicek', { jidelnicek: j });
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  res.json({ ok: true, jidelnicek: j });
});

// Pro úlohu: co bylo v minulých týdnech (opakování, ryba jednou za 14 dní)
app.get('/api/jidelnicek/historie', (req, res) => {
  // Suroviny, ke kterým appka zná výrobek na Rohlíku — úloha je má pojmenovat stejně
  const zname = [...new Set([...Object.entries(state.rohlikVyber || {}).map(([k, v]) => (v && v.text) || k),
    ...Object.values(state.rohlikNauceno || {}).map(v => v && v.surovina).filter(Boolean)])].sort((a, c) => a.localeCompare(c, 'cs'));
  // Neuvařená jídla, která v jídelníčku zůstanou i po novém generování — neopakovat, nenakupovat
  const zbyva = state.jidelnicek ? state.jidelnicek.recepty.filter(r => !r.hotovo && !r.nahradni).map(r => r.nazev) : [];
  res.json({ ok: true, weby: JIDELNICEK_WEBY, doma: ['sůl', 'pepř'], zname, zbyva, historie: state.jidelnicekHistorie });
});

// Záloha po nasazení — jen když appka ještě nic nemá
app.post('/api/jidelnicek/restore', (req, res) => {
  const b = req.body || {};
  if (!state.jidelnicek && b.jidelnicek) {
    const o = jidelnicekOver(b.jidelnicek, { bezOdkazu: true, maxReceptu: 2 * JIDELNICEK_RECEPTU_MAX });
    if (!o.chyba) state.jidelnicek = { ...o.plan, vytvoreno: Number.isFinite(b.jidelnicek.vytvoreno) ? b.jidelnicek.vytvoreno : 0 };
  }
  if (!state.jidelnicekHistorie.length && Array.isArray(b.historie)) {
    state.jidelnicekHistorie = b.historie.slice(0, JIDELNICEK_HISTORIE_TYDNU)
      .filter(h => h && typeof h.tyden === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(h.tyden) && Array.isArray(h.nazvy))
      .map(h => ({ tyden: h.tyden, nazvy: h.nazvy.slice(0, JIDELNICEK_RECEPTU_MAX).map(x => jidText(x, 120)).filter(Boolean), ryba: h.ryba === true }));
  }
  broadcast('jidelnicek', { jidelnicek: state.jidelnicek });
  res.json({ ok: true });
});

// ---------- Trvalé úložiště (Upstash Redis přes REST) ----------
// Render free tier startuje po každém nasazení s prázdnou pamětí a nemá disk, takže
// historie doteď žila jen v telefonu — a ten umí vrátit jen to, co sám viděl otevřený.
// Server si proto ukládá vlastní zálohu do Upstash (jeden klíč, gzip + base64) a po
// startu si ji sám natáhne. Obnova jde SCHVÁLNĚ přes vlastní /restore endpointy: jsou
// to tytéž cesty, kterými data vrací telefon, takže platí stejná kontrola i stejné
// slučování a není to napsané dvakrát.
const STORE_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const STORE_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const STORE_KEY = `${process.env.STORE_PREFIX || 'solax'}:state`;
const storeEnabled = !!(STORE_URL && STORE_TOKEN);
const STORE_SAVE_MS = 10 * 60 * 1000;   // Upstash free tier má strop na počet příkazů
const STORE_TIMEOUT_MS = 8000;

// Pořadí je pořadí obnovy. Režim automatiky jde první (zima mění chování všeho
// ostatního), typ dne u wallboxu poslední — spouští přepočet režimu a ten už má
// mít pod sebou hotová data.
const STORE_POSTS = [
  '/api/automation/restore',
  '/api/zkratky/restore',
  '/api/jidelnicek/restore',
  '/api/aquarea/program/restore',
  '/api/tempauto/restore',
  '/api/pool/force/restore',
  '/api/pool/temp/restore',
  '/api/away/restore',
  '/api/history/restore',
  '/api/wallbox-history/restore',
  '/api/boiler-history/restore',
  '/api/aircon-history/restore',
  '/api/wb-mode-history/restore',
  '/api/log/restore',
  '/api/timeline/restore',
  '/api/pvdays/restore',
  '/api/wbdays/restore',
  '/api/wb-nabijeni/restore',
  '/api/pool-days/restore',
  '/api/usage-days/restore',
  '/api/sauna-days/restore',
  '/api/sauna/nahrev/restore',
  '/api/sauna/zapnuto/restore',
  '/api/pripominky/restore',
  '/api/terminy/restore',
  '/api/nakup/restore',
  '/api/nakup/oblibene/restore',
  '/api/rohlik/vyber/restore',
  '/api/rohlik/nauceno/restore',
  '/api/site-dny/restore',
  '/api/months/restore',
  '/api/aquarea/spotreba/restore',
  '/api/spotreba/restore',
  '/api/solinator/restore',
  '/api/timers/restore',
  '/api/blinds/schedule/restore',
  '/api/tv-rozvrh/restore',
  '/api/prazdniny/restore',
  '/api/loznice-zavreno/restore',
  '/api/zapad-delay/restore',
  '/api/zavlaha/zony/restore',
  '/api/zavlaha/dny/restore',
  '/api/runtime/restore',
  '/api/wallbox/daytype/restore'
];

// Pro každý endpoint přesně to tělo, jaké mu posílá telefon — jiný tvar by neprošel
// jeho kontrolou.
function storeSnapshot() {
  const rt = state.runtime;
  const posts = {
    '/api/automation/restore': { mode: state.autoMode },
    '/api/tempauto/restore': {
      tempAutoOn: state.tempAutoOn,
      tempAutoOnRooms: state.tempAutoOnRooms,
      tempAutoWinter: state.tempAutoWinter,
      tempAutoWinterRooms: state.tempAutoWinterRooms
    },
    '/api/pool/force/restore': { until: state.poolForce.until },
    '/api/pool/temp/restore': { c: state.poolTemp.c, at: state.poolTemp.at },
    '/api/away/restore': { since: (state.away && state.away.since) || 0, tempAutoPred: (state.away && state.away.tempAutoPred) || [],
      aquareaPred: (state.away && state.away.aquareaPred) || null },
    '/api/aquarea/program/restore': { program: state.aquareaProgram },
    '/api/zkratky/restore': (z => ({ nastaveni: { probuzeni: z.probuzeni, spanek: z.spanek, zamceni: z.zamceni, odemceni: z.odemceni },
      obehDo: z.obehDo || 0, posledni: z.posledni }))(state.zkratky || {}),
    '/api/jidelnicek/restore': { jidelnicek: state.jidelnicek, historie: state.jidelnicekHistorie },
    '/api/history/restore': { points: state.history },
    '/api/wallbox-history/restore': { points: state.wallboxHistory },
    '/api/boiler-history/restore': { points: state.boilerHistory },
    '/api/aircon-history/restore': { points: state.airconHistory },
    '/api/wb-mode-history/restore': { entries: state.wbModeHistory },
    '/api/log/restore': { entries: state.log },
    '/api/timeline/restore': { timeline: state.timeline },
    '/api/pvdays/restore': { pvDays: state.pvDays },
    '/api/wbdays/restore': { wbDays: state.wbDays },
    '/api/wb-nabijeni/restore': { nabijeni: state.wbNabijeni || [] },
    '/api/pool-days/restore': { poolDays: state.poolDays },
    '/api/usage-days/restore': { usageDays: state.usageDays },
    '/api/sauna-days/restore': { saunaDays: state.saunaDays },
    '/api/sauna/nahrev/restore': { zaznamy: state.saunaNahrev.zaznamy, bezici: state.saunaNahrev.bezici },
    '/api/sauna/zapnuto/restore': { od: state.saunaZapnuto.od, naposledy: state.saunaZapnuto.naposledy },
    '/api/pripominky/restore': { pripominky: state.pripominky },
    // Jen co člověk opravdu uložil (výchozí data jsou v kódu); nese i odeslaná upozornění
    ...(state.terminy ? { '/api/terminy/restore': { terminy: state.terminy } } : {}),
    '/api/nakup/restore': { nakup: state.nakup },
    '/api/nakup/oblibene/restore': { polozky: state.nakupOblibene || [], doplneno: NAKUP_OBLIBENE_DOPLNENI },
    '/api/rohlik/vyber/restore': { vyber: state.rohlikVyber },
    '/api/rohlik/nauceno/restore': { nauceno: state.rohlikNauceno },
    '/api/site-dny/restore': { siteDny: state.siteDny },
    '/api/months/restore': { months: state.months },
    '/api/aquarea/spotreba/restore': { dny: state.tcSpotreba.dny, ts: state.tcSpotreba.ts, historie: !!state.tcSpotreba.historie,
      hodiny: state.tcSpotreba.hodiny || [] },
    '/api/spotreba/restore': { citace: (state.spotreba || {}).citace || {}, pv: (state.spotreba || {}).pv || {},
      doplneno: (state.spotreba || {}).doplneno || null, teploty: (state.spotreba || {}).teploty || {} },
    '/api/solinator/restore': { ...state.solinator },
    '/api/timers/restore': {
      savedAt: Date.now(), relay: relayTimers, blinds: blindTimers, aircon: airconTimers,
      sauna: saunaTimers
    },
    // Rozvrh je nastavení od člověka — bez tohohle by ho každé nasazení smazalo
    '/api/blinds/schedule/restore': { savedAt: blindRulesAt, rules: blindRules },
    // Jen co člověk uložil — výchozí rozvrh je v kódu
    ...(state.tvRozvrh ? { '/api/tv-rozvrh/restore': { rozvrh: state.tvRozvrh } } : {}),
    '/api/prazdniny/restore': { datum: state.prazdniny },
    '/api/loznice-zavreno/restore': { datum: state.lozniceZavrenoRano || null },
    '/api/zapad-delay/restore': { minut: state.zapadDelayMin },
    '/api/zavlaha/zony/restore': { nazvy: zavlahaNazvy, skryte: zavlahaSkryte, minuty: zavlahaVolbaMinut },
    '/api/zavlaha/dny/restore': { dny: state.zavlahaDny },
    '/api/runtime/restore': { date: rt.date, ms: rt.ms, wh: rt.wh, yesterday: rt.yesterday },
    '/api/wallbox/daytype/restore': {
      dayType: state.wbDayType.manual, until: state.wbDayType.until
    }
  };
  // Drobnosti, které vlastní /restore endpoint nemají. Po startu je server přebírá
  // rovnou — do prázdného stavu není co slučovat.
  const primo = {
    wbAuto: state.wbAuto,
    tempAuto: state.tempAuto,
    manualHold: state.manualHold,
    // Kdy naposledy které relé dostalo povel — po nasazení podle toho poznáme,
    // jestli ho ještě drží jeho vlastní časovač (viz releBezi)
    lastCmd,
    // Držená FAST západka po vybité baterce — bez ní by nasazení večer poslalo auto
    // zpátky na GREEN, i když se ráno rozhodlo jinak
    wbLowSocUntil: state.wbLowSoc.until,
    assistantLog: state.assistantLog,
    // Poslední ON/OFF světel z TaHomy, která stav sama nehlásí (RTS)
    tahomaSpinace,
    // Saunování (od/konec a co už příprava udělala) — nasazení uprostřed sauny
    // by jinak ložnici vytáhlo znovu a po sauně nevědělo, od kdy čekat
    saunaRelace: state.saunaRelace,
    // Od kdy sekačka mlčí — po nasazení by se hodina do připomínky počítala znovu
    sekackaOfflineOd: (state.sekacka && state.sekacka.offlineOd) || 0,
    // Kdy naposledy posekala a poslední součty — bez nich by první čtení po
    // nasazení datum ztratilo, nebo nepoznalo posečení během nasazování
    sekackaPosekano: (state.sekacka && state.sekacka.posekano) || null,
    rozvrhVerze: state.rozvrhVerze || 0,
    saunaPoMin: state.saunaPoMin || 15,
    // Neodkliknuté upozornění musí přežít nasazení
    oznameni: state.oznameni,
    // Přihlášení k Rohlíku — bez něj by se po každém nasazení muselo přihlašovat znovu
    rohlikOauth: state.rohlikOauth,
    // BMW: přihlášení (tokeny, VIN) a poslední údaje z auta — tokeny nikdy do appky ani do zálohy
    bmwOauth: state.bmwOauth || null,
    bmwHodnotyEv: state.bmwHodnotyEv || {},
    // Wallbox s i5: ruční režim drží do odpojení auta, „Do práce 100 %" do té cesty
    wbRucne: state.wbRucne || null,
    // Bazén: denní řada, ruční zápisy vody (pH, Cl, Solinátor %) a rozběhnutý dnešek
    bazenDny: state.bazenDny || [],
    bazenZapisy: state.bazenZapisy || [],
    bazenDnes: state.bazenDnes || null,
    bazenKryt: state.bazenKryt || null,
    bazenKrytVzorky: state.bazenKrytVzorky || [],
    parkovani: state.parkovani || null,
    parkVzorky: state.parkVzorky || [],
    problemy: state.problemy || [],
    cestySmazane: state.cestySmazane || {},
    evSocRef: state.evSocRef || null,
    bmwPosledniDotaz: state.bmwPosledniDotaz || 0,
    bmwPopisovace: state.bmwPopisovace || {},
    // Kdy naposledy přišel push o slabé baterii čidla — nasazení ho nesmí poslat znovu
    sensorBaterieVarovano: state.sensorBaterieVarovano || {},
    // Cookies webu Rohlíku (schválené zařízení) — jen sem, nikdy do appky ani do logu
    rohlikWebCookies: state.rohlikWebCookies || null,
    // Kdy odešel týdenní report — nasazení v neděli večer ho nesmí poslat podruhé
    tydenReport: state.tydenReport || null,
    // Časovač vypnutí sauny musí přežít nasazení
    saunaVypnoutV: state.saunaVypnoutV || null,
    // Hodinové koše posledních 24 h — nasazení by jinak přehled vynulovalo
    hodiny24: state.hodiny24 || [],
    // Pračka a sušička: stav počítadel (od něj se počítá přírůstek) a dny
    prackyCitac: state.prackyCitac || {},
    prackyBehy: state.prackyBehy || {},
    // Kdy se naposled hlásila neobvyklá noc a měsíční shrnutí (nasazení je nesmí poslat znovu)
    nocHlaseno: state.nocHlaseno || null,
    mesicReport: state.mesicReport || null,
    // Zásuvka s nabíječkou VW: počítadlo a denní kWh
    vwZasuvkaCitac: typeof state.vwZasuvkaCitac === 'number' ? state.vwZasuvkaCitac : null,
    vwZasuvkaDny: state.vwZasuvkaDny || [],
    vwZasAuto: state.vwZasAuto || null,
    prackyDny: state.prackyDny || [],
    push: Array.from(pushSubscriptions.values())
  };
  return { v: 1, at: Date.now(), posts, primo };
}

function storeApplyPrimo(p) {
  if (!p || typeof p !== 'object') return;
  const now = Date.now();
  if (p.tahomaSpinace && typeof p.tahomaSpinace === 'object') {
    for (const [url, v] of Object.entries(p.tahomaSpinace)) {
      // Co mezitím přišlo po startu, je novější než záloha
      if (typeof url !== 'string' || url.length > 200 || tahomaSpinace[url]) continue;
      if (!v || typeof v.on !== 'boolean' || !Number.isFinite(v.at) || v.at > now) continue;
      tahomaSpinace[url] = { on: v.on, at: v.at };
    }
  }
  if (typeof p.wbAuto === 'boolean') state.wbAuto = p.wbAuto;
  // Pračka/sušička: počítadlo ze zálohy patří k měsíčním součtům ze stejné zálohy —
  // přírůstek od něj pokryje i dobu nasazení. Co už přečetl tenhle server, má přednost.
  if (typeof p.vwZasuvkaCitac === 'number' && typeof state.vwZasuvkaCitac !== 'number') state.vwZasuvkaCitac = p.vwZasuvkaCitac;
  if (Array.isArray(p.vwZasuvkaDny)) {
    const ma = new Map((state.vwZasuvkaDny || []).map(x => [x.d, x]));
    for (const x of p.vwZasuvkaDny) {
      if (!x || typeof x.d !== 'string' || typeof x.wh !== 'number') continue;
      const m = ma.get(x.d);
      if (!m || m.wh < x.wh) ma.set(x.d, { d: x.d, wh: x.wh });
    }
    state.vwZasuvkaDny = [...ma.values()].sort((a, b) => a.d.localeCompare(b.d)).slice(-800);
  }
  if (p.prackyBehy && typeof p.prackyBehy === 'object') {
    if (!state.prackyBehy) state.prackyBehy = {};
    for (const k of Object.keys(PRACKY)) {
      const b = p.prackyBehy[k];
      // Běh ze zálohy je starší → jeho začátek platí, i když už si server začal nový
      if (b && [b.od, b.bral, b.t].every(Number.isFinite) && now - b.t < PRACKY_STARE_MS) {
        const ted = state.prackyBehy[k];
        state.prackyBehy[k] = ted ? { ...ted, od: b.od, wh0: b.wh0 } : { ...b };
      }
    }
  }
  if (typeof p.nocHlaseno === 'string' && !(state.nocHlaseno >= p.nocHlaseno)) state.nocHlaseno = p.nocHlaseno;
  if (typeof p.mesicReport === 'string' && !(state.mesicReport >= p.mesicReport)) state.mesicReport = p.mesicReport;
  if (p.prackyCitac && typeof p.prackyCitac === 'object') {
    if (!state.prackyCitac || typeof state.prackyCitac !== 'object') state.prackyCitac = {};
    for (const k of Object.keys(PRACKY)) {
      const v = p.prackyCitac[k];
      if (typeof state.prackyCitac[k] !== 'number' && typeof v === 'number' && Number.isFinite(v) && v >= 0) state.prackyCitac[k] = v;
    }
  }
  if (Array.isArray(p.prackyDny)) {
    const mam = new Map((state.prackyDny || []).map(x => [x.d, x]));
    for (const x of p.prackyDny) {
      if (!x || typeof x.d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x.d)) continue;
      const r = mam.get(x.d) || { d: x.d, pracka: 0, susicka: 0 };
      for (const k of Object.keys(PRACKY)) if (Number.isFinite(x[k]) && x[k] > (r[k] || 0)) r[k] = x[k];
      mam.set(x.d, r);
    }
    state.prackyDny = [...mam.values()].sort((a, b) => a.d.localeCompare(b.d)).slice(-PRACKY_DNU);
  }
  // Hodinové koše: co přišlo ze zálohy a server ještě nemá (podle startu hodiny)
  if (Array.isArray(p.hodiny24)) {
    const mam = new Map((state.hodiny24 || []).map(x => [x.h, x]));
    for (const x of p.hodiny24) {
      if (!x || !Number.isFinite(x.h) || x.h > now || x.h <= now - HODINY24_MAX * 3600000 || mam.has(x.h)) continue;
      const k = { h: x.h };
      for (const [kl, v] of Object.entries(x)) if (kl !== 'h' && kl.length <= 10 && Number.isFinite(v) && v >= 0) k[kl] = v;
      mam.set(x.h, k);
    }
    state.hodiny24 = [...mam.values()].sort((a, b) => a.h - b.h);
  }
  if (Number.isFinite(p.sekackaOfflineOd) && p.sekackaOfflineOd > 0 && p.sekackaOfflineOd <= now
      && state.sekacka && !state.sekacka.offlineOd && !state.sekacka.kdy) {
    state.sekacka.offlineOd = p.sekackaOfflineOd;
  }
  const sp = p.sekackaPosekano;
  if (sp && typeof sp === 'object' && state.sekacka) {
    const cislo = v => (Number.isFinite(v) && v >= 0 ? v : null);
    const kdy = Number.isFinite(sp.kdy) && sp.kdy > 0 && sp.kdy <= now ? sp.kdy : 0;
    const ted = state.sekacka.posekano;
    if (!ted || (ted.plocha === null && ted.sekundy === null)) {
      state.sekacka.posekano = { kdy, plocha: cislo(sp.plocha), sekundy: cislo(sp.sekundy) };
    } else if (!ted.kdy && kdy) {
      // Čtení po startu už bylo — datum ze zálohy platí, jen když se od té doby
      // součty nepohnuly; jinak sekala během nasazování a kdy přesně, nevíme
      const beze = (a, b) => a === null || b === null || a === b;
      if (beze(ted.plocha, cislo(sp.plocha)) && beze(ted.sekundy, cislo(sp.sekundy))) ted.kdy = kdy;
    }
  }
  if (Number.isFinite(p.rozvrhVerze) && p.rozvrhVerze > (state.rozvrhVerze || 0)) state.rozvrhVerze = p.rozvrhVerze;
  if (Number.isFinite(p.saunaVypnoutV) && p.saunaVypnoutV > 0 && !state.saunaVypnoutV) state.saunaVypnoutV = p.saunaVypnoutV;
  if (typeof p.tydenReport === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.tydenReport)
      && !(state.tydenReport >= p.tydenReport)) state.tydenReport = p.tydenReport;
  if (Number.isInteger(p.saunaPoMin) && p.saunaPoMin >= 5 && p.saunaPoMin <= 15) state.saunaPoMin = p.saunaPoMin;
  if (p.oznameni && typeof oznameniObnov === 'function') oznameniObnov(p.oznameni, now);
  if (p.rohlikOauth && typeof rohlikOauthObnov === 'function') rohlikOauthObnov(p.rohlikOauth);
  if (p.bmwOauth && typeof p.bmwOauth === 'object' && !state.bmwOauth) state.bmwOauth = p.bmwOauth;
  if (p.bmwHodnotyEv && typeof p.bmwHodnotyEv === 'object' && !Object.keys(state.bmwHodnotyEv || {}).length) state.bmwHodnotyEv = p.bmwHodnotyEv;
  // Bazén: sloučit podle dne / času (server mohl mezitím něco zapsat)
  if (Array.isArray(p.bazenDny)) {
    const ma = new Set((state.bazenDny || []).map(x => x.d));
    state.bazenDny = [...p.bazenDny.filter(x => x && typeof x.d === 'string' && !ma.has(x.d)), ...(state.bazenDny || [])]
      .sort((a, b) => a.d.localeCompare(b.d)).slice(-800);
  }
  if (Array.isArray(p.bazenZapisy)) {
    const ma = new Set((state.bazenZapisy || []).map(x => x.t));
    state.bazenZapisy = [...p.bazenZapisy.filter(x => x && Number.isFinite(x.t) && !ma.has(x.t)), ...(state.bazenZapisy || [])]
      .sort((a, b) => a.t - b.t).slice(-1000);
  }
  if (Array.isArray(p.bazenKrytVzorky) && !(state.bazenKrytVzorky || []).length) {
    // Jen vzorky z aktuální verze (výřez) — starší z celého záběru by rozpoznání mátly
    state.bazenKrytVzorky = p.bazenKrytVzorky.filter(v => v && (v.stav === 'otevreno' || v.stav === 'zavreno')
      && typeof v.m === 'string' && v.v === 2);
  }
  if (p.bazenKryt && typeof p.bazenKryt === 'object' && !(state.bazenKryt && state.bazenKryt.kdy)) state.bazenKryt = p.bazenKryt;
  if (Array.isArray(p.parkVzorky) && !(state.parkVzorky || []).length) {
    state.parkVzorky = p.parkVzorky.filter(v => v && typeof v.m === 'string' && v.v === 1
      && ['nic', 'obe', 'vw', 'bmw'].includes(v.stitek) && typeof v.vw === 'boolean' && typeof v.bmw === 'boolean');
  }
  if (p.parkovani && typeof p.parkovani === 'object' && !(state.parkovani && state.parkovani.kdy)) state.parkovani = p.parkovani;
  if (p.cestySmazane && typeof p.cestySmazane === 'object') state.cestySmazane = { ...p.cestySmazane, ...(state.cestySmazane || {}) };
  if (Array.isArray(p.problemy) && !(state.problemy || []).length) {
    state.problemy = p.problemy.filter(x => x && typeof x.klic === 'string' && typeof x.zprava === 'string'
      && x.klic !== 'shelly-stav').slice(-60);   // starý společný řádek, teď má každé zařízení svůj
  }
  if (p.bazenDnes && typeof p.bazenDnes === 'object' && (!state.bazenDnes || state.bazenDnes.d !== p.bazenDnes.d
      || (state.bazenDnes.vN || 0) < (p.bazenDnes.vN || 0))) state.bazenDnes = p.bazenDnes;
  if (p.wbRucne && typeof p.wbRucne === 'object' && typeof p.wbRucne.mode === 'string' && !state.wbRucne) state.wbRucne = p.wbRucne;
  if (p.vwZasAuto && typeof p.vwZasAuto.cil === 'boolean' && !state.vwZasAuto) state.vwZasAuto = p.vwZasAuto;
  if (p.evSocRef && typeof p.evSocRef === 'object' && !state.evSocRef) state.evSocRef = p.evSocRef;
  if (p.sensorBaterieVarovano && typeof p.sensorBaterieVarovano === 'object') {
    state.sensorBaterieVarovano = { ...p.sensorBaterieVarovano, ...(state.sensorBaterieVarovano || {}) };
  }
  if (p.bmwPopisovace && typeof p.bmwPopisovace === 'object' && !Object.keys(state.bmwPopisovace || {}).length) state.bmwPopisovace = p.bmwPopisovace;
  if (Number.isFinite(p.bmwPosledniDotaz)) state.bmwPosledniDotaz = Math.max(state.bmwPosledniDotaz || 0, p.bmwPosledniDotaz);
  if (p.rohlikWebCookies && typeof rohlikWebCookiesObnov === 'function') rohlikWebCookiesObnov(p.rohlikWebCookies);
  const sr = p.saunaRelace;
  if (sr && typeof sr === 'object' && Number.isFinite(sr.od) && sr.od <= now
      && (!state.saunaRelace || !state.saunaRelace.od)) {
    state.saunaRelace = { od: sr.od, konec: Number.isFinite(sr.konec) ? sr.konec : 0,
      loznice: sr.loznice === true, svetla: sr.svetla === true,
      // Záloha ze starší verze zahradu neznala — svítila spolu se světlem v sauně
      zahrada: sr.zahrada === true || (sr.zahrada === undefined && sr.svetla === true),
      zahradaZhasnuta: sr.zahradaZhasnuta === true,
      ...(Number.isFinite(sr.nahrataAt) && sr.nahrataAt > 0 ? { nahrataAt: sr.nahrataAt } : {}) };
  }
  if (p.tempAuto && typeof p.tempAuto === 'object') {
    for (const k of Object.keys(state.tempAuto)) {
      if (typeof p.tempAuto[k] === 'boolean') state.tempAuto[k] = p.tempAuto[k];
    }
  }
  if (p.manualHold && typeof p.manualHold === 'object') {
    for (const [k, v] of Object.entries(p.manualHold)) {
      // Ruční zásah drží pár hodin; cokoli dál v budoucnu je poškozená záloha
      if (typeof k === 'string' && k.length <= 32 && Number.isFinite(v)
          && v > now && v <= now + 24 * 3600000) state.manualHold[k] = v;
    }
  }
  if (p.lastCmd && typeof p.lastCmd === 'object') {
    for (const [k, v] of Object.entries(p.lastCmd)) {
      // Starší povel než časovač v relé už nic nedrží, budoucí je poškozená záloha
      if (!DEVICES[k] || lastCmd[k]) continue;
      if (!v || (v.turn !== 'on' && v.turn !== 'off')) continue;
      if (!Number.isFinite(v.at) || v.at > now || v.at < now - RELAY_AUTO_OFF_MS) continue;
      lastCmd[k] = { turn: v.turn, at: v.at };
    }
  }
  // Nejdál do zítřejšího rána; cokoli dál v budoucnu je poškozená záloha a držela by
  // FAST donekonečna
  if (Number.isFinite(p.wbLowSocUntil) && p.wbLowSocUntil > now
      && p.wbLowSocUntil <= now + 48 * 3600000) {
    state.wbLowSoc.until = p.wbLowSocUntil;
  }
  if (Array.isArray(p.assistantLog) && !state.assistantLog.length) {
    state.assistantLog = p.assistantLog
      .filter(e => e && typeof e.t === 'number' && typeof e.text === 'string'
        && e.t <= now && e.t >= now - 24 * 3600000 && e.text.length <= 500)
      .slice(-30);
  }
  // Bez tohohle chodí notifikace až po prvním otevření appky — telefon se přihlašuje
  // znovu při startu, ale mezitím by hlášky mizely do prázdna
  if (Array.isArray(p.push)) {
    for (const ulozeny of p.push.slice(0, 20)) {
      const z = pushZaznam(ulozeny);
      if (z) pushSubscriptions.set(z.sub.endpoint, z);
    }
  }
}

function storeEncode(obj) {
  return 'gz1:' + zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8')).toString('base64');
}

function storeDecode(txt) {
  if (typeof txt !== 'string' || !txt) return null;
  try {
    const json = txt.startsWith('gz1:')
      ? zlib.gunzipSync(Buffer.from(txt.slice(4), 'base64')).toString('utf8')
      : txt;
    const obj = JSON.parse(json);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;   // rozbitá záloha se chová jako žádná, server jede dál
  }
}

// Kolik bajtů má která hodnota v úložišti (poslední zápis) — pro kartu velikostí
const storeVelikosti = {};
async function storeFetch(cesta, init = {}) {
  if (init.method === 'POST' && /^\/set\//.test(cesta) && init.body != null) {
    storeVelikosti[decodeURIComponent(cesta.slice(5))] = Buffer.byteLength(String(init.body));
  }
  const ctrl = new AbortController();
  const stopka = setTimeout(() => ctrl.abort(), STORE_TIMEOUT_MS);
  try {
    const r = await fetch(`${STORE_URL}${cesta}`, {
      ...init,
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${STORE_TOKEN}`, ...(init.headers || {}) }
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(stopka);
  }
}

// Co o záloze ví appka (řádek na stránce Log) — ať je vidět, že to opravdu jede
const storeStav = { enabled: storeEnabled, loadedAt: 0, savedAt: 0, error: null };
// Která verze běží (Render nastavuje RENDER_GIT_COMMIT při každém nasazení) — appka ji
// ukáže pod zálohou na stránce Log, ať je hned poznat, jestli se nasazení povedlo
const APP_VERZE = String(process.env.RENDER_GIT_COMMIT || '').slice(0, 7);
const APP_SPUSTENO = Date.now();
function storePayload() { return { ...storeStav, verze: APP_VERZE, spusteno: APP_SPUSTENO }; }

// Dokud se záloha nenačte, se NEUKLÁDÁ: kdyby Upstash při startu jen kýchl, uložil by
// se o deset minut později prázdný stav a čtyři dny historie by byly pryč.
let storeLoaded = false;
let storeLast = '';   // co je uložené — beze změny se neposílá nic

// Porovnání „změnilo se něco?" — bez razítka časovačů, které je pokaždé jiné
// (je to „kdy jsem je naposledy viděl", ne data). Jinak by se posílalo pořád dokola.
function storeOtisk(snap) {
  const posts = { ...snap.posts };
  const t = posts['/api/timers/restore'];
  if (t) posts['/api/timers/restore'] = { relay: t.relay, blinds: t.blinds, aircon: t.aircon };
  return JSON.stringify(posts) + JSON.stringify(snap.primo);
}

// Měření nahřívání sauny mají vlastní klíč. Ukládají se hned po každém měření
// a nezávisí na hlavním snímku. Klíč se smí přepsat, AŽ když se z něj jednou
// úspěšně načetlo — jinak by výpadek při startu přepsal historii kratší.
const STORE_NAHREV_KEY = `${process.env.STORE_PREFIX || 'solax'}:saunaNahrev`;
let storeNahrevNacteno = false;
let storeNahrevLast = '';

async function storeNahrevNacti() {
  const r = await storeFetch(`/get/${encodeURIComponent(STORE_NAHREV_KEY)}`);
  const snap = storeDecode(r && r.result);
  if (snap && Array.isArray(snap.zaznamy)) nahrevObnov(snap);
  storeNahrevNacteno = true;
}

async function storeNahrevUloz() {
  if (!storeEnabled) return false;
  if (!storeNahrevNacteno) {
    try { await storeNahrevNacti(); } catch (err) {
      console.error('Načtení měření sauny z Upstash selhalo:', err.message);
      return false;
    }
  }
  const n = state.saunaNahrev;
  if (!n) return false;
  const otisk = JSON.stringify([n.zaznamy, n.bezici]);
  if (otisk === storeNahrevLast) return false;
  await storeFetch(`/set/${encodeURIComponent(STORE_NAHREV_KEY)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: storeEncode({ at: Date.now(), zaznamy: n.zaznamy, bezici: n.bezici })
  });
  storeNahrevLast = otisk;
  return true;
}

// Data o topení: vlastní klíč ze stejného důvodu jako měření sauny — ukládá se po
// každé uzavřené hodině a hlavní snímek se tím nenafukuje
const STORE_TOPENI_KEY = `${process.env.STORE_PREFIX || 'solax'}:topeni`;
let storeTopeniNacteno = false;
let storeTopeniLast = '';

async function storeTopeniNacti() {
  const r = await storeFetch(`/get/${encodeURIComponent(STORE_TOPENI_KEY)}`);
  const snap = storeDecode(r && r.result);
  if (snap && Array.isArray(snap.zaznamy)) topeniObnov(snap);
  if (snap && snap.auta && typeof autaObnov === 'function') autaObnov(snap.auta);
  if (snap && typeof dum5Obnov === 'function') dum5Obnov(snap.dum5);
  storeTopeniNacteno = true;
}

async function storeTopeniUloz(konec = false) {
  if (!storeEnabled) return false;
  if (!storeTopeniNacteno) {
    try { await storeTopeniNacti(); } catch (err) {
      console.error('Načtení dat o topení z Upstash selhalo:', err.message);
      return false;
    }
  }
  const z = state.topeni.zaznamy;
  // Data z aut jdou s hodinovým záznamem; při vypínání (nasazení) se uloží i rozjetá hodina
  const otisk = z.length + ':' + (z.length ? z[z.length - 1].t + ':' + z[0].t : '')
    + (konec && state.auta ? ':' + JSON.stringify([state.auta.zpravy, ...['i5', 'vw'].map(k => state.auta[k] && state.auta[k].rady.length)]) : '');
  if (otisk === storeTopeniLast) return false;
  await storeFetch(`/set/${encodeURIComponent(STORE_TOPENI_KEY)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: storeEncode({ at: Date.now(), zaznamy: z, voda: state.topeni.voda || [], auta: state.auta || null, dum5: state.dum5 || [] })
  });
  storeTopeniLast = otisk;
  return true;
}

async function storeSave() {
  if (storeEnabled) storeNahrevUloz().catch(err => console.error('Záloha měření sauny selhala:', err.message));
  if (storeEnabled) storeTopeniUloz().catch(err => console.error('Záloha dat o topení selhala:', err.message));
  if (!storeEnabled || !storeLoaded) return false;
  const snap = storeSnapshot();
  const otisk = storeOtisk(snap);
  if (otisk === storeLast) return false;
  try {
    await storeFetch(`/set/${encodeURIComponent(STORE_KEY)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: storeEncode(snap)
    });
    storeLast = otisk;
    storeStav.savedAt = Date.now();
    storeStav.error = null;
    broadcast('store', storePayload());
    return true;
  } catch (err) {
    console.error('Záloha do Upstash selhala:', err.message);
    storeStav.error = err.message;
    broadcast('store', storePayload());
    return false;
  }
}

// Obnova přes vlastní /restore endpointy (po startu i ze souboru zálohy)
async function storeObnovPosts(port, posts) {
  const p = posts && typeof posts === 'object' ? posts : {};
  let obnoveno = 0;
  for (const cesta of STORE_POSTS) {
    const telo = p[cesta];
    if (!telo || typeof telo !== 'object') continue;
    try {
      const r = await fetch(`http://127.0.0.1:${port}${cesta}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Vnitrni': VNITRNI_KLIC },
        body: JSON.stringify(telo)
      });
      if (r.ok) obnoveno++;
      else console.error(`Obnova ${cesta}: HTTP ${r.status}`);
    } catch (err) {
      console.error(`Obnova ${cesta}: ${err.message}`);
    }
  }
  return obnoveno;
}

async function storeLoad(port) {
  if (!storeEnabled) return;
  let snap = null;
  try {
    const r = await storeFetch(`/get/${encodeURIComponent(STORE_KEY)}`);
    snap = storeDecode(r && r.result);
  } catch (err) {
    console.error('Načtení zálohy z Upstash selhalo:', err.message);
    storeStav.error = err.message;
    return;
  }
  storeLoaded = true;          // prázdný klíč je taky platná odpověď (první spuštění)
  if (!snap) return;
  storeApplyPrimo(snap.primo);
  const obnoveno = await storeObnovPosts(port, snap.posts);
  storeStav.loadedAt = Date.now();
  console.log(`Záloha načtena (${obnoveno}/${STORE_POSTS.length}, ${fmtPragueTime(snap.at)})`);
  try { await storeNahrevNacti(); } catch (err) { console.error('Načtení měření sauny z Upstash selhalo:', err.message); }
  try { await storeTopeniNacti(); } catch (err) { console.error('Načtení dat o topení z Upstash selhalo:', err.message); }
}

// Po důležité změně (jídelníček, naučené výrobky) uložit hned, ne až za 10 min: Render
// při nasazení pustí novou instanci dřív, než stará stihne uložit, a ta by si načetla
// starší zálohu. Víc změn za sebou = jedno uložení.
let storeBrzyTimer = null, storeBrzyKdy = 0;
function storeUlozBrzy(zpozdeniMs = 5000) {
  if (!storeEnabled) return false;
  // Naplánované pozdější uložení (data z auta) nesmí zdržet důležitou změnu
  const kdy = Date.now() + zpozdeniMs;
  if (storeBrzyTimer && storeBrzyKdy <= kdy) return false;
  clearTimeout(storeBrzyTimer);
  storeBrzyKdy = kdy;
  storeBrzyTimer = setTimeout(() => { storeBrzyTimer = null; storeSave().catch(() => {}); }, zpozdeniMs);
  return true;
}

function storeStart() {
  if (!storeEnabled) {
    console.log('Trvalé úložiště vypnuto (chybí UPSTASH_REDIS_REST_URL / _TOKEN).');
    return;
  }
  setInterval(() => { storeSave().catch(() => {}); }, STORE_SAVE_MS);
  // Render posílá před každým nasazením SIGTERM — tohle je poslední šance uložit
  let konci = false;
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
      if (konci) return;
      konci = true;
      Promise.allSettled([storeSave(), state.auta ? storeTopeniUloz(true) : null]).finally(() => process.exit(0));
    });
  }
}

// ---------- Diagnostika ----------
// Když něco nefunguje, je první otázka „co na to řekl ten server". Odpovědi se
// dosud nikam neukládaly, takže se to dalo zjistit jen hádáním. Tady se drží
// posledních pár set odchozích volání — obalí se `fetch` jednou na jednom místě
// místo tří desítek volání jednotlivě.
const DIAG_MAX = 200;
const DIAG_TELO_MAX = 300;
const diagVolani = [];

// Tenhle výpis se posílá do chatu, takže z něj musí ven všechno, co je klíč.
// Hlavičky se nezaznamenávají vůbec (tam žijí Authorization a tokeny), z adresy
// se škrtají parametry, které bývají klíčem, a z odpovědi hodnoty u jmen,
// pod kterými chodí tajnosti.
const DIAG_PARAMY = ['t', 'token', 'key', 'sign', 'signature', 'password', 'auth', 'access_token'];
const DIAG_KLICE = ['token', 'access_token', 'refresh_token', 'passToken', 'serviceToken',
  'ssecurity', 'secret', 'secret_access_key', 'session_token', 'access_key_id',
  'password', 'heslo', 'apiKey', 'api_key', 'deviceToken'];

function diagAdresa(url) {
  try {
    const u = new URL(String(url));
    for (const p of DIAG_PARAMY) if (u.searchParams.has(p)) u.searchParams.set(p, '…');
    return u.host + u.pathname + (u.search || '');
  } catch {
    return String(url).slice(0, 120);
  }
}

function diagOcisti(text) {
  let t = String(text || '');
  for (const k of DIAG_KLICE) {
    t = t.replace(new RegExp('("' + k + '"\\s*:\\s*")[^"]*(")', 'gi'), '$1…$2');
  }
  return t;
}

function diagZapis(zaznam) {
  diagVolani.push(zaznam);
  if (diagVolani.length > DIAG_MAX) diagVolani.splice(0, diagVolani.length - DIAG_MAX);
}

// Obalí se globální `fetch` jednou. Sady si ho podstrkávají samy a tenhle kód
// se do nich nevyjímá, takže jim to nevadí.
function diagObalFetch() {
  const puvodni = globalThis.fetch;
  if (typeof puvodni !== 'function' || puvodni.__diag) return;
  const obal = async (url, opts = {}) => {
    const zac = Date.now();
    const zaznam = {
      kdy: new Date().toISOString(),
      metoda: (opts && opts.method) || 'GET',
      kam: diagAdresa(typeof url === 'object' && url ? url.url || url : url)
    };
    try {
      const res = await puvodni(url, opts);
      zaznam.stav = res.status;
      zaznam.ms = Date.now() - zac;
      // Tělo se čte z klonu, ať o něj volající nepřijde
      try {
        const text = await res.clone().text();
        zaznam.odpoved = diagOcisti(text).slice(0, DIAG_TELO_MAX);
      } catch { zaznam.odpoved = '(nešlo přečíst)'; }
      diagZapis(zaznam);
      return res;
    } catch (err) {
      zaznam.stav = 'chyba';
      zaznam.ms = Date.now() - zac;
      zaznam.odpoved = String(err && err.message || err).slice(0, DIAG_TELO_MAX);
      diagZapis(zaznam);
      throw err;
    }
  };
  obal.__diag = true;
  globalThis.fetch = obal;
}

// Všechno, co je potřeba k hledání chyby, na jedno klepnutí. Dlouhé série
// (historie grafů, časová osa) se vynechávají — do chatu se nevejdou a k ničemu
// tam nejsou.
const DIAG_VYNECHAT = new Set(['history', 'wallboxHistory', 'boilerHistory', 'airconHistory',
  'wbModeHistory', 'timeline', 'pvDays', 'log']);

app.get('/api/diagnostika', (req, res) => {
  const snap = snapshot();
  const stav = {};
  for (const [k, v] of Object.entries(snap)) if (!DIAG_VYNECHAT.has(k)) stav[k] = v;
  res.json({
    kdy: new Date().toISOString(),
    behOd: new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString(),
    log: state.log,
    assistantLog: state.assistantLog,
    stav,
    // Odpověď z HUUM celá. Obal kolem `fetch` ji zapisuje taky, ale ořezanou na
    // 300 znaků, a právě u ní jde o ty názvy polí až dole.
    huumSyrove: state.huumSyrove || null,
    volani: diagVolani
  });
});

// ---------- Keep-alive a start ----------

diagObalFetch();

app.get('/healthz', (req, res) => res.send('ok'));

// Render free tier uspává službu po 15 min bez requestů — tím by zamrzla historie grafu.
// Self-ping přes veřejnou URL (Render ji dává v RENDER_EXTERNAL_URL) službu drží vzhůru.
const SELF_URL = process.env.RENDER_EXTERNAL_URL;
if (SELF_URL) {
  setInterval(() => {
    fetch(`${SELF_URL}/healthz`).catch(() => {});
  }, 10 * 60 * 1000);
}

// ---------- Rozvrh dotazů ----------
// Kdyby všechny pollery měly setInterval spuštěný v čase 0, pálily by dotazy
// naráz každé dvě minuty. Každý proto startuje s vlastním offsetem, který si
// pak drží natrvalo — dotazy tak zůstanou rozprostřené a nepotkají se.
function scheduleEvery(fn, intervalMs, offsetMs) {
  setTimeout(() => { fn(); setInterval(fn, intervalMs); }, offsetMs);
}

const server = app.listen(PORT, async () => {
  console.log(`Server běží na portu ${PORT}`);
  // Nejdřív záloha, pak teprve pollery — ať čerstvá data přibývají do obnovené
  // historie, ne aby se obnova prala s prvním vzorkem
  await storeLoad(server.address().port);
  // Až po obnově: kdyby se nasadilo dřív, záloha by ho jen přepsala a při prvním
  // spuštění bez úložiště by nebylo poznat, že se rozvrh vzal z předvyplnění
  rozvrhVychoziPoStartu();
  vyrobaOprava();
  vwPruhDopln();
  bmw420Uklid();
  spotrebaPoStartu();
  // BMW: token, stream a občasný dotaz (po obnově zálohy, ať jsou tokeny)
  scheduleEvery(() => bmwTik().catch(() => {}), BMW_TIK_MS, 15000);
  // Týdenní report v neděli večer
  scheduleEvery(() => tydenReportTik().catch(() => {}), TYDEN_REPORT_TIK_MS, TYDEN_REPORT_TIK_MS);
  scheduleEvery(() => { mesicReportTik().catch(() => {}); nocniTik(); }, 15 * 60000, 4 * 60000);
  // Venkovní teplota pro stránku Spotřeba (archiv Open-Meteo), každých 6 h
  scheduleEvery(() => spotrebaTeplotyNacti().catch(() => {}), 6 * 3600000, 3 * 60000 + 40000);
  rozvrhMigrace();
  rozvrhMigraceV6();
  rozvrhMigraceV7();
  scheduleEvery(zavlahaPlanHlidej, ZAVLAHA_PLAN_TIK_MS, ZAVLAHA_PLAN_TIK_MS);
  scheduleEvery(() => zkratkyObehHlidej().catch(() => {}), ZKRATKY_TIK_MS, ZKRATKY_TIK_MS);
  if (anthbotEnabled) scheduleEvery(() => sekackaNacti().catch(() => {}), ANTHBOT_TIK_MS, 5000);
  else console.log('Sekačka Anthbot vypnutá (chybí ANTHBOT_EMAIL / ANTHBOT_HESLO).');
  storeStart();
  pollSolax();                                             //   0 s — hned po startu
  scheduleEvery(pollSolax, POLL_INTERVAL_MS, POLL_INTERVAL_MS);
  scheduleEvery(pollShelly, POLL_INTERVAL_MS, 20000);      //  20 s (uvnitř má frontu 1 dotaz/s)
});

// ---------- Nabíjení auta pro jinou appku ----------
// GET /api/auto/nabijeni?od=YYYY-MM-DD&do=YYYY-MM-DD s hlavičkou X-Klic (AUTO_KLIC
// v prostředí Renderu). Po dnech: kolik auto vzalo z FVE a ze sítě a kolik to stálo.
// FVE je zdarma (přetok se neprodává); síť za proměnnou cenu ČEZ D56d podle tarifu.
// U dnů z doby před měřením tarifu se VT/NT dělí podle podílu času (odhadTarifu).
const AUTO_KLIC = (process.env.AUTO_KLIC || '').trim();
const AUTO_MAX_DNU = 400;
const kwh2 = wh => Math.round(wh / 10) / 100;
function autoNabijeniDny(od, doo, now = Date.now()) {
  const dnes = pragueDateString(now);
  return (state.wbDays || []).filter(r => r.d >= od && r.d <= doo && (r.grid > 0 || r.pv > 0))
    .sort((a, b) => a.d.localeCompare(b.d))
    .map(r => {
      const sit = Math.max(0, r.grid || 0), fve = Math.max(0, r.pv || 0);
      const zmereno = typeof r.gridNt === 'number';
      const nt = zmereno ? Math.min(sit, Math.max(0, r.gridNt)) : sit * (1 - HDO_VT_PODIL);
      const vt = sit - nt;
      const cena = (vt * CENIK.vt + nt * CENIK.nt) / 1000;
      const out = { d: r.d, kwh: kwh2(sit + fve), fveKwh: kwh2(fve), sitKwh: kwh2(sit),
        sitVtKwh: kwh2(vt), sitNtKwh: kwh2(nt), cenaKc: Math.round(cena * 100) / 100 };
      if (!zmereno && sit > 0) out.odhadTarifu = true;
      if (r.d === dnes) out.neuplny = true;
      return out;
    });
}
app.get('/api/auto/nabijeni', (req, res) => {
  if (!AUTO_KLIC) return res.status(503).json({ error: 'Na serveru není nastavený AUTO_KLIC.' });
  const k = req.get('X-Klic');
  if (typeof k !== 'string' || !k || !safeEqual(k, AUTO_KLIC)) return res.status(401).json({ error: 'Špatný klíč.' });
  autoNabijeniOdpoved(req, res);
});
// Po měsících od ledna 2025: kolik auto nabilo z FVE a ze sítě a kolik to stálo.
//  - měsíce, které appka měřila sama (state.months: wbGrid/wbPv) → změřené dělení;
//  - starší měsíce z ručně vedené tabulky mají jen celkové kWh auta → ze sítě se
//    odhadne podle podílu sítě na celé spotřebě domu v tom měsíci (odhadDeleni);
//  - VT/NT: z denních záznamů, když pokrývají ≥ 90 % odběru ze sítě, jinak podle
//    podílu času (odhadTarifu).
function autoNabijeniMesice(now = Date.now()) {
  const dnes = pragueDateString(now), mesic = dnes.slice(0, 7);
  const out = new Map();
  for (const r of SPOTREBA_HISTORIE) {
    if (!r || typeof r.m !== 'string' || !(r.auto > 0)) continue;
    const podilSite = r.celkova > 0 && r.sit >= 0 ? Math.min(1, r.sit / r.celkova) : null;
    if (podilSite === null) continue;
    out.set(r.m, { m: r.m, kwh: r.auto, sitKwh: r.auto * podilSite, odhadDeleni: true });
  }
  for (const r of state.months || []) {
    if (!r || typeof r.m !== 'string' || !(r.wb > 0) || typeof r.wbGrid !== 'number') continue;
    const kwh = r.wb / 1000, podil = Math.min(1, r.wbGrid / r.wb);
    const tabulka = out.get(r.m);
    // Měsíc, který appka měřila jen zčásti (začala uprostřed): celkem z tabulky,
    // poměr FVE/síť ze změřené části
    if (tabulka && kwh < 0.9 * tabulka.kwh) out.set(r.m, { m: r.m, kwh: tabulka.kwh, sitKwh: tabulka.kwh * podil, odhadDeleni: true });
    else out.set(r.m, { m: r.m, kwh, sitKwh: kwh * podil, odhadDeleni: false });
  }
  return [...out.values()].sort((a, b) => a.m.localeCompare(b.m)).map(x => {
    const dny = (state.wbDays || []).filter(d => d.d.startsWith(x.m) && typeof d.gridNt === 'number');
    const sitDny = dny.reduce((a, d) => a + d.grid, 0) / 1000;
    const zmerenoNt = !x.odhadDeleni && x.sitKwh > 0 && sitDny >= 0.9 * x.sitKwh;
    const ntPodil = zmerenoNt ? dny.reduce((a, d) => a + d.gridNt, 0) / 1000 / sitDny : 1 - HDO_VT_PODIL;
    const nt = x.sitKwh * ntPodil, vt = x.sitKwh - nt;
    const o = { m: x.m, kwh: Math.round(x.kwh * 100) / 100, fveKwh: Math.round((x.kwh - x.sitKwh) * 100) / 100,
      sitKwh: Math.round(x.sitKwh * 100) / 100, sitVtKwh: Math.round(vt * 100) / 100, sitNtKwh: Math.round(nt * 100) / 100,
      cenaKc: Math.round((vt * CENIK.vt + nt * CENIK.nt) * 100) / 100 };
    if (x.odhadDeleni) o.odhadDeleni = true;
    if (x.sitKwh > 0 && !zmerenoNt) o.odhadTarifu = true;
    if (x.m === mesic) o.neuplny = true;
    return o;
  });
}

function autoNabijeniOdpoved(req, res) {
  const datum = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const dnes = pragueDateString();
  const doo = datum(req.query.do) || dnes;
  const od = datum(req.query.od) || pragueDateString(Date.now() - 30 * 86400000);
  if (od > doo) return res.status(400).json({ error: 'od je po do.' });
  if ((Date.parse(doo) - Date.parse(od)) / 86400000 > AUTO_MAX_DNU) return res.status(400).json({ error: `Nejvýš ${AUTO_MAX_DNU} dní najednou.` });
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true, od, do: doo, mena: 'CZK',
    cenik: { nazev: CENIK.nazev, vtKcKwh: CENIK.vt, ntKcKwh: CENIK.nt, fveKcKwh: 0 },
    poznamka: 'Cena = jen proměnná cena elektřiny ze sítě (VT/NT vč. distribuce a DPH), bez měsíčních poplatků. FVE je zdarma. Den/měsíc s neuplny: true ještě běží — načti ho znovu. mesice = celá historie po měsících (odhadDeleni: FVE/síť odhadnuté z podílu sítě na spotřebě domu; odhadTarifu: VT/NT podle času).',
    dny: autoNabijeniDny(od, doo),
    mesice: autoNabijeniMesice()
  });
}

// ---------- Nabíjení auta pro Moje finance (přihlášení Firebase) ----------
// GET /api/auto/nabijeni/fin – stejná data jako /api/auto/nabijeni, ale pro webovou appku
// Moje finance přímo z prohlížeče: místo klíče (ten by v prohlížeči nebyl tajný) posílá
// přihlašovací token z Firebase (Authorization: Bearer …). Token se ověří podpisem Googlu
// (veřejné certifikáty, žádný tajný klíč) a pustí se jen e-maily z FIN_EMAILS.
// Prostředí: FIN_EMAILS (povinné, čárkou oddělené), FIN_FIREBASE_PROJECT, FIN_ORIGIN (adresa appky).
const FIN_EMAILS = (process.env.FIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
const FIN_PROJEKT = (process.env.FIN_FIREBASE_PROJECT || 'moje-finance-4bb9e').trim();
const FIN_ORIGIN = (process.env.FIN_ORIGIN || 'https://finance-kavq.onrender.com').trim().replace(/\/+$/, '');
const FIN_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let finCerts = null, finCertsDo = 0;
async function finCertifikaty(now = Date.now()) {
  if (finCerts && now < finCertsDo) return finCerts;
  const r = await fetch(FIN_CERTS_URL, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw Object.assign(new Error('certifikáty ' + r.status), { kod: 502 });
  const j = await r.json();
  const m = /max-age=(\d+)/.exec(r.headers.get('cache-control') || '');
  finCerts = j; finCertsDo = now + Math.min(Number(m && m[1]) || 3600, 6 * 3600) * 1000;
  return j;
}
async function finOverToken(token, now = Date.now()) {
  const casti = String(token || '').split('.');
  if (casti.length !== 3) throw new Error('token');
  const json = t => JSON.parse(Buffer.from(t, 'base64url').toString('utf8'));
  const hlava = json(casti[0]), obsah = json(casti[1]);
  if (hlava.alg !== 'RS256' || !hlava.kid) throw new Error('token');
  let certs;
  try { certs = await finCertifikaty(now); } catch (e) { throw Object.assign(e, { kod: 502 }); }
  const pem = certs[hlava.kid];
  if (!pem) throw new Error('token');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(casti[0] + '.' + casti[1]), crypto.createPublicKey(pem), Buffer.from(casti[2], 'base64url'));
  const t = now / 1000;
  if (!ok || !(obsah.exp > t) || obsah.iat > t + 300 || obsah.aud !== FIN_PROJEKT ||
      obsah.iss !== 'https://securetoken.google.com/' + FIN_PROJEKT || !obsah.sub) throw new Error('token');
  return obsah;
}
function finCors(req, res) {
  if (req.get('Origin') === FIN_ORIGIN) { res.setHeader('Access-Control-Allow-Origin', FIN_ORIGIN); res.setHeader('Vary', 'Origin'); }
}
app.options('/api/auto/nabijeni/fin', (req, res) => {
  finCors(req, res);
  res.setHeader('Access-Control-Allow-Methods', 'GET');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization');
  res.setHeader('Access-Control-Max-Age', '600');
  res.status(204).end();
});
app.get('/api/auto/nabijeni/fin', async (req, res) => {
  finCors(req, res);
  res.setHeader('Cache-Control', 'no-store');
  if (!FIN_EMAILS.length) return res.status(503).json({ error: 'Na serveru není nastavený FIN_EMAILS.' });
  const m = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!m) return res.status(401).json({ error: 'Chybí přihlášení.' });
  let kdo;
  try { kdo = await finOverToken(m[1]); } catch (e) {
    return e.kod === 502 ? res.status(502).json({ error: 'Nejde ověřit přihlášení (Google).' }) : res.status(401).json({ error: 'Neplatné přihlášení.' });
  }
  if (kdo.email_verified !== true || !FIN_EMAILS.includes(String(kdo.email || '').toLowerCase())) return res.status(403).json({ error: 'Tenhle účet nemá přístup.' });
  autoNabijeniOdpoved(req, res);
});

// ---------- Velikost aplikace (jen pro správce) ----------
// Karta v Log/Nastavení: kolik zabírá kód, záloha a paměť a kolik to je z limitů
// GitHubu, Renderu a Upstashe. Vidí ji jen první účet ze seznamu povolených
// (nebo AUTH_SPRAVCE). Limity jsou veřejné hodnoty služeb, jdou přepsat proměnnými.
const VELIKOST_LIMITY = {
  githubSoubor: 100 * 1024 * 1024,                                    // tvrdý limit na jeden soubor
  githubRepo: 1024 * 1024 * 1024,                                     // doporučená velikost repozitáře
  renderRam: (Number(process.env.RENDER_RAM_MB) || 512) * 1024 * 1024, // Free i Starter: 512 MB
  upstashZaznam: 10 * 1024 * 1024,                                    // max. velikost jednoho požadavku (Free)
  upstashData: (Number(process.env.UPSTASH_DATA_MB) || 256) * 1024 * 1024 // max. data (Free)
};
const VELIKOST_REPO = process.env.GITHUB_REPO || 'smogrovic/solax-pretok';
const velikostSpravce = () => String(process.env.AUTH_SPRAVCE || AUTH_EMAILY[0] || '').trim().toLowerCase();
const fsVelikost = require('fs');
let velikostSouboryCache = null;
let velikostGithubCache = null;

function velikostSlozky(cesta, vynech = []) {
  let celkem = 0, souboru = 0, nejvetsi = { nazev: '', b: 0 };
  const projdi = d => {
    let polozky;
    try { polozky = fsVelikost.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of polozky) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!vynech.includes(e.name)) projdi(p); continue; }
      if (!e.isFile()) continue;
      let b = 0;
      try { b = fsVelikost.statSync(p).size; } catch { continue; }
      celkem += b; souboru++;
      if (b > nejvetsi.b) nejvetsi = { nazev: path.relative(cesta, p), b };
    }
  };
  projdi(cesta);
  return { b: celkem, souboru, nejvetsi };
}

function velikostSoubory(now = Date.now()) {
  if (velikostSouboryCache && now - velikostSouboryCache.t < 10 * 60000) return velikostSouboryCache;
  const koren = __dirname;
  const b = f => { try { return fsVelikost.statSync(path.join(koren, f)).size; } catch { return 0; } };
  velikostSouboryCache = {
    t: now,
    kod: velikostSlozky(koren, ['node_modules', '.git']),
    zavislosti: velikostSlozky(path.join(koren, 'node_modules')),
    indexHtml: b('public/index.html'),
    serverJs: b('server.js')
  };
  return velikostSouboryCache;
}

// Velikost repozitáře z veřejného API GitHubu (bez přihlášení), nejvýš jednou za hodinu
async function velikostGithub(now = Date.now()) {
  if (velikostGithubCache && now - velikostGithubCache.t < 3600000) return velikostGithubCache;
  try {
    const r = await fetch(`https://api.github.com/repos/${VELIKOST_REPO}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'solinator' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    velikostGithubCache = { t: now, b: Number(d.size) * 1024, chyba: null };
  } catch (err) {
    velikostGithubCache = { t: now - 3000000, b: velikostGithubCache ? velikostGithubCache.b : null, chyba: err.message };   // zkusit znovu za 10 min
  }
  return velikostGithubCache;
}

async function velikostPrehled(now = Date.now()) {
  const sb = velikostSoubory(now);
  const gh = await velikostGithub(now);
  const mem = process.memoryUsage();
  const uloziste = { ...storeVelikosti };
  if (typeof storeSnapshot === 'function' && typeof storeEncode === 'function' && typeof STORE_KEY === 'string' && !uloziste[STORE_KEY]) {
    try { uloziste[STORE_KEY] = Buffer.byteLength(storeEncode(storeSnapshot())); } catch {}
  }
  const ulozCelkem = Object.values(uloziste).reduce((a, b) => a + b, 0);
  const nejvetsiZaznam = Math.max(0, ...Object.values(uloziste));
  return {
    kod: { b: sb.kod.b, souboru: sb.kod.souboru, indexHtml: sb.indexHtml, serverJs: sb.serverJs, nejvetsi: sb.kod.nejvetsi },
    zavislosti: { b: sb.zavislosti.b, souboru: sb.zavislosti.souboru },
    github: { repo: VELIKOST_REPO, b: gh.b, chyba: gh.chyba },
    pamet: { rss: mem.rss, heap: mem.heapUsed },
    uloziste: { zaznamy: Object.entries(uloziste).map(([k, b]) => ({ k: k.replace(/^[^:]*:/, ''), b })).sort((a, c) => c.b - a.b),
      celkem: ulozCelkem, nejvetsi: nejvetsiZaznam, zapnuto: !!(typeof storeEnabled !== 'undefined' && storeEnabled) },
    limity: VELIKOST_LIMITY
  };
}

app.get('/api/velikost', async (req, res) => {
  const sezeni = prihlaseniZapnute ? authOver(authCookieZ(req)) : null;
  if (!sezeni || String(sezeni.email || '').toLowerCase() !== velikostSpravce()) return res.status(403).json({ error: 'Jen pro správce.' });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, ...(await velikostPrehled()) });
});

// ---------- Hlídač popelnic ----------
// V den svozu ráno: když popelnice (a BIO, je-li zapnutá a v sezóně) není odťuknutá
// jako vyndaná, iPad mezi 7:30 a 8:00 ukáže červené upozornění přes celou obrazovku
// a telefony (i dětské) v 7:30 dostanou notifikaci. Vyndáno = odťuknuto od poledne minulého
// svozu (stejně jako v appce). Po odťuknutí nebo v 8:00 upozornění zmizí samo.
const POPELNICE_SVOZ = { popelnice: 4, bio: 1 };   // den v týdnu: čtvrtek, pondělí
const POPELNICE_NAZVY = { popelnice: 'popelnici', bio: 'popelnici BIO' };
const POPELNICE_OKNO = { od: 7 * 60 + 30, push: 7 * 60 + 30, do: 8 * 60 };   // minuty od půlnoci

function popelnicePraha(now) {
  const c = {};
  for (const x of new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(new Date(now))) c[x.type] = x.value;
  const y = +c.year, m = +c.month, d = +c.day, h = +c.hour % 24, min = +c.minute;
  const nastenne = Date.UTC(y, m - 1, d, h, min);
  return { den: `${c.year}-${c.month}-${c.day}`, minuty: h * 60 + min,
    tyden: new Date(Date.UTC(y, m - 1, d)).getUTCDay(),
    // poledne před týdnem jako skutečný čas (posun pražských hodin se bere z teď)
    odMinulehoSvozu: Date.UTC(y, m - 1, d - 7, 12) - (nastenne - Math.floor(now / 60000) * 60000) };
}

// Které popelnice dnes nejsou vyndané (prázdné pole = vše v pořádku / dnes se neveze)
function popelniceNevyndane(now = Date.now()) {
  const t = popelnicePraha(now);
  return Object.keys(POPELNICE_SVOZ).filter(id => {
    const p = state.pripominky && state.pripominky[id];
    if (!p || p.zapnuto === false || POPELNICE_SVOZ[id] !== t.tyden) return false;
    if (typeof vSezone === 'function' && !vSezone(id, now)) return false;
    return !(p.hotovo && p.hotovo >= t.odMinulehoSvozu);
  });
}

function popelniceText(ids) {
  return '🗑️ Vyvézt ' + ids.map(id => POPELNICE_NAZVY[id]).join(' a ');
}

function popelniceHlidej(now = Date.now()) {
  const t = popelnicePraha(now);
  const h = state.popelniceHlidac && state.popelniceHlidac.den === t.den ? state.popelniceHlidac
    : (state.popelniceHlidac = { den: t.den, oznId: null, zobrazeno: false, push: false });
  const chybi = popelniceNevyndane(now);
  const vOkne = t.minuty >= POPELNICE_OKNO.od && t.minuty < POPELNICE_OKNO.do;
  // Konec okna nebo vyndáno → pryč s upozorněním (jen s tím naším)
  if (h.oznId && (!vOkne || !chybi.length)) {
    oznameniZrus(h.oznId);
    h.oznId = null;
  }
  if (!vOkne || !chybi.length) return;
  // Jednou za den: kdo ho odklikne, tomu se už nevrátí. Cizí upozornění se nepřepisuje.
  if (!h.zobrazeno && !state.oznameni) {
    const r = oznameniNastav(popelniceText(chybi), now, { jenIpad: true });
    if (r.ok) { h.zobrazeno = true; h.oznId = state.oznameni.id; }
  }
  if (!h.push && t.minuty >= POPELNICE_OKNO.push) {
    h.push = true;
    if (typeof sendPushToAll === 'function') sendPushToAll(popelniceText(chybi), 'Ještě nejsou odťuknuté jako vyndané.', { kategorie: 'popelnice' }).catch(() => {});
  }
}
if (typeof scheduleEvery === 'function') scheduleEvery(() => popelniceHlidej(), 60000, 20000);

// ---------- Záloha do souboru (data i aplikace) ----------
// Tlačítkem na Log/Nastavení se stáhne jeden JSON: data (stejný snímek jako do Upstash
// plus řada topení, která má vlastní klíč) a soubory aplikace, ze kterých se dá appka
// postavit znovu. Bez tajností: přihlášení k Rohlíku a push odběry se vynechají,
// proměnné prostředí (klíče, hesla) v souboru nejsou nikdy. Obnova bere jen data —
// kód běží z GitHubu přes Render a z appky se nepřepisuje.
const ZALOHA_SOUBORY = ['server.js', 'package.json', 'package-lock.json', 'nas-start.sh', '.env.example', '.gitignore'];
const ZALOHA_SLOZKY = ['public', 'data', 'jidelnicek', 'shelly'];
// Konfigurace NASu s hesly a tokeny (gitignorované) do zálohy nikdy
const ZALOHA_NE = /(^|\/)(\.env|[^/]*\.config\.json|[^/]*tokeny[^/]*|[^/]*relace[^/]*|__pycache__|node_modules)(\/|$)/;
const ZALOHA_BINARNI = /\.(png|jpe?g|gif|ico|webp|pdf|zip)$/i;
const ZALOHA_PRIMO_TAJNE = ['rohlikOauth', 'rohlikWebCookies', 'push', 'bmwOauth'];

// Soubory aplikace jako Buffery (pro ZIP); zalohaSoubory() z nich dělá text/base64 pro JSON
function zalohaSouboryRaw(koren = __dirname) {
  const fs = require('fs'), path = require('path');
  const out = {};
  const pridej = rel => {
    if (ZALOHA_NE.test(rel)) return;
    const plna = path.join(koren, rel);
    let st;
    try { st = fs.statSync(plna); } catch { return; }
    if (st.isDirectory()) {
      for (const f of fs.readdirSync(plna).sort()) pridej(rel + '/' + f);
    } else if (st.isFile() && st.size <= 5 * 1024 * 1024) {
      out[rel] = fs.readFileSync(plna);
    }
  };
  for (const f of ZALOHA_SOUBORY) pridej(f);
  try { for (const f of fs.readdirSync(koren).filter(f => /\.md$/i.test(f)).sort()) pridej(f); } catch {}
  for (const d of ZALOHA_SLOZKY) pridej(d);
  return out;
}
function zalohaSoubory(koren = __dirname) {
  const out = {};
  for (const [rel, buf] of Object.entries(zalohaSouboryRaw(koren))) {
    out[rel] = ZALOHA_BINARNI.test(rel) ? { base64: buf.toString('base64') } : buf.toString('utf8');
  }
  return out;
}

// ZIP bez knihoven: deflate ze zlib, CRC-32 vlastní (zlib.crc32 má až novější Node)
const ZIP_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function zipCrc(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = ZIP_CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// polozky = [[název v ZIPu, Buffer], …]
function zipVytvor(polozky, kdy = new Date()) {
  const zlib = require('zlib');
  // Čas v ZIPu je místní (DOS) — pražský
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .formatToParts(kdy).filter(x => x.type !== 'literal').map(x => [x.type, Number(x.value)]));
  const dosCas = ((p.hour % 24) << 11) | (p.minute << 5) | Math.floor(p.second / 2);
  const dosDatum = ((p.year - 1980) << 9) | (p.month << 5) | p.day;
  const lokalni = [], centralni = [];
  let posun = 0;
  for (const [nazev, data] of polozky) {
    const jmeno = Buffer.from(nazev, 'utf8');
    const zabaleno = zlib.deflateRawSync(data, { level: 9 });
    const metoda = zabaleno.length < data.length ? 8 : 0;
    const telo = metoda ? zabaleno : data;
    const crc = zipCrc(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(metoda, 8);
    h.writeUInt16LE(dosCas, 10); h.writeUInt16LE(dosDatum, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(telo.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(jmeno.length, 26);
    lokalni.push(h, jmeno, telo);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(metoda, 10); c.writeUInt16LE(dosCas, 12); c.writeUInt16LE(dosDatum, 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(telo.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(jmeno.length, 28); c.writeUInt32LE(posun, 42);
    centralni.push(c, jmeno);
    posun += h.length + jmeno.length + telo.length;
  }
  const cd = Buffer.concat(centralni);
  const konec = Buffer.alloc(22);
  konec.writeUInt32LE(0x06054b50, 0); konec.writeUInt16LE(polozky.length, 8); konec.writeUInt16LE(polozky.length, 10);
  konec.writeUInt32LE(cd.length, 12); konec.writeUInt32LE(posun, 16);
  return Buffer.concat([...lokalni, cd, konec]);
}

function zalohaData() {
  const snap = storeSnapshot();
  const primo = { ...snap.primo };
  for (const k of ZALOHA_PRIMO_TAJNE) delete primo[k];
  return { v: snap.v, at: snap.at, posts: snap.posts, primo,
    topeni: { zaznamy: (state.topeni && state.topeni.zaznamy) || [] } };
}

// Výchozí je ZIP: data.json (data k obnově) + aplikace/… (skutečné soubory appky).
// ?format=json = starý jeden JSON (obnova ho umí dál).
app.get('/api/zaloha', (req, res) => {
  if (!requireAuth(req, res)) return;
  const at = Date.now();
  if (!(req.query && req.query.format === 'json')) {
    const raw = zalohaSouboryRaw();
    const data = JSON.stringify({ zaloha: 'solinator', verze: 2, at, data: zalohaData() }, null, 1);
    const precti = [
      'Záloha SMGhome z ' + new Date(at).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' }),
      '',
      'data.json   – data appky (obnova: Log/Nastavení → Obnovit data ze zálohy, vyber tenhle ZIP)',
      'aplikace/   – soubory appky (' + Object.keys(raw).length + '), ze kterých jde appka postavit znovu',
      '',
      'Hesla, klíče a přihlášení (Rohlík, BMW, push) v záloze nejsou – jsou v proměnných prostředí na Renderu.'
    ].join('\n');
    const zip = zipVytvor([['PRECTI.txt', Buffer.from(precti, 'utf8')], ['data.json', Buffer.from(data, 'utf8')],
      ...Object.entries(raw).map(([rel, buf]) => ['aplikace/' + rel, buf])], new Date(at));
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="smghome-zaloha-${pragueDateString(at)}.zip"`);
    return res.send(zip);
  }
  const soubory = zalohaSoubory();
  const nazev = `solinator-zaloha-${pragueDateString(at)}.json`;
  res.setHeader('Content-Disposition', `attachment; filename="${nazev}"`);
  res.json({
    zaloha: 'solinator', verze: 1, at,
    data: zalohaData(),
    aplikace: { at, souboru: Object.keys(soubory).length, soubory,
      pozn: 'Kód appky (běží z GitHubu přes Render). Hesla a klíče jsou v proměnných prostředí, sem nepatří.' }
  });
});

// Obnova: stejné /restore endpointy jako po nasazení (slučuje, nic nemaže)
const zalohaJson = express.json({ limit: '20mb' });
app.post('/api/zaloha/obnovit', zalohaJson, async (req, res) => {
  if (!requireAuth(req, res)) return;
  const b = req.body || {};
  const d = b.data && typeof b.data === 'object' ? b.data : b;
  if (!d || typeof d.posts !== 'object' || !d.posts || Array.isArray(d.posts)) {
    return res.status(400).json({ error: 'Tohle není záloha SMGhome (chybí data).' });
  }
  const primo = d.primo && typeof d.primo === 'object' ? { ...d.primo } : null;
  if (primo) for (const k of ZALOHA_PRIMO_TAJNE) delete primo[k];
  try {
    if (primo) storeApplyPrimo(primo);
    const port = (req.socket && req.socket.localPort) || PORT;
    const obnoveno = await storeObnovPosts(port, d.posts);
    if (d.topeni && Array.isArray(d.topeni.zaznamy)) topeniObnov(d.topeni);
    addLog(`Záloha: data obnovena ze souboru (${obnoveno}/${STORE_POSTS.length} částí)`);
    if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
    res.json({ ok: true, obnoveno, celkem: STORE_POSTS.length });
  } catch (err) {
    res.status(500).json({ error: 'Obnova selhala: ' + String(err.message).slice(0, 120) });
  }
});

// ---------- Rohlík (košík) ----------
// Položky z nákupního seznamu do košíku na Rohlíku přes jejich oficiální MCP server
// (JSON-RPC přes HTTP). Objednávka se odsud NIKDY neodesílá — jen se plní košík,
// objednává se v appce Rohlík. Přihlašuje se přes OAuth (níž).
// Názvy a parametry nástrojů se zjišťují za běhu (tools/list) — v různých popisech
// se liší a Rohlík je může měnit.
const ROHLIK_URL = process.env.ROHLIK_MCP_URL || 'https://mcp.rohlik.cz/mcp';
const ROHLIK_TIMEOUT_MS = 15000;
const ROHLIK_VYBER_MAX = 300;
// Přihlášení: OAuth 2.1 podle specifikace MCP (přihlášení e-mailem a heslem
// v hlavičkách Rohlík zrušil). Appka se u Rohlíku jednou sama zaregistruje jako
// klient (dynamická registrace), uživatel se jednou přihlásí v prohlížeči a server
// si drží přístupový a obnovovací token. Tokeny nikdy nejdou do appky ani do
// diagnostiky; ukládají se jen do vlastní zálohy (Upstash).
const ROHLIK_OAUTH_STAV_MS = 10 * 60000;   // jak dlouho platí rozběhnuté přihlášení
const rohlikPrihlaseni = new Map();        // state → { verifier, redirect, do }
let rohlikEnabled = true;                  // napojení je k dispozici vždy; přihlášený je až s tokenem
let rohlikSezeni = null;          // Mcp-Session-Id
let rohlikNastrojeCache = null;   // { seznam, ts }
let rohlikRpcId = 1;
const rohlikDiag = { chyba: null, kdy: 0, ukazka: null, prihlaseni: null };

// Přihlášeno = vyplněné údaje pro web (viz níž), nebo platný OAuth token
const rohlikPrihlasen = () => rohlikWebZapnuto || !!(state.rohlikOauth && state.rohlikOauth.access);

function rohlikTajne(text) {
  let t = String(text || '');
  const o = state.rohlikOauth || {};
  for (const v of [o.access, o.refresh, o.clientSecret, ROHLIK_EMAIL, ROHLIK_HESLO]) {
    if (v && v.length >= 6) t = t.split(v).join('…');
  }
  return t;
}

// Odpověď MCP přijde jako JSON, nebo jako SSE („data: {…}") — bere se zpráva s id
function rohlikPrectiOdpoved(text, id) {
  const t = String(text || '').trim();
  if (!t) return null;
  const zpravy = [];
  if (t.startsWith('{') || t.startsWith('[')) {
    try { const j = JSON.parse(t); zpravy.push(...(Array.isArray(j) ? j : [j])); } catch {}
  } else {
    for (const blok of t.split(/\r?\n\r?\n/)) {
      const data = blok.split(/\r?\n/).filter(r => r.startsWith('data:')).map(r => r.slice(5).trim()).join('\n');
      if (!data) continue;
      try { zpravy.push(JSON.parse(data)); } catch {}
    }
  }
  return zpravy.find(z => z && z.id === id) || zpravy.find(z => z && (z.result || z.error)) || null;
}

class RohlikChyba extends Error {}

async function rohlikFetch(url, opts = {}) {
  const ctrl = new AbortController();
  const stopka = setTimeout(() => ctrl.abort(), ROHLIK_TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (err) {
    throw new RohlikChyba(err && err.name === 'AbortError' ? 'Rohlík neodpověděl včas.' : 'Rohlík není dostupný.');
  } finally {
    clearTimeout(stopka);
  }
}

async function rohlikJson(url, opts) {
  const res = await rohlikFetch(url, opts);
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch {}
  return { status: res.status, j, text };
}

// Kde se u Rohlíku přihlašuje: metadata chráněného zdroje → autorizační server
async function rohlikOauthMetadata() {
  const o = state.rohlikOauth || {};
  if (o.meta && o.meta.token_endpoint && o.meta.authorization_endpoint) return o.meta;
  const zdroj = new URL(ROHLIK_URL);
  const kandidati = [`${zdroj.origin}/.well-known/oauth-protected-resource${zdroj.pathname}`,
    `${zdroj.origin}/.well-known/oauth-protected-resource`];
  let as = null, resource = ROHLIK_URL;
  for (const u of kandidati) {
    const r = await rohlikJson(u);
    if (r.status === 200 && r.j && Array.isArray(r.j.authorization_servers) && r.j.authorization_servers.length) {
      as = r.j.authorization_servers[0];
      if (typeof r.j.resource === 'string') resource = r.j.resource;
      break;
    }
  }
  if (!as) as = zdroj.origin;
  const asu = new URL(as);
  const cesta = asu.pathname === '/' ? '' : asu.pathname;
  for (const u of [`${asu.origin}/.well-known/oauth-authorization-server${cesta}`, `${asu.origin}/.well-known/openid-configuration${cesta}`]) {
    const r = await rohlikJson(u);
    if (r.status === 200 && r.j && r.j.authorization_endpoint && r.j.token_endpoint) {
      const meta = { authorization_endpoint: r.j.authorization_endpoint, token_endpoint: r.j.token_endpoint,
        registration_endpoint: r.j.registration_endpoint || null, scopes: r.j.scopes_supported || null, resource,
        as, metadata: u };
      state.rohlikOauth = { ...o, meta };
      return meta;
    }
  }
  throw new RohlikChyba('Rohlík: nepodařilo se zjistit, kde se přihlašuje (OAuth metadata).');
}

// Jednorázová registrace klienta. Rohlík samoregistrovaným klientům povolí jen
// určité adresy návratu (naši odmítl) — zkouší se localhost, jak to dělají počítačové
// MCP klienty. Prohlížeč pak po přihlášení skončí na nefunkční stránce localhost
// a uživatel její adresu (s kódem) vloží do appky.
const ROHLIK_NAVRATY = ['http://localhost:3334/oauth/callback', 'http://127.0.0.1:3334/oauth/callback', 'http://localhost/callback'];
async function rohlikOauthKlient(meta, redirectNas) {
  const o = state.rohlikOauth || {};
  if (o.clientId && o.redirect) return o;
  if (!meta.registration_endpoint) throw new RohlikChyba('Rohlík: registrace klienta není k dispozici.');
  const pokusy = [];
  let posledniDuvod = '';
  for (const redirect of [redirectNas, ...ROHLIK_NAVRATY].filter(Boolean)) {
    const r = await rohlikJson(meta.registration_endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_name: 'SMGhome', redirect_uris: [redirect],
        grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
        token_endpoint_auth_method: 'none' })
    });
    if (r.status < 300 && r.j && r.j.client_id) {
      rohlikDiag.registrace = { prosla: redirect, pokusy, kdy: Date.now() };
      state.rohlikOauth = { ...o, meta, clientId: r.j.client_id, clientSecret: r.j.client_secret || null, redirect };
      return state.rohlikOauth;
    }
    // Proč Rohlík registraci odmítl — bez toho se nedá nic opravit
    posledniDuvod = r.j ? (r.j.error_description || r.j.error || '') : String(r.text || '').replace(/<[^>]*>/g, ' ').trim();
    pokusy.push({ redirect, stav: r.status, odpoved: rohlikTajne(String(r.text || '')).slice(0, 300) });
  }
  rohlikDiag.registrace = { prosla: null, pokusy, kdy: Date.now() };
  const posledni = pokusy[pokusy.length - 1] || {};
  throw new RohlikChyba(`Rohlík: registrace klienta se nepovedla (HTTP ${posledni.stav})`
    + (posledniDuvod ? `: ${rohlikTajne(String(posledniDuvod)).slice(0, 160)}` : '.'));
}

const rohlikB64 = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Začátek přihlášení: vrátí adresu, na kterou appka pošle prohlížeč
async function rohlikOauthStart(redirect, now = Date.now()) {
  const meta = await rohlikOauthMetadata();
  const k = await rohlikOauthKlient(meta, redirect);
  redirect = k.redirect;
  for (const [s, v] of rohlikPrihlaseni) if (v.do < now) rohlikPrihlaseni.delete(s);
  const stav = rohlikB64(crypto.randomBytes(24));
  const verifier = rohlikB64(crypto.randomBytes(32));
  const challenge = rohlikB64(crypto.createHash('sha256').update(verifier).digest());
  rohlikPrihlaseni.set(stav, { verifier, redirect, do: now + ROHLIK_OAUTH_STAV_MS });
  rohlikDiag.start = { clientId: k.clientId, redirect, kdy: now };
  const u = new URL(meta.authorization_endpoint);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', k.clientId);
  u.searchParams.set('redirect_uri', redirect);
  u.searchParams.set('state', stav);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('resource', meta.resource || ROHLIK_URL);
  // Když Rohlík odmítl rozsah, další pokus jde bez něj
  if (Array.isArray(meta.scopes) && meta.scopes.length && !k.bezScope) u.searchParams.set('scope', meta.scopes.join(' '));
  return u.toString();
}

async function rohlikOauthToken(parametry) {
  const o = state.rohlikOauth || {};
  const meta = o.meta || await rohlikOauthMetadata();
  const telo = new URLSearchParams({ ...parametry, client_id: o.clientId, resource: meta.resource || ROHLIK_URL });
  if (o.clientSecret) telo.set('client_secret', o.clientSecret);
  const r = await rohlikJson(meta.token_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: telo.toString()
  });
  if (r.status >= 300 || !r.j || !r.j.access_token) {
    const duvod = r.j && (r.j.error_description || r.j.error);
    throw new RohlikChyba('Rohlík: přihlášení se nepovedlo' + (duvod ? ` (${rohlikTajne(String(duvod)).slice(0, 120)})` : ` (HTTP ${r.status})`) + '.');
  }
  state.rohlikOauth = { ...state.rohlikOauth, access: r.j.access_token,
    refresh: r.j.refresh_token || o.refresh || null,
    exp: Number.isFinite(r.j.expires_in) ? Date.now() + r.j.expires_in * 1000 : null };
  rohlikSezeni = null;
  broadcast('rohlik', { rohlik: rohlikPayload() });
  return true;
}

// Návrat z přihlášení: kód → tokeny
async function rohlikOauthZpet(stav, code, now = Date.now()) {
  const p = rohlikPrihlaseni.get(stav);
  rohlikPrihlaseni.delete(stav);
  if (!p || p.do < now) throw new RohlikChyba('Přihlášení vypršelo (platí 10 min), zkus to znovu.');
  if (typeof code !== 'string' || !code) throw new RohlikChyba('Rohlík nevrátil přihlašovací kód.');
  return rohlikOauthToken({ grant_type: 'authorization_code', code, redirect_uri: p.redirect, code_verifier: p.verifier });
}

async function rohlikObnovToken() {
  const o = state.rohlikOauth || {};
  if (!o.refresh) return false;
  try { return await rohlikOauthToken({ grant_type: 'refresh_token', refresh_token: o.refresh }); }
  catch { return false; }
}

function rohlikOdhlas() {
  if (state.rohlikOauth) { delete state.rohlikOauth.access; delete state.rohlikOauth.refresh; delete state.rohlikOauth.exp; }
  rohlikSezeni = null;
  state.rohlikWebCookies = {};
  rohlikWebPrihlasen = false;
  broadcast('rohlik', { rohlik: rohlikPayload() });
}

function rohlikPayload() {
  return { enabled: rohlikEnabled, prihlaseno: rohlikPrihlasen() };
}

async function rohlikPost(telo) {
  const hlavicky = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: 'Bearer ' + ((state.rohlikOauth && state.rohlikOauth.access) || '')
  };
  if (rohlikSezeni) hlavicky['Mcp-Session-Id'] = rohlikSezeni;
  const res = await rohlikFetch(ROHLIK_URL, { method: 'POST', headers: hlavicky, body: JSON.stringify(telo) });
  const h = k => (res.headers && typeof res.headers.get === 'function' ? res.headers.get(k) : null);
  const sid = h('mcp-session-id');
  if (sid) rohlikSezeni = sid;
  const text = await res.text();
  return { status: res.status, text, typ: h('content-type') || '', wwwAuth: h('www-authenticate') || '' };
}

// 401/403: co přesně přišlo, jde do diagnostiky (bez tajností) a podle toho hláška
function rohlikOdmitnuti(r) {
  const telo = rohlikTajne(r.text || '').slice(0, 300);
  rohlikDiag.prihlaseni = { stav: r.status, typ: r.typ || '', wwwAuthenticate: rohlikTajne(r.wwwAuth || '').slice(0, 300), ukazka: telo, kdy: Date.now() };
  if (/text\/html/i.test(r.typ || '') || /cloudflare|<html|captcha/i.test(telo)) {
    return new RohlikChyba('Rohlík blokuje přístup ze serveru (ochrana proti robotům).');
  }
  return new RohlikChyba('Rohlík: přihlášení vypršelo nebo chybí — přihlas se znovu.');
}

async function rohlikInit() {
  rohlikSezeni = null;
  const id = rohlikRpcId++;
  const r = await rohlikPost({ jsonrpc: '2.0', id, method: 'initialize', params: {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'smg-home', version: '1' } } });
  if (r.status === 401 || r.status === 403) return r;
  const o = rohlikPrectiOdpoved(r.text, id);
  if (r.status >= 400 || !o || o.error) {
    throw new RohlikChyba('Rohlík: spojení se nepovedlo' + (o && o.error && o.error.message ? ` (${rohlikTajne(o.error.message).slice(0, 120)})` : ` (HTTP ${r.status})`) + '.');
  }
  await rohlikPost({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return null;
}

// Jedno volání. Bez sezení se naváže; vypršené sezení (400/404) se naváže znovu;
// odmítnutý token (401) se jednou obnoví obnovovacím tokenem.
async function rohlikRpc(method, params) {
  if (!rohlikPrihlasen()) throw new RohlikChyba('Rohlík: nejdřív se přihlas (tlačítko v okně Rohlíku).');
  let obnoveno = false;
  for (let pokus = 0; pokus < 3; pokus++) {
    let r = null;
    if (!rohlikSezeni) r = await rohlikInit();
    if (!r) {
      const id = rohlikRpcId++;
      r = await rohlikPost({ jsonrpc: '2.0', id, method, params });
      if ((r.status === 400 || r.status === 404) && pokus === 0) { rohlikSezeni = null; continue; }
      if (r.status !== 401 && r.status !== 403) {
        const o = rohlikPrectiOdpoved(r.text, id);
        if (!o) throw new RohlikChyba(`Rohlík: nečekaná odpověď (HTTP ${r.status}).`);
        if (o.error) throw new RohlikChyba('Rohlík: ' + rohlikTajne(o.error.message || 'chyba').slice(0, 160));
        return o.result;
      }
    }
    if (r.status === 401 && !obnoveno && await rohlikObnovToken()) { obnoveno = true; rohlikSezeni = null; continue; }
    const chyba = rohlikOdmitnuti(r);
    if (r.status === 401) rohlikOdhlas();
    throw chyba;
  }
  throw new RohlikChyba('Rohlík: spojení se nepodařilo obnovit.');
}

// Obnova tokenů ze zálohy po nasazení (jen když server žádné nemá)
function rohlikOauthObnov(o) {
  if (!o || typeof o !== 'object' || (state.rohlikOauth && state.rohlikOauth.access)) return;
  const str = v => (typeof v === 'string' && v.length <= 4096 ? v : null);
  const meta = o.meta && typeof o.meta === 'object' && str(o.meta.token_endpoint) && str(o.meta.authorization_endpoint)
    ? { authorization_endpoint: o.meta.authorization_endpoint, token_endpoint: o.meta.token_endpoint,
        registration_endpoint: str(o.meta.registration_endpoint), scopes: Array.isArray(o.meta.scopes) ? o.meta.scopes.slice(0, 20) : null,
        resource: str(o.meta.resource) } : null;
  state.rohlikOauth = { meta, clientId: str(o.clientId), clientSecret: str(o.clientSecret), redirect: str(o.redirect),
    access: str(o.access), refresh: str(o.refresh), exp: Number.isFinite(o.exp) ? o.exp : null };
}

async function rohlikNastroje(znovu = false) {
  if (!znovu && rohlikNastrojeCache && Date.now() - rohlikNastrojeCache.ts < 6 * 3600000) return rohlikNastrojeCache.seznam;
  const r = await rohlikRpc('tools/list', {});
  const seznam = (r && Array.isArray(r.tools)) ? r.tools : [];
  rohlikNastrojeCache = { seznam, ts: Date.now() };
  return seznam;
}

// Nástroj podle slov v názvu (všechna musí sedět), např. ['search','product']
function rohlikNastroj(seznam, slova, ne = []) {
  return (seznam || []).find(t => {
    const n = String(t && t.name || '').toLowerCase();
    return slova.every(s => (Array.isArray(s) ? s.some(x => n.includes(x)) : n.includes(s))) && !ne.some(x => n.includes(x));
  }) || null;
}

const rohlikVlastnosti = t => (t && t.inputSchema && t.inputSchema.properties) || {};

// Argumenty pro hledání: textový parametr podle obvyklých názvů, jinak první řetězec
// Stránkování: když nástroj umí `offset`, pošle se; jinak se řekne o víc výsledků
// (od + pocet) a začátek se odřízne až tady (viz rohlikHledej).
function rohlikArgHledani(t, dotaz, { od = 0, pocet = 8 } = {}) {
  const vl = rohlikVlastnosti(t);
  const jmena = Object.keys(vl);
  const klic = ['query', 'keyword', 'search', 'q', 'term', 'text', 'name'].find(k => jmena.includes(k))
    || jmena.find(k => (vl[k] && vl[k].type) === 'string') || 'query';
  const arg = { [klic]: dotaz };
  const offset = jmena.includes('offset');
  if (offset && od) arg.offset = od;
  for (const k of ['limit', 'max_results', 'maxResults', 'size']) if (jmena.includes(k)) { arg[k] = offset ? pocet : od + pocet; break; }
  return arg;
}

// Argumenty pro košík: pole položek (`items`, `products`) s productId + quantity,
// nebo jednotlivá položka (product_id / productId + quantity)
function rohlikArgKosik(t, polozky) {
  const vl = rohlikVlastnosti(t);
  const jmena = Object.keys(vl);
  const poleKlic = jmena.find(k => vl[k] && vl[k].type === 'array');
  if (poleKlic) {
    const prvky = (vl[poleKlic].items && vl[poleKlic].items.properties) || {};
    const pk = Object.keys(prvky);
    const idK = ['productId', 'product_id', 'id'].find(k => pk.includes(k)) || 'productId';
    const mnK = ['quantity', 'qty', 'amount', 'count'].find(k => pk.includes(k)) || 'quantity';
    return [{ [poleKlic]: polozky.map(p => ({ [idK]: p.productId, [mnK]: p.mnozstvi })) }];
  }
  const idK = ['productId', 'product_id', 'id'].find(k => jmena.includes(k)) || 'productId';
  const mnK = ['quantity', 'qty', 'amount', 'count'].find(k => jmena.includes(k)) || 'quantity';
  return polozky.map(p => ({ [idK]: p.productId, [mnK]: p.mnozstvi }));
}

// Výrobky z výsledku nástroje — z structuredContent i z JSON v textu. Projde
// libovolně vnořená pole a vezme objekty, které mají id a název.
// Fotka výrobku: řetězec nebo objekt {url|path|src}; relativní cesta je na CDN Rohlíku
const ROHLIK_CDN = 'https://cdn.rohlik.cz';
function rohlikObrazek(x) {
  const kandidati = [x.image, x.imageUrl, x.img, x.imgPath, x.imagePath, x.mainImage,
    Array.isArray(x.images) ? x.images[0] : null, Array.isArray(x.photos) ? x.photos[0] : null];
  for (let u of kandidati) {
    if (u && typeof u === 'object') u = u.url || u.path || u.src;
    if (typeof u !== 'string' || !u.trim() || u.length > 500) continue;
    u = u.trim();
    if (/^https:\/\//.test(u)) return u;
    if (/^\/\//.test(u)) return 'https:' + u;
    if (/^[a-z]+:/i.test(u)) continue;   // http:, data: … ne
    return ROHLIK_CDN + (u.startsWith('/') ? '' : '/') + u;
  }
  return null;
}

function rohlikVyrobky(result) {
  const zdroje = [];
  if (result && result.structuredContent) zdroje.push(result.structuredContent);
  for (const c of (result && Array.isArray(result.content) ? result.content : [])) {
    if (c && c.type === 'text' && typeof c.text === 'string') {
      try { zdroje.push(JSON.parse(c.text)); } catch {}
    }
  }
  const out = [], videno = new Set();
  const cislo = v => (typeof v === 'number' ? v : (v && typeof v === 'object' && typeof v.amount === 'number' ? v.amount : null));
  const projdi = (x, hloubka) => {
    if (!x || hloubka > 6) return;
    if (Array.isArray(x)) { for (const y of x) projdi(y, hloubka + 1); return; }
    if (typeof x !== 'object') return;
    const id = x.productId ?? x.product_id ?? x.id;
    const nazev = x.name ?? x.productName ?? x.title;
    if ((typeof id === 'number' || typeof id === 'string') && typeof nazev === 'string' && !videno.has(String(id))) {
      videno.add(String(id));
      out.push({
        productId: id,
        nazev: nazev.slice(0, 120),
        cena: cislo(x.price?.full ?? x.price ?? x.prices?.price ?? x.priceWithVat ?? x.actualPrice),
        jednotka: typeof (x.textualAmount ?? x.unit ?? x.amount) === 'string' ? String(x.textualAmount ?? x.unit ?? x.amount).slice(0, 30) : null,
        obrazek: rohlikObrazek(x)
      });
      return;
    }
    for (const v of Object.values(x)) projdi(v, hloubka + 1);
  };
  for (const z of zdroje) projdi(z, 0);
  return out;
}

// ---- Přihlášení e-mailem a heslem přes web Rohlíku ----
// Oficiální MCP server pouští jen schválené aplikace (samoregistrovanou odmítne
// u přihlášení: „OAuth 2.0 Parameter: client_id"). Tohle je neveřejné rozhraní
// jejich webu — stejné, jaké používá integrace pro Home Assistant. Může se kdykoli
// změnit. Údaje jen v Render → Environment (ROHLIK_EMAIL, ROHLIK_HESLO); nikam se
// nevypisují. Když jsou vyplněné, má tahle cesta přednost před OAuth.
const ROHLIK_WEB = process.env.ROHLIK_WEB_URL || 'https://www.rohlik.cz';
const rohlikUdaj = v => String(v || '').trim().replace(/^(["'])(.*)\1$/, '$2');
const ROHLIK_EMAIL = rohlikUdaj(process.env.ROHLIK_EMAIL);
const ROHLIK_HESLO = rohlikUdaj(process.env.ROHLIK_HESLO);
const rohlikWebZapnuto = !!(ROHLIK_EMAIL && ROHLIK_HESLO);
// Cookies relace jsou ve state a v záloze: Rohlík schvaluje „nové zařízení"
// e-mailem a zařízení pozná podle nich — bez nich by chtěl schválení po každém nasazení
if (!state.rohlikWebCookies) state.rohlikWebCookies = {};
let rohlikWebPrihlasen = false;

function rohlikWebCookiesObnov(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(state.rohlikWebCookies || {}).length) return false;
  const out = {};
  for (const [k, v] of Object.entries(c).slice(0, 30)) {
    if (/^[\w.-]{1,100}$/.test(k) && typeof v === 'string' && v.length <= 4096 && !/[;\r\n]/.test(v)) out[k] = v;
  }
  state.rohlikWebCookies = out;
  return true;
}

function rohlikUlozCookies(res) {
  const h = res && res.headers;
  if (!h) return;
  let radky = [];
  if (typeof h.getSetCookie === 'function') radky = h.getSetCookie();
  else if (typeof h.get === 'function' && h.get('set-cookie')) radky = String(h.get('set-cookie')).split(/,(?=\s*[\w.-]+=)/);
  for (const r of radky) {
    const m = /^\s*([^=;\s]+)=([^;]*)/.exec(r);
    if (m) state.rohlikWebCookies[m[1]] = m[2];
  }
}
const rohlikCookieHlavicka = () => Object.entries(state.rohlikWebCookies).map(([k, v]) => `${k}=${v}`).join('; ');

async function rohlikWebFetch(cesta, opts = {}) {
  const res = await rohlikFetch(ROHLIK_WEB + cesta, { ...opts, headers: {
    Accept: 'application/json', 'Content-Type': 'application/json',
    'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    Cookie: rohlikCookieHlavicka(), ...(opts.headers || {}) } });
  rohlikUlozCookies(res);
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch {}
  const typ = res.headers && typeof res.headers.get === 'function' ? (res.headers.get('content-type') || '') : '';
  // Stopa pro diagnostiku: jen názvy cookies, text bez e-mailu a hesla
  const stopa = rohlikDiag.webStopa || (rohlikDiag.webStopa = []);
  stopa.push({ metoda: opts.method || 'GET', cesta: cesta.split('?')[0], stav: res.status, typ: String(typ).slice(0, 60),
    ukazka: rohlikTajne(text).slice(0, 300), cookies: Object.keys(state.rohlikWebCookies), kdy: Date.now() });
  if (stopa.length > 10) stopa.splice(0, stopa.length - 10);
  return { status: res.status, j, text, typ };
}

function rohlikWebChyba(r, co) {
  rohlikDiag.web = { co, stav: r.status, ukazka: rohlikTajne(String(r.text || '')).slice(0, 300), kdy: Date.now() };
  if (/text\/html/i.test(r.typ) || /cloudflare|<html|captcha/i.test(r.text || '')) {
    return new RohlikChyba('Rohlík blokuje přístup ze serveru (ochrana proti robotům).');
  }
  const zprava = r.j && (r.j.messages && r.j.messages[0] && r.j.messages[0].content || r.j.message || r.j.error);
  return new RohlikChyba(`Rohlík (${co}): HTTP ${r.status}` + (zprava ? ` — ${rohlikTajne(String(zprava)).slice(0, 120)}` : ''));
}

async function rohlikWebLogin() {
  // Cookies se nemažou — nesou schválené zařízení
  rohlikWebPrihlasen = false;
  const r = await rohlikWebFetch('/services/frontend-service/login', { method: 'POST',
    body: JSON.stringify({ email: ROHLIK_EMAIL, password: ROHLIK_HESLO, name: '' }) });
  const odmitnuto = r.status === 401 || (r.status === 403 && !/html/i.test(r.typ))
    || (r.j && (r.j.status === 401 || r.j.status === 403));
  if (odmitnuto) {
    rohlikWebChyba(r, 'přihlášení');
    throw new RohlikChyba('Rohlík: špatný e-mail nebo heslo (ROHLIK_EMAIL / ROHLIK_HESLO v Renderu).');
  }
  if (r.status >= 300 || (r.j && typeof r.j.status === 'number' && r.j.status >= 300)) throw rohlikWebChyba(r, 'přihlášení');
  // 202 = Rohlík přihlášení přijal, ale nedokončil (data: null) — košík by pak
  // patřil anonymní relaci, kterou na svém účtu neuvidíš
  const stav = r.j && typeof r.j.status === 'number' ? r.j.status : r.status;
  if (stav !== 200 || r.status !== 200) {
    rohlikWebChyba(r, 'přihlášení');
    throw new RohlikChyba(`Rohlík přihlášení nedokončil (stav ${stav}) — chce schválit zařízení: v e-mailu od Rohlíku klepni na „Schválit“ a zkus to znovu.`);
  }
  // Bez cookie by se košík plnil v anonymní relaci, kterou na webu neuvidíš
  if (!Object.keys(state.rohlikWebCookies).length) {
    rohlikWebChyba(r, 'přihlášení');
    throw new RohlikChyba('Rohlík přihlášení nevrátilo relaci (viz diagnostika).');
  }
  rohlikWebPrihlasen = true;
}

// Volání s přihlášením; vypršelé přihlášení (401/403) se jednou obnoví
async function rohlikWeb(cesta, opts) {
  if (!rohlikWebPrihlasen) await rohlikWebLogin();
  let r = await rohlikWebFetch(cesta, opts);
  if (r.status === 401 || (r.status === 403 && !/html/i.test(r.typ))) {
    await rohlikWebLogin();
    r = await rohlikWebFetch(cesta, opts);
  }
  return r;
}

async function rohlikWebHledej(dotaz, { od = 0, pocet = 8 } = {}) {
  const q = new URLSearchParams({ search: dotaz, offset: String(od), limit: String(Math.max(pocet, 10)), companyId: '1', canCorrect: 'true' });
  const r = await rohlikWeb('/services/frontend-service/search-metadata?' + q.toString());
  if (r.status >= 300 || !r.j) throw rohlikWebChyba(r, 'hledání');
  const vyrobky = rohlikVyrobky({ structuredContent: r.j }).slice(0, pocet);
  if (!vyrobky.length) rohlikDiag.ukazka = rohlikTajne(r.text).slice(0, 600);
  else if (!vyrobky.some(v => v.obrazek)) await rohlikWebFotky(vyrobky);
  return vyrobky;
}

// Hledání nevrátilo fotky → jedno dávkové volání detailu výrobků; selhání nevadí
async function rohlikWebFotky(vyrobky) {
  try {
    const q = vyrobky.map(v => 'products=' + encodeURIComponent(v.productId)).join('&');
    const r = await rohlikWeb('/api/v1/products?' + q);
    const detaily = r.status < 300 && r.j ? rohlikVyrobky({ structuredContent: r.j }) : [];
    for (const v of vyrobky) {
      const d = detaily.find(y => String(y.productId) === String(v.productId));
      if (d && d.obrazek) v.obrazek = d.obrazek;
    }
    if (!vyrobky.some(v => v.obrazek)) rohlikDiag.ukazkaFotek = rohlikTajne(r.text || '').slice(0, 400);
  } catch {}
}

// Vyprodaný / nedostupný výrobek: Rohlík odpoví chybou s kódem product_not_available
const rohlikNedostupny = r => {
  const zpravy = (r && r.j && Array.isArray(r.j.messages)) ? r.j.messages : [];
  return zpravy.some(m => m && (/not_available|sold_?out|out_of_stock/i.test(String(m.messageCode || ''))
    || /vyprod|není dostupn|neni dostupn/i.test(String(m.content || ''))));
};

// Položku po položce; vyprodané se přeskočí (vrátí se v seznamu), jiná chyba zastaví
async function rohlikWebKosik(polozky) {
  const nedostupne = [], pridane = [];
  for (const p of polozky) {
    const r = await rohlikWeb('/services/frontend-service/v2/cart', { method: 'POST', body: JSON.stringify({
      actionId: null, productId: Number(p.productId), quantity: p.mnozstvi, recipeId: null, source: 'true:Shopping Lists' }) });
    if (r.status >= 300 || (r.j && typeof r.j.status === 'number' && r.j.status >= 300)) {
      if (rohlikNedostupny(r)) { nedostupne.push(p); continue; }
      throw rohlikWebChyba(r, 'košík');
    }
    pridane.push(p);
  }
  if (!pridane.length) return { nedostupne };
  // Ověření: přidané výrobky musí v košíku na webu opravdu být
  const k = await rohlikWeb('/services/frontend-service/v2/cart');
  if (k.status >= 300 || !k.j) throw rohlikWebChyba(k, 'kontrola košíku');
  const vKosiku = rohlikIdVKosiku(k.j);
  const chybi = pridane.filter(p => !vKosiku.has(String(p.productId)));
  if (chybi.length) {
    rohlikWebChyba(k, 'kontrola košíku');
    throw new RohlikChyba('Rohlík přidání nepotvrdil — košík na webu je pořád bez: '
      + chybi.map(p => p.nazev || p.productId).join(', ').slice(0, 120) + ' (viz diagnostika).');
  }
  return { nedostupne };
}

// Všechna čísla výrobků v odpovědi košíku (klíče i pole productId/id)
function rohlikIdVKosiku(x, out = new Set(), hloubka = 0) {
  if (!x || typeof x !== 'object' || hloubka > 8) return out;
  if (Array.isArray(x)) { for (const y of x) rohlikIdVKosiku(y, out, hloubka + 1); return out; }
  for (const [k, v] of Object.entries(x)) {
    if (/^\d{3,}$/.test(k)) out.add(k);
    if ((k === 'productId' || k === 'product_id') && (typeof v === 'number' || typeof v === 'string')) out.add(String(v));
    rohlikIdVKosiku(v, out, hloubka + 1);
  }
  return out;
}

async function rohlikHledej(dotaz, { od = 0, pocet = 8 } = {}) {
  if (rohlikWebZapnuto) return rohlikWebHledej(dotaz, { od, pocet });
  const nastroje = await rohlikNastroje();
  const t = rohlikNastroj(nastroje, ['search', 'product']) || rohlikNastroj(nastroje, ['search'], ['recipe', 'order']);
  if (!t) throw new RohlikChyba('Rohlík: nástroj pro hledání nenalezen (viz diagnostika).');
  const arg = rohlikArgHledani(t, dotaz, { od, pocet });
  const result = await rohlikRpc('tools/call', { name: t.name, arguments: arg });
  const vsechny = rohlikVyrobky(result);
  const vyrobky = (arg.offset ? vsechny : vsechny.slice(od)).slice(0, pocet);
  if (!vyrobky.length && result) {
    rohlikDiag.ukazka = rohlikTajne(JSON.stringify(result)).slice(0, 600);
  }
  return vyrobky;
}

async function rohlikDoKosiku(polozky) {
  if (rohlikWebZapnuto) return rohlikWebKosik(polozky);
  const nastroje = await rohlikNastroje();
  const t = rohlikNastroj(nastroje, ['cart', 'add']) || rohlikNastroj(nastroje, ['add', ['item', 'product']], ['list', 'recipe']);
  if (!t) throw new RohlikChyba('Rohlík: nástroj pro košík nenalezen (viz diagnostika).');
  for (const args of rohlikArgKosik(t, polozky)) {
    const r = await rohlikRpc('tools/call', { name: t.name, arguments: args });
    if (r && r.isError) {
      const txt = (r.content || []).map(c => c && c.text).filter(Boolean).join(' ');
      throw new RohlikChyba('Rohlík: ' + rohlikTajne(txt || 'košík odmítl položku').slice(0, 160));
    }
  }
}

// Paměť výběrů: „mléko" → konkrétní výrobek. Klíč bez diakritiky a velikosti písmen.
const rohlikKlic = text => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80);

function rohlikZapamatuj(text, v, now = Date.now()) {
  const k = rohlikKlic(text);
  if (!k || !v || (typeof v.productId !== 'number' && typeof v.productId !== 'string')) return;
  state.rohlikVyber[k] = { productId: v.productId, nazev: String(v.nazev || '').slice(0, 120), text: String(text).trim().slice(0, 80),
    obrazek: typeof v.obrazek === 'string' && /^https:\/\//.test(v.obrazek) ? v.obrazek : null,
    cena: typeof v.cena === 'number' ? v.cena : null,
    jednotka: typeof v.jednotka === 'string' ? v.jednotka.slice(0, 30) : null, kdy: now };
  const klice = Object.keys(state.rohlikVyber);
  if (klice.length > ROHLIK_VYBER_MAX) {
    klice.sort((a, b) => state.rohlikVyber[a].kdy - state.rohlikVyber[b].kdy);
    for (const x of klice.slice(0, klice.length - ROHLIK_VYBER_MAX)) delete state.rohlikVyber[x];
  }
}

function rohlikVyberObnov(b) {
  if (!b || !b.vyber || typeof b.vyber !== 'object') return false;
  for (const [k, v] of Object.entries(b.vyber)) {
    if (typeof k !== 'string' || k.length > 80 || state.rohlikVyber[k] || !v) continue;
    rohlikZapamatuj(k, v, Number.isFinite(v.kdy) ? v.kdy : 0);
  }
  return true;
}

// Naučené z objednávky: surovina → název výrobku na Rohlíku (bez productId, ten zná jen
// Rohlík). Dokud není přihlášení, čeká to tady; pak se výrobek jednou dohledá podle
// přesného názvu a uloží jako normální zapamatovaný výběr (značka „víme").
const ROHLIK_NAUCENO_MAX = 200;
if (!state.rohlikNauceno || typeof state.rohlikNauceno !== 'object') state.rohlikNauceno = {};

function rohlikNauc(polozky) {
  let n = 0;
  for (const p of (Array.isArray(polozky) ? polozky : []).slice(0, ROHLIK_NAUCENO_MAX)) {
    const surovina = p && typeof p.surovina === 'string' ? p.surovina.trim().slice(0, 80) : '';
    const vyrobek = p && typeof p.vyrobek === 'string' ? p.vyrobek.trim().slice(0, 160) : '';
    const k = rohlikKlic(surovina);
    if (!k || !vyrobek || state.rohlikVyber[k]) continue;
    state.rohlikNauceno[k] = { surovina, vyrobek };
    n++;
  }
  const klice = Object.keys(state.rohlikNauceno);
  for (const k of klice.slice(0, Math.max(0, klice.length - ROHLIK_NAUCENO_MAX))) delete state.rohlikNauceno[k];
  return n;
}

let rohlikNaucenoBezi = false;
async function rohlikNaucenoVyres() {
  if (rohlikNaucenoBezi || !rohlikPrihlasen()) return 0;
  rohlikNaucenoBezi = true;
  let vyreseno = 0;
  try {
    for (const [k, p] of Object.entries(state.rohlikNauceno)) {
      if (state.rohlikVyber[k]) { delete state.rohlikNauceno[k]; continue; }
      let vyrobky;
      try { vyrobky = await rohlikHledej(p.vyrobek); } catch { break; }   // Rohlík neodpovídá — zkusí se příště
      // Shoda názvu bez ohledu na mezery, diakritiku a velikost („1,5 %" = „1,5%")
      const bezMezer = t => rohlikKlic(t).replace(/\s+/g, '');
      const v = vyrobky.find(x => bezMezer(x.nazev) === bezMezer(p.vyrobek));
      if (!v) continue;
      rohlikZapamatuj(p.surovina, v);
      delete state.rohlikNauceno[k];
      vyreseno++;
    }
  } finally { rohlikNaucenoBezi = false; }
  return vyreseno;
}

app.post('/api/rohlik/nauc', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const n = rohlikNauc(req.body && req.body.polozky);
  const vyreseno = await rohlikNaucenoVyres().catch(() => 0);
  if (typeof storeUlozBrzy === 'function') storeUlozBrzy();
  res.json({ ok: true, nauceno: n, vyreseno, ceka: Object.keys(state.rohlikNauceno).length });
});

app.post('/api/rohlik/nauceno/restore', (req, res) => {
  const b = req.body || {};
  if (b.nauceno && typeof b.nauceno === 'object' && !Object.keys(state.rohlikNauceno).length) {
    rohlikNauc(Object.values(b.nauceno));
  }
  res.json({ ok: true });
});

if (typeof scheduleEvery === 'function') {
  scheduleEvery(() => { if (Object.keys(state.rohlikNauceno).length) rohlikNaucenoVyres().catch(() => {}); }, 10 * 60000, 3 * 60000);
}

const rohlikOdpovezChybou = (res, err) => {
  rohlikDiag.chyba = rohlikTajne(err && err.message || String(err)).slice(0, 200);
  rohlikDiag.kdy = Date.now();
  res.status(err instanceof RohlikChyba ? 502 : 500).json({ error: err instanceof RohlikChyba ? err.message : 'Rohlík: chyba.' });
};

const ROHLIK_STRANKA = 6;          // výrobků na jedno „Další"
const ROHLIK_HLEDANI_MAX = 60;     // dál se nestránkuje
app.get('/api/rohlik/hledat', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const q = String((req.query && req.query.q) || '').trim().slice(0, 80);
  if (!q) return res.status(400).json({ error: 'Chybí co hledat.' });
  // Po stránkách: `od` = kolik výrobků už appka má. O jeden víc, ať je poznat, jestli jsou další.
  const od = Math.min(ROHLIK_HLEDANI_MAX, Math.max(0, Math.floor(Number(req.query.od) || 0)));
  try {
    const vse = await rohlikHledej(q, { od, pocet: ROHLIK_STRANKA + 1 });
    res.json({ ok: true, vyrobky: vse.slice(0, ROHLIK_STRANKA), dalsi: vse.length > ROHLIK_STRANKA && od + ROHLIK_STRANKA < ROHLIK_HLEDANI_MAX, od });
  }
  catch (err) { rohlikOdpovezChybou(res, err); }
});

app.get('/api/rohlik/vyber', (req, res) => {
  if (!requireAuth(req, res)) return;
  res.json({ ok: true, vyber: state.rohlikVyber });
});

app.post('/api/rohlik/kosik', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const vstup = req.body && Array.isArray(req.body.polozky) ? req.body.polozky.slice(0, 50) : [];
  const polozky = vstup.filter(p => p && (typeof p.productId === 'number' || (typeof p.productId === 'string' && p.productId.length <= 40)))
    .map(p => ({ ...p, mnozstvi: Number.isInteger(p.mnozstvi) && p.mnozstvi >= 1 && p.mnozstvi <= 20 ? p.mnozstvi : 1 }));
  if (!polozky.length) return res.status(400).json({ error: 'Nic k přidání.' });
  let vysledek;
  try {
    vysledek = await rohlikDoKosiku(polozky);
  } catch (err) { return rohlikOdpovezChybou(res, err); }
  // Vyprodané zůstanou na seznamu (bez rozpracovaného výběru, s poznámkou), ať se vybere jiný
  const nedostupne = (vysledek && vysledek.nedostupne) || [];
  const vyprodane = new Set(nedostupne.map(p => String(p.productId)));
  // Co je v košíku, ze seznamu zmizí — seznam je pak „co ještě zbývá"
  const ted = Date.now();
  const odeslane = new Set();
  for (const p of polozky) {
    const n = state.nakup.find(x => x.id === p.nakupId);
    if (!n) continue;
    if (vyprodane.has(String(p.productId))) {
      delete n.vyber;
      n.vyprodano = String(p.nazev || p.productId).slice(0, 120);
      continue;
    }
    odeslane.add(n.id);
    rohlikZapamatuj(n.nazev || n.text, p, ted);
  }
  state.nakup = state.nakup.filter(x => !odeslane.has(x.id));
  broadcast('nakup', { nakup: state.nakup });
  res.json({ ok: true, pridano: polozky.length - nedostupne.length,
    nedostupne: nedostupne.map(p => ({ nakupId: p.nakupId || null, nazev: p.nazev || String(p.productId) })), nakup: state.nakup });
});

// Adresa, kam se prohlížeč po přihlášení u Rohlíku vrátí
function rohlikNavrat(req) {
  const zaklad = process.env.RENDER_EXTERNAL_URL
    || `${(req.get && req.get('x-forwarded-proto')) || req.protocol || 'https'}://${req.get ? req.get('host') : 'localhost'}`;
  return zaklad.replace(/\/+$/, '') + '/api/rohlik/oauth/zpet';
}

app.post('/api/rohlik/prihlasit', async (req, res) => {
  if (!requireAuth(req, res)) return;
  try { res.json({ ok: true, url: await rohlikOauthStart(rohlikNavrat(req)) }); }
  catch (err) { rohlikOdpovezChybou(res, err); }
});

// Sem Rohlík vrátí prohlížeč s kódem. Chráněno jednorázovým `state` z přihlášení.
app.get('/api/rohlik/oauth/zpet', async (req, res) => {
  const q = req.query || {};
  if (q.error) return res.redirect('/?rohlik=chyba&duvod=' + encodeURIComponent(String(q.error_description || q.error).slice(0, 100)));
  try {
    await rohlikOauthZpet(String(q.state || ''), q.code);
    res.redirect('/?rohlik=ok');
  } catch (err) {
    rohlikDiag.chyba = rohlikTajne(err.message).slice(0, 200);
    res.redirect('/?rohlik=chyba&duvod=' + encodeURIComponent(err instanceof RohlikChyba ? err.message : 'Přihlášení se nepovedlo.'));
  }
});

// Vložená adresa z nefunkční stránky localhost (nebo jen kód) → dokončit přihlášení
function rohlikKodZAdresy(text) {
  const t = String(text || '').trim();
  let code = null, stav = null, error = null, popis = null;
  try {
    const u = new URL(t);
    code = u.searchParams.get('code');
    stav = u.searchParams.get('state');
    error = u.searchParams.get('error');
    popis = u.searchParams.get('error_description');
  } catch {
    const p = k => {
      const m = new RegExp('[?&]' + k + '=([^&#\\s]+)').exec(t);
      if (!m) return null;
      try { return decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch { return m[1]; }
    };
    code = p('code'); stav = p('state'); error = p('error'); popis = p('error_description');
  }
  return { code, stav, error, popis };
}

app.post('/api/rohlik/oauth/kod', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const { code, stav, error, popis } = rohlikKodZAdresy(req.body && req.body.adresa);
  // Adresa ze staršího pokusu (stav už neplatí) — ne odpověď na ten současný
  if (stav && !rohlikPrihlaseni.has(stav)) {
    return res.status(400).json({ error: 'Tahle adresa je ze staršího pokusu — zkus znovu od kroku 1.' });
  }
  if (error) {
    // Rohlík přihlášení odmítl — důvod je v adrese, bez něj se nedá nic opravit
    const duvod = rohlikTajne(popis || error).slice(0, 200);
    rohlikDiag.prihlaseni = { error, popis: duvod, kdy: Date.now() };
    if (/scope/i.test(duvod) && state.rohlikOauth) state.rohlikOauth.bezScope = true;
    // Neznámý klient: registrace u Rohlíku neplatí — příště načisto (metadata i registrace)
    if (/client_id|client/i.test(duvod) && state.rohlikOauth) {
      rohlikDiag.staraRegistrace = { clientId: state.rohlikOauth.clientId, meta: state.rohlikOauth.meta };
      delete state.rohlikOauth.clientId; delete state.rohlikOauth.redirect; delete state.rohlikOauth.meta;
    }
    rohlikDiag.prihlaseni.clientId = rohlikDiag.start && rohlikDiag.start.clientId;
    if (stav) rohlikPrihlaseni.delete(stav);
    return res.status(400).json({ error: 'Rohlík přihlášení odmítl: ' + duvod + ' — zkus znovu od kroku 1.' });
  }
  if (!code || !stav) return res.status(400).json({ error: 'V adrese chybí kód — zkopíruj celou adresu z adresního řádku.' });
  try {
    await rohlikOauthZpet(stav, code);
    res.json({ ok: true, rohlik: rohlikPayload() });
  } catch (err) { rohlikOdpovezChybou(res, err); }
});

app.post('/api/rohlik/odhlasit', (req, res) => {
  if (!requireAuth(req, res)) return;
  rohlikOdhlas();
  res.json({ ok: true, rohlik: rohlikPayload() });
});

app.post('/api/rohlik/vyber/restore', (req, res) => {
  if (!rohlikVyberObnov(req.body)) return res.status(400).json({ error: 'Chybí vyber.' });
  res.json({ ok: true });
});

// Pro doladění po nasazení: jaké nástroje Rohlík nabízí a poslední chyba. Bez hesel.
app.get('/api/rohlik/diagnostika', async (req, res) => {
  if (!requireAuth(req, res)) return;
  const o = state.rohlikOauth || {};
  const out = { enabled: rohlikEnabled, url: ROHLIK_URL, chyba: rohlikDiag.chyba, ukazka: rohlikDiag.ukazka,
    oauth: { prihlaseno: rohlikPrihlasen(), klient: o.clientId || null, redirect: o.redirect || null, obnovovaciToken: !!o.refresh,
      vyprsi: o.exp ? new Date(o.exp).toISOString() : null, meta: o.meta || null, staraRegistrace: rohlikDiag.staraRegistrace || null },
    prihlaseni: rohlikDiag.prihlaseni, registrace: rohlikDiag.registrace || null, start: rohlikDiag.start || null,
    web: { zapnuto: rohlikWebZapnuto, prihlasen: rohlikWebPrihlasen, posledni: rohlikDiag.web || null, stopa: rohlikDiag.webStopa || [], ukazkaFotek: rohlikDiag.ukazkaFotek || null } };
  if (rohlikPrihlasen()) {
    try {
      out.nastroje = (await rohlikNastroje(true)).map(t => ({ name: t.name, description: String(t.description || '').slice(0, 200), inputSchema: t.inputSchema }));
    } catch (err) { out.chyba = rohlikTajne(err.message); }
  }
  res.json(JSON.parse(rohlikTajne(JSON.stringify(out))));
});
