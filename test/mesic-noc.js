// Měsíční shrnutí (1. v měsíci), neobvyklá noční spotřeba a konec praní/sušení.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('měsíc, noc a pračka');
const H = 3600000, MIN = 60000;

(async () => {
nadpis('Pračka doprala');
{
  const push = [], state = {};
  const beh = new Function('state', 'sendPushToAll', between('const PRACKY_BEZI_W', 'async function pollPracky(') + '\n; return prackyBeh;')(state, async (t, b) => { push.push(t + ' | ' + b); });
  const T = Date.UTC(2026, 11, 25, 9); let wh = 5000, t = T;
  const krok = (w, min = 2, prirustek = w * min / 60) => { t += min * MIN; wh += prirustek; return beh('pracka', { powerW: w, totalWh: wh }, t); };
  krok(1); check('v klidu neběží', JSON.stringify(state.prackyBehy), '{}');
  krok(2000); check('běží od prvního odběru', state.prackyBehy.pracka.od, t);
  const od = t;
  for (let i = 0; i < 10; i++) krok(400);
  for (let i = 0; i < 6; i++) krok(0, 2, 3);          // buben zrovna stojí, počítadlo ale přibývá
  check('pauzy mezi obrátkami konec nejsou', push.length + ' ' + state.prackyBehy.pracka.od, '0 ' + od);
  for (let i = 0; i < 20; i++) krok(300);
  krok(1); krok(1); check('4 min klidu ještě ne', push.length, 0);
  krok(1); check('6 min klidu = doprala', push.join(), '🧺 Pračka doprala | Běžela 1 h 12 min, 0,4 kWh.');
  krok(1); check('  jen jednou', push.length + ' ' + JSON.stringify(state.prackyBehy), '1 {}');
  krok(50); for (let i = 0; i < 5; i++) krok(0);
  check('krátké cvaknutí se nehlásí', push.length + ' ' + JSON.stringify(state.prackyBehy), '1 {}');
  krok(2000); for (let i = 0; i < 20; i++) krok(400);
  krok(0, 240, 0); check('konec během výpadku se zpětně nehlásí', push.length + ' ' + JSON.stringify(state.prackyBehy), '1 {}');
}

const CAS = [fn('function pragueTime('), fn('function pragueDateString('), fn('function pragueMonthString(')].join('\n');
const KOD = CAS + '\nconst HDO_VT_PODIL = 1 / 6; const hdoNizky = t => ![8, 12, 15, 19].includes(pragueTime(t).hour);\n'
  + between('// ---------- Měsíční shrnutí ----------', '// Odkud se běžící měsíc skládá');
function build(state, mesice) {
  const push = [], routy = {};
  const api = new Function('state', 'spotrebaPayload', 'CENIK', 'saunaSkupiny', 'app', 'sendPushToAll', 'storeUlozBrzy', 'nabijeniVen',
    KOD + '\n; return { mesicShrnuti, mesicReportTik, nocniSpotreba, nocniTik, predMesic };')(state, () => ({ mesice }),
    { vt: 4, nt: 3, mesicne: 900, zaloha: 4500, zalohyZmeny: [{ od: '2027-01', kc: 6000 }] }, z => z.map(x => [x]), { get: (c, f) => { routy[c] = f; } },
    async (t, b) => { push.push(t + ' | ' + b); }, () => {}, n => n);
  return { api, push, routy, state };
}
nadpis('Měsíční shrnutí');
{
  const d = (den, h) => Date.UTC(2026, 11, den, h);
  const zaznamy = [];
  for (let den = 1; den <= 3; den++) for (let h = 0; h < 24; h++) zaznamy.push({ t: d(den, h - 1), importW: den === 2 ? 3000 : 1000, i5Km: 100 + den * 200 });
  const mesice = [{ m: '2025-12', celkova: 2000, sit: 1800 },
    { m: '2026-12', celkova: 1900, sit: 1500, vtPodil: 0.1, tcTopeni: 700, voda: 100, auto: 300, sauna: 160, bazen: 0, pracky: 20 }, { m: '2027-01', bezi: true, celkova: 100, sit: 80 }];
  const h = build({ topeni: { zaznamy }, wbNabijeni: [{ auto: 'i5', od: d(23, 1), pv: 1000, nt: 200000, vt: 0 }, { auto: 'vw', od: d(5, 1), nt: 9000 }],
    saunaNahrev: { zaznamy: [{ start: d(4, 17), maxC: 80 }, { start: d(6, 17), maxC: 82 }, { start: d(7, 17), maxC: 20 }] } }, mesice);
  const o = h.api.mesicShrnuti('2026-12', Date.UTC(2027, 0, 1, 9));
  check('náklady = odběr × ceník + stálé platby', o.naklady, Math.round(1500 * (0.1 * 4 + 0.9 * 3) + 900));
  check('  záloha, loňsko, slunce', [o.zaloha, o.zmena, o.zeSlunce].join(' '), '4500 -5 400');
  check('  i5 a VW zvlášť, km', [o.i5, o.vw, o.i5Km].join(' '), '201 99 400');
  check('  sauna jen opravdu natopená', o.saunCelkem, 2);
  check('  nejdražší den', JSON.stringify(o.nejDen), JSON.stringify({ d: '2026-12-02', kc: 20 * 3 * 3 + 4 * 3 * 4 }));
  check('leden má novou zálohu', h.api.mesicShrnuti('2027-01', Date.UTC(2027, 0, 10)).zaloha, 6000);
  check('předchozí měsíc přes rok', h.api.predMesic('2027-01'), '2026-12');
  check('31. 12. nic', await h.api.mesicReportTik(Date.UTC(2026, 11, 31, 12)), false);
  check('1. 1. v 8 h ještě ne', await h.api.mesicReportTik(Date.UTC(2027, 0, 1, 7)), false);
  await h.api.mesicReportTik(Date.UTC(2027, 0, 1, 8)); await h.api.mesicReportTik(Date.UTC(2027, 0, 1, 10));
  check('1. 1. v 9 h jedna zpráva', h.push.join(), '📊 Prosinec 2026 | Náklady 5 550 Kč (záloha 4 500 Kč), spotřeba 1 900 kWh (−5 % proti loňsku), ze sítě 1 500 kWh, ze slunce 400 kWh.');
  let kod = 200; h.routy['/api/spotreba/mesic']({ query: { m: '2020-01' } }, { status(k) { kod = k; return this; }, json() {} });
  check('neznámý měsíc → 404', kod, 404);
}
nadpis('Noční spotřeba');
{
  const zaznamy = [], NOC = n => Date.UTC(2026, 11, 1 + n, 0);
  for (let n = 0; n < 24; n++) for (let h = 0; h < 4; h++) { const v = (n % 9) - 3; zaznamy.push({ t: NOC(n) + h * H, venkuC: v, dumW: 1700 - 110 * v + (h % 2 ? 60 : -60), bojleryW: 0 }); }
  const noc = (navic, v) => { const z = zaznamy.concat(navic.map((w, h) => ({ t: NOC(24) + h * H, venkuC: v, dumW: 1700 - 110 * v + w })));
    return build({ topeni: { zaznamy: z } }, []); };
  const v5 = NOC(24) + 3.2 * H;
  check('běžná noc nic', noc([0, 0, 0], 2).api.nocniTik(v5), false);
  check('mráz sám o sobě nic (dům topí víc)', noc([0, 0, 0], -5).api.nocniTik(v5), false);
  check('dvě hodiny navíc nestačí', noc([0, 900, 900], 2).api.nocniTik(v5), false);
  const x = noc([900, 900, 900], 2);
  check('tři hodiny o 900 W víc → push', x.api.nocniTik(v5) + ' ' + x.push.join(), 'true ⚡ Dům bere v noci víc než obvykle | Poslední 3 hodiny 2,4 kW, při 2 °C bývá 1,5 kW.');
  check('  za noc jen jednou', x.api.nocniTik(v5 + H / 4) + ' ' + x.push.length, 'false 1');
  check('přes den už nic', noc([900, 900, 900], 2).api.nocniTik(v5 + 5 * H), false);
  check('málo dat → mlčí', build({ topeni: { zaznamy: zaznamy.slice(-20) } }, []).api.nocniTik(v5), false);
}
konec();
})();
