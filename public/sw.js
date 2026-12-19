/**
 * Offline shell for the BetBet website.
 *
 * The build replaces the two placeholders below with the list of files it just
 * emitted (hashed bundles included) and a cache name that fingerprints their
 * bytes, so a new build installs a new cache and drops the previous one.
 */

const PRECACHE = '__PRECACHE__';
const CACHE = '__CACHE__';
const SHELL = '/index.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // One missing file must not block the install; the rest still works.
      await Promise.all(PRECACHE.map((url) => cache.add(url).catch(() => undefined)));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // This origin is ours alone: a new build drops every earlier cache.
      for (const key of await caches.keys()) {
        if (key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;

  const pathname = new URL(request.url).pathname;
  const isDivulgar = pathname === '/divulgar' || pathname.startsWith('/divulgar/');

  if (request.mode === 'navigate') {
    // Online the network always wins, so a deploy is never held back. Offline we
    // answer with this build's own shell, whose assets are all precached.
    if (isDivulgar) {
      event.respondWith(
        fetch(request).catch(async () =>
          (await caches.match('/divulgar/index.html', { ignoreVary: true })) ||
          (await caches.match(SHELL, { ignoreVary: true })) ||
          Response.error(),
        ),
      );
      return;
    }
    event.respondWith(fetch(request).catch(() => caches.match(SHELL, { ignoreVary: true })));
    return;
  }

  // The promo page's scripts and images are not hashed, so they always try the
  // network first. A stale worker can then never serve an old script beside a
  // new page. Offline, the last cached copy is still used.
  if (isDivulgar) {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(CACHE);
            await cache.put(request, response.clone());
          }
          return response;
        } catch {
          return (
            (await caches.match(request, { ignoreVary: true, ignoreSearch: true })) ||
            Response.error()
          );
        }
      })(),
    );
    return;
  }

  // Only files this build precached are served from the cache, so an API
  // response or an outdated asset can never come from here. ignoreVary keeps a
  // host that answers `Vary: Origin` from making every lookup miss.
  event.respondWith(caches.match(request, { ignoreVary: true }).then((hit) => hit || fetch(request)));
});

/**
 * Result notifications. This is the part that keeps working with every tab
 * closed — the page may not be running at all when a ticket closes.
 */
self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    message = {};
  }
  event.waitUntil(
    self.registration.showNotification(message.title || 'BetBet', {
      body: message.body || 'Tens resultados novos.',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: message.tag || 'betbet',
      data: { url: message.url || '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification.data?.url || '/';
  event.waitUntil(
    (async () => {
      // An app already open is focused instead of opening a second copy — and
      // taken to the ticket the notification names, not left on whatever the
      // player was reading.
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin) {
          await client.focus();
          try {
            if (await client.navigate(target)) return;
          } catch {
            /* an uncontrolled page cannot be steered; open it instead */
          }
          await self.clients.openWindow(target);
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});
