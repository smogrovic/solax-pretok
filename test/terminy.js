// Ověření: stránka Termíny — výchozí data (bez VIN a SPZ, repo je veřejné),
// kontrola dat z appky, posun opakovaných termínů, upozornění 14 dní předem
// a v den termínu (jen přes den, každé jednou) a obnova ze zálohy.
const { between, fn, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('termíny');

const CODE = fn('function pragueTime(at) {') + '\n' + fn('function pragueDateString(at) {') + '\n'
  + between('// ---------- Termíny (auta, motorka, pes, očkování…) ----------', '// ---------- Nákupní seznam ----------');

function build() {
  const h = { state: {}, routy: {}, push: [], log: [], zpravy: [], ulozeni: 0, plan: [] };
  h.api = new Function('state', 'app', 'sendPushToAll', 'addLog', 'broadcast', 'storeUlozBrzy', 'scheduleEvery', 'requireAuth',
    CODE + '\n; return { terminyVychozi, terminyData, terminyPayload, terminyOver, terminyDni, terminyPosun, terminyKontrola, TERMINY_PREDEM_DNI };'
  )(h.state, { post: (c, f) => { h.routy[c] = f; } }, (a, b) => h.push.push(a + ' — ' + b), t => h.log.push(t),
    (typ, d) => h.zpravy.push({ typ, d }), () => { h.ulozeni++; }, (f, ms) => h.plan.push(ms), () => true);
  h.volej = (cesta, body = {}, params = {}) => {
    let out = null;
    const res = { status(s) { this.s = s; return this; }, json(j) { out = { s: this.s || 200, ...j }; return this; } };
    h.routy[cesta]({ body, params }, res);
    return out;
  };
  return h;
}
// Poledne v Praze daného dne (zima UTC+1)
const poledne = (r, m, d) => Date.UTC(r, m - 1, d, 11);

nadpis('1) Výchozí data');
{
  const h = build();
  const t = h.api.terminyData();
  check('pět karet: dvě auta, motorka, pes, naše očkování', t.karty.map(k => k.id).join(','), 'vw,i5,gs,eso,ockovani');
  const i5 = t.karty.find(k => k.id === 'i5');
  check('i5: STK a pojištění, bez oleje a známky', i5.terminy.map(x => x.nazev).join(','), 'STK,Pojištění');
  check('STK VW', t.karty[0].terminy.find(x => x.nazev === 'STK').datum, '2028-01-29');
  check('Nobivac každý rok', t.karty.find(k => k.id === 'eso').terminy[1].opakovani, 12);
  const vse = JSON.stringify(t);
  // Repo je veřejné: žádné VIN (17 znaků), SPZ ani číslo karty
  check('žádné VIN ve výchozích datech', /\b[A-HJ-NPR-Z0-9]{17}\b/.test(vse), false);
  check('žádná SPZ', /\b\d[A-Z]{1,2}\d?\s?\d{3,4}\b/.test(vse), false);
  {
    process.env.I5_VIN = 'WBA00000000000000';
    const hv = build();
    check('VIN i5 z Renderu do údajů (jde kopírovat)', /^VIN: WBA00000000000000$/m.test(hv.api.terminyData().karty.find(k => k.id === 'i5').udaje), true);
    delete process.env.I5_VIN;
  }
  check('výchozí data se ověřením nezmění', JSON.stringify(h.api.terminyOver(t.karty).karty), JSON.stringify(t.karty));
  check('kontrola běží hodinově', h.plan[0], 3600000);
  const ock = t.karty.find(k => k.id === 'ockovani');
  check('očkování má pododdíly Lukáš, Zuzka, Miky, Elenka', ock.skupiny.join(','), 'Lukáš,Zuzka,Miky,Elenka');
  check('  tetanus je Lukášův', ock.terminy[0].skupina, 'Lukáš');
  // Karta ze zálohy z doby před pododdíly se doplní
  const h2 = build();
  h2.state.terminy = { karty: [{ id: 'ockovani', nazev: 'Naše očkování', ikona: '💉', udaje: '',
    terminy: [{ id: 'my-tetanus', nazev: 'Tetanus', datum: '2037-02-01', opakovani: 0, pozn: '' }] }], upozorneno: {} };
  const m = h2.api.terminyData().karty[0];
  check('stará karta dostane pododdíly i Lukášův tetanus', m.skupiny.length + ' ' + m.terminy[0].skupina, '4 Lukáš');
  m.skupiny = ['Zuzka'];
  check('  ale jen jednou (úpravy zůstanou)', h2.api.terminyData().karty[0].skupiny.join(), 'Zuzka');
}

nadpis('2) Kontrola dat z appky');
{
  const h = build();
  const k = [{ nazev: 'Auto', terminy: [{ nazev: 'STK', datum: '2027-02-30' }] }];
  check('nesmyslné datum odmítne', /Špatné datum/.test(h.api.terminyOver(k).chyba), true);
  check('karta bez názvu', h.api.terminyOver([{ nazev: ' ' }]).chyba, 'Karta musí mít název.');
  check('nejsou karty', h.api.terminyOver(null).chyba, 'Chybí karty.');
  const o = h.api.terminyOver([{ nazev: 'Pes', terminy: [{ nazev: 'Vzteklina', datum: '' }, { nazev: 'X', datum: '2027-01-01', opakovani: 12 }] }]);
  check('prázdné datum = bez data, chybějící id se doplní', o.karty[0].terminy[0].datum + ' ' + /^t/.test(o.karty[0].terminy[0].id) + ' ' + /^k/.test(o.karty[0].id), 'null true true');
  const sk = h.api.terminyOver([{ nazev: 'Očkování', skupiny: [' Zuzka ', '', 'Zuzka', 'Miky'], terminy: [{ nazev: 'Tetanus', skupina: 'Miky' }, { nazev: 'X', skupina: '' }] }]).karty[0];
  check('pododdíly: bez prázdných a dvojic', sk.skupiny.join(','), 'Zuzka,Miky');
  check('  termín si pododdíl nese, prázdný ne', sk.terminy[0].skupina + ' ' + ('skupina' in sk.terminy[1]), 'Miky false');
  check('karta bez pododdílů je nemá', 'skupiny' in h.api.terminyOver([{ nazev: 'A' }]).karty[0], false);
  check('špatné opakování', /opakování/.test(h.api.terminyOver([{ nazev: 'A', terminy: [{ nazev: 'B', opakovani: -1 }] }]).chyba), true);
  const dvojite = h.api.terminyOver([{ id: 'a', nazev: 'A', terminy: [{ id: 'a', nazev: 'B' }] }]);
  check('duplicitní id se přečísluje', dvojite.karty[0].terminy[0].id !== 'a', true);
  const r = h.volej('/api/terminy', { karty: [{ nazev: 'Chata', ikona: '🏠', udaje: 'Revize kotle', terminy: [{ nazev: 'Revize', datum: '2027-03-01' }] }] });
  check('uložení: odpověď, broadcast, záloha', r.ok + ' ' + h.zpravy[0].typ + ' ' + h.ulozeni, 'true terminy 1');
  check('  karta uložená', h.state.terminy.karty[0].nazev, 'Chata');
  check('vadná data → 400', h.volej('/api/terminy', { karty: 'x' }).s, 400);
}

nadpis('3) Posun a hotovo u opakovaných');
{
  const h = build();
  check('rok dopředu', h.api.terminyPosun('2027-05-22', 12), '2028-05-22');
  check('31. 1. + měsíc = konec února', h.api.terminyPosun('2027-01-31', 1), '2027-02-28');
  check('29. 2. + rok = 28. 2.', h.api.terminyPosun('2028-02-29', 12), '2029-02-28');
  const r = h.volej('/api/terminy/:id/hotovo', {}, { id: 'eso-nobivac' });
  check('hotovo posune Nobivac o rok', r.ok + ' ' + h.state.terminy.karty.find(k => k.id === 'eso').terminy[1].datum, 'true 2028-05-22');
  check('neopakovaný termín → chce nové datum', h.volej('/api/terminy/:id/hotovo', {}, { id: 'gs-poj' }).s, 400);
  check('neznámý → 404', h.volej('/api/terminy/:id/hotovo', {}, { id: 'nic' }).s, 404);
}

nadpis('3b) Olej: po roce, Hotovo zapíše datum a kilometry');
{
  const h = build();
  const t = h.api.terminyData();
  const olej = id => t.karty.find(k => k.id === id).terminy.find(x => x.id === id + '-olej');
  check('motorka: olej rok od 7. 9. 2026', olej('gs').datum + ' ' + olej('gs').opakovani, '2027-09-07 12');
  check('  starý „servis“ termín je pryč', t.karty.find(k => k.id === 'gs').terminy.some(x => x.id === 'gs-servis'), false);
  check('  „naposledy 7. 9. 2026“ je u oleje, ne v hlavičce', olej('gs').naposledy + ' | ' + /Poslední olej/.test(t.karty.find(k => k.id === 'gs').udaje), '7. 9. 2026 | false');
  check('auto: rok od posledního oleje', olej('vw').datum, '2027-05-20');
  // „Dnes" = 21. 11. 2026 i pro `new Date()` (pragueDateString), ne jen Date.now
  const PuvodniDate = Date;
  const TED = Date.UTC(2026, 10, 21, 11);
  globalThis.Date = class extends PuvodniDate {
    constructor(...a) { super(...(a.length ? a : [TED])); }
    static now() { return TED; }
  };
  const r = h.volej('/api/terminy/:id/hotovo', { km: '12 345' }, { id: 'gs-olej' });
  check('Hotovo s kilometry', r.ok + ' ' + olej('gs').datum, 'true 2027-11-21');
  check('  u oleje se zapíše dnešek a km', olej('gs').naposledy, '21. 11. 2026, 12 345 km');
  check('  ostatní údaje zůstanou', /Servis: každých 10 000 km/.test(t.karty.find(k => k.id === 'gs').udaje), true);
  h.volej('/api/terminy/:id/hotovo', {}, { id: 'vw-olej' });
  check('bez kilometrů jen datum', olej('vw').naposledy, '21. 11. 2026');
  check('  hlavička karty zůstane bez „Poslední olej“', /Poslední olej/.test(t.karty[0].udaje), false);
  check('nesmyslné km → 400', h.volej('/api/terminy/:id/hotovo', { km: 'hodně' }, { id: 'vw-olej' }).s, 400);
  const d = h.volej('/api/terminy/:id/hotovo', { datum: '2030-08-03' }, { id: 'vw-stk' });
  check('nové datum u STK', d.ok + ' ' + t.karty[0].terminy[0].datum, 'true 2030-08-03');
  check('  špatné datum → 400', h.volej('/api/terminy/:id/hotovo', { datum: '2030-02-31' }, { id: 'vw-stk' }).s, 400);
  // Zapomenuté starší datum: zápis i další termín od něj
  const r2 = h.volej('/api/terminy/:id/hotovo', { kdy: '2026-10-01', km: 9000 }, { id: 'vw-olej' });
  check('olej se starším datem', r2.ok + ' ' + olej('vw').datum + ' | ' + olej('vw').naposledy, 'true 2027-10-01 | 1. 10. 2026, 9 000 km');
  check('  budoucí datum → 400', h.volej('/api/terminy/:id/hotovo', { kdy: '2026-11-22' }, { id: 'vw-olej' }).s, 400);
  // STK: první u nového po 4 (moto 6) letech je v datu, pak auto každé 2 roky, moto 4
  const stk = id => t.karty.find(k => k.id === id).terminy.find(x => x.id === id + '-stk');
  check('STK auta: opakuje se po 2 letech', stk('vw').opakovani + ' ' + stk('vw').posledni, '24 Poslední STK');
  check('STK motorky: po 4 letech', stk('gs').opakovani, 48);
  h.volej('/api/terminy/:id/hotovo', { kdy: '2026-11-20' }, { id: 'vw-stk' });
  check('Hotovo STK auta → za 2 roky od data', stk('vw').datum + ' | ' + stk('vw').naposledy, '2028-11-20 | 20. 11. 2026');
  h.volej('/api/terminy/:id/hotovo', {}, { id: 'gs-stk' });
  check('Hotovo STK motorky → za 4 roky', stk('gs').datum, '2030-11-21');
  globalThis.Date = PuvodniDate;
  // Migrace starých uložených dat (bez oleje) — jen jednou
  const h2 = build();
  h2.state.terminy = { upozorneno: {}, karty: [
    { id: 'vw', nazev: 'VW', ikona: '', udaje: 'VIN: X\nPoslední olej: 3. 8. 2026, 97 000 km', terminy: [] },
    { id: 'gs', nazev: 'GS', ikona: '', udaje: 'Poslední olej: 10. 9. 2025, 2 300 km', terminy: [{ id: 'gs-servis', nazev: 'Servis', datum: '2026-09-10', opakovani: 12, pozn: '' }] }] };
  const m = h2.api.terminyData(), gs2 = m.karty.find(k => k.id === 'gs');
  check('migrace: auto dostane olej, „poslední olej“ se z hlavičky přesune k němu', m.karty[0].terminy[0].datum + ' ' + m.karty[0].terminy[0].naposledy + ' | ' + m.karty[0].udaje, '2027-08-03 3. 8. 2026, 97 000 km | VIN: X');
  check('  motorka 7. 9. 2026 místo servisu', gs2.terminy.map(x => x.id + ':' + x.datum + ':' + x.naposledy).join() + ' | ' + gs2.udaje, 'gs-olej:2027-09-07:7. 9. 2026 | ');
  gs2.terminy = [];
  check('  jen jednou (smazaný olej se nevrátí)', h2.api.terminyData().karty.find(k => k.id === 'gs').terminy.length, 0);
  // Obnova ze zálohy si pamatuje, co už se migrovalo
  const h3 = build();
  h3.volej('/api/terminy/restore', { terminy: { karty: [{ id: 'gs', nazev: 'GS', terminy: [] }], upozorneno: {}, migrace: ['olej'] } });
  check('obnova nese migrace — olej se znovu nepřidá', h3.api.terminyData().karty[0].terminy.length, 0);
  // Stará STK (jednorázová) dostane interval
  const h4 = build();
  h4.state.terminy = { upozorneno: {}, migrace: ['olej'], karty: [
    { id: 'vw', nazev: 'VW', ikona: '', udaje: '', terminy: [{ id: 'vw-stk', nazev: 'STK', datum: '2028-08-03', opakovani: 0, pozn: '' }] },
    { id: 'gs', nazev: 'GS', ikona: '', udaje: '', terminy: [{ id: 'gs-stk', nazev: 'STK', datum: '2031-05-01', opakovani: 0, pozn: '' }] }] };
  const m4 = h4.api.terminyData();
  // BMW 420d zmizí i s termíny a upozorněním, i když má jiné id; i5 a motorka zůstanou
  const h6 = build();
  h6.state.terminy = { upozorneno: { 'bmw4-poj|2027-04-20|predem': 1, 'gs-poj|2027-09-03|predem': 1 }, migrace: ['stk', 'olej', 'naposledy', 'i5', 'i5pojisteni'], karty: [
    { id: 'bmw4', nazev: 'Moje auto', ikona: '', udaje: '', terminy: [{ id: 'bmw4-poj', nazev: 'Pojištění', datum: '2027-04-20' }] },
    { id: 'kab', nazev: 'BMW 4 Gran Coupé', ikona: '', udaje: '', terminy: [] }, { id: 'i5', nazev: 'BMW i5', ikona: '', udaje: '', terminy: [] },
    { id: 'gs', nazev: 'BMW R 1300 GS', ikona: '', udaje: '', terminy: [] }] };
  const m6 = h6.api.terminyData();
  check('420d pryč, i5 a motorka zůstanou', m6.karty.map(k => k.id).join() + ' ' + Object.keys(m6.upozorneno).join(), 'i5,gs gs-poj|2027-09-03|predem');
  check('  karta 420d je odložená k opsání', h6.api.terminyPayload().smazane.map(k => k.id).join(), 'bmw4,kab');
  const h7 = build();
  h7.volej('/api/terminy/restore', { terminy: JSON.parse(JSON.stringify(m6)) });
  check('  a přežije restart', h7.api.terminyData().smazane.map(k => k.nazev).join() + ' ' + h7.api.terminyData().karty.length, 'Moje auto,BMW 4 Gran Coupé 2');
  const sm = h7.volej('/api/terminy/smazane/smazat');
  check('  Smazat nadobro: pryč, ostatní zůstane, uloží se', sm.s + ' ' + /Gran|Moje auto/.test(JSON.stringify(h7.state)) + ' ' + sm.terminy.karty.length + ' ' + (h7.ulozeni > 0), '200 false 2 true');
  // Stará data bez oleje i STK: obě migrace (STK už nese zápis, olej se přesto přidá)
  const h5 = build();
  h5.state.terminy = { upozorneno: {}, karty: [
    { id: 'vw', nazev: 'VW', ikona: '', udaje: 'Poslední olej: 20. 5. 2026', terminy: [{ id: 'vw-stk', nazev: 'STK', datum: '2028-01-29', opakovani: 0, pozn: '' }] }] };
  check('obě migrace naráz: STK i olej', h5.api.terminyData().karty[0].terminy.map(x => x.id + ':' + x.datum).join(' '), 'vw-stk:2028-01-29 vw-olej:2027-05-20');
  check('migrace STK: datum zůstane, auto 2 roky, moto 4', m4.karty.filter(k => k.id !== 'i5').map(k => k.terminy[0].datum + '/' + k.terminy[0].opakovani).join(' '), '2028-08-03/24 2031-05-01/48');
  check('  stará data dostanou kartu i5', m4.karty.some(k => k.id === 'i5'), true);
}

nadpis('4) Upozornění');
{
  const h = build();
  h.api.terminyData().karty = [{ id: 'a', nazev: 'BMW 4', terminy: [
    { id: 'stk', nazev: 'STK', datum: '2027-03-15', opakovani: 0, pozn: '' },
    { id: 'poj', nazev: 'Pojištění', datum: '2027-04-20', opakovani: 0, pozn: 'Direct' },
    { id: 'bez', nazev: 'Bez data', datum: null, opakovani: 0, pozn: '' }] }];
  check('dny do termínu', h.api.terminyDni('2027-03-15', poledne(2027, 3, 1)), 14);
  h.api.terminyKontrola(poledne(2027, 2, 28));
  check('15 dní předem ještě nic', h.push.length, 0);
  h.api.terminyKontrola(Date.UTC(2027, 2, 1, 5));   // 6:00 v Praze
  check('v noci a brzy ráno nic', h.push.length, 0);
  h.api.terminyKontrola(poledne(2027, 3, 1));
  check('14 dní předem push', h.push.join(), '📅 BMW 4: STK — Za 14 dní (15. 3. 2027)');
  h.api.terminyKontrola(poledne(2027, 3, 2));
  check('  jen jednou', h.push.length, 1);
  h.api.terminyKontrola(poledne(2027, 3, 15));
  check('v den termínu druhý', h.push[1], '📅 BMW 4: STK — Dnes (15. 3. 2027)');
  h.api.terminyKontrola(poledne(2027, 3, 16));
  check('  a pak už nic', h.push.length, 2);
  // Termín přidaný, když už je blízko / prošlý
  h.api.terminyKontrola(poledne(2027, 4, 19));
  const h3 = build();
  h3.api.terminyData().karty = [{ id: 'o', nazev: 'Očkování', skupiny: ['Miky'], terminy: [{ id: 'm', nazev: 'Tetanus', datum: '2027-03-15', opakovani: 0, pozn: '', skupina: 'Miky' }] }];
  h3.api.terminyKontrola(poledne(2027, 3, 1));
  check('upozornění řekne komu', h3.push[0], '📅 Očkování – Miky: Tetanus — Za 14 dní (15. 3. 2027)');
  check('pojistka zítra (s poznámkou)', h.push[2], '📅 BMW 4: Pojištění — Zítra (20. 4. 2027) · Direct');
  const h2 = build();
  h2.api.terminyData().karty = [{ id: 'm', nazev: 'BMW R 1300 GS', terminy: [{ id: 's', nazev: 'Servis', datum: '2026-09-10', opakovani: 12, pozn: '' }] }];
  h2.api.terminyKontrola(poledne(2026, 11, 21));
  check('prošlý termín ohlásí jednou', h2.push.join(), '📅 BMW R 1300 GS: Servis — Prošlo před 72 dny (10. 9. 2026)');
  h2.api.terminyKontrola(poledne(2026, 11, 22));
  check('  jednou', h2.push.length, 1);
  // Nové datum (obnovená STK) → upozorní se znovu
  h.state.terminy.karty[0].terminy[0].datum = '2029-03-15';
  h.api.terminyKontrola(poledne(2029, 3, 1));
  check('po obnovení nové upozornění', /15\. 3\. 2029/.test(h.push[h.push.length - 1]), true);
}

nadpis('5) Obnova ze zálohy');
{
  const h = build();
  const z = { karty: [{ id: 'x', nazev: 'Z zálohy', udaje: 'VIN: dopsané', terminy: [] }], upozorneno: { 'stk|2027-03-15|predem': 1, '': 'x' } };
  h.volej('/api/terminy/restore', { terminy: z });
  check('obnoví karty i odeslaná upozornění', h.state.terminy.karty[0].nazev + ' ' + Object.keys(h.state.terminy.upozorneno).join(), 'Z zálohy stk|2027-03-15|predem');
  h.volej('/api/terminy', { karty: [{ nazev: 'Nové' }] });
  h.volej('/api/terminy/restore', { terminy: z });
  check('po úpravě v appce záloha nepřepíše', h.state.terminy.karty[0].nazev, 'Nové');
  check('vadná záloha → 400', h.volej('/api/terminy/restore', { terminy: { karty: 5 } }).s, 400);
}

konec();
