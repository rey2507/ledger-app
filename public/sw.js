/*
 * Ledger App service worker.
 *
 * This app is a server-rendered, authenticated ledger: every HTML document and
 * every API response depends on the signed-in session and can contain private
 * financial data. So the worker deliberately caches *only* the public icon set
 * and the manifest. It never stores documents, RSC payloads, API responses or
 * anything fetched with the session cookie — not on install, not at runtime.
 *
 * That means: no stale balances, no cross-account leakage after sign-out, and
 * no offline access to someone else's data. The trade-off is that signed-out
 * offline use shows the browser's network error instead of a cached shell.
 */

// Bump when a precached file's bytes change: activate() drops older caches.
const CACHE = "ledger-static-v2";

// Public, session-independent files only.
const PRECACHE = [
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
  // Two short saved-entry sounds. Public and session-free, like the icons.
  "/sounds/money-in.wav",
  "/sounds/money-out.wav",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(
        PRECACHE.map(async (url) => {
          // A missing optional asset must not fail the whole install, and one
          // failed fetch must not leave a hole in the cache until the next
          // release. Try twice, then move on.
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              // Bypass the HTTP cache so a new worker never precaches stale bytes.
              await cache.add(new Request(url, { cache: "reload" }));
              return;
            } catch {
              // try again
            }
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Documents, API routes and RSC/payload requests are never served from cache.
  if (request.mode === "navigate" || request.destination === "document") return;
  if (url.pathname.startsWith("/api/")) return;

  // Only paths that install() precaches are served from cache. A path that is
  // not listed here goes to the network, so an older client with an incomplete
  // cache still plays the sound instead of failing.
  const isPublicStatic =
    url.pathname.startsWith("/icons/") ||
    url.pathname.startsWith("/sounds/") ||
    url.pathname === "/manifest.webmanifest";
  if (!isPublicStatic) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })(),
  );
});
