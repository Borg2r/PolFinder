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
// nettet før lagringen, hentes endringene fram igjen neste gang boka åpnes.

import { validateDoc } from '../../../../shared/book/model.js';
import { applyAll } from '../../../../shared/book/ops.js';
import { getPref, setPref } from '../../lib/prefs.js';
import { canRedo, canUndo, commit, createHistory, redo, undo } from './history.js';
import { merge3 } from './merge.js';

/** Ventetid etter siste endring før boka lagres. */
export const SAVE_DELAY = 1500;
/** Nye forsøk når nettet svikter: 2, 5, 15 og deretter hvert 30. sekund. */
const RETRY_STEPS = [2000, 5000, 15000, 30000];
/** Så mange konflikter på rad flettes før vi gir opp og ber brukeren prøve igjen. */
const MAX_CONFLICTS = 3;
/** Ventetid før det som ikke er lagret, skrives til localStorage. */
const MIRROR_DELAY = 400;

const pendingKey = (bookId) => `book:${bookId}:pending`;

/** Det som lå ulagret fra sist, som et dokument basert på serverens versjon – eller null. */
function restorePending(bookId, book) {
  const stored = getPref(pendingKey(bookId));
  if (!stored || typeof stored !== 'object' || !stored.mine || !stored.base) return null;
  try {
    const mine = validateDoc(stored.mine);
    const result = stored.baseVersion === book.version ? { doc: mine, lost: 0 } : merge3(validateDoc(stored.base), mine, book.doc);
    // Kom lagringen fram likevel (siden ble lukket mens svaret var på vei), er det ingenting å hente.
    if (JSON.stringify(result.doc) === JSON.stringify(book.doc)) {
      setPref(pendingKey(bookId), null);
      return null;
    }
    return result;
  } catch {
    setPref(pendingKey(bookId), null);
    return null;
  }
}

/**
 * @typedef {{ doc: object, history: object, version: number, canUndo: boolean, canRedo: boolean,
 *   save: 'saved'|'pending'|'saving'|'retry'|'error', error: string|null,
 *   notice: { name: string, self: boolean, lost: number }|null, restored: boolean }} SessionState
 */

export class EditorSession {
  /**
   * @param {object} options
   * @param {object} options.api api.js (putBook, book)
   * @param {string} options.familyId
   * @param {object} options.book boka slik tjeneren ga den ({ id, version, doc })
   * @param {string} [options.userId] den innloggede, for å kjenne igjen egne lagringer fra et annet vindu
   * @param {(info: { name: string, self: boolean }) => Promise<'mine'|'theirs'>} [options.askReplace]
   */
  constructor({ api, familyId, book, userId = null, askReplace = null }) {
    this.api = api;
    this.familyId = familyId;
    this.bookId = book.id;
    this.userId = userId;
    this.askReplace = askReplace;
    this.saved = book.doc;
    this.version = book.version;
    this.listeners = new Set();
    this.timer = null;
    this.mirrorTimer = null;
    this.running = null;
    this.again = false;
    this.retries = 0;
    this.conflicts = 0;
    this.disposed = false;

    const restored = restorePending(this.bookId, book);
    const start = restored && restored.doc !== book.doc ? restored.doc : book.doc;
    this.state = {
      doc: start,
      history: createHistory(start),
      version: this.version,
      canUndo: false,
      canRedo: false,
      save: start === this.saved ? 'saved' : 'pending',
      error: null,
      notice: null,
      restored: start !== this.saved,
    };
    if (start !== this.saved) this.schedule(300);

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

  /** Speiler det som ikke er lagret til localStorage – eller rydder når alt er lagret. */
  mirror() {
    clearTimeout(this.mirrorTimer);
    const doc = this.state.doc;
    setPref(pendingKey(this.bookId), doc === this.saved ? null : { baseVersion: this.version, base: this.saved, mine: doc, at: Date.now() });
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
    try {
      const { book } = await this.api.putBook(this.familyId, this.bookId, { doc: sending, baseVersion: this.version });
      // Dokumentet er gyldig fra før, så tjenerens normalisering endrer ingenting: vi
      // beholder vårt eget objekt, med de samme sidene, så ingenting tegnes på nytt.
      this.saved = sending;
      this.version = book.version;
      this.retries = 0;
      this.conflicts = 0;
    } catch (error) {
      await this.failed(error);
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
    if (this.conflicts > MAX_CONFLICTS) {
      this.set({ save: 'error', error: 'Boka endres mye akkurat nå. Prøv igjen om litt.' });
      return;
    }
    let fresh;
    try {
      fresh = (await this.api.book(this.familyId, this.bookId)).book;
    } catch (error) {
      await this.failed(error);
      return;
    }
    if (this.disposed) return;
    const who = fresh.updatedBy ?? current?.updatedBy ?? null;
    const info = { name: who?.name || 'Noen andre', self: Boolean(who && this.userId && who.id === this.userId) };
    let result = merge3(this.saved, this.state.doc, fresh.doc);
    if (result.replaced) {
      const choice = this.askReplace ? await this.askReplace(info) : 'mine';
      if (this.disposed) return;
      // Det kan ha kommet endringer mens spørsmålet sto åpent: flett på nytt fra det som gjelder nå.
      result = choice === 'theirs' ? { doc: fresh.doc, lost: 0 } : merge3(this.saved, this.state.doc, fresh.doc);
    }
    this.saved = fresh.doc;
    this.version = fresh.version;
    this.again = true;
    // Angrestegene hører til en versjon som ikke finnes lenger: å angre ville tatt bort
    // det de andre har gjort.
    this.set({ history: createHistory(result.doc), notice: { ...info, lost: result.lost } });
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
