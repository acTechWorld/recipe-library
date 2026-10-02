const CACHE = "sunday-shell-v2";
const APP_ROOT = new URL("./", self.registration.scope);
const SHELL = [APP_ROOT.toString(), new URL("manifest.webmanifest", APP_ROOT).toString()];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    const root = await cache.match(APP_ROOT);
    if (!root) throw new Error("Could not cache app shell.");
    const html = await root.text();
    const assets = [...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/gi)]
      .map((match) => new URL(match[1], APP_ROOT).toString())
      .filter((asset) => new URL(asset).origin === self.location.origin);
    await Promise.all(assets.map(async (asset) => {
      const response = await fetch(asset);
      if (!response.ok) throw new Error(`Could not cache app shell asset: ${asset}`);
      await cache.put(asset, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    fetch(event.request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        void caches.open(CACHE).then((cache) => cache.put(event.request, copy));
      }
      return response;
    }).catch(async () => (await caches.match(event.request)) || (await caches.match(APP_ROOT))),
  );
});
