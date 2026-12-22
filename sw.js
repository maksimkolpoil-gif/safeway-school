const VERSION = "safeway-v43";
const SHELL = [
  "./index.html",
  "./map.html",
  "./privacy.html",
  "./cookies.html",
  "./css/app.css",
  "./css/legal.css",
  "./js/legal.js",
  "./js/app.js",
  "./js/geo.js",
  "./js/routing.js",
  "./js/safety.js",
  "./js/citydata.js",
  "./js/nav.js",
  "./js/hazard-board.js",
  "./js/family-db.js",
  "./js/desk.js",
  "./data/places.json",
  "./data/folk-places.json",
  "./data/safety-zones.json",
  "./data/city-data.json",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./vendor/leaflet/leaflet.css",
  "./vendor/leaflet/leaflet.js",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== "tiles").map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Тайлы карты: сначала кэш (карта открывается без интернета там, где уже смотрели)
  if (
    url.hostname === "tile.openstreetmap.de" ||
    url.hostname === "tile.openstreetmap.fr" ||
    url.hostname.endsWith(".tile.openstreetmap.fr") ||
    url.hostname.endsWith("tile.openstreetmap.org")
  ) {
    e.respondWith(
      caches.open("tiles").then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        try {
          const res = await fetch(req);
          if (res && (res.ok || res.type === "opaque")) c.put(req, res.clone());
          return res;
        } catch (err) {
          if (hit) return hit;
          throw err;
        }
      })
    );
    return;
  }

  // Фото мест запрашиваются заново: кэш не должен оставлять пустой ответ.
  if (url.origin === location.origin && url.pathname.startsWith("/api/")) {
    e.respondWith(fetch(req));
    return;
  }

  // Файлы приложения: сначала сеть (чтобы обновления приходили сразу), без сети — кэш
  if (url.origin === location.origin || url.hostname === "unpkg.com") {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(VERSION).then((c) => c.put(req, res.clone()));
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }))
    );
  }
});
