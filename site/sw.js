// 繧｢繝励Μ繧ｷ繧ｧ繝ｫ繧偵く繝｣繝・す繝･縺励※繧ｪ繝輔Λ繧､繝ｳ蜍穂ｽ懊＆縺帙ｋ・・tale-while-revalidate・・const CACHE = 'dsc-checker-v8';
const ASSETS = [
  './', './index.html', './style.css', './manifest.webmanifest', './icon.svg',
  './icon-180.png', './icon-192.png', './icon-512.png',
  './js/app.js', './js/logic.js', './js/store.js', './js/drive.js', './js/config.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const network = fetch(req).then((res) => {
        if (res.ok) cache.put(req, res.clone());
        return res;
      }).catch(() => cached);
      return cached || network;
    }));
});
