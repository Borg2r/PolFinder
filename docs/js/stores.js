// Leser butikklisten som følger med appen (data/stores.json).
// Lista fornyes ukentlig av scripts/update-stores.mjs via GitHub Actions.

const SNAPSHOT_URL = new URL('../data/stores.json', import.meta.url);
const TIMEOUT_MS = 10_000;

function isValidStore(store) {
  return (
    store &&
    typeof store.id === 'string' &&
    typeof store.name === 'string' &&
    Number.isFinite(store.lat) &&
    Number.isFinite(store.lon)
  );
}

/**
 * Henter butikklisten: [{ id, name, lat, lon, addr?, city? }].
 * Kaster en feil hvis fila ikke lar seg hente innen ti sekunder eller er tom,
 * slik at appen kan si fra og la brukeren prøve igjen.
 */
export async function loadStores({ fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(SNAPSHOT_URL, { cache: 'no-cache', signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const stores = Array.isArray(data?.stores) ? data.stores.filter(isValidStore) : [];
    if (!stores.length) throw new Error('butikklisten er tom');
    return stores;
  } finally {
    clearTimeout(timer);
  }
}
