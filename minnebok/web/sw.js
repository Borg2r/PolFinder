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
// Alt eller ingenting: svikter én eneste fil under installasjonen (nettet faller ut i en
// tunnel, tjeneren svarer 502 midt i en oppdatering), blir den nye arbeideren aldri tatt
// i bruk. Den gamle og dens komplette lager blir stående, og nettleseren prøver igjen
// neste gang appen åpnes. Ellers ville en halvferdig installasjon slettet det gamle
// lageret – og appen ikke lenger startet uten nett.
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
/**
 * Så lenge får én fil bruke når appen lagres. En forespørsel som henger, skal ikke holde
 * installasjonen åpen for alltid: da gir vi opp, og nettleseren prøver igjen senere.
 */
const FETCH_TIMEOUT_MS = 20_000;

/** Sider (klienter) som ble vist fra lageret: filene deres skal også komme derfra. */
const fromCache = new Set();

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
 * index.html. Kaster hvis én eneste fil ikke kan hentes: et lager som mangler noe, skal
 * aldri tas i bruk (se øverst).
 */
async function storeApp(cache) {
  const seen = new Set();
  const queue = [...ROOTS];
  const visit = async (path) => {
    // Tidsgrensa gjelder hele svaret, også mens innholdet leses. AbortController og en
    // vanlig tidtaker, ikke AbortSignal.timeout(): den finnes først fra Safari 16, og på
    // iOS 15 ville kallet kastet en feil – og ingen installasjon noensinne lykkes.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      // no-cache: spør tjeneren (med ETag), så det som lagres er den gjeldende utgaven.
      const response = await fetch(path, { cache: 'no-cache', signal: controller.signal });
      if (!response.ok || response.type !== 'basic') {
        // Svaret leses ikke, men må lukkes. Ellers holder det på forbindelsen, og etter noen
        // få slike står resten av hentingene i kø for alltid.
        if (response.body) await response.body.cancel().catch(() => {});
        throw new Error(`Fikk ikke lagret ${path}: ${response.status}`);
      }
      const type = response.headers.get('content-type') ?? '';
      const readable = /html|css|javascript|manifest|json/.test(type);
      const text = readable ? await response.clone().text() : '';
      await cache.put(path, response);
      for (const next of references(text, path, type)) {
        if (!seen.has(next)) queue.push(next);
      }
    } finally {
      clearTimeout(timer);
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
    // Hele puljen får bli ferdig før en feil sendes videre, så ingen fil legges i lageret
    // etter at det er slettet (se «install»).
    const failed = (await Promise.allSettled(batch)).find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
}

// Lageret er komplett før arbeideren tar over, og hver utgave har sitt eget. Filene endrer
// seg ikke innenfor en utgave, så det trengs ingen lagring på nytt senere: en ny utgave
// kommer med en ny arbeider. (Svar fra nettet legges bare inn der lageret mangler noe – se
// «Svar».)
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(storeApp)
      .then(
        () => self.skipWaiting(),
        async (error) => {
          // Installasjonen avvises: arbeideren blir aldri tatt i bruk, og det halvfulle
          // lageret ryddes bort. (Uten utgave fra tjeneren deler alle arbeidere navnet
          // «minnebok-dev», og da kan lageret være det den gamle arbeideren bruker.)
          if (BUILD !== 'dev') await caches.delete(CACHE);
          throw error;
        },
      ),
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

// Et svar fra nettet skrives aldri over det som alt ligger i lageret. Feiler en oppdatering,
// står den gamle arbeideren mens tjeneren alt sender den nye utgaven – og ett vanlig besøk
// ville da fylt det gamle lageret med nye filer, ved siden av gamle som ikke ble hentet.
// Uten nett fikk appen så en blanding av utgaver (se øverst). Bare det som mangler, legges inn.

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
    if (!cached && usable(response) && isHtml(response)) event.waitUntil(cache.put('/', response.clone()));
    return response;
  });
  if (!cached) return network;

  // La nettforespørselen bli ferdig selv om vi svarer fra lageret.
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
      if (!cached) event.waitUntil(cache.put(request, response.clone()));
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
