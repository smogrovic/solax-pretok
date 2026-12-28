// „Teď doma", kam mizí proud a měsíční shrnutí.
//
// OKNO: 1180,820
const fs = require('fs');
const path = require('path');
const SP = process.env.TEST_OUT || require('os').tmpdir();
let v = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const DRIVER = `
const R = [];
const check = (jmeno, got, want) => {
  const ok = String(got) === String(want);
  R.push((ok ? '  OK   ' : 'CHYBA  ') + jmeno.padEnd(52) + ' → ' + got + (ok ? '' : '   (čekáno ' + want + ')'));
};
let dotazy = [], odpoved = {};
window.fetch = async u => { dotazy.push(String(u)); return { ok: true, status: 200, json: async () => odpoved }; };
setTimeout(async () => {
 try {
  document.body.classList.remove('stav-z-minula');
  huumTopiTed = false; saunaTopilaAt = 0; saunaZapnutoData = null; huumData = null; saunaData = null;
  R.push('1) V noci stejně jako ve dne');
  check('žádná noční obrazovka ani tlačítko', !document.getElementById('noc') && !document.getElementById('nocVolnoBtn') && typeof nocKontrola, 'undefined');
  bmwData = { pripojeno: true, ev: { stav: { socPct: 72 } } }; autoData = { kdy: 1, stav: { soc: 64 } };
  parkData = { vw: true, bmw: false, kdy: Date.now(), kamera: true };

  R.push('\\n2) Teď doma');
  const now = Date.now(), dl = () => [...document.querySelectorAll('#tedDoma .ted-dl')].map(b => b.querySelector('b').textContent + ' ' + b.querySelector('span').textContent + (b.classList.contains('pozor') ? '!' : '')).join(' | ');
  garazData = { otevrenaOd: null }; prackyData = { dny: [], bezi: {} }; wallboxData = null; infigyData = null; vwZasData = null;
  tedDomaKlic = 'x'; renderTedDoma();
  check('nic neběží → karta zmizí', document.getElementById('tedDoma').hidden, true);
  garazData = { otevrenaOd: now - 25 * 60000 }; prackyData = { dny: [], bezi: { pracka: now - 40 * 60000 } };
  huumData = { heating: true, temperature: 62, targetTemperature: 75 }; wallboxData = { power: 11000 }; vwZasData = { online: true, powerW: 2300 };
  renderTedDoma();
  check('dlaždice', dl(), 'Garáž otevřená 25 min! | Sauna 62 °C, topí na 75 | BMW i5 72 %, nabíjí 11 kW | VW 64 %, nabíjí 2,3 kW | Pračka běží 40 min');
  garazData = { otevrenaOd: now - 3 * 60000 }; renderTedDoma();
  check('  garáž chvíli otevřená není červená', dl().split(' | ')[0], 'Garáž otevřená 3 min');
  huumData = null;

  R.push('\\n3) Kam mizí proud v domě');
  renderDum({ od: '2026-11-19', do: '2026-12-21', dnu: 30, zbytek: 22.5, topeni: 18.3, voda: 6.6, sauna: 6, pracky: 0.3, obeh: 0, tv: 0, svetla: 0, stalyW: 500, staly: 12, vecer: 2.2, ostatni: 8.3, kontrola: { dnu: 7, skutecne: 15.7, cekano: 14 } });
  const dr = [...document.querySelectorAll('#dumObsah .dum-radek')].map(r => r.textContent);
  check('části, rozpad zbytku i kontrola topení', dr.join(' | '), 'Pračka + sušička0,3 kWh/den | Sauna6 kWh/den | Teplá voda6,6 kWh/den | Topení18,3 kWh/den | Neměřený zbytek22,5 kWh/den | Večer 18–21 h navíc2,2 kWh/den | Ostatní přes den8,3 kWh/den | Stálý odběr (asi 500 W)12 kWh/den | Skutečně15,7 kWh/den | Podle venkovní teploty14 kWh/den');
  check('  části zbytku světle šedě', document.querySelectorAll('#dumObsah .dum-radek.vtom').length, 3);
  renderDum(null); check('  bez dat karta není', document.getElementById('dumKarta').hidden, true);

  R.push('\\n4) Měsíční shrnutí');
  spotrebaData = { mesice: [{ m: '2026-11' }, { m: '2026-12' }, { m: '2027-01', bezi: true }] };
  odpoved = { m: '2026-12', bezi: false, naklady: 6240, zaloha: 4500, celkova: 1750, sit: 1610, zeSlunce: 140, zmena: -4, topeniVoda: 890, auto: 284, i5: 210, vw: 74, sauna: 160, saunCelkem: 9, bazen: 0, pracky: 20, nejDen: { d: '2026-12-19', kc: 318 } };
  dotazy = []; await nactiMesicni();
  const mo = document.getElementById('mesicniObsah'), tx = () => mo.textContent.replace(/\\u00a0/g, ' ');
  check('poslední celý měsíc', dotazy.join() + ' ' + mo.querySelector('.mes-hlava span').textContent, '/api/spotreba/mesic?m=2026-12 Prosinec 2026');
  check('  bez rozdílu proti záloze', /záloze/.test(tx()), false);
  check('  čísla', ['6 240 Kč', '−4 %', '210 kWh', '9× · 160 kWh', '318 Kč'].filter(x => !tx().includes(x)).join(), '');
  check('  spotřebiče od nejmenšího', [...mo.querySelectorAll('.stat-row')].map(r => r.firstChild.textContent).join(), 'Spotřeba,Pračka + sušička,VW,Sauna,BMW i5,Topení a voda,Nejdražší den');
  check('  bazén bez spotřeby se neukáže', /Bazén/.test(tx()), false);
  mo.querySelectorAll('.mes-hlava button')[0].click(); await new Promise(r => setTimeout(r, 20));
  check('  šipka zpět', dotazy[1], '/api/spotreba/mesic?m=2026-11');
 } catch (e) { R.push('CHYBA  výjimka: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]); }
  const chyb = R.filter(r => r.startsWith('CHYBA')).length;
  const pre = document.createElement('pre');
  pre.id = 'VYSLEDEK';
  pre.textContent = R.join('\\n') + '\\n\\n' + (chyb ? 'SELHALO — ' + chyb + ' chyb' : 'VŠE PROŠLO — ' + R.length + ' ok, 0 chyb (teď doma)');
  document.body.appendChild(pre);
}, 700);
`;
v = v.replace('</body>', () => '<script>' + DRIVER + '<\/script></body>');
const out = path.join(SP, 'teddoma.html');
fs.writeFileSync(out, v);
console.log(out);
