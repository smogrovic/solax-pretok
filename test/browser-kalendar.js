// OKNO: 1180,820
// Stránka Kalendář. Běží ve velkém okně, protože hlavní pointa je, že kalendář
// zabírá CELOU obrazovku — na rozdíl od ostatních stránek, které jsou na iPadu
// třetinové. V úzkém okně by se ten rozdíl nedal změřit.
//
// Panel schválně není `.slide`: kdyby byl, dostal by třetinovou šířku a den by
// se do něj nevešel.
//
// Na širokém displeji se ukazuje DENNÍ pohled: sloupec = kalendář, svisle 00:00–24:00.
// Seznam dnů pod sebou zůstává pro telefon, kde by pět sloupců po 24 h bylo nečitelné.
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
window.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
setTimeout(async () => {
 try {
  const panel = document.getElementById('kalPanel');
  const zalozka = document.querySelector('.page-tab-kal');
  const dnes = new Date();
  // Pevně 10:00 — od 18:00 je na iPadu vlevo zítřek, sada nesmí záviset na hodinách
  dnes.setHours(10, 0, 0, 0);
  Date.now = () => dnes.getTime();
  const den = o => {
    const d = new Date(dnes); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + o);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  const denMs = o => { const d = new Date(dnes); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + o); return d.getTime(); };
  const dny = n => Array.from({ length: n }, (_, i) => ({ d: den(i), od: denMs(i), udalosti: [] }));

  R.push('1) Vlastní tlačítko, ne stránka v pásu');
  check('kalendář není mezi stránkami', panel.classList.contains('slide'), false);
  check('  a stojí mimo pás', document.getElementById('sliderWrap').contains(panel), false);
  check('záložka existuje', zalozka.textContent, 'Kalendář/WX');
  // iPad visí na zdi: to, co má být vidět, když kolem nikdo nestojí, je kalendář
  check('na širokém displeji je hned otevřený', panel.hidden, false);
  check('  a pás stránek je schovaný', document.getElementById('sliderWrap').style.display, 'none');
  check('  a jeho záložka svítí', zalozka.classList.contains('active'), true);
  // Otevřený: další klepnutí přepíná kalendář ↔ počasí (WX), nezavírá
  zalozka.click();
  check('klik na otevřený: počasí, panel zůstává', panel.hidden + ' ' + document.getElementById('kalPocasi').hidden, 'false false');
  check('  záložka ukazuje WX', zalozka.classList.contains('wx'), true);
  zalozka.click();
  check('  další klik: zpátky kalendář', panel.hidden + ' ' + document.getElementById('kalPocasi').hidden + ' ' + zalozka.classList.contains('wx'), 'false true false');
  kalWx = null;
  // Tady je celá pointa: přes celou šířku, ne třetina jako ostatní stránky
  const sirkaStr = document.querySelector('.slide').getBoundingClientRect().width;
  check('zabírá celou šířku', panel.getBoundingClientRect().width > 2.5 * sirkaStr, true);

  document.querySelectorAll('#pageTabs .page-tab:not(.page-tab-kal)')[1].click();
  check('klik na jinou záložku ho zavře', panel.hidden, true);
  check('  a pás se vrátí', document.getElementById('sliderWrap').style.display, '');
  check('  a jeho záložka zhasne', zalozka.classList.contains('active'), false);
  zalozka.click();

  R.push('\\n2) Sedm dní');
  const d7 = dny(7);
  // Pořadí v rámci dne řeší server (celodenní nahoru) — appka kreslí, co dostane
  d7[0].udalosti = [
    { uid: 'b', od: denMs(0), do: denMs(1), celodenni: true, nazev: 'Svátek', misto: null },
    { uid: 'a', od: denMs(0) + 9 * 3600000, do: denMs(0) + 10 * 3600000, celodenni: false, nazev: 'Zubař', misto: 'Benešov' }
  ];
  d7[2].udalosti = [{ uid: 'c', od: denMs(2) + 18 * 3600000, do: denMs(2) + 19 * 3600000, celodenni: false, nazev: 'Trénink', misto: null }];
  renderKalendar({ enabled: true, dnu: 7, days: d7, fetchedAt: new Date().toISOString(), error: null });
  const boxy = [...document.querySelectorAll('#kalDny .kal-den')];
  check('vykreslí se sedm dnů', boxy.length, 7);
  check('první je dnes', /^Dnes /.test(boxy[0].querySelector('.kal-den-h').textContent), true);
  check('  a je zvýrazněný', boxy[0].classList.contains('dnes'), true);
  check('druhý je zítra', /^Zítra /.test(boxy[1].querySelector('.kal-den-h').textContent), true);
  check('další už jménem dne',
    /^(pondělí|úterý|středa|čtvrtek|pátek|sobota|neděle) /.test(boxy[2].querySelector('.kal-den-h').textContent), true);
  check('prázdný den to řekne', boxy[1].querySelector('.kal-nic').textContent, 'nic');
  check('událost má čas a název', boxy[0].querySelectorAll('.kal-udalost').length, 2);
  check('  celodenní je první', boxy[0].querySelector('.kal-udalost').textContent.includes('Svátek'), true);
  check('  a píše se u ní „celý den"', boxy[0].querySelector('.kal-cas').textContent, 'celý den');
  check('  časovaná má hodinu', boxy[0].querySelectorAll('.kal-cas')[1].textContent, '09:00');
  // Adresa je v telefonu k navigaci; na zdi jen zabírá řádek, na kterém má být název
  check('  ale adresa se nepíše', /Benešov/.test(boxy[0].textContent), false);

  R.push('\\n3) Denní pohled: sloupec = kalendář');
  check('na širokém displeji je vidět denní pohled',
    getComputedStyle(document.getElementById('kalDenPohled')).display, 'flex');
  check('  a seznam dnů ustoupí', getComputedStyle(document.getElementById('kalDny')).display, 'none');

  const KAL = [
    { nazev: 'Family', barva: '#34AADC' }, { nazev: 'Lukáš', barva: '#8B8B8B' },
    { nazev: 'Zuzka', barva: '#FF2968' }, { nazev: 'Miki', barva: '#1D9A57' },
    { nazev: 'Elenka', barva: '#CC73E1' }
  ];
  const ud = (kal, odH, doH, nazev, extra) => Object.assign(
    { uid: nazev, kalendar: kal, od: denMs(0) + odH * 3600000, do: denMs(0) + doH * 3600000,
      celodenni: false, nazev, misto: null }, extra || {});
  const dd = dny(7);
  dd[0].udalosti = [
    ud('Lukáš', 6, 14, 'Let Praha–Řím'),
    ud('Lukáš', 8, 9, 'Porada'),                 // překrývá se s letem
    ud('Miki', 8, 12, 'Škola'),
    { uid: 'sv', kalendar: 'Family', od: denMs(0), do: denMs(1), celodenni: true, nazev: 'Svátek', misto: null }
  ];
  renderKalendar({ enabled: true, dnu: 7, days: dd, kalendare: KAL,
                   fetchedAt: new Date().toISOString(), error: null });

  const hlavy = [...document.querySelectorAll('#kalMrizka .kal-hlava')].map(h => h.textContent);
  // Dva dny vedle sebe: dnešek a zítřek, každý s pěti kalendáři
  check('sloupců je 2 × pět', hlavy.length, 10);
  check('  v zadaném pořadí', hlavy.slice(0, 5).join(', '), 'Family, Lukáš, Zuzka, Miki, Elenka');
  check('  a u zítřka znovu', hlavy.slice(5).join(', '), 'Family, Lukáš, Zuzka, Miki, Elenka');
  // Nadpisy dnů jsou v liště nad mřížkou, každý uprostřed nad svým dnem
  const dnyHlavy = [...document.querySelectorAll('#kalDenNazev .kal-den-hlava')];
  check('nad sloupci jsou dva dny', dnyHlavy.length, 2);
  check('  v mřížce se neopakují', document.querySelectorAll('#kalMrizka .kal-den-hlava').length, 0);
  check('  dnešek vlevo', /^Dnes /.test(dnyHlavy[0].textContent), true);
  check('  a oranžově', dnyHlavy[0].classList.contains('dnes'), true);
  check('  zítřek vpravo', /^Zítra /.test(dnyHlavy[1].textContent), true);
  const stred = r => (r.left + r.right) / 2;
  const hl = [...document.querySelectorAll('#kalMrizka .kal-hlava')].map(h => h.getBoundingClientRect());
  const stredSkupiny = (a, b) => (hl[a].left + hl[b].right) / 2;
  check('„Dnes" je uprostřed nad dneškem',
    Math.abs(stred(dnyHlavy[0].getBoundingClientRect()) - stredSkupiny(0, 4)) <= 2, true);
  check('„Zítra" uprostřed nad zítřkem',
    Math.abs(stred(dnyHlavy[1].getBoundingClientRect()) - stredSkupiny(5, 9)) <= 2, true);
  // Šipky u okrajů obrazovky, ne vedle nadpisu
  const pr = panel.getBoundingClientRect();
  check('šipka zpět u levého okraje', document.getElementById('kalPrev').getBoundingClientRect().left - pr.left <= 24, true);
  // Pravý okraj bez posuvníku (v headless prohlížeči zabírá místo, na iPadu ne)
  check('šipka vpřed u pravého okraje',
    pr.left + panel.clientLeft + panel.clientWidth - document.getElementById('kalNext').getBoundingClientRect().right <= 24, true);
  // Mřížka je o 1,5 × výšky „Aktualizovat" delší, patička zajede pod spodní hranu
  const pohled = document.getElementById('kalDenPohled').getBoundingClientRect();
  const obnovH = document.getElementById('kalObnov').getBoundingClientRect().height;
  const cs = getComputedStyle(panel);
  const vnitrek = panel.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  check('tlačítko „Aktualizovat" má 24 px', Math.round(obnovH), 24);
  check('mřížka je o 1,5 × tlačítka delší než místo nad patičkou',
    Math.abs(pohled.height - (vnitrek - 30 + 1.5 * obnovH)) <= 2, true);
  check('  patička je pod spodní hranou', document.querySelector('.kal-pata').getBoundingClientRect().top >= pr.bottom - parseFloat(cs.paddingBottom), true);
  const sloupce = [...document.querySelectorAll('#kalMrizka .kal-sloupec')];
  check('každý kalendář má svůj sloupec v obou dnech', sloupce.length, 10);
  check('  mezi dny je předěl', sloupce[5].classList.contains('kal-den-predel') && !sloupce[4].classList.contains('kal-den-predel'), true);
  check('osa jde od půlnoci do půlnoci',
    [...document.querySelectorAll('#kalMrizka .kal-hod')].map(h => h.textContent).slice(0, 3).join(','), '00:00,01:00,02:00');
  check('  a je jich čtyřiadvacet', document.querySelectorAll('#kalMrizka .kal-hod').length, 24);
  check('  a poslední je 23:00', [...document.querySelectorAll('#kalMrizka .kal-hod')].pop().textContent, '23:00');

  // Událost sedí na svém čase: 6:00 je čtvrtina dne od půlnoci
  const bloky = [...sloupce[1].querySelectorAll('.kal-blok')];
  check('let je ve sloupci Lukáš', bloky.length, 2);
  const let6 = bloky.find(b => /Let Praha/.test(b.textContent));
  // Umisťuje se v PROCENTECH dne, takže celý den je vidět naráz a nikam se neroluje
  check('  a začíná v šest ráno', Math.round(parseFloat(let6.style.top) / 100 * 24), 6);
  check('  s délkou osmi hodin', Math.round(parseFloat(let6.style.height.match(/([\\d.]+)%/)[1]) / 100 * 24), 8);
  // Panel je na zdi — celý den musí být vidět naráz, nikam se neroluje
  const mr = document.getElementById('kalMrizka');
  check('celý den se vejde bez rolování', mr.scrollHeight <= mr.clientHeight + 1, true);
  check('  a osa vyplní zbylou výšku', document.querySelector('.kal-osa').clientHeight > 400, true);
  // Vzhled podle předlohy: světlá výplň a barevný proužek vlevo, ne plocha syté barvy.
  // Na pěti sloupcích vedle sebe je sytá plocha nečitelná.
  check('blok má světlou výplň', /^rgba\\(/.test(let6.style.background), true);
  check('  a proužek v barvě kalendáře', let6.style.borderLeftColor, 'rgb(142, 142, 147)');
  // Překryv se nesmí schovat jeden za druhý — na zdi by to vypadalo prázdně
  check('překrývající se události jdou vedle sebe', /50%/.test(let6.style.width), true);
  check('celodenní má vlastní pruh nad osou',
    document.querySelectorAll('#kalMrizka .kal-cely-chip').length, 1);
  check('  a není v ose', sloupce[0].querySelectorAll('.kal-blok').length, 0);
  check('dnešek má čáru „teď"', document.querySelectorAll('#kalMrizka .kal-ted').length, 5);
  check('  jen v dnešních sloupcích', sloupce.slice(5).some(sl => sl.querySelector('.kal-ted')), false);
  // Událost zítřka patří do sloupců zítřka
  const dz = dny(7);
  dz[1].udalosti = [{ uid: 'z', kalendar: 'Miki', od: denMs(1) + 8 * 3600000, do: denMs(1) + 12 * 3600000,
    celodenni: false, nazev: 'Škola zítra', misto: null }];
  renderKalendar({ enabled: true, dnu: 7, days: dz, kalendare: KAL, fetchedAt: new Date().toISOString(), error: null });
  const sz = [...document.querySelectorAll('#kalMrizka .kal-sloupec')];
  check('zítřejší událost je ve sloupci Miki zítřka', sz[8].textContent.includes('Škola zítra'), true);
  check('  a ne v dnešku', sz.slice(0, 5).some(sl => sl.textContent.includes('Škola zítra')), false);
  check('dva dny se vejdou bez rolování do šířky',
    document.getElementById('kalMrizka').scrollWidth <= document.getElementById('kalMrizka').clientWidth + 1, true);
  // S jediným dnem v datech je vidět jen ten
  renderKalendar({ enabled: true, dnu: 1, days: dny(1), kalendare: KAL, fetchedAt: new Date().toISOString(), error: null });
  check('jediný den = jen jeho sloupce', document.querySelectorAll('#kalMrizka .kal-sloupec').length, 5);
  renderKalendar({ enabled: true, dnu: 7, days: dd, kalendare: KAL, fetchedAt: new Date().toISOString(), error: null });

  R.push('\\n3b) Přepínání dnů');
  check('název říká, že je dnes', /^Dnes /.test(document.getElementById('kalDenNazev').textContent), true);
  check('zpátky se nedá', document.getElementById('kalPrev').disabled, true);
  document.getElementById('kalNext').click();
  check('dopředu ano (zítra a pozítří)', /^Zítra /.test(document.getElementById('kalDenNazev').textContent), true);
  for (let i = 0; i < 10; i++) document.getElementById('kalNext').click();
  check('na konci dat vpravo pořád dva dny', document.querySelectorAll('#kalDenNazev .kal-den-hlava').length, 2);
  check('  a dál se nedá', document.getElementById('kalNext').disabled, true);
  document.getElementById('kalDenNazev').click();
  document.getElementById('kalNext').click();
  check('  a zítřek už čáru „teď" nemá', document.querySelectorAll('#kalMrizka .kal-ted').length, 0);
  document.getElementById('kalPrev').click();
  check('a zpátky na dnešek', /^Dnes /.test(document.getElementById('kalDenNazev').textContent), true);

  check('s otevřeným kalendářem svítí jen jeho záložka',
    [...document.querySelectorAll('#pageTabs .page-tab.active')].map(t => t.textContent).join(','), 'Kalendář/WX');
  R.push('\\n3d) Nadpis pryč, „načteno" dolů');
  // Nadpis „Kalendář" nad kalendářem jen bral výšku — v liště svítí záložka téhož
  // jména. „Načteno v…" je poznámka pod čarou a patří pod kalendář, ne nad něj.
  check('nad kalendářem už není nadpis', document.querySelectorAll('.kal-title').length, 0);
  const meta = document.getElementById('kalMeta');
  const pata = document.querySelector('.kal-pata');
  check('patička je poslední v panelu', panel.lastElementChild === pata, true);
  check('  a „načteno" je v ní', pata.contains(meta), true);
  check('  je pod mřížkou',
    meta.getBoundingClientRect().top >= document.getElementById('kalMrizka').getBoundingClientRect().bottom, true);
  check('  a pořád píše, kdy se to načetlo', /^Načteno v /.test(meta.textContent), true);
  // Tlačítko stojí vedle něj, ne někde nahoře
  const obnov = document.getElementById('kalObnov');
  check('tlačítko „Aktualizovat" je v patičce', pata.contains(obnov), true);
  check('  a je vedle „načteno"',
    Math.abs(obnov.getBoundingClientRect().top - meta.getBoundingClientRect().top) < 20, true);

  R.push('\\n3c) Barvy podle telefonu');
  // Sloupec musí mít tu barvu, kterou má kalendář v telefonu — jinak se na zdi hledá,
  // čí událost to vlastně je. Barva z iCloudu na to není: u sdílených kalendářů vrací
  // barvu toho, kdo sdílí, takže KAL schválně hlásí u Family modrou.
  const dc = dny(7);
  dc[0].udalosti = [
    ud('Family', 10, 11, 'Oběd', { misto: 'S-centrum' }),
    ud('Zuzka', 12, 13, 'Kadeřník'),
    ud('Lukáš', 8, 9, 'Porada'),
    ud('Lukáš', 15, 18, 'OK123 PRG-FCO', { zdroj: 'slouceno', puvod: 'Flying' }),
    ud('Lukáš', 19, 20, 'OK456 FCO-PRG', { zdroj: 'slouceno', puvod: 'Flying', barva: '#FF0000' }),
    ud('Zuzka', 14, 15, 'Třídní schůzka', { zdroj: 'slouceno', puvod: 'Zuzka Škola' })
  ];
  renderKalendar({ enabled: true, dnu: 7, days: dc, kalendare: KAL,
                   fetchedAt: new Date().toISOString(), error: null });
  const sl2 = [...document.querySelectorAll('#kalMrizka .kal-sloupec')];
  const blok = (i, jm) => [...sl2[i].querySelectorAll('.kal-blok')].find(b => b.textContent.includes(jm));
  check('Family je žlutá', blok(0, 'Oběd').style.borderLeftColor, 'rgb(255, 214, 10)');
  check('  i když iCloud hlásí modrou', KAL[0].barva, '#34AADC');
  check('Zuzka vínová (jako kolečko v telefonu)', blok(2, 'Kadeřník').style.borderLeftColor, 'rgb(142, 42, 76)');
  check('Zuzka Škola ve Zuzčině sloupci, fialová', blok(2, 'Třídní') && blok(2, 'Třídní').style.borderLeftColor, 'rgb(166, 138, 232)');
  check('Flying u Lukáše tmavě modrý (barva z telefonu, ne z iCloudu)', blok(1, 'OK456') && blok(1, 'OK456').style.borderLeftColor, 'rgb(28, 63, 158)');
  check('Lukáš šedý', blok(1, 'Porada').style.borderLeftColor, 'rgb(142, 142, 147)');
  // Létání chodí z odebíraného kalendáře a slévá se k Lukášovi — jen modře
  check('létání je v Lukášově sloupci', !!blok(1, 'OK123'), true);
  check('  ale modré, ne šedé', blok(1, 'OK123').style.borderLeftColor, 'rgb(28, 63, 158)');

  // Karta je bílá: žlutá ani světle šedá se na ní nepřečtou. Text se proto ztmavuje,
  // dokud nemá kontrast 4,5:1 — proužek a výplň zůstávají v barvě z telefonu.
  // Měří se proti podkladu, na kterém text OPRAVDU sedí (světlá výplň bloku, ne bílá),
  // a se započtenou průhledností — zeslabený text je stejně nečitelný jako světlý.
  const rgb = s => (s.match(/[\\d.]+/g) || []).map(Number);
  const kan = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const jas = c => 0.2126 * kan(c[0]) + 0.7152 * kan(c[1]) + 0.0722 * kan(c[2]);
  const pomer = (fg, bg) => (jas(bg) + 0.05) / (jas(fg) + 0.05);
  check('kontrolní výpočet sedí',
    Math.round(pomer([0, 0, 0], [255, 255, 255]) * 100) / 100, 21);
  const citelnost = el => {
    const blok = el.closest('.kal-blok');
    const v = rgb(blok.style.background);                 // rgba(r,g,b,alfa) na bílé kartě
    const bg = [0, 1, 2].map(i => v[i] * v[3] + 255 * (1 - v[3]));
    const pruhl = parseFloat(getComputedStyle(el).opacity);
    const fg = rgb(getComputedStyle(el).color).map((c, i) => c * pruhl + bg[i] * (1 - pruhl));
    return pomer(fg, bg);
  };
  const vsechny = [...document.querySelectorAll('#kalMrizka .kal-blok')];
  check('bloků je na co koukat', vsechny.length, 6);
  check('název v bloku je čitelný',
    vsechny.every(b => citelnost(b.querySelector('b')) >= 4.5), true);
  check('  a čas pod ním taky', vsechny.every(b => citelnost(b.querySelector('.kal-blok-cas')) >= 4.5), true);
  check('  a názvy sloupců taky',
    [...document.querySelectorAll('#kalMrizka .kal-hlava')]
      .every(h => pomer(rgb(getComputedStyle(h).color), [255, 255, 255]) >= 4.5), true);
  // Hodinová událost je na dvě řádky moc nízká: z času pod názvem by koukala půlka
  // písmen. Takový blok má název i čas na jedné řádce.
  check('ani v denním pohledu není adresa', /Benešov|S-centrum/.test(
    document.getElementById('kalMrizka').textContent), false);
  check('nic z bloků nevykoukává',
    vsechny.every(b => b.scrollHeight <= b.clientHeight + 1), true);
  check('  hodinovka má čas vedle názvu',
    blok(1, 'Porada').classList.contains('kal-blok-uzky'), true);
  check('  a dlouhá událost pod ním', blok(1, 'OK123').classList.contains('kal-blok-uzky'), false);
  // Ztmavit se nesmí až na černou — barva je to, podle čeho se sloupec pozná
  const cZuzka = rgb(getComputedStyle(blok(2, 'Kadeřník')).color);
  check('  ale text si barvu nechá', cZuzka[0] > cZuzka[2] + 20, true);

  R.push('\\n3e) Cesta do práce modře šrafovaně');
  const dce = dny(7);
  dce[0].udalosti = [
    ud('Lukáš', 13, 14, 'Cesta do práce', { zdroj: 'slouceno', puvod: 'Flying', cesta: true }),
    ud('Lukáš', 15, 18, 'OK123 PRG-FCO', { zdroj: 'slouceno', puvod: 'Flying' })
  ];
  renderKalendar({ enabled: true, dnu: 7, days: dce, kalendare: KAL,
                   fetchedAt: new Date().toISOString(), error: null });
  const blokC = [...document.querySelectorAll('#kalMrizka .kal-blok')].find(b => b.textContent.includes('Cesta'));
  check('cesta má modrý proužek', blokC && blokC.style.borderLeftColor, 'rgb(47, 111, 219)');
  check('  a šrafovanou výplň', blokC && /repeating-linear-gradient/.test(blokC.style.background), true);
  const blokL = [...document.querySelectorAll('#kalMrizka .kal-blok')].find(b => b.textContent.includes('OK123'));
  check('  let šrafu nemá', /gradient/.test(blokL.style.background), false);

  R.push('\\n4) Když to ještě není nastavené');
  renderKalendar({ enabled: false, dnu: 7, days: [], fetchedAt: null, error: null });
  check('řekne, že chybí přihlášení',
    /Zatím nenastavený/.test(document.getElementById('kalMeta').textContent), true);
  check('  a nekreslí prázdné dny', document.querySelectorAll('#kalDny .kal-den').length, 0);
  renderKalendar({ enabled: true, dnu: 7, days: dny(7), fetchedAt: null, error: null });
  check('před prvním stažením to taky řekne',
    /Čeká se na první stažení/.test(document.getElementById('kalMeta').textContent), true);
  renderKalendar({ enabled: true, dnu: 7, days: dny(7), fetchedAt: new Date().toISOString(), error: 'iCloud odmítl přihlášení (je to heslo pro aplikaci?)' });
  check('chyba v patě není (je v Logu problémů), jen čas načtení',
    /^Načteno v /.test(document.getElementById('kalMeta').textContent), true);
  // Poslední známý týden zůstane — výpadek iCloudu nemá vygumovat obrazovku
  check('  a dny zůstanou vykreslené', document.querySelectorAll('#kalDny .kal-den').length, 7);

  R.push('\\n4b) DutyLog je odpojený');
  check('řádek o pracovním rozpisu už v appce není', document.getElementById('kalDuty'), null);

  R.push('\\n5) Diagnostika napojení');
  // Ladit napojení jde jen naostro (přihlašovací údaje jsou na serveru), takže
  // tlačítko musí být po ruce právě tehdy, když je co ladit — a jinak nepřekážet.
  const diagBtn = document.getElementById('kalDiagBtn');
  renderKalendar({ enabled: true, dnu: 7, days: dny(7), fetchedAt: new Date().toISOString(),
                   error: 'hledání kalendářů: Nenašel jsem žádný kalendář s událostmi' });
  check('při chybě se tlačítko nabídne', diagBtn.hidden, false);
  renderKalendar({ enabled: true, dnu: 7, days: [], fetchedAt: null, error: null });
  check('  i když ještě nic nedorazilo', diagBtn.hidden, false);
  const sDaty = dny(7);
  sDaty[0].udalosti = [{ uid: 'q', od: denMs(0), do: denMs(1), celodenni: true, nazev: 'Něco', misto: null }];
  renderKalendar({ enabled: true, dnu: 7, days: sDaty, fetchedAt: new Date().toISOString(), error: null });
  check('když to jede, tlačítko nepřekáží', diagBtn.hidden, true);
  renderKalendar({ enabled: false, dnu: 7, days: [], fetchedAt: null, error: null });
  check('  a bez nastavení taky ne', diagBtn.hidden, true);

  R.push('\\n6) Sám se vrátí ke kalendáři');
  // Kdo si na zdi odskočí na Ovládání, nemusí nic vracet. Čeká se na klid: kdyby se
  // odpočet nerestartoval, přepnulo by to stránku někomu pod rukama.
  document.querySelectorAll('#pageTabs .page-tab:not(.page-tab-kal)')[2].click();
  check('odskok na jinou stránku kalendář zavře', panel.hidden, true);
  let odlozeno = null;
  const puvodniTimeout = window.setTimeout;
  window.setTimeout = (fn, ms) => { odlozeno = { fn: fn, ms: ms }; return 0; };
  window.dispatchEvent(new Event('pointerdown'));
  window.setTimeout = puvodniTimeout;
  check('dotek nastartuje odpočet', odlozeno && odlozeno.ms, 5 * 60 * 1000);
  odlozeno.fn();
  check('  a po pěti minutách klidu je kalendář zpátky', panel.hidden, false);
  // Otočený iPad je úzký displej. Odpočet mohl naskočit ještě na šířku, přepnout
  // se ale nesmí — na výšku je denní pohled schovaný a zbyla by prázdná obrazovka.
  document.querySelectorAll('#pageTabs .page-tab:not(.page-tab-kal)')[2].click();
  window.setTimeout = (fn, ms) => { odlozeno = { fn: fn, ms: ms }; return 0; };
  window.dispatchEvent(new Event('pointerdown'));
  window.setTimeout = puvodniTimeout;
  const puvodniMM = window.matchMedia;
  window.matchMedia = () => ({ matches: false });
  odlozeno.fn();
  window.matchMedia = puvodniMM;
  check('na úzkém displeji se nepřepne', panel.hidden, true);

  R.push('\\n7) Listování prstem');
  // Dny leží pomyslně vpravo od pásu stránek: tah doleva jde na zítřek, tah doprava
  // na včerejšek — a z dneška, kde žádný předchozí den není, se stejným tahem vyjde
  // zpátky do appky. Bez toho by se z kalendáře dalo ven jen přes lištu.
  zalozka.click();
  renderKalendar({ enabled: true, dnu: 7, days: dd, kalendare: KAL,
                   fetchedAt: new Date().toISOString(), error: null });
  const nazev = () => document.getElementById('kalDenNazev').textContent;
  const tah = (dx, dy) => {
    panel.dispatchEvent(new PointerEvent('pointerdown', { clientX: 600, clientY: 400, bubbles: true }));
    panel.dispatchEvent(new PointerEvent('pointerup',
      { clientX: 600 + dx, clientY: 400 + (dy || 0), bubbles: true }));
  };
  check('začínáme na dnešku', /^Dnes /.test(nazev()), true);
  tah(-200);
  check('tah doleva ukáže zítřek', /^Zítra /.test(nazev()), true);
  tah(-200);
  check('  a další tah pozítří', /^Dnes |^Zítra /.test(nazev()), false);
  tah(200); tah(200);
  check('tah doprava se vrací', /^Dnes /.test(nazev()), true);
  // Klepnutí ani rolování prstem nahoru nesmí listovat
  tah(-20);
  check('krátký tah je klepnutí, ne listování', /^Dnes /.test(nazev()), true);
  tah(-200, 400);
  check('  a svislý tah je rolování', /^Dnes /.test(nazev()), true);
  // Poslední tah doprava už nemá kam v kalendáři jít — vede zpátky do appky
  // Kalendář leží v liště hned za Připomínkami — tah doprava vede na ně
  const wrapK = document.getElementById('sliderWrap');
  const puvodniScroll = wrapK.scrollTo;
  let kamK = null;
  wrapK.scrollTo = o => { kamK = o.left; };
  tah(200);
  wrapK.scrollTo = puvodniScroll;
  check('z dneška doprava se vyjde na stránky', panel.hidden, true);
  const vid = [...wrapK.querySelectorAll('.slide:not([hidden])')];
  check('  a to na Připomínky', Math.round(kamK), Math.round(stranaNaStred(vid.indexOf(document.getElementById('pripominkySlide')))));
  check('  a pás stránek je zpátky', document.getElementById('sliderWrap').style.display, '');

  R.push('\\n8) Slide animace');
  // Na zdi se mezi včerejškem a zítřkem jinak nepozná, že se vůbec něco stalo.
  // Nový den přijíždí z té strany, odkud jde — a panel zprava, kde v liště leží.
  zalozka.click();
  check('panel přijíždí zprava', panel.classList.contains('kal-panel-prichod'), true);
  check('  a animace opravdu běží', getComputedStyle(panel).animationName, 'kal-zprava');
  renderKalendar({ enabled: true, dnu: 7, days: dd, kalendare: KAL,
                   fetchedAt: new Date().toISOString(), error: null });
  const mrizka = document.getElementById('kalMrizka');
  document.getElementById('kalNext').click();
  check('další den přijíždí zprava', getComputedStyle(mrizka).animationName, 'kal-zprava');
  document.getElementById('kalPrev').click();
  check('  a předchozí zleva', getComputedStyle(mrizka).animationName, 'kal-zleva');
  // Obě třídy naráz by znamenaly, že se ta stará neuklidila a druhý přesun neanimuje
  check('  jen jedna třída naráz', mrizka.classList.contains('kal-den-dopredu'), false);
  tah(-200);
  check('prstem stejně jako šipkou', getComputedStyle(mrizka).animationName, 'kal-zprava');
  // Na kraji týdne se nikam nepřesouvá, tak se nemá ani animovat
  for (let i = 0; i < 6; i++) tah(-200);
  check('  (jsme na konci týdne)', /^Dnes |^Zítra /.test(nazev()), false);
  mrizka.classList.remove('kal-den-dopredu', 'kal-den-zpet');
  tah(-200);
  check('na kraji týdne se neanimuje', getComputedStyle(mrizka).animationName, 'none');

  R.push('\\n9) Klik na datum a ruční aktualizace');
  // Po prolistování týdne je skok na dnešek kratší než šestkrát šipka. Jsme na konci
  // týdne z předchozí části, takže je co přeskakovat.
  check('  (jsme pořád na konci týdne)', /^Dnes /.test(nazev()), false);
  document.getElementById('kalDenNazev').click();
  check('klik na datum skočí na dnešek', /^Dnes /.test(nazev()), true);
  check('  a přijede zleva, jako by se listovalo zpátky',
    getComputedStyle(mrizka).animationName, 'kal-zleva');
  mrizka.classList.remove('kal-den-dopredu', 'kal-den-zpet');
  document.getElementById('kalDenNazev').click();
  check('  na dnešku už klik nic nedělá', getComputedStyle(mrizka).animationName, 'none');

  // Tlačítko říká serveru, ať stáhne hned — jinak se čeká až na další kolo polleru
  const volani = [];
  const puvodniFetch = window.fetch;
  window.fetch = async (url, opts) => {
    volani.push((opts && opts.method) + ' ' + url);
    return { ok: true, status: 200, json: async () => ({ ok: true, calendar:
      { enabled: true, dnu: 7, days: dd, kalendare: KAL, fetchedAt: new Date().toISOString(), error: null } }) };
  };
  obnov.click();
  check('  a než se to stáhne, nejde mačkat', obnov.disabled, true);
  await new Promise(r => setTimeout(r, 30));
  window.fetch = puvodniFetch;
  check('tlačítko si o stažení řekne', volani.join(','), 'POST /api/calendar/refresh');
  check('  a překreslí tím, co přišlo zpátky',
    document.querySelectorAll('#kalMrizka .kal-hlava').length, 10);
  check('  a zase se dá zmáčknout', obnov.disabled, false);

  R.push('\\n10) Čtrnáct dní a Přehled');
  const d14 = dny(14);
  const casU = (o, h, nazev, kalendar, extra) => Object.assign({ uid: nazev + o, od: denMs(o) + h * 3600000,
    do: denMs(o) + (h + 1) * 3600000, celodenni: false, nazev, misto: null, kalendar }, extra || {});
  d14[0].udalosti = [casU(0, 9, 'Zubař', 'Lukáš'), casU(0, 14, 'Let OK123 PRG–FCO–PRG a pak ještě dlouhý popis', 'Lukáš', { puvod: 'Flying' })];
  d14[3].udalosti = Array.from({ length: 30 }, (_, i) => casU(3, 6 + i * 0.5, 'Schůzka ' + i, 'Family'));
  d14[9].udalosti = [casU(9, 10, 'Trénink', 'Miki')];
  renderKalendar({ enabled: true, dnu: 14, days: d14, kalendare: KAL, fetchedAt: new Date().toISOString(), error: null });
  document.getElementById('kalDenNazev').click();
  for (let i = 0; i < 20; i++) document.getElementById('kalNext').click();
  check('listuje se až k 14. dni (vpravo 13. a 14.)',
    [...document.querySelectorAll('#kalDenNazev .kal-den-hlava')].length === 2 && document.getElementById('kalNext').disabled, true);
  document.getElementById('kalDenNazev').click();
  const prBtn = document.getElementById('kalPrehledBtn');
  const prehled = document.getElementById('kalPrehled');
  check('tlačítko Přehled je dole v patičce', prBtn.closest('.kal-pata') !== null && prBtn.textContent, 'Přehled');
  check('  zatím je přehled schovaný', prehled.hidden, true);
  prBtn.click();
  const bunky = [...prehled.querySelectorAll('.kal-p-den')];
  check('Přehled ukáže 14 dní', bunky.length, 14);
  check('  denní pohled je schovaný', getComputedStyle(document.getElementById('kalDenPohled')).display, 'none');
  check('  tlačítko teď vede zpátky', prBtn.textContent, 'Den');
  check('první je „Dnes" a orámovaný', /^Dnes /.test(bunky[0].querySelector('.kal-p-h').textContent) && bunky[0].classList.contains('dnes'), true);
  check('další dny krátce (Po 5. 10.)', /^(Po|Út|St|Čt|Pá|So|Ne) \\d+\\. \\d+\\.$/.test(bunky[2].querySelector('.kal-p-h').textContent), true);
  const zub = bunky[0].querySelector('.kal-p-u');
  check('událost má čas a název', zub.querySelector('.kal-p-cas').textContent + ' ' + zub.querySelector('.kal-p-nazev').textContent, '09:00 Zubař');
  const letRadek = bunky[0].querySelectorAll('.kal-p-u')[1];
  const bFlying = (() => { const x = document.createElement('i'); x.style.color = kalBarva({ nazev: 'Flying' }, 0); return x.style.color; })();
  check('  sloučený kalendář má svou barvu (Flying)', letRadek.querySelector('.kal-p-tecka').style.background, bFlying);
  const nz = letRadek.querySelector('.kal-p-nazev');
  check('  dlouhý název je na jeden řádek', nz.getBoundingClientRect().height < 20 && nz.scrollWidth > nz.clientWidth, true);
  const vic = bunky[3].querySelector('.kal-p-vic');
  check('přeplněný den ukáže „+N další"', !!vic && /^\\+\\d+ další$/.test(vic.textContent), true);
  check('  a obsah z buňky nevytéká', bunky[3].querySelector('.kal-p-seznam').scrollHeight <= bunky[3].querySelector('.kal-p-seznam').clientHeight + 1, true);
  const prR = prehled.getBoundingClientRect();
  check('celý přehled je na jedné obrazovce', prR.bottom <= window.innerHeight + 40 && prR.height > 200, true);
  if (window.innerWidth >= 700) {
    check('  na iPadu dva týdny po sedmi', Math.round(bunky[7].getBoundingClientRect().left) === Math.round(bunky[0].getBoundingClientRect().left)
      && bunky[7].getBoundingClientRect().top > bunky[6].getBoundingClientRect().top, true);
  }
  bunky[9].click();
  check('klepnutí na den ukáže ten den', /Trénink/.test(document.getElementById('kalMrizka').textContent), true);
  check('  a přehled se zavře', prehled.hidden, true);
  check('  tlačítko je zase Přehled', prBtn.textContent, 'Přehled');
  prBtn.click(); prBtn.click();
  check('„Den" vrátí denní pohled', getComputedStyle(document.getElementById('kalDenPohled')).display !== 'none' || window.innerWidth < 1000, true);

  R.push('\\n11) Klepnutí na událost: detail');
  d14[0].udalosti = [casU(0, 9, 'Zubař', 'Lukáš', { misto: 'Benešov, Masarykovo nám. 1' }),
    casU(0, 14, 'Let OK123 PRG–FCO–PRG a pak ještě hodně dlouhý popis, který se do bloku nevejde', 'Lukáš', { puvod: 'Flying' }),
    { uid: 'sv', od: denMs(0), do: denMs(1), celodenni: true, nazev: 'Státní svátek', misto: null, kalendar: 'Family' }];
  renderKalendar({ enabled: true, dnu: 14, days: d14, kalendare: KAL, fetchedAt: new Date().toISOString(), error: null });
  document.getElementById('kalDenNazev').click();
  const detail = document.getElementById('kalDetail');
  check('detail je zavřený', detail.hidden, true);
  const blokyD = [...document.querySelectorAll('#kalMrizka .kal-blok')];
  const blokLet = blokyD.find(b => /OK123/.test(b.textContent));
  blokLet.click();
  const karta = document.getElementById('kalDetailKarta');
  check('klepnutí na událost otevře detail', detail.hidden, false);
  check('  s celým názvem', karta.querySelector('.kal-detail-nazev').textContent,
    'Let OK123 PRG–FCO–PRG a pak ještě hodně dlouhý popis, který se do bloku nevejde');
  check('  čas od–do', /· 14:00–15:00$/.test(karta.querySelectorAll('.kal-detail-radek')[0].textContent), true);
  check('  a kalendář i s původem', karta.querySelector('.kal-detail-kal').textContent, 'Flying · Lukáš');
  const nzR = karta.querySelector('.kal-detail-nazev').getBoundingClientRect();
  check('  název se celý vejde (zalamuje se)', nzR.right <= karta.getBoundingClientRect().right + 1 && nzR.height > 30, true);
  karta.click();
  check('klepnutí na kartu ji nezavře', detail.hidden, false);
  detail.click();
  check('klepnutí vedle ji zavře', detail.hidden, true);
  blokyD.find(b => /Zubař/.test(b.textContent)).click();
  check('místo je v detailu vidět', karta.textContent.includes('Benešov, Masarykovo nám. 1'), true);
  detail.click();
  document.querySelector('#kalMrizka .kal-cely-chip').click();
  check('celodenní: „celý den"', /· celý den$/.test(karta.querySelectorAll('.kal-detail-radek')[0].textContent), true);
  detail.click();
  // Samo se zavře (v appce po 15 s; tady zkrácené)
  kalDetailMs = 60;
  blokLet.click();
  await new Promise(r => setTimeout(r, 120));
  check('samo se zavře po čase', detail.hidden, true);
  kalDetailMs = 15000;
  check('  výchozí je 15 s', kalDetailMs, 15000);
  // V Přehledu událost otevře detail a den nepřepne
  prBtn.click();
  const radekP = [...document.querySelectorAll('#kalPrehled .kal-p-u')].find(r => /Zubař/.test(r.textContent));
  radekP.click();
  check('v Přehledu klepnutí na událost otevře detail', detail.hidden, false);
  check('  a Přehled zůstane', document.getElementById('kalPrehled').hidden, false);
  detail.click();
  prBtn.click();
  // Zavření kalendáře zavře i detail
  blokLet.isConnected && blokLet.click();
  document.querySelector('#kalMrizka .kal-blok').click();
  kalOtevri(false);
  check('zavření kalendáře zavře i detail', detail.hidden, true);
  kalOtevri(true);
  // Telefonní seznam dnů: řádek události otevře detail taky
  document.querySelector('#kalDny .kal-udalost').click();
  check('řádek v telefonním seznamu otevře detail', detail.hidden, false);
  detail.click();

  R.push('\\n12) Bez doteku zpátky na dnes a zítra');
  kalOtevri(true);
  document.getElementById('kalDenNazev').click();
  for (let i = 0; i < 4; i++) document.getElementById('kalNext').click();
  check('prolistováno dopředu', kalDenIndex, 4);
  prBtn.click();
  document.querySelector('#kalPrehled .kal-p-u').click();
  check('  s Přehledem a detailem', !document.getElementById('kalPrehled').hidden && !detail.hidden, true);
  // Čerstvý dotek: pod rukama se nic nemění
  ipadDotekAt = Date.now();
  ipadKontrola(Date.now());
  check('dokud se na displej sahá, nic se nepřepne', kalDenIndex + ' ' + kalPrehledZap, '4 true');
  // Pět minut klidu: zpátky na dnes a zítra
  ipadDotekAt = 0;
  ipadKontrola(Date.now() + KAL_VYCHOZI_MS + 1000);
  check('po klidu je kalendář na dnešku', kalDenIndex, 0);
  check('  nadpis Dnes', /^Dnes /.test(document.getElementById('kalDenNazev').textContent), true);
  check('  Přehled vypnutý', document.getElementById('kalPrehled').hidden, true);
  check('  detail zavřený', detail.hidden, true);
  check('  a kalendář otevřený', kalPanelEl.hidden, false);

  R.push('\\n12b) Přidání dlouhým stiskem a mazání');
  {
    const puvFetch = window.fetch, posl = [];
    window.fetch = async (u, o) => { posl.push({ u, b: o && o.body ? JSON.parse(o.body) : null }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
    const pock = ms => new Promise(r => setTimeout(r, ms));
    d14[0].udalosti = [{ ...casU(0, 9, 'Porada', 'Lukáš'), uid: 'por', vyskyt: 5, opakovana: true }];
    renderKalendar({ enabled: true, dnu: 14, days: d14, kalendare: KAL, kalendareZapis: [...KAL, { nazev: 'Flying', barva: '#888888' }], fetchedAt: new Date().toISOString(), error: null });
    const nova = document.getElementById('kalNova'), h = id => document.getElementById('kalNova' + id);
    const sl = [...document.querySelectorAll('#kalMrizka .kal-sloupec')].find(x => x.dataset.kalendar === 'Zuzka');
    const r = sl.getBoundingClientRect();
    const drz = async (el, ms, x, y, posun = 0) => {
      const o = { bubbles: true, cancelable: true, isPrimary: true, clientX: x, clientY: y };
      el.dispatchEvent(new PointerEvent('pointerdown', o));
      if (posun) el.dispatchEvent(new PointerEvent('pointermove', { ...o, clientY: y + posun }));
      await pock(ms);
      el.dispatchEvent(new PointerEvent('pointerup', { ...o, clientY: y + posun }));
      el.dispatchEvent(new MouseEvent('click', o));
    };
    const x = r.left + r.width / 2, y = r.top + r.height * (14.6 / 24);
    await drz(sl, 100, x, y);
    check('krátké klepnutí nic neotevře', nova.hidden, true);
    await drz(sl, 600, x, y, 30);
    check('tah prstem taky ne', nova.hidden, true);
    await drz(sl, 600, x, y);
    check('dlouhý stisk otevře novou událost', nova.hidden, false);
    check('  den, čas po půlhodinách a kalendář sloupce', [h('OdD').value === den(0), h('OdC').value, h('DoC').value, h('Kal').value].join(' '), 'true 14:30 15:30 Zuzka');
    check('  bez názvu nejde uložit', h('Pridat').disabled, true);
    check('  jde vybrat i slitý kalendář', [...h('Kal').options].some(o => o.value === 'Flying'), true);
    h('Nazev').value = 'Večeře'; h('Nazev').dispatchEvent(new Event('input'));
    h('OdC').value = '23:30'; h('OdC').dispatchEvent(new Event('change'));
    check('  posun začátku posune konec (i přes půlnoc)', h('DoC').value + ' ' + (h('DoD').value === den(1)), '00:30 true');
    h('DoD').value = den(0); h('DoD').dispatchEvent(new Event('change'));
    check('  konec před začátkem nejde uložit', h('Pridat').disabled, true);
    h('DoD').value = den(1); h('DoD').dispatchEvent(new Event('change'));
    h('Pridat').click();
    await pock(50);
    const p1 = posl.find(q => /udalost/.test(q.u)).b;
    check('  odešle se, co je ve formuláři', [p1.nazev, p1.od === den(0) + 'T23:30', p1.do === den(1) + 'T00:30', p1.kalendar, p1.celodenni].join(' '), 'Večeře true true Zuzka false');
    check('  a list se zavře', nova.hidden, true);
    const cely = [...document.querySelectorAll('#kalMrizka .kal-cely')][0], rc = cely.getBoundingClientRect();
    await drz(cely, 600, rc.left + 3, rc.top + 3);
    check('stisk v řádku „celý den" → celodenní', h('Cely').checked + ' ' + h('OdC').hidden, 'true true');
    document.getElementById('kalNovaZrusit').click();
    const bl = [...document.querySelectorAll('#kalMrizka .kal-blok')].find(b => /Porada/.test(b.textContent));
    await pock(400);
    bl.click();
    const tl = () => [...document.querySelectorAll('#kalDetailKarta .kal-detail-akce button')];
    check('detail má Smazat událost', tl().map(b => b.textContent).join(), 'Smazat událost');
    tl()[0].click();
    check('  opakovaná se ptá, co smazat', tl().map(b => b.textContent).join('|'), 'Smazat jen tuto událost|Smazat celou řadu (i minulé)|Zrušit');
    check('  bez potvrzení se nic neodešle', posl.some(q => /smazat/.test(q.u)), false);
    tl()[0].click();
    await pock(50);
    const p2 = posl.find(q => /smazat/.test(q.u)).b;
    check('  odešle uid, výskyt a rozsah', [p2.uid, p2.vyskyt, p2.rozsah, p2.kalendar].join(), 'por,5,tato,Lukáš');
    check('  a detail se zavře', detail.hidden, true);
    const rz = rezimApky;
    rezimApky = 'miky';
    kalDetailOtevri(d14[0].udalosti[0]);
    check('dětský profil nemaže ani nepřidává', tl().length + ' ' + kalSmiMenit(), '0 false');
    kalDetailZavri();
    rezimApky = rz;
    window.fetch = puvFetch;
  }

  R.push('\\n13) Mikiho barvy podle vzoru z telefonu');
  d14[0].udalosti = [casU(0, 17, 'Třídní schůzka', 'Miki'), casU(0, 9, 'Kadeřník', 'Zuzka')];
  renderKalendar({ enabled: true, dnu: 14, days: d14, kalendare: KAL, fetchedAt: new Date().toISOString(), error: null });
  const bMiki = [...document.querySelectorAll('#kalMrizka .kal-blok')].find(b => /Třídní/.test(b.textContent));
  const csM = getComputedStyle(bMiki);
  check('proužek #3b8b25', csM.borderLeftColor, 'rgb(59, 139, 37)');
  const fill = csM.backgroundColor.match(/[0-9.]+/g).map(Number);
  // Výplň je proužek s průhledností 0,15 → na bílé #e1eedd
  const naBile = fill.slice(0, 3).map(c => Math.round(c * fill[3] + 255 * (1 - fill[3])));
  check('výplň jako ve vzoru (#e1eedd)', naBile.every((c, j) => Math.abs(c - [225, 238, 221][j]) <= 2), true);
  check('název tmavě zelený (#1f4215)', getComputedStyle(bMiki.querySelector('b')).color, 'rgb(31, 66, 21)');
  check('čas zelený (#2d651d)', getComputedStyle(bMiki.querySelector('.kal-blok-cas')).color, 'rgb(45, 101, 29)');
  const bZuz = [...document.querySelectorAll('#kalMrizka .kal-blok')].find(b => /Kadeřník/.test(b.textContent));
  check('ostatní kalendáře beze změny (Zuzka)', bZuz.style.color, (() => { const x = document.createElement('i'); x.style.color = kalCitelna(kalBarva({ nazev: 'Zuzka' }, 0), 0.14); return x.style.color; })());

  R.push('\\n14) Dopoledne místo zítřka počasí');
  {
    const puvodniNow = Date.now;
    const v7 = denMs(0) + 7 * 3600000;
    const H = 3600000;
    const POC = { ted: { tempC: 6.4, pocitC: 3.1, oblacnost: 75, kod: 803, noc: false, popis: 'oblačno' }, minC: 2.2, maxC: 13.6,
      hodiny: [{ t: v7 - H, tempC: 5, pop: 0, mm: 0, kod: 803 }, { t: v7 + 2 * H, tempC: 9, pop: 10, mm: 0, kod: 801 },
        { t: v7 + 5 * H, tempC: 13, pop: 70, mm: 1.6, kod: 500 }, { t: v7 + 8 * H, tempC: 11, pop: 40, mm: 0.8, kod: 500 },
        { t: v7 + 11 * H, tempC: 7, pop: 0, mm: 0, kod: 800, noc: true }],
      srazky: { pop: 70, mm: 2.4, od: v7 + 5 * H }, vychodMs: denMs(0) + 7 * H + 12 * 60000, zapadMs: denMs(0) + 16 * H + 45 * 60000 };
    const poc = document.getElementById('kalPocasi');
    const nazvy = () => [...document.querySelectorAll('#kalDenNazev .kal-den-hlava')].map(h => h.textContent.replace(/ .*/, '')).join(',');
    kalOtevri(true);
    kalPrehledPrepni(false);
    renderKalendar({ enabled: true, dnu: 14, days: d14, kalendare: KAL, fetchedAt: new Date().toISOString(), error: null });
    Date.now = () => v7;
    kalDenIndex = 0;
    pocasiDnesData = null;
    renderKalDen();
    check('v 7:00 bez dat: dnes a zítra', nazvy() + ' ' + poc.hidden, 'Dnes,Zítra true');
    pocasiDnesData = POC;
    renderKalDen();
    check('v 7:00 s počasím: místo zítřka počasí', nazvy() + ' ' + poc.hidden, 'Dnes,Počasí false');
    check('  mřížka jen s dneškem', document.getElementById('kalMrizka').style.getPropertyValue('--sloupcu'), String(KAL.length));
    // Rozjetá animace listování z dřívějška by mřížku posunula
    kalMrizkaEl.classList.remove('kal-den-dopredu', 'kal-den-zpet');
    const rm = document.getElementById('kalMrizka').getBoundingClientRect(), rp = poc.getBoundingClientRect();
    check('  počasí vpravo vedle mřížky, nahoře, nad auty víc než půl', rp.left > rm.right - 1 && Math.abs(rp.top - rm.top) < 2 && rp.height > rm.height / 2, true);
    // Pod počasím auta vedle sebe (BMW i5, VW Multivan) — jen ke čtení
    const auta = document.getElementById('kalAuta');
    const ra = auta.getBoundingClientRect();
    check('  pod počasím box s auty', !auta.hidden && ra.top > rp.bottom - 1 && Math.abs(ra.bottom - rm.bottom) < 2 && Math.abs(ra.left - rp.left) < 2, true);
    const ka = [...auta.querySelectorAll('.kal-auto')];
    check('  dvě karty: BMW i5 a VW Multivan', ka.map(k => k.querySelector('img').alt).join(','), 'BMW i5,VW Multivan');
    check('  bez dat pomlčka', ka.map(k => k.querySelector('.kal-auto-cislo').textContent).join(','), '–,–');
    const r0 = ka[0].querySelector('.kal-auto-foto').getBoundingClientRect(), r1 = ka[1].querySelector('.kal-auto-foto').getBoundingClientRect();
    const zapis = c => [...c.children].map(e => [...e.querySelectorAll('svg')].map(v => v.dataset.ikona + ' ').join('') + e.textContent).join(' | ').replace(/\\u00a0/g, ' ');
    const cislo = i => zapis(auta.querySelectorAll('.kal-auto-cislo')[i]);
    const naBode = x => { const e = document.elementFromPoint(ra.left + ra.width * x, ra.top + ra.height / 2); return e && e.closest('.kal-auto') && [...auta.children].indexOf(e.closest('.kal-auto')); };
    check('  klepnutí vlevo i5, vpravo VW', naBode(0.2) + ' ' + naBode(0.8), '0 1');
    check('  vedle sebe, stejně velké', Math.abs(r0.top - r1.top) < 2 && r1.left > r0.left + r0.width * 0.8 && Math.abs(r0.width - r1.width) < 2, true);
    check('  s fotkami', ka.map(k => k.querySelector('img').getAttribute('src')).join(','), '/i5.webp,/vw.webp');
    const bmwPuv = bmwData, autoPuv = autoData;
    renderBmw({ pripojeno: true, stream: true, 
      ev: { stav: { socPct: 46, dojezdKm: 210, nabijeni: 'NOCHARGING' } } });
    renderAuto({ kdy: Date.now(), zive: true, stav: { soc: 81, dojezdKm: 395 } });
    const ka2 = [...auta.querySelectorAll('.kal-auto')];
    const cisla = ka2.map(k => k.querySelector('.kal-auto-cislo'));
    check('  na fotce jen nabití a dojezd', cislo(0) + ' / ' + cislo(1), '46 % | 210 km / 81 % | pumpa 395 km');
    check('  čísla v obrazu a nepřekrývají se', cisla[0].getBoundingClientRect().right < cisla[1].getBoundingClientRect().left && cisla[1].getBoundingClientRect().right < ra.right, true);
    renderAuto({ kdy: Date.now(), zive: true, stav: { soc: 64, dojezdKm: 300, nabiji: true } });
    check('  VW při nabíjení blesk', cislo(1), 'blesk 64 % | pumpa 300 km');
    const txt = i => (cislo(i).startsWith('blesk') ? 'blesk' : 'nic');
    renderAuto({ kdy: Date.now(), zive: true, stav: { soc: 64, dojezdKm: 300, nabiji: false } });
    check('  VW: zásuvka nebere → bez blesku', txt(1), 'nic');
    const zasPuv = vwZasData, parkPuv = parkData;
    vwZasData = { online: true, powerW: 2300 }; renderVwZas();
    check('  VW: zásuvka bere → blesk', txt(1), 'blesk');
    vwZasData = zasPuv; renderVwZas();
    renderBmw({ ...bmwData, ev: { stav: { socPct: 46, dojezdKm: 210, nabijeni: 'CHARGINGACTIVE' } } });
    check('  i5 nabíjí → blesk', txt(0), 'blesk');
    const ram = () => [...auta.querySelectorAll('.kal-auto-svetlo')].map(x => x.classList.contains('stoji') ? 'zelený' : x.classList.contains('nestoji') ? 'červený' : 'šedý').join(' ');
    parkData = { vw: true, bmw: false, kdy: Date.now() }; renderPark();
    check('  světlo pod autem podle parkování', ram(), 'červený zelený');
    parkData = { vw: true, bmw: false, kdy: Date.now() - 30 * 60000 }; renderPark();
    check('  starý snímek → šedý', ram(), 'šedý šedý');
    const stejna = auta.firstChild; renderKalAuta();
    check('  beze změny se nepřekresluje', auta.firstChild === stejna, true);
    parkData = parkPuv; renderPark();
    renderAuto({ kdy: Date.now(), zive: true, stav: { km: 64063, zamek: 'zamčeno' } });
    check('  VW diesel bez dojezdu: aspoň km', cislo(1), '64 063 km');
    renderAuto({ kdy: Date.now(), zive: true, stav: { palivoPct: 55, dojezdKm: 610 } });
    check('  VW s nádrží: procenta a dojezd', cislo(1), 'pumpa 55 % | 610 km');
    check('  karty se vejdou do boxu', ka2.every(k => k.getBoundingClientRect().bottom <= ra.bottom + 1), true);
    bmwData = bmwPuv; renderAuto(autoPuv); renderBmw();
    const hlavy = [...document.querySelectorAll('#kalDenNazev .kal-den-hlava')].map(h => h.getBoundingClientRect());
    check('  nadpis „Počasí dnes" nad panelem', Math.abs((hlavy[1].left + hlavy[1].right) / 2 - (rp.left + rp.right) / 2) < 12, true);
    check('teplota velká a zaokrouhlená', poc.querySelector('.poc-teplota').textContent + ' ' + (parseFloat(getComputedStyle(poc.querySelector('.poc-teplota')).fontSize) >= 48), '6° true');
    check('  popis s velkým písmenem', poc.querySelector('.poc-popis').textContent, 'Oblačno');
    check('  max a min', poc.querySelector('.poc-minmax').textContent.replace(/\\s+/g, ' '), 'Max 14° Min 2°');
    const hod = [...poc.querySelectorAll('.poc-hod')];
    check('během dne: od teď, s časy', hod.map(h => h.querySelector('.poc-hod-cas').textContent).join(','), 'Teď,9,12,15,18');
    check('  první je aktuální teplota', hod[0].lastElementChild.textContent, '6°');
    check('  pravděpodobnost deště od 20 %', hod.map(h => h.querySelector('.poc-hod-pop').textContent).join('|'), '||70 %|40 %|');
    check('  ikona deště (kapky) u kódu 500', !!hod[2].querySelector('line[stroke], g[stroke="#5ac8fa"]'), true);
    check('  měsíc v noci', hod[4].querySelector('svg path').getAttribute('fill'), '#fff');
    const tecka = poc.querySelector('.poc-tecka');
    check('rozpětí: tečka teď na správném místě', Math.round(parseFloat(tecka.style.left)), Math.round((6.4 - 2.2) / (13.6 - 2.2) * 100));
    const karty = [...poc.querySelectorAll('.poc-male .poc-karta')].map(k => k.textContent);
    check('karta slunce: východ a západ', karty[0], 'Slunce7:12Východ, západ 16:45.');
    check('bez TČ řádek s čidlem chybí', poc.querySelector('.poc-tc'), null);
    const airconPuv = airconData;
    airconData = { ...airconData, aquarea: [{ venku: 7.5 }] };
    renderKalPocasi(POC, v7);
    const tcEl = poc.querySelector('.poc-tc');
    check('čidlo TČ menším písmem pod Max/Min', tcEl && tcEl.textContent + ' ' + (parseFloat(getComputedStyle(tcEl).fontSize) < parseFloat(getComputedStyle(poc.querySelector('.poc-popis')).fontSize))
      + ' ' + tcEl.parentElement.className, 'čidlo TČ 8° true poc-minmax');
    check('  vejde se bez posouvání i s ním', poc.scrollHeight <= poc.clientHeight + 1, true);
    airconData = airconPuv;
    renderKalPocasi(POC, v7);
    // Na iPadu (pod počasím auta) se název místa nepíše — šetří se výška
    check('nahoře dvě teploty, název místa schovaný', getComputedStyle(poc.querySelector('.poc-misto')).display + ' | '
      + [...poc.querySelectorAll('.poc-t')].map(t => t.textContent).join(' | '), 'none | 6°Skutečná | 3°Pocitová');
    const ts = [...poc.querySelectorAll('.poc-t')].map(t => t.getBoundingClientRect());
    check('  vedle sebe, stejně velké', Math.abs(ts[0].top - ts[1].top) < 2 && ts[1].left > ts[0].right
      && getComputedStyle(poc.querySelectorAll('.poc-teplota')[1]).fontSize === getComputedStyle(poc.querySelectorAll('.poc-teplota')[0]).fontSize, true);
    const scena = poc.querySelector('.poc-scena');
    check('scéna za teplotami: zataženo → mraky', scena.dataset.klic + ' ' + (scena.querySelectorAll('.sc-mrak').length > 2) + ' ' + getComputedStyle(scena).position, 'mraky true absolute');
    check('  mraky plují (animace)', getComputedStyle(scena.querySelector('.sc-mrak')).animationName, 'sc-plyn');
    check('  scéna je pod textem', +getComputedStyle(poc.querySelector('.poc-obsah')).zIndex > +getComputedStyle(scena).zIndex, true);
    renderKalPocasi(POC, v7 + 60000);
    check('  stejný stav: scéna se nepřekresluje', poc.querySelector('.poc-scena') === scena, true);
    const scenaPro = (kod, noc) => { renderKalPocasi({ ...POC, ted: { ...POC.ted, kod, noc } }, v7); return poc.querySelector('.poc-scena'); };
    check('  déšť → kapky', scenaPro(500).dataset.klic + ' ' + (scenaPro(500).querySelectorAll('.sc-kapka').length >= 40), 'dest true');
    check('  bouřka → kapky a blesk', !!scenaPro(201).querySelector('.sc-blesk') + ' ' + (scenaPro(201).querySelectorAll('.sc-kapka').length > 0), 'true true');
    check('  jasno ve dne → slunce', !!scenaPro(800).querySelector('.sc-slunce') + ' ' + scenaPro(800).querySelectorAll('.sc-hvezda').length, 'true 0');
    check('  jasno v noci → měsíc a hvězdy', !!scenaPro(800, true).querySelector('.sc-mesic') + ' ' + (scenaPro(800, true).querySelectorAll('.sc-hvezda').length > 10), 'true true');
    check('  sníh → vločky', scenaPro(601).querySelectorAll('.sc-vlocka').length > 20, true);
    check('  mlha → pásy', scenaPro(741).querySelectorAll('.sc-mlha').length, 4);
    check('  polojasno → slunce a mraky', !!scenaPro(802).querySelector('.sc-slunce') + ' ' + scenaPro(802).querySelectorAll('.sc-mrak').length, 'true 2');
    // Z Open-Meteo po hodinách na 24 h: vidět 8, zbytek prstem, „zítra" po půlnoci
    const hod24 = Array.from({ length: 24 }, (_, i) => ({ t: denMs(0) + (22 + i) * H, tempC: 6 - i / 4, pop: i === 5 ? 60 : 0, mm: i === 5 ? 1.4 : 0, kod: i === 5 ? 500 : 803, noc: i < 9 }));
    const pVecer = { ...POC, zdroj: 'open-meteo', hodiny: hod24, srazky: { pop: 60, mm: 1.4, od: denMs(0) + 27 * H } };
    pocasiDnesData = pVecer;
    renderKalPocasi(pVecer, denMs(0) + 22 * H + 20 * 60000);
    const rada = poc.querySelector('.poc-hodiny');
    check('Open-Meteo ve 22:20: 24 hodin po hodině, od Teď', [...rada.children].map(x => x.querySelector('.poc-hod-cas').textContent).slice(0, 4).join(',') + ' ' + rada.children.length, 'Teď,23,0,1 24');
    check('  „zítra" jen u první hodiny po půlnoci', [...rada.children].map((x, i) => x.querySelector('.poc-hod-zitra') ? i : '').join(''), '2');
    const sirka = rada.children[0].getBoundingClientRect().width;
    check('  vidět osm, zbytek se posouvá', Math.round((rada.clientWidth + 4) / (sirka + 4)) + ' ' + (rada.scrollWidth > rada.clientWidth + 10), '8 true');
    check('  srážky zítra', /od zítra 3:00/.test(poc.textContent), true);
    // Celé se to vejde na výšku iPadu bez posouvání
    kalMrizkaEl.classList.remove('kal-den-dopredu', 'kal-den-zpet');
    // Pod ním jsou auta, takže se celé nemusí vejít — zbytek jde posunout prstem
    check('nad auty většinu výšky', poc.getBoundingClientRect().height > document.getElementById('kalMrizka').getBoundingClientRect().height * 0.6, true);
    check('  vejde se bez posouvání (24 h řada)', poc.scrollHeight <= poc.clientHeight + 1, true);
    renderKalDen();
    check('lišta ukazuje zdroj', [...document.querySelectorAll('#kalDenNazev .kal-den-hlava')].pop().textContent, 'Počasí dnes · Open-Meteo');
    // Mrak nemá rovný vršek: celá cesta je uvnitř viewBoxu
    const mrak = poc.querySelector('.sc-mrak svg') || scenaPro(803).querySelector('.sc-mrak svg');
    const bb = mrak.querySelector('path').getBBox(), vb = mrak.viewBox.baseVal;
    check('mrak celý (nic neořízne)', bb.y >= vb.y && bb.x >= vb.x && bb.x + bb.width <= vb.x + vb.width && bb.y + bb.height <= vb.y + vb.height, true);
    pocasiDnesData = POC;
    renderKalPocasi(POC, v7);
    check('oblačnost', /^Oblačnost75 %/.test(karty[1]), true);
    check('srážky', karty[2].startsWith('Srážky2,4 mmPravděpodobnost 70 %, od '), true);
    check('  sloupky pravděpodobnosti', poc.querySelectorAll('.poc-sloupky span').length, 5);
    check('pozadí podle počasí (zataženo)', poc.style.getPropertyValue('--poc-a'), '#5f7a96');
    check('nic nepřetéká do šířky', poc.scrollWidth <= poc.clientWidth + 1, true);
    document.getElementById('kalNext').click();
    check('šipka › → vlevo zítřek, vpravo pořád počasí', nazvy() + ' ' + poc.hidden, 'Zítra,Počasí false');
    document.getElementById('kalDenNazev').click();
    check('klik na datum → zpátky na dnešek', nazvy(), 'Dnes,Počasí');
    Date.now = () => denMs(0) + 3 * 3600000;
    renderKalDen();
    check('počasí, kamery a auta i v noci (24/7)', nazvy() + ' ' + poc.hidden, 'Dnes,Počasí false');
    Date.now = () => denMs(0) + 17 * 3600000 + 59 * 60000;
    kalNaDnesek(); renderKalDen();
    check('v 17:59 vlevo dnešek', nazvy(), 'Dnes,Počasí');
    Date.now = () => denMs(0) + 18 * 3600000;
    check('  v 18:00 to už není výchozí stav (iPad se sám vrátí)', kalJeNaDnesku(), false);
    kalNaDnesek(); renderKalDen();
    check('od 18:00 vlevo zítřek, vpravo počasí', nazvy() + ' ' + poc.hidden, 'Zítra,Počasí false');
    document.getElementById('kalPrev').click();
    check('  šipkou ‹ zpátky na dnešek', nazvy(), 'Dnes,Počasí');
    document.getElementById('kalDenNazev').click();
    check('  klik na datum večer → zítřek (výchozí)', nazvy(), 'Zítra,Počasí');
    Date.now = () => v7;
    kalNaDnesek(); renderKalDen();
    pocasiDnesData = { ...POC, ted: { ...POC.ted, kod: 800, oblacnost: 0, pocitC: 6 }, srazky: { pop: 0, mm: 0, od: null }, hodiny: [] };
    Date.now = () => v7;
    renderKalDen();
    check('jasno: modré pozadí, bez srážek', poc.style.getPropertyValue('--poc-a') + ' ' + /Bez srážek/.test(poc.textContent), '#3f8fe0 true');
    check('  bez hodin karta „Během dne" chybí', /Během dne/.test(poc.textContent), false);
    // Ruční přepnutí záložkou Kalendář/WX
    // Open-Meteo stahuje appka sama (limit zdarma je na IP, sdílenou adresu serveru vyčerpají cizí)
    {
      const s = t => Math.floor(t / 1000);
      const t0 = denMs(0), ted = t0 + 7 * H + 20 * 60000;
      const hod = Array.from({ length: 48 }, (_, i) => t0 + i * H);
      const OMJ = {
        current: { time: s(ted), temperature_2m: 6.2, apparent_temperature: 2.9, cloud_cover: 81, weather_code: 53, is_day: 1 },
        daily: { time: [s(t0), s(t0 + 24 * H)], temperature_2m_max: [13.4, 20], temperature_2m_min: [1.8, -5],
          sunrise: [s(t0 + 7 * H - 600000), s(t0 + 31 * H)], sunset: [s(t0 + 17 * H + 300000), s(t0 + 41 * H)] },
        hourly: { time: hod.map(s), temperature_2m: hod.map((_, i) => i * 0.5), precipitation_probability: hod.map((_, i) => (i === 12 ? 65 : i === 13 ? 35 : 5)),
          precipitation: hod.map((_, i) => (i === 12 ? 1.2 : 0)), weather_code: hod.map((_, i) => (i === 12 ? 63 : 3)), is_day: hod.map((_, i) => (i >= 7 && i < 17 ? 1 : 0)) }
      };
      const p = pocasiZOpenMeteo(OMJ, ted);
      check('OM: teď, pocitová, oblačnost', [p.ted.tempC, p.ted.pocitC, p.ted.oblacnost].join(' '), '6.2 2.9 81');
      check('  WMO kód → ikona a popis česky', p.ted.kod + ' ' + p.ted.popis + ' ' + p.ted.noc, '301 Mrholení false');
      check('  max/min za dnešek (zítřek 20/−5 ne)', p.maxC + ' / ' + p.minC, '13.4 / 1.8');
      check('  24 h od této hodiny přes půlnoc', p.hodiny.length + ' ' + (p.hodiny[0].t === t0 + 7 * H) + ' ' + (p.hodiny[23].t === t0 + 30 * H), '24 true true');
      check('  déšť ve 12:00', p.hodiny[5].kod + ' ' + p.hodiny[5].pop + ' ' + p.hodiny[5].mm, '501 65 1.2');
      check('  noc z is_day', p.hodiny.map(x => x.noc ? 'n' : 'd').join(''), 'dddddddddd' + 'n'.repeat(14));
      check('  srážky', JSON.stringify([p.srazky.pop, p.srazky.mm, p.srazky.od === t0 + 12 * H]), '[65,1.2,true]');
      check('  slunce', (p.vychodMs === t0 + 7 * H - 600000) + ' ' + (p.zapadMs === t0 + 17 * H + 300000), 'true true');
      check('  neznámý kód → oblačno, bouřka s kroupami', pocasiZOpenMeteo({ current: { temperature_2m: 1, weather_code: 42 } }, ted).ted.popis + ' '
        + pocasiZOpenMeteo({ current: { temperature_2m: 1, weather_code: 99 } }, ted).ted.kod, 'Oblačno 202');
      check('  bez aktuálního null', pocasiZOpenMeteo({}, ted), null);

      const puvodniFetch = window.fetch;
      let adresy = [], odpoved = () => ({ ok: true, status: 200, json: async () => OMJ });
      window.fetch = async url => { adresy.push(String(url)); return odpoved(); };
      pocasiDnesData = POC;
      pocasiOm = { j: null, ts: 0, pokus: 0, chyba: null };
      Date.now = () => ted;
      kalWx = null; kalDenIndex = 0;
      await pocasiOmStahni(ted);
      const u = new URL(adresy[0]);
      check('stažení přímo z appky: Open-Meteo, domov, Praha', [u.host, u.searchParams.get('latitude'), u.searchParams.get('longitude'), u.searchParams.get('timezone')].join(' '),
        'api.open-meteo.com 49.765 14.688 Europe/Prague');
      check('  má přednost před zálohou ze serveru', pocasiAktualni(ted).zdroj + ' ' + poc.querySelector('.poc-teplota').textContent, 'open-meteo 6°');
      check('  lišta: Open-Meteo', [...document.querySelectorAll('#kalDenNazev .kal-den-hlava')].pop().textContent, 'Počasí dnes · Open-Meteo');
      await pocasiOmStahni(ted + 5 * 60000);
      check('  nejvýš jednou za 10 min', adresy.length, 1);
      check('  starší než 30 min → záloha', pocasiAktualni(ted + 31 * 60000).zdroj === undefined || pocasiAktualni(ted + 31 * 60000) === POC, true);
      pocasiOm = { j: null, ts: 0, pokus: 0, chyba: null };
      odpoved = () => ({ ok: false, status: 429, json: async () => ({}) });
      await pocasiOmStahni(ted);
      renderKalDen();
      const lista = [...document.querySelectorAll('#kalDenNazev .kal-den-hlava')].pop();
      check('výpadek: záloha a důvod po podržení', pocasiAktualni(ted) === POC && lista.title, 'Open-Meteo: HTTP 429');
      window.fetch = puvodniFetch;
      pocasiOm = { j: null, ts: 0, pokus: Date.now(), chyba: null };
    }
    pocasiDnesData = POC;
    Date.now = () => denMs(0) + 15 * 3600000;
    kalDenIndex = 1;                                      // prolistováno na zítřek
    renderKalDen();
    check('prolistováno: zítra, vpravo počasí', nazvy(), 'Zítra,Počasí');
    zalozka.click();
    check('klik na záložku: počasí pryč, dnes a zítra', nazvy() + ' ' + poc.hidden, 'Dnes,Zítra true');
    zalozka.click();
    check('  další klik: počasí zpátky', nazvy() + ' ' + poc.hidden, 'Dnes,Počasí false');
    zalozka.click();
    check('  schované počasí není výchozí stav (vrátí se po klidu)', kalJeNaDnesku(), false);
    kalNaDnesek();
    renderKalDen();
    check('po klidu zase samo počasí', nazvy(), 'Dnes,Počasí');
    pocasiDnesData = null;
    kalWx = null;
    Date.now = puvodniNow;
    renderKalDen();
  }
 } catch (e) { R.push('CHYBA  výjimka: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]); }

  const chyb = R.filter(r => r.startsWith('CHYBA')).length;
  const pre = document.createElement('pre');
  pre.id = 'VYSLEDEK';
  pre.textContent = R.join('\\n') + '\\n\\n' + (chyb
    ? 'SELHALO — ' + chyb + ' chyb'
    : 'VŠE PROŠLO — ' + R.length + ' ok, 0 chyb (kalendář)');
  document.body.appendChild(pre);
}, 700);
`;
v = v.replace('</body>', '<script>' + DRIVER + '<\/script></body>');
const out = path.join(SP, 'kalendar.html');
fs.writeFileSync(out, v);
console.log(out);
