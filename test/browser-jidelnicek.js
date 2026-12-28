// Jídelníček na stránce Nákup: karta s recepty, značky víme/nevíme u seznamu,
// průvodce košíkem krok po kroku a tisková verze.
const fs = require('fs');
const path = require('path');
const SP = process.env.TEST_OUT || require('os').tmpdir();
let v = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
v = v.replace('</head>', '<style>.slide{display:none!important}.slide[data-title="Recepty/Nákup"]{display:block!important}</style></head>');
const VZOR = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'jidelnicek-vzor.json'), 'utf8'));
VZOR.vytvoreno = Date.UTC(2026, 9, 30, 5, 0);
VZOR.kontrola.push({ bod: 'Obsahuje veganské jídlo 25–30 g bílkovin na porci?', ok: false, poznamka: 'má 24 g' });
VZOR.upozorneni = ['Vegan má 24 g bílkovin.', 'Bez ryby.', 'Tortilly menší balení.', 'Čtvrté navíc'];

const DRIVER = `
const R = [];
const check = (jmeno, got, want) => {
  const ok = String(got) === String(want);
  R.push((ok ? '  OK   ' : 'CHYBA  ') + jmeno + ' → ' + got + (ok ? '' : '   (čekáno ' + want + ')'));
};
const VZOR = ${JSON.stringify(VZOR)};
let dotazy = [];
let odpoved = () => ({ ok: true });
let odpovedPuv = null;
window.fetch = async (url, init) => {
  const telo = init && init.body ? JSON.parse(init.body) : null;
  dotazy.push({ url, telo });
  const d = odpoved(url, telo);
  return { ok: !d.error, status: d.error ? 400 : 200, json: async () => d };
};
const pockej = ms => new Promise(r => setTimeout(r, ms));
const vidi = el => !!el && el.getClientRects().length > 0;
setTimeout(async () => {
 try {
  R.push('1) Karta jídelníčku');
  const karta = document.getElementById('jidKarta');
  jidelnicekData = null; renderJidelnicek();
  check('bez jídelníčku skrytá', karta.hidden, true);
  jidelnicekData = VZOR; renderJidelnicek();
  check('s jídelníčkem vidět', vidi(karta), true);
  check('nadpis sekce drží s prvním jídlem', [...karta.querySelectorAll('.jid-sekce')].every(e => e.nextElementSibling && e.nextElementSibling.matches('.jid-recept') && e.parentElement.matches('.jid-zacatek')), true);
  check('sekce bez dnů v týdnu', [...karta.querySelectorAll('.jid-sekce')].map(e => e.textContent).join(','), 'Večeře,Pečení,Snídaně');
  check('devět receptů', karta.querySelectorAll('details.jid-recept').length, 9);
  check('žlutý box: jen upozornění, nejvýš 3 krátké body', [...karta.querySelectorAll('.jid-pozor li')].map(e => e.textContent).join(' | '), 'Vegan má 24 g bílkovin. | Bez ryby. | Tortilly menší balení.');
  check('  nesplněné body kontroly se neukazují', karta.querySelector('.jid-pozor').textContent.includes('Nesplněno'), false);
  check('  žlutý box až pod jídly', karta.querySelector('#jidObsah').lastElementChild.classList.contains('jid-pozor'), true);
  const prvni = karta.querySelector('details.jid-recept');
  check('  zavřený na začátku', prvni.open, false);
  prvni.open = true;
  check('  telefon: rozbalí se v kartě, žádné okno', document.getElementById('jidReceptOkno').hidden, true);
  const a = prvni.querySelector('a.jid-zdroj');
  check('odkaz na recept do nové karty', a.href === VZOR.recepty[0].zdroj.url && a.target === '_blank', true);
  check('  suroviny s množstvím', prvni.querySelector('.jid-suroviny li').textContent, '600 g Kuřecí prsa');
  check('výživa pod názvem malým písmem', prvni.querySelector('.jid-makra').textContent, '550 kcal · B: 35 g · S: 50 g · T: 20 g');
  check('  výživa orientačně', [...prvni.querySelectorAll('.jid-meta')].some(e => /orientačně/.test(e.textContent)), true);
  const vlastni = [...karta.querySelectorAll('details.jid-recept')].find(d => d.textContent.includes('Cottage pomazánka'));
  jidelnicekData = { ...VZOR, recepty: [...VZOR.recepty, { ...VZOR.recepty[3], nazev: 'Zbylé jídlo', zMinula: '2026-10-26' }] }; renderJidelnicek();
  check('převedené jídlo: z minulého týdne', [...karta.querySelectorAll('details.jid-recept')].find(d => d.textContent.includes('Zbylé jídlo')).querySelector('.jid-typ').textContent, 'z minulého týdne');
  check('  ostatní jídla bez řádku s typem (pracovní večeře…)', [...karta.querySelectorAll('details.jid-recept summary .jid-typ')].length, 1);
  const kosJ = jm => [...karta.querySelectorAll('details.jid-recept')].find(d => d.querySelector('.jid-nazev').textContent === jm).querySelector('.jid-kosik');
  check('košík: nové jídlo má vybráno vše (bez oleje? olej se kupuje)', kosJ(VZOR.recepty[0].nazev).textContent, '🛒 4/4');
  check('  jídlo z minulého týdne nic', kosJ('Zbylé jídlo').textContent + ' ' + kosJ('Zbylé jídlo').classList.contains('nic'), '🛒 nekupuji true');
  jidelnicekData = VZOR; renderJidelnicek();
  check('vlastní recept označený', vlastni.querySelector('.jid-zdroj').textContent, 'Vlastní recept');

  R.push('\\n1b) Výběr před nákupem');
  jidelnicekData = { ...JSON.parse(JSON.stringify(VZOR)), nakupPotvrzeno: false }; renderJidelnicek();
  check('bez nápovědy nahoře', karta.querySelector('.jid-napoveda'), null);
  check('✕ u aktivních (9), náhradní sekce se 4', karta.querySelectorAll('.jid-smazat').length + ' ' + karta.querySelectorAll('details.nahradni').length, '9 4');
  check('  náhradní dole, šedé, s Aktivovat', [...karta.querySelectorAll('.jid-sekce')].pop().textContent + ' ' + getComputedStyle(karta.querySelector('details.nahradni .jid-hlava')).opacity + ' ' + karta.querySelectorAll('.jid-aktivovat').length, 'Náhradní jídla 0.5 4');
  check('  náhradní bez odškrtávání', karta.querySelector('details.nahradni .nakup-odskrt'), null);
  check('tlačítko na seznam', karta.querySelector('.jid-potvrdit').textContent, '🛒 Přidat na nákupní seznam (9 jídel)');
  dotazy = [];
  odpoved = (url, telo) => url === '/api/jidelnicek/recept' ? { ok: true } : url === '/api/jidelnicek/potvrdit' ? { ok: true, polozek: 25, jidelnicek: { ...VZOR, recepty: VZOR.recepty.filter(r => !r.nahradni), nakupPotvrzeno: true } } : { ok: true };
  karta.querySelector('details.nahradni .jid-aktivovat').click();
  await pockej(30);
  check('Aktivovat pošle akci s názvem', JSON.stringify(dotazy[0] && dotazy[0].telo), JSON.stringify({ index: 9, nazev: 'Krůtí rizoto s hráškem', akce: 'aktivovat' }));
  karta.querySelector('.jid-smazat').click();
  await pockej(30);
  check('✕ se nejdřív zeptá', !document.getElementById('potvrzOkno') || !document.getElementById('potvrzOkno').hidden, true);
  potvrzKonec(true);
  await pockej(30);
  check('  po potvrzení smaže', JSON.stringify(dotazy[1] && dotazy[1].telo), JSON.stringify({ index: 0, nazev: VZOR.recepty[0].nazev, akce: 'smazat' }));
  karta.querySelector('.jid-potvrdit').click();
  await pockej(30);
  check('Přidat na nákupní seznam', dotazy[2] && dotazy[2].url + ' ' + document.getElementById('jidZprava').textContent, '/api/jidelnicek/potvrdit Na nákupní seznam přidáno 25 položek.');
  check('  potom bez ✕ a náhradních', karta.querySelectorAll('.jid-smazat, details.nahradni, .jid-napoveda').length, 0);
  check('  tlačítko zůstane (stejný název, bez „znovu")', karta.querySelector('.jid-potvrdit').textContent, '🛒 Přidat na nákupní seznam');
  odpoved = url => url === '/api/jidelnicek/potvrdit' ? { ok: true, polozek: 27, znovu: true } : { ok: true };
  karta.querySelector('.jid-potvrdit').click();
  await pockej(30);
  check('  znovu přidá', dotazy.slice(-1)[0].url + ' ' + document.getElementById('jidZprava').textContent, '/api/jidelnicek/potvrdit Na nákupní seznam přidáno 27 položek.');

  R.push('\\n1c) Okno se surovinami');
  const zbyle = { ...JSON.parse(JSON.stringify(VZOR.recepty[0])), nazev: 'Zbylé tortilly', zMinula: '2026-10-26' };
  zbyle.suroviny.push({ nazev: 'Sůl', mnozstvi: null, jednotka: '' });
  jidelnicekData = { ...JSON.parse(JSON.stringify(VZOR)), recepty: [zbyle, ...JSON.parse(JSON.stringify(VZOR.recepty))], nakupPotvrzeno: false };
  renderJidelnicek();
  const surOkno = document.getElementById('jidSurOkno');
  check('okno zavřené', surOkno.hidden, true);
  check('tlačítko na přidání počítá jen jídla se surovinami (zbylé ne)', karta.querySelector('.jid-potvrdit').textContent, '🛒 Přidat na nákupní seznam (9 jídel)');
  const otevrenoPred = karta.querySelector('details.jid-recept').open;
  karta.querySelector('details.jid-recept .jid-kosik').click();
  const cbs = () => [...surOkno.querySelectorAll('input[type=checkbox]')];
  check('klik otevře okno, recept se nerozbalí ani nezavře', !surOkno.hidden && karta.querySelector('details.jid-recept').open === otevrenoPred, true);
  check('  suroviny bez soli, z minulého týdne nezaškrtnuté', cbs().map(c => c.value + (c.checked ? '+' : '-')).join(','), 'Kuřecí prsa-,Tortilly-,Paprika-,Olivový olej-');
  check('  s množstvím', surOkno.querySelector('.jid-sur-mn').textContent, '600 g');
  cbs()[1].checked = true; cbs()[2].checked = true;
  odpoved = (url, telo) => url === '/api/jidelnicek/nakup-jidla'
    ? { ok: true, pridano: 0, jidelnicek: { ...jidelnicekData, recepty: jidelnicekData.recepty.map((r, i) => i === telo.index ? { ...r, nakupit: telo.nakupit } : r) } } : { ok: true };
  document.getElementById('jidSurUlozit').click();
  await pockej(50);
  check('Uložit pošle vybrané', JSON.stringify(dotazy.slice(-1)[0].telo), JSON.stringify({ index: 0, nazev: 'Zbylé tortilly', nakupit: ['Tortilly', 'Paprika'], rohlik: {} }));
  check('  okno se zavře, u jídla 2/4', surOkno.hidden + ' ' + karta.querySelector('details.jid-recept .jid-kosik').textContent, 'true 🛒 2/4');
  check('  tlačítko teď počítá i zbylé', karta.querySelector('.jid-potvrdit').textContent, '🛒 Přidat na nákupní seznam (10 jídel)');
  const druhy = [...karta.querySelectorAll('details.jid-recept')][1];
  druhy.querySelector('.jid-kosik').click();
  check('nové jídlo: vše zaškrtnuté', cbs().every(c => c.checked) && cbs().length > 0, true);
  document.getElementById('jidSurNic').click();
  check('  „nic" odškrtne vše', cbs().some(c => c.checked), false);
  document.getElementById('jidSurVse').click();
  check('  „vybrat vše" zaškrtne', cbs().every(c => c.checked), true);
  const pocetDotazu = dotazy.length;
  document.getElementById('jidSurZpet').click();
  check('  Zpět nic neposílá', surOkno.hidden + ' ' + dotazy.length, 'true ' + pocetDotazu);
  jidelnicekData.nakupPotvrzeno = true; renderJidelnicek();
  odpoved = () => ({ ok: true });
  const pred = dotazy.length;
  [...karta.querySelectorAll('details.jid-recept')][1].querySelector('.jid-kosik').click();
  document.getElementById('jidSurUlozit').click();
  await pockej(50);
  check('po potvrzení: Uložit jen uloží, na seznam nic nejde', dotazy.slice(pred).map(d => d.url).join() + ' | ' + document.getElementById('jidZprava').textContent,
    '/api/jidelnicek/nakup-jidla | Uloženo — na seznam to přidá tlačítko „Přidat na nákupní seznam".');
  jidelnicekData = { ...JSON.parse(JSON.stringify(VZOR)), recepty: VZOR.recepty.map(r => ({ ...r, hotovo: Date.now() })) };
  renderJidelnicek();
  check('uvařená jídla bez košíku', karta.querySelectorAll('.jid-kosik').length, 0);
  jidelnicekData = VZOR; renderJidelnicek();

  R.push('\\n2) Seznam: kategorie, množství, víme/nevíme');
  nakupData = [
    { id: 'n_ruc00001', text: 'Toaletní papír', t: 1 },
    { id: 'n_jid00001', text: 'Tvaroh 500 g', t: 2, nazev: 'Tvaroh', mnozstvi: '500 g', kategorie: 'Mléčné výrobky a sýry', zdroj: 'jidelnicek' },
    { id: 'n_jid00002', text: 'Kuřecí prsa 600 g', t: 3, nazev: 'Kuřecí prsa', mnozstvi: '600 g', kategorie: 'Maso, ryby, tofu a další bílkoviny', zdroj: 'jidelnicek' },
    { id: 'n_jid00003', text: 'Mozzarella 250 g', t: 4, nazev: 'Mozzarella', mnozstvi: '250 g', kategorie: 'Mléčné výrobky a sýry', zdroj: 'jidelnicek' }
  ];
  rohlikData = { enabled: true, prihlaseno: true };
  rohlikZname = null;
  odpoved = (url, telo) => {
    if (url === '/api/rohlik/vyber') return { ok: true, vyber: { mozzarella: { productId: 11, nazev: 'Galbani Mozzarella 125 g', cena: 29.9 } } };
    if (url.startsWith('/api/rohlik/hledat')) {
      const q = decodeURIComponent(url.split('q=')[1]);
      return { ok: true, vyrobky: [{ productId: q.length * 100 + 1, nazev: q + ' A', cena: 10 }, { productId: q.length * 100 + 2, nazev: q + ' B', cena: 20 }] };
    }
    if (url === '/api/rohlik/kosik') return { ok: true, pridano: telo.polozky.length, nakup: nakupData.map(p => telo.polozky.some(x => x.nakupId === p.id) ? { ...p, kosik: 1 } : p) };
    return { ok: true };
  };
  renderNakup();
  await pockej(60);
  const radky = [...document.querySelectorAll('#nakupSeznam li')];
  check('ruční nahoře, pak kategorie v pořadí promptu', radky.map(li => li.classList.contains('nakup-kat') ? '[' + li.textContent + ']' : li.querySelector('.nakup-text').textContent).join(' | '),
    'Toaletní papír | [Maso, ryby, tofu a další bílkoviny] | Kuřecí prsa | [Mléčné výrobky a sýry] | Tvaroh | Mozzarella');
  const li = id => document.querySelector('#nakupSeznam li[data-id="' + id + '"]');
  check('množství zvlášť', li('n_jid00001').querySelector('.nakup-mnozstvi').textContent, '500 g');
  check('značka víme u zapamatovaného', li('n_jid00003').querySelector('.nakup-znacka').textContent + ' ' + li('n_jid00003').querySelector('.nakup-jiny').textContent, 'víme jiný');
  check('  nevíme u ostatních', li('n_jid00001').querySelector('.nakup-znacka').textContent + ' ' + li('n_jid00001').querySelector('.nakup-jiny').textContent, 'nevíme vybrat');
  check('  i u ručních', li('n_ruc00001').querySelector('.nakup-znacka').textContent, 'nevíme');
  check('  vybraný výrobek v bublině', li('n_jid00003').querySelector('.nakup-znacka').title, 'Galbani Mozzarella 125 g');

  R.push('\\n2b) Okno u jídla: výrobek z Rohlíku předem');
  {
    const ti = VZOR.recepty.findIndex(r => r.nazev === 'Zapečené těstoviny s mozzarellou');
    jidelnicekData = { ...JSON.parse(JSON.stringify(VZOR)), nakupPotvrzeno: false };
    jidelnicekData.recepty[ti].nakupit = [];
    renderJidelnicek();
    jidSurOtevri(ti);
    await pockej(30);
    const blok = n => [...document.querySelectorAll('#jidSurSeznam .jid-sur-polozka')].find(b => b.dataset.nazev === n);
    const cb = n => blok(n).querySelector('input[type=checkbox]');
    check('odškrtnuté vše (uložený prázdný výběr)', [...document.querySelectorAll('#jidSurSeznam input')].some(c => c.checked), false);
    check('  text u nového jídla', /Odškrtni, co už máš doma/.test(document.getElementById('jidSurJidlo').textContent), true);
    check('známé z dřívějšího výběru', blok('Mozzarella').querySelector('.jid-sur-rohlik-stav').textContent + ' | ' + blok('Mozzarella').querySelector('.jid-sur-rohlik-btn').textContent,
      '🟢 Známe z dřív: Galbani Mozzarella 125 g | jiný');
    const jine = [...document.querySelectorAll('#jidSurSeznam .jid-sur-polozka')].find(b => b.dataset.nazev !== 'Mozzarella');
    check('  neznámé', jine.querySelector('.jid-sur-rohlik-stav').textContent + ' | ' + jine.querySelector('.jid-sur-rohlik-btn').textContent, '⚪ Na Rohlíku zatím nevybráno | vybrat');
    jine.querySelector('.jid-sur-rohlik-btn').click();
    await pockej(40);
    const vyr = [...jine.querySelectorAll('.rohlik-vyrobek')];
    check('vybrat ukáže výrobky z Rohlíku', vyr.length + ' ' + dotazy.some(d => d.url === '/api/rohlik/hledat?q=' + encodeURIComponent(jine.dataset.nazev)), '2 true');
    vyr[1].click();
    check('  výběr se ukáže a surovina se zaškrtne', /^🛒 Vybráno: .* B$/.test(jine.querySelector('.jid-sur-rohlik-stav').textContent) + ' ' + cb(jine.dataset.nazev).checked + ' ' + jine.querySelectorAll('.rohlik-vyrobek').length, 'true true 0');
    // Další výrobky: hledání vrací po 6, dokud nedojdou (celkem 14)
    const puvodniOdp = odpoved;
    odpoved = (url, telo) => {
      if (url.startsWith('/api/rohlik/hledat')) {
        const od = Number((url.match(/[?&]od=(\\d+)/) || [0, 0])[1]);
        const vse = Array.from({ length: 14 }, (_, i) => ({ productId: 500 + i, nazev: 'Výrobek ' + i, cena: 10 }));
        return { ok: true, vyrobky: vse.slice(od, od + 6), dalsi: od + 6 < 14, od };
      }
      return puvodniOdp(url, telo);
    };
    const treti = [...document.querySelectorAll('#jidSurSeznam .jid-sur-polozka')].filter(b => b.dataset.nazev !== 'Mozzarella' && b !== jine)[0];
    treti.querySelector('.jid-sur-rohlik-btn').click();
    await pockej(40);
    check('další: nejdřív 6 výrobků a tlačítko', treti.querySelectorAll('.rohlik-vyrobek').length + ' ' + !!treti.querySelector('.rohlik-dalsi'), '6 true');
    treti.querySelector('.rohlik-dalsi').click();
    await pockej(40);
    check('  po kliknutí dalších 6 (připojí se)', treti.querySelectorAll('.rohlik-vyrobek').length + ' ' + dotazy.slice(-1)[0].url.includes('od=6'), '12 true');
    treti.querySelector('.rohlik-dalsi').click();
    await pockej(40);
    check('  na konci zbytek a tlačítko zmizí', treti.querySelectorAll('.rohlik-vyrobek').length + ' ' + !!treti.querySelector('.rohlik-dalsi'), '14 false');
    treti.querySelector('.jid-sur-rohlik-btn').click();
    odpoved = puvodniOdp;
    blok('Mozzarella').querySelector('.jid-sur-rohlik-btn').click();
    await pockej(40);
    check('  i u známého jde vybrat jiný (známý nahoře)', blok('Mozzarella').querySelector('.rohlik-vyrobek.vybrany').textContent.startsWith('Galbani Mozzarella 125 g'), true);
    cb('Mozzarella').checked = true;
    blok('Mozzarella').querySelector('.jid-sur-rohlik-btn').click();
    const odpovedRohlik = odpoved;
    odpoved = () => ({ ok: true });
    dotazy = [];
    document.getElementById('jidSurUlozit').click();
    await pockej(40);
    const t = dotazy[0] && dotazy[0].telo;
    check('Uložit pošle výběr i výrobky', t && JSON.stringify([t.nakupit.sort(), Object.keys(t.rohlik)]), JSON.stringify([['Mozzarella', jine.dataset.nazev].sort(), [jine.dataset.nazev]]));
    jidelnicekData = VZOR; renderJidelnicek();
    odpoved = odpovedRohlik;
  }

  R.push('\\n3) Průvodce krok po kroku');
  const okno = document.getElementById('pruvodceOkno');
  const obsah = document.getElementById('pruvodceObsah');
  const dal = document.getElementById('pruvodceDal'), zpet = document.getElementById('pruvodceZpet');
  dotazy = [];
  document.getElementById('rohlikKosikBtn').click();
  await pockej(80);
  check('okno se otevře', vidi(okno), true);
  check('kroky jen pro neznámé (3 ze 4)', obsah.querySelector('.pruvodce-krok').textContent, '1 / 3');
  check('  první je toaletní papír', obsah.querySelector('.pruvodce-titul-nazev').textContent, 'Toaletní papír');
  {
    const r = pruvodce.radky[pruvodce.kroky[0]];
    check('průvodce: bez dalších výrobků tlačítko není', !!obsah.querySelector('.rohlik-dalsi'), false);
    r.dalsi = true; renderPruvodce();
    const pred = dotazy.length;
    obsah.querySelector('.rohlik-dalsi').click();
    await pockej(40);
    check('  s dalšími je a načte další stránku', dotazy.slice(pred).map(d => d.url).join(), '/api/rohlik/hledat?q=Toaletn%C3%AD%20pap%C3%ADr&od=2');
  }
  check('  hledá se podle názvu bez množství', dotazy.filter(d => d.url.startsWith('/api/rohlik/hledat') && !d.url.includes('&od=')).map(d => decodeURIComponent(d.url.split('q=')[1])).join(), 'Toaletní papír');
  check('Další až po výběru', dal.disabled, true);
  obsah.querySelectorAll('.rohlik-vyrobek')[1].click();
  check('  po klepnutí na výrobek jde dál', dal.disabled + ' ' + obsah.querySelector('.rohlik-vyrobek.vybrany').textContent.includes('Toaletní papír B'), 'false true');
  obsah.querySelectorAll('.rohlik-mnozstvi button')[1].click();
  check('počet +', obsah.querySelector('.rohlik-pocet').textContent, '2×');
  dal.click(); await pockej(60);
  check('druhý krok: nahoře tvaroh a kolik podle receptu', obsah.querySelector('.pruvodce-krok').textContent + ' ' + obsah.querySelector('.pruvodce-titul').textContent, '2 / 3 Tvaroh500 g');
  obsah.querySelector('.pruvodce-preskocit').click(); await pockej(60);
  check('přeskočit → další krok', obsah.querySelector('.pruvodce-krok').textContent + ' ' + obsah.querySelector('.pruvodce-titul-nazev').textContent, '3 / 3 Kuřecí prsa');
  zpet.click(); await pockej(30);
  check('zpět na tvaroh', obsah.querySelector('.pruvodce-titul-nazev').textContent, 'Tvaroh');
  zpet.click(); await pockej(30);
  check('  a na první s vybraným výrobkem', obsah.querySelector('.rohlik-vyrobek.vybrany').textContent.includes('Toaletní papír B') + ' ' + obsah.querySelector('.rohlik-pocet').textContent, 'true 2×');
  dal.click(); await pockej(30);
  check('  na přeskočeném tvarohu Další nejde', dal.disabled, true);
  obsah.querySelector('.pruvodce-preskocit').click(); await pockej(30);
  obsah.querySelectorAll('.rohlik-vyrobek')[0].click();
  check('poslední krok vede na souhrn', dal.textContent, 'Souhrn ›');
  dal.click(); await pockej(30);
  check('souhrn: všechny položky', [...obsah.querySelectorAll('.pruvodce-radek')].map(r => r.dataset.id).join(), 'n_ruc00001,n_jid00001,n_jid00002,n_jid00003');
  check('  známá s puntíkem a výrobkem', obsah.querySelector('.pruvodce-radek[data-id="n_jid00003"]').textContent.includes('🟢 Mozzarella · 250 g') && obsah.textContent.includes('Galbani Mozzarella 125 g'), true);
  check('  přeskočená', obsah.querySelector('.pruvodce-radek[data-id="n_jid00001"]').classList.contains('preskoceno'), true);
  check('  cena z Rohlíku sečtená', obsah.querySelector('.pruvodce-soucet').textContent, 'Orientačně 109,80 Kč podle cen na Rohlíku');
  check('  tlačítko počítá', dal.textContent, 'Přidat do košíku (3)');
  dotazy = [];
  dal.click(); await pockej(60);
  const kos = dotazy.find(d => d.url === '/api/rohlik/kosik');
  check('do košíku správné výrobky a počty', JSON.stringify(kos.telo.polozky.map(p => [p.nakupId, p.productId, p.mnozstvi])),
    JSON.stringify([['n_ruc00001', 1402, 2], ['n_jid00002', 1101, 1], ['n_jid00003', 11, 2]]));
  check('  mozzarella 250 g z balení 125 g → 2× (spočítáno podle receptu)', kos.telo.polozky.find(p => p.nakupId === 'n_jid00003').mnozstvi, 2);
  check('  hláška, objednávka se neodesílá', document.getElementById('pruvodceStav').textContent, 'Přidáno 3 položek. Objednávku dokonči v appce Rohlík.');
  check('  zbude jen přeskočený tvaroh', [...obsah.querySelectorAll('.pruvodce-radek')].map(r => r.dataset.id).join(), 'n_jid00001');
  document.getElementById('pruvodceZavrit').click();
  check('zavřít', okno.hidden, true);

  R.push('\\n3b) Krok po kroku: i známé');
  nakupData = nakupData.map(p => ({ ...p, kosik: undefined }));
  renderNakup(); await pockej(30);
  document.getElementById('rohlikKrokBtn').click();
  await pockej(80);
  check('všechny 4 položky jako kroky', obsah.querySelector('.pruvodce-krok').textContent, '1 / 4');
  for (let k = 0; k < 3; k++) { obsah.querySelector('.pruvodce-preskocit').click(); await pockej(30); }
  check('  známá mozzarella je předvybraná', obsah.querySelector('.pruvodce-titul').textContent + ' ' + obsah.querySelector('.rohlik-vyrobek.vybrany').textContent.includes('Galbani'), 'Mozzarella250 g true');
  document.getElementById('pruvodceZavrit').click();

  R.push('\\n3d) Počet balení podle receptu (do ,3 dolů, od ,4 nahoru)');
  const sp = (m, v) => pruvodceSpocitej({ mnozstvi: m }, v);
  check('2,3 plechovky → 2', sp('2,3 plechovky', { nazev: 'Rajčata 400 g' }), 2);
  check('2,4 plechovky → 3', sp('2,4 plechovky', { nazev: 'Rajčata' }), 3);
  check('0,2 plechovky → aspoň 1', sp('0,2 plechovky', { nazev: 'x' }), 1);
  check('700 g z 500 g (1,4) → 2', sp('700 g', { nazev: 'Kuřecí prsa', jednotka: '500 g' }), 2);
  check('650 g z 500 g (1,3) → 1', sp('650 g', { nazev: 'Kuřecí prsa 500 g' }), 1);
  check('1,4 kg z 1 kg → 2', sp('1,4 kg', { nazev: 'Mouka hladká 1 kg' }), 2);
  check('375 g z 4 × 125 g → 1', sp('375 g', { nazev: 'Mozzarella 4 x 125 g' }), 1);
  check('1,5 l z 1 l → 2', sp('1,5 l', { nazev: 'Mléko 1 l' }), 2);
  check('300 ml z 250 ml (1,2) → 1', sp('300 ml', { jednotka: '250 ml' }), 1);
  check('3 ks na kusy → 3', sp('3 ks', { nazev: 'Paprika červená' }), 3);
  check('14 ks vajec z 10 ks → 2', sp('14 ks', { nazev: 'Vejce 10 ks' }), 2);
  check('lžíce ani neznámá velikost se nepočítá', JSON.stringify([sp('2 lžíce', { nazev: 'Olej 1 l' }), sp('500 g', { nazev: 'Tvaroh' }), sp('', { nazev: 'x 1 kg' })]), '[null,null,null]');

  R.push('\\n3c) Pamatování výběru, Nekupovat, vyprodané');
  const nakupPred = nakupData;
  nakupData = [
    { id: 'n_ruc00001', text: 'Toaletní papír', t: 1 },
    { id: 'n_jid00001', text: 'Tvaroh 500 g', t: 2, nazev: 'Tvaroh', mnozstvi: '500 g', kategorie: 'Mléčné výrobky a sýry', zdroj: 'jidelnicek' },
    { id: 'n_jid00002', text: 'Kuřecí prsa 600 g', t: 3, nazev: 'Kuřecí prsa', mnozstvi: '600 g', kategorie: 'Maso, ryby, tofu a další bílkoviny', zdroj: 'jidelnicek' }
  ];
  renderNakup(); await pockej(30);
  dotazy = [];
  document.getElementById('rohlikKosikBtn').click();
  await pockej(80);
  obsah.querySelectorAll('.rohlik-vyrobek')[1].click();
  obsah.querySelectorAll('.rohlik-mnozstvi button')[1].click();
  await pockej(30);
  const ulozeni = dotazy.filter(d => d.url === '/api/nakup/n_ruc00001/vyber');
  check('  výběr výrobku: počet spočítaný, ne ruční', JSON.stringify(ulozeni[0] && ulozeni[0].telo.rucne), 'false');
  check('výběr i počet se hned uloží na server (+ = ruční)', ulozeni.length + ' ' + JSON.stringify(ulozeni.slice(-1)[0].telo.kusu) + ' ' + ulozeni.slice(-1)[0].telo.rucne, '2 2 true');
  document.getElementById('pruvodceZavrit').click();
  check('  na seznamu značka vybráno', document.querySelector('#nakupSeznam li[data-id="n_ruc00001"] .nakup-znacka').textContent, 'vybráno');
  document.getElementById('rohlikKosikBtn').click();
  await pockej(80);
  check('po znovuotevření rozpracovaný výběr nevyskočí (2 kroky místo 3)', obsah.querySelector('.pruvodce-krok').textContent + ' ' + obsah.querySelector('.pruvodce-titul-nazev').textContent, '1 / 2 Tvaroh');
  document.getElementById('pruvodceZavrit').click();
  document.getElementById('rohlikKrokBtn').click();
  await pockej(80);
  check('  v Krok po kroku je předvybraný se stejným počtem', obsah.querySelector('.rohlik-vyrobek.vybrany').textContent.includes('Toaletní papír B') + ' ' + obsah.querySelector('.rohlik-pocet').textContent, 'true 2×');
  document.getElementById('pruvodceDal').click(); await pockej(40);
  dotazy = [];
  obsah.querySelector('.pruvodce-nekupovat').click(); await pockej(40);
  check('Nekupovat smaže ze seznamu a jde dál', (dotazy[0] && dotazy[0].url) + ' ' + nakupData.some(x => x.id === 'n_jid00001') + ' ' + obsah.querySelector('.pruvodce-titul-nazev').textContent,
    '/api/nakup/n_jid00001/smazat false Kuřecí prsa');
  obsah.querySelectorAll('.rohlik-vyrobek')[0].click();
  document.getElementById('pruvodceDal').click(); await pockej(30);
  check('  v souhrnu smazaná není', [...obsah.querySelectorAll('.pruvodce-radek')].map(r => r.dataset.id).join(), 'n_ruc00001,n_jid00002');
  // Košík vrátí vyprodaný výrobek → průvodce skočí na jeho výběr
  odpovedPuv = odpoved;
  odpoved = (url, telo) => url === '/api/rohlik/kosik'
    ? { ok: true, pridano: 0, nedostupne: [{ nakupId: 'n_ruc00001', nazev: 'Toaletní papír B' }],
        nakup: nakupData.filter(x => x.id === 'n_ruc00001').map(x => ({ ...x, vyber: undefined, vyprodano: 'Toaletní papír B' })) }
    : odpovedPuv(url, telo);
  obsah.querySelector('.pruvodce-radek[data-id="n_jid00002"] .pruvodce-zmenit:last-child').click(); await pockej(30);
  check('nekupovat v souhrnu', [...obsah.querySelectorAll('.pruvodce-radek')].map(r => r.dataset.id).join(), 'n_ruc00001');
  document.getElementById('pruvodceDal').click(); await pockej(80);
  check('vyprodané: okno skočí na výběr jiného', obsah.querySelector('.pruvodce-titul-nazev').textContent + ' | ' + obsah.querySelector('.pruvodce-vyprodano').textContent,
    'Toaletní papír | ⚠️ Toaletní papír B je vyprodaný — vyber jiný');
  check('  vyprodaný výrobek se nenabízí, nic předvybráno', [...obsah.querySelectorAll('.rohlik-vyrobek')].map(v => v.textContent).join('|').includes('Toaletní papír B') + ' ' + !!obsah.querySelector('.rohlik-vyrobek.vybrany'), 'false false');
  check('  hláška', document.getElementById('pruvodceStav').textContent, 'Přidáno 0 položek. Vyprodané: Toaletní papír B — vyber jiný.');
  odpoved = odpovedPuv;
  document.getElementById('pruvodceZavrit').click();
  renderNakup(); await pockej(20);
  check('na seznamu značka vyprodáno', document.querySelector('#nakupSeznam li[data-id="n_ruc00001"] .nakup-znacka').textContent, 'vyprodáno');
  nakupData = nakupPred;

  R.push('\\n4) „jiný" u známé položky');
  nakupData = nakupData.map(p => ({ ...p, kosik: undefined }));
  renderNakup(); await pockej(30);
  li('n_jid00003').querySelector('.nakup-jiny').click();
  await pockej(80);
  check('průvodce jen pro mozzarellu', obsah.querySelector('.pruvodce-krok').textContent + ' ' + obsah.querySelector('.pruvodce-titul-nazev').textContent, '1 / 1 Mozzarella');
  check('  zapamatovaný předvybraný, nabídka dalších', obsah.querySelector('.rohlik-vyrobek.vybrany').textContent.includes('Galbani') + ' ' + obsah.querySelectorAll('.rohlik-vyrobek').length, 'true 3');
  obsah.querySelectorAll('.rohlik-vyrobek')[2].click();
  dal.click(); await pockej(30);
  check('  souhrn jen s ní', [...obsah.querySelectorAll('.pruvodce-radek')].map(r => r.dataset.id).join() + ' ' + dal.textContent, 'n_jid00003 Přidat do košíku (1)');
  document.getElementById('pruvodceZavrit').click();

  R.push('\\n5) Bez tisku');
  check('tlačítka tisku nejsou', !!document.getElementById('jidTiskRecepty') + ' ' + !!document.getElementById('jidTiskSeznam') + ' ' + !!document.getElementById('jidTiskOkno'), 'false false false');

  R.push('\\n6) Odškrtnutí jídla');
  jidelnicekData = JSON.parse(JSON.stringify(VZOR)); renderJidelnicek();
  dotazy = [];
  odpoved = (url, telo) => url === '/api/jidelnicek/hotovo' ? { ok: true } : { ok: true };
  const det = () => document.querySelector('#jidKarta details.jid-recept[data-index="3"]');
  det().querySelector('.nakup-odskrt').click();
  await pockej(30);
  check('pošle hotovo s indexem', JSON.stringify(dotazy[0].telo), '{"index":3,"hotovo":true}');
  check('  přeškrtnuté, recept se neotevřel', det().classList.contains('hotovo') + ' ' + det().open, 'true false');
  det().querySelector('.nakup-odskrt').click();
  await pockej(30);
  check('vrácení', JSON.stringify(dotazy[1].telo) + ' ' + det().classList.contains('hotovo'), '{"index":3,"hotovo":false} false');
  jidelnicekData.recepty[3].hotovo = Date.now() - 11 * 3600000; renderJidelnicek();
  check('po 11 h ještě vidět', !!det(), true);
  jidelnicekData.recepty[3].hotovo = Date.now() - 13 * 3600000; renderJidelnicek();
  check('po 12 h zmizí', !!det() + ' ' + document.querySelectorAll('#jidKarta details.jid-recept').length, 'false 8');
  jidelnicekData.recepty.filter(r => r.kategorie === 'peceni').forEach(r => { r.hotovo = 1; }); renderJidelnicek();
  check('prázdná sekce se schová', [...document.querySelectorAll('#jidKarta .jid-sekce')].map(e => e.textContent).join(), 'Večeře,Snídaně');
 } catch (e) { R.push('CHYBA  výjimka: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]); }
  const chyb = R.filter(r => r.startsWith('CHYBA')).length;
  const pre = document.createElement('pre');
  pre.id = 'VYSLEDEK';
  pre.textContent = R.join('\\n') + '\\n\\n' + (chyb ? 'SELHALO — ' + chyb + ' chyb' : 'VŠE PROŠLO — ' + R.length + ' ok, 0 chyb (jídelníček)');
  document.body.appendChild(pre);
}, 700);
`;
v = v.replace('</body>', '<script>' + DRIVER + '<\/script></body>');
const out = path.join(SP, 'jidelnicek.html');
fs.writeFileSync(out, v);
console.log(out);
