// Det editoren kan gjøre, samlet ett sted: hva som er valgt, hvilken side man står på,
// hvilket panel som er åpent – og handlingene. Mobil- og skrivebordsoppsettet er bare
// to måter å vise det samme på, så de deler denne kroken og gir nøyaktig de samme
// operasjonene (og dermed samme angring og lagring).

import { LIMITS, lint, pageIndex, resolveSlot } from '/shared/book/model.js';
import { apply, coalesceKey, removeStaleOps, shuffleOps } from '/shared/book/ops.js';
import { addUnitOps, nextTemplate, suggest } from '/shared/book/suggest.js';
import { templateOf } from '/shared/book/templates.js';
import { mergeWarnings, overflowWarnings } from '../page-view.js';
import { confirm, toast } from '../../components/overlays.js';
import { useEffect, useMemo, useReducer, useRef } from '../../lib/ui.js';

/** Ny side-ID: sju tilfeldige tegn (a–z, 0–9), slik ops.js krever. */
export function newPageId(doc) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(7));
    const id = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
    if (pageIndex(doc, id) < 0) return id;
  }
}

/** Boka med én side byttet ut (samme ID). */
export function withPage(doc, index, page) {
  if (doc.pages[index] === page) return doc;
  const pages = doc.pages.slice();
  pages[index] = page;
  return { ...doc, pages };
}

const isFixed = (doc, index) => index <= 0 || index >= doc.pages.length - 1;

/** Øktens tilstand som krok: tegner på nytt ved hver endring. */
export function useSessionState(session) {
  const [, force] = useReducer((n) => n + 1, 0);
  useEffect(() => session.subscribe(force), [session]);
  return session.getState();
}

/** En økt for den som bare kan se: samme form, ingen endringer, ingen lagring. */
export function readOnlySession(doc) {
  const state = { doc, canUndo: false, canRedo: false, save: 'saved', error: null, notice: null, restored: false };
  return { getState: () => state, subscribe: () => () => {}, apply: () => false, edit: () => false, undo: () => false, redo: () => false };
}

const mergePatch = (state, patch) => {
  const next = typeof patch === 'function' ? patch(state) : patch;
  for (const key of Object.keys(next)) if (state[key] !== next[key]) return { ...state, ...next };
  return state;
};

/**
 * @param {object} options
 * @param {object} options.session EditorSession (eller readOnlySession)
 * @param {object} options.ctx makeCtx(minner, barn)
 * @param {boolean} options.readOnly
 * @param {number} options.initialIndex siden som åpnes først (?side=N)
 * @param {boolean} options.desktop
 */
export function useEditor({ session, ctx, readOnly, initialIndex = 0, desktop, familyId, bookId }) {
  const state = useSessionState(session);
  const doc = state.doc;
  const [ui, setUi] = useReducer(mergePatch, null, () => ({
    pageId: doc.pages[Math.max(0, Math.min(initialIndex, doc.pages.length - 1))].id,
    sel: null,
    swap: false,
    panel: null,
    tab: 'edit',
    overflow: new Map(),
    drop: null,
  }));

  // Den åpne siden følger ID-en, så den blir med når sider flyttes. Er den slettet
  // (av meg eller i en fletting), står vi på siden som kom på samme plass.
  const lastIndex = useRef(0);
  let index = pageIndex(doc, ui.pageId);
  if (index < 0) index = Math.min(lastIndex.current, doc.pages.length - 1);
  lastIndex.current = index;
  const page = doc.pages[index];
  const pageId = page.id;
  useEffect(() => {
    if (ui.pageId !== pageId) setUi({ pageId });
  }, [ui.pageId, pageId]);

  // Valget gjelder bare så lenge plassen finnes.
  let sel = ui.sel;
  if (sel) {
    const at = pageIndex(doc, sel.pageId);
    const slotDef = at >= 0 ? templateOf(doc.pages[at].template)?.slots[sel.slot] : null;
    sel = slotDef ? { ...sel, index: at, kind: slotDef.kind } : null;
  }
  const selResolved = sel && ctx ? resolveSlot(doc, doc.pages[sel.index], sel.slot, ctx) : null;
  const selItem = sel ? doc.pages[sel.index].items[sel.slot] : null;

  // ---------- Advarsler ----------

  const lintList = useMemo(() => (ctx ? lint(doc, ctx) : []), [doc, ctx]);
  const warnings = useMemo(() => mergeWarnings(lintList, overflowWarnings(doc, ui.overflow)), [lintList, doc, ui.overflow]);
  const byPage = useMemo(() => {
    const map = new Map();
    for (const w of warnings) {
      if (!w.pageId) continue;
      if (!map.has(w.pageId)) map.set(w.pageId, { list: [], slots: new Map() });
      const entry = map.get(w.pageId);
      entry.list.push(w);
      if (w.slot !== undefined) {
        if (!entry.slots.has(w.slot)) entry.slots.set(w.slot, []);
        entry.slots.get(w.slot).push(w);
      }
    }
    return map;
  }, [warnings]);
  const staleCount = lintList.filter((w) => w.code === 'stale').length;

  const onFit = ({ pageId: id, overflow }) => {
    setUi((old) => {
      const prev = old.overflow.get(id) ?? [];
      if (prev.join() === overflow.join()) return {};
      const next = new Map(old.overflow);
      if (overflow.length) next.set(id, overflow);
      else next.delete(id);
      return { overflow: next };
    });
  };

  // ---------- Endringer ----------

  /** Operasjoner som ett angresteg. Med `message` kommer en kort beskjed med «Angre». */
  const run = (ops, { key = null, message = null } = {}) => {
    if (readOnly) return false;
    const list = Array.isArray(ops) ? ops : [ops];
    const ok = session.apply(list, { key: key ?? (list.length === 1 ? coalesceKey(list[0]) : null) });
    if (ok && message) {
      const after = session.getState().doc;
      toast(message, {
        action: {
          label: 'Angre',
          // Bare hvis ingenting annet har skjedd siden: ellers ville «Angre» tatt noe annet.
          onClick: () => session.getState().doc === after && session.undo(),
        },
      });
    }
    return ok;
  };

  // ---------- Navigasjon ----------

  const goTo = (target) => {
    const i = typeof target === 'number' ? Math.max(0, Math.min(target, doc.pages.length - 1)) : pageIndex(doc, target);
    if (i < 0) return;
    const id = doc.pages[i].id;
    setUi((old) => ({
      pageId: id,
      // Byttemodus overlever sidebytte – det er hele poenget med den.
      sel: old.swap ? old.sel : old.sel && old.sel.pageId === id ? old.sel : null,
      panel: old.swap || !old.sel || old.sel.pageId === id ? old.panel : ['crop', 'text', 'show'].includes(old.panel) ? null : old.panel,
    }));
  };

  const deselect = () => setUi((old) => ({ sel: null, swap: false, drop: null, panel: ['crop', 'text', 'show', 'tray'].includes(old.panel) ? null : old.panel }));

  const openPanel = (panel) => setUi((old) => ({ panel: old.panel === panel ? null : panel }));
  const closePanel = () => setUi((old) => ({ panel: null, swap: old.panel === 'tray' ? false : old.swap }));

  // ---------- Plasser ----------

  const swapWith = (target) => {
    if (!sel) return false;
    const ok = run({ type: 'swapItems', a: { pageId: sel.pageId, slot: sel.slot }, b: target }, { message: 'Byttet' });
    if (ok) setUi({ swap: false, sel: { pageId: target.pageId, slot: target.slot }, panel: null, tab: 'edit' });
    return ok;
  };

  const slotClick = (id, slot, info) => {
    if (readOnly) return;
    const kind = info.kind;
    if (ui.swap && sel) {
      if (id === sel.pageId && slot === sel.slot) {
        setUi({ swap: false, panel: null });
        return;
      }
      if (kind !== sel.kind || kind === 'label') {
        toast(sel.kind === 'photo' ? 'Velg en bildeplass å bytte med.' : 'Velg en tekstplass å bytte med.');
        return;
      }
      swapWith({ pageId: id, slot });
      return;
    }
    if (sel && sel.pageId === id && sel.slot === slot) {
      deselect();
      return;
    }
    // En tom plass åpner «Ubrukte» med en gang; en tittel har bare tekst å endre.
    const empty = info.state === 'empty' && kind !== 'label';
    setUi({
      pageId: id,
      sel: { pageId: id, slot },
      swap: false,
      tab: empty ? 'tray' : 'edit',
      panel: desktop ? null : empty ? 'tray' : kind === 'label' ? 'text' : null,
    });
  };

  /** Tastene på en plass (fra PageView): Delete og Backspace fjerner det som er valgt. */
  const slotKey = (id, slot, event) => {
    if ((event.key === 'Delete' || event.key === 'Backspace') && sel && sel.pageId === id && sel.slot === slot) {
      event.preventDefault();
      clearSelected();
    }
  };

  const startSwap = () => {
    if (!sel || sel.kind === 'label') return;
    setUi({ swap: true, panel: desktop ? null : 'tray', tab: 'tray' });
  };

  const clearSelected = () => {
    if (!sel) return;
    const label = sel.kind === 'label';
    if (run({ type: 'clearSlot', pageId: sel.pageId, slot: sel.slot }, { message: label ? null : 'Flyttet til ubrukte' })) {
      setUi({ sel: label ? ui.sel : null, swap: false, panel: label ? ui.panel : null });
    }
  };

  /** Et minne fra «Ubrukte»: inn i valgt plass, eller inn på siden (malen tilpasses). */
  const placeUnit = (unit, target = null) => {
    const kind = unit.mediaId ? 'photo' : 'text';
    if (!target && ui.swap && sel && sel.kind !== kind) {
      toast(sel.kind === 'photo' ? 'Velg et bilde å bytte med.' : 'Velg en tekst å bytte med.');
      return false;
    }
    const dest = target ?? (sel && sel.kind === kind ? sel : null);
    if (dest) {
      const destIndex = pageIndex(doc, dest.pageId);
      const had = destIndex >= 0 && doc.pages[destIndex].items[dest.slot];
      const ok = run(
        { type: 'placeItem', pageId: dest.pageId, slot: dest.slot, item: unit.mediaId ? { entryId: unit.entryId, mediaId: unit.mediaId } : { entryId: unit.entryId } },
        { message: had ? 'Byttet ut – det gamle ligger blant de ubrukte' : null },
      );
      if (ok) setUi({ pageId: dest.pageId, sel: { pageId: dest.pageId, slot: dest.slot }, swap: false, panel: null, tab: 'edit', drop: null });
      return ok;
    }
    const ops = addUnitOps(doc, pageId, unit, ctx);
    if (!ops) {
      toast('Denne siden har ikke plass til mer. Velg en plass, eller legg til en ny side.');
      return false;
    }
    return run(ops, { message: 'Lagt på siden' });
  };

  const setCrop = (crop) => sel && run({ type: 'setCrop', pageId: sel.pageId, slot: sel.slot, crop });
  const setText = (text) => sel && run({ type: 'setText', pageId: sel.pageId, slot: sel.slot, text });
  const setShow = (show) => sel && run({ type: 'setShow', pageId: sel.pageId, slot: sel.slot, show });

  // ---------- Sider ----------

  // Malvelgeren prøver alltid fra siden slik den var før man begynte å prøve: et bilde
  // som falt ut med én mal, er med igjen når man velger en større.
  const tplBase = useRef(null);
  const templateBase = () => {
    const base = tplBase.current;
    return base && base.pageId === pageId && base.last === page ? base.page : page;
  };
  const pickTemplate = (choice) => {
    const basePage = templateBase();
    const from = withPage(doc, index, basePage);
    const next = apply(from, { type: 'setTemplate', pageId, template: choice.template, photoOrder: choice.photoOrder });
    if (next === doc || !session.edit(next)) return;
    tplBase.current = { pageId, page: basePage, last: next.pages[index] };
  };

  const suggestion = !readOnly && ctx ? nextTemplate(doc, pageId, ctx) : null;
  const nextSuggestion = () => suggestion && run({ type: 'setTemplate', pageId, ...suggestion });
  const shuffle = shuffleOps(doc, pageId);
  const doShuffle = () => shuffle.length && run(shuffle);

  const addPage = (template) => {
    const id = newPageId(doc);
    const after = index >= doc.pages.length - 1 ? doc.pages[index - 1].id : pageId;
    if (run({ type: 'addPage', pageId: id, afterPageId: after, template })) {
      setUi({ pageId: id, sel: null, swap: false, panel: null });
      return true;
    }
    if (doc.pages.length >= LIMITS.maxPages) toast(`En bok kan ha høyst ${LIMITS.maxPages} sider.`);
    return false;
  };

  const duplicatePage = () => {
    const id = newPageId(doc);
    if (run({ type: 'duplicatePage', pageId, newPageId: id }, { message: 'Siden er kopiert' })) setUi({ pageId: id, sel: null, panel: null });
  };

  const deletePage = () => {
    const neighbour = doc.pages[index + 1] ?? doc.pages[index - 1];
    if (run({ type: 'deletePage', pageId }, { message: 'Siden er slettet' })) {
      setUi({ pageId: neighbour.id, sel: null, swap: false, panel: null });
    }
  };

  const movePage = (id, toIndex) => run({ type: 'movePage', pageId: id, toIndex });
  const moveBy = (delta) => !isFixed(doc, index) && movePage(pageId, index + delta);
  /** Flytt siden slik at den står foran `beforeId`. */
  const moveBefore = (id, beforeId) => {
    const from = pageIndex(doc, id);
    const to = pageIndex(doc, beforeId);
    if (from < 0 || to < 0) return false;
    return movePage(id, from < to ? to - 1 : to);
  };

  // ---------- Boka ----------

  const setBook = (patch, key = null) => run({ type: 'setBook', patch }, { key });

  const resuggestAll = async () => {
    const ok = await confirm({
      title: 'Nytt forslag for hele boka?',
      text: 'Alle sidene lages på nytt fra minnene. Endringene dine kan angres.',
      confirmLabel: 'Lag nytt forslag',
    });
    if (!ok) return;
    const seed = (doc.options.seed % LIMITS.maxSeed) + 1;
    const { pages } = suggest({ ...doc, options: { ...doc.options, seed } }, ctx);
    if (run({ type: 'setPages', pages, seed }, { message: 'Boka har fått nye sider' })) {
      setUi({ pageId: pages[Math.min(index, pages.length - 1)].id, sel: null, swap: false, panel: null });
    }
  };

  const cleanStale = () => run(removeStaleOps(doc, ctx), { message: staleCount === 1 ? 'Fjernet ett slettet minne' : `Fjernet ${staleCount} slettede minner` });

  const undo = () => {
    if (session.undo()) setUi({ swap: false });
  };
  const redo = () => {
    if (session.redo()) setUi({ swap: false });
  };

  return {
    session,
    state,
    doc,
    ctx,
    familyId,
    bookId,
    readOnly,
    desktop,
    index,
    page,
    pageId,
    count: doc.pages.length,
    fixed: isFixed(doc, index),
    sel,
    selItem,
    selResolved,
    swap: ui.swap && Boolean(sel),
    panel: ui.panel,
    tab: ui.tab,
    drop: ui.drop,
    overflow: ui.overflow,
    warnings,
    byPage,
    staleCount,
    suggestion,
    canShuffle: shuffle.length > 0,
    setUi,
    onFit,
    goTo,
    deselect,
    openPanel,
    closePanel,
    setTab: (tab) => setUi({ tab }),
    setDrop: (drop) => setUi((old) => (old.drop?.pageId === drop?.pageId && old.drop?.slot === drop?.slot ? {} : { drop })),
    slotClick,
    slotKey,
    swapWith,
    startSwap,
    clearSelected,
    placeUnit,
    setCrop,
    setText,
    setShow,
    templateBase,
    pickTemplate,
    nextSuggestion,
    shuffle: doShuffle,
    addPage,
    duplicatePage,
    deletePage,
    moveBy,
    movePage,
    moveBefore,
    setBook,
    resuggestAll,
    cleanStale,
    undo,
    redo,
    run,
  };
}

/**
 * Hurtigtastene (layout-A §6.2). Gjelder ikke mens man skriver i et felt, og ikke mens et
 * ark (bekreftelse) ligger over editoren.
 */
export function useShortcuts(ed, options) {
  // Lytteren legges på én gang; den leser alltid siste versjon av editoren og valgene.
  const ref = useRef(null);
  ref.current = { ed, ...options };
  useEffect(() => {
    const onKey = (event) => {
      const { ed: e, onEscape, spreads } = ref.current;
      if (event.defaultPrevented || document.documentElement.classList.contains('is-locked')) return;
      const target = event.target;
      const typing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key;
      if (mod && !event.altKey && (key === 'z' || key === 'Z' || key === 'y')) {
        if (typing || e.readOnly) return;
        event.preventDefault();
        if (key === 'y' || event.shiftKey) e.redo();
        else e.undo();
        return;
      }
      if (key === 'Escape') {
        if (onEscape?.()) event.preventDefault();
        return;
      }
      if (typing) return;
      if (mod) return;
      if (event.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
        if (e.readOnly || e.fixed) return;
        event.preventDefault();
        e.moveBy(key === 'ArrowUp' ? -1 : 1);
        return;
      }
      if (event.altKey) return;
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        // Piltastene i et valgfelt (malvelger, tema) skal fortsatt virke der.
        if (target instanceof HTMLElement && target.closest('[role="radiogroup"], [role="slider"], .ed-crop-pad')) return;
        event.preventDefault();
        const step = key === 'ArrowLeft' ? -1 : 1;
        if (spreads) {
          const list = spreads();
          const at = list.findIndex((pair) => pair.includes(e.index));
          const next = list[Math.max(0, Math.min(list.length - 1, at + step))];
          if (next) e.goTo(next[0]);
        } else {
          e.goTo(e.index + step);
        }
        return;
      }
      if ((key === 'Delete' || key === 'Backspace') && e.sel && !e.readOnly) {
        event.preventDefault();
        e.clearSelected();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
