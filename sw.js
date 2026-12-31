/* RelayCast Service Worker — Network-first for app assets so updates never mismatch */
const CACHE_NAME = 'relaycast-pwa-v20261231br';
const CORE_ASSETS = ['./', './index.html', './style.css', './app.js', './manifest.json', './widget.html', './guest.html', './sandbox.html', './sandbox.js', './js/storage-backup.js', './js/health-remote.js', './js/streamer-overlays.js', './js/pro-broadcast.js', './js/extra-sources.js', './js/voice-waves.js', './js/schedule.js', './js/youtube-live.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Never intercept cross-origin VPS API / RTMP / chat / WS calls
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('./index.html')))
  );
});
