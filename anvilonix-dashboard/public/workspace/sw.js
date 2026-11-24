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

// Push notifications. Incus Control encrypts each alert to this browser's keys and sends it
// through the browser's push service; it is shown here even when the Dashboard is closed. An
// alert and its resolution share a tag, so the resolution replaces the alert on screen.
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data ? event.data.text() : '' }; }
  const resolved = d.state === 'resolved';
  event.waitUntil(self.registration.showNotification(String(d.title || 'Anvilonix alert'), {
    body: String(d.body || ''), icon: '/workspace/icon-192.png', timestamp: Date.now(),
    ...(d.tag ? { tag: String(d.tag), renotify: true } : {}),
    requireInteraction: d.severity === 'critical' && !resolved,
    data: { url: '/workspace/#monitoring' },
  }));
});
// Tapping a notification opens the Monitoring page, in an open Dashboard window if there is one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/workspace/', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    const open = windows.find((w) => new URL(w.url).pathname.startsWith('/workspace/'));
    if (!open) return self.clients.openWindow(url);
    return open.focus().then((w) => (w && w.navigate ? w.navigate(url).catch(() => w) : w));
  }));
});
