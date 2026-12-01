// Bokredigererens rene kjerne: angrehistorikken og flettingen av to versjoner av en bok
// (web/js/book/editor/{history,merge}.js). Flettingen er det som sørger for at ingen
// mister arbeid når to i familien redigerer samtidig, så den testes med tilfeldige
// redigeringer i hundrevis av varianter: frøet står i feilmeldingen.

import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDoc } from '../shared/book/model.js';
import { apply, applyAll } from '../shared/book/ops.js';
import { canRedo, canUndo, commit, COALESCE_MS, createHistory, MAX_STEPS, redo, undo } from '../web/js/book/editor/history.js';
import { bookPatch, merge3, sameItem } from '../web/js/book/editor/merge.js';
import { makeBook, mulberry32, opGenerator } from './book-fixtures.js';

/** Bruker n tilfeldige (gyldige og ugyldige) operasjoner. */
function randomEdits(doc, ctx, seed, n) {
  const rng = mulberry32(seed);
  const next = opGenerator(rng, ctx);
  let out = doc;
  for (let i = 0; i < n; i += 1) out = apply(out, next(out));
  return out;
}

const strip = (doc) => JSON.parse(JSON.stringify(doc));

// ---------- Historikken ----------

test('historikken angrer og gjentar hele bilder av boka', () => {
  const a = { v: 'a' };
  const b = { v: 'b' };
  const c = { v: 'c' };
  let h = createHistory(a);
  assert.equal(canUndo(h), false);
  h = commit(h, b, { now: 0 });
  h = commit(h, c, { now: 5000 });
  assert.equal(h.present, c);
  h = undo(h);
  assert.equal(h.present, b);
  assert.equal(canRedo(h), true);
  h = undo(h);
  assert.equal(h.present, a);
  assert.equal(undo(h), h, 'ingenting å angre gir samme historikk');
  h = redo(h);
  assert.equal(h.present, b);
  h = commit(h, c, { now: 9000 });
  assert.equal(canRedo(h), false, 'et nytt steg tømmer det som kunne gjentas');
});

test('samme slags endring på samme sted rett etter hverandre blir ett angresteg', () => {
  let h = createHistory({ v: 0 });
  h = commit(h, { v: 1 }, { key: 'setCrop|p|0', now: 1000 });
  h = commit(h, { v: 2 }, { key: 'setCrop|p|0', now: 1000 + COALESCE_MS - 1 });
  h = commit(h, { v: 3 }, { key: 'setCrop|p|0', now: 1000 + 2 * COALESCE_MS - 2 });
  assert.equal(h.past.length, 1);
  h = commit(h, { v: 4 }, { key: 'setCrop|p|1', now: 3000 });
  assert.equal(h.past.length, 2, 'en annen plass er et nytt steg');
  h = commit(h, { v: 5 }, { key: 'setCrop|p|1', now: 3000 + COALESCE_MS + 1 });
  assert.equal(h.past.length, 3, 'etter en pause er det et nytt steg');
  h = undo(h);
  h = commit(h, { v: 6 }, { key: 'setCrop|p|1', now: 3001 + COALESCE_MS });
  assert.equal(h.past.length, 3, 'etter en angring slås ingenting sammen med det som var');
});

test('historikken husker høyst 100 steg', () => {
  let h = createHistory(0);
  for (let i = 1; i <= MAX_STEPS + 20; i += 1) h = commit(h, i, { now: i * 10_000 });
  assert.equal(h.past.length, MAX_STEPS);
  assert.equal(h.past[0], 20);
});

// ---------- Flettingen ----------

test('lappen til setBook har bare det som er endret', () => {
  const { doc } = makeBook(10, 1);
  assert.equal(bookPatch(doc, doc), null);
  const changed = apply(doc, { type: 'setBook', patch: { theme: 'natt', options: { show: { age: false } } } });
  assert.deepEqual(bookPatch(doc, changed), { theme: 'natt', options: { show: { age: false } } });
});

test('uten endringer hos andre blir flettingen nøyaktig min versjon', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const { doc, ctx } = makeBook(20 + (seed % 40), seed);
    const mine = randomEdits(doc, ctx, seed * 7, 1 + (seed % 25));
    const { doc: merged, lost } = merge3(doc, mine, doc);
    assert.deepEqual(strip(merged), strip(mine), `frø ${seed}`);
    assert.equal(lost, 0, `frø ${seed}`);
  }
});

test('uten endringer hos meg blir flettingen deres versjon, urørt', () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const { doc, ctx } = makeBook(30, seed);
    const theirs = randomEdits(doc, ctx, seed * 13, 10);
    assert.equal(merge3(doc, doc, theirs).doc, theirs, `frø ${seed}`);
  }
});

test('to som redigerer samtidig får alltid en gyldig bok', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const { doc, ctx } = makeBook(25 + (seed % 30), seed);
    const mine = randomEdits(doc, ctx, seed * 31, 1 + (seed % 20));
    const theirs = randomEdits(doc, ctx, seed * 57, 1 + ((seed * 3) % 20));
    const { doc: merged, lost } = merge3(doc, mine, theirs);
    assert.doesNotThrow(() => validateDoc(merged), `frø ${seed}`);
    assert.ok(Number.isInteger(lost) && lost >= 0);
  }
});

test('endringer på hver sin side blir begge med', () => {
  const { doc } = makeBook(40, 4);
  const photoPage = doc.pages.find((page) => page.template === 'p2-ll' || page.template === 'p2-pp' || page.template === 'p3-hero-l' || page.template === 'p3-hero-p' || page.template === 'p4-grid');
  assert.ok(photoPage, 'boka har en side med flere bilder');
  // Jeg bytter to bilder; den andre endrer tittelen og fjerner noe på en annen side.
  const mine = apply(doc, { type: 'swapItems', a: { pageId: photoPage.id, slot: 0 }, b: { pageId: photoPage.id, slot: 1 } });
  const other = doc.pages.find((page, i) => i > 0 && page.id !== photoPage.id && page.items.some((item) => item?.entryId));
  const slot = other.items.findIndex((item) => item?.entryId);
  const theirs = applyAll(doc, [
    { type: 'setBook', patch: { title: 'Sommeren vår' } },
    { type: 'clearSlot', pageId: other.id, slot },
  ]);
  const { doc: merged, lost } = merge3(doc, mine, theirs);
  assert.equal(lost, 0);
  assert.equal(merged.title, 'Sommeren vår');
  const page = merged.pages.find((p) => p.id === photoPage.id);
  assert.ok(sameItem(page.items[0], photoPage.items[1]) && sameItem(page.items[1], photoPage.items[0]), 'byttet er med');
  assert.equal(merged.pages.find((p) => p.id === other.id).items[slot], null, 'den andres fjerning er med');
});

test('sider jeg har lagt til og flyttet, havner etter samme side som hos meg – også når de andre har lagt til sider', () => {
  const { doc } = makeBook(60, 9);
  const n = doc.pages.length;
  const moved = doc.pages[n - 3].id;
  let mine = apply(doc, { type: 'movePage', pageId: moved, toIndex: 2 });
  mine = apply(mine, { type: 'addPage', pageId: 'nyside1', afterPageId: doc.pages[5].id, template: 't1' });
  const theirs = applyAll(doc, [
    { type: 'addPage', pageId: 'deresx1', afterPageId: doc.pages[0].id, template: 'blank' },
    { type: 'deletePage', pageId: doc.pages[8].id },
  ]);
  const { doc: merged, lost } = merge3(doc, mine, theirs);
  assert.equal(lost, 0);
  const ids = merged.pages.map((page) => page.id);
  assert.equal(ids[ids.indexOf(moved) - 1], mine.pages[1].id, 'den flyttede siden står etter samme side som hos meg');
  assert.equal(ids[ids.indexOf('nyside1') - 1], doc.pages[5].id);
  assert.ok(ids.includes('deresx1') && !ids.includes(doc.pages[8].id), 'deres nye side står, deres sletting gjelder');
});

test('en endring på en side de andre har slettet, telles som tapt', () => {
  const { doc } = makeBook(40, 2);
  const target = doc.pages.find((page, i) => i > 0 && page.items.some((item) => item?.mediaId));
  const slot = target.items.findIndex((item) => item?.mediaId);
  const mine = apply(doc, { type: 'setCrop', pageId: target.id, slot, crop: { x: 0.2, y: 0.3, z: 2 } });
  const theirs = apply(doc, { type: 'deletePage', pageId: target.id });
  const { doc: merged, lost } = merge3(doc, mine, theirs);
  assert.equal(lost, 1);
  assert.equal(merged, theirs);
});

test('et nytt forslag for hele boka erstatter sidene og sier fra', () => {
  const { doc } = makeBook(30, 5);
  const mine = apply(doc, { type: 'setPages', pages: doc.pages.slice().reverse().map((p, i, all) => (i === 0 ? all[all.length - 1] : i === all.length - 1 ? all[0] : p)), seed: 77 });
  const theirs = apply(doc, { type: 'setBook', patch: { title: 'Nytt navn' } });
  const result = merge3(doc, mine, theirs);
  assert.equal(result.replaced, true);
  assert.equal(result.doc.options.seed, 77);
  assert.equal(result.doc.title, 'Nytt navn');
});
