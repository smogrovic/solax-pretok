// Vzhled Obloha (Nastavení → Vzhled): karty jsou jinak poskládané, ale nic z ovládání nesmí zmizet.
// Pouští se na telefonu; iPad: OKNO=1180,820 sh test/browser-run.sh test/browser-obloha.js
const fs = require('fs');
const path = require('path');
const zdroj = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
let v = zdroj.replace("|| localStorage.getItem('vzhled')) === 'obloha'", "|| 'obloha') === 'obloha'");
if (v === zdroj) throw new Error('přepínač vzhledu v appce se jmenuje jinak');
// Každá stránka ze zdroje: která id v ní jsou
const stranky = {};
for (const kus of zdroj.split('<div class="slide').slice(1)) {
  const nazev = (/data-title="([^"]+)"/.exec(kus) || [])[1];
  if (nazev) stranky[nazev] = [...kus.split('<div class="kal-panel"')[0].matchAll(/<(?:button|input|select|textarea|canvas)[^>]*\sid="([^"]+)"/g)].map(m => m[1]);
}
const DRIVER = `
const R = [];
const check = (n, got, want) => { const ok = String(got) === String(want);
  R.push((ok ? '  OK   ' : 'CHYBA  ') + n.padEnd(60) + ' → ' + got + (ok ? '' : '   (čekáno ' + want + ')')); };
const pauza = ms => new Promise(ok => setTimeout(ok, ms));
const poslano = [];
window.fetch = async (u, i) => { if (i && i.method === 'POST') poslano.push(String(u) + ' ' + (i.body || '')); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }; };
setTimeout(async () => {
 try {
  const id = x => document.getElementById(x), iso = new Date().toISOString(), siroko = innerWidth >= 1000;
  check('nový vzhled je zapnutý', document.documentElement.dataset.vzhled, 'obloha');
  document.body.classList.remove('locked');
  if (!kalPanelEl.hidden) kalOtevri(false);
  const S = ${JSON.stringify(stranky)};
  for (const [stranka, ids] of Object.entries(S)) {
    const slide = [...document.querySelectorAll('.slide')].find(s => s.dataset.title === stranka);
    check(stranka + ': všechno ovládání zůstalo na stránce', ids.filter(x => !slide.querySelector('#' + x)).join(', ') || 'nic nechybí', 'nic nechybí');
  }
  check('každá stránka má hlavní větu', [...document.querySelectorAll('.slide .ob-hl b')].every(b => b.textContent.length > 2), true);
  check('sloupce jen na iPadu', !!document.querySelector('.ob-sl'), siroko);
  check('na iPadu je vidět jedna stránka', viditelnychStranek(), 1);

  R.push('\\nPřepínač místo ON / OFF');
  renderDevice(devices.shelly, { online: true, isOn: false, powerW: 0, fetchedAt: iso });
  const stred = el => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); };
  { const l = [...sliderWrap.querySelectorAll('.slide:not([hidden])')]; sliderWrap.style.scrollBehavior = 'auto'; sliderWrap.style.scrollSnapType = 'none'; sliderWrap.scrollLeft = l.findIndex(s => s.dataset.title === 'Ovládání') * sirkaStranky(); } await pauza(700);
  id('pripPlovouci').style.display = 'none';
  const par = id('onBtn').parentElement;
  check('vypnutý: pod prstem je Zapnout', stred(par) === id('onBtn'), true);
  renderDevice(devices.shelly, { online: true, isOn: true, powerW: 900, fetchedAt: iso });
  check('zapnutý: pod prstem je Vypnout', stred(par) === id('offBtn'), true);
  renderDevice(devices.shelly, { online: false, isOn: true, fetchedAt: iso });
  check('když se neví, jdou obě', [id('onBtn'), id('offBtn')].every(b => stred(b) === b), true);
  renderDevice(devices.lightDole, { online: true, isOn: false, fetchedAt: iso });
  check('světlo: celá dlaždice rozsvítí', stred(id('lightDoleOnBtn').closest('.light-cell')) === id('lightDoleOnBtn'), true);
  renderDevice(devices.shelly, { online: true, isOn: true, powerW: 900, fetchedAt: iso });
  procOtevri('shelly');
  const tl = [...document.querySelectorAll('.ob-proc button')];
  check('podržení: zapnout znovu i vypnout', tl.map(b => b.textContent).join(' '), 'Zapnout Vypnout');
  poslano.length = 0; tl[0].click(); await pauza(50);
  check('  a znovu zapnout se pošle', poslano.some(x => x.includes('"turn":"on"')), true);

  R.push('\\nAutomatika a žaluzie');
  renderAutomation('on');
  const volba = i => document.querySelector('.mode-scale span[data-mode="' + i + '"]');
  poslano.length = 0; volba(0).click(); await pauza(80);
  const ptaSe = [...document.querySelectorAll('.potvrz:not([hidden])')].length;
  check('režim jde zvolit tlačítkem (rovnou, nebo s otázkou)', poslano.length + ptaSe > 0, true);
  const z = (label, room) => ({ deviceURL: 'io://' + label, label, room, type: 'cover', closure: 0, hasClosure: true, hasOrientation: true, orientation: 50 });
  blinds = [z('Obývák Okno', 'Obývák'), z('Obývák Dveře', 'Obývák'), z('Ložnice', 'Ložnice'), z('Miky', 'Miky')];
  renderBlinds(); renderBlindTimerDevices();
  const strZ = [...document.querySelectorAll('.slide')].find(s => s.dataset.title === 'Žaluzie');
  check('všechny pokoje na jedné stránce', strZ.querySelectorAll('.blind-room:not(.blind-room-vse)').length, 3);
  check('  hromadně dole i nahoře', [...strZ.querySelectorAll('.blind-room-vse .blind-room-title')].map(x => x.textContent).join(' | '), 'Všechny žaluzie dole | Všechny žaluzie nahoře');
  const volby = [...strZ.querySelector('.bt-device').options];
  check('  časovač nabídne všechny', ['Ložnice', 'Miky', 'Všechny dole', 'Všechny nahoře', 'Všechny žaluzie'].every(x => volby.some(o => o.textContent === x)), true);
  check('  „Všechny žaluzie“ jsou opravdu všechny', volby.find(o => o.textContent === 'Všechny žaluzie').value.split('|').length, 4);

  R.push('\\nDětský režim');
  pouzijRezim('miky');
  check('dítě: bez sloupců, jen svůj pokoj', !!document.querySelector('.ob-sl') + ' ' + document.querySelectorAll('.blind-room').length, 'false 1');
  pouzijRezim('lukas');
  check('zpátky: automatika teplot je na Klimě', id('tempAutoCard').closest('.slide').dataset.title, 'Klima');
  check('  a sloupce se vrátily', !!document.querySelector('.ob-sl'), siroko);
 } catch (e) { R.push('CHYBA  výjimka: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]); }
  const chyb = R.filter(r => r.startsWith('CHYBA')).length;
  const pre = document.createElement('pre'); pre.id = 'VYSLEDEK';
  pre.textContent = R.join('\\n') + '\\n\\n' + (chyb ? 'SELHALO — ' + chyb + ' chyb' : 'VŠE PROŠLO — ' + R.filter(r => r.startsWith('  OK')).length + ' ok, 0 chyb (obloha)');
  document.body.appendChild(pre);
}, 700);
`;
v = v.replace('</body>', () => '<script>' + DRIVER + '<\/script></body>');
const out = path.join(process.env.TEST_OUT || '/tmp', 'obloha.html');
fs.writeFileSync(out, v);
console.log(out);
