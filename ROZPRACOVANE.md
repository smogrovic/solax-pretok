# Rozpracováno

## Alarm přes SMS (Zakóduj / Odkóduj)

**Stav:** odloženo. Tlačítka jsou v appce, ale schovaná (`#asstAlarm hidden`
v `public/index.html`). Kód i testy fungují.

**Co je hotové:** tlačítka „Zakóduj alarm" / „Odkóduj alarm" se zeptají (15 s)
a spustí zkratku v iPhonu „Alarm zapnout" / „Alarm vypnout"
(`shortcuts://run-shortcut?name=…`), která pošle SMS ústředně. Číslo ani kód
alarmu appka nezná. Statický test hlídá, že se do `index.html` nedostanou.

**Proč odloženo:** spuštění zkratky z webové appky vždy přepne do aplikace
Zkratky a zpátky do appky se to samo nevrátí.

**Jak pokračovat (bez opuštění appky):** SMS musí poslat server. Varianty:
1. **SMS brána** (SMSbrána / GoSMS / Twilio, ~1–2 Kč za SMS). SMS odejde
   z čísla brány, takže ho možná bude třeba povolit v ústředně. Kód alarmu půjde
   jen do Render → Environment.
2. **E-mail + osobní automatizace v iPhonu** („Když přijde e-mail od…",
   spustit okamžitě → Poslat zprávu). Je to zdarma a odejde z vlastního čísla,
   ale potřebuje to SMTP na serveru a záleží na tom, jak rychle iPhone stáhne
   poštu.

**Otevřené otázky:** kterou variantu, a jestli ústředna bere povely z jakéhokoli
čísla, nebo jen z povolených.

**Bezpečnost:** kód alarmu prošel chatem na snímku, takže je potřeba ho změnit.
Číslo a kód nikdy nepatří do repozitáře ani do chatu.

## Kamery (Surveillance Station přes most na NASu)

**Stav (9. 12. 2026):** kód je nasazený (stránka Kamery, `public/nas/kamery-most.js`, návod
`KAMERY.md`). Na NASu je hotový uživatel `most-kamery` (bez přístupu do sdílených složek),
stažený most a `kamery.config.json` (chmod 600, klíč i heslo vygenerované v terminálu).

**9. 12. 11:03:** most běží v hlídači (`for m in vysavac zavlaha kamery`), `KAMERY_KLIC` je na
Renderu, `--test` prošel (Vchod, Parkování, Čerpadla, Zahrada; střední kvalita 230–360 kB/snímek).

**11:32:** Surveillance Station profil u snímku ignoruje (vždy Full HD ~310 kB), most proto zmenšuje
přes `/bin/ffmpeg`. Kvalita `nizka` = 640 px: 29–45 kB, zmenšení ~120 ms (první 450 ms).
Mřížka v appce po 3 s, celá obrazovka po 1 s; most posílá jen vyžádané snímky.

**Zbývá:** uživatel zkontroluje ostrost v appce (případně `stredni` = 1280 px) a pošle graf Memory
z Renderu (pád na paměť 9. 12. 12:11 během série nasazení; zátěžový test kamer bez úniku paměti).

### Kamery po domácí síti (iPad doma) — FUNGUJE od 9. 12. 2026

**Stav:** nasazeno a ověřeno na iPadu („Živě po domácí síti (NAS), obnova po 1,5 s").
Most na NASu poslouchá na 127.0.0.1:3100, proxy DSM :8443 funguje, Render má `KAMERY_MISTNI_URL`.
VW most zároveň přešel na kontrolu po 180 s (log „kolo po 180 s", funguje).
iPad 24/7 (9. 12.): varianta b/9 — v kalendáři 6–20 h vpravo počasí, pruh 4 kamer (po 3 s, doma bez pauzy) a auta na šířku. Stránka Kamery: pod sebou, pořadí Vchod, Parkování, Zahrada, Čerpadla (= „zadek“).
Otevřené: telefon doma jde přes internet — v Nastavení → Kamery je teď důvod; podezření na Soukromý přenos / Omezit sledování IP na Wi-Fi.

**Plán:** doma appka bere snímky přímo z NASu, mimo domov přes Render.
- Uživatel: DDNS `něco.synology.me` + Let's Encrypt (bez otevírání portů!), Mikrotik static DNS
  → 192.168.188.10, DSM reverzní proxy `https://<doména>:8443` → `http://localhost:3100`,
  na iPadu vypnout Soukromý přenos iCloud pro domácí Wi-Fi.
- Já: most poslouchá na 127.0.0.1:3100, vydává snímek jen s krátkodobým tokenem (HMAC
  s `KAMERY_KLIC`, platnost ~10 min, vydává Render jen rodičům), CORS jen pro doménu appky.
  Appka zkusí NAS (timeout 1,5 s), jinak Render. Doma vyšší kvalita (1280 px / plné HD)
  a bez 10min pauzy (trvalé zobrazení). Adresa NASu jen v Render env (`KAMERY_MISTNI_URL`),
  ne v repu (je veřejné). CPU NASu s otevřenou stránkou Kamery: 23 %.
- Otevřené: jaký iPad (OLED = pozor na vypálení), varianta zobrazení 24/7 (a/b/c).

## Rychlejší start appky (varianta a) — nasazeno 9. 12.

Service worker (`public/sw.js`): stránka appky se otevře z uložené kopie a na pozadí se stáhne
aktuální; jiná verze → hned lišta „Je nová verze". Ukládá se jen stránka s hlavičkou
`X-Appka-Build` (ne přihlášení, ne /api, ne kamery); přihlašovací stránka ze serveru kopii
smaže a appka se přenačte na přihlášení. Dřív: index.html no-cache + ETag (304).
Zkontrolovat u uživatele: iPad/telefon po druhém otevření naskočí hned, lišta po nasazení chodí.

## VW Multivan — živá data přes portál EU Data Act

**Stav (27. 11. 2026, 22:35):** most běží na NASu (verze 14 548 B), spouští ho hlídač
v Plánovači úloh (druhý řádek pod smyčkou vysavač/závlaha). Uživatel podal na portálu
novou průběžnou žádost s víc skupinami dat (All Data, nebo Dashboard Measurements +
Breakdown) kvůli baterii, nádrži a dojezdu; čeká se na první dodávku (až 24 h).

**Připomenout:** po dodávce spustit `$PY auto-most.py --vypis` a výpis (bez VIN) poslat.
Zkontrolovat, že přišly `soc`, `palivoPct`, `dojezdKm`, nabíjení a `zapojeno`, a podle
toho doladit kartu VW. Ověřit, že hlídač má oba řádky uložené (přežije restart NASu).

## Motorka BMW R 1300 GS — zjistit, jestli je v BMW CarData

Uživatel ověří na webu BMW (stejně jako u auta: BMW CarData), jestli je tam mezi vozidly
i motorka. Když ano, server (`bmwDotaz`, mapování vozidel) se rozšíří na víc vozidel
a motorka dostane živá data jako BMW. Když ne, zůstávají jen termíny a údaje.

## Kalendář na iPadu — počasí + auta (doladit detaily)

Vpravo nahoře počasí na půl výšky (co se nevejde, posouvá se), dole karty
BMW 420d a VW Multivan vedle sebe (`#kalAuta`, `renderKalAuta`). Uživatel chce
detaily doladit, až to uvidí.
