// Only job: accept files shared from WhatsApp or the gallery and hand them to the /share page. Nothing else is cached.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'POST' || url.pathname !== '/share' || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const form = await e.request.formData();
    const cache = await caches.open('shared');
    for (const k of await cache.keys()) await cache.delete(k);
    let i = 0;
    for (const f of form.getAll('files')) if (f instanceof File) await cache.put(`/shared/${i++}`, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name) } }));
    return Response.redirect('/share', 303);
  })());
});
