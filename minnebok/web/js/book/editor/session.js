// Én redigeringsøkt for én bok: angrehistorikken, lagringen og det som skjer når noen
// andre har lagret i mellomtiden.
//
// Lagringen er stille og automatisk: 1,5 sekund etter siste endring, og med en gang når
// appen legges bort (bytter fane, låser telefonen). Brukeren skal aldri måtte tenke på
// «lagre» – bare kunne se at det skjer.
//
// To i familien kan redigere samtidig. Tjeneren tar bare imot en lagring som bygger på
// siste versjon (baseVersion); ellers svarer den 409. Da hentes deres versjon, og mine
// endringer siden sist lagring flettes inn i den (merge.js) – ingen overskriver noen
// andres arbeid i det stille. Har jeg laget et nytt forslag for hele boka, spørres jeg
// først, for da finnes det ingen fornuftig fletting.
//
// Det som ikke er lagret ennå, speiles i localStorage. Krasjer nettleseren eller forsvinner
// nettet før lagringen, hentes endringene fram igjen neste gang boka åpnes. Har andre
// lagret boka siden, og kopien ikke lar seg flette uten at noe går tapt (eller den er
// gammel), spørres brukeren først – en glemt kopi skal aldri overskrive andres arbeid.
// Kopien blir liggende til brukeren har svart: går brukeren fra spørsmålet (tilbake,
// Escape, bytter app), kommer det igjen neste gang boka åpnes.

import { validateDoc } from '../../../../shared/book/model.js';
import { applyAll } from '../../../../shared/book/ops.js';
import { getPref, setPref } from '../../lib/prefs.js';
import { canRedo, canUndo, commit, createHistory, redo, undo } from './history.js';
import { merge3 } from './merge.js';

/** Ventetid etter siste endring før boka lagres. */
export const SAVE_DELAY = 1500;
/** Nye forsøk når nettet svikter: 2, 5, 15 og deretter hvert 30. sekund. */
const RETRY_STEPS = [2000, 5000, 15000, 30000];
/** Så mange konflikter på rad flettes og sendes med en gang; deretter venter vi litt mellom hvert forsøk. */
const MAX_CONFLICTS = 3;
/** Pausene etter MAX_CONFLICTS: 5, 15 og deretter hvert 30. sekund. */
const CONFLICT_STEPS = [5000, 15000, 30000];
/** Ventetid før det som ikke er lagret, skrives til localStorage. */
const MIRROR_DELAY = 400;
/** Eldre enn dette, og boka er lagret av andre siden: spør før kopien hentes fram. */
const ASK_AFTER_MS = 24 * 60 * 60 * 1000;

// Kopien hører til den som skrev den. Logger en annen inn på samme enhet (etter at den
// første ble logget ut av tjeneren), skal de verken få den flettet inn eller lagret i sitt navn.
const pendingKey = (bookId, userId) => `book:${bookId}:pending:${userId ?? 'ukjent'}`;
// Kopier brukeren er spurt om, men ikke har svart på (en liste, nyeste først). De ligger for
// seg selv, så økta – som speiler sitt eget ulagrede arbeid til pendingKey og rydder når alt
// er lagret – aldri kan slette dem. Bare et svar gjør det, én kopi om gangen (se resolveOffer).
const offerKey = (bookId, userId) => `book:${bookId}:offer:${userId ?? 'ukjent'}`;
// Utgaven før kopien fikk eier. Den kan ikke knyttes til noen, så den ryddes bort.
const legacyKey = (bookId) => `book:${bookId}:pending`;

const sameDoc = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Er boka på tjeneren den samme som `sent`? Begge normaliseres likt, så nøkkelrekkefølgen ikke spiller inn. */
function sameSaved(sent, onServer) {
  try {
    return sameDoc(validateDoc(sent), validateDoc(onServer));
  } catch {
    return false;
  }
}

/**
 * En lagret kopi som et dokument basert på serverens versjon – eller null når det ikke er
 * noe å hente fram (lagringen kom fram likevel, eller kopien lar seg ikke lese).
 * `asked`: brukeren er spurt om den før, og skal spørres igjen.
 */
function readStored(stored, book, now, asked = false) {
  if (!stored || typeof stored !== 'object' || !stored.mine || !stored.base) return null;
  try {
    const mine = validateDoc(stored.mine);
    const same = stored.baseVersion === book.version;
    // Det som ble sendt uten svar (se EditorSession.unconfirmed): kom det fram, er sidene
    // det la til, mine – og bare det som fortsatt står slik jeg sendte det, kan overskrives.
    const sent = Array.isArray(stored.sent) ? stored.sent.map((doc) => validateDoc(doc)) : [];
    const result = same ? { doc: mine, lost: 0, replaced: false } : merge3(validateDoc(stored.base), mine, book.doc, sent);
    // Kom lagringen fram likevel (siden ble lukket mens svaret var på vei), er det ingenting å hente.
    if (sameDoc(result.doc, book.doc)) return null;
    const at = Number(stored.at) || 0;
    // Samme versjon: kopien er bare mitt eget arbeid oppå det som er lagret, og trygg å
    // hente fram. Ellers har andre lagret siden – da spør vi når flettingen ville tatt
    // bort noe (et nytt forslag erstatter alle sidene) eller kopien er gammel og glemt.
    // En kopi brukeren alt er spurt om, hentes aldri fram uten å spørre igjen.
    const ask = asked || (!same && (result.replaced || result.lost > 0 || now - at > ASK_AFTER_MS));
    // To kopier slått sammen (se combineCopies) kan alt ha mistet noe på veien.
    const lost = result.lost + (Number(stored.lost) || 0);
    const replaced = Boolean(result.replaced) || stored.replaced === true;
    return { doc: result.doc, lost, replaced, at, ask };
  } catch {
    return null;
  }
}

/** Kopien økta speiler sitt ulagrede arbeid til (pendingKey) – eller null. Det som ikke er noe å hente fram, ryddes bort. */
function readCopy(key, book, now) {
  const stored = getPref(key);
  const copy = readStored(stored, book, now);
  if (!copy && stored !== null) setPref(key, null);
  return copy;
}

/**
 * Kopiene brukeren er spurt om, men ikke har svart på (offerKey), nyeste først. Hver har med
 * seg det som ligger lagret (`stored`), så den kan tas bort alene når den er besvart.
 */
function readOffers(bookId, userId, book, now) {
  const key = offerKey(bookId, userId);
  const stored = getPref(key);
  const list = Array.isArray(stored) ? stored : stored ? [stored] : [];
  const offers = [];
  for (const value of list) {
    const copy = readStored(value, book, now, true);
    if (copy) offers.push({ ...copy, stored: value });
  }
  if (offers.length < list.length) setPref(key, offers.length > 0 ? offers.map((copy) => copy.stored) : null);
  return offers;
}

/**
 * Den nye kopien flettet oppå en som alt venter på svar, som én – eller null når det ikke
 * går uten tap. Begge er alt flettet inn i boka slik den er nå (`doc`), og det nyeste gjelder
 * der begge har endret det samme. Men har den eldste slettet en side den nye har endret, eller
 * laget et nytt forslag (nye sider), ville det brukeren gjorde sist, falt bort. Og er den nye
 * et nytt forslag, ville den eldstes sider forsvunnet uten å bli telt. Da spørres det om hver
 * for seg (se resolveOffer).
 */
function combineCopies(older, newer, doc) {
  const both = merge3(doc, newer.doc, older.doc);
  if (both.lost > 0 || both.replaced) return null;
  return {
    doc: both.doc,
    lost: older.lost + newer.lost,
    replaced: older.replaced || newer.replaced,
    at: Math.min(older.at, newer.at),
    ask: true,
  };
}

/**
 * Legger `value` der kopier som venter på svar, ligger (offerKey), og tar kopien bort fra
 * økta sin plass (pendingKey) – den er med i `value`. Ingenting slettes før `value` faktisk
 * er skrevet: er lageret fullt, gjøres det plass ved å ta bort kopien i økta sin plass
 * først, og går det likevel ikke, legges den tilbake.
 */
function storeOffer(bookId, userId, value) {
  const from = pendingKey(bookId, userId);
  const to = offerKey(bookId, userId);
  const written = () => sameDoc(getPref(to), value);
  setPref(to, value);
  if (!written()) {
    const copy = getPref(from);
    setPref(from, null);
    setPref(to, value);
    if (!written()) {
      setPref(from, copy);
      return;
    }
  }
  setPref(from, null);
}

/**
 * Det som lå ulagret fra sist, som et dokument basert på serverens versjon – eller null.
 * `ask`: kopien skal ikke tas i bruk uten at brukeren sier ja (se over). En kopi som
 * venter på svar, går foran (den nyeste, når det er flere).
 * @returns {{ doc: object, lost: number, replaced: boolean, at: number, ask: boolean } | null}
 */
export function readPending(bookId, book, userId, now = Date.now()) {
  setPref(legacyKey(bookId), null);
  return readOffers(bookId, userId, book, now)[0] ?? readCopy(pendingKey(bookId, userId), book, now);
}

/**
 * @typedef {{ doc: object, history: object, version: number, canUndo: boolean, canRedo: boolean,
 *   save: 'saved'|'pending'|'saving'|'retry'|'error', error: string|null,
 *   notice: { name: string, self: boolean, lost: number, dropped?: boolean }|null, restored: boolean }} SessionState
 */

export class EditorSession {
  /**
   * @param {object} options
   * @param {object} options.api api.js (putBook, book)
   * @param {string} options.familyId
   * @param {object} options.book boka slik tjeneren ga den ({ id, version, doc })
   * @param {string} [options.userId] den innloggede, for å kjenne igjen egne lagringer fra et annet vindu
   * @param {(info: { name: string, self: boolean }) => Promise<'mine'|'theirs'>} [options.askReplace]
   * @param {(info: { name: string, self: boolean, at: number, replaced: boolean, lost: number }) => Promise<'mine'|'theirs'|'later'>} [options.askRestore]
   *   en ulagret kopi fra sist kan ikke hentes fram uten å ta bort noe av det andre har lagret
   *   siden: hent den fram ('mine'), behold den lagrede boka og glem kopien ('theirs'), eller
   *   ikke svar nå ('later': kopien blir liggende, og spørsmålet kommer igjen). Uten: 'later'.
   */
  constructor({ api, familyId, book, userId = null, askReplace = null, askRestore = null }) {
    this.api = api;
    this.familyId = familyId;
    this.bookId = book.id;
    this.userId = userId;
    this.askReplace = askReplace;
    this.askRestore = askRestore;
    this.saved = book.doc;
    this.version = book.version;
    this.updatedBy = book.updatedBy ?? null;
    this.listeners = new Set();
    this.timer = null;
    this.mirrorTimer = null;
    this.running = null;
    this.again = false;
    this.retries = 0;
    this.conflicts = 0;
    this.disposed = false;
    /**
     * Dokumenter som ble sendt uten at vi fikk svar (nettet brøt). En slik lagring kan ha
     * kommet fram likevel – da skal den kjennes igjen, ikke behandles som noen andres.
     */
    this.unconfirmed = [];
    /** Dokumentet som er på vei til tjeneren nå (se send). */
    this.sending = null;

    setPref(legacyKey(this.bookId), null);
    const now = Date.now();
    const offers = readOffers(this.bookId, userId, book, now);
    const restored = readCopy(pendingKey(this.bookId, userId), book, now);
    // Kopien hentes fram som et vanlig angresteg oppå den lagrede boka: «Angre» tar den bort igjen.
    const quiet = restored && !restored.ask ? restored : null;
    // En kopi det må spørres om, flyttes ut av økta sin egen plass før økta begynner å
    // speile – ellers ville den blitt slettet idet økta rydder etter seg (alt er jo lagret).
    // Venter det alt en kopi på svar (brukeren gikk fra spørsmålet sist og redigerte videre
    // uten at det ble lagret), har den nye ikke endringene i den i seg – og ingen av dem skal
    // forsvinne uten at brukeren er spurt. Lar de seg slå sammen uten tap, spørres det én gang;
    // ellers legges den nye først, og det spørres om hver for seg.
    if (restored?.ask) {
      const joined = offers.length > 0 ? combineCopies(offers[0], restored, book.doc) : null;
      if (joined) {
        // Den sammenslåtte bygger på boka slik den er nå.
        const stored = { baseVersion: book.version, base: book.doc, mine: joined.doc, at: joined.at, userId, lost: joined.lost, replaced: joined.replaced };
        offers[0] = { ...joined, stored };
      } else {
        offers.unshift({ ...restored, stored: getPref(pendingKey(this.bookId, userId)) });
      }
      storeOffer(this.bookId, userId, offers.map((copy) => copy.stored));
    }
    const history = createHistory(book.doc);
    this.state = {
      doc: book.doc,
      history: quiet ? commit(history, quiet.doc) : history,
      version: this.version,
      canUndo: false,
      canRedo: false,
      save: quiet ? 'pending' : 'saved',
      error: null,
      notice: null,
      restored: Boolean(quiet),
    };
    this.set({});
    if (quiet) this.schedule(300);
    /** Kopier brukeren må svare på før de tas i bruk, nyeste først. */
    this.offers = offers.map((copy) => ({ ...copy, base: book.doc }));
    if (this.offers.length > 0) setTimeout(() => this.resolveOffer(), 0);

    this.onHidden = () => {
      if (document.visibilityState === 'hidden') {
        this.mirror();
        this.flush();
      }
    };
    this.onPageHide = () => this.mirror();
    this.onOnline = () => {
      if (this.state.save === 'retry') this.flush();
    };
    document.addEventListener('visibilitychange', this.onHidden);
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('online', this.onOnline);
  }

  // ---------- Tilstand ----------

  getState() {
    return this.state;
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  set(patch) {
    if (this.disposed) return;
    const history = patch.history ?? this.state.history;
    this.state = {
      ...this.state,
      ...patch,
      doc: history.present,
      history,
      version: this.version,
      canUndo: canUndo(history),
      canRedo: canRedo(history),
    };
    for (const listener of [...this.listeners]) listener(this.state);
  }

  // ---------- Endringer ----------

  /**
   * Et nytt dokument fra editoren (alltid laget med ops.js, så det er gyldig).
   * @param {{ key?: string|null }} [options] key: se coalesceKey() – like endringer på rad blir ett angresteg
   * @returns {boolean} om noe ble endret
   */
  edit(doc, { key = null } = {}) {
    if (this.disposed || doc === this.state.doc) return false;
    this.set({ history: commit(this.state.history, doc, { key }), notice: null, restored: false });
    this.changed();
    return true;
  }

  /** Operasjoner fra ops.js som ett angresteg. @returns {boolean} om noe ble endret */
  apply(ops, options) {
    return this.edit(applyAll(this.state.doc, ops), options);
  }

  undo() {
    if (!this.state.canUndo) return false;
    this.set({ history: undo(this.state.history), notice: null });
    this.changed();
    return true;
  }

  redo() {
    if (!this.state.canRedo) return false;
    this.set({ history: redo(this.state.history), notice: null });
    this.changed();
    return true;
  }

  dismissNotice() {
    this.set({ notice: null, restored: false });
  }

  /**
   * Spør om de ulagrede kopiene fra sist skal hentes fram (se readPending) – én om gangen,
   * nyeste først. Hver som hentes fram, blir sitt eget angresteg.
   */
  async resolveOffer() {
    const offers = this.offers;
    this.offers = [];
    const key = offerKey(this.bookId, this.userId);
    for (const [i, offer] of offers.entries()) {
      if (this.disposed) return;
      const who = this.updatedBy;
      const info = {
        name: who?.name || 'Noen andre',
        self: Boolean(who && this.userId && who.id === this.userId),
        at: offer.at,
        replaced: offer.replaced,
        lost: offer.lost,
      };
      const choice = this.askRestore ? await this.askRestore(info) : 'later';
      // Editoren ble lukket mens spørsmålet sto åpent: kopiene ligger der neste gang.
      if (this.disposed) return;
      // Ikke svart (Escape, tilbake, trykk utenfor): spørsmålet kommer igjen neste gang – for
      // denne og dem som står igjen.
      if (choice !== 'mine' && choice !== 'theirs') return;
      // Svaret gjelder bare denne kopien. De andre venter fortsatt på sitt.
      const rest = offers.slice(i + 1).map((copy) => copy.stored);
      if (choice === 'mine') {
        // Flettingen ble gjort mot boka slik den var da editoren åpnet. Har brukeren rukket å
        // endre noe (eller hentet fram en kopi til, eller noe er lagret) i mellomtiden, flettes
        // kopien inn i det som gjelder nå – og det som ikke kom med da, telles også.
        const merged = this.state.doc === offer.base ? { doc: offer.doc, lost: 0 } : merge3(offer.base, offer.doc, this.state.doc);
        this.edit(merged.doc);
        // Nå er kopien en del av økta, og speiles som annet ulagret arbeid til den er lagret.
        this.mirror();
        const lost = offer.lost + merged.lost;
        this.set({ restored: true, notice: lost > 0 ? { ...info, lost } : null });
      }
      // Besvart: kopien er nå en del av økta, eller brukeren valgte uttrykkelig den lagrede
      // boka («Behold boka slik den er»). Den skal ikke spørres om igjen.
      setPref(key, rest.length > 0 ? rest : null);
    }
  }

  changed() {
    if (this.state.save !== 'saving') this.set({ save: this.state.doc === this.saved ? 'saved' : 'pending', error: null });
    this.schedule(SAVE_DELAY);
    clearTimeout(this.mirrorTimer);
    this.mirrorTimer = setTimeout(() => this.mirror(), MIRROR_DELAY);
  }

  // ---------- Lagring ----------

  schedule(delay) {
    clearTimeout(this.timer);
    if (this.disposed) return;
    this.timer = setTimeout(() => this.save(), delay);
  }

  /** Lagre nå (f.eks. før editoren forlates). */
  flush() {
    clearTimeout(this.timer);
    return this.save();
  }

  /** «Prøv igjen» fra feilbeskjeden: begynn tellingen av forsøk og konflikter på nytt. */
  retry() {
    this.retries = 0;
    this.conflicts = 0;
    return this.flush();
  }

  /** Speiler det som ikke er lagret til localStorage – eller rydder når alt er lagret. */
  mirror() {
    clearTimeout(this.mirrorTimer);
    const doc = this.state.doc;
    if (doc === this.saved) {
      setPref(pendingKey(this.bookId, this.userId), null);
      return;
    }
    const copy = { baseVersion: this.version, base: this.saved, mine: doc, at: Date.now(), userId: this.userId };
    // Det som er sendt uten svar, kan ha kommet fram (se readCopy). Et nytt forsøk sender det
    // samme dokumentet igjen: hvert dokument tas med én gang.
    const sent = this.sending && !this.unconfirmed.includes(this.sending) ? [...this.unconfirmed, this.sending] : this.unconfirmed;
    if (sent.length > 0) copy.sent = sent;
    setPref(pendingKey(this.bookId, this.userId), copy);
  }

  async save() {
    clearTimeout(this.timer);
    if (this.disposed && this.state.doc === this.saved) return;
    if (this.running) {
      this.again = true;
      return this.running;
    }
    if (this.state.doc === this.saved) {
      this.set({ save: 'saved', error: null });
      this.mirror();
      return undefined;
    }
    this.running = this.send();
    try {
      await this.running;
    } finally {
      this.running = null;
    }
    if (this.disposed) return undefined;
    const dirty = this.state.doc !== this.saved;
    if (this.state.save === 'retry' || this.state.save === 'error') return undefined;
    this.mirror();
    if (dirty) {
      this.set({ save: 'pending' });
      this.schedule(this.again ? 0 : SAVE_DELAY);
    } else {
      this.set({ save: 'saved', error: null });
    }
    this.again = false;
    return undefined;
  }

  async send() {
    const sending = this.state.doc;
    this.set({ save: 'saving' });
    this.sending = sending;
    try {
      const { book } = await this.api.putBook(this.familyId, this.bookId, { doc: sending, baseVersion: this.version });
      // Dokumentet er gyldig fra før, så tjenerens normalisering endrer ingenting: vi
      // beholder vårt eget objekt, med de samme sidene, så ingenting tegnes på nytt.
      this.saved = sending;
      this.version = book.version;
      this.retries = 0;
      this.conflicts = 0;
      this.unconfirmed = [];
    } catch (error) {
      // Et klart nei (4xx) betyr at ingenting ble lagret. Ellers vet vi ikke.
      const status = Number(error?.status) || 0;
      // Et nytt forsøk med det samme dokumentet (uten nett) legger det ikke til én gang til.
      if (status < 400 || status >= 500) this.unconfirmed = [...this.unconfirmed.filter((doc) => doc !== sending).slice(-4), sending];
      // Ikke lenger på vei: kan den ha kommet fram, står den nå i unconfirmed (failed speiler).
      this.sending = null;
      await this.failed(error);
    } finally {
      this.sending = null;
    }
  }

  async failed(error) {
    if (error?.status === 409 && error.code === 'version_conflict') {
      await this.rebase(error.extra?.current ?? null);
      return;
    }
    if (error?.code === 'network' || error?.status === 0 || error?.status >= 500 || error?.status === 429) {
      const delay = RETRY_STEPS[Math.min(this.retries, RETRY_STEPS.length - 1)];
      this.retries += 1;
      this.set({ save: 'retry', error: null });
      this.mirror();
      clearTimeout(this.timer);
      if (!this.disposed) this.timer = setTimeout(() => this.save(), delay);
      return;
    }
    this.mirror();
    this.set({ save: 'error', error: error?.message || 'Fikk ikke lagret boka.' });
  }

  /** Noen har lagret i mellomtiden: hent deres versjon og flett mine endringer inn i den. */
  async rebase(current) {
    this.conflicts += 1;
    let fresh;
    try {
      fresh = (await this.api.book(this.familyId, this.bookId)).book;
    } catch (error) {
      await this.failed(error);
      return;
    }
    if (this.disposed) return;
    this.updatedBy = fresh.updatedBy ?? this.updatedBy;
    // Den «andre» lagringen var min egen: forrige forsøk kom fram, men svaret ble borte på
    // veien (vanlig for store bøker på mobilnett). Da er det ingenting å flette – bare
    // bygg videre på den, med angrehistorikken i behold.
    const sent = this.unconfirmed;
    const landed = sent.findLast((doc) => sameSaved(doc, fresh.doc));
    this.unconfirmed = [];
    if (landed) {
      this.saved = landed;
      this.version = fresh.version;
      this.conflicts = 0;
      this.again = true;
      this.set({});
      return;
    }
    const who = fresh.updatedBy ?? current?.updatedBy ?? null;
    const info = { name: who?.name || 'Noen andre', self: Boolean(who && this.userId && who.id === this.userId) };
    // Kom en av lagringene uten svar fram, og noen har endret boka etterpå, kjenner
    // flettingen igjen sidene den la til – uten å skrive over det andre har gjort med dem.
    let result = merge3(this.saved, this.state.doc, fresh.doc, sent);
    let dropped = null;
    if (result.replaced) {
      const choice = this.askReplace ? await this.askReplace(info) : 'mine';
      if (this.disposed) return;
      // Det kan ha kommet endringer mens spørsmålet sto åpent: flett på nytt fra det som gjelder nå.
      result = merge3(this.saved, this.state.doc, fresh.doc, sent);
      if (choice === 'theirs') {
        dropped = result.doc;
        result = { doc: fresh.doc, lost: 0 };
      }
    }
    this.saved = fresh.doc;
    this.version = fresh.version;
    // Angrestegene hører til en versjon som ikke finnes lenger: å angre ville tatt bort
    // det de andre har gjort. Unntaket er mitt nye forslag når deres versjon ble beholdt
    // (eller spørsmålet bare ble lukket): det ligger ett «Angre» unna, så det aldri er
    // borte for godt uten at brukeren vet det.
    const history = dropped ? commit(createHistory(dropped), result.doc) : createHistory(result.doc);
    const patch = { history, notice: { ...info, lost: result.lost, dropped: Boolean(dropped) } };
    if (this.conflicts <= MAX_CONFLICTS) {
      this.again = true;
      this.set(patch);
      return;
    }
    // Andre lagrer stadig rett før oss. I stedet for å gi opp (og bli stående med en
    // gammel versjon som aldri kan lagres), venter vi litt lenger for hver gang og prøver
    // igjen mot det som er ferskest.
    const delay = CONFLICT_STEPS[Math.min(this.conflicts - MAX_CONFLICTS - 1, CONFLICT_STEPS.length - 1)];
    this.set({ ...patch, save: 'retry', error: null });
    this.mirror();
    clearTimeout(this.timer);
    if (!this.disposed) this.timer = setTimeout(() => this.save(), delay);
  }

  /** Editoren lukkes: lagre det som venter, og slipp alle lyttere. */
  dispose() {
    this.mirror();
    const pending = this.state.doc !== this.saved;
    document.removeEventListener('visibilitychange', this.onHidden);
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener('online', this.onOnline);
    clearTimeout(this.mirrorTimer);
    this.listeners.clear();
    if (pending && this.state.save !== 'error') {
      this.save().finally(() => {
        this.disposed = true;
        this.mirror();
      });
    } else {
      this.disposed = true;
      clearTimeout(this.timer);
    }
  }
}
