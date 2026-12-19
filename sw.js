// Service Worker: hält die App offline verfügbar und nimmt geteilte Dateien entgegen.
const VERSION = 'hm-4.2.1';
const FILES = [
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './js/app.js', './js/db.js', './js/util.js', './js/csv.js', './js/pdf.js', './js/backup.js', './js/repro.js',
  './js/schlacht.js', './js/abrechnung.js', './js/zip.js', './js/futter.js',
  './vendor/jspdf.umd.min.js', './vendor/jspdf.plugin.autotable.min.js',
  './vendor/pdfjs/pdf.min.mjs', './vendor/pdfjs/pdf.worker.min.mjs',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png'
];

self.addEventListener('install', e => {
  // cache: 'reload' holt jede Datei frisch vom Server und nicht aus dem Browser-Zwischenspeicher.
  // Sonst landet nach einem Update unter Umständen noch die alte Version im Offline-Speicher.
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k !== VERSION && k !== 'share-inbox').map(k => caches.delete(k))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      const form = await e.request.formData();
      const file = form.get('file');
      if (file) {
        const cache = await caches.open('share-inbox');
        await cache.put('shared-file', new Response(file, {
          headers: { 'X-File-Name': encodeURIComponent(file.name || 'datei.csv'), 'X-File-Type': file.type || '' }
        }));
      }
      return Response.redirect('./?shared=1#/import', 303);
    })());
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request))
  );
});
