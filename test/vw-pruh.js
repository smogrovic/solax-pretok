// Pruh „VW" v grafu Výkon a režimy: kdy auto stojí doma podle kamery, i zpětně z hodin.
const { fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('vw-pruh');
let vykon = 0;
let ted = Date.UTC(2026, 11, 24, 13), start = 0;
let zasuvka = null, vwAuto = null, soc = null;
const build = state => new Function('state', 'Date', 'wallboxWatts', 'vwZasuvkaW', 'evSocOdhad', 'evLimit', 'dejAuto', 'let autoStav = dejAuto; const TIMELINE_GAP_MS = 360000, HISTORY_MAX_AGE_MS = 4 * 86400000, SERVER_START_TS = ' + start + ', PRUH_PO_STARTU_MS = 600000, PRUH_MEZERA_STARTU_MS = 1500000, WB_VW_MAX_W = 3900, WB_MALO_MS = 300000;\n' + ['function mergeSegments(', 'function wbDukaz(', 'function wbKdo(', 'function wbPrepis(', 'function vwStojiDoma(', 'function vwZasOnZapis(', 'function bmwDomaZapis(', 'function pruhZapis(', 'function pruhDoplnZHodin(', 'function vwPruhDopln('].map(fn).join('\n')
  + '\n; return { vwStojiDoma, vwPruhDopln, vwZasOnZapis, bmwDomaZapis, wbKdo };')(state, class extends Date { static now() { return ted; } }, () => vykon, () => zasuvka, () => (soc === null ? null : { pct: soc }), () => ({ pct: 80 }), vwAuto);

nadpis('Teď');
const T = 1e12;
check('stojí', build({ parkovani: { vw: true, kdy: T - 300000 } }).vwStojiDoma(T), true);
check('nestojí / neví se', [false, null].map(vw => build({ parkovani: { vw, kdy: T } }).vwStojiDoma(T)).join(), 'false,false');
check('starý snímek se nepočítá', build({ parkovani: { vw: true, kdy: T - 3600000 } }).vwStojiDoma(T), false);
{
  const M = 60000, s = { timeline: {}, vwZasuvka: { zapnuto: true, fetchedAt: new Date(T).toISOString() } }, a = build(s);
  for (let i = 0; i <= 30; i += 5) a.vwZasOnZapis(T + i * M);
  check('zásuvka zapnutá = jeden souvislý úsek', JSON.stringify(s.timeline.vwZasOn), JSON.stringify([{ from: T, to: T + 30 * M }]));
  s.vwZasuvka.zapnuto = false; a.vwZasOnZapis(T + 35 * M);
  check('  vypnutá se nepíše', s.timeline.vwZasOn[0].to, T + 30 * M);
  s.vwZasuvka.zapnuto = true; a.vwZasOnZapis(T + 7 * 60 * M);
  check('  přes 6 h bez spojení taky ne', s.timeline.vwZasOn.length, 1);
}
{
  const s = { timeline: {}, parkovani: { bmw: true, kdy: T } }, a = build(s);
  a.bmwDomaZapis(T); a.bmwDomaZapis(T + 300000);
  s.parkovani.bmw = false; a.bmwDomaZapis(T + 600000);
  check('BMW stojí podle kamery', JSON.stringify(s.timeline.bmwDoma), JSON.stringify([{ from: T, to: T + 300000 }]));
  a.bmwDomaZapis(T + 600000, 11000);
  check('  nabíjí z wallboxu = stojí tam', s.timeline.bmwDoma[0].to, T + 600000);
}
{
  const M = 60000, s = { timeline: {}, wallbox: { status: 3 }, parkovani: { bmw: null, kdy: 0 } };
  build(s).bmwDomaZapis(T);
  check('kabel ve wallboxu = BMW stojí, i bez kamery', s.timeline.bmwDoma.length, 1);
  start = T + 15 * M; build(s).bmwDomaZapis(T + 18 * M);
  check('nasazení nové verze díru neudělá', JSON.stringify(s.timeline.bmwDoma), JSON.stringify([{ from: T, to: T + 18 * M }]));
  build(s).bmwDomaZapis(T + 60 * M);
  check('  za provozu mezera zůstane', s.timeline.bmwDoma.length, 2);
  start = 0;
}
check('bez kamery', build({}).vwStojiDoma(T), false);
nadpis('Kdo visí na wallboxu');
{
  const s = { timeline: {}, wallbox: { status: 2 }, parkovani: { vw: true, bmw: false, kdy: T } }, a = build(s);
  a.bmwDomaZapis(T, 3500);
  check('i5 pryč, VW doma → VW; pruh „stojí" u VW, u BMW ne', [a.wbKdo(T), s.timeline.vwZas.length, !!s.timeline.bmwDoma].join(), 'vw,1,false');
  vykon = 3500; a.wbKdo(T); s.parkovani.bmw = true;
  check('  i5 se vrátí, VW nabíjí dál', a.wbKdo(T), 'vw');
  vykon = 0; s.wallbox.status = 0;
  check('  odpojeno', a.wbKdo(T), 'null');
  s.wallbox.status = 1;
  check('  pak připojí i5 (obě doma)', a.wbKdo(T), 'i5');
  s.parkovani.bmw = false; vykon = 11000;
  check('kamera se splete, ale 11 kW umí jen i5', a.wbKdo(T), 'i5');
  vykon = 0; s.wallbox.status = 3;
  check('  a platí to do odpojení', a.wbKdo(T), 'i5');
  s.wbNaCem = null; s.parkovani.kdy = T - 3600000;
  check('kamera slepá → i5', a.wbKdo(T), 'i5');
}

nadpis('Kdo visí na wallboxu, když stojí doma obě');
{
  const M = 60000, PORT = 'vehicle.body.chargingPort.status', iso = t => new Date(t).toISOString();
  const nove = (o = {}) => { vykon = 0; zasuvka = null; vwAuto = null; soc = null;
    return { timeline: {}, wbNaCem: null, wbNabijeni: [], bmwHodnotyEv: {}, ...o,
      wallbox: { status: 2, fetchedAt: iso(T) }, parkovani: { vw: true, bmw: true, kdy: T } }; };
  const cas = (s, t) => { s.wallbox.fetchedAt = iso(t); s.parkovani.kdy = t; };
  const port = (s, v, t) => { s.bmwHodnotyEv[PORT] = { v, t }; };

  let s = nove(), a = build(s); vykon = 3500;
  check('bez důkazu i5', a.wbKdo(T), 'i5');
  s.wbNabijeni.push({ od: T - 90 * M, do: T - 60 * M, auto: 'i5' }, { od: T, do: T + 4 * M, auto: 'i5', socOd: 50, socDo: 52, mer: [], proc: 'zima-nt' });
  s.timeline.wbPlugged = [{ from: T - 100 * M, to: T - 50 * M }, { from: T, to: T + 4 * M }];
  port(s, 'DISCONNECTED', T + M); cas(s, T + M);
  check('i5 odpojeno, ale wallbox se od té doby nečetl', a.wbKdo(T + M), 'i5');
  cas(s, T + 4 * M);
  check('i5 hlásí odpojený kabel a wallbox dál zapojený → VW', a.wbKdo(T + 4 * M), 'vw');
  check('  nabíjení se přepíše zpětně, minulé ne', s.wbNabijeni.map(n => n.auto + ('socOd' in n)).join(), 'i5false,vwfalse');
  check('  pruh kabelu taky', JSON.stringify([s.timeline.wbPlugged, s.timeline.wbPluggedVw]), JSON.stringify([[{ from: T - 100 * M, to: T - 50 * M }], [{ from: T, to: T + 4 * M }]]));

  s = nove(); a = build(s); vykon = 3500; soc = 40; port(s, 'CONNECTED', T - M);
  a.wbKdo(T); cas(s, T + 10 * M);
  check('i5 hlásí kabel → i5 i při malém výkonu', a.wbKdo(T + 10 * M), 'i5');
  s = nove(); a = build(s); vykon = 3500; port(s, 'CONNECTED', T); s.parkovani.bmw = false;
  check('i5 připojená jinde (kamera ji nevidí) → VW', a.wbKdo(T), 'vw');

  s = nove(); vykon = 3500; soc = 40; port(s, 'CONNECTED', T - 600 * M); a = build(s); a.wbKdo(T); cas(s, T + 4 * M);
  check('starý údaj o kabelu nic neříká, 4 min malý výkon', a.wbKdo(T + 4 * M), 'i5');
  cas(s, T + 6 * M);
  check('  6 min → VW', a.wbKdo(T + 6 * M), 'vw');
  port(s, 'CONNECTED', T + M);
  check('  i5 se ozve později s kabelem → zpátky i5, totéž připojení', a.wbKdo(T + 7 * M) + ' ' + s.wbNaCem.od, 'i5 ' + T);
  s = nove(); a = build(s); vykon = 2000; soc = 78; a.wbKdo(T); cas(s, T + 9 * M);
  check('i5 skoro na limitu dobíjí pomalu → zůstane i5', a.wbKdo(T + 9 * M), 'i5');

  s = nove(); vykon = 3500; zasuvka = 0; vwAuto = { nabiji: true, zmerenoV: iso(T + 2 * M) }; a = build(s); a.wbKdo(T);
  check('VW nabíjí a zásuvka nic nedává → VW', a.wbKdo(T + 3 * M), 'vw');
  s = nove(); vykon = 3500; vwAuto = { nabiji: true, zmerenoV: iso(T + 2 * M) }; a = build(s); a.wbKdo(T);
  check('  zásuvka bez Wi-Fi → nic se netvrdí', a.wbKdo(T + 3 * M), 'i5');
  s = nove(); vykon = 3500; zasuvka = 2200; soc = 40; a = build(s); a.wbKdo(T); cas(s, T + 9 * M);
  check('VW nabíjí ze zásuvky → na wallboxu i5', a.wbKdo(T + 9 * M), 'i5');

  s = nove(); a = build(s); vykon = 11000; a.wbKdo(T); vykon = 3500; port(s, 'DISCONNECTED', T + 5 * M); cas(s, T + 8 * M);
  s.wbNabijeni.push({ od: T, do: T + 4 * M, auto: 'i5' });
  check('po 11 kW se auta přehodí mezi čteními → nové připojení', [a.wbKdo(T + 8 * M), s.wbNaCem.od - T, s.wbNabijeni[0].auto].join(' '), 'vw ' + 8 * M + ' i5');
  vykon = 0; zasuvka = null; vwAuto = null; soc = null;
}

nadpis('Zpětně z hodinových záznamů');
const H = 3600000;
const hodiny = [[0, 0.5], [1, 1], [2, 1], [3, 0.25], [4, 0], [6, 0.4], [8, 1]];
const s = { timeline: { vwZas: [{ from: 1.5 * H, to: 1.6 * H }] }, topeni: { zaznamy: hodiny.map(([h, v]) => ({ t: h * H, vwStoji: v })).concat({ t: 9 * H }) } };
const pruh = () => s.timeline.vwZas.map(x => x.from / H + '-' + x.to / H).join(' ');
build(s).vwPruhDopln();
check('příjezd a odjezd uvnitř hodiny, osamocený zlomek ne', pruh(), '0.5-3.25 8-9');
build(s).vwPruhDopln();
check('podruhé beze změny', pruh(), '0.5-3.25 8-9');
{
  const D = Date.UTC(2026, 11, 21, 22), s = { timeline: {}, topeni: { zaznamy: [0, 1, 2].map(h => ({ t: D + h * H, bmwStoji: 1 })) } };
  build(s).vwPruhDopln();
  check('BMW zpětně až od 22. 12. (předtím tam stálo 420d)', JSON.stringify(s.timeline.bmwDoma.slice(0, 1)), JSON.stringify([{ from: D + H, to: D + 3 * H }]));
}
{
  const od = Date.UTC(2026, 11, 24, 12, 32), s = { timeline: { vwZasOn: [{ from: od, to: od + H }] } };
  build(s).vwPruhDopln(); build(s).vwPruhDopln();
  check('zásuvka zapnutá i zpětně, ručně vypnutá mezera zůstane', s.timeline.vwZasOn.map(x => new Date(x.from).toISOString().slice(5, 16) + '–' + new Date(x.to).toISOString().slice(5, 16)).join(' '), '12-20T13:00–12-24T12:25 12-24T12:32–12-24T13:32');
  const J = x => x.map(y => new Date(y.from).toISOString().slice(8, 16) + '–' + new Date(y.to).toISOString().slice(8, 16)).join(' ');
  const b = { timeline: { wbPlugged: [{ from: Date.UTC(2026, 11, 23, 19, 20), to: Date.UTC(2026, 11, 23, 21, 55) }] } };
  ted = Date.UTC(2026, 11, 24, 15); build(b).vwPruhDopln();
  check('BMW 24. 12. celý den bez děr, večer předtím podle kabelu', J(b.timeline.bmwDoma), '23T19:20–23T21:55 23T22:20–24T14:55');
  ted = Date.UTC(2026, 11, 29); const n = { timeline: {} };
  build(n).vwPruhDopln();
  check('  po 28. 12. už nic', n.timeline.vwZasOn, undefined);
}
konec();
