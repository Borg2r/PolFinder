// Felles kode for å hente Vinmonopol-butikker fra OpenStreetMap (Overpass API).
// Brukes både av scripts/update-stores.mjs (Node) og som reserveløsning i nettleseren,
// så her er det verken DOM- eller Node-avhengigheter.

/** Offentlige Overpass-tjenere, prøvd i rekkefølge. Alle sender CORS-hoder. */
export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

// Fastlands-Norge (sør, vest, nord, øst). Merkevaren finnes bare i Norge, så en
// enkel ramme er like treffsikker som landegrensa – og mye billigere for tjeneren.
const NORWAY_BBOX = '57.5,4.0,71.5,31.8';

// Vinmonopolet i OpenStreetMaps merkevareregister (name-suggestion-index).
const BRAND_WIKIDATA = 'Q1740534';
const NAME_KEYS = ['brand', 'name', 'operator'];

// En butikk regnes som et Vinmonopol når den er en butikk (shop=*) og enten bærer
// merkevare-ID-en, Vinmonopolets butikknummer, eller har «Vinmonopolet» i navn,
// merke eller driver. Longyearbyens «Nordpolet» og andre alkoholutsalg (taxfree,
// gårdsutsalg) faller dermed utenfor, og nedlagte butikker (disused:shop) likeså.
//
// Hver linje i spørringen MÅ begynne med et eksakt nøkkel=verdi-filter. Det slår
// Overpass opp direkte i indeksen sin. Uten det (bare «har nøkkelen shop» pluss et
// tekstsøk) må tjeneren lete gjennom alt som finnes i området, og et helt land
// ender i tidsavbrudd. At objektet faktisk er en butikk, sjekkes i isStore().
function selectors(filter = '') {
  return [
    `  nwr["brand:wikidata"="${BRAND_WIKIDATA}"]${filter};`,
    `  nwr["shop"="alcohol"]["ref:vinmonopolet"]${filter};`,
    ...NAME_KEYS.map((key) => `  nwr["shop"="alcohol"]["${key}"~"vinmonopolet",i]${filter};`),
  ].join('\n');
}

/** Alle Vinmonopol i Norge. */
export function countryQuery() {
  return `[out:json][timeout:60][bbox:${NORWAY_BBOX}];
(
${selectors()}
);
out center tags;`;
}

/** Vinmonopol innenfor en radius (meter) rundt et punkt. */
export function aroundQuery(lat, lon, radiusM) {
  const around = `(around:${Math.round(radiusM)},${lat.toFixed(5)},${lon.toFixed(5)})`;
  return `[out:json][timeout:25];
(
${selectors(around)}
);
out center tags;`;
}

const clean = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const isVinmonopolet = (value) => /vinmonopolet/i.test(value);

function isStore(tags) {
  if (!tags.shop) return false;
  return (
    tags['brand:wikidata'] === BRAND_WIKIDATA ||
    Boolean(clean(tags['ref:vinmonopolet'])) ||
    NAME_KEYS.some((key) => isVinmonopolet(clean(tags[key])))
  );
}

/** Lager et lesbart butikknavn av OSM-taggene. */
export function storeName(tags = {}) {
  const branch = clean(tags.branch);
  if (branch) return isVinmonopolet(branch) ? branch : `Vinmonopolet ${branch}`;

  for (const candidate of [clean(tags.official_name), clean(tags.name), clean(tags.alt_name)]) {
    if (!isVinmonopolet(candidate)) continue;
    // «Vinmonopolet Majorstuen», «Vinmonopolet, Bergen Storsenter», «Vinmonopolet - Ski», «AS Vinmonopolet» …
    const rest = candidate
      .replace(/vinmonopolet/i, '')
      .replace(/(^|\s)A\/?S(?=\s|$)/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[\s,–—\-:()]+|[\s,–—\-:()]+$/g, '');
    if (rest.length > 1) return `Vinmonopolet ${rest}`;
  }
  return 'Vinmonopolet';
}

function storeAddress(tags = {}) {
  const street = clean(tags['addr:street']) || clean(tags['addr:place']);
  const number = clean(tags['addr:housenumber']);
  const line = street ? (number ? `${street} ${number}` : street) : '';
  const city = clean(tags['addr:city']);
  return { addr: line, city };
}

function coordsOf(element) {
  const lat = element.lat ?? element.center?.lat;
  const lon = element.lon ?? element.center?.lon;
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

// Omtrentlig avstand i meter – godt nok til å oppdage dubletter noen titalls meter unna.
function roughDistanceM(a, b) {
  const dLat = (a.lat - b.lat) * 111_320;
  const dLon = (a.lon - b.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

const DUPLICATE_RADIUS_M = 75;

/**
 * Samme butikk kartlagt to ganger (typisk både som punkt og som rom/bygning)?
 * Like butikknummer er alltid samme butikk. Ulike butikknummer er aldri det,
 * selv om de ligger vegg i vegg. Ellers avgjør avstanden.
 */
function isDuplicate(a, b) {
  if (a.ref && b.ref) return a.ref === b.ref;
  return roughDistanceM(a, b) < DUPLICATE_RADIUS_M;
}

const richness = (store) =>
  (store.ref ? 4 : 0) + (store.name !== 'Vinmonopolet' ? 2 : 0) + (store.addr ? 1 : 0) + (store.city ? 1 : 0);

/**
 * Gjør Overpass-elementer om til en ryddig, sortert butikkliste:
 * [{ id, name, lat, lon, addr?, city? }]. Der OpenStreetMap har Vinmonopolets
 * eget butikknummer brukes det som id («v122»), ellers OSM-objektets id («n123»).
 */
export function normalizeElements(elements) {
  const found = [];
  for (const element of Array.isArray(elements) ? elements : []) {
    const tags = element.tags ?? {};
    if (!isStore(tags)) continue;
    const coords = coordsOf(element);
    if (!coords) continue;

    const ref = clean(tags['ref:vinmonopolet']);
    const store = {
      id: ref ? `v${ref}` : `${String(element.type ?? 'x')[0]}${element.id}`,
      name: storeName(tags),
      lat: Number(coords.lat.toFixed(5)),
      lon: Number(coords.lon.toFixed(5)),
      ...storeAddress(tags),
      ref,
    };

    const duplicate = found.findIndex((other) => isDuplicate(other, store));
    if (duplicate === -1) found.push(store);
    else if (richness(store) > richness(found[duplicate])) found[duplicate] = store;
  }

  // Ren tegnkode-sortering: gir samme rekkefølge uansett maskin og språkoppsett,
  // så butikkfila ikke endres uten at butikkene gjør det.
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return found
    .sort((a, b) => order(a.name, b.name) || order(a.id, b.id))
    .map(({ id, name, lat, lon, addr, city }) => ({ id, name, lat, lon, ...(addr && { addr }), ...(city && { city }) }));
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Kjører en Overpass-spørring mot tjenerne i tur og orden og returnerer `elements`.
 * Kaster en feil hvis ingen svarer skikkelig.
 *
 * @param {string} query
 * @param {object} [options]
 * @param {number} [options.timeoutMs]   tidsgrense per forsøk
 * @param {number} [options.rounds]      hvor mange ganger hele tjenerlista prøves
 * @param {number} [options.pauseMs]     pause mellom rundene (tjenerne ber om minst 30 s etter «429»)
 * @param {object} [options.headers]     ekstra hoder – bare for Node; nettlesere setter sine egne
 */
export async function runOverpass(
  query,
  { fetchImpl = fetch, timeoutMs = 30_000, endpoints = OVERPASS_ENDPOINTS, rounds = 1, pauseMs = 0, headers, sleep = wait } = {},
) {
  const errors = [];
  for (let round = 0; round < rounds; round += 1) {
    if (round > 0 && pauseMs > 0) await sleep(pauseMs);
    for (const endpoint of endpoints) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          body: new URLSearchParams({ data: query }),
          signal: controller.signal,
          ...(headers && { headers }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        // Feilsider kommer som HTML, også med status 200.
        let payload;
        try {
          payload = JSON.parse(await response.text());
        } catch {
          throw new Error('svaret var ikke JSON');
        }
        // Ved tidsavbrudd svarer Overpass 200 med en «remark» og ufullstendige data.
        if (payload.remark) throw new Error(String(payload.remark).slice(0, 200));
        if (!Array.isArray(payload.elements)) throw new Error('uventet svarformat');
        return payload.elements;
      } catch (error) {
        errors.push(`${new URL(endpoint).host}: ${error.name === 'AbortError' ? 'tidsavbrudd' : error.message}`);
      } finally {
        clearTimeout(timer);
      }
    }
  }
  throw new Error(`Ingen Overpass-tjener svarte (${errors.join('; ')})`);
}
