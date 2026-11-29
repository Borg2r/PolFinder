import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStores } from '../docs/js/stores.js';

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const store = { id: 'v114', name: 'Vinmonopolet Aker brygge', lat: 59.91068, lon: 10.72602 };

test('loadStores henter data/stores.json og siler bort ugyldige rader', async () => {
  let requested;
  const fetchImpl = async (url, options) => {
    requested = { url: String(url), cache: options.cache };
    return json({ stores: [store, { id: 'x', name: 'Uten koordinater' }, null, { ...store, id: 7 }] });
  };
  assert.deepEqual(await loadStores({ fetchImpl }), [store]);
  assert.match(requested.url, /\/docs\/data\/stores\.json$/);
  assert.equal(requested.cache, 'no-cache');
});

test('loadStores feiler tydelig når lista mangler, er tom eller tjeneren svarer med feil', async () => {
  await assert.rejects(loadStores({ fetchImpl: async () => json({ stores: [] }) }), /butikklisten er tom/);
  await assert.rejects(loadStores({ fetchImpl: async () => json({}) }), /butikklisten er tom/);
  await assert.rejects(loadStores({ fetchImpl: async () => json(null) }), /butikklisten er tom/);
  await assert.rejects(loadStores({ fetchImpl: async () => json('nei', 404) }), /HTTP 404/);
  await assert.rejects(loadStores({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }), /Failed to fetch/);
});

test('loadStores gir opp når svaret lar vente på seg', async () => {
  const fetchImpl = (_url, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  await assert.rejects(loadStores({ fetchImpl, timeoutMs: 20 }), { name: 'AbortError' });
});

test('den medfølgende butikklisten er gyldig og dekker hele landet', async () => {
  const { readFile } = await import('node:fs/promises');
  const data = JSON.parse(await readFile(new URL('../docs/data/stores.json', import.meta.url), 'utf8'));
  const stores = await loadStores({ fetchImpl: async () => json(data) });
  assert.equal(stores.length, data.stores.length, 'alle rader skal være gyldige');
  assert.equal(data.count, data.stores.length);
  assert.ok(stores.length >= 250, `bare ${stores.length} butikker`);
  assert.equal(new Set(stores.map((s) => s.id)).size, stores.length, 'id-ene skal være unike');
  for (const s of stores) {
    assert.ok(s.lat > 57.5 && s.lat < 71.5 && s.lon > 4 && s.lon < 31.8, `${s.name} ligger utenfor Norge`);
    assert.match(s.name, /^Vinmonopolet/);
  }
  // Fra Lindesnes til Finnmark.
  assert.ok(Math.min(...stores.map((s) => s.lat)) < 58.5 && Math.max(...stores.map((s) => s.lat)) > 70);
});
