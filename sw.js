const CACHE = 'fishguides-offline-v2';
const STATIC_PREFIX = '/assets/';

const CORE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  // icons (если они есть в сборке)
  '/favicon.ico',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png',
  '/apple-touch-icon.png',
];

async function safeAddAll(cache, urls) {
  // addAll падает, если хотя бы один url 404 — поэтому делаем поштучно.
  await Promise.all(
    urls.map(async (u) => {
      try {
        const r = await fetch(u, { cache: 'no-store' });
        if (!r || !r.ok) return;
        await cache.put(u, r.clone());
      } catch {
        // ignore
      }
    })
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await safeAddAll(cache, CORE_URLS);
    })()
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

function isSameOrigin(request) {
  try {
    const url = new URL(request.url);
    return url.origin === self.location.origin;
  } catch {
    return false;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (!isSameOrigin(request)) return;

  const url = new URL(request.url);
  const pathname = url.pathname;

  // Статика: Stale-While-Revalidate для /assets/*
  if (pathname.startsWith(STATIC_PREFIX)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(request);
        const fetchPromise = fetch(request)
          .then(async (response) => {
            try {
              if (response && response.ok) {
                const copy = response.clone();
                await cache.put(request, copy);
              }
            } catch {}
            return response;
          })
          .catch(() => undefined);

        if (cached) {
          event.waitUntil(fetchPromise);
          return cached;
        }

        const fresh = await fetchPromise;
        return fresh || (await cache.match('/'));
      })()
    );
    return;
  }

  // Навигация и core: Network-First (кэш-фолбэк)
  const isNavigation = request.mode === 'navigate' || pathname === '/' || pathname.endsWith('/index.html');
  if (isNavigation) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const response = await fetch(request);
          if (response && response.ok) {
            cache.put(request, response.clone()).catch(() => {});

            // На первом посещении докэшируем основные ассеты/бандлы.
            // Vite обычно раздаёт /assets/* — они будут закэшированы SW по SWR.
            // Дополнительно кешируем манифест/иконки/главную.
            safeAddAll(cache, CORE_URLS).catch(() => {});
          }
          return response;
        } catch {
          const cached = await cache.match(request);
          return cached || (await cache.match('/'));
        }
      })()
    );
    return;
  }

  // Остальные GET-запросы: кешируем best-effort при успешном ответе, но не держим offline-CRITICAL.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(request);
        if (response && response.ok) {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      } catch {
        return (await cache.match(request)) || (await cache.match('/'));
      }
    })()
  );
});
});
