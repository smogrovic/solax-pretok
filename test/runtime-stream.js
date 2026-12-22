// Ostrý běh: živý stream a stránka zabalené gzipem — stav i další zprávy musí přijít HNED
// (ne až se naplní buffer), ?gz=0 je bez balení a stránka beze změny vrátí 304.
const path = require('path'), http = require('http'), zlib = require('zlib');
const { fork } = require('child_process');
const { suite } = require('./zdroj');
const { check, nadpis, konec } = suite('zabalený stream');
const PORT = 3997;
const p = fork(path.join(__dirname, '..', 'server.js'), [], { silent: true, env: { ...process.env, PORT, UPSTASH_REDIS_REST_URL: '',
  SOLAX_TOKEN_ID: '', SHELLY_AUTH_KEY: '', OWM_API_KEY: '', PANASONIC_USER: '' } });
const pauza = ms => new Promise(ok => setTimeout(ok, ms));
const get = (cesta, headers = {}, body = null) => new Promise((ok, zle) => {
  const r = http.request({ host: '127.0.0.1', port: PORT, path: cesta, method: body ? 'POST' : 'GET',
    headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) } }, res => {
    const c = []; res.on('data', d => c.push(d)); res.on('end', () => ok({ kod: res.statusCode, h: res.headers, b: Buffer.concat(c) }));
  });
  r.on('error', zle); r.end(body ? JSON.stringify(body) : undefined);
});
function stream(cesta, headers) {
  const s = { text: '', bajtu: 0, h: {} };
  s.req = http.get({ host: '127.0.0.1', port: PORT, path: cesta, headers }, res => {
    s.h = res.headers;
    res.on('data', d => { s.bajtu += d.length; });
    const t = res.headers['content-encoding'] === 'gzip' ? res.pipe(zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH })) : res;
    t.on('data', d => { s.text += d; }); t.on('error', () => {});
  });
  s.req.on('error', () => {});
  return s;
}
const ceka = async f => { for (let i = 0; i < 40 && !f(); i++) await pauza(50); return !!f(); };

(async () => {
  for (let i = 0; i < 80; i++) { try { if ((await get('/healthz')).kod === 200) break; } catch {} await pauza(250); }
  nadpis('Stream');
  const a = stream('/api/stream', { 'Accept-Encoding': 'gzip, br' }), b = stream('/api/stream?gz=0', { 'Accept-Encoding': 'gzip' });
  check('celý stav přijde hned', await ceka(() => /^event: snapshot\ndata: .*\n\n/.test(a.text)), true);
  check('  zabalený', a.h['content-encoding'], 'gzip');
  check('?gz=0 bez balení', (await ceka(() => b.text.includes('\n\n'))) + ' ' + b.h['content-encoding'], 'true undefined');
  check('  zabalený je aspoň 2× menší', a.bajtu * 2 < b.bajtu, true);
  const pred = a.text.length;
  await get('/api/pvdays/restore', {}, { pvDays: [{ d: '2026-08-30', fcAm: 20, fcPm: 22, actual: 21 }] });
  check('další zpráva přijde hned', await ceka(() => a.text.slice(pred).includes('event: pvDays') && a.text.endsWith('\n\n')), true);
  check('  i nezabalenému', await ceka(() => b.text.includes('event: pvDays')), true);
  a.req.destroy();
  await pauza(200);
  await get('/api/pvdays/restore', {}, { pvDays: [{ d: '2026-08-31', fcAm: 20, fcPm: 22, actual: 21 }] });
  check('po odpojení server běží dál', (await get('/healthz')).kod, 200);
  b.req.destroy();

  nadpis('Stránka');
  const z = await get('/', { 'Accept-Encoding': 'gzip' }), n = await get('/');
  check('zabalená je stejná', zlib.gunzipSync(z.b).equals(n.b), true);
  check('  a aspoň 3× menší', z.b.length * 3 < n.b.length, true);
  check('beze změny 304', (await get('/', { 'Accept-Encoding': 'gzip', 'If-None-Match': z.h.etag })).kod, 304);
  p.kill('SIGKILL');
  konec();
})().catch(e => { p.kill('SIGKILL'); console.error(e); process.exit(1); });
