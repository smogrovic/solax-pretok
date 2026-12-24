// Sběr dat k analýze: včerejší výroba FVE nesmí přetéct do nového dne, oprava starých dnů,
// obnova podrobností nabíjení ze zálohy, příkon offline pračky.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('sber-dat');

const CODE = [fn('function pragueTime('), fn('function pragueDateString('),
  between('// Střídač po půlnoci chvíli drží', 'function recordPvDay()'), fn('function nabijeniPodrobnosti('), fn('function nabijeniVen(')].join('\n');
const build = state => new Function('state', 'CENIK', 'EV_KAPACITA_KWH',
  CODE + '\n; return { vyrobaDnes, vyrobaOprava, nabijeniPodrobnosti, nabijeniVen };')(state, { nt: 3, vt: 4 }, 80);
const T = (den, h, m = 0) => Date.UTC(2026, 11, den, h - 1, m);

nadpis('Výroba po půlnoci');
{
  const a = build({});
  check('večer platí', a.vyrobaDnes(7.4, T(19, 23, 58)), 7.4);
  check('po půlnoci včerejší hodnota = 0', a.vyrobaDnes(7.4, T(20, 0, 1)), 0);
  check('  i po čtvrté, dokud střídač nevynuluje', a.vyrobaDnes(7.4, T(20, 6)), 0);
  check('  po vynulování', a.vyrobaDnes(0, T(20, 7)), 0);
  check('  přes den normálně', a.vyrobaDnes(2.2, T(20, 13)), 2.2);
  check('  i stejná hodnota jako včera', a.vyrobaDnes(7.4, T(20, 15)), 7.4);
  check('bez údaje null', a.vyrobaDnes(null, T(20, 16)), 'null');
  check('po restartu v noci', build({}).vyrobaDnes(7.4, T(20, 2)), 0);
}

nadpis('Oprava uložených dnů');
{
  const zaznamy = [];
  for (let h = 0; h < 24; h++) {
    zaznamy.push({ t: T(18, h), fveW: h >= 10 && h < 13 ? 500 : 0 });
    zaznamy.push({ t: T(19, h), fveW: h >= 9 && h < 15 ? 1200 : 0 });
    if (h !== 12) zaznamy.push({ t: T(17, h), fveW: 100 });
  }
  const s = { topeni: { zaznamy }, pvDays: [{ d: '2026-12-17', actual: 7.9 }, { d: '2026-12-18', actual: 7.9 }, { d: '2026-12-19', actual: 7.4 }],
    spotreba: { pv: { '2026-12': { 17: 7.9, 18: 7.9, 19: 7.4 } } } };
  const a = build(s);
  check('opraví den i měsíc', a.vyrobaOprava(), 2);
  check('  jen den se včerejší výrobou, ne den s dírou', s.pvDays.map(x => x.actual).join(' '), '7.9 1.5 7.4');
  check('  měsíc', Object.values(s.spotreba.pv['2026-12']).join(' '), '7.9 1.5 7.4');
  check('  podruhé už nic', a.vyrobaOprava(), 0);
}

nadpis('Nabíjení ze zálohy');
{
  const a = build({});
  const n = { od: T(23, 10), do: T(23, 11), pv: 0, nt: 4000, vt: 0, socOd: 40, socDo: 45, auto: 'i5', proc: 'cíl 80 %', min: 60, tSum: 4, tH: 2, rez: { FAST: 60 },
    krivka: [[0, 4000, 40], [5, 4100, null], ['x', 1, 2]], cizi: 'x' };
  const o = a.nabijeniPodrobnosti(JSON.parse(JSON.stringify(n)));
  check('podrobnosti přežijí, cizí pole ne', Object.keys(o).sort().join(','), 'auto,krivka,min,proc,rez,socDo,socOd,tH,tSum');
  check('  vadný bod křivky vypadne', o.krivka.length, 2);
  check('  export je má', JSON.stringify([a.nabijeniVen({ ...n, ...o }, true)].map(x => [x.auto, x.nabijeloMin, x.kwhDoBaterie, x.venkuC])[0]), '["i5",60,4,2]');
  // Účinnost jen z procent, která opravdu poslalo auto: 10 % z 80 kWh (kapacita v tomto testu) = 8 kWh, za tu dobu teklo 9 kWh
  const m = { ...n, nt: 20000, mer: [[10, 40, 1000], [20, 50, 10000]] };
  check('účinnost ze skutečných údajů auta', JSON.stringify([a.nabijeniVen(m, true)].map(x => [x.kwhDoBaterie, x.ucinnost])[0]), '[8,0.89]');
  check('  jediný údaj z auta → účinnost neznáme', a.nabijeniVen({ ...m, mer: [[10, 40, 1000]] }, true).ucinnost, undefined);
  const g = { ...n, zdroj: { green: [1500, 1500, 1000, 0.5, 4000, 750], x: [1] } };
  check('zdroj podle režimu přežije zálohu, vadný ne', JSON.stringify(a.nabijeniVen(a.nabijeniPodrobnosti(g).zdroj ? { ...n, ...a.nabijeniPodrobnosti(g) } : n, true).podleRezimu), '{"green":{"slunceWh":1500,"baterieWh":1500,"sitWh":1000,"min":30,"minW":4000,"prebytekW":1500}}');
  check('  body přežijí zálohu', a.nabijeniPodrobnosti(m).mer.length, 2);
  check('wallbox do 21. 12. 2026 = VW', [a.nabijeniVen({ ...n, od: T(19, 14) }).auto, a.nabijeniVen({ ...n, od: T(22, 0) }).auto].join(), 'vw,i5');
  check('prázdný záznam nic nepřidá', JSON.stringify(a.nabijeniPodrobnosti({})), '{}');
}
konec();
