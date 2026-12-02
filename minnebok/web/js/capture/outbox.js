// Utboksen: et minne lagres på enheten FØRST, vises med en gang, og sendes til
// tjeneren i bakgrunnen. Da går ingenting tapt i en heis eller på en hytte uten
// dekning – og «Lagre» trenger aldri å vente på nettet.
//
// Rekkefølgen for ett minne: hver bildeutgave lastes opp (og hukes av, så en avbrutt
// sending fortsetter der den slapp), deretter selve minnet. Alt er trygt å gjenta:
// ID-ene er laget i nettleseren, og tjeneren tar imot samme PUT flere ganger. Minnet
// sendes som «nytt» (createOnly): kom et tidligere forsøk fram, og noen har endret eller
// slettet minnet siden, blir det stående slik de gjorde det.
//
// Tjeneren rydder bort bilder som aldri ble brukt i et minne etter en stund. Har
// telefonen ventet lenger enn det, svarer tjeneren «media_missing» med hvilke bilder det
// gjelder, og de lastes opp på nytt herfra – bildene ligger fortsatt på enheten.
//
// Denne fila er ren logikk. Lager, API, klokke og låser kommer utenfra, så køen kan
// testes i Node uten nettleser. Koblingen til appen står i pending.js.

export const VARIANTS = ['thumb', 'medium', 'full'];

const LOCK_NAME = 'minnebok-outbox';
const FIRST_RETRY_MS = 2000;
const MAX_RETRY_MS = 5 * 60 * 1000;
// Blob-adressen til et sendt bilde får leve litt, så kortet rekker å bytte til tjenerens bilde.
const PREVIEW_LINGER_MS = 10_000;

const LOST_IMAGE = 'Bildet ble borte fra enheten før det ble sendt. Forkast minnet og legg det inn på nytt.';
const FALLBACK_ERROR = 'Minnet ble ikke lagret.';

/**
 * Ventetid før neste forsøk: 2 s, 4 s, 8 s … opp til fem minutter, med litt slingring
 * så ikke alle enhetene i familien banker på i samme sekund når tjeneren er tilbake.
 */
export function retryDelay(attempts, random = Math.random) {
  const base = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, attempts - 1));
  return Math.round(base * (0.8 + 0.4 * random()));
}

/**
 * Hva betyr en feil fra API-et for køen?
 *   'auth'  – innloggingen er borte: vent til brukeren er inne igjen
 *   'retry' – nett eller tjener svikter akkurat nå: prøv igjen senere
 *   'fatal' – tjeneren sier nei til innholdet (4xx): det hjelper ikke å gjenta
 */
export function classifyError(error) {
  const status = Number(error?.status) || 0;
  if (error?.code === 'unauthorized' || status === 401) return 'auth';
  if (error?.code === 'lost_image') return 'fatal';
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return 'fatal';
  return 'retry';
}

/** Lager i minnet: reserve når IndexedDB ikke finnes (privat modus), og i testene. */
export function createMemoryStorage() {
  const items = new Map();
  const blobs = new Map();
  return {
    items,
    blobs,
    async all() {
      return [...items.values()].map((item) => structuredClone(item));
    },
    async put(item) {
      items.set(item.id, structuredClone(item));
    },
    async remove(id) {
      items.delete(id);
    },
    async putBlob(key, buffer) {
      blobs.set(key, buffer);
    },
    async getBlob(key) {
      return blobs.get(key) ?? null;
    },
    async removeBlobs(keys) {
      for (const key of keys) blobs.delete(key);
    },
  };
}

/**
 * Pakker inn det egentlige lageret: svikter det (ingen IndexedDB, full disk), havner
 * det nye i minnet i stedet. Minnet overlever ikke en omlasting, men det er bedre enn
 * å nekte brukeren å lagre.
 *
 * En feil gjør ikke lageret «ødelagt» for alltid: neste skriving prøver det egentlige
 * lageret igjen. IndexedDB svikter ofte bare et øyeblikk (en forbindelse nettleseren
 * stengte mens appen lå i bakgrunnen), og da skal nye minner tåle en omlasting igjen.
 */
function resilient(primary) {
  const memory = createMemoryStorage();
  // Lesing prøver alltid det egentlige lageret: det som ble lagret før det sviktet
  // (full disk) ligger der fortsatt og skal ikke bli borte.
  const fromPrimary = async (name, args, fallback) => {
    if (!primary) return fallback;
    try {
      return await primary[name](...args);
    } catch {
      return fallback;
    }
  };
  const write = async (name, args) => {
    if (primary) {
      try {
        return await primary[name](...args);
      } catch {
        // Faller gjennom til minnet – for denne skrivingen.
      }
    }
    return memory[name](...args);
  };
  return {
    /**
     * Sant når noe ligger bare i minnet og vil forsvinne om siden lastes på nytt: selve
     * minnet, eller en av bildestørrelsene (`keys`). Hver skriving prøver det egentlige
     * lageret for seg, så et fullt lager kan ta imot den lille posten om minnet, men ikke
     * det største bildet. Da ville minnet stått der etter en omlasting – uten bildet.
     */
    isVolatile: (id, keys = []) => memory.items.has(id) || keys.some((key) => memory.blobs.has(key)),
    /**
     * Alt som ligger lagret. `complete` er false når det egentlige lageret ikke kunne
     * leses: da vet vi ikke hva som mangler der, bare hva som finnes i minnet.
     */
    async all() {
      const kept = await fromPrimary('all', [], null);
      const volatile = await memory.all();
      const seen = new Set(volatile.map((item) => item.id));
      return {
        items: [...(kept ?? []).filter((item) => !seen.has(item.id)), ...volatile],
        complete: kept !== null || !primary,
      };
    },
    put: (item) => (memory.items.has(item.id) ? memory.put(item) : write('put', [item])),
    putBlob: (key, buffer) => write('putBlob', [key, buffer]),
    async getBlob(key) {
      return (await memory.getBlob(key)) ?? (await fromPrimary('getBlob', [key], null));
    },
    async remove(id) {
      await memory.remove(id);
      await fromPrimary('remove', [id]);
    },
    async removeBlobs(keys) {
      await memory.removeBlobs(keys);
      await fromPrimary('removeBlobs', [keys]);
    },
  };
}

const blobKey = (mediaId, variant) => `${mediaId}/${variant}`;

async function toBuffer(value) {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  // Blob (fra prepareImage). Lagres som rå bytes: Blob i IndexedDB har vært upålitelig i Safari.
  return value.arrayBuffer();
}

/**
 * @typedef {object} OutboxItem
 * @property {string} id samme som minnets ID
 * @property {string} familyId
 * @property {string|null} userId hvem som skrev det – sendes bare når den brukeren er logget inn
 * @property {'pending'|'sending'|'failed'} status
 * @property {string|null} error tjenerens forklaring når status er «failed»
 * @property {number} attempts antall mislykkede forsøk
 * @property {number} createdAt
 * @property {object} entry minnet slik kortet vil ha det: { id, type, date, text, note, childIds, favorite, media: [{ id, width, height, takenAt, previewUrl }] }
 */

/**
 * @param {object} deps
 * @param {object|null} deps.storage { all, put, remove, putBlob, getBlob, removeBlobs } – alle asynkrone. null: bare minnet.
 * @param {{ uploadMedia: Function, putEntry: Function }} deps.api
 * @param {() => number} [deps.now]
 * @param {{ set: Function, clear: Function }} [deps.timers]
 * @param {{ request: Function }|null} [deps.locks] navigator.locks: én avsender om gangen, også på tvers av faner
 * @param {() => string|null} [deps.getUserId] hvem som er logget inn nå (null: ingen)
 * @param {{ create: (buffer: ArrayBuffer) => string, revoke: (url: string) => void }|null} [deps.previews] lager blob:-adresser til kortene
 * @param {() => number} [deps.random]
 */
export function createOutbox({
  storage = null,
  api,
  now = Date.now,
  timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) },
  locks = null,
  getUserId = null,
  previews = null,
  random = Math.random,
}) {
  const store = resilient(storage);
  /** @type {Map<string, object>} i den rekkefølgen de ble skrevet */
  const items = new Map();
  /** Minner som er vist, men ikke ferdig skrevet til lageret ennå. */
  const saving = new Set();
  const previewUrls = new Map();
  const listeners = new Set();
  const sentListeners = new Set();
  /** ID-er vi selv har fjernet. En treg lesing av lageret skal ikke få dem til å gjenoppstå. */
  const gone = new Set();
  let paused = false;
  let eager = false;
  let running = null;
  let rerun = false;
  let timer = null;
  let snapshot = null;

  function emit() {
    snapshot = null;
    for (const listener of [...listeners]) listener();
  }

  function view(item) {
    return {
      id: item.id,
      familyId: item.familyId,
      userId: item.userId ?? null,
      status: item.status,
      error: item.error ?? null,
      attempts: item.attempts,
      createdAt: item.createdAt,
      entry: {
        ...item.entry,
        media: item.media.map((media) => ({
          id: media.id,
          width: media.width,
          height: media.height,
          takenAt: media.takenAt ?? null,
          previewUrl: previewUrls.get(media.id),
        })),
      },
    };
  }

  /** Alt som venter, nyeste først. Samme liste til noe endrer seg (trygt å sammenligne med ===). */
  function list() {
    snapshot ??= [...items.values()].map(view).reverse();
    return snapshot;
  }

  async function persist(item) {
    if (!items.has(item.id)) return;
    await store.put(item);
  }

  async function makePreviews(item) {
    if (!previews) return;
    for (let index = 0; index < item.media.length; index += 1) {
      const media = item.media[index];
      if (previewUrls.has(media.id)) continue;
      // Samme valg som kortet gjør: det første bildet vises stort, resten smått.
      const buffer = await store.getBlob(blobKey(media.id, index === 0 ? 'medium' : 'thumb'));
      if (buffer && !previewUrls.has(media.id) && items.has(item.id)) previewUrls.set(media.id, previews.create(buffer));
    }
  }

  function dropPreviews(item) {
    if (!previews) return;
    for (const media of item.media) {
      const url = previewUrls.get(media.id);
      if (!url) continue;
      previewUrls.delete(media.id);
      timers.set(() => previews.revoke(url), PREVIEW_LINGER_MS);
    }
  }

  async function removeItem(item) {
    items.delete(item.id);
    gone.add(item.id);
    dropPreviews(item);
    await store.remove(item.id);
    await store.removeBlobs(item.media.flatMap((media) => VARIANTS.map((variant) => blobKey(media.id, variant))));
  }

  /**
   * Leser lageret og retter opp det vi har i minnet. Kjøres ved oppstart og før hver
   * sending: en annen fane kan ha lagt til eller sendt minner i mellomtiden.
   */
  async function sync() {
    // Bare det som var trygt lagret FØR vi leste kan sies å mangle etterpå. Det som
    // legges til mens lesingen pågår, står ikke i svaret – og er likevel ikke borte.
    const settled = new Set([...items.keys()].filter((id) => !saving.has(id)));
    const read = await store.all();
    const stored = read.items.filter((item) => !gone.has(item.id));
    const known = new Set(stored.map((item) => item.id));
    let changed = false;
    for (const item of [...items.values()]) {
      // Bare en lesing som lyktes, kan si at noe mangler. En lesefeil betyr «vet ikke»,
      // ikke «sendt fra en annen fane» – ellers forsvant hele køen ved ett hikk.
      if (!read.complete || known.has(item.id) || !settled.has(item.id)) continue;
      // Borte fra lageret: sendt eller forkastet i en annen fane.
      items.delete(item.id);
      gone.add(item.id);
      dropPreviews(item);
      changed = true;
      for (const listener of [...sentListeners]) listener(null, view(item));
    }
    const added = stored.filter((item) => !items.has(item.id)).sort((a, b) => a.createdAt - b.createdAt);
    for (const item of added) {
      // «sending» fra en økt som ble avbrutt (fanen lukket midt i): ta det opp igjen.
      if (item.status === 'sending') item.status = 'pending';
      items.set(item.id, item);
      changed = true;
    }
    if (changed) emit();
    for (const item of added) {
      await makePreviews(item);
    }
    if (added.some((item) => item.media.length > 0)) emit();
  }

  const ready = sync().catch(() => {});

  /**
   * Legger et minne i køen. Vises for lytterne med en gang; løftet er oppfylt når
   * minnet er trygt lagret på enheten (ikke når det er sendt).
   * @param {{ familyId: string, userId?: string|null, entry: object, media?: Array<{ id: string, width: number, height: number, takenAt?: string|null, variants: Record<string, Blob|ArrayBuffer>, previewUrl?: string }> }} input
   *   `previewUrl` (blob:) overtas av køen, som frigjør den når minnet er sendt eller forkastet.
   * @returns {Promise<OutboxItem>}
   */
  async function add({ familyId, userId = null, entry, media = [] }) {
    const item = {
      id: entry.id,
      familyId,
      userId,
      entry: {
        id: entry.id,
        type: entry.type,
        date: entry.date,
        text: entry.text ?? '',
        note: entry.note ?? '',
        childIds: [...(entry.childIds ?? [])],
        favorite: Boolean(entry.favorite),
      },
      media: media.map((one) => ({
        id: one.id,
        width: one.width,
        height: one.height,
        takenAt: one.takenAt ?? null,
        done: {},
      })),
      status: 'pending',
      error: null,
      attempts: 0,
      nextAttemptAt: 0,
      createdAt: now(),
    };
    // Forhåndsvisningen skjemaet allerede har laget, tas over med en gang (og ryddes av
    // oss): kortet skal ha bildet sitt fra første tegning, og ikke spørre tjeneren etter
    // et bilde som ikke er lastet opp ennå.
    if (previews) {
      for (const one of media) {
        if (one.previewUrl && !previewUrls.has(one.id)) previewUrls.set(one.id, one.previewUrl);
      }
    }
    items.set(item.id, item);
    saving.add(item.id);
    emit();
    try {
      for (const one of media) {
        for (const variant of VARIANTS) {
          await store.putBlob(blobKey(one.id, variant), await toBuffer(one.variants[variant]));
        }
      }
      await store.put(item);
      await makePreviews(item);
    } finally {
      saving.delete(item.id);
    }
    emit();
    flush();
    return view(item);
  }

  /** Laster opp det som mangler av bildene. false: minnet ble forkastet underveis. */
  async function upload(item) {
    for (const media of item.media) {
      for (const variant of VARIANTS) {
        if (media.done[variant]) continue;
        const buffer = await store.getBlob(blobKey(media.id, variant));
        if (!buffer) throw Object.assign(new Error(LOST_IMAGE), { code: 'lost_image' });
        await api.uploadMedia(item.familyId, media.id, variant, new Blob([buffer], { type: 'image/jpeg' }), {
          takenAt: media.takenAt ?? undefined,
        });
        // Forkastet mens bildet var underveis: ikke gjør mer.
        if (!items.has(item.id)) return false;
        media.done[variant] = true;
        await persist(item);
      }
    }
    return true;
  }

  /** Bildene tjeneren sier mangler (eller alle), skal lastes opp på nytt. */
  function forgetUploads(item, ids) {
    const missing = Array.isArray(ids) && ids.length > 0 ? new Set(ids) : null;
    for (const media of item.media) {
      if (!missing || missing.has(media.id)) media.done = {};
    }
  }

  async function putEntry(item) {
    const { id: _id, ...body } = item.entry;
    return api.putEntry(item.familyId, item.id, { ...body, mediaIds: item.media.map((media) => media.id), createOnly: true });
  }

  async function send(item) {
    item.status = 'sending';
    item.error = null;
    emit();
    try {
      if (!(await upload(item))) return 'gone';
      let result;
      try {
        result = await putEntry(item);
      } catch (error) {
        // Bildene er ryddet bort hos tjeneren fordi minnet ventet for lenge. De ligger her
        // ennå: last dem opp på nytt og prøv én gang til med en gang.
        if (error?.code !== 'media_missing' || !items.has(item.id)) throw error;
        forgetUploads(item, error.extra?.missing);
        await persist(item);
        if (!(await upload(item))) return 'gone';
        result = await putEntry(item);
      }
      if (!items.has(item.id)) return 'gone';
      const sent = view(item);
      await removeItem(item);
      emit();
      for (const listener of [...sentListeners]) listener(result?.entry ?? null, sent);
      return 'sent';
    } catch (error) {
      if (!items.has(item.id)) return 'gone';
      const kind = classifyError(error);
      if (kind === 'auth') {
        // Ikke minnets feil: det skal ikke telle som et mislykket forsøk.
        paused = true;
        item.status = 'pending';
      } else if (kind === 'fatal') {
        item.status = 'failed';
        item.error = error?.message || FALLBACK_ERROR;
      } else {
        item.status = 'pending';
        item.attempts += 1;
        item.nextAttemptAt = now() + retryDelay(item.attempts, random);
      }
      await persist(item).catch(() => {});
      emit();
      if (kind === 'auth') return 'auth';
      if (kind === 'fatal') return 'failed';
      return error?.code === 'network' ? 'offline' : 'retry';
    }
  }

  function due(item) {
    if (item.status === 'failed' || saving.has(item.id)) return false;
    // Skrevet av en annen bruker på samme enhet: det får vente til vedkommende logger inn.
    if (getUserId && item.userId && getUserId() !== item.userId) return false;
    return true;
  }

  async function drain() {
    await ready;
    await sync();
    if (paused) return;
    if (eager) {
      eager = false;
      for (const item of items.values()) {
        if (item.status === 'pending') item.nextAttemptAt = 0;
      }
    }
    for (const item of [...items.values()]) {
      if (!items.has(item.id) || !due(item) || item.nextAttemptAt > now()) continue;
      const outcome = await send(item);
      // Uten nett eller innlogging er det ingen vits i å prøve de neste nå.
      if (outcome === 'auth' || outcome === 'offline') break;
    }
  }

  async function exclusive(task) {
    if (locks?.request) {
      let started = false;
      try {
        return await locks.request(LOCK_NAME, () => {
          started = true;
          return task();
        });
      } catch (error) {
        // Låsen selv sviktet (sperret av nettleseren): send uten. Feil fra sendingen går videre.
        if (started) throw error;
      }
    }
    return task();
  }

  function schedule() {
    if (timer !== null) timers.clear(timer);
    timer = null;
    if (paused) return;
    let next = Infinity;
    for (const item of items.values()) {
      if (due(item) && item.nextAttemptAt > now()) next = Math.min(next, item.nextAttemptAt);
    }
    if (next === Infinity) return;
    timer = timers.set(() => {
      timer = null;
      flush();
    }, Math.max(0, next - now()));
  }

  /**
   * Sender det som står for tur. Trygt å kalle når som helst og så ofte man vil: bare
   * én sending går om gangen, og et kall underveis gir en ny runde etterpå.
   * @returns {Promise<void>} ferdig når køen er gått gjennom
   */
  function flush() {
    if (running) {
      rerun = true;
      return running;
    }
    running = (async () => {
      do {
        rerun = false;
        await exclusive(drain).catch(() => {});
      } while (rerun);
    })().finally(() => {
      running = null;
      schedule();
    });
    return running;
  }

  /** Nettet er tilbake, eller appen ble hentet fram: prøv alt som venter nå, uten å vente ut pausene. */
  function kick() {
    // Nullstilles i selve runden, etter at lageret er lest: da gjelder det også minner
    // en annen fane la i køen.
    eager = true;
    return flush();
  }

  /** Brukeren er logget inn igjen. */
  function resume() {
    paused = false;
    return kick();
  }

  /** «Prøv igjen» på et minne tjeneren sa nei til (eller som venter). */
  async function retry(id) {
    const item = items.get(id);
    if (!item || item.status === 'sending') return;
    item.status = 'pending';
    item.error = null;
    item.attempts = 0;
    item.nextAttemptAt = 0;
    // Alt sendes på nytt, også bilder som var lastet opp: tjeneren kan ha ryddet dem bort
    // i mellomtiden, og da ville samme svar komme tilbake hver gang.
    forgetUploads(item, null);
    emit();
    await persist(item).catch(() => {});
    await flush();
  }

  /** «Forkast»: minnet og bildene slettes fra enheten uten å bli sendt. */
  async function discard(id) {
    const item = items.get(id);
    if (!item) return;
    await removeItem(item);
    emit();
  }

  /**
   * Det som venter for en bruker (og det uten eier), etter en fersk lesing av lageret:
   * en annen fane kan ha lagt til noe.
   */
  async function pendingFor(userId) {
    await ready;
    await sync().catch(() => {});
    return list().filter((item) => !item.userId || item.userId === userId);
  }

  /**
   * Utlogging: alt brukeren har i køen (tekst og bilder) slettes fra enheten. Det som
   * tilhører andre som har vært logget inn her, blir liggende og venter på dem.
   * @returns {Promise<number>} hvor mange minner som ble slettet
   */
  async function discardFor(userId) {
    const doomed = await pendingFor(userId);
    for (const { id } of doomed) {
      const item = items.get(id);
      if (item) await removeItem(item).catch(() => {});
    }
    if (doomed.length > 0) emit();
    return doomed.length;
  }

  return {
    ready,
    add,
    list,
    flush,
    kick,
    resume,
    retry,
    discard,
    pendingFor,
    discardFor,
    /** Venter køen på at brukeren logger inn? */
    isPaused: () => paused,
    /** Ligger minnet bare i minnet (IndexedDB sviktet)? Da tåler det ikke at siden lastes på nytt. */
    isVolatile: (id) => {
      const item = items.get(id);
      const keys = item ? item.media.flatMap((media) => VARIANTS.map((variant) => blobKey(media.id, variant))) : [];
      return store.isVolatile(id, keys);
    },
    /** @returns {() => void} meld av */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /**
     * Kalles når et minne er trygt hos tjeneren: (entry, item). `entry` er null når en
     * annen fane sendte (eller forkastet) det – da bør lista hentes på nytt.
     * @returns {() => void} meld av
     */
    onSent(listener) {
      sentListeners.add(listener);
      return () => sentListeners.delete(listener);
    },
  };
}
