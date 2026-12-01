// Felles byggeklosser for boktestene: tilfeldige (men gjentakbare) år med minner, bøker
// laget av dem, og tilfeldige redigeringer. Alt drives av en generator med frø, så en
// test som feiler, feiler likt hver gang – frøet står i feilmeldingen.

import { apply, OP_TYPES } from '../shared/book/ops.js';
import { makeCtx, newDoc } from '../shared/book/model.js';
import { mulberry32, suggest } from '../shared/book/suggest.js';
import { FORMAT_IDS } from '../shared/book/formats.js';
import { TEMPLATE_BY_ID, TEMPLATE_IDS } from '../shared/book/templates.js';
import { THEME_IDS } from '../shared/book/themes.js';

export { mulberry32 };

/** En UUID v4 trukket fra generatoren. */
export function uuid(rng) {
  const hex = (n) => Array.from({ length: n }, () => Math.floor(rng() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(rng() * 4)]}${hex(3)}-${hex(12)}`;
}

export const pick = (rng, list) => list[Math.floor(rng() * list.length)];

const SIZES = [[3024, 4032], [4032, 3024], [3000, 3000], [4000, 2250]];

/** Et bilde med gitte mål (standard: stående mobilbilde). */
export function media(rng, width = 3024, height = 4032) {
  return { id: uuid(rng), width, height, takenAt: null };
}

/**
 * Et år med minner.
 * @param {number} n antall minner
 * @param {number} seed
 * @param {object} [o] year, mix ({ photo, quote } – resten blir milepæler), favorite (andel),
 *   months (tillatte måneder), children (antall), photos (fn(rng, type) → antall bilder)
 * @returns {{ entries: object[], children: object[] }}
 */
export function makeYear(n, seed = 1, o = {}) {
  const rng = mulberry32(seed);
  const year = o.year ?? 2026;
  const mix = o.mix ?? { photo: 0.6, quote: 0.3 };
  const months = o.months ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const children = [
    { id: uuid(rng), name: 'Emma', birthdate: `${year - 3}-03-15`, color: 'c1', archived: false, sort: 0, createdAt: '2024-01-01T00:00:00.000Z' },
    { id: uuid(rng), name: 'Noah', birthdate: `${year - 1}-01-20`, color: 'c2', archived: false, sort: 1, createdAt: '2025-02-01T00:00:00.000Z' },
    { id: uuid(rng), name: 'Ida', birthdate: null, color: 'c3', archived: false, sort: 2, createdAt: '2025-03-01T00:00:00.000Z' },
  ].slice(0, o.children ?? 2);
  const entries = [];
  for (let i = 0; i < n; i++) {
    const t = rng();
    const type = t < mix.photo ? 'photo' : t < mix.photo + mix.quote ? 'quote' : 'milestone';
    // Sommerferien gir flest minner, som i virkeligheten.
    let month = pick(rng, months);
    if (rng() < 0.25 && months.includes(7)) month = 7;
    const day = 1 + Math.floor(rng() * 28);
    let count;
    if (o.photos) count = o.photos(rng, type);
    else if (type === 'photo') count = 1 + Math.floor(rng() * rng() * 5);
    else if (type === 'quote') count = rng() < 0.2 ? 1 : 0;
    else count = rng() < 0.5 ? 1 : 0;
    const list = Array.from({ length: count }, () => {
      const r = rng();
      const [w, h] = SIZES[r < 0.62 ? 0 : r < 0.92 ? 1 : r < 0.96 ? 2 : 3];
      return media(rng, w, h);
    });
    const who = rng();
    const childIds = children.length < 2 || who < 0.55
      ? [children[0].id]
      : who < 0.8 ? [children[1].id] : who < 0.95 ? [children[0].id, children[1].id] : [];
    const text = type === 'photo'
      ? (rng() < 0.3 ? 'På tur i skogen' : '')
      : `${type === 'quote' ? 'Sitat' : 'Milepæl'} ${i} ${'ord '.repeat(2 + Math.floor(rng() * 30))}`.trim();
    entries.push({
      id: uuid(rng),
      type,
      date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      text,
      note: rng() < 0.2 ? 'Sagt ved middagsbordet.' : '',
      childIds,
      media: list,
      favorite: rng() < (o.favorite ?? 0.1),
      createdBy: null,
      createdAt: new Date(Date.UTC(year, 0, 1, 0, 0, i)).toISOString(),
      updatedAt: new Date(Date.UTC(year, 0, 1, 0, 0, i)).toISOString(),
    });
  }
  return { entries, children };
}

/** En gjentakbar omstokking (Fisher–Yates). */
export function shuffled(list, rng) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * En bok med foreslåtte sider.
 * @returns {{ doc, ctx, entries, children, stats }}
 */
export function makeBook(n, seed = 1, { doc: fields = {}, year: yearOptions = {} } = {}) {
  const { entries, children } = makeYear(n, seed, yearOptions);
  const ctx = makeCtx(entries, children);
  const empty = newDoc({ year: yearOptions.year ?? 2026, ...fields });
  const { pages, stats } = suggest(empty, ctx);
  const doc = apply(empty, { type: 'setPages', pages });
  return { doc, ctx, entries, children, stats, empty };
}

/** Alt boka peker på, som sortert liste av «minne/bilde» (bilder) og «minne» (tekster). */
export function refsOf(doc) {
  const out = [];
  for (const page of doc.pages) {
    for (const item of page.items) {
      if (item && item.entryId) out.push(item.mediaId ? `${item.entryId}/${item.mediaId}` : item.entryId);
    }
  }
  return out.sort();
}

/**
 * Lager tilfeldige operasjoner mot en bok. Omtrent halvparten er med vilje ugyldige:
 * ukjente sider, plasser utenfor malen, feil type plass, tull i verdiene.
 * @returns {(doc: object) => object} neste operasjon for boka slik den er nå
 */
export function opGenerator(rng, ctx, { altPages = [] } = {}) {
  const entries = [...ctx.entries.values()];
  const withMedia = entries.filter((e) => e.media.length > 0);
  let counter = 0;
  const newPageId = () => `n${(counter++).toString(36).padStart(6, '0')}`;
  const junk = [undefined, null, 'tull', -1, 1.5, 99, NaN, Infinity, {}, [], true];

  return function next(doc) {
    const bad = rng() < 0.5;
    const page = pick(rng, doc.pages);
    const template = TEMPLATE_BY_ID[page.template];
    const pageId = bad && rng() < 0.3 ? pick(rng, ['zzzzzzz', '', undefined, 42, null]) : page.id;
    const slot = bad && rng() < 0.4
      ? pick(rng, [-1, 99, 0.5, template.slots.length, '0', null, undefined])
      : Math.floor(rng() * Math.max(1, template.slots.length));
    const anyAddress = () => {
      const p = pick(rng, doc.pages);
      const count = TEMPLATE_BY_ID[p.template].slots.length;
      return { pageId: bad && rng() < 0.2 ? 'zzzzzzz' : p.id, slot: bad && rng() < 0.2 ? 77 : Math.floor(rng() * Math.max(1, count)) };
    };
    const type = pick(rng, OP_TYPES);
    switch (type) {
      case 'movePage':
        return { type, pageId, toIndex: bad && rng() < 0.3 ? pick(rng, junk) : Math.floor(rng() * (doc.pages.length + 2)) - 1 };
      case 'addPage':
        return {
          type,
          pageId: bad && rng() < 0.3 ? pick(rng, [page.id, 'KORT', 'x', 7, null]) : newPageId(),
          afterPageId: pageId,
          template: bad && rng() < 0.4 ? pick(rng, ['cover', 'back', 'finnes-ikke', null, 3]) : pick(rng, TEMPLATE_IDS),
        };
      case 'duplicatePage':
        return { type, pageId, newPageId: bad && rng() < 0.3 ? pick(rng, [page.id, 'Å', undefined]) : newPageId() };
      case 'deletePage':
        return { type, pageId };
      case 'setTemplate': {
        const op = { type, pageId, template: bad && rng() < 0.3 ? pick(rng, ['cover', 'back', 'nei', undefined]) : pick(rng, TEMPLATE_IDS) };
        if (rng() < 0.5) {
          const n = page.items.filter((item, i) => item && template.slots[i].kind === 'photo').length;
          op.photoOrder = bad && rng() < 0.5
            ? pick(rng, [[0, 0], [5, 4], 'x', [1], null, [0.5]])
            : shuffled(Array.from({ length: n }, (_, i) => i), rng);
        }
        return op;
      }
      case 'swapItems':
        return bad && rng() < 0.2 ? { type, a: pick(rng, junk), b: anyAddress() } : { type, a: { pageId, slot }, b: anyAddress() };
      case 'placeItem': {
        const kind = template.slots[slot]?.kind;
        const wantPhoto = bad && rng() < 0.4 ? kind !== 'photo' : kind === 'photo';
        const entry = wantPhoto ? pick(rng, withMedia) : pick(rng, entries);
        let item;
        if (!entry || (bad && rng() < 0.2)) item = pick(rng, [null, {}, { entryId: 'x' }, { entryId: uuid(rng), mediaId: 'y' }, 'tull']);
        else item = wantPhoto ? { entryId: entry.id, mediaId: pick(rng, entry.media).id } : { entryId: entry.id };
        return { type, pageId, slot, item };
      }
      case 'clearSlot':
        return { type, pageId, slot };
      case 'setCrop':
        return {
          type, pageId, slot,
          crop: rng() < 0.15 ? null
            : bad && rng() < 0.4 ? pick(rng, [{ x: 'a', y: 0, z: 1 }, { x: NaN, y: 0.5, z: 2 }, 'x', undefined, { x: 0.5 }])
              : { x: rng() * 1.4 - 0.2, y: rng() * 1.4 - 0.2, z: rng() * 6 },
        };
      case 'setText':
        return {
          type, pageId, slot,
          text: rng() < 0.15 ? null
            : bad && rng() < 0.4 ? pick(rng, [42, {}, 'x'.repeat(2001), undefined])
              : pick(rng, ['', '  Ny tekst  ', 'To\nlinjer', 'x'.repeat(130), 'x'.repeat(320), 'Kort']),
        };
      case 'setShow':
        return {
          type, pageId, slot,
          show: bad && rng() < 0.4 ? pick(rng, [null, 'x', { date: 'ja' }, { age: 1 }])
            : { [pick(rng, ['date', 'age', 'caption', 'annet'])]: pick(rng, [true, false, null]), ...(rng() < 0.3 ? { caption: pick(rng, [true, false, null]) } : {}) },
        };
      case 'setBook':
        return {
          type,
          patch: bad && rng() < 0.4
            ? pick(rng, [null, { format: 'a5' }, { theme: 3 }, { title: '' }, { title: 'x'.repeat(81) }, { options: { length: 'evig' } }, { options: 'x' }, { options: { show: { date: 'ja' } } }])
            : pick(rng, [
              { title: `Bok ${Math.floor(rng() * 5)}` },
              { format: pick(rng, FORMAT_IDS) },
              { theme: pick(rng, THEME_IDS) },
              { options: { bleed: rng() < 0.5, show: { age: rng() < 0.5 } } },
              { options: { length: pick(rng, ['kort', 'middels', 'lang']), dividers: pick(rng, ['none', 'season', 'month']), seed: 99 } },
              { format: pick(rng, FORMAT_IDS), theme: pick(rng, THEME_IDS), year: 1999, pages: [] },
            ]),
        };
      case 'setPages':
        if (bad || altPages.length === 0 || rng() < 0.7) {
          return { type, pages: pick(rng, [null, [], doc.pages.slice(1), doc.pages.slice(0, -1), [...doc.pages, doc.pages[0]], 'x']), seed: 3 };
        }
        return { type, pages: pick(rng, altPages), seed: rng() < 0.5 ? Math.floor(rng() * 1000) : pick(rng, [undefined, -1, 1.5]) };
      default:
        return { type: 'ukjent' };
    }
  };
}

/** Sidene (ID-er) en operasjon har lov til å endre. null = alle. */
export function touchedPages(op) {
  switch (op?.type) {
    case 'setTemplate': case 'placeItem': case 'clearSlot': case 'setCrop': case 'setText': case 'setShow':
      return [op.pageId];
    case 'swapItems':
      return [op.a?.pageId, op.b?.pageId];
    case 'addPage':
      return [op.pageId];
    case 'duplicatePage':
      return [op.newPageId];
    case 'setPages':
      return null;
    default:
      return [];
  }
}
