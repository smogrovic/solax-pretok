// Stránka Spotřeba: souhrn 12 měsíců, graf, tabulka se sloupci jako ručně vedená
const fs = require('fs');
const path = require('path');
const SP = process.env.TEST_OUT || require('os').tmpdir();
let v = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
v = v.replace('</head>', '<style>.card.lock-panel{display:none!important}</style></head>');
const HISTORIE = require('../data/spotreba-historie.json').mesice;

const DRIVER = `
const OUT = [];
window.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
function check(name, got, want) {
  const ok = String(got) === String(want);
  OUT.push((ok ? '  OK  ' : 'CHYBA ') + name.padEnd(54) + ' → ' + got + (ok ? '' : '   (čekáno ' + want + ')'));
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const HISTORIE = ${JSON.stringify(HISTORIE)};

(async () => {
 try {
  // Tabulka spotřeby je pod sbalovacím tlačítkem — výchozí stav sbalená
  check('tabulka spotřeby je sbalená a tak se jmenuje', document.querySelector('[data-sbal-obsah="sptabulka"]').hidden + ' ' + document.querySelector('.sbal-btn[data-sbal="sptabulka"]').textContent.trim().replace('▾', ''), 'true Tabulka spotřeby');
  sbalNastav('sptabulka', false);
  await wait(150);
  const slide = document.getElementById('spotrebaSlide');
  check('stránka Spotřeba je hned za FVE', slide.previousElementSibling.dataset.title, 'FVE');
  spotrebaData = null;
  renderSpotreba();
  check('bez dat hláška', /načítají/.test(document.getElementById('spSouhrn').textContent), true);

  const BEZI = { m: '2026-11', celkova: 120, bazen: 0, sauna: 0, auto: 15, tcTopeni: 12, tcVoda: 8, b1: 0, b2: 0, voda: 8,
    zbytek: 85, sit: 52, pretok: 0, samo: true, bezi: true };
  const CENIK = { vt: 4.32625, nt: 3.42394, mesicne: 850.47, nazev: 'ČEZ D56d, jistič 3×25 A', vtPodilCas: 0.167, zaloha: 4500, obdobiOd: 9 };
  spotrebaData = { mesice: HISTORIE.map(r => ({ ...r, rucne: true, ...(r.m === '2026-10' ? { venku: 9.4 } : r.m === '2025-10' ? { venku: 10.1 } : {}) }))
    .concat([BEZI]), rucneDo: '2026-10', cenik: CENIK };
  slide.scrollIntoView();
  renderSpotreba();
  const souhrn = document.getElementById('spSouhrn');
  check('12 měsíců jako v tabulce (bez běžícího)', souhrn.querySelector('.sp-celkem b').textContent, '18,02');
  check('  období', /listopad 2025 – říjen 2026/.test(souhrn.textContent), true);
  check('  legenda: TČ topení', [...souhrn.querySelectorAll('.sp-leg')].find(l => /TČ topení/.test(l.textContent)).querySelector('b').textContent,
    '3 352 kWh');
  check('  ze sítě a přetok', /ze sítě 8 841 kWh/.test(souhrn.textContent) && /přetok 1 549 kWh/.test(souhrn.textContent), true);
  check('  pruh má 8 dílů (i pračka a klimatizace)', souhrn.querySelectorAll('.sp-pruh i').length, 8);
  check('  i z FVE (celková − ze sítě)', /z FVE 9 183 kWh/.test(souhrn.querySelector('.sp-sit').textContent), true);
  const vy = souhrn.querySelector('.sp-vyuct');
  const dnesT = new Date();
  const rokObd = dnesT.getFullYear() - (dnesT.getMonth() + 1 < 9 ? 1 : 0);
  check('vyúčtování: období od 1. 9.', vy.querySelector('.sp-vyuct-h').textContent, 'Vyúčtování 1. 9. ' + rokObd + ' – 31. 8. ' + (rokObd + 1));
  const vyR = [...vy.querySelectorAll('.stat-row')].map(r => r.children[0].textContent);
  check('  řádky', vyR.map(t => t.replace(/\\(\\d+ měs\\.\\)/, '(n)').replace(/ od 1\\. .*$/, '')).join(' / '),
    'Odhad nákladů za období / z toho odhad sauny do konce období / Zálohy 12 × 4 500 Kč / Zaplaceno zálohami zatím (n) / ' + (/doplatku/.test(vy.textContent) ? 'Odhad doplatku' : 'Odhad přeplatku') + ' / Doporučená záloha / Dlouhodobě (celý rok s i5 a saunou)');
  check('  zálohy celkem', vy.querySelectorAll('.stat-row')[2].children[1].textContent, '54 000 Kč');
  check('  doplatek červeně, přeplatek zeleně', !!vy.querySelector('.sp-doplatek') !== !!vy.querySelector('.sp-preplatek'), true);

  // Výpočet na malé sadě (Kč/kWh 4 a 2, VT podle času 50 %, stálé 100 Kč, záloha 1 000 Kč)
  const C = { vt: 4, nt: 2, mesicne: 100, vtPodilCas: 0.5, zaloha: 1000, obdobiOd: 9 };
  const sada = [
    { m: '2025-11', celkova: 1000, sit: 800, auto: 0, sauna: 0, naklady: 1000 },
    { m: '2026-07', celkova: 500, sit: 100, auto: 300, sauna: 0, naklady: 300 },
    { m: '2026-09', celkova: 900, sit: 400, auto: 200, sauna: 50, naklady: 500 },
    { m: '2026-10', celkova: 900, sit: 500, auto: 100, sauna: 150, naklady: 600 },
    { m: '2026-11', celkova: 50, sit: 40, auto: 0, sauna: 0, naklady: 200, bezi: true }
  ];
  const v = spVyuctovani(sada, C, new Date(2026, 10, 15));
  const p = m => Math.round(v.polozky.find(x => x.m === m).naklady);
  check('výpočet: uzavřené měsíce podle skutečnosti', [p('2026-09'), p('2026-10')].join(' '), '500 600');
  check('  běžící: skutečnost 200 + půlka měsíce podle loňska s autem a saunou (první měsíc sauny se nepočítá)', p('2026-11'), 1875);
  check('  léto: loni auto už bylo, přidá se sauna', p('2027-07'), 850);
  check('  bez loňského měsíce průměr nákladů', p('2027-01'), 600);
  check('  celkem, zálohy, rozdíl, zaplaceno', [Math.round(v.celkem), v.zalohyCelkem, Math.round(v.rozdil), v.zaplacenoMesicu].join(' '), '8625 12000 -3375 3');
  check('  doporučená: zbytek nákladů na zbylých 9 měsíců, od kdy', v.doporucena + ' ' + v.odKdy, '700 2026-12');
  {
    // BMW i5: 1000 km po 18 kWh / 0,9 = 200 kWh; od 16. 11. = půlka listopadu
    const C5 = { ...C, i5: { od: '2026-11-16', kmMesicne: 1000, kwhNa100: 18, ucinnost: 0.9 }, saunaSezona: [1, 1, 1, 1, 1, 1, 0.5, 1, 1, 1, 1, 1] };
    const w = spVyuctovani(sada, C5, new Date(2026, 10, 15));
    const q = m => w.polozky.find(x => x.m === m);
    check('i5: 200 kWh v NT navíc', Math.round(q('2027-07').i5Kc) + ' ' + Math.round(q('2027-07').naklady), '400 1025');
    check('  sauna v létě napůl', Math.round(q('2027-07').saunaKc), 225);
    check('  podíl prvního měsíce', [spI5Podil('2026-10', C5.i5), spI5Podil('2026-11', C5.i5), spI5Podil('2026-12', C5.i5)].join(' '), '0 0.5 1');
    // Loňský přetok 100 kWh → 70 kWh pokryje slunce, 130 kWh ze sítě
    const sp = spVyuctovani(sada.map(x => (x.m === '2026-07' ? { ...x, pretok: 100 } : x)), C5, new Date(2026, 10, 15));
    check('  část ze slunce podle loňského přetoku', Math.round(sp.polozky.find(x => x.m === '2027-07').i5Kc), 260);
    // Za rok už i5 v loňských datech je → nepřidává se podruhé
    const za = spVyuctovani([{ m: '2026-12', celkova: 900, sit: 800, auto: 300, sauna: 200, naklady: 1500 }, { m: '2027-09', celkova: 900, sit: 800, auto: 300, sauna: 200, naklady: 1500 }], C5, new Date(2027, 9, 5));
    check('  příští rok se nezapočítá dvakrát', Math.round(za.polozky.find(x => x.m === '2027-12').i5Kc), 0);
    check('  dlouhodobě s i5 víc než bez ní', w.rocni > v.rocni, true);
  }
  check('  leden: období od loňského září', spVyuctovani(sada, C, new Date(2027, 0, 10)).od, '2026-09');
  {
    // Záloha zvednutá od ledna: 4 × 1000 + 8 × 1500, zaplaceno po lednu 5500
    const Cz = { ...C, zalohyZmeny: [{ od: '2027-01', kc: 1500 }] };
    const z = spVyuctovani(sada, Cz, new Date(2026, 10, 15));
    check('  změna zálohy od ledna', [z.zalohyCelkem, z.zaplaceno, Math.round(z.rozdil)].join(' '), '16000 3000 -7375');
    check('    zaplaceno v lednu', spVyuctovani(sada, Cz, new Date(2027, 0, 10)).zaplaceno, 5500);
    check('    další období už celé nově', spVyuctovani(sada, Cz, new Date(2027, 9, 1)).zalohyCelkem, 18000);
  }
  check('  bez zálohy nic', spVyuctovani(sada, { ...C, zaloha: 0 }), null);
  const statky = [...souhrn.querySelectorAll('.sp-statky .stat-row')].map(r => r.children[0].textContent + ': ' + r.children[1].textContent);
  check('  výroba, soběstačnost, peníze, teplota, loňsko', statky.join(' / '),
    'Výroba FVE: 10 732 kWh / Soběstačnost: 51 % / Zaplaceno za elektřinu: ~41 809 Kč / Ušetřeno díky FVE: ~32 826 Kč / Měsíčně průměrně: ~3 500 Kč / Průměrně venku: 9,4 °C / Celkem proti loňsku (9 měs.): +24 % / TČ topení proti loňsku (9 měs.): −19 %');

  const sloupce = document.querySelectorAll('#spGraf .sp-sloupec');
  check('graf: sloupec na měsíc', sloupce.length, HISTORIE.length + 1);
  check('  běžící měsíc bledý', sloupce[sloupce.length - 1].getAttribute('opacity'), '0.45');
  const posun = document.getElementById('spGrafPosun');
  check('  vidět posledních 12, zbytek do boku, posunuto k nejnovějším',
    [Math.round(posun.clientWidth / (posun.scrollWidth / sloupce.length)), posun.scrollLeft > 0 && Math.abs(posun.scrollLeft + posun.clientWidth - posun.scrollWidth) <= 2].join(' '), '12 true');
  check('  osy stojí mimo posuvný pás', document.querySelectorAll('#spGraf .sp-osa').length, 2);
  {
    // Ze sítě: užší červený sloupec vedle skládaného, stejné měřítko → nižší o to, co dala FVE
    // Měsíc s největší spotřebou (u malých sloupců by zaokrouhlení výšek zkreslilo poměr)
    const nej = HISTORIE.reduce((a, r) => (r.celkova > a.celkova ? r : a));
    const g = [...sloupce].find(x => x.dataset.m === nej.m);
    const sitR = g.querySelector('.sp-sit-sloupec');
    const skl = [...g.querySelectorAll('rect:not(.sp-sit-sloupec)')];
    const vyskaSkl = skl.reduce((a, r) => a + Number(r.getAttribute('height')), 0);
    const pravyOkraj = Math.max(...skl.map(r => Number(r.getAttribute('x')) + Number(r.getAttribute('width'))));
    const cast = ['zbytek', 'tcTopeni', 'voda', 'auto', 'bazen', 'sauna'].reduce((a, k) => a + Math.max(0, nej[k] || 0), 0);
    check('  ze sítě: červený sloupec vedle, poměr výšek jako ze sítě / spotřeba', [!!sitR, Math.abs(Number(sitR.getAttribute('height')) / vyskaSkl - nej.sit / cast) < 0.01, Number(sitR.getAttribute('x')) > pravyOkraj].join(' '), 'true true true');
    check('  nižší než celková (rozdíl = FVE)', Number(sitR.getAttribute('height')) < vyskaSkl, true);
    const bezi = sloupce[sloupce.length - 1];
    check('  každý měsíc ho má, popisek s rozpadem', [document.querySelectorAll('#spGraf .sp-sit-sloupec').length === sloupce.length, /ze sítě 52 kWh, z FVE 68 kWh/.test(bezi.querySelector('title').textContent)].join(' '), 'true true');
    check('  legenda', /ze sítě \\(vedle celkové spotřeby; rozdíl je z FVE\\)/.test(document.getElementById('spGraf').textContent), true);
  }
  check('  venkovní teplota čárou (2 měsíce s teplotou)', document.querySelectorAll('#spGraf circle').length + ' ' + !!document.querySelector('#spGraf .sp-teplota'), '2 true');

  const tab = document.querySelector('.sp-tabulka');
  const hlavicka = [...tab.querySelectorAll('thead tr:last-child th')].map(t => t.textContent).slice(1).join('|');
  check('tabulka: skupiny sloupců', [...tab.querySelectorAll('thead tr.sp-skupiny th')].map(t => t.textContent + (t.colSpan > 1 ? '×' + t.colSpan : '')).slice(1).join('|'),
    'Spotřeba×5|Teplá voda×4|Dům×3|Síť×2|FVE×2|Počasí|Peníze×2');
  check('tabulka: sloupce jako ručně vedená', hlavicka,
    'Celková|Bazén|Sauna|Auto|TČ topení|TČ voda|TČ dohřev bojler 1|Bojler 2 (přídavný)|Voda celkem|Pračka + sušička|Klimatizace|Dům zbytek|Ze sítě|Přetok|Výroba FVE|Sobě­stač­nost|Venku|Náklady|Ušetřeno FVE');
  const radky = [...tab.querySelectorAll('tbody tr')];
  check('  nahoře součet 12 měsíců (MWh)', /^12 měsíců ▸18,02/.test(radky[0].textContent), true);
  try { localStorage.removeItem('sbaleno:spRoky'); } catch (e) {}
  spRokyOtevreno = false;
  renderSpotreba();
  {
    const t2 = document.querySelector('.sp-tabulka');
    const r12 = t2.querySelector('tr.sp-12');
    const tloust = r => getComputedStyle(r.children[1]).borderBottomWidth;
    check('roky normálně schované, u 12 měsíců šipka ▸', [...t2.querySelectorAll('tr.sp-rok')].every(r => r.hidden) + ' ' + r12.querySelector('.sp-sipka').textContent, 'true  ▸');
    check('  tlustá čára pod 12 měsíci', tloust(r12), '3px');
    r12.click();
    const rk = [...t2.querySelectorAll('tr.sp-rok')];
    check('klepnutí roky ukáže', rk.every(r => !r.hidden) + ' ' + r12.querySelector('.sp-sipka').textContent + ' ' + r12.getAttribute('aria-expanded'), 'true  ▾ true');
    check('  čára je teď pod posledním rokem', [tloust(r12), tloust(rk[rk.length - 1])].join(' '), '1px 3px');
    renderSpotreba();
    check('  rozbalení drží i po překreslení', [...document.querySelectorAll('.sp-tabulka tr.sp-rok')].every(r => !r.hidden), true);
  }
  const radkyR = [...document.querySelectorAll('.sp-tabulka tbody tr')];
  check('  pak součty roků', [radkyR[1], radkyR[2]].map(r => r.classList.contains('sp-rok') && r.children[0].textContent + ' ' + r.children[1].firstChild.textContent).join(' / '),
    'rok 2026 (zatím) 14,70 / zúčtovací období (běží) 2,91');
  {
    const cen = spotrebaData.cenik, odM = (cen && cen.obdobiOd) || 9;
    const od = '2026-' + String(odM).padStart(2, '0');
    const kwh = spotrebaData.mesice.filter(r => r.m >= od).reduce((a, r) => a + (spDopocti(r, cen).celkova || 0), 0);
    check('  zúčtovací období = součet měsíců od ' + od, spFormat(kwh, 'mwh'), '2,91');
    const odM1 = '2025-' + String(odM).padStart(2, '0');
    const kwh1 = spotrebaData.mesice.filter(r => r.m >= odM1 && r.m < od).reduce((a, r) => a + (spDopocti(r, cen).celkova || 0), 0);
    const rMin = radkyR[3];
    check('  hned pod ním minulé zúčtovací období (' + odM1 + ' až před ' + od + ')', rMin.classList.contains('sp-rok') && rMin.children[0].textContent + ' ' + rMin.children[1].firstChild.textContent,
      'zúčtovací období (minulé) ' + spFormat(kwh1, 'mwh'));
    check('  useknutý rok 2025 (od února) už není', [...document.querySelectorAll('.sp-tabulka tr.sp-rok')].some(r => /2025/.test(r.textContent.slice(0, 12))), false);
  }
  check('  12 měsíců: náklady a úspora', [...radky[0].querySelectorAll('td')].slice(18).map(t => t.textContent).join(' | '), '~41 809 Kč | ~32 826 Kč');
  check('  pak běžící měsíc s označením', radky[4].classList.contains('sp-bezi') && /běží/.test(radky[4].textContent), true);
  const rij = [...tab.querySelector('tr[data-m="2026-10"]').querySelectorAll('td')];
  check('  říjen 2026 hodnoty jako v tabulce', rij.slice(0, 15).map(t => t.firstChild.textContent).join(' '),
    'říj 26 1,43 0,04 0,09 0,30 0,12 0,06 0,09 0,05 0,20 – – 0,69 0,80 0,04');
  check('  výroba = celková − síť + přetok, soběstačnost', rij[15].textContent + ' | ' + rij[16].textContent, '0,66 | 44 %');
  check('  venku, náklady (~ = VT/NT podle času), ušetřeno', [rij[17].textContent, rij[18].textContent, rij[19].textContent].join(' | '),
    '9,4 °C | ~3 724 Kč | ~2 241 Kč');
  check('  proti říjnu 2025: celková víc (červeně), TČ topení míň (zeleně)',
    rij[1].querySelector('.sp-zmena').textContent + ' ' + rij[1].querySelector('.sp-zmena').className + ' | ' + rij[5].querySelector('.sp-zmena').textContent + ' ' + rij[5].querySelector('.sp-zmena').className,
    '+25 % sp-zmena vic | −46 % sp-zmena min');
  check('  běžící měsíc bez srovnání', radky[3].querySelectorAll('.sp-zmena').length, 0);
  check('  únor 2025 nemá s čím srovnat', radky[radky.length - 1].querySelectorAll('.sp-zmena').length, 0);
  check('  nejstarší dole', radky[radky.length - 1].dataset.m, '2025-02');
  check('poznámka o ruční části', /Do října 2026 z ručně vedené tabulky/.test(document.getElementById('spPozn').textContent), true);
  const obal = document.getElementById('spTabulkaObal');
  check('tabulka se posouvá uvnitř karty, stránka nepřetéká',
    obal.scrollWidth > obal.clientWidth && slide.querySelector('.page').scrollWidth <= slide.querySelector('.page').clientWidth + 1, true);
  check('  první sloupec drží na místě', getComputedStyle(document.querySelector('.sp-tabulka td')).position, 'sticky');
  const leg = souhrn.querySelector('.sp-legenda');
  check('legenda se vejde', leg.scrollWidth <= leg.clientWidth + 1, true);

  // Méně než 12 hotových měsíců
  spotrebaData = { mesice: HISTORIE.slice(0, 3), rucneDo: null };
  renderSpotreba();
  check('málo měsíců: nadpis podle počtu', document.getElementById('spSouhrnTitul').textContent, 'Posledních 3 měsíců');

  // Týdenní shrnutí (totéž co nedělní notifikace) — dole na stránce, sbalené
  const tyTl = slide.querySelector('.sbal-btn[data-sbal="tyden"]');
  const tlacitka = [...slide.querySelectorAll('.page > .sbal-btn')];
  check('týdenní a měsíční shrnutí: poslední sekce na Spotřebě', tlacitka[tlacitka.length - 2] === tyTl && tlacitka[tlacitka.length - 1].dataset.sbal === 'mesicni' && tyTl.textContent.startsWith('Týdenní shrnutí'), true);
  renderTyden([{ titul: '📊 Týden 23. 11. – 29. 11.', casti: ['Spotřeba 246 kWh (+17 % proti minulému týdnu)', 'ze sítě 182 kWh, z FVE 64 kWh'] },
    { titul: '📊 Týden 16. 11. – 22. 11.', casti: ['Spotřeba 210 kWh'] }]);
  const ty = document.getElementById('tydenObsah');
  check('  dva týdny s nadpisy', [...ty.querySelectorAll('.tyden-titul')].map(x => x.textContent).join(' | '), '📊 Týden 23. 11. – 29. 11. | 📊 Týden 16. 11. – 22. 11.');
  check('  každý údaj na řádku, s velkým písmenem', [...ty.querySelectorAll('.tyden-tyden')[0].querySelectorAll('.tyden-radek')].map(x => x.textContent).join(' | '),
    'Spotřeba 246 kWh (+17 % proti minulému týdnu) | Ze sítě 182 kWh, z FVE 64 kWh');
  renderTyden([]);
  check('  bez dat vysvětlí', /neděli ve 20:00/.test(ty.textContent), true);
 } catch (e) { OUT.push('CHYBA výjimka: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]); }

  const bad = OUT.filter(l => l.startsWith('CHYBA')).length;
  OUT.push('\\n' + (bad === 0 ? 'VŠE PROŠLO — ' + OUT.length + ' ok, 0 chyb (spotreba)' : 'SELHALO — ' + bad + ' chyb'));
  const pre = document.createElement('pre');
  pre.id = 'VYSLEDEK';
  pre.textContent = OUT.join('\\n');
  document.body.appendChild(pre);
})();
`;
v = v.replace('</body>', '<script>' + DRIVER + '<\/script></body>');
const out = path.join(SP, 'spotreba.html');
fs.writeFileSync(out, v);
console.log(out);
