// Zásuvka VW podle parkování: zapnout s příjezdem, vypnout 30 min po odjezdu, při nejistotě nechat zapnutou.
const { between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('zásuvka VW');
const CODE = between('// ---------- Zásuvka VW podle parkování', '// ---------- Závlaha Rain Bird');
const MIN = 60000, T0 = Date.UTC(2026, 11, 24, 12);

function build({ vw = false, zapnuto = false, odVW = T0 - 3 * 3600000 } = {}) {
  const h = { povely: [], push: [], problemy: [], ted: T0, w: 0, wifi: true, bezi: true, kamera: true, zapnuto };
  h.state = { parkovani: { vw, odVW, kdy: T0 }, vwZasuvka: { online: true, zapnuto, fetchedAt: new Date(T0).toISOString() } };
  h.api = new Function('state', 'vwZasuvkaW', 'autoRunning', 'addLog', 'setShellyState', 'problem', 'problemOk', 'sendPushToAll',
    'scheduleEvery', 'VW_ZASUVKA_SERVER_URI', 'VW_ZASUVKA_DEVICE_ID', CODE + '\n; return { vwZasCil, vwZasRizeni };')(
    h.state, () => h.w, () => h.bezi, () => {}, async (u, id, turn) => { h.povely.push(turn); if (!h.wifi) throw new Error('offline'); h.zapnuto = turn === 'on'; },
    k => h.problemy.push(k), () => {}, t => h.push.push(t), () => {}, 'u', 'id');
  h.auto = stoji => { if (h.state.parkovani.vw !== stoji) Object.assign(h.state.parkovani, { vw: stoji, odVW: h.ted }); };
  // Běh po minutách: snímek každou minutu, čtení zásuvky po dvou
  h.jed = async min => {
    for (let i = 0; i < min; i++) {
      h.ted += MIN;
      if (h.kamera) h.state.parkovani.kdy = h.ted;
      if (i % 2 && h.wifi) h.state.vwZasuvka = { online: true, zapnuto: h.zapnuto, fetchedAt: new Date(h.ted).toISOString() };
      await h.api.vwZasRizeni(h.ted);
    }
    return h.povely.join();
  };
  return h;
}

(async () => {
nadpis('Příjezd a odjezd');
{
  const h = build({ vw: false, zapnuto: false });
  check('VW pryč, zásuvka vypnutá → jen klid', await h.jed(10), '');
  h.auto(true);
  check('příjezd → do minuty zapnuto', await h.jed(1), 'on');
  check('  jednou stačí', await h.jed(60), 'on');
  h.auto(false);
  check('29 min po odjezdu ještě zapnuto', await h.jed(29), 'on');
  check('  po půl hodině vypne', await h.jed(3), 'on,off');
  check('  a dál nic', await h.jed(300), 'on,off');
}
{
  const h = build({ vw: true, zapnuto: true });
  h.auto(false); await h.jed(20); h.auto(true); await h.jed(60);
  check('odjezd na 20 min nic nepřepne', h.povely.join(), '');
}
nadpis('Nejistota = zapnuto');
{
  const h = build({ vw: false, zapnuto: true, odVW: T0 - 60 * MIN });
  h.w = 2300;
  check('bere proud → nevypne, i když kamera tvrdí, že je pryč', await h.jed(60), '');
  const n = build({ vw: null, zapnuto: true });
  check('kamera neví → nesahá', await n.jed(60), '');
  const k = build({ vw: false, zapnuto: false });
  k.kamera = false;
  check('hodinu bez kamery → pro jistotu zapne', await k.jed(59) + '|' + await k.jed(5), '|on');
}
nadpis('Ručně a slabá Wi-Fi');
{
  const h = build({ vw: true, zapnuto: true });
  await h.jed(5);
  h.zapnuto = false;                       // vypnuto ručně v aplikaci Shelly
  check('ruční vypnutí se nepřebíjí', await h.jed(120), '');
  h.auto(false); await h.jed(40); h.auto(true);
  check('  další příjezd zase zapne', (await h.jed(5)).endsWith('on'), true);
  const w = build({ vw: false, zapnuto: false });
  await w.jed(5); w.wifi = false; w.auto(true);
  await w.jed(10);
  check('zásuvka neodpovídá → opakuje po 3 min', w.povely.length >= 3 && w.povely.length <= 4, true);
  check('  je v Logu problémů', w.problemy.length > 0, true);
  await w.jed(40);
  check('  po 30 min jedno upozornění', w.push.length, 1);
  w.wifi = true; await w.jed(6);
  const n = w.povely.length; await w.jed(60);
  check('  jakmile odpoví, zapne a skončí', w.zapnuto + ' ' + (w.povely.length - n), 'true 0');
  const v = build({ vw: true, zapnuto: false }); v.bezi = false;
  check('hlavní vypínač automatiky → nesahá', await v.jed(10), '');
}
konec();
})();
