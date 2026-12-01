// Redigering av en bok: hver endring er en liten, serialiserbar operasjon som brukes av
// én ren funksjon, apply(doc, op) → doc.
//
// Tre løfter gjør resten av editoren enkel:
//   1. apply kaster aldri. En operasjon som ikke lar seg bruke (ukjent side, feil type
//      plass, grense nådd) – eller som ikke ville endret noe – gir SAMME doc-objekt
//      tilbake. «next !== doc» er dermed testen på om noe skjedde, både for angring og
//      når to personers endringer flettes.
//   2. En operasjon som brukes, gir alltid et gyldig dokument.
//   3. Det som ikke berøres, er de samme objektene som før (sider og ting). Angring kan
//      derfor lagre hele dokumenter billig, og sider som ikke er endret tegnes ikke på nytt.
//
// Sider adresseres med ID og plasser med indeks. Nye side-ID-er kommer INN som
// parametre, så samme operasjon gir samme resultat hver gang den spilles av.

import { isUuid } from '../ids.js';
import * as v from '../validate.js';
import { FORMAT_IDS } from './formats.js';
import {
  DEFAULT_CROP, findStale, LIMITS, normalizeItemText, normalizeOptions, normalizePages, PAGE_ID_RE, pageIndex, SHOW_KEYS,
} from './model.js';
import { isFixedTemplate, slotIndexes, templateOf } from './templates.js';
import { THEME_IDS } from './themes.js';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const round3 = (value) => Math.round(value * 1000) / 1000;
const isNewPageId = (doc, id) => typeof id === 'string' && PAGE_ID_RE.test(id) && pageIndex(doc, id) < 0;

/** Forsiden og baksiden står fast; alt mellom dem kan flyttes, slettes og bytte mal. */
const isInterior = (doc, index) => index > 0 && index < doc.pages.length - 1;

/** En ting med feltene i fast rekkefølge, uten de som mangler. */
function makeItem({ entryId, mediaId, crop, text, show }) {
  const item = { entryId };
  if (mediaId !== undefined) item.mediaId = mediaId;
  if (crop !== undefined) item.crop = crop;
  if (text !== undefined) item.text = text;
  if (show !== undefined) item.show = show;
  return item;
}

function cloneItem(item) {
  if (item === null) return null;
  const copy = { ...item };
  if (item.crop) copy.crop = { ...item.crop };
  if (item.show) copy.show = { ...item.show };
  return copy;
}

const blankItems = (template) => template.slots.map((slot) => (slot.kind === 'label' ? { text: slot.default ?? '' } : null));

function withPage(doc, index, page) {
  const pages = doc.pages.slice();
  pages[index] = page;
  return { ...doc, pages };
}

function withItem(doc, index, slot, item) {
  const page = doc.pages[index];
  const items = page.items.slice();
  items[slot] = item;
  return withPage(doc, index, { ...page, items });
}

/** Slår opp en plass. null når siden eller plassen ikke finnes. */
function locate(doc, address) {
  if (!isPlainObject(address) || !Number.isInteger(address.slot)) return null;
  const index = pageIndex(doc, address.pageId);
  if (index < 0) return null;
  const page = doc.pages[index];
  const slotDef = templateOf(page.template)?.slots[address.slot];
  if (!slotDef) return null;
  return { index, page, slot: address.slot, kind: slotDef.kind, item: page.items[address.slot] };
}

// ---------------------------------------------------------------------------------
// Sider
// ---------------------------------------------------------------------------------

function movePage(doc, op) {
  const from = pageIndex(doc, op.pageId);
  if (!isInterior(doc, from) || typeof op.toIndex !== 'number' || Number.isNaN(op.toIndex)) return null;
  const to = clamp(Math.round(op.toIndex), 1, doc.pages.length - 2);
  if (to === from) return null;
  const pages = doc.pages.slice();
  const [page] = pages.splice(from, 1);
  pages.splice(to, 0, page);
  return { ...doc, pages };
}

function insertAfter(doc, index, page) {
  if (doc.pages.length >= LIMITS.maxPages) return null;
  const pages = doc.pages.slice();
  pages.splice(index + 1, 0, page);
  return { ...doc, pages };
}

function addPage(doc, op) {
  const after = pageIndex(doc, op.afterPageId);
  // Etter forsiden er lov; etter baksiden er utenfor boka.
  if (after < 0 || after >= doc.pages.length - 1 || !isNewPageId(doc, op.pageId)) return null;
  const template = templateOf(op.template);
  if (!template || isFixedTemplate(template.id)) return null;
  return insertAfter(doc, after, { id: op.pageId, template: template.id, items: blankItems(template) });
}

function duplicatePage(doc, op) {
  const index = pageIndex(doc, op.pageId);
  if (!isInterior(doc, index) || !isNewPageId(doc, op.newPageId)) return null;
  const page = doc.pages[index];
  return insertAfter(doc, index, { id: op.newPageId, template: page.template, items: page.items.map(cloneItem) });
}

function deletePage(doc, op) {
  const index = pageIndex(doc, op.pageId);
  if (!isInterior(doc, index)) return null;
  const pages = doc.pages.slice();
  pages.splice(index, 1);
  return { ...doc, pages };
}

function isPermutation(value, n) {
  if (!Array.isArray(value) || value.length !== n) return false;
  const seen = new Set(value);
  return seen.size === n && value.every((i) => Number.isInteger(i) && i >= 0 && i < n);
}

// Bytter mal og setter innholdet inn på nytt: bilder i bildeplasser, tekster i
// tekstplasser, titler etter rolle. Det malen ikke har plass til, faller ut av siden og
// dukker dermed opp blant de ubrukte. Egne valg følger tingen: et utsnitt er et
// brennpunkt og gjelder i enhver plassform, så ingenting må regnes om.
function setTemplate(doc, op) {
  const index = pageIndex(doc, op.pageId);
  if (!isInterior(doc, index)) return null;
  const next = templateOf(op.template);
  if (!next || isFixedTemplate(next.id)) return null;
  const page = doc.pages[index];
  const current = templateOf(page.template);

  let photos = [];
  const texts = [];
  const labels = {};
  current.slots.forEach((slot, i) => {
    const item = page.items[i];
    if (slot.kind === 'label') labels[slot.role] = item;
    else if (item !== null) (slot.kind === 'photo' ? photos : texts).push(item);
  });
  if (isPermutation(op.photoOrder, photos.length)) photos = op.photoOrder.map((i) => photos[i]);

  const items = next.slots.map((slot) => {
    if (slot.kind === 'photo') return photos.shift() ?? null;
    if (slot.kind === 'text') return texts.shift() ?? null;
    return labels[slot.role] ?? { text: slot.default ?? '' };
  });
  if (next.id === current.id && items.every((item, i) => item === page.items[i])) return null;
  return withPage(doc, index, { ...page, template: next.id, items });
}

// ---------------------------------------------------------------------------------
// Plasser
// ---------------------------------------------------------------------------------

// Bytter innholdet i to plasser av samme type. En av dem kan være tom – da er dette
// «flytt». Hele tingen følger med, også utsnitt og egen tekst.
function swapItems(doc, op) {
  const a = locate(doc, op.a);
  const b = locate(doc, op.b);
  if (!a || !b || a.kind !== b.kind || a.kind === 'label') return null;
  if (a.index === b.index && a.slot === b.slot) return null;
  if (a.item === null && b.item === null) return null;
  if (a.index === b.index) {
    const items = a.page.items.slice();
    items[a.slot] = b.item;
    items[b.slot] = a.item;
    return withPage(doc, a.index, { ...a.page, items });
  }
  return withItem(withItem(doc, a.index, a.slot, b.item), b.index, b.slot, a.item);
}

// Setter et ubrukt minne inn i en plass. Det som sto der, slippes – og er dermed ubrukt.
function placeItem(doc, op) {
  const at = locate(doc, op);
  if (!at || at.kind === 'label' || !isPlainObject(op.item) || !isUuid(op.item.entryId)) return null;
  const { entryId, mediaId } = op.item;
  const hasMedia = mediaId !== undefined && mediaId !== null;
  if (hasMedia !== (at.kind === 'photo') || (hasMedia && !isUuid(mediaId))) return null;
  const item = hasMedia ? { entryId, mediaId } : { entryId };
  const old = at.item;
  if (old && old.entryId === entryId && old.mediaId === item.mediaId && Object.keys(old).length === Object.keys(item).length) return null;
  return withItem(doc, at.index, at.slot, item);
}

function clearSlot(doc, op) {
  const at = locate(doc, op);
  if (!at) return null;
  if (at.kind === 'label') return at.item.text === '' ? null : withItem(doc, at.index, at.slot, { text: '' });
  return at.item === null ? null : withItem(doc, at.index, at.slot, null);
}

function setCrop(doc, op) {
  const at = locate(doc, op);
  if (!at || at.kind !== 'photo' || at.item === null) return null;
  let crop;
  if (op.crop !== null) {
    if (!isPlainObject(op.crop)) return null;
    const { x, y, z } = op.crop;
    if (![x, y, z].every((n) => typeof n === 'number' && !Number.isNaN(n))) return null;
    crop = { x: round3(clamp(x, 0, 1)), y: round3(clamp(y, 0, 1)), z: round3(clamp(z, 1, LIMITS.maxZoom)) };
    if (crop.x === DEFAULT_CROP.x && crop.y === DEFAULT_CROP.y && crop.z === DEFAULT_CROP.z) crop = undefined;
  }
  const old = at.item.crop;
  if (crop === undefined ? old === undefined : old && old.x === crop.x && old.y === crop.y && old.z === crop.z) return null;
  return withItem(doc, at.index, at.slot, makeItem({ ...at.item, crop }));
}

// Egen tekst gjelder bare i denne boka; minnet selv endres aldri herfra. Tom tekst på
// et bilde eller i en tekstplass betyr «følg minnet igjen».
function setText(doc, op) {
  const at = locate(doc, op);
  if (!at || (op.text !== null && typeof op.text !== 'string')) return null;
  if (at.kind === 'label') {
    const text = normalizeItemText('label', op.text ?? '');
    return text === at.item.text ? null : withItem(doc, at.index, at.slot, { text });
  }
  if (at.item === null) return null;
  const cleaned = normalizeItemText(at.kind, op.text ?? '');
  const text = cleaned === '' ? undefined : cleaned;
  return text === at.item.text ? null : withItem(doc, at.index, at.slot, makeItem({ ...at.item, text }));
}

// Hva som vises for én ting. null for en nøkkel betyr «følg bokas innstilling».
function setShow(doc, op) {
  const at = locate(doc, op);
  if (!at || at.kind === 'label' || at.item === null || !isPlainObject(op.show)) return null;
  const merged = { ...at.item.show };
  let changed = false;
  for (const key of SHOW_KEYS) {
    const value = op.show[key];
    if (value === undefined) continue;
    if (value !== null && typeof value !== 'boolean') return null;
    if (value === null ? !(key in merged) : merged[key] === value) continue;
    if (value === null) delete merged[key];
    else merged[key] = value;
    changed = true;
  }
  if (!changed) return null;
  const show = {};
  for (const key of SHOW_KEYS) if (key in merged) show[key] = merged[key];
  return withItem(doc, at.index, at.slot, makeItem({ ...at.item, show: Object.keys(show).length ? show : undefined }));
}

// ---------------------------------------------------------------------------------
// Boka
// ---------------------------------------------------------------------------------

const PATCHABLE_OPTIONS = ['length', 'dividers', 'childPages', 'bleed'];

// Tittel, format, tema og innstillinger. Format og tema rører aldri sidene: plass nr. i
// betyr det samme i alle formater. Året, barna og frøet kan ikke endres her – de
// bestemmer hva boka handler om, og hører til et nytt forslag.
function setBook(doc, op) {
  const patch = op.patch;
  if (!isPlainObject(patch)) return null;
  const next = { ...doc };
  if (patch.title !== undefined) {
    next.title = v.text(patch.title, 'title', { min: 1, max: LIMITS.title });
  }
  if (patch.format !== undefined) next.format = v.oneOf(patch.format, 'format', FORMAT_IDS);
  if (patch.theme !== undefined) next.theme = v.oneOf(patch.theme, 'theme', THEME_IDS);
  if (patch.options !== undefined) {
    if (!isPlainObject(patch.options)) return null;
    const merged = { ...doc.options, show: { ...doc.options.show } };
    for (const key of PATCHABLE_OPTIONS) if (patch.options[key] !== undefined) merged[key] = patch.options[key];
    if (patch.options.show !== undefined) {
      if (!isPlainObject(patch.options.show)) return null;
      for (const key of SHOW_KEYS) if (patch.options.show[key] !== undefined) merged.show[key] = patch.options.show[key];
    }
    const options = normalizeOptions(merged);
    if (JSON.stringify(options) !== JSON.stringify(doc.options)) next.options = options;
  }
  const changed = next.title !== doc.title || next.format !== doc.format || next.theme !== doc.theme || next.options !== doc.options;
  return changed ? next : null;
}

// Erstatter alle sidene (et nytt forslag) og husker frøet de ble laget med.
function setPages(doc, op) {
  const pages = normalizePages(op.pages);
  let seed = doc.options.seed;
  if (op.seed !== undefined) seed = v.integer(op.seed, 'seed', { min: 0, max: LIMITS.maxSeed });
  if (seed === doc.options.seed && JSON.stringify(pages) === JSON.stringify(doc.pages)) return null;
  return { ...doc, options: seed === doc.options.seed ? doc.options : { ...doc.options, seed }, pages };
}

const HANDLERS = {
  movePage, addPage, duplicatePage, deletePage, setTemplate,
  swapItems, placeItem, clearSlot, setCrop, setText, setShow,
  setBook, setPages,
};

export const OP_TYPES = Object.freeze(Object.keys(HANDLERS));

/**
 * Bruker én operasjon. Ren, kaster aldri, trenger aldri minnene.
 * Samme doc-objekt tilbake = operasjonen lot seg ikke bruke eller endret ingenting.
 *
 *   { type: 'movePage', pageId, toIndex }
 *   { type: 'addPage', pageId, afterPageId, template }        pageId er ny
 *   { type: 'duplicatePage', pageId, newPageId }
 *   { type: 'deletePage', pageId }
 *   { type: 'setTemplate', pageId, template, photoOrder? }
 *   { type: 'swapItems', a: { pageId, slot }, b: { pageId, slot } }
 *   { type: 'placeItem', pageId, slot, item: { entryId, mediaId? } }
 *   { type: 'clearSlot', pageId, slot }
 *   { type: 'setCrop', pageId, slot, crop: { x, y, z } | null }
 *   { type: 'setText', pageId, slot, text: string | null }
 *   { type: 'setShow', pageId, slot, show: { date?, age?, caption? } }   null = følg boka
 *   { type: 'setBook', patch: { title?, format?, theme?, options? } }
 *   { type: 'setPages', pages, seed? }
 */
export function apply(doc, op) {
  try {
    if (!isPlainObject(op) || !Object.hasOwn(HANDLERS, op.type)) return doc;
    return HANDLERS[op.type](doc, op) ?? doc;
  } catch {
    // En ugyldig verdi (for lang tekst, ukjent format …) er bare en operasjon som ikke brukes.
    return doc;
  }
}

/** Bruker operasjonene i rekkefølge; de som ikke lar seg bruke, hoppes over. */
export function applyAll(doc, ops) {
  let next = doc;
  for (const op of Array.isArray(ops) ? ops : []) next = apply(next, op);
  return next;
}

/**
 * Som applyAll, men teller hva som skjedde – til meldingen etter en fletting
 * («2 endringer kunne ikke flettes»).
 * @returns {{ doc: object, applied: number, skipped: number }}
 */
export function applyCounted(doc, ops) {
  let next = doc;
  let applied = 0;
  let skipped = 0;
  for (const op of Array.isArray(ops) ? ops : []) {
    const result = apply(next, op);
    if (result === next) skipped += 1;
    else applied += 1;
    next = result;
  }
  return { doc: next, applied, skipped };
}

/**
 * Nøkkel for å slå sammen angresteg: to operasjoner med samme nøkkel rett etter
 * hverandre (flytting av utsnitt, skriving) er én handling for brukeren. null = aldri.
 */
export function coalesceKey(op) {
  if (!isPlainObject(op)) return null;
  if (op.type === 'setCrop' || op.type === 'setText' || op.type === 'setShow') return `${op.type}|${op.pageId}|${op.slot}`;
  if (op.type === 'setBook' && isPlainObject(op.patch) && Object.keys(op.patch).join() === 'title') return 'setBook|title';
  return null;
}

/**
 * «Stokk om»: flytter sidens bilder én bildeplass fram (det siste kommer først). Tomme
 * bildeplasser er med i runden, så like mange trykk som det er bildeplasser gir siden
 * tilbake slik den var. Brukes med applyAll som ett angresteg.
 * @returns {object[]} swapItems-operasjoner ([] når det ikke er noe å stokke)
 */
export function shuffleOps(doc, pageId) {
  const index = pageIndex(doc, pageId);
  if (index < 0) return [];
  const page = doc.pages[index];
  const slots = slotIndexes(templateOf(page.template), 'photo');
  if (slots.length < 2 || slots.every((slot) => page.items[slot] === null)) return [];
  const ops = [];
  for (let k = slots.length - 1; k >= 1; k--) {
    ops.push({ type: 'swapItems', a: { pageId, slot: slots[k] }, b: { pageId, slot: slots[k - 1] } });
  }
  return ops;
}

/** «Rydd opp»: tømmer hver plass som peker på et minne eller bilde som ikke finnes lenger. */
export function removeStaleOps(doc, ctx) {
  return findStale(doc, ctx).map(({ pageId, slot }) => ({ type: 'clearSlot', pageId, slot }));
}
