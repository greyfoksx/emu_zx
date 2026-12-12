/* ZXSpin Lite — service worker: сеть в приоритете, кеш только как офлайн-фолбэк
   (иначе после обновления файлов браузер продолжает отдавать старую версию) */
const CACHE = 'zxspin-lite-v1.0.1';
const FILES = [
  './', './index.html', './css/app.css', './js/app.js', './js/z80.js',
  './js/machine.js', './js/sound.js', './roms/48.rom.js', './roms/128.rom.js',
  './manifest.webmanifest', './img/icon.svg'
];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).catch(() => {}));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  // сеть → кеш; при отсутствии сети берём из кеша
  e.respondWith(
    fetch(req, { cache: 'no-store' })
      .then(resp => {
        const copy = resp.clone();
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
        return resp;
      })
      .catch(() => caches.match(req).then(r => r || caches.match('./index.html')))
  );
});
