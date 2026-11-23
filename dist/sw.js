/* Nazorat CRM — offline app shell.
 * index.html yoki ikonkalar o'zgarsa CACHE_VERSION ni oshiring. */
const CACHE_VERSION = "nazorat-crm-v3";

const APP_SHELL = [
  "./index.html",
  "./manifest.json",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  // Sinxronlash serveri kabi tashqi so'rovlarga aralashmaymiz.
  if (new URL(request.url).origin !== self.location.origin) return;

  // Sahifa: avval tarmoq (yangilanish darhol ko'rinadi), oflayn bo'lsa kesh.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put("./index.html", copy));
          }
          return response;
        })
        .catch(() =>
          caches
            .match("./index.html")
            .then((cached) => cached || Response.error())
        )
    );
    return;
  }

  // Ikonka va manifest: keshdan, bo'lmasa tarmoqdan.
  event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
});
