// Tjenestearbeider: gjør at appen åpner uten nett, og raskt på dårlig nett.
//
// Bare appens egne filer lagres (HTML, CSS, JavaScript, skrifter, ikoner). Alt under
// /api går alltid rett til tjeneren og lagres aldri her: minner og bilder er private,
// og skal ikke bli liggende i et lager som overlever utlogging.
//
// Nett først, lager som reserve. Finnes en lagret kopi, venter vi høyst noen sekunder
// på nettet; forespørselen får gå ferdig i bakgrunnen og fornyer kopien til neste gang.

const CACHE = 'minnebok-v1';
const NETWORK_WAIT_MS = 3000;
// Nok til at appen starter første gang uten nett. Resten lagres etter hvert som det hentes.
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon.svg'];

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
  // Alle sider i appen er samme fil: /bok/123 uten nett skal gi appen, ikke en feilside.
  const key = request.mode === 'navigate' ? '/' : request;
  const cached = await cache.match(key);

  const network = fetch(request).then((response) => {
    if (response.ok && response.type === 'basic') event.waitUntil(cache.put(key, response.clone()));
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
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
  event.respondWith(respond(event));
});
