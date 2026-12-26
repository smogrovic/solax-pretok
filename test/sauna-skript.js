// Skript v měřáku sauny (shelly/sauna.js) proti napodobenině Shelly: čas, síť, limit 5 volání.
const fs = require('fs'), path = require('path');
const { suite } = require('./zdroj');
const { check, nadpis, konec } = suite('skript sauny');
const KOD = fs.readFileSync(path.join(__dirname, '..', 'shelly', 'sauna.js'), 'utf8');
function build(o = {}) {
  let t = 0, w = o.w === undefined ? 0 : o.w, cinne = 0, maxCinne = 0, handler = null;
  const casovace = [], fronta = [], log = [], volani = [];
  const odpoved = o.odpoved || (() => ({ code: 200 }));
  const Shelly = {
    getComponentStatus: k => (k === 'sys' ? { uptime: Math.floor(t / 1000) } : w === null ? { total_act_power: null } : { total_act_power: w }),
    addStatusHandler: f => { handler = f; },
    call: (m, p, cb) => {
      if (++cinne > 5) throw new Error('Too many calls in progress');
      maxCinne = Math.max(maxCinne, cinne);
      const kam = p.url.replace('http://192.168.188.', '').replace('/rpc/Switch.', ' ').replace(/\?.*/, '').replace(/https.*/, 'APPKA');
      volani.push({ t, kam });
      const r = odpoved(kam, t);
      fronta.push({ t: t + (r.ms || 40), f: () => { cinne--; if (r.err) cb(null, r.err, 'chyba'); else cb({ code: r.code }, 0, ''); } });
    }
  };
  const D = { now: () => (t < 5000 && o.bezCasu ? t : 1.8e12 + t) };
  new Function('Shelly', 'Timer', 'print', 'Date', KOD)(Shelly, { set: (ms, op, f) => casovace.push({ ms, d: ms, f }) }, x => log.push(x), D);
  return { log, volani, vykon: x => { w = x; }, hlas: () => handler({ component: 'em:0' }), max: () => maxCinne, casovacu: casovace.length,
    bez: ms => { for (const k = t + ms; t < k;) { t += 20;
      for (const q of fronta.splice(0)) if (q.t <= t) q.f(); else fronta.push(q);
      for (const c of casovace) if (t >= c.d) { c.d = t + c.ms; c.f(); } } },
    kolik: k => volani.filter(v => v.kam === k).length, prvni: (k, od = 0) => (volani.find(v => v.kam === k && v.t >= od) || { t: null }).t };
}
nadpis('Zátop');
{
  const h = build(); h.bez(65000);
  check('bez sauny nic nevypíná, jen zkouší spojení', h.kolik('131 Set') + h.kolik('171 Set') + ' ' + (h.kolik('131 GetStatus') > 1), '0 true');
  h.vykon(6200); const od = 65000; h.bez(1000);
  check('obě relé do 0,2 s', [h.prvni('131 Set'), h.prvni('171 Set')].every(x => x - od <= 200), true);
  check('appka až po relé, jednou', h.kolik('APPKA') + ' ' + (h.prvni('APPKA') > h.prvni('171 Set')), '1 true');
  h.bez(10 * 60000); h.vykon(0); h.bez(29 * 60000);
  check('mezi nátopy drží dole', h.log.some(x => /SKONCILA/.test(x)), false);
  h.bez(2 * 60000);
  check('po 30 minutách blokace skončí', h.log.filter(x => /SKONCILA/.test(x)).length, 1);
  const n = h.kolik('131 Set'); h.bez(5 * 60000);
  check('  a dál nevypíná', h.kolik('131 Set'), n);
  h.vykon(6200); h.hlas(); check('další zátop hned z hlášení měřáku', h.kolik('131 Set'), n + 1);
  check('nejvýš 5 volání naráz, 2 časovače', (h.max() <= 5) + ' ' + h.casovacu, 'true 2');
}
nadpis('Potíže');
{
  const h = build({ odpoved: (k, t) => (k === '131 Set' && t < 6000 ? { code: 401 } : { code: 200 }) });
  h.vykon(6000); h.bez(10000);
  check('odmítnutý povel se nehlásí jako vypnuto a zkouší se znovu', h.log.some(x => /BAZEN: 401/.test(x)) + ' ' + (h.kolik('131 Set') >= 4) + ' ' + h.log.some(x => x.startsWith('OFF -> BAZEN')), 'true true true');
  check('  druhé relé to nezdrží', h.kolik('171 Set'), 1);
  const g = build({ odpoved: k => (k === 'APPKA' ? { err: -104, ms: 10000 } : /^131/.test(k) ? { err: -104, ms: 3000 } : { code: 200 }) });
  g.vykon(6000); g.bez(10 * 60000);
  check('relé i appka mimo: limit volání nepřeteče', g.max() <= 5, true);
  check('  appka se zkouší nejvýš po 30 s', g.kolik('APPKA') <= 21, true);
  const c = build({ w: 6000, bezCasu: true }); c.bez(60000); c.vykon(0); c.bez(60000);
  check('skok hodin po výpadku proudu blokaci neukončí', c.log.some(x => /SKONCILA/.test(x)), false);
  const z = build({ w: null }); z.bez(60000);
  check('měřák bez hodnoty nic nespustí', z.kolik('131 Set'), 0);
}
konec();
