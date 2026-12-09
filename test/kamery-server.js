// Kamery na straně appky: snímky od mostu na NASu, jen pro přihlášené rodiče.
//
// Co se hlídá:
//  * Bez zapnutého přihlášení, bez klíče mostu nebo s cizím účtem kamery nejdou.
//    Vnitřní klíč (X-Vnitrni) ani dětský účet obraz z domu nedostane.
//  * Most se musí prokázat klíčem — bez něj nepošle seznam ani snímek.
//  * Snímky tečou jen při zájmu: bez dívání se snímek zahodí, starý se nevydá.
//  * Dlouhý dotaz mostu se pustí hned, jakmile se někdo začne dívat.
const { between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('kamery (appka)');

const CODE = between('// ---------- Kamery (most na NASu, Surveillance Station) ----------',
                     '// ---------- Závlaha Rain Bird (most na NASu) ----------');

const RODICE = ['rodic1@example.com', 'rodic2@example.com', 'dite@example.com'];

function build({ klic = 'TAJNY-KLIC', prihlaseni = true, env = {} } = {}) {
  const routy = {}, logy = [];
  const puvodni = { ...process.env };
  process.env.KAMERY_KLIC = klic;
  delete process.env.KAMERY_EMAILY;
  Object.assign(process.env, env);
  const express = { raw: () => 'raw-parser' };
  const app = {
    get: (c, f) => { routy['GET ' + c] = f; },
    post: (c, ...h) => { routy['POST ' + c] = h.pop(); }
  };
  const safeEqual = (a, b) => a === b;
  const api = new Function('crypto', 'app', 'express', 'addLog', 'safeEqual', 'prihlaseniZapnute', 'AUTH_EMAILY_VYCHOZI',
    CODE + '\n; clearInterval(kameryUklidTimer); return { kameryChci, kameryUklid, KAMERY_EMAILY, KAMERY_ZAJEM_MS,'
         + ' KAMERY_SNIMEK_PLATI_MS, KAMERY_CEKANI_MS, kamerySnimky, kameryZajem,'
         + ' get cekajici() { return kameryCekajici; }, get seznam() { return kamerySeznam; }, get data() { return kameryData; } };'
  )(require('crypto'), app, express, t => logy.push(t), safeEqual, prihlaseni, RODICE);
  process.env = puvodni;

  const volej = (cesta, { query = {}, body, hlavicky = {}, prihlasen } = {}) => {
    let out = null, kod = 200, poslano = null, konec = false;
    const zahlavi = {}, posluchaci = {};
    const res = {
      headersSent: false,
      json: v => { out = v; res.headersSent = true; return res; },
      status: c => { kod = c; return res; },
      setHeader: (k, v) => { zahlavi[k] = v; },
      send: b => { poslano = b; res.headersSent = true; return res; },
      end: () => { konec = true; res.headersSent = true; return res; }
    };
    const req = {
      query, body, prihlasen,
      get: h => hlavicky[h],
      on: (udalost, f) => { posluchaci[udalost] = f; }
    };
    routy[cesta](req, res);
    return { get out() { return out; }, get kod() { return kod; }, get poslano() { return poslano; },
      get konec() { return konec; }, zahlavi, res, zavri: () => posluchaci.close && posluchaci.close() };
  };
  const most = (cesta, o = {}) => volej(cesta, { ...o, hlavicky: { 'X-Kamery-Klic': 'TAJNY-KLIC', ...(o.hlavicky || {}) } });
  return { api, routy, logy, volej, most };
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const SEZNAM = { kamery: [{ id: 1, nazev: 'Brána' }, { id: '2', nazev: 'Zahrada' }, { id: 3, nazev: '', stav: 'mimo' }] };

nadpis('1) Kdo se smí dívat');
{
  const h = build();
  check('výchozí seznam = první dva účty (rodiče)', h.api.KAMERY_EMAILY.join(','), 'rodic1@example.com,rodic2@example.com');
  check('bez přihlášení 403', h.volej('GET /api/kamery').kod, 403);
  check('dětský účet 403', h.volej('GET /api/kamery', { prihlasen: 'dite@example.com' }).kod, 403);
  const r = h.volej('GET /api/kamery', { prihlasen: 'Rodic1@Example.com' });
  check('rodič projde (velikost písmen nevadí)', r.kod, 200);
  check('  odpověď se necachuje', r.zahlavi['Cache-Control'], 'no-store');
  check('  most zatím mlčí', r.out.most, false);
}
{
  const h = build({ prihlaseni: false });
  check('vypnuté přihlášení → kamery nejdou vůbec', h.volej('GET /api/kamery', { prihlasen: 'rodic1@example.com' }).kod, 503);
}
{
  const h = build({ klic: '' });
  check('bez KAMERY_KLIC nejde divák', h.volej('GET /api/kamery', { prihlasen: 'rodic1@example.com' }).kod, 503);
  check('  ani most', h.most('POST /api/kamery/most/seznam', { body: SEZNAM }).kod, 503);
}
{
  const h = build({ env: { KAMERY_EMAILY: 'dite@example.com' } });
  check('KAMERY_EMAILY přepíše seznam', h.volej('GET /api/kamery', { prihlasen: 'dite@example.com' }).kod, 200);
  check('  a rodič pak nevidí', h.volej('GET /api/kamery', { prihlasen: 'rodic1@example.com' }).kod, 403);
}

nadpis('2) Most a jeho klíč');
{
  const h = build();
  check('seznam bez klíče 401', h.volej('POST /api/kamery/most/seznam', { body: SEZNAM }).kod, 401);
  check('seznam se špatným klíčem 401',
    h.volej('POST /api/kamery/most/seznam', { body: SEZNAM, hlavicky: { 'X-Kamery-Klic': 'jiny' } }).kod, 401);
  check('snímek bez klíče 401', h.volej('POST /api/kamery/most/snimek', { query: { id: '1' }, body: JPEG }).kod, 401);
  check('čekání bez klíče 401', h.volej('GET /api/kamery/most/cekej').kod, 401);
  const r = h.most('POST /api/kamery/most/seznam', { body: SEZNAM });
  check('seznam s klíčem projde', r.kod + ' ' + r.out.ok, '200 true');
  check('  id jako text, prázdný název doplněný', h.api.seznam.map(k => k.id + ':' + k.nazev).join('|'), '1:Brána|2:Zahrada|3:Kamera 3');
  check('  vypnutá kamera', h.api.seznam[2].stav, 'mimo');
  check('  do logu, že se most ozval', h.logy.some(t => /most na NASu se ozval \(3 kamer\)/.test(t)), true);
  check('nesmysl v seznamu 400', h.most('POST /api/kamery/most/seznam', { body: { kamery: 'x' } }).kod, 400);
  const z = h.volej('GET /api/kamery', { prihlasen: 'rodic2@example.com' });
  check('appka vidí kamery a živý most', z.out.most + ' ' + z.out.kamery.length, 'true 3');
}

nadpis('3) Snímky jen při dívání');
{
  const h = build();
  h.most('POST /api/kamery/most/seznam', { body: SEZNAM });
  const rodic = { prihlasen: 'rodic1@example.com' };
  check('snímek bez zájmu se zahodí', h.most('POST /api/kamery/most/snimek', { query: { id: '1' }, body: JPEG }).out.ok, true);
  check('  a neleží v paměti', h.api.kamerySnimky.size, 0);
  const prvni = h.volej('GET /api/kamery/snimek', { ...rodic, query: { id: '1' } });
  check('appka se ptá, snímek ještě není → 204', prvni.kod + ' ' + prvni.konec, '204 true');
  check('  zájem o kameru 1', h.api.kameryChci().join(','), '1');
  check('neznámá kamera 404', h.volej('GET /api/kamery/snimek', { ...rodic, query: { id: '9' } }).kod, 404);
  check('nesmyslné id 404', h.volej('GET /api/kamery/snimek', { ...rodic, query: { id: '../x' } }).kod, 404);
  check('dítě snímek nedostane', h.volej('GET /api/kamery/snimek', { prihlasen: 'dite@example.com', query: { id: '1' } }).kod, 403);
  const p = h.most('POST /api/kamery/most/snimek', { query: { id: '1' }, body: JPEG });
  check('most pošle snímek, víc ho appka zatím nechce', p.out.chci.join(','), '');
  check('  druhý snímek bez nového dotazu appky se zahodí',
    h.most('POST /api/kamery/most/snimek', { query: { id: '1' }, body: Buffer.from([0xff, 0xd8, 9, 9]) }).out.ok
    + ' ' + h.api.kamerySnimky.get('1').jpeg.length, 'true ' + JPEG.length);
  check('ne-JPEG se nevezme', h.most('POST /api/kamery/most/snimek', { query: { id: '1' }, body: Buffer.from('<html>') }).kod, 400);
  const d = h.volej('GET /api/kamery/snimek', { ...rodic, query: { id: '1' } });
  check('appka dostane JPEG', d.kod + ' ' + d.zahlavi['Content-Type'], '200 image/jpeg');
  check('  ten samý', Buffer.compare(d.poslano, JPEG), 0);
  check('  bez cache', d.zahlavi['Cache-Control'], 'no-store');
  check('  a tím si appka řekla o další', h.api.kameryChci(Date.now() + 1).join(','), '1');
  // Starý snímek a vyprchaný zájem
  const t = Date.now() + h.api.KAMERY_SNIMEK_PLATI_MS + 1;
  h.api.kameryUklid(t);
  check('úklid smaže starý snímek', h.api.kamerySnimky.size, 0);
  check('  i zájem', h.api.kameryChci(t).length, 0);
}

nadpis('4) Dlouhý dotaz mostu');
{
  // Po restartu serveru (nasazení) seznam chybí: most se to dozví, ale ne okamžitou
  // odpovědí — starší most by se jinak točil v rychlé smyčce.
  const h = build();
  const c = h.most('GET /api/kamery/most/cekej');
  check('po restartu bez seznamu: most normálně čeká', c.out, null);
  const z = h.volej('GET /api/kamery', { prihlasen: 'rodic1@example.com' });
  check('  appka ví, že seznam ještě nepřišel', z.out.seznamZnamy + ' ' + z.out.most, 'false true');
  h.api.cekajici[0].casovac._onTimeout();
  check('  odpověď mostu řekne „pošli seznam"', c.out && c.out.seznam, true);
  h.most('POST /api/kamery/most/seznam', { body: SEZNAM });
  check('  po seznamu už ne', h.most('POST /api/kamery/most/seznam', { body: SEZNAM }).out.ok, true);
  const c2 = h.most('GET /api/kamery/most/cekej');
  h.api.cekajici[0].casovac._onTimeout();
  check('  další odpovědi bez značky', c2.out.seznam, false);
  check('  appka seznam zná', h.volej('GET /api/kamery', { prihlasen: 'rodic1@example.com' }).out.seznamZnamy, true);
}
{
  const h = build();
  h.most('POST /api/kamery/most/seznam', { body: SEZNAM });
  const c = h.most('GET /api/kamery/most/cekej');
  check('nikdo se nedívá → most čeká', c.out, null);
  check('  je ve frontě', h.api.cekajici.length, 1);
  h.volej('GET /api/kamery/snimek', { prihlasen: 'rodic1@example.com', query: { id: '2' } });
  check('první dívání most hned pustí', c.out && c.out.chci.join(','), '2');
  check('  fronta je prázdná', h.api.cekajici.length, 0);
  const c2 = h.most('GET /api/kamery/most/cekej');
  check('při zájmu odpoví most hned', c2.out.chci.join(','), '2');
  // Zavřený dotaz (most spadl) se z fronty vyhodí
  h.api.kameryUklid(Date.now() + h.api.KAMERY_ZAJEM_MS + 1);
  const c3 = h.most('GET /api/kamery/most/cekej');
  check('bez zájmu zase čeká', h.api.cekajici.length, 1);
  c3.zavri();
  check('  zavřené spojení z fronty pryč', h.api.cekajici.length, 0);
}

nadpis('5) Domácí síť a data přes internet');
{
  const h = build();
  h.most('POST /api/kamery/most/seznam', { body: SEZNAM });
  const z = h.volej('GET /api/kamery', { prihlasen: 'rodic1@example.com' });
  check('bez KAMERY_MISTNI_URL žádná domácí cesta', z.out.mistni, null);
  check('  dnes přes internet nic', z.out.internetDnes.bajty + ' ' + z.out.internetDnes.snimku, '0 0');
  h.volej('GET /api/kamery/snimek', { prihlasen: 'rodic1@example.com', query: { id: '1' } });
  h.most('POST /api/kamery/most/snimek', { query: { id: '1' }, body: JPEG });
  h.volej('GET /api/kamery/snimek', { prihlasen: 'rodic1@example.com', query: { id: '1' } });
  h.volej('GET /api/kamery/snimek', { prihlasen: 'rodic1@example.com', query: { id: '1' } });
  const z2 = h.volej('GET /api/kamery', { prihlasen: 'rodic1@example.com' });
  check('vydané snímky se počítají', z2.out.internetDnes.bajty + ' ' + z2.out.internetDnes.snimku, (2 * JPEG.length) + ' 2');
  h.api.data.den = '2000-01-01';
  check('nový den začne od nuly', h.volej('GET /api/kamery', { prihlasen: 'rodic1@example.com' }).out.internetDnes.snimku, 0);
}
{
  const crypto = require('crypto');
  const h = build({ env: { KAMERY_MISTNI_URL: 'https://nas.example:8443/' } });
  const pred = Date.now();
  const m = h.volej('GET /api/kamery', { prihlasen: 'rodic1@example.com' }).out.mistni;
  check('adresa NASu bez lomítka na konci', m.url, 'https://nas.example:8443');
  const [doKdy, podpis] = m.token.split('.');
  check('klíč platí 15 minut', Math.round((+doKdy - pred) / 60000), 15);
  check('  podepsaný klíčem mostu', podpis,
    crypto.createHmac('sha256', 'TAJNY-KLIC').update('kamery-mistni:' + doKdy).digest('hex'));
  check('  sám klíč mostu v odpovědi není', JSON.stringify(m).includes('TAJNY-KLIC'), false);
  { const d = h.volej('GET /api/kamery', { prihlasen: 'dite@example.com' }); check('dítě klíč nedostane', d.kod + ' ' + JSON.stringify(d.out).includes('mistni'), '403 false'); }
}

konec();
