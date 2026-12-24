// Service worker: guarda la app en el dispositivo para que abra sin internet.
// Cambia VERSION cada vez que publiques cambios: los dispositivos descargan la versión nueva
// COMPLETA en segundo plano y la app la aplica sola en un momento seguro (sin venta en curso).
// Nunca se mezclan archivos de dos versiones.
const VERSION = 'pos-v82';
const IMG_CACHE = 'pos-fotos'; // las fotos no cambian de ruta, así que se guardan aparte y no se borran al actualizar
const ASSETS = ['./', './index.html', './css/app.css', './js/app.js', './js/boot.js', './js/db.js', './js/sync.js', './js/importer.js', './js/themes.js', './js/qrcode.js', './js/analysis.js', './js/visits.js', './js/config.js', './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/badge-96.png'];

self.addEventListener('install', (e) => {
  // cache: 'reload' para bajar los archivos del servidor y no de la memoria del navegador.
  // Si falla cualquier archivo (se cortó la conexión), no se instala y se reintenta después.
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== IMG_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === 'GET' && url.pathname.includes('/storage/v1/object/public/product-images/')) {
    // Fotos de productos: primero la copia guardada (funciona sin internet)
    e.respondWith(caches.open(IMG_CACHE).then(async (cache) => {
      const hit = await cache.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok || res.type === 'opaque') cache.put(e.request, res.clone());
      return res;
    }));
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return; // Supabase/MP van directo a la red
  // Archivos de la app: siempre de la versión guardada (abre igual con o sin internet).
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    if (cached) return cached;
    try {
      return await fetch(e.request);
    } catch (err) {
      // Sin internet: cualquier página de la app abre la pantalla principal guardada
      if (e.request.mode === 'navigate') return (await cache.match('./index.html')) || (await cache.match('./'));
      throw err;
    }
  }));
});

// ---------- notificaciones push (cortes de caja, mercancía recibida) ----------
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Abarrotes Aracely', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Abarrotes Aracely', {
    body: d.body || '',
    tag: d.tag || undefined,
    icon: './icons/icon-192.png',
    badge: './icons/badge-96.png',
    data: { url: d.url || './' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.startsWith(self.registration.scope)) { await w.focus(); w.postMessage({ type: 'open', url }); return; }
    }
    await self.clients.openWindow(url);
  })());
});
