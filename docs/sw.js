// Service worker: nett først, mellomlager som reserve. Da får brukeren siste
// versjon når det er dekning, og appen (med butikklista) virker uten.
//
// Finnes det en lagret kopi, venter vi høyst noen sekunder på nettet. På en
// forbindelse som henger (kjeller, fjell, tog) svarer vi da fra lageret, mens
// nettforespørselen får gå ferdig i bakgrunnen og fornyer kopien til neste gang.

const CACHE = 'polfinder-v2';
const NETWORK_WAIT_MS = 3000;
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'js/app.js',
  'js/compass.js',
  'js/declination.js',
  'js/geo.js',
  'js/heading.js',
  'js/stores.js',
  'data/stores.json',
  'fonts/overpass-latin-wght-normal.woff2',
  'icons/icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

async function respond(event) {
  const { request } = event;
  const cache = await caches.open(CACHE);
  const navigation = request.mode === 'navigate';
  const cached =
    (await cache.match(request, { ignoreSearch: navigation })) ?? (navigation ? await cache.match('index.html') : undefined);

  const network = fetch(request).then((response) => {
    if (response.ok && response.type === 'basic') event.waitUntil(cache.put(request, response.clone()));
    return response;
  });
  if (!cached) return network;

  // La nettforespørselen leve videre selv om vi svarer fra lageret.
  event.waitUntil(network.catch(() => {}));
  const patience = new Promise((resolve) => setTimeout(() => resolve(cached), NETWORK_WAIT_MS));
  return Promise.race([network.catch(() => cached), patience]);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(respond(event));
});
