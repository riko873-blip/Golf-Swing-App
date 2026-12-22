// Offline cache: app shell + pose model. Bump VERSION on every release.
const VERSION = 'v22';
const SHELL = ['./', 'index.html', 'css/style.css', 'js/app.js', 'js/db.js', 'js/analysis.js', 'js/putting.js', 'js/render.js', 'js/pose.js', 'js/sync.js', 'js/outcomes.js', 'js/report.js', 'js/home.js', 'js/player.js', 'js/extras.js', 'js/golf.js', 'js/icons.js', 'vendor/inter/inter-latin-wght-normal.woff2', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png'];
const HEAVY = ['vendor/mediapipe/vision_bundle.mjs', 'vendor/mediapipe/wasm/vision_wasm_internal.js', 'vendor/mediapipe/wasm/vision_wasm_internal.wasm', 'models/pose_landmarker_full.task'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION && k !== 'heavy').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  const heavy = HEAVY.some((p) => url.pathname.endsWith(p)) || url.pathname.includes('/vendor/') || url.pathname.includes('/models/');
  if (heavy) {
    // large, versioned files: cache first
    e.respondWith(caches.open('heavy').then(async (c) => (await c.match(e.request)) || fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; })));
  } else {
    // app code: network first so updates show up, cache when offline
    e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))));
  }
});
