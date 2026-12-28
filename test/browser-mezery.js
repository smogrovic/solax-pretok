// Mezera mezi kartami. Karta bez modifikátoru se dřív tiše nalepila na sousedku
// (tak vznikl #nukiCard a naposledy dvě slepené karty na saune) — tahle sada projde
// všechny stránky a hlídá, že každá karta kromě první nějakou mezeru má.
//
// Běží v úzkém okně, takže se tu hlídá i druhá strana rozložení pro iPad: na telefonu
// musí zůstat jedna stránka přes celou obrazovku. Široké okno má vlastní sadu.
const fs = require('fs');
const path = require('path');
const SP = process.env.TEST_OUT || require('os').tmpdir();
let v = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

const DRIVER = `
const R = [];
const check = (jmeno, got, want) => {
  const ok = String(got) === String(want);
  R.push((ok ? '  OK   ' : 'CHYBA  ') + jmeno + ' → ' + got + (ok ? '' : '   (čekáno ' + want + ')'));
};
window.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
setTimeout(() => {
 try {
  // Stránky jsou vedle sebe v posouvací liště, takže kartu neschovává display:none —
  // vidíme na ně všechny naráz. Zámkový panel je ale při odemčeném domě opravdu skrytý.
  const viditelna = el => getComputedStyle(el).display !== 'none';
  const mezera = el => parseFloat(getComputedStyle(el).marginTop) || 0;

  const slepene = [];
  const stranky = Array.from(document.querySelectorAll('.slide'));
  check('stránek je čtrnáct', stranky.length, 14);

  for (const slide of stranky) {
    const karty = Array.from(slide.querySelectorAll('.page > .card')).filter(viditelna);
    karty.forEach((karta, i) => {
      if (i === 0) return;                      // první kartu odsazuje stránka sama
      if (mezera(karta) < 10) {
        slepene.push(slide.dataset.title + ' #' + (i + 1) + ' (' + karta.className + ')');
      }
    });
  }
  check('žádné dvě karty se nedotýkají', slepene.join(' | ') || 'žádné', 'žádné');

  // Všechny stránky mají začínat u horního okraje stejně. Dřív se kratší
  // stránka svisle vystředila a při listování horní box poskakoval.
  // Schovaná stránka nemá rozměry — do porovnání odsazení nepatří
  const odsazeni = stranky.filter(sl => !sl.hidden).map(sl => Math.round(
    sl.querySelector('.page').getBoundingClientRect().top - sl.getBoundingClientRect().top));
  check('horní box sedí na všech stránkách stejně', [...new Set(odsazeni)].join(', '), String(odsazeni[0]));
  check('  a drží se u horního okraje', odsazeni[0] < 40, true);

  // Konkrétně to, co bylo rozbité: dvě obyčejné karty za sebou na saune.
  // Sbalené přehledy se rozbalí, ať se mezera mezi nimi dá změřit — o to tu jde,
  // ne o to, jestli jsou zrovna otevřené.
  for (const btn of document.querySelectorAll('.sbal-btn[data-sbal]')) sbalNastav(btn.dataset.sbal, false);
  const sauna = stranky.find(s => s.dataset.title === 'Sauna');
  const saunaKarty = Array.from(sauna.querySelectorAll('.page > .card')).filter(viditelna);
  // Pět: kamna, měřák, stav jednotky, měření nahřívání a karta spotřeby (měsíce jsou na Spotřebě).
  // Karty s topením a světlem jsou do prvního snímku ze serveru schované.
  check('sauna má čtyři karty (nahřívání je v Datech k analýze)', saunaKarty.length, 4);
  check('  a měřák má mezeru od kamen', mezera(saunaKarty[1]) >= 12, true);

  // Grafy si drží svých 10 px — obecné pravidlo je nesmí přebít
  const fve = stranky.find(s => s.dataset.title === 'FVE');
  const graf = fve.querySelector('.page > .card.graph-card');
  check('graf na FVE má pořád 10 px', mezera(graf), 10);

  // Zámkový panel je při odemčeném domě skrytý, ale sousedem v DOMu zůstává —
  // karta za ním si proto musí nechat to, co měla dosud, a ne dostat okraj navíc
  const prvniViditelna = titul => {
    const sl = stranky.find(x => x.dataset.title === titul);
    return Array.from(sl.querySelectorAll('.page > .card')).filter(viditelna)[0];
  };
  check('Ovládání se kvůli zámku neposune', mezera(prvniViditelna('Ovládání')), 0);
  check('  a Wallbox taky ne', mezera(prvniViditelna('Auta/Wallbox')), 0);
  // Dřív si Bazén 12 px nechával a první box seděl níž než jinde — už ne
  check('Bazén se se zbytkem srovná', mezera(prvniViditelna('Bazén')), 0);

  // První karta na stránce okraj z obecného pravidla nedostane
  const log = stranky.find(s => s.dataset.title === 'Log/Nastavení');
  check('první karta logu (pod tlačítkem Log) nemá okraj navíc',
    mezera(log.querySelector('.page > .card')), 0);

  R.push('\\nSbalené přehledy');
  // Půlka stránek byla dlouhá na tři obrazovky kvůli číslům, na která se člověk
  // dívá jednou za měsíc. Výchozí stav je proto zavřeno.
  const klice = [...document.querySelectorAll('.sbal-btn[data-sbal]')].map(b => b.dataset.sbal);
  check('tlačítka jsou na všech stránkách, kde mají být',
    // v pořadí stránek: FVE, Klima, Žaluzie, Wallbox, Bazén, Sauna, Závlaha, Log/Nastavení
    klice.join(', '),
    // a k tomu každý časovač (casovac-…), ten ukazuje nastavené i sbalený
    'odhad, sptabulka, mesicni, aqprogram, klima, casovac-timerList, casovac-zaluzie1, rozvrh, casovac-zaluzie2, casovac-relayTimerList, auto-i5, auto-vw, auto-gs, '
    + 'bazen, solinator, sauna, zavlaha, terminy, termvloz, log, zdravi, problemy, zaloha, analyza, prihlaseni, velikost, kameryinfo, tvrozvrh, bmwpole, zkratky, oblibene');
  // Přehled spotřeby na FVE: odkud šla spotřeba, dnešek i týden (z bývalé stránky Přehled)
  check('Přehled spotřeby je jedna karta a je vidět pořád (bez rozbalování)',
    document.querySelectorAll('.prehled-karta').length + ' ' + document.querySelector('.prehled-karta').hidden, '1 false');
  check('  a u závlahy je srozumitelný název',
    document.querySelector('.sbal-btn[data-sbal="zavlaha"]').textContent.trim(),
    'Přehled zavlažování▾');
  for (const k of klice) { try { localStorage.removeItem('sbaleno:' + k); } catch {} }
  sbalPripoj();
  const obsah = k => [...document.querySelectorAll('[data-sbal-obsah="' + k + '"]')];
  check('bez volby je všechno sbalené',
    klice.filter(k => obsah(k).some(el => !el.hidden)).join(', ') || 'nic', 'nic');
  sbalNastav('mesicni', false);
  check('rozbalení ukáže kartu', obsah('mesicni').filter(el => !el.hidden).length, 1);
  check('  a tlačítko to dá najevo',
    document.querySelector('.sbal-btn[data-sbal="mesicni"]').classList.contains('otevreno'), true);
  check('  a sousedi zůstanou sbalení', obsah('wallbox').some(el => !el.hidden), false);
  check('volba se pamatuje', localStorage.getItem('sbaleno:mesicni'), 'ne');
  sbalPripoj();
  check('  a přežije nové načtení', obsah('mesicni').filter(el => !el.hidden).length, 1);
  sbalNastav('mesicni', true);
  check('zavření zase schová', obsah('mesicni').some(el => !el.hidden), false);

  // Sauna jediná neměla rozpis po dnech, i když ho ostatní stránky mají
  saunaDaysData = [{ d: new Date().toISOString().slice(0, 10), wh: 8000, ms: 0 }];
  renderSaunaDays();
  const saunaRadky = document.querySelectorAll('#saunaDnyList .wbsrc-row');
  check('sauna má rozpis po dnech', saunaRadky.length, 8);
  // Sauna nemá dělení síť/FVE — dokreslit jí pruh by znamenalo tvrdit něco, co nevíme
  check('  ale bez pruhu síť/FVE',
    document.querySelectorAll('#saunaDnyList .wbsrc-bar').length, 0);
  check('  a je v něm i spotřeba', /8,0 kWh/.test(document.getElementById('saunaDnyList').textContent), true);

  R.push('\\nTelefon: jedna stránka přes celou obrazovku');
  const wrap = document.getElementById('sliderWrap');
  const slide = wrap.querySelector('.slide');
  check('stránka je široká jako okno',
    Math.round(slide.getBoundingClientRect().width), Math.round(wrap.clientWidth));
  check('  a je vidět jen jedna', viditelnychStranek(), 1);
  // Kalendář jako výchozí obrazovka i samovolné přepínání po pěti minutách patří
  // jen na iPad na zdi. Na telefonu je appka v ruce — přepnout stránku pod prstem
  // by bylo k vzteku a odsazení pod výřez tu musí zůstat.
  check('na telefonu se kalendář sám neotevře', document.getElementById('kalPanel').hidden, true);
  check('  a pás stránek je vidět', wrap.style.display, '');
  const lista = document.querySelector('.page-tabs-bar');
  check('lišta zůstala odsazená od horní hrany',
    parseFloat(getComputedStyle(lista).paddingTop) >= 30, true);
  let odlozeno = null;
  const puvodniTimeout = window.setTimeout;
  window.setTimeout = (fn, ms) => { odlozeno = ms; return 0; };
  window.dispatchEvent(new Event('pointerdown'));
  window.setTimeout = puvodniTimeout;
  check('  a žádný odpočet se nespouští', odlozeno, null);
  // Listování prstem patří k dennímu pohledu, a ten je na telefonu schovaný. Tah
  // přes seznam dnů nesmí kalendář zavřít — je to rolování, ne listování.
  const kal = document.getElementById('kalPanel');
  document.querySelector('.page-tab-kal').click();
  kal.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 400, bubbles: true }));
  kal.dispatchEvent(new PointerEvent('pointerup', { clientX: 300, clientY: 400, bubbles: true }));
  check('tah prstem na telefonu nelistuje', kal.hidden, false);
  // Telefon: další klepnutí na Kalendář/WX ukáže počasí místo celého kalendáře
  pocasiDnesData = { ted: { tempC: 4, pocitC: 1, oblacnost: 90, kod: 500, noc: false, popis: 'Déšť' }, minC: 2, maxC: 9,
    hodiny: [], srazky: { pop: 80, mm: 3, od: null }, zdroj: 'open-meteo' };
  document.querySelector('.page-tab-kal').click();
  const poc = document.getElementById('kalPocasi');
  const vid = e => !!e && e.getClientRects().length > 0;
  check('telefon: počasí místo kalendáře', vid(poc) + ' ' + vid(document.getElementById('kalDny')) + ' ' + vid(document.getElementById('kalMrizka')), 'true false false');
  check('  přes celou šířku panelu', Math.abs(poc.getBoundingClientRect().width - document.getElementById('kalDenPohled').getBoundingClientRect().width) < 2, true);
  check('  s teplotami', [...poc.querySelectorAll('.poc-teplota')].map(t => t.textContent).join(' '), '4° 1°');
  // (celá stránka se teď měřit nedá — panel zrovna přijíždí animací zprava)
  check('  nic nepřetéká z panelu', poc.scrollWidth <= poc.clientWidth + 1 && [...poc.querySelectorAll('.poc-karta')].every(k => k.scrollWidth <= k.clientWidth + 1), true);
  document.querySelector('.page-tab-kal').click();
  check('  další klik: zpátky kalendář', vid(poc) + ' ' + vid(document.getElementById('kalDny')), 'false true');
 } catch (e) { R.push('CHYBA  výjimka: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]); }

  const chyb = R.filter(r => r.startsWith('CHYBA')).length;
  const pre = document.createElement('pre');
  pre.id = 'VYSLEDEK';
  pre.textContent = R.join('\\n') + '\\n\\n' + (chyb
    ? 'SELHALO — ' + chyb + ' chyb'
    : 'VŠE PROŠLO — ' + R.length + ' ok, 0 chyb (mezery)');
  document.body.appendChild(pre);
}, 700);
`;
v = v.replace('</body>', '<script>' + DRIVER + '<\/script></body>');
const out = path.join(SP, 'mezery.html');
fs.writeFileSync(out, v);
console.log(out);
