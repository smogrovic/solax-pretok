// Ověření: rozpoznání aut na parkovišti z kamery Parkování — dvě místa (VW vlevo
// vpředu, BMW i5 vpravo vzadu), učení čtyřmi tlačítky, rozpoznání každého místa zvlášť.
const { between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('parkování');
const jpeg = require('jpeg-js');

const CODE = between('// ---------- Bazén: zastřešení z kamery', '// ---------- Závlaha Rain Bird');

// Umělý snímek: šedý asfalt, VW = červený obdélník v levém dolním poli,
// BMW = tmavě šedomodrý v pravém horním poli. `svetlo` násobí jas.
function snimek(vw, bmw, svetlo = 1) {
  const w = 320, h = 180, data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = [120, 118, 112];
      if (vw && x > 0.25 * w && x < 0.62 * w && y > 0.45 * h && y < 0.92 * h) c = [170, 40, 35];
      if (bmw && x > 0.52 * w && x < 0.78 * w && y > 0.13 * h && y < 0.33 * h) c = [60, 70, 80];
      const i = (y * w + x) * 4;
      data[i] = Math.min(255, c[0] * svetlo); data[i + 1] = Math.min(255, c[1] * svetlo); data[i + 2] = Math.min(255, c[2] * svetlo); data[i + 3] = 255;
    }
  }
  return jpeg.encode({ data, width: w, height: h }, 85).data;
}

function build() {
  const h = { state: { bazenDnes: null }, log: [], routy: {}, zajem: new Map(), vysila: [], ulozeno: 0 };
  let ted = Date.UTC(2026, 11, 21, 10, 0);
  h.api = new Function('state', 'kamerySeznam', 'kameryZive', 'kameryZajem', 'kameryPoradi', 'kameryProbud',
    'addLog', 'broadcast', 'bazenPayload', 'storeUlozBrzy', 'pragueDateString', 'app', 'requireAuth', 'scheduleEvery',
    'KAMERY_KLIC', 'require', 'Buffer',
    CODE + '\n; return { parkMrizka, parkRozpoznej, parkSnimek, parkVyfot, parkPayload, PARK_POLICKA, parkKameraId };'
  )(h.state, [{ id: '4', nazev: 'Zahrada' }, { id: '7', nazev: 'Parkování' }], () => true, h.zajem, 0, () => {},
    t => h.log.push(t), (typ, d) => h.vysila.push(typ), () => ({}), () => { h.ulozeno++; },
    t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(t),
    { post: (c, f) => { h.routy[c] = f; }, get: (c, f) => { h.routy[c] = f; } }, () => true, () => {}, '', require, Buffer);
  h.ted = () => ted;
  h.posun = ms => { ted += ms; };
  h.foto = (vw, bmw, svetlo = 1, stitek = null) => {
    h.api.parkVyfot(stitek, ted);
    ted += 400;
    let ok = h.api.parkSnimek('7', snimek(vw, bmw, svetlo), ted);
    if (stitek) { ted += 400; ok = h.api.parkSnimek('7', snimek(vw, bmw, svetlo), ted); }
    return ok;
  };
  return h;
}

nadpis('1) Kamera, mřížka, místa');
{
  const h = build();
  check('najde kameru Parkování (bez háčků)', h.api.parkKameraId(), '7');
  check('mřížka 32 × 18', h.api.parkMrizka(snimek(true, true)).length, 576);
  check('místo VW má dost políček', h.api.PARK_POLICKA.vw.length > 100, true);
  check('místo BMW má políčka', h.api.PARK_POLICKA.bmw.length > 20, true);
  check('bez vzorků nic', JSON.stringify(h.api.parkRozpoznej(h.api.parkMrizka(snimek(true, true)), []).vw.stoji), 'null');
  check('cizí kamera se nebere', h.api.parkSnimek('4', snimek(true, true), h.ted()), false);
}

nadpis('2) Učení čtyřmi tlačítky a rozpoznání');
{
  const h = build();
  h.foto(false, false, 1, 'nic');
  h.foto(true, true, 1, 'obe');
  check('vzorky', JSON.stringify(h.api.parkPayload().vzorky), '{"nic":1,"obe":1,"vw":0,"bmw":0}');
  check('  snímek se neukládá', JSON.stringify(h.state.parkVzorky).includes('ffd8'), false);
  check('  po „obě auta" stojí obě', [h.state.parkovani.vw, h.state.parkovani.bmw].join(), 'true,true');
  h.posun(60000);
  h.vysila.length = 0; h.ulozeno = 0;
  h.foto(true, true);
  check('beze změny: neukládá se ani nevysílá', h.ulozeno + ' ' + h.vysila.length, '0 0');
  h.posun(60000);
  h.foto(true, false, 0.7);
  check('jeden jiný snímek stav nepřepne', h.state.parkovani.bmw, true);
  h.foto(true, true);
  h.foto(true, false, 0.7);
  check('  ani když se to mezitím vrátí', h.state.parkovani.bmw + ' ' + h.ulozeno, 'true 0');
  h.posun(60000);
  h.foto(true, false, 0.7);
  check('druhý stejný za sebou ano → uloží a vyšle', h.state.parkovani.bmw + ' ' + h.ulozeno + ' ' + h.vysila.length, 'false 1 1');
  for (let i = 0; i < 10; i++) { h.posun(60000); h.foto(true, false, 0.7); }
  check('10 min beze změny: 2× vyslat, 0× uložit', (h.vysila.length - 1) + ' ' + (h.ulozeno - 1), '2 0');
  check('jen VW (zataženo, nenaučené) → VW stojí', h.state.parkovani.vw, true);
  check('  … BMW není', h.state.parkovani.bmw, false);
  check('  odjezd BMW v logu', h.log.some(t => /BMW i5 odjelo/.test(t)), true);
  h.posun(5 * 60000);
  h.foto(false, true, 1.2);
  h.foto(false, true, 1.2);
  check('jen BMW (slunce) → VW není', h.state.parkovani.vw, false);
  check('  … BMW stojí', h.state.parkovani.bmw, true);
  check('  vysílá se appce', h.vysila.includes('parkovani'), true);
}

nadpis('3) Endpoint: učení, omyl, smazání');
{
  const h = build();
  const volej = body => { let out = null, kod = 200; h.routy['/api/parkovani/uc']({ body }, { status(c) { kod = c; return this; }, json(j) { out = j; } }); return { kod, out }; };
  check('špatný štítek → 400', volej({ stitek: 'xx' }).kod, 400);
  const r = volej({ stitek: 'vw' });
  check('učení čeká na snímek', r.out.ceka, true);
  check('omyl zruší čekající focení', volej({ stitek: 'zpet' }).out.zruseno, 'ceka');
  h.foto(true, false, 1, 'vw');
  check('omyl smaže poslední vzorek', volej({ stitek: 'zpet' }).out.zruseno, 'vw');
  check('  vzorků 0', h.state.parkVzorky.length, 0);
  h.foto(false, false, 1, 'nic');
  volej({ stitek: 'smazat' });
  check('smazat vše', h.state.parkVzorky.length, 0);
}

nadpis('4) Skutečné snímky (data/park-vzorky.json): den a noc zvlášť');
{
  const h = build(), V = require('../data/park-vzorky.json');
  const stav = (i, vz) => { const r = h.api.parkRozpoznej(V[i].m, vz); return r.vw.stoji + ' ' + r.bmw.stoji; };
  const bez = i => V.filter((_, j) => j !== i);
  check('odpoledne jen VW', stav(2, bez(2)), 'true false');
  check('noc jen VW, naučeno ze svítání (BMW radši nevíme)', stav(4, bez(4)), 'true null');
  check('svítání jen VW, naučeno z noci', stav(3, bez(3)), 'true null')
  check('  se všemi vzorky jistě', stav(4, V), 'true false');
  check('noc bez nočních vzorků → nevíme (dřív „BMW stojí")', stav(4, V.slice(0, 3)), 'null null');
  // Prázdné místo VW v noci: kapota zmizí, zbyde tmavá dlažba
  const m = Buffer.from(V[4].m, 'base64'), prazdno = [];
  for (let k = 0; k < 576; k++) { const r = Math.floor(k / 32), s = k % 32; const v = r > 2 && s > 2 && s < 26 ? 45 : m[k * 3]; prazdno.push([v, v, v]); }
  check('noc: jiný obraz než naučený → VW nevíme, ne „stojí"', h.api.parkRozpoznej(prazdno, V).vw.stoji, 'null');
}

nadpis('5) Export k úpravě rozpoznávání');
{
  const h = build();
  h.foto(false, false, 1, 'nic'); h.foto(true, true, 1, 'obe');
  h.foto(true, false); h.foto(true, false);                 // BMW odjelo → změna do historie
  let o = null;
  h.routy['/api/kamery/uceni']({}, { json: x => { o = JSON.parse(JSON.stringify(x)); } });
  const p = o.parkovani;
  check('2 naučené + 1 změna', p.snimky.map(x => x.stitek || x.historie).join(','), 'nic,obe,zmena');
  // Rozbalení podle návodu v exportu
  const b = require('zlib').inflateSync(Buffer.from(p.mrizky, 'base64')), N = p.sirka * p.vyska;
  check('  mřížka ke každému snímku', b.length, N * 3 * 3);
  const rozbal = i => { const r = [0, 1, 2].map(c => { let v = 0; return [...b.subarray((i * 3 + c) * N, (i * 3 + c + 1) * N)].map(x => (v = (v + x) & 255)); });
    return r[0].map((g, k) => [(r[1][k] + g) & 255, g, (r[2][k] + g) & 255]); };
  const puv = Buffer.from(h.state.parkVzorky[1].m, 'base64');
  check('  po rozbalení sedí na ±2', rozbal(1).every((x, k) => x.every((v, c) => Math.abs(v - puv[k * 3 + c]) <= 2)), true);
  check('  zastřešení prázdné', o.zastreseni.snimky.length, 0);
}

konec();
