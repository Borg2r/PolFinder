// Det appen vet om hvem som er logget inn og hvilken minnebok (familie) som er åpen.
// Én liten tilstand som alle skjermer leser fra, i stedet for at hver skjerm spør
// tjeneren om det samme.
//
// Tilstanden lagres også på enheten. Da åpner appen med en gang – uten å vente på
// nettet – og et sitat kan skrives ned selv i en kjeller. Tjeneren spørres i
// bakgrunnen og retter opp det som har endret seg.

import { api as defaultApi } from './api.js';
import { getPref, setPref } from './lib/prefs.js';
import { useEffect, useReducer, useRef } from './lib/ui.js';

const SNAPSHOT_KEY = 'session';
const FAMILY_KEY = 'family';
const SNAPSHOT_VERSION = 1;

export const INITIAL_STATE = Object.freeze({
  /** 'loading' (vet ikke ennå) | 'anon' (ikke logget inn) | 'ready' */
  status: 'loading',
  user: null,
  /** [{ id, name, role }] – alle minnebøkene brukeren er med i. */
  families: [],
  familyId: null,
  /** { id, name, createdAt } for den åpne familien, når den er hentet. */
  family: null,
  /** 'owner' | 'editor' | 'viewer' i den åpne familien. */
  role: null,
  members: [],
  /** Invitasjonene til den åpne familien (bare for eiere). */
  invites: [],
  /**
   * Invitasjoner til meg som venter på et ja eller nei: [{ id, family: { id, name }, role,
   * invitedBy, createdAt }]. Med åpen registrering blir den som alt har bruker, ikke lagt
   * til i en minnebok uten å si ja selv.
   */
  myInvites: [],
  /** Alle barna i familien, også arkiverte. Bruk activeChildren() til lister og valg. */
  children: [],
  dev: false,
  canCreateFamily: false,
  online: true,
  /**
   * Telles opp når et 401 viste seg å være gammelt: innloggingen gjelder fortsatt for samme
   * person (se sessionEnded). Det som stoppet opp ved 401-et, som utboksen, kan fortsette.
   * Den nullstilles ikke ved utlogging, så en endring betyr alltid en ny bekreftelse.
   */
  sessionConfirmed: 0,
  /** Satt når første oppstart ikke nådde tjeneren og vi ikke har noe lagret å vise. */
  loadError: null,
});

function shallowEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => Object.is(a[key], b[key]));
}

/** En minimal tilstandsbeholder: get, set (flettes inn) og subscribe. */
export function createStore(initial = {}) {
  let state = { ...initial };
  const listeners = new Set();
  return {
    get: () => state,
    /** @param {object | ((state: object) => object)} patch feltene som endres */
    set(patch) {
      const changes = typeof patch === 'function' ? patch(state) : patch;
      if (!changes) return state;
      let changed = false;
      for (const key of Object.keys(changes)) {
        if (!Object.is(state[key], changes[key])) changed = true;
      }
      if (!changed) return state;
      state = { ...state, ...changes };
      // Kopi: en lytter kan melde seg av mens vi går gjennom lista.
      for (const listener of [...listeners]) listener(state);
      return state;
    },
    /** @returns {() => void} meld av */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function sortChildren(children) {
  return [...children].sort(
    (a, b) =>
      (a.sort ?? 0) - (b.sort ?? 0) ||
      String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) ||
      String(a.name ?? '').localeCompare(String(b.name ?? ''), 'nb'),
  );
}

/**
 * Logikken rundt innlogging og valgt familie, bygd på en tilstandsbeholder og en
 * API-klient. Appen bruker den ferdige under; testene lager sin egen med en liksom-tjener.
 * @param {{ store: ReturnType<typeof createStore>, api: object, prefs?: { get: Function, set: Function } }} deps
 */
export function createSession({ store, api, prefs = { get: getPref, set: setPref } }) {
  // Teller opp for hver henting av familien, så et sent svar for en familie brukeren
  // har forlatt ikke skriver over den nye.
  let familyRequest = 0;

  function becomeAnon() {
    familyRequest += 1;
    prefs.set(SNAPSHOT_KEY, null);
    const { online, sessionConfirmed } = store.get();
    store.set({ ...INITIAL_STATE, status: 'anon', online, sessionConfirmed });
  }

  // Sjekken under, mens den pågår. Flere 401 på rad gir bare én.
  let ending = null;

  /**
   * Tjeneren svarte 401: innloggingen er utløpt, eller avsluttet med «Logg ut alle enheter»
   * fra en annen enhet. Da ber vi nettleseren tømme mellomlageret, så familiens bilder ikke
   * blir liggende på en lånt maskin. (Minner som ikke er sendt, blir liggende: de sendes
   * når den samme personen logger inn igjen.)
   *
   * Men svaret kan være sent: forespørselen gikk med den gamle kjeksen, og i mellomtiden
   * har brukeren logget inn på nytt i en annen fane (eller i appen på hjemskjermen, som
   * deler kjeks med nettleseren). Derfor spør vi først hvem kjeksen gjelder nå. Gjelder den
   * fortsatt samme person, var svaret gammelt, og ingenting skal logges ut. Det som tømmer
   * mellomlageret, rører verken kjeksen eller innloggingen – en vanlig utlogging her ville
   * avsluttet den nye innloggingen.
   */
  function sessionEnded() {
    if (ending) return;
    const user = store.get().user;
    if (!user) {
      becomeAnon();
      return;
    }
    ending = (async () => {
      // Et 401 på dette spørsmålet kommer hit igjen, men stopper på `ending` over.
      const me = await api.me().catch(() => null);
      if (me?.user?.id === user.id && store.get().user?.id === user.id) {
        await load(true);
        // Svaret var gammelt. Det som stoppet opp ved det, venter ellers til siden lastes på
        // nytt – brukeren er jo fortsatt den samme, så ingenting annet sier fra.
        if (store.get().user?.id === user.id) {
          store.set({ sessionConfirmed: store.get().sessionConfirmed + 1 });
          return;
        }
      }
      becomeAnon();
      api.clearCache?.().catch(() => {});
    })().finally(() => {
      ending = null;
    });
  }

  function saveSnapshot(state) {
    if (state.status !== 'ready' || !state.user) return;
    // Bare det som trengs for å åpne appen og lagre et minne. Medlemmenes
    // e-postadresser og invitasjoner blir ikke liggende på enheten.
    prefs.set(SNAPSHOT_KEY, {
      v: SNAPSHOT_VERSION,
      user: state.user,
      families: state.families,
      familyId: state.familyId,
      family: state.family,
      role: state.role,
      children: state.children,
      canCreateFamily: state.canCreateFamily,
      dev: state.dev,
    });
  }

  /**
   * Henter fram det som ble lagret sist, hvis noe. Kalles før første tegning.
   * @returns {boolean} true når appen kan vises med en gang
   */
  function restoreSnapshot() {
    const saved = prefs.get(SNAPSHOT_KEY, null);
    if (!saved || saved.v !== SNAPSHOT_VERSION || !saved.user?.id) return false;
    store.set({
      status: 'ready',
      user: saved.user,
      families: Array.isArray(saved.families) ? saved.families : [],
      familyId: saved.familyId ?? null,
      family: saved.family ?? null,
      role: saved.role ?? null,
      children: Array.isArray(saved.children) ? saved.children : [],
      canCreateFamily: Boolean(saved.canCreateFamily),
      dev: Boolean(saved.dev),
    });
    return true;
  }

  function applyFamily(detail) {
    store.set({
      family: detail.family,
      role: detail.role,
      members: detail.members ?? [],
      invites: detail.invites ?? [],
      children: detail.children ?? [],
    });
  }

  /**
   * Et 401 til load: var noen innlogget, har sessionEnded alt begynt å sjekke om svaret var
   * gammelt, og da er det den som avgjør om fanen logges ut – å gjøre det her med en gang
   * ville logget ut en innlogging sjekken nettopp har funnet gyldig. Ellers (ingen var
   * innlogget, eller kallet kommer fra sjekken selv, som alt har fått ja) gjelder svaret.
   */
  function unauthorized(checked) {
    if (!ending || checked) becomeAnon();
    return store.get();
  }

  /**
   * Spør tjeneren hvem vi er, og henter den valgte familien. Kalles ved oppstart og
   * etter innlogging, og når lista over familier kan ha endret seg.
   * @param {boolean} [checked] fra sessionEnded, rett etter at innloggingen er bekreftet
   * @returns {Promise<object>} tilstanden etterpå
   */
  async function load(checked = false) {
    let me;
    try {
      me = await api.me();
    } catch (error) {
      if (error?.code === 'unauthorized') return unauthorized(checked);
      if (store.get().status === 'loading') store.set({ loadError: error });
      return store.get();
    }

    const families = me.families ?? [];
    const wanted = store.get().familyId ?? prefs.get(FAMILY_KEY, null);
    const familyId = families.some((family) => family.id === wanted) ? wanted : (families[0]?.id ?? null);
    const current = store.get();
    const sameFamily = current.familyId === familyId && current.family?.id === familyId;
    const base = {
      user: me.user,
      families,
      familyId,
      myInvites: Array.isArray(me.invites) ? me.invites : [],
      dev: Boolean(me.dev),
      canCreateFamily: Boolean(me.canCreateFamily),
      loadError: null,
    };

    if (!familyId) {
      familyRequest += 1;
      store.set({ ...base, status: 'ready', family: null, role: null, members: [], invites: [], children: [] });
      return store.get();
    }

    const request = ++familyRequest;
    let detail = null;
    try {
      detail = await api.family(familyId);
    } catch (error) {
      if (error?.code === 'unauthorized') return unauthorized(checked);
      // Uten nett akkurat nå: har vi familien fra før, bruker vi den. Ellers kan vi
      // ikke vise noe fornuftig ennå.
      if (!sameFamily && store.get().status === 'loading') {
        store.set({ loadError: error });
        return store.get();
      }
    }
    if (request !== familyRequest) return store.get();

    const role = families.find((family) => family.id === familyId)?.role ?? null;
    store.set({
      ...base,
      status: 'ready',
      ...(sameFamily ? {} : { family: null, role, members: [], invites: [], children: [] }),
    });
    if (detail) applyFamily(detail);
    prefs.set(FAMILY_KEY, familyId);
    return store.get();
  }

  /** Henter den åpne familien på nytt (medlemmer, invitasjoner, barn). Kall etter endringer. */
  async function refreshFamily() {
    const { familyId } = store.get();
    if (!familyId) return null;
    const request = ++familyRequest;
    let detail;
    try {
      detail = await api.family(familyId);
    } catch (error) {
      // Familien er slettet, eller vi er ikke lenger med: finn ut hva som er igjen.
      if (error?.status === 404) {
        await load();
        return null;
      }
      throw error;
    }
    if (request !== familyRequest) return null;
    applyFamily(detail);
    // Navnet kan være endret av en annen eier: hold lista over familier i takt.
    const { families } = store.get();
    const listed = families.find((family) => family.id === familyId);
    if (listed && (listed.name !== detail.family.name || listed.role !== detail.role)) {
      store.set({
        families: families.map((family) =>
          family.id === familyId ? { ...family, name: detail.family.name, role: detail.role } : family,
        ),
      });
    }
    return detail;
  }

  /** Bytter til en annen av brukerens familier. */
  async function selectFamily(id) {
    const { families, familyId } = store.get();
    const target = families.find((family) => family.id === id);
    if (!target) return null;
    prefs.set(FAMILY_KEY, id);
    if (id !== familyId) {
      store.set({ familyId: id, family: null, role: target.role, members: [], invites: [], children: [] });
    }
    return refreshFamily();
  }

  /**
   * Sier ja til en invitasjon. Minneboka blir med i lista og blir den åpne.
   * @returns {Promise<{ id: string, name: string, role: string }>}
   */
  async function acceptInvite(id) {
    const { family } = await api.acceptInvite(id);
    await load();
    await selectFamily(family.id);
    return family;
  }

  /** Sier nei takk. Invitasjonen forsvinner, også for den som sendte den. */
  async function declineInvite(id) {
    await api.declineInvite(id);
    store.set({ myInvites: store.get().myInvites.filter((invite) => invite.id !== id) });
  }

  /**
   * Logger ut. Krever nett: kjeksen kan bare slettes av tjeneren, og en «utlogging»
   * som ikke virker er verre enn en feilmelding.
   * @param {{ everywhere?: boolean }} [options] logg ut alle enheter
   */
  async function logout({ everywhere = false } = {}) {
    try {
      if (everywhere) await api.logoutAll();
      else await api.logout();
    } catch (error) {
      if (error?.code !== 'unauthorized') throw error;
    }
    prefs.set(FAMILY_KEY, null);
    becomeAnon();
  }

  const childById = (id) => store.get().children.find((child) => child.id === id) ?? null;
  const activeChildren = () => sortChildren(store.get().children.filter((child) => !child.archived));
  const canEdit = () => ['owner', 'editor'].includes(store.get().role);
  const isOwner = () => store.get().role === 'owner';

  api.configure?.({
    onUnauthorized: sessionEnded,
    onNetwork: (ok) => store.set({ online: ok }),
  });
  store.subscribe(saveSnapshot);

  return {
    restoreSnapshot,
    loadSession: () => load(),
    refreshFamily,
    selectFamily,
    acceptInvite,
    declineInvite,
    logout,
    childById,
    activeChildren,
    canEdit,
    isOwner,
  };
}

// ---------- Appens egen tilstand ----------

export const store = createStore(INITIAL_STATE);
const session = createSession({ store, api: defaultApi });

export const {
  restoreSnapshot,
  loadSession,
  refreshFamily,
  selectFamily,
  acceptInvite,
  declineInvite,
  logout,
  childById,
  activeChildren,
  canEdit,
  isOwner,
} = session;

/**
 * Leser fra tilstanden i en komponent og tegner på nytt når akkurat den delen endrer seg.
 *   const user = useStore((s) => s.user);
 * Uten velger: hele tilstanden.
 */
export function useStore(selector = (state) => state) {
  const [, rerender] = useReducer((n) => n + 1, 0);
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const value = selector(store.get());
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    const check = () => {
      if (!shallowEqual(valueRef.current, selectorRef.current(store.get()))) rerender();
    };
    const unsubscribe = store.subscribe(check);
    // Noe kan ha endret seg mellom tegningen og påmeldingen.
    check();
    return unsubscribe;
  }, []);

  return value;
}

/**
 * Holder `online` ved like: nettleserens egne hendelser, og – mens vi tror vi er uten
 * nett – et lite spørsmål til tjeneren innimellom, så banneret forsvinner av seg selv.
 * Kalles én gang fra main.js.
 */
export function watchConnection({ pingMs = 15_000 } = {}) {
  window.addEventListener('offline', () => store.set({ online: false }));
  window.addEventListener('online', () => {
    // «online» betyr bare at det finnes et nett, ikke at tjeneren kan nås. Spør.
    defaultApi.health().catch(() => {});
  });
  if (navigator.onLine === false) store.set({ online: false });
  setInterval(() => {
    if (!store.get().online && document.visibilityState === 'visible') defaultApi.health().catch(() => {});
  }, pingMs);
}
