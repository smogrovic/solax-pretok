// Stránka Logika automatiky: všechny sekce a krátké odrážky jen o tom, co se děje
const fs = require('fs');
const path = require('path');
const SP = process.env.TEST_OUT || require('os').tmpdir();
let v = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
v = v.replace('</head>', '<style>.slide{display:none!important}'
  + '.slide[data-title="Log/Nastavení"]{display:block!important}'
  + '.card.lock-panel{display:none!important}</style></head>');

const DRIVER = `
const OUT = [];
let poslano = null;
window.fetch = async (url, opts) => {
  poslano = { url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null };
  return { ok: true, status: 200, json: async () => ({ ok: true }) };
};
function check(name, got, want) {
  const ok = String(got) === String(want);
  OUT.push((ok ? '  OK  ' : 'CHYBA ') + name.padEnd(54) + ' → ' + got + (ok ? '' : '   (čekáno ' + want + ')'));
}
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
 try {
  await wait(150);
  const page = document.querySelector('.slide[data-title="Log/Nastavení"]');
  const sekce = [...page.querySelectorAll('.logic-h')].map(e => e.textContent);
  const li = [...page.querySelectorAll('.logic-list li')];

  OUT.push('\\n1) Obsah a délka');
  // Patnáctá sekce je „Nejsme doma", šestnáctá program tepelného čerpadla. Rozpočet
  // se zvedá vědomě — stránka se dřív rozrostla do nečitelna, tak ať se to nestane znovu potichu.
  check('sekcí je sedmnáct', sekce.length, 17);
  for (const s of ['Obecné', 'Zima', 'Bazén (filtrace)', 'Sauna', 'Bojler 1 (TČ)', 'Wallbox',
                   'Ruční zásah vs. automatika', 'Priorita auta', 'Korekce podle předpovědi',
                   'Data, notifikace, časovače', 'Oběhové čerpadlo', 'Rozvrh žaluzií', 'Nejsme doma'])
    check('je tam ' + s, sekce.some(x => x.startsWith(s)), 'true');
  // Po zjednodušení jen to, jak se to chová — žádné zdůvodňování na pozadí
  check('odrážek je nejvýš 68', li.length <= 68, 'true');   // 53 + čerpadlo (1 v Nejsme doma, 3 v programu) + zkratky iPhonu; 26. 12. celá logika wallboxu na přání uživatele (+5); 28. 12. ráno podle služeb a pohyb na kamerách (+4); 31. 12. čas Solinátoru podle vody (+1)
  // Přepínač automatiky a Nejsme doma nahoře, nákupní seznam až úplně dole
  check('nahoře Obecné, Nejsme doma, čerpadlo, Zima', sekce.slice(0, 4).join(' | '), 'Obecné | Nejsme doma | Tepelné čerpadlo (program) | Zima');
  const karty = [...page.querySelectorAll(':scope > .page > .card')];
  // Úplně dole zapnutí notifikací, nad ním nákup a nad ním zkratky
  check('notifikace jsou poslední karta', karty[karty.length - 1].contains(document.getElementById('notifBtn')), 'true');
  check('  nákup hned nad nimi', karty[karty.length - 2].contains(document.getElementById('oblibeneSeznam')), 'true');
  check('Nejsme doma zmiňuje čerpadlo a −5', ((t) => t.includes('Tepelné čerpadlo') && t.includes('−5 °C'))(page.querySelectorAll('.logic-sec')[1].textContent), 'true');
  const lh = parseFloat(getComputedStyle(li[0]).lineHeight) || 18;
  const dlouhe = li.filter(e => e.getBoundingClientRect().height > lh * 3.4);
  check('žádná odrážka není delší než tři řádky', dlouhe.length, 0);
  for (const e of dlouhe) OUT.push('      ' + e.textContent.slice(0, 80));
  check('nic nepřetéká do stran', page.scrollWidth <= page.clientWidth + 1, 'true');
  const txt = li.map(e => e.textContent).join(' ');
  check('sauna má natvrdo práh a dobu', /nad 500 W/.test(txt) && /30 min po posledním nátopu/.test(txt), 'true');
  check('nastavení sauny už na stránce není', !!document.getElementById('saunaLimitInput'), 'false');
  check('nejsme doma drží vypnutou saunu i čerpadlo', /drží vypnutá světla/.test(txt) && /čerpadlo/.test(txt), 'true');
  check('  a po návratu nastaví žaluzie podle rozvrhu', /žaluzie podle rozvrhu/.test(txt), 'true');
  check('ložnice po sauně: 15 min po jejím konci', /15 min po jejím konci/.test(txt), 'true');
  check('sauna běží i se světlem při ≥ 60 °C', /svítí světlo při ≥ 60 °C/.test(txt), 'true');
  check('příprava podle teploty (cíl −15 / −10 °C)', /cíl −15 °C/.test(txt) && /cíl −10 °C/.test(txt), 'true');
  check('prázdniny: léto a škola v kalendáři', /červenec–srpen/.test(txt) && /Školu/.test(txt), 'true');
  check('děti a ložnice jsou v rozvrhu jako skupiny',
    txt.includes('Děti ráno') && txt.includes('v 6:40') && txt.includes('Pokoje dopoledne') && txt.includes('v 10:00 ložnice')
      && txt.includes('Víkend a prázdniny') && txt.includes('jen otevírají'), 'true');
  check('  a zavřená ložnice', txt.includes('Zavřené žaluzie v ložnici'), 'true');
  check('čerpadlo při sauně 10/10 min', txt.includes('10 min zapnuto') && txt.includes('10 min vypnuto'), 'true');
  // Tlačítko na Asistentovi dělá víc věcí naráz — ať se nemusí hádat které
  check('  i co udělá tlačítko Zapni saunu', /Zapni saunu/.test(txt) && /žaluzie v ložnici/.test(txt), 'true');
  check('  včetně zahrady po západu', /po západu zahrada dole/.test(txt), 'true');
  check('wallbox: zima NT FAST, ve VT stojí', /Zima: v nízkém tarifu FAST, ve vysokém stojí/.test(txt), 'true');
  check('  léto GREEN, při málu slunce ECO', /Léto: GREEN .*nestačí, v nízkém tarifu ECO/.test(txt), 'true');
  check('  cesta do práce a ručně do odpojení', /Cesta do práce: začne včas/.test(txt) && /Zpět do automatiky: po dobití na limit, po odpojení auta/.test(txt), 'true');

  OUT.push('\\n1b) Zpoždění po západu');
  // Jedno číslo pro všechna pravidla rozvrhu. Bez něj by se posun musel přepisovat
  // v každém pravidle zvlášť — a „západ" by znamenal přesný okamžik západu.
  const zap = document.getElementById('zapadDelay');
  check('výběr je na téhle stránce', page.contains(zap), 'true');
  check('  od nuly do hodiny po pěti minutách',
    [...zap.options].map(o => o.value).join(','), '0,5,10,15,20,25,30,35,40,45,50,55,60');
  renderZapadDelay(20);
  check('  a ukazuje nastavenou hodnotu', zap.value, '20');
  poslano = null;
  zap.value = '35';
  zap.dispatchEvent(new Event('change'));
  await wait(30);
  check('změna se pošle serveru', poslano.url, '/api/zapad-delay');
  check('  s minutami', poslano.body.minut, 35);

  OUT.push('\\n1c) Ložnice a zahrada po sauně');
  const po = document.getElementById('saunaPo');
  check('volič je na téhle stránce', page.contains(po), 'true');
  check('  5–15 min po minutě', [...po.options].map(o => o.value).join(','), '5,6,7,8,9,10,11,12,13,14,15');
  renderSaunaPo(15);
  check('  výchozí 15', po.value, '15');
  renderSaunaPo(8);
  check('odrážky říkají nastavené číslo', [...document.querySelectorAll('.sauna-po-min')].map(e => e.textContent).join(','), '8 min,8 min');
  poslano = null;
  po.value = '10';
  po.dispatchEvent(new Event('change'));
  await wait(30);
  check('změna se pošle serveru', poslano.url, '/api/sauna-po');
  check('  s minutami', poslano.body.minut, 10);

  OUT.push('\\n2) Nová pravidla');
  check('bazén má denní minimum', /Aspoň 2 h denně/.test(txt), 'true');
  check('  s oknem 13–15', /13:00 a 15:00/.test(txt), 'true');
  check('solinátor jede s bazénem', /Jede s bazénem/.test(txt), 'true');
  check('  nejpozději ve 13:00', /nejpozději ve 13:00/.test(txt), 'true');

  // Wallbox byl nejdelší sekce v appce — po zeštíhlení nesmí zase nabobtnat
  const wbIdx = sekce.findIndex(x => x.startsWith('Wallbox'));
  const wbSekce = [...page.querySelectorAll('.logic-sec')][wbIdx];
  check('wallbox má nejvýš devět odrážek', wbSekce.querySelectorAll('li').length <= 9, 'true');

  OUT.push('\\n3) Pokyny ze zkratek iPhonu');
  const zkK = document.getElementById('zkratkyKarta');
  const zkKarty = [...page.querySelectorAll(':scope > .page > .card')];
  check('karta zkratek dole, hned nad nákupem', zkKarty.indexOf(zkK) === zkKarty.length - 3 && zkKarty[zkKarty.length - 2].contains(document.getElementById('oblibeneSeznam')), 'true');
  applySnapshot({ zkratky: { probuzeni: { nocniSvetla: true, obehMin: 15 }, spanek: { nocniSvetla: true }, klic: true, obehDo: 0,
    posledni: { probuzeni: { kdy: Date.now(), kdo: 'Lukáš', vysledek: 'noční světla rozsvícena' }, spanek: null } } });
  const zkTxt = zkK.textContent;
  check('naposledy s kým a co', zkTxt.includes('(Lukáš) — noční světla rozsvícena'), 'true');
  check('  spánek zatím nepřišel', zkTxt.includes('Zatím nepřišel.'), 'true');
  check('klíč: jen že je nastaven', zkTxt.includes('Klíč je nastaven') && !/klic":|X-Klic: \\S/.test(zkTxt), 'true');
  check('adresa pro zkratku', zkTxt.includes('/api/zkratka'), 'true');
  const zkSel = zkK.querySelector('[data-udalost="probuzeni"] select');
  check('čerpadlo 15 min vybráno', zkSel.value, '15');
  zkSel.value = '30'; zkSel.dispatchEvent(new Event('change'));
  await wait(50);
  check('změna minut se uloží', poslano.url + ' ' + JSON.stringify(poslano.body.nastaveni.probuzeni), '/api/zkratky/nastaveni {"nocniSvetla":true,"obehMin":30}');
  check('  hláška Uloženo', document.getElementById('zkratkyHint').textContent, 'Uloženo.');
  const zkCb = zkK.querySelector('[data-udalost="spanek"] input[type=checkbox]');
  zkCb.checked = false; zkCb.dispatchEvent(new Event('change'));
  await wait(50);
  check('zaškrtávátko spánku', JSON.stringify(poslano.body.nastaveni.spanek), '{"nocniSvetla":false}');
  check('čtyři události', [...zkK.querySelectorAll('[data-udalost]')].map(e => e.dataset.udalost).join(','), 'spanek,probuzeni,zamceni,odemceni');
  const zkZal = zkK.querySelectorAll('[data-udalost="zamceni"] input[type=checkbox]')[1];
  check('  stará data bez zamčení: nezaškrtnuto, nespadne', zkZal.checked, 'false');
  zkZal.checked = true; zkZal.dispatchEvent(new Event('change'));
  await wait(50);
  check('zamčení: žaluzie se uloží, ostatní zůstane', JSON.stringify(poslano.body.nastaveni.zamceni) + ' ' + JSON.stringify(poslano.body.nastaveni.probuzeni), '{"zaluzie":true} {"nocniSvetla":true,"obehMin":15}');
  applySnapshot({ zkratky: { probuzeni: { nocniSvetla: true, obehMin: 15 }, spanek: { nocniSvetla: true }, zamceni: { obeh: true, zaluzie: true },
    odemceni: { nocniSvetla: true }, klic: false, obehDo: 0, posledni: {} } });
  check('odemčení: rozsvítit noční světla', zkK.querySelector('[data-udalost="odemceni"] input').checked + ' ' + zkK.querySelector('[data-udalost="odemceni"]').textContent.includes('rozsvítit noční světla'), 'true true');
  check('návod zná zamceni/odemceni', zkK.textContent.includes('zamceni') && zkK.textContent.includes('odemceni'), 'true');
  const fetchPuv = window.fetch;
  window.fetch = async (url, opts) => { poslano = { url: String(url), body: JSON.parse(opts.body) }; return { ok: true, status: 200, json: async () => ({ reply: 'Noční světla zhasnuta.' }) }; };
  zkK.querySelector('[data-udalost="spanek"] button').click();
  await wait(50);
  window.fetch = fetchPuv;
  check('Vyzkoušet pošle událost', poslano.url + ' ' + poslano.body.udalost, '/api/zkratky/zkouska spanek');
  check('  a ukáže odpověď', document.getElementById('zkratkyHint').textContent, 'Jdu spát: Noční světla zhasnuta.');

 } catch (e) { OUT.push('CHYBA výjimka: ' + e.message); }

  const bad = OUT.filter(l => l.startsWith('CHYBA')).length;
  OUT.push('\\n' + (bad === 0 ? 'VŠE PROŠLO' : 'SELHALO — ' + bad + ' chyb'));
  const pre = document.createElement('pre');
  pre.id = 'VYSLEDEK';
  pre.textContent = OUT.join('\\n');
  document.body.appendChild(pre);
})();
`;
v = v.replace('</body>', '<script>' + DRIVER + '<\/script></body>');
const out = path.join(SP, 'logika.html');
fs.writeFileSync(out, v);
console.log(out);
