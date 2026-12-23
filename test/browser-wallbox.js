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
  stav({ ev: { soc: 46, socOdhad: false, cil: 80, pryc: false, cesta, cilCesta: 80, prace100: false, rucne: null,
    mode: 'fast', proc: 'zima-nt', auto: 'BMW i5', plan: { kwh: 38.7, od: Date.now() + 3600000, do: Date.now() + 5 * 3600000, stihne: true },
    nt: true, hdoNt: [[0, 8], [9, 12], [13, 15], [16, 19], [20, 24]], kapacita: 81 } });
  check('s i5 blok vidět', box.hidden, false);
  check('  starý přepínač i Pracovní den schované', document.getElementById('wbAutoSwitch').closest('.wb-mode-toggle').hidden + ' ' + document.getElementById('wbMorningBox').hidden, 'true true');
  check('  baterie a cíl', document.getElementById('wbEvSoc').textContent + ' | ' + document.getElementById('wbEvCil').textContent, 'BMW i5 · 46 % | cíl 80 %');
  check('  Automatika svítí', document.getElementById('wbEvAuto').classList.contains('on'), true);
  check('  plán zmíní zimu a cestu', /Zima · nabíjí v NT/.test(document.getElementById('wbEvPlan').textContent) && /Cesta do práce/.test(document.getElementById('wbEvPlan').textContent), true);
  check('  proužek: nabíjení a cesta', !!document.querySelector('#wbEvPruh .nab') + ' ' + !!document.querySelector('#wbEvPruh .cesta'), 'true true');
  {
    const r = document.getElementById('wbEvPruh').getBoundingClientRect(), c = document.getElementById('wbChart').getBoundingClientRect();
    const osaX = [Math.abs(r.left - (c.left + PAN_PAD_L)) < 1.5, Math.abs(r.right - (c.right - PAN_PAD_R)) < 1.5];
    check('  proužek má stejnou osu X jako graf Výkon a režimy', r.width > 100 ? osaX.join(' ') : 'skryté ' + [r.left, r.right, c.left, c.right].join(' '), 'true true');
    check('  značky po 6 h jako v grafu', [4, 5].includes(document.querySelectorAll('#wbEvOsa span').length), true);
  }
  check('  na Přehledu žádný štítek', document.getElementById('wbRucneStitek').hidden, true);
  poslano = null;
  document.getElementById('wbEvPrace100').click();
  await wait(120);
  check('Do práce 100 % pošle povel', poslano && poslano.url + ' ' + JSON.stringify(poslano.body), '/api/wallbox/cil {"cil":"prace100"}');
  stav({ ev: { soc: 61, cil: 80, cilCesta: 80, cesta: null, rucne: { mode: 'fast', zdroj: 'wallbox', od: Date.now() }, mode: 'fast', proc: 'rucne', plan: null, hdoNt: [] } });
  check('ručně z wallboxu: oranžově Ručně', document.getElementById('wbEvRucne').classList.contains('on') + ' ' + document.getElementById('wbEvPlan').classList.contains('rucne'), 'true true');
  check('  text říká, odkud a dokdy', /na wallboxu/.test(document.getElementById('wbEvPlan').textContent) && /neodpojíš/.test(document.getElementById('wbEvPlan').textContent), true);
  check('  na Přehledu štítek', document.getElementById('wbRucneStitek').hidden + ' ' + document.getElementById('wbRucneStitek').textContent, 'false Ručně FAST');
  check('  bez cesty nejde Do práce 100 %', document.getElementById('wbEvPrace100').disabled, true);
  {
    // Posun cíle prstem na ose
    const EV = { soc: 61, cil: 80, cilCesta: 80, cesta: null, rucne: null, mode: 'fast', proc: 'zima-nt', plan: null, hdoNt: [] };
    stav({ ev: EV });
    const osa = document.getElementById('wbEvBar'), u = document.getElementById('wbEvBarCil'), cil = () => document.getElementById('wbEvCil').textContent;
    osa.getBoundingClientRect = () => ({ left: 0, width: 200 });
    u.setPointerCapture = () => {};
    const ptr = (t, x) => u.dispatchEvent(new PointerEvent(t, { pointerId: 7, clientX: x, bubbles: true, cancelable: true }));
    check('úchyt cíle je na 80 %', u.style.left + ' ' + u.getAttribute('aria-valuenow'), '80% 80');
    check('  dost velký na prst', u.offsetWidth >= 44 && u.offsetHeight >= 44, true);
    poslano = null;
    ptr('pointerdown', 160); ptr('pointermove', 143);
    check('tažení ukazuje cíl po 5 %', cil() + ' ' + u.style.left, 'cíl 70 % 70%');
    stav({ ev: { ...EV, soc: 62 } });
    check('  příchozí stav prst nepřebije', cil(), 'cíl 70 %');
    check('  dokud se nepustí, nic neposílá', poslano, null);
    ptr('pointermove', 10);
    check('  pod 30 % nejde', cil(), 'cíl 30 %');
    ptr('pointermove', 181); ptr('pointerup', 181);
    await wait(120);
    check('po puštění pošle cíl', poslano && poslano.url + ' ' + JSON.stringify(poslano.body), '/api/wallbox/cil {"cil":90}');
    stav({ ev: EV });
    poslano = null;
    ptr('pointerdown', 160); ptr('pointermove', 100); ptr('pointercancel', 100);
    await wait(50);
    check('přerušené tažení nic nezmění', cil() + ' ' + poslano, 'cíl 80 % null');
    ptr('pointerdown', 160); ptr('pointerup', 160);
    await wait(50);
    check('pouhé klepnutí nic neposílá', poslano, null);
  }
  poslano = null;
  document.getElementById('wbEvAuto').click();
  await wait(120);
  check('Automatika vrátí automatiku', poslano && poslano.url + ' ' + JSON.stringify(poslano.body), '/api/wallbox/auto {"auto":true}');
  check('přepínač VW | BMW i5 je pryč', document.getElementById('wbAutoUSwitch'), null);

  OUT.push('\\n6) VW zásuvka a graf');
  check('box VW: jen Výkon a Stav', [...document.querySelectorAll('#vwZasKarta .wb-stat-label')].map(x => x.textContent).join(','), 'Výkon,Stav');
  vwZasData = { online: true, powerW: 2300, fetchedAt: new Date().toISOString() };
  renderVwZas();
  check('  nabíjí 2,3 kW', document.getElementById('vwZasW').textContent + ' ' + document.getElementById('vwZasStav').textContent, '2,3 kW Nabíjí');
  vwZasData = { online: true, powerW: 0, fetchedAt: new Date().toISOString() };
  renderVwZas();
  check('  v klidu Nenabíjí', document.getElementById('vwZasStav').textContent, 'Nenabíjí');
  const radky = wbLaneRows({ now: Date.now() }).map(r => r.label).join(',');
  check('pruhy: BMW a VW nad sebou, pak Režim', radky, 'BMW,VW,Režim');
  check('  barvy: BMW modrá, VW oranžová', WB_MODE_COLORS.bmw + ' ' + WB_MODE_COLORS.vw, '#2f6fdb #f5933d');
  renderWbModeLegend();
  check('  legenda: jen režimy', [...document.querySelectorAll('#wbModeLegend span')].map(x => x.textContent).join(','), WB_MODE_LEGEND.map(x => x[1]).join(','));
  check('  bez BMW a VW', /BMW|VW/.test(document.getElementById('wbModeLegend').textContent), false);
  const T0 = Date.now() - 3 * 3600000;
  wallboxHistory = [0, 1, 2, 3].map(i => ({ t: T0 + i * 1800000, w: 7000 }));
  vwZasHistory = [0, 1, 2, 3].map(i => ({ t: T0 + i * 1800000, w: 2300 }));
  let chyba = null;
  try { renderWallboxChart(); } catch (e) { chyba = e.message; }
  check('graf se dvěma čarami se vykreslí bez chyby', chyba, null);
  check('  pod grafem kWh BMW i VW', /BMW .*kWh, VW .*kWh/.test(document.getElementById('wbEnergyTotal').textContent), true);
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
