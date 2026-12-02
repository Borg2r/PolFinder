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
// Så mange endringer huskes for å rette opp svar som var underveis da de skjedde.
const MAX_LOG = 200;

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
 * Det tjeneren vil ha i en PUT. Den erstatter hele minnet, så alt må med hver gang.
 * (Stjernen alene sendes med api.setFavorite.)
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

// Feltene i et minne som har én verdi. Barn og bilder er lister og flettes for seg.
const SINGLE_FIELDS = ['type', 'date', 'text', 'note', 'favorite'];

const sameList = (a, b) => a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * Min endring av en liste lagt oppå deres: det jeg la til og tok bort (sammenlignet med
 * `opened`), gjøres på deres liste. Ingen endring hos meg: deres. Ingen hos dem: min.
 */
function mergeList(base, opened, mine, theirs) {
  if (sameList(mine, opened)) return [...theirs];
  if (sameList(theirs, base)) return [...mine];
  const removed = new Set(opened.filter((id) => !mine.includes(id)));
  const kept = theirs.filter((id) => !removed.has(id));
  return [...kept, ...mine.filter((id) => !opened.includes(id) && !kept.includes(id))];
}

/**
 * Noen andre kan ha lagret minnet mens arket mitt var åpent. Fletter min endring inn i det
 * som er lagret nå, så ingen av oss mister noe i det stille. Alle er på formen til entryBody():
 *   base   – minnet slik tjeneren hadde det da arket ble åpnet
 *   mine   – det jeg vil lagre
 *   theirs – det som er lagret nå
 *   opened – det skjemaet ville sendt uendret (standard: base). Skjemaet rydder teksten på
 *            sin måte; et felt jeg ikke har rørt, skal ikke regnes som endret av den grunn.
 * Et felt bare én av oss har endret, får den endringen, og et felt jeg ikke har rørt, sendes
 * slik det er lagret. Barn og bilder flettes: det jeg la til og tok bort, gjøres på deres
 * liste, så et bilde de la til blir stående. Har begge endret samme felt til noe ulikt, står
 * det i `conflicts`, og deres verdi brukes – eller min, med preferMine (brukeren har sett
 * beskjeden og lagrer likevel).
 * @returns {{ body: object, conflicts: string[] }}
 */
export function mergeEdit(base, mine, theirs, { opened = base, preferMine = false } = {}) {
  const body = {};
  const conflicts = [];
  for (const field of SINGLE_FIELDS) {
    if (Object.is(mine[field], opened[field])) body[field] = theirs[field];
    else if (Object.is(theirs[field], base[field]) || Object.is(theirs[field], mine[field])) body[field] = mine[field];
    else {
      conflicts.push(field);
      body[field] = preferMine ? mine[field] : theirs[field];
    }
  }
  body.childIds = mergeList(base.childIds, opened.childIds, mine.childIds, theirs.childIds);
  body.mediaIds = mergeList(base.mediaIds, opened.mediaIds, mine.mediaIds, theirs.mediaIds);
  return { body, conflicts };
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

/**
 * Legger `entry` inn i en sortert liste for et filter – eller tar det ut når det ikke
 * (lenger) passer. Et minne eldre enn alt som er hentet, venter til neste side.
 */
function placeIn(list, nextCursor, filter, id, entry) {
  const without = list.filter((item) => item.id !== id);
  if (!entry || !matchesFilter(entry, filter)) return without.length === list.length ? list : without;
  const last = without[without.length - 1];
  const beyond = nextCursor !== null && (!last || compareEntries(entry, last) > 0);
  if (beyond) return without.length === list.length ? list : without;
  return [...without, entry].sort(compareEntries);
}

export function createEntryCache({ now = Date.now } = {}) {
  /** @type {Map<string, { familyId: string, filter: EntryFilter, entries: object[], nextCursor: string|null, loadedAt: number }>} */
  const feeds = new Map();
  const byId = new Map();
  const listeners = new Set();
  // Endringer gjort her (sendt, endret, slettet), nummerert. Et svar fra tjeneren som var
  // underveis da endringen skjedde, ble regnet ut før den – og ville tatt den bort igjen.
  // Den som henter, noterer mark() før forespørselen og gir den med svaret (since).
  /** @type {Array<{ seq: number, familyId: string, id: string, entry: object|null }>} */
  const log = [];
  let seq = 0;

  const idKey = (familyId, id) => `${familyId}/${id}`;

  function emit() {
    for (const listener of [...listeners]) listener();
  }

  function record(familyId, id, entry) {
    seq += 1;
    log.push({ seq, familyId, id, entry });
    if (log.length > MAX_LOG) log.shift();
  }

  /** Endringene etter `since` for familien, eldste først. */
  function changesSince(familyId, since) {
    if (since === undefined || since === null || since >= seq) return [];
    return log.filter((change) => change.seq > since && change.familyId === familyId);
  }

  /** Et svar fra tjeneren, med det som er endret her mens det var underveis lagt oppå. */
  function catchUp(familyId, filter, entries, nextCursor, since) {
    let list = entries;
    for (const change of changesSince(familyId, since)) {
      list = placeIn(list, nextCursor, normalizeFilter(filter), change.id, change.entry);
    }
    return list;
  }

  function remember(familyId, entries, since) {
    const changed = new Set(changesSince(familyId, since).map((change) => change.id));
    // Det tjeneren svarte, er eldre enn endringen vi alt kjenner til.
    for (const entry of entries) if (!changed.has(entry.id)) byId.set(idKey(familyId, entry.id), entry);
  }

  function store(familyId, filter, feed) {
    const key = filterKey(familyId, filter);
    // Sist brukt bakerst, så den eldste kan vike.
    feeds.delete(key);
    feeds.set(key, { familyId, filter: normalizeFilter(filter), ...feed });
    while (feeds.size > MAX_FEEDS) feeds.delete(feeds.keys().next().value);
  }

  return {
    /**
     * Et merke for «nå», tatt før en forespørsel. Gis tilbake som `since` med svaret, så
     * endringer gjort her mens svaret var underveis ikke viskes ut av det.
     */
    mark() {
      return seq;
    },

    /** Strømmen for et utvalg, eller null når den ikke er hentet. */
    feed(familyId, filter) {
      return feeds.get(filterKey(familyId, filter)) ?? null;
    },

    /** Første side er hentet: bytt ut alt. @param {{ since?: number }} [options] se mark() */
    setFeed(familyId, filter, { entries, nextCursor }, { since } = {}) {
      remember(familyId, entries, since);
      const cursor = nextCursor ?? null;
      store(familyId, filter, { entries: catchUp(familyId, filter, [...entries], cursor, since), nextCursor: cursor, loadedAt: now() });
      emit();
    },

    /** Neste side er hentet: legg til nederst. @param {{ since?: number }} [options] se mark() */
    appendFeed(familyId, filter, { entries, nextCursor }, { since } = {}) {
      const feed = feeds.get(filterKey(familyId, filter));
      if (!feed) return;
      remember(familyId, entries, since);
      const seen = new Set(feed.entries.map((entry) => entry.id));
      const cursor = nextCursor ?? null;
      store(familyId, filter, {
        entries: catchUp(familyId, filter, [...feed.entries, ...entries.filter((entry) => !seen.has(entry.id))], cursor, since),
        nextCursor: cursor,
        loadedAt: feed.loadedAt,
      });
      emit();
    },

    /**
     * Lista er hentet på nytt fra toppen (appen kom fram igjen, eller hvert minutt): det
     * svaret dekker, byttes ut, og det som alt var hentet lenger ned beholdes, så brukeren
     * ikke mister plassen sin.
     * @param {{ since?: number }} [options] se mark()
     */
    refreshFeed(familyId, filter, { entries, nextCursor }, { since } = {}) {
      const feed = feeds.get(filterKey(familyId, filter));
      remember(familyId, entries, since);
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
      store(familyId, filter, { entries: catchUp(familyId, filter, merged, cursor, since), nextCursor: cursor, loadedAt: now() });
      emit();
    },

    /** Et enkelt minne, hvis vi har sett det. */
    get(familyId, id) {
      return byId.get(idKey(familyId, id)) ?? null;
    },

    /** Et minne er nytt eller endret: oppdater det i alle strømmer det hører hjemme i. */
    upsert(familyId, entry) {
      byId.set(idKey(familyId, entry.id), entry);
      record(familyId, entry.id, entry);
      for (const [key, feed] of feeds) {
        if (feed.familyId !== familyId) continue;
        // Eldre enn alt som er hentet, og mer gjenstår: det kommer med neste side.
        const entries = placeIn(feed.entries, feed.nextCursor, feed.filter, entry.id, entry);
        if (entries !== feed.entries) feeds.set(key, { ...feed, entries });
      }
      emit();
    },

    /** Et minne er slettet. @returns {object|null} minnet slik det var (til «Angre») */
    remove(familyId, id) {
      const entry = byId.get(idKey(familyId, id)) ?? null;
      byId.delete(idKey(familyId, id));
      record(familyId, id, null);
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
      log.length = 0;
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
