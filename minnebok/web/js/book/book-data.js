// Det en bok slår opp i: familiens barn og ALLE minnene fra bokas år, samlet til en
// `ctx` (makeCtx). Hentes én gang per familie og år og deles av bokliste, veiviser,
// editor og utskrift, så det å bla mellom dem ikke henter hele året på nytt.
//
// Boka lagrer bare henvisninger til minnene. Rettes et minne i tidslinja, skal boka vise
// rettelsen: når appen melder at minner er endret (entryCache), hentes året på nytt
// mens noen ser på det, og ctx får ny `rev` – som er det PageView ser etter.
//
// Et minne i boka kan ha fått ny dato i et annet år. Det er ikke slettet, og skal ikke se
// slik ut («Rydd opp» ville tatt det bort): det som boka peker på, men som mangler i året,
// hentes ett og ett og legges i samme ctx. Bare et minne tjeneren ikke finner, er borte.
// Det som ikke er sjekket ennå, eller ikke kunne hentes (nettet), står i ctx.unresolved:
// verken der eller borte, og aldri noe «Rydd opp» skal ta.

import { makeCtx } from '/shared/book/model.js';
import { api } from '../api.js';
import { entryCache } from '../lib/entries.js';
import { useEffect, useMemo, useReducer, useRef } from '../lib/ui.js';
import { store } from '../store.js';

/** Største side API-et gir; et helt år er sjelden mer enn én eller to slike. */
const LIMIT = 2000;
/** Så mange enkeltminner hentes samtidig når boka peker utenfor året. */
const PARALLEL = 4;
/** Ventetid før et år hentes på nytt etter en endring (flere endringer på rad blir én henting). */
const REFRESH_DELAY = 700;
/** Så gammelt kan et år være før det hentes på nytt når appen kommer fram igjen. */
const STALE_MS = 60_000;

let rev = 0;
const nextRev = () => {
  rev += 1;
  return rev;
};

/**
 * Alle minnene i ett år, side for side til tjeneren sier stopp.
 * @returns {Promise<object[]>}
 */
export async function loadYearEntries(familyId, year, { signal } = {}) {
  const entries = [];
  let cursor;
  // Vern mot en tjener som aldri slutter å gi neste side.
  for (let round = 0; round < 50; round += 1) {
    const result = await api.entries(familyId, { from: `${year}-01-01`, to: `${year}-12-31`, limit: LIMIT, cursor }, { signal });
    entries.push(...(result.entries ?? []));
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return entries;
}

// ---------- Lageret ----------

/**
 * @typedef {{ familyId: string, year: number, status: 'loading'|'ready'|'error', ctx: object|null,
 *   entries: object[], children: object[], error: object|null, loadedAt: number, signature: string,
 *   promise: Promise|null, dirty: boolean, users: number, timer: any, listeners: Set<Function> }} Slot
 */

/** @type {Map<string, Slot>} */
const slots = new Map();
const keyOf = (familyId, year) => `${familyId}|${year}`;

function slotFor(familyId, year) {
  const key = keyOf(familyId, year);
  let slot = slots.get(key);
  if (!slot) {
    slot = {
      familyId,
      year,
      status: 'loading',
      ctx: null,
      entries: [],
      children: [],
      error: null,
      loadedAt: 0,
      signature: '',
      promise: null,
      dirty: true,
      users: 0,
      timer: null,
      listeners: new Set(),
      /** Minner boka peker på som ligger i et annet år (fått ny dato): id → minne. */
      extras: new Map(),
      /**
       * Minner som mangler i året, slått opp enkeltvis: id → 'found' | 'gone' | 'busy' | 'failed'
       * (nettet) | 'recheck' (var med sist, men ikke nå – slettet, eller flyttet til et annet år).
       */
      lookups: new Map(),
    };
    slots.set(key, slot);
  }
  return slot;
}

function emit(slot) {
  for (const listener of [...slot.listeners]) listener();
}

// Det boka viser av et minne og et barn: endres noe av dette, må sidene tegnes på nytt.
const entrySignature = (entries) => entries.map((e) => `${e.id}:${e.updatedAt ?? ''}`).sort().join(',');
const childSignature = (children) =>
  children.map((c) => `${c.id}:${c.name}:${c.birthdate ?? ''}:${c.color}:${c.archived ? 1 : 0}:${c.sort ?? 0}`).join(',');

/** Barna fra den åpne familien når de gjelder samme familie – de er alltid ferskest. */
function storeChildren(familyId) {
  const state = store.get();
  return state.familyId === familyId && state.family?.id === familyId ? state.children : null;
}

// Svar som ennå ikke sier om minnet finnes: plassen er verken «der» eller «slettet».
const UNSETTLED = new Set(['busy', 'failed', 'recheck']);

/**
 * Bygger ctx på nytt fra det slot vet. fetched: året er nettopp hentet fra tjeneren (ellers
 * er det bare noe annet som er endret, og «hentet» skal ikke flyttes – den styrer når det
 * hentes på nytt, og når det som ikke kunne slås opp, prøves igjen).
 */
function setData(slot, entries, children, { fetched = true } = {}) {
  // Året har forrang: er et minne flyttet tilbake, er det ikke lenger «utenfor».
  const inYear = new Set(entries.map((entry) => entry.id));
  for (const id of [...slot.extras.keys()]) if (inYear.has(id)) slot.extras.delete(id);
  // Et minne som var med sist, men ikke nå, kan være slettet – eller ha fått en dato i et
  // annet år. Til det er sjekket (ensureEntries), regnes det ikke som slettet.
  for (const id of slot.ctx?.entries.keys() ?? []) {
    if (!inYear.has(id) && !slot.extras.has(id) && slot.lookups.get(id) !== 'gone') slot.lookups.set(id, 'recheck');
  }
  for (const id of inYear) slot.lookups.delete(id);
  const all = [...entries, ...slot.extras.values()];
  const unresolved = [...slot.lookups].filter(([, result]) => UNSETTLED.has(result)).map(([id]) => id).sort();
  const signature = `${entrySignature(all)}#${childSignature(children)}#${unresolved.join(',')}`;
  const changed = signature !== slot.signature || !slot.ctx;
  slot.entries = entries;
  slot.children = children;
  slot.signature = signature;
  slot.status = 'ready';
  slot.error = null;
  if (fetched) {
    slot.loadedAt = Date.now();
    slot.dirty = false;
  }
  // Uendret innhold: behold samme ctx, så ingen side tegnes på nytt uten grunn.
  if (changed) slot.ctx = makeCtx(all, children, nextRev(), { unresolved });
}

/** Ett minne etter ID: minnet, null når det er borte (404), eller en feil (nett). */
async function fetchEntry(familyId, id) {
  try {
    return (await api.entry(familyId, id)).entry ?? null;
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

/** Henter minnene utenfor året på nytt sammen med året (de kan også være endret). */
async function refreshExtras(slot) {
  const ids = [...slot.extras.keys()];
  for (let i = 0; i < ids.length; i += PARALLEL) {
    await Promise.all(
      ids.slice(i, i + PARALLEL).map(async (id) => {
        try {
          const entry = await fetchEntry(slot.familyId, id);
          if (entry) slot.extras.set(id, entry);
          else {
            slot.extras.delete(id);
            slot.lookups.set(id, 'gone');
          }
        } catch {
          // Uten nett: behold det vi har.
        }
      }),
    );
  }
}

/**
 * Minner boka peker på som ikke er i året (og ikke er slått opp ennå), hentes ett og ett.
 * @returns {Promise<void>}
 */
export async function ensureEntries(familyId, year, ids) {
  const slot = slotFor(familyId, year);
  if (slot.status !== 'ready') return;
  // Ikke slått opp, ikke fått svar (nettet), eller borte fra året siden sist: spør.
  const wanted = [...new Set(ids)].filter(
    (id) => !slot.ctx?.entries.has(id) && [undefined, 'failed', 'recheck'].includes(slot.lookups.get(id)),
  );
  if (wanted.length === 0) return;
  for (const id of wanted) slot.lookups.set(id, 'busy');
  for (let i = 0; i < wanted.length; i += PARALLEL) {
    await Promise.all(
      wanted.slice(i, i + PARALLEL).map(async (id) => {
        try {
          const entry = await fetchEntry(familyId, id);
          slot.lookups.set(id, entry ? 'found' : 'gone');
          if (entry) slot.extras.set(id, entry);
        } catch {
          slot.lookups.set(id, 'failed');
        }
      }),
    );
  }
  // Også det som ikke ble funnet eller ikke kunne hentes, endrer ctx: det første er nå
  // slettet, det andre fortsatt uavklart.
  setData(slot, slot.entries, slot.children, { fetched: false });
  emit(slot);
}

/** ID-ene til alle minnene et bokdokument peker på. */
export function referencedEntryIds(doc) {
  const ids = new Set();
  for (const page of doc?.pages ?? []) {
    for (const item of page.items ?? []) if (item?.entryId) ids.add(item.entryId);
  }
  return [...ids];
}

/**
 * Henter (eller gir fra lageret) året for en familie.
 * @param {{ force?: boolean }} [options] force: hent selv om lageret er ferskt
 * @returns {Promise<{ ctx: object, entries: object[], children: object[] }>}
 */
export function loadBookData(familyId, year, { force = false } = {}) {
  const slot = slotFor(familyId, year);
  if (slot.status === 'ready' && !slot.dirty && !force) return Promise.resolve(view(slot));
  if (slot.promise) return slot.promise;
  const firstLoad = slot.status !== 'ready';
  // Barna hentes alltid sammen med minnene: appens egen liste kan være eldre enn boka
  // (lagt til på en annen enhet). Endres de i appen senere, byttes de inn (se wire()).
  slot.promise = Promise.all([loadYearEntries(familyId, year), api.children(familyId).then((r) => r.children ?? []), refreshExtras(slot)])
    .then(([entries, children]) => {
      // Det som ikke kunne slås opp (nettet), prøves igjen etter hver henting av året (se useBook).
      setData(slot, entries, children);
      return view(slot);
    })
    .catch((error) => {
      // Har vi noe fra før, er det bedre å vise det enn en feil.
      if (firstLoad) {
        slot.status = 'error';
        slot.error = error;
      }
      throw error;
    })
    .finally(() => {
      slot.promise = null;
      emit(slot);
    });
  emit(slot);
  return slot.promise;
}

function view(slot) {
  return { ctx: slot.ctx, entries: slot.entries, children: slot.children };
}

/** Det som ligger i lageret for familien og året, eller null. Henter ingenting. */
export function getBookData(familyId, year) {
  const slot = slots.get(keyOf(familyId, year));
  return slot?.status === 'ready' ? view(slot) : null;
}

/**
 * Minnene er endret et annet sted: år som er i bruk hentes på nytt litt senere, resten
 * hentes neste gang noen ber om dem.
 * @param {string} [familyId] utelatt: alle familier
 */
export function invalidateBookData(familyId) {
  for (const slot of slots.values()) {
    if (familyId && slot.familyId !== familyId) continue;
    slot.dirty = true;
    if (slot.users > 0) scheduleRefresh(slot);
  }
}

function scheduleRefresh(slot, delay = REFRESH_DELAY) {
  clearTimeout(slot.timer);
  slot.timer = setTimeout(() => {
    if (slot.users > 0 && slot.dirty) loadBookData(slot.familyId, slot.year).catch(() => {});
  }, delay);
}

// ---------- Hendelser i resten av appen ----------

let wired = false;
function wire() {
  if (wired || typeof window === 'undefined') return;
  wired = true;
  // Et minne er lagret, rettet eller slettet (eller tidslinja har hentet nytt).
  entryCache.subscribe(() => invalidateBookData());
  // Et barn har fått nytt navn, ny farge eller fødselsdato: bytt dem inn med en gang.
  let lastChildren = store.get().children;
  store.subscribe((state) => {
    if (state.children === lastChildren) return;
    lastChildren = state.children;
    for (const slot of slots.values()) {
      if (slot.status !== 'ready' || slot.familyId !== state.familyId || state.family?.id !== state.familyId) continue;
      setData(slot, slot.entries, state.children, { fetched: false });
      emit(slot);
    }
  });
  // Tilbake i appen etter en stund: noen andre kan ha lagt inn minner.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    for (const slot of slots.values()) {
      if (slot.users > 0 && Date.now() - slot.loadedAt > STALE_MS) {
        slot.dirty = true;
        scheduleRefresh(slot, 0);
      }
    }
  });
}

/**
 * Året som en krok: { status, ctx, entries, children, error, reload }. Tegner på nytt når
 * året er hentet eller endret. `year` null/undefined: venter (status 'loading').
 * @param {string|null} familyId
 * @param {number|null} year
 */
export function useBookData(familyId, year) {
  const [, rerender] = useReducer((n) => n + 1, 0);
  const keyRef = useRef(null);
  const active = Boolean(familyId) && Number.isInteger(year);

  useEffect(() => {
    if (!active) return undefined;
    wire();
    const slot = slotFor(familyId, year);
    keyRef.current = keyOf(familyId, year);
    slot.users += 1;
    slot.listeners.add(rerender);
    loadBookData(familyId, year).catch(() => {});
    return () => {
      slot.users -= 1;
      slot.listeners.delete(rerender);
    };
  }, [familyId, year, active]);

  if (!active) return { status: 'loading', ctx: null, entries: [], children: [], error: null, reload: () => {} };
  const slot = slotFor(familyId, year);
  return {
    status: slot.status,
    ctx: slot.ctx,
    entries: slot.entries,
    children: slot.children,
    error: slot.error,
    loading: Boolean(slot.promise),
    loadedAt: slot.loadedAt,
    reload: () => loadBookData(familyId, year, { force: true }).catch(() => {}),
  };
}

// ---------- Forsider ----------

/**
 * Nok til å tegne forsiden av en bok (bokliste, kort): hele året når det alt er hentet,
 * ellers bare minnene forsiden peker på – ett lite kall i stedet for et helt år.
 * @param {string} familyId
 * @param {object} doc bokdokumentet
 * @returns {Promise<object>} ctx
 */
export async function loadCoverCtx(familyId, doc) {
  const cached = getBookData(familyId, doc.year);
  if (cached) return cached.ctx;
  const ids = [...new Set((doc.pages[0]?.items ?? []).map((item) => item?.entryId).filter(Boolean))];
  const entries = [];
  for (const id of ids) {
    try {
      entries.push((await api.entry(familyId, id)).entry);
    } catch (error) {
      // Et slettet minne gir bare en forside uten bilde; nettfeil må fram til den som spør.
      if (error?.status !== 404) throw error;
    }
  }
  const children = storeChildren(familyId) ?? store.get().children ?? [];
  return makeCtx(entries, children, nextRev());
}

// ---------- Én bok ----------

/**
 * En bok med alt den trenger for å tegnes: { status, book, ctx, error, reload }.
 * status: 'loading' | 'ready' | 'error' ('error' når boka eller året ikke kunne hentes).
 * @param {string|null} familyId
 * @param {string} bookId
 */
export function useBook(familyId, bookId) {
  const [state, setState] = useReducer((old, patch) => ({ ...old, ...patch }), { status: 'loading', book: null, error: null });
  const [attempt, retry] = useReducer((n) => n + 1, 0);

  useEffect(() => {
    if (!familyId || !bookId) return undefined;
    let alive = true;
    setState({ status: 'loading', error: null });
    api
      .book(familyId, bookId)
      .then((result) => alive && setState({ status: 'ready', book: result.book }))
      .catch((error) => alive && setState({ status: 'error', error }));
    return () => {
      alive = false;
    };
  }, [familyId, bookId, attempt]);

  const year = state.book?.doc?.year ?? null;
  const data = useBookData(familyId, year);
  const refs = useMemo(() => referencedEntryIds(state.book?.doc), [state.book]);

  // Minner boka peker på utenfor året (ny dato): hent dem før boka vises, så de ikke ser
  // slettet ut. Også etter hver ny henting av året: det som ikke kunne hentes sist, prøves igjen.
  useEffect(() => {
    if (data.status !== 'ready' || !familyId || !Number.isInteger(year)) return;
    ensureEntries(familyId, year, refs).catch(() => {});
  }, [data.ctx, data.loadedAt, refs]);
  const slot = familyId && Number.isInteger(year) ? slots.get(keyOf(familyId, year)) : null;
  // Bare før boka vises første gang: en editor som er åpen, skal aldri forsvinne under en ny henting.
  const shown = useRef(false);
  const unresolved =
    !shown.current &&
    data.status === 'ready' &&
    refs.some((id) => !data.ctx?.entries.has(id) && ['busy', 'recheck', undefined].includes(slot?.lookups.get(id)));
  if (state.status === 'ready' && data.status === 'ready' && !unresolved) shown.current = true;

  let status = state.status;
  if (status === 'ready') status = data.status === 'ready' ? (unresolved ? 'loading' : 'ready') : data.status;
  return {
    status,
    book: state.book,
    // Til alt er slått opp, vises ingenting: ellers blinker «finnes ikke lenger» forbi.
    ctx: unresolved ? null : data.ctx,
    error: state.error ?? data.error,
    setBook: (book) => setState({ book }),
    reload: () => {
      retry();
      data.reload();
    },
  };
}
