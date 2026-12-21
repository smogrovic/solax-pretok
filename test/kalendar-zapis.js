// Ověření: přidání a smazání události z appky do iCloudu (CalDAV) — proti malému
// umělému serveru, který si soubory opravdu drží. Hlídá hlavně to, že se nikdy
// nesmaže víc, než člověk chtěl (jeden výskyt opakované události ≠ celá řada).
const { between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('kalendář – zápis');
const H = 3600000, DEN = 86400000;
const CODE = between('// ---------- Kalendář z iCloudu (CalDAV) ----------', '// ---------- Nuki zámek ----------');
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\r/g, '&#13;').replace(/&#13;/g, '');

function build({ jenCteni = false } = {}) {
  process.env.DUTY_ICS_URL = '';
  process.env.ICLOUD_APPLE_ID = 'nekdo@icloud.com';
  process.env.ICLOUD_APP_PASSWORD = 'abcd-efgh-ijkl-mnop';
  const soubory = new Map(), dotazy = [], routy = {}, problemy = [], log = [];
  let verze = 1;
  const od = (body, status = 200) => ({ ok: status < 300, status, text: async () => body });
  const kalXml = (cesta, nazev) => `<response><href>${cesta}</href><propstat><prop><displayname>${nazev}</displayname><resourcetype><collection/><calendar xmlns="urn:x"/></resourcetype></prop></propstat></response>`;
  const fetch = async (url, o) => {
    const u = String(url), cesta = u.replace(/^https?:\/\/[^/]+/, '');
    dotazy.push({ m: o.method, url: u, body: o.body, h: o.headers });
    if (o.method === 'PROPFIND') {
      if (/current-user-principal/.test(o.body)) return od('<current-user-principal><href>/1/principal/</href></current-user-principal>');
      if (/calendar-home-set/.test(o.body)) return od('<calendar-home-set><href>/1/calendars/</href></calendar-home-set>');
      return od('<multistatus>' + kalXml('/1/calendars/lukas/', 'Lukáš') + kalXml('/1/calendars/flying/', 'Flying') + '</multistatus>');
    }
    if (o.method === 'REPORT') {
      if (/<c:expand/.test(o.body)) return od('', 400);       // server bez expandu
      return od('<multistatus>' + [...soubory].filter(([k]) => k.startsWith(cesta))
        .map(([k, s]) => `<response><href>${k}</href><propstat><prop><getetag>"${s.v}"</getetag><calendar-data>${esc(s.t)}</calendar-data></prop></propstat></response>`).join('') + '</multistatus>');
    }
    const s = soubory.get(cesta);
    if (o.method === 'GET') return s ? od(s.t) : od('', 404);
    if (jenCteni) return od('forbidden', 403);
    if (o.headers['If-Match'] && (!s || o.headers['If-Match'] !== `"${s.v}"`)) return od('', 412);
    if (o.method === 'PUT') { soubory.set(cesta, { t: o.body, v: ++verze }); return od('', 201); }
    if (o.method === 'DELETE') { soubory.delete(cesta); return od('', 204); }
  };
  const state = { calendar: { days: [], fetchedAt: null, error: null } };
  const api = new Function('state', 'app', 'requireAuth', 'addLog', 'broadcast', 'scheduleEvery', 'pragueDateString', 'fetch', 'Buffer', 'problem', 'problemOk',
    CODE + '\n; return { kalNovaUdalost, kalIcs, icsVynech, icsUdalosti, kalZacatek, kalDenOd, zonaNaMs, pollKalendar, icsCas };')(
    state, { get() {}, post: (c, f) => { routy[c] = f; } }, () => true, t => log.push(t), () => {}, () => {},
    at => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(at === undefined ? new Date() : new Date(at)),
    fetch, Buffer, (k, i) => problemy.push(i), () => {});
  const volej = async (cesta, body) => {
    let kod = 200, out = null;
    await routy[cesta]({ body }, { status(c) { kod = c; return this; }, json(j) { out = j; } });
    return { kod, ...out };
  };
  const denS = i => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date(api.kalDenOd(api.kalZacatek(), i) + 12 * H));
  const vse = () => { const m = new Map(); for (const d of state.calendar.days) for (const u of d.udalosti) m.set(u.uid + u.od, u); return [...m.values()].sort((a, b) => a.od - b.od); };
  return { api, state, soubory, dotazy, volej, denS, vse, problemy, log };
}
const smaz = (h, u, rozsah) => h.volej('/api/calendar/smazat', { uid: u.uid, kalendar: u.puvod || u.kalendar, od: u.od, do: u.do, vyskyt: u.vyskyt, rozsah });

(async () => {
  nadpis('1) Kontrola vstupu');
  {
    const n = build().api.kalNovaUdalost;
    const z = { nazev: 'X', od: '2026-12-24T18:00', do: '2026-12-24T19:00' };
    check('v pořádku', n(z).chyba, undefined);
    check('bez názvu', n({ ...z, nazev: '  ' }).chyba, 'Chybí název.');
    check('konec před začátkem', n({ ...z, do: '2026-12-24T17:00' }).chyba, 'Konec musí být po začátku.');
    check('31. února', n({ ...z, od: '2026-02-31T10:00' }).chyba, 'Neplatné datum nebo čas.');
    check('cizí opakování', n({ ...z, opakovani: 'constructor' }).chyba, 'Neznámé opakování.');
    check('celý den: tentýž den stačí', n({ nazev: 'X', celodenni: true, od: '2026-12-24', do: '2026-12-24' }).chyba, undefined);
  }

  nadpis('2) Zápis ICS');
  {
    const h = build().api;
    const t = h.kalIcs(h.kalNovaUdalost({ nazev: 'Večeře; u babičky, všichni', misto: 'Praha', poznamka: 'a\nb\r\nEND:VEVENT', od: '2026-07-24T18:00', do: '2026-07-24T19:30',
      opakovani: 'tydne', upozorneni: '60' }), 'u1');
    const e = h.icsUdalosti(t);
    check('jedna událost, UID události (ne upozornění)', e.length + e[0].UID.hodnota, '1u1');
    check('pražský čas i v létě', h.icsCas(e[0].DTSTART).ms, Date.UTC(2026, 6, 24, 16));
    check('nový řádek v poznámce nic nevloží', /^END:VEVENT\r?$/gm.exec(t) && t.match(/^END:VEVENT/gm).length, 1);
    check('řádky do 75 bajtů', t.split('\r\n').every(r => Buffer.byteLength(r) <= 75), true);
    check('upozornění', t.includes('TRIGGER:-PT1H'), true);
    const c = h.icsUdalosti(h.kalIcs(h.kalNovaUdalost({ nazev: 'D', celodenni: true, od: '2026-12-30', do: '2026-12-31' }), 'u2'))[0];
    check('celodenní: konec den po', c.DTSTART.hodnota + '-' + c.DTEND.hodnota, '20261230-20270101');
  }

  nadpis('3) Přidání přes appku');
  {
    const h = build();
    const r = await h.volej('/api/calendar/udalost', { nazev: 'Zubař; Benešov', misto: 'Náměstí 1', kalendar: 'Flying', od: h.denS(1) + 'T09:00', do: h.denS(1) + 'T10:00' });
    check('uložilo se', r.ok, true);
    const put = h.dotazy.find(d => d.m === 'PUT');
    check('  do vybraného kalendáře a bez přepsání cizího', /\/flying\/smghome-[\w-]+\.ics$/.test(put.url) + ' ' + put.h['If-None-Match'], 'true *');
    const u = h.vse()[0];
    check('  hned vidět v appce (sloupec Lukáš)', [u.nazev, u.misto, u.kalendar, u.puvod].join('|'), 'Zubař; Benešov|Náměstí 1|Lukáš|Flying');
    check('  není mimo okno', r.mimoOkno, false);
    check('za dva týdny: mimo okno', (await h.volej('/api/calendar/udalost', { nazev: 'Pak', kalendar: 'Lukáš', od: h.denS(20) + 'T09:00', do: h.denS(20) + 'T10:00' })).mimoOkno, true);
    check('neznámý kalendář', (await h.volej('/api/calendar/udalost', { nazev: 'X', kalendar: 'Cizí', od: h.denS(1) + 'T09:00', do: h.denS(1) + 'T10:00' })).kod, 400);
  }

  nadpis('4) Mazání');
  for (const [popis, extra] of [['s časem', {}], ['celodenní', { celodenni: true }]]) {
    const h = build();
    const cas = (i, hh) => h.denS(i) + (extra.celodenni ? '' : `T${hh}:00`);
    await h.volej('/api/calendar/udalost', { nazev: 'Denně', kalendar: 'Lukáš', opakovani: 'denne', od: cas(1, '09'), do: cas(1, '10'), ...extra });
    await h.volej('/api/calendar/udalost', { nazev: 'Jiná', kalendar: 'Lukáš', od: h.denS(2) + 'T12:00', do: h.denS(2) + 'T13:00' });
    const pred = h.vse().filter(u => u.nazev === 'Denně');
    const obet = pred[3];
    check(`${popis}: řada je označená jako opakovaná`, pred.every(u => u.opakovana) && !h.vse().find(u => u.nazev === 'Jiná').opakovana, true);
    const r = await smaz(h, obet, 'tato');
    const po = h.vse().filter(u => u.nazev === 'Denně');
    check('  jen tento výskyt: zmizí právě jeden', r.ok + ' ' + (pred.length - po.length) + ' ' + po.some(u => u.od === obet.od), 'true 1 false');
    await smaz(h, po[0], 'vsechny');
    check('  celá řada: zmizí, jiná událost zůstane', h.vse().map(u => u.nazev).join(), 'Jiná');
    await smaz(h, h.vse()[0], 'tato');
    check('  jednorázová se smaže', h.soubory.size, 0);
  }

  nadpis('5) Přesunutý výskyt, stará verze, jen pro čtení');
  {
    const h = build();
    const d = h.denS(1).replace(/-/g, ''), d2 = h.denS(2).replace(/-/g, '');
    h.soubory.set('/1/calendars/lukas/a.ics', { v: 1, t: ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:r', `DTSTART;TZID=Europe/Prague:${d}T080000`, `DTEND;TZID=Europe/Prague:${d}T090000`, 'RRULE:FREQ=DAILY', 'SUMMARY:Řada', 'BEGIN:VALARM', 'UID:alarm', 'END:VALARM', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:r', `RECURRENCE-ID;TZID=Europe/Prague:${d2}T080000`, `DTSTART;TZID=Europe/Prague:${d2}T150000`, `DTEND;TZID=Europe/Prague:${d2}T160000`, 'SUMMARY:Posunutá', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n') });
    await h.api.pollKalendar();
    const n = h.vse().length;
    await smaz(h, h.vse().find(u => u.nazev === 'Posunutá'), 'tato');
    check('přesunutý výskyt zmizí a nevrátí se na původní čas', (n - h.vse().length) + ' ' + h.vse().some(u => u.nazev === 'Posunutá'), '1 false');
    const u = h.vse()[0];
    h.soubory.clear();
    check('mezitím smazaná jinde → 404', (await smaz(h, u, 'tato')).kod, 404);
    const c = build({ jenCteni: true });
    const r = await c.volej('/api/calendar/udalost', { nazev: 'X', kalendar: 'Lukáš', od: c.denS(1) + 'T09:00', do: c.denS(1) + 'T10:00' });
    check('jen pro čtení: srozumitelná chyba', r.kod + ' ' + /jen pro čtení/.test(r.error), '502 true');
    check('  a záznam v logu problémů', c.problemy[0].http, 403);
  }

  nadpis('6) Smazaná cesta do práce se nevrátí');
  {
    const h = build();
    await h.volej('/api/calendar/udalost', { nazev: '1234 PRG-FCO', kalendar: 'Flying', od: h.denS(3) + 'T10:00', do: h.denS(3) + 'T14:00' });
    await h.api.pollKalendar();
    const cesta = h.vse().find(u => u.cesta);
    check('appka cestu zapsala', !!cesta, true);
    await smaz(h, cesta, 'tato');
    await h.api.pollKalendar();
    check('po smazání a dalším stažení není', h.vse().some(u => u.cesta), false);
    check('  služba zůstala', h.vse().map(u => u.nazev).join(), '1234 PRG-FCO');
  }
  konec();
})().catch(e => { console.log('CHYBA', e); process.exit(1); });
