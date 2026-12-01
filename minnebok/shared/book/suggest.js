// Forslag til bok: velger ut minner og legger dem på sider.
//
// Tanken bak rekkefølgen av valg:
//   1. Boka skal holde seg innenfor sidetallet brukeren har bedt om. Er året for stort,
//      tynnes det – like stor andel av bilder, sitater og milepæler, favoritter sist, og
//      hver måned beholder alltid sine tre beste, så ingen del av året forsvinner.
//   2. Blant oppsettene som får plass, velges det luftigste som fyller boka: heller
//      store bilder på mange sider enn frimerker på få.
//   3. Alt er forutsigbart. Samme minner + samme frø gir nøyaktig samme bok, på tjener
//      og i nettleser, uansett hvilken rekkefølge minnene kom i. Tilfeldigheten kommer
//      bare fra frøet, og hver måned trekker fra sin egen strøm: et nytt minne i mars
//      stokker ikke om oktober.

import { formatDate, monthName, parseIsoDate } from '../dates.js';
import { DEFAULT_FORMAT, formatOf } from './formats.js';
import { childOrder, chrono, isTextEntry, normalizeItemText, pageIndex, scopeEntries } from './model.js';
import { PICKABLE_TEMPLATES, slotCounts, slotIndexes, slotRectMm, TEMPLATE_BY_ID, templateOf } from './templates.js';

export { chrono };

/** Sidetall (med forside og bakside) for hver lengde: [minst, høyst]. */
export const LENGTHS = Object.freeze({ kort: [20, 32], middels: [36, 60], lang: [64, 120] });
/** «Luftighet»: 1 er normalt, under 1 er tettere, over 1 er færre ting per side. */
export const LAMBDAS = Object.freeze([0.65, 0.8, 1, 1.25, 1.6, 2, 3]);
export const MAX_PHOTOS_PER_ENTRY = 8;
export const KEEP_PER_MONTH = 3;
/** Kuttes mer enn dette av bildene i snitt, deles gruppa heller på to sider. */
export const MAX_LOSS = 0.34;
/** Et sitat lengre enn dette får en side for seg selv. */
export const LONG_QUOTE = 280;
/** Sider per enhet når alt pakkes tett – brukes til et første, grovt kutt. */
export const DENSE_COST = Object.freeze({ photo: 1 / 3.2, quote: 1 / 4, milestone: 1 / 8 });
/** Mindre tall = tynnes senere. Milepæler er få og viktige; sitater er det boka huskes for. */
export const KIND_FACTOR = Object.freeze({ photo: 1, quote: 0.8, milestone: 0.5 });
// Desember er sin egen del: ellers ville «Vinter» stått både først og sist i boka.
export const SEASONS = Object.freeze([
  ['Vinter', [1, 2]], ['Vår', [3, 4, 5]], ['Sommer', [6, 7, 8]], ['Høst', [9, 10, 11]], ['Desember', [12]],
]);

const P1_FULL_MAX_LOSS = 0.2;
const P1_FULL_MIN_PPI = 150;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** FNV-1a, 32 bit, over UTF-16-kodeenhetene. */
export function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Liten, rask tilfeldighetsgenerator med frø → funksjon som gir tall i [0, 1). */
export function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Hvert minne får sitt eget «terningkast», uavhengig av alle andre minner: da endrer
// ikke et nytt minne hvilke av de gamle som blir med.
const jitter = (seed, key) => hash32(`${seed}:${key}`) / 4294967296;

/** Hvor stor del av bildet som kuttes bort når et bilde med format a fyller en plass med format b. */
export function cropLoss(a, b) {
  return 1 - Math.min(a / b, b / a);
}

/** Hva en luftighet betyr i praksis. */
export function plan(lambda) {
  return {
    lambda,
    k: clamp(2.2 / lambda, 1, 4.5), // bilder per bildeside i snitt
    qPer: lambda <= 0.65 ? 4 : lambda <= 1 ? 3 : lambda <= 1.6 ? 2 : 1, // sitater per side
    mPer: lambda <= 0.8 ? 8 : lambda <= 1.6 ? 5 : lambda <= 2 ? 3 : 1, // milepæler per side
    soloFav: lambda >= 0.8, // favoritter får en side for seg selv
    feature: lambda >= 1, // hvert sitat med bilde får egen side
  };
}

/**
 * Veiviserens forhåndsvalg ut fra hvor mye året inneholder: små år blir korte bøker
 * uten skilleark (ellers blir en tredel av boka skillesider).
 * @param {number} unitCount fra countUnits()
 * @returns {{ length: 'kort'|'middels'|'lang', dividers: 'none'|'season'|'month' }}
 */
export function defaultOptions(unitCount) {
  const length = unitCount <= 60 ? 'kort' : unitCount <= 220 ? 'middels' : 'lang';
  return { length, dividers: { kort: 'none', middels: 'season', lang: 'month' }[length] };
}

// ---------------------------------------------------------------------------------
// Enheter: det som opptar en plass
// ---------------------------------------------------------------------------------

const monthOf = (iso) => Number(iso.slice(5, 7));
const usableMedia = (entry) =>
  (Array.isArray(entry.media) ? entry.media : []).filter((m) => m && m.width > 0 && m.height > 0).slice(0, MAX_PHOTOS_PER_ENTRY);

function buildUnits(scope, seed) {
  const units = [];
  for (const entry of scope) {
    const fav = entry.favorite ? 100 : 0;
    const base = { entry, date: entry.date, createdAt: entry.createdAt ?? '', month: monthOf(entry.date), fav: Boolean(entry.favorite) };
    if (isTextEntry(entry)) {
      units.push({ ...base, kind: entry.type, id: entry.id, index: -1, prio: fav + 40 * jitter(seed, entry.id) });
    }
    usableMedia(entry).forEach((media, index) => {
      units.push({
        ...base,
        kind: 'photo',
        id: `${entry.id}/${media.id}`,
        media,
        index,
        aspect: media.width / media.height,
        width: media.width,
        // Favoritter først; så minnets første bilder, bilder med tekst, milepælsbilder;
        // små bilder (som blir uskarpe på trykk) bakerst.
        prio: fav - 8 * index + (entry.text ? 6 : 0) + (entry.type === 'milestone' ? 30 : 0)
          - (Math.max(media.width, media.height) < 1200 ? 25 : 0) + 40 * jitter(seed, media.id),
      });
    });
  }
  return units;
}

// Minnets tekst kommer før bildene, og bildene i minnets egen rekkefølge.
const unitChrono = (a, b) => chrono(a.entry, b.entry) || a.index - b.index;

/**
 * Antall enheter (bilder + sitater + milepæler) boka kan velge blant. Til veiviseren:
 * defaultOptions(countUnits(doc, ctx)).
 */
export function countUnits(doc, ctx) {
  let n = 0;
  for (const entry of scopeEntries(doc, ctx)) n += (isTextEntry(entry) ? 1 : 0) + usableMedia(entry).length;
  return n;
}

// ---------------------------------------------------------------------------------
// Hvilket bilde i hvilken plass
// ---------------------------------------------------------------------------------

const slotCache = new Map();

/** Bildeplassene i en mal slik forslaget ser dem: form, areal og størrelse på papir. */
function photoSlotsOf(template, format) {
  const key = `${template.id}|${format.id}`;
  let slots = slotCache.get(key);
  if (!slots) {
    slots = slotIndexes(template, 'photo').map((index) => {
      // Plassen er like stor på venstre- og høyreside; 'left' er bare et fast valg.
      const mm = slotRectMm(template, index, format, 'left');
      return { index, aspect: mm.w / mm.h, area: mm.w * mm.h, hero: Boolean(template.slots[index].hero), wMm: mm.w, hMm: mm.h };
    });
    slotCache.set(key, slots);
  }
  return slots;
}

const PHOTO_TEMPLATES = PICKABLE_TEMPLATES.filter((t) => t.group === 'photo' && t.id !== 'p1-full');

/** Oppløsning på papir (ppi) når bildet fyller plassen uten zoom. Ukjent bredde regnes som god nok. */
function ppiIn(photo, slot) {
  if (!(photo.width > 0)) return Infinity;
  return photo.width / (Math.max(slot.wMm, slot.hMm * photo.aspect) / 25.4);
}

/**
 * Fordeler bilder på en mals bildeplasser uten å prøve alle rekkefølger: bredeste bilde
 * i bredeste plass, og like former beholder leserekkefølgen. En favoritt flyttes til
 * den største plassen når det koster lite ekstra beskjæring.
 *
 * Har malen flere plasser enn det er bilder, fylles de første plassene; har den færre,
 * brukes de første bildene.
 *
 * @param template mal (eller mal-ID)
 * @param {{ aspect: number, fav?: boolean, width?: number }[]} photos i leserekkefølge
 * @param format format (eller format-ID)
 * @returns {{ order: number[], loss: number, lowRes: number }}
 *   order[k] = indeksen (i photos) til bildet som havner i malens k-te bildeplass;
 *   loss = snitt av cropLoss over de fylte plassene; lowRes = andelen under 100 ppi.
 */
export function assign(template, photos, format) {
  const tpl = typeof template === 'string' ? TEMPLATE_BY_ID[template] : template;
  const fmt = typeof format === 'string' ? formatOf(format) : format;
  const slots = photoSlotsOf(tpl, fmt);
  const n = Math.min(slots.length, photos.length);
  if (n === 0) return { order: [], loss: 0, lowRes: 0 };

  const byAspect = (list) => list.map((item, i) => ({ item, i })).sort((a, b) => a.item.aspect - b.item.aspect || a.i - b.i);
  const sortedPhotos = byAspect(photos.slice(0, n));
  const sortedSlots = byAspect(slots.slice(0, n));
  const order = new Array(n);
  sortedSlots.forEach((slot, j) => {
    order[slot.i] = sortedPhotos[j].i;
  });

  let big = 0;
  for (let k = 1; k < n; k++) if (slots[k].area > slots[big].area) big = k;
  const favAt = order.findIndex((i) => photos[i].fav);
  if (favAt >= 0 && !photos[order[big]].fav && slots[big].area > slots[favAt].area * 1.3) {
    const loss = (k, i) => cropLoss(photos[i].aspect, slots[k].aspect);
    const before = loss(big, order[big]) + loss(favAt, order[favAt]);
    const after = loss(big, order[favAt]) + loss(favAt, order[big]);
    if (after - before < 0.15) [order[big], order[favAt]] = [order[favAt], order[big]];
  }

  let loss = 0;
  let low = 0;
  order.forEach((i, k) => {
    loss += cropLoss(photos[i].aspect, slots[k].aspect);
    if (ppiIn(photos[i], slots[k]) < 100) low += 1;
  });
  return { order, loss: loss / n, lowRes: low / n };
}

function choosePhotoTemplate(photos, env, rng) {
  const { format, variety } = env;
  const n = photos.length;
  if (n === 1 && photos[0].fav && variety.prev1 !== 'p1-full') {
    // En favoritt alene kan få hele siden – hvis bildet tåler det.
    const full = TEMPLATE_BY_ID['p1-full'];
    const a = assign(full, photos, format);
    if (a.loss <= P1_FULL_MAX_LOSS && ppiIn(photos[0], photoSlotsOf(full, format)[0]) >= P1_FULL_MIN_PPI) {
      return { template: full, ...a };
    }
  }
  let best = null;
  for (const template of PHOTO_TEMPLATES) {
    if (photoSlotsOf(template, format).length !== n) continue;
    const a = assign(template, photos, format);
    const score = a.loss
      + (template.id === variety.prev1 ? 0.1 : 0) + (template.id === variety.prev2 ? 0.05 : 0) // ikke samme mal side etter side
      + 0.15 * a.lowRes
      + 0.02 * rng();
    if (!best || score < best.score) best = { template, score, ...a };
  }
  return best;
}

const photoItem = (unit) => ({ entryId: unit.entry.id, mediaId: unit.media.id });

function photoPages(photos, env, rng, out) {
  const best = choosePhotoTemplate(photos, env, rng);
  if (photos.length >= 2 && best.loss > MAX_LOSS) {
    // Ingen mal passer denne blandingen av former: del gruppa i to.
    const half = Math.ceil(photos.length / 2);
    photoPages(photos.slice(0, half), env, rng, out);
    photoPages(photos.slice(half), env, rng, out);
    return;
  }
  const items = best.template.slots.map(() => null);
  photoSlotsOf(best.template, env.format).forEach((slot, k) => {
    const unit = photos[best.order[k]];
    items[slot.index] = env.captionOff.has(unit.entry.id) ? { ...photoItem(unit), show: { caption: false } } : photoItem(unit);
  });
  env.variety.prev2 = env.variety.prev1;
  env.variety.prev1 = best.template.id;
  out.push({ template: best.template.id, items });
}

// ---------------------------------------------------------------------------------
// Én måned → sider
// ---------------------------------------------------------------------------------

/** ⌈n/per⌉ biter som er så like store som mulig, de største først (7 med 3 per → 3, 2, 2). */
function evenChunks(list, per) {
  const n = list.length;
  if (n === 0) return [];
  const count = Math.ceil(n / per);
  const out = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const size = Math.floor(n / count) + (i < n % count ? 1 : 0);
    out.push(list.slice(at, at + size));
    at += size;
  }
  return out;
}

function chunkTexts(list, per, soloFav) {
  const out = [];
  let run = [];
  const flush = () => {
    out.push(...evenChunks(run, per));
    run = [];
  };
  for (const unit of list) {
    const alone = (soloFav && unit.fav) || (unit.kind === 'quote' && unit.entry.text.length > LONG_QUOTE);
    if (alone) {
      flush();
      out.push([unit]);
    } else {
      run.push(unit);
    }
  }
  flush();
  return out;
}

function groupPhotos(stream, pl, rng) {
  const groups = [];
  let group = [];
  let previous = 0;
  const nextTarget = () => {
    const base = Math.floor(pl.k);
    let t = base + (rng() < pl.k - base ? 1 : 0); // snittet blir pl.k
    if (t === previous && t > 1 && rng() < 0.35) t += rng() < 0.5 ? -1 : 1; // litt variasjon
    t = clamp(t, 1, 6);
    previous = t;
    return t;
  };
  let target = nextTarget();
  const flush = () => {
    if (group.length === 0) return;
    groups.push(group);
    group = [];
    target = nextTarget();
  };
  for (const unit of stream) {
    if (unit.fav && pl.soloFav) {
      flush();
      groups.push([unit]);
      continue;
    }
    const last = group[group.length - 1];
    // Bryt helst mellom to dager: bilder fra samme dag hører sammen.
    if (group.length >= target || (last && last.date !== unit.date && group.length >= Math.max(1, target - 1))) flush();
    group.push(unit);
  }
  flush();
  return groups;
}

const BLOCK_ORDER = { milestones: 0, feature: 1, photos: 2, quotes: 3 };

function paginateMonth(units, pl, env, rng) {
  const blocks = [];
  const firstPhoto = new Map();
  for (const unit of units) {
    if (unit.kind !== 'photo') continue;
    const current = firstPhoto.get(unit.entry.id);
    if (!current || unit.index < current.index) firstPhoto.set(unit.entry.id, unit);
  }

  // Et sitat eller en milepæl med bilde får en side sammen med bildet når det er plass
  // til det. Uansett står teksten i en tekstplass, så minnets bilder ellers i boka skal
  // ikke gjenta den som bildetekst.
  const featured = new Set();
  for (const unit of units) {
    if (unit.kind === 'photo') continue;
    env.captionOff.add(unit.entry.id);
    const photo = firstPhoto.get(unit.entry.id);
    if (photo && (unit.fav || unit.kind === 'milestone' || pl.feature)) {
      featured.add(unit.id).add(photo.id);
      blocks.push({ type: 'feature', anchor: unit, unit, photo });
    }
  }

  const rest = units.filter((unit) => !featured.has(unit.id));
  for (const group of groupPhotos(rest.filter((u) => u.kind === 'photo'), pl, rng)) {
    blocks.push({ type: 'photos', anchor: group[0], group });
  }
  for (const group of chunkTexts(rest.filter((u) => u.kind === 'quote'), pl.qPer, pl.soloFav)) {
    blocks.push({ type: 'quotes', anchor: group[0], group });
  }
  for (const group of chunkTexts(rest.filter((u) => u.kind === 'milestone'), pl.mPer, pl.soloFav)) {
    blocks.push({ type: 'milestones', anchor: group[0], group });
  }
  // Kronologisk: en blokk står der det første minnet i den hører hjemme.
  blocks.sort((a, b) => unitChrono(a.anchor, b.anchor) || BLOCK_ORDER[a.type] - BLOCK_ORDER[b.type]);

  const pages = [];
  for (const block of blocks) {
    if (block.type === 'photos') {
      photoPages(block.group, env, rng, pages);
    } else if (block.type === 'feature') {
      let template = 'ms';
      if (block.unit.kind !== 'milestone') {
        const lossIn = (id) => cropLoss(block.photo.aspect, photoSlotsOf(TEMPLATE_BY_ID[id], env.format)[0].aspect);
        template = lossIn('pt-p') < lossIn('pt-l') ? 'pt-p' : 'pt-l';
      }
      pages.push({ template, items: [photoItem(block.photo), { entryId: block.unit.entry.id }] });
    } else {
      const texts = block.group.map((unit) => ({ entryId: unit.entry.id }));
      const n = texts.length;
      if (block.type === 'milestones' && n >= 4) {
        const template = n <= 5 ? 'list-5' : 'list-8';
        const rows = n <= 5 ? 5 : 8;
        pages.push({ template, items: [{ text: 'Milepæler' }, ...texts, ...new Array(rows - n).fill(null)] });
      } else {
        pages.push({ template: `t${n}`, items: texts });
      }
    }
  }
  return pages;
}

// ---------------------------------------------------------------------------------
// Hele boka
// ---------------------------------------------------------------------------------

const sectionOf = (dividers, month) =>
  (dividers === 'month' ? month : dividers === 'season' ? SEASONS.findIndex((s) => s[1].includes(month)) : -1);

function sectionTitle(dividers, month) {
  if (dividers === 'season') return SEASONS[sectionOf('season', month)][0];
  const name = monthName(month);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Legger de valgte enhetene på sider med én luftighet. Teller også de faste sidene. */
function layout(selected, lambda, base) {
  const pl = plan(lambda);
  const env = { format: base.format, variety: { prev1: null, prev2: null }, captionOff: new Set() };
  const buckets = Array.from({ length: 12 }, () => []);
  for (const unit of selected) buckets[unit.month - 1].push(unit);
  const months = [];
  let n = 2 + base.kidPages;
  let lastSection = null;
  buckets.forEach((units, i) => {
    if (units.length === 0) return;
    const month = i + 1;
    const section = sectionOf(base.dividers, month);
    const divider = base.dividers !== 'none' && section !== lastSection;
    lastSection = section;
    units.sort(unitChrono);
    const pages = paginateMonth(units, pl, env, mulberry32(hash32(`${base.seed}:m${month}`)));
    months.push({ month, divider, pages });
    n += pages.length + (divider ? 1 : 0);
  });
  return { lambda, months, n };
}

// Etiketter må tåle det samme som validateDoc krever, også om et navn skulle være rart.
function label(text) {
  try {
    return normalizeItemText('label', text);
  } catch {
    return '';
  }
}

// Den beste enheten etter en nøkkel av tall (minst først); helt likt avgjøres av ID-en.
function pickBest(units, keyOf) {
  let best = null;
  for (const unit of units) {
    const key = keyOf(unit);
    let order = best ? 0 : -1;
    for (let i = 0; order === 0 && i < key.length; i++) order = key[i] - best.key[i];
    if (order === 0) order = cmp(unit.id, best.unit.id);
    if (order < 0) best = { key, unit };
  }
  return best ? best.unit : null;
}

function coverPhoto(photos, format) {
  const slot = photoSlotsOf(TEMPLATE_BY_ID.cover, format)[0];
  const pool = photos.some((u) => u.fav) ? photos.filter((u) => u.fav) : photos;
  const unit = pickBest(pool, (u) => [cropLoss(u.aspect, slot.aspect), -u.prio]);
  return unit ? photoItem(unit) : null;
}

function childPhoto(child, photos, format) {
  const slot = photoSlotsOf(TEMPLATE_BY_ID.child, format)[0];
  const tagged = photos.filter((u) => Array.isArray(u.entry.childIds) && u.entry.childIds.includes(child.id));
  // Helst et bilde der barnet er alene, så en favoritt, så det som passer plassen best.
  const unit = pickBest(tagged, (u) => [
    (u.entry.childIds.length === 1 ? 0 : 2) + (u.fav ? 0 : 1), cropLoss(u.aspect, slot.aspect), -u.prio,
  ]);
  return unit ? photoItem(unit) : null;
}

function ageLine(child, year) {
  const born = parseIsoDate(child.birthdate);
  if (!born || born.year > year) return '';
  if (born.year === year) return `Født ${formatDate(child.birthdate, 'long')}`;
  return `Fyller ${year - born.year} år i ${year}`;
}

/**
 * Foreslår sidene til en bok. Leser bare doc.year, childIds, format, title og options –
 * aldri doc.pages. Resultatet tas i bruk med operasjonen setPages.
 *
 * @param doc et gyldig bokdokument (f.eks. fra newDoc)
 * @param ctx fra makeCtx(entries, children)
 * @returns {{ pages: object[], stats: { lambda: number, units: number, used: number, pages: number, counts: number[] } }}
 *   stats.units = enheter året inneholder; used = enheter som er med i boka;
 *   pages = antall sider; lambda = valgt luftighet; counts = sidetallet hver luftighet i LAMBDAS ville gitt.
 */
export function suggest(doc, ctx) {
  const format = formatOf(doc.format) ?? formatOf(DEFAULT_FORMAT);
  const { length, dividers, childPages } = doc.options;
  const seed = doc.options.seed;
  const [minPages, maxPages] = LENGTHS[length] ?? LENGTHS.middels;

  // 1. Hva boka gjelder. Sortert først, så rekkefølgen minnene kom i aldri spiller inn.
  const scope = scopeEntries(doc, ctx);
  const pool = [...(ctx?.children?.values() ?? [])].sort(childOrder);
  const wanted = doc.childIds.length ? pool.filter((c) => doc.childIds.includes(c.id)) : pool.filter((c) => !c.archived);
  const kids = wanted.filter((c) => scope.some((e) => Array.isArray(e.childIds) && e.childIds.includes(c.id)));
  const kidsWithPage = childPages ? kids.slice(0, Math.max(0, maxPages - 2)) : [];

  // 2. Enheter, og 3. rekkefølgen de tynnes i.
  const units = buildUnits(scope, seed);
  for (const kind of ['photo', 'quote', 'milestone']) {
    const list = units.filter((u) => u.kind === kind).sort((a, b) => b.prio - a.prio || cmp(a.id, b.id));
    list.forEach((unit, i) => {
      unit.key = (KIND_FACTOR[kind] * (i + 0.5)) / list.length;
    });
  }
  const byKey = (a, b) => a.key - b.key || cmp(a.id, b.id);
  for (let month = 1; month <= 12; month++) {
    units.filter((u) => u.month === month).sort(byKey).slice(0, KEEP_PER_MONTH).forEach((unit) => {
      unit.key -= 10; // de tre beste i hver måned er alltid først i køen
    });
  }
  const order = [...units].sort(byKey);

  // 4. Grovt kutt etter kapasitet, så nøyaktig trimming mot det virkelige sidetallet.
  const sections = dividers === 'none' ? 0 : new Set(units.map((u) => sectionOf(dividers, u.month))).size;
  const budget = maxPages - 2 - kidsWithPage.length - sections;
  let selected = [];
  let cost = 0;
  for (const unit of order) {
    cost += DENSE_COST[unit.kind];
    if (cost > budget) break;
    selected.push(unit);
  }
  const base = { format, seed, dividers, kidPages: kidsWithPage.length };
  let dense = layout(selected, LAMBDAS[0], base);
  while (dense.n > maxPages && selected.length > 0) {
    selected = selected.slice(0, selected.length - Math.max(1, Math.ceil(selected.length * 0.05)));
    dense = layout(selected, LAMBDAS[0], base);
  }

  // 5. Det luftigste oppsettet som passer. Et oddetall får en tom side til slutt, så
  //    det er det avrundede sidetallet som måles mot lengden.
  const cands = [dense, ...LAMBDAS.slice(1).map((lambda) => layout(selected, lambda, base))];
  const even = (n) => n + (n % 2);
  const price = (c) => Math.abs(Math.log(c.lambda)) + (c.n % 2 ? 0.25 : 0);
  const cheapest = (list) => list.reduce((best, c) => (price(c) < price(best) ? c : best)); // likt → minste luftighet
  const fits = cands.filter((c) => c.n <= maxPages);
  const inRange = fits.filter((c) => even(c.n) >= minPages);
  let pick = dense;
  if (inRange.length) {
    pick = cheapest(inRange);
  } else if (fits.length) {
    // For lite innhold til å fylle boka: så luftig som mulig, og boka blir kort.
    const top = Math.max(...fits.map((c) => c.n));
    pick = cheapest(fits.filter((c) => c.n >= top - 1));
  }

  // 6. Sett sammen: forside, barnesider, månedene med skilleark, bakside.
  const photos = selected.filter((u) => u.kind === 'photo');
  const names = label(kids.map((c) => c.name).join(' · '));
  const pages = [{ template: 'cover', items: [coverPhoto(photos, format), { text: label(doc.title) }, { text: names }] }];
  for (const child of kidsWithPage) {
    pages.push({
      template: 'child',
      items: [childPhoto(child, photos, format), { text: label(child.name) }, { text: label(ageLine(child, doc.year)) }],
    });
  }
  for (const { month, divider, pages: monthPages } of pick.months) {
    if (divider) pages.push({ template: 'section', items: [{ text: sectionTitle(dividers, month) }, { text: '' }] });
    pages.push(...monthPages);
  }
  if (pages.length % 2 === 0) pages.push({ template: 'blank', items: [] }); // + baksiden = partall
  pages.push({ template: 'back', items: [null, { text: String(doc.year) }] });

  const ids = new Set();
  pages.forEach((page, index) => {
    let id = hash32(`${seed}:p${index}`).toString(36).padStart(7, '0');
    if (ids.has(id)) id += String(index);
    ids.add(id);
    page.id = id;
  });
  return {
    pages: pages.map(({ id, template, items }) => ({ id, template, items })),
    stats: { lambda: pick.lambda, units: units.length, used: selected.length, pages: pages.length, counts: cands.map((c) => c.n) },
  };
}

// ---------------------------------------------------------------------------------
// Forslag for én side
// ---------------------------------------------------------------------------------

/** Det som står på en side nå: bildene (med form) og tekstene, i plassrekkefølge. */
function pageContent(doc, page, ctx) {
  const template = templateOf(page.template);
  const photos = [];
  const texts = [];
  template.slots.forEach((slot, i) => {
    const item = page.items[i];
    if (!item) return;
    if (slot.kind === 'photo') photos.push(photoInfo(item, ctx));
    else if (slot.kind === 'text') texts.push(item);
  });
  return { template, photos, texts };
}

// Et bilde vi ikke kjenner målene på (minnet er slettet) regnes som kvadratisk: det
// skal fortsatt kunne flyttes rundt uten at noe feiler.
function photoInfo(item, ctx) {
  const entry = ctx?.entries?.get(item.entryId);
  const media = (Array.isArray(entry?.media) ? entry.media : []).find((m) => m.id === item.mediaId);
  const known = media && media.width > 0 && media.height > 0;
  return {
    key: `${item.mediaId}`,
    aspect: known ? media.width / media.height : 1,
    width: known ? media.width : 0,
    fav: Boolean(entry?.favorite),
  };
}

/**
 * Beste plassering av sidens bilder i en mal, uavhengig av hvilken rekkefølge de står
 * i nå (ellers kunne «Nytt forslag» gi ulik rangering fra trykk til trykk).
 * order[k] = indeksen i `photos` som skal til malens k-te bildeplass; bilder det ikke
 * er plass til, kommer til slutt (og faller ut av siden).
 */
function fitPhotos(template, format, photos) {
  const capacity = photoSlotsOf(template, format).length;
  const kept = photos.map((photo, i) => ({ photo, i })).slice(0, capacity);
  const canonical = [...kept].sort((a, b) => cmp(a.photo.key, b.photo.key) || a.i - b.i);
  const a = assign(template, canonical.map((c) => c.photo), format);
  const order = a.order.map((k) => canonical[k].i);
  for (let i = capacity; i < photos.length; i++) order.push(i);
  return { order, loss: a.loss, lowRes: a.lowRes };
}

function candidatesFor(doc, page, ctx, { extraPhotos = 0, extraTexts = 0, extra = null } = {}) {
  const format = formatOf(doc.format) ?? formatOf(DEFAULT_FORMAT);
  const content = pageContent(doc, page, ctx);
  const photos = extra ? [...content.photos, extra] : content.photos;
  const nPhotos = content.photos.length + extraPhotos;
  const nTexts = content.texts.length + extraTexts;
  const list = [];
  PICKABLE_TEMPLATES.forEach((template, rank) => {
    const counts = slotCounts(template);
    if (counts.photo !== nPhotos || counts.text < nTexts) return;
    const fit = fitPhotos(template, format, photos);
    list.push({ template, rank, spare: counts.text - nTexts, loss: fit.loss, order: fit.order });
  });
  // Færrest tomme plasser først, så minst beskjæring, så katalogrekkefølge.
  list.sort((a, b) => a.spare - b.spare || a.loss - b.loss || a.rank - b.rank);
  return { content, list };
}

const isInterior = (doc, index) => index > 0 && index < doc.pages.length - 1;

/**
 * «Nytt forslag» for én side: neste mal i en fast runde gjennom alle malene som holder
 * nøyaktig det siden inneholder. Trykker man mange nok ganger, er man tilbake der man
 * startet. null når det ikke finnes noe annet å foreslå (knappen slås av).
 * @returns {{ template: string, photoOrder: number[] } | null} parametre til setTemplate
 */
export function nextTemplate(doc, pageId, ctx) {
  const index = pageIndex(doc, pageId);
  if (!isInterior(doc, index)) return null;
  const page = doc.pages[index];
  // Skillesider og barnesider er ikke med i runden: derfra ville man aldri kommet tilbake.
  // De kan fortsatt byttes bevisst i malvelgeren.
  if (templateOf(page.template)?.group === 'special') return null;
  const { content, list } = candidatesFor(doc, page, ctx);
  if (content.photos.length + content.texts.length === 0 || list.length === 0) return null;
  const at = list.findIndex((c) => c.template.id === page.template);
  if (at >= 0 && list.length === 1) return null;
  const next = list[(at + 1) % list.length];
  return { template: next.template.id, photoOrder: next.order };
}

/**
 * Malvelgerens liste for en side: alle valgbare maler, de som rommer alt siden
 * inneholder først (færrest tomme bildeplasser, så minst beskjæring), deretter de som
 * må gi slipp på noe (færrest ting først).
 * @returns {{ template: string, name: string, current: boolean, fits: boolean, loss: number,
 *             dropped: { photos: number, texts: number }, photoOrder: number[] }[]}
 *   photoOrder sendes med til setTemplate; dropped = ting som flyttes til ubrukte.
 */
export function templateChoices(doc, pageId, ctx) {
  const index = pageIndex(doc, pageId);
  if (!isInterior(doc, index)) return [];
  const page = doc.pages[index];
  const format = formatOf(doc.format) ?? formatOf(DEFAULT_FORMAT);
  const { photos, texts } = pageContent(doc, page, ctx);
  const list = PICKABLE_TEMPLATES.map((template, rank) => {
    const counts = slotCounts(template);
    const fit = fitPhotos(template, format, photos);
    const dropped = { photos: Math.max(0, photos.length - counts.photo), texts: Math.max(0, texts.length - counts.text) };
    return {
      rank,
      spare: Math.max(0, counts.photo - photos.length),
      spareTexts: Math.max(0, counts.text - texts.length),
      choice: {
        template: template.id,
        name: template.name,
        current: template.id === page.template,
        fits: dropped.photos + dropped.texts === 0,
        loss: fit.loss,
        dropped,
        photoOrder: fit.order,
      },
    };
  });
  const lost = (c) => c.choice.dropped.photos + c.choice.dropped.texts;
  list.sort((a, b) => lost(a) - lost(b) || a.spare - b.spare || a.choice.loss - b.choice.loss
    || a.spareTexts - b.spareTexts || a.rank - b.rank);
  return list.map((c) => c.choice);
}

/**
 * «Legg dette minnet på siden»: operasjonene som gir plass til en ubrukt enhet og
 * setter den inn. Er det en ledig plass av riktig type, brukes den; ellers byttes malen
 * til den beste med én plass mer. Kjøres med applyAll som ett angresteg.
 * @param {{ entryId: string, mediaId?: string }} unit fra trayUnits()
 * @returns {object[] | null} operasjoner, eller null når siden ikke kan ta imot mer
 */
export function addUnitOps(doc, pageId, unit, ctx) {
  const index = pageIndex(doc, pageId);
  if (index < 0 || !unit || typeof unit.entryId !== 'string') return null;
  const page = doc.pages[index];
  const template = templateOf(page.template);
  const isPhoto = unit.mediaId !== undefined;
  const kind = isPhoto ? 'photo' : 'text';
  const item = isPhoto ? { entryId: unit.entryId, mediaId: unit.mediaId } : { entryId: unit.entryId };
  const free = slotIndexes(template, kind).find((i) => page.items[i] === null);
  if (free !== undefined) return [{ type: 'placeItem', pageId, slot: free, item }];
  if (!isInterior(doc, index)) return null;

  const extra = isPhoto ? photoInfo(item, ctx) : null;
  const { content, list } = candidatesFor(doc, page, ctx, isPhoto ? { extraPhotos: 1, extra } : { extraTexts: 1 });
  if (list.length === 0) return null;
  const best = list[0];
  const slots = slotIndexes(best.template, kind);
  if (!isPhoto) {
    return [
      { type: 'setTemplate', pageId, template: best.template.id, photoOrder: best.order },
      { type: 'placeItem', pageId, slot: slots[content.texts.length], item },
    ];
  }
  // setTemplate fyller bildeplassene forfra med de gamle bildene, så den nye plassen er
  // den siste. Det nye bildet settes der og byttes så bakover til plassen det passer i.
  const added = content.photos.length;
  const target = best.order.indexOf(added);
  const ops = [
    { type: 'setTemplate', pageId, template: best.template.id, photoOrder: best.order.filter((i) => i !== added) },
    { type: 'placeItem', pageId, slot: slots[added], item },
  ];
  for (let k = added; k > target; k--) {
    ops.push({ type: 'swapItems', a: { pageId, slot: slots[k] }, b: { pageId, slot: slots[k - 1] } });
  }
  return ops;
}
