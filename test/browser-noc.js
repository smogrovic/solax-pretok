// iPad v noci (22–6 h), „Teď doma", kdy zapnout pračku a měsíční shrnutí.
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
  const den0 = new Date(); den0.setHours(0, 0, 0, 0);
  const H = 3600000, v23 = +den0 + 23 * H;
  document.body.classList.remove('stav-z-minula');
  huumTopiTed = false; saunaTopilaAt = 0; saunaZapnutoData = null; huumData = null; saunaData = null;
  nocZarizeni = () => true;
  R.push('1) Kdy ztmavne');
  ipadDotekAt = 0;
  check('ve 23 h ano', nocSmi(v23), true);
  check('  v 5:30 ano, v 6:00 ne, ve 21:59 ne', [nocSmi(+den0 + 5.5 * H), nocSmi(+den0 + 6 * H), nocSmi(+den0 + 21.98 * H)].join(), 'true,false,false');
  ipadDotekAt = v23 - 60000; check('  minutu po dotyku ne', nocSmi(v23), false);
  check('  po dvou minutách ano', nocSmi(v23 + 61000), true);
  ipadDotekAt = 0;
  huumTopiTed = true; check('  při sauně ne', nocSmi(v23), false); huumTopiTed = false;
  document.getElementById('kalNova').hidden = false; check('  s otevřeným formulářem události ne', nocSmi(v23), false); document.getElementById('kalNova').hidden = true;
  const pole = document.createElement('input'); document.body.appendChild(pole); pole.focus();
  check('  při psaní ne', nocSmi(v23), false); pole.remove();
  nocZarizeni = () => false; check('  na počítači nikdy', nocSmi(v23), false); nocZarizeni = () => true;
  nocVolno = nocKlic(v23); check('  „Dnes neztmavovat" platí celou noc', nocSmi(v23) + ' ' + nocSmi(v23 + 5 * H) + ' ' + nocSmi(v23 + 24 * H), 'false false true'); nocVolno = null;

  R.push('\\n2) Tmavá obrazovka');
  const kal = document.getElementById('kalKamery'), puvodni = kal.parentElement;
  kalData = { enabled: true, days: [{ d: 'x', udalosti: [{ uid: 'a', od: v23 - 3 * H, do: v23, nazev: 'Už bylo', kalendar: 'X' }] },
    { d: 'y', udalosti: [{ uid: 'c', od: +den0 + 24 * H, celodenni: true, nazev: 'Svátek', kalendar: 'X' }, { uid: 'b', od: +den0 + 34.5 * H, do: +den0 + 36 * H, nazev: 'Cesta do práce', misto: 'Letiště', kalendar: 'Flying' }] }], kalendare: [{ nazev: 'X' }] };
  bmwData = { pripojeno: true, ev: { stav: { socPct: 72 } } }; autoData = { kdy: 1, stav: { soc: 64 } };
  parkData = { vw: true, bmw: false, kdy: Date.now(), kamera: true };
  garazData = { otevrenaOd: null };
  nocKontrola(v23);
  const noc = document.getElementById('noc');
  check('svítí přes celou obrazovku', !noc.hidden + ' ' + (noc.getBoundingClientRect().width >= window.innerWidth), 'true true');
  check('  hodiny', document.getElementById('nocCas').textContent, '23:00');
  check('  první zítřejší událost s časem', document.getElementById('nocUdalost').textContent, 'Zítra první10:30 Cesta do práceLetiště');
  const stav = () => [...document.querySelectorAll('#nocStav button')].map(b => b.textContent + ':' + b.querySelector('i').className).join(' | ');
  check('  auta a garáž s barvou', stav(), 'BMW i5 72 %:ne | VW 64 %:ano | Garáž zavřená:ano');
  check('  kamery se přestěhovaly sem', kal.parentElement.id, 'nocKamery');
  nocKontrola(v23 + 60000); check('  za minutu se překreslí', document.getElementById('nocCas').textContent, '23:01');
  check('  nepřetéká', noc.scrollWidth <= noc.clientWidth + 1 && noc.scrollHeight <= noc.clientHeight + 1, true);

  R.push('\\n3) Klepnutí');
  dotazy = [];
  document.getElementById('nocCas').click();
  check('první klepnutí jen rozsvítí', noc.hidden + ' ' + dotazy.filter(u => /set|toggle|povel/.test(u)).length, 'true 0');
  check('  kamery zpátky v kalendáři', kal.parentElement === puvodni && kal.nextElementSibling.id === 'kalAuta', true);
  check('  kalendář zůstal', document.getElementById('kalPanel').hidden, false);
  nocKontrola(Date.now()); 
  ipadDotekAt = 0; nocKontrola(v23);
  document.querySelectorAll('#nocStav button')[0].click();
  check('klepnutí na BMW → stránky appky', noc.hidden + ' ' + document.getElementById('kalPanel').hidden, 'true true');
  ipadDotekAt = 0; nocKontrola(v23); nocKontrola(+den0 + 30.01 * H);
  check('ráno v 6 se rozsvítí sám', noc.hidden, true);
  nocKontrola(v23 - 2 * H); check('tlačítko „Dnes neztmavovat" od 20 h', document.getElementById('nocVolnoBtn').hidden, false);
  nocKontrola(+den0 + 12 * H); check('  přes den ne', document.getElementById('nocVolnoBtn').hidden, true);
  nocZarizeni = () => false;

  R.push('\\n4) Teď doma');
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

  R.push('\\n5) Kdy zapnout pračku');
  const NT = [[0, 8], [9, 12], [13, 15], [16, 19], [20, 24]], okno = (h, vyr) => { const o = pratOkno(+den0 + h * H, vyr, +den0 + 8 * H, +den0 + 16 * H, NT, 3.4, 4.3).nej; return o ? o.od + '–' + o.do + ' ' + Math.round(o.slunce * 100) : null; };
  check('slunečno → kolem poledne ze slunce', okno(7, 30), '9–12 100');
  check('zataženo → nejbližší nízký tarif', okno(7, 1), '9–12 0');
  check('odpoledne bez slunce', okno(15.5, 1), '16–19 0');
  check('večer', okno(19.5, 0), '20–23 0');
  check('pozdě v noci už nic', okno(22, 0), 'null');
  nabData = { cenik: { nt: 3.4, vt: 4.3, hdoNt: NT }, nabijeni: [] }; weatherData = { sunriseMs: +den0 + 8 * H, sunsetMs: +den0 + 16 * H }; infigyData = { forecastPv: 20 };
  pratKlic = ''; renderPrat();
  check('karta s pruhem dne', document.getElementById('pratKarta').hidden + ' ' + document.querySelectorAll('.prat-pruh i:not(.prat-nej)').length, 'false 24');

  R.push('\\n5b) Kam mizí proud v domě');
  renderDum({ od: '2026-11-19', do: '2026-12-21', dnu: 30, zbytek: 22.5, topeni: 18.3, voda: 6.6, sauna: 6, pracky: 0.3, obeh: 0, tv: 0, svetla: 0, stalyW: 500, staly: 12, vecer: 2.2, ostatni: 8.3, kontrola: { dnu: 7, skutecne: 15.7, cekano: 14 } });
  const dr = [...document.querySelectorAll('#dumObsah .dum-radek')].map(r => r.textContent);
  check('části, rozpad zbytku i kontrola topení', dr.join(' | '), 'Neměřený zbytek22,5 kWh | Topení18,3 kWh | Teplá voda6,6 kWh | Sauna6 kWh | Pračka + sušička0,3 kWh | Stálý odběr (asi 500 W)12 kWh | Večer 18–21 h navíc2,2 kWh | Ostatní přes den8,3 kWh | Skutečně15,7 kWh/den | Podle venkovní teploty14 kWh/den');
  renderDum(null); check('  bez dat karta není', document.getElementById('dumKarta').hidden, true);

  R.push('\\n6) Měsíční shrnutí');
  spotrebaData = { mesice: [{ m: '2026-11' }, { m: '2026-12' }, { m: '2027-01', bezi: true }] };
  odpoved = { m: '2026-12', bezi: false, naklady: 6240, zaloha: 4500, celkova: 1750, sit: 1610, zeSlunce: 140, zmena: -4, topeniVoda: 890, auto: 284, i5: 210, vw: 74, i5Km: 1050, sauna: 160, saunCelkem: 9, bazen: 0, pracky: 20, nejDen: { d: '2026-12-19', kc: 318 } };
  dotazy = []; await nactiMesicni();
  const mo = document.getElementById('mesicniObsah'), tx = () => mo.textContent.replace(/\\u00a0/g, ' ');
  check('poslední celý měsíc', dotazy.join() + ' ' + mo.querySelector('.mes-hlava span').textContent, '/api/spotreba/mesic?m=2026-12 Prosinec 2026');
  check('  čísla', ['6 240 Kč', '−4 %', '210 kWh · 1 050 km', '9× · 160 kWh', '+1 740 Kč', '318 Kč'].filter(x => !tx().includes(x)).join(), '');
  check('  bazén bez spotřeby se neukáže', /Bazén/.test(tx()), false);
  mo.querySelectorAll('.mes-hlava button')[0].click(); await new Promise(r => setTimeout(r, 20));
  check('  šipka zpět', dotazy[1], '/api/spotreba/mesic?m=2026-11');
 } catch (e) { R.push('CHYBA  výjimka: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]); }
  const chyb = R.filter(r => r.startsWith('CHYBA')).length;
  const pre = document.createElement('pre');
  pre.id = 'VYSLEDEK';
  pre.textContent = R.join('\\n') + '\\n\\n' + (chyb ? 'SELHALO — ' + chyb + ' chyb' : 'VŠE PROŠLO — ' + R.length + ' ok, 0 chyb (noc a teď doma)');
  document.body.appendChild(pre);
}, 700);
`;
v = v.replace('</body>', () => '<script>' + DRIVER + '<\/script></body>');
const out = path.join(SP, 'noc.html');
fs.writeFileSync(out, v);
console.log(out);
