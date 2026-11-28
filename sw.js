// Offline support: the app files are cached so the journal opens with no internet.
// Bump VERSION whenever any app file changes so devices pick up the update.
const VERSION = 'margins-v1.0.1';
const FILES = [
  './', './index.html', './style.css', './config.js', './manifest.webmanifest',
  './js/app.js', './js/store.js', './js/db.js', './js/crypto.js', './js/editor.js', './js/sanitize.js',
  './js/backup.js', './js/zip.js', './js/ui.js', './js/icons.js',
  './icons/icon.svg', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // weather/location go straight to the network
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
