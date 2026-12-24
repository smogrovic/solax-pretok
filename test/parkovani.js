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

// Skutečné snímky od uživatele (mřížky ze základních vzorků) zpátky na JPEG
const V = require('../data/park-vzorky.json');
const mriz = v => { const b = Buffer.from(v.m, 'base64'), o = []; for (let i = 0; i < b.length; i += 3) o.push([b[i], b[i + 1], b[i + 2]]); return o; };
const vzor = co => { const v = V.find(x => x.co.startsWith(co)); if (!v) throw new Error('chybí vzorek ' + co); return mriz(v); };
function jpegZ(m, svetlo = 1) {
  const w = 640, h = 360, data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = m[Math.floor(y / 20) * 32 + Math.floor(x / 20)], i = (y * w + x) * 4;
    for (let k = 0; k < 3; k++) data[i + k] = Math.min(255, c[k] * svetlo);
    data[i + 3] = 255;
  }
  return jpeg.encode({ data, width: w, height: h }, 90).data;
}

function build(zaklad = false) {
  const h = { state: { bazenDnes: null }, log: [], routy: {}, zajem: new Map(), vysila: [], ulozeno: 0 };
  let ted = Date.UTC(2026, 11, 21, 10, 0);
  h.api = new Function('state', 'kamerySeznam', 'kameryZive', 'kameryZajem', 'kameryPoradi', 'kameryProbud',
    'addLog', 'broadcast', 'bazenPayload', 'storeUlozBrzy', 'pragueDateString', 'app', 'requireAuth', 'scheduleEvery',
    'KAMERY_KLIC', 'require', 'Buffer',
    CODE + '\n; return { parkMrizka, parkRozpoznej, parkSnimek, parkVyfot, parkPayload, PARK_POLICKA, parkKameraId, parkSvetlo };'
  )(h.state, [{ id: '4', nazev: 'Zahrada' }, { id: '7', nazev: 'Parkování' }], () => true, h.zajem, 0, () => {},
    t => h.log.push(t), (typ, d) => h.vysila.push(typ), () => ({}), () => { h.ulozeno++; },
    t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(t),
    { post: (c, f) => { h.routy[c] = f; }, get: (c, f) => { h.routy[c] = f; } }, () => true, () => {}, '', n => (n.startsWith('./data/') ? (zaklad ? require('.' + n) : (() => { throw new Error('bez základu'); })()) : require(n)), Buffer);
  h.ted = () => ted;
  h.posun = ms => { ted += ms; };
  // Skutečný snímek podle popisu vzorku (nebo hotová mřížka)
  h.skut = (co, svetlo = 1) => {
    ted += 30000;
    h.api.parkVyfot(null, ted);
    h.api.parkSnimek('7', jpegZ(typeof co === 'string' ? vzor(co) : co, svetlo), ted += 400);
    return h.state.parkovani.vw + ' ' + h.state.parkovani.bmw;
  };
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
}
{
  const h = build(true);
  h.skut('23. 9:18');
  check('den: obě auta (i5)', h.state.parkovani.vw + ' ' + h.state.parkovani.bmw, 'true true');
  h.vysila.length = 0; h.ulozeno = 0;
  check('jeden jiný snímek stav nepřepne', h.skut('23. 9:47'), 'true true');
  check('  ani když se to mezitím vrátí', h.skut('23. 9:18') && h.skut('23. 9:47'), 'true true');
  check('druhý stejný za sebou ano → uloží a vyšle', h.skut('23. 9:47') + ' ' + h.ulozeno + ' ' + (h.vysila.length > 0), 'false true 1 true');
  check('  odjezd v logu', h.log.some(t => /VW odjelo/.test(t)), true);
  h.vysila.length = 0; h.ulozeno = 0;
  for (let i = 0; i < 20; i++) h.skut('23. 9:47');
  check('10 min beze změny: 2× vyslat, 0× uložit', h.vysila.length + ' ' + h.ulozeno, '2 0');
  h.skut('23. 10:20');
  check('prázdné parkoviště', h.skut('23. 10:20'), 'false false');
  h.skut('22. 15:40', 0.7);
  check('jen VW, o třetinu tmavší snímek', h.skut('22. 15:40', 0.7), 'true false');
}
nadpis('2b) Večer: světlo na pohybové čidlo přepíná kameru');
{
  const h = build(true);
  h.skut('22. 6:29');
  check('noc, jen VW', h.state.parkovani.vw + ' ' + h.state.parkovani.bmw, 'true false');
  // 22. 12. 20:35–20:55: světlo se rozsvěcelo a BMW „přijíždělo" a „odjíždělo"
  const stavy = ['22. 20:35', '22. 20:35', '22. 20:40', '22. 20:51', '22. 20:35', '22. 20:35', '22. 20:40'].map(c => h.skut(c));
  check('rozsvěcení nic nezmění', [...new Set(stavy)].join(' | '), 'true false');
  check('  v logu žádný příjezd ani odjezd', h.log.length, 0);
  const tma = vzor('23. 10:20').map(() => [20, 22, 38]);
  check('přepínání kamery (skoro černý snímek) se nepočítá', h.skut(tma) + ' ' + h.skut(tma) + ' ' + h.api.parkSvetlo(tma), 'true false true false null');
  h.skut('22. 21:22');
  check('BMW přijelo pod lampou', h.skut('22. 22:34'), 'true true');
  // VW v noci odjede: prázdné místo v noci nikdo nenaučil → odhad „úplně jiný obraz", deset snímků (5 min)
  const bez = vzor('22. 22:01'), sada = h.api.PARK_POLICKA.vw;
  for (const i of sada) { const v = 30 + ((i * 7919) % 23); bez[i] = [v, v, v]; }
  const po = Array.from({ length: 10 }, () => h.skut(bez));
  check('odhad v noci až po 10 snímcích', po.indexOf('false true') + ' ' + po[8], '9 true true');
  h.skut('22. 22:01'); h.skut('22. 22:01');
  check('naučený noční odjezd VW hned po 2 snímcích', h.skut('24. 20:54') + ' | ' + h.skut('24. 20:54'), 'true true | false true');
}
{
  const h = build(true);
  h.skut('23. 9:18');
  const chyby = V.filter((v, i) => { const x = h.api.parkRozpoznej(mriz(v), V.filter((_, j) => j !== i));
    return (x.vw.stoji !== null && x.vw.stoji !== v.vw) || (x.bmw.stoji !== null && x.bmw.stoji !== v.bmw); });
  const jiste = V.filter((v, i) => { const x = h.api.parkRozpoznej(mriz(v), V.filter((_, j) => j !== i)); return x.vw.stoji === v.vw && x.bmw.stoji === v.bmw; });
  check('každý skutečný snímek proti ostatním: 0 chyb', chyby.map(v => v.co).join(', '), '');
  check('  a jistě aspoň 24 z 27', V.length + ' ' + (jiste.length >= 24), '27 true');
  // 23. 12. večer stálo VW o políčko výš → bez posunu vzorků „odjelo"
  const vc = V.filter(v => !/^23. (16:22|22:03)/.test(v.co));
  check('VW zaparkované o kus jinde v noci není „odjelo"', h.api.parkRozpoznej(vzor('23. 22:03'), vc).vw.stoji !== false, true);
  // Prázdné místo ve dne proti nočním vzorkům (jen „stojí") = odhad „odjelo", ne „stojí"
  check('prázdné místo se za posunuté VW nepovažuje', h.api.parkRozpoznej(vzor('23. 10:20'), V.filter(v => !/^23. 9:47/.test(v.co) || v.vw)).vw.stoji !== true, true);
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

nadpis('5) Export k úpravě rozpoznávání');
{
  const h = build(true);
  h.foto(false, false, 1, 'nic'); h.foto(true, true, 1, 'obe');
  h.skut('23. 10:20'); h.skut('23. 10:20');   // odjezd → změna do historie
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
