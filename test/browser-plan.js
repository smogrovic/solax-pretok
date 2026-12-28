// Karta „Co dům udělá“ (Dnes / Zítra, co už proběhlo) a podržení zařízení → proč běží.
const fs = require('fs');
const path = require('path');
let v = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const PRED = `
window.EventSource = class { constructor() { this.readyState = 1; } addEventListener() {} close() {} };
window.__volano = [];
window.fetch = async (u, i) => { window.__volano.push([String(u), i]); const p = /plan\\?den=(\\w+)/.exec(u);
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => (p ? window.__plan(p[1] === 'zitra') : {}) }; };
window.__plan = z => { const n = Date.now(), od = n - 12 * 3600000 + (z ? 86400000 : 0);
  return { zitra: z, od, do: od + 86400000, auto: true, pryc: false, volno: null, nt: [[0, 8], [9, 12]], polozky: z ? [{ t: od + 3600000, druh: 'cesta', nazev: 'Cesta do práce', text: '' }]
    : [{ t: n - 7200000, druh: 'tv', nazev: 'Televize Miky', text: 'zapnout' }, { t: n - 600000, do: n + 600000, druh: 'obeh', nazev: 'Oběhové čerpadlo', text: 'do 7:15' }, { t: n + 3600000, druh: 'voda', nazev: 'Teplá voda', text: '<b>na 45 °C</b>', cca: true }] }; };
`;
const DRIVER = `
const R = [];
const check = (n, got, want) => { const ok = String(got) === String(want);
  R.push((ok ? '  OK   ' : 'CHYBA  ') + n.padEnd(60) + ' → ' + got + (ok ? '' : '   (čekáno ' + want + ')')); };
const pauza = ms => new Promise(ok => setTimeout(ok, ms));
setTimeout(async () => {
 try {
  const id = x => document.getElementById(x), radky = () => [...document.querySelectorAll('.plan-radek b')].map(b => b.textContent).join(',');
  check('do načtení je karta schovaná', id('planKarta').hidden, true);
  planZitra = false; planVidet = true; planKdy = 0; planHlidej(); await pauza(50);
  check('dnes: co běží a co přijde', radky(), 'Oběhové čerpadlo,Teplá voda');
  check('  odhad má vlnovku', document.querySelectorAll('.plan-radek time')[1].textContent[0], '~');
  check('  text se nevkládá jako HTML', document.querySelectorAll('.plan-radek b').length, 2);
  const s = id('planOsa').getBoundingClientRect().width, k = id('planKarta').getBoundingClientRect().width;
  check('  osa přes celou kartu', s > k * 0.8, true);
  check('  značka teď uprostřed', Math.round(parseFloat(document.querySelector('.plan-ted').style.left)), 50);
  document.querySelector('.plan-vic').click();
  check('co už proběhlo se rozbalí', radky(), 'Televize Miky,Oběhové čerpadlo,Teplá voda');
  const n0 = window.__volano.length; planHlidej(); await pauza(20);
  check('do 5 minut se neptá znovu', window.__volano.length - n0, 0);
  id('planZitra').click(); await pauza(50);
  check('zítra', radky() + ' ' + document.querySelectorAll('.plan-ted').length, 'Cesta do práce 0');

  const T = Date.now(), iso = new Date(T).toISOString();
  renderDevice(devices.shelly, { online: true, isOn: true, fetchedAt: iso, proc: { on: true, od: T - 47 * 60000, duvod: 'přetok 2,4 kW', druh: 'auto' } });
  logEntries = [{ t: T - 47 * 60000, msg: 'Bojler: zapnuto (přetok 2,4 kW)' }, { t: T, msg: 'Bazén: vypnuto' }];
  const row = id('shellyLight').closest('.shelly-row'), pd = (typ, x) => row.dispatchEvent(new PointerEvent(typ, { bubbles: true, clientX: x || 5, clientY: 5 }));
  pd('pointerdown'); await pauza(200); pd('pointerup'); await pauza(500);
  check('krátké klepnutí nic', id('procOkno').hidden, true);
  pd('pointerdown'); pd('pointermove', 60); await pauza(700);
  check('posun prstu (listování) nic', id('procOkno').hidden, true);
  pd('pointerdown'); await pauza(700); pd('pointerup');
  check('podržení řekne proč', id('procOkno').hidden + ' ' + id('procDuvod').textContent, 'false Automatika: přetok 2,4 kW');
  check('  od kdy', /^Zapnuto od .+\\(47 min\\)$/.test(id('procStav').textContent), true);
  check('  a poslední změny jen toho zařízení', id('procLog').children.length, 1);
  id('procZavri').click();
  check('  zavře se', id('procOkno').hidden, true);
  const d = p => procText('obeh').duvod;
  renderDevice(devices.obeh, { online: true, isOn: false, fetchedAt: iso, proc: { on: false, od: T, duvod: null, druh: 'mimo' } });
  check('vypnuto časovačem v relé', d(), 'Vypnulo se samo časovačem v relé, nebo mimo appku.');
  renderDevice(devices.obeh, { online: true, isOn: true, fetchedAt: iso, proc: { on: false, od: T, duvod: 'x', druh: 'auto' } });
  check('důvod k jinému stavu se neukáže', d(), 'Kdy a proč se přepnulo, appka neví.');
  renderDevice(devices.obeh, { online: false, isOn: true, fetchedAt: iso });
  check('offline', procText('obeh').stav, 'Zařízení teď neodpovídá.');
  rezimApky = 'full'; rezimProfil = 'zuzka'; window.__volano.length = 0;
  await setDeviceState(devices.obeh, 'on');
  check('server ví, kdo zmáčkl tlačítko', window.__volano[0][1].headers['X-Kdo'], 'zuzka');
 } catch (e) { R.push('CHYBA  výjimka: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]); }
  const chyb = R.filter(r => r.startsWith('CHYBA')).length;
  const pre = document.createElement('pre'); pre.id = 'VYSLEDEK';
  pre.textContent = R.join('\\n') + '\\n\\n' + (chyb ? 'SELHALO — ' + chyb + ' chyb' : 'VŠE PROŠLO — ' + R.length + ' ok, 0 chyb (plán a proč)');
  document.body.appendChild(pre);
}, 700);
`;
v = v.replace('<head>', '<head><script>' + PRED + '<\/script>').replace('</body>', '<script>' + DRIVER + '<\/script></body>');
const out = path.join(process.env.TEST_OUT || '/tmp', 'plan.html');
fs.writeFileSync(out, v);
console.log(out);
