// Bokdokumentet («doc») og alt som kan utledes av det.
//
// En bok er en liste med sider. En side er en mal pluss én ting (eller null) per plass
// i malen. En ting peker på et minne – og, for bilder, ett av minnets bilder – og kan
// ha tre egne valg: utsnitt, tekst og hva som vises. Ingenting annet lagres. Ubrukte
// minner, advarsler og ferdig tekst regnes ut fra doc + familiens minner hver gang, så
// de aldri kan komme i utakt med boka: et minne som rettes i tidslinja, er rettet i
// boka; et som slettes, blir en «foreldet» plass i stedet for en feil.

import { formatAge, ageAt, formatDate, yearOf } from '../dates.js';
import * as v from '../validate.js';
import { ValidationError } from '../validate.js';
import { DEFAULT_FORMAT, FORMAT_IDS, formatOf, pageSide } from './formats.js';
import { slotRectMm, templateOf } from './templates.js';
import { DEFAULT_THEME, THEME_IDS } from './themes.js';

export const SCHEMA = 1;
export const LENGTH_IDS = Object.freeze(['kort', 'middels', 'lang']);
export const DIVIDER_IDS = Object.freeze(['none', 'season', 'month']);
export const SHOW_KEYS = Object.freeze(['date', 'age', 'caption']);
export const PAGE_ID_RE = /^[a-z0-9]{6,12}$/;

export const LIMITS = Object.freeze({
  minPages: 2,
  maxPages: 200,
  minYear: 1900,
  maxYear: 2200,
  title: 80,
  caption: 300, // egen bildetekst på et bilde
  text: 2000, // egen tekst i en tekstplass
  label: 120, // tittel, undertittel
  children: 20,
  maxSeed: 2_147_483_647,
  maxZoom: 4,
});

/** Utsnittet når ingenting er valgt: litt over midten, for det er der ansiktene pleier å være. */
export const DEFAULT_CROP = Object.freeze({ x: 0.5, y: 0.4, z: 1 });

/** Zoomtrinnene til [−] og [+] i beskjæringsvinduet. */
export const ZOOM_STEPS = Object.freeze([1, 1.25, 1.5, 2, 2.5, 3, 4]);

export const DEFAULT_OPTIONS = Object.freeze({
  length: 'middels',
  dividers: 'season',
  childPages: true,
  bleed: false,
  show: Object.freeze({ date: true, age: true, caption: true }),
  seed: 1,
});

// ---------------------------------------------------------------------------------
// Validering
// ---------------------------------------------------------------------------------

function fail(field, message) {
  throw new ValidationError(field, message);
}

const round3 = (value) => Math.round(value * 1000) / 1000;
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Reglene for egen tekst, etter hva slags plass tingen står i. */
const TEXT_RULES = Object.freeze({
  photo: Object.freeze({ max: LIMITS.caption, multiline: false, label: 'Bildeteksten' }),
  text: Object.freeze({ max: LIMITS.text, multiline: true, label: 'Teksten' }),
  label: Object.freeze({ max: LIMITS.label, multiline: false, label: 'Teksten' }),
});

/**
 * Rydder en egen tekst slik den lagres i boka (samme regler i validateDoc og setText).
 * @param {'photo'|'text'|'label'} kind plassens type
 * @returns {string} kan være '' – for bilder og tekster betyr det «følg minnet»
 */
export function normalizeItemText(kind, value, field = 'text') {
  return v.text(value, field, TEXT_RULES[kind]);
}

/**
 * Et utsnitt innenfor grensene, med tre desimaler – eller undefined når det er lik
 * standardutsnittet (da lagres ingenting).
 */
export function normalizeCrop(value, field = 'crop') {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) fail(field, 'Utsnittet er ikke gyldig.');
  const read = (key, min, max) => {
    const raw = value[key] === undefined ? DEFAULT_CROP[key] : value[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) fail(field, 'Utsnittet er ikke gyldig.');
    return round3(raw);
  };
  const crop = { x: read('x', 0, 1), y: read('y', 0, 1), z: read('z', 1, LIMITS.maxZoom) };
  if (crop.x === DEFAULT_CROP.x && crop.y === DEFAULT_CROP.y && crop.z === DEFAULT_CROP.z) return undefined;
  return crop;
}

/** { date?, age?, caption? } med bare boolske verdier – eller undefined når ingenting er valgt. */
export function normalizeShow(value, field = 'show') {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) fail(field, 'Ugyldig verdi.');
  const show = {};
  for (const key of SHOW_KEYS) {
    if (value[key] === undefined || value[key] === null) continue;
    if (typeof value[key] !== 'boolean') fail(`${field}.${key}`, 'Ugyldig verdi.');
    show[key] = value[key];
  }
  return Object.keys(show).length ? show : undefined;
}

/**
 * Kontrollerer én ting mot plassen den står i, og returnerer den ryddet.
 * Formen bestemmes av plassen: bilde → { entryId, mediaId }, tekst → { entryId },
 * etikett → { text }. Egne valg (crop, text, show) følger med der de gir mening.
 */
export function normalizeItem(slot, value, field = 'item') {
  if (slot.kind === 'label') {
    if (!isPlainObject(value)) fail(field, 'Plassen mangler tekst.');
    if (value.entryId !== undefined) fail(`${field}.entryId`, 'En tittel kan ikke peke på et minne.');
    if (value.mediaId !== undefined) fail(`${field}.mediaId`, 'En tittel kan ikke inneholde et bilde.');
    if (typeof value.text !== 'string') fail(`${field}.text`, 'Plassen mangler tekst.');
    return { text: normalizeItemText('label', value.text, `${field}.text`) };
  }
  if (value === null || value === undefined) return null;
  if (!isPlainObject(value)) fail(field, 'Ugyldig innhold i plassen.');
  if (value.entryId === undefined) fail(`${field}.entryId`, 'Plassen må peke på et minne.');
  const item = { entryId: v.uuid(value.entryId, `${field}.entryId`) };
  if (slot.kind === 'photo') {
    if (value.mediaId === undefined) fail(`${field}.mediaId`, 'Plassen må peke på et bilde.');
    item.mediaId = v.uuid(value.mediaId, `${field}.mediaId`);
    const crop = normalizeCrop(value.crop, `${field}.crop`);
    if (crop) item.crop = crop;
  } else if (value.mediaId !== undefined) {
    fail(`${field}.mediaId`, 'En tekstplass kan ikke inneholde et bilde.');
  }
  const text = normalizeItemText(slot.kind, value.text, `${field}.text`);
  if (text !== '') item.text = text;
  const show = normalizeShow(value.show, `${field}.show`);
  if (show) item.show = show;
  return item;
}

/** Kontrollerer én side: ID, mal og én ting per plass. */
export function normalizePage(value, field = 'page') {
  if (!isPlainObject(value)) fail(field, 'Ugyldig side.');
  if (typeof value.id !== 'string' || !PAGE_ID_RE.test(value.id)) fail(`${field}.id`, 'Ugyldig side-ID.');
  const template = templateOf(value.template);
  if (!template) fail(`${field}.template`, 'Ukjent sidemal.');
  if (!Array.isArray(value.items) || value.items.length !== template.slots.length) {
    fail(`${field}.items`, 'Siden har feil antall plasser for malen.');
  }
  return {
    id: value.id,
    template: template.id,
    items: template.slots.map((slot, i) => normalizeItem(slot, value.items[i], `${field}.items[${i}]`)),
  };
}

/**
 * Kontrollerer sidelista: 2–200 sider, forsiden først, baksiden sist (og ingen av dem
 * andre steder), og ingen sider med samme ID.
 */
export function normalizePages(value, field = 'pages') {
  if (!Array.isArray(value)) fail(field, 'Boka mangler sider.');
  if (value.length < LIMITS.minPages) fail(field, 'Boka må ha både forside og bakside.');
  if (value.length > LIMITS.maxPages) fail(field, `Boka kan ikke ha flere enn ${LIMITS.maxPages} sider.`);
  const pages = value.map((page, i) => normalizePage(page, `${field}[${i}]`));
  const last = pages.length - 1;
  const seen = new Set();
  pages.forEach((page, i) => {
    if (i === 0 && page.template !== 'cover') fail(`${field}[0].template`, 'Første side må være forsiden.');
    if (i === last && page.template !== 'back') fail(`${field}[${i}].template`, 'Siste side må være baksiden.');
    if (i > 0 && i < last && (page.template === 'cover' || page.template === 'back')) {
      fail(`${field}[${i}].template`, 'Forsiden og baksiden kan bare stå først og sist.');
    }
    if (seen.has(page.id)) fail(`${field}[${i}].id`, 'To sider har samme ID.');
    seen.add(page.id);
  });
  return pages;
}

/** Bokas innstillinger, med standardverdier der noe mangler. */
export function normalizeOptions(value, field = 'options') {
  if (value !== undefined && value !== null && !isPlainObject(value)) fail(field, 'Ugyldige innstillinger.');
  const src = value ?? {};
  const show = src.show ?? {};
  if (!isPlainObject(show)) fail(`${field}.show`, 'Ugyldig verdi.');
  const pick = (key, allowed, label) =>
    (src[key] === undefined ? DEFAULT_OPTIONS[key] : v.oneOf(src[key], `${field}.${key}`, allowed, { label }));
  return {
    length: pick('length', LENGTH_IDS, 'Lengden'),
    dividers: pick('dividers', DIVIDER_IDS, 'Inndelingen'),
    childPages: v.boolean(src.childPages, `${field}.childPages`, DEFAULT_OPTIONS.childPages),
    bleed: v.boolean(src.bleed, `${field}.bleed`, DEFAULT_OPTIONS.bleed),
    show: {
      date: v.boolean(show.date, `${field}.show.date`, true),
      age: v.boolean(show.age, `${field}.show.age`, true),
      caption: v.boolean(show.caption, `${field}.show.caption`, true),
    },
    seed: src.seed === undefined
      ? DEFAULT_OPTIONS.seed
      : v.integer(src.seed, `${field}.seed`, { min: 0, max: LIMITS.maxSeed, label: 'Frøet' }),
  };
}

/**
 * Kontrollerer et bokdokument og returnerer det ryddet: ukjente felter fjernet,
 * standardverdier fylt inn, tall avrundet, tomme valg fjernet. Streng på struktur, men
 * ser aldri på minnene – en bok som peker på et slettet minne er fortsatt gyldig.
 * Kaster ValidationError med feltsti, f.eks. «pages[3].items[1].crop».
 */
export function validateDoc(input) {
  if (!isPlainObject(input)) fail('doc', 'Boka er ikke gyldig.');
  const schema = input.schema === undefined ? SCHEMA : input.schema;
  if (!Number.isInteger(schema) || schema < 1) fail('schema', 'Boka har et ukjent format.');
  if (schema > SCHEMA) fail('schema', 'Boka er laget i en nyere versjon av Minnebok.');
  const year = v.integer(input.year, 'year', { min: LIMITS.minYear, max: LIMITS.maxYear, label: 'Året' });
  const title = v.text(input.title === undefined || input.title === null ? String(year) : input.title, 'title', {
    min: 1,
    max: LIMITS.title,
    label: 'Tittelen',
  });
  return {
    schema: SCHEMA,
    title,
    year,
    childIds: v.uuidList(input.childIds, 'childIds', { max: LIMITS.children, label: 'Lista over barn' }),
    format: input.format === undefined ? DEFAULT_FORMAT : v.oneOf(input.format, 'format', FORMAT_IDS, { label: 'Formatet' }),
    theme: input.theme === undefined ? DEFAULT_THEME : v.oneOf(input.theme, 'theme', THEME_IDS, { label: 'Temaet' }),
    options: normalizeOptions(input.options, 'options'),
    pages: normalizePages(input.pages, 'pages'),
  };
}

/** Feltene tjeneren lagrer ved siden av dokumentet (til boklista). */
export function summarize(doc) {
  return {
    title: doc.title,
    year: doc.year,
    pageCount: doc.pages.length,
    coverMediaId: doc.pages[0]?.items[0]?.mediaId ?? null,
  };
}

/**
 * En ny, gyldig bok med tom forside og bakside. Sidene fylles av suggest() + setPages.
 * @param {{ title?: string, year: number, childIds?: string[], format?: string, theme?: string, options?: object }} fields
 */
export function newDoc({ title, year, childIds, format, theme, options } = {}) {
  const name = title === undefined || title === null || String(title).trim() === '' ? String(year) : title;
  return validateDoc({
    schema: SCHEMA,
    title: name,
    year,
    childIds,
    format,
    theme,
    options,
    pages: [
      { id: 'cover00', template: 'cover', items: [null, { text: String(name) }, { text: '' }] },
      { id: 'back000', template: 'back', items: [null, { text: String(year) }] },
    ],
  });
}

// ---------------------------------------------------------------------------------
// Sammenheng: minnene og barna boka leser fra
// ---------------------------------------------------------------------------------

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Den eneste rekkefølgen minner noen gang sorteres i: dato, så når de ble lagt inn, så ID. */
export function chrono(a, b) {
  return cmp(a.date, b.date) || cmp(a.createdAt ?? '', b.createdAt ?? '') || cmp(a.id, b.id);
}

/** Barnas faste rekkefølge: slik familien har sortert dem. */
export function childOrder(a, b) {
  return cmp(a.sort ?? 0, b.sort ?? 0) || cmp(a.createdAt ?? '', b.createdAt ?? '') || cmp(a.id, b.id);
}

/**
 * Det boka slår opp i. Bygges av klienten fra familiens barn og årets minner; slettede
 * minner er rett og slett ikke med, og plassene deres blir da «foreldet».
 * @param {object[]} entries minner slik API-et gir dem ({ id, type, date, text, note, childIds, media, favorite, createdAt })
 * @param {object[]} children barn ({ id, name, birthdate, color, archived, sort })
 * @param {number} [rev] teller klienten øker når minnene endres (til shouldComponentUpdate)
 * @param {{ unresolved?: Iterable<string> }} [options] unresolved: minner som mangler, men
 *   som ikke er bekreftet borte (de kunne ikke hentes, eller er ikke sjekket ennå). Plassene
 *   deres er ikke «slettet» – de skal verken ryddes bort eller kalles slettet.
 * @returns {{ entries: Map<string, object>, children: Map<string, object>, rev: number, unresolved: Set<string> }}
 */
export function makeCtx(entries = [], children = [], rev = 0, { unresolved = [] } = {}) {
  return {
    entries: new Map((entries ?? []).map((entry) => [entry.id, entry])),
    children: new Map((children ?? []).map((child) => [child.id, child])),
    rev,
    unresolved: new Set(unresolved ?? []),
  };
}

const entryOf = (ctx, id) => ctx?.entries?.get(id) ?? null;
const mediaOf = (entry) => (Array.isArray(entry?.media) ? entry.media : []);
const childIdsOf = (entry) => (Array.isArray(entry?.childIds) ? entry.childIds : []);

/** Hører minnet til i boka? Samme år, og – når boka gjelder bestemte barn – merket med minst ett av dem. */
export function inScope(entry, doc) {
  if (typeof entry?.date !== 'string' || yearOf(entry.date) !== doc.year) return false;
  if (doc.childIds.length === 0) return true;
  return childIdsOf(entry).some((id) => doc.childIds.includes(id));
}

/** Minnene boka kan hente fra, i kronologisk rekkefølge. */
export function scopeEntries(doc, ctx) {
  const out = [];
  for (const entry of ctx?.entries?.values() ?? []) if (inScope(entry, doc)) out.push(entry);
  return out.sort(chrono);
}

/** Barna minnet er merket med og som fortsatt finnes, i familiens rekkefølge. */
export function childrenOf(entry, ctx) {
  const kids = [];
  for (const id of childIdsOf(entry)) {
    const child = ctx?.children?.get(id);
    if (child && !kids.includes(child)) kids.push(child);
  }
  return kids.sort(childOrder);
}

// ---------------------------------------------------------------------------------
// Det som vises i en plass
// ---------------------------------------------------------------------------------

/** Hva som vises for denne tingen: egne valg først, ellers bokas innstilling. */
export function showOf(doc, item) {
  const own = item?.show ?? {};
  const book = doc.options.show;
  return { date: own.date ?? book.date, age: own.age ?? book.age, caption: own.caption ?? book.caption };
}

/** Tingens utsnitt, eller standardutsnittet. */
export function cropOf(item) {
  return item?.crop ?? DEFAULT_CROP;
}

/** «Emma», «Emma og Noah», «Emma, Noah og Ola». */
function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} og ${names[names.length - 1]}`;
}

/**
 * Linja under et minne: hvem, hvor gammel og når – «Emma, 3 år 2 mnd · 12. mai».
 * Med alder av: bare navn, og bare på sitater og milepæler (under et bilde ser man hvem
 * det er). Flere enn tre barn: bare navn, ellers blir linja en oppramsing. Barn som er
 * slettet hoppes over, og alder før fødselen utelates.
 * @param {{ date: boolean, age: boolean }} show
 */
export function metaLine(entry, ctx, show) {
  const kids = childrenOf(entry, ctx);
  const parts = [];
  let who = '';
  if (show?.age) {
    const age = (child) => formatAge(ageAt(child.birthdate, entry.date));
    if (kids.length === 1) {
      who = age(kids[0]) ? `${kids[0].name}, ${age(kids[0])}` : kids[0].name;
    } else if (kids.length <= 3) {
      who = joinNames(kids.map((child) => (age(child) ? `${child.name} (${age(child)})` : child.name)));
    } else {
      who = joinNames(kids.map((child) => child.name));
    }
  } else if (entry.type !== 'photo') {
    who = joinNames(kids.map((child) => child.name));
  }
  if (who) parts.push(who);
  if (show?.date) {
    const date = formatDate(entry.date, 'short');
    if (date) parts.push(date);
  }
  return parts.join(' · ');
}

const OPENING_QUOTES = '«»"“”„\'‘’‹›';

/**
 * Sitatet slik det settes: i «anførselstegn», med mindre teksten allerede begynner med
 * et. Trygg å kalle to ganger.
 */
export function quoteText(text) {
  const value = String(text ?? '');
  if (value === '' || OPENING_QUOTES.includes(value[0])) return value;
  return `«${value}»`;
}

/**
 * Alt page-view trenger for å tegne én plass. Tegnekoden ser bare på `state`, så et
 * slettet minne, et fjernet bilde eller et slettet barn aldri kan velte en side.
 *
 *   { state: 'empty', kind, role? }                       tom plass (null), tom etikett eller minne uten tekst
 *   { state: 'stale', kind, reason: 'entry' | 'media' | 'unresolved' }
 *                                                         minnet er borte / bildet hører ikke lenger til
 *                                                         minnet / minnet mangler, men er ikke bekreftet borte
 *   { state: 'ok', kind: 'photo', entry, media, crop, caption, meta, show }
 *   { state: 'ok', kind: 'text', type, size, main, note, meta, childColor, entry, show }
 *   { state: 'ok', kind: 'label', role, text }
 *
 * caption og meta er '' når de ikke skal vises: på utfallende bilder, og når en
 * tekstplass på samme side viser det samme minnet (teksten skal ikke stå to ganger).
 * `main` er teksten uten anførselstegn – se quoteText().
 */
export function resolveSlot(doc, page, i, ctx) {
  const template = templateOf(page?.template);
  const slot = template?.slots[i];
  if (!slot) return { state: 'empty', kind: null };
  const item = page.items?.[i] ?? null;

  if (slot.kind === 'label') {
    const text = typeof item?.text === 'string' ? item.text : '';
    if (text === '') return { state: 'empty', kind: 'label', role: slot.role };
    return { state: 'ok', kind: 'label', role: slot.role, text };
  }

  if (item === null) return { state: 'empty', kind: slot.kind };
  const entry = entryOf(ctx, item.entryId);
  if (!entry) return { state: 'stale', kind: slot.kind, reason: ctx?.unresolved?.has(item.entryId) ? 'unresolved' : 'entry' };
  const show = showOf(doc, item);

  if (slot.kind === 'photo') {
    const media = mediaOf(entry).find((m) => m.id === item.mediaId);
    if (!media) return { state: 'stale', kind: 'photo', reason: 'media' };
    const sameEntryAsText = template.slots.some(
      (other, j) => other.kind === 'text' && page.items[j] && page.items[j].entryId === item.entryId,
    );
    const strip = slot.box !== 'page' && !sameEntryAsText;
    return {
      state: 'ok',
      kind: 'photo',
      entry,
      media,
      crop: cropOf(item),
      caption: strip && show.caption ? (item.text ?? entry.text ?? '') : '',
      meta: strip ? metaLine(entry, ctx, show) : '',
      show,
    };
  }

  const main = item.text ?? entry.text ?? '';
  if (main === '') return { state: 'empty', kind: 'text' };
  const kids = childrenOf(entry, ctx);
  return {
    state: 'ok',
    kind: 'text',
    type: entry.type,
    size: slot.size,
    main,
    note: show.caption ? (entry.note ?? '') : '',
    meta: metaLine(entry, ctx, show),
    childColor: kids[0]?.color ?? null,
    entry,
    show,
  };
}

// ---------------------------------------------------------------------------------
// Bilder: utsnitt, oppløsning og hvilken størrelse som lastes
// ---------------------------------------------------------------------------------

/**
 * Hvilken del av bildet som synes, som brøker av bildet: { x0, y0, x1, y1 }.
 * Dette er den rene tvillingen til CSS-en (object-fit: cover; object-position og
 * transform-origin i brennpunktet; transform: scale(z)). Brennpunktet tegnes på samme
 * relative sted i boksen som i bildet, og er derfor alltid synlig; boksen er alltid helt
 * dekket; og utsnittet gir mening i enhver boksform – så en ting kan flyttes mellom
 * plasser, maler og formater uten at noe må regnes om.
 * @param {number} iw bildets bredde   @param {number} ih bildets høyde
 * @param {number} bw boksens bredde   @param {number} bh boksens høyde (samme enhet som hverandre)
 * @param {{ x: number, y: number, z: number }} [crop]
 */
export function cropWindow(iw, ih, bw, bh, crop = DEFAULT_CROP) {
  const { x, y, z } = crop;
  const scale = Math.max(bw / iw, bh / ih);
  const vw = Math.min(1, bw / (iw * scale) / z);
  const vh = Math.min(1, bh / (ih * scale) / z);
  const x0 = x * (1 - vw);
  const y0 = y * (1 - vh);
  return { x0, y0, x1: x0 + vw, y1: y0 + vh };
}

const percent = (fraction) => `${Math.round(fraction * 1000) / 10}%`;

/** Stilene som gir utsnittet på <img class="mb-photo__img"> (settes via CSSOM). */
export function cropStyle(crop = DEFAULT_CROP) {
  const position = `${percent(crop.x)} ${percent(crop.y)}`;
  return {
    objectPosition: position,
    transformOrigin: position,
    transform: crop.z === 1 ? 'none' : `scale(${crop.z})`,
  };
}

/**
 * Oppløsningen bildet får på papiret (piksler per tomme) når det fyller en boks på
 * bwMm × bhMm med zoom z. 0 når bildets mål er ukjent.
 */
export function effectivePpi(iw, ih, bwMm, bhMm, z = 1) {
  if (!(iw > 0) || !(ih > 0) || !(bwMm > 0) || !(bhMm > 0)) return 0;
  return 25.4 / (Math.max(bwMm / iw, bhMm / ih) * z);
}

/** Under dette er et bilde merkbart uskarpt på trykk (advarsel) … */
export const LOW_RES_WARN_PPI = 150;
/** … og under dette er det tydelig kornete (feil). */
export const LOW_RES_ERROR_PPI = 100;
/** Utskriften laster den minste bildestørrelsen som gir minst dette. */
export const PRINT_PPI = 220;

export const VARIANTS = Object.freeze(['thumb', 'medium', 'full']);
/** Lengste kant i piksler. «full» er bildet slik det ble lastet opp. */
export const VARIANT_EDGE = Object.freeze({ thumb: 480, medium: 1600 });

/** Hvor stor en størrelse er i forhold til «full» (høyst 1: ingen størrelse er oppskalert). */
export function variantScale(media, variant) {
  const long = Math.max(media?.width ?? 0, media?.height ?? 0);
  if (!(long > 0) || variant === 'full') return 1;
  return Math.min(1, VARIANT_EDGE[variant] / long);
}

/**
 * Hvilken bildestørrelse som skal lastes.
 *   'thumb': alltid thumb (miniatyrer, oversikt, malforslag, ubrukte).
 *   'edit':  thumb eller medium – den minste som har minst 80 % av pikslene skjermen
 *            trenger. Aldri full: mobildata og minne.  box = { w, h } i CSS-piksler på
 *            skjermen (etter skalering), dpr = devicePixelRatio.
 *   'print': den minste som gir minst 220 ppi i plassen, ellers full.  box = { w, h } i mm.
 * @param {'thumb'|'edit'|'print'} mode
 * @param {{ width: number, height: number }} media
 * @param {{ w: number, h: number, z?: number, dpr?: number }} [box]
 * @returns {'thumb'|'medium'|'full'}
 */
export function chooseVariant(mode, media, box = {}) {
  if (mode === 'thumb') return 'thumb';
  const iw = media?.width;
  const ih = media?.height;
  const known = iw > 0 && ih > 0 && box.w > 0 && box.h > 0;
  const z = box.z > 0 ? box.z : 1;
  if (mode === 'print') {
    if (!known) return 'full';
    const ppi = effectivePpi(iw, ih, box.w, box.h, z);
    for (const variant of ['thumb', 'medium']) {
      if (ppi * variantScale(media, variant) >= PRINT_PPI) return variant;
    }
    return 'full';
  }
  if (!known) return 'medium';
  const needed = Math.max(box.w, (box.h * iw) / ih) * z * (box.dpr > 0 ? box.dpr : 1);
  return iw * variantScale(media, 'thumb') >= 0.8 * needed ? 'thumb' : 'medium';
}

// ---------------------------------------------------------------------------------
// Utledet: hva boka bruker, hva som er ubrukt, og hva som bør ses på før utskrift
// ---------------------------------------------------------------------------------

/** Indeksen til siden med denne ID-en, eller -1. */
export function pageIndex(doc, pageId) {
  return doc.pages.findIndex((page) => page.id === pageId);
}

/**
 * Hva boka peker på. Et bilde er brukt når en ting har bildets ID; et sitat eller en
 * milepæl er brukt når en TEKSTplass har minnets ID (bildene til et sitat kan altså
 * være brukt uten at sitatet er det).
 * @returns {{ media: Set<string>, texts: Set<string> }}
 */
export function usedRefs(doc) {
  const media = new Set();
  const texts = new Set();
  for (const page of doc.pages) {
    const template = templateOf(page.template);
    if (!template) continue;
    template.slots.forEach((slot, i) => {
      const item = page.items[i];
      if (!item) return;
      if (slot.kind === 'photo' && item.mediaId) media.add(item.mediaId);
      if (slot.kind === 'text' && item.entryId) texts.add(item.entryId);
    });
  }
  return { media, texts };
}

/** Er dette et sitat eller en milepæl med tekst – altså noe som kan stå i en tekstplass? */
export function isTextEntry(entry) {
  return (entry?.type === 'quote' || entry?.type === 'milestone') && typeof entry.text === 'string' && entry.text !== '';
}

/**
 * Ubrukte minner: alt boka kunne inneholdt (samme år og barn som forslaget) minus det
 * den peker på, i kronologisk rekkefølge. Lista lagres aldri – nye minner dukker opp av
 * seg selv, slettede forsvinner, og ingen redigering kan gjøre den feil.
 * @returns {{ photos: { entryId: string, mediaId: string }[], texts: { entryId: string }[] }}
 */
export function trayUnits(doc, ctx) {
  const used = usedRefs(doc);
  const photos = [];
  const texts = [];
  for (const entry of scopeEntries(doc, ctx)) {
    if (isTextEntry(entry) && !used.texts.has(entry.id)) texts.push({ entryId: entry.id });
    for (const media of mediaOf(entry)) {
      if (media?.id && !used.media.has(media.id)) photos.push({ entryId: entry.id, mediaId: media.id });
    }
  }
  return { photos, texts };
}

/**
 * Adressene til alle ting som peker på noe som ikke finnes lenger: [{ pageId, slot }].
 * Et minne som bare ikke kunne hentes (nettet), er ikke med: det skal aldri ryddes bort.
 */
export function findStale(doc, ctx) {
  const out = [];
  for (const page of doc.pages) {
    page.items.forEach((item, slot) => {
      if (!item) return;
      const r = resolveSlot(doc, page, slot, ctx);
      if (r.state === 'stale' && r.reason !== 'unresolved') out.push({ pageId: page.id, slot });
    });
  }
  return out;
}

export const LINT_SEVERITY = Object.freeze({
  stale: 'error',
  unresolved: 'error',
  moved: 'warn',
  'no-photo': 'info', // 'warn' når boka har bilder å velge mellom
  'low-res': 'warn', // 'error' under 100 ppi
  'text-overflow': 'warn', // meldes av tegnekoden, som er den som måler tekst
  'empty-slot': 'info',
  'empty-page': 'info',
  duplicate: 'info',
  'odd-pages': 'warn',
});

/** Teksten brukeren ser for en advarsel fra lint() (eller { code: 'text-overflow' } fra tegnekoden). */
export function lintMessage(warning) {
  switch (warning?.code) {
    case 'stale':
      return 'Minnet er slettet.';
    case 'unresolved':
      return 'Fikk ikke hentet minnet. Sjekk at du er på nett.';
    case 'moved':
      return `Minnet er flyttet til ${warning.year}.`;
    case 'low-res':
      return `Bildet kan bli uskarpt i denne størrelsen (ca. ${warning.ppi} ppi). Velg en mindre plass eller zoom ut.`;
    case 'text-overflow':
      return 'Teksten får ikke plass. Kort den ned eller velg en mal med større tekstfelt.';
    case 'empty-slot':
      return 'Tom plass – blir blank i boka.';
    case 'no-photo':
      return warning.template === 'child'
        ? 'Barnesiden har ikke bilde, så navnet står alene midt på siden. Legg til et bilde om du vil.'
        : 'Forsiden har ikke bilde, så tittelen står alene midt på siden. Legg til et bilde om du vil.';
    case 'empty-page':
      return 'Tom side – blir blank i boka.';
    case 'duplicate':
      return `Bildet brukes også på side ${warning.otherPage + 1}.`;
    case 'odd-pages':
      return 'Boka har et oddetall sider. Legg til eller fjern en side før utskrift.';
    default:
      return '';
  }
}

// Forsiden, baksiden og barnesidene låner med vilje bilder som også står inne i boka.
const DUPLICATE_EXEMPT = ['cover', 'back', 'child'];

/**
 * Ting som bør ses på før utskrift. Ingenting her stopper utskriften.
 * Hver advarsel: { code, severity, message, page?, pageId?, slot?, … } der `page` er
 * sidens indeks (0-basert). Ekstra felter: stale → reason; low-res → ppi; moved → year
 * (minnet har fått dato i et annet år enn boka); duplicate → otherPage, otherPageId. Bokas
 * egne advarsler kommer først, så side for side.
 */
export function lint(doc, ctx) {
  const out = [];
  const add = (code, extra = {}, severity = LINT_SEVERITY[code]) => {
    const warning = { code, severity, ...extra };
    warning.message = lintMessage(warning);
    out.push(warning);
  };
  const count = doc.pages.length;
  if (count % 2 === 1) add('odd-pages');

  // Samme bilde på flere sider: finn alle forekomstene først.
  const occurrences = new Map();
  doc.pages.forEach((page, index) => {
    if (DUPLICATE_EXEMPT.includes(page.template)) return;
    page.items.forEach((item, slot) => {
      if (!item?.mediaId) return;
      if (!occurrences.has(item.mediaId)) occurrences.set(item.mediaId, []);
      occurrences.get(item.mediaId).push({ index, pageId: page.id, slot });
    });
  });

  const format = formatOf(doc.format);
  // Forsiden og barnesidene kan stå uten bilde (teksten flyttes til midten). Har boka bilder
  // å velge mellom, er det verdt et spørsmål; har familien bare sitater, er det ikke noe å rette.
  const hasPhotos = scopeEntries(doc, ctx).some((entry) => mediaOf(entry).length > 0);
  doc.pages.forEach((page, index) => {
    const template = templateOf(page.template);
    if (!template || template.id === 'blank') return;
    const at = { page: index, pageId: page.id };
    const side = pageSide(index, count);
    const resolved = template.slots.map((_, slot) => resolveSlot(doc, page, slot, ctx));
    if (resolved.every((r) => r.state === 'empty')) {
      add('empty-page', at);
      return;
    }
    template.slots.forEach((slotDef, slot) => {
      const r = resolved[slot];
      if (r.state === 'stale') {
        add(r.reason === 'unresolved' ? 'unresolved' : 'stale', { ...at, slot, reason: r.reason });
      } else if (r.state === 'empty' && slotDef.kind === 'photo' && template.bare) {
        add('no-photo', { ...at, slot, template: template.id }, hasPhotos ? 'warn' : 'info');
      } else if (r.state === 'empty' && slotDef.kind !== 'label') {
        add('empty-slot', { ...at, slot });
      }
      // Minnet har fått en dato i et annet år (en skrivefeil rettet i tidslinja). Det er
      // ikke slettet, men hører kanskje ikke hjemme i boka lenger: brukeren bestemmer.
      if (r.state === 'ok' && r.entry && typeof r.entry.date === 'string' && yearOf(r.entry.date) !== doc.year) {
        add('moved', { ...at, slot, year: yearOf(r.entry.date) });
      }
      if (r.state === 'ok' && r.kind === 'photo' && format) {
        const box = slotRectMm(template, slot, format, side);
        const ppi = effectivePpi(r.media.width, r.media.height, box.w, box.h, r.crop.z);
        if (ppi > 0 && ppi < LOW_RES_WARN_PPI) {
          add('low-res', { ...at, slot, ppi: Math.round(ppi) }, ppi < LOW_RES_ERROR_PPI ? 'error' : 'warn');
        }
      }
      const item = page.items[slot];
      const twins = item?.mediaId && !DUPLICATE_EXEMPT.includes(page.template) ? occurrences.get(item.mediaId) : null;
      if (twins && twins.length > 1) {
        const other = twins.find((o) => o.pageId !== page.id) ?? twins.find((o) => o.slot !== slot);
        add('duplicate', { ...at, slot, otherPage: other.index, otherPageId: other.pageId });
      }
    });
  });
  return out;
}
