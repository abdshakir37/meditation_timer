// Offline cache for the Meditation Timer. Bump VERSION when shipping changes.
const VERSION = 'meditation-v1';
const SHELL = [
  './', 'index.html', 'app.css', 'app.js', 'modernist.css', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Cache first; also keeps the Archivo web font once it has loaded online.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || req.url.startsWith('blob:')) return;
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const host = new URL(req.url).hostname;
      const cacheable = res.ok && (new URL(req.url).origin === location.origin ||
        host === 'fonts.googleapis.com' || host === 'fonts.gstatic.com');
      if (cacheable) {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req, copy));
      }
      return res;
    }))
  );
});
