const VERSION = 'sxj-v16';
const FILES = ['./', 'index.html', 'app.js?v=15', 'android-shim.js?v=10', 'core.js?v=12', 'stocks.js?v=10',
  'demo.js?v=11', 'transfer.js?v=13', 'cloud-backup.js?v=12', 'native-drive.js?v=1', 'privacy.html', 'icon.svg?v=10', 'favicon.png?v=10', 'apple-touch-icon.png?v=10',
  'icon-192.png?v=10', 'icon-512.png', 'icon-maskable-512.png', 'manifest.webmanifest'];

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
