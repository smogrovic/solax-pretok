// Rychlé otevření appky: stav z minula se ukáže hned (ztlumeně, bez ovládání a bez posílání
// starých dat na server), živý stav ho přepíše; bez uloženého stavu se staré ovládání
// wallboxu neukáže.
const fs = require('fs');
const path = require('path');
const SP = process.env.TEST_OUT || '/tmp';
let v = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const PRED = `
window.__es = [];
window.EventSource = class { constructor(u) { this.u = u; this.l = {}; this.readyState = 1; window.__es.push(this); }
  addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); } close() {} posli(t, d) { for (const f of this.l[t] || []) f({ data: JSON.stringify(d) }); } };
window.__volano = [];
window.fetch = async (u, i) => { window.__volano.push(String(u)); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }; };
window.__ulozeno = {};
Object.defineProperty(window, 'caches', { configurable: true, value: { open: async n => ({
  match: async k => (window.__ulozeno[n + k] ? window.__ulozeno[n + k].clone() : undefined),
  put: async (k, r) => { window.__ulozeno[n + k] = r; }, delete: async k => { delete window.__ulozeno[n + k]; } }), delete: async n => { for (const k of Object.keys(window.__ulozeno)) if (k.startsWith(n)) delete window.__ulozeno[k]; } } });
`;
const DRIVER = `
const R = [];
const check = (n, got, want) => { const ok = String(got) === String(want);
  R.push((ok ? '  OK   ' : 'CHYBA  ') + n.padEnd(60) + ' → ' + got + (ok ? '' : '   (čekáno ' + want + ')')); };
const pauza = ms => new Promise(ok => setTimeout(ok, ms));
setTimeout(async () => {
 try {
  const prep = document.querySelector('.wb-mode-toggle'), den = document.getElementById('wbMorningBox');
  check('před daty není vidět staré ovládání wallboxu', prep.hidden + ' ' + den.hidden, 'true true');
  const T = Date.now();
  const stary = { vwZasuvka: { online: true, powerW: 1500, zapnuto: true, fetchedAt: new Date(T).toISOString() }, wbDays: [], pvDays: [{ d: '2026-12-20', fcAm: 1, fcPm: 2, actual: 3 }],
    ev: { soc: 46, cil: 80, mode: 'fast', proc: 'zima-nt', hdoNt: [[0, 8]] }, oznameni: { id: 'x', text: 'Staré upozornění', t: T }, lockEnabled: false };
  localStorage.setItem('pvDays', JSON.stringify([{ d: '2026-12-21', fcAm: 5, fcPm: 6, actual: 7 }]));
  await (await caches.open('smg-stav')).put('/__stav', new Response(JSON.stringify(stary), { headers: { 'X-Kdy': String(T - 3600000) } }));
  window.__volano.length = 0;
  await stavZMinula();
  check('stav z minula se ukáže hned', document.getElementById('vwZasW').textContent, '1,5 kW');
  check('  wallbox rovnou nový', document.getElementById('wbEvBox').hidden + ' ' + prep.hidden, 'false true');
  check('  ztlumeně', document.body.classList.contains('stav-z-minula'), true);
  check('  tlačítka nejdou zmáčknout', getComputedStyle(document.querySelector('.slide .wb-mode-btn')).pointerEvents, 'none');
  check('  stará data nejdou na server', window.__volano.filter(u => /restore/.test(u)).join(), '');
  check('  staré upozornění se neukáže', oznameniData, null);
  window.__es[window.__es.length - 1].posli('snapshot', { ...stary, vwZasuvka: { ...stary.vwZasuvka, powerW: 0 }, oznameni: null });
  check('živý stav ho přepíše', document.getElementById('vwZasW').textContent + ' ' + document.body.classList.contains('stav-z-minula'), '0 W false');
  check('  a obnova na server zase jde', window.__volano.some(u => /pvdays.restore/.test(u)), true);
  const pred = window.__ulozeno['smg-stav/__stav'];
  for (let i = 0; i < 60 && window.__ulozeno['smg-stav/__stav'] === pred; i++) await pauza(100);
  const u = window.__ulozeno['smg-stav/__stav'];
  check('  uloží se na příště', JSON.parse(await u.clone().text()).vwZasuvka.powerW, 0);
  vwZasData = null; stavZivy = false;
  window.__ulozeno['smg-stav/__stav'] = new Response(JSON.stringify(stary), { headers: { 'X-Kdy': String(T - 30 * 3600000) } });
  await stavZMinula();
  check('starší než den se nepoužije', vwZasData, null);
  // Klepnutí na notifikaci
  const strana = () => { const s = [...sliderWrap.querySelectorAll('.slide:not([hidden])')]; return s[Math.round(sliderWrap.scrollLeft / sirkaStranky())].dataset.title; };
  rezimProfil = 'lukas';
  sliderWrap.scrollTo = o => { sliderWrap.scrollLeft = o.left; };   // bez animace
  kamOtevri('Sauna'); await pauza(900);
  check('notifikace otevře stránku', strana(), 'Sauna');
  telefonVychozi();
  check('  Lukášův návrat na wallbox ji nepřebije', strana(), 'Sauna');
  kamOtevrenoAt = 0;
  kamOtevri('nesmysl'); await pauza(100);
  check('  neznámý cíl nic neudělá', strana(), 'Sauna');
  await (await caches.open('smg-kam')).put('/__kam', new Response(JSON.stringify({ kam: 'shellyLight', t: Date.now() })));
  await kamZUlozeneho(); await pauza(1200);
  check('  uspaná appka si cíl vezme po probuzení', strana(), 'Ovládání');
  R.push('\\nVýchozí stránka telefonu');
  kamOtevrenoAt = 0; const za5 = () => ipadKontrola(Date.now() + KAL_VYCHOZI_MS + 1000);
  const jdi = t => { sliderWrap.scrollLeft = stranaNaStred([...sliderWrap.querySelectorAll('.slide:not([hidden])')].findIndex(x => x.dataset.title === t)); };
  jdi('Sauna'); ipadDotekAt = Date.now(); ipadKontrola();
  check('hned po doteku se nic nepřepíná', strana(), 'Sauna');
  za5(); check('Lukáš: po 5 min zpátky na Auta/Wallbox', strana(), 'Auta/Wallbox');
  pouzijRezim('zuzka'); jdi('Sauna'); za5(); check('Zuzka: Recepty/Nákup', strana(), 'Recepty/Nákup');
  kalOtevri(true); za5(); check('  i z kalendáře', kalPanelEl.hidden + ' ' + strana(), 'true Recepty/Nákup');
  jdi('Sauna'); document.getElementById('potvrzOkno').hidden = false; za5();
  check('  rozdělaná věc se neopouští', strana(), 'Sauna'); document.getElementById('potvrzOkno').hidden = true;
  pouzijRezim('miky'); jdi('Bazén'); za5(); check('dítě: zůstane, kde je', strana(), 'Bazén');
  pouzijRezim('lukas');
  await appkaZapomen();
  check('odhlášení ho smaže', Object.keys(window.__ulozeno).length, 0);
 } catch (e) { R.push('CHYBA  výjimka: ' + e.message + ' @ ' + (e.stack || '').split('\\n')[1]); }
  const chyb = R.filter(r => r.startsWith('CHYBA')).length;
  const pre = document.createElement('pre'); pre.id = 'VYSLEDEK';
  pre.textContent = R.join('\\n') + '\\n\\n' + (chyb ? 'SELHALO — ' + chyb + ' chyb' : 'VŠE PROŠLO — ' + R.length + ' ok, 0 chyb (otevření)');
  document.body.appendChild(pre);
}, 700);
`;
v = v.replace('<head>', '<head><script>' + PRED + '<\/script>').replace('</body>', '<script>' + DRIVER + '<\/script></body>');
const out = path.join(SP, 'otevreni.html');
fs.writeFileSync(out, v);
console.log(out);
