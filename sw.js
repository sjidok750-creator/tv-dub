// 이 일꾼은 아무 요청도 가로채지 않는다. 예전 판(12.19 · 7~10)의 일꾼이 아이폰에서 화면 열기를 막을 수 있어,
// 그 자리를 이 빈 일꾼이 차지한 뒤 보관해 둔 파일을 지우고 스스로 물러난다.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  try { for (const k of await caches.keys()) await caches.delete(k); } catch { /* 지울 것이 없음 */ }
  try { await self.clients.claim(); } catch { /* 붙을 화면이 없음 */ }
  try { await self.registration.unregister(); } catch { /* 이미 물러남 */ }
})()));
