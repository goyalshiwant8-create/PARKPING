/* ParkPing service worker — Web Push display + notification click handling.
 * Deliberately has no fetch/cache handler so the SPA always stays fresh.
 */

const DEFAULT_ICON = '/icons/icon-192.png';
const DEFAULT_BADGE = '/icons/badge-96.png';
const DEFAULT_URL = '/dashboard';

// Take over as soon as a new worker is ready so push events are never missed.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch {
      data = { body: event.data.text() };
    }
  }
  if (!data || typeof data !== 'object') data = {};

  const title = typeof data.title === 'string' && data.title.trim() ? data.title : 'ParkPing Alert';
  const options = {
    body:
      typeof data.body === 'string' && data.body.trim()
        ? data.body
        : 'Someone scanned your ParkPing QR code.',
    icon: typeof data.icon === 'string' && data.icon ? data.icon : DEFAULT_ICON,
    badge: typeof data.badge === 'string' && data.badge ? data.badge : DEFAULT_BADGE,
    // Sound + vibration + heads-up banner for urgent parking alerts.
    silent: false,
    vibrate: [200, 100, 200, 100, 200],
    tag: typeof data.tag === 'string' && data.tag ? data.tag : 'parkping-alert',
    renotify: true,
    requireInteraction: true,
    data: {
      url: typeof data.url === 'string' && data.url ? data.url : DEFAULT_URL,
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawUrl =
    (event.notification.data && event.notification.data.url) || DEFAULT_URL;
  let targetUrl;
  try {
    targetUrl = new URL(rawUrl, self.location.origin).href;
  } catch {
    targetUrl = new URL(DEFAULT_URL, self.location.origin).href;
  }

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of windowClients) {
        try {
          if (new URL(client.url).origin !== self.location.origin) continue;
          const focused = await client.focus();
          const target = focused || client;
          if (target.url !== targetUrl && typeof target.navigate === 'function') {
            await target.navigate(targetUrl).catch(() => {});
          }
          return;
        } catch {
          // Try the next open tab, then fall back to opening a new window.
        }
      }

      await self.clients.openWindow(targetUrl);
    })()
  );
});
