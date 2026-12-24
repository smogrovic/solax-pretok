// Ostrý průchod applySnapshot(): tahle sada měla chytit chybu, kdy jedna výjimka
// uprostřed utnula zbytek snapshotu a grafy zůstaly prázdné. Staví plný falešný
// snapshot, pustí SKUTEČNOU applySnapshot a kontroluje, že všechno dojelo.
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
// Cokoli spolkne bezpecne() se tady sesbírá — pro tuhle sadu je to chyba
const RENDER_CHYBY = [];
const puvodniError = console.error;
console.error = (...a) => { RENDER_CHYBY.push(a.map(String).join(' ')); puvodniError(...a); };
window.addEventListener('error', e => RENDER_CHYBY.push('error: ' + e.message));
window.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
try { localStorage.clear(); } catch {}

const T = Date.now(), MIN = 60000;
// Západ se schválně neodvozuje od „teď + 3 h": když sada běžela po deváté večer,
// přetekl čas přes půlnoc, appka k němu připsala datum („22. 9. 01:16") a
// kontrola nápovědy spadla. S pevnou hodinou dnešního dne to vyjde vždycky
// stejně, ať se sada pustí kdykoli.
const ZAPAD = (() => { const d = new Date(); d.setHours(19, 30, 0, 0); return d.getTime(); })();
function rada(od, krok, fn) {
  const out = [];
  for (let t = T - od; t <= T; t += krok) out.push(fn(t));
  return out;
}
const SNAP = {
  solax: { fveKw: 3.2, feedinKw: 1.1, batterySoc: 78, batPowerKw: 0.4, yieldToday: 12.3, fetchedAt: new Date().toISOString() },
  devices: {}, poolPowerW: 420, poolPowerAt: T, poolForce: { until: 0 },
  history: rada(26 * 3600000, 2 * MIN, t => ({ t, kw: 1.2, soc: 70, pv: 3 })),
  wallboxHistory: rada(26 * 3600000, 2 * MIN, t => ({ t, w: 3400 })),
  boilerHistory: rada(26 * 3600000, 5 * MIN, t => ({ t, b1: 48, b2: 52 })),
  airconHistory: rada(6 * 3600000, 10 * MIN, t => ({ t, temps: {}, sens: { obyvak: 23 } })),
  wbModeHistory: [{ t: T - 8 * 3600000, mode: 'green' }, { t: T - 3 * 3600000, mode: 'fast' }],
  log: [{ t: T - MIN, msg: 'zkušební řádek' }],
  timeline: { shelly: [], pool: [{ from: T - 2 * 3600000, to: T - 3600000 }], solinator: [],
              wallbox: [], wbPlugged: [{ from: T - 5 * 3600000, to: T }], sauna: [] },
  autoMode: 'on', manualHold: {},
  weather: { tempC: 18, sunsetMs: ZAPAD, fetchedAt: new Date().toISOString() },
  runtime: { date: new Date().toISOString().slice(0, 10), ms: { shelly: 1000, pool: 2000, solinator: 3000 },
             wh: { feed: 100, import: 50, wb: 4000, b1: 10, b2: 20 }, yesterday: null },
  aircon: { devices: [], error: null }, sensors: { obyvak: { tempC: 23.4, humidity: 45, battery: 90, reportedAt: T } },
  wallbox: { power: 3400, energy: 12, mode: 'green', status: 2, error: null },
  wbAuto: true, wbDayType: 'weekday', wbDayTypeManual: false, wbDayTypeUntil: 0,
  wbPlan: { green: 4, fast: 7 }, wbFaze: 'hyst', wbHystMode: 'fast', wbHystUpKw: 3.5,
  wbHystDownKw: 2.5, wbPrebytekW: 3800, wbCarReady: true, wbWinter: false,
  wbManualUntil: 0, wbTarget: 'fast',
  sauna: { powerW: 20, fetchedAt: new Date().toISOString(), topi: false, since: 0, blockUntil: 0, limitW: 500, holdMin: 30 },
  saunaDays: [{ d: '2026-08-30', wh: 8000, ms: 7200000 }],
  months: [{ m: '2026-07', sauna: 40000, pool: 12000, wb: 300000 }],
  pvDays: [{ d: '2026-08-30', fcAm: 20, fcPm: 22, actual: 21 }],
  wbDays: [{ d: '2026-08-30', grid: 100, pv: 900 }],
  wbNabijeni: { cenik: { vt: 4.32625, nt: 3.42394, nazev: 'ČEZ D56d', hdoNt: [[0, 8], [9, 12], [13, 15], [16, 19], [20, 24]] },
    nabijeni: [{ od: T - 5 * 3600000, do: T - 3600000, kwh: 20, pvWh: 6000, ntWh: 12000, vtWh: 2000, maxW: 7400, cenaKc: 49.74, hod: {} }] },
  usageDays: [{ d: new Date().toISOString().slice(0, 10), grid: 4000, pv: 9000 }],
  // Pole ze STARÉHO serveru: panel odběru okruhů je zrušený, appka takový klíč
  // ve snapshotu musí beze slova přejít (viz RENDER_CHYBY níž)
  usageHistory: rada(26 * 3600000, 2 * MIN, t => ({ t, pool: 420, b1: 2000, b2: null })),
  solinator: { date: '', bonusMs: 0, boostMs: 0, carryMs: 0, disabledUntil: 0 },
  solinatorPlan: null, assistantLog: [{ t: T - MIN, text: 'zapnul jsem bazén' }],
  blindTimers: [], relayTimers: [], airconTimers: [],
  // Předvyplněný rozvrh přijde ze serveru takhle — appka ho musí ukázat i bez
  // jediného kliknutí, tahle cesta se jinak nikde neověřuje
  blindRules: [{ id: 1, zapnuto: true, nazev: 'Ráno pokoje', odloz: null,
                 dny: [true, true, true, true, true, false, false],
                 kdy: { typ: 'cas', cas: '06:40' },
                 kroky: [{ cil: 'Miky', akce: 'tilt', hodnota: 50 }] },
               { id: 2, zapnuto: true, nazev: 'Po západu', odloz: null,
                 dny: [true, true, true, true, true, true, true],
                 kdy: { typ: 'zapad', posunMin: 0 },
                 kroky: [{ cil: 'Kuchyň', akce: 'down', hodnota: 100 }] }],
  blindRulesAt: 0,
  prazdniny: { datum: null, zitra: false, dnes: false },
  zapadDelayMin: 20,
  tempAuto: { obyvak: false, loznice: false, elenka: false, miky: false },
  tempAutoOn: 22, tempAutoOnRooms: { obyvak: 22 }, tempAutoWinter: 21, tempAutoWinterRooms: { obyvak: 21 },
  store: { enabled: true, loadedAt: T - 3600000, savedAt: T - MIN, error: null }
};

setTimeout(() => {
 try {
  applySnapshot(SNAP);
  check('applySnapshot proběhla bez chyby v renderu', RENDER_CHYBY.join(' | ') || 'nic', 'nic');

  // Rozvrh žaluzií chodí ze serveru předvyplněný. Kdyby se z něj do seznamu
  // nedostal, appka by vypadala prázdně, i když dům podle něj jede.
  check('rozvrh žaluzií se ze snapshotu ukázal',
    document.querySelectorAll('#rozvrhList .timer-row').length, 2);
  check('  i s kroky', /Miky — naklopit na 50 %/.test(document.getElementById('rozvrhList').textContent), true);
  check('zpoždění po západu se převzalo', document.getElementById('zapadDelay').value, '20');
  check('  a je vidět, kdy to dnes vyjde',
    /rozvrh tedy jede v \\d\\d?:\\d\\d/.test(document.getElementById('zapadHint').textContent), true);

  // Přesně ty série, které dřív spadly pod useknutou applySnapshot
  check('historie přetoku se načetla', history.length > 100, true);
  check('historie wallboxu se načetla', wallboxHistory.length > 100, true);
  check('historie bojlerů se načetla', boilerHistory.length > 100, true);
  check('historie režimů wallboxu se načetla', wbModeHistoryData.length, 2);
  check('časová osa se načetla', (timelineData.wbPlugged || []).length, 1);
  check('měsíce se načetly', monthsData.length, 1);
  check('dny sauny se načetly', saunaDaysData.length, 1);
  check('odhad výroby se načetl', pvDaysData.length, 1);
  check('odkud auto bralo se načetlo', wbDaysData.length, 1);
  check('karta nabíjení: ceník VT/NT/FVE', document.getElementById('nabCenik').textContent, '4,33 Kčvysoký tarif (VT)3,42 Kčnízký tarif (NT)0,00 Kčze slunce (FVE)');
  check('  nabíjení s kWh a cenou', /20,0 kWh · 50 Kč/.test(document.getElementById('nabList').textContent), true);
  {
    // Součty po dnech: dvě nabíjení v jednom dni = jeden řádek, přes půlnoc se dělí podle hodin
    const T = Date.UTC(2026, 11, 20, 10);          // 11:00 v Praze
    const H = 3600000;
    const dny = nabPoDnech([
      { od: T, do: T + H, pvWh: 1000, ntWh: 0, vtWh: 0, cenaKc: 0, hod: { 11: [1000, 0, 0] } },
      { od: T + 11 * H, do: T + 15 * H, pvWh: 0, ntWh: 8000, vtWh: 0, cenaKc: 24, hod: { 22: [0, 2000, 0], 23: [0, 2000, 0], 0: [0, 2000, 0], 1: [0, 2000, 0] } }
    ], { nt: 3, vt: 4 });
    check('  součty po dnech, přes půlnoc rozdělené', dny.map(x => [x.d, x.pv, x.nt, x.kc].join(' ')).join(' | '), '2026-12-21 0 4000 12 | 2026-12-20 1000 4000 12');
    const auta = nabPoDnech([{ od: T, do: T + H, pvWh: 1000, ntWh: 9000, vtWh: 0, cenaKc: 27, auto: 'i5', hod: {} }], { nt: 3, vt: 4 },
      [{ d: '2026-12-20', grid: 12000, gridNt: 11000, pv: 1000 }, { d: '2026-12-19', grid: 2000, gridNt: 2000, pv: 0 }]);
    check('  BMW z wallboxu, VW zbytek dne, cena za obě', auta.map(x => [x.d, x.bmw, x.vw, x.kc].join(' ')).join(' | '), '2026-12-20 10000 3000 37 | 2026-12-19 0 2000 6');
    // Skutečný tvar: po sloučení se zálohou v telefonu (starší verze bez gridNt) nesmí den VW zmizet
    const slouc = mergeWbDays([{ d: '2026-12-20', grid: 17382, gridNt: 10248, pv: 118 }], [{ d: '2026-12-20', grid: 17000, pv: 118 }]);
    check('  den jen s VW ze zásuvky zůstane', nabPoDnech([], { nt: 3, vt: 4 }, slouc).map(x => [x.d, x.bmw, x.vw].join(' ')).join(), '2026-12-20 0 17500');
    check('stav nabíjení i5 česky', ['CHARGINGENDED', 'CHARGING_ACTIVE', 'NOCHARGING', 'NECO_JINEHO', null].map(i5Nabijeni).join(', '), 'hotovo, nabíjí, nenabíjí, neco jineho, –');
    check('  poznámka pod kartou není', document.getElementById('nabPozn'), null);
    // Stojí auto doma?
    const doma = m => { const e = document.querySelector('.auto-doma[data-doma="' + m + '"]'); return e.querySelector('.traffic-light').className + '|' + e.textContent.trim().replace(/ od .*/, ''); };
    parkData = { vw: true, bmw: false, odVW: Date.now() - 60000, odBMW: null, kdy: Date.now(), kamera: true };
    renderPark();
    check('  VW doma zeleně, i5 pryč červeně', doma('vw') + ' ' + doma('bmw'), 'traffic-light on|Zaparkované doma traffic-light off|Není doma');
    const okraj = () => [...document.querySelectorAll('[data-doma-okraj]')].map(x => x.dataset.domaOkraj + ' ' + x.className.replace(/auto-cast( vw)?/, '').trim()).join(', ');
    renderDoma();
    check('okraj v boxu: VW doma zeleně, BMW pryč červeně', okraj(), 'bmw pryc, vw doma');
    parkData.kdy -= 30 * 60000; renderDoma();
    check('  neví se → bez barvy', okraj(), 'bmw , vw ');
    check('  stará data z kamery = nevím', doma('vw'), 'traffic-light|Parkování: nevím');
  }
  check('odkud šla spotřeba se načetla', usageDaysData.length, 1);
  check('doba běhu se načetla', runtimeData && runtimeData.date === SNAP.runtime.date, true);

  // A že se to i vykreslilo
  check('graf FVE má výšku', fveChartCanvas.style.height !== '', true);
  check('graf wallboxu má výšku', wbChartCanvas.style.height !== '', true);
  check('součty pod grafem FVE jsou vyplněné', /kWh/.test(document.getElementById('feedinTotal').textContent), true);
  check('karta spotřeby (7 dní) má celý dům + dům, bazén, auto',
    document.querySelectorAll('#usageSrcList .wbsrc-row').length, 4);

  // bezpecne() smí spolknout jen jeden render, zbytek musí doběhnout
  RENDER_CHYBY.length = 0;
  const puvodni = renderWallbox;
  window.renderWallbox = () => { throw new Error('naschvál'); };
  bezpecne(window.renderWallbox);
  check('bezpecne() výjimku odchytí', RENDER_CHYBY.length, 1);
 } catch (e) {
  R.push('CHYBA  sada spadla: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]);
 }
  const chyb = R.filter(r => r.startsWith('CHYBA')).length;
  const pre = document.createElement('pre');
  pre.id = 'VYSLEDEK';
  pre.textContent = R.join('\\n') + '\\n\\n' + (chyb
    ? 'SELHALO — ' + chyb + ' chyb'
    : 'VŠE PROŠLO — ' + R.length + ' ok, 0 chyb (snapshot)');
  document.body.appendChild(pre);
}, 700);
`;
v = v.replace('</body>', '<script>' + DRIVER + '<\/script></body>');
const out = path.join(SP, 'snapshot.html');
fs.writeFileSync(out, v);
console.log(out);
