// Written to /sw.js at build time by astro.config.mjs, which fills in the lists.
const precache = self.PRECACHE;
const assets = new Set(self.ASSETS);
const cacheName = 'files';

// Taking over comes first, because threads only work on pages that pass through here.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) =>
  // The browser asks for a page while this worker is still starting.
  event.waitUntil(Promise.all([self.clients.claim(), self.registration.navigationPreload?.enable()])),
);

// Pages ask for the rest once they have loaded.
self.addEventListener('message', (event) => {
  if (event.data === 'precache') event.waitUntil(update());
});

/** Stores the files of this build and drops those of older ones. */
async function update() {
  const cache = await caches.open(cacheName);
  const build = self.ASSETS.join();
  const stored = await cache.match('/build');
  if ((await stored?.text()) === build) return;
  const known = new Set((await cache.keys()).map(({ url }) => new URL(url).pathname));
  // Hashed files never change, so only new ones are downloaded.
  await Promise.all(
    precache.filter((path) => !known.has(path) || !path.startsWith('/_astro/')).map(async (path) => {
      const response = await fetch(path, { cache: 'no-cache' });
      if (response.ok) await cache.put(path, isolated(response));
    }),
  );
  for (const path of known) if (path.startsWith('/_astro/') && !assets.has(path)) await cache.delete(path);
  await cache.put('/build', new Response(build));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (request.mode === 'navigate') event.respondWith(page(event, url));
  else if (url.pathname.startsWith('/_astro/')) event.respondWith(cacheFirst(request, url));
  else event.respondWith(refresh(event, url));
});

async function cacheFirst(request, { pathname }) {
  const cache = await caches.open(cacheName);
  // Connections of phones drop now and then, and a tool cannot work with a part missing.
  for (const wait of [100, 400, 1500]) {
    const cached = await cache.match(pathname);
    if (cached) return cached;
    try {
      return await keep(cache, pathname, await fetch(request));
    } catch {
      await new Promise((resolve) => setTimeout(resolve, wait));
      // Safari fails the same request again, even when others get the file.
      request = new Request(pathname, { cache: 'reload' });
    }
  }
  return keep(cache, pathname, await fetch(request));
}

/** Stores a file on its way to the page. Without room for it the page still gets it. */
async function keep(cache, pathname, response) {
  const result = isolated(response);
  if (result.ok) {
    await cache.put(pathname, result.clone()).catch((error) => {
      if (error.name !== 'QuotaExceededError') throw error;
    });
  }
  return result;
}

/** The stored copy at once, and a new one for the next time. */
async function refresh(event, { pathname }) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(pathname);
  const fresh = fetch(event.request).then((response) => keep(cache, pathname, response));
  if (!cached) return fresh;
  event.waitUntil(fresh.catch(() => {}));
  return cached;
}

/** Pages come from the network, unless it is gone or slow. */
async function page(event, { pathname }) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(pathname);
  const fresh = Promise.resolve(event.preloadResponse).then(async (preloaded) => keep(cache, pathname, preloaded ?? (await fetch(event.request))));
  if (!cached) return fresh;
  event.waitUntil(fresh.catch(() => {}));
  const slow = new Promise((resolve) => setTimeout(resolve, 2500, cached));
  return Promise.race([fresh.catch(() => cached), slow]);
}

/** Adds the headers that threaded WebAssembly needs. GitHub Pages cannot send them. */
function isolated(response) {
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
