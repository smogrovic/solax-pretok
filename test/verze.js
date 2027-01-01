// Otisk verze: SHA-256 obsahu index.html (12 znaků), vložený do stránky a na /version.json.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { between, suite } = require('./zdroj');
const { check, konec } = suite('verze');

const CODE = between('// ---------- Otisk verze', "app.use(express.static(");
const routy = {};
new Function('require', 'crypto', 'path', '__dirname', 'app', 'console', CODE)(
  require, crypto, path, path.join(__dirname, '..'), { get: (c, f) => { for (const x of [].concat(c)) routy[x] = f; } }, console);
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const otisk = crypto.createHash('sha256').update(html).digest('hex').slice(0, 12);
const volej = cesta => {
  const r = { h: {}, telo: null, typ: null };
  const res = { setHeader: (k, v) => { r.h[k] = v; }, type: t => { r.typ = t; return res; }, send: t => { r.telo = t; }, json: t => { r.telo = t; } };
  routy[cesta]({ get: () => undefined }, res, () => { r.dal = true; });
  return r;
};
const v = volej('/version.json');
check('version.json: 12 znaků SHA-256 obsahu stránky', JSON.stringify(v.telo), JSON.stringify({ build: otisk }));
check('  bez cache', v.h['Cache-Control'], 'no-cache, no-store, must-revalidate');
const s = volej('/');
check('stránka má otisk v hlavičce', s.telo.includes(`<script>window.APP_BUILD = "${otisk}";</script>\n</head>`), true);
// Vynechané jsou jen komentáře: skript má tytéž tokeny (acorn, když je po ruce) a jde přeložit
const bez = s.telo.replace(`<script>window.APP_BUILD = "${otisk}";</script>\n`, '');
const skript = t => [...t.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n;\n');
new (require('vm').Script)(skript(bez));
let acorn = null;
for (const c of ['acorn', '/opt/node-tools/node_modules/acorn']) try { acorn = acorn || require(c); } catch {}
if (acorn) {
  const tok = t => [...acorn.tokenizer(skript(t), { ecmaVersion: 'latest' })].map(k => k.type.label + ':' + (k.value && k.value.pattern !== undefined ? k.value.pattern + '/' + k.value.flags : k.value));
  const a = tok(html), b = tok(bez);
  check('  zmenšený skript má stejné tokeny', a.length === b.length && a.every((x, i) => x === b[i]), true);
}
const znacky = t => t.replace(/<(script|style)>[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, '');
check('  HTML beze změny (jen bez komentářů)', znacky(bez) === znacky(html), true);
check('  a je menší', bez.length < html.length * 0.9, true);
const zl = require('zlib');
const zab = ae => { const r = { h: {} }; const res = { setHeader: (k, v) => { r.h[k] = v; }, type: () => res, send: t => { r.telo = t; } }; routy['/']({ get: k => (k === 'Accept-Encoding' ? ae : undefined) }, res, () => {}); return r; };
const br = zab('gzip, deflate, br'), gz = zab('gzip');
check('  brotli i gzip dají tutéž stránku', br.h['Content-Encoding'] + ' ' + gz.h['Content-Encoding'] + ' ' + (zl.brotliDecompressSync(br.telo).toString() === s.telo && zl.gunzipSync(gz.telo).toString() === s.telo), 'br gzip true');
check('  brotli pod 200 kB (' + Math.round(br.telo.length / 1000) + ')', br.telo.length < 200000, true);
// Stránka se smí uložit, ale pokaždé se ověří (304 beze změny); otisk = ETag,
// takže po nasazení přijde nová. no-store by ji stahoval celou při každém otevření.
check('  ověřit při každém otevření, html', [s.h['Cache-Control'], s.typ].join(' '), 'no-cache html');
check('  ETag = otisk verze', s.h.ETag, `"${otisk}"`);
check('  hlavička pro service worker (pozná stránku appky)', s.h['X-Appka-Build'], otisk);
check('/index.html taky', volej('/index.html').telo === s.telo, true);
check('otisk se mění jen se stránkou', crypto.createHash('sha256').update(html + ' ').digest('hex').slice(0, 12) !== otisk, true);
konec();
