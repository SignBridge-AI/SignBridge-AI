const SHELL_CACHE = "signbridge-shell-v38";
const ASSET_CACHE = "signbridge-assets-v1";
const IMAGE_CACHE = "signbridge-public-images-v1";
const ACTIVE_CACHES = new Set([SHELL_CACHE, ASSET_CACHE, IMAGE_CACHE]);
const pendingImages = new Map();
let storageRetryAt = 0;

self.addEventListener("message", event => {
  if (event.data?.type !== "forget-image" || !/^[a-f0-9-]{36}$/.test(event.data.id)) return;
  const path = "/api/gestures/" + event.data.id;
  event.waitUntil(caches.open(IMAGE_CACHE).then(cache => cache.delete(path, { ignoreSearch: true })));
});

async function publicImage(request) {
  const cache = await caches.open(IMAGE_CACHE).catch(() => null);
  const cached = await cache?.match(request).catch(() => null);
  if (cached) return cached;
  if (Date.now() < storageRetryAt) return new Response(null, { status: 503 });

  const response = await fetch(request);
  if (response.status === 503) storageRetryAt = Date.now() + 60000;
  if (cache && response.ok && response.headers.get("content-type") === "image/webp") {
    try {
      await cache.put(request, response.clone());
      const keys = await cache.keys();
      const path = new URL(request.url).pathname;
      const stale = keys.filter(key => key.url !== request.url && new URL(key.url).pathname === path);
      await Promise.all([...stale, ...keys.slice(0, -500)].map(key => cache.delete(key)));
    } catch {
      // A full or unavailable browser cache must not block image display.
    }
  }
  return response;
}

function sharedImage(request) {
  if (!pendingImages.has(request.url)) {
    pendingImages.set(request.url, publicImage(request).finally(() => pendingImages.delete(request.url)));
  }
  return pendingImages.get(request.url).then(response => response.clone());
}

// Keep initial pre-cache lightweight; large models (5.46 MB) & sign images cache on first use.
const CORE_PRECACHE = [
  "./css/styles.css?v=45",
  "./scripts/nav.js?v=18",
  "./assets/unavailable.svg",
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
    if (/^\/api\/gestures\/[a-f0-9-]{36}$/.test(url.pathname) && /^\?image=[a-f0-9]{24}$/.test(url.search)) {
      event.respondWith(sharedImage(request));
      return;
    }
    if (url.pathname.startsWith("/api/")) return;
    // Keep development assets fresh when running the local server.
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      if (request.mode === "navigate" || /^(\/scripts|\/css|\/models|\/assets)\//.test(url.pathname)) {
        event.respondWith(networkFirst(request, SHELL_CACHE));
      }
      return;
    }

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
