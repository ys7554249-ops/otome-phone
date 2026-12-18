// Release 20261218-stream-recovery-2; keep user storage and notification behavior.
const STATIC_CACHE = 'otome-phone-static-20261218-stream-recovery-2';

function isCacheableStatic(request) {
  const url = new URL(request.url);
  return url.origin === self.location.origin &&
    url.pathname !== new URL('./sw.js', self.location.href).pathname &&
    /\.(?:css|js|svg|json)(?:$|\?)/.test(url.pathname);
}

self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key !== STATIC_CACHE).map(key => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('notificationclick', e => {
  const charId = e.notification.data && e.notification.data.charId;
  e.notification.close();
  if (!charId) return;
  e.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if ('focus' in client) {
        await client.focus();
        client.postMessage({ type: 'openChat', charId });
        return;
      }
    }
    const url = new URL('./index.html', self.registration.scope);
    url.searchParams.set('openChat', charId);
    await self.clients.openWindow(url.href);
  })());
});

self.addEventListener('fetch', e => {
  // 只接管 GET：POST/PUT 等交给浏览器原生处理，离线时让调用方拿到真正的网络错误，
  // 而不是一个"成功但空内容"的假响应。
  if (e.request.method !== 'GET') return;
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request, { cache: 'no-cache' })
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            const documentUrl = new URL('./index.html', self.registration.scope).href;
            caches.open(STATIC_CACHE).then(cache => cache.put(documentUrl, copy));
          }
          return response;
        })
        .catch(() => caches.match('./index.html'))
        .then(response => response || new Response('Offline', {
          status: 503,
          statusText: 'Offline',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' }
        }))
    );
    return;
  }

  if (!isCacheableStatic(e.request)) return;
  e.respondWith(
    caches.match(e.request).then(cached => cached || fetch(e.request).then(response => {
      if (!response.ok) return response;
      const copy = response.clone();
      caches.open(STATIC_CACHE).then(cache => cache.put(e.request, copy));
      return response;
    }))
  );
});
