const VERSION = 'stills-v2';
const SHELL = ['./', 'index.html', 'app.js', 'style.css', 'config.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== 'stills-share').map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === 'POST' && url.pathname.endsWith('/share')) {
    e.respondWith(receiveShare(e.request));
    return;
  }
  if (e.request.method !== 'GET') return;
  // Primero la red, para que las actualizaciones lleguen solas; la caché cubre el modo sin conexión.
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

async function receiveShare(request) {
  const form = await request.formData();
  const cache = await caches.open('stills-share');
  const files = form.getAll('images').filter(f => f && f.size);
  await Promise.all(files.map((f, i) => cache.put('share-file-' + i, new Response(f, { headers: { 'content-type': f.type } }))));
  await cache.put('share-meta', new Response(JSON.stringify({
    title: form.get('title') || '', text: form.get('text') || '', url: form.get('url') || '', files: files.length
  })));
  return Response.redirect('./?share=1', 303);
}
