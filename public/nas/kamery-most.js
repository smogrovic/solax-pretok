#!/usr/bin/env node
// Most mezi appkou a kamerami — běží trvale na NASu.
//
// Kamery Hikvision nahrává Surveillance Station. Appka běží na Renderu a do domácí
// sítě nevidí. Most je jediný, kdo vidí na obojí. Spojení navazuje VŽDYCKY on
// sám směrem ven: do domácí sítě se nic neotevírá a heslo k NASu nikam neodchází.
// Snímky bere ze Surveillance Station, takže IP adresy ani hesla kamer nepotřebuje.
//
// Jedno kolo: zeptej se appky „dívá se někdo?" (dlouhý dotaz, čeká až 25 s) →
// když ano, vezmi ze Surveillance Station snímek každé kamery, o kterou appka stojí,
// a pošli ho → za sekundu znovu. Když se nikdo nedívá, most jen čeká a nic neposílá.
//
// Stažení:
//   mkdir -p /volume1/family/scripts/kamery
//   curl -o /volume1/family/scripts/kamery/kamery-most.js https://solax-pretok.onrender.com/nas/kamery-most.js
//
// Vedle leží kamery.config.json (jen pro roota: chmod 600):
//   {
//     "klic": "stejný jako KAMERY_KLIC na Renderu",
//     "uzivatel": "uživatel DSM jen pro most (bez dvoufázového ověření)",
//     "heslo": "jeho heslo",
//     "kvalita": "stredni"
//   }
// Nepovinné: "appka" (výchozí Render), "nas" (výchozí http://127.0.0.1:5000),
// "kvalita" vysoka (plné Full HD) | stredni (1280 px) | nizka (640 px) — zmenšuje
// ffmpeg na NASu (/bin/ffmpeg; jinou cestu dá "ffmpeg", "" = nezmenšovat),
// "interval" v sekundách (1–10, výchozí 1),
// "kvalitaDoma" (výchozí vysoka = plná velikost bez zmenšení) pro snímky po domácí síti,
// "mistniPort" (výchozí 3100) — za reverzní proxy DSM https://<doména>:8443.
// "kamera": {"uzivatel": "…", "heslo": "…"} — snímek přímo z kamer Hikvision (živý,
//   bez čekání na klíčový snímek záznamu). Uživatel na kamerách jen pro prohlížení.
//   IP adresy kamer se berou ze Surveillance Station; jinak "kameraIp": {"Vchod": "192.168.x.y"}.
//   Když kamera nejde, snímek se vezme ze Surveillance Station jako dřív.
//
// Vyzkoušení bez appky (přihlásí se, vypíše kamery a velikost jednoho snímku):
//   node /volume1/family/scripts/kamery/kamery-most.js --test
// Změřit rychlost (jako appka doma, 12 kol, čas snímku, zmenšení, CPU NASu):
//   node /volume1/family/scripts/kamery/kamery-most.js --mereni
// (za --mereni jde dát vysoka / stredni / nizka — vyzkouší jinou velikost doma)
// Trvalý běh (bez argumentů, už se nezastaví):
//   node /volume1/family/scripts/kamery/kamery-most.js

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const SLOZKA = '/volume1/family/scripts/kamery';
const KONFIG = path.join(__dirname, 'kamery.config.json');
const APPKA_VYCHOZI = 'https://solax-pretok.onrender.com';
const NAS_VYCHOZI = 'http://127.0.0.1:5000';
const INTERVAL_S = 1;
const INTERVAL_MAX_S = 10;
const APPKA_CEKANI_MS = 40000;     // dlouhý dotaz trvá až 25 s, Render po nečinnosti startuje
const NAS_CEKANI_MS = 10000;
const PAUZA_PO_CHYBE_S = 30;
const SEZNAM_KAZDYCH_MS = 10 * 60000;
const KVALITY = { vysoka: 0, stredni: 1, nizka: 2 };
// Surveillance Station profil u snímku ignoruje (vždy Full HD ~300 kB), takže
// snímek zmenšuje most sám přes ffmpeg na NASu. 0 = nezmenšovat.
const SIRKY = { vysoka: 0, stredni: 1280, nizka: 640 };
const FFMPEG_KDE = ['/bin/ffmpeg', '/usr/bin/ffmpeg', '/var/packages/ffmpeg/target/bin/ffmpeg'];
const FFMPEG_CEKANI_MS = 5000;
const MISTNI_PORT = 3100;          // za reverzní proxy DSM (https://<doména>:8443 → localhost:3100)
const MISTNI_CERSTVY_MS = 300;     // snímek mladší než tohle se pošle znovu (víc zařízení najednou; appka doma jede naplno)
// Chyby Surveillance Station, po kterých je potřeba se přihlásit znovu
const CHYBY_RELACE = [105, 106, 107, 119];
const KAMERA_CEKANI_MS = 4000;
const KAMERA_KANAL = 101;           // hlavní proud (plné rozlišení); 102 = vedlejší, menší

const pauza = ms => new Promise(r => setTimeout(r, ms));

function zapis(text) {
  const ted = new Date().toISOString().slice(0, 19).replace('T', ' ');
  console.log(`${ted}  ${text}`);
}

class ChybaRelace extends Error {}

// ---------- Nastavení ----------

function nactiNastaveni(cesta = KONFIG) {
  let st;
  try { st = fs.statSync(cesta); } catch {
    return { chyba: `Chybí ${cesta}. Vytvoř ho podle návodu v hlavičce kamery-most.js.` };
  }
  // Je v něm heslo k NASu — nikdo jiný než root ho číst nesmí
  if (st.mode & 0o077) return { chyba: `${cesta} smí číst jen vlastník. Spusť: chmod 600 ${cesta}` };
  let data;
  try { data = JSON.parse(fs.readFileSync(cesta, 'utf8')); } catch (e) {
    return { chyba: `${cesta} není platný JSON: ${e.message}` };
  }
  const text = v => (typeof v === 'string' ? v.trim() : '');
  const klic = text(data.klic), uzivatel = text(data.uzivatel), heslo = typeof data.heslo === 'string' ? data.heslo : '';
  if (!klic) return { chyba: 'V konfiguraci chybí "klic" (stejný jako KAMERY_KLIC na Renderu).' };
  if (!uzivatel || !heslo) return { chyba: 'V konfiguraci chybí "uzivatel" nebo "heslo" pro Surveillance Station.' };
  const kvalita = text(data.kvalita) || 'stredni';
  if (!(kvalita in KVALITY)) return { chyba: `Neznámá kvalita "${kvalita}" — jde vysoka, stredni, nizka.` };
  // Doma po domácí síti data nic nestojí → výchozí lepší kvalita (1280 px)
  // Doma bez zmenšování: Wi-Fi unese plné snímky (80–155 kB) a NAS ušetří ffmpeg
  // (měření 9. 12.: CPU 41 % místo 58 % při obnově po 1 s)
  const kvalitaDoma = text(data.kvalitaDoma) || 'vysoka';
  if (!(kvalitaDoma in KVALITY)) return { chyba: `Neznámá kvalitaDoma "${kvalitaDoma}" — jde vysoka, stredni, nizka.` };
  const port = Number(data.mistniPort);
  const mistniPort = Number.isInteger(port) && port > 1024 && port < 65536 ? port : MISTNI_PORT;
  const zadany = Number(data.interval);
  const interval = Number.isFinite(zadany) && zadany >= 1 && zadany <= INTERVAL_MAX_S ? Math.round(zadany) : INTERVAL_S;
  // ffmpeg: z konfigurace ("ffmpeg": cesta, nebo "" = nezmenšovat), jinak první nalezený
  const ffmpeg = typeof data.ffmpeg === 'string' ? data.ffmpeg.trim()
    : (FFMPEG_KDE.find(f => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } }) || '');
  // Přímo z kamer (nepovinné): společný uživatel jen pro prohlížení
  let kamera = null;
  if (data.kamera && typeof data.kamera === 'object') {
    const ku = text(data.kamera.uzivatel), kh = typeof data.kamera.heslo === 'string' ? data.kamera.heslo : '';
    if (!ku || !kh) return { chyba: 'V "kamera" chybí "uzivatel" nebo "heslo" (přihlášení do kamer).' };
    const kanal = Number(data.kamera.kanal);
    kamera = { uzivatel: ku, heslo: kh, kanal: Number.isInteger(kanal) && kanal > 0 ? kanal : KAMERA_KANAL };
  }
  const kameraIp = {};
  if (data.kameraIp && typeof data.kameraIp === 'object') {
    for (const [n, a] of Object.entries(data.kameraIp)) {
      if (typeof a === 'string' && /^[\w.-]+(:\d{1,5})?$/.test(a.trim())) kameraIp[n.trim().toLowerCase()] = a.trim();
    }
  }
  return { nastaveni: {
    kamera, kameraIp,
    appka: (text(data.appka) || APPKA_VYCHOZI).replace(/\/+$/, ''),
    nas: (text(data.nas) || NAS_VYCHOZI).replace(/\/+$/, ''),
    klic, uzivatel, heslo, profil: KVALITY[kvalita], interval,
    sirka: SIRKY[kvalita], ffmpeg, sirkaDoma: SIRKY[kvalitaDoma], mistniPort
  } };
}

// ---------- Domácí síť: snímky přímo z NASu ----------
// Most poslouchá jen na 127.0.0.1 — zvenku ani z domácí sítě na něj nikdo přímo
// nevidí. Přístup je jen přes reverzní proxy DSM (https://<doména>:8443, platný
// certifikát), a i tam jen s krátkodobým klíčem od appky (viz kameryMistniToken
// v server.js). Na routeru se nic neotevírá, takže to funguje jen doma.

function overToken(klic, token, now = Date.now()) {
  const m = /^(\d{13})\.([0-9a-f]{64})$/.exec(String(token || ''));
  if (!m) return false;
  const do_ = Number(m[1]);
  if (!(do_ > now) || do_ > now + 60 * 60000) return false;
  const ocekavany = crypto.createHmac('sha256', klic).update(`kamery-mistni:${do_}`).digest();
  const dany = Buffer.from(m[2], 'hex');
  return dany.length === ocekavany.length && crypto.timingSafeEqual(dany, ocekavany);
}

// Jeden snímek kamery pro domácí síť. Víc zařízení najednou (iPad + telefon) sdílí
// jeden čerstvý snímek a jedno stahování — NAS nemá dělat totéž dvakrát.
async function mistniSnimek(nastaveni, stav, id, pis, now = Date.now) {
  const c = stav.mistni.cache.get(id);
  if (c && now() - c.t < MISTNI_CERSTVY_MS) return c.jpeg;
  if (stav.mistni.bezi.has(id)) return stav.mistni.bezi.get(id);
  const prace = (async () => {
    if (!stav.sid) await prihlas(nastaveni, stav);
    let jpeg;
    try {
      jpeg = await snimekKamery(nastaveni, stav, id, pis);
    } catch (e) {
      if (!(e instanceof ChybaRelace)) throw e;
      stav.sid = null;
      await prihlas(nastaveni, stav);
      jpeg = await snimekKamery(nastaveni, stav, id, pis);
    }
    const mensi = await zmensiNeboPuvodni({ ...nastaveni, sirka: nastaveni.sirkaDoma }, stav, jpeg, pis);
    stav.mistni.cache.set(id, { jpeg: mensi, t: now() });
    stav.mistni.pocet++;
    return mensi;
  })();
  stav.mistni.bezi.set(id, prace);
  try { return await prace; } finally { stav.mistni.bezi.delete(id); }
}

function mistniObsluha(nastaveni, stav, pis) {
  return async (req, res) => {
    // Appka běží na Renderu, tohle je jiný původ → CORS jen pro appku
    res.setHeader('Access-Control-Allow-Origin', nastaveni.appka);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Cache-Control', 'no-store');
    const posli = (kod, data) => {
      res.writeHead(kod, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET');
      // Chrome: veřejná stránka (Render) smí na adresu v domácí síti jen s tímto souhlasem
      if (req.headers['access-control-request-private-network']) res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.writeHead(204);
      return res.end();
    }
    if (req.method !== 'GET') return posli(405, { error: 'Jen GET.' });
    const url = new URL(req.url, 'http://most');
    if (!overToken(nastaveni.klic, url.searchParams.get('t'))) return posli(401, { error: 'Neplatný nebo prošlý klíč.' });
    if (url.pathname === '/zdravi') {
      return posli(200, { ok: true, kamery: (stav.kamery || []).map(k => k.id), sirka: nastaveni.sirkaDoma });
    }
    if (url.pathname !== '/snimek') return posli(404, { error: 'Nic tu není.' });
    const id = String(url.searchParams.get('id') || '');
    if (!/^\d{1,6}$/.test(id) || (stav.kamery && !stav.kamery.some(k => k.id === id))) {
      return posli(404, { error: 'Neznámá kamera.' });
    }
    try {
      const jpeg = await mistniSnimek(nastaveni, stav, id, pis);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': jpeg.length });
      res.end(jpeg);
    } catch (e) {
      if (stav.mistni.chyba !== e.message) { pis(`domácí síť: ${e.message}`); stav.mistni.chyba = e.message; }
      posli(502, { error: 'Snímek se nepodařilo vzít.' });
    }
  };
}

function spustMistni(nastaveni, stav, pis) {
  stav.mistni = stav.mistni || { cache: new Map(), bezi: new Map(), pocet: 0, chyba: '' };
  const server = http.createServer(mistniObsluha(nastaveni, stav, pis));
  server.on('error', e => pis(`domácí síť: port ${nastaveni.mistniPort} nejde otevřít (${e.code || e.message}) — jen přes internet`));
  server.listen(nastaveni.mistniPort, '127.0.0.1', () => pis(`domácí síť: poslouchám na 127.0.0.1:${nastaveni.mistniPort}`));
  return server;
}

// ---------- Zmenšení snímku (ffmpeg na NASu) ----------

const jeJpeg = b => Buffer.isBuffer(b) && b.length >= 4 && b[0] === 0xff && b[1] === 0xd8;

function zmensi(nastaveni, jpeg) {
  if (!nastaveni.sirka || !nastaveni.ffmpeg) return Promise.resolve(jpeg);
  return new Promise((resolve, reject) => {
    const { spawn } = require('node:child_process');
    const p = spawn(nastaveni.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-f', 'jpeg_pipe', '-i', 'pipe:0',
      '-vf', `scale=${nastaveni.sirka}:-2`, '-q:v', '6', '-frames:v', '1', '-f', 'mjpeg', 'pipe:1'
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    const ven = [], chyby = [];
    const casovac = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('zmenšení: ffmpeg neodpověděl')); }, FFMPEG_CEKANI_MS);
    p.stdout.on('data', d => ven.push(d));
    p.stderr.on('data', d => chyby.push(d));
    p.on('error', e => { clearTimeout(casovac); reject(new Error(`zmenšení: ${e.message}`)); });
    p.on('close', kod => {
      clearTimeout(casovac);
      const vysledek = Buffer.concat(ven);
      if (kod === 0 && jeJpeg(vysledek)) return resolve(vysledek);
      reject(new Error(`zmenšení: ffmpeg skončil ${kod} ${Buffer.concat(chyby).toString().trim().slice(0, 120)}`));
    });
    p.stdin.on('error', () => {});
    p.stdin.end(jpeg);
  });
}

// Zmenšit, a když to nejde, poslat aspoň původní snímek (chyba se zapíše jednou)
async function zmensiNeboPuvodni(nastaveni, stav, jpeg, pis) {
  try {
    const mensi = await zmensi(nastaveni, jpeg);
    if (stav.chybaZmenseni) { pis('zmenšování snímků zase jde'); stav.chybaZmenseni = ''; }
    return mensi;
  } catch (e) {
    if (stav.chybaZmenseni !== e.message) { pis(`${e.message} — posílám plnou velikost`); stav.chybaZmenseni = e.message; }
    return jpeg;
  }
}

// ---------- Surveillance Station (Web API na NASu) ----------

async function ssJson(nastaveni, cesta, parametry, { post = false } = {}) {
  const telo = new URLSearchParams(parametry).toString();
  const url = `${nastaveni.nas}/webapi/${cesta}`;
  const res = await fetch(post ? url : `${url}?${telo}`, {
    method: post ? 'POST' : 'GET',
    headers: post ? { 'Content-Type': 'application/x-www-form-urlencoded' } : undefined,
    body: post ? telo : undefined,
    signal: AbortSignal.timeout(NAS_CEKANI_MS)
  });
  if (!res.ok) throw new Error(`NAS odpověděl HTTP ${res.status}`);
  const data = await res.json();
  if (!data || data.success !== true) {
    const kod = data && data.error && data.error.code;
    if (CHYBY_RELACE.includes(kod)) throw new ChybaRelace(`relace vypršela (kód ${kod})`);
    const e = new Error(`Surveillance Station vrátila chybu ${kod}`);
    e.kod = kod;
    throw e;
  }
  return data.data || {};
}

// Kde které API bydlí a jakou verzi umí — DSM to říká samo
async function zjistiApi(nastaveni) {
  const d = await ssJson(nastaveni, 'query.cgi', {
    api: 'SYNO.API.Info', method: 'query', version: '1', query: 'SYNO.API.Auth,SYNO.SurveillanceStation.Camera'
  });
  const auth = d['SYNO.API.Auth'], kamera = d['SYNO.SurveillanceStation.Camera'];
  if (!auth) throw new Error('NAS nezná přihlašovací API');
  if (!kamera) throw new Error('Surveillance Station neodpovídá — je nainstalovaná a spuštěná?');
  return {
    auth: { cesta: auth.path, verze: Math.min(6, auth.maxVersion || 6) },
    kamera: { cesta: kamera.path, verze: Math.min(9, kamera.maxVersion || 9) }
  };
}

function vysvetliPrihlaseni(kod) {
  if (kod === 400) return 'špatné jméno nebo heslo';
  if (kod === 401) return 'účet je vypnutý';
  if (kod === 402) return 'účet nemá oprávnění (přidej ho v Surveillance Station → Uživatel)';
  if (kod === 403 || kod === 404 || kod === 406) return 'účet má dvoufázové ověření — založ pro most uživatele bez něj';
  if (kod === 407) return 'NAS zablokoval IP po moc pokusech (DSM → Zabezpečení → Ochrana)';
  return `chyba ${kod}`;
}

async function prihlas(nastaveni, stav) {
  if (!stav.api) stav.api = await zjistiApi(nastaveni);
  try {
    // POST: heslo nemá být v adrese (ta se na NASu může logovat)
    const d = await ssJson(nastaveni, stav.api.auth.cesta, {
      api: 'SYNO.API.Auth', method: 'login', version: String(stav.api.auth.verze),
      account: nastaveni.uzivatel, passwd: nastaveni.heslo, session: 'SurveillanceStation', format: 'sid'
    }, { post: true });
    if (!d.sid) throw new Error('NAS nevrátil relaci');
    stav.sid = d.sid;
  } catch (e) {
    if (e.kod) throw new Error(`přihlášení do NASu: ${vysvetliPrihlaseni(e.kod)}`);
    throw e;
  }
}

function nazevKamery(c) {
  return String(c.newName || c.name || c.camName || `Kamera ${c.id}`).trim();
}

async function nactiKamery(nastaveni, stav) {
  const d = await ssJson(nastaveni, stav.api.kamera.cesta, {
    api: 'SYNO.SurveillanceStation.Camera', method: 'List', version: String(stav.api.kamera.verze),
    basic: 'true', _sid: stav.sid
  });
  const kamery = (Array.isArray(d.cameras) ? d.cameras : []).filter(c => c && Number.isInteger(Number(c.id)));
  // Adresa kamery pro snímek přímo z ní — jen tady na NASu, do appky se neposílá
  stav.adresy = new Map();
  for (const c of kamery) {
    const nazev = nazevKamery(c);
    const zKonfigurace = (nastaveni.kameraIp || {})[nazev.toLowerCase()];
    const host = String(c.host || c.ip || c.ipAddress || '').trim();
    const port = Number(c.port);
    const adresa = zKonfigurace || (host && /^[\w.-]+$/.test(host) ? host + (port && port !== 80 ? ':' + port : '') : '');
    if (adresa) stav.adresy.set(String(c.id), adresa);
  }
  return kamery.map(c => ({ id: String(c.id), nazev: nazevKamery(c), stav: c.enabled === false ? 'mimo' : 'ok' }));
}

// ---------- Snímek přímo z kamery (Hikvision ISAPI, HTTP Digest) ----------
const md5 = t => crypto.createHash('md5').update(t).digest('hex');
function digestParametry(hlavicka) {
  const p = {};
  for (const m of String(hlavicka).matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) p[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3];
  return p;
}
function digestHlavicka(d, uzivatel, heslo, metoda, uri) {
  d.nc = (d.nc || 0) + 1;
  const nc = d.nc.toString(16).padStart(8, '0');
  const cnonce = crypto.randomBytes(8).toString('hex');
  const ha1 = md5(`${uzivatel}:${d.realm}:${heslo}`), ha2 = md5(`${metoda}:${uri}`);
  const qop = /(^|,)\s*auth\s*(,|$)/.test(d.qop || '') ? 'auth' : '';
  const odpoved = qop ? md5(`${ha1}:${d.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${d.nonce}:${ha2}`);
  let h = `Digest username="${uzivatel}", realm="${d.realm}", nonce="${d.nonce}", uri="${uri}", response="${odpoved}"`;
  if (qop) h += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  if (d.opaque) h += `, opaque="${d.opaque}"`;
  if (d.algorithm) h += `, algorithm=${d.algorithm}`;
  return h;
}
async function snimekZKamery(nastaveni, stav, id) {
  const k = nastaveni.kamera, adresa = stav.adresy && stav.adresy.get(id);
  if (!k || !adresa) throw new Error('kamera bez adresy');
  const uri = `/ISAPI/Streaming/channels/${k.kanal}/picture`;
  stav.digest = stav.digest || new Map();
  const zkus = async () => {
    const d = stav.digest.get(id);
    const headers = d ? { Authorization: d.basic ? d.basic : digestHlavicka(d, k.uzivatel, k.heslo, 'GET', uri) } : {};
    return fetch(`http://${adresa}${uri}`, { headers, signal: AbortSignal.timeout(KAMERA_CEKANI_MS) });
  };
  let res = await zkus();
  if (res.status === 401) {
    // Nový (nebo prošlý) nonce → přihlásit znovu
    const hl = res.headers.get('www-authenticate') || '';
    await res.arrayBuffer().catch(() => {});
    if (/^\s*digest/i.test(hl)) stav.digest.set(id, { ...digestParametry(hl), nc: 0 });
    else if (/^\s*basic/i.test(hl)) stav.digest.set(id, { basic: 'Basic ' + Buffer.from(`${k.uzivatel}:${k.heslo}`).toString('base64') });
    else throw new Error('kamera chce neznámé přihlášení');
    res = await zkus();
    if (res.status === 401) { stav.digest.delete(id); throw new Error('kamera odmítla jméno nebo heslo'); }
  }
  if (!res.ok) throw new Error(`kamera odpověděla HTTP ${res.status}`);
  const jpeg = Buffer.from(await res.arrayBuffer());
  if (!jeJpeg(jpeg)) throw new Error('kamera neposlala JPEG');
  return jpeg;
}
// Snímek: přímo z kamery, když jde; jinak (a bez přihlášení do kamer) ze Surveillance Station.
// Chyba kamery se do výpisu píše jen při změně.
// Po chybě se kamera chvíli nezkouší: špatné heslo 10 min (Hikvision po pár
// neúspěšných přihlášeních účet zamkne), nedostupná kamera 30 s (ať každý snímek
// nečeká na časový limit).
const KAMERA_PAUZA_HESLO_MS = 10 * 60000, KAMERA_PAUZA_MS = 30000;
async function snimekKamery(nastaveni, stav, id, pis = zapis, ted = Date.now) {
  stav.kameraPauza = stav.kameraPauza || new Map();
  if (nastaveni.kamera && stav.adresy && stav.adresy.has(id) && !(stav.kameraPauza.get(id) > ted())) {
    stav.chybaKamery = stav.chybaKamery || new Map();
    try {
      const jpeg = await snimekZKamery(nastaveni, stav, id);
      if (stav.chybaKamery.get(id)) { pis(`kamera ${id}: snímek přímo z kamery zase jde`); stav.chybaKamery.delete(id); }
      return jpeg;
    } catch (e) {
      stav.kameraPauza.set(id, ted() + (/heslo/.test(e.message) ? KAMERA_PAUZA_HESLO_MS : KAMERA_PAUZA_MS));
      if (stav.chybaKamery.get(id) !== e.message) {
        pis(`kamera ${id}: přímo nejde (${e.message}) — beru ze Surveillance Station`);
        stav.chybaKamery.set(id, e.message);
      }
    }
  }
  return snimek(nastaveni, stav, id);
}

async function snimek(nastaveni, stav, id, { verze = 1, profil = nastaveni.profil } = {}) {
  const parametry = new URLSearchParams({
    api: 'SYNO.SurveillanceStation.Camera', method: 'GetSnapshot', version: String(verze),
    id, cameraId: id, profileType: String(profil), _sid: stav.sid
  });
  const res = await fetch(`${nastaveni.nas}/webapi/${stav.api.kamera.cesta}?${parametry}`, {
    signal: AbortSignal.timeout(NAS_CEKANI_MS)
  });
  if (!res.ok) throw new Error(`snímek: NAS odpověděl HTTP ${res.status}`);
  const typ = res.headers.get('content-type') || '';
  if (typ.includes('json')) {
    const data = await res.json().catch(() => ({}));
    const kod = data && data.error && data.error.code;
    if (CHYBY_RELACE.includes(kod)) throw new ChybaRelace(`relace vypršela (kód ${kod})`);
    throw new Error(`snímek: Surveillance Station vrátila chybu ${kod}`);
  }
  const jpeg = Buffer.from(await res.arrayBuffer());
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('snímek: NAS neposlal JPEG');
  return jpeg;
}

// ---------- Appka ----------

async function appka(nastaveni, cesta, { metoda = 'GET', json, jpeg } = {}) {
  const headers = { 'X-Kamery-Klic': nastaveni.klic };
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (jpeg) { headers['Content-Type'] = 'image/jpeg'; body = jpeg; }
  const res = await fetch(`${nastaveni.appka}${cesta}`, {
    method: metoda, headers, body, signal: AbortSignal.timeout(APPKA_CEKANI_MS)
  });
  if (res.status === 401) throw new Error('appka nebere klíč — "klic" musí být stejný jako KAMERY_KLIC na Renderu');
  if (!res.ok) throw new Error(`appka odpověděla HTTP ${res.status}`);
  const data = await res.json().catch(() => ({}));
  return { chci: Array.isArray(data.chci) ? data.chci.map(String) : [], seznam: data.seznam === true };
}

const posliSeznam = (nastaveni, kamery) => appka(nastaveni, '/api/kamery/most/seznam', { metoda: 'POST', json: { kamery } });
const cekej = nastaveni => appka(nastaveni, '/api/kamery/most/cekej');
const posliSnimek = (nastaveni, id, jpeg) =>
  appka(nastaveni, `/api/kamery/most/snimek?id=${encodeURIComponent(id)}`, { metoda: 'POST', jpeg });

// ---------- Kolo ----------

// Jedno kolo: zajisti přihlášení a seznam, počkej na zájem, pošli snímky.
// Vrací seznam kamer, o které appka stojí (prázdný = nikdo se nedívá).
async function kolo(nastaveni, stav, pis = zapis, ted = Date.now) {
  if (!stav.sid) await prihlas(nastaveni, stav);
  if (!stav.kamery || ted() - stav.seznamKdy > SEZNAM_KAZDYCH_MS) {
    stav.kamery = await nactiKamery(nastaveni, stav);
    await posliSeznam(nastaveni, stav.kamery);
    stav.seznamKdy = ted();
    pis(`kamery: ${stav.kamery.map(k => k.nazev).join(', ') || 'žádná'}`);
  }
  const odpoved = await cekej(nastaveni);
  // Server po restartu seznam nezná → poslat ho v příštím kole hned, ne až za deset minut
  if (odpoved.seznam) stav.seznamKdy = 0;
  const chci = odpoved.chci.filter(id => stav.kamery.some(k => k.id === id));
  if (!chci.length) return chci;
  const vysledky = await Promise.allSettled(chci.map(async id => {
    const jpeg = await zmensiNeboPuvodni(nastaveni, stav, await snimekKamery(nastaveni, stav, id, pis), pis);
    await posliSnimek(nastaveni, id, jpeg);
  }));
  const chyby = vysledky.filter(v => v.status === 'rejected').map(v => v.reason);
  if (chyby.some(e => e instanceof ChybaRelace)) throw chyby.find(e => e instanceof ChybaRelace);
  // Stejná chyba každou sekundu by zahltila výpis — píše se jen změna
  const zprava = chyby.length ? chyby.map(e => e.message).join('; ') : '';
  if (zprava !== stav.posledniChyba) {
    if (zprava) pis(zprava);
    else if (stav.posledniChyba) pis('snímky zase jdou');
    stav.posledniChyba = zprava;
  }
  return chci;
}

async function hlavni(cesta = KONFIG, pis = zapis) {
  const konfig = nactiNastaveni(cesta);
  if (konfig.chyba) { pis(konfig.chyba); return 1; }
  const nastaveni = konfig.nastaveni;
  pis(`most spuštěn — NAS ${nastaveni.nas}, appka ${nastaveni.appka}, snímek po ${nastaveni.interval} s`);
  const stav = { sid: null, api: null, kamery: null, seznamKdy: 0, posledniChyba: '' };
  spustMistni(nastaveni, stav, pis);
  let bezelo = false;
  let relaceZnovu = 0;
  // Nekonečno: most se nemá kdy zastavit. Spadlé kolo jen počká déle.
  for (;;) {
    const zacatek = Date.now();
    let chci = [];
    try {
      chci = await kolo(nastaveni, stav, pis);
      if (!bezelo) pis('spojení s NASem i appkou funguje');
      bezelo = true;
      relaceZnovu = 0;
    } catch (e) {
      // Vypršelá relace se obnoví hned; opakuje-li se (chybí oprávnění), počká se jako u chyby
      if (e instanceof ChybaRelace && ++relaceZnovu <= 2) {
        stav.sid = null;
        pis(`${e.message} — přihlašuji znovu`);
        await pauza(2000);
        continue;
      }
      relaceZnovu = 0;
      stav.sid = null;
      stav.kamery = null;
      pis(`kolo spadlo: ${e.message}`);
      bezelo = false;
      await pauza(PAUZA_PO_CHYBE_S * 1000);
      continue;
    }
    // Když se někdo dívá, další snímek za `interval`; jinak hned zpátky do čekání
    if (chci.length) await pauza(Math.max(0, nastaveni.interval * 1000 - (Date.now() - zacatek)));
  }
}

// --test: jen NAS, appka se nekontaktuje
async function test(cesta = KONFIG, pis = zapis) {
  const konfig = nactiNastaveni(cesta);
  if (konfig.chyba) { pis(konfig.chyba); return 1; }
  const nastaveni = konfig.nastaveni;
  const stav = { sid: null, api: null };
  try {
    await prihlas(nastaveni, stav);
    pis('přihlášení do Surveillance Station: OK');
    const kamery = await nactiKamery(nastaveni, stav);
    if (!kamery.length) { pis('Surveillance Station nehlásí žádnou kameru (má uživatel oprávnění je vidět?)'); return 1; }
    pis(nastaveni.sirka && nastaveni.ffmpeg
      ? `zmenšení na ${nastaveni.sirka} px přes ${nastaveni.ffmpeg}` : 'bez zmenšení (plná velikost)');
    for (const k of kamery) {
      try {
        const t0 = Date.now();
        const jpeg = await snimekKamery(nastaveni, stav, k.id, pis);
        const ms = Date.now() - t0;
        const odkud = !nastaveni.kamera ? `ze Surveillance Station (${ms} ms)`
          : !stav.adresy.has(k.id) ? `ze Surveillance Station (${ms} ms) — adresu kamery NAS neprozradil, doplň "kameraIp"`
          : stav.chybaKamery && stav.chybaKamery.get(k.id) ? `ze Surveillance Station (${ms} ms) — přímo: ${stav.chybaKamery.get(k.id)}`
          : `přímo z kamery ${stav.adresy.get(k.id)} (${ms} ms)`;
        const kb = b => Math.round(b.length / 1024);
        let mensi = '';
        if (nastaveni.sirka && nastaveni.ffmpeg) {
          const zacatek = Date.now();
          try {
            const m = await zmensi(nastaveni, jpeg);
            mensi = ` → ${kb(m)} kB (zmenšení ${Date.now() - zacatek} ms)`;
          } catch (e) {
            mensi = ` → ${e.message}`;
          }
        }
        pis(`  ${k.id}  ${k.nazev}: snímek ${kb(jpeg)} kB${mensi} — ${odkud}`);
      } catch (e) {
        pis(`  ${k.id}  ${k.nazev}: ${e.message}`);
      }
    }
    return 0;
  } catch (e) {
    pis(`nepovedlo se: ${e.message}`);
    return 1;
  }
}

// Vytížení procesoru NASu z /proc/stat (podíl času mimo nečinnost)
function cpuStav() {
  try {
    const c = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
    const necinny = c[3] + (c[4] || 0);
    return { celkem: c.reduce((a, b) => a + b, 0), necinny };
  } catch { return null; }
}

// --mereni: jako appka doma — všechny kamery najednou, kolo po kole, a co to stojí.
// Vypíše čas snímku ze Surveillance Station, zmenšení, jestli je obraz nový a CPU.
async function mereni(cesta = KONFIG, pis = zapis, { kol = 12, kvalitaDoma = null } = {}) {
  const konfig = nactiNastaveni(cesta);
  if (konfig.chyba) { pis(konfig.chyba); return 1; }
  const nastaveni = konfig.nastaveni;
  // --mereni vysoka|stredni|nizka: vyzkoušet jinou velikost doma bez úpravy konfigurace
  if (kvalitaDoma && kvalitaDoma in KVALITY) nastaveni.sirkaDoma = SIRKY[kvalitaDoma];
  const stav = { sid: null, api: null };
  try {
    await prihlas(nastaveni, stav);
    const kamery = await nactiKamery(nastaveni, stav);
    if (!kamery.length) { pis('Surveillance Station nehlásí žádnou kameru.'); return 1; }
    const zmensovat = !!(nastaveni.sirkaDoma && nastaveni.ffmpeg);
    pis(nastaveni.kamera ? 'snímky přímo z kamer (při chybě ze Surveillance Station)' : 'snímky ze Surveillance Station');
    pis(`měřím ${kol} kol, ${kamery.length} kamery najednou; doma ${zmensovat ? `zmenšení na ${nastaveni.sirkaDoma} px` : 'plná velikost bez zmenšení'}`);
    const m = new Map(kamery.map(k => [k.id, { ss: [], zm: [], kb: [], novych: 0, posledni: null }]));
    const kola = [];
    const cpu0 = cpuStav();
    for (let i = 0; i < kol; i++) {
      const t0 = Date.now();
      await Promise.all(kamery.map(async k => {
        const x = m.get(k.id);
        const t = Date.now();
        try {
          const jpeg = await snimekKamery(nastaveni, stav, k.id, pis);
          x.ss.push(Date.now() - t);
          const otisk = crypto.createHash('md5').update(jpeg).digest('hex');
          if (otisk !== x.posledni) x.novych++;
          x.posledni = otisk;
          let ven = jpeg;
          if (zmensovat) {
            const t2 = Date.now();
            try { ven = await zmensi({ ...nastaveni, sirka: nastaveni.sirkaDoma }, jpeg); x.zm.push(Date.now() - t2); } catch { /* plná */ }
          }
          x.kb.push(ven.length / 1024);
        } catch (e) { x.ss.push(NaN); pis(`  ${k.nazev}: ${e.message}`); }
      }));
      kola.push(Date.now() - t0);
      await pauza(Math.max(0, 1000 - (Date.now() - t0)));
    }
    const cpu1 = cpuStav();
    const prumer = a => { const b = a.filter(Number.isFinite); return b.length ? Math.round(b.reduce((s, v) => s + v, 0) / b.length) : NaN; };
    const nejvic = a => Math.max(...a.filter(Number.isFinite));
    for (const k of kamery) {
      const x = m.get(k.id);
      pis(`  ${k.nazev}: snímek ${prumer(x.ss)} ms (nejvíc ${nejvic(x.ss)})`
        + (x.zm.length ? `, zmenšení ${prumer(x.zm)} ms` : '')
        + `, ${prumer(x.kb)} kB, nový obraz ${x.novych}× z ${kol}`);
    }
    pis(`kolo všech kamer: průměr ${prumer(kola)} ms, nejdelší ${nejvic(kola)} ms`);
    if (cpu0 && cpu1 && cpu1.celkem > cpu0.celkem) {
      const proc = Math.round(100 * (1 - (cpu1.necinny - cpu0.necinny) / (cpu1.celkem - cpu0.celkem)));
      pis(`CPU NASu během měření: ${proc} %`);
    }
    return 0;
  } catch (e) {
    pis(`nepovedlo se: ${e.message}`);
    return 1;
  }
}

if (require.main === module) {
  const beh = process.argv.includes('--test') ? test() : process.argv.includes('--mereni')
    ? mereni(KONFIG, zapis, { kvalitaDoma: process.argv[process.argv.indexOf('--mereni') + 1] || null }) : hlavni();
  beh.then(kod => { process.exitCode = kod; }).catch(e => {
    console.error(`Most spadl: ${e.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  SLOZKA, KONFIG, APPKA_VYCHOZI, NAS_VYCHOZI, INTERVAL_S, KVALITY, SIRKY, CHYBY_RELACE, ChybaRelace, zmensi,
  MISTNI_PORT, overToken, mistniSnimek, mistniObsluha, spustMistni, mereni, cpuStav,
  snimekZKamery, snimekKamery, digestParametry, digestHlavicka,
  nactiNastaveni, zjistiApi, prihlas, nactiKamery, snimek, appka, kolo, hlavni, test, vysvetliPrihlaseni
};
