// Appens utboks: køen fra outbox.js koblet til det ekte API-et, IndexedDB og
// nettleserens hendelser. Skjermene bruker `outbox` (legg til, prøv igjen, forkast)
// og kroken `useOutbox()` (det som venter, for den åpne familien).

import { api } from '../api.js';
import { confirm } from '../components/overlays.js';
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
 * når appen hentes fram, og når brukeren har logget inn på nytt. Kalles én gang, fra
 * main.js ved oppstart.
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
  let lastConfirmed = store.get().sessionConfirmed;
  store.subscribe((state) => {
    const user = userOf(state);
    // Innlogget (igjen), eller et 401 viste seg å være gammelt (se sessionEnded i store.js):
    // køen kan ha stått på vent etter et 401. Bare disse to sier at innloggingen gjelder –
    // å fortsette fordi noen er innlogget og køen står, ville ved en ekte utløpt innlogging
    // gitt nye 401 i ring før fanen rekker å bli logget ut.
    if (user && (user !== lastUser || state.sessionConfirmed !== lastConfirmed)) outbox.resume();
    // Utlogget: det som er hentet av minner skal ikke bli liggende i minnet.
    if (!user && lastUser) entryCache.clear();
    // Et kall til tjeneren gikk nettopp bra etter at vi trodde nettet var borte.
    if (state.online && !lastOnline) outbox.kick();
    lastUser = user;
    lastOnline = state.online;
    lastConfirmed = state.sessionConfirmed;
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

/**
 * Før utlogging: finnes det minner brukeren har skrevet som ikke er sendt ennå, må hen
 * vite at de slettes fra enheten. Uten noe som venter, spørres det ikke.
 * @returns {Promise<boolean>} true: logg ut
 */
export async function confirmUnsentBeforeLogout(userId) {
  const waiting = await outbox.pendingFor(userId).catch(() => []);
  if (waiting.length === 0) return true;
  const count = waiting.length === 1 ? 'Ett minne' : `${waiting.length} minner`;
  return confirm({
    title: `${count} er ikke sendt ennå`,
    text:
      `${waiting.length === 1 ? 'Det' : 'De'} ligger bare på denne enheten. Logger du ut nå, slettes ` +
      `${waiting.length === 1 ? 'det' : 'de'} herfra og kommer ikke med i minneboka. Vil du heller vente til ` +
      `${waiting.length === 1 ? 'det er sendt' : 'de er sendt'}, kan du avbryte og se etter i tidslinja.`,
    confirmLabel: 'Slett og logg ut',
    cancelLabel: 'Ikke logg ut',
    danger: true,
  });
}

/**
 * Etter utlogging: det brukeren hadde i køen – tekst og bilder – skal ikke bli liggende
 * på en enhet som er logget ut. (En utlogging tjeneren tar initiativet til – utløpt økt –
 * rydder ikke: der skal minnene sendes når samme person logger inn igjen.)
 */
export function forgetUnsent(userId) {
  return outbox.discardFor(userId).catch(() => 0);
}
