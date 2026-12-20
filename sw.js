const CACHE_NAME = "mbanga-city-v2";

const FILES_TO_CACHE = [
  "./",
  "./index.html",
  "./manifest.json"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(FILES_TO_CACHE);
    })
  );

  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => {
      return Promise.all(
        keys
          .filter(key => key !== CACHE_NAME)
          .map(key => caches.delete(key))
      );
    })
  );

  self.clients.claim();
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;

  event.respondWith(
    fetch(event.request).catch(() => {
      return caches.match(event.request);
    })
  );
});

// Réception des notifications push
self.addEventListener("push", event => {
  let data = {};

  if (event.data) {
    data = event.data.json();
  }

  const titre = data.titre || "MBANGA CITY";
  const contenu = data.contenu || "Vous avez une nouvelle information.";

  event.waitUntil(
    self.registration.showNotification(titre, {
      body: contenu,
      icon: "./icon-192.png",
      badge: "./icon-192.png",
      data: {
        url: "./messages.html"
      }
    })
  );
});

// Ouverture de l'application après un clic
self.addEventListener("notificationclick", event => {
  event.notification.close();

  const url = event.notification.data?.url || "./";

  event.waitUntil(
    clients.matchAll({
      type: "window",
      includeUncontrolled: true
    }).then(windowClients => {
      for (const client of windowClients) {
        if ("focus" in client) {
          client.navigate(url);
          return client.focus();
        }
      }

      return clients.openWindow(url);
    })
  );
});
