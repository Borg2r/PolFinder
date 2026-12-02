// Det ENESTE stedet i appen som kaller fetch(). Én funksjon per endepunkt på tjeneren;
// hver gir tilbake JSON-svaret, eller kaster ApiError med en melding som kan vises
// til brukeren som den er (tjeneren skriver meldingene på norsk).
//
// To feil betyr noe for hele appen og meldes derfor også til den som lytter
// (store.js): 401 = innloggingen er borte, og «network» = vi når ikke tjeneren.

export const NETWORK_MESSAGE = 'Ingen forbindelse. Prøv igjen.';
const SERVER_MESSAGE = 'Noe gikk galt hos oss. Prøv igjen om litt.';

// Så lenge venter vi på svar. Et nett som henger (heis, kjeller) skal ende i en
// tydelig feil, ikke i en knapp som snurrer for alltid. Bilder får lengre tid.
const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 120_000;

export class ApiError extends Error {
  /**
   * @param {{ status: number, code: string, message: string, field?: string|null, extra?: object }} info
   */
  constructor({ status, code, message, field = null, extra = {} }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    /** Hvilket skjemafelt feilen gjelder, når tjeneren vet det. */
    this.field = field;
    /** Resten av feilsvaret (f.eks. `current` ved versjonskonflikt på en bok). */
    this.extra = extra;
  }

  get isNetwork() {
    return this.code === 'network';
  }
}

/** Meldingen som skal vises for en hvilken som helst feil – også de vi ikke kjenner. */
export function errorMessage(error) {
  if (error instanceof ApiError) return error.message;
  return SERVER_MESSAGE;
}

function fallbackMessage(status) {
  if (status === 401) return 'Du er logget ut. Logg inn på nytt.';
  if (status === 403) return 'Du har ikke tilgang til dette.';
  if (status === 404) return 'Fant ikke det du lette etter.';
  if (status === 413) return 'Dette ble for stort til å lagres.';
  if (status === 429) return 'Det ble litt mange forsøk. Vent litt og prøv igjen.';
  return SERVER_MESSAGE;
}

function encodeQuery(query) {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '' || value === false) continue;
    params.set(key, value === true ? '1' : String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

const seg = encodeURIComponent;

/**
 * Lager API-klienten. Appen bruker den ferdige `api` under; testene lager sin egen
 * med en fetch de styrer.
 * @param {{ fetch?: typeof fetch, base?: string, onUnauthorized?: () => void, onNetwork?: (ok: boolean) => void }} [options]
 */
export function createApi(options = {}) {
  const base = options.base ?? '/api';
  const hooks = {
    onUnauthorized: options.onUnauthorized ?? null,
    onNetwork: options.onNetwork ?? null,
  };
  const doFetch = (...args) => (options.fetch ?? globalThis.fetch)(...args);

  /**
   * @param {string} method
   * @param {string} path  under /api, f.eks. '/me'
   * @param {{ json?: any, body?: Blob|ArrayBuffer, type?: string, query?: object, signal?: AbortSignal, timeout?: number }} [request]
   */
  async function request(method, path, { json, body, type, query, signal, timeout = TIMEOUT_MS } = {}) {
    const headers = { accept: 'application/json' };
    const init = { method, headers, credentials: 'same-origin', cache: 'no-store' };
    if (json !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(json);
    } else if (body !== undefined) {
      headers['content-type'] = type ?? 'application/octet-stream';
      init.body = body;
    }

    // Vår egen tidsgrense og den som ringer kan begge avbryte.
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeout);
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    init.signal = controller.signal;

    let response;
    let data = null;
    try {
      response = await doFetch(base + path + encodeQuery(query), init);
      if (response.status !== 204 && (response.headers.get('content-type') ?? '').includes('application/json')) {
        data = await response.json();
      }
    } catch (error) {
      // Avbrutt av den som ringte: det er ikke en feil brukeren skal se. Gi den videre
      // urørt, så kalleren kan kjenne den igjen på navnet («AbortError»).
      if (signal?.aborted && !timedOut) throw error;
      hooks.onNetwork?.(false);
      throw new ApiError({ status: 0, code: 'network', message: NETWORK_MESSAGE });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    hooks.onNetwork?.(true);
    if (response.ok) return data;

    const info = data && typeof data === 'object' && data.error && typeof data.error === 'object' ? data.error : null;
    const { error: _error, field = null, ...extra } = data && typeof data === 'object' ? data : {};
    const error = new ApiError({
      status: response.status,
      code: response.status === 401 ? 'unauthorized' : (info?.code ?? (response.status >= 500 ? 'server' : 'error')),
      message: info?.message || fallbackMessage(response.status),
      field: typeof field === 'string' ? field : null,
      extra,
    });
    if (response.status === 401) hooks.onUnauthorized?.();
    throw error;
  }

  const get = (path, query, options) => request('GET', path, { query, ...options });
  const family = (fid) => `/families/${seg(fid)}`;

  return {
    /** Kobler på lytterne etterpå (store.js gjør dette ved oppstart). */
    configure({ onUnauthorized, onNetwork } = {}) {
      if (onUnauthorized !== undefined) hooks.onUnauthorized = onUnauthorized;
      if (onNetwork !== undefined) hooks.onNetwork = onNetwork;
    },
    request,

    // ---------- Innlogging og konto ----------
    /** → { ok, email, resendAfter, expiresIn, devCode? } */
    requestCode: (email) => request('POST', '/auth/request-code', { json: { email } }),
    /** → { user, isNew } (og tjeneren setter innloggingskjeksen) */
    verify: (email, code) => request('POST', '/auth/verify', { json: { email, code } }),
    logout: () => request('POST', '/auth/logout'),
    logoutAll: () => request('POST', '/auth/logout-all'),
    /** Ber nettleseren tømme mellomlageret. Rører verken kjeksen eller innloggingen (se store.js). */
    clearCache: () => request('POST', '/auth/clear-cache'),
    /** → { user, families, invites, canCreateFamily, dev } – invites: invitasjoner til meg som venter på svar */
    me: (options) => get('/me', null, options),
    /** → { family: { id, name, role } } */
    acceptInvite: (iid) => request('POST', `/me/invites/${seg(iid)}/accept`),
    declineInvite: (iid) => request('DELETE', `/me/invites/${seg(iid)}`),
    /** → { user } */
    updateMe: (patch) => request('PATCH', '/me', { json: patch }),

    // ---------- Familie, medlemmer, invitasjoner ----------
    /** → { family: { id, name, role } } */
    createFamily: (body) => request('POST', '/families', { json: body }),
    /** → { family, role, members, invites, children } */
    family: (fid, options) => get(family(fid), null, options),
    updateFamily: (fid, patch) => request('PATCH', family(fid), { json: patch }),
    /** Krever at navnet skrives inn: `confirmName` må være familiens navn. */
    deleteFamily: (fid, confirmName) => request('DELETE', family(fid), { json: { confirmName } }),
    setMemberRole: (fid, uid, role) => request('PATCH', `${family(fid)}/members/${seg(uid)}`, { json: { role } }),
    removeMember: (fid, uid) => request('DELETE', `${family(fid)}/members/${seg(uid)}`),
    /**
     * body: { email, name?, role, sendMail? } → { invite, mailSent }, eller { member, mailSent }
     * når en som alt har bruker legges til med en gang (bare med lukket registrering).
     */
    invite: (fid, body) => request('POST', `${family(fid)}/invites`, { json: body }),
    revokeInvite: (fid, iid) => request('DELETE', `${family(fid)}/invites/${seg(iid)}`),

    // ---------- Barn ----------
    children: (fid) => get(`${family(fid)}/children`),
    createChild: (fid, body) => request('POST', `${family(fid)}/children`, { json: body }),
    updateChild: (fid, cid, patch) => request('PATCH', `${family(fid)}/children/${seg(cid)}`, { json: patch }),
    deleteChild: (fid, cid) => request('DELETE', `${family(fid)}/children/${seg(cid)}`),

    // ---------- Minner ----------
    /** query: { from, to, childId, type, favorite, limit, cursor } → { entries, nextCursor } */
    entries: (fid, query, options) => get(`${family(fid)}/entries`, query, options),
    entry: (fid, eid, options) => get(`${family(fid)}/entries/${seg(eid)}`, null, options),
    /**
     * Lagrer (lager eller oppdaterer). Trygt å gjenta: ID-en er laget i nettleseren.
     * body.createOnly: et nytt minne – finnes det fra før, står det som det er (svaret kan
     * da ha entry: null: slettet siden). body.baseUpdatedAt: en endring av den versjonen –
     * 409 «entry_conflict» med error.extra.current når noen har lagret noe annet siden.
     */
    putEntry: (fid, eid, body, options) => request('PUT', `${family(fid)}/entries/${seg(eid)}`, { json: body, ...options }),
    /** Bare stjernen. → { entry } */
    setFavorite: (fid, eid, favorite) => request('PATCH', `${family(fid)}/entries/${seg(eid)}`, { json: { favorite } }),
    deleteEntry: (fid, eid) => request('DELETE', `${family(fid)}/entries/${seg(eid)}`),
    restoreEntry: (fid, eid) => request('POST', `${family(fid)}/entries/${seg(eid)}/restore`),
    stats: (fid, options) => get(`${family(fid)}/stats`, null, options),

    // ---------- Bilder ----------
    /**
     * Laster opp én utgave (thumb | medium | full) av et bilde som rå JPEG.
     * @param {Blob} blob
     * @param {{ takenAt?: string|null, signal?: AbortSignal }} [options]
     */
    uploadMedia: (fid, mid, variant, blob, { takenAt, signal } = {}) =>
      request('PUT', `${family(fid)}/media/${seg(mid)}/${seg(variant)}`, {
        body: blob,
        type: 'image/jpeg',
        query: { takenAt },
        signal,
        timeout: UPLOAD_TIMEOUT_MS,
      }),
    /** Adressen til et bilde – til <img src>. Krever innlogging (kjeksen følger med). */
    mediaUrl: (fid, mid, variant = 'medium') => `${base}${family(fid)}/media/${seg(mid)}/${seg(variant)}`,

    // ---------- Bøker ----------
    books: (fid, options) => get(`${family(fid)}/books`, null, options),
    book: (fid, bid, options) => get(`${family(fid)}/books/${seg(bid)}`, null, options),
    /** body: { doc, baseVersion }. 409 «version_conflict» → error.extra.current. */
    putBook: (fid, bid, body, options) => request('PUT', `${family(fid)}/books/${seg(bid)}`, { json: body, ...options }),
    deleteBook: (fid, bid) => request('DELETE', `${family(fid)}/books/${seg(bid)}`),

    /** Svarer tjeneren? Brukes til å oppdage at nettet er tilbake. */
    health: () => get('/health', null, { timeout: 5000 }),
  };
}

/** Appens klient. */
export const api = createApi();
