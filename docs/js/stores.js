// Skaffer butikklisten: først den medfølgende fila data/stores.json, og hvis den
// mangler eller er tom, et direkte oppslag mot OpenStreetMap rundt brukeren.

import { distanceM, nearestStore } from './geo.js';
import { aroundQuery, normalizeElements, runOverpass } from './osm.js';

const SNAPSHOT_URL = new URL('../data/stores.json', import.meta.url);
const CACHE_KEY = 'polfinder:nearby:v1';
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SEARCH_RADIUS_M = 150_000;

/** Leser den medfølgende butikklisten. Returnerer [] hvis den ikke er fylt ennå. */
export async function loadSnapshot() {
  try {
    const response = await fetch(SNAPSHOT_URL, { cache: 'no-cache' });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data.stores) ? data.stores.filter(isValidStore) : [];
  } catch {
    return [];
  }
}

function isValidStore(store) {
  return (
    store &&
    typeof store.id === 'string' &&
    typeof store.name === 'string' &&
    Number.isFinite(store.lat) &&
    Number.isFinite(store.lon)
  );
}

function readCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null');
    if (!cached || !Array.isArray(cached.stores)) return null;
    return { ...cached, stores: cached.stores.filter(isValidStore) };
  } catch {
    return null;
  }
}

function writeCache(entry) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(entry));
  } catch {
    // Privat modus eller fullt lager: appen virker like godt uten.
  }
}

/**
 * Et tidligere oppslag kan brukes når det er ferskt og vi vet at nærmeste butikk
 * i lista også er nærmeste i virkeligheten: brukerens avstand fra oppslagets
 * sentrum pluss avstanden til nærmeste butikk må ligge innenfor søkeradien.
 */
export function cacheCovers(entry, lat, lon, now = Date.now()) {
  if (!entry || !entry.stores?.length) return false;
  if (now - entry.time > CACHE_MAX_AGE_MS) return false;
  const fromCenter = distanceM(lat, lon, entry.lat, entry.lon);
  const nearest = nearestStore(entry.stores, lat, lon);
  return fromCenter + nearest.distance <= entry.radius;
}

/**
 * Butikker rundt en posisjon, hentet direkte fra OpenStreetMap.
 * Resultatet mellomlagres i nettleseren i en uke.
 */
export async function loadNearby(lat, lon) {
  const cached = readCache();
  if (cacheCovers(cached, lat, lon)) return cached.stores;

  try {
    const elements = await runOverpass(aroundQuery(lat, lon, SEARCH_RADIUS_M), { timeoutMs: 20_000 });
    const stores = normalizeElements(elements);
    writeCache({ lat, lon, radius: SEARCH_RADIUS_M, time: Date.now(), stores });
    return stores;
  } catch (error) {
    // Uten nett er en gammel liste bedre enn ingen.
    if (cached?.stores.length) return cached.stores;
    throw error;
  }
}
