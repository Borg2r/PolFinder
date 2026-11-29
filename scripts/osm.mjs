// Henter Vinmonopol-butikker fra OpenStreetMap (Overpass API) og gjør dem om til
// den enkle lista appen bruker. Brukes av scripts/update-stores.mjs.

/**
 * Offentlige Overpass-tjenere, prøvd i rekkefølge. Fra GitHubs byggemaskiner
 * avviser hovedtjeneren ofte forbindelsen med en gang, mens maps.mail.ru svarer,
 * men kan bruke et drøyt minutt. Derfor står den som nummer to, og tidsgrensen
 * per forsøk må være romslig.
 */
export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

// Fastlands-Norge (sør, vest, nord, øst). Merkevaren finnes bare i Norge, så en
// enkel ramme er like treffsikker som landegrensa – og mye billigere for tjeneren.
const NORWAY_BBOX = '57.5,4.0,71.5,31.8';

// Vinmonopolet i OpenStreetMaps merkevareregister (name-suggestion-index).
const BRAND_WIKIDATA = 'Q1740534';
const NAME_KEYS = ['brand', 'name', 'operator'];

/**
 * Overpass-spørring etter alle Vinmonopol i Norge.
 *
 * En butikk regnes som et Vinmonopol når den er en butikk (shop=*) og enten bærer
 * merkevare-ID-en, Vinmonopolets butikknummer, eller har «Vinmonopolet» i navn,
 * merke eller driver. Longyearbyens «Nordpolet» og andre alkoholutsalg (taxfree,
 * gårdsutsalg) faller dermed utenfor, og nedlagte butikker (disused:shop) likeså.
 *
 * Hver linje MÅ begynne med et eksakt nøkkel=verdi-filter. Det slår Overpass opp
 * direkte i indeksen sin. Uten det (bare «har nøkkelen shop» pluss et tekstsøk) må
 * tjeneren lete gjennom alt som finnes i området, og et helt land ender i
 * tidsavbrudd. At objektet faktisk er en butikk, sjekkes i isStore().
 *
 * En liten oppgitt tidsgrense og minnegrense gjør at tjeneren lettere slipper
 * spørringen til når den er travel.
 */
export function countryQuery() {
  return `[out:json][timeout:60][maxsize:67108864][bbox:${NORWAY_BBOX}];
(
  nwr["brand:wikidata"="${BRAND_WIKIDATA}"];
  nwr["shop"="alcohol"]["ref:vinmonopolet"];
${NAME_KEYS.map((key) => `  nwr["shop"="alcohol"]["${key}"~"vinmonopolet",i];`).join('\n')}
);
out center tags;`;
}

const clean = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const isVinmonopolet = (value) => /vinmonopolet/i.test(value);
const BARE_NAME = 'Vinmonopolet';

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
  if (branch) return isVinmonopolet(branch) ? branch : `${BARE_NAME} ${branch}`;

  for (const candidate of [clean(tags.official_name), clean(tags.name), clean(tags.alt_name)]) {
    if (!isVinmonopolet(candidate)) continue;
    // «Vinmonopolet Majorstuen», «Vinmonopolet, Bergen Storsenter», «Vinmonopolet - Ski», «AS Vinmonopolet» …
    const rest = candidate
      .replace(/vinmonopolet/i, '')
      .replace(/(^|\s)A\/?S(?=\s|$)/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[\s,–—\-:()]+|[\s,–—\-:()]+$/g, '');
    if (rest.length > 1) return `${BARE_NAME} ${rest}`;
  }
  return BARE_NAME;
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

// Omtrentlig avstand i meter – godt nok til å oppdage dubletter.
function roughDistanceM(a, b) {
  const dLat = (a.lat - b.lat) * 111_320;
  const dLon = (a.lon - b.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

/**
 * Samme butikk kartlagt to ganger? Det skjer når noen legger inn en butikk for
 * hånd uten å se at den allerede ligger der fra den faste importen.
 *
 * - Ulike butikknummer er aldri samme butikk (to butikker kan ligge vegg i vegg,
 *   som Oslo City og Oslo S).
 * - Like butikknummer er samme butikk når navnet er likt eller de ligger innen
 *   1 km. Ulikt navn langt fra hverandre er en feil i kartet (nummeret er kopiert
 *   til en annen butikk), og da er det to butikker.
 * - Uten nummer på begge: innen 75 m er det samme butikk. Bærer en av dem bare
 *   navnet «Vinmonopolet», holder 200 m. Har de nøyaktig samme navn, holder 1 km
 *   (typisk en butikk som har flyttet uten at det gamle punktet er ryddet bort).
 */
function isDuplicate(a, b) {
  const distance = roughDistanceM(a, b);
  if (a.ref && b.ref) return a.ref === b.ref && (a.name === b.name || distance < 1000);
  if (distance < 75) return true;
  if (distance < 200 && (a.name === BARE_NAME || b.name === BARE_NAME)) return true;
  return distance < 1000 && a.name === b.name && a.name !== BARE_NAME;
}

// Punktet med butikknummer vinner: det holdes ved like mot Vinmonopolets egen liste.
const richness = (store) =>
  (store.ref ? 4 : 0) + (store.name !== BARE_NAME ? 2 : 0) + (store.addr ? 1 : 0) + (store.city ? 1 : 0);

/**
 * Gjør Overpass-elementer om til en ryddig, sortert butikkliste:
 * [{ id, name, lat, lon, addr?, city? }]. Der OpenStreetMap har Vinmonopolets
 * eget butikknummer brukes det som id («v122»), ellers OSM-objektets id («n123»).
 *
 * @param {object[]} elements  `elements` fra Overpass
 * @param {(message: string) => void} [report]  får beskjed om sammenslåinger verdt å se på
 */
export function normalizeElements(elements, report = () => {}) {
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
      osm: `${element.type}/${element.id}`,
    };

    const index = found.findIndex((other) => isDuplicate(other, store));
    if (index === -1) {
      // To ulike butikker med samme nummer i kartet: den siste får OSM-id, så id-ene forblir unike.
      const twin = found.find((other) => other.id === store.id);
      if (twin) {
        report(`«${store.name}» (${store.osm}) har samme butikknummer (${ref}) som «${twin.name}» (${twin.osm}). Begge er med; nummeret bør rettes i OpenStreetMap`);
        store.id = `${String(element.type ?? 'x')[0]}${element.id}`;
      }
      found.push(store);
      continue;
    }
    const other = found[index];
    const [kept, dropped] = richness(store) > richness(other) ? [store, other] : [other, store];
    const distance = Math.round(roughDistanceM(kept, dropped));
    if (distance >= 75) {
      report(`Slo sammen «${dropped.name}» (${dropped.osm}) med «${kept.name}» (${kept.osm}), ${distance} m unna`);
    }
    found[index] = kept;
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
 * Kjører en Overpass-spørring mot tjenerne i tur og orden.
 * Returnerer { elements, timestamp } der timestamp er datoen på tjenerens
 * OpenStreetMap-kopi. Kaster en feil hvis ingen svarer skikkelig.
 *
 * @param {string} query
 * @param {object} [options]
 * @param {number} [options.timeoutMs]   tidsgrense per forsøk
 * @param {number} [options.rounds]      hvor mange ganger hele tjenerlista prøves
 * @param {number} [options.pauseMs]     pause mellom rundene (tjenerne ber om minst 30 s etter «429»)
 * @param {number} [options.maxAgeMs]    avvis tjenere med eldre kartdata enn dette
 * @param {object} [options.headers]     ekstra hoder, f.eks. User-Agent
 */
export async function runOverpass(
  query,
  {
    fetchImpl = fetch,
    timeoutMs = 30_000,
    endpoints = OVERPASS_ENDPOINTS,
    rounds = 1,
    pauseMs = 0,
    maxAgeMs = Infinity,
    headers,
    sleep = wait,
    now = Date.now,
  } = {},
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

        // Speiltjenere kan henge etter med kartdata i dager eller uker uten å si fra.
        const timestamp = payload.osm3s?.timestamp_osm_base ?? null;
        const age = timestamp ? now() - Date.parse(timestamp) : NaN;
        if (Number.isFinite(maxAgeMs) && !(age <= maxAgeMs)) {
          throw new Error(timestamp ? `utdaterte kartdata (${timestamp})` : 'mangler dato på kartdataene');
        }
        return { elements: payload.elements, timestamp, endpoint };
      } catch (error) {
        errors.push(`${new URL(endpoint).host}: ${error.name === 'AbortError' ? 'tidsavbrudd' : error.message}`);
      } finally {
        clearTimeout(timer);
      }
    }
  }
  throw new Error(`Ingen Overpass-tjener svarte (${errors.join('; ')})`);
}
