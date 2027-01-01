// Vzhled Obloha (na všech zařízeních): karty jsou jinak poskládané, ale nic z ovládání nesmí zmizet.
// Pouští se na telefonu; iPad: OKNO=1180,820 sh test/browser-run.sh test/browser-obloha.js
// Uživatelův iPad 9 (1080×810, nahoře stavový řádek 32 px): OKNO=1080,786
const fs = require('fs');
const path = require('path');
const zdroj = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
let v = zdroj.replace("if (location.protocol !== 'file:') return true;", 'return true;');
if (v === zdroj) throw new Error('vzhled se v appce zapíná jinak');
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
  check('původní vzhled nejde vybrat', document.querySelectorAll('[data-vzhled-volba]').length, 0);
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

  if (siroko) {
    R.push('\\niPad: stránka se neposouvá, dlouhé části jsou v okně');
    oblohaTesne();
    const pret = [...document.querySelectorAll('.slide:not([hidden])')].filter(s => s.scrollHeight > s.clientHeight + 1 || [...s.querySelectorAll('.ob-sl')].filter(c => !c.querySelector('.logic-card')).some(c => c.scrollHeight > c.clientHeight + 1));
    check('nic se neposouvá', pret.map(s => s.dataset.title + ' ' + [...s.querySelectorAll('.ob-sl')].filter(c => c.scrollHeight > c.clientHeight + 1).map(c => c.className + c.dataset.tesne + ' ' + c.scrollHeight + '/' + c.clientHeight + ' ' + [...c.children].filter(x => x.offsetHeight).map(x => (x.id || x.textContent.trim().slice(0, 15)) + ':' + x.offsetHeight).join())).join(', ') || 'nic', 'nic');
    check('Ovládání: oběhové čerpadlo vpravo', id('obehCard').closest('.ob-sl').classList.contains('ob-sl2'), true);
    check('Ovládání: automatika vpravo nahoře', id('autoCard').closest('.ob-sl').classList.contains('ob-sl2') && id('autoCard').parentElement.firstElementChild === id('autoCard'), true);
    check('záložky se vejdou vedle sebe', pageTabsEl.scrollWidth <= pageTabsEl.clientWidth + 1, true);
    for (const b of [...document.querySelectorAll('.sbal-btn[data-sbal]')].filter(b => obVOkne(b.dataset.sbal) && !b.closest('.card') && !b.classList.contains('ob-bez'))) {
      const k = b.dataset.sbal, obsah = [...document.querySelectorAll('[data-sbal-obsah="' + k + '"], [data-sbal-casovac="' + k + '"]')], pred = obsah.map(x => x.previousElementSibling), slide = b.closest('.slide');
      if (!obsah.length) continue;
      b.click();
      const o = id('obOkno'), uvnitr = !!o && obsah.every(x => o.contains(x) && !x.hidden) && o.closest('.slide') === slide;
      if (o) o.querySelector('.ob-okno-hlava button').click();
      const zpet = !id('obOkno') && obsah.every(x => x.closest('.slide') === slide && (x.hidden || x.classList.contains('sbaleno')));
      if (!uvnitr || !zpet) check('okno ' + k, uvnitr + ' ' + zpet, 'true true');
    }
    check('okna se otevřou, zavřou a obsah se vrátí', !id('obOkno'), true);
    const rad = [...id('relayTimerDevice').closest('.ob-sl').children].map(x => x.id || x.className.split(' ')[0]).join();
    check('časovač zůstal za svým tlačítkem', id('relayTimerDevice').closest('.card').previousElementSibling.classList.contains('sbal-btn'), true);
  } else {
    const auta = [...document.querySelectorAll('.slide')].find(s => s.dataset.title === 'Auta/Wallbox');
    check('telefon: napřed wallbox, pak auta', !!auta.querySelector('.page > .card:not(.lock-panel)').querySelector('#wbPower'), true);
  }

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

  renderDevice(devices.obeh, { online: true, isOn: true, fetchedAt: iso });
  check('oběhové čerpadlo: stejný přepínač, zapnuté jde vypnout', stred(id('obehOnBtn').parentElement) === id('obehOffBtn'), true);
  poslano.length = 0; id('obehOffBtn').click(); await pauza(50);
  check('  a vypnutí se pošle', poslano.find(x => x.includes('/api/obeh/set')), '/api/obeh/set {"turn":"off"}');
  const vel = [...document.querySelectorAll('.power-buttons, .toggle-switch, .vw-spinac')].filter(x => x.offsetWidth && !(x.closest('.light-cell') && x.querySelector('.active-state')) );
  check('všechny přepínače jsou stejně velké', [...new Set(vel.map(x => x.offsetWidth + 'x' + x.offsetHeight))].join(' '), '56x32');

  R.push('\\nAutomatika a žaluzie');
  renderAutomation('on');
  const volba = i => document.querySelector('.mode-scale span[data-mode="' + i + '"]');
  poslano.length = 0; volba(0).click(); await pauza(80);
  const ptaSe = [...document.querySelectorAll('.potvrz:not([hidden])')].length;
  check('režim jde zvolit tlačítkem (rovnou, nebo s otázkou)', poslano.length + ptaSe > 0, true);
  const z = (label, room) => ({ deviceURL: 'io://' + label, label, room, type: 'cover', closure: 0, hasClosure: true, hasOrientation: true, orientation: 50 });
  blinds = [z('Obývák Okno', 'Obývák'), z('Obývák Dveře', 'Obývák'), z('Ložnice', 'Ložnice'), z('Miky', 'Miky'), z('Elenka', 'Elenka'), { ...z('Garáž', 'Garáž'), uiClass: 'GarageDoor', hasOrientation: false }, { ...z('Pergola', 'Terasa'), hasOrientation: false }];
  renderBlinds(); renderBlindTimerDevices();
  const strZ = [...document.querySelectorAll('.slide')].find(s => s.dataset.title === 'Žaluzie');
  check('všechny pokoje na jedné stránce', strZ.querySelectorAll('.blind-room:not(.blind-room-vse)').length, 6);
  const vBoxu = x => [...id(x).querySelectorAll('.blind-room:not(.blind-room-vse) .blind-room-title')].map(e => e.textContent).join(',');
  check('  tři boxy: obývák, děti, ložnice', [vBoxu('blindsList1'), vBoxu('blindsList2'), vBoxu('blindsList3')].join(' | '), 'Obývák | Miky,Elenka | Ložnice');
  check('  garáž dole zvlášť', vBoxu('blindsListDole'), 'Terasa,Garáž');
  const perg = [...id('blindsListDole').querySelectorAll('.blind-row')].find(x => /Pergola/.test(x.textContent)).querySelectorAll('button');
  check('  pergola: Otevřít / Zavřít', [...perg].map(b => b.textContent).join(' '), 'Otevřít Zavřít');
  poslano.length = 0; perg[0].click(); await pauza(50); perg[1].click(); await pauza(50);
  check('    a pošle správné povely (pergola je má obráceně)', poslano.filter(x => /command/.test(x)).map(x => /"action":"(\\w+)/.exec(x)[1]).join(' '), 'down up');
  poslano.length = 0; id('blindsList2').querySelector('.blind-room-vse .blind-btn').click(); await pauza(80);
  check('  „Všechny“ v boxu hýbe jen tím boxem', poslano.filter(x => /command/.test(x)).map(x => /io:\\/\\/(\\w+)/.exec(x)[1]).join(), 'Miky,Elenka');
  const volby = [...strZ.querySelector('.bt-device').options];
  check('  časovač nabídne všechny', ['Ložnice', 'Miky', 'Dětské pokoje — všechny', 'Všechny žaluzie'].every(x => volby.some(o => o.textContent === x)), true);
  check('  „Všechny žaluzie“ jsou opravdu všechny', volby.find(o => o.textContent === 'Všechny žaluzie').value.split('|').length, 5);

  R.push('\\nVelká okna po klepnutí');
  renderBmw({ pripojeno: true, stream: true, ev: { stav: { socPct: 78, dojezdKm: 402, km: 1840 } } }); oblohaVety();
  for (const [co, uvnitr] of [['spGraf', '#spGraf'], ['airconChart', '#airconChart'], ['wbChart', '#wbChart'], ['nabKarta', '#nabList'], ['i5Karta', '#i5Obsah'], ['vwKarta', '#vwTerminy'], ['gsKarta', '#gsTerminy']]) {
    const k = id(co).closest('.card'), pred = k.parentElement;
    k.click();
    const o = id('obOkno'), ok = !!o && !!o.querySelector(uvnitr);
    if (o) o.querySelector('.ob-okno-hlava button').click();
    check('  ' + co, ok + ' ' + (!id('obOkno') && k.parentElement === pred), 'true true');
  }
  check('  na stránce je u auta jen fotka, procenta a dojezd', id('i5Karta').querySelector('.ob-foto').textContent + ' ' + (id('i5Obsah').offsetHeight === 0), '78 %402 km true');
  id('spSouhrn').closest('.slide').querySelector('.sbal-btn[data-sbal="vyuct"]').click();
  check('  vyúčtování', !!id('obOkno') && !!id('obOkno').querySelector('#spVyuctKarta'), true);
  obOknoZavri();
  airconData = { devices: [], error: null, aquarea: [{ guid: 'G', name: 'A', zapnuto: true, ohrevVody: true, tankTemp: 44, tankTarget: 45, tankOn: true, tankMin: 40, tankMax: 60, zones: [{ zoneId: 1, name: 'House', temp: 34, target: 1, on: true, min: -5, max: 5, relativni: true, pouzita: true }] }] };
  aqProgramData = { zapnuto: true, topeni: [{ od: '00:00', posun: 0 }], voda: [{ od: '00:00', teplota: 43 }] }; aqProgramBoxEl.hidden = false; renderAqProgram();
  document.querySelector('.aqp-upravit').click();
  check('  program čerpadla: úpravy v okně', !!id('obOkno') && !!id('obOkno').querySelector('.aqp-ulozit'), true);
  document.querySelector('.aqp-upravit').click(); await pauza(30);
  check('  a zavřít úpravy zavře okno', !id('obOkno') && !aqProgramEditor, true);
  srazkyData = { ts: Date.now(), dny: Array.from({ length: 15 }, (_, i) => ({ t: new Date().setHours(12, 0, 0, 0) + (i - 7) * 86400000, mm: i, pop: 50 })) }; renderSrazky();
  check('srážky: 7 dní zpátky, dnes, 7 dopředu', document.querySelectorAll('.srazky-den').length + ' ' + [...document.querySelectorAll('#srazkyObsah .stat-val')].map(x => x.textContent).join(' | '), '15 21 mm | 84 mm');

  R.push('\\nHistorie ve velkém okně');
  window.fetch = async u => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => (/historie/.test(u) ? { co: 'x', nabijeni: [], dny: [{ d: denKlic(0), grid: 4000, gridNt: 3000, pv: 1000 }, { d: denKlic(20), grid: 2000, gridNt: 2000, pv: 0 }],
    mesice: [{ m: '2026-11', kwh: 100, fveKwh: 40, sitNtKwh: 50, sitVtKwh: 10, cenaKc: 215, odhad: true }] } : {}) });
  nabData = { cenik: { vt: 4, nt: 3 }, nabijeni: [] };
  { const drive = nabData, d = i => denKlic(i);
    nabData = { ...(nabData || {}), cenik: { vt: 4, nt: 3 } };
    obHistorieData.sauna = { dny: [6, 5, 3, 1, 0].map(i => ({ d: d(i), grid: 8000, gridNt: 6000, pv: 2000 })) }; obHistorieData.bazen = { dny: [] }; obSpotKresli();
    const k = id('saunaDnyList').closest('.card'), o = k.querySelector('.ob-spot');
    check('sauna jako auto: poslední 4 dny, ceník jen u aut', o.querySelectorAll('.nab-cenik div').length + ' ' + o.querySelectorAll('.wbsrc-row').length, '0 4');
    check('  FVE / NT / VT a cena', o.querySelector('.wbsrc-row').textContent.replace('dnes', ''), '10,0 kWh · 26 KčFVE 2,0 kWhNT 6,0 kWhVT 2,0 kWh');
    check('  stará podoba je schovaná', getComputedStyle(id('saunaTotal')).display + ' ' + getComputedStyle(id('poolSrcList')).display, 'none none');
    check('  bazén, když nejede', /V posledních dnech nic/.test(id('poolSrcList').closest('.card').querySelector('.ob-spot').textContent), true);
    delete obHistorieData.sauna; delete obHistorieData.bazen; nabData = drive; }
  for (const x of ['nabKarta', 'poolSrcList', 'saunaDnyList']) {
    const k = id(x).closest('.card');
    k.click(); await pauza(60);
    const soucty = () => [...document.querySelectorAll('.ob-hist-soucet')].map(e => e.textContent).join(' | ');
    const tyden = soucty();
    const tl = i => document.querySelectorAll('.ob-hist .plan-dny button')[i].click(), celkem = () => document.querySelector('.ob-hist-celkem > b').textContent + ' ' + document.querySelector('.ob-hist-cast').querySelectorAll('.ob-hist-graf > div').length;
    check('  tlačítka', [...document.querySelectorAll('.ob-hist .plan-dny button')].map(b => b.textContent).join(' | '), 'Dny | 7 dní | 30 dní');
    tl(1); const t7 = celkem(); tl(2);
    check('  ' + x + ': dny, součet 7 dní a 30 dní', tyden + ' / ' + t7 + ' / ' + celkem(), '5,0 kWh · 13 Kč · ze slunce 20 % | 100 kWh · 215 Kč · ze slunce 40 % / 5,0 kWh 0 / 7,0 kWh 30');
    obOknoZavri();
    check('    a po zavření je karta zase původní', !k.querySelector('.ob-hist') && !k.classList.contains('ma-hist') && k.offsetHeight >= 0, true);
  }
  id('i5Karta').click();
  check('termíny auta jsou v okně rovnou vidět', !id('i5Terminy').hidden && [...document.querySelectorAll('#obOkno .sbal-btn')].every(b => !b.offsetHeight), true);
  obOknoZavri();
  { const T = Date.now(), k = id('airconChart').closest('.card'), H = 3600000, F = window.fetch;
    airconHistory = Array.from({ length: 100 }, (_, i) => ({ t: T - (99 - i) * 600000, sens: { obyvak: 22 } }));
    window.fetch = async (u, o) => (String(u) === '/api/pokoje/tyden' ? { ok: true, status: 200, json: async () => ({ body: Array.from({ length: 160 }, (_, i) => ({ t: T - (168 - i) * H, sens: { obyvak: 19 + i / 80 } })) }) } : F(u, o));
    k.click(); await pauza(250);
    check('  velké okno teplot je týden, i s rozsahem', id('airconChartLegend').textContent, 'Obývák 19,0–22,0°');
    obOknoZavri(); await pauza(50); window.fetch = F;
    check('  zavřené zase jen půl dne', id('airconChartLegend').textContent, 'Obývák'); }
  check('Teplota v pokojích a program čerpadla se nesbalují', ['klima', 'aqprogram'].map(k => document.querySelector('.sbal-btn[data-sbal="' + k + '"]').offsetHeight + '' + sbalStav(k)).join(' '), '0false 0false');

  try { localStorage.setItem(SBAL_KLIC + 'aqprogram', 'ano'); } catch {}
  check('  ani když je uložené sbalené', sbalStav('aqprogram'), false);

  { const drive = blinds, f = (l, r) => ({ deviceURL: 'x' + l, label: l, room: r, type: 'cover', uiClass: 'x', hasOrientation: true, hasClosure: true, hasStop: true, closure: 100, orientation: 50 });
    blinds = [f('Miky 1', 'Miky'), f('Miky 2', 'Miky'), f('Elenka 1', 'Elenka'), f('Elenka 2', 'Elenka')]; renderBlinds();
    check('dětské pokoje: „Všechny“ a všechny čtyři žaluzie', [...document.querySelectorAll('#blindsList2 .blind-label')].map(e => e.textContent).join(', '), 'Všechny, Miky 1, Miky 2, Elenka 1, Elenka 2');
    blinds[0].orientation = 100; blinds[1].orientation = 28; blinds[2].orientation = 0; renderBlinds();
    const lam = i => document.querySelectorAll('#blindsList2 .blind-meter-col')[i].style.getPropertyValue('--lamela');
    check('  lamely se s otevíráním ztenčují', [1, 2, 3].map(lam).join(' '), '3.00px 1.34px 0.70px');
    const j = document.querySelectorAll('#blindsList2 .blind-tilt input')[3]; j.value = 100; j.dispatchEvent(new Event('input')); check('  i při tažení jezdce', lam(3), '3.00px');
    blinds = drive; renderBlinds(); }

  { const F = window.fetch, posl = [], db = blinds, dg = garazData, zpet = window.zeptejSe; let zavreni = 0, odpoved = true;
    window.fetch = async (u, o) => { u = String(u); if (u === '/api/blinds') return { ok: true, status: 200, json: async () => ({ blinds: [{ deviceURL: 'g', label: 'Garáž', room: 'Garáž', type: 'cover', uiClass: 'GarageDoor', hasClosure: true, closure: zavreni }] }) };
      if (o && o.method === 'POST' && /nuki|blinds.command/.test(u)) posl.push(u.split('/').pop() + (o.body ? ' ' + JSON.parse(o.body).action : '')); return { ok: true, status: 200, json: async () => ({ message: /nuki/.test(u) ? 'Zamčeno.' : undefined }) }; };
    const stisk = async ano => { posl.length = 0; const p = zamkniAZavriGaraz(); await pauza(60); const okno = [...document.querySelectorAll('.potvrz:not([hidden])')].find(x => /garáž/i.test(x.textContent)); const bylo = !!okno;
      if (okno) okno.querySelector(ano ? '.potvrz-ano' : '.potvrz-ne, .potvrz-btns button:not(.potvrz-ano)').click(); await p; return bylo + ' ' + posl.join(',') + ' | ' + id('homeMsg').textContent; };
    garazData = null;
    check('zamknout + garáž: zeptá se a zavře', await stisk(true), 'true lock,command down | Zamčeno. Garáž se zavírá.');
    check('  odmítnutí garáže: zamkne se stejně', await stisk(false), 'true lock | Zamčeno. Garáž zůstala otevřená.');
    zavreni = 100; check('  zavřená garáž se neptá', await stisk(true), 'false lock | Zamčeno. Garáž je zavřená.');
    window.fetch = F;
    { const Z = (label, o) => ({ deviceURL: label, label, room: 'Terasa', type: 'cover', ...o }), sv = Z('světlo terasa', { type: 'switch', uiClass: 'Light', onState: false, onStateOdhad: true });
      blinds = [Z('pergola', { uiClass: 'Pergola' }), sv, Z('Garáž', { room: 'Garáž', uiClass: 'GarageDoor', hasClosure: true, closure: 100 })]; renderBlinds();
      const akt = () => [...document.querySelectorAll('#blindsListDole .power-btn')].map(b => b.classList.contains('active-state')).join();
      check('světlo terasy: přepínač podle posledního povelu (vypnuto)', akt(), 'false,true');
      window.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }); await blindSpinacPovel(sv, 'on', null); window.fetch = F; check('  po zapnutí se hned přehodí', akt(), 'true,false');
      if (siroko) check('  pergola, světlo a garáž v jednom řádku', new Set([...document.querySelectorAll('#blindsListDole .blind-row')].map(r => { const q = r.getBoundingClientRect(); return Math.round((q.top + q.bottom) / 2 / 6); })).size, 1); }
    blinds = db; garazData = dg; renderBlinds();
    if (siroko) check('  na iPadu nad Bojlerem 1', id('nukiCard').parentElement === id('onBtn').closest('.ob-sl') && !!(id('nukiCard').compareDocumentPosition(id('onBtn')) & 4), true); }
  { renderWallboxChart(); const k = id('wbChart').closest('.card'), H = 3600000, sirka = () => { let g; const p = WB_PANELS[0].draw; WB_PANELS[0].draw = (c, x) => { g = x; p(c, x); }; wbChart.draw(); WB_PANELS[0].draw = p; return Math.round((g.end - g.start) / H); };
    const tah = () => { const c = id('wbChart'), o = { bubbles: true, pointerId: 5, button: 0, clientY: 300 }; c.dispatchEvent(new PointerEvent('pointerdown', { ...o, clientX: 100 })); c.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: 180 })); const e = wbChart.stav.end; c.dispatchEvent(new PointerEvent('pointerup', { ...o, clientX: 180 })); clearTimeout(wbChart.stav.timer); wbChart.stav.end = null; return e === null ? 'stojí' : e < Date.now() ? 'historie' : 'dopředu'; };
    const naMale = tah(), na = sirka(); k.click(); await pauza(60); const v = sirka(), veVelkem = tah(); wbChart.stav.end = Date.now() - 30 * H; const zpet = sirka(); wbChart.stav.end = null; obOknoZavri(); await pauza(60);
    check('Výkon a režimy: na stránce 6 h, v okně 12 h', [na, v, zpet, sirka()].join(), '6,12,12,6');
    check('  prstem se posouvá jen ve velkém okně', naMale + ' ' + veVelkem, 'stojí historie'); }
  { const drive = kalData, zitra = new Date(); zitra.setDate(zitra.getDate() + 1); zitra.setHours(1, 20, 0, 0); const r = document.querySelector('.rozvrh-prilet');
    kalData = { ...(kalData || {}), nocniPrilety: [zitra.getTime()] }; priletUkaz();
    check('noční přílet je vidět v rozvrhu žaluzií', r.hidden + ' ' + r.textContent, 'false 🛬 Noční přílet v 1:20: zítra ráno zůstane ložnice zavřená, do 12:00.');
    check('  i v popisu appky', [...document.querySelectorAll('.prilet-info')].map(e => e.textContent).join('|'), ' Příště zítra (přílet 1:20).| Příště zítra (přílet 1:20).');
    kalData = { nocniPrilety: [Date.now() - 86400000 * 2] }; priletUkaz(); check('  bez příletu nic', r.hidden, true);
    kalData = drive; priletUkaz(); }
  { const kde = k => { const b = document.querySelector('.sbal-btn[data-sbal="' + k + '"]'); return b.closest('.ob-sl2') ? 'vpravo' : 'jinde'; }, l = document.querySelector('.logic-card');
    if (siroko) {
      check('Nastavení: „Jak dům funguje“ vlevo a pořád rozbalené', !!l.closest('.ob-sl0') && !l.hidden && !sbalStav('logika'), true);
      check('  všechno rozbalovací vpravo', ['log', 'problemy', 'zdravi', 'tvrozvrh', 'oblibene', 'zaloha', 'analyza', 'bmwpole', 'zkratky', 'prihlaseni', 'kameryinfo', 'velikost'].filter(k => kde(k) !== 'vpravo').join(','), '');
    } else check('Nastavení na telefonu: popis domu je za tlačítkem', l.hidden + ' ' + (getComputedStyle(document.querySelector('.sbal-btn[data-sbal="logika"]')).display !== 'none'), 'true true'); }

  kalOtevri(true);
  { const ps = lastSolaxData, ph = huumData, is = new Date().toISOString(), kr = i => document.querySelectorAll('#kalKruhy .kruh')[i].textContent;
    lastSolaxData = { fveKw: 3.42, yieldToday: 11.84, fetchedAt: is }; huumData = { enabled: true, heating: true, temperature: 62, targetTemperature: 80, fetchedAt: is }; tedDomaKlic = ''; renderTedDoma();
    check('kroužky: FVE a zapnutá sauna', (kr(0) + ' | ' + kr(1)).replace(/\\u00a0/g, ' '), 'FVE3,4kW11,8 kWh | Sauna62°Czapnutá, cíl 80');
    kalWx = true; renderKalDen(); check('  sauna není na iPadu dvakrát', /Sauna/.test(id('kalTed').textContent), !siroko);
    check('  jen na iPadu', getComputedStyle(id('kalKruhy')).display, siroko ? 'grid' : 'none');
    { const pt = huumTopiTed; huumTopiTed = true; const od = m => ({ model: { hotovoPod: 2 }, cile: [{ c: 80, dosazitelne: true, hotovoV: Date.now() + m * 60000 }] });
      huumTeplotaTed = 62; huumData = { ...huumData, odhad: od(23.5) }; renderTedDoma(); check('  za jak dlouho bude nahřátá', kr(1), 'Sauna62°Cdo 80 °C\\nza 0:24 h'); check('  přes hodinu', kruhCas('za 1 h 26 min') + ' ' + kruhCas('za chvíli'), 'za 1:26 h za chvíli');
      huumTeplotaTed = 78; huumData = { ...huumData, temperature: 78 }; renderTedDoma(); check('  a nahřátá', kr(1), 'Sauna78°Cnahřátá'); huumTopiTed = pt; delete huumData.odhad; }
    huumData = { ...huumData, heating: false, temperature: 16 }; lastSolaxData = { ...lastSolaxData, fveKw: 0.01 }; renderTedDoma();
    check('  v noci a vypnutá', kr(0).slice(0, 6) + ' | ' + kr(1), 'FVE0kW | Sauna16°Cvypnutá');
    huumData = { ...huumData, fetchedAt: '2020-01-01' }; renderTedDoma(); check('  stará data = offline', kr(1), 'Sauna–°Coffline');
    if (siroko) {   // Teď doma v kalendáři: hodně věcí najednou nesmí ubrat kamerám
      const pt = tedDoma, V = [['Garáž', 'otevřená 1 h 12 min', 1], ['BMW i5', '78 %, nabíjí 3,7 kW'], ['VW', '81 %, nabíjí 3,5 kW'], ['Pračka', 'běží 34 min'], ['Sušička', 'běží 1 h 5 min'], ['Sekačka', 'seká'], ['Vysavač', 'uklízí']]
        .map(x => ({ ikona: '🧺', nazev: x[0], text: x[1], pozor: !!x[2], kam: 'FVE' })), el = id('kalTed'), mr = id('kalMrizka'), ku = kalUpozorneni;
      kalUpozorneni = () => [];
      const ukaz = n => { tedDoma = () => V.slice(0, n); renderTedDoma(); return { h: mr.offsetHeight, rad: new Set([...el.children].map(b => b.offsetTop)).size, pod: !n || el.getBoundingClientRect().top >= mr.getBoundingClientRect().bottom }; };
      const v0 = ukaz(0), v1 = ukaz(1), v5 = ukaz(5), v7 = ukaz(7);
      check('  Teď doma: pod kalendářem, vždy v jednom řádku', [v1, v5, v7].map(x => x.rad + ' ' + x.pod).join(', '), '1 true, 1 true, 1 true');
      check('  kalendář se zmenší, a bez věcí je zase celý', (v0.h > v1.h) + ' ' + (Math.abs(v1.h - v7.h) < 8) + ' ' + (ukaz(0).h === v0.h) + ' ' + (ukaz(7).h > 300), 'true true true true');
      { const pb = kalPanelEl.getBoundingClientRect().bottom, kb = Math.max(el.getBoundingClientRect().bottom, id('kalPravo').getBoundingClientRect().bottom), t = document.querySelector('.kal-pata');
        check('  kalendář až k dolnímu okraji, tlačítka celá pod ním', Math.round(pb - kb) + ' ' + (t.getBoundingClientRect().top >= pb), '0 true');
        check('  iPad: okno nižší o stavový řádek se dorovná na displej, jinak nic', [[1080, 778], [1080, 810], [1080, 500], [540, 778], [810, 1048]].map(x => vyskaAppky(x[0], x[1], { width: 810, height: 1080 })).join(), '810,,,,1080');
        kalPanelEl.scrollTop = 999; check('  tahem se k nim dá dostat', id('kalPridat').getBoundingClientRect().bottom <= pb, true);
        kalNaDnesek(); check('  a návrat na dnešek vrátí i nahoru', kalPanelEl.scrollTop, 0); kalWx = true; renderKalDen(); }
      kalUpozorneni = ku;
      { // Košík a připomínky: dlaždice ve spodním boxu místo plovoucích záložek
        const pn = nakupData, pp = pripData, pl = id('pripPlovouci'), sty = pl.style.display; pl.style.display = '';
        tedDoma = () => V.slice(2, 3); nakupData = [{ id: 1, nazev: 'Mléko' }, { id: 2, nazev: 'Chléb' }, { id: 3, nazev: 'Sůl', koupeno: 1 }]; pripData = Object.fromEntries(PRIPOMINKY.map(d => [d.id, d.id === 'kytky' ? { aktivovano: Date.now() } : { zapnuto: false }])); pripZalozkaObnov();
        const dl = () => [...el.children], naz = () => dl().map(b => b.querySelector('b').textContent);
        check('  košík a připomínka vedle VW', naz().slice(0, 3).join() + ' ' + dl()[1].querySelector('span').textContent, 'VW,Nákup,Zalít kytky 2 položky');
        check('  plovoucí záložky jsou v kalendáři schované', getComputedStyle(pl).display, 'none');
        dl()[2].click(); const r = pripPanelEl.getBoundingClientRect(), z = dl()[2].getBoundingClientRect();
        check('  klepnutí otevře panel s Hotovo nad dlaždicí', !pripPanelEl.hidden && r.bottom <= z.top && r.top > 0 && /Hotovo/.test(pripPanelEl.textContent), true);
        pripPanelOtevri(false); dl()[1].click(); check('  košík otevře nákupní seznam', kalPanelEl.hidden, true); kalOtevri(true); kalWx = true; renderKalDen();
        tedDoma = () => V; renderTedDoma(); check('  i s plnou řadou jeden řádek uvnitř boxu', new Set(dl().map(b => b.offsetTop)).size + ' ' + (dl().pop().getBoundingClientRect().right <= el.getBoundingClientRect().right), '1 true');
el.style.transition = 'none'; kalOtevri(false); await pauza(450);
        { const r = el.getBoundingClientRect(); check('  na ostatních stránkách je lišta přes celou šířku dole', Math.round(r.left) + ' ' + Math.round(window.innerWidth - r.right) + ' ' + Math.round(window.innerHeight - r.bottom), '16 16 0');
          check('  plovoucí záložky nejsou nikde', getComputedStyle(pl).display, 'none');
          const sl = [...document.querySelectorAll('.slide:not([hidden])')].filter(s => s.clientHeight && [...s.querySelectorAll('.page > *')].some(x => x.offsetHeight && x.getBoundingClientRect().bottom > r.top + 1)).map(s => s.dataset.title); check('  a nic nezakrývá', sl.join(), ''); }
        kalOtevri(true); kalWx = true; renderKalDen(); kalPanelEl.classList.remove('kal-panel-prichod'); await pauza(50); check('  v kalendáři se zprava zasune vedle kroužků', Math.abs(el.getBoundingClientRect().right + 11 - id('kalPravo').getBoundingClientRect().left) < 1.5, true); el.style.transition = ''; kalWx = true;
        kalUpozorneni = () => []; nakupData = pn; pripData = pp; pl.style.display = sty; pripZalozkaObnov(); renderKalDen(); }
      const pd = kalData, D0 = new Date().setHours(0, 0, 0, 0), dn = n => ({ d: new Date(D0 + (n * 24 + 12) * 3600000).toISOString().slice(0, 10), od: D0 + n * 86400000, udalosti: [] });
      kalData = { enabled: true, kalendare: [{ nazev: 'A', barva: '#34c759' }], days: [dn(0), dn(1), dn(2)] }; kalDenIndex = 0; renderKalDen();
      const pk = [...mr.querySelectorAll('.kal-podkres')];
      check('  den a datum jsou podkres, lišta se šipkami není', getComputedStyle(document.querySelector('.kal-den-lista')).display + ' ' + pk.map(x => x.firstChild.textContent + /\\d+\\. ?\\d+\\.$/.test(x.textContent) + getComputedStyle(x).pointerEvents).join(' '), 'none Dnestruenone Zítratruenone');
      kalPrehod(1); check('  po posunu o den ukáže správné dny', mr.querySelector('.kal-podkres').textContent.startsWith('Zítra') + ' ' + mr.querySelectorAll('.kal-podkres.dnes').length, 'true 0');
      mr.querySelector('.kal-hod').click(); check('  klepnutí na časy vlevo = dnes', kalDenIndex, 0);
      kalPrehod(1); id('kalNova').hidden = false; kalDnesekVrat(); const drzi = kalDenIndex;
      id('kalNova').hidden = true; kalDnesekVrat(); check('  po 2 min klidu zpátky, rozepsaná událost to podrží', drzi + ' ' + (kalDenIndex === kalVychoziDen()) + ' ' + KAL_DNESEK_MS, '1 true 120000'); kalWx = true;
      kalDenIndex = 0; kalData = pd; renderKalDen();
      check('  text se vejde celý', [...el.querySelectorAll('b,span')].filter(x => x.scrollWidth > x.clientWidth).map(x => x.textContent).join(), '');
      tedDoma = pt; kalUpozorneni = ku;
    }
    lastSolaxData = ps; huumData = ph; kalWx = null; renderKalDen(); renderTedDoma(); }
  autaOtevri('i5Karta'); await pauza(60);
  check('auto z kalendáře: okno přes kalendář, stránka se nepřesune', !kalPanelEl.hidden + ' ' + !!(id('obOkno') && id('obOkno').contains(id('i5Karta')) && id('i5Karta').offsetHeight > 100), 'true true');
  obOknoZavri();
  check('  po zavření je karta zpátky a kalendář zůstal', !kalPanelEl.hidden + ' ' + id('i5Karta').closest('.slide').dataset.title, 'true Auta/Wallbox');
  autaOtevri('vwKarta'); kalOtevri(false);
  check('  se zavřením kalendáře zmizí i okno', !id('obOkno') && !!id('vwKarta').closest('.slide'), true);

  { obOknoZavri(); if (!kalPanelEl.hidden) kalOtevri(false);
    const n = [...document.querySelectorAll('.nodes > .node')].filter(e => e.offsetHeight).map(e => ({ y: e.offsetTop, fve: !!e.querySelector('#fveValue') })), rady = [...new Set(n.map(x => x.y))].sort((a, b) => a - b).map(y => n.filter(x => x.y === y));
    check('FVE: výroba sama nahoře, zbytek 2 × 3', rady.map(r => r.length).join(',') + ' ' + rady[0][0].fve, '1,2,2,2 true');
    const ps = lastSolaxData, st = x => getComputedStyle(id(x)), box = x => id(x).getBoundingClientRect();
    lastSolaxData = { ...(ps || {}), yieldToday: 102.84 }; renderProduction();
    check('  vedle výkonu dnešní výroba, stejná barva, ne tučně', id('fveDnes').textContent + ' ' + (st('fveDnes').color === st('fveValue').color) + ' ' + st('fveDnes').fontWeight + ' ' + (box('fveDnes').left > box('fveValue').right), '102,8 kWh true 400 true');
    check('  tok baterie: + nabíjení, − vybíjení, jinak 0 kW', [1.24, -0.8, 0.02, null].map(formatBatPower).join(' | '), '+1,2 kW | -0,8 kW | 0 kW | – kW');
    check('  popisek FVE je pod čísly', document.querySelector('.node:has(#fveValue) .node-label').getBoundingClientRect().top >= box('fveValue').bottom - 4, true);
    lastSolaxData = { ...(ps || {}), yieldToday: null }; renderProduction(); check('  bez údaje nic', st('fveDnes').display, 'none');
    lastSolaxData = ps; renderProduction(); }

  { const st = [saunaData, vwZasData, wbPowerKw], ted = new Date().toISOString();
    saunaData = { powerW: 9000, fetchedAt: ted }; vwZasData = { online: true, powerW: 2300 }; wbPowerKw = () => 7;
    renderPoolPower(400, ted); renderVwZas();
    check('dlaždice Sauna + bazén a Auta sčítají', id('poolValue').textContent + ' | ' + id('wallboxValue').textContent, '9,4 kW | 9,3 kW');
    saunaData = null; vwZasData = null; wbPowerKw = () => null; renderPoolPower(null, null); renderVwZas();
    check('  bez měření pomlčky', id('poolValue').textContent + ' | ' + id('wallboxValue').textContent, '– kW | – kW');
    [saunaData, vwZasData, wbPowerKw] = st; }

  { const pred = nabData; nabData = { cenik: { vt: 4, nt: 3 }, nabijeni: [] }; obPrehledVolba = 'dny'; obPrehledDen = 6;
    obPrehledDny = [{ d: denKlic(0), auta: [4000, 4000, 0], bs: [0, 0, 1000], tk: [2000, 1000, 0], dum: [3000, 3000, 5000] }, { d: denKlic(20), auta: [10000, 10000, 0], bs: [0, 0, 0], tk: [0, 0, 0], dum: [0, 0, 0] }];
    obPrehledKresli();
    const o = id('obPrehled'), radky = () => [...o.querySelectorAll('.wbsrc-head')].map(e => e.textContent).join(' | '), tl = i => o.querySelectorAll('.plan-dny button')[i].click();
    check('Přehled spotřeby: tlačítka a jen 5 řádků', [...o.querySelectorAll('.plan-dny button')].map(b => b.textContent).join() + ' ' + [...id('prehledKarta').children].filter(e => e.offsetHeight).length, 'Dny,7 dní,30 dní 1');
    check('  dnes', radky(), 'Celkem dnes15,0 kWh · 28 Kč | Bazén + sauna1,0 kWh · 0 Kč | Topení + klima2,0 kWh · 7 Kč | Auta4,0 kWh · 12 Kč | Dům8,0 kWh · 9 Kč');
    o.querySelectorAll('.ob-hist-graf > div')[5].click();
    check('  klepnutí na sloupec vybere den', radky().split(' | ')[0], 'Celkem včera–');
    tl(1); check('  7 dní: jen součet', radky().split(' | ')[0] + ' ' + !!o.querySelector('.ob-hist-graf'), 'Celkem15,0 kWh · 28 Kč false');
    tl(2); check('  30 dní: součet a graf po dnech', radky().split(' | ')[0] + ' ' + o.querySelectorAll('.ob-hist-graf > div').length, 'Celkem25,0 kWh · 58 Kč 30');
    obPrehledOd = denKlic(3); obPrehledKresli(); check('  měří se kratší dobu než 30 dní → řekne se od kdy', / od \\d+\\. \\d+\\./.test(radky().split(' | ')[0]), true); obPrehledOd = '';
    tl(0); obPrehledDny = null; obPrehledKresli(); nabData = pred; }

  { const pred = parkData, sv = () => ['i5Karta', 'vwKarta'].map(k => id(k).querySelector('.ob-svetlo').className).join(' | ');
    parkData = { vw: true, bmw: false, kdy: Date.now(), kamera: true }; renderDoma();
    check('Auta: světlo pod koly podle parkování', sv() + ' ' + getComputedStyle(id('i5Karta').querySelector('.ob-svetlo')).display, 'ob-svetlo nestoji | ob-svetlo stoji block');
    parkData.kdy -= 30 * 60000; renderDoma();
    check('  stará data = šedé', sv(), 'ob-svetlo | ob-svetlo');
    parkData = pred; renderDoma(); }

  { const videt = () => [...document.querySelectorAll('.nebe-vrstva')].filter(v => Number(v.style.opacity) > 0).sort((x, y) => x.style.zIndex - y.style.zIndex).map(v => v.dataset.druh + ' ' + v.style.opacity).join(', ');
    if (!kalPanelEl.hidden) kalOtevri(false);
    await pauza(750);
    const w = sirkaStranky(); sliderWrap.style.scrollBehavior = 'auto'; sliderWrap.style.scrollSnapType = 'none';
    sliderWrap.scrollLeft = 0; renderNebe(); check('obloha: FVE modrá', videt(), 'FVE 1');
    sliderWrap.scrollLeft = Math.round(w / 2); renderNebe(); check('  napůl tažená stránka = prolnutí dvou obloh', /^FVE 1, Spotřeba 0\\.(49|5|51)$/.test(videt()), true);
    sliderWrap.scrollLeft = w; renderNebe(); check('  Spotřeba', videt(), 'Spotřeba 1');
    kalOtevri(true); await pauza(750); check('  Kalendář zasněžený', videt() + ' ' + NEBE_STRANKY['Kalendář'][3], 'Kalendář 1 1');
    check('  bez slunce', document.querySelectorAll('#nebe circle[fill="#ffe9a8"]').length, 0);
    kalOtevri(false); sliderWrap.scrollLeft = 0; sliderWrap.style.scrollSnapType = ''; await pauza(750);
    { const karta = id('spGraf').closest('.card'); sliderWrap.scrollLeft = w; updateDots(); karta.click();
      const o = id('obOkno'), lista = document.querySelector('.page-tabs-bar').getBoundingClientRect().bottom;
      check('okno začíná pod záložkami', !!o && o.querySelector('.ob-okno-hlava').getBoundingClientRect().top >= lista - 1, true);
      sliderWrap.scrollLeft = 2 * w; updateDots(); check('  přejetí na jinou stránku ho zavře', !id('obOkno') && !!karta.closest('.slide'), true);
      sliderWrap.scrollLeft = w; updateDots(); karta.click(); const bylo = !!id('obOkno');
      document.querySelector('.page-tab:not(.page-tab-kal)').click(); check('  klepnutí na záložku taky', bylo && !id('obOkno'), true);
      sliderWrap.scrollLeft = 0; await pauza(300); }
    check('  každá stránka má oblohu', [...sliderWrap.querySelectorAll('.slide:not([hidden])')].map(x => x.dataset.title).filter(n => !NEBE_STRANKY[n]).join(), ''); }
  { const pw = wallboxData, k = () => !id('wbKabel').hidden;
    wallboxData = { status: 1 }; renderWallbox(); const ano = k(); wallboxData = { status: 0 }; renderWallbox();
    check('zelená zástrčka u BMW jen s kabelem', ano + ' ' + k(), 'true false');
    wallboxData = pw; renderWallbox(); }

  { // Kód pro přihlášení: každý z rodiny svůj
    const pf = window.fetch, telo = [];
    let pro = ['lukas', 'zuzka', 'miky', 'elenka'];
    window.fetch = async (u, i) => ({ ok: true, status: 200, json: async () => String(u).includes('/auth/stav') ? { zapnuto: true, prihlasen: true, email: 'x@y.cz', jmeno: 'Lukáš', kodyPro: pro }
      : String(u).endsWith('/auth/kod') ? (telo.push(JSON.parse(i.body).kdo), { ok: true, kod: '123456', jmeno: 'Miky', platiDo: Date.now() + 600000 }) : {} });
    await prihlaseniNacti();
    const vid = () => [...document.querySelectorAll('[data-kod-pro]')].filter(b => getComputedStyle(b).display !== 'none').map(b => b.textContent).join();
    check('kód pro přihlášení: čtyři jména', vid(), 'Lukáš,Zuzka,Miky,Elenka');
    document.querySelector('[data-kod-pro="miky"]').click(); await pauza(50);
    check('  kód je pro toho, na koho se klepne', telo.join() + ' ' + id('prihlaseniKod').textContent.startsWith('Miky123456'), 'miky true');
    document.body.dataset.rezim = 'elenka'; check('  v dětském režimu jen svůj', vid(), 'Elenka'); document.body.dataset.rezim = 'full';
    pro = ['miky']; await prihlaseniNacti(); check('  účet dítěte má jen svůj', vid(), 'Miky');
    window.fetch = pf; clearInterval(prihlaseniKodTimer); id('prihlaseniKod').hidden = true; }
  R.push('\\nDětský režim');
  pouzijRezim('miky');
  check('dítě: jen svůj pokoj, na iPadu taky ve sloupcích', !!document.querySelector('.ob-sl') + ' ' + document.querySelectorAll('.blind-room').length, siroko + ' 1');
  const jeho = ['blindsList1', 'detiTlacitka', 'tempAutoCard', 'rozvrhPrehled'].map(x => id(x).closest('.card').getBoundingClientRect()).filter(b => b.height);
  check('  karty jsou vidět, dost široké a nepřekrývají se', jeho.length + ' ' + jeho.every(b => b.width > 250) + ' ' + jeho.some((a, i) => jeho.some((b, j) => i < j && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)), '4 true false');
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
