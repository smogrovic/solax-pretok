// Tepelné čerpadlo (Panasonic Aquarea): čtení zón a nádrže ze skupiny Comfort Cloudu
// a povely z boxu na Klimě — režim, posun topení, teplota vody, ohřát hned.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('aquarea');

const CODE = ['const PCC_INVALID_TEMP = 126;', 'const DATA_MAX_AGE_MS = 10 * 60 * 1000;', fn('function cerstve('), fn('function aquaNum('), fn('function pragueTime('), fn('function pragueDateString('),
  between('// Detail Aquarey jako integrace', '// Diagnostika: struktura skupin')].join('\n');

const GROUP = {
  deviceGuid: 'GW-1', deviceName: 'Aquarea', connectionStatus: 1, operationStatus: 1, operationMode: 1, forceDHW: 0,
  zoneStatus: [{ zoneId: 1, zoneName: 'House', temperatureNow: 34, heatSet: 2, heatMin: -5, heatMax: 5, operationStatus: 1 },
    { zoneId: 2, zoneName: 'Zone2', temperatureNow: 126, heatSet: 0, heatMin: -5, heatMax: 5, operationStatus: 1 }],
  tankStatus: { temperatureNow: 48, heatSet: 50, heatMin: 40, heatMax: 60, operationStatus: 0 }
};

// Celý blok s podvrženým Comfort Cloudem, stavem a „Nejsme doma"
function build(o = {}) {
  const routy = {}, zpravy = [], logy = [], povely = [];
  const pccDevCache = { ts: 123 };
  const state = o.state || { aircon: { aquarea: [] } };
  const pccApiFetch = o.fetch || (async (cesta, opts) => {
    povely.push({ cesta, telo: JSON.parse(opts.body) }); if (o.chyba) throw new Error(o.chyba); return {}; });
  const api = new Function('app', 'requireAuth', 'broadcast', 'addLog', 'pccQueued', 'pccApiFetch', 'pccDevCache', 'state', 'awayActive',
    CODE + '\n; return { pccAquareaFromGroup, aquareaRezim, aquareaTeloRezimu, pccAquareaDetail, aquareaProgramOver, aquareaProgramUsek,'
      + ' aquareaProgramKroky, runAquareaProgram, aquareaOdchodPlan, aquareaNavratPlan, aquareaKrokyProvest, aquareaProgramVychozi, aquareaPredpovedKorekce, aquareaPrebytekW, aquareaZmenaZapis };')(
    { post: (c, h) => { routy[c] = h; } },
    (req, res) => { if (!o.zamceno) return true; res.status(401).json({ error: 'zamčeno' }); return false; },
    (u, d) => zpravy.push(u), t => logy.push(t), f => f(), pccApiFetch, pccDevCache, state, () => !!o.pryc);
  const volej = async (cesta, body) => {
    let out, kod = 200;
    const res = { json: v => { out = v; return res; }, status: c => { kod = c; return res; } };
    await routy[cesta]({ body }, res);
    return { out, kod };
  };
  return { api, routy, zpravy, logy, povely, pccDevCache, state, volej };
}

(async () => {
  nadpis('Čtení ze skupiny');
  const h0 = build();
  const aq = h0.api.pccAquareaFromGroup(GROUP);
  check('zařízení: zapnuto, režim, ohřev vody', [aq.zapnuto, aq.rezimKod, aq.ohrevVody].join(' '), 'true 1 false');
  check('zóna: id, teplota, posun, rozsah, relativní', JSON.stringify([aq.zones[0].zoneId, aq.zones[0].temp, aq.zones[0].target, aq.zones[0].min, aq.zones[0].max, aq.zones[0].relativni]),
    '[1,34,2,-5,5,true]');
  check('nádrž: teplota, cíl, rozsah, zapnutá', [aq.tankTemp, aq.tankTarget, aq.tankMin, aq.tankMax, aq.tankOn].join(' '), '48 50 40 60 false');
  check('režim z toho, co je zapnuté', h0.api.aquareaRezim(aq), 'topeni');
  check('venkovní teplota z čidla TČ', JSON.stringify([h0.api.pccAquareaFromGroup({ outdoorNow: 7.5 }).venku, h0.api.pccAquareaFromGroup({ outdoorNow: '-3' }).venku,
    h0.api.pccAquareaFromGroup({ outdoorNow: -255 }).venku, h0.api.pccAquareaFromGroup({}).venku]), '[7.5,-3,null,null]');
  const abs = h0.api.pccAquareaFromGroup({ zoneStatus: [{ zoneId: 1, heatSet: 35 }], tankStatus: {} });
  check('bez rozsahu: 35 °C = absolutní cíl', abs.zones[0].relativni, false);
  check('  bez rozsahu: +3 = posun křivky', h0.api.pccAquareaFromGroup({ zoneStatus: [{ zoneId: 1, heatSet: 3 }] }).zones[0].relativni, true);
  check('  zóna bez id dostane pořadí', h0.api.pccAquareaFromGroup({ zoneStatus: [{ heatSet: 3 }] }).zones[0].zoneId, 1);

  check('zóna 2 se nepoužívá', aq.zones.map(z => z.zoneId + ':' + z.pouzita).join(' '), '1:true 2:false');
  {
    // Detail zařízení: deviceDirect=1, při chybě 0; status (objekt i pole)
    const volani = [];
    let odpovedi = [new Error('live nejde'), { status: [{ zoneStatus: [{ zoneId: 1, heatSet: 3 }] }] }];
    const h = build({ fetch: async (c, o) => {
      volani.push(JSON.parse(o.body).apiName); const r = odpovedi.shift(); if (r instanceof Error) throw r; return r; } });
    const det = h.api.pccAquareaDetail;
    const st = await det('GW-1');
    check('detail: živý, při chybě uložený', volani.join(' | '), '/remote/v1/api/devices?gwid=GW-1&deviceDirect=1 | /remote/v1/api/devices?gwid=GW-1&deviceDirect=0');
    check('  status z pole', JSON.stringify(st), '{"zoneStatus":[{"zoneId":1,"heatSet":3}]}');
    const slouceno = h.api.pccAquareaFromGroup({ connectionStatus: 1, zoneStatus: [{ zoneId: 1 }], ...st });
    check('  sloučení: cíl z detailu, spojení ze skupiny', slouceno.zones[0].target + ' ' + slouceno.online, '3 true');
    odpovedi = [new Error('x'), new Error('y')];
    check('  obojí selže → null', await det('GW-1'), null);
  }

  nadpis('Povely');
  const pripravit = (o = {}) => {
    const h = build(o);
    h.state.aircon = { aquarea: [{ guid: 'GW-1', name: 'Aquarea', ...h.api.pccAquareaFromGroup(GROUP) }] };
    const st = h.state;
    const volej = async body => h.volej('/api/aquarea', { guid: 'GW-1', ...body });
    return { ...h, st, volej, aq: st.aircon.aquarea[0] };
  };
  {
    const h = pripravit();
    const r = await h.volej({ rezim: 'oboji' });
    check('režim obojí: OK', r.kod, 200);
    check('  transfer na /remote/v1/api/devices', h.povely[0].cesta + ' ' + h.povely[0].telo.apiName + ' ' + h.povely[0].telo.requestMethod,
      '/remote/v1/app/common/transfer /remote/v1/api/devices POST');
    check('  kompletní stav: zóny, nádrž, zapnuto, topení', JSON.stringify(h.povely[0].telo.bodyParam),
      JSON.stringify({ gwid: 'GW-1', operationStatus: 1, zoneStatus: [{ zoneId: 1, operationStatus: 1 }, { zoneId: 2, operationStatus: 1 }], tankStatus: { operationStatus: 1 }, operationMode: 2 }));
    check('  stav hned upravený a poslaný appce', h.api.aquareaRezim(h.aq) + ' ' + h.zpravy.join(), 'oboji aircon');
    check('  log', h.logy.join(), 'Tepelné čerpadlo: topení + voda');
    check('  cache zneplatněná', h.pccDevCache.ts, 0);
    await h.volej({ rezim: 'voda' });
    check('režim voda: zóna 1 vyp., zóna 2 beze změny, nádrž 1', JSON.stringify([h.povely[1].telo.bodyParam.zoneStatus, h.povely[1].telo.bodyParam.tankStatus]),
      '[[{"zoneId":1,"operationStatus":0},{"zoneId":2,"operationStatus":1}],{"operationStatus":1}]');
    check('  zóna 2 ve stavu nezměněná', h.aq.zones[1].on, true);
    await h.volej({ rezim: 'vypnuto' });
    check('vypnuto: vše 0, bez režimu', JSON.stringify(h.povely[2].telo.bodyParam),
      JSON.stringify({ gwid: 'GW-1', operationStatus: 0, zoneStatus: [{ zoneId: 1, operationStatus: 0 }, { zoneId: 2, operationStatus: 1 }], tankStatus: { operationStatus: 0 } }));
    check('  appka ukáže vypnuto', h.api.aquareaRezim(h.aq), 'vypnuto');
    check('neznámý režim 400', (await h.volej({ rezim: 'turbo' })).kod, 400);
  }
  {
    const h = pripravit();
    const r = await h.volej({ zona: { zoneId: 1, heatSet: 4 } });
    check('posun topení +4', r.kod + ' ' + JSON.stringify(h.povely[0].telo.bodyParam), '200 {"gwid":"GW-1","zoneStatus":[{"zoneId":1,"heatSet":4}]}');
    check('  hned v appce, bez logu', h.aq.zones[0].target + ' ' + h.logy.length, '4 0');
    check('  +6 mimo rozsah', (await h.volej({ zona: { zoneId: 1, heatSet: 6 } })).out.error, 'Posun musí být -5 až +5 °C.');
    check('  půlstupně ne', (await h.volej({ zona: { zoneId: 1, heatSet: 1.5 } })).kod, 400);
    check('  neznámá zóna', (await h.volej({ zona: { zoneId: 9, heatSet: 1 } })).kod, 400);
    check('  zóna 2 se neovládá', (await h.volej({ zona: { zoneId: 2, heatSet: 1 } })).kod, 400);
    check('  nic dalšího neodešlo', h.povely.length, 1);
  }
  {
    const h = pripravit();
    check('voda 55 °C', (await h.volej({ nadrz: 55 })).kod + ' ' + JSON.stringify(h.povely[0].telo.bodyParam.tankStatus) + ' ' + h.aq.tankTarget, '200 {"heatSet":55} 55');
    check('  nad rozsahem nádrže', (await h.volej({ nadrz: 62 })).out.error, 'Teplota vody musí být 40–60 °C.');
    await h.volej({ ohrevVody: true });
    check('ohřát hned', JSON.stringify(h.povely[1].telo.bodyParam) + ' ' + h.aq.ohrevVody + ' | ' + h.logy.pop(), '{"gwid":"GW-1","forceDHW":1} true | Tepelné čerpadlo: ohřát vodu hned');
    check('bez akce 400', (await h.volej({})).kod, 400);
  }
  {
    const h = pripravit({ chyba: 'Panasonic API HTTP 500' });
    const r = await h.volej({ rezim: 'vypnuto' });
    check('chyba Panasonicu: 502 a stav beze změny', r.kod + ' ' + h.api.aquareaRezim(h.aq) + ' ' + h.zpravy.length, '502 topeni 0');
    const z = pripravit({ zamceno: true });
    check('zamčená appka 401', (await z.volej({ rezim: 'voda' })).kod + ' ' + z.povely.length, '401 0');
    check('neznámé čerpadlo 400', (await h.volej({ guid: 'JINE', rezim: 'voda' })).kod, 400);
  }
  nadpis('Program');
  {
    const h = build();
    const V = h.api.aquareaProgramVychozi();
    check('výchozí podle plánu z Panasonicu, vypnutý', JSON.stringify(V),
      JSON.stringify({ zapnuto: false, topeni: [{ od: '00:00', posun: 0 }, { od: '11:00', posun: 1 }, { od: '17:00', posun: 0 }],
        voda: [{ od: '00:00', teplota: 43 }, { od: '06:00', teplota: null }, { od: '09:00', teplota: 43 }] }));
    const over = p => h.api.aquareaProgramOver(p);
    check('ověření: seřadí', JSON.stringify(over({ ...V, topeni: [{ od: '11:00', posun: 1 }, { od: '00:00', posun: 0 }] }).program.topeni), '[{"od":"00:00","posun":0},{"od":"11:00","posun":1}]');
    check('  bez 00:00 jde (den se točí dokola)', JSON.stringify(over({ ...V, topeni: [{ od: '01:00', posun: 0 }] }).program.topeni), '[{"od":"01:00","posun":0}]');
    check('  čas po čtvrthodinách', over({ ...V, voda: [{ od: '00:00', teplota: 43 }, { od: '06:10', teplota: 43 }] }).chyba, 'Voda: čas musí být po čtvrthodinách (HH:MM).');
    check('  dvojí čas', over({ ...V, topeni: [{ od: '00:00', posun: 0 }, { od: '00:00', posun: 1 }] }).chyba, 'Topení: dva úseky ve stejný čas.');
    check('  posun ±5', !!over({ ...V, topeni: [{ od: '00:00', posun: 6 }] }).chyba + ' ' + !!over({ ...V, topeni: [{ od: '00:00', posun: 1.5 }] }).chyba, 'true true');
    check('  voda 30–65 nebo vyp.', [29, 30, 65, 66].map(t => !!over({ ...V, voda: [{ od: '00:00', teplota: t }] }).chyba).join(' ')
      + ' ' + over({ ...V, voda: [{ od: '00:00', teplota: null }] }).program.voda[0].teplota, 'true false false true null');
    check('  nejvýš 12 úseků', !!over({ ...V, topeni: Array.from({ length: 13 }, (_, i) => ({ od: String(i).padStart(2, '0') + ':00', posun: 0 })) }).chyba, true);
    // Praha = UTC+1 (zimní čas 29. 10. 2026)
    const P = (hh, mm = 0) => Date.UTC(2026, 9, 29, hh - 1, mm);
    const us = t => { const u = h.api.aquareaProgramUsek(V, t); return u.topeni.posun + '/' + u.voda.teplota; };
    check('úsek: 5:59, 6:00, 10:59, 11:00, 17:00, 23:59', [us(P(5, 59)), us(P(6)), us(P(10, 59)), us(P(11)), us(P(17)), us(P(23, 59))].join(' '),
      '0/43 0/null 0/43 1/43 0/43 0/43');
    check('  klíč se mění se dnem i úsekem', h.api.aquareaProgramUsek(V, P(11)).klic + ' | ' + h.api.aquareaProgramUsek(V, P(23, 59) + 60000).klic,
      '2026-10-29 11:00 09:00 | 2026-10-30 00:00 00:00');
    // Bez úseku v 00:00: do prvního úseku platí poslední z předchozího večera
    const R = { zapnuto: true, topeni: [{ od: '06:00', posun: 0 }, { od: '22:00', posun: -2 }],
      voda: [{ od: '04:30', teplota: 48 }, { od: '07:00', teplota: null }, { od: '11:00', teplota: 50 }, { od: '16:00', teplota: 40 }] };
    const ur = t => { const u = h.api.aquareaProgramUsek(R, t); return u.topeni.posun + '/' + u.voda.teplota; };
    check('bez 00:00: 0:30, 4:30, 7:00, 11:00, 16:00, 23:00', [ur(P(0, 30)), ur(P(4, 30)), ur(P(7)), ur(P(11)), ur(P(16)), ur(P(23))].join(' '),
      '-2/40 -2/48 0/null 0/50 0/40 -2/40');
  }
  {
    // Voda podle slunce a posun podle předpovědi
    const h = build({ state: { aircon: { aquarea: [] } } });
    const P = (hh, mm = 0, den = 16) => Date.UTC(2026, 10, den, hh - 1, mm);   // Praha UTC+1
    const over = p => h.api.aquareaProgramOver(p);
    const V = { zapnuto: true, topeni: [{ od: '00:00', posun: 0 }],
      voda: [{ od: '04:30', teplota: 48 }, { od: '07:00', teplota: null }, { od: '11:00', teplota: 50, slunce: '14:00' }, { od: '16:00', teplota: 40 }] };
    const pr = over(V).program;
    check('slunce se uloží k úseku, předpověď vypnutá', JSON.stringify(pr.voda[2]) + ' ' + pr.predpoved, '{"od":"11:00","teplota":50,"slunce":"14:00"} false');
    check('  „nejpozději" musí být po začátku a s teplotou', [over({ ...V, voda: [{ od: '11:00', teplota: 50, slunce: '10:00' }] }).chyba,
      over({ ...V, voda: [{ od: '11:00', teplota: null, slunce: '14:00' }] }).chyba, over({ ...V, voda: [{ od: '11:00', teplota: 50, slunce: '13:10' }] }).chyba].every(Boolean), true);
    const u = (t, prebytekW) => { const x = h.api.aquareaProgramUsek(pr, t, { prebytekW, korekce: { korekce: 0 } }); return x.voda.teplota + (x.stav.vodaCeka ? ' čeká' : '') + ' | ' + x.klic.split(' ').slice(1).join(' '); };
    check('11:00 bez přebytku: platí předchozí úsek, čeká', u(P(11), 300), 'null čeká | 00:00 11:00 cekam');
    check('  12:00 přebytek 2 kW: ještě čeká (musí vydržet 10 min)', u(P(12, 0), 2000), 'null čeká | 00:00 11:00 cekam');
    const ck = 'null čeká | 00:00 11:00 cekam';
    check('  12:04 zatáhne: počítá se znovu', [u(P(12, 4), 900), u(P(12, 6), 2000), u(P(12, 10), 2000), u(P(12, 14), 2000)].join(' / '), [ck, ck, ck, ck].join(' / '));
    check('  12:16 drží 10 min: ohřev 50 °C', u(P(12, 16), 2000), '50 | 00:00 11:00');
    check('  pak zatáhne: jednou začatý platí dál', u(P(12, 40), 100), '50 | 00:00 11:00');
    check('  další den znovu čeká', u(P(11, 30, 17), 0), 'null čeká | 00:00 11:00 cekam');
    check('  nejpozději ve 14:00 začne i bez slunce', u(P(14, 0, 17), 0), '50 | 00:00 11:00');
    check('  bez dat střídače čeká na čas', u(P(11, 30, 18), null) + ' / ' + u(P(11, 45, 18), null), 'null čeká | 00:00 11:00 cekam / null čeká | 00:00 11:00 cekam');
    check('  jiné úseky beze změny', u(P(5, 0, 18), 0) + ' / ' + u(P(17, 0, 18), 0), '48 | 00:00 04:30 / 40 | 00:00 16:00');
    // Jen ze slunce: když do 14:00 nezasvítí, ten den se ohřev vynechá
    const js = over({ ...V, voda: V.voda.map(r => (r.od === '11:00' ? { ...r, jenSlunce: true } : r)) }).program;
    check('jen ze slunce se uloží', JSON.stringify(js.voda[2]), '{"od":"11:00","teplota":50,"slunce":"14:00","jenSlunce":true}');
    check('  bez „podle slunce" se zahodí', JSON.stringify(over({ ...V, voda: [{ od: '11:00', teplota: 50, jenSlunce: true }] }).program.voda[0]), '{"od":"11:00","teplota":50}');
    const uj = (t, prebytekW) => { const x = h.api.aquareaProgramUsek(js, t, { prebytekW, korekce: { korekce: 0 } });
      return x.voda.teplota + (x.stav.vodaCeka ? ' čeká' + (x.stav.vodaCeka.jenSlunce ? '!' : '') : '') + (x.stav.vodaVynechano ? ' vynechán' : '') + ' | ' + x.klic.split(' ').slice(1).join(' '); };
    check('  11:30 bez slunce čeká', uj(P(11, 30, 20), 300), 'null čeká! | 00:00 11:00 cekam');
    check('  ve 14:00 bez slunce vynechá (dál vypnuto)', uj(P(14, 0, 20), 300), 'null vynechán | 00:00 11:00 cekam');
    check('  ani v 15:00 nezačne, když zasvítí pozdě', uj(P(15, 0, 20), 300), 'null vynechán | 00:00 11:00 cekam');
    const cj = 'null čeká! | 00:00 11:00 cekam';
    check('  přebytek až 13:55 → 10 min nevydrží do 14:00, vynechán', [uj(P(13, 55, 21), 2000), uj(P(13, 59, 21), 2000), uj(P(14, 1, 21), 2000)].join(' / '), [cj, cj, 'null vynechán | 00:00 11:00 cekam'].join(' / '));
    check('  přebytek od 12:00 → ve 12:10 ohřev a platí do 16:00', [uj(P(12, 0, 22), 2000), uj(P(12, 4, 22), 2000), uj(P(12, 8, 22), 2000), uj(P(12, 10, 22), 2000), uj(P(15, 0, 22), 0)].join(' / '), [cj, cj, cj, '50 | 00:00 11:00', '50 | 00:00 11:00'].join(' / '));
    check('  mezera mezi kontrolami > 5 min: počítá se znovu', [uj(P(12, 0, 23), 2000), uj(P(12, 12, 23), 2000), uj(P(12, 16, 23), 2000), uj(P(12, 20, 23), 2000), uj(P(12, 22, 23), 2000)].join(' / '), [cj, cj, cj, cj, '50 | 00:00 11:00'].join(' / '));
    check('  16:00 dál normálně', uj(P(16, 0, 20), 0), '40 | 00:00 16:00');
    // Přebytek ze střídače: do sítě + do baterie, bez čerstvých dat nic
    const now = Date.now();
    h.state.solax = { fetchedAt: new Date(now).toISOString(), feedinKw: 0.9, batPowerKw: 0.8, fveKw: 4 };
    const p1 = h.api.aquareaPrebytekW();
    h.state.solax = { fetchedAt: new Date(now).toISOString(), feedinKw: -0.5, batPowerKw: -1, fveKw: 3 };
    const p2 = h.api.aquareaPrebytekW();
    h.state.solax = { fetchedAt: new Date(now - 3600000).toISOString(), feedinKw: 3, batPowerKw: 0 };
    check('přebytek = do sítě + do baterie (odběr se nepočítá), stará data nic', [p1, p2, h.api.aquareaPrebytekW()].join(' '), '1700 0 ');
    // Předpověď: posun topení
    const pp = { ...pr, predpoved: true, topeni: [{ od: '00:00', posun: 0 }, { od: '22:00', posun: -5 }] };
    const t = (cas, korekce) => { const x = h.api.aquareaProgramUsek(pp, cas, { prebytekW: 0, korekce }); return x.topeni.posun + ' ' + x.stav.korekce + ' ' + x.stav.duvod + ' ' + /k-?\d/.test(x.klic); };
    check('předpověď: jasno −1, ochlazení +1, meze ±5', [t(P(10), { korekce: -1, duvod: 'jasno' }), t(P(23), { korekce: -1, duvod: 'jasno' }), t(P(3), { korekce: 1, duvod: 'ochlazeni' }), t(P(16), { korekce: 0, duvod: null })].join(' | '),
      '-1 -1 jasno true | -5 -1 jasno true | 1 1 ochlazeni true | 0 0 null false');
    check('  vypnutá předpověď nic nemění', h.api.aquareaProgramUsek(pr, P(10), { prebytekW: 0, korekce: { korekce: -1, duvod: 'jasno' } }).topeni.posun, 0);
    const slot = (den, hod, o) => ({ t: P(hod, 0, den), tempC: 5, oblacnost: 20, ...o });
    const sloty = { '2026-11-16': { 9: slot(16, 9), 12: slot(16, 12), 15: slot(16, 15), 21: slot(16, 21, { tempC: 2 }) },
      '2026-11-17': { 3: slot(17, 3, { tempC: -2 }), 6: slot(17, 6, { tempC: -1 }) } };
    const k = (cas, s, w) => JSON.stringify(h.api.aquareaPredpovedKorekce(cas, s, w));
    check('korekce: jasný den v 10:00 → −1', k(P(10), sloty, { tempC: 5, oblacnost: 10 }), '{"korekce":-1,"duvod":"jasno"}');
    check('  zrovna zataženo → nic', k(P(10), sloty, { tempC: 5, oblacnost: 80 }), '{"korekce":0,"duvod":null}');
    check('  oblačno v předpovědi → nic', k(P(10), { '2026-11-16': { 9: slot(16, 9, { oblacnost: 70 }), 12: slot(16, 12, { oblacnost: 50 }) } }, { tempC: 5, oblacnost: 10 }), '{"korekce":0,"duvod":null}');
    check('  v 16:00 už ne', k(P(16), sloty, { tempC: 5, oblacnost: 10 }), '{"korekce":0,"duvod":null}');
    check('  ve 20:00, do rána −2 °C (z 5 °C) → +1', k(P(20), sloty, { tempC: 5, oblacnost: 10 }), '{"korekce":1,"duvod":"ochlazeni"}');
    check('  menší ochlazení → nic', k(P(20), sloty, { tempC: 2, oblacnost: 10 }), '{"korekce":0,"duvod":null}');
    check('  bez předpovědi nic', k(P(10), {}, null), '{"korekce":0,"duvod":null}');
  }
  {
    // Kroky podle stavu čerpadla
    const h = build();
    const aqz = (topi, voda, posun = 0, tank = 43) => ({ guid: 'GW-1', tankOn: voda, tankTarget: tank, zapnuto: topi || voda,
      zones: [{ zoneId: 1, on: topi, target: posun, pouzita: true }, { zoneId: 2, on: false, pouzita: false }] });
    const k = (aq, t, v) => JSON.stringify(h.api.aquareaProgramKroky(aq, { topeni: { posun: t }, voda: { teplota: v } }));
    check('obojí, úsek +1/43: jen posun', k(aqz(true, true, 0), 1, 43), '[{"zona":{"zoneId":1,"heatSet":1}}]');
    check('topení vypnuté (léto): na topení nesahá', k(aqz(false, true, 0), 1, 43), '[]');
    check('voda vyp. při obojí → topení', k(aqz(true, true, 0), 0, null), '[{"rezim":"topeni"}]');
    check('voda vyp. když jen voda → vypnuto', k(aqz(false, true), 0, null), '[{"rezim":"vypnuto"}]');
    check('voda 43 při topení → obojí', k(aqz(true, false, 0, 43), 0, 43), '[{"rezim":"oboji"}]');
    check('voda 45 při vypnutém → voda + 45 °C', k(aqz(false, false, 0, 43), 0, 45), '[{"rezim":"voda"},{"nadrz":45}]');
    check('voda 30, čerpadlo bere od 40 → pošle 40', k({ ...aqz(true, true, 0, 48), tankMin: 40, tankMax: 65 }, 0, 30), '[{"nadrz":40}]');
    check('  čerpadlo bere od 30 → pošle 30', k({ ...aqz(true, true, 0, 48), tankMin: 30, tankMax: 65 }, 0, 30), '[{"nadrz":30}]');
    check('  už na minimu → nic (žádné opakování)', k({ ...aqz(true, true, 0, 40), tankMin: 40 }, 0, 30), '[]');
  }
  {
    // Spouštění: jen při přechodu úseku, ne každý běh
    const h = build({ state: { aircon: { aquarea: [] }, aquareaProgram: null } });
    h.state.aircon.aquarea = [{ guid: 'GW-1', ...h.api.pccAquareaFromGroup(GROUP) }];   // topení +2, voda vyp.
    const P = (hh, mm = 0) => Date.UTC(2026, 9, 29, hh - 1, mm);
    h.state.aquareaProgram = { ...h.api.aquareaProgramVychozi(), zapnuto: false };
    await h.api.runAquareaProgram(P(11, 5));
    check('vypnutý program nic', h.povely.length, 0);
    h.state.aquareaProgram.zapnuto = true;
    await h.api.runAquareaProgram(P(11, 5));
    check('zapnutý v 11:05: obojí, voda 43 (bylo 50), posun +1', h.povely.map(p => JSON.stringify(p.telo.bodyParam.zoneStatus || p.telo.bodyParam.tankStatus)).join(' | '),
      '[{"zoneId":1,"operationStatus":1},{"zoneId":2,"operationStatus":1}] | {"heatSet":43} | [{"zoneId":1,"heatSet":1}]');
    check('  log', h.logy.pop(), 'Tepelné čerpadlo (program): topení + voda, voda 43 °C, topení +1 °C');
    // ruční změna uprostřed úseku se nepřepisuje
    h.state.aircon.aquarea[0].zones[0].target = 3;
    await h.api.runAquareaProgram(P(12));
    check('  ruční změna platí do dalšího úseku', h.povely.length + ' ' + h.state.aircon.aquarea[0].zones[0].target, '3 3');
    await h.api.runAquareaProgram(P(17));
    check('  v 17:00 zpátky na 0', JSON.stringify(h.povely[3].telo.bodyParam.zoneStatus) + ' ' + h.state.aircon.aquarea[0].zones[0].target, '[{"zoneId":1,"heatSet":0}] 0');
    const pryc = build({ pryc: true, state: { aircon: { aquarea: [{ guid: 'GW-1', ...h.api.pccAquareaFromGroup(GROUP) }] }, aquareaProgram: { ...h.api.aquareaProgramVychozi(), zapnuto: true } } });
    await pryc.api.runAquareaProgram(P(11));
    check('nejsme doma: program stojí', pryc.povely.length, 0);
    const chyba = build({ chyba: 'HTTP 500', state: { aircon: { aquarea: [{ guid: 'GW-1', ...h.api.pccAquareaFromGroup(GROUP) }] }, aquareaProgram: { ...h.api.aquareaProgramVychozi(), zapnuto: true } } });
    await chyba.api.runAquareaProgram(P(11));
    await chyba.api.runAquareaProgram(P(11, 5));
    check('chyba: zkusí se znovu při dalším běhu', chyba.povely.length + ' ' + /chyba/.test(chyba.logy[0]), '2 true');
  }
  {
    // Endpoint programu
    const h = build({ state: { aircon: { aquarea: [] }, aquareaProgram: null } });
    const V = h.api.aquareaProgramVychozi();
    const r = await h.volej('/api/aquarea/program', { program: { ...V, zapnuto: true, voda: [{ od: '00:00', teplota: 45 }] } });
    check('uložení programu', r.kod + ' ' + h.state.aquareaProgram.zapnuto + ' ' + h.state.aquareaProgram.voda[0].teplota + ' ' + h.zpravy.includes('aquareaProgram'), '200 true 45 true');
    check('  log zapnutí', h.logy.includes('Tepelné čerpadlo: program zapnut'), true);
    check('  chybný → 400', (await h.volej('/api/aquarea/program', { program: { ...V, topeni: [] } })).kod, 400);
    check('  záloha nepřepíše upravený', (await h.volej('/api/aquarea/program/restore', { program: V })).kod + ' ' + h.state.aquareaProgram.voda[0].teplota, '200 45');
    const z = build({ zamceno: true, state: { aircon: { aquarea: [] }, aquareaProgram: null } });
    check('  zamčeno 401', (await z.volej('/api/aquarea/program', { program: V })).kod, 401);
  }

  nadpis('Změny programu do dat k analýze');
  {
    const h = build(), T = Date.UTC(2027, 0, 2, 8), M = 60000, z = () => h.state.aquareaZmeny || [], zapis = h.api.aquareaZmenaZapis;
    const A = { zapnuto: true, predpoved: true, topeni: [{ od: '00:00', posun: 2 }], voda: [{ od: '04:30', teplota: 50 }, { od: '07:00', teplota: null }] };
    const B = { ...A, topeni: [{ od: '00:00', posun: 0 }] };
    const C = { ...B, voda: [{ od: '04:30', teplota: 48 }, { od: '11:00', teplota: 55, slunce: '14:00', jenSlunce: true }] };
    zapis(A, B, T);
    check('posun topení', z()[0].co, 'změněn program SMGhome: posun topení z „+2 celý den“ na „0 celý den“. Zbytek programu beze změny.');
    zapis(B, B, T + M);
    check('uložení beze změny nic', z().length, 1);
    zapis(B, C, T + 10 * M);
    check('voda do půl hodiny: jeden zápis od původního', z().length + ' ' + z()[0].co,
      '1 změněn program SMGhome: posun topení z „+2 celý den“ na „0 celý den“; voda z „4:30 50 °C, 7:00 vyp.“ na „4:30 48 °C, 11:00 55 °C jen ze slunce do 14:00“. Zbytek programu beze změny.');
    zapis(C, A, T + 15 * M);
    check('vráceno zpátky: zápis zmizí', z().length, 0);
    zapis(A, B, T); zapis(B, C, T + 60 * M);
    check('po hodině druhý zápis', z().length, 2);
    zapis(C, { ...C, zapnuto: false }, T + 200 * M);
    check('vypnutí programu', z()[2].co.startsWith('program SMGhome vypnut (platilo: posun topení 0'), true);
    zapis({ ...C, zapnuto: false }, { ...A, zapnuto: false }, T + 300 * M);
    check('úprava vypnutého programu nic', z().length, 3);
    const e = build({ state: { aircon: { aquarea: [] }, aquareaProgram: A } });
    await e.volej('/api/aquarea/program', { program: C });
    check('uložení z appky zapíše změnu i do logu', e.state.aquareaZmeny.length + ' ' + e.logy.some(t => /posun topení z .*; voda z /.test(t)), '1 true');
  }

  nadpis('Nejsme doma');
  {
    const h = build();
    const aqz = (topi, voda, posun, tank = 43) => ({ guid: 'GW-1', tankOn: voda, tankTarget: tank, zapnuto: topi || voda,
      zones: [{ zoneId: 1, on: topi, target: posun, min: -5, max: 5, pouzita: true }] });
    const od = aq => JSON.stringify(h.api.aquareaOdchodPlan(aq));
    check('obojí → topení a −5, uloží obojí/+2', od(aqz(true, true, 2)), JSON.stringify({ pred: { guid: 'GW-1', rezim: 'oboji', posun: 2 }, kroky: [{ rezim: 'topeni' }, { zona: { zoneId: 1, heatSet: -5 } }] }));
    check('jen topení → −5', JSON.stringify(h.api.aquareaOdchodPlan(aqz(true, false, 0)).kroky), '[{"zona":{"zoneId":1,"heatSet":-5}}]');
    check('jen voda → vypnuto', JSON.stringify(h.api.aquareaOdchodPlan(aqz(false, true, 0)).kroky), '[{"rezim":"vypnuto"}]');
    check('vypnuto (léto bez vody) → nic', JSON.stringify(h.api.aquareaOdchodPlan(aqz(false, false, 0)).kroky), '[]');
    const nv = (pred, aq) => JSON.stringify(h.api.aquareaNavratPlan(pred, aq));
    check('návrat: obojí a posun zpátky', nv({ guid: 'GW-1', rezim: 'oboji', posun: 2 }, aqz(true, false, -5)), '[{"rezim":"oboji"},{"zona":{"zoneId":1,"heatSet":2}}]');
    check('návrat: voda', nv({ guid: 'GW-1', rezim: 'voda', posun: 0 }, aqz(false, false, 0)), '[{"rezim":"voda"}]');
    check('návrat: topení bez vody (6–9) → voda zapnutá', nv({ guid: 'GW-1', rezim: 'topeni', posun: 0 }, aqz(true, false, 0)), '[{"rezim":"oboji"}]');
    check('návrat: vypnuto (léto) → jen voda', nv({ guid: 'GW-1', rezim: 'vypnuto', posun: 0 }, aqz(false, false, 0)), '[{"rezim":"voda"}]');
    check('návrat: voda vždy na 43 °C', nv({ guid: 'GW-1', rezim: 'oboji', posun: 0 }, aqz(true, true, 0, 50)), '[{"nadrz":43}]');
    check('návrat: vše sedí → nic', nv({ guid: 'GW-1', rezim: 'oboji', posun: 1 }, aqz(true, true, 1)), '[]');
    // Provedení odchodu přes povely
    const p = build({ state: { aircon: { aquarea: [aqz(true, true, 2)] } } });
    const log = await p.api.aquareaKrokyProvest(p.state.aircon.aquarea[0], p.api.aquareaOdchodPlan(p.state.aircon.aquarea[0]).kroky);
    check('  provedení: dva povely, popis do logu', p.povely.length + ' | ' + log, '2 | tepelné čerpadlo: topení, topení -5 °C');
  }

  const SRC = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  const runA = SRC.slice(SRC.indexOf('async function runAutomation('));
  check('program běží v každém běhu, před vypínačem automatiky', runA.indexOf('await runAquareaProgram();') > 0 && runA.indexOf('await runAquareaProgram();') < runA.indexOf('if (!autoRunning()) return'), true);
  const nav = SRC.slice(SRC.indexOf('async function awayNavrat('), SRC.indexOf("app.post('/api/away'"));
  check('návrat čerpadla před vypínačem automatiky', nav.indexOf('aquareaNavratPlan') > 0 && nav.indexOf('aquareaNavratPlan') < nav.indexOf('if (!autoRunning())'), true);
  check('  program po návratu čeká na další úsek (vodu hned nevypne)', /aquareaProgramKlic = aquareaProgramUsek\(state\.aquareaProgram\)\.klic/.test(nav), true);
  check('odchod plánuje čerpadlo', /aquareaOdchodPlan\(aqOd\)[\s\S]{0,200}zkus\('tepelné čerpadlo'/.test(SRC), true);
  check('záloha: program a aquareaPred', SRC.includes("'/api/aquarea/program/restore',") && SRC.includes("'/api/aquarea/program/restore': { program: state.aquareaProgram }") && SRC.includes('aquareaPred: (state.away && state.away.aquareaPred) || null'), true);
  check('záloha: zapsané změny programu', SRC.includes('aquareaZmeny: state.aquareaZmeny || [],') && SRC.includes('Array.isArray(p.aquareaZmeny)'), true);
  check('seznam zařízení bere u Aquarey detail', /const detail = await pccAquareaDetail\(d\.deviceGuid\);[\s\S]{0,200}pccAquareaFromGroup\(\{ \.\.\.d, \.\.\.\(detail \|\| \{\}\) \}\)/.test(SRC), true);
  konec();
})();
