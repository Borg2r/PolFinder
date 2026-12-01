// Malkatalogen: hvilke plasser en side har, og hvor de ligger.
//
// En mal har ÉN liste med plasser (antall, rekkefølge og type er like i alle formater)
// og geometri for inntil tre formklasser: kvadratisk (sq), liggende (land) og stående
// (port). Fordi plass nr. i betyr det samme overalt, kan boka bytte format uten at
// innholdet flytter på seg. Rektanglene er brøker av innholdsboksen, så marg og fals
// kommer fra formatet og ikke fra malen; bare utfallende bilder (box: 'page') måles mot
// hele siden.

import { BLEED_MM, contentBox, emMm, formatOf, pageEm } from './formats.js';

const P = () => ({ kind: 'photo' });
const H = () => ({ kind: 'photo', hero: true }); // den dominerende plassen – dit styres favoritter
const PB = () => ({ kind: 'photo', box: 'page' }); // utfallende: brøker av siden, ikke innholdsboksen
const T = (role, size) => ({ kind: 'text', role, size });
const L = (role, fallback) => (fallback === undefined ? { kind: 'label', role } : { kind: 'label', role, default: fallback });
const times = (n, make) => Array.from({ length: n }, make);

// Brøkene er eksakte (1/3, ikke 0.333): avrunding skjer først i slotRect.
const cols = (n, y = 0, h = 1) => times(n, (_, i) => [i / n, y, 1 / n, h]);
const rows = (n, y0 = 0, x = 0, w = 1) => times(n, (_, i) => [x, y0 + (i * (1 - y0)) / n, w, (1 - y0) / n]);
const grid = (c, r) => times(c * r, (_, i) => [(i % c) / c, Math.floor(i / c) / r, 1 / c, 1 / r]);

// Forsiden og barnesiden når bildeplassen er tom (se isBarePage): tittelen og undertittelen
// står midt på siden, som på en skilleside, i stedet for under to tredjedeler tomt papir.
// Bildeplassen krymper til en liten flate øverst, som bare synes i redigereren.
const BARE = { sq: [[0.36, 0.06, 0.28, 0.2], [0, 0.36, 1, 0.2], [0, 0.58, 1, 0.08]] };

const CATALOGUE = [
  // --- Spesialsider ---
  { id: 'cover', name: 'Forside', group: 'special', slots: [PB(), L('title'), L('subtitle')],
    geo: {
      sq: [[0, 0, 1, 0.66], [0, 0.7, 1, 0.17], [0, 0.88, 1, 0.08]],
      land: [[0, 0, 0.58, 1], [0.62, 0.28, 0.38, 0.3], [0.62, 0.6, 0.38, 0.12]],
      port: [[0, 0, 1, 0.6], [0, 0.64, 1, 0.15], [0, 0.8, 1, 0.07]],
    },
    bare: BARE },
  { id: 'back', name: 'Bakside', group: 'special', slots: [P(), L('subtitle')],
    geo: {
      sq: [[0.3, 0.26, 0.4, 0.4], [0, 0.72, 1, 0.08]],
      land: [[0.36, 0.2, 0.28, 0.42], [0, 0.7, 1, 0.1]],
      port: [[0.25, 0.28, 0.5, 0.36], [0, 0.7, 1, 0.06]],
    } },
  { id: 'section', name: 'Skilleside', group: 'special', slots: [L('title'), L('subtitle')],
    geo: { sq: [[0, 0.34, 1, 0.22], [0, 0.58, 1, 0.08]] } },
  { id: 'child', name: 'Barneside', group: 'special', slots: [P(), L('title'), L('subtitle')],
    geo: {
      sq: [[0.24, 0.04, 0.52, 0.62], [0, 0.7, 1, 0.15], [0, 0.86, 1, 0.08]],
      land: [[0, 0, 0.46, 1], [0.52, 0.28, 0.48, 0.26], [0.52, 0.56, 0.48, 0.12]],
      port: [[0.12, 0.03, 0.76, 0.58], [0, 0.65, 1, 0.12], [0, 0.78, 1, 0.06]],
    },
    bare: BARE },
  { id: 'blank', name: 'Tom side', group: 'special', slots: [], geo: { sq: [] } },

  // --- Bildesider ---
  { id: 'p1-full', name: 'Helside, utfallende', group: 'photo', slots: [PB()], geo: { sq: [[0, 0, 1, 1]] } },
  { id: 'p1', name: 'Ett bilde', group: 'photo', slots: [P()], geo: { sq: [[0, 0, 1, 1]] } },
  { id: 'p1-l', name: 'Ett liggende bilde', group: 'photo', slots: [P()],
    geo: { sq: [[0, 0.12, 1, 0.76]], land: [[0.04, 0, 0.92, 1]], port: [[0, 0.2, 1, 0.5]] } },
  { id: 'p1-p', name: 'Ett stående bilde', group: 'photo', slots: [P()],
    geo: { sq: [[0.12, 0, 0.76, 1]], land: [[0.24, 0, 0.52, 1]], port: [[0, 0.05, 1, 0.9]] } },
  { id: 'p2-pp', name: 'To stående', group: 'photo', slots: [P(), P()],
    geo: {
      sq: [[0, 0.17, 0.5, 0.66], [0.5, 0.17, 0.5, 0.66]],
      land: cols(2),
      port: [[0.2, 0, 0.6, 0.5], [0.2, 0.5, 0.6, 0.5]],
    } },
  { id: 'p2-ll', name: 'To liggende', group: 'photo', slots: [P(), P()],
    geo: {
      sq: [[0.1, 0, 0.8, 0.5], [0.1, 0.5, 0.8, 0.5]],
      land: [[0, 0.22, 0.5, 0.56], [0.5, 0.22, 0.5, 0.56]],
      port: rows(2),
    } },
  { id: 'p2-pl', name: 'Stående og liggende', group: 'photo', slots: [P(), P()],
    geo: {
      sq: [[0, 0.17, 0.5, 0.66], [0.5, 0.31, 0.5, 0.38]],
      land: [[0, 0, 0.46, 1], [0.46, 0.2, 0.54, 0.6]],
      port: [[0.2, 0.46, 0.6, 0.54], [0, 0, 1, 0.46]],
    } },
  { id: 'p3-hero-p', name: 'Stort stående og to små', group: 'photo', slots: [H(), P(), P()],
    geo: {
      sq: [[0, 0, 0.64, 1], [0.64, 0, 0.36, 0.5], [0.64, 0.5, 0.36, 0.5]],
      land: [[0, 0, 0.5, 1], [0.5, 0, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
      port: [[0, 0, 1, 0.64], [0, 0.64, 0.5, 0.36], [0.5, 0.64, 0.5, 0.36]],
    } },
  { id: 'p3-hero-l', name: 'Stort liggende og to små', group: 'photo', slots: [H(), P(), P()],
    geo: {
      sq: [[0, 0, 1, 0.64], [0, 0.64, 0.5, 0.36], [0.5, 0.64, 0.5, 0.36]],
      land: [[0, 0, 0.62, 1], [0.62, 0, 0.38, 0.5], [0.62, 0.5, 0.38, 0.5]],
      port: [[0, 0, 1, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
    } },
  { id: 'p3-row', name: 'Tre på rad', group: 'photo', slots: [P(), P(), P()],
    geo: { sq: cols(3, 0.25, 0.5), land: cols(3, 0.14, 0.72), port: rows(3, 0, 0.12, 0.76) } },
  { id: 'p4-grid', name: 'Fire bilder', group: 'photo', slots: times(4, P), geo: { sq: grid(2, 2) } },
  { id: 'p4-hero', name: 'Ett stort og tre små', group: 'photo', slots: [H(), P(), P(), P()],
    geo: {
      sq: [[0, 0, 1, 0.64], ...cols(3, 0.64, 0.36)],
      land: [[0, 0, 0.62, 1], ...rows(3, 0, 0.62, 0.38)],
    } },
  { id: 'p5', name: 'Fem bilder', group: 'photo', slots: times(5, P),
    geo: {
      sq: [[0, 0, 0.5, 0.56], [0.5, 0, 0.5, 0.56], ...cols(3, 0.56, 0.44)],
      port: [[0, 0, 0.56, 0.5], [0, 0.5, 0.56, 0.5], ...rows(3, 0, 0.56, 0.44)],
    } },
  { id: 'p6-grid', name: 'Seks bilder', group: 'photo', slots: times(6, P), geo: { sq: grid(3, 2), port: grid(2, 3) } },

  // --- Bilde og tekst ---
  { id: 'pt-l', name: 'Liggende bilde og tekst', group: 'mixed', slots: [P(), T('quote', 'l')],
    geo: { sq: [[0, 0, 1, 0.64], [0, 0.64, 1, 0.36]], land: [[0, 0, 0.64, 1], [0.64, 0, 0.36, 1]], port: rows(2) } },
  { id: 'pt-p', name: 'Stående bilde og tekst', group: 'mixed', slots: [P(), T('quote', 'l')],
    geo: { sq: [[0, 0, 0.62, 1], [0.62, 0, 0.38, 1]], land: cols(2), port: [[0, 0, 1, 0.72], [0, 0.72, 1, 0.28]] } },
  { id: 'ms', name: 'Milepæl', group: 'mixed', slots: [PB(), T('milestone', 'xl')],
    geo: {
      sq: [[0, 0, 1, 0.62], [0, 0.66, 1, 0.34]],
      land: [[0, 0, 0.5, 1], [0.54, 0, 0.46, 1]],
      port: [[0, 0, 1, 0.55], [0, 0.59, 1, 0.41]],
    } },

  // --- Tekstsider ---
  { id: 't1', name: 'Stort sitat', group: 'text', slots: [T('quote', 'xl')], geo: { sq: [[0.08, 0.14, 0.84, 0.72]] } },
  { id: 't2', name: 'To sitater', group: 'text', slots: times(2, () => T('quote', 'l')), geo: { sq: rows(2), land: cols(2) } },
  { id: 't3', name: 'Tre sitater', group: 'text', slots: times(3, () => T('quote', 'm')), geo: { sq: rows(3), land: cols(3) } },
  { id: 't4', name: 'Fire sitater', group: 'text', slots: times(4, () => T('quote', 'm')), geo: { sq: grid(2, 2) } },
  { id: 'list-5', name: 'Milepælsliste (5)', group: 'text',
    slots: [L('title', 'Milepæler'), ...times(5, () => T('milestone', 'row'))],
    geo: { sq: [[0, 0, 1, 0.14], ...rows(5, 0.16)] } },
  { id: 'list-8', name: 'Milepælsliste (8)', group: 'text',
    slots: [L('title', 'Milepæler'), ...times(8, () => T('milestone', 'row'))],
    geo: { sq: [[0, 0, 1, 0.12], ...rows(8, 0.14)] } },
];

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

/** Alle malene, i katalogrekkefølge (rekkefølgen brukes til å avgjøre likt i forslag). */
export const TEMPLATES = deepFreeze(CATALOGUE);
export const TEMPLATE_BY_ID = Object.freeze(Object.fromEntries(TEMPLATES.map((t) => [t.id, t])));
export const TEMPLATE_IDS = Object.freeze(TEMPLATES.map((t) => t.id));

/** Malene som bare kan stå først og sist, og som ikke kan flyttes, slettes eller byttes ut. */
export const FIXED_TEMPLATE_IDS = Object.freeze(['cover', 'back']);

/** Malene brukeren kan velge for en vanlig side (alt unntatt spesialsidene). */
export const PICKABLE_TEMPLATES = Object.freeze(TEMPLATES.filter((t) => t.group !== 'special'));

/** Malen med denne ID-en, eller null. */
export function templateOf(id) {
  return typeof id === 'string' && Object.hasOwn(TEMPLATE_BY_ID, id) ? TEMPLATE_BY_ID[id] : null;
}

export function isFixedTemplate(id) {
  return FIXED_TEMPLATE_IDS.includes(id);
}

/** Indeksene til plassene av én type ('photo' | 'text' | 'label'), i plassrekkefølge. */
export function slotIndexes(template, kind) {
  const out = [];
  template.slots.forEach((slot, i) => {
    if (slot.kind === kind) out.push(i);
  });
  return out;
}

/** Antall plasser per type: { photo, text, label }. */
export function slotCounts(template) {
  const counts = { photo: 0, text: 0, label: 0 };
  for (const slot of template.slots) counts[slot.kind] += 1;
  return counts;
}

/**
 * Rektanglene (brøker) malen bruker i dette formatet. Uten egen geometri gjelder den kvadratiske.
 * bare: siden har ingen bilde (isBarePage), og malen har en egen geometri for det.
 */
export function geoOf(template, format, { bare = false } = {}) {
  const geo = bare && template.bare ? template.bare : template.geo;
  return geo[format.cls] ?? geo.sq;
}

/**
 * Har siden en mal med egen geometri uten bilde (forside, barneside), og er bildeplassen
 * tom? Da står teksten midt på siden. Bestemmes av dokumentet alene, så redigereren,
 * miniatyrene og utskriften alltid er enige.
 */
export function isBarePage(page) {
  const template = templateOf(page?.template);
  if (!template?.bare) return false;
  return template.slots.some((slot, i) => slot.kind === 'photo' && !page.items?.[i]);
}

const EPS = 1e-6;
const round3 = (value) => Math.round(value * 1000) / 1000;
const asTemplate = (template) => (typeof template === 'string' ? TEMPLATE_BY_ID[template] : template);
const asFormat = (format) => (typeof format === 'string' ? formatOf(format) : format);

/**
 * Plassens rektangel på siden, i em (tre desimaler).
 *
 * Vanlige plasser ligger i innholdsboksen og får en halv «gap» på hver kant som vender
 * mot en naboplass – slik blir lufta mellom to bilder alltid én hel gap, uten at malene
 * må ta hensyn til den. Utfallende plasser følger siden og stikker 3 mm forbi hver
 * skjærekant de berører, også når boka skrives ut uten utfall (da klipper rammen):
 * utsnittet av bildet er dermed det samme på skjerm og papir, med og uten utfall.
 *
 * @param template mal (eller mal-ID)
 * @param {number} i plassindeks
 * @param format format (eller format-ID)
 * @param {'none'|'left'|'right'} side fra pageSide()
 * @param {{ bare?: boolean }} [options] bare: isBarePage(page) – geometrien uten bilde
 * @returns {{ x: number, y: number, w: number, h: number }}
 */
export function slotRect(template, i, format, side = 'none', { bare = false } = {}) {
  const tpl = asTemplate(template);
  const fmt = asFormat(format);
  const [fx, fy, fw, fh] = geoOf(tpl, fmt, { bare })[i];
  const em = emMm(fmt);
  let x;
  let y;
  let w;
  let h;
  if (tpl.slots[i].box === 'page') {
    const page = pageEm(fmt);
    const bleed = BLEED_MM / em;
    x = fx * page.w;
    y = fy * page.h;
    w = fw * page.w;
    h = fh * page.h;
    if (fx <= EPS) {
      x -= bleed;
      w += bleed;
    }
    if (fx + fw >= 1 - EPS) w += bleed;
    if (fy <= EPS) {
      y -= bleed;
      h += bleed;
    }
    if (fy + fh >= 1 - EPS) h += bleed;
  } else {
    const box = contentBox(fmt, side);
    const half = fmt.gap / em / 2;
    x = box.x + fx * box.w;
    y = box.y + fy * box.h;
    w = fw * box.w;
    h = fh * box.h;
    if (fx > EPS) {
      x += half;
      w -= half;
    }
    if (fx + fw < 1 - EPS) w -= half;
    if (fy > EPS) {
      y += half;
      h -= half;
    }
    if (fy + fh < 1 - EPS) h -= half;
  }
  return { x: round3(x), y: round3(y), w: round3(w), h: round3(h) };
}

/** Alle plassenes rektangler, i plassrekkefølge. */
export function slotRects(template, format, side = 'none', options = {}) {
  const tpl = asTemplate(template);
  return tpl.slots.map((_, i) => slotRect(tpl, i, format, side, options));
}

/** Plassens rektangel i millimeter på papiret (til oppløsningsberegning). */
export function slotRectMm(template, i, format, side = 'none') {
  const fmt = asFormat(format);
  const rect = slotRect(template, i, fmt, side);
  const em = emMm(fmt);
  return { x: rect.x * em, y: rect.y * em, w: rect.w * em, h: rect.h * em };
}

/**
 * Tekststørrelser i em, før de ganges med formatets tekstskala og temaets håndskriftfaktor.
 * Teksten prøves fra `max` og nedover til den får plass (se textLadder); `min` er
 * grensa for hva som er lesbart på trykk.
 */
export const TEXT_SIZES = deepFreeze({
  xl: { max: 6.4, min: 2.6, lineHeight: 1.18 },
  l: { max: 4.4, min: 2.0, lineHeight: 1.22 },
  m: { max: 3.2, min: 1.8, lineHeight: 1.25 },
  row: { max: 2.0, min: 1.6, lineHeight: 1.25, maxLines: 2 },
  title: { max: 9.0, min: 3.6, lineHeight: 1.05 },
  subtitle: { max: 2.8, min: 1.8, lineHeight: 1.2 },
  caption: { max: 1.5, min: 1.5, lineHeight: 1.3, maxLines: 3 },
  meta: { max: 1.25, min: 1.25, lineHeight: 1.3, maxLines: 1 },
});

/** Steget mellom to størrelser på stigen: 8 % ned for hvert trinn. */
export const LADDER_STEP = 0.92;

/** Nøkkelen i TEXT_SIZES for en tekst- eller etikettplass ('xl' … 'row', 'title', 'subtitle'). */
export function textSizeOf(slot) {
  if (slot.kind === 'text') return slot.size;
  if (slot.kind === 'label') return slot.role;
  return null;
}

const ladders = new Map();

/**
 * Størrelsene teksten kan få, fra størst til minst: max · 0,92^k så lenge det er minst
 * `min`, og til slutt `min` selv. Den samme lista hver gang (frosset), så den kan
 * brukes som nøkkel og til binærsøk.
 * @param {keyof typeof TEXT_SIZES} size
 * @returns {readonly number[]}
 */
export function textLadder(size) {
  if (ladders.has(size)) return ladders.get(size);
  const spec = TEXT_SIZES[size];
  if (!spec) return Object.freeze([]);
  const steps = [];
  for (let value = spec.max; value >= spec.min - 1e-9; value *= LADDER_STEP) steps.push(round3(value));
  if (steps[steps.length - 1] !== spec.min) steps.push(spec.min);
  const ladder = Object.freeze(steps);
  ladders.set(size, ladder);
  return ladder;
}
