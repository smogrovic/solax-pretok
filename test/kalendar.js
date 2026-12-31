// Ověření: čtení kalendáře z iCloudu (CalDAV + ICS).
//
// Přihlašovací údaje jsou jen na Renderu, takže napojení naostro se odsud vyzkoušet
// nedá. Zato je celá cesta od odpovědi k seznamu dnů poskládaná z čistých funkcí —
// a právě tam jsou všechny pasti:
//  * ICS láme dlouhé řádky a pokračování začíná mezerou (bez rozbalení zmizí názvy),
//  * prefixy v XML nejsou zaručené (`d:`, `D:`, `A:`, žádný),
//  * opakované události chodí jako JEDNO pravidlo, ne jako dvacet událostí,
//  * čas má tři tvary a v neděli, kdy se mění čas, se posun zóny sám hne.
const { LINES, between, suite } = require('./zdroj');
const { check, nadpis, konec } = suite('kalendář');

const DEN = 86400000, H = 3600000, MIN = 60000;
const CODE = between('// ---------- Kalendář z iCloudu (CalDAV) ----------',
                     '// ---------- Nuki zámek ----------');

function build({ odpovedi = [], duty = '', icloud = false } = {}) {
  // Odkaz na pracovní rozpis čte kód z prostředí (je to klíč, do repozitáře nepatří)
  process.env.DUTY_ICS_URL = duty;
  // Bez údajů k iCloudu se poller ani nerozjede — pro jeho zkoušení se zapnou
  process.env.ICLOUD_APPLE_ID = icloud ? 'nekdo@icloud.com' : '';
  process.env.ICLOUD_APP_PASSWORD = icloud ? 'abcd-efgh-ijkl-mnop' : '';
  const state = { calendar: { days: [], fetchedAt: null, error: null } };
  const dotazy = [];
  const routy = {};
  const api = new Function('state', 'app', 'requireAuth', 'addLog', 'broadcast',
    'scheduleEvery', 'pragueDateString', 'fetch', 'Buffer',
    CODE + '\n; return { xmlTagy, xmlTag, xmlText, maVevent, absUrl, icsRozbal, icsRadek,'
         + ' icsUdalosti, icsCas, zonaNaMs, kalRozvin, kalUdalosti, kalDoDnu, kalSkryta, kalZacatek,'
         + ' calendarPayload, kalStahni, kalDotazTelo, jeKalendarUdalosti, kalObjev,'
         + ' kalSerad, pollKalendar, KAL_PORADI, KAL_DNU, KAL_POLL_MS, cestyPlan, cestySynchronizuj, cestaIcs };'
  )(
    state,
    { get: (cesta, fn) => { routy['GET ' + cesta] = fn; },
      post: (cesta, fn) => { routy['POST ' + cesta] = fn; } },
    () => true,
    () => {},
    () => {},
    () => {},
    at => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(at === undefined ? new Date() : new Date(at)),
    async (url, opts) => {
      dotazy.push({ url: String(url), body: (opts && opts.body) || '', method: opts && opts.method });
      const o = odpovedi.shift();
      if (!o) throw new Error('došly podstrčené odpovědi');
      return { ok: o.ok !== false, status: o.status || 200, text: async () => o.body || '' };
    },
    Buffer
  );
  return { api, state, dotazy, routy };
}

const api = build().api;
const ics = (...radky) => ['BEGIN:VEVENT', ...radky, 'END:VEVENT'].join('\r\n');

nadpis('1) XML nezávisle na prefixu');
for (const [popis, xml] of [
  ['bez prefixu', '<href>/x/</href>'],
  ['malé d:', '<d:href>/x/</d:href>'],
  ['velké D:', '<D:href>/x/</D:href>'],
  ['cizí A:', '<A:href>/x/</A:href>']
]) {
  check(popis, api.xmlText(api.xmlTag(xml, 'href')), '/x/');
}
check('značka s atributy projde taky',
  api.xmlText(api.xmlTag('<d:href xml:lang="cs">/y/</d:href>', 'href')), '/y/');
check('víc značek se najde všech', api.xmlTagy('<href>/a/</href><href>/b/</href>', 'href').length, 2);
// Samouzavírací prvek NENÍ otevírací značka. iCloud jich posílá plno ve 404 bloku
// a dokud se braly jako otevírací, sbíral se obsah až k cizí zavírací značce.
check('prázdná značka se přeskočí',
  api.xmlTagy('<displayname xmlns="DAV:"/><displayname>Family</displayname>', 'displayname').join(','), 'Family');
check('  i bez atributů', api.xmlTagy('<x/><x>A</x>', 'x').join(','), 'A');
check('  a bez skutečné hodnoty nevrátí nic', api.xmlTagy('<x/><y>A</y>', 'x').length, 0);
check('  ani s mezerou před lomítkem', api.xmlTagy('<x />', 'x').length, 0);
check('značka s atributy se pořád najde',
  api.xmlTagy('<displayname xmlns="DAV:">Miki</displayname>', 'displayname').join(','), 'Miki');
check('entity se přeloží', api.xmlText('<x>Ku&amp;cha&#39;</x>'.replace(/<\/?x>/g, '')), "Ku&cha'");
check('VEVENT se pozná z atributu',
  api.maVevent('<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>'), true);
check('  a připomínky se nevezmou',
  api.maVevent('<c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>'), false);
// calendar-home-set vrací absolutní adresu na správný shard — musí se použít ona
check('absolutní adresa se nechá být',
  api.absUrl('https://caldav.icloud.com/', 'https://p61-caldav.icloud.com/123/calendars/'),
  'https://p61-caldav.icloud.com/123/calendars/');
check('relativní se doplní o server',
  api.absUrl('https://p61-caldav.icloud.com/123/', '/123/calendars/'),
  'https://p61-caldav.icloud.com/123/calendars/');

nadpis('1b) Které kolekce jsou kalendář s událostmi');
{
  // Rozhoduje resourcetype. Seznam komponent server vracet NEMUSÍ — a když se na něm
  // trvalo, filtr zahodil všechno a appka hlásila „nenašel jsem žádný kalendář",
  // přestože přihlášení i výpis prošly. Přesně tohle se stalo naostro.
  const resp = (rt, komp) => `<response><href>/x/</href><propstat><prop>`
    + `<resourcetype>${rt}</resourcetype>`
    + (komp === null ? '' : `<C:supported-calendar-component-set>${komp}</C:supported-calendar-component-set>`)
    + `</prop></propstat></response>`;
  const KAL = '<collection/><C:calendar/>';
  check('kalendář bez seznamu komponent projde', api.jeKalendarUdalosti(resp(KAL, null)), true);
  // Takhle to posílá iCloud: bez prefixu, ale s xmlns atributem
  check('  a se skutečným tvarem značky taky',
    api.jeKalendarUdalosti(resp('<collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/>', null)), true);
  check('barva kalendáře se za kalendář nepovažuje',
    api.jeKalendarUdalosti(resp('<collection/><calendar-color xmlns="http://apple.com/ns/ical/"/>', null)), false);
  check('  s VEVENT taky', api.jeKalendarUdalosti(resp(KAL, '<C:comp name="VEVENT"/>')), true);
  check('  a v jednoduchých uvozovkách taky', api.jeKalendarUdalosti(resp(KAL, "<C:comp name='VEVENT'/>")), true);
  check('kalendář jen s úkoly ne', api.jeKalendarUdalosti(resp(KAL, '<C:comp name="VTODO"/>')), false);
  check('obyčejná složka ne', api.jeKalendarUdalosti(resp('<collection/>', null)), false);
  check('schránka pozvánek ne', api.jeKalendarUdalosti(resp('<collection/><C:schedule-inbox/>', null)), false);
  // `\bcalendar\b` by tyhle chytlo — proto se hledá přesná značka
  check('zástupné oprávnění ne', api.jeKalendarUdalosti(resp('<collection/><C:calendar-proxy-read/>', null)), false);
  check('notifikace ne', api.jeKalendarUdalosti(resp('<collection/><CS:notification/>', null)), false);
}

nadpis('1c) Skutečná odpověď z iCloudu');
{
  // TOHLE JE TA DŮLEŽITÁ SADA. Dosavadní kontroly používaly markup, KTERÝ JSEM SI
  // VYMYSLEL — s prefixy (`C:calendar`) a dvojitými uvozovkami. iCloud ale prefixy
  // nepoužívá vůbec: dává na každý prvek `xmlns` atribut a u komponent má jednoduché
  // uvozovky. Kvůli tomu prošly dvě chyby naráz a kalendář nenašel ani jeden
  // kalendář, přestože jich iCloud poslal jedenáct. Fixture je proto opsaná
  // z odpovědi, která přišla doopravdy.
  const odpoved = (href, blok200, blok404) =>
    `<response xmlns="DAV:">\n<href>${href}</href>\n`
    + `<propstat><prop>\n${blok200}\n</prop><status>HTTP/1.1 200 OK</status></propstat>\n`
    + (blok404 ? `<propstat><prop>\n${blok404}\n</prop><status>HTTP/1.1 404 Not Found</status></propstat>\n` : '')
    + `</response>`;
  const KOMP = (...c) => `<supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav">`
    + c.map(x => `<comp name='${x}' xmlns='urn:ietf:params:xml:ns:caldav'/>`).join('')
    + `</supported-calendar-component-set>`;
  const PRAZDNE = `<displayname xmlns="DAV:"/>\n<calendar-color xmlns="http://apple.com/ns/ical/"/>`;
  const kalendar = (href, jmeno, barva) => odpoved(href,
    `<displayname xmlns="DAV:">${jmeno}</displayname>\n`
    + `<resourcetype xmlns="DAV:"><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>\n`
    + KOMP('VEVENT') + `\n<calendar-color xmlns="http://apple.com/ns/ical/">${barva}</calendar-color>`);

  const SEZNAM = `<?xml version="1.0" encoding="UTF-8"?><multistatus xmlns="DAV:">`
    // domovská složka sama
    + odpoved('/282156764/calendars/', `<resourcetype xmlns="DAV:"><collection/></resourcetype>`, PRAZDNE)
    // schránka oznámení — prázdné prvky ve 404 bloku, na kterých se to lámalo
    + odpoved('/282156764/calendars/notification/',
        `<resourcetype xmlns="DAV:"><collection/><notification xmlns="http://calendarserver.org/ns/"/></resourcetype>`,
        `<displayname xmlns="DAV:"/>\n<supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"/>\n`
        + `<calendar-color xmlns="http://apple.com/ns/ical/"/>`)
    // outbox SÁM hlásí, že umí VEVENT — filtr postavený jen na komponentách by ho vzal
    + odpoved('/282156764/calendars/outbox/',
        `<resourcetype xmlns="DAV:"><collection/><schedule-outbox xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>\n`
        + KOMP('VEVENT', 'VTODO'), PRAZDNE)
    + odpoved('/282156764/calendars/inbox/',
        `<resourcetype xmlns="DAV:"><collection/><schedule-inbox xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>\n`
        + KOMP('VEVENT'), PRAZDNE)
    + kalendar('/282156764/calendars/93e2554/', 'Family', '#34AADC')
    + kalendar('/282156764/calendars/59fa298/', 'Miki', '#1D9A57')
    + kalendar('/282156764/calendars/aa11bb2/', 'Elenka', '#CC73E1')
    + kalendar('/282156764/calendars/cc33dd4/', 'Zuzka', '#FF2968')
    + kalendar('/282156764/calendars/ee55ff6/', 'Lukáš', '#8B8B8B')
    // připomínky mají VTODO, ne události
    + odpoved('/282156764/calendars/reminders/',
        `<displayname xmlns="DAV:">Reminders</displayname>\n`
        + `<resourcetype xmlns="DAV:"><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>\n`
        + KOMP('VTODO'))
    + `</multistatus>`;

  const PRINCIPAL = `<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop>`
    + `<current-user-principal xmlns="DAV:"><href xmlns="DAV:">/282156764/principal/</href></current-user-principal>`
    + `</prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
  const HOME = `<multistatus xmlns="DAV:"><response><href>/282156764/principal/</href><propstat><prop>`
    + `<calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav">`
    + `<href xmlns="DAV:">https://p61-caldav.icloud.com/282156764/calendars/</href></calendar-home-set>`
    + `</prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;

  // Přesně ten příznak, který se ukázal naostro: v hlášce o chybějících kalendářích
  // byl mezi názvy kus XML. Prázdný <displayname/> ve 404 bloku se bral jako otevírací
  // značka a posbíral obsah až o několik odpovědí dál.
  const jmena = api.xmlTagy(SEZNAM, 'displayname').map(api.xmlText).filter(Boolean);
  check('názvy se čtou bez přetečení', jmena.join(', '),
    'Family, Miki, Elenka, Zuzka, Lukáš, Reminders');
  check('  a nenese to kus XML', jmena.some(j => /[<>]/.test(j)), false);

  const h = build({ odpovedi: [{ body: PRINCIPAL }, { body: HOME }, { body: SEZNAM }] });
  return h.api.kalObjev().then(kal => {
    check('z jedenácti kolekcí zbudou kalendáře', kal.length, 5);
    check('  a jsou to ty správné', kal.map(k => k.nazev).join(', '), 'Family, Miki, Elenka, Zuzka, Lukáš');
    check('  s adresou na správný shard', kal[0].url, 'https://p61-caldav.icloud.com/282156764/calendars/93e2554/');
    check('  a s barvou', kal[0].barva, '#34AADC');
    // Názvy se nesmí slít přes hranici sousední kolekce — prázdný <displayname/>
    // ve 404 bloku dřív posbíral obsah až o několik odpovědí dál
    check('  název nepřetekl do sousedů', /</.test(kal.map(k => k.nazev).join('')), false);
    check('domovská složka se nebere', kal.some(k => k.url.endsWith('/calendars/')), false);
    check('outbox se nebere, i když hlásí VEVENT', kal.some(k => /outbox/.test(k.url)), false);
    check('inbox taky ne', kal.some(k => /inbox/.test(k.url)), false);
    check('oznámení taky ne', kal.some(k => /notification/.test(k.url)), false);
    check('připomínky s VTODO taky ne', kal.some(k => k.nazev === 'Reminders'), false);
    dalsiB();
  }).catch(err => {
    check('objevení kalendářů nespadlo', err.message, 'nespadnout');
    dalsiB();
  });
}

function dalsiB() {
nadpis('2) Rozbalení zalomených řádků');
{
  // Tohle musí být první krok. Bez něj se z dlouhého názvu stane „Schůzka s panem"
  const text = 'BEGIN:VEVENT\r\nSUMMARY:Schůzka s panem\r\n  Novákem o ploto\r\n\tvé zdi\r\nEND:VEVENT';
  const ev = api.icsUdalosti(text)[0];
  check('dlouhý název se slepí zpátky', ev.SUMMARY.hodnota, 'Schůzka s panem Novákem o plotové zdi');
  check('  a nic se neztratí', /plotové zdi/.test(ev.SUMMARY.hodnota), true);
}
check('escapované čárky a nové řádky',
  api.icsUdalosti(ics('SUMMARY:Nákup: mléko\\, chleba\\nа pak pošta'))[0].SUMMARY.hodnota.includes('\\,'), true);
{
  const ev = api.icsUdalosti(ics('SUMMARY:A\\, B', 'DTSTART:20260914T080000Z'))[0];
  const u = api.kalUdalosti([ics('SUMMARY:A\\, B', 'DTSTART:20260914T080000Z')],
    Date.UTC(2026, 8, 14), Date.UTC(2026, 8, 21));
  check('  a v hotové události už jsou čitelné', u[0].nazev, 'A, B');
}

nadpis('3) Tři tvary času');
{
  const c = api.icsCas({ hodnota: '20260914T140000Z', param: {} });
  check('UTC se bere rovnou', new Date(c.ms).toISOString(), '2026-09-14T14:00:00.000Z');
  check('  a není celodenní', c.celodenni, false);
}
{
  // Září = letní čas, Praha je UTC+2
  const c = api.icsCas({ hodnota: '20260914T160000', param: { TZID: 'Europe/Prague' } });
  check('místní čas se převede', new Date(c.ms).toISOString(), '2026-09-14T14:00:00.000Z');
}
{
  const c = api.icsCas({ hodnota: '20260914', param: { VALUE: 'DATE' } });
  check('celodenní začíná půlnocí v Praze', new Date(c.ms).toISOString(), '2026-09-13T22:00:00.000Z');
  check('  a je označená', c.celodenni, true);
}
{
  // Leden = zimní čas, UTC+1 — kdyby se posun bral natvrdo, tohle spadne
  const c = api.icsCas({ hodnota: '20260114T160000', param: { TZID: 'Europe/Prague' } });
  check('v zimě platí jiný posun', new Date(c.ms).toISOString(), '2026-01-14T15:00:00.000Z');
}
{
  // Neděle 29. 3. 2026 ve 2:00 se posouvá na 3:00 — dvouprůchodový převod to musí trefit
  const pred = api.icsCas({ hodnota: '20260329T010000', param: { TZID: 'Europe/Prague' } });
  const po = api.icsCas({ hodnota: '20260329T040000', param: { TZID: 'Europe/Prague' } });
  check('před změnou času UTC+1', new Date(pred.ms).toISOString(), '2026-03-29T00:00:00.000Z');
  check('po změně času UTC+2', new Date(po.ms).toISOString(), '2026-03-29T02:00:00.000Z');
}
check('nesmyslný čas je null', api.icsCas({ hodnota: 'nesmysl', param: {} }), null);
check('chybějící pole taky', api.icsCas(null), null);

nadpis('4) Opakování');
const OD = Date.UTC(2026, 8, 14), DO = OD + 7 * DEN;   // pondělí 14. 9. 2026
const kolik = (radky) => api.kalUdalosti([ics(...radky)], OD, DO);
{
  const u = kolik(['UID:a', 'SUMMARY:Denně', 'DTSTART:20260914T060000Z', 'DTEND:20260914T063000Z',
                   'RRULE:FREQ=DAILY']);
  check('denní pravidlo dá sedm výskytů', u.length, 7);
}
{
  const u = kolik(['UID:b', 'SUMMARY:Popelnice', 'DTSTART:20260914T060000Z', 'DTEND:20260914T063000Z',
                   'RRULE:FREQ=WEEKLY;INTERVAL=2']);
  check('každý druhý týden jen jednou', u.length, 1);
}
{
  const u = kolik(['UID:c', 'SUMMARY:Kroužek', 'DTSTART:20260914T140000Z', 'DTEND:20260914T150000Z',
                   'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR']);
  check('BYDAY dá tři dny v týdnu', u.length, 3);
  check('  a jsou to po, st, pá',
    u.map(x => new Date(x.od).getUTCDay()).sort().join(','), '1,3,5');
}
{
  const u = kolik(['UID:d', 'SUMMARY:Třikrát', 'DTSTART:20260914T060000Z', 'DTEND:20260914T063000Z',
                   'RRULE:FREQ=DAILY;COUNT=3']);
  check('COUNT omezí počet', u.length, 3);
}
{
  const u = kolik(['UID:e', 'SUMMARY:Do středy', 'DTSTART:20260914T060000Z', 'DTEND:20260914T063000Z',
                   'RRULE:FREQ=DAILY;UNTIL=20260916T235959Z']);
  check('UNTIL ukončí řadu', u.length, 3);
}
{
  const u = kolik(['UID:f', 'SUMMARY:S výjimkou', 'DTSTART:20260914T060000Z', 'DTEND:20260914T063000Z',
                   'RRULE:FREQ=DAILY', 'EXDATE:20260916T060000Z']);
  check('EXDATE vynechá termín', u.length, 6);
  check('  a je to ten správný', u.some(x => x.od === Date.UTC(2026, 8, 16, 6)), false);
}
{
  // Přesunutý jednotlivý výskyt: pravidlo dá pondělí–neděle, ale středa se posunula
  const texty = [
    ics('UID:g', 'SUMMARY:Porada', 'DTSTART:20260914T060000Z', 'DTEND:20260914T063000Z', 'RRULE:FREQ=DAILY'),
    ics('UID:g', 'SUMMARY:Porada (posunutá)', 'RECURRENCE-ID:20260916T060000Z',
        'DTSTART:20260916T100000Z', 'DTEND:20260916T103000Z')
  ];
  const u = api.kalUdalosti(texty, OD, DO);
  check('přesunutý výskyt nahradí původní', u.filter(x => x.od === Date.UTC(2026, 8, 16, 6)).length, 0);
  check('  a objeví se v novém čase', u.some(x => x.od === Date.UTC(2026, 8, 16, 10)), true);
  check('  ostatní dny zůstanou', u.length, 7);
}
{
  const u = kolik(['UID:h', 'SUMMARY:Zrušeno', 'DTSTART:20260915T060000Z', 'STATUS:CANCELLED']);
  check('zrušená událost se nezobrazí', u.length, 0);
}
{
  // Server smí rozvinout opakování sám (expand) — pak chodí instance bez RRULE
  const texty = [
    ics('UID:i', 'SUMMARY:Rozvinuto', 'DTSTART:20260914T060000Z', 'DTEND:20260914T063000Z'),
    ics('UID:i', 'SUMMARY:Rozvinuto', 'DTSTART:20260915T060000Z', 'DTEND:20260915T063000Z')
  ];
  check('hotové instance se berou jak jsou', api.kalUdalosti(texty, OD, DO).length, 2);
}

nadpis('5) Skládání do dnů');
{
  const u = api.kalUdalosti([
    ics('UID:x', 'SUMMARY:Dovolená', 'DTSTART;VALUE=DATE:20260915', 'DTEND;VALUE=DATE:20260918'),
    ics('UID:y', 'SUMMARY:Oběd', 'DTSTART:20260915T100000Z', 'DTEND:20260915T110000Z')
  ], OD, DO);
  const dny = api.kalDoDnu(u, api.kalZacatek(Date.UTC(2026, 8, 14, 12)));
  check('dnů je čtrnáct', dny.length, 14);
  check('první den má datum', dny[0].d, '2026-09-14');
  check('první den je prázdný', dny[0].udalosti.length, 0);
  // Vícedenní událost musí být vidět v každém dotčeném dni, ne jen v den odjezdu
  const sDovolenou = dny.filter(d => d.udalosti.some(x => x.nazev === 'Dovolená')).length;
  check('vícedenní se ukáže ve všech dnech', sDovolenou, 3);
  check('celodenní je v dni první', dny[1].udalosti[0].nazev, 'Dovolená');
  check('  a časovaná za ní', dny[1].udalosti[1].nazev, 'Oběd');
}
{
  check('AVLB, TRNG, CONF, A14 a A28 se neukážou jen u Lukáše', [['Lukáš', 'AVLB'], ['Lukáš', 'avlb 06:00'], ['Lukáš', 'TRNG'], ['Lukáš', 'CONF 9:00'], ['Lukáš', 'A14'], ['Lukáš', 'A28'], ['Lukáš', 'PRG-HRG'], ['Lukáš', 'A140 let'], ['Lukáš', 'CBT'], ['Zuzka', 'AVLB']].map(([kalendar, nazev]) => api.kalSkryta({ kalendar, nazev })).join(), 'true,true,true,true,true,true,false,false,false,false');
  const dny = api.kalDoDnu([], api.kalZacatek(Date.UTC(2026, 8, 14, 12)));
  check('bez událostí jsou dny prázdné', dny.every(d => d.udalosti.length === 0), true);
  check('  ale pořád jich je čtrnáct', dny.length, 14);
}
{
  // Přes konec letního času (25. 10. 2026): dny začínají v pražskou půlnoc, ne po 24 h
  const od = api.kalZacatek(Date.UTC(2026, 9, 20, 10));
  const u = api.kalUdalosti([
    ics('UID:r', 'SUMMARY:Ranní let', 'DTSTART:20261026T070000Z', 'DTEND:20261026T090000Z'),
    ics('UID:p', 'SUMMARY:Pozdní večer', 'DTSTART:20261025T223000Z', 'DTEND:20261025T225500Z')
  ], od, od + 20 * 86400000);
  const dny = api.kalDoDnu(u, od);
  const d26 = dny.find(d => d.d === '2026-10-26');
  check('po změně času začíná den v půlnoc (23:00 UTC)', new Date(d26.od).toISOString(), '2026-10-25T23:00:00.000Z');
  check('  ranní událost 26. 10. je v 26. 10.', d26.udalosti.map(x => x.nazev).join(), 'Ranní let');
  check('  večer 25. 10. (23:30) zůstane v 25. 10.',
    dny.find(d => d.d === '2026-10-25').udalosti.map(x => x.nazev).join(), 'Pozdní večer');
  check('  všech 14 dní má svoje datum', new Set(dny.map(d => d.d)).size, 14);
}
{
  // Uříznutá nebo prázdná odpověď nesmí shodit poller
  check('prázdný text nic nedá', api.kalUdalosti([''], OD, DO).length, 0);
  check('uříznutý blok taky ne', api.kalUdalosti(['BEGIN:VEVENT\r\nSUMMARY:X'], OD, DO).length, 0);
  check('nesmysl taky ne', api.kalUdalosti(['<html>404</html>'], OD, DO).length, 0);
}

nadpis('6) Pojistka kolem „expand"');
{
  // `expand` prosí server, ať opakování rozvine sám. Podporovat ho ale nemusí a nemusí
  // ho ani mlčky přejít — může odmítnout celý dotaz. Bez pojistky by jedna nepodporovaná
  // značka shodila kalendář celý.
  const ODPOVED = '<multistatus><response><calendar-data>BEGIN:VEVENT\r\nUID:z\r\n'
    + 'SUMMARY:Test\r\nDTSTART:20260914T060000Z\r\nEND:VEVENT</calendar-data></response></multistatus>';
  const h = build({ odpovedi: [{ ok: false, status: 403 }, { body: ODPOVED }] });
  // Bez `.catch` by chybějící pojistka sadu shodila výjimkou místo čitelné hlášky
  return h.api.kalStahni({ url: 'https://x/kal/', nazev: 'K' }, 0, 7 * DEN)
    .catch(err => { check('odmítnutý expand se má zkusit znovu bez něj', err.message, 'nespadnout'); return []; })
    .then(texty => {
    check('odmítnutý expand shodí jen ten dotaz', h.dotazy.length, 2);
    check('  první se ptal s expandem', /c:expand/.test((h.dotazy[0] || {}).body || ''), true);
    check('  druhý bez něj', /c:expand/.test((h.dotazy[1] || {}).body || ''), false);
    check('  a data nakonec dorazila', texty.length, 1);
    check('  časové okno zůstalo v obou', /time-range/.test((h.dotazy[1] || {}).body || ''), true);
    dalsi();
  });
}

function dalsi() {
nadpis('6b) Pořadí sloupců');
{
  // Sloupce mají pevné pořadí, ať se nepřehazují podle toho, jak je zrovna vrátil
  // iCloud. Co v seznamu není, jde za ně podle abecedy.
  const h = build();
  const kal = n => ({ nazev: n, url: 'u', barva: null });
  const serazene = h.api.kalSerad(['Elenka', 'Zuzka', 'Flying', 'Family', 'Miki', 'Lukáš', 'Aarón'].map(kal));
  check('sloupce jdou v zadaném pořadí', serazene.slice(0, 5).map(k => k.nazev).join(', '),
    'Family, Lukáš, Zuzka, Miki, Elenka');
  check('  a zbytek abecedně za nimi', serazene.slice(5).map(k => k.nazev).join(', '), 'Aarón, Flying');
  check('pořadí se dá přenastavit zvenčí', h.api.KAL_PORADI.join(','), 'Family,Lukáš,Zuzka,Miki,Elenka');
}
{
  // DutyLog je odpojený: poller na žádný odkaz nechodí, i kdyby DUTY_ICS_URL zůstal
  const zdroj = LINES.join('\n');
  check('DutyLog (DUTY_ICS_URL) kód už nečte', /process\.env\.DUTY_ICS_URL/.test(zdroj), false);
  dalsiC();
}
}

function dalsiC() {
nadpis('6c) Jak často a na požádání');
{
  // Kalendář se stahuje sám dokola. Tlačítko v appce je tatáž práce, jen hned —
  // schválně bez zámku: iPad na zdi bývá zamčený a stahování nic nepřepíná.
  const h = build();
  check('stahuje se po pěti minutách', h.api.KAL_POLL_MS, 5 * 60 * 1000);
  check('appka si umí říct o stažení hned', typeof h.routy['POST /api/calendar/refresh'], 'function');
  const zdroj = LINES.join('\n');
  const CESTA = zdroj.slice(zdroj.indexOf("app.post('/api/calendar/refresh'"),
                            zdroj.indexOf('if (calendarEnabled) scheduleEvery'));
  check('  a zavolá tentýž poller', /await pollKalendar\(\)/.test(CESTA), true);
  check('  a pošle zpátky rovnou data', /calendar: calendarPayload\(\)/.test(CESTA), true);
  check('  zámek si nevynucuje', /requireAuth/.test(CESTA), false);
}

nadpis('6d) Zapojení v polleru');
{
  // kalSerad i stahování rozpisu mají vlastní kontroly výš, ale poller si je musí
  // taky zavolat — jinak by sloupce chodily v pořadí od iCloudu a služby by chyběly.
  const zdroj = LINES.join('\n');
  const POLLER = zdroj.slice(zdroj.indexOf('async function pollKalendar()'),
                             zdroj.indexOf('function calendarPayload()'));
  check('poller kalendáře seřadí', /kalSerad\(await kalObjev\(\)\)/.test(POLLER), true);
  check('  a pošle appce seznam sloupců', /kalendare: kalendare\.map/.test(POLLER), true);
}

dalsiE();
function dalsiE() {
  nadpis('6c) Flying a LPC/OPC se slijí do Lukáše, Zuzka Škola do Zuzky (barvou svého kalendáře)');
  const PRINCIPAL = `<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop>`
    + `<current-user-principal><href>/1/principal/</href></current-user-principal>`
    + `</prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
  const HOME = `<multistatus xmlns="DAV:"><response><href>/1/principal/</href><propstat><prop>`
    + `<calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav">`
    + `<href xmlns="DAV:">https://p1-caldav.icloud.com/1/calendars/</href></calendar-home-set>`
    + `</prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
  const kal = (href, jmeno) => `<response><href>/1/calendars/${href}/</href><propstat><prop>`
    + `<displayname>${jmeno}</displayname><resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>`
    + `<supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="VEVENT"/></supported-calendar-component-set>`
    + `</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
  const SEZNAM = `<multistatus xmlns="DAV:">${kal('lukas', 'Lukáš')}${kal('flying', 'Flying')}${kal('lpc', 'Lpc / OPC')}`
    + `${kal('zuzka', 'Zuzka')}${kal('skola', 'Zuzka Škola')}</multistatus>`;
  const utc = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const udalost = (uid, nazev) => '<multistatus><response><calendar-data>BEGIN:VEVENT\r\nUID:' + uid
    + '\r\nSUMMARY:' + nazev + '\r\nDTSTART:' + utc(Date.now() + 2 * 3600000)
    + '\r\nDTEND:' + utc(Date.now() + 5 * 3600000) + '\r\nEND:VEVENT</calendar-data></response></multistatus>';
  const h = build({ icloud: true, duty: 'https://dutylog/feed',
    odpovedi: [{ body: PRINCIPAL }, { body: HOME }, { body: SEZNAM },
      // Stahuje se v pořadí sloupců: Lukáš, Zuzka, pak ostatní podle abecedy
      { body: udalost('l1', 'Zubař') }, { body: udalost('z1', 'Kadeřník') },
      { body: udalost('f1', 'OK123 PRG-FCO') }, { status: 201 }, { body: udalost('o1', 'LPC/OPC simulátor') },
      { body: udalost('s1', 'Třídní schůzka') }] });
  return h.api.pollKalendar().then(() => {
    const p = h.api.calendarPayload();
    const vse = p.days.flatMap(d => d.udalosti);
    const let_ = vse.find(u => u.uid === 'f1');
    check('Flying, LPC/OPC ani Škola nemají vlastní sloupec', p.kalendare.map(k => k.nazev).sort().join(','), 'Lukáš,Zuzka');
    // V kódu je „LPC/OPC", v iCloudu třeba „Lpc / OPC" — velikost písmen a mezery nevadí
    const lpc = vse.find(u => u.uid === 'o1');
    check('  LPC/OPC je v Lukášově sloupci (i jinak napsaný)', lpc && lpc.kalendar + ' ' + lpc.puvod + ' ' + lpc.zdroj, 'Lukáš Lpc / OPC slouceno');
    check('  let je v Lukášově sloupci', let_ && let_.kalendar, 'Lukáš');
    check('  a ví se, že je z Flying (barva)', let_ && let_.puvod + ' ' + let_.zdroj, 'Flying slouceno');
    const skola = vse.find(u => u.uid === 's1');
    check('Škola je u Zuzky a ví, odkud je', skola && skola.kalendar + ' ' + skola.puvod, 'Zuzka Zuzka Škola');
    const vlastni = vse.find(u => u.uid === 'l1');
    check('vlastní události beze změny', vlastni && vlastni.kalendar + ' ' + vlastni.zdroj + ' ' + vlastni.puvod, 'Lukáš null null');
    const zuz = vse.find(u => u.uid === 'z1');
    check('  i Zuzčiny', zuz && zuz.kalendar + ' ' + zuz.puvod, 'Zuzka null');
    // DutyLog je odpojený — i s nastaveným DUTY_ICS_URL se nic nestahuje
    check('DutyLog se nestahuje, i když je odkaz nastavený', h.dotazy.some(d => /dutylog/.test(d.url || d)), false);
    check('  a payload o rozpisu nic neříká', 'duty' in p, false);
    const cesta = vse.find(u => u.cesta);
    check('před letem z Prahy se zapsala cesta do práce', cesta && cesta.nazev + ' ' + cesta.kalendar, 'Cesta do práce Lukáš');
    check('  1:30 před odletem', cesta && (let_.od - cesta.od) / 60000, 90);
    const put = h.dotazy.find(d => d.method === 'PUT');
    check('  zápisem PUT do kalendáře Flying', put && /\/flying\/smghome-cesta-.+\.ics$/.test(put.url), true);
  }).catch(err => {
    check('oddíl doběhl bez výjimky', err.message, '(nic)');
  }).then(dalsiF);
}
function dalsiF() {

nadpis('7) Bez přihlašovacích údajů');
{
  const h = build();
  check('kalendář je vypnutý', h.api.calendarPayload().enabled, false);
  check('  a dnů je čtrnáct', h.api.calendarPayload().dnu, 14);
  check('  bez dat', h.api.calendarPayload().days.length, 0);
}

nadpis('8) Cesta do práce – kam patří');
{
  const h = build();
  const T = (d, hh, mm = 0) => h.api.zonaNaMs(2026, 12, d, hh, mm, 'Europe/Prague');
  const s = (uid, nazev, d, hh, delka = 3) => ({ uid, nazev, od: T(d, hh), do: T(d, hh) + delka * H, celodenni: false });
  const plan = h.api.cestyPlan([
    s('a', '1234 PRG-HRG', 21, 6, 4.5), s('b', '1235 HRG-PRG', 21, 11, 4.5),   // tam a zpět
    s('c', 'CRM PRG-PRG', 18, 8, 8), s('d', 'CBT', 19, 9, 3),                  // školení, CBT doma
    s('e', '1240 PRG-HRG', 24, 7, 4.5),                                        // odlet na pobyt
    s('f', '1300 HRG-SSH', 27, 9, 2), s('g', '1301 SSH-HRG', 27, 12, 2),       // lety z Egypta
    s('h', 'ATT PRG-PRG', 29, 8, 4), s('i', 'TRI PRG-PRG', 29, 13, 4),         // dvě školení za sebou
    s('j', 'CBT PRG-PRG', 30, 9, 3),
    { ...s('k', 'Dovolená', 31, 0), celodenni: true },
    { uid: 'smghome-cesta-2026-12-31-1', nazev: 'Cesta do práce', od: T(31, 5), do: T(31, 6, 30) }
  ]);
  const popis = plan.map(c => c.pred).join(' | ');
  check('cesty jen před nástupy v Praze', popis, 'CRM PRG-PRG | 1234 PRG-HRG | 1240 PRG-HRG | ATT PRG-PRG');
  check('  1:30 předem', plan.every(c => c.do - c.od === 90 * MIN), true);
  check('  a končí v okamžiku nástupu', plan[1].do, T(21, 6));
  check('  UID podle dne', plan[1].uid, 'smghome-cesta-2026-12-21-1');
  const ics = h.api.cestaIcs(plan[1], T(15, 12));
  check('ICS má název, začátek a konec v UTC', /SUMMARY:Cesta do práce/.test(ics) && /DTSTART:20261221T033000Z/.test(ics) && /DTEND:20261221T050000Z/.test(ics), true);
  check('  a v popisu je, před čím', ics.includes('DESCRIPTION:Před: 1234 PRG-HRG (přidává SMGhome)'), true);
}

dalsiG();
function dalsiG() {
  nadpis('9) Cesta do práce – dorovnání kalendáře');
  const h = build({ icloud: true, odpovedi: [{ status: 201 }, { status: 204 }, { status: 404 }] });
  const ted = Date.now();
  const kal = { url: 'https://p1-caldav.icloud.com/1/calendars/flying/', nazev: 'Flying' };
  const let_ = (uid, od) => ({ uid, nazev: 'OK1 PRG-FCO', od, do: od + 3 * H, celodenni: false });
  const cesta = (uid, od) => ({ uid, nazev: 'Cesta do práce', od, do: od + 90 * MIN, cesta: true });
  const zitra = ted + 30 * H, pozitri = ted + 60 * H;
  const den = ms => h.api.cestyPlan([let_('x', ms)])[0].uid;
  const udalosti = [
    let_('a', zitra),
    cesta(den(zitra), zitra - 90 * MIN),                // sedí — nic
    let_('b', pozitri),
    cesta(den(pozitri), pozitri - 2 * H),               // posunutá služba — přepsat
    cesta('smghome-cesta-2099-01-01-1', ted + 100 * H), // služba zmizela — smazat
    cesta('smghome-cesta-2099-01-02-1', ted + 120 * H), // taky, ale už je pryč (404)
    cesta('smghome-cesta-2000-01-01-1', ted - 5 * H)    // minulost — nechat být
  ];
  return h.api.cestySynchronizuj(kal, udalosti, ted).then(v => {
    check('jeden zápis, dvě mazání', h.dotazy.map(d => d.method).join(','), 'PUT,DELETE,DELETE');
    check('  zápis jde na posunutou cestu', h.dotazy[0].url, kal.url + den(pozitri) + '.ics');
    check('  s novým časem', /DTSTART:/.test(h.dotazy[0].body), true);
    check('výsledek: dvě budoucí cesty a ta minulá', v.length, 3);
    check('  posunutá má nový začátek', v.find(c => c.uid === den(pozitri)).od, pozitri - 90 * MIN);
  }).catch(err => check('oddíl doběhl bez výjimky', err.message, '(nic)'))
    .then(() => {
      konec();
    });
}
}
}
}
