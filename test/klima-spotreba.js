// Spotřeba klimatizací z Comfort Cloudu: rozbor dnů, multisplit jen jednou, historie, chyby,
// obnova a sloupec ve Spotřebě odečtený ze zbytku domu.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('klimatizace – spotřeba');
const CODE = ["const TC_SPOTREBA_DNU = 800, TC_HISTORIE_OD = '2025-01';", fn('function pragueTime('), fn('function pragueDateString('),
  fn('function spotrebaPredMesic('), fn('function tcPosunPrahy('), fn('function tcMesiceKNacteni('),
  between('// ---------- Spotřeba klimatizací (Comfort Cloud)', "app.post('/api/aircon/set'").replace('KLIMA_PAUZA_MS = 2000', 'KLIMA_PAUZA_MS = 0'),
  fn('function spotrebaKlima(')].join('\n');
const NOW = Date.UTC(2026, 11, 26, 11);
function build(cloud, jednotky = ['Obývák', 'Ložnice']) {
  const routy = {}, dotazy = [], zpravy = [];
  const state = { aircon: { devices: jednotky.map((name, i) => ({ guid: 'TAJNE-' + i, name })) }, klimaSpotreba: null };
  const api = new Function('app', 'state', 'panasonicEnabled', 'pccQueued', 'pccApiFetch', 'broadcast', 'storeUlozBrzy', 'spotrebaPayload',
    CODE + '\n; return { klimaSpotrebaPoll, klimaSpotrebaRozeber, klimaSpotrebaSluc, klimaDny, klimaVynechat, spotrebaKlima };')(
    { post: (c, f) => { routy[c] = f; } }, state, true, f => f(),
    async (cesta, o) => { const t = JSON.parse(o.body); dotazy.push({ cesta, ...t }); return cloud(t); }, u => zpravy.push(u), () => {}, () => ({}));
  return { api, state, routy, dotazy, zpravy };
}
// Odpověď cloudu: 28 dní měsíce z dotazu
const mesic = (t, f) => ({ historyDataList: Array.from({ length: 28 }, (_, i) => ({ dataTime: t.date.slice(0, 6) + String(i + 1).padStart(2, '0'), ...f(i + 1) })) });

(async () => {
  nadpis('Rozbor');
  {
    const { api } = build(() => ({}));
    const r = api.klimaSpotrebaRozeber({ historyDataList: [{ dataTime: '20260801', consumption: 4.26, heatConsumptionRate: 0, coolConsumptionRate: 1 },
      { dataTime: '20260115', consumption: '3', heatConsumptionRate: 0.5 }, { dataTime: '20260802', consumption: -255, heatConsumptionRate: -255 }, { dataTime: 'x', consumption: 1 }, null] });
    check('dny, topení podílem, -255 pryč', JSON.stringify(r), '[{"d":"2026-08-01","kwh":4.26,"topeni":0},{"d":"2026-01-15","kwh":3,"topeni":1.5}]');
  }
  nadpis('Načtení a historie');
  {
    // Každá jednotka má svoji spotřebu, jen v srpnu
    const h = build(t => mesic(t, d => ({ consumption: t.date.startsWith('202608') ? (t.deviceGuid === 'TAJNE-0' ? d / 10 : 1) : 0, heatConsumptionRate: 0 })));
    await h.api.klimaSpotrebaPoll(NOW);
    check('dotaz', JSON.stringify(h.dotazy[0]), '{"cesta":"/deviceHistoryData","deviceGuid":"TAJNE-0","dataMode":2,"date":"20261226","osTimezone":"+01:00"}');
    check('od ledna 2025: 24 měsíců × 2 jednotky', h.dotazy.length + ' ' + h.state.klimaSpotreba.historie, '48 true');
    check('nulové dny se neukládají, ví se odkdy', h.state.klimaSpotreba.dny.length + ' ' + h.state.klimaSpotreba.od, '28 2025-01-01');
    check('různé jednotky se sčítají', JSON.stringify(h.api.klimaDny()[4]), '{"d":"2026-08-05","kwh":1.5,"topeniKwh":0,"jednotky":{"Obývák":0.5,"Ložnice":1}}');
    check('tabulka se pošle do appky', h.zpravy.join(), 'spotreba');
    h.dotazy.length = 0;
    await h.api.klimaSpotrebaPoll(NOW);
    check('podruhé už jen běžící měsíc', h.dotazy.length, 2);
    const od = h.state.klimaSpotreba.od, dny = h.api.klimaDny();
    const srp = h.api.spotrebaKlima({ m: '2026-08', zbytek: 700 }, dny, od);
    check('sloupec a odečet ze zbytku domu', srp.klima + ' ' + srp.zbytek, '69 631');
    check('  zima = 0, ne prázdno', h.api.spotrebaKlima({ m: '2026-11', zbytek: 700 }, dny, od).klima, 0);
    check('  dřív, než cloud data má, nic', 'klima' in h.api.spotrebaKlima({ m: '2024-12', zbytek: 1 }, dny, od), false);
  }
  nadpis('Multisplit');
  {
    const h = build(t => mesic(t, d => ({ consumption: t.date.startsWith('202608') ? d / 10 : 0 })), ['Elenka', 'Miky', 'Ložnice']);
    await h.api.klimaSpotrebaPoll(NOW);
    check('stejná řada u všech = jeden systém', [...h.api.klimaVynechat('2026-12-26')].join() + ' ' + h.api.klimaDny()[9].kwh, 'Ložnice,Miky 1');
  }
  {
    // Zvláštní venkovní jednotky: přes zimu mají stejnou pohotovost, v létě každá svoje
    const h = build(t => mesic(t, d => ({ consumption: !t.date.startsWith('202608') ? 0.24 : t.deviceGuid === 'TAJNE-0' ? 1 + d / 10 : 4 })));
    await h.api.klimaSpotrebaPoll(NOW);
    check('stejná pohotovost v zimě jednotky neslije', h.api.klimaVynechat('2026-12-26').size + ' ' + h.api.klimaDny().find(x => x.d === '2026-08-10').kwh, '0 6');
  }
  nadpis('Chyby');
  {
    const h = build(t => { if (t.deviceGuid === 'TAJNE-1') throw new Error('HTTP 403 TAJNE-1'); return mesic(t, () => ({ consumption: 1 })); });
    await h.api.klimaSpotrebaPoll(NOW);
    check('chyba bez GUID, druhá jednotka se uloží', h.state.klimaSpotreba.chyba + ' ' + h.state.klimaSpotreba.dny.length, 'Ložnice: HTTP 403 … 26');
    check('  historie počká', h.state.klimaSpotreba.historie, false);
    let n = 0;
    const p = build(t => { if (++n > 6) throw new Error('výpadek'); return mesic(t, () => ({ consumption: 0 })); });
    await p.api.klimaSpotrebaPoll(NOW);
    check('výpadek uprostřed: příště se pokračuje', p.state.klimaSpotreba.historieM, '2026-09');
    const b = build(() => ({ message: 'ne' }));
    await b.api.klimaSpotrebaPoll(NOW);
    check('jiný tvar odpovědi se řekne', /odpověď bez dnů \(message\)/.test(b.state.klimaSpotreba.chyba), true);
  }
  nadpis('Obnova');
  {
    const h = build(() => ({}));
    let out;
    const res = { json: v => { out = v; }, status: () => res };
    h.api.klimaSpotrebaSluc('Obývák', [{ d: '2026-08-02', kwh: 5, topeni: 0 }], '2026-12-26');
    h.routy['/api/klima/spotreba/restore']({ body: { od: '2025-01-01', historie: true, ts: 9,
      dny: [{ d: '2026-08-01', u: { Obývák: [2, 0], Zlo: ['x', 1] } }, { d: '2026-08-02', u: { Obývák: [1, 0] } }, { d: 'x' }] } }, res);
    check('doplní, novější nepřepíše', JSON.stringify(h.state.klimaSpotreba.dny), '[{"d":"2026-08-01","u":{"Obývák":[2,0]}},{"d":"2026-08-02","u":{"Obývák":[5,0]}}]');
    check('  historie se nestahuje znovu', [out.ok, h.state.klimaSpotreba.historie, h.state.klimaSpotreba.od].join(' '), 'true true 2025-01-01');
  }
})().then(konec);
