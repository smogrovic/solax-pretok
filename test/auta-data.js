// Data z aut k analýze: řada změn všeho, co i5, 420d a VW posílají, bez polohy a VIN;
// záloha a obnova; počty zpráv po dnech.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('data z aut');
const CODE = [fn('function pragueDateString('), fn('function bmwHodnota('), between('// ---------- Data z aut k analýze', '// ---------- Auto BMW (BMW CarData)')].join('\n');
const build = (state = {}) => ({ state, ...new Function('state', CODE + '\n; return { autaZBmw, autaZVw, autaObnov, autaExport };')(state) });
const T = Date.UTC(2026, 11, 24, 8), MIN = 60000;
const p = (value, t, unit) => ({ value, unit, timestamp: new Date(t).toISOString() });
const SOC = 'vehicle.drivetrain.batteryManagement.header';
const rada = (a, nazev) => { const i = a.pole.findIndex(x => x.nazev === nazev); return a.rady.filter(r => r[1] === i).map(r => (r[0] - T) / MIN + ':' + r[2]).join(' '); };

nadpis('BMW');
{
  const h = build();
  h.autaZBmw(true, { [SOC]: p('80', T, '%'), 'vehicle.cabin.door.lock.status': p('SECURED', T), 'vehicle.cabin.infotainment.navigation.currentLocation.latitude': p('49.1', T),
    'vehicle.vin': p('WBYTAJNE', T), 'vehicle.cabin.infotainment.navigation.destinationSet.distance': p('12', T) }, T, 'stream');
  h.autaZBmw(true, { [SOC]: p('80', T + 5 * MIN) }, T + 5 * MIN, 'stream');
  for (const [m, v] of [[20, 79], [23, 78], [28, 77], [31, 76]]) h.autaZBmw(true, { [SOC]: p(String(v), T + m * MIN) }, T + m * MIN, 'stream');
  h.autaZBmw(true, { [SOC]: p('90', T + 2 * MIN) }, T + 40 * MIN, 'dotaz');       // starší údaj z dotazu
  for (const [m, v] of [[32, 'UNLOCKED'], [33, 'SECURED']]) h.autaZBmw(true, { 'vehicle.cabin.door.lock.status': p(v, T + m * MIN) }, T + m * MIN, 'stream');
  h.autaZBmw(false, { 'vehicle.drivetrain.fuelSystem.level': p('55', T, '%') }, T, 'stream');
  const e = h.autaExport();
  check('baterie: jen změny, číslo nejvýš po 10 min', rada(e.i5, 'drivetrain.batteryManagement.header'), '0:80 28:77 31:76');
  check('  zámek každá změna', rada(e.i5, 'cabin.door.lock.status'), '0:SECURED 32:UNLOCKED 33:SECURED');
  check('  jednotka a poslední hodnota', JSON.stringify(e.i5.pole[0]), JSON.stringify({ nazev: 'drivetrain.batteryManagement.header', jednotka: '%', ted: 76, zmereno: T + 31 * MIN }));
  check('poloha, cíl navigace ani VIN nikde', /latitude|navigation|TAJNE|49\.1/.test(JSON.stringify(h.state)), false);
  check('420d zvlášť', rada(e.bmw420, 'drivetrain.fuelSystem.level'), '0:55');
  check('zprávy po dnech: stream a dotaz zvlášť', JSON.stringify(e.zpravyDny), '[{"d":"2026-12-24","i5":8,"i5Dotaz":1,"bmw420":1}]');

  nadpis('Záloha');
  const z = JSON.parse(JSON.stringify(h.state.auta));
  const n = build();
  n.autaZBmw(true, { [SOC]: p('70', T + 90 * MIN) }, T + 90 * MIN, 'stream');      // přišlo dřív než záloha
  n.autaObnov(z);
  n.autaZBmw(true, { [SOC]: p('70', T + 95 * MIN) }, T + 95 * MIN, 'stream');
  check('po nasazení řada pokračuje', rada(n.autaExport().i5, 'drivetrain.batteryManagement.header'), '0:80 28:77 31:76 90:70');
  check('  i počty zpráv', n.autaExport().zpravyDny[0].i5, 10);
  n.autaObnov({ i5: 'nesmysl' });
  check('  vadná záloha nic nesmaže', n.autaExport().i5.rady.length > 3, true);
}

nadpis('VW');
{
  const h = build();
  const stav = (soc, t, dalsi = {}) => ({ soc, palivoPct: 60, km: 64100, nabiji: false, zamek: 'zamčeno', zmerenoV: new Date(t).toISOString(), model: 'Multivan', chyba: null, ...dalsi });
  h.autaZVw(stav(50, T), T + MIN);
  h.autaZVw(stav(50, T), T + 11 * MIN);
  h.autaZVw(stav(58, T + 20 * MIN, { nabiji: true }), T + 21 * MIN);
  const e = h.autaExport().vw;
  check('baterie s časem měření auta', rada(e, 'soc'), '0:50 20:58');
  check('  nabíjení', rada(e, 'nabiji'), '0:false 20:true');
  check('  bez modelu, chyb a času měření', e.pole.map(x => x.nazev).join(), 'soc,palivoPct,km,nabiji,zamek');
  check('  počítají se jen nová data', h.autaExport().zpravyDny[0].vw, 2);
}
konec();
