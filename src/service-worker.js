// Written to /sw.js at build time by astro.config.mjs, which fills in the lists.
const precache = self.PRECACHE;
const assets = new Set(self.ASSETS);
const cacheName = 'files';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      const known = new Set((await cache.keys()).map(({ url }) => new URL(url).pathname));
      // Hashed files never change, so only new ones are downloaded.
      await Promise.all(
        precache.filter((path) => !known.has(path) || !path.startsWith('/_astro/')).map(async (path) => {
          const response = await fetch(path, { cache: 'no-cache' });
          if (response.ok) await cache.put(path, isolated(response));
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      for (const request of await cache.keys()) {
        const { pathname } = new URL(request.url);
        if (pathname.startsWith('/_astro/') && !assets.has(pathname)) await cache.delete(request);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  event.respondWith(url.pathname.startsWith('/_astro/') ? cacheFirst(request, url) : networkFirst(request, url));
});

async function cacheFirst(request, { pathname }) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(pathname);
  if (cached) return cached;
  const response = isolated(await fetch(request));
  if (response.ok) await cache.put(pathname, response.clone());
  return response;
}

async function networkFirst(request, { pathname }) {
  const cache = await caches.open(cacheName);
  try {
    const response = isolated(await fetch(request));
    if (response.ok) await cache.put(pathname, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(pathname);
    if (cached) return cached;
    throw error;
  }
}

/** Adds the headers that threaded WebAssembly needs. GitHub Pages cannot send them. */
function isolated(response) {
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
