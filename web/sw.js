const SHELL_CACHE = "signbridge-shell-v16";
const ASSET_CACHE = "signbridge-assets-v1";
const ACTIVE_CACHES = new Set([SHELL_CACHE, ASSET_CACHE]);

// Keep initial pre-cache lightweight; large models (5.46 MB) & sign images cache on first use.
const CORE_PRECACHE = [
  "./css/styles.css?v=2",
  "./scripts/nav.js",
  "./logo.png",
  "./models/gestures.json?v=5",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(CORE_PRECACHE))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("signbridge-") && !ACTIVE_CACHES.has(key))
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && response.ok) {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const networkPromise = fetch(request)
    .then((response) => {
      if (response && response.ok) {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })
    .catch(() => null);

  return cached || (await networkPromise);
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw new Error("Offline and not cached");
  }
}

function isMediaPipeCdn(url) {
  return (
    (url.hostname === "cdn.jsdelivr.net" && url.pathname.includes("@mediapipe/tasks-vision")) ||
    (url.hostname === "storage.googleapis.com" && url.pathname.includes("/mediapipe-models/"))
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (!url.protocol.startsWith("http")) return;

  if (url.origin === self.location.origin) {
    if (url.pathname.endsWith("/sw.js")) return;

    if (request.mode === "navigate") {
      event.respondWith(networkFirst(request, SHELL_CACHE));
      return;
    }

    if (
      url.pathname.startsWith("/models/") ||
      url.pathname === "/favicon.ico"
    ) {
      event.respondWith(cacheFirst(request, ASSET_CACHE));
      return;
    }

    if (
      url.pathname.startsWith("/assets/") ||
      url.pathname === "/logo.png"
    ) {
      event.respondWith(staleWhileRevalidate(request, ASSET_CACHE));
      return;
    }

    if (
      url.pathname.startsWith("/css/") ||
      url.pathname.startsWith("/scripts/") ||
      url.pathname === "/site.webmanifest"
    ) {
      event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
      return;
    }
    return;
  }

  if (isMediaPipeCdn(url)) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
  }
});
