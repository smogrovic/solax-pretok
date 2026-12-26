// Sauna -> okamzite vypnuti bazenu a solinatoru (verze 26. 12. 2026)
// ------------------------------------------------------------------
// Bezi PRIMO v Shelly 3EM-63 Gen3 za jisticem sauny (Scripts -> Add script).
// Jakmile odber sauny preskoci prah, leti obema rele povel OFF po mistni siti.
// Nepouziva Shelly cloud, zmeny jeho API a adres se ho netykaji.
// Zpatky nic nezapina: to je vec appky, ktera obe rele drzi vypnute jeste
// BLOKACE_MIN po poslednim natopu.

// ---- nastaveni ----------------------------------------------------

// Nad timhle odberem se bere, ze sauna topi. MUSI SEDET s prahem v appce (500 W).
let PRAH_W = 500;

// Jak dlouho po poslednim odberu nad prahem drzet rele dole.
let BLOKACE_MIN = 30;

// Pomala kontrola: drzi rele dole, prodluzuje blokaci, dotahuje zpravu
// pro appku a mezi saunami zkousi, jestli obe rele odpovidaji.
let KONTROLA_S = 30;

// Rychla kontrola vykonu (jen pamet merace, zadna sit). 0 = vypnuto.
let RYCHLA_KONTROLA_MS = 100;

// Kdyz rele OFF nepotvrdi, zkusi se to znovu po tolika ms.
let OPAKOVAT_MS = 1500;

// Appka na Renderu.
let APPKA = 'https://solax-pretok.onrender.com';
let APP_ENDPOINT = '/api/sauna/active';

// Rele k vypnuti. V routeru jim dej pevnou adresu, heslo na nich byt nesmi.
let RELE = [
  { jmeno: 'BAZEN', ip: '192.168.188.131', bezi: false, chyba: false, zkouska: 0, ok: true },
  { jmeno: 'SOLINATOR', ip: '192.168.188.171', bezi: false, chyba: false, zkouska: 0, ok: true }
];

// ---- konec nastaveni ----------------------------------------------

let posledniNadPrahem = 0;
let blokaceAktivni = false;
let renderInformovan = false;
let renderBezi = false;
let casDetekce = 0;

// Cas od zapnuti merace. Date.now() po vypadku proudu poskoci, az si merak
// stahne presny cas, a blokace by tim skoncila driv.
function ted() {
  let sys = Shelly.getComponentStatus('sys');
  return sys.uptime * 1000;
}

// Duvod chyby, nebo prazdny text, kdyz rele opravdu odpovedelo OK.
// Spatna odpoved (treba 401 pri zapnutem hesle) neni pro Shelly.call chyba.
function chybaOdpovedi(res, err, msg) {
  if (err) return JSON.stringify(err) + ' ' + JSON.stringify(msg);
  if (!res) return 'bez odpovedi';
  if (res.code === 401) return '401 - zarizeni ma zapnute heslo';
  if (res.code !== 200) return 'HTTP ' + JSON.stringify(res.code);
  return '';
}

function vypniRele(r) {
  if (r.bezi) return;                 // minuly povel jeste ceka na odpoved
  r.bezi = true;
  r.zkouska = Date.now();
  Shelly.call('HTTP.GET',
    { url: 'http://' + r.ip + '/rpc/Switch.Set?id=0&on=false', timeout: 3 },
    function (res, err, msg) {
      let ch = chybaOdpovedi(res, err, msg);
      r.bezi = false;
      r.chyba = ch !== '';            // nepotvrzeny povel zopakuje rychly casovac
      if (r.chyba) {
        print('CHYBA OFF ' + r.jmeno + ': ' + ch);
      } else if (casDetekce > 0) {
        print('OFF -> ' + r.jmeno + ' (' + JSON.stringify(Date.now() - casDetekce) + ' ms od detekce)');
      } else {
        print('OFF -> ' + r.jmeno);
      }
      // Appka az po obou rele, at internet nikdy nezdrzuje jistic
      if (!RELE[0].bezi && !RELE[1].bezi && casDetekce > 0) {
        casDetekce = 0;
        informujRender();
      }
    });
}

// Oba povely se odeslou hned za sebou, neceka se na dokonceni prvniho
function vypniVse() {
  vypniRele(RELE[0]);
  vypniRele(RELE[1]);
}

function opakujNepotvrzene() {
  let i = 0;
  for (i = 0; i < RELE.length; i = i + 1) {
    if (RELE[i].chyba && !RELE[i].bezi && Date.now() - RELE[i].zkouska >= OPAKOVAT_MS) vypniRele(RELE[i]);
  }
}

// Mezi saunami: jen cteni stavu. Drzi cestu k rele teplou a hned ukaze,
// kdyz se zmenila IP adresa nebo nekdo zapnul heslo.
function zkusRele(r) {
  if (r.bezi) return;
  Shelly.call('HTTP.GET', { url: 'http://' + r.ip + '/rpc/Switch.GetStatus?id=0', timeout: 2 },
    function (res, err, msg) {
      let ch = chybaOdpovedi(res, err, msg);
      if (ch !== '') print('POZOR: ' + r.jmeno + ' (' + r.ip + ') neodpovida: ' + ch);
      if (ch === '' && !r.ok) print(r.jmeno + ' zase odpovida');
      r.ok = ch === '';
    });
}

// Zprava pro appku. Kdyz neprojde, zkusi ji pomaly casovac nejvys jednou za KONTROLA_S.
function informujRender() {
  if (APPKA === '' || renderInformovan || renderBezi || !blokaceAktivni) return;
  renderBezi = true;
  Shelly.call('HTTP.POST',
    { url: APPKA + APP_ENDPOINT, body: '{}', content_type: 'application/json', timeout: 10 },
    function (res, err, msg) {
      let ch = chybaOdpovedi(res, err, msg);
      renderBezi = false;
      if (ch !== '') {
        print('APPKA CHYBA: ' + ch + ' (zkusim znovu)');
        return;
      }
      renderInformovan = true;
      print('APPKA VI O SAUNE');
    });
}

// Soucet vsech fazi, jednotlive faze jsou zaloha. Nejde po siti.
function aktualniVykon() {
  let em = Shelly.getComponentStatus('em:0');
  if (!em) return null;
  if (typeof em.total_act_power === 'number') return em.total_act_power;
  let vykon = 0;
  let mam = false;
  if (typeof em.a_act_power === 'number') { vykon = vykon + em.a_act_power; mam = true; }
  if (typeof em.b_act_power === 'number') { vykon = vykon + em.b_act_power; mam = true; }
  if (typeof em.c_act_power === 'number') { vykon = vykon + em.c_act_power; mam = true; }
  return mam ? vykon : null;
}

function zpracujVykon(w) {
  if (w === null || w <= PRAH_W) return;
  posledniNadPrahem = ted();
  if (blokaceAktivni) return;

  blokaceAktivni = true;
  renderInformovan = false;
  casDetekce = Date.now();
  vypniVse();                         // nejdriv rele, teprve pak log
  print('SAUNA TOPI - ' + JSON.stringify(Math.round(w)) + ' W, vypinam bazen a solinator');
}

// ---- rychla detekce ------------------------------------------------
// Cesta A: merak sam hlasi zmenu.
Shelly.addStatusHandler(function (e) {
  if (e && e.component === 'em:0') zpracujVykon(aktualniVykon());
});

// Cesta B: vlastni dotazovani, a pri blokaci opakovani nepotvrzenych povelu.
if (RYCHLA_KONTROLA_MS > 0) {
  Timer.set(RYCHLA_KONTROLA_MS, true, function () {
    if (blokaceAktivni) {
      opakujNepotvrzene();
      return;
    }
    zpracujVykon(aktualniVykon());
  });
}

// ---- pomala kontrola -----------------------------------------------
Timer.set(KONTROLA_S * 1000, true, function () {
  zpracujVykon(aktualniVykon());

  if (!blokaceAktivni) {
    zkusRele(RELE[0]);
    zkusRele(RELE[1]);
    return;
  }

  if (ted() - posledniNadPrahem < BLOKACE_MIN * 60 * 1000) {
    vypniVse();
    informujRender();
    return;
  }

  blokaceAktivni = false;
  renderInformovan = false;
  RELE[0].chyba = false;
  RELE[1].chyba = false;
  print('BLOKACE PO SAUNE SKONCILA (' + JSON.stringify(BLOKACE_MIN) + ' min od posledniho natopu)');
});

// ---- start ---------------------------------------------------------
print('SAUNA OCHRANA SPUSTENA');
print('Prah ' + JSON.stringify(PRAH_W) + ' W, blokace ' + JSON.stringify(BLOKACE_MIN) + ' min, odber ted '
  + JSON.stringify(aktualniVykon()) + ' W');
print('Bazen ' + RELE[0].ip + ', solinator ' + RELE[1].ip);

// Kdyby se skript restartoval behem topeni, at se reaguje hned
zpracujVykon(aktualniVykon());
if (!blokaceAktivni) {
  zkusRele(RELE[0]);
  zkusRele(RELE[1]);
}
