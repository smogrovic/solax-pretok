// Pruh „VW" v grafu Výkon a režimy: kdy auto stojí doma podle kamery, i zpětně z hodin.
const { fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('vw-pruh');
const build = state => new Function('state', 'const TIMELINE_GAP_MS = 360000;\n' + ['function mergeSegments(', 'function vwStojiDoma(', 'function vwPruhDopln('].map(fn).join('\n')
  + '\n; return { vwStojiDoma, vwPruhDopln };')(state);

nadpis('Teď');
const T = 1e12;
check('stojí', build({ parkovani: { vw: true, kdy: T - 300000 } }).vwStojiDoma(T), true);
check('nestojí / neví se', [false, null].map(vw => build({ parkovani: { vw, kdy: T } }).vwStojiDoma(T)).join(), 'false,false');
check('starý snímek se nepočítá', build({ parkovani: { vw: true, kdy: T - 3600000 } }).vwStojiDoma(T), false);
check('bez kamery', build({}).vwStojiDoma(T), false);

nadpis('Zpětně z hodinových záznamů');
const H = 3600000;
const hodiny = [[0, 0.5], [1, 1], [2, 1], [3, 0.25], [4, 0], [6, 0.4], [8, 1]];
const s = { timeline: { vwZas: [{ from: 1.5 * H, to: 1.6 * H }] }, topeni: { zaznamy: hodiny.map(([h, v]) => ({ t: h * H, vwStoji: v })).concat({ t: 9 * H }) } };
const pruh = () => s.timeline.vwZas.map(x => x.from / H + '-' + x.to / H).join(' ');
build(s).vwPruhDopln();
check('příjezd a odjezd uvnitř hodiny, osamocený zlomek ne', pruh(), '0.5-3.25 8-9');
build(s).vwPruhDopln();
check('podruhé beze změny', pruh(), '0.5-3.25 8-9');
konec();
