// Žrouti v domě: spotřeba po 5 minutách (ukládání, obnova) a rozdělení dne na změřené části.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('žrouti v domě');
const CODE = [fn('function pragueTime('), fn('function pragueDateString('), fn('function topeniTcDny('),
  between('// ---- Žrouti v domě', 'function topeniVzorek(')].join('\n');
const build = state => ({ state, ...new Function('state', 'app', CODE + '\n; return { dum5Vzorek, dum5Obnov, dumDny, dumBezZnamych, dumSouhrn };')(state, { get() {} }) });
const MIN = 60000, H = 60 * MIN, T = Date.UTC(2026, 11, 26, 7);   // 8:00 v Praze

nadpis('Po pěti minutách');
{
  const h = build({});
  h.dum5Vzorek(400, T); h.dum5Vzorek(520, T + 2 * MIN); h.dum5Vzorek(null, T + 4 * MIN);
  check('dokud pětiminutovka běží, nic se nezapíše', JSON.stringify(h.state.dum5 || []), '[]');
  h.dum5Vzorek(1003, T + 5 * MIN);
  check('průměr na správném místě dne, na desítky', h.state.dum5[0].d + ' ' + h.state.dum5[0].w[96], '2026-12-26 460');
  h.dum5Vzorek(null, T + 30 * MIN);
  check('  výpadek zůstane prázdný', [97, 98, 101].map(i => h.state.dum5[0].w[i]).join(), '1000,,');
  const n = build({});
  n.dum5Vzorek(700, T + 60 * MIN); n.dum5Vzorek(700, T + 65 * MIN);
  n.dum5Obnov(JSON.parse(JSON.stringify(h.state.dum5)));
  check('po nasazení se spojí se zálohou', [96, 97, 108].map(i => n.state.dum5[0].w[i]).join(), '460,1000,700');
  n.dum5Obnov('nesmysl'); n.dum5Obnov([{ d: 'x', w: [1] }]);
  check('  vadná záloha nic nesmaže', n.state.dum5.length + ' ' + n.state.dum5[0].w[96], '1 460');
  for (let i = 0; i < 70; i++) { h.dum5Vzorek(500, T + i * 24 * H); h.dum5Vzorek(500, T + i * 24 * H + 6 * MIN); }
  check('drží 60 dní', h.state.dum5.length, 60);
}
nadpis('Dům po dnech');
{
  const zaznamy = [], dny = [];
  for (let d = 0; d < 14; d++) {
    const v = d - 5, top = 20 - 1.5 * v + (d === 13 ? 10 : 0);
    dny.push({ d: new Date(Date.UTC(2026, 11, 1 + d)).toISOString().slice(0, 10), topeni: top, voda: 6 });
    for (let x = 0; x < 24; x++) zaznamy.push({ t: Date.UTC(2026, 11, 1 + d, x - 1), venkuC: v, saunaW: x === 18 ? 6000 : 0, prackyW: 100, tvW: 50, bojleryW: 0,
      dumW: 900 + (top + 6) / 24 * 1000 + (x === 18 ? 6000 : 0) + 150 });
  }
  const h = build({ topeni: { zaznamy }, tcSpotreba: { dny } }), o = h.dumDny();
  check('zbytek = dům bez změřeného a bez TČ', o[0].zbytekKwh + ' ' + o.every(x => Math.abs(x.zbytekKwh - 21.6) < 0.05), '21.6 true');
  check('  části', [o[0].saunaKwh, o[0].prackyKwh, o[0].tvKwh, o[0].vodaKwh].join(' '), '6 2.4 1.2 6');
  check('topení sedí s teplotou', Math.abs(o[5].topeniCekanoKwh - o[5].topeniKwh) < 2, true);
  check('  den, kdy topilo o 10 kWh víc, je vidět', o[13].topeniKwh - o[13].topeniCekanoKwh > 6, true);
  const k = h.dumSouhrn(Date.UTC(2026, 11, 15, 11));
  check('karta: průměrný den', [k.dnu, k.zbytek, k.sauna, k.voda, k.pracky].join(' '), '14 21.6 6 6 2.4');
  check('  rozpad zbytku sedí na součet', Math.abs(k.staly + k.vecer + k.ostatni - k.zbytek) < 0.11, true);
  check('  topení za týden a podle teploty', k.kontrola.dnu + ' ' + (k.kontrola.skutecne > 0 && k.kontrola.cekano > 0), '7 true');
  check('  jen posledních 14 dní', h.dumSouhrn(Date.UTC(2026, 11, 20, 11)).dnu + ' ' + h.dumSouhrn(Date.UTC(2026, 11, 20, 11)).od, '9 2026-12-06');
  check('  málo dní → nic', h.dumSouhrn(Date.UTC(2026, 11, 4)), 'null');
  zaznamy.splice(0, 5);
  check('den s dírou se nepočítá', h.dumDny().length, 13);
  check('  bez dat z TČ taky ne', build({ topeni: { zaznamy }, tcSpotreba: { dny: [] } }).dumDny().length, 0);
}
konec();
