// Pohyb na kamerách, když jsme pryč: co je pohyb, co ne, a kdo snímky smí vidět.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('pohyb na kamerách');
const jpeg = require('jpeg-js');
const W = 640, HH = 360;
let seed = 7; const sum = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff - 0.5) * 8; };
// Snímek: zahrada s přechodem jasu; osoba = tmavý obdélník 34×80 px
function snimek({ osoba = null, svetlo = 1, cb = false, strom = 0, stin = null } = {}) {
  const data = Buffer.alloc(W * HH * 4);
  for (let y = 0; y < HH; y++) for (let x = 0; x < W; x++) {
    let c = [90 + y / 6, 120 + y / 8, 80 + y / 9];
    if (x < 120 && y < 140) c = c.map(v => v + strom * ((x >> 4) % 2 ? 1 : -1));
    if (stin && x > stin[0] && x < stin[0] + 200 && y > 150) c = c.map(v => v * 0.6);
    if (osoba && Math.abs(x - osoba[0]) < 17 && Math.abs(y - osoba[1]) < 40) c = [30, 32, 45];
    if (cb) { const g = (c[0] + c[1] + c[2]) / 3; c = [g, g, g]; }
    const i = (y * W + x) * 4, s = sum();
    for (let k = 0; k < 3; k++) data[i + k] = Math.max(0, Math.min(255, c[k] * svetlo + s));
    data[i + 3] = 255;
  }
  return jpeg.encode({ data, width: W, height: HH }, 80).data;
}
function build(pryc = true) {
  const h = { push: [], routy: {}, pryc, chci: new Map() };
  h.api = new Function('awayActive', 'kameryZive', 'kamerySeznam', 'kameryZajem', 'kameryPoradi', 'kameryProbud', 'broadcast', 'sendPushToAll', 'fmtPragueTime', 'app', 'kameryDivakOk',
    'kameryZapocti', 'KAMERY_KLIC', 'scheduleEvery', 'setTimeout', 'require',
    'const PARK_SLOUPCU = 32, PARK_RADKU = 18;' + fn('function krytRozbal(') + fn('function parkMrizka(') + fn('function mrizkaCernobila(')
    + between('// ---------- Pohyb na kamerách', '// ---------- Log problémů: co zrovna nejde') + '\nreturn { pohybSnimek, pohybTik, udalosti: () => pohybUdalosti };')(
    () => h.pryc, () => true, [{ id: '1', nazev: 'Vchod', stav: 'ok' }, { id: '2', nazev: 'Zadek', stav: 'mimo' }], h.chci, 0, () => {}, () => {},
    async (t, x, o) => { h.push.push([t, x, o.kam].join('|')); }, () => '14:32', { get: (c, f) => { h.routy[c] = f; } }, (q, r) => (q.rodic ? true : (r.status(403).json({}), false)),
    () => {}, '', () => {}, () => {}, require);
  h.t = 1e12;
  h.dej = (o, za = 8000) => h.api.pohybSnimek('1', snimek(o), h.t += za);
  for (let i = 0; i < 8; i++) h.dej({});
  return h;
}
nadpis('1) Kdy hlásit');
{
  const h = build();
  check('prázdný dvorek nic', h.push.length, 0);
  h.dej({ osoba: [200, 220] });
  check('jeden snímek nestačí', h.push.length, 0);
  h.dej({ osoba: [270, 220] }, 1500);
  check('člověk, který jde → notifikace', h.push.join(), '📷 Pohyb na kameře|Vchod v 14:32, když nejste doma.|pohybKarta');
  h.dej({ osoba: [340, 220] }, 1500); h.dej({ osoba: [410, 220] }, 1500);
  check('  nejvýš tři snímky', h.api.udalosti()[0].snimky.length, 3);
  h.dej({}); h.dej({ osoba: [200, 220] }); h.dej({ osoba: [270, 220] }, 1500);
  check('do 5 minut znovu ne', h.push.length, 1);
  h.t += 5 * 60000; h.dej({}); h.dej({ osoba: [200, 220] }); h.dej({ osoba: [270, 220] }, 1500);
  check('  po 5 minutách ano', h.push.length, 2);
}
nadpis('2) Kdy ne');
{
  let h = build(); for (const s of [0.7, 0.7, 1.2, 1.2, 0.8, 1]) h.dej({ svetlo: s }, 1500);
  check('mrak a slunce přes celý obraz', h.push.length, 0);
  h = build(); for (let i = 0; i < 6; i++) h.dej({ cb: true }, 1500);
  check('kamera se přepne na noc', h.push.length, 0);
  h = build(); for (let i = 0; i < 20; i++) h.dej({ osoba: [400, 200] }, 1500);
  check('odložená věc, která se nehýbe', h.push.length, 0);
  h = build(); for (let i = 0; i < 8; i++) h.dej({ stin: [200, 0] }, 1500);
  check('stín, který se objeví a stojí', h.push.length, 0);
  h = build(); for (let i = 0; i < 30; i++) h.dej({ strom: 6 + (i % 5) * 3 * (i % 2 ? 1 : -1) }, 4000);
  check('větve ve větru', h.push.length, 0);
  h = build(false); h.dej({ osoba: [200, 220] }); h.dej({ osoba: [270, 220] }, 1500);
  check('jsme doma: nic', h.push.length, 0);
  h.api.pohybTik(h.t); check('  a kamery se kvůli tomu nečtou', h.chci.size, 0);
  h.pryc = true; h.api.pohybTik(h.t); check('pryč: jen zapnuté kamery', [...h.chci.keys()].join(), '1');
}
nadpis('3) Kdo snímky vidí');
{
  const h = build(); h.dej({ osoba: [200, 220] }); const u = h.dej({ osoba: [270, 220] }, 1500);
  const volej = (c, q) => { const o = { kod: 200 }; const r = { status: k => { o.kod = k; return r; }, json: v => { o.j = v; }, send: b => { o.b = b; }, setHeader() {} }; h.routy[c](q, r); return o; };
  check('cizí 403', volej('/api/kamery/pohyb', {}).kod + ' ' + volej('/api/kamery/pohyb/snimek', { query: { id: u.id } }).kod, '403 403');
  const l = volej('/api/kamery/pohyb', { rodic: true }).j.udalosti;
  check('rodič: seznam bez obrazů', l.length + ' ' + l[0].kamera + ' ' + JSON.stringify(l).includes('jpeg'), '1 Vchod false');
  check('  a snímek', volej('/api/kamery/pohyb/snimek', { rodic: true, query: { id: u.id, n: '1' } }).b.length > 1000, true);
  check('  neznámý 404', volej('/api/kamery/pohyb/snimek', { rodic: true, query: { id: 'p0' } }).kod, 404);
}
konec();
