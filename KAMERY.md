# Kamery (živé snímky ze Surveillance Station)

Stránka **Kamery** v appce ukazuje všechny kamery, jak je hlásí Surveillance Station. Snímek se obnovuje
jednou za sekundu. Po klepnutí se kamera otevře přes celou obrazovku.

**Jak to funguje:** na NASu běží most (`public/nas/kamery-most.js`). Ten se sám připojuje k appce a čeká,
jestli se někdo dívá. Když ano, bere snímky ze Surveillance Station a posílá je appce. Když se nikdo
nedívá, nic neposílá. Do domácí sítě se nic neotevírá, na routeru se nic nemění.

**Bezpečnost:**
- Kamery vidí jen přihlášené účty rodičů. Seznam jde změnit proměnnou `KAMERY_EMAILY` na Renderu.
- Děti stránku nemají a server jim snímek nevydá ani přímo.
- Bez zapnutého přihlášení do appky kamery nejdou vůbec.
- Snímky se nikam neukládají. Server drží jen poslední snímek v paměti, nejdéle 15 s.
- Heslo k NASu je jen v `kamery.config.json` na NASu. IP adresy ani hesla kamer most nepotřebuje.

## 1. Uživatel pro most v DSM

1. **Ovládací panel → Uživatel a skupina → Vytvořit**. Jméno třeba `most-kamery` a dlouhé náhodné heslo.
2. Dvoufázové ověření pro tohoto uživatele **nezapínej**, most by se nepřihlásil.
3. V **Oprávnění aplikací** povol jen **Surveillance Station**. Sdílené složky nech všechny bez přístupu.
4. V **Surveillance Station → Uživatel** dej tomuto uživateli profil oprávnění, který umí jen
   **živé zobrazení** (Divák / Spectator). Nic nastavovat ani mazat nesmí.

## 2. Klíč na Renderu

Render → služba `solax-pretok` → **Environment**:

| Proměnná | Hodnota |
|---|---|
| `KAMERY_KLIC` | dlouhý náhodný řetězec, např. z `openssl rand -hex 32`. **Tajný.** |
| `KAMERY_EMAILY` | nepovinné, e-maily oddělené čárkou (výchozí: první dva povolené účty) |

## 3. Most na NASu (přes SSH jako root)

```sh
mkdir -p /volume1/family/scripts/kamery
cd /volume1/family/scripts/kamery
curl -o kamery-most.js https://solax-pretok.onrender.com/nas/kamery-most.js
```

Vytvoř `kamery.config.json` (třeba přes `vi`):

```json
{
  "klic": "STEJNÝ JAKO KAMERY_KLIC",
  "uzivatel": "most-kamery",
  "heslo": "HESLO TOHO UŽIVATELE",
  "kvalita": "stredni"
}
```

Pak `chmod 600 kamery.config.json`. Most se jinak nespustí, protože je v souboru heslo.

`kvalita` určuje šířku snímku:
- `vysoka`: plné Full HD, asi 300 kB
- `stredni`: 1280 px
- `nizka`: 640 px, desítky kB

Surveillance Station u snímku profil streamu ignoruje a vždy pošle Full HD. Snímek proto zmenšuje
most sám přes ffmpeg na NASu (`/bin/ffmpeg`). Když zmenšení selže, pošle plnou velikost.

**Vyzkoušení** (jen NAS, appky se netýká):

```sh
node kamery-most.js --test
```

Vypíše kamery a velikost snímku z každé.

## 4. Trvalý běh

Do hlídače v **Plánovači úloh** přidej řádek stejně jako u závlahy, jen s `kamery-most.js`.
Druhá možnost: **Plánovač úloh → Vytvořit → Aktivovaná úloha → Spuštění systému**, uživatel `root`, příkaz:

```sh
node /volume1/family/scripts/kamery/kamery-most.js >> /volume1/family/scripts/kamery/most.log 2>&1
```

Když most běží a ozve se appce, objeví se v Logu řádek „Kamery: most na NASu se ozval".
