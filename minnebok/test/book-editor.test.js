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

// ---------- Økta: lagring, konflikter og ulagret kopi fra sist ----------
//
// session.js bruker localStorage, document og window. Her får den små stand-ins, og
// klokka styres av testen (mock.timers), så pausene mellom forsøk ikke tar ekte tid.

const memoryStorage = new Map();
globalThis.localStorage = {
  getItem: (key) => (memoryStorage.has(key) ? memoryStorage.get(key) : null),
  setItem: (key, value) => memoryStorage.set(key, String(value)),
  removeItem: (key) => memoryStorage.delete(key),
  key: (i) => [...memoryStorage.keys()][i] ?? null,
  get length() {
    return memoryStorage.size;
  },
};
const noop = () => {};
globalThis.document ??= { addEventListener: noop, removeEventListener: noop, visibilityState: 'visible' };
globalThis.window ??= { addEventListener: noop, removeEventListener: noop };

const { EditorSession, readPending } = await import('../web/js/book/editor/session.js');

const conflict = () => Object.assign(new Error('Boka er endret'), { status: 409, code: 'version_conflict', extra: {} });
const offline = () => Object.assign(new Error('Ingen forbindelse'), { status: 0, code: 'network' });
const settle = async (t, ms = 0) => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  t.mock.timers.tick(ms);
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** Et nytt forslag for hele boka (nytt frø), slik «Nytt forslag» lager det. */
function newSuggestion(doc) {
  const inner = doc.pages.slice(1, -1).reverse();
  return apply(doc, { type: 'setPages', pages: [doc.pages[0], ...inner, doc.pages.at(-1)], seed: doc.options.seed + 1 });
}

test('en gammel ulagret kopi med nytt forslag overskriver ikke det andre har lagret siden – brukeren spørres', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  memoryStorage.clear();
  const { doc: v1 } = makeBook(30, 5);
  const kari = newSuggestion(v1);
  localStorage.setItem('minnebok:book:B1:pending:kari', JSON.stringify({ baseVersion: 1, base: v1, mine: kari, at: Date.now(), userId: 'kari' }));
  const ola = apply(v1, { type: 'addPage', pageId: 'olaside', afterPageId: v1.pages[3].id, template: 'p1' });
  const server = { id: 'B1', version: 7, doc: ola, updatedBy: { id: 'ola', name: 'Ola' } };

  for (const answer of ['theirs', 'mine']) {
    localStorage.setItem('minnebok:book:B1:pending:kari', JSON.stringify({ baseVersion: 1, base: v1, mine: kari, at: Date.now(), userId: 'kari' }));
    const puts = [];
    const asked = [];
    const api = { putBook: async (f, b, body) => (puts.push(body), { book: { version: 8 } }), book: async () => ({ book: server }) };
    const session = new EditorSession({
      api,
      familyId: 'F',
      book: server,
      userId: 'kari',
      askRestore: async (info) => (asked.push(info), answer),
    });
    // Før svaret: den lagrede boka, urørt, og ingenting sendes.
    assert.equal(session.getState().doc, ola);
    assert.equal(session.getState().restored, false);
    await settle(t, 0);
    assert.equal(asked.length, 1, `spurt (${answer})`);
    assert.equal(asked[0].name, 'Ola');
    assert.equal(asked[0].replaced, true);
    if (answer === 'theirs') {
      assert.ok(session.getState().doc.pages.some((page) => page.id === 'olaside'), 'Olas side står');
      await settle(t, 2000);
      assert.equal(puts.length, 0, 'ingenting lagres');
      assert.equal(localStorage.getItem('minnebok:book:B1:pending:kari'), null, 'kopien er ryddet bort');
    } else {
      assert.equal(session.getState().doc.options.seed, kari.options.seed, 'mitt forslag er hentet fram');
      assert.equal(session.getState().canUndo, true, 'og kan angres');
      await session.flush();
      assert.equal(puts.length, 1);
      assert.equal(puts[0].baseVersion, 7);
    }
    session.dispose();
  }
});

test('en ulagret kopi hentes fram av den som skrev den – ikke av en annen som logger inn på samme enhet', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  memoryStorage.clear();
  const { doc } = makeBook(20, 3);
  const mine = apply(doc, { type: 'setBook', patch: { title: 'Sommeren' } });
  const book = { id: 'B2', version: 4, doc };
  localStorage.setItem('minnebok:book:B2:pending:kari', JSON.stringify({ baseVersion: 4, base: doc, mine, at: Date.now(), userId: 'kari' }));
  localStorage.setItem('minnebok:book:B2:pending', JSON.stringify({ baseVersion: 4, base: doc, mine, at: Date.now() }));

  assert.equal(readPending('B2', book, 'ola'), null, 'Ola får ikke Karis kopi');
  assert.equal(localStorage.getItem('minnebok:book:B2:pending'), null, 'den gamle kopien uten eier er ryddet bort');

  const puts = [];
  const api = { putBook: async (f, b, body) => (puts.push(body), { book: { version: 5 } }), book: async () => ({ book }) };
  const session = new EditorSession({ api, familyId: 'F', book, userId: 'kari' });
  // Samme versjon: bare mitt eget arbeid, hentes fram uten spørsmål – som et angresteg.
  assert.equal(session.getState().restored, true);
  assert.equal(session.getState().doc.title, 'Sommeren');
  assert.equal(session.getState().canUndo, true);
  await session.flush();
  assert.equal(puts[0].baseVersion, 4);
  session.dispose();
});

test('mange konflikter på rad: økta venter litt og prøver igjen mot en fersk versjon i stedet for å bli stående fast', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  memoryStorage.clear();
  const { doc } = makeBook(20, 3);
  const server = { id: 'B3', version: 1, doc };
  let olaBusy = true;
  let n = 0;
  let fetches = 0;
  const api = {
    async putBook(f, b, body) {
      // Ola lagrer rett før hver eneste av Karis lagringer.
      if (olaBusy) {
        server.doc = apply(server.doc, { type: 'setBook', patch: { title: `Ola ${++n}` } });
        server.version += 1;
      }
      if (body.baseVersion !== server.version) throw conflict();
      server.doc = body.doc;
      server.version += 1;
      return { book: { version: server.version } };
    },
    async book() {
      fetches += 1;
      return { book: { ...server, updatedBy: { id: 'ola', name: 'Ola' } } };
    },
  };
  const session = new EditorSession({ api, familyId: 'F', book: { ...server }, userId: 'kari' });
  session.apply([{ type: 'setBook', patch: { theme: 'varm' } }]);
  for (let i = 0; i < 6; i += 1) await session.flush();
  assert.notEqual(session.getState().save, 'error', 'ingen blindvei');
  assert.equal(session.getState().save, 'retry', 'venter litt før neste forsøk');

  olaBusy = false;
  const before = fetches;
  // Pausen går ut av seg selv …
  await settle(t, 60_000);
  assert.equal(session.getState().save, 'saved');
  assert.equal(server.doc.theme, 'varm', 'Karis endring kom fram');
  assert.ok(fetches >= before);
  assert.equal(server.doc.title, `Ola ${n}`, 'og Olas siste tittel står');
  session.dispose();
});

test('«Prøv igjen» etter en feil begynner tellingen på nytt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  memoryStorage.clear();
  const { doc } = makeBook(20, 3);
  let reject = true;
  const api = {
    async putBook() {
      if (reject) throw Object.assign(new Error('Noe er galt med boka.'), { status: 400, code: 'invalid' });
      return { book: { version: 2 } };
    },
    async book() {
      return { book: { id: 'B4', version: 1, doc } };
    },
  };
  const session = new EditorSession({ api, familyId: 'F', book: { id: 'B4', version: 1, doc }, userId: 'kari' });
  session.apply([{ type: 'setBook', patch: { theme: 'natt' } }]);
  await session.flush();
  assert.equal(session.getState().save, 'error');
  reject = false;
  await session.retry();
  assert.equal(session.getState().save, 'saved');
  session.dispose();
});

test('en lagring som kom fram selv om svaret ble borte, kjennes igjen: ingen fletting, ingenting tapt, angre virker', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  memoryStorage.clear();
  const { doc: v5, entries } = makeBook(30, 5);
  const server = { id: 'B5', version: 5, doc: v5 };
  let dropResponse = true;
  const api = {
    async putBook(f, b, { doc, baseVersion }) {
      if (baseVersion !== server.version) throw conflict();
      server.doc = JSON.parse(JSON.stringify(doc));
      server.version += 1;
      if (dropResponse) {
        dropResponse = false;
        throw offline();
      }
      return { book: { version: server.version } };
    },
    async book() {
      return { book: { ...server, updatedBy: { id: 'kari', name: 'Kari' } } };
    },
  };
  const session = new EditorSession({ api, familyId: 'F', book: { id: 'B5', version: 5, doc: v5 }, userId: 'kari' });
  session.apply([{ type: 'addPage', pageId: 'nyside', afterPageId: v5.pages[2].id, template: 'p1' }]);
  await session.flush();
  assert.equal(session.getState().save, 'retry');
  assert.equal(server.version, 6, 'lagringen kom fram');

  const photo = entries.find((entry) => entry.media?.length);
  const item = { entryId: photo.id, mediaId: photo.media[0].id };
  session.apply([{ type: 'placeItem', pageId: 'nyside', slot: 0, item }]);
  await session.flush();
  await settle(t, 0);
  const onPage = (d) => d.pages.find((page) => page.id === 'nyside')?.items[0];
  assert.deepEqual(onPage(session.getState().doc), item);
  assert.deepEqual(onPage(server.doc), item, 'bildet er lagret');
  assert.equal(session.getState().notice, null, 'ingen beskjed om fletting med meg selv');
  assert.equal(session.getState().canUndo, true, 'angrehistorikken er i behold');
  assert.equal(session.getState().save, 'saved');
  session.dispose();
});

test('en side som er ny for grunnlaget, men finnes hos dem (min egen lagring), regnes ikke som tapt', () => {
  const { doc, entries } = makeBook(30, 6);
  const added = apply(doc, { type: 'addPage', pageId: 'nyside', afterPageId: doc.pages[2].id, template: 'p1' });
  const photo = entries.find((entry) => entry.media?.length);
  const mine = apply(added, { type: 'placeItem', pageId: 'nyside', slot: 0, item: { entryId: photo.id, mediaId: photo.media[0].id } });
  // Deres = min første lagring (siden uten bilde) pluss en annens tittel.
  const theirs = apply(added, { type: 'setBook', patch: { title: 'Annen tittel' } });
  const { doc: merged, lost } = merge3(doc, mine, theirs);
  assert.equal(lost, 0);
  assert.equal(merged.pages.filter((page) => page.id === 'nyside').length, 1);
  assert.equal(merged.pages.find((page) => page.id === 'nyside').items[0].entryId, photo.id);
  assert.equal(merged.title, 'Annen tittel');
});
