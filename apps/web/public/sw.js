const SHELL_CACHE = 'krikbuzz-shell-v1';
const STATIC_CACHE = 'krikbuzz-static-v1';
const APP_SHELL = [
  '/',
  '/manifest.webmanifest',
  '/icons/krikbuzz-192.png',
  '/icons/krikbuzz-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const response = await fetch('/');
      if (!response.ok) throw new Error(`App shell request failed (${response.status})`);
      const html = await response.clone().text();
      const assets = Array.from(
        html.matchAll(/(?:src|href)=["']([^"']*\/_next\/static\/[^"']+)["']/g),
        (match) => new URL(match[1], self.location.origin).href,
      );
      const cache = await caches.open(SHELL_CACHE);
      await cache.put('/', response);
      await cache.addAll([...APP_SHELL.slice(1), ...new Set(assets)]);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter(
            (key) =>
                (key.startsWith('krikbuzz-shell-') && key !== SHELL_CACHE) ||
                (key.startsWith('krikbuzz-static-') && key !== STATIC_CACHE),
          )
          .map((key) => caches.delete(key)),
      ),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname === '/api' ||
    url.pathname.startsWith('/api/') ||
    url.pathname === '/ws' ||
    url.pathname.startsWith('/ws/')
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches
              .open(SHELL_CACHE)
              .then((cache) => cache.put('/', copy))
              .catch((error) => console.warn('Unable to update the app shell cache', error));
          }
          return response;
        })
        .catch(async () => (await caches.match('/')) ?? Response.error()),
    );
    return;
  }

  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ??
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              void caches
                .open(STATIC_CACHE)
                .then((cache) => cache.put(request, copy))
                .catch((error) => console.warn('Unable to cache a static asset', error));
            }
            return response;
          }),
      ),
    );
  }
});

self.addEventListener('push', (event) => {
  const payload = event.data ? event.data.json() : {};
  event.waitUntil(
    self.registration.showNotification(payload.title || 'Wicket!', {
      body: payload.body || 'A wicket has fallen.',
      tag: payload.tag || 'krikbuzz-wicket',
      data: { url: payload.url || '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data.url || '/', self.location.origin);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((client) => new URL(client.url).origin === target.origin);
      if (existing) return existing.focus();
      return self.clients.openWindow(target.href);
    }),
  );
});
