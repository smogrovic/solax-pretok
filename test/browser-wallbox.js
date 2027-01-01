// Nápověda a přepínač wallboxu (pracovní den / víkend, fáze dne, hystereze)
const fs = require('fs');
const path = require('path');
const SP = process.env.TEST_OUT || require('os').tmpdir();
let v = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
v = v.replace('</head>', '<style>.card.lock-panel{display:none!important}</style></head>');

const DRIVER = `
const OUT = [];
let poslano = null;
window.fetch = async (url, opts) => {
  poslano = { url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null };
  return { ok: true, status: 200, json: async () => ({ wbAuto: true, wbDayType: 'weekend',
    wbDayTypeManual: true, wbDayTypeUntil: Date.now() + 20 * 3600000,
    wbPlan: { green: 8, fast: 10 }, wbFaze: 'green', wbHystMode: 'fast',
    wbHystUpKw: 3.5, wbHystDownKw: 2.5, wbPrebytekW: null, wbWinter: false, wbManualUntil: 0 }) };
};
function check(name, got, want) {
  const ok = String(got) === String(want);
  OUT.push((ok ? '  OK  ' : 'CHYBA ') + name.padEnd(52) + ' → ' + got + (ok ? '' : '   (čekáno ' + want + ')'));
}
const wait = ms => new Promise(r => setTimeout(r, ms));

function stav(d) {
  applyWbSwitches({
    wbAuto: true, wbDayType: 'weekday', wbDayTypeManual: false, wbDayTypeUntil: 0,
    wbPlan: { green: 4, fast: 7 }, wbFaze: 'hyst', wbHystMode: 'fast',
    wbHystUpKw: 3.5, wbHystDownKw: 2.5, wbPrebytekW: 4200, wbWinter: false, wbManualUntil: 0, ...d
  });
  renderWbAuto();
  return wbMorningHint.textContent;
}

(async () => {
 try {
  await wait(150);
  wbAutoData = true;

  OUT.push('\\n1) Popisek přepínače');
  stav({ wbDayType: 'weekday' });
  check('pracovní den', wbDayTypeLabel.textContent, 'Pracovní den');
  check('  a přepínač je zapnutý', wbMorningSwitch.classList.contains('on'), 'true');
  stav({ wbDayType: 'weekend', wbPlan: { green: 8, fast: 10 } });
  check('víkend', wbDayTypeLabel.textContent, 'Víkend');
  check('  a přepínač vypnutý', wbMorningSwitch.classList.contains('on'), 'false');

  OUT.push('\\n2) Nápověda podle plánu dne');
  let t = stav({ wbDayType: 'weekday', wbPlan: { green: 4, fast: 7 }, wbFaze: 'green' });
  check('pracovní den: plán s hodinami', /GREEN do 4:00, FAST do 7:00/.test(t), 'true');
  check('  a prahy hystereze', /FAST od 3,5 kW, ECO pod 2,5 kW/.test(t), 'true');
  check('  a co jede teď', /Teď jede GREEN/.test(t), 'true');
  t = stav({ wbDayType: 'weekend', wbPlan: { green: 8, fast: 10 }, wbFaze: 'fast' });
  check('víkend: jiné hodiny', /GREEN do 8:00, FAST do 10:00/.test(t), 'true');
  check('  a dobíjí naplno', /Teď se dobíjí naplno \\(FAST\\)/.test(t), 'true');
  t = stav({ wbFaze: 'hyst', wbHystMode: 'eco', wbPrebytekW: 1800 });
  check('v hysterezi ukáže režim i přebytek', /Teď jede ECO \\(přebytek 1,8 kW\\)/.test(t), 'true');

  OUT.push('\\n3) Ruční volba, zima, pevné FAST');
  t = stav({ wbDayTypeManual: true, wbDayTypeUntil: Date.now() + 5 * 3600000 });
  // fmtSolTime schválně přidá i datum, když čas padne na jiný den — pozdě večer
  // (teď + 5 h přeteče přes půlnoc) by jinak sada padala jen kvůli hodině spuštění
  check('ruční volba má platnost',
    /Ručně do (\\d+\\.\\s?\\d+\\.\\s)?\\d\\d?:\\d\\d, pak zase podle kalendáře/.test(t), 'true');
  t = stav({ wbDayTypeManual: false });
  check('jinak podle dne v týdnu', /Podle dne v týdnu/.test(t), 'true');
  t = stav({ wbWinter: true });
  check('zima', t.startsWith('Zimní režim'), 'true');
  wbAutoData = false;
  t = stav({ wbAuto: false });
  check('pevné FAST', /Uplatní se až v režimu AUTO/.test(t), 'true');
  wbAutoData = true;

  OUT.push('\\n4) Přepnutí posílá typ dne');
  stav({ wbDayType: 'weekday' });
  wbMorningSwitch.click();
  await wait(120);
  check('klik pošle opačný typ', poslano && poslano.url, '/api/wallbox/daytype');
  check('  a je to víkend', JSON.stringify(poslano.body), '{"dayType":"weekend"}');
  check('  odpověď se hned promítne', wbDayTypeLabel.textContent, 'Víkend');

  OUT.push('\\n5) Ruční tlačítka režimu');
  const tlacitka = Array.from(wbManualBtnsEl.querySelectorAll('.wb-mode-btn'));
  check('jsou čtyři', tlacitka.length, 4);
  check('  a GREEN je mezi nimi', tlacitka.map(b => b.dataset.mode).join(','), 'stop,eco,green,fast');
  const aktivni = () => tlacitka.filter(b => b.classList.contains('active')).map(b => b.dataset.mode).join(',');

  wallboxEnabledFlag = true;
  stav({ wbTarget: 'green' });
  wallboxData = { power: 1200, energy: 3, mode: 'green', status: 2, error: null };
  renderWallbox();
  check('svítí režim, který hlásí nabíječka', aktivni(), 'green');
  wallboxData = { power: 0, energy: 3, mode: null, status: 1, error: null };
  renderWallbox();
  check('bez hlášení svítí cíl automatiky', aktivni(), 'green');
  stav({ wbTarget: 'eco' });
  renderWallbox();
  check('  a mění se s ním', aktivni(), 'eco');
  wallboxData = { power: 0, energy: 3, mode: 'fast', status: 1, error: null };
  renderWallbox();
  check('skutečnost má přednost před cílem', aktivni(), 'fast');

  poslano = null;
  tlacitka.find(b => b.dataset.mode === 'green').click();
  await wait(120);
  check('klik na GREEN pošle povel', poslano && poslano.url, '/api/wallbox/set');
  check('  se správným režimem', JSON.stringify(poslano.body), '{"mode":"green"}');
  poslano = null;
  tlacitka.find(b => b.dataset.mode === 'stop').click();
  await wait(120);
  check('a STOP taky', JSON.stringify(poslano.body), '{"mode":"stop"}');

  OUT.push('\\n5) S BMW i5');
  const box = document.getElementById('wbEvBox');
  check('bez i5 blok není vidět', box.hidden, true);
  check('  a starý přepínač ano', document.getElementById('wbAutoSwitch').closest('.wb-mode-toggle').hidden, false);
  const cesta = Date.now() + 8 * 3600000;
  stav({ ev: { soc: 46, socOdhad: false, limit: 80, limitZAuta: true, nabito: false, cesta, rucne: null,
    mode: 'fast', proc: 'zima-nt', auto: 'BMW i5', plan: { kwh: 38.7, od: Date.now() + 3600000, do: Date.now() + 5 * 3600000, stihne: true },
    nt: true, hdoNt: [[0, 8], [9, 12], [13, 15], [16, 19], [20, 24]], kapacita: 81 } });
  check('s i5 blok vidět', box.hidden, false);
  check('  starý přepínač i Pracovní den schované', document.getElementById('wbAutoSwitch').closest('.wb-mode-toggle').hidden + ' ' + document.getElementById('wbMorningBox').hidden, 'true true');
  check('  baterie a limit z auta', document.getElementById('wbEvSoc').textContent + ' | ' + document.getElementById('wbEvLimit').textContent + ' ' + document.getElementById('wbEvBarLimit').style.left, 'Baterie 46 % | limit v autě 80 % 80%');
  check('  údaj z auta plně', !!document.querySelector('#wbEvSoc i'), false);
  stav({ ev: { ...wbEvData, soc: 48, socOdhad: true } });
  check('  odhad světleji, bez slova odhad', document.querySelector('#wbEvSoc i').textContent + ' ' + document.getElementById('wbEvSoc').textContent, '48 % Baterie 48 %');
  renderBmw({ pripojeno: true, ev: { model: 'i5', stav: { socPct: 40, dojezdKm: 200, servis: [], otevreno: [] } } });
  check('  na fotce, v nadpisu i v kalendáři stejné číslo, dojezd podle něj', [document.querySelector('#i5Obsah .i5-mrizka').textContent, oblohaVeta('Auta/Wallbox').join(' ')].map(x => /48 %/.test(x) && !/40 %/.test(x)).join() + ' ' + i5Stav().dojezdKm, 'true,true 240');
  stav({ ev: { ...wbEvData, soc: 49 } });
  check('    nové procento překreslí i fotku', /49 %/.test(document.querySelector('#i5Obsah .i5-mrizka').textContent), true);
  stav({ ev: { ...wbEvData, soc: 48 } }); renderBmw(null);
  stav({ ev: { ...wbEvData, chyba: 'Auto nebere proud.' } });
  check('  chyba nabíjení na kartě červeně', document.getElementById('wbEvPlan').className + ' ' + document.getElementById('wbEvPlan').textContent, 'wb-ev-plan chyba NenabíjíAuto nebere proud.');
  stav({ ev: { ...wbEvData, chyba: null } });
  check('  tlačítka 100 % ani posuvník nejsou', !!document.getElementById('wbEvPrace100') + ' ' + !!document.getElementById('wbEvHned100') + ' ' + !!box.querySelector('[role=slider]'), 'false false false');
  check('  Automatika svítí', document.getElementById('wbEvAuto').classList.contains('on'), true);
  check('  plán zmíní zimu a cestu', /Zima · nabíjí v NT/.test(document.getElementById('wbEvPlan').textContent) && /Cesta do práce/.test(document.getElementById('wbEvPlan').textContent), true);
  check('  začátek nabíjení a rezerva', /nabíjení nejpozději od .*rezerva do 100 %/.test(document.getElementById('wbEvPlan').textContent), true);
  {
    const T = Date.now(), H = 3600000;
    wbModeHistoryData = [{ t: T - 20 * H, mode: 'fast' }, { t: T - 6 * H, mode: 'green' }, { t: T - 3 * H, mode: 'eco' }];
    wallboxHistory = [];
    for (let m = 0; m < 720; m += 2) {
      const t = T - 12 * H + m * 60000, h = m / 60;
      wallboxHistory.push({ t, w: h < 2 ? 11000 : h >= 7 && h < 8 ? 4200 : h >= 10 && h < 11 ? 4100 : 0 });
    }
    wbEvPruh({ hdoNt: [[0, 8], [9, 12], [13, 15], [16, 19], [20, 24]], cesta: T + 20 * H, vyhled: [{ od: T, do: T + H, mode: 'fast' }, { od: T + 2 * H, do: T + 3 * H, mode: 'fast' }] });
    const nab = [...document.querySelectorAll('#wbEvPruh .nab')];
    check('  proužek: historie i výhled podle režimu', nab.map(x => x.dataset.mode + (x.classList.contains('vyhled') ? '*' : '')).join(), 'fast,green,eco,fast*,fast*');
    check('  12 h zpátky a 24 h dopředu', nab.map(x => Math.round(parseFloat(x.style.left) * 0.36 - 12)).join(), '-12,-5,-2,0,2');
    check('  FAST červeně, GREEN zeleně, ECO modře', nab.slice(0, 3).map(x => x.style.backgroundColor).join(' '), 'rgb(192, 57, 43) rgb(39, 174, 96) rgb(52, 152, 219)');
    check('  cesta a teď', !!document.querySelector('#wbEvPruh .cesta') + ' ' + document.querySelector('#wbEvPruh .ted').style.left.slice(0, 5), 'true 33.33');
    check('  značky po 6 h', [6, 7].includes(document.querySelectorAll('#wbEvOsa span').length), true);
    wbEvPruh({ hdoNt: [], cesta: null, vyhled: [] });
    check('  nabito: dopředu nic', document.querySelectorAll('#wbEvPruh .vyhled').length, 0);
  }
  check('  na Přehledu žádný štítek', document.getElementById('wbRucneStitek').hidden, true);
  stav({ ev: { soc: 61, limit: 80, limitZAuta: false, cesta: null, rucne: { mode: 'fast', zdroj: 'wallbox', od: Date.now() }, mode: 'fast', proc: 'rucne', plan: null, hdoNt: [] } });
  check('ručně z wallboxu: oranžově Ručně', document.getElementById('wbEvRucne').classList.contains('on') + ' ' + document.getElementById('wbEvPlan').classList.contains('rucne'), 'true true');
  check('  text říká, odkud a dokdy', /na wallboxu/.test(document.getElementById('wbEvPlan').textContent) && /do dobití na limit, odpojení/.test(document.getElementById('wbEvPlan').textContent), true);
  check('  na Přehledu štítek', document.getElementById('wbRucneStitek').hidden + ' ' + document.getElementById('wbRucneStitek').textContent, 'false Ručně FAST');
  check('  bez údaje z auta jen „limit 80 %"', document.getElementById('wbEvLimit').textContent, 'limit 80 %');
  stav({ ev: { soc: 80, limit: 80, limitZAuta: true, nabito: true, cesta: null, rucne: null, mode: 'fast', proc: 'zima-nt', plan: null, hdoNt: [] } });
  check('na limitu: Nabito', document.querySelector('#wbEvPlan b').textContent, 'Nabito');
  poslano = null;
  document.getElementById('wbEvAuto').click();
  await wait(120);
  check('Automatika vrátí automatiku', poslano && poslano.url + ' ' + JSON.stringify(poslano.body), '/api/wallbox/auto {"auto":true}');
  check('přepínač VW | BMW i5 je pryč', document.getElementById('wbAutoUSwitch'), null);

  OUT.push('\\n6) VW zásuvka a graf');
  check('box VW: jen Výkon a Stav', [...document.getElementById('vwZasW').closest('.wb-stats').querySelectorAll('.wb-stat-label')].map(x => x.textContent).join(','), 'Výkon,Stav');
  check('  v jednom boxu s i5, nadpisy BMW i5 a VW Multivan', (document.getElementById('vwZasW').closest('.card') === document.getElementById('wbPower').closest('.card')) + ' ' + [...document.querySelectorAll('.wb-auto-nadpis')].map(x => x.textContent.trim()).join(','), 'true BMW i5,VW Multivan');
  vwZasData = { online: true, powerW: 0, zapnuto: true, fetchedAt: new Date().toISOString() };
  renderVwZas();
  check('  zapnutá zásuvka = zelený semafor', document.getElementById('vwZasLight').className, 'traffic-light on');
  poslano = null;
  document.getElementById('vwZasSpinac').click();
  await wait(120);
  check('  klepnutí na semafor zásuvku vypne', poslano && poslano.url + ' ' + JSON.stringify(poslano.body), '/api/vw-zasuvka/set {"zapnuto":false}');
  check('  dost velký na prst', document.getElementById('vwZasSpinac').offsetWidth >= 44, true);
  {
    const obd = [], c = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, fillText() {}, fillRect(x, y, w, h) { obd.push([this.fillStyle, y, h].join(' ')); } };
    const T = Date.now(), puv = timelineData;
    timelineData = { vwZas: [{ from: T - 3600000, to: T }], vwZasOn: [{ from: T - 1800000, to: T }] };
    panelWbLanes(c, { now: T, start: T - 86400000, end: T, padL: 0, plotW: 300, top: 0, x: t => (t - T + 86400000) / 86400000 * 300 });
    timelineData = puv;
    check('pruh VW: nahoře stojí, dole zásuvka', obd.filter(x => x.startsWith(WB_MODE_COLORS.vw) || x.startsWith(WB_MODE_COLORS.vwOn)).join(' | '), '#f5933d 30 5 | #fbd0a4 35 9');
  }
  vwZasData = { online: true, powerW: 2300, fetchedAt: new Date().toISOString() };
  renderVwZas();
  check('  nabíjí 2,3 kW', document.getElementById('vwZasW').textContent + ' ' + document.getElementById('vwZasStav').textContent, '2,3 kW Nabíjí');
  vwZasData = { online: true, powerW: 0, fetchedAt: new Date().toISOString() };
  renderVwZas();
  check('  v klidu Nenabíjí', document.getElementById('vwZasStav').textContent, 'Nenabíjí');
  const radky = wbLaneRows({ now: Date.now() }).map(r => r.label).join(',');
  check('pruhy: BMW (stojí + kabel), Režim, VW (stojí + zásuvka)', radky, ',BMW,,,VW');
  check('  barvy: BMW modrá, VW oranžová', WB_MODE_COLORS.bmw + ' ' + WB_MODE_COLORS.vw, '#2f6fdb #f5933d');
  renderWbModeLegend();
  check('  legenda: jen režimy', [...document.querySelectorAll('#wbModeLegend span')].map(x => x.textContent).join(','), WB_MODE_LEGEND.map(x => x[1]).join(','));
  check('  bez BMW a VW', /BMW|VW/.test(document.getElementById('wbModeLegend').textContent), false);
  {
    const t = Date.now(), H = 3600000;
    wallboxHistory = [{ t: t - 5 * H, w: 11000 }, { t: t - 2 * H, w: 3500 }]; vwZasHistory = [{ t: t - 5 * H, w: 2300 }, { t: t - 2 * H, w: 0 }];
    nabData = { cenik: {}, nabijeni: [{ auto: 'vw', od: t - 3 * H, do: t - H, pvWh: 0, ntWh: 7000, vtWh: 0, hod: {} }] };
    const r = wbPodleAuta(), w = x => x.map(p => p.w).join();
    check('VW na wallboxu: výkon jde do čáry VW', w(r.bmw) + ' | ' + w(r.vw), '11000,0 | 2300,3500');
    const puv = timelineData;
    timelineData = { wbPluggedVw: [{ from: t - 3 * H, to: t }] };
    check('  modrý pruh ve VW, v BMW nic', wbLaneRows({ now: t }).map(x => x.segs.filter(y => !y.vyhled && y.color === WB_MODE_COLORS.bmwOn).length).join(), '0,0,0,0,1');
    timelineData = puv;
    const ev = wbEvData; wbEvData = { ...(ev || {}), kdo: 'vw' }; infigyData = { wbPower: 3.5 }; wallboxData = { status: 2, power: 3500 };
    renderWallbox();
    const e = id => document.getElementById(id).textContent;
    check('  horní box', [e('wbPower'), e('wbStatusVal'), e('vwZasW'), e('vwZasStav')].join(' | '), '– | Na wallboxu VW | 3,5 kW | Nabíjí z wallboxu');
    wbEvData = ev; renderWallbox(); nabData = null;
  }
  const T0 = Date.now() - 3 * 3600000;
  wallboxHistory = [0, 1, 2, 3].map(i => ({ t: T0 + i * 1800000, w: 7000 }));
  vwZasHistory = [0, 1, 2, 3].map(i => ({ t: T0 + i * 1800000, w: 2300 }));
  let chyba = null;
  try { renderWallboxChart(); } catch (e) { chyba = e.message; }
  check('graf se dvěma čarami se vykreslí bez chyby', chyba, null);
  wbChart.draw();
  check('  pod grafem už kWh nejsou', document.getElementById('wbEnergyTotal').textContent, '');
  {
    const okna = [];
    const puv = WB_PANELS[0].draw;
    WB_PANELS[0].draw = (c, g) => { okna.push(g); puv(c, g); };
    wbChart.draw();
    WB_PANELS[0].draw = puv;
    const g = okna[0], h = ms => Math.round((ms - Date.now()) / 3600000);
    check('  teď vpravo, 6 h zpět', h(g.start) + ' ' + h(g.end), '-6 0');
    wbChart.stav.end = Date.now() + 24 * 3600000;
    wbEvData = { ...wbEvData, rezimy: [{ od: Date.now(), do: Date.now() + 3600000, mode: 'fast' }, { od: Date.now() + 3600000, do: Date.now() + 7200000, mode: 'stop' }] };
    okna.length = 0;
    WB_PANELS[0].draw = (c, x) => { okna.push(x); puv(c, x); };
    wbChart.draw();
    WB_PANELS[0].draw = puv;
    check('  posunem do budoucna až 24 h dopředu', h(okna[0].start) + ' ' + h(okna[0].end), '18 24');
    wbChart.stav.end = Date.now() + 6 * 3600000; okna.length = 0;
    WB_PANELS[0].draw = (c, x) => { okna.push(x); puv(c, x); };
    wbChart.draw();
    WB_PANELS[0].draw = puv;
    check('  tam jen odhad režimu', wbLaneRows(okna[0]).map(r => r.segs.filter(x => x.vyhled).length).join(), '0,0,2,0,0');
    wbChart.stav.end = null;
    wbChart.draw();
    const a = wbChartCanvas.getBoundingClientRect(), b = document.getElementById('wbEvPruh').getBoundingClientRect();
    check('  stejně široký jako proužek nad ním', a.width > 100 ? (Math.abs(a.left - b.left) < 1.5) + ' ' + (Math.abs(a.right - b.right) < 1.5) : 'skryté', 'true true');
  }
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
const out = path.join(SP, 'wallbox.html');
fs.writeFileSync(out, v);
console.log(out);
