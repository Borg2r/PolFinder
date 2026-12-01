// Minnene appen allerede har hentet, samlet på ett sted. Tidslinja og skjermen for ett
// minne leser herfra, så et trykk på et kort viser minnet med en gang, og en endring
// (favoritt, redigering, sletting, et minne som nettopp ble sendt) synes overalt uten
// at noe må hentes på nytt.
//
// En «strøm» (feed) er lista for ett utvalg: en familie og et filter. Lista følger
// tjenerens rekkefølge – nyeste dato først – og kan være delvis hentet (nextCursor).
//
// Ren logikk uten nett og DOM: den som henter, gir svarene hit.

/** Hvor mange minner som hentes om gangen. */
export const PAGE_SIZE = 40;

// Flere strømmer enn dette (mange ulike filtre prøvd) er bare brukt minne.
const MAX_FEEDS = 8;

/** Samme rekkefølge som tjeneren: dato synkende, så opprettet synkende, så ID. */
export function compareEntries(a, b) {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const createdA = a.createdAt ?? '';
  const createdB = b.createdAt ?? '';
  if (createdA !== createdB) return createdA < createdB ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * @typedef {{ childId: string|null, type: 'quote'|'milestone'|'photo'|null, favorite: boolean, to: string|null }} EntryFilter
 *   `to`: vis fra og med denne datoen og bakover («hopp til år»).
 */

/** @returns {EntryFilter} */
export function normalizeFilter(filter = {}) {
  return {
    childId: filter.childId || null,
    type: filter.type || null,
    favorite: Boolean(filter.favorite),
    to: filter.to || null,
  };
}

export function isFiltered(filter) {
  const f = normalizeFilter(filter);
  return Boolean(f.childId || f.type || f.favorite || f.to);
}

function filterKey(familyId, filter) {
  const f = normalizeFilter(filter);
  return [familyId, f.childId ?? '', f.type ?? '', f.favorite ? '1' : '', f.to ?? ''].join('|');
}

/** Spørringen til api.entries() for et filter. */
export function filterQuery(filter, extra = {}) {
  const f = normalizeFilter(filter);
  return { childId: f.childId, type: f.type, favorite: f.favorite, to: f.to, limit: PAGE_SIZE, ...extra };
}

export function matchesFilter(entry, filter) {
  const f = normalizeFilter(filter);
  if (f.type && entry.type !== f.type) return false;
  if (f.favorite && !entry.favorite) return false;
  if (f.childId && !(entry.childIds ?? []).includes(f.childId)) return false;
  if (f.to && entry.date > f.to) return false;
  return true;
}

/**
 * Det tjeneren vil ha i en PUT. Den erstatter hele minnet, så alt må med hver gang –
 * også når bare stjernen endres.
 */
export function entryBody(entry, patch = {}) {
  return {
    type: entry.type,
    date: entry.date,
    text: entry.text ?? '',
    note: entry.note ?? '',
    childIds: [...(entry.childIds ?? [])],
    mediaIds: (entry.media ?? []).map((media) => media.id),
    favorite: Boolean(entry.favorite),
    ...patch,
  };
}

/** Deler en sortert liste i måneder: [{ key: '2026-05', entries: [...] }]. */
export function groupByMonth(entries) {
  const groups = [];
  for (const entry of entries) {
    const key = String(entry.date ?? '').slice(0, 7);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.entries.push(entry);
    else groups.push({ key, entries: [entry] });
  }
  return groups;
}

export function createEntryCache({ now = Date.now } = {}) {
  /** @type {Map<string, { familyId: string, filter: EntryFilter, entries: object[], nextCursor: string|null, loadedAt: number }>} */
  const feeds = new Map();
  const byId = new Map();
  const listeners = new Set();

  const idKey = (familyId, id) => `${familyId}/${id}`;

  function emit() {
    for (const listener of [...listeners]) listener();
  }

  function remember(familyId, entries) {
    for (const entry of entries) byId.set(idKey(familyId, entry.id), entry);
  }

  function store(familyId, filter, feed) {
    const key = filterKey(familyId, filter);
    // Sist brukt bakerst, så den eldste kan vike.
    feeds.delete(key);
    feeds.set(key, { familyId, filter: normalizeFilter(filter), ...feed });
    while (feeds.size > MAX_FEEDS) feeds.delete(feeds.keys().next().value);
  }

  return {
    /** Strømmen for et utvalg, eller null når den ikke er hentet. */
    feed(familyId, filter) {
      return feeds.get(filterKey(familyId, filter)) ?? null;
    },

    /** Første side er hentet: bytt ut alt. */
    setFeed(familyId, filter, { entries, nextCursor }) {
      remember(familyId, entries);
      store(familyId, filter, { entries: [...entries], nextCursor: nextCursor ?? null, loadedAt: now() });
      emit();
    },

    /** Neste side er hentet: legg til nederst. */
    appendFeed(familyId, filter, { entries, nextCursor }) {
      const feed = feeds.get(filterKey(familyId, filter));
      if (!feed) return;
      remember(familyId, entries);
      const seen = new Set(feed.entries.map((entry) => entry.id));
      store(familyId, filter, {
        entries: [...feed.entries, ...entries.filter((entry) => !seen.has(entry.id))],
        nextCursor: nextCursor ?? null,
        loadedAt: feed.loadedAt,
      });
      emit();
    },

    /**
     * Første side er hentet på nytt (appen kom fram igjen): toppen byttes ut, og det
     * som alt var hentet lenger ned beholdes, så brukeren ikke mister plassen sin.
     */
    refreshFeed(familyId, filter, { entries, nextCursor }) {
      const feed = feeds.get(filterKey(familyId, filter));
      remember(familyId, entries);
      let merged = [...entries];
      let cursor = nextCursor ?? null;
      if (feed && cursor !== null && entries.length > 0) {
        const last = entries[entries.length - 1];
        const fresh = new Set(entries.map((entry) => entry.id));
        const tail = feed.entries.filter((entry) => !fresh.has(entry.id) && compareEntries(entry, last) > 0);
        if (tail.length > 0) {
          merged = [...entries, ...tail];
          cursor = feed.nextCursor;
        }
      }
      store(familyId, filter, { entries: merged, nextCursor: cursor, loadedAt: now() });
      emit();
    },

    /** Et enkelt minne, hvis vi har sett det. */
    get(familyId, id) {
      return byId.get(idKey(familyId, id)) ?? null;
    },

    /** Et minne er nytt eller endret: oppdater det i alle strømmer det hører hjemme i. */
    upsert(familyId, entry) {
      byId.set(idKey(familyId, entry.id), entry);
      for (const [key, feed] of feeds) {
        if (feed.familyId !== familyId) continue;
        const without = feed.entries.filter((item) => item.id !== entry.id);
        const had = without.length !== feed.entries.length;
        let entries = without;
        if (matchesFilter(entry, feed.filter)) {
          const last = without[without.length - 1];
          // Eldre enn alt som er hentet, og mer gjenstår: det kommer med neste side.
          const beyond = feed.nextCursor !== null && (!last || compareEntries(entry, last) > 0);
          if (!beyond) entries = [...without, entry].sort(compareEntries);
        }
        if (had || entries !== without) feeds.set(key, { ...feed, entries });
      }
      emit();
    },

    /** Et minne er slettet. @returns {object|null} minnet slik det var (til «Angre») */
    remove(familyId, id) {
      const entry = byId.get(idKey(familyId, id)) ?? null;
      byId.delete(idKey(familyId, id));
      for (const [key, feed] of feeds) {
        if (feed.familyId !== familyId) continue;
        const entries = feed.entries.filter((item) => item.id !== id);
        if (entries.length !== feed.entries.length) feeds.set(key, { ...feed, entries });
      }
      emit();
      return entry;
    },

    /** Noe er endret et annet sted (annen fane, annen enhet): hent på nytt ved første anledning. */
    invalidate(familyId) {
      for (const [key, feed] of feeds) {
        if (!familyId || feed.familyId === familyId) feeds.set(key, { ...feed, loadedAt: 0 });
      }
      emit();
    },

    /** Glem alt (utlogging). */
    clear() {
      feeds.clear();
      byId.clear();
      emit();
    },

    /** @returns {() => void} meld av */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Appens felles lager. */
export const entryCache = createEntryCache();
