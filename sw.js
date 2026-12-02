const VERSION = 'sxj-v6';
const FILES = ['./', 'index.html', 'app.js?v=6', 'core.js?v=6', 'stocks.js?v=6',
  'demo.js?v=6', 'transfer.js?v=6', 'icon.svg', 'favicon.png', 'apple-touch-icon.png',
  'icon-192.png', 'icon-512.png', 'manifest.webmanifest'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => /^sxj-v\d+$/.test(key) && key !== VERSION)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !event.request.url.startsWith(self.registration.scope)) return;
  event.respondWith(fetch(event.request, { cache: 'no-cache' }).catch(async () => {
    const cache = await caches.open(VERSION);
    return await cache.match(event.request) ||
      (event.request.mode === 'navigate' ? await cache.match('./') : undefined) ||
      Response.error();
  }));
});
