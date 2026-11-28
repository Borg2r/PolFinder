import test from 'node:test';
import assert from 'node:assert/strict';
import { aroundQuery, countryQuery, normalizeElements, runOverpass, storeName } from '../docs/js/osm.js';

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

test('normalizeElements tåler tomt og ugyldig inndata', () => {
  assert.deepEqual(normalizeElements([]), []);
  assert.deepEqual(normalizeElements(undefined), []);
  assert.deepEqual(normalizeElements([{ type: 'node', id: 1 }]), []);
});

test('spørringene avgrenser til Norge eller en radius', () => {
  const country = countryQuery();
  assert.match(country, /area\["ISO3166-1"="NO"\]\[admin_level=2\]->\.no;/);
  assert.match(country, /nwr\["shop"\]\["brand"~"vinmonopolet",i\]\(area\.no\);/);
  assert.match(country, /out center tags;$/);

  const around = aroundQuery(59.91391234, 10.75221234, 150_000);
  assert.match(around, /\(around:150000,59\.91391,10\.75221\)/);
  assert.doesNotMatch(around, /area/);
});

const jsonResponse = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('runOverpass prøver neste tjener når den første feiler', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, body: String(options.body) });
    if (calls.length === 1) return jsonResponse({}, 504);
    return jsonResponse({ elements: [node(1, 60, 10, { shop: 'alcohol', name: 'Vinmonopolet' })] });
  };
  const elements = await runOverpass('QUERY', { fetchImpl, endpoints: ['https://a.example/api', 'https://b.example/api'] });
  assert.equal(elements.length, 1);
  assert.deepEqual(calls.map((c) => c.url), ['https://a.example/api', 'https://b.example/api']);
  assert.equal(calls[0].body, 'data=QUERY');
});

test('runOverpass avviser svar med «remark» (tidsavbrudd på tjeneren) og feiler når alle svikter', async () => {
  const fetchImpl = async () => jsonResponse({ elements: [], remark: 'runtime error: Query timed out' });
  await assert.rejects(
    runOverpass('Q', { fetchImpl, endpoints: ['https://a.example/api', 'https://b.example/api'] }),
    /Ingen Overpass-tjener svarte.*a\.example: runtime error.*b\.example/,
  );
});
