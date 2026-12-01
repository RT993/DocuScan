// App shell cache + runtime cache for CDN libraries/language data (offline after first use).
const SHELL = 'docuscan-shell-v1', RUNTIME = 'docuscan-cdn-v1';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'lib/pipeline.js', 'lib/ocr.js', 'lib/pdf.js', 'lib/store.js', 'manifest.webmanifest', 'icons/icon-192.png'];

self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => ![SHELL, RUNTIME].includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const cdn = u.hostname.endsWith('jsdelivr.net');
  if (u.origin === location.origin || cdn) {
    e.respondWith((async () => {
      const cache = await caches.open(cdn ? RUNTIME : SHELL);
      const hit = await cache.match(e.request);
      // same-origin: network first (fresh code), CDN: cache first (versions are pinned)
      if (cdn && hit) return hit;
      try {
        const res = await fetch(e.request);
        if (res.ok) cache.put(e.request, res.clone());
        return res;
      } catch { if (hit) return hit; throw new Error('offline'); }
    })());
  }
});
