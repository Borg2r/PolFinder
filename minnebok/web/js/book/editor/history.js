// Angre og gjenta: hele øyeblikksbilder av boka, ikke omvendte operasjoner.
//
// Det er billig fordi operasjonene deler alt de ikke rører (ops.js): et bilde av en bok
// på hundre sider der én plass er endret, er én ny side og én ny liste – resten er de
// samme objektene. Og det er enkelt å stole på: «angre» er bare å gå tilbake til forrige
// bilde, uansett hva som skjedde.
//
// Små endringer på rad av samme slag og på samme sted (dra i et utsnitt, skrive tekst)
// blir ett angresteg, så én angring ikke bare tar bort siste bokstav.

/** Så mange steg bakover huskes. */
export const MAX_STEPS = 100;
/** Endringer med samme nøkkel innenfor dette vinduet (ms) slås sammen. */
export const COALESCE_MS = 800;

/** @returns {{ past: object[], present: object, future: object[], key: string|null, at: number }} */
export function createHistory(doc) {
  return { past: [], present: doc, future: [], key: null, at: 0 };
}

/**
 * Et nytt steg. Samme doc som nå: ingenting skjer.
 * @param {{ key?: string|null, now?: number }} [options] key: se coalesceKey() i ops.js
 */
export function commit(history, doc, { key = null, now = Date.now() } = {}) {
  if (doc === history.present) return history;
  const merge = key !== null && key === history.key && now - history.at <= COALESCE_MS;
  const past = merge ? history.past : [...history.past, history.present].slice(-MAX_STEPS);
  return { past, present: doc, future: [], key, at: now };
}

export function undo(history) {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
    key: null,
    at: 0,
  };
}

export function redo(history) {
  if (history.future.length === 0) return history;
  return {
    past: [...history.past, history.present].slice(-MAX_STEPS),
    present: history.future[0],
    future: history.future.slice(1),
    key: null,
    at: 0,
  };
}

export const canUndo = (history) => history.past.length > 0;
export const canRedo = (history) => history.future.length > 0;
