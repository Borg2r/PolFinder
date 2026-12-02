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
import { suggest } from '../shared/book/suggest.js';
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
// Hvor mange tegn lageret har plass til, for testene med fullt lager.
let storageQuota = Infinity;
const storageUsed = () => [...memoryStorage].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
globalThis.localStorage = {
  getItem: (key) => (memoryStorage.has(key) ? memoryStorage.get(key) : null),
  setItem: (key, value) => {
    const old = memoryStorage.has(key) ? key.length + memoryStorage.get(key).length : 0;
    if (storageUsed() - old + key.length + String(value).length > storageQuota) {
      throw Object.assign(new Error('Lageret er fullt'), { name: 'QuotaExceededError' });
    }
    memoryStorage.set(key, String(value));
  },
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
  const { doc: merged, lost } = merge3(doc, mine, theirs, [added]);
  assert.equal(lost, 0);
  assert.equal(merged.pages.filter((page) => page.id === 'nyside').length, 1);
  assert.equal(merged.pages.find((page) => page.id === 'nyside').items[0].entryId, photo.id);
  assert.equal(merged.title, 'Annen tittel');
});

// ---------- En lagring som kom fram, og så endret en annen siden den la til ----------

/** Boka med en ny side med to bildeplasser (bilde 1 på første), og tre bilder å velge mellom. */
function landedPage() {
  const { doc, entries } = makeBook(30, 6);
  const photos = entries.filter((entry) => entry.media?.length).slice(0, 3).map((entry) => ({ entryId: entry.id, mediaId: entry.media[0].id }));
  const added = apply(doc, { type: 'addPage', pageId: 'nyside', afterPageId: doc.pages[2].id, template: 'p2-ll' });
  const landed = apply(added, { type: 'placeItem', pageId: 'nyside', slot: 0, item: photos[0] });
  return { doc, landed, photos };
}
const slotOf = (doc, slot) => doc.pages.find((page) => page.id === 'nyside').items[slot];

test('en side min lagring la til (svaret ble borte), og som en annen har endret siden: det de gjorde, står', () => {
  const { doc, landed, photos } = landedPage();
  // Kari bytter bildet på den nye siden etter at lagringen min kom fram.
  const theirs = apply(landed, { type: 'placeItem', pageId: 'nyside', slot: 0, item: photos[1] });
  // Bildet mitt kom fram, og Kari byttet det etterpå: ingenting av mitt er tapt.
  const after = merge3(doc, landed, theirs, [landed]);
  assert.deepEqual(slotOf(after.doc, 0), photos[1], 'Karis bilde står');
  assert.equal(after.lost, 0);
  // Uten å vite hva som ble sendt, kan ingenting skrives over: Karis bilde står, og det sies fra.
  const unknown = merge3(doc, landed, theirs);
  assert.deepEqual(slotOf(unknown.doc, 0), photos[1]);
  assert.equal(unknown.lost, 1);
  // Endret jeg bildet igjen etter lagringen, har vi begge endret det: hennes står, og jeg får vite det.
  const changedAgain = apply(landed, { type: 'placeItem', pageId: 'nyside', slot: 0, item: photos[2] });
  const both = merge3(doc, changedAgain, theirs, [landed]);
  assert.deepEqual(slotOf(both.doc, 0), photos[1]);
  assert.equal(both.lost, 1);

  // Det jeg har gjort med siden etter lagringen, kommer med der ingen andre har vært.
  const mine = apply(landed, { type: 'placeItem', pageId: 'nyside', slot: 1, item: photos[2] });
  const result = merge3(doc, mine, theirs, [landed]);
  assert.deepEqual([slotOf(result.doc, 0), slotOf(result.doc, 1)], [photos[1], photos[2]]);
  assert.equal(result.lost, 0);

  // Har Kari byttet mal på siden, blir den stående – også når jeg har byttet mal selv.
  const relaid = apply(landed, { type: 'setTemplate', pageId: 'nyside', template: 'p2-pp' });
  const mineRelaid = apply(landed, { type: 'setTemplate', pageId: 'nyside', template: 'p3-row' });
  const kept = merge3(doc, mineRelaid, relaid, [landed]);
  assert.equal(kept.lost, 1);
  assert.equal(kept.doc.pages.find((page) => page.id === 'nyside').template, 'p2-pp');
  const untouched = merge3(doc, landed, relaid, [landed]);
  assert.equal(untouched.lost, 0, 'har jeg ikke endret siden etter lagringen, er ingenting tapt');
  assert.equal(untouched.doc.pages.find((page) => page.id === 'nyside').template, 'p2-pp');
  // Ingen har rørt siden: min mal gjelder.
  const titled = apply(landed, { type: 'setBook', patch: { title: 'Annen tittel' } });
  const mineWins = merge3(doc, mineRelaid, titled, [landed]);
  assert.equal(mineWins.lost, 0);
  assert.equal(mineWins.doc.pages.find((page) => page.id === 'nyside').template, 'p3-row');
  assert.equal(mineWins.doc.title, 'Annen tittel');
});

test('økta: svaret ble borte, Kari endret den nye siden, og så kom 409 – Karis bilde blir stående', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  memoryStorage.clear();
  const { doc: v5, photos } = (() => {
    const { doc, entries } = makeBook(30, 6);
    return { doc, photos: entries.filter((entry) => entry.media?.length).slice(0, 3).map((entry) => ({ entryId: entry.id, mediaId: entry.media[0].id })) };
  })();
  const server = { id: 'B6', version: 5, doc: v5, updatedBy: { id: 'kari', name: 'Kari' } };
  let dropResponse = true;
  const puts = [];
  const api = {
    async putBook(f, b, { doc, baseVersion }) {
      puts.push(baseVersion);
      if (baseVersion !== server.version) throw conflict();
      server.doc = JSON.parse(JSON.stringify(doc));
      server.version += 1;
      server.updatedBy = { id: 'ola', name: 'Ola' };
      if (dropResponse) {
        dropResponse = false;
        throw offline();
      }
      return { book: { version: server.version } };
    },
    async book() {
      return { book: JSON.parse(JSON.stringify(server)) };
    },
  };
  const session = new EditorSession({ api, familyId: 'F', book: { id: 'B6', version: 5, doc: v5 }, userId: 'ola' });
  session.apply([
    { type: 'addPage', pageId: 'nyside', afterPageId: v5.pages[2].id, template: 'p2-ll' },
    { type: 'placeItem', pageId: 'nyside', slot: 0, item: photos[0] },
  ]);
  await session.flush();
  assert.equal(session.getState().save, 'retry');
  assert.equal(server.version, 6, 'lagringen kom fram');
  // Ola legger et bilde til i den andre plassen mens han venter.
  session.apply([{ type: 'placeItem', pageId: 'nyside', slot: 1, item: photos[2] }]);

  // Kari bytter det første bildet på den nye siden før Ola får prøvd igjen.
  server.doc = apply(server.doc, { type: 'placeItem', pageId: 'nyside', slot: 0, item: photos[1] });
  server.version = 7;
  server.updatedBy = { id: 'kari', name: 'Kari' };
  await settle(t, 2000);
  await settle(t, 0);
  const page = server.doc.pages.find((item) => item.id === 'nyside');
  assert.deepEqual(page.items[0], photos[1], 'Karis bilde står');
  assert.deepEqual(page.items[1], photos[2], 'og Olas nye bilde kom med');
  assert.equal(session.getState().notice?.name, 'Kari');
  assert.equal(session.getState().notice?.lost, 0);
  assert.equal(session.getState().save, 'saved');
  session.dispose();
});

test('ulagret kopi med en lagring som kom fram etter at siden ble lukket: andres endring på siden blir ikke overskrevet', () => {
  memoryStorage.clear();
  const { doc, landed, photos } = landedPage();
  // Siden ble lukket mens lagringen var på vei. Den kom fram, og Kari endret siden etterpå.
  localStorage.setItem('minnebok:book:B7:pending:ola', JSON.stringify({ baseVersion: 5, base: doc, mine: landed, sent: [landed], at: Date.now(), userId: 'ola' }));
  const theirs = apply(landed, { type: 'placeItem', pageId: 'nyside', slot: 0, item: photos[1] });
  assert.equal(readPending('B7', { id: 'B7', version: 7, doc: theirs }, 'ola'), null, 'ingenting av mitt å hente fram');
  assert.equal(localStorage.getItem('minnebok:book:B7:pending:ola'), null, 'kopien er ryddet bort');
});

// ---------- Spørsmålet om en ulagret kopi: den blir liggende til brukeren har svart ----------

test('en kopi brukeren ikke har svart på, overlever at editoren lukkes, appen legges bort og siden lukkes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { doc: v1 } = makeBook(30, 5);
  const ola = apply(v1, { type: 'setBook', patch: { title: 'Olas tittel' } });
  const server = { id: 'B8', version: 7, doc: ola, updatedBy: { id: 'ola', name: 'Ola' } };
  // Kari la til en side for over et døgn siden, men det ble aldri lagret. Ola har lagret siden.
  const kari = apply(v1, { type: 'addPage', pageId: 'kariside', afterPageId: v1.pages[3].id, template: 'p1' });
  const copy = { baseVersion: 1, base: v1, mine: kari, at: Date.now() - 25 * 60 * 60 * 1000, userId: 'kari' };
  const api = { putBook: async () => ({ book: { version: 8 } }), book: async () => ({ book: server }) };
  const stored = () => localStorage.getItem('minnebok:book:B8:pending:kari') ?? localStorage.getItem('minnebok:book:B8:offer:kari');
  const open = (askRestore) => new EditorSession({ api, familyId: 'F', book: server, userId: 'kari', askRestore });
  const never = () => new Promise(() => {});

  const leaving = {
    'editoren lukkes': (session) => session.dispose(),
    'siden lukkes': (session) => session.onPageHide(),
    'appen legges bort': (session) => {
      document.visibilityState = 'hidden';
      session.onHidden();
      document.visibilityState = 'visible';
    },
  };
  for (const [label, leave] of Object.entries(leaving)) {
    memoryStorage.clear();
    localStorage.setItem('minnebok:book:B8:pending:kari', JSON.stringify(copy));
    const session = open(never);
    await settle(t, 0);
    leave(session);
    await settle(t, 2000);
    assert.notEqual(stored(), null, `kopien står når ${label}`);
    const again = readPending('B8', server, 'kari');
    assert.equal(again?.ask, true, `og spørsmålet kommer igjen (${label})`);
    assert.ok(again.doc.pages.some((page) => page.id === 'kariside'));
    session.dispose();
  }

  // Lukket uten svar (Escape, tilbake): spørsmålet kommer igjen.
  memoryStorage.clear();
  localStorage.setItem('minnebok:book:B8:pending:kari', JSON.stringify(copy));
  let asked = 0;
  for (const answer of ['later', 'later']) {
    const session = open(async () => (asked += 1, answer));
    await settle(t, 0);
    session.dispose();
  }
  assert.equal(asked, 2, 'spurt hver gang');
  assert.notEqual(stored(), null);

  // «Behold boka slik den er»: kopien er borte for godt.
  const declined = open(async () => 'theirs');
  await settle(t, 0);
  declined.dispose();
  assert.equal(stored(), null);
  assert.equal(readPending('B8', server, 'kari'), null);

  // «Hent fram mine»: kopien blir en del av økta, og er trygg til den er lagret.
  memoryStorage.clear();
  localStorage.setItem('minnebok:book:B8:pending:kari', JSON.stringify(copy));
  const accepted = open(async () => 'mine');
  await settle(t, 0);
  assert.ok(accepted.getState().doc.pages.some((page) => page.id === 'kariside'), 'Karis side er hentet fram');
  assert.equal(accepted.getState().doc.title, 'Olas tittel', 'og Olas tittel står');
  assert.equal(localStorage.getItem('minnebok:book:B8:offer:kari'), null, 'spørsmålet er besvart');
  assert.notEqual(localStorage.getItem('minnebok:book:B8:pending:kari'), null, 'det ulagrede er speilet');
  await accepted.flush();
  assert.equal(stored(), null, 'lagret og ryddet');
  accepted.dispose();
});

test('går brukeren fra spørsmålet og redigerer videre uten at det blir lagret, forsvinner ingen av kopiene', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  const HOUR = 60 * 60 * 1000;
  const { doc: v1 } = makeBook(30, 5);
  const offerKeyB9 = 'minnebok:book:B9:offer:kari';
  const pendingKeyB9 = 'minnebok:book:B9:pending:kari';

  /** Kari la til en side som aldri ble lagret. Ola har lagret siden. Kari går fra spørsmålet, mister nettet og endrer tittelen. */
  async function twoCopies() {
    memoryStorage.clear();
    storageQuota = Infinity;
    const kari = apply(v1, { type: 'addPage', pageId: 'kariside', afterPageId: v1.pages[3].id, template: 'p1' });
    const firstAt = Date.now() - 25 * HOUR;
    localStorage.setItem(pendingKeyB9, JSON.stringify({ baseVersion: 1, base: v1, mine: kari, at: firstAt, userId: 'kari' }));
    const server = { id: 'B9', version: 7, doc: apply(v1, { type: 'setBook', patch: { title: 'Olas tittel' } }), updatedBy: { id: 'ola', name: 'Ola' } };
    const net = { online: true };
    const api = {
      putBook: async (f, b, { doc }) => {
        if (!net.online) throw offline();
        server.version += 1;
        server.doc = doc;
        return { book: { version: server.version } };
      },
      book: async () => ({ book: server }),
    };
    const first = new EditorSession({ api, familyId: 'F', book: { ...server }, userId: 'kari', askRestore: async () => 'later' });
    await settle(t, 0);
    net.online = false;
    first.apply([{ type: 'setBook', patch: { title: 'Karis tittel' } }]);
    await settle(t, 2000);
    first.dispose();
    // Den lukkede økta prøver én gang til før den gir seg (og speiler da kopien på nytt).
    await settle(t, 5000);
    assert.notEqual(localStorage.getItem(offerKeyB9), null, 'den første kopien venter på svar');
    assert.notEqual(localStorage.getItem(pendingKeyB9), null, 'og den nye ligger på sin plass');
    // To dager senere har Ola lagret igjen.
    t.mock.timers.tick(48 * HOUR);
    server.doc = apply(server.doc, { type: 'setBook', patch: { theme: 'natt' } });
    server.version = 9;
    net.online = true;
    return { server, api, firstAt };
  }
  const open = ({ server, api }, answer, asked = []) =>
    new EditorSession({ api, familyId: 'F', book: { ...server }, userId: 'kari', askRestore: async (info) => (asked.push(info), answer) });
  const hasBoth = (doc) => doc.pages.some((page) => page.id === 'kariside') && doc.title === 'Karis tittel';

  // «Hent fram mine»: begge kopiene kommer med, og Olas siste endring står.
  let ctx = await twoCopies();
  const asked = [];
  const accepted = open(ctx, 'mine', asked);
  await settle(t, 0);
  assert.equal(asked.length, 1, 'spurt én gang');
  assert.equal(asked[0].at, ctx.firstAt, 'tiden er den eldste kopiens');
  assert.ok(hasBoth(accepted.getState().doc), 'siden fra den første kopien og tittelen fra den andre');
  assert.equal(accepted.getState().doc.theme, 'natt', 'og Olas endring står');
  await accepted.flush();
  assert.ok(hasBoth(ctx.server.doc), 'og alt er lagret');
  assert.equal(localStorage.getItem(offerKeyB9), null);
  accepted.dispose();

  // Går fra spørsmålet igjen: den sammenslåtte kopien venter, og gir det samme neste gang.
  ctx = await twoCopies();
  const later = open(ctx, 'later');
  await settle(t, 0);
  later.dispose();
  assert.equal(localStorage.getItem(pendingKeyB9), null, 'bare én kopi venter nå');
  const again = readPending('B9', ctx.server, 'kari');
  assert.ok(again.ask && hasBoth(again.doc), 'og den har begge endringene');

  // «Behold boka slik den er»: begge er borte.
  const declined = open(ctx, 'theirs');
  await settle(t, 0);
  declined.dispose();
  assert.equal(readPending('B9', ctx.server, 'kari'), null);

  // Fullt lager: den sammenslåtte kopien er større enn den som ventet, og får bare plass
  // når kopien den tar med seg, er borte.
  ctx = await twoCopies();
  const smaller = localStorage.getItem(offerKeyB9).length;
  storageQuota = storageUsed();
  const full = open(ctx, 'later');
  await settle(t, 0);
  full.dispose();
  assert.ok(localStorage.getItem(offerKeyB9).length > smaller, 'den sammenslåtte kopien er skrevet');
  storageQuota = Infinity;
  const kept = readPending('B9', ctx.server, 'kari');
  assert.ok(kept?.ask && hasBoth(kept.doc), 'ingen av kopiene er borte');
});

test('to kopier som ikke lar seg slå sammen uten tap, spørres om hver for seg – den nyeste først', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  const HOUR = 60 * 60 * 1000;
  const { doc: v1, ctx } = makeBook(30, 5);
  const offerKeyB12 = 'minnebok:book:B12:offer:kari';
  const pendingKeyB12 = 'minnebok:book:B12:pending:kari';
  const target = v1.pages.slice(1, -1).find((page) => page.items.some((item) => item?.mediaId));
  const slot = target.items.findIndex((item) => item?.mediaId);
  const caption = (doc) => doc.pages.find((page) => page.id === target.id)?.items[slot]?.text ?? null;
  // «Nytt forslag» gir alle sidene nye ID-er (frøet er med i dem).
  function suggestion(doc) {
    const seed = doc.options.seed + 1;
    return apply(doc, { type: 'setPages', pages: suggest({ ...doc, options: { ...doc.options, seed } }, ctx).pages, seed });
  }
  const older = { forslag: suggestion, sletting: (doc) => apply(doc, { type: 'deletePage', pageId: target.id }) };

  /**
   * Kari laget et nytt forslag (eller slettet en side) som aldri ble lagret. Ola har lagret
   * siden. Kari går fra spørsmålet, mister nettet og skriver en bildetekst på en side i den
   * lagrede boka. To dager senere lagrer Ola igjen.
   */
  async function twoCopies(kind) {
    memoryStorage.clear();
    const kari = older[kind](v1);
    localStorage.setItem(pendingKeyB12, JSON.stringify({ baseVersion: 1, base: v1, mine: kari, at: Date.now() - 25 * HOUR, userId: 'kari' }));
    const server = { id: 'B12', version: 7, doc: apply(v1, { type: 'setBook', patch: { title: 'Olas tittel' } }), updatedBy: { id: 'ola', name: 'Ola' } };
    const net = { online: true };
    const api = {
      putBook: async (f, b, { doc }) => {
        if (!net.online) throw offline();
        server.version += 1;
        server.doc = doc;
        return { book: { version: server.version } };
      },
      book: async () => ({ book: server }),
    };
    const first = new EditorSession({ api, familyId: 'F', book: { ...server }, userId: 'kari', askRestore: async () => 'later' });
    await settle(t, 0);
    net.online = false;
    first.apply([{ type: 'setText', pageId: target.id, slot, text: 'Karis bildetekst' }]);
    const newerAt = Date.now();
    await settle(t, 2000);
    first.dispose();
    await settle(t, 5000);
    t.mock.timers.tick(48 * HOUR);
    server.doc = apply(server.doc, { type: 'setBook', patch: { theme: 'natt' } });
    server.version = 9;
    net.online = true;
    return { server, api, kari, newerAt };
  }
  const open = ({ server, api }, answers, asked = []) =>
    new EditorSession({ api, familyId: 'F', book: { ...server }, userId: 'kari', askRestore: async (info) => (asked.push(info), answers[asked.length - 1] ?? 'later') });
  const waiting = () => JSON.parse(localStorage.getItem(offerKeyB12) ?? '[]');

  for (const kind of Object.keys(older)) {
    // «Hent fram mine» på den nyeste: bildeteksten kommer med og lagres. Den eldste spørres det om for seg.
    let ctx2 = await twoCopies(kind);
    let asked = [];
    let session = open(ctx2, ['mine', 'theirs'], asked);
    await settle(t, 0);
    assert.equal(asked.length, 2, `spurt om hver kopi (${kind})`);
    assert.ok(asked[0].at >= ctx2.newerAt && asked[1].at < ctx2.newerAt, `den nyeste først (${kind})`);
    assert.equal(asked[0].lost, 0);
    assert.equal(asked[0].replaced, false);
    assert.equal(asked[1].replaced, kind === 'forslag', `den eldste er et nytt forslag (${kind})`);
    assert.equal(caption(session.getState().doc), 'Karis bildetekst', `bildeteksten er hentet fram (${kind})`);
    assert.equal(session.getState().doc.theme, 'natt', 'og Olas endring står');
    await session.flush();
    assert.equal(caption(ctx2.server.doc), 'Karis bildetekst', `og lagret (${kind})`);
    assert.equal(ctx2.server.doc.options.seed, v1.options.seed, 'den eldste kopien er ikke tatt i bruk');
    assert.equal(localStorage.getItem(offerKeyB12), null, 'begge er besvart');
    session.dispose();

    // «Behold boka slik den er» på den nyeste tar bare den bort: den eldste kan fortsatt hentes fram.
    ctx2 = await twoCopies(kind);
    asked = [];
    session = open(ctx2, ['theirs', 'mine'], asked);
    await settle(t, 0);
    assert.equal(asked.length, 2);
    const doc = session.getState().doc;
    assert.equal(caption(doc), null, `bildeteksten er ikke med (${kind})`);
    if (kind === 'forslag') assert.equal(doc.options.seed, ctx2.kari.options.seed, 'forslaget er hentet fram');
    else assert.ok(!doc.pages.some((page) => page.id === target.id), 'siden er slettet');
    assert.equal(localStorage.getItem(offerKeyB12), null);
    session.dispose();

    // Svarer brukeren bare på den første, venter den andre til neste gang.
    ctx2 = await twoCopies(kind);
    session = open(ctx2, ['mine', 'later']);
    await settle(t, 0);
    session.dispose();
    assert.equal(waiting().length, 1, `den eldste venter fortsatt (${kind})`);
    assert.equal(readPending('B12', ctx2.server, 'kari')?.ask, true);

    // Går brukeren fra det første spørsmålet, venter begge – og den nyeste kommer først igjen.
    ctx2 = await twoCopies(kind);
    session = open(ctx2, ['later']);
    await settle(t, 0);
    session.dispose();
    assert.equal(localStorage.getItem(pendingKeyB12), null);
    assert.equal(waiting().length, 2, `begge venter (${kind})`);
    assert.equal(caption(readPending('B12', ctx2.server, 'kari').doc), 'Karis bildetekst', 'den nyeste først');
  }

  // Begge hentet fram: det nye forslaget gjelder, og bildeteksten er ett «Angre» unna.
  const ctx3 = await twoCopies('forslag');
  const session = open(ctx3, ['mine', 'mine']);
  await settle(t, 0);
  assert.equal(session.getState().doc.options.seed, ctx3.kari.options.seed);
  session.undo();
  assert.equal(caption(session.getState().doc), 'Karis bildetekst', '«Angre» henter bildeteksten fram igjen');
  session.dispose();
});

test('uten nett sendes det samme dokumentet igjen og igjen – men det speiles bare én gang', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  memoryStorage.clear();
  const { doc } = makeBook(30, 5);
  const book = { id: 'B10', version: 3, doc };
  const api = { putBook: async () => Promise.reject(offline()), book: async () => ({ book }) };
  const session = new EditorSession({ api, familyId: 'F', book, userId: 'kari' });
  session.apply([{ type: 'setBook', patch: { title: 'Ny' } }]);
  for (let i = 0; i < 8; i += 1) await settle(t, 31_000);
  const copy = JSON.parse(localStorage.getItem('minnebok:book:B10:pending:kari'));
  assert.equal(copy.mine.title, 'Ny');
  assert.equal(copy.sent.length, 1, 'ett dokument, ikke ett per forsøk');
  session.dispose();
});

test('mitt nye forslag og en annens lagring: beholdes deres versjon (eller lukkes spørsmålet), er forslaget ett «Angre» unna', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  memoryStorage.clear();
  const { doc } = makeBook(30, 5);
  const server = { id: 'B11', version: 4, doc };
  const api = {
    async putBook(f, b, body) {
      if (body.baseVersion !== server.version) throw conflict();
      server.doc = body.doc;
      server.version += 1;
      return { book: { version: server.version } };
    },
    async book() {
      return { book: { ...server, updatedBy: { id: 'ola', name: 'Ola' } } };
    },
  };
  // Lukket spørsmål og «Behold Olas versjon» gir begge 'theirs' (se views/book-editor.js).
  const session = new EditorSession({ api, familyId: 'F', book: { ...server }, userId: 'kari', askReplace: async () => 'theirs' });
  const mine = newSuggestion(doc);
  session.edit(mine);
  // Ola lagrer en ny side rett før Kari.
  server.doc = apply(doc, { type: 'addPage', pageId: 'olaside', afterPageId: doc.pages[3].id, template: 'p1' });
  server.version = 5;
  await session.flush();
  await settle(t, 0);
  const state = session.getState();
  assert.equal(state.doc, server.doc, 'Olas versjon gjelder');
  assert.equal(server.version, 5, 'og ingenting ble lagret over den');
  assert.equal(state.notice?.dropped, true, 'beskjeden sier at forslaget ikke ble brukt');
  assert.equal(state.canUndo, true);

  session.undo();
  assert.equal(session.getState().doc.options.seed, mine.options.seed, '«Angre» henter forslaget fram igjen');
  await session.flush();
  assert.equal(server.version, 6);
  assert.equal(server.doc.options.seed, mine.options.seed, 'og det kan lagres');
  session.dispose();
});
