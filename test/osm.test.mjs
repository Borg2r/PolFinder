import test from 'node:test';
import assert from 'node:assert/strict';
import { countryQuery, normalizeElements, runOverpass, storeName } from '../scripts/osm.mjs';

const node = (id, lat, lon, tags) => ({ type: 'node', id, lat, lon, tags });
const way = (id, lat, lon, tags) => ({ type: 'way', id, center: { lat, lon }, nodes: [1, 2, 3], tags });

test('storeName bygger et lesbart navn', () => {
  assert.equal(storeName({ name: 'Vinmonopolet', branch: 'Majorstuen' }), 'Vinmonopolet Majorstuen');
  assert.equal(storeName({ name: 'Vinmonopolet', branch: 'Vinmonopolet Ski' }), 'Vinmonopolet Ski');
  assert.equal(storeName({ name: 'Vinmonopolet Bergen Storsenter' }), 'Vinmonopolet Bergen Storsenter');
  assert.equal(storeName({ name: 'Vinmonopolet, Tromsø' }), 'Vinmonopolet Tromsø');
  assert.equal(storeName({ name: 'Vinmonopolet - Ski' }), 'Vinmonopolet Ski');
  assert.equal(storeName({ name: 'Molde Vinmonopolet' }), 'Vinmonopolet Molde');
  assert.equal(storeName({ name: 'AS Vinmonopolet' }), 'Vinmonopolet');
  assert.equal(storeName({ name: 'Vinmonopolet A/S' }), 'Vinmonopolet');
  // «as» inni eller sist i et stedsnavn skal ikke forveksles med selskapsformen.
  assert.equal(storeName({ name: 'Vinmonopolet Thomas Heftyes gate' }), 'Vinmonopolet Thomas Heftyes gate');
  assert.equal(storeName({ name: 'Vinmonopolet Karmøy Oasen' }), 'Vinmonopolet Karmøy Oasen');
  assert.equal(storeName({ name: 'Vinmonopolet Ås' }), 'Vinmonopolet Ås');
  assert.equal(storeName({ name: 'Vinmonopolet Holmlia', alt_name: 'Vinmonopolet Oslo, Holmlia', branch: 'Holmlia' }), 'Vinmonopolet Holmlia');
  assert.equal(storeName({ name: 'Vinmonopolet' }), 'Vinmonopolet');
  assert.equal(storeName({ name: 'Polet', brand: 'Vinmonopolet' }), 'Vinmonopolet');
  assert.equal(storeName({}), 'Vinmonopolet');
});

test('normalizeElements leser punkter og bygninger, og siler bort alt annet', () => {
  const stores = normalizeElements([
    node(1, 59.929123456, 10.715034567, {
      shop: 'alcohol',
      name: 'Vinmonopolet',
      branch: 'Majorstuen',
      'addr:street': 'Kirkeveien',
      'addr:housenumber': '59',
      'addr:city': 'Oslo',
    }),
    way(2, 60.39, 5.33, { shop: 'alcohol', brand: 'Vinmonopolet', name: 'Vinmonopolet' }),
    node(3, 78.22, 15.63, { shop: 'alcohol', name: 'Nordpolet' }),              // ikke Vinmonopolet
    node(4, 59.9, 10.7, { highway: 'bus_stop', name: 'Vinmonopolet' }),          // ikke en butikk
    { type: 'way', id: 5, tags: { shop: 'alcohol', name: 'Vinmonopolet' } },     // mangler koordinater
    node(6, 63.43, 10.4, { shop: 'alcohol', operator: 'AS Vinmonopolet', name: 'Polet' }),
  ]);

  assert.deepEqual(
    stores.map((s) => s.id),
    ['n6', 'w2', 'n1'],
    'sortert på navn, deretter id: de to uten eget navn først, så Majorstuen',
  );
  const majorstuen = stores.find((s) => s.id === 'n1');
  assert.deepEqual(majorstuen, {
    id: 'n1',
    name: 'Vinmonopolet Majorstuen',
    lat: 59.92912,
    lon: 10.71503,
    addr: 'Kirkeveien 59',
    city: 'Oslo',
  });
  assert.equal('addr' in stores.find((s) => s.id === 'w2'), false);
});

test('normalizeElements slår sammen dubletter og beholder den med mest informasjon', () => {
  const stores = normalizeElements([
    way(10, 59.2675, 10.4076, { shop: 'alcohol', name: 'Vinmonopolet' }),
    node(11, 59.26752, 10.40765, { shop: 'alcohol', name: 'Vinmonopolet', branch: 'Tønsberg', 'addr:street': 'Storgata' }),
    node(12, 59.2712, 10.4201, { shop: 'alcohol', name: 'Vinmonopolet', branch: 'Tønsberg Farmandstredet' }),
  ]);
  assert.deepEqual(stores.map((s) => s.name), ['Vinmonopolet Tønsberg', 'Vinmonopolet Tønsberg Farmandstredet']);
  assert.equal(stores[0].id, 'n11');
});

test('normalizeElements kjenner igjen butikker på merkevare-ID og butikknummer', () => {
  const stores = normalizeElements([
    node(20, 63.73, 8.83, { shop: 'alcohol', name: 'Polet', 'brand:wikidata': 'Q1740534' }),
    node(21, 59.83, 10.8, { shop: 'alcohol', name: 'Holmlia', 'ref:vinmonopolet': '122' }),
    node(22, 59.9, 10.7, { shop: 'alcohol', name: 'Annet utsalg', 'brand:wikidata': 'Q999' }),
    node(23, 59.9, 10.72, { 'disused:shop': 'alcohol', name: 'Vinmonopolet Gamle', 'ref:vinmonopolet': '7' }),
  ]);
  assert.deepEqual(stores.map((s) => s.id), ['n20', 'v122']);
});

test('normalizeElements bruker butikknummeret til å skille og slå sammen', () => {
  const stores = normalizeElements([
    // Samme butikk som punkt og som rom i et kjøpesenter, 120 m fra hverandre i kartet.
    node(30, 59.83, 10.8, { shop: 'alcohol', name: 'Vinmonopolet Holmlia', branch: 'Holmlia', 'ref:vinmonopolet': '122' }),
    way(31, 59.8309, 10.8011, { shop: 'alcohol', name: 'Vinmonopolet Holmlia', branch: 'Holmlia', 'ref:vinmonopolet': '122' }),
    // To ulike butikker i samme kvartal (30 m): begge beholdes fordi numrene er ulike.
    node(32, 59.9127, 10.7522, { shop: 'alcohol', name: 'Vinmonopolet Oslo City', branch: 'Oslo City', 'ref:vinmonopolet': '114' }),
    node(33, 59.9129, 10.7525, { shop: 'alcohol', name: 'Vinmonopolet Byporten', branch: 'Byporten', 'ref:vinmonopolet': '301' }),
    // Uten nummer avgjør avstanden: 60 m fra Byporten regnes som samme butikk.
    way(34, 59.9133, 10.7531, { shop: 'alcohol', name: 'Vinmonopolet' }),
  ]);
  assert.deepEqual(stores.map((s) => s.id), ['v301', 'v122', 'v114']);
  assert.deepEqual(stores.map((s) => s.name), ['Vinmonopolet Byporten', 'Vinmonopolet Holmlia', 'Vinmonopolet Oslo City']);
  assert.equal('ref' in stores[0], false, 'hjelpefeltet ref skal ikke havne i butikkfila');
});

test('normalizeElements rydder bort håndlagte dubletter av importerte butikker', () => {
  const notes = [];
  const stores = normalizeElements(
    [
      node(40, 59.66412, 10.6279, { shop: 'alcohol', name: 'Vinmonopolet Drøbak', branch: 'Drøbak', 'ref:vinmonopolet': '210' }),
      // Bare «Vinmonopolet», 91 m unna: samme butikk lagt inn en gang til.
      node(41, 59.66418, 10.62952, { shop: 'alcohol', name: 'Vinmonopolet' }),
      node(42, 59.02559, 11.03932, { shop: 'alcohol', name: 'Vinmonopolet Hvaler', branch: 'Hvaler', 'ref:vinmonopolet': '321' }),
      // Samme navn 360 m unna, uten butikknummer: også en dublett.
      node(43, 59.02751, 11.0342, { shop: 'alcohol', name: 'Vinmonopolet Hvaler' }),
      // Annet navn 138 m unna: en egen butikk.
      node(44, 59.9108, 10.7522, { shop: 'alcohol', name: 'Vinmonopolet Oslo S', 'ref:vinmonopolet': '118' }),
      node(45, 59.9120, 10.7529, { shop: 'alcohol', name: 'Vinmonopolet Byporten' }),
      // To navnløse 150 m fra hverandre regnes som én.
      node(46, 60.5, 8.2, { shop: 'alcohol', name: 'Vinmonopolet' }),
      node(47, 60.5, 8.2027, { shop: 'alcohol', name: 'Vinmonopolet' }),
    ],
    (message) => notes.push(message),
  );
  assert.deepEqual(stores.map((s) => s.id), ['n46', 'n45', 'v210', 'v321', 'v118']);
  assert.equal(notes.length, 3, notes.join(' | '));
  assert.match(notes[0], /Slo sammen «Vinmonopolet» \(node\/41\) med «Vinmonopolet Drøbak» \(node\/40\), 9\d m unna/);
  assert.match(notes[1], /«Vinmonopolet Hvaler» \(node\/43\) med «Vinmonopolet Hvaler» \(node\/42\), 3\d\d m unna/);
});

test('normalizeElements beholder to ulike butikker som feilaktig deler butikknummer', () => {
  const notes = [];
  const stores = normalizeElements(
    [
      // Samme nummer i kartet, men ulike navn 700 km fra hverandre: to butikker.
      node(50, 60.64081, 5.04205, { shop: 'alcohol', name: 'Vinmonopolet Radøy', branch: 'Radøy', 'ref:vinmonopolet': '433' }),
      node(51, 65.97, 12.29, { shop: 'alcohol', name: 'Vinmonopolet Herøy', branch: 'Herøy', 'ref:vinmonopolet': '433' }),
      // Samme nummer og samme navn langt unna: butikken har flyttet, én beholdes.
      node(52, 59.0, 10.0, { shop: 'alcohol', name: 'Vinmonopolet Larvik', 'ref:vinmonopolet': '250' }),
      node(53, 59.03, 10.03, { shop: 'alcohol', name: 'Vinmonopolet Larvik', 'ref:vinmonopolet': '250' }),
      // Samme nummer, ulik skrivemåte, 120 m unna: samme butikk.
      node(54, 59.83, 10.8, { shop: 'alcohol', name: 'Vinmonopolet Holmlia', 'ref:vinmonopolet': '122' }),
      way(55, 59.8309, 10.8011, { shop: 'alcohol', name: 'Vinmonopolet Oslo, Holmlia', 'ref:vinmonopolet': '122' }),
    ],
    (message) => notes.push(message),
  );
  assert.deepEqual(stores.map((s) => `${s.id} ${s.name}`), [
    'n51 Vinmonopolet Herøy',
    'v122 Vinmonopolet Holmlia',
    'v250 Vinmonopolet Larvik',
    'v433 Vinmonopolet Radøy',
  ]);
  assert.equal(new Set(stores.map((s) => s.id)).size, stores.length, 'id-ene skal være unike');
  assert.equal(notes.length, 3, notes.join(' | '));
  assert.match(notes[0], /«Vinmonopolet Herøy» \(node\/51\) har samme butikknummer \(433\) som «Vinmonopolet Radøy» \(node\/50\)/);
  assert.match(notes[1], /Slo sammen «Vinmonopolet Larvik» \(node\/53\) med «Vinmonopolet Larvik» \(node\/52\)/);
});

test('normalizeElements tåler tomt og ugyldig inndata', () => {
  assert.deepEqual(normalizeElements([]), []);
  assert.deepEqual(normalizeElements(undefined), []);
  assert.deepEqual(normalizeElements([{ type: 'node', id: 1 }]), []);
});

test('landsspørringen avgrenser til Norge og ber om lite ressurser', () => {
  const query = countryQuery();
  assert.match(query, /^\[out:json\]\[timeout:60\]\[maxsize:67108864\]\[bbox:57\.5,4\.0,71\.5,31\.8\];/);
  assert.match(query, /nwr\["brand:wikidata"="Q1740534"\];/);
  assert.match(query, /nwr\["shop"="alcohol"\]\["ref:vinmonopolet"\];/);
  assert.match(query, /nwr\["shop"="alcohol"\]\["name"~"vinmonopolet",i\];/);
  assert.match(query, /out center tags;$/);
});

test('hver linje i spørringen starter med et eksakt nøkkel=verdi-filter', () => {
  // Uten det må Overpass lete gjennom alt i området, og landsspørringen får tidsavbrudd.
  const lines = countryQuery().split('\n').filter((line) => line.trim().startsWith('nwr'));
  assert.equal(lines.length, 5);
  for (const line of lines) assert.match(line, /^\s*nwr\["[^"]+"="[^"]+"\]/, line);
});

const response = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

test('runOverpass prøver neste tjener når den første feiler', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, body: String(options.body), headers: options.headers });
    if (calls.length === 1) return response('<html>busy</html>', 504);
    return response({ elements: [node(1, 60, 10, { shop: 'alcohol', name: 'Vinmonopolet' })] });
  };
  const result = await runOverpass('QUERY', { fetchImpl, endpoints: ['https://a.example/api', 'https://b.example/api'] });
  assert.equal(result.elements.length, 1);
  assert.equal(result.endpoint, 'https://b.example/api');
  assert.equal(result.timestamp, null);
  assert.deepEqual(calls.map((c) => c.url), ['https://a.example/api', 'https://b.example/api']);
  assert.equal(calls[0].body, 'data=QUERY');
  assert.equal(calls[0].headers, undefined);
});

test('runOverpass avviser «remark», HTML med status 200 og feiler når alle svikter', async () => {
  const answers = [response({ elements: [], remark: 'runtime error: Query timed out' }), response('<html>rate_limited</html>')];
  const fetchImpl = async () => answers.shift();
  await assert.rejects(
    runOverpass('Q', { fetchImpl, endpoints: ['https://a.example/api', 'https://b.example/api'] }),
    /Ingen Overpass-tjener svarte \(a\.example: runtime error: Query timed out; b\.example: svaret var ikke JSON\)/,
  );
});

test('runOverpass tar nye runder med pause og sender hoder når de er oppgitt', async () => {
  const calls = [];
  const pauses = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, headers: options.headers });
    return calls.length < 4 ? response('', 429) : response({ elements: [] });
  };
  const { elements } = await runOverpass('Q', {
    fetchImpl,
    endpoints: ['https://a.example/api', 'https://b.example/api'],
    rounds: 3,
    pauseMs: 45_000,
    headers: { 'User-Agent': 'test/1.0' },
    sleep: async (ms) => pauses.push(ms),
  });
  assert.deepEqual(elements, []);
  assert.deepEqual(calls.map((c) => c.url), ['https://a.example/api', 'https://b.example/api', 'https://a.example/api', 'https://b.example/api']);
  assert.deepEqual(pauses, [45_000], 'én pause før runde to – ingen før første forsøk');
  assert.deepEqual(calls[0].headers, { 'User-Agent': 'test/1.0' });
});

test('runOverpass hopper over tjenere med utdaterte kartdata', async () => {
  const now = () => Date.UTC(2026, 10, 28);
  const dated = (timestamp) => response({ osm3s: { timestamp_osm_base: timestamp }, elements: [node(1, 60, 10, {})] });
  const answers = { 'https://old.example/api': dated('2026-10-01T00:00:00Z'), 'https://fresh.example/api': dated('2026-11-27T12:00:00Z') };
  const fetchImpl = async (url) => answers[url];
  const options = { fetchImpl, now, maxAgeMs: 7 * 24 * 60 * 60 * 1000 };

  const result = await runOverpass('Q', { ...options, endpoints: Object.keys(answers) });
  assert.equal(result.endpoint, 'https://fresh.example/api');
  assert.equal(result.timestamp, '2026-11-27T12:00:00Z');

  await assert.rejects(
    runOverpass('Q', { ...options, endpoints: ['https://old.example/api'] }),
    /old\.example: utdaterte kartdata \(2026-10-01T00:00:00Z\)/,
  );
  // Uten dato kan ikke ferskheten bekreftes når den er krevd …
  await assert.rejects(
    runOverpass('Q', { ...options, fetchImpl: async () => response({ elements: [] }), endpoints: ['https://x.example/api'] }),
    /mangler dato på kartdataene/,
  );
  // … men uten krav godtas svaret.
  const lenient = await runOverpass('Q', { fetchImpl: async () => response({ elements: [] }), endpoints: ['https://x.example/api'] });
  assert.deepEqual(lenient.elements, []);
});
