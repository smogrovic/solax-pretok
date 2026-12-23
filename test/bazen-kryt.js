// Ověření: rozpoznání zastřešení bazénu z kamery — mřížka barev, učení vzorky,
// rozpoznání i při jiném světle, minuty otevřeno za den a že se snímek neukládá.
const { between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('zastřešení bazénu');
const jpeg = require('jpeg-js');

const CODE = between('// ---------- Bazén: zastřešení z kamery', '// ---------- Závlaha Rain Bird');

// Umělý snímek zahrady: tráva, nebe a uprostřed bazén — otevřený modrý, zavřený šedý.
// `svetlo` násobí jas celého snímku (slunce / zataženo).
function snimek(otevreno, svetlo = 1, lampa = false) {
  const w = 320, h = 180, data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = y < 20 ? [150, 190, 235] : [70, 140, 60];
      // Bazén ve výřezu (vpravo nahoře jako na kameře Zahrada)
      if (x > 150 && x < 260 && y > 30 && y < 70) c = otevreno ? [40, 120, 200] : [150, 150, 150];
      // Rozsvícená lampa vpravo dole — mimo výřez, nesmí nic změnit
      if (lampa && x > 250 && y > 130) c = [255, 255, 255];
      const i = (y * w + x) * 4;
      data[i] = Math.min(255, c[0] * svetlo); data[i + 1] = Math.min(255, c[1] * svetlo); data[i + 2] = Math.min(255, c[2] * svetlo); data[i + 3] = 255;
    }
  }
  return jpeg.encode({ data, width: w, height: h }, 85).data;
}

function build() {
  const h = { state: { bazenDnes: null }, log: [], routy: {}, zajem: new Map() };
  let ted = Date.UTC(2026, 6, 10, 10, 0);
  h.api = new Function('state', 'kamerySeznam', 'kameryZive', 'kameryZajem', 'kameryPoradi', 'kameryProbud',
    'addLog', 'broadcast', 'bazenPayload', 'storeUlozBrzy', 'pragueDateString', 'app', 'requireAuth', 'scheduleEvery',
    'KAMERY_KLIC', 'require', 'Buffer',
    CODE + '\n; return { krytMrizka, krytRozpoznej, krytSnimek, krytVyfot, krytPayload, krytZabal };'
  )(h.state, [{ id: '4', nazev: 'Zahrada' }, { id: '1', nazev: 'Vchod' }], () => true, h.zajem, 0, () => {},
    t => h.log.push(t), () => {}, () => ({}), () => {},
    t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(t),
    { post: (c, f) => { h.routy[c] = f; }, get: () => {} }, () => true, () => {}, '', require, Buffer);
  h.ted = () => ted;
  h.posun = ms => { ted += ms; };
  // Vyfotit + doručit snímek od mostu
  // Most pošle snímek do půl vteřiny (přímo z kamery). Při učení se bere až druhý.
  h.foto = (otevreno, svetlo, stitek = null) => {
    h.api.krytVyfot(stitek, ted);
    ted += 400;
    let ok = h.api.krytSnimek('4', snimek(otevreno, svetlo), ted);
    if (stitek) { ted += 400; ok = h.api.krytSnimek('4', snimek(otevreno, svetlo), ted); }
    return ok;
  };
  return h;
}

nadpis('1) Mřížka a vzorky');
{
  const h = build();
  const m = h.api.krytMrizka(snimek(true));
  check('mřížka 24 × 14', m.length, 336);
  check('  vzorek se uloží úsporně (base64, ~1,3 kB)', h.api.krytZabal(m).length < 1500, true);
  check('bez vzorků nic nerozpozná', h.api.krytRozpoznej(m, []).stav, null);
  check('fotí kameru Zahrada', h.api.krytVyfot(null, h.ted()) && h.zajem.has('4'), true);
  check('cizí snímek (jiná kamera) se nebere', h.api.krytSnimek('1', snimek(true), h.ted()), false);
}

nadpis('2) Učení a rozpoznání při jiném světle');
{
  const h = build();
  h.foto(true, 1, 'otevreno');
  h.foto(false, 1, 'zavreno');
  check('dva vzorky', JSON.stringify(h.api.krytPayload().vzorky), '{"otevreno":1,"zavreno":1}');
  check('  snímek sám se neukládá (jen mřížka)', JSON.stringify(h.state.bazenKrytVzorky).includes('ffd8'), false);
  h.posun(10 * 60000);
  h.foto(true, 0.6);
  check('zatažené otevřené → otevřeno', h.state.bazenKryt.stav, 'otevreno');
  h.posun(10 * 60000);
  h.foto(false, 1.3);
  check('slunné zavřené → zavřeno', h.state.bazenKryt.stav, 'zavreno');
  check('  změna v logu', h.log.some(t => /zastřešení zavřené/.test(t)), true);
  h.posun(10 * 60000);
  h.foto(false, 1, null);
  const pred = h.state.bazenKryt.jistota;
  h.posun(10 * 60000);
  h.foto(false, 1, null);
  h.api.krytVyfot(null, h.ted());
  h.api.krytSnimek('4', snimek(false, 1, true), h.ted());
  check('rozsvícená lampa mimo výřez nic nezmění', h.state.bazenKryt.stav + ' ' + (h.state.bazenKryt.jistota === pred), 'zavreno true');
}

nadpis('2a) Skutečné snímky bazénu (data/kryt-vzorky.json)');
{
  const h = build(), V = require('../data/kryt-vzorky.json');
  const mriz = v => { const b = Buffer.from(v.m, 'base64'), o = []; for (let i = 0; i < b.length; i += 3) o.push([b[i], b[i + 1], b[i + 2]]); return o; };
  const vysl = V.map((v, i) => h.api.krytRozpoznej(mriz(v), V.filter((_, j) => j !== i)).stav);
  check('ve dne všechny správně', V.filter((v, i) => !v.co.includes('23:') && !v.co.includes('22:23') && vysl[i] !== v.stav).map(v => v.co).join(), '');
  check('v noci nikdy opačně', V.filter((v, i) => vysl[i] !== null && vysl[i] !== v.stav).map(v => v.co).join(), '');
  // V noci je naučené jen „zavřeno": jiný obraz = nevíme, ne „otevřeno"
  const jiny = mriz(V[0]).map((_, i) => { const x = 20 + ((i * 7919) % 90); return [x, x, x]; });
  check('noc a neznámý obraz → nevíme', h.api.krytRozpoznej(jiny, V).stav, null);
}

nadpis('2b) Rychlý most a učení z čerstvého snímku');
{
  const h = build();
  // Past z 19. 12.: most poslal snímek do 0,5 s a server ho zahodil → nic se nerozpoznávalo
  h.api.krytVyfot(null, h.ted());
  check('pravidelný snímek za 0,3 s se zpracuje', h.api.krytSnimek('4', snimek(true, 1), h.ted() + 300), true);
  check('  a „naposledy z kamery" se posune', h.state.bazenKryt.kdy, h.ted() + 300);
  h.api.krytVyfot('otevreno', h.ted() + 1000);
  check('učení: první snímek (mohl být na cestě) se nebere', h.api.krytSnimek('4', snimek(false, 1), h.ted() + 1300), false);
  check('  a vzorek z něj nevznikne', (h.state.bazenKrytVzorky || []).length, 0);
  check('pravidelný snímek učení nepřebije', h.api.krytVyfot(null, h.ted() + 1500), true);
  check('  druhý snímek už ano', h.api.krytSnimek('4', snimek(true, 1), h.ted() + 1700), true);
  check('  vzorek je „otevřeno"', h.state.bazenKrytVzorky.map(v => v.stav).join(), 'otevreno');
}

nadpis('2c) Omyl — smazat poslední vzorek');
{
  const h = build();
  const volej = body => {
    let out = null;
    const res = { status(x) { this.s = x; return this; }, json(j) { out = { s: this.s || 200, ...j }; return this; } };
    h.routy['/api/bazen/kryt/uc']({ body }, res);
    return out;
  };
  h.foto(false, 1, 'zavreno');
  h.foto(false, 1, 'otevreno');          // omyl: zavřené označené jako otevřeno
  check('dva vzorky, poslední omylem otevřeno', JSON.stringify(h.api.krytPayload().vzorky), '{"otevreno":1,"zavreno":1}');
  const r = volej({ stav: 'zpet' });
  check('omyl smaže poslední vzorek', r.zruseno + ' ' + JSON.stringify(h.api.krytPayload().vzorky), 'otevreno {"otevreno":0,"zavreno":1}');
  check('  a stav se zapomene', h.state.bazenKryt.stav, null);
  h.api.krytVyfot('otevreno', h.ted());
  check('během čekání omyl zruší focení', volej({ stav: 'zpet' }).zruseno, 'ceka');
  check('  a pozdní snímek už vzorek neudělá', h.api.krytSnimek('4', snimek(true, 1), h.ted() + 500), false);
  check('  vzorků pořád jen jeden', h.state.bazenKrytVzorky.length, 1);
}

nadpis('3) Minuty otevřeno za den');
{
  const h = build();
  h.foto(true, 1, 'otevreno');
  h.foto(false, 1, 'zavreno');
  h.posun(10 * 60000); h.foto(true, 1);       // otevřeno od teď
  h.posun(10 * 60000); h.foto(true, 1);       // +10 min
  h.posun(10 * 60000); h.foto(false, 1);      // +10 min, pak zavřeno
  h.posun(10 * 60000); h.foto(false, 1);
  check('20 minut otevřeno', Math.round(h.state.bazenDnes.otevrenoMin), 20);
  check('  i v payloadu', h.api.krytPayload(h.ted()).dnesMin, 20);
}

konec();
