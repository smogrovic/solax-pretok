// Co je doma (recepty ze zbytků) a Zdraví zařízení.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('co je doma a zdraví');
const JID = between('// ---------- Jídelníček na týden ----------', 'if (typeof scheduleEvery');
function build(odpovedi) {
  const h = { routy: {}, vysila: [], volani: [], problemy: [], state: { nakup: [{ id: 'n_1', text: 'Smetana', nazev: 'Smetana', koupeno: 0 }] } };
  const klient = { messages: { create: async p => { h.volani.push(JSON.parse(JSON.stringify(p))); const o = odpovedi.shift(); if (o instanceof Error) throw o; return o; } } };
  h.api = new Function('state', 'app', 'requireAuth', 'broadcast', 'problem', 'problemOk', 'anthropic', 'assistantEnabled', 'ASISTENT_MODEL', 'NAKUP_MAX', 'NAKUP_CELKEM_MAX', 'NAKUP_TEXT_MAX', 'process',
    JID + fn('function jidelnicekSurovina(') + fn('function jidelnicekMnozstvi(') + between('// ---------- Co je doma: recepty', '// ---------- Zdraví zařízení') + '\nreturn { domaHledej };')(
    h.state, { post: (c, f) => { h.routy[c] = f; } }, () => true, (t, d) => h.vysila.push(t), (k, d) => h.problemy.push(k), () => {}, klient, true, 'm', 120, 200, 80, { env: {} });
  h.volej = (c, body) => { const o = { kod: 200 }; const r = { status: k => { o.kod = k; return r; }, json: v => { o.j = v; } }; h.routy[c]({ body }, r); return o; };
  return h;
}
const URL1 = 'https://karolinafour.cz/cuketove-placky/';
const recept = (nazev, url) => ({ nazev, url, cas: '25 min', postup: ['Nastrouhej.', 'Osmaž.'], suroviny: [{ nazev: 'Cuketa', mnozstvi: 600, jednotka: 'g', mam: true },
  { nazev: 'Smetana', mnozstvi: 200, jednotka: 'ml', mam: false }, { nazev: 'Feta', mnozstvi: 150, jednotka: 'g', mam: false, kategorie: 'Mléčné výrobky a sýry' }, { nazev: 'Sůl', mam: false }] });
const hledani = { stop_reason: 'pause_turn', content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: URL1 }] }] };
const nastroj = r => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'navrhni_recepty', input: { recepty: r } }] });
const chvili = () => new Promise(r => setTimeout(r, 20));

(async () => {
  nadpis('1) Recepty');
  {
    const h = build([hledani, nastroj([recept('Placky', URL1), recept('Vymyšlené', 'https://karolinafour.cz/neni/'), recept('Cizí web', 'https://zly.example/x')])]);
    check('hned odpoví, že hledá', h.volej('/api/doma/recepty', { text: 'cuketa, feta' }).j.domaRecepty.stav, 'hleda');
    check('  druhé hledání počká', h.volej('/api/doma/recepty', { text: 'x' }).kod, 409);
    await chvili();
    const d = h.state.domaRecepty;
    check('recepty dorazí', d.stav + ' ' + d.recepty.length, 'hotovo 3');
    check('  nalezený má odkaz', d.recepty[0].zdroj.url, URL1);
    check('  vymyšlený odkaz a cizí web ne', d.recepty.slice(1).map(r => r.zdroj + ' ' + r.vlastni).join(), 'null true,null true');
    check('  sůl je doma vždycky', d.recepty[0].suroviny[3].mam, true);
    check('hledá jen na povolených webech', h.volani[0].tools[0].allowed_domains.length, 4);
    const n = h.volej('/api/doma/nakup', { index: 0, nazev: 'Placky' });
    check('na seznam jen co chybí a ještě tam není', n.j.pridano + ' ' + h.state.nakup.map(x => x.text).join(), '1 Smetana,Feta 150 g');
    check('  podruhé nic', h.volej('/api/doma/nakup', { index: 0, nazev: 'Placky' }).j.pridano, 0);
    check('  jiný recept 404', h.volej('/api/doma/nakup', { index: 0, nazev: 'Jiný' }).kod, 404);
    h.volej('/api/doma/recepty', { text: '' }); check('prázdné = zavřít', h.state.domaRecepty, null);
  }
  {
    const e = Object.assign(new Error('web search not enabled'), { status: 400 });
    const h = build([e, nastroj([recept('Vlastní')])]);
    h.volej('/api/doma/recepty', { text: 'cuketa' }); await chvili();
    check('bez vyhledávání vlastní recepty', h.state.domaRecepty.stav + ' ' + h.volani[1].tools.length + ' ' + h.volani[1].tool_choice.type, 'hotovo 1 tool');
    const g = build([Object.assign(new Error('overloaded'), { status: 529 })]);
    g.volej('/api/doma/recepty', { text: 'cuketa' }); await chvili();
    check('výpadek: chyba na kartě obecně, důvod v Logu problémů', g.state.domaRecepty.stav + ' ' + g.problemy.join(), 'chyba doma-recepty');
  }

  nadpis('2) Zdraví zařízení');
  {
    const now = 1e12, H = 3600000, shellyZdravi = new Map();
    const zapis = new Function('shellyZdravi', fn('function shellyZdraviZapis(') + 'return shellyZdraviZapis;')(shellyZdravi);
    zapis('obeh', { online: true, status: { wifi: { rssi: -61 } } }, now);
    zapis('pool', { online: true, status: { wifi_sta: { rssi: -86 } } }, now);
    zapis('svetlo', { online: true, status: { wifi: { rssi: -70 } } }, now - 5 * H); zapis('svetlo', { online: false, status: null }, now);
    zapis('c1', { online: false, status: { 'devicepower:0': { battery: { percent: 9 } } } }, now);
    const g = { shellyZdravi, ZDRAVI_WIFI_SLABA: -80, ZDRAVI_CIDLO_TICHO_MS: 24 * H, zdraviNuki: { data: null }, nukiEnabled: true, SENSOR_LOW_BATTERY: 15, OUTAGE_MS: 900000, TEMP_AUTO_RULES: [{ key: 'miky', room: 'Miky' }],
      DEVICES: { obeh: { serverUri: 's', deviceId: 'obeh' }, pool: { serverUri: 's', deviceId: 'pool' }, svetlo: { serverUri: 's', deviceId: 'svetlo' } }, DEVICE_LABELS: { obeh: 'Oběh', pool: 'Bazén', svetlo: 'Zahrada' },
      TEMP_SENSORS: { miky: { deviceId: 'c1' }, elenka: { deviceId: 'c2' } }, POOL_PM_IDS: [], saunaEnabled: false, SAUNA_DEVICE_ID: '', PRACKY: {}, VW_ZASUVKA_DEVICE_ID: 'vw',
      state: { sensors: { miky: { battery: 9, reportedAt: now - H }, elenka: { battery: 80, reportedAt: now - 2 * H } }, solax: { fetchedAt: now - 60000 }, weather: { fetchedAt: now - 2 * H } },
      kamerySeznam: [], kameryZive: () => true, kameryMostKdy: now, autoKdy: now, autoZive: () => true, autoStav: { chyba: 'AuthError' }, vysavacKdy: 0, vysavacZive: () => false, zavlahaKdy: now - H, zavlahaZive: () => false,
      infigyEnabled: false, wallboxEnabled: false, panasonicEnabled: false, huumEnabled: false, calendarEnabled: false, OWM_API_KEY: 'x' };
    const k = Object.keys(g), z = new Function(...k, fn('function zdraviZarizeni(') + 'return zdraviZarizeni;')(...k.map(x => g[x]))(now);
    const sk = n => z.skupiny.find(s => s.nazev === n).polozky.map(p => p.nazev + ' ' + p.stav).join(', ');
    check('Shelly: problémy nahoře', sk('Shelly'), 'Zahrada offline, Bazén pozor, Zásuvka VW nevim, Oběh ok');
    check('  kdy se naposledy ozvalo', (now - z.skupiny[0].polozky[0].kdy) / H, 5);
    check('spící čidlo není offline, slabá baterie je k řešení', sk('Na baterie'), 'Teplota Miky pozor, Teplota elenka ok');
    check('mosty', sk('Mosty na NASu'), 'Vysavač offline, Závlaha offline, Auto VW pozor, Kamery ok');
    check('služby', sk('Služby'), 'Počasí offline, Solax ok');
  }
  konec();
})();
