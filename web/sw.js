// Hxo's service worker (push.xo): shows the server's notifications, sets
// the Home Screen badge, and opens the session a notification names. It
// caches nothing: the app always loads from the server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function setBadge(n) {
  const nav = self.navigator;
  if (!nav || !nav.setAppBadge) return Promise.resolve();
  return (n > 0 ? nav.setAppBadge(n) : nav.clearAppBadge()).catch(() => {});
}

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data ? e.data.text() : '' }; }
  const sid = d.sid || '';
  // Safari requires every push to show a notification.
  const shown = self.registration.showNotification(d.title || 'Hxo', {
    body: d.body || '',
    tag: sid || d.kind || 'hxo',
    icon: '/assets/icon-192.png',
    data: { url: d.url || '/', sid },
  });
  e.waitUntil(Promise.all([shown, typeof d.badge === 'number' ? setBadge(d.badge) : Promise.resolve()]));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  const url = data.url || '/';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if ('focus' in w) {
        w.postMessage({ type: 'open', sid: data.sid || '', url });
        return w.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});

// The browser replaced the subscription (keys rotated): tell the server.
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const r = await fetch('/push/key', { credentials: 'same-origin' });
    if (!r.ok) return;
    const { key } = await r.json();
    const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((key.length + 3) % 4)), (c) => c.charCodeAt(0));
    const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
    const j = sub.toJSON();
    await fetch('/push/subscribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, name: 'Renewed subscription' }),
    });
  })().catch(() => {}));
});
