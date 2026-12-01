// Bokdokumentet: hva som er gyldig, hva som ryddes, og alt som utledes av dokumentet og
// minnene – det som vises i en plass, utsnitt og oppløsning, ubrukte minner og advarsler.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ValidationError } from '../shared/validate.js';
import {
  childrenOf, chooseVariant, chrono, cropOf, cropStyle, cropWindow, DEFAULT_CROP, DEFAULT_OPTIONS, effectivePpi,
  findStale, inScope, isTextEntry, LIMITS, lint, lintMessage, makeCtx, metaLine, newDoc, pageIndex, quoteText,
  resolveSlot, scopeEntries, showOf, summarize, trayUnits, usedRefs, validateDoc, variantScale, ZOOM_STEPS,
} from '../shared/book/model.js';
import { apply, applyAll } from '../shared/book/ops.js';
import { isBarePage, slotRect, TEMPLATE_BY_ID } from '../shared/book/templates.js';
import { makeBook, mulberry32, opGenerator } from './book-fixtures.js';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Eksempelet fra spesifikasjonen (§1), ord for ord. */
const EXAMPLE = {
  schema: 1, title: 'Emma og Noah 2026', year: 2026, childIds: [], format: 'sq21', theme: 'lys',
  options: { length: 'kort', dividers: 'none', childPages: false, bleed: false, show: { date: true, age: true, caption: true }, seed: 1 },
  pages: [
    { id: 'c0v3r01', template: 'cover', items: [
      { entryId: '5b0e6a52-1c7d-4e7a-9b1f-0d2c8a6f4e11', mediaId: 'a1f4c9d2-77b0-4c3e-8a55-3f9e2b7d6c01', crop: { x: 0.5, y: 0.32, z: 1 } },
      { text: 'Emma og Noah 2026' },
      { text: 'Emma · Noah' }] },
    { id: 'k3f9x2a', template: 'p3-hero-p', items: [
      { entryId: '9d2f0c1e-4b6a-4f0d-a3c7-51e8b2d47a90', mediaId: '0c9b8a7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d' },
      { entryId: '9d2f0c1e-4b6a-4f0d-a3c7-51e8b2d47a90', mediaId: '3e4d5c6b-7a89-4b0c-8d1e-2f3a4b5c6d7e', crop: { x: 0.62, y: 0.4, z: 1.5 } },
      { entryId: '2a7c4e90-83b1-4d5f-b6e2-7f109c3d5a48', mediaId: 'f0e1d2c3-b4a5-4697-8879-6a5b4c3d2e1f', text: 'Første tur på ski', show: { age: false } }] },
    { id: 'q7m1tz4', template: 'pt-l', items: [
      { entryId: 'c41b7f2e-5d08-4a9c-9e3b-6a1d0f8e2b75', mediaId: '8b7a6c5d-4e3f-4210-a9b8-c7d6e5f4a3b2' },
      { entryId: 'c41b7f2e-5d08-4a9c-9e3b-6a1d0f8e2b75', text: 'Pappa, hvorfor har ikke fisker øyelokk?' }] },
    { id: 'b4ck001', template: 'back', items: [null, { text: '2026' }] },
  ],
};

const clone = (value) => JSON.parse(JSON.stringify(value));

/** Eksempelet med én endring. */
function broken(change) {
  const doc = clone(EXAMPLE);
  change(doc);
  return doc;
}

function rejects(doc, field, message) {
  assert.throws(() => validateDoc(doc), (error) => {
    assert.ok(error instanceof ValidationError, String(error));
    assert.equal(error.field, field);
    assert.ok(error.message.length > 0);
    if (message) assert.equal(error.message, message);
    return true;
  });
}

// --- En liten, fast familie til det som trenger minner ---

const EMMA = { id: id(1), name: 'Emma', birthdate: '2023-03-15', color: 'c1', archived: false, sort: 0 };
const NOAH = { id: id(2), name: 'Noah', birthdate: '2025-01-20', color: 'c2', archived: false, sort: 1 };
const IDA = { id: id(3), name: 'Ida', birthdate: null, color: 'c3', archived: false, sort: 2 };
const KARI = { id: id(4), name: 'Kari', birthdate: '2027-02-01', color: 'c4', archived: false, sort: 3 };

const PHOTO = {
  id: id(10), type: 'photo', date: '2026-05-12', text: 'På vei til barnehagen', note: '', childIds: [EMMA.id],
  media: [{ id: id(100), width: 3024, height: 4032 }, { id: id(101), width: 4032, height: 3024 }],
  favorite: false, createdAt: '2026-05-12T08:00:00.000Z',
};
const QUOTE = {
  id: id(11), type: 'quote', date: '2026-05-12', text: 'Pappa, hvorfor har ikke fisker øyelokk?',
  note: 'I badekaret.', childIds: [EMMA.id], media: [{ id: id(110), width: 4032, height: 3024 }],
  favorite: true, createdAt: '2026-05-12T18:00:00.000Z',
};
const MILESTONE = {
  id: id(12), type: 'milestone', date: '2026-02-03', text: 'Første skritt', note: '', childIds: [NOAH.id],
  media: [], favorite: false, createdAt: '2026-02-03T10:00:00.000Z',
};
const OTHER_YEAR = { ...PHOTO, id: id(13), date: '2025-12-24', media: [{ id: id(130), width: 2000, height: 2000 }] };
const UNTAGGED = { ...MILESTONE, id: id(14), date: '2026-08-08', text: 'Flyttet til nytt hus', childIds: [] };

const family = () => makeCtx([PHOTO, QUOTE, MILESTONE, OTHER_YEAR, UNTAGGED], [EMMA, NOAH, IDA, KARI]);

const photoItem = (entry, n = 0, extra = {}) => ({ entryId: entry.id, mediaId: entry.media[n].id, ...extra });

/** En bok med de gitte sidene mellom forside og bakside. */
function book(pages, fields = {}) {
  return validateDoc({
    title: 'Testbok', year: 2026, ...fields,
    pages: [
      { id: 'cover00', template: 'cover', items: [null, { text: 'Testbok' }, { text: '' }] },
      ...pages.map((page, i) => ({ id: `page${String(i).padStart(3, '0')}`, ...page })),
      { id: 'back000', template: 'back', items: [null, { text: '2026' }] },
    ],
  });
}

// ---------------------------------------------------------------------------------
// validateDoc
// ---------------------------------------------------------------------------------

test('eksempelet fra spesifikasjonen er gyldig og kommer uendret tilbake', () => {
  const doc = validateDoc(clone(EXAMPLE));
  assert.deepEqual(doc, EXAMPLE);
  assert.deepEqual(validateDoc(doc), doc);
  assert.notEqual(doc, EXAMPLE);
});

test('validateDoc fyller inn standardverdier', () => {
  const doc = validateDoc({
    year: 2026,
    pages: [
      { id: 'cover00', template: 'cover', items: [null, { text: 'x' }, { text: '' }] },
      { id: 'back000', template: 'back', items: [null, { text: '' }] },
    ],
  });
  assert.equal(doc.schema, 1);
  assert.equal(doc.title, '2026');
  assert.deepEqual(doc.childIds, []);
  assert.equal(doc.format, 'sq21');
  assert.equal(doc.theme, 'lys');
  assert.deepEqual(doc.options, {
    length: 'middels', dividers: 'season', childPages: true, bleed: false, show: { date: true, age: true, caption: true }, seed: 1,
  });
  assert.deepEqual(doc.options, DEFAULT_OPTIONS);
});

test('validateDoc rydder: ukjente felter fjernes, tall avrundes, tomme valg forsvinner', () => {
  const doc = validateDoc(broken((d) => {
    d.ukjent = true;
    d.id = 'skal-ikke-lagres';
    d.version = 7;
    d.title = '  Emma   og Noah  ';
    d.childIds = [id(1), id(1), id(2)];
    d.options.ekstra = 1;
    d.options.show.annet = false;
    d.pages[1].ekstra = 'x';
    d.pages[1].items[0] = { ...d.pages[1].items[0], crop: { x: 0.5, y: 0.4, z: 1 }, show: {}, text: '   ', width: 4032 };
    d.pages[1].items[1].crop = { x: 0.123456, y: 0.9999, z: 2.00049 };
    d.pages[1].items[2].show = { age: false, date: null, tull: true };
    d.pages[2].items[1].crop = { x: 0, y: 0, z: 3 }; // utsnitt gir ikke mening på tekst og fjernes
    d.pages[3].items[1] = { text: '  2026 ', show: { date: false } };
  }));
  assert.equal(doc.title, 'Emma og Noah');
  assert.deepEqual(doc.childIds, [id(1), id(2)]);
  assert.deepEqual(Object.keys(doc), ['schema', 'title', 'year', 'childIds', 'format', 'theme', 'options', 'pages']);
  assert.deepEqual(Object.keys(doc.options), ['length', 'dividers', 'childPages', 'bleed', 'show', 'seed']);
  assert.deepEqual(Object.keys(doc.options.show), ['date', 'age', 'caption']);
  assert.deepEqual(Object.keys(doc.pages[1]), ['id', 'template', 'items']);
  assert.deepEqual(doc.pages[1].items[0], EXAMPLE.pages[1].items[0]);
  assert.deepEqual(doc.pages[1].items[1].crop, { x: 0.123, y: 1, z: 2 });
  assert.deepEqual(doc.pages[1].items[2].show, { age: false });
  assert.deepEqual(doc.pages[2].items[1], EXAMPLE.pages[2].items[1]);
  assert.deepEqual(doc.pages[3].items[1], { text: '2026' });
});

test('validateDoc beholder linjeskift i tekstplasser, men ikke i bildetekster og titler', () => {
  const doc = validateDoc(broken((d) => {
    d.pages[2].items[1].text = 'Linje én\r\nLinje to';
    d.pages[1].items[2].text = 'Linje én\nLinje to';
    d.pages[0].items[1].text = 'Tittel\nover to';
  }));
  assert.equal(doc.pages[2].items[1].text, 'Linje én\nLinje to');
  assert.equal(doc.pages[1].items[2].text, 'Linje én Linje to');
  assert.equal(doc.pages[0].items[1].text, 'Tittel over to');
});

test('en bok fra en nyere versjon avvises med en forståelig melding', () => {
  rejects(broken((d) => { d.schema = 2; }), 'schema', 'Boka er laget i en nyere versjon av Minnebok.');
  rejects(broken((d) => { d.schema = 0; }), 'schema');
  rejects(broken((d) => { d.schema = '1'; }), 'schema');
});

test('validateDoc avviser alt som ikke er et dokument', () => {
  for (const value of [null, undefined, 'bok', 42, [], true]) rejects(value, 'doc');
});

test('forsiden må stå først og baksiden sist, og ingen av dem andre steder', () => {
  rejects(broken((d) => { d.pages.shift(); }), 'pages[0].template');
  rejects(broken((d) => { d.pages.pop(); }), 'pages[2].template');
  rejects(broken((d) => { d.pages[0] = { id: 'aaaaaa1', template: 'blank', items: [] }; }), 'pages[0].template');
  rejects(broken((d) => { d.pages.splice(2, 0, { id: 'aaaaaa1', template: 'cover', items: [null, { text: '' }, { text: '' }] }); }), 'pages[2].template');
  rejects(broken((d) => { d.pages.splice(1, 0, { id: 'aaaaaa1', template: 'back', items: [null, { text: '' }] }); }), 'pages[1].template');
});

test('en bok har mellom 2 og 200 sider', () => {
  const blank = (i) => ({ id: `blank${String(i).padStart(4, '0')}`, template: 'blank', items: [] });
  const withBlanks = (n) => broken((d) => { d.pages.splice(1, 2, ...Array.from({ length: n }, (_, i) => blank(i))); });
  assert.equal(validateDoc(withBlanks(198)).pages.length, 200);
  assert.equal(validateDoc(withBlanks(0)).pages.length, 2);
  rejects(withBlanks(199), 'pages');
  rejects(broken((d) => { d.pages = [d.pages[0]]; }), 'pages');
  rejects(broken((d) => { d.pages = []; }), 'pages');
  rejects(broken((d) => { delete d.pages; }), 'pages');
  rejects(broken((d) => { d.pages = { 0: 'x' }; }), 'pages');
});

test('side-ID-er må være gyldige og unike', () => {
  rejects(broken((d) => { d.pages[2].id = d.pages[1].id; }), 'pages[2].id');
  rejects(broken((d) => { d.pages[1].id = 'KORT'; }), 'pages[1].id');
  rejects(broken((d) => { d.pages[1].id = 'abcde'; }), 'pages[1].id');
  rejects(broken((d) => { d.pages[1].id = 'abcdefghijklm'; }), 'pages[1].id');
  rejects(broken((d) => { d.pages[1].id = 1234567; }), 'pages[1].id');
  rejects(broken((d) => { d.pages[1] = null; }), 'pages[1]');
});

test('ukjent mal og feil antall plasser avvises', () => {
  rejects(broken((d) => { d.pages[1].template = 'p9-mega'; }), 'pages[1].template');
  rejects(broken((d) => { d.pages[1].template = 'toString'; }), 'pages[1].template');
  rejects(broken((d) => { d.pages[1].items.pop(); }), 'pages[1].items');
  rejects(broken((d) => { d.pages[1].items.push(null); }), 'pages[1].items');
  rejects(broken((d) => { d.pages[1].items = 'x'; }), 'pages[1].items');
});

test('en ting må ha formen plassen krever', () => {
  // Bilde i tekstplass.
  rejects(broken((d) => { d.pages[2].items[1].mediaId = id(5); }), 'pages[2].items[1].mediaId');
  // Tekst (uten bilde) i bildeplass.
  rejects(broken((d) => { delete d.pages[1].items[0].mediaId; }), 'pages[1].items[0].mediaId');
  // Etikett i bildeplass.
  rejects(broken((d) => { d.pages[1].items[0] = { text: 'Hei' }; }), 'pages[1].items[0].entryId');
  // Minne i etikettplass.
  rejects(broken((d) => { d.pages[0].items[1] = { entryId: id(5), text: 'x' }; }), 'pages[0].items[1].entryId');
  rejects(broken((d) => { d.pages[0].items[1] = { mediaId: id(5), text: 'x' }; }), 'pages[0].items[1].mediaId');
  // En etikett må finnes og ha tekst (som kan være tom).
  rejects(broken((d) => { d.pages[0].items[1] = null; }), 'pages[0].items[1]');
  rejects(broken((d) => { d.pages[0].items[1] = {}; }), 'pages[0].items[1].text');
  assert.equal(validateDoc(broken((d) => { d.pages[0].items[1] = { text: '' }; })).pages[0].items[1].text, '');
  // ID-er må være UUID-er.
  rejects(broken((d) => { d.pages[1].items[0].entryId = 'abc'; }), 'pages[1].items[0].entryId');
  rejects(broken((d) => { d.pages[1].items[0].mediaId = 42; }), 'pages[1].items[0].mediaId');
  rejects(broken((d) => { d.pages[1].items[0] = 'bilde'; }), 'pages[1].items[0]');
  rejects(broken((d) => { d.pages[1].items[0] = []; }), 'pages[1].items[0]');
});

test('utsnitt utenfor grensene avvises med feltsti', () => {
  for (const crop of [{ x: 1.2, y: 0.4, z: 1 }, { x: 0.5, y: -0.1, z: 1 }, { x: 0.5, y: 0.4, z: 0.9 }, { x: 0.5, y: 0.4, z: 4.1 },
    { x: '0.5', y: 0.4, z: 1 }, { x: NaN, y: 0.4, z: 1 }, 'midten', [0.5, 0.4, 1]]) {
    rejects(broken((d) => { d.pages[1].items[1].crop = crop; }), 'pages[1].items[1].crop');
  }
  // Manglende deler får standardverdien.
  assert.deepEqual(validateDoc(broken((d) => { d.pages[1].items[1].crop = { z: 2 }; })).pages[1].items[1].crop, { x: 0.5, y: 0.4, z: 2 });
  assert.deepEqual(validateDoc(broken((d) => { d.pages[1].items[1].crop = { x: 0, y: 1, z: 4 }; })).pages[1].items[1].crop, { x: 0, y: 1, z: 4 });
});

test('tekster har lengdegrenser etter hvor de står', () => {
  const long = (n) => 'x'.repeat(n);
  assert.equal(validateDoc(broken((d) => { d.pages[1].items[2].text = long(300); })).pages[1].items[2].text.length, 300);
  rejects(broken((d) => { d.pages[1].items[2].text = long(301); }), 'pages[1].items[2].text');
  assert.equal(validateDoc(broken((d) => { d.pages[2].items[1].text = long(2000); })).pages[2].items[1].text.length, 2000);
  rejects(broken((d) => { d.pages[2].items[1].text = long(2001); }), 'pages[2].items[1].text');
  assert.equal(validateDoc(broken((d) => { d.pages[0].items[2].text = long(120); })).pages[0].items[2].text.length, 120);
  rejects(broken((d) => { d.pages[0].items[2].text = long(121); }), 'pages[0].items[2].text');
  rejects(broken((d) => { d.pages[1].items[2].text = 42; }), 'pages[1].items[2].text');
  rejects(broken((d) => { d.title = long(81); }), 'title');
  rejects(broken((d) => { d.title = '   '; }), 'title');
  rejects(broken((d) => { d.title = 7; }), 'title');
  assert.deepEqual({ ...LIMITS }, {
    minPages: 2, maxPages: 200, minYear: 1900, maxYear: 2200, title: 80, caption: 300, text: 2000, label: 120,
    children: 20, maxSeed: 2147483647, maxZoom: 4,
  });
});

test('år, barn, format, tema og innstillinger kontrolleres', () => {
  rejects(broken((d) => { delete d.year; }), 'year');
  rejects(broken((d) => { d.year = 1899; }), 'year');
  rejects(broken((d) => { d.year = 2201; }), 'year');
  rejects(broken((d) => { d.year = 2026.5; }), 'year');
  rejects(broken((d) => { d.year = '2026'; }), 'year');
  rejects(broken((d) => { d.childIds = ['emma']; }), 'childIds[0]');
  rejects(broken((d) => { d.childIds = Array.from({ length: 21 }, (_, i) => id(i)); }), 'childIds');
  rejects(broken((d) => { d.childIds = 'alle'; }), 'childIds');
  rejects(broken((d) => { d.format = 'a5'; }), 'format');
  rejects(broken((d) => { d.theme = 'rosa'; }), 'theme');
  rejects(broken((d) => { d.options = 'x'; }), 'options');
  rejects(broken((d) => { d.options.length = 'evig'; }), 'options.length');
  rejects(broken((d) => { d.options.dividers = 'week'; }), 'options.dividers');
  rejects(broken((d) => { d.options.childPages = 'ja'; }), 'options.childPages');
  rejects(broken((d) => { d.options.bleed = 1; }), 'options.bleed');
  rejects(broken((d) => { d.options.show = 'alt'; }), 'options.show');
  rejects(broken((d) => { d.options.show.age = 'ja'; }), 'options.show.age');
  rejects(broken((d) => { d.options.seed = -1; }), 'options.seed');
  rejects(broken((d) => { d.options.seed = 1.5; }), 'options.seed');
  rejects(broken((d) => { d.options.seed = 2147483648; }), 'options.seed');
  rejects(broken((d) => { d.pages[1].items[2].show = { age: 'nei' }; }), 'pages[1].items[2].show.age');
  rejects(broken((d) => { d.pages[1].items[2].show = 'alt'; }), 'pages[1].items[2].show');
  assert.equal(validateDoc(broken((d) => { d.options.seed = 2147483647; })).options.seed, 2147483647);
});

test('en bok som peker på minner som ikke finnes, er fortsatt gyldig', () => {
  // validateDoc ser aldri på minnene: foreldede pekere er lov og ryddes av brukeren.
  const doc = validateDoc(clone(EXAMPLE));
  assert.equal(findStale(doc, makeCtx([], [])).length, 6);
});

test('summarize gir feltene boklista trenger', () => {
  assert.deepEqual(summarize(validateDoc(clone(EXAMPLE))), {
    title: 'Emma og Noah 2026', year: 2026, pageCount: 4, coverMediaId: 'a1f4c9d2-77b0-4c3e-8a55-3f9e2b7d6c01',
  });
  assert.deepEqual(summarize(newDoc({ year: 2025 })), { title: '2025', year: 2025, pageCount: 2, coverMediaId: null });
});

test('newDoc gir en gyldig bok med tom forside og bakside', () => {
  const doc = newDoc({ title: 'Emma 2026', year: 2026, childIds: [EMMA.id], format: 'a4l', theme: 'varm', options: { length: 'kort', bleed: true } });
  assert.deepEqual(validateDoc(doc), doc);
  assert.equal(doc.title, 'Emma 2026');
  assert.deepEqual(doc.childIds, [EMMA.id]);
  assert.equal(doc.format, 'a4l');
  assert.equal(doc.theme, 'varm');
  assert.equal(doc.options.length, 'kort');
  assert.equal(doc.options.bleed, true);
  assert.equal(doc.options.dividers, 'season');
  assert.deepEqual(doc.pages.map((p) => p.template), ['cover', 'back']);
  assert.deepEqual(doc.pages[0].items, [null, { text: 'Emma 2026' }, { text: '' }]);
  assert.deepEqual(doc.pages[1].items, [null, { text: '2026' }]);
  assert.equal(newDoc({ year: 2024 }).title, '2024');
  assert.equal(newDoc({ year: 2024, title: '  ' }).title, '2024');
  assert.throws(() => newDoc({ title: 'Uten år' }), ValidationError);
  assert.throws(() => newDoc({ year: 2026, format: 'a5' }), ValidationError);
});

// ---------------------------------------------------------------------------------
// Sammenheng og utvalg
// ---------------------------------------------------------------------------------

test('makeCtx lager oppslag på ID, og tåler at noe mangler', () => {
  const ctx = family();
  assert.equal(ctx.entries.get(PHOTO.id), PHOTO);
  assert.equal(ctx.children.get(NOAH.id), NOAH);
  assert.equal(ctx.rev, 0);
  assert.equal(makeCtx([], [], 7).rev, 7);
  assert.equal(makeCtx().entries.size, 0);
  assert.equal(makeCtx(null, null).children.size, 0);
});

test('inScope følger året og bokas barn', () => {
  const all = newDoc({ year: 2026 });
  const emma = newDoc({ year: 2026, childIds: [EMMA.id] });
  const noahIda = newDoc({ year: 2026, childIds: [NOAH.id, IDA.id] });
  assert.equal(inScope(PHOTO, all), true);
  assert.equal(inScope(OTHER_YEAR, all), false);
  assert.equal(inScope(UNTAGGED, all), true);
  assert.equal(inScope(PHOTO, emma), true);
  assert.equal(inScope(MILESTONE, emma), false);
  assert.equal(inScope(UNTAGGED, emma), false, 'minner uten barn er ikke med i en bok for bestemte barn');
  assert.equal(inScope(MILESTONE, noahIda), true);
  assert.equal(inScope({ id: id(99), date: null }, all), false);
  assert.deepEqual(scopeEntries(all, family()).map((e) => e.id), [MILESTONE.id, PHOTO.id, QUOTE.id, UNTAGGED.id]);
  assert.deepEqual(scopeEntries(emma, family()).map((e) => e.id), [PHOTO.id, QUOTE.id]);
  assert.deepEqual(scopeEntries(all, makeCtx()), []);
});

test('chrono sorterer på dato, så når minnet ble lagt inn, så ID', () => {
  const a = { id: 'b', date: '2026-01-02', createdAt: '2026-01-05T00:00:00Z' };
  const b = { id: 'a', date: '2026-01-02', createdAt: '2026-01-05T00:00:00Z' };
  const c = { id: 'c', date: '2026-01-02', createdAt: '2026-01-03T00:00:00Z' };
  const d = { id: 'd', date: '2026-01-01', createdAt: '2026-02-01T00:00:00Z' };
  assert.deepEqual([a, b, c, d].sort(chrono).map((e) => e.id), ['d', 'c', 'a', 'b']);
});

test('isTextEntry: bare sitater og milepæler med tekst kan stå i en tekstplass', () => {
  assert.equal(isTextEntry(QUOTE), true);
  assert.equal(isTextEntry(MILESTONE), true);
  assert.equal(isTextEntry(PHOTO), false);
  assert.equal(isTextEntry({ ...QUOTE, text: '' }), false);
  assert.equal(isTextEntry(null), false);
});

// ---------------------------------------------------------------------------------
// resolveSlot og metaLine
// ---------------------------------------------------------------------------------

test('et bilde i en vanlig plass får utsnitt, bildetekst og metalinje', () => {
  const doc = book([{ template: 'p1', items: [photoItem(PHOTO)] }]);
  const r = resolveSlot(doc, doc.pages[1], 0, family());
  assert.equal(r.state, 'ok');
  assert.equal(r.kind, 'photo');
  assert.equal(r.entry, PHOTO);
  assert.equal(r.media, PHOTO.media[0]);
  assert.deepEqual(r.crop, { x: 0.5, y: 0.4, z: 1 });
  assert.equal(r.caption, 'På vei til barnehagen');
  assert.equal(r.meta, 'Emma, 3 år 1 mnd · 12. mai');
  assert.deepEqual(r.show, { date: true, age: true, caption: true });
});

test('egne valg på tingen går foran minnet og bokas innstillinger', () => {
  const item = photoItem(PHOTO, 1, { crop: { x: 0.2, y: 0.8, z: 2 }, text: 'Egen tekst', show: { age: false } });
  const doc = book([{ template: 'p1', items: [item] }]);
  const r = resolveSlot(doc, doc.pages[1], 0, family());
  assert.equal(r.media, PHOTO.media[1]);
  assert.deepEqual(r.crop, { x: 0.2, y: 0.8, z: 2 });
  assert.equal(r.caption, 'Egen tekst');
  assert.equal(r.meta, '12. mai', 'uten alder står det ikke navn under et bilde');
  assert.deepEqual(showOf(doc, doc.pages[1].items[0]), { date: true, age: false, caption: true });
  assert.deepEqual(cropOf(doc.pages[1].items[0]), { x: 0.2, y: 0.8, z: 2 });
  assert.equal(cropOf(null), DEFAULT_CROP);

  const hidden = book([{ template: 'p1', items: [photoItem(PHOTO, 0, { show: { caption: false, date: false, age: false } })] }]);
  const h = resolveSlot(hidden, hidden.pages[1], 0, family());
  assert.equal(h.caption, '');
  assert.equal(h.meta, '');

  const bookWide = book([{ template: 'p1', items: [photoItem(PHOTO, 0, { show: { date: true } })] }], { options: { show: { date: false, caption: false } } });
  const b = resolveSlot(bookWide, bookWide.pages[1], 0, family());
  assert.equal(b.caption, '');
  assert.equal(b.meta, 'Emma, 3 år 1 mnd · 12. mai');
});

test('utfallende bilder har aldri bildetekst', () => {
  const doc = book([{ template: 'p1-full', items: [photoItem(PHOTO)] }]);
  const r = resolveSlot(doc, doc.pages[1], 0, family());
  assert.equal(r.state, 'ok');
  assert.equal(r.caption, '');
  assert.equal(r.meta, '');
});

test('når en tekstplass på siden viser samme minne, gjentas ikke teksten under bildet', () => {
  const same = book([{ template: 'pt-l', items: [photoItem(QUOTE), { entryId: QUOTE.id }] }]);
  const photo = resolveSlot(same, same.pages[1], 0, family());
  assert.equal(photo.caption, '');
  assert.equal(photo.meta, '');
  const text = resolveSlot(same, same.pages[1], 1, family());
  assert.equal(text.main, QUOTE.text);

  const different = book([{ template: 'pt-l', items: [photoItem(PHOTO), { entryId: QUOTE.id }] }]);
  assert.equal(resolveSlot(different, different.pages[1], 0, family()).caption, 'På vei til barnehagen');
});

test('en tekstplass gir tekst, notat, metalinje, type og barnets farge', () => {
  const doc = book([{ template: 't2', items: [{ entryId: QUOTE.id }, { entryId: MILESTONE.id, text: 'Gikk helt alene!' }] }]);
  const quote = resolveSlot(doc, doc.pages[1], 0, family());
  assert.deepEqual(
    { ...quote, entry: undefined },
    {
      state: 'ok', kind: 'text', type: 'quote', size: 'l', main: 'Pappa, hvorfor har ikke fisker øyelokk?', note: 'I badekaret.',
      meta: 'Emma, 3 år 1 mnd · 12. mai', childColor: 'c1', entry: undefined, show: { date: true, age: true, caption: true },
    },
  );
  assert.equal(quote.entry, QUOTE);
  const milestone = resolveSlot(doc, doc.pages[1], 1, family());
  assert.equal(milestone.type, 'milestone');
  assert.equal(milestone.main, 'Gikk helt alene!');
  assert.equal(milestone.meta, 'Noah, 1 år · 3. februar');
  assert.equal(milestone.childColor, 'c2');
  assert.equal(milestone.note, '');

  const noNote = book([{ template: 't1', items: [{ entryId: QUOTE.id, show: { caption: false, age: false } }] }]);
  const r = resolveSlot(noNote, noNote.pages[1], 0, family());
  assert.equal(r.note, '', 'notatet følger «bildetekst»-bryteren');
  assert.equal(r.meta, 'Emma · 12. mai', 'sitater beholder navnet også uten alder');
  assert.equal(r.size, 'xl');
});

test('etiketter vises som de er, og en tom etikett er en tom plass', () => {
  const doc = book([{ template: 'section', items: [{ text: 'Sommer' }, { text: '' }] }]);
  assert.deepEqual(resolveSlot(doc, doc.pages[1], 0, family()), { state: 'ok', kind: 'label', role: 'title', text: 'Sommer' });
  assert.deepEqual(resolveSlot(doc, doc.pages[1], 1, family()), { state: 'empty', kind: 'label', role: 'subtitle' });
});

test('tomme plasser, slettede minner og fjernede bilder gir tilstand i stedet for feil', () => {
  const gone = { entryId: id(999), mediaId: id(998) };
  const doc = book([
    { template: 'p3-row', items: [null, gone, { entryId: PHOTO.id, mediaId: id(997) }] },
    { template: 't3', items: [null, { entryId: id(999) }, { entryId: PHOTO.id }] },
  ]);
  const ctx = family();
  assert.deepEqual(resolveSlot(doc, doc.pages[1], 0, ctx), { state: 'empty', kind: 'photo' });
  assert.deepEqual(resolveSlot(doc, doc.pages[1], 1, ctx), { state: 'stale', kind: 'photo', reason: 'entry' });
  assert.deepEqual(resolveSlot(doc, doc.pages[1], 2, ctx), { state: 'stale', kind: 'photo', reason: 'media' });
  assert.deepEqual(resolveSlot(doc, doc.pages[2], 0, ctx), { state: 'empty', kind: 'text' });
  assert.deepEqual(resolveSlot(doc, doc.pages[2], 1, ctx), { state: 'stale', kind: 'text', reason: 'entry' });
  // Et bildeminne kan stå i en tekstplass: bildeteksten brukes som tekst.
  const caption = resolveSlot(doc, doc.pages[2], 2, ctx);
  assert.equal(caption.state, 'ok');
  assert.equal(caption.type, 'photo');
  assert.equal(caption.main, 'På vei til barnehagen');
  // … men uten bildetekst er det ingenting å vise.
  const silent = makeCtx([{ ...PHOTO, text: '' }], [EMMA]);
  assert.deepEqual(resolveSlot(doc, doc.pages[2], 2, silent), { state: 'empty', kind: 'text' });
  // Plass utenfor malen.
  assert.deepEqual(resolveSlot(doc, doc.pages[1], 7, ctx), { state: 'empty', kind: null });
  assert.deepEqual(findStale(doc, ctx), [{ pageId: 'page000', slot: 1 }, { pageId: 'page000', slot: 2 }, { pageId: 'page001', slot: 1 }]);
});

test('resolveSlot tåler en tom sammenheng og manglende felter', () => {
  const doc = book([{ template: 'pt-l', items: [photoItem(QUOTE), { entryId: QUOTE.id }] }]);
  for (const ctx of [makeCtx(), {}, null, undefined]) {
    assert.equal(resolveSlot(doc, doc.pages[1], 0, ctx).state, 'stale');
    assert.equal(resolveSlot(doc, doc.pages[1], 1, ctx).state, 'stale');
    assert.equal(resolveSlot(doc, doc.pages[0], 1, ctx).state, 'ok');
  }
  // Minne uten barn, notat og bildeliste (eldre klientdata).
  const bare = makeCtx([{ id: QUOTE.id, type: 'quote', date: '2026-05-12', text: 'Hei' }], []);
  const r = resolveSlot(doc, doc.pages[1], 1, bare);
  assert.equal(r.state, 'ok');
  assert.equal(r.meta, '12. mai');
  assert.equal(r.note, '');
  assert.equal(r.childColor, null);
  assert.equal(resolveSlot(doc, doc.pages[1], 0, bare).state, 'stale');
});

test('et slettet barn forsvinner fra metalinja uten at noe annet endres', () => {
  const doc = book([{ template: 't1', items: [{ entryId: QUOTE.id }] }]);
  const withoutEmma = makeCtx([QUOTE], [NOAH]);
  const r = resolveSlot(doc, doc.pages[1], 0, withoutEmma);
  assert.equal(r.state, 'ok');
  assert.equal(r.meta, '12. mai');
  assert.equal(r.childColor, null);
  assert.deepEqual(childrenOf(QUOTE, withoutEmma), []);
});

test('metaLine: alder, flere barn, manglende fødselsdato og tiden før fødselen', () => {
  const ctx = family();
  const all = { date: true, age: true, caption: true };
  const entry = (childIds, extra = {}) => ({ id: id(50), type: 'quote', date: '2026-05-12', text: 'x', childIds, ...extra });
  assert.equal(metaLine(entry([EMMA.id]), ctx, all), 'Emma, 3 år 1 mnd · 12. mai');
  assert.equal(metaLine(entry([IDA.id]), ctx, all), 'Ida · 12. mai', 'uten fødselsdato: bare navnet');
  assert.equal(metaLine(entry([KARI.id]), ctx, all), 'Kari · 12. mai', 'før fødselen: bare navnet');
  assert.equal(metaLine(entry([NOAH.id, EMMA.id]), ctx, all), 'Emma (3 år 1 mnd) og Noah (1 år 3 mnd) · 12. mai', 'familiens rekkefølge, ikke minnets');
  assert.equal(metaLine(entry([EMMA.id, NOAH.id, IDA.id]), ctx, all), 'Emma (3 år 1 mnd), Noah (1 år 3 mnd) og Ida · 12. mai');
  assert.equal(metaLine(entry([EMMA.id, NOAH.id, IDA.id, KARI.id]), ctx, all), 'Emma, Noah, Ida og Kari · 12. mai', 'flere enn tre: bare navn');
  assert.equal(metaLine(entry([]), ctx, all), '12. mai');
  assert.equal(metaLine(entry([id(77), EMMA.id, EMMA.id]), ctx, all), 'Emma, 3 år 1 mnd · 12. mai', 'ukjente og doble barn hoppes over');
  // Kombinasjoner av brytere.
  assert.equal(metaLine(entry([EMMA.id, NOAH.id]), ctx, { date: true, age: false }), 'Emma og Noah · 12. mai');
  assert.equal(metaLine(entry([EMMA.id]), ctx, { date: false, age: true }), 'Emma, 3 år 1 mnd');
  assert.equal(metaLine(entry([EMMA.id]), ctx, { date: false, age: false }), 'Emma');
  assert.equal(metaLine(entry([EMMA.id], { type: 'milestone' }), ctx, { date: false, age: false }), 'Emma');
  assert.equal(metaLine(entry([EMMA.id], { type: 'photo' }), ctx, { date: false, age: false }), '');
  assert.equal(metaLine(entry([EMMA.id], { type: 'photo' }), ctx, { date: true, age: false }), '12. mai');
  assert.equal(metaLine(entry([EMMA.id], { type: 'photo' }), ctx, all), 'Emma, 3 år 1 mnd · 12. mai');
  assert.equal(metaLine(entry([], { type: 'photo' }), ctx, { date: false, age: true }), '');
  // Nyfødt og store barn.
  assert.equal(metaLine(entry([NOAH.id], { date: '2025-01-20' }), ctx, all), 'Noah, nyfødt · 20. januar');
  assert.equal(metaLine(entry([EMMA.id], { date: '2030-06-01' }), ctx, all), 'Emma, 7 år · 1. juni');
  assert.equal(metaLine(entry([EMMA.id]), makeCtx(), all), '12. mai');
});

test('quoteText setter anførselstegn rundt sitater som ikke har dem', () => {
  assert.equal(quoteText('Hei'), '«Hei»');
  assert.equal(quoteText('«Hei»'), '«Hei»');
  assert.equal(quoteText('"Hei", sa hun'), '"Hei", sa hun');
  assert.equal(quoteText('“Hei”'), '“Hei”');
  assert.equal(quoteText(quoteText('Hei')), '«Hei»', 'trygg å kalle to ganger');
  assert.equal(quoteText(''), '');
  assert.equal(quoteText(null), '');
});

// ---------------------------------------------------------------------------------
// Utsnitt, oppløsning og bildestørrelser
// ---------------------------------------------------------------------------------

const closeTo = (actual, expected, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} skulle vært ${expected}`);

test('cropWindow: kjente utsnitt', () => {
  // Bilde og boks med samme form: hele bildet synes.
  assert.deepEqual(cropWindow(400, 300, 200, 150, { x: 0.5, y: 0.4, z: 1 }), { x0: 0, y0: 0, x1: 1, y1: 1 });
  // Liggende bilde i kvadratisk boks: halve bredden synes, brennpunktet bestemmer hvilken halvdel.
  const centre = cropWindow(400, 200, 100, 100, { x: 0.5, y: 0.4, z: 1 });
  closeTo(centre.x0, 0.25);
  closeTo(centre.x1, 0.75);
  closeTo(centre.y0, 0);
  closeTo(centre.y1, 1);
  const left = cropWindow(400, 200, 100, 100, { x: 0, y: 0.4, z: 1 });
  closeTo(left.x0, 0);
  closeTo(left.x1, 0.5);
  const right = cropWindow(400, 200, 100, 100, { x: 1, y: 0.4, z: 1 });
  closeTo(right.x0, 0.5);
  closeTo(right.x1, 1);
  // Zoom 2 halverer utsnittet i begge retninger rundt brennpunktet.
  const zoomed = cropWindow(400, 400, 100, 100, { x: 0.5, y: 0.5, z: 2 });
  closeTo(zoomed.x0, 0.25);
  closeTo(zoomed.x1, 0.75);
  closeTo(zoomed.y0, 0.25);
  closeTo(zoomed.y1, 0.75);
  // Uten utsnitt gjelder standarden.
  assert.deepEqual(cropWindow(400, 200, 100, 100), centre);
});

test('cropWindow holder seg i bildet og inneholder brennpunktet – for alle bilder, bokser og utsnitt', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const rng = mulberry32(seed);
    for (let i = 0; i < 20; i++) {
      const iw = 50 + Math.floor(rng() * 8000);
      const ih = 50 + Math.floor(rng() * 8000);
      const bw = 1 + rng() * 400;
      const bh = 1 + rng() * 400;
      const edge = rng();
      const crop = {
        x: edge < 0.1 ? 0 : edge < 0.2 ? 1 : Math.round(rng() * 1000) / 1000,
        y: edge > 0.9 ? 0 : edge > 0.8 ? 1 : Math.round(rng() * 1000) / 1000,
        z: rng() < 0.3 ? 1 : Math.round((1 + rng() * 3) * 1000) / 1000,
      };
      const w = cropWindow(iw, ih, bw, bh, crop);
      const where = `frø ${seed}: ${iw}×${ih} i ${bw}×${bh} med ${JSON.stringify(crop)} → ${JSON.stringify(w)}`;
      const eps = 1e-9;
      assert.ok(w.x0 >= -eps && w.y0 >= -eps && w.x1 <= 1 + eps && w.y1 <= 1 + eps, where);
      assert.ok(w.x1 > w.x0 && w.y1 > w.y0, where);
      assert.ok(w.x0 <= crop.x + eps && crop.x <= w.x1 + eps, where);
      assert.ok(w.y0 <= crop.y + eps && crop.y <= w.y1 + eps, where);
      // Utsnittet har boksens form (ellers ville bildet blitt strukket).
      const visibleAspect = ((w.x1 - w.x0) * iw) / ((w.y1 - w.y0) * ih);
      assert.ok(Math.abs(visibleAspect / (bw / bh) - 1) < 1e-6, where);
      // Brennpunktet ligger like langt inn i utsnittet som i bildet.
      closeTo((crop.x - w.x0) / (w.x1 - w.x0), crop.x, 1e-6);
      closeTo((crop.y - w.y0) / (w.y1 - w.y0), crop.y, 1e-6);
    }
  }
});

test('cropStyle gir CSS-verdiene for et utsnitt', () => {
  assert.deepEqual(cropStyle(), { objectPosition: '50% 40%', transformOrigin: '50% 40%', transform: 'none' });
  assert.deepEqual(cropStyle({ x: 0.625, y: 0, z: 1.25 }), { objectPosition: '62.5% 0%', transformOrigin: '62.5% 0%', transform: 'scale(1.25)' });
  assert.deepEqual(ZOOM_STEPS, [1, 1.25, 1.5, 2, 2.5, 3, 4]);
});

test('effectivePpi: piksler per tomme i plassen', () => {
  // 3000 px over 254 mm (10 tommer) = 300 ppi.
  closeTo(effectivePpi(3000, 2000, 254, 169.33, 1), 300, 0.01);
  // Den trangeste retningen bestemmer: boksen er høyere enn bildet er.
  closeTo(effectivePpi(3000, 1000, 254, 254, 1), 100, 0.01);
  // Zoom deler oppløsningen.
  closeTo(effectivePpi(3000, 2000, 254, 169.33, 2), 150, 0.01);
  closeTo(effectivePpi(3000, 2000, 254, 169.33), 300, 0.01);
  assert.equal(effectivePpi(0, 2000, 100, 100, 1), 0);
  assert.equal(effectivePpi(undefined, undefined, 100, 100, 1), 0);
  assert.equal(effectivePpi(3000, 2000, 0, 100, 1), 0);
});

test('variantScale: hvor stor en bildestørrelse er i forhold til originalen', () => {
  const big = { width: 4032, height: 3024 };
  closeTo(variantScale(big, 'thumb'), 480 / 4032);
  closeTo(variantScale(big, 'medium'), 1600 / 4032);
  assert.equal(variantScale(big, 'full'), 1);
  assert.equal(variantScale({ width: 1200, height: 900 }, 'medium'), 1, 'små bilder skaleres aldri opp');
  assert.equal(variantScale({}, 'thumb'), 1);
});

test('chooseVariant: miniatyrer bruker alltid thumb', () => {
  const big = { width: 4032, height: 3024 };
  assert.equal(chooseVariant('thumb', big, { w: 2000, h: 2000, dpr: 3 }), 'thumb');
  assert.equal(chooseVariant('thumb', big), 'thumb');
});

test('chooseVariant i editoren: thumb når den holder, ellers medium – aldri full', () => {
  const big = { width: 4032, height: 3024 }; // thumb er 480 px bred, medium 1600
  // Boks 200 × 150 CSS-piksler på en vanlig skjerm trenger 200 px.
  assert.equal(chooseVariant('edit', big, { w: 200, h: 150, dpr: 1 }), 'thumb');
  // Grensa er 80 %: 480 px dekker inntil 600 px behov.
  assert.equal(chooseVariant('edit', big, { w: 600, h: 450, dpr: 1 }), 'thumb');
  assert.equal(chooseVariant('edit', big, { w: 601, h: 450, dpr: 1 }), 'medium');
  // Skarp mobilskjerm og zoom øker behovet.
  assert.equal(chooseVariant('edit', big, { w: 200, h: 150, dpr: 3 }), 'thumb');
  assert.equal(chooseVariant('edit', big, { w: 201, h: 150, dpr: 3 }), 'medium');
  assert.equal(chooseVariant('edit', big, { w: 200, h: 150, z: 4, dpr: 1 }), 'medium');
  // En høy, smal boks må dekkes i høyden: bildet blir bredere enn boksen.
  assert.equal(chooseVariant('edit', big, { w: 100, h: 600, dpr: 1 }), 'medium');
  assert.equal(chooseVariant('edit', big, { w: 5000, h: 5000, dpr: 3 }), 'medium');
  assert.equal(chooseVariant('edit', {}, { w: 100, h: 100 }), 'medium');
  assert.equal(chooseVariant('edit', big), 'medium');
});

test('chooseVariant på utskrift: minste størrelse som gir 220 ppi, ellers full', () => {
  const big = { width: 4032, height: 3024 };
  // 4 × 3 cm: thumb (480 px) gir 305 ppi.
  assert.equal(chooseVariant('print', big, { w: 40, h: 30 }), 'thumb');
  // 18 × 13,5 cm: medium (1600 px) gir 226 ppi.
  assert.equal(chooseVariant('print', big, { w: 180, h: 135 }), 'medium');
  // 19 × 14,25 cm: medium gir 214 ppi – for lite, så full.
  assert.equal(chooseVariant('print', big, { w: 190, h: 142.5 }), 'full');
  assert.equal(chooseVariant('print', big, { w: 216, h: 216 }), 'full');
  // Zoom krever flere piksler.
  assert.equal(chooseVariant('print', big, { w: 40, h: 30, z: 2 }), 'medium');
  assert.equal(chooseVariant('print', {}, { w: 40, h: 30 }), 'full');
  assert.equal(chooseVariant('print', big), 'full');
  // Et lite bilde: medium er hele bildet, og mer finnes ikke.
  assert.equal(chooseVariant('print', { width: 1000, height: 750 }, { w: 100, h: 75 }), 'medium');
});

// ---------------------------------------------------------------------------------
// Ubrukte minner
// ---------------------------------------------------------------------------------

test('trayUnits: det boka kunne inneholdt, minus det den peker på', () => {
  const ctx = family();
  const empty = newDoc({ year: 2026 });
  assert.deepEqual(trayUnits(empty, ctx), {
    photos: [
      { entryId: PHOTO.id, mediaId: PHOTO.media[0].id },
      { entryId: PHOTO.id, mediaId: PHOTO.media[1].id },
      { entryId: QUOTE.id, mediaId: QUOTE.media[0].id },
    ],
    texts: [{ entryId: MILESTONE.id }, { entryId: QUOTE.id }, { entryId: UNTAGGED.id }],
  });
  // Bare Emmas bok: Noahs milepæl og minnet uten barn er ikke med.
  assert.deepEqual(trayUnits(newDoc({ year: 2026, childIds: [EMMA.id] }), ctx).texts, [{ entryId: QUOTE.id }]);
  assert.deepEqual(trayUnits(newDoc({ year: 2025 }), ctx), { photos: [{ entryId: OTHER_YEAR.id, mediaId: OTHER_YEAR.media[0].id }], texts: [] });
  assert.deepEqual(trayUnits(empty, makeCtx()), { photos: [], texts: [] });
  assert.deepEqual(trayUnits(empty, null), { photos: [], texts: [] });
});

test('trayUnits: sitatets bilde kan være brukt uten at sitatet er det', () => {
  const ctx = family();
  const doc = book([{ template: 'p2-pp', items: [photoItem(QUOTE), photoItem(PHOTO, 1)] }]);
  const tray = trayUnits(doc, ctx);
  assert.deepEqual(tray.photos, [{ entryId: PHOTO.id, mediaId: PHOTO.media[0].id }]);
  assert.deepEqual(tray.texts.map((t) => t.entryId), [MILESTONE.id, QUOTE.id, UNTAGGED.id]);
  assert.deepEqual([...usedRefs(doc).media].sort(), [PHOTO.media[1].id, QUOTE.media[0].id].sort());
  assert.equal(usedRefs(doc).texts.size, 0);
});

/** Alt i utvalget er enten i boka eller blant de ubrukte – aldri begge, aldri ingen av delene. */
function assertTrayConsistent(doc, ctx, where = '') {
  const tray = trayUnits(doc, ctx);
  const used = usedRefs(doc);
  const trayPhotos = new Set(tray.photos.map((u) => u.mediaId));
  const trayTexts = new Set(tray.texts.map((u) => u.entryId));
  assert.equal(trayPhotos.size, tray.photos.length, `${where}: et bilde står to ganger blant de ubrukte`);
  assert.equal(trayTexts.size, tray.texts.length, `${where}: en tekst står to ganger blant de ubrukte`);
  for (const entry of scopeEntries(doc, ctx)) {
    for (const m of entry.media) {
      assert.notEqual(trayPhotos.has(m.id), used.media.has(m.id), `${where}: bilde ${m.id} er verken/både brukt og ubrukt`);
    }
    if (isTextEntry(entry)) {
      assert.notEqual(trayTexts.has(entry.id), used.texts.has(entry.id), `${where}: tekst ${entry.id} er verken/både brukt og ubrukt`);
    } else {
      assert.ok(!trayTexts.has(entry.id), where);
    }
  }
  const inScopeIds = new Set(scopeEntries(doc, ctx).map((e) => e.id));
  for (const unit of [...tray.photos, ...tray.texts]) assert.ok(inScopeIds.has(unit.entryId), `${where}: ubrukt minne utenfor utvalget`);
  // Kronologisk.
  const dates = (units) => units.map((u) => ctx.entries.get(u.entryId).date);
  assert.deepEqual(dates(tray.photos), [...dates(tray.photos)].sort());
  assert.deepEqual(dates(tray.texts), [...dates(tray.texts)].sort());
}

test('trayUnits følger med på hver type redigering', () => {
  const { doc, ctx } = makeBook(60, 11, { doc: { options: { length: 'kort', dividers: 'none' } } });
  assertTrayConsistent(doc, ctx, 'forslaget');
  const photoPage = doc.pages.find((p) => p.template.startsWith('p2') || p.template.startsWith('p3'));
  const textPage = doc.pages.find((p) => ['t1', 't2', 't3', 't4'].includes(p.template));
  assert.ok(photoPage && textPage, 'boka har både bilde- og tekstsider');
  const firstPhoto = photoPage.items[0];
  const firstText = textPage.items[0];
  const has = (d, mediaId) => trayUnits(d, ctx).photos.some((u) => u.mediaId === mediaId);
  const hasText = (d, entryId) => trayUnits(d, ctx).texts.some((u) => u.entryId === entryId);
  // Forsiden og barnesidene låner bilder: fjern dem derfra først, så tellingen blir ren.
  let base = doc;
  doc.pages.forEach((page) => {
    if (page.template === 'cover' || page.template === 'child') base = apply(base, { type: 'clearSlot', pageId: page.id, slot: 0 });
  });
  assertTrayConsistent(base, ctx, 'uten lånte bilder');
  assert.equal(has(base, firstPhoto.mediaId), false);

  const cleared = apply(base, { type: 'clearSlot', pageId: photoPage.id, slot: 0 });
  assert.equal(has(cleared, firstPhoto.mediaId), true, 'clearSlot → ubrukt');
  assertTrayConsistent(cleared, ctx, 'clearSlot');

  const placed = apply(cleared, { type: 'placeItem', pageId: photoPage.id, slot: 0, item: { entryId: firstPhoto.entryId, mediaId: firstPhoto.mediaId } });
  assert.equal(has(placed, firstPhoto.mediaId), false, 'placeItem → brukt igjen');
  assertTrayConsistent(placed, ctx, 'placeItem');

  const deleted = apply(base, { type: 'deletePage', pageId: textPage.id });
  assert.equal(hasText(deleted, firstText.entryId), true, 'deletePage → sidens tekster er ubrukte');
  assertTrayConsistent(deleted, ctx, 'deletePage');

  const duplicated = apply(base, { type: 'duplicatePage', pageId: photoPage.id, newPageId: 'kopi001' });
  assert.deepEqual(trayUnits(duplicated, ctx), trayUnits(base, ctx), 'duplicatePage endrer ikke hva som er ubrukt');

  const smaller = apply(base, { type: 'setTemplate', pageId: photoPage.id, template: 'p1' });
  const dropped = photoPage.items.slice(1).filter(Boolean);
  assert.ok(dropped.length > 0);
  for (const item of dropped) assert.equal(has(smaller, item.mediaId), true, 'setTemplate til færre plasser → resten er ubrukt');
  assert.equal(has(smaller, firstPhoto.mediaId), false);
  assertTrayConsistent(smaller, ctx, 'setTemplate');

  const moved = applyAll(base, [
    { type: 'movePage', pageId: photoPage.id, toIndex: 1 },
    { type: 'swapItems', a: { pageId: photoPage.id, slot: 0 }, b: { pageId: photoPage.id, slot: 1 } },
    { type: 'setCrop', pageId: photoPage.id, slot: 0, crop: { x: 0.1, y: 0.1, z: 2 } },
    { type: 'setText', pageId: photoPage.id, slot: 0, text: 'Egen tekst' },
    { type: 'setShow', pageId: photoPage.id, slot: 0, show: { date: false } },
    { type: 'setBook', patch: { format: 'a4p', theme: 'natt' } },
    { type: 'addPage', pageId: 'nyside1', afterPageId: photoPage.id, template: 'p4-grid' },
  ]);
  assert.notEqual(moved, base);
  assert.deepEqual(trayUnits(moved, ctx), trayUnits(base, ctx), 'flytting, bytte, utsnitt, tekst og innstillinger endrer ikke hva som er ubrukt');

  const reset = apply(base, { type: 'setPages', pages: newDoc({ year: 2026 }).pages });
  assert.equal(usedRefs(reset).media.size, 0);
  assertTrayConsistent(reset, ctx, 'setPages');
});

test('ubrukte og brukte minner utgjør alltid hele utvalget, også etter tilfeldig redigering', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { doc, ctx } = makeBook(10 + (seed % 7) * 12, seed, { doc: { options: { length: 'kort', dividers: seed % 2 ? 'none' : 'season' } } });
    const rng = mulberry32(seed * 31);
    const next = opGenerator(rng, ctx);
    let current = doc;
    for (let i = 0; i < 60; i++) current = apply(current, next(current));
    assertTrayConsistent(current, ctx, `frø ${seed}`);
  }
});

// ---------------------------------------------------------------------------------
// Advarsler
// ---------------------------------------------------------------------------------

const codes = (warnings) => warnings.map((w) => w.code);

test('lint: en ryddig bok har ingen advarsler', () => {
  const ctx = family();
  const doc = validateDoc({
    year: 2026,
    pages: [
      { id: 'cover00', template: 'cover', items: [photoItem(PHOTO), { text: 'Bok' }, { text: '' }] },
      { id: 'page001', template: 'pt-l', items: [photoItem(QUOTE), { entryId: QUOTE.id }] },
      { id: 'page002', template: 'blank', items: [] },
      { id: 'back000', template: 'back', items: [photoItem(PHOTO, 1), { text: '2026' }] },
    ],
  });
  assert.deepEqual(lint(doc, ctx), []);
});

test('lint: lav oppløsning advarer under 150 ppi og er en feil under 100', () => {
  // «Ett bilde» på 21 × 21 cm er 182 × 186 mm. Et 3:4-bilde må dekke bredden: ppi = bredde / 7,165 tommer.
  const sized = (width) => ({ ...PHOTO, media: [{ id: PHOTO.media[0].id, width, height: Math.round((width * 4) / 3) }] });
  const doc = book([{ template: 'p1', items: [photoItem(PHOTO)] }, { template: 'blank', items: [] }]);
  const lowRes = (ctx, d = doc) => lint(d, ctx).filter((w) => w.code === 'low-res');
  assert.deepEqual(lowRes(makeCtx([sized(1100)], [])), [], '154 ppi er bra nok');
  const warn = lowRes(makeCtx([sized(1000)], []));
  assert.equal(warn.length, 1);
  assert.deepEqual(
    { ...warn[0], message: undefined },
    { code: 'low-res', severity: 'warn', page: 1, pageId: 'page000', slot: 0, ppi: 140, message: undefined },
  );
  assert.equal(warn[0].message, 'Bildet kan bli uskarpt i denne størrelsen (ca. 140 ppi). Velg en mindre plass eller zoom ut.');
  const error = lowRes(makeCtx([sized(700)], []));
  assert.equal(error[0].severity, 'error');
  assert.equal(error[0].ppi, 98);
  // Zoom teller: et godt bilde zoomet tre ganger inn er ikke lenger godt nok.
  assert.deepEqual(lowRes(family()), []);
  const zoomed = apply(doc, { type: 'setCrop', pageId: 'page000', slot: 0, crop: { x: 0.5, y: 0.4, z: 3 } });
  assert.equal(lowRes(family(), zoomed)[0].ppi, 141);
  // Samme bilde i en mindre plass er greit.
  const small = book([{ template: 'p6-grid', items: [photoItem(PHOTO), null, null, null, null, null] }, { template: 'blank', items: [] }]);
  assert.deepEqual(lowRes(makeCtx([sized(1000)], []), small), []);
  // Større format, samme bilde: dårligere.
  const large = apply(doc, { type: 'setBook', patch: { format: 'sq30' } });
  assert.equal(lowRes(makeCtx([sized(1100)], []), large)[0].severity, 'warn');
  // Bilder uten kjente mål gir ingen advarsel (og ingen feil).
  assert.deepEqual(lowRes(makeCtx([{ ...PHOTO, media: [{ id: PHOTO.media[0].id }] }], [])), []);
});

test('lint: foreldede ting, tomme plasser, tomme sider og oddetall sider', () => {
  const doc = book([
    { template: 'p2-pp', items: [{ entryId: id(999), mediaId: id(998) }, null] },
    { template: 'section', items: [{ text: '' }, { text: '' }] },
    { template: 'p1', items: [null] },
    { template: 'blank', items: [] },
    { template: 't1', items: [{ entryId: QUOTE.id }] },
    { template: 'p1', items: [{ entryId: PHOTO.id, mediaId: id(997) }] },
  ]);
  const warnings = lint(doc, family());
  const brief = warnings.map((w) => [w.code, w.severity, w.page ?? null, w.slot ?? null]);
  assert.deepEqual(brief, [
    ['no-photo', 'warn', 0, 0], // forsiden uten bilde – og boka har bilder å velge mellom
    ['stale', 'error', 1, 0],
    ['empty-slot', 'info', 1, 1],
    ['empty-page', 'info', 2, null],
    ['empty-page', 'info', 3, null],
    ['stale', 'error', 6, 0],
    ['empty-slot', 'info', 7, 0], // baksiden uten bilde
  ]);
  assert.equal(warnings[1].reason, 'entry');
  assert.equal(warnings[5].reason, 'media');
  assert.equal(warnings[1].pageId, 'page000');
  assert.ok(warnings.every((w) => w.message.length > 0));
  assert.equal(warnings[1].message, 'Minnet er slettet.');
  assert.equal(warnings[2].message, 'Tom plass – blir blank i boka.');

  const odd = apply(doc, { type: 'deletePage', pageId: 'page003' });
  const first = lint(odd, family())[0];
  assert.deepEqual(first, {
    code: 'odd-pages', severity: 'warn', message: 'Boka har et oddetall sider. Legg til eller fjern en side før utskrift.',
  });
  assert.ok(!codes(lint(doc, family())).includes('odd-pages'));
});

test('lint: et minne som ikke kunne hentes, er ikke «slettet» – og et som har fått dato i et annet år, meldes som flyttet', () => {
  const doc = book([
    { template: 'p1', items: [{ entryId: id(999), mediaId: id(998) }] },
    { template: 'p1', items: [photoItem(OTHER_YEAR)] },
    { template: 't1', items: [{ entryId: id(997) }] },
    { template: 'blank', items: [] },
  ]);
  // id(999) kunne ikke hentes (nettet), id(997) er bekreftet borte. OTHER_YEAR er fra 2025.
  const ctx = makeCtx([PHOTO, OTHER_YEAR], [EMMA], 1, { unresolved: [id(999)] });
  const warnings = lint(doc, ctx).filter((w) => !w.code.startsWith('empty') && w.code !== 'no-photo');
  assert.deepEqual(warnings.map((w) => [w.code, w.severity, w.page, w.slot]), [
    ['unresolved', 'error', 1, 0],
    ['moved', 'warn', 2, 0],
    ['stale', 'error', 3, 0],
  ]);
  assert.equal(warnings[0].message, 'Fikk ikke hentet minnet. Sjekk at du er på nett.');
  assert.equal(warnings[1].message, 'Minnet er flyttet til 2025.');
  assert.equal(warnings[1].year, 2025);
  assert.equal(resolveSlot(doc, doc.pages[1], 0, ctx).reason, 'unresolved');
  // «Rydd opp» tar bare det som er bekreftet borte – aldri det flyttede eller det som ikke kunne hentes.
  assert.deepEqual(findStale(doc, ctx), [{ pageId: 'page002', slot: 0 }]);
  // Uten noe uavklart er begge foreldet, som før.
  assert.equal(findStale(doc, makeCtx([PHOTO, OTHER_YEAR], [EMMA])).length, 2);
});

test('forside og barneside uten bilde: teksten står midt på siden, og lint spør bare når det finnes bilder', () => {
  const doc = validateDoc({
    year: 2026,
    pages: [
      { id: 'cover00', template: 'cover', items: [null, { text: 'Året vårt' }, { text: 'Emma' }] },
      { id: 'child00', template: 'child', items: [null, { text: 'Emma' }, { text: '' }] },
      { id: 'child01', template: 'child', items: [photoItem(PHOTO), { text: 'Noah' }, { text: '' }] },
      { id: 'back000', template: 'back', items: [null, { text: '2026' }] },
    ],
  });
  const [cover, bareChild, child, back] = doc.pages;
  assert.equal(isBarePage(cover), true);
  assert.equal(isBarePage(bareChild), true);
  assert.equal(isBarePage(child), false);
  assert.equal(isBarePage(back), false, 'baksiden har ingen egen utgave uten bilde');
  // Tittelen flytter opp til midten; uten «bare» står den under den store bildeplassen.
  const title = slotRect('cover', 1, 'sq21', 'none', { bare: true });
  const normal = slotRect('cover', 1, 'sq21');
  assert.ok(title.y < normal.y - 5 && title.y > 20, JSON.stringify([title, normal]));
  assert.ok(slotRect('cover', 0, 'sq21', 'none', { bare: true }).h < slotRect('cover', 0, 'sq21').h / 2);

  const withPhotos = lint(doc, family()).filter((w) => w.code === 'no-photo');
  assert.deepEqual(withPhotos.map((w) => [w.page, w.severity]), [[0, 'warn'], [1, 'warn']]);
  assert.match(withPhotos[0].message, /^Forsiden har ikke bilde/);
  assert.match(withPhotos[1].message, /^Barnesiden har ikke bilde/);
  // Bare sitater og milepæler: ingenting å legge til, så det er bare til informasjon.
  const quotesOnly = lint(doc, makeCtx([MILESTONE, UNTAGGED], [EMMA, NOAH])).filter((w) => w.code === 'no-photo');
  assert.deepEqual(quotesOnly.map((w) => w.severity), ['info', 'info']);
  assert.ok(!lint(doc, family()).some((w) => w.code === 'empty-slot' && w.page < 2));
});

test('lint: samme bilde på to sider meldes begge steder – men ikke for forside, bakside og barnesider', () => {
  const doc = validateDoc({
    year: 2026,
    pages: [
      { id: 'cover00', template: 'cover', items: [photoItem(PHOTO), { text: 'Bok' }, { text: '' }] },
      { id: 'child00', template: 'child', items: [photoItem(PHOTO), { text: 'Emma' }, { text: '' }] },
      { id: 'page001', template: 'p1', items: [photoItem(PHOTO)] },
      { id: 'page002', template: 'p2-pp', items: [photoItem(PHOTO, 1), photoItem(PHOTO)] },
      { id: 'page003', template: 'p2-pp', items: [photoItem(QUOTE), photoItem(QUOTE)] },
      { id: 'back000', template: 'back', items: [photoItem(PHOTO), { text: '2026' }] },
    ],
  });
  const duplicates = lint(doc, family()).filter((w) => w.code === 'duplicate');
  assert.deepEqual(duplicates.map((w) => [w.page, w.slot, w.otherPage, w.otherPageId]), [
    [2, 0, 3, 'page002'],
    [3, 1, 2, 'page001'],
    [4, 0, 4, 'page003'], // to ganger på samme side
    [4, 1, 4, 'page003'],
  ]);
  assert.equal(duplicates[0].severity, 'info');
  assert.equal(duplicates[0].message, 'Bildet brukes også på side 4.');
  assert.equal(duplicates[1].message, 'Bildet brukes også på side 3.');
});

test('lintMessage har tekst for alle koder, også den tegnekoden melder selv', () => {
  assert.equal(lintMessage({ code: 'text-overflow' }), 'Teksten får ikke plass. Kort den ned eller velg en mal med større tekstfelt.');
  assert.equal(lintMessage({ code: 'empty-page' }), 'Tom side – blir blank i boka.');
  assert.equal(lintMessage({ code: 'ukjent' }), '');
  assert.equal(lintMessage(null), '');
});

test('lint og trayUnits kaster aldri – heller ikke uten minner eller med et forslag der mye er slettet', () => {
  const { doc, entries, children } = makeBook(80, 5);
  const rng = mulberry32(99);
  const fewer = entries.filter(() => rng() > 0.3).map((e) => ({ ...e, media: e.media.filter(() => rng() > 0.3) }));
  for (const ctx of [makeCtx(fewer, children), makeCtx(fewer, []), makeCtx([], children), makeCtx(), {}, null]) {
    const warnings = lint(doc, ctx);
    assert.ok(Array.isArray(warnings));
    for (const w of warnings) {
      assert.ok(['error', 'warn', 'info'].includes(w.severity));
      if (w.pageId) assert.equal(pageIndex(doc, w.pageId), w.page);
    }
    trayUnits(doc, ctx);
    findStale(doc, ctx);
  }
  const stale = lint(doc, makeCtx(fewer, children)).filter((w) => w.code === 'stale');
  assert.equal(stale.length, findStale(doc, makeCtx(fewer, children)).length);
  assert.ok(stale.length > 0);
  // Malen i hver advarsel finnes (ingen advarsler på sider som ikke er der).
  for (const w of lint(doc, makeCtx())) if (w.pageId) assert.ok(TEMPLATE_BY_ID[doc.pages[w.page].template]);
});
