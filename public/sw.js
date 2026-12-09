// Service worker: push notifikace a rychlý start appky.
//
// Rychlý start: stránku appky (/) vydá hned z uložené kopie a současně stáhne
// aktuální ze serveru. Nová verze se uloží na příští otevření a otevřené appce
// přijde zpráva → ukáže lištu „Je nová verze". Ukládá se JEN stránka appky
// (server ji značí hlavičkou X-Appka-Build): ne přihlašovací stránka, ne /api,
// ne snímky z kamer. Když server místo appky vrátí přihlášení, kopie se zahodí.
const CACHE = 'smg-appka';
const KLIC = '/';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(clients.claim()));

// Zpráva oknu, které se právě otevírá z uložené kopie. Při rychlé síti je stažení
// hotové dřív, než okno vůbec vznikne — proto se na něj chvíli počká (zprávy si
// okno podrží, dokud nenačte skripty).
async function rekni(typ, okno) {
  for (let i = 0; i < 40; i++) {
    const o = okno && await clients.get(okno);
    if (o) return o.postMessage({ typ });
    await new Promise(r => setTimeout(r, 250));
  }
}

// Stáhne stránku ze serveru a uloží ji. Vrací odpověď ze sítě.
async function stahni(meliJsme, okno) {
  const cache = await caches.open(CACHE);
  const r = await fetch(new Request(KLIC, { credentials: 'same-origin', cache: 'no-cache' }));
  const build = r.headers.get('X-Appka-Build');
  if (r.ok && build) {
    await cache.put(KLIC, r.clone());
    if (meliJsme && meliJsme !== build) await rekni('appka-nova', okno);
  } else if (r.ok) {
    // Přihlašovací stránka (odhlášeno / vypršelo) — uloženou appku už neukazovat
    await cache.delete(KLIC);
    if (meliJsme) await rekni('prihlaseni', okno);
  }
  return r;
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || (url.pathname !== '/' && url.pathname !== '/index.html')) return;
  if (req.mode !== 'navigate') {
    // fetch('./') z lišty „Načíst": vždy ze sítě a rovnou uložit
    event.respondWith(stahni(null));
    return;
  }
  event.respondWith((async () => {
    let ulozena = null;
    try { ulozena = await (await caches.open(CACHE)).match(KLIC); } catch {}
    if (!ulozena) return stahni(null);
    event.waitUntil(stahni(ulozena.headers.get('X-Appka-Build') || '?', event.resultingClientId).catch(() => {}));
    return ulozena;
  })());
});

self.addEventListener('push', event => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {}
  event.waitUntil(self.registration.showNotification(data.title || 'SMGhome', {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png'
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list =>
      list.length ? list[0].focus() : clients.openWindow('/')
    )
  );
});
