// Anvilonix Dashboard service worker. It makes the Dashboard installable and shows a short
// offline page when the network is down. It never caches the app's pages, scripts or data:
// those always come from the network, so an update or a changed health state is never
// hidden behind a cached copy.
const CACHE = 'anvilonix-offline-v1';
const OFFLINE = ['/workspace/offline.html', '/workspace/offline.css', '/workspace/app-icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(OFFLINE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.mode === 'navigate') event.respondWith(fetch(req).catch(() => caches.match('/workspace/offline.html')));
  else if (OFFLINE.includes(new URL(req.url).pathname)) event.respondWith(fetch(req).catch(() => caches.match(new URL(req.url).pathname)));
});
