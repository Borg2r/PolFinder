// Tjenestearbeider: gjør at appen åpner uten nett, og raskt på dårlig nett.
//
// Bare appens egne filer lagres (HTML, CSS, JavaScript, skrifter, ikoner). Alt under
// /api går alltid rett til tjeneren og lagres aldri her: minner og bilder er private,
// og skal ikke bli liggende i et lager som overlever utlogging.
//
// Hele appen lagres når arbeideren installeres – ikke bare det som hentes etter at den
// har tatt over. Første økt (innloggingen) henter alle modulene FØR arbeideren styrer
// siden, og en app som bare husker index.html, blir stående på «Minnebok» uten nett.
// Lista over filer finnes ved å følge lenkene: index.html → CSS, skrifter og main.js →
// alt main.js importerer, og så videre. Da trenger ingen å holde en liste ved like.
//
// Én versjon per sidevisning. En side som er lastet fra lageret, får resten av filene
// fra lageret også; en side fra nettet får dem fra nettet (og lageret bare når nettet
// svikter). Ellers kan en ny utgave av main.js møte en gammel store.js etter en
// oppdatering på tregt nett – og appen starter ikke.

// Utgaven av appen. Tjeneren skriver inn et fingeravtrykk av appens filer her når den sender
// sw.js (server/http/static.js), så hver ny utgave gir en ny arbeider med sitt eget,
// komplette lager – og det gamle slettes når den nye tar over (se «activate»).
const BUILD = 'dev';
const CACHE = `minnebok-${BUILD}`;
/** Så lenge venter en sidevisning på nettet før den lagrede appen vises i stedet. */
const NETWORK_WAIT_MS = 3000;
/** Startpunktene for gjennomgangen av appens filer. */
const ROOTS = ['/', '/manifest.webmanifest'];
/** Filtyper som hører til appen. Alt annet (data:, blob:, /api) følges ikke. */
const APP_FILE = /\.(?:js|css|woff2|svg|png|ico|webmanifest)$/;
/** Hvor mange filer som hentes samtidig når appen lagres. */
const PARALLEL = 6;
/** Så ofte appen lagres på nytt i bakgrunnen (se refreshInBackground), og når. */
const REFRESH_EVERY_MS = 24 * 60 * 60 * 1000;
const REFRESH_AFTER_MS = 10_000;
/** Når appen sist ble lagret – en liten oppføring i lageret som appen selv aldri ber om. */
const STAMP = '/__minnebok-lagret';

/** Sider (klienter) som ble vist fra lageret: filene deres skal også komme derfra. */
const fromCache = new Set();
/** Appen er lagret på nytt i denne levetiden til arbeideren (se refreshInBackground). */
let refreshed = false;

// ---------- Lagre hele appen ----------

/** Adressene en fil peker videre til – bare appens egne filer. */
function references(text, path, type) {
  const found = [];
  const patterns = [];
  if (type.includes('html')) patterns.push(/\b(?:href|src)="([^"]+)"/g);
  if (type.includes('css')) patterns.push(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g, /@import\s+['"]([^'"]+)['"]/g);
  if (type.includes('javascript')) {
    patterns.push(
      /\bfrom\s*['"]([^'"\n]+)['"]/g, // import … from '…' og export … from '…'
      /\bimport\s*['"]([^'"\n]+)['"]/g, // import '…'
      /\bimport\(\s*['"]([^'"\n]+)['"]\s*\)/g, // import('…')
    );
  }
  if (type.includes('manifest') || type.includes('json')) patterns.push(/"src"\s*:\s*"([^"]+)"/g);
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      let url;
      try {
        url = new URL(match[1], new URL(path, self.location.origin));
      } catch {
        continue;
      }
      if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) continue;
      if (APP_FILE.test(url.pathname)) found.push(url.pathname);
    }
  }
  return found;
}

/**
 * Henter appens filer fra nettet og legger dem i `cache`, ved å følge lenkene fra
 * index.html. En fil som ikke kan hentes, hoppes over: resten skal likevel lagres.
 */
async function storeApp(cache) {
  const seen = new Set();
  const queue = [...ROOTS];
  const visit = async (path) => {
    let response;
    try {
      // no-cache: spør tjeneren (med ETag), så det som lagres er den gjeldende utgaven.
      response = await fetch(path, { cache: 'no-cache' });
    } catch {
      return;
    }
    if (!response.ok || response.type !== 'basic') return;
    const type = response.headers.get('content-type') ?? '';
    const readable = /html|css|javascript|manifest|json/.test(type);
    const text = readable ? await response.clone().text() : '';
    await cache.put(path, response);
    for (const next of references(text, path, type)) {
      if (!seen.has(next)) queue.push(next);
    }
  };
  while (queue.length > 0) {
    const batch = [];
    while (queue.length > 0 && batch.length < PARALLEL) {
      const path = queue.shift();
      if (seen.has(path)) continue;
      seen.add(path);
      batch.push(visit(path));
    }
    await Promise.all(batch);
  }
  await cache.put(STAMP, new Response(String(Date.now())));
}

/**
 * Lagrer appen på nytt etter en vanlig oppstart fra nettet – høyst én gang i døgnet, og
 * først når oppstarten har fått nettet for seg selv. Filer som bare hentes ved behov
 * (bokredigereren), er da også ferske neste gang de trengs uten nett – ikke en eldre
 * utgave som ikke passer med resten.
 */
function refreshInBackground(event) {
  if (refreshed) return;
  refreshed = true;
  const run = async () => {
    const cache = await caches.open(CACHE);
    const stamp = await cache.match(STAMP);
    const storedAt = stamp ? Number(await stamp.text()) || 0 : 0;
    if (Date.now() - storedAt < REFRESH_EVERY_MS) return;
    await new Promise((resolve) => setTimeout(resolve, REFRESH_AFTER_MS));
    await storeApp(cache);
  };
  event.waitUntil(run().catch(() => {}));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(storeApp)
      .catch(() => {})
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

// ---------- Svar ----------

const isHtml = (response) => (response.headers.get('content-type') ?? '').startsWith('text/html');
const usable = (response) => response.ok && response.type === 'basic';

/**
 * En side i appen (/, /bok/123 …). Nettet først; svarer det ikke innen noen sekunder,
 * eller svarer det med en feil (502 mens tjeneren starter på nytt), vises den lagrede appen.
 */
async function respondToPage(event) {
  const { request } = event;
  const cache = await caches.open(CACHE);
  const cached = await cache.match('/');

  const network = fetch(request).then((response) => {
    // Bare HTML er appen. En lenke rett til /icons/icon.svg er også en «sidevisning», og
    // skal ikke ta plassen til index.html i lageret.
    if (usable(response) && isHtml(response)) event.waitUntil(cache.put('/', response.clone()));
    return response;
  });
  if (!cached) return network;

  // La nettforespørselen leve videre selv om vi svarer fra lageret: den fornyer kopien.
  event.waitUntil(network.catch(() => {}));
  return new Promise((resolve) => {
    let answered = false;
    const answer = (response, cachedShell) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      // Siden vises fra lageret: filene den ber om, skal komme derfra også (se øverst).
      if (cachedShell && event.resultingClientId) fromCache.add(event.resultingClientId);
      resolve(response);
    };
    const timer = setTimeout(() => answer(cached, true), NETWORK_WAIT_MS);
    network.then(
      (response) => {
        if (response.status >= 500) return answer(cached, true);
        if (!answered && usable(response) && isHtml(response)) refreshInBackground(event);
        return answer(response, false);
      },
      () => answer(cached, true),
    );
  });
}

/** En fil appen ber om (modul, stilark, skrift, ikon). Samme kilde som siden selv. */
async function respondToFile(event) {
  const { request } = event;
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached && fromCache.has(event.clientId)) return cached;

  try {
    const response = await fetch(request);
    if (usable(response)) {
      event.waitUntil(cache.put(request, response.clone()));
      return response;
    }
    // Tjeneren svikter (5xx): den lagrede kopien er bedre enn en app som ikke starter.
    if (response.status >= 500 && cached) return cached;
    return response;
  } catch (error) {
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
  // Sider i appen har ingen filendelse (tjeneren svarer index.html på alle slike).
  const page = request.mode === 'navigate' && !/\.[a-z0-9]+$/i.test(url.pathname);
  event.respondWith(page ? respondToPage(event) : respondToFile(event));
});
