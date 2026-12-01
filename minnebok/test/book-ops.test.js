// Redigeringsoperasjonene: hva hver av dem gjør, når de lar være å gjøre noe, og at en
// bok aldri kan bli ugyldig – uansett hvilke operasjoner som kommer, i hvilken rekkefølge.

import test from 'node:test';
import assert from 'node:assert/strict';
import { findStale, lint, makeCtx, newDoc, resolveSlot, trayUnits, usedRefs, validateDoc } from '../shared/book/model.js';
import { apply, applyAll, applyCounted, coalesceKey, OP_TYPES, removeStaleOps, shuffleOps } from '../shared/book/ops.js';
import { suggest } from '../shared/book/suggest.js';
import { TEMPLATE_BY_ID, TEMPLATE_IDS } from '../shared/book/templates.js';
import { makeBook, mulberry32, opGenerator, refsOf, touchedPages } from './book-fixtures.js';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const photo = (n, extra = {}) => ({ entryId: id(n), mediaId: id(1000 + n), ...extra });
const text = (n, extra = {}) => ({ entryId: id(n), ...extra });

/**
 * En liten, fast bok:
 *   0 cover   [bilde 1, «Testbok», «»]
 *   1 p3-row  [bilde 2 (med utsnitt, tekst og valg), bilde 3, tom]
 *   2 pt-l    [bilde 4, tekst 5]
 *   3 t3      [tekst 6, tom, tekst 7]
 *   4 list-5  [«Milepæler», tekst 8, tekst 9, tom, tom, tom]
 *   5 section [«Sommer», «2026»]
 *   6 back    [tom, «2026»]
 */
function fixture() {
  return validateDoc({
    title: 'Testbok', year: 2026,
    pages: [
      { id: 'cover00', template: 'cover', items: [photo(1), { text: 'Testbok' }, { text: '' }] },
      { id: 'photos1', template: 'p3-row', items: [photo(2, { crop: { x: 0.2, y: 0.3, z: 2 }, text: 'Egen tekst', show: { age: false } }), photo(3), null] },
      { id: 'mixed01', template: 'pt-l', items: [photo(4), text(5)] },
      { id: 'texts01', template: 't3', items: [text(6), null, text(7, { text: 'Kortere' })] },
      { id: 'list001', template: 'list-5', items: [{ text: 'Milepæler' }, text(8), text(9), null, null, null] },
      { id: 'sect001', template: 'section', items: [{ text: 'Sommer' }, { text: '2026' }] },
      { id: 'back000', template: 'back', items: [null, { text: '2026' }] },
    ],
  });
}

const order = (doc) => doc.pages.map((p) => p.id);
const page = (doc, pageId) => doc.pages.find((p) => p.id === pageId);

/** Operasjonen ble brukt: nytt, gyldig og ferdig ryddet dokument. */
function applied(doc, op) {
  const next = apply(doc, op);
  assert.notEqual(next, doc, `skulle blitt brukt: ${JSON.stringify(op)}`);
  assert.deepEqual(validateDoc(next), next, `ugyldig eller uryddig etter ${JSON.stringify(op)}`);
  return next;
}

/** Operasjonen ble ikke brukt: nøyaktig samme objekt tilbake. */
function noop(doc, op) {
  assert.equal(apply(doc, op), doc, `skulle ikke blitt brukt: ${JSON.stringify(op)}`);
}

/** Alle andre sider enn de nevnte er de samme objektene som før. */
function untouchedExcept(before, after, pageIds) {
  for (const p of after.pages) {
    if (pageIds.includes(p.id)) continue;
    assert.equal(p, page(before, p.id), `side ${p.id} skulle vært urørt`);
  }
}

test('apply kaster aldri, uansett hva den får', () => {
  const doc = fixture();
  for (const op of [null, undefined, 42, 'movePage', [], {}, { type: 'finnes-ikke' }, { type: 'constructor' }, { type: 'toString' },
    { type: 'movePage' }, { type: 'swapItems' }, { type: 'setBook' }, { type: 'setPages' }, { type: 'placeItem', pageId: 'photos1', slot: 0 }]) {
    noop(doc, op);
  }
  assert.equal(applyAll(doc, null), doc);
  assert.equal(applyAll(doc, [null, { type: 'x' }]), doc);
  assert.deepEqual(OP_TYPES, ['movePage', 'addPage', 'duplicatePage', 'deletePage', 'setTemplate', 'swapItems', 'placeItem',
    'clearSlot', 'setCrop', 'setText', 'setShow', 'setBook', 'setPages']);
});

test('apply endrer aldri dokumentet den får inn', () => {
  const doc = fixture();
  const frozen = JSON.stringify(doc);
  const freeze = (value) => {
    if (value && typeof value === 'object') {
      Object.freeze(value);
      Object.values(value).forEach(freeze);
    }
    return value;
  };
  freeze(doc);
  const rng = mulberry32(5);
  const { ctx } = makeBook(20, 5);
  const next = opGenerator(rng, ctx);
  let current = doc;
  for (let i = 0; i < 400; i++) current = freeze(apply(current, next(current)));
  assert.notEqual(current, doc);
  assert.equal(JSON.stringify(doc), frozen);
});

// ---------------------------------------------------------------------------------
// Sider
// ---------------------------------------------------------------------------------

test('movePage flytter en side, innenfor forside og bakside', () => {
  const doc = fixture();
  const moved = applied(doc, { type: 'movePage', pageId: 'photos1', toIndex: 3 });
  assert.deepEqual(order(moved), ['cover00', 'mixed01', 'texts01', 'photos1', 'list001', 'sect001', 'back000']);
  untouchedExcept(doc, moved, []);
  assert.deepEqual(order(applied(doc, { type: 'movePage', pageId: 'sect001', toIndex: 1 })).slice(0, 3), ['cover00', 'sect001', 'photos1']);
  // Utenfor boka: nærmeste lovlige plass.
  assert.equal(order(applied(doc, { type: 'movePage', pageId: 'photos1', toIndex: 99 }))[5], 'photos1');
  assert.equal(order(applied(doc, { type: 'movePage', pageId: 'sect001', toIndex: -5 }))[1], 'sect001');
  assert.equal(order(applied(doc, { type: 'movePage', pageId: 'sect001', toIndex: 0 }))[1], 'sect001');
  assert.equal(order(applied(doc, { type: 'movePage', pageId: 'photos1', toIndex: 6 }))[5], 'photos1');
  assert.equal(order(applied(doc, { type: 'movePage', pageId: 'photos1', toIndex: 2.4 }))[2], 'photos1');
});

test('movePage gjør ingenting med faste sider, ukjente sider og flytting til samme sted', () => {
  const doc = fixture();
  noop(doc, { type: 'movePage', pageId: 'cover00', toIndex: 3 });
  noop(doc, { type: 'movePage', pageId: 'back000', toIndex: 3 });
  noop(doc, { type: 'movePage', pageId: 'finnes0', toIndex: 3 });
  noop(doc, { type: 'movePage', pageId: 'photos1', toIndex: 1 });
  noop(doc, { type: 'movePage', pageId: 'photos1', toIndex: 0 }); // klemmes til 1 = der den står
  noop(doc, { type: 'movePage', pageId: 'sect001', toIndex: 99 });
  noop(doc, { type: 'movePage', pageId: 'photos1' });
  noop(doc, { type: 'movePage', pageId: 'photos1', toIndex: '3' });
  noop(doc, { type: 'movePage', pageId: 'photos1', toIndex: NaN });
  noop(newDoc({ year: 2026 }), { type: 'movePage', pageId: 'cover00', toIndex: 1 });
});

test('addPage setter inn en tom side med malens standardtekster', () => {
  const doc = fixture();
  const added = applied(doc, { type: 'addPage', pageId: 'nyside1', afterPageId: 'photos1', template: 'list-8' });
  assert.deepEqual(order(added), ['cover00', 'photos1', 'nyside1', 'mixed01', 'texts01', 'list001', 'sect001', 'back000']);
  assert.deepEqual(page(added, 'nyside1'), { id: 'nyside1', template: 'list-8', items: [{ text: 'Milepæler' }, null, null, null, null, null, null, null, null] });
  untouchedExcept(doc, added, ['nyside1']);
  // Rett etter forsiden og rett før baksiden er lov.
  assert.equal(order(applied(doc, { type: 'addPage', pageId: 'nyside1', afterPageId: 'cover00', template: 'blank' }))[1], 'nyside1');
  assert.equal(order(applied(doc, { type: 'addPage', pageId: 'nyside1', afterPageId: 'sect001', template: 'p1' }))[6], 'nyside1');
  assert.deepEqual(page(applied(doc, { type: 'addPage', pageId: 'nyside1', afterPageId: 'cover00', template: 'section' }), 'nyside1').items, [{ text: '' }, { text: '' }]);
  assert.deepEqual(page(applied(doc, { type: 'addPage', pageId: 'nyside1', afterPageId: 'cover00', template: 'child' }), 'nyside1').items, [null, { text: '' }, { text: '' }]);
  // Alle maler unntatt forside og bakside kan legges til.
  for (const template of TEMPLATE_IDS) {
    const op = { type: 'addPage', pageId: 'nyside1', afterPageId: 'cover00', template };
    if (template === 'cover' || template === 'back') noop(doc, op);
    else applied(doc, op);
  }
});

test('addPage gjør ingenting etter baksiden, med opptatt eller ugyldig ID, med ukjent mal eller i full bok', () => {
  const doc = fixture();
  noop(doc, { type: 'addPage', pageId: 'nyside1', afterPageId: 'back000', template: 'p1' });
  noop(doc, { type: 'addPage', pageId: 'nyside1', afterPageId: 'finnes0', template: 'p1' });
  noop(doc, { type: 'addPage', pageId: 'photos1', afterPageId: 'cover00', template: 'p1' });
  noop(doc, { type: 'addPage', pageId: 'KORT', afterPageId: 'cover00', template: 'p1' });
  noop(doc, { type: 'addPage', pageId: 'abc', afterPageId: 'cover00', template: 'p1' });
  noop(doc, { type: 'addPage', pageId: 1234567, afterPageId: 'cover00', template: 'p1' });
  noop(doc, { type: 'addPage', afterPageId: 'cover00', template: 'p1' });
  noop(doc, { type: 'addPage', pageId: 'nyside1', afterPageId: 'cover00', template: 'p9' });
  noop(doc, { type: 'addPage', pageId: 'nyside1', afterPageId: 'cover00' });

  let full = newDoc({ year: 2026 });
  for (let i = 0; i < 198; i++) full = apply(full, { type: 'addPage', pageId: `blank${String(i).padStart(4, '0')}`, afterPageId: 'cover00', template: 'blank' });
  assert.equal(full.pages.length, 200);
  validateDoc(full);
  noop(full, { type: 'addPage', pageId: 'enformye', afterPageId: 'cover00', template: 'blank' });
  noop(full, { type: 'duplicatePage', pageId: 'blank0000', newPageId: 'enformye' });
  applied(full, { type: 'deletePage', pageId: 'blank0000' });
});

test('duplicatePage lager en selvstendig kopi rett etter originalen', () => {
  const doc = fixture();
  const copy = applied(doc, { type: 'duplicatePage', pageId: 'photos1', newPageId: 'kopi001' });
  assert.deepEqual(order(copy).slice(0, 4), ['cover00', 'photos1', 'kopi001', 'mixed01']);
  assert.deepEqual(page(copy, 'kopi001').items, page(doc, 'photos1').items);
  assert.notEqual(page(copy, 'kopi001').items[0], page(doc, 'photos1').items[0]);
  assert.notEqual(page(copy, 'kopi001').items[0].crop, page(doc, 'photos1').items[0].crop);
  untouchedExcept(doc, copy, ['kopi001']);
  // Kopien lever sitt eget liv.
  const cropped = applied(copy, { type: 'setCrop', pageId: 'kopi001', slot: 0, crop: null });
  assert.deepEqual(page(cropped, 'photos1').items[0].crop, { x: 0.2, y: 0.3, z: 2 });
  assert.equal(page(cropped, 'kopi001').items[0].crop, undefined);

  noop(doc, { type: 'duplicatePage', pageId: 'cover00', newPageId: 'kopi001' });
  noop(doc, { type: 'duplicatePage', pageId: 'back000', newPageId: 'kopi001' });
  noop(doc, { type: 'duplicatePage', pageId: 'finnes0', newPageId: 'kopi001' });
  noop(doc, { type: 'duplicatePage', pageId: 'photos1', newPageId: 'mixed01' });
  noop(doc, { type: 'duplicatePage', pageId: 'photos1', newPageId: 'Kopi 1' });
  noop(doc, { type: 'duplicatePage', pageId: 'photos1' });
});

test('deletePage fjerner en side – men aldri forsiden eller baksiden', () => {
  const doc = fixture();
  const deleted = applied(doc, { type: 'deletePage', pageId: 'mixed01' });
  assert.deepEqual(order(deleted), ['cover00', 'photos1', 'texts01', 'list001', 'sect001', 'back000']);
  untouchedExcept(doc, deleted, []);
  noop(doc, { type: 'deletePage', pageId: 'cover00' });
  noop(doc, { type: 'deletePage', pageId: 'back000' });
  noop(doc, { type: 'deletePage', pageId: 'finnes0' });
  noop(doc, { type: 'deletePage' });
  // Alt mellom permene kan slettes; da står forside og bakside igjen.
  const bare = applyAll(doc, order(doc).map((pageId) => ({ type: 'deletePage', pageId })));
  assert.deepEqual(order(bare), ['cover00', 'back000']);
  validateDoc(bare);
});

// ---------------------------------------------------------------------------------
// setTemplate
// ---------------------------------------------------------------------------------

test('setTemplate til færre bildeplasser beholder de første og slipper resten', () => {
  let doc = fixture();
  doc = applied(doc, { type: 'placeItem', pageId: 'photos1', slot: 2, item: photo(10) });
  const before = page(doc, 'photos1').items;
  const one = applied(doc, { type: 'setTemplate', pageId: 'photos1', template: 'p1' });
  assert.deepEqual(page(one, 'photos1'), { id: 'photos1', template: 'p1', items: [before[0]] });
  assert.equal(page(one, 'photos1').items[0], before[0], 'tingen er samme objekt, med utsnitt og egen tekst');
  untouchedExcept(doc, one, ['photos1']);
  assert.ok(!usedRefs(one).media.has(id(1003)) && !usedRefs(one).media.has(id(1010)), 'de to andre er ikke lenger i boka');
  // Med rekkefølge: det tredje bildet er det som blir igjen.
  const third = applied(doc, { type: 'setTemplate', pageId: 'photos1', template: 'p1', photoOrder: [2, 0, 1] });
  assert.equal(page(third, 'photos1').items[0], before[2]);
});

test('setTemplate til flere plasser fyller forfra og lar resten stå tomme', () => {
  const doc = fixture();
  const more = applied(doc, { type: 'setTemplate', pageId: 'mixed01', template: 'p4-grid' });
  assert.deepEqual(page(more, 'mixed01').items, [photo(4), null, null, null], 'teksten falt ut: malen har ingen tekstplass');
  const grid = applied(doc, { type: 'setTemplate', pageId: 'photos1', template: 'p4-hero' });
  assert.deepEqual(page(grid, 'photos1').items.map((item) => item?.mediaId ?? null), [id(1002), id(1003), null, null]);
  // Tomme plasser i den gamle malen tettes igjen.
  const texts = applied(doc, { type: 'setTemplate', pageId: 'texts01', template: 't2' });
  assert.deepEqual(page(texts, 'texts01').items, [text(6), text(7, { text: 'Kortere' })]);
  assert.deepEqual(refsOf(texts), refsOf(doc), 'ingenting ble borte');
});

test('setTemplate mellom tekstsider og lister tar med tekstene og setter standardtittel', () => {
  const doc = fixture();
  const list = applied(doc, { type: 'setTemplate', pageId: 'texts01', template: 'list-5' });
  assert.deepEqual(page(list, 'texts01').items, [{ text: 'Milepæler' }, text(6), text(7, { text: 'Kortere' }), null, null, null]);
  const back = applied(list, { type: 'setTemplate', pageId: 'texts01', template: 't4' });
  assert.deepEqual(page(back, 'texts01').items, [text(6), text(7, { text: 'Kortere' }), null, null]);
  // Fra liste til én tekst: resten faller ut.
  const one = applied(doc, { type: 'setTemplate', pageId: 'list001', template: 't1' });
  assert.deepEqual(page(one, 'list001').items, [text(8)]);
  // Bilde og tekst bytter mal uten å miste noe.
  const mixed = applied(doc, { type: 'setTemplate', pageId: 'mixed01', template: 'ms' });
  assert.deepEqual(page(mixed, 'mixed01').items, [photo(4), text(5)]);
});

test('setTemplate tar med titler etter rolle og bruker malens standard ellers', () => {
  const doc = fixture();
  // Skilleside → liste: tittelen følger med, undertittelen har ingen plass.
  const list = applied(doc, { type: 'setTemplate', pageId: 'sect001', template: 'list-5' });
  assert.deepEqual(page(list, 'sect001').items, [{ text: 'Sommer' }, null, null, null, null, null]);
  // … og tilbake: undertittelen er borte (angring henter den).
  const section = applied(list, { type: 'setTemplate', pageId: 'sect001', template: 'section' });
  assert.deepEqual(page(section, 'sect001').items, [{ text: 'Sommer' }, { text: '' }]);
  // Skilleside → barneside: begge titlene følger med.
  const child = applied(doc, { type: 'setTemplate', pageId: 'sect001', template: 'child' });
  assert.deepEqual(page(child, 'sect001').items, [null, { text: 'Sommer' }, { text: '2026' }]);
  // Bildeside → liste: standardtittel.
  assert.deepEqual(page(applied(doc, { type: 'setTemplate', pageId: 'photos1', template: 'list-8' }), 'photos1').items[0], { text: 'Milepæler' });
  // Til tom side: alt faller ut.
  assert.deepEqual(page(applied(doc, { type: 'setTemplate', pageId: 'photos1', template: 'blank' }), 'photos1').items, []);
});

test('setTemplate med photoOrder legger bildene i ønsket rekkefølge; ugyldig rekkefølge overses', () => {
  let doc = fixture();
  doc = applied(doc, { type: 'placeItem', pageId: 'photos1', slot: 2, item: photo(10) });
  const [a, b, c] = page(doc, 'photos1').items;
  const ordered = applied(doc, { type: 'setTemplate', pageId: 'photos1', template: 'p3-hero-l', photoOrder: [2, 0, 1] });
  assert.deepEqual(page(ordered, 'photos1').items, [c, a, b]);
  // Samme mal med ny rekkefølge er en omstokking.
  const same = applied(doc, { type: 'setTemplate', pageId: 'photos1', template: 'p3-row', photoOrder: [1, 2, 0] });
  assert.deepEqual(page(same, 'photos1').items, [b, c, a]);
  for (const photoOrder of [[0, 1], [0, 1, 1], [0, 1, 3], [0, 1, 2, 3], 'cba', null, [0.5, 1, 2], [-1, 0, 1]]) {
    const kept = applied(doc, { type: 'setTemplate', pageId: 'photos1', template: 'p3-hero-p', photoOrder });
    assert.deepEqual(page(kept, 'photos1').items, [a, b, c], JSON.stringify(photoOrder));
  }
  // Rekkefølgen gjelder bildene som finnes, ikke plassene: to bilder → [1, 0].
  const two = fixture();
  const swapped = applied(two, { type: 'setTemplate', pageId: 'photos1', template: 'p2-pp', photoOrder: [1, 0] });
  assert.deepEqual(page(swapped, 'photos1').items.map((i) => i.mediaId), [id(1003), id(1002)]);
});

test('setTemplate gjør ingenting på faste sider, med faste eller ukjente maler, eller når ingenting endres', () => {
  const doc = fixture();
  noop(doc, { type: 'setTemplate', pageId: 'cover00', template: 'p1' });
  noop(doc, { type: 'setTemplate', pageId: 'back000', template: 'p1' });
  noop(doc, { type: 'setTemplate', pageId: 'photos1', template: 'cover' });
  noop(doc, { type: 'setTemplate', pageId: 'photos1', template: 'back' });
  noop(doc, { type: 'setTemplate', pageId: 'photos1', template: 'p7' });
  noop(doc, { type: 'setTemplate', pageId: 'photos1' });
  noop(doc, { type: 'setTemplate', pageId: 'finnes0', template: 'p1' });
  noop(doc, { type: 'setTemplate', pageId: 'mixed01', template: 'pt-l' });
  noop(doc, { type: 'setTemplate', pageId: 'photos1', template: 'p3-row', photoOrder: [0, 1] });
  // Samme mal, men en tom plass midt i: innholdet tettes sammen (det er en endring).
  const packed = applied(doc, { type: 'setTemplate', pageId: 'texts01', template: 't3' });
  assert.deepEqual(page(packed, 'texts01').items, [text(6), text(7, { text: 'Kortere' }), null]);
});

// ---------------------------------------------------------------------------------
// Plasser
// ---------------------------------------------------------------------------------

test('swapItems bytter to bilder eller to tekster, på samme side eller på tvers', () => {
  const doc = fixture();
  const [a, b] = page(doc, 'photos1').items;
  const same = applied(doc, { type: 'swapItems', a: { pageId: 'photos1', slot: 0 }, b: { pageId: 'photos1', slot: 1 } });
  assert.equal(page(same, 'photos1').items[0], b);
  assert.equal(page(same, 'photos1').items[1], a, 'hele tingen følger med: utsnitt, tekst og valg');
  untouchedExcept(doc, same, ['photos1']);

  const across = applied(doc, { type: 'swapItems', a: { pageId: 'photos1', slot: 0 }, b: { pageId: 'mixed01', slot: 0 } });
  assert.equal(page(across, 'photos1').items[0], page(doc, 'mixed01').items[0]);
  assert.equal(page(across, 'mixed01').items[0], a);
  assert.equal(page(across, 'mixed01').items[1], page(doc, 'mixed01').items[1], 'naboplassen er urørt');
  untouchedExcept(doc, across, ['photos1', 'mixed01']);
  assert.deepEqual(refsOf(across), refsOf(doc));

  // Til en tom plass = flytt.
  const moved = applied(doc, { type: 'swapItems', a: { pageId: 'photos1', slot: 0 }, b: { pageId: 'photos1', slot: 2 } });
  assert.deepEqual(page(moved, 'photos1').items, [null, b, a]);
  // Forsiden og baksiden kan være med.
  const cover = applied(doc, { type: 'swapItems', a: { pageId: 'cover00', slot: 0 }, b: { pageId: 'back000', slot: 0 } });
  assert.equal(page(cover, 'cover00').items[0], null);
  assert.deepEqual(page(cover, 'back000').items[0], photo(1));
  // Tekster: sitat og milepæl er samme slags plass.
  const texts = applied(doc, { type: 'swapItems', a: { pageId: 'texts01', slot: 0 }, b: { pageId: 'list001', slot: 1 } });
  assert.deepEqual(page(texts, 'texts01').items[0], text(8));
  assert.deepEqual(page(texts, 'list001').items[1], text(6));
});

test('swapItems gjør ingenting på tvers av typer, med etiketter, med seg selv eller utenfor malen', () => {
  const doc = fixture();
  noop(doc, { type: 'swapItems', a: { pageId: 'mixed01', slot: 0 }, b: { pageId: 'mixed01', slot: 1 } });
  noop(doc, { type: 'swapItems', a: { pageId: 'photos1', slot: 0 }, b: { pageId: 'texts01', slot: 0 } });
  noop(doc, { type: 'swapItems', a: { pageId: 'cover00', slot: 1 }, b: { pageId: 'cover00', slot: 2 } });
  noop(doc, { type: 'swapItems', a: { pageId: 'sect001', slot: 0 }, b: { pageId: 'list001', slot: 0 } });
  noop(doc, { type: 'swapItems', a: { pageId: 'photos1', slot: 0 }, b: { pageId: 'photos1', slot: 0 } });
  noop(doc, { type: 'swapItems', a: { pageId: 'photos1', slot: 0 }, b: { pageId: 'photos1', slot: 3 } });
  noop(doc, { type: 'swapItems', a: { pageId: 'photos1', slot: -1 }, b: { pageId: 'photos1', slot: 1 } });
  noop(doc, { type: 'swapItems', a: { pageId: 'photos1', slot: 0.5 }, b: { pageId: 'photos1', slot: 1 } });
  noop(doc, { type: 'swapItems', a: { pageId: 'finnes0', slot: 0 }, b: { pageId: 'photos1', slot: 1 } });
  noop(doc, { type: 'swapItems', a: { pageId: 'photos1', slot: 0 } });
  noop(doc, { type: 'swapItems', a: null, b: null });
  // To tomme plasser: ingenting å bytte.
  noop(doc, { type: 'swapItems', a: { pageId: 'list001', slot: 3 }, b: { pageId: 'list001', slot: 4 } });
});

test('placeItem setter et minne i en plass, uten egne valg, og slipper det som sto der', () => {
  const doc = fixture();
  const placed = applied(doc, { type: 'placeItem', pageId: 'photos1', slot: 0, item: photo(20, { crop: { x: 0, y: 0, z: 3 }, text: 'skal ikke med' }) });
  assert.deepEqual(page(placed, 'photos1').items[0], { entryId: id(20), mediaId: id(1020) });
  assert.equal(page(placed, 'photos1').items[1], page(doc, 'photos1').items[1]);
  assert.ok(!usedRefs(placed).media.has(id(1002)), 'det gamle bildet er ikke lenger i boka');
  untouchedExcept(doc, placed, ['photos1']);
  // Tom plass, tekstplass, forside.
  assert.deepEqual(page(applied(doc, { type: 'placeItem', pageId: 'photos1', slot: 2, item: photo(20) }), 'photos1').items[2], photo(20));
  assert.deepEqual(page(applied(doc, { type: 'placeItem', pageId: 'texts01', slot: 1, item: text(21) }), 'texts01').items[1], text(21));
  assert.deepEqual(page(applied(doc, { type: 'placeItem', pageId: 'back000', slot: 0, item: photo(20) }), 'back000').items[0], photo(20));
  // Samme minne en gang til nullstiller egne valg …
  const reset = applied(doc, { type: 'placeItem', pageId: 'photos1', slot: 0, item: photo(2) });
  assert.deepEqual(page(reset, 'photos1').items[0], photo(2));
  // … men er ingen endring når det ikke er noen valg å nullstille.
  noop(doc, { type: 'placeItem', pageId: 'photos1', slot: 1, item: photo(3) });
  noop(doc, { type: 'placeItem', pageId: 'texts01', slot: 0, item: text(6) });
});

test('placeItem krever bilde i bildeplasser og bare der', () => {
  const doc = fixture();
  noop(doc, { type: 'placeItem', pageId: 'photos1', slot: 0, item: text(20) });
  noop(doc, { type: 'placeItem', pageId: 'texts01', slot: 0, item: photo(20) });
  noop(doc, { type: 'placeItem', pageId: 'cover00', slot: 1, item: text(20) });
  noop(doc, { type: 'placeItem', pageId: 'cover00', slot: 1, item: { text: 'Hei' } });
  noop(doc, { type: 'placeItem', pageId: 'photos1', slot: 0, item: { entryId: 'x', mediaId: id(1) } });
  noop(doc, { type: 'placeItem', pageId: 'photos1', slot: 0, item: { entryId: id(1), mediaId: 'y' } });
  noop(doc, { type: 'placeItem', pageId: 'photos1', slot: 0, item: { mediaId: id(1) } });
  noop(doc, { type: 'placeItem', pageId: 'photos1', slot: 0, item: null });
  noop(doc, { type: 'placeItem', pageId: 'photos1', slot: 0 });
  noop(doc, { type: 'placeItem', pageId: 'photos1', slot: 3, item: photo(20) });
  noop(doc, { type: 'placeItem', pageId: 'finnes0', slot: 0, item: photo(20) });
});

test('clearSlot tømmer en plass; en etikett blir tom tekst', () => {
  const doc = fixture();
  const cleared = applied(doc, { type: 'clearSlot', pageId: 'photos1', slot: 0 });
  assert.deepEqual(page(cleared, 'photos1').items.map((i) => i?.mediaId ?? null), [null, id(1003), null]);
  untouchedExcept(doc, cleared, ['photos1']);
  assert.equal(page(applied(doc, { type: 'clearSlot', pageId: 'texts01', slot: 2 }), 'texts01').items[2], null);
  assert.deepEqual(page(applied(doc, { type: 'clearSlot', pageId: 'cover00', slot: 1 }), 'cover00').items[1], { text: '' });
  assert.equal(page(applied(doc, { type: 'clearSlot', pageId: 'cover00', slot: 0 }), 'cover00').items[0], null);
  noop(doc, { type: 'clearSlot', pageId: 'photos1', slot: 2 });
  noop(doc, { type: 'clearSlot', pageId: 'cover00', slot: 2 });
  noop(doc, { type: 'clearSlot', pageId: 'photos1', slot: 5 });
  noop(doc, { type: 'clearSlot', pageId: 'finnes0', slot: 0 });
  noop(doc, { type: 'clearSlot', pageId: 'photos1' });
});

test('setCrop klemmer, avrunder og fjerner standardutsnittet', () => {
  const doc = fixture();
  const crop = (d, slot = 1) => page(d, 'photos1').items[slot].crop;
  assert.deepEqual(crop(applied(doc, { type: 'setCrop', pageId: 'photos1', slot: 1, crop: { x: 0.12345, y: 0.9, z: 1.5 } })), { x: 0.123, y: 0.9, z: 1.5 });
  assert.deepEqual(crop(applied(doc, { type: 'setCrop', pageId: 'photos1', slot: 1, crop: { x: -3, y: 7, z: 99 } })), { x: 0, y: 1, z: 4 });
  // Zoom under 1 klemmes til 1. På en plass uten utsnitt er det standarden: ingen endring.
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 1, crop: { x: 0.5, y: 0.4, z: 0 } });
  // null og standardutsnittet fjerner feltet – resten av tingen står.
  for (const value of [null, { x: 0.5, y: 0.4, z: 1 }, { x: 0.5, y: 0.4, z: 0.2 }, { x: 0.5001, y: 0.4004, z: 1 }]) {
    const reset = applied(doc, { type: 'setCrop', pageId: 'photos1', slot: 0, crop: value });
    assert.deepEqual(page(reset, 'photos1').items[0], photo(2, { text: 'Egen tekst', show: { age: false } }));
    assert.equal(page(reset, 'photos1').items[1], page(doc, 'photos1').items[1], 'naboen er samme objekt');
  }
  const cover = applied(doc, { type: 'setCrop', pageId: 'cover00', slot: 0, crop: { x: 0.5, y: 0.2, z: 1 } });
  assert.deepEqual(page(cover, 'cover00').items[0].crop, { x: 0.5, y: 0.2, z: 1 });
});

test('setCrop gjør ingenting på tomme plasser, tekster, med tull eller uten endring', () => {
  const doc = fixture();
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 2, crop: { x: 0, y: 0, z: 2 } });
  noop(doc, { type: 'setCrop', pageId: 'texts01', slot: 0, crop: { x: 0, y: 0, z: 2 } });
  noop(doc, { type: 'setCrop', pageId: 'cover00', slot: 1, crop: { x: 0, y: 0, z: 2 } });
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 0, crop: { x: 0.2, y: 0.3, z: 2 } });
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 0, crop: { x: 0.2001, y: 0.3, z: 2 } });
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 1, crop: null });
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 1, crop: { x: 0.5, y: 0.4, z: 1 } });
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 1 });
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 1, crop: 'midten' });
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 1, crop: { x: 0.1, y: 0.1 } });
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 1, crop: { x: '0.1', y: 0.1, z: 1 } });
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 1, crop: { x: NaN, y: 0.1, z: 1 } });
  noop(doc, { type: 'setCrop', pageId: 'photos1', slot: 9, crop: null });
});

test('setText lagrer egen tekst, og tom tekst betyr «følg minnet igjen»', () => {
  const doc = fixture();
  const item = (d, pageId, slot) => page(d, pageId).items[slot];
  assert.deepEqual(item(applied(doc, { type: 'setText', pageId: 'photos1', slot: 1, text: '  Ved  sjøen ' }), 'photos1', 1), photo(3, { text: 'Ved sjøen' }));
  assert.deepEqual(item(applied(doc, { type: 'setText', pageId: 'texts01', slot: 0, text: 'Linje én\nLinje to' }), 'texts01', 0), text(6, { text: 'Linje én\nLinje to' }));
  assert.equal(item(applied(doc, { type: 'setText', pageId: 'photos1', slot: 1, text: 'Linje én\nLinje to' }), 'photos1', 1).text, 'Linje én Linje to');
  // Fjerne: null, '' og bare luft.
  for (const value of [null, '', '   ']) {
    assert.deepEqual(item(applied(doc, { type: 'setText', pageId: 'photos1', slot: 0, text: value }), 'photos1', 0), photo(2, { crop: { x: 0.2, y: 0.3, z: 2 }, show: { age: false } }));
    assert.deepEqual(item(applied(doc, { type: 'setText', pageId: 'texts01', slot: 2, text: value }), 'texts01', 2), text(7));
  }
  // Feltene står i fast rekkefølge uansett hvilken vei tingen ble til.
  const rebuilt = applyAll(doc, [
    { type: 'setText', pageId: 'photos1', slot: 0, text: null },
    { type: 'setText', pageId: 'photos1', slot: 0, text: 'Egen tekst' },
  ]);
  assert.equal(JSON.stringify(item(rebuilt, 'photos1', 0)), JSON.stringify(item(doc, 'photos1', 0)));
  // Etiketter: teksten lagres som den er; null blir tom.
  assert.deepEqual(item(applied(doc, { type: 'setText', pageId: 'cover00', slot: 1, text: ' Emma 2026 ' }), 'cover00', 1), { text: 'Emma 2026' });
  assert.deepEqual(item(applied(doc, { type: 'setText', pageId: 'cover00', slot: 1, text: null }), 'cover00', 1), { text: '' });
  assert.deepEqual(item(applied(doc, { type: 'setText', pageId: 'back000', slot: 1, text: '' }), 'back000', 1), { text: '' });
  // Grensene: 300 under bilder, 2000 i tekstplasser, 120 i titler.
  applied(doc, { type: 'setText', pageId: 'photos1', slot: 1, text: 'x'.repeat(300) });
  noop(doc, { type: 'setText', pageId: 'photos1', slot: 1, text: 'x'.repeat(301) });
  applied(doc, { type: 'setText', pageId: 'texts01', slot: 0, text: 'x'.repeat(2000) });
  noop(doc, { type: 'setText', pageId: 'texts01', slot: 0, text: 'x'.repeat(2001) });
  applied(doc, { type: 'setText', pageId: 'cover00', slot: 2, text: 'x'.repeat(120) });
  noop(doc, { type: 'setText', pageId: 'cover00', slot: 2, text: 'x'.repeat(121) });
});

test('setText gjør ingenting på tomme plasser, uten endring eller med noe som ikke er tekst', () => {
  const doc = fixture();
  noop(doc, { type: 'setText', pageId: 'photos1', slot: 2, text: 'Hei' });
  noop(doc, { type: 'setText', pageId: 'texts01', slot: 1, text: 'Hei' });
  noop(doc, { type: 'setText', pageId: 'photos1', slot: 0, text: 'Egen tekst' });
  noop(doc, { type: 'setText', pageId: 'photos1', slot: 0, text: ' Egen tekst ' });
  noop(doc, { type: 'setText', pageId: 'photos1', slot: 1, text: null });
  noop(doc, { type: 'setText', pageId: 'photos1', slot: 1, text: '' });
  noop(doc, { type: 'setText', pageId: 'cover00', slot: 1, text: 'Testbok' });
  noop(doc, { type: 'setText', pageId: 'cover00', slot: 2, text: null });
  noop(doc, { type: 'setText', pageId: 'photos1', slot: 1, text: 42 });
  noop(doc, { type: 'setText', pageId: 'photos1', slot: 1 });
  noop(doc, { type: 'setText', pageId: 'photos1', slot: 1, text: { toString: () => 'x' } });
  noop(doc, { type: 'setText', pageId: 'finnes0', slot: 0, text: 'Hei' });
});

test('setShow slår sammen valg, null betyr «følg boka», og tomt valg forsvinner', () => {
  const doc = fixture();
  const show = (d, slot = 0, pageId = 'photos1') => page(d, pageId).items[slot].show;
  assert.deepEqual(show(applied(doc, { type: 'setShow', pageId: 'photos1', slot: 0, show: { date: false } })), { date: false, age: false });
  assert.deepEqual(show(applied(doc, { type: 'setShow', pageId: 'photos1', slot: 0, show: { age: true, caption: false } })), { age: true, caption: false });
  assert.equal(show(applied(doc, { type: 'setShow', pageId: 'photos1', slot: 0, show: { age: null } })), undefined);
  assert.deepEqual(Object.keys(page(applied(doc, { type: 'setShow', pageId: 'photos1', slot: 0, show: { age: null } }), 'photos1').items[0]), ['entryId', 'mediaId', 'crop', 'text']);
  assert.deepEqual(show(applied(doc, { type: 'setShow', pageId: 'photos1', slot: 1, show: { caption: false, ukjent: true } }), 1), { caption: false });
  assert.deepEqual(show(applied(doc, { type: 'setShow', pageId: 'texts01', slot: 0, show: { date: false } }), 0, 'texts01'), { date: false });
  assert.deepEqual(show(applied(doc, { type: 'setShow', pageId: 'cover00', slot: 0, show: { date: true } }), 0, 'cover00'), { date: true });
  // Nøklene lagres i fast rekkefølge.
  const both = applyAll(doc, [
    { type: 'setShow', pageId: 'photos1', slot: 1, show: { caption: false } },
    { type: 'setShow', pageId: 'photos1', slot: 1, show: { date: true } },
  ]);
  assert.deepEqual(Object.keys(show(both, 1)), ['date', 'caption']);
});

test('setShow gjør ingenting på tomme plasser, etiketter, uten endring eller med annet enn ja/nei', () => {
  const doc = fixture();
  noop(doc, { type: 'setShow', pageId: 'photos1', slot: 2, show: { date: false } });
  noop(doc, { type: 'setShow', pageId: 'cover00', slot: 1, show: { date: false } });
  noop(doc, { type: 'setShow', pageId: 'photos1', slot: 0, show: { age: false } });
  noop(doc, { type: 'setShow', pageId: 'photos1', slot: 1, show: { age: null } });
  noop(doc, { type: 'setShow', pageId: 'photos1', slot: 1, show: {} });
  noop(doc, { type: 'setShow', pageId: 'photos1', slot: 1, show: { ukjent: true } });
  noop(doc, { type: 'setShow', pageId: 'photos1', slot: 1, show: { date: 'nei' } });
  noop(doc, { type: 'setShow', pageId: 'photos1', slot: 1, show: { date: false, age: 1 } });
  noop(doc, { type: 'setShow', pageId: 'photos1', slot: 1, show: null });
  noop(doc, { type: 'setShow', pageId: 'photos1', slot: 1 });
});

// ---------------------------------------------------------------------------------
// Boka
// ---------------------------------------------------------------------------------

test('setBook endrer tittel, format, tema og innstillinger – og rører aldri sidene', () => {
  const doc = fixture();
  const next = applied(doc, { type: 'setBook', patch: { title: '  Emma 2026 ', format: 'a4l', theme: 'natt' } });
  assert.equal(next.title, 'Emma 2026');
  assert.equal(next.format, 'a4l');
  assert.equal(next.theme, 'natt');
  assert.equal(next.pages, doc.pages, 'sidelista er samme objekt');
  assert.equal(next.options, doc.options);
  for (const format of ['sq21', 'sq30', 'a4l', 'a4p']) {
    for (const theme of ['lys', 'varm', 'natt']) {
      const changed = apply(doc, { type: 'setBook', patch: { format, theme } });
      assert.equal(changed.pages, doc.pages);
      assert.equal(changed === doc, format === 'sq21' && theme === 'lys');
    }
  }
  // Innstillinger slås sammen ett nivå ned, «vis» to.
  const options = applied(doc, { type: 'setBook', patch: { options: { bleed: true, length: 'lang', show: { age: false } } } });
  assert.deepEqual(options.options, { length: 'lang', dividers: 'season', childPages: true, bleed: true, show: { date: true, age: false, caption: true }, seed: 1 });
  assert.equal(options.pages, doc.pages);
  const more = applied(options, { type: 'setBook', patch: { options: { dividers: 'month', childPages: false, show: { caption: false } } } });
  assert.deepEqual(more.options, { length: 'lang', dividers: 'month', childPages: false, bleed: true, show: { date: true, age: false, caption: false }, seed: 1 });
});

test('setBook kan ikke endre frø, år, barn eller sider, og avviser ugyldige verdier helt', () => {
  const doc = fixture();
  noop(doc, { type: 'setBook', patch: { options: { seed: 42 } } });
  noop(doc, { type: 'setBook', patch: { year: 2020, childIds: [id(1)], pages: [], schema: 9 } });
  const mixed = applied(doc, { type: 'setBook', patch: { theme: 'varm', year: 2020, options: { seed: 42 } } });
  assert.equal(mixed.year, 2026);
  assert.equal(mixed.options.seed, 1);
  assert.equal(mixed.theme, 'varm');
  // Én ugyldig verdi → ingenting brukes.
  noop(doc, { type: 'setBook', patch: { theme: 'varm', format: 'a5' } });
  noop(doc, { type: 'setBook', patch: { theme: 'rosa' } });
  noop(doc, { type: 'setBook', patch: { title: '' } });
  noop(doc, { type: 'setBook', patch: { title: 'x'.repeat(81) } });
  noop(doc, { type: 'setBook', patch: { title: 42 } });
  noop(doc, { type: 'setBook', patch: { options: { length: 'evig' } } });
  noop(doc, { type: 'setBook', patch: { options: { bleed: 'ja' } } });
  noop(doc, { type: 'setBook', patch: { options: { show: { date: 1 } } } });
  noop(doc, { type: 'setBook', patch: { options: { show: 'alt' } } });
  noop(doc, { type: 'setBook', patch: { options: 'x' } });
  noop(doc, { type: 'setBook', patch: null });
  noop(doc, { type: 'setBook' });
  // Ingen endring → samme dokument.
  noop(doc, { type: 'setBook', patch: {} });
  noop(doc, { type: 'setBook', patch: { title: 'Testbok', format: 'sq21', theme: 'lys', options: { bleed: false, show: { date: true } } } });
});

test('setPages bytter ut alle sidene og husker frøet', () => {
  const doc = fixture();
  const other = newDoc({ year: 2026, title: 'Annen' }).pages;
  const next = applied(doc, { type: 'setPages', pages: other, seed: 7 });
  assert.deepEqual(next.pages, other);
  assert.equal(next.options.seed, 7);
  assert.equal(next.title, 'Testbok');
  const keep = applied(doc, { type: 'setPages', pages: other });
  assert.equal(keep.options, doc.options, 'uten frø beholdes innstillingene som de er');
  // Sidene ryddes på vei inn.
  const messy = [{ ...other[0], ekstra: 1, items: [null, { text: '  Hei ' }, { text: '' }] }, other[1]];
  assert.deepEqual(applied(doc, { type: 'setPages', pages: messy }).pages[0], { id: 'cover00', template: 'cover', items: [null, { text: 'Hei' }, { text: '' }] });
  // Bare nytt frø er også en endring.
  assert.equal(applied(doc, { type: 'setPages', pages: doc.pages, seed: 2 }).options.seed, 2);
});

test('setPages gjør ingenting med sider som bryter reglene, ugyldig frø eller uten endring', () => {
  const doc = fixture();
  const other = newDoc({ year: 2026 }).pages;
  noop(doc, { type: 'setPages', pages: [] });
  noop(doc, { type: 'setPages', pages: [other[0]] });
  noop(doc, { type: 'setPages', pages: [other[1], other[0]] });
  noop(doc, { type: 'setPages', pages: [other[0], other[0], other[1]] });
  noop(doc, { type: 'setPages', pages: [other[0], { id: 'cover00', template: 'blank', items: [] }, other[1]] });
  noop(doc, { type: 'setPages', pages: [other[0], { id: 'side001', template: 'p1', items: [] }, other[1]] });
  noop(doc, { type: 'setPages', pages: [other[0], { id: 'side001', template: 'p1', items: [{ entryId: id(1) }] }, other[1]] });
  noop(doc, { type: 'setPages', pages: 'sider' });
  noop(doc, { type: 'setPages' });
  noop(doc, { type: 'setPages', pages: other, seed: -1 });
  noop(doc, { type: 'setPages', pages: other, seed: 1.5 });
  noop(doc, { type: 'setPages', pages: other, seed: '7' });
  noop(doc, { type: 'setPages', pages: doc.pages });
  noop(doc, { type: 'setPages', pages: JSON.parse(JSON.stringify(doc.pages)), seed: 1 });
  const tooMany = [other[0], ...Array.from({ length: 199 }, (_, i) => ({ id: `blank${String(i).padStart(4, '0')}`, template: 'blank', items: [] })), other[1]];
  noop(doc, { type: 'setPages', pages: tooMany });
});

// ---------------------------------------------------------------------------------
// Sammensatte handlinger
// ---------------------------------------------------------------------------------

test('applyAll bruker operasjonene i rekkefølge og hopper over de som ikke passer', () => {
  const doc = fixture();
  const ops = [
    { type: 'deletePage', pageId: 'mixed01' },
    { type: 'setCrop', pageId: 'mixed01', slot: 0, crop: { x: 0, y: 0, z: 2 } }, // siden er borte
    { type: 'setText', pageId: 'cover00', slot: 1, text: 'Ny tittel' },
    { type: 'tull' },
  ];
  const next = applyAll(doc, ops);
  assert.deepEqual(order(next), ['cover00', 'photos1', 'texts01', 'list001', 'sect001', 'back000']);
  assert.equal(next.pages[0].items[1].text, 'Ny tittel');
  const counted = applyCounted(doc, ops);
  assert.deepEqual(counted.doc, next);
  assert.equal(counted.applied, 2);
  assert.equal(counted.skipped, 2);
  assert.deepEqual(applyCounted(doc, []), { doc, applied: 0, skipped: 0 });
  assert.equal(applyCounted(doc, 'x').doc, doc);
});

test('shuffleOps roterer bildene én plass fram, og like mange trykk som plasser gir siden tilbake', () => {
  const doc = fixture();
  const ops = shuffleOps(doc, 'photos1');
  assert.equal(ops.length, 2);
  assert.ok(ops.every((op) => op.type === 'swapItems'));
  const [a, b] = page(doc, 'photos1').items;
  const once = applyAll(doc, ops);
  assert.deepEqual(page(once, 'photos1').items, [null, a, b], 'det siste (her: den tomme plassen) kommer først');
  const twice = applyAll(once, shuffleOps(once, 'photos1'));
  assert.deepEqual(page(twice, 'photos1').items, [b, null, a]);
  const thrice = applyAll(twice, shuffleOps(twice, 'photos1'));
  assert.deepEqual(page(thrice, 'photos1').items, page(doc, 'photos1').items);
  // Tekster og titler røres ikke.
  const hero = applied(doc, { type: 'setTemplate', pageId: 'mixed01', template: 'pt-p' });
  assert.deepEqual(shuffleOps(hero, 'mixed01'), [], 'ett bilde: ingenting å stokke');
  assert.deepEqual(shuffleOps(doc, 'texts01'), []);
  assert.deepEqual(shuffleOps(doc, 'finnes0'), []);
  const empty = applied(doc, { type: 'addPage', pageId: 'nyside1', afterPageId: 'cover00', template: 'p4-grid' });
  assert.deepEqual(shuffleOps(empty, 'nyside1'), [], 'bare tomme plasser: ingenting å stokke');
});

test('shuffleOps virker for alle bildemaler, også med tomme plasser', () => {
  for (const template of Object.values(TEMPLATE_BY_ID)) {
    const slots = template.slots.map((s, i) => (s.kind === 'photo' ? i : -1)).filter((i) => i >= 0);
    if (slots.length < 2) continue;
    let doc = applyAll(newDoc({ year: 2026 }), [{ type: 'addPage', pageId: 'side001', afterPageId: 'cover00', template: template.id }]);
    slots.forEach((slot, k) => {
      if (k !== 1) doc = apply(doc, { type: 'placeItem', pageId: 'side001', slot, item: photo(k + 1) });
    });
    const start = page(doc, 'side001').items;
    let current = doc;
    for (let k = 1; k <= slots.length; k++) {
      current = applyAll(current, shuffleOps(current, 'side001'));
      const now = page(current, 'side001').items;
      // Bildet som sto i plass j, står nå i plass j + k (rundt hjørnet).
      slots.forEach((slot, j) => assert.equal(now[slots[(j + k) % slots.length]], start[slot], `${template.id} etter ${k} trykk`));
    }
    assert.deepEqual(page(current, 'side001').items, start, template.id);
  }
});

test('removeStaleOps tømmer akkurat de plassene som peker på noe som er borte', () => {
  const { doc, entries, children } = makeBook(40, 3, { doc: { options: { length: 'kort', dividers: 'none' } } });
  const rng = mulberry32(17);
  const fewer = entries.filter(() => rng() > 0.3).map((e) => ({ ...e, media: e.media.filter(() => rng() > 0.2) }));
  const ctx = makeCtx(fewer, children);
  const stale = findStale(doc, ctx);
  assert.ok(stale.length > 3);
  const ops = removeStaleOps(doc, ctx);
  assert.deepEqual(ops, stale.map((address) => ({ type: 'clearSlot', ...address })));
  const cleaned = applyCounted(doc, ops);
  assert.equal(cleaned.skipped, 0);
  assert.deepEqual(findStale(cleaned.doc, ctx), []);
  assert.ok(!lint(cleaned.doc, ctx).some((w) => w.code === 'stale'));
  validateDoc(cleaned.doc);
  assert.deepEqual(removeStaleOps(cleaned.doc, ctx), []);
});

test('coalesceKey: finjustering av samme plass er ett angresteg', () => {
  const crop = { type: 'setCrop', pageId: 'photos1', slot: 0, crop: { x: 0, y: 0, z: 1 } };
  assert.equal(coalesceKey(crop), 'setCrop|photos1|0');
  assert.equal(coalesceKey({ ...crop, crop: null }), coalesceKey(crop));
  assert.notEqual(coalesceKey({ ...crop, slot: 1 }), coalesceKey(crop));
  assert.notEqual(coalesceKey({ type: 'setText', pageId: 'photos1', slot: 0, text: 'a' }), coalesceKey(crop));
  assert.equal(coalesceKey({ type: 'setShow', pageId: 'p', slot: 2, show: {} }), 'setShow|p|2');
  assert.equal(coalesceKey({ type: 'setBook', patch: { title: 'A' } }), 'setBook|title');
  assert.equal(coalesceKey({ type: 'setBook', patch: { title: 'A', theme: 'natt' } }), null);
  assert.equal(coalesceKey({ type: 'movePage', pageId: 'p', toIndex: 2 }), null);
  assert.equal(coalesceKey({ type: 'swapItems' }), null);
  assert.equal(coalesceKey(null), null);
});

// ---------------------------------------------------------------------------------
// Egenskapstester
// ---------------------------------------------------------------------------------

/** Antall ganger hver peker forekommer. */
function refCounts(doc) {
  const counts = new Map();
  for (const ref of refsOf(doc)) counts.set(ref, (counts.get(ref) ?? 0) + 1);
  return counts;
}

function bookFor(seed) {
  const size = [0, 3, 12, 40, 90][seed % 5];
  const fields = { format: ['sq21', 'sq30', 'a4l', 'a4p'][seed % 4], options: { length: 'kort', dividers: ['none', 'season', 'month'][seed % 3], childPages: seed % 2 === 0 } };
  const made = makeBook(size, seed, { doc: fields });
  const alt = suggest({ ...made.doc, options: { ...made.doc.options, seed: 2 } }, made.ctx).pages;
  return { ...made, alt };
}

test('500 tilfeldige operasjoner, halvparten ugyldige: boka er gyldig etter hver eneste (300 frø)', () => {
  let appliedCount = 0;
  let skippedCount = 0;
  const seen = new Set();
  for (let seed = 1; seed <= 300; seed++) {
    const { doc, ctx, entries, children, alt } = bookFor(seed);
    const rng = mulberry32(seed * 7919);
    const next = opGenerator(rng, ctx, { altPages: [alt] });
    let current = doc;
    for (let i = 0; i < 500; i++) {
      const op = next(current);
      let result;
      try {
        result = apply(current, op);
      } catch (error) {
        assert.fail(`frø ${seed}, operasjon ${i}: apply kastet ${error} for ${JSON.stringify(op)}`);
      }
      if (result === current) {
        skippedCount += 1;
        continue;
      }
      appliedCount += 1;
      seen.add(op.type);
      const where = `frø ${seed}, operasjon ${i}: ${JSON.stringify(op).slice(0, 300)}`;
      // I4: gyldig – og allerede ryddet, så lagring endrer ingenting.
      let normalised;
      try {
        normalised = validateDoc(result);
      } catch (error) {
        assert.fail(`${where} ga ugyldig bok: ${error.field}: ${error.message}`);
      }
      assert.deepEqual(normalised, result, where);
      // I5: sider operasjonen ikke gjelder, er de samme objektene som før.
      const touched = touchedPages(op);
      if (touched !== null) {
        const before = new Map(current.pages.map((p) => [p.id, p]));
        for (const p of result.pages) {
          if (!touched.includes(p.id)) assert.equal(p, before.get(p.id), `${where}: side ${p.id} ble byttet ut`);
        }
      }
      if (op.type === 'setBook') assert.equal(result.pages, current.pages, where);
      // I6: flytting og bytting mister og dupliserer ingenting.
      if (op.type === 'swapItems' || op.type === 'movePage') assert.deepEqual(refsOf(result), refsOf(current), where);
      if (op.type === 'setTemplate') {
        const before = refCounts(current);
        for (const [ref, n] of refCounts(result)) assert.ok(n <= before.get(ref), `${where}: ${ref} ble flere`);
      }
      current = result;
    }
    // I11: tegning, advarsler og ubrukte tåler at 30 % av minnene og bildene er slettet.
    const fewer = entries.filter(() => rng() > 0.3).map((e) => ({ ...e, media: e.media.filter(() => rng() > 0.3) }));
    for (const damaged of [makeCtx(fewer, children), makeCtx(fewer, children.slice(1)), makeCtx()]) {
      for (const p of current.pages) {
        p.items.forEach((_, slot) => {
          const r = resolveSlot(current, p, slot, damaged);
          assert.ok(['ok', 'empty', 'stale'].includes(r.state), `frø ${seed}`);
        });
      }
      lint(current, damaged);
      // I12: ubrukt og brukt overlapper aldri.
      const tray = trayUnits(current, damaged);
      const used = usedRefs(current);
      for (const unit of tray.photos) assert.ok(!used.media.has(unit.mediaId), `frø ${seed}: bilde både brukt og ubrukt`);
      for (const unit of tray.texts) assert.ok(!used.texts.has(unit.entryId), `frø ${seed}: tekst både brukt og ubrukt`);
    }
  }
  // Testen er bare verdt noe om begge utfallene faktisk forekommer, for alle typer.
  assert.ok(appliedCount > 20000, `bare ${appliedCount} operasjoner ble brukt`);
  assert.ok(skippedCount > 20000, `bare ${skippedCount} operasjoner ble avvist`);
  assert.deepEqual([...seen].sort(), [...OP_TYPES].sort());
});

test('fletting: to lister med endringer kan brukes i begge rekkefølger uten at boka blir ugyldig (300 frø)', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const { doc, ctx, alt } = bookFor(seed);
    const rng = mulberry32(seed * 104729);
    const next = opGenerator(rng, ctx, { altPages: [alt] });
    // A og B lages mot grunnboka hver for seg, slik to personer ville gjort.
    const record = (count) => {
      const ops = [];
      let current = doc;
      for (let i = 0; i < count; i++) {
        const op = next(current);
        const result = apply(current, op);
        if (result !== current) ops.push(op);
        current = result;
      }
      return { ops, doc: current };
    };
    const a = record(30);
    const b = record(30);
    const ab = applyAll(a.doc, b.ops);
    const ba = applyAll(b.doc, a.ops);
    for (const [name, merged] of [['A så B', ab], ['B så A', ba]]) {
      try {
        assert.deepEqual(validateDoc(merged), merged);
      } catch (error) {
        assert.fail(`frø ${seed}, ${name}: ${error.field ?? ''} ${error.message}`);
      }
    }
    assert.deepEqual(applyAll(doc, [...a.ops, ...b.ops]), ab);
  }
});
