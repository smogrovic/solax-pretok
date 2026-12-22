// Pračka a sušička (Shelly PM): spotřeba z počítadla energie v měřáku — první čtení
// jen nastaví výchozí stav, přírůstek jde do měsíce i dne, spadlé počítadlo
// (výměna měřáku) a nesmyslný skok se nepočítají, příkon jen z čerstvého čtení.
const { fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('pracky');

const CODE = [
  "const PRACKY = { pracka: { deviceId: 'a', nazev: 'Pračka' }, susicka: { deviceId: 'b', nazev: 'Sušička' } };",
  'const PRACKY_MAX_SKOK_WH = 60000;',
  fn('function prackyZapocti('),
  'const PRACKY_DNU = 400;',
  fn('function prackyW(')
].join('\n');

function build() {
  const state = { prackyCitac: {}, prackyDny: [], pracky: {} };
  const mesic = [];
  const api = new Function('state', 'recordMonth', 'pragueDateString', 'cerstve',
    CODE + '\n; return { prackyZapocti, prackyW };')(
    state, (k, wh, dt) => mesic.push([k, wh * dt]), t => new Date(t).toISOString().slice(0, 10), at => !!at && Date.now() - Date.parse(at) < 600000);
  return { state, mesic, api };
}

nadpis('Počítadlo');
{
  const { state, mesic, api } = build();
  const T = Date.UTC(2026, 11, 13, 10);
  check('první čtení jen nastaví výchozí stav', api.prackyZapocti('pracka', 120000, T) + ' ' + mesic.length + ' ' + state.prackyCitac.pracka, '0 0 120000');
  check('přírůstek do měsíce', api.prackyZapocti('pracka', 120850, T) + ' ' + JSON.stringify(mesic), '850 [["pracka",850]]');
  api.prackyZapocti('pracka', 121000, T + 3600000);
  check('  i do dne', JSON.stringify(state.prackyDny), '[{"d":"2026-12-13","pracka":1000,"susicka":0}]');
  check('spadlé počítadlo (výměna měřáku) → nic, nový výchozí stav', api.prackyZapocti('pracka', 500, T) + ' ' + state.prackyCitac.pracka, '0 500');
  check('nesmyslný skok → nic', api.prackyZapocti('pracka', 500 + 70000, T), 0);
  check('neznámé zařízení ani chybějící čtení nic nedělá', api.prackyZapocti('lednice', 5, T) + ' ' + api.prackyZapocti('susicka', null, T), '0 0');
  api.prackyZapocti('susicka', 10, T); api.prackyZapocti('susicka', 1210, T + 86400000);
  check('druhý den má vlastní řádek', state.prackyDny.map(r => r.d + ':' + r.pracka + '/' + r.susicka).join(' '), '2026-12-13:1000/0 2026-12-14:0/1200');
}

nadpis('Příkon teď');
{
  const { state, api } = build();
  check('bez čtení nevíme', api.prackyW(), 'null');
  state.pracky.pracka = { powerW: 1900, fetchedAt: new Date().toISOString() };
  state.pracky.susicka = { powerW: 700, fetchedAt: new Date(Date.now() - 3600000).toISOString() };
  check('jen čerstvé čtení', api.prackyW(), 1900);
  state.pracky.pracka.online = false;
  check('offline měřák = nevíme (cloud drží poslední hodnotu)', api.prackyW(), 'null');
}

konec();
