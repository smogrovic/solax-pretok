// Rohlík: napojení na jejich MCP server (falešný server místo skutečného),
// hledání, košík, paměť výběrů — a hlavně že hesla nikam neuniknou.
const fs = require('fs');
const path = require('path');
const { suite } = require('./zdroj');
const { check, nadpis, konec } = suite('rohlík');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const CODE = SRC.slice(SRC.indexOf('// ---------- Rohlík (košík) ----------'));

const ACCESS = 'ACCESS-tok-123456', REFRESH = 'REFRESH-tok-654321';

// Falešný Rohlík: MCP server (chce Bearer token) + OAuth server (metadata,
// registrace klienta, token). `nastroje` = co vrací tools/list.
function falesny({ nastroje, hledani, kosik, sse = false, odmitni = null, vyprsi = false, platny = ACCESS, hlavicky = false } = {}) {
  const log = [];
  let sezeni = 0;
  const st = { platny };
  const odpovez = (status, telo, hlavicky = {}) => ({
    status,
    headers: { get: k => hlavicky[k.toLowerCase()] || null },
    text: async () => (typeof telo === 'string' ? telo
      : (sse && telo ? `event: message\ndata: ${JSON.stringify(telo)}\n\n` : (telo ? JSON.stringify(telo) : '')))
  });
  const fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u === 'https://mcp.rohlik.cz/.well-known/oauth-protected-resource/mcp') {
      log.push({ url: u });
      return odpovez(200, { resource: 'https://mcp.rohlik.cz/mcp', authorization_servers: ['https://auth.rohlik.cz'] });
    }
    if (u === 'https://auth.rohlik.cz/.well-known/oauth-authorization-server') {
      log.push({ url: u });
      return odpovez(200, { authorization_endpoint: 'https://auth.rohlik.cz/authorize', token_endpoint: 'https://auth.rohlik.cz/token',
        registration_endpoint: 'https://auth.rohlik.cz/register', scopes_supported: ['mcp'] });
    }
    if (u === 'https://auth.rohlik.cz/register') {
      const t = JSON.parse(opts.body);
      log.push({ url: u, telo: t });
      // Jako skutečný Rohlík: samoregistrovaný klient smí jen localhost
      if (!/^http:\/\/localhost:/.test(t.redirect_uris[0])) {
        return odpovez(400, { error: 'invalid_request', error_description: 'Redirect URI is not allowed for dynamic client registration. Got: ' + t.redirect_uris[0] });
      }
      return odpovez(201, { client_id: 'klient-1' });
    }
    if (u === 'https://auth.rohlik.cz/token') {
      const p = Object.fromEntries(new URLSearchParams(opts.body));
      log.push({ url: u, telo: p });
      if (p.grant_type === 'refresh_token' && p.refresh_token === REFRESH) { st.platny = 'NOVY-access-999999'; return odpovez(200, { access_token: 'NOVY-access-999999', expires_in: 3600 }); }
      if (p.grant_type === 'authorization_code' && p.code === 'KOD') return odpovez(200, { access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600 });
      return odpovez(400, { error: 'invalid_grant' });
    }
    const telo = JSON.parse(opts.body);
    log.push({ url: u, hlavicky: opts.headers, telo });
    if (hlavicky && opts.headers['rhl-email'] === EMAIL && opts.headers['rhl-pass'] === HESLO) opts = { ...opts, headers: { ...opts.headers, Authorization: 'Bearer ' + st.platny } };
    if (odmitni) return odpovez(odmitni.status, odmitni.telo, odmitni.hlavicky || {});
    if (opts.headers.Authorization !== 'Bearer ' + st.platny) {
      return odpovez(401, { error: 'invalid_token' }, { 'www-authenticate': 'Bearer error="invalid_token"' });
    }
    if (telo.method === 'initialize') {
      sezeni++;
      return odpovez(200, { jsonrpc: '2.0', id: telo.id, result: { protocolVersion: '2025-03-26' } }, { 'mcp-session-id': 'S' + sezeni });
    }
    if (telo.method === 'notifications/initialized') return odpovez(202, null);
    if (vyprsi && opts.headers['Mcp-Session-Id'] === 'S1') return odpovez(404, null);
    if (telo.method === 'tools/list') return odpovez(200, { jsonrpc: '2.0', id: telo.id, result: { tools: nastroje } });
    if (telo.method === 'tools/call') {
      const r = /search/i.test(telo.params.name) ? hledani(telo.params.arguments) : kosik(telo.params.arguments);
      return odpovez(200, { jsonrpc: '2.0', id: telo.id, ...r });
    }
    return odpovez(400, null);
  };
  return { fetch, log, st };
}

function build(f, { prihlasen = true, odemceno = true, env = {} } = {}) {
  const state = { nakup: [], rohlikVyber: {},
    rohlikOauth: prihlasen ? { clientId: 'klient-1', access: ACCESS, refresh: REFRESH, redirect: 'https://app/api/rohlik/oauth/zpet' } : null };
  const routy = {}, zpravy = [];
  const api = new Function('state', 'app', 'requireAuth', 'broadcast', 'fetch', 'process', 'crypto',
    CODE + '\n; return { rohlikHledej, rohlikDoKosiku, rohlikVyrobky, rohlikPrectiOdpoved, rohlikKlic, rohlikZapamatuj,'
         + ' rohlikVyberObnov, rohlikArgKosik, rohlikArgHledani, ROHLIK_VYBER_MAX, rohlikPayload, rohlikOauthStart,'
         + ' rohlikOauthZpet, rohlikOauthObnov, rohlikPrihlaseni, rohlikDiag, rohlikWebCookiesObnov, rohlikNauc, rohlikNaucenoVyres, rohlikUlohaHlidej };'
  )(state, { get: (c, h) => { routy['GET ' + c] = h; }, post: (c, h) => { routy['POST ' + c] = h; } },
    (req, res) => { if (odemceno) return true; res.status(401).json({ error: 'zamčeno' }); return false; },
    (u, d) => zpravy.push({ u, d }), f.fetch, { env }, require('crypto'));
  const volej = async (cesta, { query, body } = {}) => {
    let out = null, kod = 200, kam = null;
    const res = { json: v => { out = v; return res; }, status: c => { kod = c; return res; }, redirect: u => { kam = u; return res; } };
    await routy[cesta]({ query: query || {}, body: body || {}, protocol: 'https', get: k => ({ host: 'app.test' })[k] }, res);
    return { out, kod, kam };
  };
  return { api, state, volej, zpravy };
}


// Falešný web Rohlíku (neveřejné rozhraní): přihlášení e-mailem → cookie, hledání, košík
const EMAIL = 'jana.test@example.cz', HESLO = 'Heslo-Tajne-987';
function falesnyWeb({ schvaleni = false, nedokonceno = false, html = false, vyprsiPo = 0, spatneHeslo = false, kosikChyba = false, neuklada = false, bezCookie = false,
    produkty = null, detaily = null, vyprodane = [], staraRelace = false, hledani = null, karty = null, ceny = null, hledaniVerejne = false, kontrola = false, kontrolaPo = 0, uloha = null } = {}) {
  const log = [];
  const kosik = {};
  const zar = { schvaleno: false };
  let prihlaseni = 0, volani = 0;
  const odpovez = (status, telo, typ = 'application/json', cookie = null) => ({
    status,
    headers: { get: k => ({ 'content-type': typ, 'set-cookie': cookie })[k.toLowerCase()] || null },
    text: async () => (typeof telo === 'string' ? telo : JSON.stringify(telo))
  });
  const fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'api.anthropic.com') { log.push({ cesta: 'FIRE', hlavicky: opts.headers, telo: JSON.parse(opts.body) }); return odpovez(uloha, { type: 'routine_fire' }); }
    log.push({ cesta: u.pathname, query: Object.fromEntries(u.searchParams), metoda: opts.method || 'GET', hlavicky: opts.headers, telo: opts.body ? JSON.parse(opts.body) : null });
    if (html) return odpovez(403, '<html><title>Just a moment...</title>cloudflare</html>', 'text/html');
    if (u.pathname === '/services/frontend-service/login') {
      const t = JSON.parse(opts.body);
      if (kontrola || (kontrolaPo && prihlaseni >= 1)) return odpovez(403, { status: 403, messages: [{ content: 'Bezpečnostní kontrolu se nepodařilo dokončit. Zkuste to prosím znovu.' }] });
      if (staraRelace && /PHPSESSIONID=stara/.test(opts.headers.Cookie || '')) return odpovez(401, { status: 401, messages: [{ content: 'Relace vypršela' }] });
      if (spatneHeslo || t.email !== EMAIL || t.password !== HESLO) {
        return odpovez(401, { status: 401, messages: [{ content: 'Neplatný e-mail ' + t.email + ' nebo heslo ' + t.password }] });
      }
      // Nové zařízení: 202 + cookie zařízení; po schválení v e-mailu projde, jen když ji pošle zpátky
      if (schvaleni && !(zar.schvaleno && /(^|; )zarizeni=Z1(;|$)/.test(opts.headers.Cookie || ''))) {
        return odpovez(202, { status: 202, messages: [], data: null }, 'application/json', 'zarizeni=Z1; Path=/');
      }
      if (nedokonceno) return odpovez(202, { status: 202, messages: [], data: null }, 'application/json', 'PHPSESSION=anon; Path=/');
      prihlaseni++;
      return odpovez(200, { status: 200, data: { user: { id: 1 } } }, 'application/json', bezCookie ? null : `PHPSESSIONID=sez${prihlaseni}; Path=/; HttpOnly`);
    }
    if (!(hledaniVerejne && /search-metadata/.test(u.pathname)) && !new RegExp('(^|; )PHPSESSIONID=sez' + prihlaseni + '(;|$)').test(opts.headers.Cookie || '')) return odpovez(401, { status: 401 });
    if (u.pathname === '/api/v3/orders/delivered') return odpovez(200, [{ id: 1 }]);
    volani++;
    if (kontrolaPo && volani > kontrolaPo) return odpovez(401, { status: 401 });
    if (vyprsiPo && volani === vyprsiPo) { prihlaseni += 100; return odpovez(401, { status: 401 }); }
    if (u.pathname === '/services/frontend-service/search-metadata') {
      if (hledani) return odpovez(200, hledani);
      return odpovez(200, { status: 200, data: { productList: produkty || [
        { productId: 1349777, productName: 'Kunín Mléko polotučné 1,5%', price: { full: 24.9, currency: 'CZK' }, textualAmount: '1 l', imageUrl: 'https://cdn.rohlik.cz/1.jpg' },
        { productId: 1234, productName: 'Olma mléko', price: { full: 22.5, currency: 'CZK' } }] } });
    }
    if (u.pathname === '/services/frontend-service/v2/cart' && opts.method === 'POST') {
      if (kosikChyba) return odpovez(400, { status: 400, messages: [{ content: 'Produkt není skladem' }] });
      const t = JSON.parse(opts.body);
      if (vyprodane.includes(t.productId)) return odpovez(400, { status: 400, messages: [{ context: 'global', type: 'error',
        content: 'Produkt "Vejce M" je v tuto chvíli vyprodán.', messageCode: 'cartService.product_not_available_exception' }] });
      if (!neuklada) kosik[t.productId] = { productId: t.productId, quantity: t.quantity };
      return odpovez(200, { status: 200, data: {} });
    }
    if (u.pathname === '/services/frontend-service/v2/cart') {
      return odpovez(200, { status: 200, data: { items: kosik, totalPrice: 0 } });
    }
    if (u.pathname === '/api/v1/products/card' && karty) return odpovez(200, karty);
    if (u.pathname === '/api/v1/products/prices' && ceny) return odpovez(200, ceny);
    if (u.pathname === '/api/v1/products') {
      if (!detaily) return odpovez(500, { status: 500 });
      return odpovez(200, detaily);
    }
    return odpovez(404, { status: 404 });
  };
  return { fetch, log, schval: () => { zar.schvaleno = true; } };
}

const NASTROJE_A = [
  { name: 'search_products', inputSchema: { properties: { keyword: { type: 'string' }, limit: { type: 'number' } } } },
  { name: 'add_items_to_cart', inputSchema: { properties: { items: { type: 'array', items: { properties: { productId: {}, quantity: {} } } } } } },
  { name: 'get_cart', inputSchema: { properties: {} } }
];
const VYSLEDEK_A = { content: [{ type: 'text', text: JSON.stringify({ products: [
  { productId: 1349777, productName: 'Kunín Mléko polotučné 1,5%', price: { amount: 24.9 }, textualAmount: '1 l', imageUrl: 'https://cdn.rohlik.cz/1.jpg' },
  { productId: 1234, productName: 'Olma mléko', price: { amount: 22.5 } }] }) }] };

(async () => {
  nadpis('1) Spojení a hledání');
  {
    const f = falesny({ nastroje: NASTROJE_A, hledani: () => ({ result: VYSLEDEK_A }) });
    const h = build(f);
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'mléko' } });
    check('hledání vrátí výrobky', r.kod + ' ' + r.out.vyrobky.length, '200 2');
    check('  s názvem, cenou, jednotkou a obrázkem', JSON.stringify(r.out.vyrobky[0]),
      JSON.stringify({ productId: 1349777, nazev: 'Kunín Mléko polotučné 1,5%', cena: 24.9, jednotka: '1 l', obrazek: 'https://cdn.rohlik.cz/1.jpg' }));
    check('nejdřív initialize, pak tools/list a volání', f.log.map(x => x.telo.method).join(','), 'initialize,notifications/initialized,tools/list,tools/call');
    check('  s tokenem', f.log[0].hlavicky.Authorization, 'Bearer ' + ACCESS);
    check('  a bez starých hlaviček', 'rhl-pass' in f.log[0].hlavicky, false);
    check('  sezení se posílá dál', f.log[3].hlavicky['Mcp-Session-Id'], 'S1');
    check('  textový parametr podle schématu', JSON.stringify(f.log[3].telo.params.arguments), '{"keyword":"mléko","limit":7}');
    await h.volej('GET /api/rohlik/hledat', { query: { q: 'chleba' } });
    check('nástroje se nenačítají znovu', f.log.filter(x => x.telo.method === 'tools/list').length, 1);
    check('prázdný dotaz 400', (await h.volej('GET /api/rohlik/hledat', { query: { q: ' ' } })).kod, 400);
    check('  dva výsledky = žádné další', r.out.dalsi + ' ' + r.out.od, 'false 0');
  }
  {
    // Stránkování po 6: 20 výrobků, nástroj neumí offset → víc výsledků a začátek se odřízne
    const MNOHO = { content: [{ type: 'text', text: JSON.stringify({ products: Array.from({ length: 20 }, (_, i) => ({ productId: 100 + i, productName: 'Mléko ' + i, price: { amount: 20 } })) }) }] };
    const f = falesny({ nastroje: NASTROJE_A, hledani: () => ({ result: MNOHO }) });
    const h = build(f);
    const r1 = await h.volej('GET /api/rohlik/hledat', { query: { q: 'mléko' } });
    check('stránka 1: 6 výrobků a jsou další', r1.out.vyrobky.map(v => v.productId).join() + ' ' + r1.out.dalsi, '100,101,102,103,104,105 true');
    const r2 = await h.volej('GET /api/rohlik/hledat', { query: { q: 'mléko', od: '6' } });
    check('stránka 2: dalších 6', r2.out.vyrobky.map(v => v.productId).join() + ' ' + r2.out.dalsi, '106,107,108,109,110,111 true');
    check('  nástroj dostal větší limit', f.log.slice(-1)[0].telo.params.arguments.limit, 13);
    const r4 = await h.volej('GET /api/rohlik/hledat', { query: { q: 'mléko', od: '18' } });
    check('poslední stránka: zbytek a už nic', r4.out.vyrobky.map(v => v.productId).join() + ' ' + r4.out.dalsi, '118,119 false');
    const rx = await h.volej('GET /api/rohlik/hledat', { query: { q: 'mléko', od: 'nesmysl' } });
    check('nesmyslné od = od začátku', rx.out.od, 0);
    // Nástroj s offsetem: pošle se offset a limit jen na stránku
    const f2 = falesny({ nastroje: [{ ...NASTROJE_A[0], inputSchema: { properties: { keyword: { type: 'string' }, limit: { type: 'number' }, offset: { type: 'number' } } } }, NASTROJE_A[1]],
      hledani: () => ({ result: MNOHO }) });
    const h2 = build(f2);
    await h2.volej('GET /api/rohlik/hledat', { query: { q: 'mléko', od: '12' } });
    check('nástroj s offsetem dostane offset', JSON.stringify(f2.log.slice(-1)[0].telo.params.arguments), '{"keyword":"mléko","offset":12,"limit":7}');
  }
  {
    // SSE odpovědi a jiný tvar (structuredContent, id/name, items vnořené)
    const nastroje = [{ name: 'searchProducts', inputSchema: { properties: { query: { type: 'string' } } } },
      { name: 'cart_add', inputSchema: { properties: { product_id: {}, quantity: {} } } }];
    const f = falesny({ sse: true, nastroje,
      hledani: () => ({ result: { structuredContent: { data: { items: [{ id: 'A7', name: 'Rohlík tukový', prices: { price: 3.9 }, images: ['https://cdn/x.jpg'] }] } } } }),
      kosik: () => ({ result: { content: [{ type: 'text', text: 'ok' }] } }) });
    const h = build(f);
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'rohlík' } });
    check('SSE a jiný tvar výsledků', r.out.vyrobky.map(v => v.productId + ':' + v.nazev + ':' + v.cena + ':' + v.obrazek).join(), 'A7:Rohlík tukový:3.9:https://cdn/x.jpg');
    check('  parametr query', JSON.stringify(f.log[3].telo.params.arguments), '{"query":"rohlík"}');
    h.state.nakup.push({ id: 'n_aaaa1111', text: 'Rohlík', t: 1 });
    const k = await h.volej('POST /api/rohlik/kosik', { body: { polozky: [{ nakupId: 'n_aaaa1111', productId: 'A7', nazev: 'Rohlík tukový', mnozstvi: 6 }] } });
    check('košík po jednotlivých položkách', k.kod + ' ' + JSON.stringify(f.log[f.log.length - 1].telo.params.arguments), '200 {"product_id":"A7","quantity":6}');
  }

  nadpis('2) Košík a paměť výběrů');
  {
    const f = falesny({ nastroje: NASTROJE_A, hledani: () => ({ result: VYSLEDEK_A }),
      kosik: () => ({ result: { content: [{ type: 'text', text: 'Přidáno' }] } }) });
    const h = build(f);
    h.state.nakup.push({ id: 'n_aaaa1111', text: 'Mléko ', t: 1 }, { id: 'n_bbbb2222', text: 'chleba', t: 2 });
    const r = await h.volej('POST /api/rohlik/kosik', { body: { polozky: [
      { nakupId: 'n_aaaa1111', productId: 1349777, nazev: 'Kunín Mléko', cena: 24.9, obrazek: 'https://cdn/1.jpg', jednotka: '1 l', mnozstvi: 2 },
      { nakupId: 'n_bbbb2222', productId: 55, nazev: 'Chléb', mnozstvi: 99 }] } });
    const volani = f.log.filter(x => x.telo.method === 'tools/call').pop();
    check('jedním voláním se všemi položkami', JSON.stringify(volani.telo.params), JSON.stringify({ name: 'add_items_to_cart', arguments: { items: [{ productId: 1349777, quantity: 2 }, { productId: 55, quantity: 1 }] } }));
    check('  nesmyslné množství = 1', volani.telo.params.arguments.items[1].quantity, 1);
    check('  odeslané ze seznamu zmizí', h.state.nakup.length, 0);
    check('  appka se dozví', h.zpravy.some(z => z.u === 'nakup'), true);
    check('  výběr se zapamatuje (bez diakritiky a velikosti)', h.state.rohlikVyber['mleko'] && h.state.rohlikVyber['mleko'].productId, 1349777);
    check('  i s obrázkem a cenou', h.state.rohlikVyber['mleko'].obrazek + ' ' + h.state.rohlikVyber['mleko'].cena, 'https://cdn/1.jpg 24.9');
    check('  i s velikostí balení (na výpočet počtu)', h.state.rohlikVyber['mleko'].jednotka + ' ' + h.state.rohlikVyber['chleba'].jednotka, '1 l null');
    check('  objednávka se neodesílá (žádný jiný nástroj)', f.log.filter(x => x.telo.method === 'tools/call').every(x => /cart|search/.test(x.telo.params.name)), true);
    const v = await h.volej('GET /api/rohlik/vyber');
    check('výběry jdou přečíst', Object.keys(v.out.vyber).sort().join(), 'chleba,mleko');
    check('prázdný košík 400', (await h.volej('POST /api/rohlik/kosik', { body: { polozky: [] } })).kod, 400);
    check('klíč', h.api.rohlikKlic('  Polotučné   MLÉKO '), 'polotucne mleko');
    for (let i = 0; i < h.api.ROHLIK_VYBER_MAX + 5; i++) h.api.rohlikZapamatuj('p' + i, { productId: i, nazev: 'x' }, Date.now() + 1000 + i);
    check('paměť má strop', Object.keys(h.state.rohlikVyber).length, h.api.ROHLIK_VYBER_MAX);
    check('  nejstarší vypadly', 'mleko' in h.state.rohlikVyber, false);
    const h2 = build(f);
    h2.api.rohlikVyberObnov({ vyber: { mleko: { productId: 7, nazev: 'M', kdy: 5 }, spatne: { nazev: 'bez id' } } });
    check('obnova bere jen platné', Object.keys(h2.state.rohlikVyber).join(), 'mleko');
  }

  nadpis('3) Přihlášení OAuth');
  {
    const f = falesny({ nastroje: NASTROJE_A, hledani: () => ({ result: VYSLEDEK_A }) });
    const h = build(f, { prihlasen: false });
    check('nepřihlášený: payload', JSON.stringify(h.api.rohlikPayload()), '{"enabled":true,"prihlaseno":false}');
    const r0 = await h.volej('GET /api/rohlik/hledat', { query: { q: 'x' } });
    check('  hledání řekne, ať se přihlásí', /nejdřív se přihlas/.test(r0.out.error), true);
    const s = await h.volej('POST /api/rohlik/prihlasit');
    const u = new URL(s.out.url);
    check('start vrátí adresu přihlášení u Rohlíku', u.origin + u.pathname, 'https://auth.rohlik.cz/authorize');
    check('  s PKCE a stavem', u.searchParams.get('code_challenge_method') + ' ' + !!u.searchParams.get('code_challenge') + ' ' + !!u.searchParams.get('state'), 'S256 true true');
    check('  návrat na localhost (naši adresu Rohlík nepovolí)', u.searchParams.get('redirect_uri'), 'http://localhost:3334/oauth/callback');
    check('  nejdřív zkusí naši adresu, pak localhost', f.log.filter(x => x.url === 'https://auth.rohlik.cz/register').map(x => x.telo.redirect_uris[0]).join(' | '),
      'https://app.test/api/rohlik/oauth/zpet | http://localhost:3334/oauth/callback');
    check('  zdroj a rozsah', u.searchParams.get('resource') + ' ' + u.searchParams.get('scope'), 'https://mcp.rohlik.cz/mcp mcp');
    const dreg = (await h.volej('GET /api/rohlik/diagnostika')).out.registrace;
    check('  diagnostika: která adresa prošla a pokusy', dreg.prosla + ' ' + dreg.pokusy.length, 'http://localhost:3334/oauth/callback 1');
    // Vložená adresa z nefunkční stránky localhost
    check('vložená adresa bez kódu', (await h.volej('POST /api/rohlik/oauth/kod', { body: { adresa: 'http://localhost:3334/oauth/callback' } })).out.error,
      'V adrese chybí kód — zkopíruj celou adresu z adresního řádku.');
    check('  adresa ze staršího pokusu', (await h.volej('POST /api/rohlik/oauth/kod', { body: { adresa: 'http://localhost:3334/oauth/callback?code=KOD&state=cizi' } })).out.error,
      'Tahle adresa je ze staršího pokusu — zkus znovu od kroku 1.');
    const z = await h.volej('POST /api/rohlik/oauth/kod', { body: { adresa: '  http://localhost:3334/oauth/callback?code=KOD&state=' + encodeURIComponent(u.searchParams.get('state')) + '&iss=x ' } });
    check('vložená celá adresa přihlásí', JSON.stringify(z.out), '{"ok":true,"rohlik":{"enabled":true,"prihlaseno":true}}');
    const tok = f.log.filter(x => x.url === 'https://auth.rohlik.cz/token').pop().telo;
    check('  výměna kódu s verifierem a localhost návratem', tok.grant_type + ' ' + !!tok.code_verifier + ' ' + tok.client_id + ' ' + tok.redirect_uri,
      'authorization_code true klient-1 http://localhost:3334/oauth/callback');
    check('  tokeny uložené', h.state.rohlikOauth.access + ' ' + h.state.rohlikOauth.refresh, ACCESS + ' ' + REFRESH);
    check('  appka se dozví', h.zpravy.some(m => m.u === 'rohlik' && m.d.rohlik.prihlaseno === true), true);
    check('  tokeny do appky nejdou', JSON.stringify(h.zpravy).includes(ACCESS), false);
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'mléko' } });
    check('po přihlášení hledání funguje', r.kod + ' ' + r.out.vyrobky.length, '200 2');
    const z2 = await h.volej('GET /api/rohlik/oauth/zpet', { query: { code: 'KOD', state: u.searchParams.get('state') } });
    check('stav jde použít jen jednou', /rohlik=chyba/.test(z2.kam), true);
    check('zamčená appka: vložení kódu 401', (await build(f, { odemceno: false }).volej('POST /api/rohlik/oauth/kod', { body: { adresa: 'x' } })).kod, 401);
    const z3 = await h.volej('GET /api/rohlik/oauth/zpet', { query: { error: 'access_denied' } });
    check('odmítnutí u Rohlíku se vrátí jako chyba', z3.kam, '/?rohlik=chyba&duvod=access_denied');
    const d = (await h.volej('GET /api/rohlik/diagnostika')).out;
    const dj = JSON.stringify(d);
    check('diagnostika bez tokenů', dj.includes(ACCESS) || dj.includes(REFRESH), false);
    check('  ale řekne, že je přihlášeno', d.oauth.prihlaseno + ' ' + d.oauth.obnovovaciToken, 'true true');
  }
  {
    // Odmítnutá registrace: důvod od Rohlíku do hlášky i diagnostiky
    const f = falesny({ nastroje: NASTROJE_A });
    const puvodni = f.fetch;
    f.fetch = async (url, opts) => (String(url) === 'https://auth.rohlik.cz/register'
      ? { status: 400, headers: { get: () => null }, text: async () => JSON.stringify({ error: 'invalid_redirect_uri', error_description: 'Redirect URI not allowed' }) }
      : puvodni(url, opts));
    const h = build(f, { prihlasen: false });
    const r = await h.volej('POST /api/rohlik/prihlasit');
    check('odmítnutá registrace řekne proč', r.out.error, 'Rohlík: registrace klienta se nepovedla (HTTP 400): Redirect URI not allowed');
    const d = (await h.volej('GET /api/rohlik/diagnostika')).out;
    check('  diagnostika: všechny pokusy', d.registrace.pokusy.map(x => x.redirect).join(' | '),
      'https://app.test/api/rohlik/oauth/zpet | http://localhost:3334/oauth/callback | http://127.0.0.1:3334/oauth/callback | http://localhost/callback');
    check('  s odpovědí', /invalid_redirect_uri/.test(d.registrace.pokusy[0].odpoved), true);
  }
  {
    // Rohlík přihlášení odmítl: důvod z vložené adresy
    const f = falesny({ nastroje: NASTROJE_A });
    const h = build(f, { prihlasen: false });
    const st1 = new URL((await h.volej('POST /api/rohlik/prihlasit')).out.url).searchParams.get('state');
    const stara = await h.volej('POST /api/rohlik/oauth/kod', { body: { adresa: 'http://localhost:3334/oauth/callback?error=access_denied&error_description=X&state=stary' } });
    check('stará chybová adresa nemate', stara.out.error, 'Tahle adresa je ze staršího pokusu — zkus znovu od kroku 1.');
    const r = await h.volej('POST /api/rohlik/oauth/kod', { body: { adresa: 'http://localhost:3334/oauth/callback?error=access_denied&error_description=User+denied+access&state=' + st1 } });
    check('odmítnutí: důvod z adresy', r.kod + ' ' + r.out.error, '400 Rohlík přihlášení odmítl: User denied access — zkus znovu od kroku 1.');
    const d = (await h.volej('GET /api/rohlik/diagnostika')).out;
    check('  i v diagnostice, s klientem', d.prihlaseni.error + ' ' + d.prihlaseni.popis + ' ' + d.prihlaseni.clientId, 'access_denied User denied access klient-1');
    check('  a start pokusu', d.start.clientId, 'klient-1');
    const r2 = await h.volej('POST /api/rohlik/oauth/kod', { body: { adresa: 'http://localhost:3334/oauth/callback?error=invalid_scope&error_description=The%20requested%20scope%20is%20invalid' } });
    check('  odmítnutý rozsah', r2.out.error, 'Rohlík přihlášení odmítl: The requested scope is invalid — zkus znovu od kroku 1.');
    const s2 = new URL((await h.volej('POST /api/rohlik/prihlasit')).out.url);
    check('  další pokus bez scope', s2.searchParams.has('scope'), false);
    // Neznámý klient: příští přihlášení se zaregistruje znovu
    const reg = () => f.log.filter(x => x.url === 'https://auth.rohlik.cz/register').length;
    const pred = reg();
    await h.volej('POST /api/rohlik/oauth/kod', { body: { adresa: 'http://localhost:3334/oauth/callback?error=access_denied&error_description=OAuth+2.0+Parameter%3A+client_id' } });
    check('neznámý client_id: registrace se zahodí', !!h.state.rohlikOauth.clientId, false);
    const dd = (await h.volej('GET /api/rohlik/diagnostika')).out;
    check('  diagnostika ukáže starou registraci a metadata', dd.oauth.staraRegistrace.clientId + ' ' + dd.oauth.staraRegistrace.meta.registration_endpoint, 'klient-1 https://auth.rohlik.cz/register');
    await h.volej('POST /api/rohlik/prihlasit');
    check('  příště se zaregistruje znovu', reg() > pred, true);
  }
  {
    // Rozběhnuté přihlášení platí jen 10 minut
    const f = falesny({ nastroje: NASTROJE_A });
    const h = build(f, { prihlasen: false });
    const url = new URL(await h.api.rohlikOauthStart('https://app/zpet', Date.now() - 11 * 60000));
    let chyba = '';
    try { await h.api.rohlikOauthZpet(url.searchParams.get('state'), 'KOD'); } catch (e) { chyba = e.message; }
    check('přihlášení po 10 minutách vyprší', chyba, 'Přihlášení vypršelo (platí 10 min), zkus to znovu.');
  }
  {
    // Token, který by Rohlík zopakoval v chybě, se z hlášky vymaže
    const f = falesny({ nastroje: NASTROJE_A, hledani: () => ({ error: { message: 'token ' + ACCESS + ' nepovolen' } }) });
    const h = build(f);
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'x' } });
    check('token z chybové hlášky se vymaže', r.out.error.includes(ACCESS), false);
  }
  {
    // Vypršelý token se sám obnoví obnovovacím tokenem
    const f = falesny({ nastroje: NASTROJE_A, hledani: () => ({ result: VYSLEDEK_A }), platny: 'NOVY-access-999999' });
    const h = build(f);
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'mléko' } });
    check('vypršelý token se obnoví', r.kod + ' ' + h.state.rohlikOauth.access, '200 NOVY-access-999999');
  }
  {
    // Neplatný token a obnova selže → odhlásit a říct, ať se přihlásí znovu
    const f = falesny({ nastroje: NASTROJE_A, platny: 'jiny-token-xxxxxx' });
    const h = build(f);
    h.state.rohlikOauth.refresh = 'spatny-refresh-xxx';
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'x' } });
    check('neplatné přihlášení: přihlas se znovu', r.out.error, 'Rohlík: přihlášení vypršelo nebo chybí — přihlas se znovu.');
    check('  a odhlásí', h.api.rohlikPayload().prihlaseno, false);
    const d = JSON.stringify((await h.volej('GET /api/rohlik/diagnostika')).out);
    check('  diagnostika zaznamená odpověď', /invalid_token/.test(d), true);
  }
  {
    const f = falesny({ nastroje: NASTROJE_A, odmitni: { status: 403, telo: '<!DOCTYPE html> cloudflare', hlavicky: { 'content-type': 'text/html' } } });
    const h = build(f);
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'x' } });
    check('403 s HTML = blokace serveru', r.out.error, 'Rohlík blokuje přístup ze serveru (ochrana proti robotům).');
  }
  {
    // Vypršelé sezení se jednou obnoví
    const f = falesny({ vyprsi: true, nastroje: NASTROJE_A, hledani: () => ({ result: VYSLEDEK_A }) });
    const h = build(f);
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'mléko' } });
    check('po vypršení sezení se naváže znovu', r.kod + ' ' + f.log.filter(x => x.telo && x.telo.method === 'initialize').length, '200 2');
  }
  {
    const h = build(falesny({ nastroje: NASTROJE_A }), { odemceno: false });
    check('zamčená appka: hledání 401', (await h.volej('GET /api/rohlik/hledat', { query: { q: 'x' } })).kod, 401);
    check('  košík 401', (await h.volej('POST /api/rohlik/kosik', { body: { polozky: [{ productId: 1 }] } })).kod, 401);
    check('  výběry 401', (await h.volej('GET /api/rohlik/vyber')).kod, 401);
    check('  přihlášení 401', (await h.volej('POST /api/rohlik/prihlasit')).kod, 401);
    check('  odhlášení 401', (await h.volej('POST /api/rohlik/odhlasit')).kod, 401);
    check('  diagnostika 401', (await h.volej('GET /api/rohlik/diagnostika')).kod, 401);
  }
  {
    const h = build(falesny({}), { prihlasen: false });
    h.api.rohlikOauthObnov({ clientId: 'k', access: 'A-zaloha-123456', refresh: 'R-zaloha-123456', meta: { token_endpoint: 'https://t', authorization_endpoint: 'https://a' } });
    check('obnova přihlášení ze zálohy', h.api.rohlikPayload().prihlaseno, true);
    h.api.rohlikOauthObnov({ clientId: 'jiny', access: 'jiny-token-123456' });
    check('  přihlášené nepřepíše', h.state.rohlikOauth.access, 'A-zaloha-123456');
  }

  nadpis('W) Přihlášení e-mailem přes web');
  {
    const f = falesnyWeb();
    const h = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: ' "' + EMAIL + '" ', ROHLIK_HESLO: HESLO } });
    check('s údaji v Renderu je přihlášeno', h.api.rohlikPayload().prihlaseno, true);
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'mléko' } });
    check('hledání vrátí výrobky', r.kod + ' ' + (r.out.vyrobky || []).length, '200 2');
    check('  s cenou z price.full', JSON.stringify(r.out.vyrobky[0]),
      JSON.stringify({ productId: 1349777, nazev: 'Kunín Mléko polotučné 1,5%', cena: 24.9, jednotka: '1 l', obrazek: 'https://cdn.rohlik.cz/1.jpg' }));
    check('hledání napřed bez přihlášení, pak s ním', f.log.map(x => x.metoda + ' ' + x.cesta).join(','),
      'GET /services/frontend-service/search-metadata,POST /services/frontend-service/login,GET /services/frontend-service/search-metadata');
    check('  e-mail bez uvozovek a mezer, heslo', f.log[1].telo.email + ' ' + f.log[1].telo.password, EMAIL + ' ' + HESLO);
    check('  cookie z přihlášení jde dál', f.log[2].hlavicky.Cookie, 'PHPSESSIONID=sez1');
    check('  hledaný text', f.log[2].query.search, 'mléko');
    await h.volej('GET /api/rohlik/hledat', { query: { q: 'mléko', od: '6' } });
    const posl = f.log.filter(x => /search-metadata/.test(x.cesta)).slice(-1)[0];
    check('  další stránka přes offset', posl.query.offset + ' ' + posl.query.limit, '6 10');
    check('  na MCP ani OAuth se nesahá', f.log.every(x => x.cesta.startsWith('/services/frontend-service/')), true);
    await h.volej('GET /api/rohlik/hledat', { query: { q: 'chleba' } });
    check('podruhé se nepřihlašuje znovu', f.log.filter(x => /login/.test(x.cesta)).length, 1);
    const k = await h.volej('POST /api/rohlik/kosik', { body: { polozky: [{ nazev: 'mléko', productId: '1349777', mnozstvi: 2 }, { nazev: 'rohlík', productId: 55, mnozstvi: 1 }] } });
    const kosik = f.log.filter(x => /v2\/cart/.test(x.cesta) && x.metoda === 'POST');
    check('košík: každá položka zvlášť', k.kod + ' ' + kosik.length, '200 2');
    check('  číslo výrobku a množství', JSON.stringify([kosik[0].telo.productId, kosik[0].telo.quantity, kosik[1].telo.productId]), '[1349777,2,55]');
    check('  žádná objednávka', f.log.some(x => /checkout|order|submit/i.test(x.cesta)), false);
    check('  po přidání se košík na webu zkontroluje', f.log.slice(-1)[0].metoda + ' ' + f.log.slice(-1)[0].cesta, 'GET /services/frontend-service/v2/cart');
    const d = (await h.volej('GET /api/rohlik/diagnostika')).out.web;
    check('stopa volání v diagnostice', d.stopa.length > 0 && d.stopa.every(x => x.stav && x.cesta && !x.cesta.includes('?')), true);
    check('  jen názvy cookies', JSON.stringify(d.stopa.slice(-1)[0].cookies), '["PHPSESSIONID"]');
    const ds = JSON.stringify(d);
    check('  bez hodnot cookies, e-mailu a hesla', /sez\d/.test(ds) || ds.includes(EMAIL) || ds.includes(HESLO), false);
  }
  {
    // Rohlík řekne 200, ale do košíku nic nedá → chyba a položka se neoznačí
    const f = falesnyWeb({ neuklada: true });
    const h = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    h.state.nakup.push({ id: 'n1', text: 'banány' });
    const r = await h.volej('POST /api/rohlik/kosik', { body: { polozky: [{ nakupId: 'n1', nazev: 'Banány', productId: 777, mnozstvi: 1 }] } });
    check('nepotvrzené přidání = chyba', r.out.error, 'Rohlík přidání nepotvrdil — košík na webu je pořád bez: Banány (viz diagnostika).');
    check('  položka zůstane na seznamu', h.state.nakup.length, 1);
  }
  {
    // Skutečná odpověď Rohlíku: 202 bez dat → nepřihlášeno, košík se nesmí plnit anonymně
    const f = falesnyWeb({ nedokonceno: true });
    const h = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    const r = await h.volej('POST /api/rohlik/kosik', { body: { polozky: [{ nazev: 'x', productId: 1, mnozstvi: 1 }] } });
    check('přihlášení 202 = chyba, košík se nevolá', r.out.error + ' ' + f.log.filter(x => /cart/.test(x.cesta)).length,
      'Rohlík přihlášení nedokončil (stav 202) — chce schválit zařízení: v e-mailu od Rohlíku klepni na „Schválit“ a zkus to znovu. 0');
  }
  {
    // Schválení zařízení e-mailem: cookie zařízení se při dalším přihlášení pošle zpátky
    const f = falesnyWeb({ schvaleni: true });
    const h = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    const pol = { body: { polozky: [{ nazev: 'Banány', productId: 9, mnozstvi: 1 }] } };
    const r1 = await h.volej('POST /api/rohlik/kosik', pol);
    check('nové zařízení: chce schválit', /schválit zařízení/.test(r1.out.error || ''), true);
    f.schval();
    const r2 = await h.volej('POST /api/rohlik/kosik', pol);
    check('  po schválení projde se stejnou cookie zařízení', r2.kod + ' ' + (r2.out.error || 'ok'), '200 ok');
    check('  cookies ve state pro zálohu', Object.keys(h.state.rohlikWebCookies).sort().join(), 'PHPSESSIONID,zarizeni');
    // Po nasazení: záloha vrátí cookies a schválené zařízení platí dál
    const h2 = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    check('obnova cookies ze zálohy', h2.api.rohlikWebCookiesObnov({ zarizeni: 'Z1', 'zle;jmeno': 'x', PHPSESSIONID: 'a;b' }), true);
    check('  jen platné', JSON.stringify(h2.state.rohlikWebCookies), '{"zarizeni":"Z1"}');
    check('  přihlášené nepřepíše', h2.api.rohlikWebCookiesObnov({ jine: '1' }), false);
    const r3 = await h2.volej('POST /api/rohlik/kosik', pol);
    check('  po obnově bez nového schvalování', r3.kod + ' ' + (r3.out.error || 'ok'), '200 ok');
    await h2.volej('POST /api/rohlik/odhlasit');
    check('odhlášení cookies smaže', JSON.stringify(h2.state.rohlikWebCookies), '{}');
    check('cookies jsou v záloze (primo) a obnovují se', /rohlikWebCookies: state\.rohlikWebCookies/.test(SRC) && /rohlikWebCookiesObnov\(p\.rohlikWebCookies\)/.test(SRC), true);
    check('  a do appky nejdou', /rohlikWebCookies/.test(SRC.slice(SRC.indexOf('function rohlikPayload'), SRC.indexOf('function rohlikPayload') + 200)), false);
  }
  {
    const f = falesnyWeb({ bezCookie: true });
    const h = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    const r = await h.volej('POST /api/rohlik/kosik', { body: { polozky: [{ nazev: 'x', productId: 1, mnozstvi: 1 }] } });
    check('přihlášení bez relace = chyba, košík se nevolá', r.out.error + ' ' + f.log.filter(x => /cart/.test(x.cesta)).length,
      'Rohlík přihlášení nevrátilo relaci (viz diagnostika). 0');
  }
  {
    // Fotky v různých podobách
    const f = falesnyWeb({ produkty: [
      { productId: 1, productName: 'A', imgPath: '/images/a.jpg' },
      { productId: 2, productName: 'B', images: [{ url: '//cdn.rohlik.cz/b.jpg' }] },
      { productId: 3, productName: 'C', image: 'http://zle.cz/c.jpg' }] });
    const h = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'x' } });
    check('fotky: relativní cesta, objekt, http zahozeno', JSON.stringify(r.out.vyrobky.map(v => v.obrazek)),
      JSON.stringify(['https://cdn.rohlik.cz/images/a.jpg', 'https://cdn.rohlik.cz/b.jpg', null]));
    check('  když nějaká fotka je, detail se nevolá', f.log.some(x => /api\/v1\/products/.test(x.cesta)), false);
  }
  {
    const f = falesnyWeb({ produkty: [{ productId: 1, productName: 'A' }, { productId: 2, productName: 'B' }],
      detaily: [{ id: 2, name: 'B', images: ['/obr/b.png'] }] });
    const h = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'x' } });
    check('bez fotek: doplní se z detailu výrobků', JSON.stringify(r.out.vyrobky.map(v => v.obrazek)), JSON.stringify([null, 'https://cdn.rohlik.cz/obr/b.png']));
    check('  jedním voláním pro všechny', JSON.stringify(f.log.filter(x => /api\/v1\/products/.test(x.cesta)).length), '1');
    const f2 = falesnyWeb({ produkty: [{ productId: 1, productName: 'A' }] });
    const r2 = await build(f2, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } }).volej('GET /api/rohlik/hledat', { query: { q: 'x' } });
    check('  chyba detailu nevadí', r2.kod + ' ' + r2.out.vyrobky.length, '200 1');
  }
  {
    // Přihlášení přímo u Rohlíku má u košíku přednost před e-mailem a heslem
    const m = falesny({ nastroje: NASTROJE_A, kosik: () => ({ result: { content: [] } }) });
    const h = build(m, { env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    const r = await h.volej('POST /api/rohlik/kosik', { body: { polozky: [{ nazev: 'x', productId: 1, mnozstvi: 2 }] } });
    check('košík jde přes oficiální napojení', r.kod + ' ' + m.log.some(x => x.telo && x.telo.params && x.telo.params.name === 'add_items_to_cart') + ' ' + m.log.some(x => /login/.test(x.url)), '200 true false');
    const s = falesny({ nastroje: NASTROJE_A });
    const h2 = build(s, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    h2.state.rohlikOauth = { clientId: 'stary', redirect: 'http://localhost/callback' };
    const u = new URL((await h2.volej('POST /api/rohlik/prihlasit')).out.url);
    check('stará registrace se neposílá, udělá se nová', u.searchParams.get('client_id'), 'klient-1');
  }
  {
    // Hledání vrátí jen čísla výrobků → názvy a ceny se dočtou zvlášť, v pořadí Rohlíku
    const env = { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO };
    const jenId = { status: 200, data: { productIds: [22, 11], categories: [{ id: 9, name: 'Zelenina' }] } };
    const hledej = async f => { const h = build(f, { prihlasen: false, env }); return h.volej('GET /api/rohlik/hledat', { query: { q: 'hrášek' } }); };
    const a = await hledej(falesnyWeb({ hledani: jenId, karty: [
      { productId: 11, name: 'Hrášek B', prices: { originalPrice: 30 }, image: { path: '/b.jpg' } }, { productId: 22, name: 'Hrášek A', prices: { originalPrice: 40, salePrice: 35 }, image: { path: '/a.jpg' } }] }));
    check('jen čísla výrobků: doplní názvy a ceny, kategorie ne', JSON.stringify(a.out.vyrobky.map(v => [v.nazev, v.cena, v.obrazek])),
      JSON.stringify([['Hrášek A', 35, 'https://cdn.rohlik.cz/a.jpg'], ['Hrášek B', 30, 'https://cdn.rohlik.cz/b.jpg']]));
    const b = await hledej(falesnyWeb({ hledani: jenId, detaily: [{ id: 22, name: 'Hrášek A', images: ['/a.jpg'] }], ceny: [{ productId: 22, price: { amount: 41 } }] }));
    check('  bez karet: detail a ceny zvlášť', JSON.stringify(b.out.vyrobky.map(v => [v.nazev, v.cena])), '[["Hrášek A",41]]');
    const c = await hledej(falesnyWeb({ hledani: jenId }));
    check('  názvy se nenačtou: chyba, ne „nic se nenašlo"', c.kod + ' ' + c.out.error, '502 Rohlík našel výrobky, ale nevrátil jejich názvy.');
    const d = await hledej(falesnyWeb({ hledani: { status: 500, messages: [{ content: 'Interní chyba' }] } }));
    check('chyba uvnitř odpovědi 200 se ukáže', d.kod + ' ' + d.out.error, '502 Rohlík (hledání): HTTP 200 — Interní chyba');
    const e = await hledej(falesnyWeb({ hledani: { status: 200, data: { productList: [] } } }));
    check('opravdu nic: prázdný seznam', e.kod + ' ' + e.out.vyrobky.length, '200 0');
  }
  {
    // Rohlík chce u přihlášení bezpečnostní kontrolu: hledání jde dál, košík řekne důvod
    const env = { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO };
    const f = falesnyWeb({ hledaniVerejne: true, kontrola: true });
    const h = build(f, { prihlasen: false, env });
    h.state.rohlikWebCookies = { zarizeni: 'Z1' };
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'panko' } });
    check('hledání jde bez přihlášení', r.kod + ' ' + r.out.vyrobky.length + ' ' + f.log.filter(x => /login/.test(x.cesta)).length, '200 2 0');
    const k = await h.volej('POST /api/rohlik/kosik', { body: { polozky: [{ nazev: 'x', productId: 1, mnozstvi: 1 }] } });
    check('  košík: důvod od Rohlíku, jediný pokus o přihlášení', k.out.error + ' ' + f.log.filter(x => /login/.test(x.cesta)).length,
      'Rohlík (přihlášení): HTTP 403 — Bezpečnostní kontrolu se nepodařilo dokončit. Zkuste to prosím znovu. 1');
    check('  a appka má nabídnout přihlášení u Rohlíku', k.out.prihlaseni, true);
    // Po nasazení: uložené přihlášení pořád platí → znovu se nepřihlašuje
    const f2 = falesnyWeb();
    const a = build(f2, { prihlasen: false, env });
    const pol = { body: { polozky: [{ nazev: 'x', productId: 1, mnozstvi: 1 }] } };
    await a.volej('POST /api/rohlik/kosik', pol);
    const b = build(f2, { prihlasen: false, env });
    b.api.rohlikWebCookiesObnov({ ...a.state.rohlikWebCookies });
    const rb = await b.volej('POST /api/rohlik/kosik', pol);
    check('po restartu platí uložené přihlášení', rb.kod + ' ' + f2.log.filter(x => /login/.test(x.cesta)).length, '200 1');
  }
  {
    // Vypršelé přihlášení: jednou se přihlásí znovu a zkusí to zase
    const f = falesnyWeb({ vyprsiPo: 2 });
    const h = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    await h.volej('GET /api/rohlik/hledat', { query: { q: 'a' } });
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'b' } });
    check('po vypršení se přihlásí znovu', r.kod + ' ' + f.log.filter(x => /login/.test(x.cesta)).length, '200 2');
  }
  {
    // Odmítne se stará relace, ne heslo → jednou načisto
    const f = falesnyWeb({ staraRelace: true });
    const h = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    h.state.rohlikWebCookies = { PHPSESSIONID: 'stara' };
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'x' } });
    check('stará relace: přihlásí se načisto', r.kod + ' ' + f.log.filter(x => /login/.test(x.cesta)).length, '200 2');
    const f2 = falesnyWeb({ spatneHeslo: true });
    const h2 = build(f2, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    h2.state.rohlikWebCookies = { zarizeni: 'Z1' };
    await Promise.all(['a', 'b'].map(q => h2.volej('GET /api/rohlik/hledat', { query: { q } })));
    check('  odmítne i to: nejvýš dva pokusy, cookie zařízení zůstane', f2.log.filter(x => /login/.test(x.cesta)).length + ' ' + JSON.stringify(h2.state.rohlikWebCookies), '2 {"zarizeni":"Z1"}');
  }
  {
    const f = falesnyWeb({ spatneHeslo: true });
    const h = build(f, { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'x' } });
    check('odmítnuté přihlášení: co řekl Rohlík', /^Rohlík \(přihlášení\): HTTP 401 — Neplatný e-mail/.test(r.out.error), true);
    check('  bez e-mailu a hesla', r.out.error.includes(EMAIL) || r.out.error.includes(HESLO), false);
    await h.volej('GET /api/rohlik/hledat', { query: { q: 'y' } });
    h.api.rohlikNauc([{ surovina: 'mléko', vyrobek: 'Olma mléko' }]);
    await h.api.rohlikNaucenoVyres();
    check('  hned se neopakuje, ani na pozadí', f.log.filter(x => /login/.test(x.cesta)).length, 1);
    const d = JSON.stringify((await h.volej('GET /api/rohlik/diagnostika')).out);
    check('  diagnostika má odpověď webu', /přihlášení/.test(d) && /"web"/.test(d), true);
    check('  e-mail ani heslo v diagnostice nejsou', d.includes(EMAIL) || d.includes(HESLO), false);
  }
  {
    const h = build(falesnyWeb({ html: true }), { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    const r = await h.volej('GET /api/rohlik/hledat', { query: { q: 'x' } });
    check('Cloudflare stránka = blokace serveru', r.out.error, 'Rohlík blokuje přístup ze serveru (ochrana proti robotům).');
  }
  {
    const h = build(falesnyWeb({ kosikChyba: true }), { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    const r = await h.volej('POST /api/rohlik/kosik', { body: { polozky: [{ nazev: 'mléko', productId: 1, mnozstvi: 1 }] } });
    check('chyba košíku se ukáže', /Produkt není skladem/.test(r.out.error || ''), true);
  }
  {
    const h = build(falesnyWeb(), { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL } });
    check('bez hesla web vypnutý', h.api.rohlikPayload().prihlaseno, false);
  }
  check('heslo z env se nikam nepíše', /(addLog|console\.\w+)\([^)]*ROHLIK_(HESLO|EMAIL)/.test(SRC), false);

  nadpis('Naučené z objednávky');
  {
    const f = falesny({ nastroje: NASTROJE_A, hledani: a => ({ result: VYSLEDEK_A }) });
    const h = build(f);
    h.state.rohlikVyber.cottage = { productId: 5, nazev: 'X' };
    const r = await h.volej('POST /api/rohlik/nauc', { body: { polozky: [
      { surovina: 'Mléko', vyrobek: 'Kunín Mléko polotučné 1,5 %' },
      { surovina: 'Mozzarella', vyrobek: 'Miil Mozzarella light' },
      { surovina: 'Cottage', vyrobek: 'Miil Cottage sýr' },
      { surovina: '', vyrobek: 'nic' }] } });
    check('naučí, už vybrané a prázdné přeskočí', r.out.nauceno, 2);
    check('přesná shoda názvu (mezery a velikost nevadí) → víme', JSON.stringify([h.state.rohlikVyber.mleko.productId, h.state.rohlikVyber.mleko.text]), JSON.stringify([1349777, 'Mléko']));
    check('  nenalezené čeká na příště', r.out.vyreseno + ' ' + Object.keys(h.state.rohlikNauceno).join(), '1 mozzarella');
    check('  vybrané se nepřepíše', h.state.rohlikVyber.cottage.productId, 5);
    const fb = falesny({ nastroje: NASTROJE_A, hledani: () => ({ result: VYSLEDEK_A }) });
    const b = build(fb, { prihlasen: false });
    await b.volej('POST /api/rohlik/nauc', { body: { polozky: [{ surovina: 'Mléko', vyrobek: 'Kunín Mléko polotučné 1,5%' }] } });
    check('bez přihlášení jen uloží, na Rohlík nesahá', Object.keys(b.state.rohlikVyber).length + ' ' + Object.keys(b.state.rohlikNauceno).join() + ' ' + fb.log.length, '0 mleko 0');
    const c = build(falesny({ nastroje: NASTROJE_A, hledani: () => ({ result: VYSLEDEK_A }) }), { prihlasen: false });
    await c.volej('POST /api/rohlik/nauceno/restore', { body: { nauceno: b.state.rohlikNauceno } });
    check('záloha', JSON.stringify(c.state.rohlikNauceno), JSON.stringify(b.state.rohlikNauceno));
    check('v záloze i snapshotu', SRC.includes("'/api/rohlik/nauceno/restore',") && SRC.includes("'/api/rohlik/nauceno/restore': { nauceno: state.rohlikNauceno }"), true);
  }

  nadpis('Vyprodané výrobky');
  {
    const h = build(falesnyWeb({ vyprodane: [14] }), { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    h.state.nakup.push({ id: 'n_v0000001', text: 'Vejce', t: 1, vyber: { productId: 14, nazev: 'Vejce M' } }, { id: 'n_v0000002', text: 'Mléko', t: 2 });
    const r = await h.volej('POST /api/rohlik/kosik', { body: { polozky: [
      { nakupId: 'n_v0000001', productId: 14, nazev: 'Vejce M', mnozstvi: 1 }, { nakupId: 'n_v0000002', productId: 1349777, nazev: 'Kunín Mléko', mnozstvi: 1 }] } });
    check('vyprodaná se přeskočí, ostatní se přidají', r.kod + ' ' + r.out.pridano + ' ' + JSON.stringify(r.out.nedostupne), '200 1 [{"nakupId":"n_v0000001","nazev":"Vejce M"}]');
    check('  vyprodaná zůstane na seznamu bez výběru, s poznámkou', JSON.stringify(h.state.nakup.map(x => [x.id, x.vyprodano, x.vyber || null])), JSON.stringify([['n_v0000001', 'Vejce M', null]]));
    check('  vyprodaná se nezapamatuje, přidaná ano', !!h.state.rohlikVyber.vejce + ' ' + !!h.state.rohlikVyber.mleko, 'false true');
    const v = build(falesnyWeb({ vyprodane: [14] }), { prihlasen: false, env: { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO } });
    v.state.nakup.push({ id: 'n_v0000003', text: 'Vejce', t: 1 });
    const r2 = await v.volej('POST /api/rohlik/kosik', { body: { polozky: [{ nakupId: 'n_v0000003', productId: 14, nazev: 'Vejce M', mnozstvi: 1 }] } });
    check('  jen vyprodané: nic se nepřidá, bez chyby', r2.kod + ' ' + r2.out.pridano + ' ' + r2.out.nedostupne.length, '200 0 1');
  }

  nadpis('Košík: oficiální server s e-mailem a heslem');
  const ENV = { ROHLIK_EMAIL: EMAIL, ROHLIK_HESLO: HESLO };
  const DVE = () => ({ body: { polozky: [{ nakupId: 'n1', nazev: 'Mléko', productId: 11, mnozstvi: 2 }, { nakupId: 'n2', nazev: 'Chléb', productId: 22, mnozstvi: 1 }] } });
  const seznam = h => h.state.nakup.push({ id: 'n1', text: 'mléko' }, { id: 'n2', text: 'chleba' });
  {
    const kosik = a => ({ result: { content: [{ type: 'text', text: JSON.stringify(a.items ? { ok: true } : { items: { 11: { productId: 11 } } }) }] } });
    const f = falesny({ nastroje: NASTROJE_A, hlavicky: true, kosik });
    const h = build(f, { prihlasen: false, env: ENV }); seznam(h);
    const r = await h.volej('POST /api/rohlik/kosik', DVE());
    check('přidá se bez přihlašování na webu', r.kod + ' ' + f.log.some(x => /login/.test(x.url)), '200 false');
    check('  co v košíku není, zůstane na seznamu', r.out.pridano + ' ' + h.state.nakup.map(x => x.id + ':' + x.vyprodano).join(), '1 n2:Chléb');
    const d = JSON.stringify((await h.volej('GET /api/rohlik/diagnostika')).out);
    check('  údaje nejsou v diagnostice', d.includes(EMAIL) || d.includes(HESLO), false);
    const c = falesny({ nastroje: NASTROJE_A, hlavicky: true, kosik: () => ({ result: { isError: true, content: [{ type: 'text', text: 'Něco selhalo' }] } }) });
    const r2 = await build(c, { prihlasen: false, env: ENV }).volej('POST /api/rohlik/kosik', DVE());
    check('nejistá chyba se na webu neopakuje (nic dvakrát)', r2.out.error + ' ' + c.log.some(x => /v2\/cart/.test(x.url)), 'Rohlík: Něco selhalo false');
    const w = falesnyWeb();
    const hw = build(w, { prihlasen: false, env: ENV });
    const r3 = await hw.volej('POST /api/rohlik/kosik', DVE());
    await hw.volej('POST /api/rohlik/kosik', DVE());
    check('odmítnuté hlavičky → web, a půl hodiny se nezkouší', r3.kod + ' ' + w.log.filter(x => x.cesta === '/mcp').length, '200 1');
  }

  nadpis('Košík: úloha v Claude');
  {
    const env = { ...ENV, ROHLIK_ULOHA_URL: 'https://api.anthropic.com/v1/claude_code/routines/trig_01abc/fire', ROHLIK_ULOHA_KLIC: 'sk-ant-oat01-TAJNY' };
    const f = falesnyWeb({ kontrola: true, uloha: 200 });
    const h = build(f, { prihlasen: false, env }); seznam(h);
    const r = await h.volej('POST /api/rohlik/kosik', DVE());
    const fire = () => f.log.filter(x => x.cesta === 'FIRE');
    check('odmítnuté přihlášení → košík dostane úloha', r.kod + ' ' + r.out.uloha + ' ' + r.out.pocet + ' ' + fire().length, '200 true 2 1');
    check('  s tokenem', fire()[0].hlavicky.Authorization, 'Bearer sk-ant-oat01-TAJNY');
    const p = JSON.parse(fire()[0].telo.text);
    check('  výrobky a množství, bez e-mailu a hesla', JSON.stringify(p.polozky) + (JSON.stringify(p).includes(EMAIL) || JSON.stringify(p).includes(HESLO)),
      JSON.stringify([{ productId: 11, nazev: 'Mléko', mnozstvi: 2 }, { productId: 22, nazev: 'Chléb', mnozstvi: 1 }]) + 'false');
    check('  klíč úlohy nejde do appky', JSON.stringify([r.out, h.zpravy]).includes(p.klic), false);
    check('  seznam zatím zůstává', h.state.nakup.length, 2);
    check('druhé klepnutí nespustí druhou', (await h.volej('POST /api/rohlik/kosik', DVE())).kod + ' ' + fire().length, '409 1');
    const hlas = (t, kde = h) => kde.volej('POST /api/rohlik/uloha', { body: { id: p.id, klic: p.klic, ...t } });
    check('hlášení se špatným klíčem', (await hlas({ klic: 'x', pridano: [11] })).kod + ' ' + (await hlas({ klic: 'x'.repeat(p.klic.length), pridano: [11] })).kod, '401 401');
    const o = await hlas({ pridano: [11, 999], nepridano: [{ productId: 22, duvod: 'vyprodano' }] });
    check('hlášení: přidané pryč, vyprodané zůstane, cizí se nepočítá', o.out.pridano + ' ' + h.state.nakup.map(x => x.id + ':' + x.vyprodano).join(), '1 n2:Chléb');
    check('  podruhé nejde', (await hlas({ pridano: [22] })).kod, 409);
    check('  a dá se poslat znovu', h.api.rohlikPayload().uloha.stav, 'hotovo');

    const f4 = falesnyWeb({ kontrola: true, uloha: 401 });
    const h4 = build(f4, { prihlasen: false, env }); seznam(h4);
    const r4 = await h4.volej('POST /api/rohlik/kosik', DVE());
    check('úloha se nespustí: chyba a kopie pro Claude', [r4.kod, r4.out.error, r4.out.prihlaseni, h4.state.rohlikUloha].join('|'), '502|Úlohu v Claude se nepodařilo spustit.|true|');

    const f5 = falesnyWeb({ kontrolaPo: 1, uloha: 200 });
    const h5 = build(f5, { prihlasen: false, env }); seznam(h5);
    await h5.volej('POST /api/rohlik/kosik', DVE());
    const p5 = JSON.parse(f5.log.find(x => x.cesta === 'FIRE').telo.text);
    check('přihlášení spadlo uprostřed: úloha dostane jen zbytek', p5.polozky.map(x => x.productId).join() + ' ' + h5.state.nakup.map(x => x.id).join(), '22 n2');
    h5.state.rohlikUloha.od -= 21 * 60000;
    h5.api.rohlikUlohaHlidej();
    check('bez hlášení do 20 min: konec čekání', h5.state.rohlikUloha.stav, 'chyba');
    check('adresa mimo Anthropic se nepoužije', (await build(falesnyWeb(), { prihlasen: false, env: { ...env, ROHLIK_ULOHA_URL: 'https://zle.cz/fire' } }).volej('GET /api/rohlik/diagnostika')).out.uloha.zapnuta, false);
  }

  check('tokeny se nikde nepíšou do logu', /addLog\([^)]*rohlikOauth|console\.\w+\([^)]*rohlikOauth/.test(SRC), false);
  check('objednávka (checkout/order) se v kódu nevolá', /tools\/call[^\n]*(checkout|submit|order)/i.test(CODE), false);
  konec();
})();
