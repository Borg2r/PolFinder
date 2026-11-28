// Ren geometri på kula: avstand, peiling og «nærmeste butikk». Ingen DOM her,
// så modulen kan testes direkte i Node.

const EARTH_RADIUS_M = 6371008.8; // middelradius (IUGG)
const toRad = (deg) => (deg * Math.PI) / 180;
const toDeg = (rad) => (rad * 180) / Math.PI;

/** Normaliserer en vinkel til [0, 360). */
export function norm360(deg) {
  return ((deg % 360) + 360) % 360;
}

/** Korteste fortegnsbestemte dreining fra `from` til `to`, i [-180, 180). */
export function angleDiff(from, to) {
  return norm360(to - from + 180) - 180;
}

/** Storsirkelavstand i meter (haversine). */
export function distanceM(lat1, lon1, lat2, lon2) {
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dp = p2 - p1;
  const dl = toRad(lon2 - lon1);
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Startpeiling fra punkt 1 mot punkt 2, grader med klokka fra geografisk nord. */
export function bearingDeg(lat1, lon1, lat2, lon2) {
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dl = toRad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return norm360(toDeg(Math.atan2(y, x)));
}

/**
 * Finner nærmeste butikk. Returnerer { store, distance } eller null for tom liste.
 * Noen hundre butikker: en lineær gjennomgang er mer enn raskt nok.
 */
export function nearestStore(stores, lat, lon) {
  let best = null;
  let bestDistance = Infinity;
  for (const store of stores) {
    const d = distanceM(lat, lon, store.lat, store.lon);
    if (d < bestDistance) {
      bestDistance = d;
      best = store;
    }
  }
  return best ? { store: best, distance: bestDistance } : null;
}

/**
 * Velger mål med litt treghet, så appen ikke hopper fram og tilbake mellom to
 * butikker som ligger omtrent like langt unna når GPS-posisjonen dirrer.
 * Bytter bare når en annen butikk er minst 10 % og 30 m nærmere.
 */
export function pickTarget(stores, lat, lon, current) {
  const nearest = nearestStore(stores, lat, lon);
  if (!nearest) return null;
  if (!current || current.id === nearest.store.id) return nearest;
  const stillListed = stores.find((s) => s.id === current.id);
  if (!stillListed) return nearest;
  const currentDistance = distanceM(lat, lon, stillListed.lat, stillListed.lon);
  const clearlyCloser =
    nearest.distance < currentDistance * 0.9 && currentDistance - nearest.distance > 30;
  return clearlyCloser ? nearest : { store: stillListed, distance: currentDistance };
}

/** «450 m», «1,2 km», «34 km» – norsk desimalkomma. */
export function formatDistance(meters) {
  if (!Number.isFinite(meters)) return '';
  if (meters < 1000) {
    const step = meters < 100 ? 5 : 10;
    const rounded = Math.max(step, Math.round(meters / step) * step);
    if (rounded < 1000) return `${rounded} m`;
  }
  const km = meters / 1000;
  if (km < 9.95) return `${km.toFixed(1).replace('.', ',')} km`;
  return `${Math.round(km)} km`;
}

const COMPASS_WORDS = ['nord', 'nordøst', 'øst', 'sørøst', 'sør', 'sørvest', 'vest', 'nordvest'];

/** Himmelretning i klartekst for en peiling. */
export function compassWord(bearing) {
  return COMPASS_WORDS[Math.round(norm360(bearing) / 45) % 8];
}
