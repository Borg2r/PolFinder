// Små ting appen husker på denne enheten (sist valgte barn, sist åpnede familie).
// localStorage kan mangle eller være full (privat modus, streng nettleser): da skal
// appen virke som før, bare uten hukommelse. Derfor er alt pakket inn her.

const PREFIX = 'minnebok:';

function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Leser en lagret verdi (JSON). Gir `fallback` når den mangler eller er ødelagt. */
export function getPref(key, fallback = null) {
  try {
    const raw = storage()?.getItem(PREFIX + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** Lagrer en verdi. `null`/`undefined` sletter den. Feil svelges med vilje. */
export function setPref(key, value) {
  try {
    if (value === null || value === undefined) storage()?.removeItem(PREFIX + key);
    else storage()?.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Fullt lager eller sperret: ikke noe å gjøre, og ikke verdt å forstyrre brukeren med.
  }
}

/** Fjerner alt appen har lagret her – brukes ved utlogging, så ingenting blir liggende. */
export function clearPrefs() {
  try {
    const store = storage();
    if (!store) return;
    const keys = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && key.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    // Se over.
  }
}
