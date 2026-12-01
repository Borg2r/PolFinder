// Appens utboks: køen fra outbox.js koblet til det ekte API-et, IndexedDB og
// nettleserens hendelser. Skjermene bruker `outbox` (legg til, prøv igjen, forkast)
// og kroken `useOutbox()` (det som venter, for den åpne familien).

import { api } from '../api.js';
import { entryCache } from '../lib/entries.js';
import { useEffect, useReducer } from '../lib/ui.js';
import { store, useStore } from '../store.js';
import { createIdbStorage } from './outbox-idb.js';
import { createOutbox } from './outbox.js';

export const outbox = createOutbox({
  storage: createIdbStorage(),
  api,
  locks: globalThis.navigator?.locks ?? null,
  getUserId: () => {
    const state = store.get();
    return state.status === 'ready' ? (state.user?.id ?? null) : null;
  },
  previews: {
    create: (buffer) => URL.createObjectURL(new Blob([buffer], { type: 'image/jpeg' })),
    revoke: (url) => URL.revokeObjectURL(url),
  },
});

let started = false;

/**
 * Setter køen i gang og holder den våken: den prøver igjen når nettet kommer tilbake,
 * når appen hentes fram, og når brukeren har logget inn på nytt. Kalles én gang (av
 * CaptureHost, som alltid står i appen).
 */
export function startOutbox() {
  if (started) return;
  started = true;

  outbox.onSent((entry, item) => {
    // Rett inn i tidslinja, uten å hente noe på nytt. Uten svar (en annen fane sendte
    // det) vet vi ikke hvordan minnet ble: be om en ny henting.
    if (entry) entryCache.upsert(item.familyId, entry);
    else entryCache.invalidate(item.familyId);
  });

  window.addEventListener('online', () => outbox.kick());
  window.addEventListener('pageshow', () => outbox.kick());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') outbox.kick();
  });

  const userOf = (state) => (state.status === 'ready' ? (state.user?.id ?? null) : null);
  let lastUser = userOf(store.get());
  let lastOnline = store.get().online;
  store.subscribe((state) => {
    const user = userOf(state);
    // Innlogget (igjen): køen kan ha stått på vent etter et 401.
    if (user && user !== lastUser) outbox.resume();
    // Utlogget: det som er hentet av minner skal ikke bli liggende i minnet.
    if (!user && lastUser) entryCache.clear();
    // Et kall til tjeneren gikk nettopp bra etter at vi trodde nettet var borte.
    if (state.online && !lastOnline) outbox.kick();
    lastUser = user;
    lastOnline = state.online;
  });

  outbox.kick();
}

/**
 * Minnene som venter på å bli sendt, for den åpne familien og den innloggede brukeren.
 * Nyeste først. Hvert element: { id, status, error, attempts, entry } der `entry` kan
 * gis rett til EntryCard, og `state` er det kortet skal vise.
 */
export function useOutbox() {
  const [, rerender] = useReducer((n) => n + 1, 0);
  const familyId = useStore((state) => state.familyId);
  const userId = useStore((state) => state.user?.id ?? null);
  const online = useStore((state) => state.online);
  useEffect(() => outbox.subscribe(rerender), []);

  return outbox
    .list()
    .filter((item) => item.familyId === familyId && (!item.userId || item.userId === userId))
    .map((item) => ({ ...item, state: displayState(item, online) }));
}

/**
 * Det brukeren skal se. «pending» i køen betyr både «sendes straks» og «venter på
 * nett»: så lenge vi har nett og ikke har feilet, er det førstnevnte.
 * @returns {'sending'|'pending'|'failed'}
 */
export function displayState(item, online) {
  if (item.status === 'failed') return 'failed';
  if (item.status === 'sending') return 'sending';
  return online && item.attempts === 0 && !outbox.isPaused() ? 'sending' : 'pending';
}
