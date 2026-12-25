// BMW v kartě i5: připojení přes Client ID, kód k potvrzení, živá data
// (baterie, dojezd, km, zámek, pneu) a že rozepsané Client ID nepřepíše stream.
const fs = require('fs');
const path = require('path');
const SP = process.env.TEST_OUT || require('os').tmpdir();
let v = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

const DRIVER = `
const R = [];
const check = (jmeno, got, want) => {
  const ok = String(got) === String(want);
  R.push((ok ? '  OK   ' : 'CHYBA  ') + jmeno.padEnd(50) + ' → ' + got + (ok ? '' : '   (čekáno ' + want + ')'));
};
let poslano = [];
let odpoved = null;
window.fetch = async (url, init) => {
  poslano.push({ url: String(url), telo: init && init.body ? JSON.parse(init.body) : null });
  const o = odpoved || { status: 200, data: { ok: true } };
  return { ok: o.status === 200, status: o.status, json: async () => o.data };
};
setTimeout(async () => {
 try {
  const pockej = () => new Promise(r => setTimeout(r, 30));
  terminyData = { karty: [{ id: 'i5', nazev: 'BMW i5', ikona: '🚗', udaje: '', terminy: [] },
    { id: 'vw', nazev: 'VW Multivan', ikona: '🚐', udaje: '', terminy: [] }] };
  bmwData = { pripojeno: false, ev: null, cekani: null, chyba: null, stream: false };
  renderTerminy();
  renderBmw(bmwData);
  const blok = () => document.getElementById('bmwBlok');
  check('karta na Wallboxu s fotkou, v Termínech nic', !!blok().closest('.slide[data-title="Auta/Wallbox"]') + ' ' + document.querySelectorAll('.bmw-blok').length
    + ' ' + document.querySelector('#i5Karta img.bmw-foto').getAttribute('src'), 'true 1 /i5.webp');
  check('nepřipojeno: pole na Client ID', !!document.getElementById('bmwClientId'), true);
  blok().querySelector('.bmw-tl.hlavni').click();
  await pockej();
  check('  prázdné → hláška, nic se nepošle', poslano.length + ' ' + /Vlož Client ID/.test(blok().textContent), '0 true');
  document.getElementById('bmwClientId').value = ' abcd1234-0000 ';
  odpoved = { status: 200, data: { ok: true, bmw: { pripojeno: false, cekani: { userCode: 'QW-ER', url: 'https://bmw.example/x', doKdy: 1 } } } };
  blok().querySelector('.bmw-tl.hlavni').click();
  await pockej();
  check('  pošle oříznuté Client ID', poslano[0].url + ' ' + poslano[0].telo.clientId, '/api/bmw/pripojit abcd1234-0000');
  check('  ukáže kód a odkaz', blok().querySelector('.bmw-kod').textContent + ' ' + blok().querySelector('a').href, 'QW-ER https://bmw.example/x');

  check('karta 420d v appce není', [...document.querySelectorAll('.bmw-titulek')].map(x => x.textContent).join(', '), 'BMW i5 eDrive40, VW Multivan, BMW R 1300 GS');

  R.push('\\n2) Data');
  const i5o = document.getElementById('i5Obsah');
  renderBmw({ pripojeno: true, stream: true, chyba: null, cekani: null, ev: { stav: {
    socPct: 70, dojezdKm: 312, nabijeni: 'NOCHARGING', km: 1240, zamek: 'zamčeno', otevreno: [], pneu: { lp: 2.5, pp: 2.5, lz: 2.7, pz: null }, kdy: Date.now() } } });
  check('baterie, dojezd, nabíjení, km', [...i5o.querySelectorAll('.i5-mrizka b')].map(x => x.textContent.replace(/\\u00a0/g, ' ')).join(' | '), '70 % | 312 km | nenabíjí | 1 240 km');
  check('  zámek a pneu', /Zámek: zamčeno/.test(i5o.textContent) + ' ' + /2,5 \\/ 2,5 \\/ 2,7 \\/ – bar/.test(i5o.textContent), 'true true');
  check('v patičce čas a Odpojit', /^Údaje z /.test(i5o.querySelector('.auto-meta').textContent) + ' ' + i5o.querySelector('.auto-pata button').textContent, 'true Odpojit');
  const zept = zeptejSe; zeptejSe = async () => true; poslano = [];
  odpoved = { status: 200, data: { ok: true, bmw: { pripojeno: false } } };
  i5o.querySelector('.auto-pata button').click();
  await pockej();
  check('  Odpojit zavolá server a nabídne připojení', poslano.map(x => x.url).join() + ' ' + !!document.getElementById('bmwClientId'), '/api/bmw/odpojit true');
  zeptejSe = zept;
  renderBmw({ pripojeno: true, stream: false, ev: { stav: null }, chyba: 'přihlášení k BMW vypršelo — připoj auto znovu.' });
  check('bez dat: čeká; chyba připojeného auta je v Logu problémů', /čeká na první data/.test(i5o.textContent) + ' ' + /vypršelo/.test(i5o.textContent), 'true false');
  check('nic nepřetéká', i5o.scrollWidth <= i5o.clientWidth + 1, true);

  R.push('\\n2b) Co auto posílá');
  const pk = document.getElementById('bmwPoleKarta');
  check('karta v Log/Nastavení', !!pk.closest('.slide[data-title="Log/Nastavení"]'), true);
  odpoved = { status: 200, data: { popisovace: [{ nazev: 'vehicle.drivetrain.batteryManagement.header', typ: 'číslo', u: '%', n: 3, t: Date.now() }] } };
  poslano = [];
  document.getElementById('bmwPoleNacist').click();
  await pockej();
  check('  načte a ukáže', poslano[0].url + ' | ' + /^vehicle\\.drivetrain\\.batteryManagement\\.header číslo % · 3× · \\d/.test(document.getElementById('bmwPoleSeznam').textContent), '/api/bmw/popisovace | true');
  check('  jde zkopírovat', document.getElementById('bmwPoleKopirovat').disabled + ' ' + document.getElementById('bmwPoleHint').textContent, 'false 1 polí.');
  odpoved = { status: 200, data: { popisovace: [] } };
  document.getElementById('bmwPoleNacist').click();
  await pockej();
  check('  prázdné → vysvětlí', document.getElementById('bmwPoleHint').textContent + ' ' + document.getElementById('bmwPoleKopirovat').disabled, 'Zatím nic — auto ještě nic neposlalo. true');

  R.push('\\n3) Rozepsané Client ID');
  renderBmw({ pripojeno: false });
  const inp = document.getElementById('bmwClientId');
  inp.focus(); inp.value = 'rozepsane';
  renderBmw({ pripojeno: false, chyba: 'něco' });
  check('příchozí stav ho nesmaže', document.getElementById('bmwClientId').value, 'rozepsane');

  R.push('\\n4) i5: Načíst teď');
  renderBmw({ pripojeno: true, ev: null });
  const i5 = document.getElementById('i5Obsah'), stary = window.fetch;
  check('bez i5 je tlačítko', i5.querySelector('button').textContent, 'Načíst teď');
  let volano = '';
  window.fetch = async url => { volano = url; return { ok: true, status: 200, json: async () => ({ ok: true, text: 'Načteno, baterie 61 %.', bmw: { pripojeno: true, ev: { stav: { socPct: 61, dojezdKm: 300 } } } }) }; };
  i5.querySelector('button').click();
  check('  hned ukáže, že načítá', i5.querySelector('button').textContent + ' ' + i5.querySelector('button').disabled, 'Načítám… true');
  await new Promise(ok => setTimeout(ok, 60));
  check('  zavolá server a ukáže baterii', volano + ' ' + i5.querySelector('.i5-mrizka b').textContent, '/api/bmw/nacti 61 %');
  check('  s baterií tlačítko zmizí', [...i5.querySelectorAll('button')].map(b => b.textContent).join(), 'Odpojit');
  window.fetch = stary;

  R.push('\\n5) Kamery: data z učení');
    {
      const f = window.fetch; let url = '', do_ = '';
      window.fetch = async u => { url = u; return { ok: true, status: 200, json: async () => ({ parkovani: { snimky: [1, 2] }, zastreseni: { snimky: [3] } }) }; };
      const ds = doSchranky; doSchranky = async z => { do_ = await z(); return { text: do_, ok: true }; };
      document.getElementById('kamUceniKopir').click();
      await new Promise(ok => setTimeout(ok, 50));
      check('data z učení kamer do schránky', url + ' ' + do_.includes('zastreseni') + ' ' + document.getElementById('kamUceniStav').textContent, '/api/kamery/uceni true Zkopírováno: snímků 3, 1 kB');
      window.fetch = f; doSchranky = ds;
    }
 } catch (e) { R.push('CHYBA  výjimka: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]); }

  const chyb = R.filter(r => r.startsWith('CHYBA')).length;
  const pre = document.createElement('pre');
  pre.id = 'VYSLEDEK';
  pre.textContent = R.join('\\n') + '\\n\\n' + (chyb
    ? 'SELHALO — ' + chyb + ' chyb'
    : 'VŠE PROŠLO — ' + R.length + ' ok, 0 chyb (bmw)');
  document.body.appendChild(pre);
}, 700);
`;
v = v.replace('</body>', '<script>' + DRIVER + '<\/script></body>');
const out = path.join(SP, 'bmw.html');
fs.writeFileSync(out, v);
console.log(out);
