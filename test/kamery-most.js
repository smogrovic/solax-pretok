// Most kamer na NASu: Surveillance Station → appka, jen když se někdo dívá.
//
// Co se hlídá:
//  * Konfigurace s heslem k NASu musí být jen pro vlastníka (chmod 600).
//  * Heslo jde do NASu POSTem, ne v adrese, a appce se nikdy neposílá.
//  * Snímky jdou jen pro kamery, o které appka stojí, a jen ty, které NAS zná.
//  * Vypršelá relace Surveillance Station se pozná a přihlásí se znovu.
//  * Stejná chyba se do výpisu nepíše každou sekundu.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { suite } = require('./zdroj');
const { check, nadpis, konec } = suite('kamery — most');

const M = require('../public/nas/kamery-most.js');

const slozka = fs.mkdtempSync(path.join(os.tmpdir(), 'kamery-'));
function konfig(data, mode = 0o600) {
  const c = path.join(slozka, `k${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(c, typeof data === 'string' ? data : JSON.stringify(data));
  fs.chmodSync(c, mode);
  return c;
}
// "ffmpeg": "" = bez zmenšování, ať sada nezávisí na tom, jestli stroj ffmpeg má
const ZAKLAD = { klic: 'K-MOSTU', uzivatel: 'most', heslo: 'TAJNE-HESLO', ffmpeg: '' };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);

// Falešný NAS (DSM Web API) a falešná appka
const JPEG_KAMERA = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7]);
function podstrc({ chci = [['1']], snimek = () => ({ jpeg: JPEG }), login = () => ({ success: true, data: { sid: 'SID-1' } }), znacka = false, kameraHeslo = 'KAM-HESLO', kameraNejde = false } = {}) {
  const videno = { nas: [], appka: [], loginy: 0, kamera: [] };
  const crypto = require('crypto');
  const md5 = t => crypto.createHash('md5').update(t).digest('hex');
  let kolo = 0;
  const odpoved = (stav, telo, typ = 'application/json') => ({
    ok: stav >= 200 && stav < 300, status: stav,
    headers: { get: h => (h.toLowerCase() === 'content-type' ? typ : null) },
    json: async () => (typeof telo === 'string' ? JSON.parse(telo) : telo),
    arrayBuffer: async () => telo
  });
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host === '10.0.0.21') {
      const auth = (opts.headers || {}).Authorization || '';
      videno.kamera.push({ cesta: u.pathname, auth });
      if (kameraNejde) throw new Error('connect ECONNREFUSED');
      const vyzva = { ok: false, status: 401, headers: { get: h => (h.toLowerCase() === 'www-authenticate'
        ? 'Digest qop="auth", realm="IP Camera(K1)", nonce="N0NCE", stale="FALSE"' : null) }, arrayBuffer: async () => Buffer.alloc(0) };
      if (!auth.startsWith('Digest ')) return vyzva;
      const p = Object.fromEntries([...auth.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)].map(m => [m[1], m[2] ?? m[3]]));
      const ha1 = md5(`${p.username}:IP Camera(K1):${kameraHeslo}`), ha2 = md5(`GET:${p.uri}`);
      const ok = p.response === md5(`${ha1}:N0NCE:${p.nc}:${p.cnonce}:auth:${ha2}`) && p.uri === u.pathname;
      return ok ? odpoved(200, JPEG_KAMERA, 'image/jpeg') : vyzva;
    }
    if (u.host === '127.0.0.1:5000') {
      const p = Object.fromEntries(new URLSearchParams(opts.body || u.search));
      videno.nas.push({ url, metoda: opts.method || 'GET', p });
      if (p.api === 'SYNO.API.Info') {
        return odpoved(200, { success: true, data: {
          'SYNO.API.Auth': { path: 'entry.cgi', maxVersion: 7 },
          'SYNO.SurveillanceStation.Camera': { path: 'entry.cgi', maxVersion: 9 } } });
      }
      if (p.method === 'login') { videno.loginy++; return odpoved(200, login()); }
      if (p.method === 'List') {
        return odpoved(200, { success: true, data: { cameras: [
          { id: 1, newName: 'Brána', enabled: true, host: '10.0.0.21', port: 80 }, { id: 2, name: 'Zahrada' }, { id: 4, newName: 'Garáž', enabled: false }] } });
      }
      if (p.method === 'GetSnapshot') {
        const s = snimek(p);
        return s.jpeg ? odpoved(200, s.jpeg, 'image/jpeg') : odpoved(200, s.json);
      }
      return odpoved(404, {});
    }
    videno.appka.push({ cesta: u.pathname + u.search, metoda: opts.method || 'GET', hlavicky: opts.headers || {}, body: opts.body });
    if (u.pathname === '/api/kamery/most/cekej') return odpoved(200, { chci: chci[Math.min(kolo++, chci.length - 1)], seznam: znacka });
    return odpoved(200, { ok: true, chci: [] });
  };
  return videno;
}

nadpis('1) Konfigurace');
{
  check('chybějící soubor', /Chybí/.test(M.nactiNastaveni(path.join(slozka, 'neni.json')).chyba), true);
  check('čitelná pro ostatní → odmítnuto', /chmod 600/.test(M.nactiNastaveni(konfig(ZAKLAD, 0o644)).chyba), true);
  check('chybí klíč', /"klic"/.test(M.nactiNastaveni(konfig({ ...ZAKLAD, klic: '' })).chyba), true);
  check('chybí heslo', /"heslo"/.test(M.nactiNastaveni(konfig({ ...ZAKLAD, heslo: '' })).chyba), true);
  check('špatná kvalita', /kvalita/.test(M.nactiNastaveni(konfig({ ...ZAKLAD, kvalita: 'ultra' })).chyba), true);
  const n = M.nactiNastaveni(konfig({ ...ZAKLAD, appka: 'https://x.example/', kvalita: 'nizka', interval: 99 })).nastaveni;
  check('výchozí NAS', n.nas, 'http://127.0.0.1:5000');
  check('appka bez lomítka na konci', n.appka, 'https://x.example');
  check('nízká kvalita = profil 2', n.profil, 2);
  check('nesmyslný interval → 1 s', n.interval, 1);
  check('výchozí kvalita střední', M.nactiNastaveni(konfig(ZAKLAD)).nastaveni.profil, 1);
}

const NAST = M.nactiNastaveni(konfig({ ...ZAKLAD, appka: 'https://appka.example' })).nastaveni;

nadpis('2) Kolo: přihlášení, seznam, snímky');
(async () => {
  {
    const v = podstrc({ chci: [['1', '9']] });
    const stav = { sid: null, kamery: null, seznamKdy: 0, posledniChyba: '' };
    const vypis = [];
    const chci = await M.kolo(NAST, stav, t => vypis.push(t));
    const login = v.nas.find(x => x.p.method === 'login');
    check('přihlášení POSTem', login.metoda, 'POST');
    check('  heslo není v adrese', v.nas.some(x => x.url.includes('TAJNE-HESLO')), false);
    check('  relace Surveillance Station', login.p.session, 'SurveillanceStation');
    check('appka nikdy nedostane heslo', JSON.stringify(v.appka).includes('TAJNE-HESLO'), false);
    check('klíč mostu v hlavičce', v.appka.every(x => x.hlavicky['X-Kamery-Klic'] === 'K-MOSTU'), true);
    const seznam = JSON.parse(v.appka.find(x => x.cesta === '/api/kamery/most/seznam').body);
    check('seznam kamer appce', seznam.kamery.map(k => `${k.id}:${k.nazev}:${k.stav}`).join('|'), '1:Brána:ok|2:Zahrada:ok|4:Garáž:mimo');
    check('neznámou kameru (9) most ignoruje', chci.join(','), '1');
    const snimky = v.appka.filter(x => x.cesta.startsWith('/api/kamery/most/snimek'));
    check('poslán jeden snímek, kamera 1', snimky.map(x => x.cesta).join(','), '/api/kamery/most/snimek?id=1');
    check('  jako image/jpeg', snimky[0].hlavicky['Content-Type'], 'image/jpeg');
    check('  bajty z NASu', Buffer.compare(snimky[0].body, JPEG), 0);
    const g = v.nas.find(x => x.p.method === 'GetSnapshot');
    check('snímek se střední kvalitou a relací', `${g.p.profileType} ${g.p._sid} ${g.p.cameraId}`, '1 SID-1 1');
    check('výpis kamer', vypis.join('|'), 'kamery: Brána, Zahrada, Garáž');
    // Druhé kolo: bez znovupřihlášení a bez nového seznamu
    v.nas.length = 0;
    await M.kolo(NAST, stav, t => vypis.push(t));
    check('druhé kolo bez přihlášení a seznamu', v.nas.map(x => x.p.method).join(','), 'GetSnapshot');
  }
  {
    const v = podstrc({ chci: [[]] });
    const stav = { sid: null, kamery: null, seznamKdy: 0, posledniChyba: '' };
    const chci = await M.kolo(NAST, stav, () => {});
    check('nikdo se nedívá → žádný snímek', chci.length + ' ' + v.nas.some(x => x.p.method === 'GetSnapshot'), '0 false');
    // Server po restartu seznam nezná → most ho pošle hned v dalším kole
    v.appka.length = 0;
    await M.kolo(NAST, stav, () => {});
    check('bez značky se seznam znovu neposílá', v.appka.some(x => x.cesta === '/api/kamery/most/seznam'), false);
  }
  {
    const v = podstrc({ chci: [[]], znacka: true });
    const stav = { sid: null, kamery: null, seznamKdy: 0, posledniChyba: '' };
    await M.kolo(NAST, stav, () => {});
    v.appka.length = 0;
    await M.kolo(NAST, stav, () => {});
    check('server řekne „pošli seznam" → most ho pošle hned', v.appka.filter(x => x.cesta === '/api/kamery/most/seznam').length, 1);
  }

  nadpis('3) Chyby');
  {
    podstrc({ login: () => ({ success: false, error: { code: 403 } }) });
    let chyba = '';
    try { await M.kolo(NAST, { sid: null }, () => {}); } catch (e) { chyba = e.message; }
    check('dvoufázové ověření vysvětlené', /dvoufázové/.test(chyba), true);
  }
  {
    podstrc({ snimek: () => ({ json: { success: false, error: { code: 119 } } }) });
    let chyba = null;
    try { await M.kolo(NAST, { sid: null, kamery: null, seznamKdy: 0, posledniChyba: '' }, () => {}); } catch (e) { chyba = e; }
    check('vypršelá relace se pozná', chyba instanceof M.ChybaRelace, true);
  }
  {
    podstrc({ chci: [['1'], ['1'], ['1']], snimek: () => ({ json: { success: false, error: { code: 400 } } }) });
    const stav = { sid: null, kamery: null, seznamKdy: 0, posledniChyba: '' };
    const vypis = [];
    for (let i = 0; i < 3; i++) await M.kolo(NAST, stav, t => vypis.push(t));
    check('stejná chyba se píše jen jednou', vypis.filter(t => /chybu 400/.test(t)).length, 1);
  }
  {
    podstrc({ snimek: () => ({ jpeg: Buffer.from('<html>') }) });
    let chyba = '';
    try { await M.snimek(NAST, { sid: 'S', api: { kamera: { cesta: 'entry.cgi' } } }, '1'); } catch (e) { chyba = e.message; }
    check('ne-JPEG z NASu odmítnut', /JPEG/.test(chyba), true);
  }

  nadpis('4) Zmenšení snímku (ffmpeg)');
  {
    const n = M.nactiNastaveni(konfig({ ...ZAKLAD, kvalita: 'nizka', ffmpeg: '/x/ffmpeg' })).nastaveni;
    check('nízká kvalita = 640 px', n.sirka, 640);
    check('cesta k ffmpeg z konfigurace', n.ffmpeg, '/x/ffmpeg');
    check('vysoká kvalita nezmenšuje', M.nactiNastaveni(konfig({ ...ZAKLAD, kvalita: 'vysoka' })).nastaveni.sirka, 0);
    // Falešný ffmpeg: vypíše malý JPEG, nebo spadne
    const dobry = path.join(slozka, 'ffmpeg-dobry'), spatny = path.join(slozka, 'ffmpeg-spatny');
    fs.writeFileSync(dobry, '#!/bin/sh\ncat >/dev/null\nprintf "\\377\\330MALY"\n', { mode: 0o755 });
    fs.writeFileSync(spatny, '#!/bin/sh\ncat >/dev/null\necho rozbite >&2\nexit 1\n', { mode: 0o755 });
    const VELKY = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(5000, 1)]);
    const mensi = await M.zmensi({ sirka: 640, ffmpeg: dobry }, VELKY);
    check('zmenšený snímek z ffmpeg', mensi.toString('latin1').slice(2), 'MALY');
    let chyba = '';
    try { await M.zmensi({ sirka: 640, ffmpeg: spatny }, VELKY); } catch (e) { chyba = e.message; }
    check('spadlý ffmpeg = chyba s důvodem', /skončil 1 rozbite/.test(chyba), true);
    check('bez ffmpeg se nezmenšuje', (await M.zmensi({ sirka: 640, ffmpeg: '' }, VELKY)).length, VELKY.length);

    // V kole: rozbitý ffmpeg → appka dostane aspoň plný snímek, chyba ve výpisu jednou
    const v = podstrc({ chci: [['1'], ['1']], snimek: () => ({ jpeg: VELKY }) });
    const nast = { ...NAST, sirka: 640, ffmpeg: spatny };
    const stav = { sid: null, kamery: null, seznamKdy: 0, posledniChyba: '' };
    const vypis = [];
    await M.kolo(nast, stav, t => vypis.push(t));
    await M.kolo(nast, stav, t => vypis.push(t));
    const poslane = v.appka.filter(x => x.cesta.startsWith('/api/kamery/most/snimek'));
    check('  appka dostala plný snímek', poslane.length + ' ' + poslane[0].body.length, '2 ' + VELKY.length);
    check('  chyba zmenšení ve výpisu jen jednou', vypis.filter(t => /posílám plnou velikost/.test(t)).length, 1);
    const v2 = podstrc({ chci: [['1']], snimek: () => ({ jpeg: VELKY }) });
    await M.kolo({ ...NAST, sirka: 640, ffmpeg: dobry }, { sid: null, kamery: null, seznamKdy: 0, posledniChyba: '' }, () => {});
    const malý = v2.appka.find(x => x.cesta.startsWith('/api/kamery/most/snimek'));
    check('  s funkčním ffmpeg jde appce zmenšený', malý.body.toString('latin1').slice(2), 'MALY');

    // Skutečný ffmpeg, pokud ho stroj má (na NASu je v /bin/ffmpeg)
    const opravdovy = ['/bin/ffmpeg', '/usr/bin/ffmpeg'].find(f => fs.existsSync(f));
    if (opravdovy) {
      const vstup = path.join(slozka, 'fullhd.jpg');
      require('child_process').execFileSync(opravdovy,
        ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080', '-frames:v', '1', vstup]);
      const ven = await M.zmensi({ sirka: 640, ffmpeg: opravdovy }, fs.readFileSync(vstup));
      const rozmer = require('child_process').execFileSync(opravdovy.replace(/ffmpeg$/, 'ffprobe'),
        ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', '-'], { input: ven }).toString().trim();
      check('  skutečný ffmpeg: Full HD → 640×360', rozmer, '640,360');
    }
  }

  nadpis('5) Domácí síť (most jako server za proxy DSM)');
  {
    const crypto = require('crypto');
    const http = require('http');
    const token = (klic, do_) => `${do_}.${crypto.createHmac('sha256', klic).update(`kamery-mistni:${do_}`).digest('hex')}`;
    const ted = Date.now();
    check('platný klíč projde', M.overToken('K', token('K', ted + 60000), ted), true);
    check('cizí klíč ne', M.overToken('K', token('JINY', ted + 60000), ted), false);
    check('prošlý ne', M.overToken('K', token('K', ted - 1), ted), false);
    check('na víc než hodinu dopředu ne', M.overToken('K', token('K', ted + 2 * 3600000), ted), false);
    check('nesmysl ne', M.overToken('K', '../etc', ted), false);

    // Skutečný HTTP server mostu; Surveillance Station je falešná (fetch), klient jde přes http.get
    let snimku = 0;
    podstrc({ snimek: () => { snimku++; return { jpeg: JPEG }; } });
    const nast = { ...NAST, klic: 'K', appka: 'https://appka.example', sirkaDoma: 0, ffmpeg: '' };
    const stav = { sid: null, api: null, kamery: [{ id: '1', nazev: 'Brána' }], mistni: { cache: new Map(), bezi: new Map(), pocet: 0, chyba: '' } };
    const server = http.createServer(M.mistniObsluha(nast, stav, () => {}));
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const get = cesta => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: cesta }, res => {
        const kusy = [];
        res.on('data', d => kusy.push(d));
        res.on('end', () => resolve({ kod: res.statusCode, h: res.headers, telo: Buffer.concat(kusy) }));
      }).on('error', reject);
    });
    const t = token('K', Date.now() + 60000);
    check('bez klíče 401', (await get('/snimek?id=1')).kod, 401);
    check('se špatným klíčem 401', (await get('/snimek?id=1&t=' + token('X', Date.now() + 60000))).kod, 401);
    const z = await get('/zdravi?t=' + t);
    check('zdraví s klíčem', z.kod + ' ' + JSON.parse(z.telo).kamery.join(','), '200 1');
    check('  CORS jen pro appku', z.h['access-control-allow-origin'], 'https://appka.example');
    const s = await get('/snimek?id=1&t=' + t);
    check('snímek: JPEG z NASu', s.kod + ' ' + s.h['content-type'] + ' ' + Buffer.compare(s.telo, JPEG), '200 image/jpeg 0');
    check('  bez cache', s.h['cache-control'], 'no-store');
    check('neznámá kamera 404', (await get('/snimek?id=9&t=' + t)).kod, 404);
    check('nesmyslné id 404', (await get('/snimek?id=..%2F1&t=' + t)).kod, 404);
    snimku = 0;
    await Promise.all([get('/snimek?id=1&t=' + t), get('/snimek?id=1&t=' + t)]);
    check('dvě zařízení naráz = jeden snímek z NASu', snimku, 0);   // ještě čerstvý z minula
    stav.mistni.cache.clear();
    await Promise.all([get('/snimek?id=1&t=' + t), get('/snimek?id=1&t=' + t), get('/snimek?id=1&t=' + t)]);
    check('  i když se stahuje: jedno stažení pro všechny', snimku, 1);
    server.close();
  }

  nadpis('6) --test (jen NAS)');
  {
    const v = podstrc();
    const vypis = [];
    const kod = await M.test(konfig(ZAKLAD), t => vypis.push(t));
    check('projde', kod, 0);
    check('appka se nekontaktuje', v.appka.length, 0);
    check('vypíše velikost snímků', vypis.filter(t => /snímek 0 kB/.test(t)).length, 3);
  }

  nadpis('7) --mereni (rychlost jako appka doma)');
  {
    const v = podstrc();
    const vypis = [];
    const kod = await M.mereni(konfig({ ...ZAKLAD, ffmpeg: '' }), t => vypis.push(t), { kol: 2 });
    check('projde', kod, 0);
    check('appka se nekontaktuje', v.appka.length, 0);
    check('řádek pro každou kameru (čas, velikost, nový obraz)', vypis.filter(t => /snímek \d+ ms .* nový obraz \d× z 2/.test(t)).length, 3);
    check('čas celého kola', vypis.some(t => /^kolo všech kamer: průměr \d+ ms/.test(t)), true);
    const v2 = [];
    await M.mereni(konfig({ ...ZAKLAD, ffmpeg: '/bin/ffmpeg' }), t => v2.push(t), { kol: 1, kvalitaDoma: 'vysoka' });
    check('  „vysoka" = bez zmenšení', v2.some(t => /plná velikost bez zmenšení/.test(t)), true);
    check('doma výchozí plná velikost (bez ffmpeg, šetří CPU NASu)', M.nactiNastaveni(konfig(ZAKLAD)).nastaveni.sirkaDoma, 0);
    check('  kvalitaDoma stredni = 1280 px', M.nactiNastaveni(konfig({ ...ZAKLAD, kvalitaDoma: 'stredni' })).nastaveni.sirkaDoma, 1280);
  }

  nadpis('8) Snímek přímo z kamery (Hikvision, Digest)');
  {
    const n = M.nactiNastaveni(konfig({ ...ZAKLAD, kamera: { uzivatel: 'divak', heslo: 'KAM-HESLO' }, kameraIp: { Zahrada: '10.0.0.22' } })).nastaveni;
    check('konfigurace: uživatel kamer a výchozí hlavní proud', n.kamera.uzivatel + ' ' + n.kamera.kanal, 'divak 101');
    check('bez hesla ke kamerám chyba', /"kamera"/.test(M.nactiNastaveni(konfig({ ...ZAKLAD, kamera: { uzivatel: 'divak' } })).chyba), true);
    const v = podstrc();
    const stav = { sid: null, api: null };
    await M.prihlas(n, stav);
    const kamery = await M.nactiKamery(n, stav);
    check('adresy: ze Surveillance Station, ručně z kameraIp', stav.adresy.get('1') + ' ' + stav.adresy.get('2'), '10.0.0.21 10.0.0.22');
    check('  do appky adresa nejde', JSON.stringify(kamery).includes('10.0.0'), false);
    const vypis = [];
    const j = await M.snimekKamery(n, stav, '1', t => vypis.push(t));
    check('snímek z kamery (ne ze Surveillance Station)', Buffer.compare(j, JPEG_KAMERA), 0);
    check('  ISAPI hlavní proud, Digest po výzvě', v.kamera.map(x => x.cesta + (x.auth ? ' D' : '')).join(','),
      '/ISAPI/Streaming/channels/101/picture,/ISAPI/Streaming/channels/101/picture D');
    check('  heslo v hlavičce není', v.kamera.some(x => x.auth.includes('KAM-HESLO')), false);
    await M.snimekKamery(n, stav, '1', t => vypis.push(t));
    check('další snímek už bez výzvy (nonce se pamatuje, nc roste)', v.kamera.length + ' ' + /nc=00000002/.test(v.kamera[2].auth), '3 true');
    check('  nic do výpisu', vypis.length, 0);
    const bezAdresy = await M.snimekKamery({ ...n, kameraIp: {} }, { ...stav, adresy: new Map() }, '4', () => {});
    check('kamera bez adresy → Surveillance Station', Buffer.compare(bezAdresy, JPEG), 0);
  }
  {
    const n = M.nactiNastaveni(konfig({ ...ZAKLAD, kamera: { uzivatel: 'divak', heslo: 'SPATNE' } })).nastaveni;
    podstrc();
    const stav = { sid: null, api: null };
    await M.prihlas(n, stav);
    await M.nactiKamery(n, stav);
    const vypis = [];
    const j = await M.snimekKamery(n, stav, '1', t => vypis.push(t));
    await M.snimekKamery(n, stav, '1', t => vypis.push(t));
    check('špatné heslo → snímek ze Surveillance Station', Buffer.compare(j, JPEG), 0);
    check('  do výpisu jednou, bez hesla', vypis.length + ' ' + /odmítla jméno nebo heslo/.test(vypis[0]) + ' ' + vypis.join('').includes('SPATNE'), '1 true false');
    check('  po odmítnutí se 10 min nezkouší (ochrana před zamčením účtu)', stav.kameraPauza.get('1') - Date.now() > 9 * 60000, true);
  }
  {
    const n = M.nactiNastaveni(konfig({ ...ZAKLAD, kamera: { uzivatel: 'divak', heslo: 'KAM-HESLO' } })).nastaveni;
    podstrc({ kameraNejde: true });
    const stav = { sid: null, api: null };
    await M.prihlas(n, stav);
    await M.nactiKamery(n, stav);
    const vypis = [];
    const j = await M.snimekKamery(n, stav, '1', t => vypis.push(t));
    check('kamera nedostupná → Surveillance Station', Buffer.compare(j, JPEG), 0);
    check('  30 s se pak nezkouší (každý snímek by čekal na časový limit)', stav.kameraPauza.get('1') - Date.now() > 25000, true);
    podstrc();
    stav.kameraPauza.clear();
    await M.snimekKamery(n, stav, '1', t => vypis.push(t));
    check('  a když zase jde, napíše to', /zase jde/.test(vypis[vypis.length - 1]), true);
  }
  {
    const n = M.nactiNastaveni(konfig({ ...ZAKLAD, kamera: { uzivatel: 'divak', heslo: 'KAM-HESLO' } })).nastaveni;
    podstrc();
    const vypis = [];
    await M.test(konfig({ ...ZAKLAD, kamera: { uzivatel: 'divak', heslo: 'KAM-HESLO' } }), t => vypis.push(t));
    const vypisZm = [];
    podstrc();
    await M.test(konfig({ ...ZAKLAD, ffmpeg: '/bin/true-neni', kamera: { uzivatel: 'divak', heslo: 'KAM-HESLO' } }), t => vypisZm.push(t));
    check('  i se zmenšováním (ffmpeg) zdroj ve výpisu zůstane', vypisZm.some(t => /Brána: .*přímo z kamery 10\.0\.0\.21/.test(t)), true);
    check('  kamera bez adresy: poradí kameraIp', vypis.some(t => /Zahrada: .*doplň "kameraIp"/.test(t)), true);
    check('--test řekne, odkud snímek je', vypis.some(t => /Brána: .*přímo z kamery/.test(t)) + ' ' + vypis.some(t => /Zahrada: .*ze Surveillance Station/.test(t)), 'true true');
    check('  heslo do kamer ve výpisu není', vypis.join('\n').includes('KAM-HESLO'), false);
    void n;
  }

  konec();
})();
