// Ověření: čtení stavu Shelly — když staré API tvrdí offline nebo „device_not_found",
// rozhodne API v2 (dávka až 10 zařízení, nejvýš jednou za minutu).
const { between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('Shelly: staré API + v2');
const CODE = between('const SHELLY_V2_MS = 60000;', '// Shelly PM: okamžitý příkon');

function build({ stare, v2 }) {
  const dotazy = [], problemy = new Map();
  const DEVICES = Object.fromEntries([...Array(11)].map((_, i) => ['r' + i, { deviceId: 'd' + i, serverUri: 's.cz' }]));
  const fetch = async (u, o) => {
    if (u.includes('/v2/')) { const ids = JSON.parse(o.body).ids; dotazy.push('v2:' + ids.length); return v2(ids); }
    dotazy.push('stare');
    return stare(new URLSearchParams(o.body).get('id'));
  };
  const api = new Function('DEVICES', 'TEMP_SENSORS', 'SHELLY_AUTH_KEY', 'SHELLY_SERVER_URI', 'shellyHost', 'shellyQueued', 'fetch', 'shellyCache', 'CACHE_TTL_MS',
    'problem', 'problemOk', 'shellyNazev', 'shellyProblemStavu', CODE + '; return { fetchShellyStatus, shellyZapomen };')(
    DEVICES, { miky: { deviceId: 'm', serverUri: 's.cz' } }, 'k', 's.cz', u => u, f => f(), fetch, new Map(), 0,
    (k, i) => problemy.set(k, i), k => problemy.delete(k), id => id, (s, id, http) => problemy.set('shelly-stav:' + id, http));
  return { ...api, dotazy, problemy };
}
const J = (o, status = 200) => new Response(typeof o === 'string' ? o : JSON.stringify(o), { status });
const st = (online, output) => J({ isok: true, data: { online, device_status: { 'switch:0': { output, apower: 5 } } } });
const v2st = (online, output) => ids => J(ids.map(id => ({ id, online, status: { 'switch:0': { output, apower: 7 }, 'temperature:0': { tC: 21 } } })));

(async () => {
  nadpis('1) Staré API funguje');
  let h = build({ stare: () => st(true, true), v2: v2st(1, false) });
  let s = await h.fetchShellyStatus('s.cz', 'd1');
  check('bere se staré, v2 se neptá', s.isOn + ' ' + h.dotazy.join(), 'true stare');
  h.problemy.set('shelly-offline:d1', {});
  await h.fetchShellyStatus('s.cz', 'd1');
  check('zase online i podle starého API → výpadek vyřešen', h.problemy.has('shelly-offline:d1'), false);

  nadpis('2) Staré tvrdí offline, v2 online');
  h = build({ stare: () => st(false, true), v2: v2st(1, false) });
  s = await h.fetchShellyStatus('s.cz', 'd1');
  check('platí v2', s.online + ' ' + s.isOn, 'true false');
  await h.fetchShellyStatus('s.cz', 'd2'); await h.fetchShellyStatus('s.cz', 'm');
  check('všech 12 zařízení na dva dotazy', h.dotazy.filter(d => d !== 'stare').join(), 'v2:10,v2:2');
  h.shellyZapomen('d1');
  await h.fetchShellyStatus('s.cz', 'd1');
  check('po přepnutí se v2 čte znovu', h.dotazy.filter(d => d !== 'stare').length, 4);

  nadpis('3) device_not_found, v2 zařízení zná');
  h = build({ stare: () => J({ isok: false, errors: { device_not_found: 'x' } }, 400), v2: v2st(true, true) });
  s = await h.fetchShellyStatus('s.cz', 'm');
  check('teplota z v2, žádný problém', s.tempC + ' ' + h.problemy.size, '21 0');

  nadpis('4) Opravdu offline / v2 nejde');
  h = build({ stare: () => st(false, true), v2: v2st(0, true) });
  s = await h.fetchShellyStatus('s.cz', 'd1');
  check('zůstane offline', s.online, false);
  check('  a log řekne, co tvrdí obě API', h.problemy.get('shelly-offline:d1').odpoved, 'staré API: online=false; v2: online=false');
  h = build({ stare: () => J('x', 401), v2: () => J('nope', 401) });
  let e = null; try { await h.fetchShellyStatus('s.cz', 'd1'); } catch (x) { e = x; }
  check('obě selžou → chyba', e && e.message, 'Shelly API HTTP 401');
  check('  v logu i odpověď v2', /v2: HTTP 401 nope/.test(h.problemy.get('shelly-offline:d1').odpoved), true);
  h = build({ stare: () => J('', 429), v2: v2st(1, true) });
  e = null; try { await h.fetchShellyStatus('s.cz', 'd1'); } catch (x) { e = x; }
  check('429 se propustí a v2 se nezatěžuje', e.status + ' ' + h.dotazy.join(), '429 stare');
  konec();
})();
