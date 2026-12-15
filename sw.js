// Offline cache so the app keeps working in a pool hall with bad Wi-Fi. Network first, cache as fallback.
const CACHE = 'pocketbilliards-v12';
const FILES = ['./', 'index.html', 'css/style.css', 'icon.svg', 'manifest.json', 'js/aim.js', 'js/fun.js', 'js/themes.js', 'js/tournament.js', 'js/bugcap.js', 'js/app.js', 'js/audit.js', 'js/calib.js', 'js/curve.js', 'js/presets.js', 'js/model.js', 'js/badges.js', 'js/ballset.js', 'js/clips.js', 'js/cvdetect.js', 'js/cvload.js', 'js/geometry.js', 'js/intro.js', 'js/lens.js', 'js/pipeline.js', 'js/predict.js', 'js/profiles.js', 'js/profileview.js', 'js/rack.js', 'js/room.js', 'js/render.js', 'js/rules.js', 'js/shotstore.js', 'js/shotview.js', 'js/sim.js', 'js/tracker.js', 'js/vision.js'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});
