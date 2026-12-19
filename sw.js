// 앱 파일은 켤 때마다 서버에 새것이 있는지 물어 받는다(아이폰이 옛 화면을 붙들지 못하게).
// 받은 것은 보관해 두고, 인터넷이 안 될 때만 보관한 것을 쓴다. 다른 곳(구글·자막·인식 모델)으로 가는 요청은 건드리지 않는다.
const CACHE = 'tvdub-shell';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    try {
      const fresh = await fetch(req.url, { cache: 'no-cache' });
      if (fresh.ok) { const c = await caches.open(CACHE); await c.put(req.url, fresh.clone()); }
      return fresh;
    } catch (err) {
      const kept = await caches.match(req.url);
      if (kept) return kept;
      throw err;
    }
  })());
});
