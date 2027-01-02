# Poznámky pro Clauda

- **Appka se jmenuje SMGhome.** Neříkej jí Solinátor.
- „Solinátor“ je **zařízení u bazénu** (relé `SOLINATOR`, denní rozpočet hodin, boost podle chloru).
  V kódu, logu i v appce se tak jmenuje dál, to se nepřejmenovává.
- Proměnné `SOLINATOR_URL` / `SOLINATOR_KLIC` ve druhé appce (viz `AUTO-NABIJENI.md`) jsou historické
  názvy, nepřejmenovávat.
- Uživateli odpovídej česky.
- **Změny nastavení topení a ohřevu vody** se zapisují do `TOPENI_ZMENY` v `server.js` (jdou s exportem
  `/api/topeni` jako `zmenyNastaveni`). Při analýze nových dat porovnej období před změnou a po ní.
  **Změny programu čerpadla (posun topení, voda, předpověď) zapisuje od 2. 1. 2027 appka sama** (`aquareaZmenaZapis`, `state.aquareaZmeny`, v exportu `auto: true`;
  uložení do půl hodiny po sobě = jedna změna), ručně je nepřipisovat. Ručně jen to, co appka nevidí: křivka na ovladači, rozdělovač, krb a hosté.
- **Data k analýze** (Log/Nastavení, `/api/analyza`): jeden balíček se vším, co server sbírá —
  hodinové záznamy domu (`state.topeni.zaznamy`: topení, pokoje, počasí, bojlery, wallbox, bazén,
  síť, pračka + sušička, sauna), denní řady, měsíce, nahřívání sauny a jednotlivá nabíjení auta
  (`state.wbNabijeni`, od 13. 12. 2026: FVE / NT / VT po hodinách – k analýze, kdy nabíjet), s návodem pro AI. Hlavní
  analýzy jsou topení domu a náběh + spotřeba sauny. Nové měřené veličiny přidávej sem
  (`topeniVzorek`) a popiš je v `analyzaNavod`.
  Jen jeden úplný soubor ke stažení („Stáhnout data“, ~1,5 mil. znaků); zkrácená kopie do schránky zrušená 2. 1. 2027 (přání uživatele), nevracet.
  Číst ho skriptem, ne do kontextu.
- **Pračka a sušička:** Shelly PM Mini Gen3 (`PRACKA_DEVICE_ID`, `SUSICKA_DEVICE_ID`), spotřeba
  z počítadla v měřáku. Ve Spotřebě vlastní sloupec, odečtený ze zbytku domu; historie (sušička od 12/2024, pračka od 1/2025,
  do 13. 12. 2026) je v `data/pracky-historie.json` (export z appky Shelly).
- **Klimatizace – spotřeba** (od 26. 12. 2026, `klimaSpotrebaPoll`): Comfort Cloud `/deviceHistoryData` po dnech (odhad Panasonicu), zpětně od 1/2025,
  `state.klimaSpotreba`, čte se po 3 h. Ve Spotřebě sloupec Klimatizace, odečtený ze zbytku domu (i na kartě „Kam mizí proud“). Všechny 4 jednotky
  jsou na jedné venkovní a každá hlásí celý systém (ověřeno 26. 12. 2026: 5. 8. u všech 21,35 kWh) → platí nejvyšší údaj dne, **nesčítat**. Chyba jde do Logu problémů („Klimatizace — spotřeba“).
- **Domácí baterie:** uživatel ji občas schválně dobije a drží nabitou kvůli balancování; vysoké SOC při odběru ze sítě není závada.
- **Na místě VW občas parkuje jiné auto** a bere se jako VW; detekci nechat (uživatel 26. 12. 2026), není to závada. Data z VW od 24. 12. 2026 stojí, protože je pryč.
- **Televize dětí:** rozvrh řídí appka (Log/Nastavení → Rozvrh televize dětí, server `runTvRozvrh`),
  ne Shelly. **Elenka zatím Shelly nemá — uživatel ho přidá.** Až ho přidá: vyplnit
  `TV_ELENKA_DEVICE_ID` (Render → Environment); relé `tvElenka`, tlačítka na Ovládání a spouštění
  jejího rozvrhu se zapnou samy. Zkontroluj pak i časovače relé (`RELAY_TIMER_DEVICES` v appce),
  kde Elenka zatím není, a že v aplikaci Shelly je plán vypnutý (aktualizace firmwaru zůstává).
- **Na sauně se nic samo nepřeučuje:** vzorec náběhu je pevný (`SAUNA_*` v `server.js`). Když
  analýza v appce napíše „pošli data k přefitování", přefituj ho tady z exportu a konstanty přepiš.
- **Sauna je hotová 2 °C pod cílem** (přání uživatele 28. 12. 2026, `SAUNA_HOTOVO_POD_C` = `HUUM_NAHRATA_C`): odhad, časovač, „Nahřáto“, notifikace, oběhové
  čerpadlo i náběh ve statistice; `prahy.cil` v datech je dál čas na plný cíl. Vzorec prověřen 28. 12. křížovou validací (pauzy kamen, venek, vítr, dojezd podle cíle):
  nic nepomohlo, chybu dělá poslední stupeň pod cílem (0–22 min). Do hotova se plete průměrně o ~5 min.
  **2. 1. 2027 odhad zkrácen o 4 min** (`SAUNA_DOJEZD_MIN` 2 → −2, uživatel schválil): posledních 20 náběhů bylo vždy dřív; chyba teď ~2 min. Při dalších datech ověřit, že není pozdě.
- **Artefakt „Nahřívání sauny“** (claude.ai/artifact/EKy3UCNLu9CqxSkTMoCg56): kdykoli uživatel pošle nová data, doplnit do něj nová saunování (pole `D` v HTML, u změny cíle první cíl) — přání uživatele 6. a 13. 12. 2026, 28. 12. na to upozornil znovu.
- **Kamery a mobilní data:** zrychlovat obnovu kamer jen **doma po domácí síti** (appka jde
  přímo na NAS, `doma === true`). Přes internet (mobil venku, Render) obnovu nikdy nezrychlovat
  ani nezvětšovat snímky — žere to data mobilu a paměť Renderu (mřížka 3 s, celá obrazovka 1 s,
  640 px; stránka Kamery se po 10 min bez dotyku pozastaví). **Pruh kamer v kalendáři iPadu běží
  24/7** (přání uživatele): doma po 1 s, přes internet po 3 s a po 10 min bez dotyku po 30 s,
  žádná pauza ani „Klepni"; po chybě to zkusí sám znovu za 30 s. Doma bere most snímky přímo
  z kamer Hikvision (`kamera` v konfiguraci na NASu; CPU NASu ~7 %, snímek 0,2–0,9 s); bez toho
  by šly ze Surveillance Station (jen klíčové snímky ~15 s, CPU 40–60 %). Změř `kamery-most.js --mereni`.
- **Cesta do práce:** server sám zapisuje do iCloud kalendáře Flying událost „Cesta do práce“ (1:30 před
  nástupem, UID `smghome-cesta-…`, `cestyPlan` / `cestySynchronizuj`). Nástup = první služba bloku
  začínající v Praze (`PRG-XXX`: lety i školení CRM/UPRT/SEC/ATT/TRI… `PRG-PRG`); CBT je doma, lety
  odjinud a zpáteční lety cestu nemají. V appce modře šrafovaně. Vypnout `CESTA_DO_PRACE=0`.
- **BMW i5 a wallbox:** i5 je jediné auto, které appka z BMW CarData sleduje (`state.bmwOauth.vinEv`, hodnoty
  `state.bmwHodnotyEv`, karta `#i5Karta`). Najde se samo (seznam aut po 6 h,
  `bmwAuta`), nebo tlačítkem „Načíst teď“ na kartě i5 (`/api/bmw/nacti`). 22. 12. 2026 už je i5 v My BMW. **VIN nikdy do repa.** Jakmile je i5 napojené, wallbox řídí sekce „Wallbox
  s BMW i5“ (`evTarget`): ručně do dobití na limit nebo odpojení auta (`evRucneHotovo`, i přepnutí přímo na wallboxu; ruční STOP jen do odpojení), zima NT FAST / VT STOP,
  před cestou do práce dopočet, aby bylo auto včas na limitu (NT napřed, co nejpozději, `evPlan`); **počítá se vždy
  do 100 %**, ať stačí zvednout limit v My BMW, ale VT se přibírá jen na to, co chybí do limitu, léto GREEN,
  pod 50 % NT FAST, a když dnešní slunce podle odhadu výroby nestačí, přes den v NT ECO (`evSlunceHlidej`).
  **Kolik se nabije, hlídá auto svým limitem 80 %** (přání uživatele 23. 12. 2026): appka podle procent nevypíná;
  posuvný cíl, 5% rezerva, 60 % při Jsme pryč a tlačítka 100 % jsou zrušené, nevracet. Limit z auta bere `evLimit`
  (`…stateOfCharge.target`; když nechodí, 80 %; v appce „limit v autě“ = opravdu z auta).
  Baterie = poslední údaj z BMW + kWh z historie wallboxu od něj (`evSocOdhad`), jen pro informaci a plán před cestou.
  **Procenta i5 jsou v celé appce jedno číslo** (přání uživatele 1. 1. 2027, bylo 74 / 79 / 77): appka je bere jen z `i5Stav()` (`wbEvData.soc`, dojezd přepočtený), nikdy rovnou z `bmwData.ev.stav.socPct`.
  Dopočet nepřeleze limit v autě. Při nabíjení se server ptá BMW po 15 min (`bmwDotazPo`, nejvýš 35 dotazů denně z 50), protože stream procenta skoro neposílá; z dalších dat ověřit, o kolik se dopočet (účinnost 0,9) v zimě plete.
  Po zvednutí limitu v autě se režim pošle znovu (wallbox po dobití spadne do STOP). Proužek na kartě: 12 h historie + 24 h výhled
  (`evVyhled` = jen kdy se opravdu bude nabíjet, ne rezerva), barvy GREEN zelená, ECO modrá, FAST červená.
  Než upozorní, zkusí to appka sama (`EV_POBIDKY_MS`, od 1. 1. 2027, kdy i5 po VT ve 20:14 stála ve FAST na 0 kW): po 4 min FAST znovu, po 9 min STOP a FAST, po 14 min FAST; je to v Logu.
  „Má nabíjet, ale nebere“ (`evHlidejNenabiji`): 20 min ve FAST pod limitem z auta → push, červeně na kartě, Log problémů (surový
  `hvpmFinishReason` v `kod`; zatím viděno CHARGING_GOAL_REACHED = dobito na limit, END_REQUESTED_BY_DRIVER = ukončil řidič). % na kartě: číslo z auta, dopočet světleji.
  Stránka Auta/Wallbox: i5 a VW v jednom boxu, graf Výkon a režimy je na stránce na 6 h (přání uživatele 1. 1. 2027, značky po hodině), prstem se tam nehýbe; ve velkém okně na 12 h, s „teď“ vpravo, prstem do historie i 24 h dopředu (přání 1. 1. 2027),
  kde je jen odhad režimu (`rezimy`; `makePanChart` okno/dopredu),
  kWh BMW / VW po dnech jsou jen v kartě Nabíjení auta (denní řada obou aut − wallbox = VW).
  **Wallbox nabíjí většinou BMW i5** (od 19. 12. 2026, přepínač VW | i5 zrušen, `evAktivni()` = vždy). **VW na wallboxu** (od 26. 12. 2026, `wbKdo`):
  pozná se podle důkazů (`wbDukaz`, i když stojí doma obě): nad 3,9 kW i5 → kabel v i5 z BMW → VW nabíjí / kabel z mostu + zásuvka VW → kamera (i5 pryč). **Bez jistoty zůstává i5** (přání uživatele; VW často nic nehlásí), z malého výkonu neusuzovat.
  Pozdější důkaz přepíše celé nabíjení i pruh zpětně (`wbPrepis`); do logu jde „Wallbox: na kabelu je …“. BMW hlásí kabel hned jako CONNECTED / DISCONNECTED
  (`body.chargingPort.status`, ověřeno v datech z 23. 12. 2026 22:55 a 23:14). Nabíjení VW: patří mu (kWh, křivka, „Teď doma“, analýza `auto: vw`), v pruhu VW světle modře jako kabel i5 (`wbPluggedVw`), baterie, plán
  a hlídání i5 se ho netýkají. VW bere nejvýš ~3,7 kW.
  VW se nabíjí druhou nabíječkou v zásuvce se Shelly (box „VW — zásuvka", jen Výkon a Stav). Graf
  „Výkon a režimy": modrá čára BMW (wallbox), oranžová VW (`vwZasuvkaHistory`); každé auto jedna barva
  a dva pruhy: nahoře sytě stojí na místě podle kamery (`bmwDoma`, `vwZas`), dole světleji kabel ve wallboxu (`wbPlugged`) /
  zapnutá zásuvka (`vwZasOn`) a Režim. Stará logika wallboxu (okna podle dne) v kódu zůstala, nepoužívá se.
  VIN i5 jen v Render env `I5_VIN` → údaje karty v Termínech.
  Názvy polí baterie (`BMW_EV_SOC`) ověřit, až auto přijede. Fotku i5 pošle uživatel.
- **Režim aplikace:** **Lukáš**, **Zuzka**, Miky, Elenka (na zařízení, `localStorage.rezimApky`).
  Tlačítko Full není — plná appka je Lukáš; uložené „full“ i neznámé se načte jako Lukáš.
  Lukáš a Zuzka jsou plná appka (`rezimApky = 'full'`, profil v `rezimProfil` / `body[data-profil]`):
  Výchozí stránka na telefonu (`VYCHOZI_STRANKA`, přání uživatele 29. 12. 2026): Lukáš Auta/Wallbox, Zuzka Recepty/Nákup; po otevření, po 5 min na pozadí i po 5 min bez doteku.
  iPad (i na výšku a v dětském režimu) se vrací na kalendář, i při běžící sauně (přání uživatele 31. 12. 2026; kroužek sauny ukazuje, za jak dlouho bude nahřátá, `huumDohrati`). Zuzka nevidí v
  Log/Nastavení třídu `.ne-zuzka` (log, záloha, analýza, velikost, kamery, BMW pole, logika, zkratky).
- **Kód pro přihlášení má každý svůj** (přání uživatele 29. 12. 2026, `AUTH_OSOBY`, Log/Nastavení → Přihlášení): Lukáš, Zuzka, Miky, Elenka. Rodič vytvoří
  komukoli, dítě jen sobě (hlídá server). Zařízení se přihlásí pod účtem dané osoby a appka se otevře v jejím režimu, v logu je jméno.
- **Nabíjení k analýze** (`state.wbNabijeni`, od 17. 12. 2026 i podrobnosti jen v `/api/analyza`):
  auto (vw/i5), proc, nabijeloMin, prumW, venkuC, baterieC, rezimyMin, kwhDoBaterie, ucinnost, krivka, podleRezimu (slunce / domácí baterie / síť
  v GREEN, ECO, FAST; v létě vyhodnotit, jak se GREEN a ECO doopravdy chovají).
  Zatím VW; až uživatel napíše, že připojuje i5, zkontrolovat, že se data sbírají pro i5.
- **Bazén k analýze** (od 18. 12. 2026, `/api/analyza` → `bazen`): denní řada `state.bazenDny`
  (zapisuje se o půlnoci v `updateRuntimes`: solinatorMin, filtraceMin, solinatorCilMin,
  solinatorPct, voda/venku min–max) a ruční zápisy `state.bazenZapisy` (pH, Cl, Solinátor %) z karty
  „Voda v bazénu — zápis" na stránce Bazén. Cíl: nastavení Solinátoru podle teploty a používání.
  **Zastřešení z kamery Zahrada** (`krytVyfot` / `krytRozpoznej`): každých 5 min si server řekne
  mostu o snímek, ořízne na výřez s bazénem (`KRYT_VYREZ`, env `BAZEN_VYREZ`) a zmenší na mřížku 24×14 barev (jpeg-js) a porovná hrany s naučenými vzorky (tlačítka
  „Teď je otevřeno/zavřeno" na stránce Bazén). Žádná AI, snímek se neukládá. Minuty otevřeno →
  `bazenDny.otevrenoMin`. Naplno až v létě (v zimě je bazén vypuštěný).
  Bazén má **25 m³** vody (`BAZEN_OBJEM_M3`, v exportu `bazen.objemM3`). Po hodinách v `zaznamy`:
  solinatorZap, filtraceZap, krytOtevreno (podíl hodiny). Úkol do léta: z exportu odvodit potřebné
  minuty Solinátoru podle teploty / otevření / slunce, predikci podle předpovědi počasí a dne v týdnu
  (víkend = déle otevřeno) a dávat doporučení k % Solinátoru a úpravě pH (dávka na objem).
- **Rady a učení k bazénu** (zadání uživatele 31. 12. 2026, `bazenPoZapisu`, `bazenPotreba`, `bazenUpravCas`, `bazenModel`, test/bazen-rady.js; v zimním režimu mlčí): po zápisu pH a Cl
  appka poradí (karta „Voda v bazénu“, `state.bazenRady`) a sama upraví dnešní čas Solinátoru. **% na Solinátoru a pH dělá uživatel** a potvrdí tlačítkem (Nastaveno / Přidáno);
  do potvrzení platí v datech staré %. Úprava času (`solinator.upravaMs`) je v „Jak vyšel čas solinátoru“, v Logu a v `state.bazenUpravy`.
  Model: výroba na plnou hodinu (hodina na 100 %) a úbytek podle teploty vody, venku a hodin otevření; začíná odhadem `BAZEN_VYCHOZI` a z dvojic měření se **učí sám** (na rozdíl od sauny).
  Meze pevné: 1 h, od 8 dvojic 2 h; nad 1 mg/l jen ubírá, nad 2 stojí; měření platí 5 dní. Vše v `/api/analyza` → `bazen` (`rady`, `upravyCasu`, `uceni`). Cíl Cl 0,5–1 (0,8), pH 7,0–7,4.
  Výchozí čísla jsou jen odhad: po prvních ~10 měřeních v létě ověřit `uceni.chyba`. Od uživatele chybí, čím upravuje pH (dávka = běžný granulát 10 g/m³ na 0,1; `BAZEN_PH_G_NA_M3`).
- **VW ze zásuvky** (od 19. 12. 2026): Shelly Plug M Gen3 `VW_ZASUVKA_DEVICE_ID` (70af09fab148), druhá
  nabíječka VW. Měří (`pollPracky` → `state.vwZasuvka`, denní kWh `state.vwZasuvkaDny` z počítadla).
  Příkon se přičítá k autům (`autoW` v `updateRuntimes` → wbDays, hodiny24, měsíce 'wb') a odečítá z domu;
  jednotlivá nabíjení (`wbNabijeni`) zůstávají jen z wallboxu. Karta „VW — nabíjení ze zásuvky" na Auta/Wallbox.
  Pod 10 W (`VW_ZASUVKA_KLID_W`, vlastní spotřeba ~4 W) = 0: nezobrazuje se, nepřičítá ani neodečítá.
  Zásuvka má slabou Wi-Fi (Unusable) — výpadky měření jsou čekané.
- **Shelly cloud po incidentu 17. 12. 2026:** přepínání jde přes API v2 (`/v2/devices/api/set/switch`), starý
  `/device/relay/control` vrací 401. Klíč a adresa serveru se z env čistí (`shellyHost`, trim).
  Čtení stavu: napřed staré `/device/status`; když tvrdí offline nebo selže, rozhodne v2
  `/v2/devices/api/get` (`shellyDopln`, dávka 10 zařízení, nejvýš 1× za minutu). Co řekla obě API, je
  v logu problémů (`shelly-offline:<id>`).
  **Shelly přesunulo účet na jiný server** (22. 12. 2026: 133-eu → 332-eu). Starý server klíč dál bral, ale
  všechno hlásil offline / `device_not_found`. Když vypadnou všechna relé naráz, napřed porovnat adresu
  serveru v aplikaci Shelly s `SHELLY_SERVER_URI` na Renderu.
- **Parkování z kamery** (od 21. 12. 2026, `parkRozpoznej` v `server.js`): kamera s „parkov“ v názvu
  (env `PARK_KAMERA`), každých 30 s snímek (od 24. 12. 2026; změna platí po 2 stejných za sebou; appce a do Upstashe
  se posílá hned jen změna — šetří limity: Render Hobby 5 GB odchozích dat/měsíc, Upstash 10 GB a 500 tis. příkazů) → mřížka 32×18 přes celý záběr, dvě místa jako mnohoúhelníky
  (`PARK_MISTA`, env `PARK_VW` / `PARK_BMW` = „x,y,x,y,…“ v podílech záběru): VW vlevo vpředu (červené pole),
  BMW i5 vpravo vzadu (modré). Každé místo zvlášť kNN „stojí / prázdné“. Učení v Log/Nastavení → **Kamery**
  (tam je i učení zastřešení bazénu): „Ani jedno auto“, „Obě auta“, „Jen VW“, „Jen BMW i5“. Výsledek
  `state.parkovani.vw/.bmw`, hodinově `vwStoji`/`bmwStoji` v `zaznamy`. Poslouží k řízení nabíjení VW ze
  zásuvky (`vwZasRizeni`). Základní vzorky z fotek uživatele jsou v `data/park-vzorky.json` (jen mřížky, vypnout
  `PARK_ZAKLAD=0`), zastřešení v `data/kryt-vzorky.json`. **Od 23. 12. 2026 se neporovnávají barvy, ale hrany**
  (`hranyVektor`, `hranyRozhodni`): den zvlášť od tmy (`parkSvetlo`); „tma“ = černobílý noční obraz i barevný večer pod
  **lampou na pohybové čidlo**, která kameru přepíná tam a zpět; skoro černý snímek při přepínání se zahodí. Stav, který
  pro tmu nikdo nenaučil (VW pryč), se odhadne z „úplně jiného obrazu“ a musí vydržet 10 snímků (~5 min). Totéž platí, dokud má stav jen 1–2 vzorky (`PARK_MALO_VZORKU`). Vzorky VW se zkoušejí i posunuté o ±2 políčka
  (`PARK_POSUN`; auto nestojí vždy stejně), u BMW ne. Cizí auto na místě VW se
  bere jako VW — přání uživatele, nerozlišovat. Nabíjení ze zásuvky =
  VW doma, z wallboxu = i5 doma (`parkPodleNabijeni`). Data z učení kopíruje tlačítko v kartě Kamery
  (`/api/kamery/uceni`, formát v poli `navod`). **Chybí:** VW pryč pod barevnou lampou (černobílá noc bez VW je od 24. 12. 2026), v noci prázdno, bazén otevřený v noci.
- **Log problémů** (Log/Nastavení, `state.problemy`): `problem(klic, { zdroj, zprava, api, http, kod, odpoved })`
  a `problemOk(klic)`, když to zase jde. Chyby z `addLog(…, 'error')` se přidávají samy. Tajné hodnoty
  čistí `problemCisti` — **novou tajnou env proměnnou přidej do `PROBLEM_TAJNE_ENV`**.
  **Hlášky o chybách nepatří na karty** (přání uživatele 22. 12. 2026): karta ukáže jen stav („offline“),
  důvod jde do Logu problémů — nové napojení přidej do `problemyZeStavu`. Ani vysvětlivky pod karty nepsat.
- **Bazén v zimě bez notifikací** (přání uživatele 26. 12. 2026, `bazenTicho`): v zimním režimu jde výpadek měřáků, relé i Solinátoru jen do logu a Logu
  problémů. Co mlčí i po zimě, se ohlásí při jejím konci. Nové pushe o bazénu taky přes `bazenTicho`.
  **Měřák bazén 1 uživatel na zimu vypíná** (1. 1. 2027): v zimním režimu se vůbec nehlídá, není ani v Logu problémů a ve Zdraví zařízení.
- **Výpadek přijde na telefon jen jednou** (přání uživatele 28. 12. 2026, `state.vypadkyHlasene`): přežije nasazení, znovu až po 6 h bezvadného běhu (`VYPADEK_ZNOVU_MS`). Nové pushe o výpadku musí přes to taky.
- **Sběr dat – chyby opravené 22. 12. 2026:** střídač po půlnoci drží včerejší `yieldtoday` (`vyrobaDnes`; staré dny
  opravuje `vyrobaOprava` z hodinových `fveW`), offline pračka hlásila poslední příkon (21. 12. 20 h – 22. 12. 5 h je
  v `zaznamy` falešných 674 W → `topeniW` nízké), podrobnosti nabíjení se při nasazení ztrácely (v exportu až od 22. 12.).
- **Noční nabíjení „ze slunce“** (opraveno 2. 1. 2027, `odberSite`): střídač hlásí po ~5 min, wallbox hned, začátek nabíjení se proto zapsal do FVE (~5 % noční energie, celkem 4,7 kWh od 13. 12.).
  Starší záznamy zůstaly, v analýze brát `pvWh` mezi 17. a 7. hodinou v zimě jako síť.
- **Díry v hodinových datech** do 28. 12. 2026 dělalo každé nasazení (rozběhnutá hodina se zahodila, 26. 12. jich chybí 7); teď ji přenáší `topeniBeziciObnov`.
- **Odchozí data Renderu (Hobby 5 GB/měsíc):** 22. 12. 2026 už 3,5 GB (půl HTTP odpovědi, půl dotazy serveru ven a
  zálohy do Upstashe). Proto: `/api/stream` a stránka jdou gzipem (`sseGzip`, záchrana `?gz=0`), `storeUlozBrzy` jen při
  skutečné změně, data z BMW se ukládají po 5 min. Nové věci neposílat ani neukládat pravidelně beze změny.
- **Auta v Kalendáři/WX (iPad, `renderKalAuta`)** (od 28. 12. 2026, výběr uživatele): BMW i5 a VW v jednom širokém obrazu se šikmým předělem, čísla na fotkách,
  blesk při nabíjení (i5: auto nebo wallbox; VW: auto nebo zásuvka). U VW jsou jen kilometry dojezdu, bez slova nádrž a bez ikonky, čísla zarovnaná doleva k předělu (přání uživatele 1. 1. 2027). Jemné světlo pod koly (síla A) = parkování z kamery: zelené stojí, červené ne, šedé nevíme; stejné je na fotkách na Auta/Wallbox, ale níž, za spodním řádkem textu (`.ob-svetlo`), svislý pruh u boxu je zrušený. Kabel ve wallboxu = zelená zástrčka vedle nadpisu BMW i5 (`#wbKabel`), nic víc.
  Stav nikde nepsat slovy (doma/pryč) — přání uživatele. **Uživatel ještě pošle nové fotky aut** (3:2, BMW předkem doprava, VW doleva; i GS): zakrýt SPZ, WebP, doladit ořez a sílu světla.
  *Teď doma* je v kalendáři iPadu jeden nízký box **pod kalendářem** (`#kalTed`, dlaždice vedle sebe v jednom řádku, každá vždy sedmina šířky, ať se vejde všech sedm), kalendář se o něj zmenší. Lišta se šipkami a datem je zrušená,
  den a datum jsou podkres v mřížce (`.kal-podkres`), listuje se tažením; na dnešek klepnutím na časy vlevo, nebo samo po 2 min klidu (`kalDnesekVrat`; od 18 h je výchozí zítřek, `kalVychoziDen`). Family žlutá, Miki zelená, události AVLB, TRNG, CONF, A14 a A28 u Lukáše se neukazují (`kalSkryta`); kalendář vyplní celý displej, tlačítka (+ Událost…) jsou až pod ním, tahem nahoru — přání uživatele 31. 12. 2026.
  **Okraje kalendáře na iPadu** (1. 1. 2027): stav, který uživatel schválil a chce si pamatovat („Pořád je to ok“), je commit `e8333db`: `.kal-panel` padding-top 1 px, `.kal-den-pohled` − 1 px, `--tabs-drop` 27 px, `.page-tab` padding-bottom 8 px.
  Teď je zkouška ještě těsněji: dole 0, `--tabs-drop` 22 px, záložka dole 5 px. „Vrať okraje“ = vrátit schválený stav. Záložky při 25 px systém pod stavovým řádkem dřív (starý vzhled) rozmazával. Volnější stavy: `ee66273` (3 px, 30 px), úplně původní `01c7287`. Prázdný pruh dole dělal iPadOS nižším oknem, srovnává `vyskaOprav`.
  Vpravo pod auty jsou jen kamery Vchod a Parkování, **nad sebou na šířku** (přání uživatele 29. 12. 2026, kroužky jsou proto nízké), a **kroužky** Výroba FVE (plný 10 kW) a Sauna (`renderKruhy`, výběr uživatele 28. 12. 2026); sauna proto v boxu Teď doma v kalendáři není. Mobil se nemění.
  **Spodní lišta iPadu** (`#kalTed`, přání uživatele 1. 1. 2027): co běží (`tedDoma`), košík, připomínky a krmení psa (`kalUpozorneni`) jsou dlaždice dole **na všech stránkách** přes celou šířku; v kalendáři se zprava plynule zasune, vpravo jsou kroužky FVE a sauna.
  Je připnutá na `body`, stránky pod ní nechávají místo přes `--lista` (`body.ma-listu`). Plovoucí záložky a karta Teď doma na Ovládání jsou už jen na telefonu.
  Přání 1. 1. 2027: Ovládání má automatiku i oběhové čerpadlo vpravo, prostřední sloupec (světla, vysavač, sekačka) se musí vejít bez posouvání; na Žaluziích jsou Obývák a Dětské pokoje stejně vysoké a pruh s pergolou uprostřed mezery nad lištou.
  **Uživatelův iPad je iPad 9 (1080×810, iPadOS 27.3, stavový řádek 32 px)**: rozložení zkoušet i s `OKNO=1080,786` (test/browser-obloha.js), ne jen 1180×820. Světlo terasy stav nehlásí, přepínač ukazuje poslední povel z appky (`blindSpinacPovel`).
- **Notifikace vedou na místo** (28. 12. 2026): každý `sendPushToAll` má `kam` = název stránky (`data-title`) nebo id prvku; `kamOtevri` v appce, hlídá `test/push.js`.
- **Proč to běží** (`noteDuvod`, `state.duvody`, podržení řádku zařízení `procOtevri`): nový způsob přepnutí relé musí předat důvod.
- **Co dům udělá** (`domPlan`, `/api/plan?den=dnes|zitra`, karta na Ovládání): každou novou plánovanou věc přidat i sem. Závlaha tam není (program má ovladač sám).
- **Rychlé otevření appky** (23. 12. 2026): stav z minula je v Cache API `smg-stav` (`stavUloz` / `stavZMinula`, nejvýš den
  starý), ukáže se ztlumeně bez ovládání (`body.stav-z-minula`), živý snapshot ho přepíše; starý stav nic neposílá na
  `/restore`. Server: `Intl.DateTimeFormat` v `pragueTime` / `pragueDateString` se zakládá jen jednou (bylo to 26× pomalejší),
  souhrn topení ve snapshotu nejvýš 5 min starý. Do `snapshot()` nedávat drahé výpočty bez cache.
- **Data z aut k analýze** (od 23. 12. 2026, `/api/analyza` → `auta`, `state.auta`): řada změn všeho, co i5 a VW posílají
  (`autaZBmw`, `autaZVw`; číslo nejvýš po 10 min), počty zpráv po dnech `zpravyDny`; ukládá se v klíči topení jednou za hodinu.
  Poloha, navigace a VIN se nesbírají (`AUTA_NEBRAT`). BMW stream posílá auto samo při změně, dotaz po 3 h; VW most po 3 min, cloud VW dodává asi po 15 min.
- **Mosty na NASu:** VW od 1. 1. 2027 17:02 zase jede (konektor 0.4.0, aktualizace viz AUTA.md; díra v datech 28. 12. – 1. 1.). Vysavač: nový most i přihlášení 1. 1. 2027 hotové,
  zbývá potvrzení od uživatele, že se v appce ukazuje. Pak tenhle bod smazat.
- **Závlaha:** zóna 8 není zapojená, appka ji nikde neukazuje (`ZAVLAHA_NEZAPOJENE`); zóny se nemažou.
- **Semafor „Zaparkované doma“** na kartách VW a i5 (`renderDoma`) z `state.parkovani`; starší než 20 min = nevím.
- **Kalendář – přidání a mazání z appky:** dlouhý stisk (500 ms) do volného místa nebo „+ Událost“ →
  `POST /api/calendar/udalost`, z detailu události `POST /api/calendar/smazat` (`rozsah` tato = EXDATE,
  vsechny = celý soubor). Zapisuje rovnou do iCloudu (CalDAV), časy z formuláře jsou pražské. Děti
  (Miky, Elenka) to nemají. Smazaná cesta do práce se nevrací (`state.cestySmazane`), dokud se služba neposune.
- **VW zásuvka – semafor** zapnuto/vypnuto z `switch:0.output` (`vwZasuvka.zapnuto`).
- **VW zásuvka – spínání** (od 24. 12. 2026, `vwZasRizeni`): zapne s příjezdem VW z kamery, vypne 30 min po odjezdu. Při nejistotě
  zapnuto (bere proud = nevypínat, kamera hodinu slepá = zapnout), vypnutí přepínačem v appce (`/api/vw-zasuvka/set`) se do dalšího příjezdu nepřebíjí. Vypne-li se jinak a VW je doma, zapne se znovu (přání uživatele 1. 1. 2027; důvod z Shelly `source`/`errors` je v Logu; po 3 rychlých vypnutích za 6 h přestane a pošle upozornění),
  povel se opakuje po 3 min do potvrzení, po 30 min push.
- **Spotřeba – vyúčtování a zálohy** (`spVyuctovani` v appce, vstupy `CENIK.i5`, `CENIK.saunaSezona` a změny zálohy `CENIK.zalohyZmeny` (od 1. 1. 2027 6000 Kč) na serveru, od 24. 12. 2026): budoucí měsíce = loňsko
  + i5 (odhad uživatele 2000 km/měs. po 20 kWh/100 km, + 10 % ztráty; jen o podíl, který v loňských datech ještě není) + sauna (zimní spotřeba z naměřených
  měsíců × sezóna, léto 0,5). Auto navíc ze slunce nejvýš 70 % loňského přetoku, zbytek NT. „Doporučená záloha“ = zbytek nákladů / zbývající měsíce,
  „Dlouhodobě“ = celý rok s i5. Po pár měsících porovnat odhad i5 se skutečností (`nabijeni`) a `CENIK.i5` upravit.
- **Pruhy v grafu Výkon a režimy** (`pruhZapis`, opraveno 24. 12. 2026): BMW stojí na místě i podle kabelu ve wallboxu (nejen kamery);
  prvních 10 min po startu serveru se spojí mezera do 25 min, jinak by každé nasazení udělalo v pruhu díru. Nový pruh vždy přes `pruhZapis`.
- **BMW 420d je z appky smazané** (přání uživatele 24. 12. 2026): karta, termíny (`bmw4pryc`), data, fotka i VIN (`bmw420Uklid`). Karta termínů s ručně
  dopsanými údaji je odložená v `state.terminy.smazane`: appka ji ukáže v Termínech, uživatel si ji opíše a smaže tlačítkem „Smazat nadobro“. Zprávy jiných
  aut z účtu BMW se zahazují (`bmwPrijmi`). Připojení a odpojení BMW je na kartě i5. Nevracet.
- **VW nádrž:** litry a dojezd na nádrž jsou dopočet z % (`VW_NADRZ_L` 50 l, plná = `VW_NADRZ_KM` 550 km, údaje uživatele 24. 12. 2026).
- **Vylepšení 25. 12. 2026** (uživatel vybral z návrhů; společný plán spotřebičů a zásah do nabíjení i5 při sauně **odmítl**, nenavrhovat znovu):
  - *Teď doma* (`tedDoma`, nahoře na Ovládání): jen co běží nebo chce pozornost; garáž ze serveru (`garazPayload`, čte se po 5 min).
  - *iPad v noci* (tmavá obrazovka s hodinami) zrušený 28. 12. 2026: ve dne i v noci je stejný, nevracet.
  - *Barvy proudu* jsou v CSS `--slunce`, `--nt`, `--vt` a v JS `BARVA_SLUNCE`, `BARVA_VT`; režimy wallboxu mají svoje.
    *Barvy spotřebičů* jsou jen v `BARVY` na začátku skriptu, pro CSS z nich jsou `--b-topeni`, `--b-voda`, `--b-sit` (paleta 7 „Moře a západ slunce“, výběr uživatele 26. 12. 2026,
    platí v celé appce kromě stránky Auta): topení tmavě modrá, voda světle modrá, bazén a Solinátor zelené, sauna oranžová, pračka fialová, klimatizace žlutá, auta dohromady vínová (`auta`),
    neměřený zbytek šedý, ze sítě ve Spotřebě tmavá. BMW modrá a VW oranžová (Auta i FVE) zůstávají. Výroba FVE žlutooranžová, přetok limetkový, baterie zelená. Tabulka spotřeby si barvy bere
    z `SP_SLOUPCE.barva` (`spBarvySloupcu`), musí sedět s grafy. Jinde barvy spotřebičů nepsat natvrdo.
    *Pořadí ve Spotřebě* (přání uživatele 26. 12. 2026): spotřebiče od nejmenšího nahoře (legenda, pruh, graf po měsících podle součtu 12 měsíců, Kam mizí proud, měsíční shrnutí); tabulka má pevné sloupce.
    *Přehled spotřeby* („Odkud šla spotřeba“) a Bazén po dnech vypadají jako Nabíjení auta: FVE / NT / VT + Kč (`tarifPruh`); `gridNt` mají od 26. 12. 2026 i `usageDays` a `poolDays`, starší dny dopočítá `gridNtDopln`.
  - *Pračka doprala* (`prackyBeh`: konec = 6 min klidu podle příkonu i počítadla), (karta *kdy zapnout pračku* i peníze a teplota v souhrnu Spotřeby zrušené 26. 12. 2026, nevracet),
    týdenní shrnutí (karta i nedělní notifikace) zrušené 26. 12. 2026, nevracet, *měsíční shrnutí* (`mesicShrnuti`, `/api/spotreba/mesic`, zpráva 1. v 9 h), *neobvyklá noční spotřeba* (`nocniSpotreba`: 3 h o 800 W nad obvyklým při stejné teplotě).
  - *Žrouti v domě* (od 25. 12. 2026, `/api/analyza` → `dum`): `dumDny` = dům po dnech minus vše změřené (topení a voda z Comfort Cloudu, bojlery, sauna, pračka, oběh, TV, světla),
    karta „Kam mizí proud v domě“ ve Spotřebě (posledních 14 dní, `dumSouhrn`, `/api/spotreba/dum`),
    `topeniCekanoKwh` = kontrola topení proti teplotě, `state.dum5` = zbytek po 5 min (60 dní, uložený s topením). Z dat 10–12/2026: neměřený zbytek ~23 kWh/den (~700 kWh/měs.),
    nezávisí na teplotě, stálý odběr ~330–500 W, večer 18–20 h o ~1 kW víc. `dumW` v `zaznamy` OBSAHUJE bojlery i saunu. Až bude pár týdnů `dum5`, hledat cykly a skoky.
  - *Rychlost*: stránka jde bez komentářů a v brotli (`appHtmlZmensi`, test/verze.js hlídá stejné tokeny skriptu), fotky aut jsou WebP. SPZ na fotkách zakrytá.
- **Vzhled Obloha** (28. 12. 2026, uživatel vybral z redesignů): od 29. 12. 2026 na všech zařízeních a jediný (přání uživatele, i děti); přepínač je zrušený, nevracet.
  Původní vzhled zbyl jen pro prohlížečové testy (stránka otevřená ze souboru, `file:`; Oblohu tam zapne `?vzhled=obloha`).
  Je to skutečná appka jinak poskládaná: barvy a CSS `[data-vzhled="obloha"]`, rozložení `OB_ROZLOZENI` + `oblohaRozloz` (iPad: jedna stránka ve třech sloupcích, sloupec 3 = celá šířka), hlavní věta
  `oblohaVeta`, barva oblohy stránky `NEBE_STRANKY` (stránky dohromady dělají jeden den: den – podvečer – západ – noc – sníh – den, sousední jsou si podobné, ať je přechod plynulý; Kalendář je zasněžený, slunce na obloze není; při tažení se oblohy prolínají podle prstu, `nebeUkaz`; přání uživatele 28. 12. 2026). Žaluzie jsou na jedné stránce, ON/OFF se známým stavem = jeden přepínač (znovu poslat stejný stav: podržet zařízení).
  **Žádná funkce ani volba nesmí zmizet** (přání uživatele), hlídá `test/browser-obloha.js` (telefon i `OKNO=1180,820`). Novou kartu přidat i do `OB_ROZLOZENI`, barvy v JS psát pro oba vzhledy, kvůli testům (`OBLOHA`, `INK`, `BARVY`).
  **iPad: každá stránka se vejde bez posouvání** (přání uživatele 28. 12. 2026, iPad Air 1180×820): dlouhé sbalené části se otevírají v okně (`obOkno`; výjimky `SBAL_OTEVRENE`), sloupec se podle potřeby
  stáhne (`oblohaTesne`, stupně 1–3). Na iPhonu je na Auta/Wallbox první nastavení wallboxu, pak auta. Log/Nastavení na iPadu (přání uživatele): vlevo „Jak dům funguje“ pořád rozbalené (dlouhé, posouvá se jen ten sloupec), všechno rozbalovací vpravo.
  Okna (`#obOkno`) začínají pod záložkami a přechod na jinou stránku je zavře (`obOknoHlidej`).
  Přepínač „mléčné sklo“ (výběr uživatele) je **všude stejný** (56×32; `.power-buttons`, `.toggle-switch`, `.vw-spinac`), nový přepínač jiného vzhledu nedělat. Oběhové čerpadlo jde tady i vypnout; po ručním
  vypnutí se běžící okno rozvrhu nedojede (`obehOknoPreskocit`).
  **Velká okna po klepnutí** (`obOknoOtevri`, `obZvetsitelna`; přání uživatele 28. 12. 2026, i na iPhonu): Po měsících (s legendou, klepnutí na sloupec = měsíc), Teplota v pokojích, Výkon a režimy, Nabíjení auta
  (na stránce poslední 4 dny), Vyúčtování, Tabulka spotřeby, úprava programu čerpadla a auta (na stránce jen fotka, % a dojezd). Pořád rozbalené (`SBAL_PORAD`): přehled spotřeby sauny a bazénu, teplota v pokojích, program čerpadla, termíny aut.
  Okna Nabíjení auta, sauny a bazénu mají přepínač Dny (posledních 7 po dnech) / 7 dní (jen součet) / 30 dní (součet i po dnech; přání uživatele) a po měsících (`obHistorie`, `/api/spotreba/historie`). Klepnutí na auto otevře celou kartu; z kalendáře jako okno přes kalendář, stránka se nepřesouvá. Žaluzie (Miky i Elenka mají po dvou, celkem 4): tři boxy s velkým nadpisem a „Všechny“ na světlém skle (`blindBox`), dole pruh terasa + garáž, časovač, rozvrh.
  Přehled spotřeby (přání uživatele): Dny (graf 7 dní, klepnutí na sloupec = den) / 7 dní / 30 dní, řádky Celkem, Auta, Bazén + sauna, Topení + klima, Dům (i s teplou vodou);
  `obPrehledKresli`, server `historieDum` (`/api/spotreba/historie?co=dum`). Stará tabulka 24 h × 7 dní se v appce už neukazuje.
  **Síť × slunce po hodinách se měří až od 13. 12. 2026** (`importW`); starší dny domu, sauny a bazénu se proto neukazují (`HISTORIE_OD`), chybějící `importW` nikdy nebrat jako 0. Denní řady domu a bazénu se drží 62 dní.
  Karty spotřeby bazénu a sauny vypadají jako Nabíjení auta (`obSpotKresli`, přání uživatele 29. 12. 2026): poslední 4 dny s FVE / NT / VT a Kč, ceník za kWh je jen u aut, po klepnutí stejné okno jako auta.
  Velké okno Teplota v pokojích ukazuje 7 dní (`/api/pokoje/tyden`, hodinové `zaznamy`), na stránce je půl dne.
  Velké okno Výkon a režimy ukazuje 12 h (`velkeOkno`), na stránce je 6 h; prstem se posouvá jen velké.
  FVE, box Teď (přání uživatele): výroba sama nahoře uprostřed, větší a tučně, vedle ní dnešní kWh stejnou barvou netučně a menší (21 px, `#fveDnes`), pod tím zbytek 2 × 3; „Auta“ = wallbox + zásuvka VW, „Sauna + bazén“ = součet (`renderNodySoucty`), obojí se odečítá ze Spotřeby domu.
- **Srážky** (stránka Závlaha, `srazkyStahni`): 7 dní zpátky a 7 dopředu z Open-Meteo, stahuje appka sama ze své adresy nejvýš jednou za hodinu.
- **Novinky 28. 12. 2026** (uživatel vybral z návrhů):
  - *Ráno podle služeb* (`nocniPrilet`, `cestaObeh`, `ticheRanoTik`, test/rano.js): po příletu mezi 0:00 a 5:00 se ložnice ráno neotevře; 30 min před Cestou do práce jede oběh i mimo rozvrh;
    45 min před brzkou cestou se rozsvítí noční světla a po odjezdu i5 (kamera, nejpozději 30 min) zhasnou, jen když je to dřív, než se ráno rozsvěcují normálně
    (`nocniNormalne`: medián naučených rán `state.nocniRana`, do 3 rán 6:15).
    Nejbližší noční přílet je vidět v rozvrhu žaluzií i v popisu appky (`priletUkaz`, `calendar.nocniPrilety`) a vynechaná ložnice v Logu. Pokyny ze zkratek iPhonu jsou v Logu s 📱 vždy, i opakované a odmítnuté.
  - *Pohyb na kamerách* (`pohybSnimek`, test/pohyb.js): jen při Nejsme doma, server čte snímky po 8 s, hlásí shluk políček, který se hýbe ve dvou snímcích; nejvýš 1 push na kameru za 5 min.
    Snímky jen v paměti (20 událostí, nasazení je smaže), jen pro přihlášeného rodiče. Když uživatel napíše o planých poplaších: `POHYB_PRAH`, `POHYB_SHLUK`.
  - *Co je doma* (`domaHledej`, `/api/doma/recepty`, test/doma.js): recepty ze zbytků přes `ANTHROPIC_API_KEY`, vyhledávání jen na `JIDELNICEK_WEBY`; odkaz jen ten, který vyhledávání vrátilo.
  - *Zdraví zařízení* (`zdraviZarizeni`, `/api/zdravi`, Log/Nastavení): nové zařízení nebo most přidat i sem.
- **Server upravovat jen nástrojem Edit, ne z Bashe:** pojistka soukromí odmítá příkazy, které jeho soubor jmenují. Neobcházet ji (ani přes `ser*.js`).
- **Rohlík – přihlášení** (2. 1. 2027, `rohlikWebLogin`): hláška „špatné heslo“ byla u každého 401/403, teď appka ukáže skutečnou odpověď Rohlíku (i v Logu problémů, `rohlik-prihlaseni`).
  Důvod byl HTTP 403 „Bezpečnostní kontrolu se nepodařilo dokončit“ (snímek uživatele), ne heslo; kontrolu neobcházet. Proto se hledá bez přihlášení, košík se přihlašuje, jen když uložená relace neplatí
  (`rohlikWebRelacePlati`), a pokud to nestačí, zbývá oficiální MCP s OAuth. Odmítnutí 401 se jednou zkusí bez starých cookies, pak je 2 min klid (na pozadí 6 h), ať Rohlík účet nezablokuje.
  **OAuth u Rohlíku naši appku nepustí** (ověřeno 2. 1. 2027 i s čerstvou registrací: „OAuth 2.0 Parameter: client_id“), znovu nezkoušet ani nenabízet; za jinou aplikaci se nevydávat.
  **Košík má tři cesty** (`rohlikDoKosiku`, přání uživatele 2. 1. 2027: musí to jít z appky i manželce na jedno klepnutí): 1) oficiální MCP server s e-mailem a heslem v hlavičkách `rhl-email` / `rhl-pass`
  (Rohlík ho na své stránce vede jako „legacy“; jestli ho ještě bere, ukáže Log problémů `rohlik-mcp`), 2) web Rohlíku, 3) úloha „Košík na Rohlíku“ v Claude (`rohlikUlohaSpust`, zadání `rohlik/UKOL.md`,
  env `ROHLIK_ULOHA_URL` a `ROHLIK_ULOHA_KLIC`; výsledek hlásí na `/api/rohlik/uloha` a přijde jako upozornění). Dál se jde, jen když je jisté, že se nic nepřidalo. Bez úlohy zbývá „Kopírovat pro Claude“.
- **Rohlík – hledání** (2. 1. 2027, `rohlikWebHledej`): když odpověď nese jen čísla výrobků, názvy a ceny se dočtou z `/api/v1/products/card` (`rohlikWebDetaily`). Prázdné nebo nečitelné hledání je
  s ukázkou odpovědi v Logu problémů (`rohlik-hledani`); skutečnou odpověď Rohlíku odsud nevidíme (síť ho blokuje), ověřit podle něj.
