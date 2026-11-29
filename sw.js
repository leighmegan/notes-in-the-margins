// Offline support. App files load from the network when online (so updates arrive right away)
// and from the cache when offline. Bump VERSION whenever any app file changes.
const VERSION = 'margins-v1.9.0';
const FILES = [
  './', './index.html', './style.css', './config.js', './manifest.webmanifest',
  './js/app.js', './js/store.js', './js/db.js', './js/crypto.js', './js/editor.js', './js/sanitize.js',
  './js/backup.js', './js/snimport.js', './js/keepimport.js', './js/zip.js', './js/ui.js', './js/icons.js',
  './icons/icon.svg', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's own HTTP cache so a new version never stores old files.
  e.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // weather/location go straight to the network
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000); // slow network: fall back to the cache
      const res = await fetch(e.request, { cache: 'no-cache', signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) || (await cache.match('./index.html')) || Response.error();
    }
  })());
});
