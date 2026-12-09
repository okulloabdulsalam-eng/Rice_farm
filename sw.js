// Keeps a copy of the app on the phone so it opens without internet.
// Change VERSION every time any app file changes.
// This file only touches app files. It never touches your records.
const VERSION = '6.0.0';
const CACHE = `ricefarm-app-${VERSION}`;
const FILES = [
  './', './index.html', './styles.css', './app.js', './db.js', './logic.js', './guide.html',
  './cloud.js', './sync.js', './lock.js', './trade.js', './stock.js', './diary.js', './reports.js', './report-sums.js', './firebase-config.js',
  './firebase-app.js', './firebase-auth.js', './firebase-firestore-lite.js',
  './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache =>
    cache.addAll(FILES.map(file => new Request(file, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('ricefarm-app-') && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'update') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Your Firebase settings: take the newest when there is internet.
    if (new URL(request.url).pathname.endsWith('/firebase-config.js')) {
      try {
        const fresh = await fetch(request.url, { cache: 'no-cache' });
        if (fresh.ok) { await cache.put(request, fresh.clone()); return fresh; }
      } catch { /* offline: use the saved copy */ }
    }
    const saved = await cache.match(request, { ignoreSearch: true });
    if (saved) return saved;
    try {
      return await fetch(request);
    } catch (error) {
      if (request.mode === 'navigate') return cache.match('./index.html');
      throw error;
    }
  })());
});
