/* Chef cocks service worker: shows notifications and opens the right page when one is tapped.
   It does not cache anything, so the site itself always loads fresh. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
 let n = {};
 try { n = e.data.json().notification || {}; } catch { /* show the fallback text */ }
 // Every push must show something, or the phone withdraws the permission.
 e.waitUntil(self.registration.showNotification(n.title || 'Chef cocks', {
  body: n.body || 'There is news on Chef cocks.',
  tag: n.tag,
  icon: '/icons/icon-192.png',
  data: { hash: (String(n.navigate || '').match(/#[a-z]+$/) || ['#calendar'])[0] },
 }));
});

self.addEventListener('notificationclick', e => {
 e.notification.close();
 const hash = (e.notification.data && e.notification.data.hash) || '#calendar';
 e.waitUntil((async () => {
  const open = (await self.clients.matchAll({ type:'window', includeUncontrolled:true })).find(c => new URL(c.url).pathname === '/');
  if (!open) return self.clients.openWindow('/' + hash);
  open.postMessage({ open:hash });
  return open.focus();
 })());
});
