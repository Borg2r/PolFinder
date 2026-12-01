// Bøker gjennom API-et: lagring, roller, samtidige endringer og skillet mellom familier.

import test from 'node:test';
import assert from 'node:assert/strict';
import { newDoc } from '../shared/book/model.js';
import { newId } from '../shared/ids.js';
import { HOUR, startApp } from './helpers.js';

async function household(t) {
  const app = await startApp();
  t.after(() => app.close());
  const kari = app.login('kari@example.no', 'Kari');
  const family = app.seedFamily(kari, 'Familien Hansen');
  const ola = app.login('ola@example.no', 'Ola');
  app.addMember(family, ola, 'editor');
  const bestemor = app.login('bestemor@example.no', 'Bestemor');
  app.addMember(family, bestemor, 'viewer');
  const emma = app.seedChild(family, { name: 'Emma' });
  return { app, kari, ola, bestemor, family, emma, base: `/api/families/${family.id}` };
}

const doc2026 = (fields = {}) => newDoc({ title: 'Året vårt 2026', year: 2026, ...fields });

test('en bok lagres, hentes og listes med tittel, år og sidetall hentet fra dokumentet', async (t) => {
  const { kari, bestemor, base, emma } = await household(t);
  const bid = newId();
  const created = await kari.put(`${base}/books/${bid}`, { doc: doc2026({ childIds: [emma.id] }), baseVersion: 0 });
  assert.equal(created.status, 201);
  const { book } = created.body;
  assert.equal(book.id, bid);
  assert.equal(book.version, 1);
  assert.equal(book.title, 'Året vårt 2026');
  assert.equal(book.year, 2026);
  assert.equal(book.pageCount, 2);
  assert.equal(book.coverMediaId, null);
  assert.deepEqual(book.updatedBy, { id: kari.user.id, name: 'Kari' });
  assert.deepEqual(book.doc.childIds, [emma.id]);
  assert.equal(book.doc.pages[0].template, 'cover');

  const fetched = await bestemor.get(`${base}/books/${bid}`);
  assert.equal(fetched.status, 200);
  assert.deepEqual(fetched.body.book, book);

  const list = await bestemor.get(`${base}/books`);
  assert.equal(list.status, 200);
  assert.equal(list.body.books.length, 1);
  assert.equal(list.body.books[0].doc, undefined, 'lista har ikke med hele dokumentet');
  assert.equal(list.body.books[0].title, 'Året vårt 2026');
});

test('lista viser nyeste år først, og sist endret først innen året', async (t) => {
  const { app, kari, base } = await household(t);
  const [a, b, c] = [newId(), newId(), newId()];
  await kari.put(`${base}/books/${a}`, { doc: newDoc({ title: 'A', year: 2025 }), baseVersion: 0 });
  app.clock.advance(HOUR);
  await kari.put(`${base}/books/${b}`, { doc: newDoc({ title: 'B', year: 2026 }), baseVersion: 0 });
  app.clock.advance(HOUR);
  await kari.put(`${base}/books/${c}`, { doc: newDoc({ title: 'C', year: 2026 }), baseVersion: 0 });
  const titles = (await kari.get(`${base}/books`)).body.books.map((book) => book.title);
  assert.deepEqual(titles, ['C', 'B', 'A']);
});

test('lagring øker versjonen, og en utdatert versjon gir konflikt i stedet for å overskrive', async (t) => {
  const { kari, ola, base } = await household(t);
  const bid = newId();
  await kari.put(`${base}/books/${bid}`, { doc: doc2026(), baseVersion: 0 });

  const olas = await ola.put(`${base}/books/${bid}`, { doc: doc2026({ title: 'Olas tittel' }), baseVersion: 1 });
  assert.equal(olas.status, 200);
  assert.equal(olas.body.book.version, 2);
  assert.deepEqual(olas.body.book.updatedBy, { id: ola.user.id, name: 'Ola' });

  // Kari har fortsatt versjon 1 åpen og lagrer sin endring.
  const karis = await kari.put(`${base}/books/${bid}`, { doc: doc2026({ title: 'Karis tittel' }), baseVersion: 1 });
  assert.equal(karis.status, 409);
  assert.equal(karis.body.error.code, 'version_conflict');
  assert.equal(karis.body.current.version, 2);
  assert.equal(karis.body.current.title, 'Olas tittel');
  assert.equal((await kari.get(`${base}/books/${bid}`)).body.book.title, 'Olas tittel');

  // Med riktig versjon går det.
  const retry = await kari.put(`${base}/books/${bid}`, { doc: doc2026({ title: 'Karis tittel' }), baseVersion: 2 });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.book.version, 3);
});

test('samme lagring sendt to ganger (svaret forsvant) er ingen konflikt og gir ingen ny versjon', async (t) => {
  const { kari, ola, base } = await household(t);
  const bid = newId();
  await kari.put(`${base}/books/${bid}`, { doc: doc2026(), baseVersion: 0 });
  const change = { doc: doc2026({ title: 'Ny tittel' }), baseVersion: 1 };
  assert.equal((await kari.put(`${base}/books/${bid}`, change)).body.book.version, 2);
  const again = await kari.put(`${base}/books/${bid}`, change);
  assert.equal(again.status, 200);
  assert.equal(again.body.book.version, 2);
  // … men bare for den som faktisk lagret, og bare for nøyaktig samme innhold.
  assert.equal((await ola.put(`${base}/books/${bid}`, change)).status, 409);
  assert.equal((await kari.put(`${base}/books/${bid}`, { doc: doc2026({ title: 'Noe annet' }), baseVersion: 1 })).status, 409);
});

test('en ny bok krever versjon 0, og en ID som er i bruk kan ikke opprettes på nytt', async (t) => {
  const { kari, base } = await household(t);
  const bid = newId();
  assert.equal((await kari.put(`${base}/books/${bid}`, { doc: doc2026(), baseVersion: 3 })).status, 404);
  assert.equal((await kari.put(`${base}/books/${bid}`, { doc: doc2026(), baseVersion: 0 })).status, 201);
  assert.equal((await kari.put(`${base}/books/${bid}`, { doc: doc2026({ title: 'En annen' }), baseVersion: 0 })).status, 409);
});

test('roller: uinnlogget 401, utenforstående 404, leser kan se men ikke endre', async (t) => {
  const { app, kari, ola, bestemor, base } = await household(t);
  const bid = newId();
  await kari.put(`${base}/books/${bid}`, { doc: doc2026(), baseVersion: 0 });
  const fremmed = app.login('fremmed@example.no', 'Fremmed');

  for (const [method, path, body] of [
    ['GET', `${base}/books`],
    ['GET', `${base}/books/${bid}`],
    ['PUT', `${base}/books/${bid}`, { doc: doc2026(), baseVersion: 1 }],
    ['DELETE', `${base}/books/${bid}`],
  ]) {
    const options = body ? { json: body } : {};
    assert.equal((await app.anon.call(method, path, options)).status, 401, `${method} uinnlogget`);
    assert.equal((await fremmed.call(method, path, options)).status, 404, `${method} utenforstående`);
  }
  assert.equal((await bestemor.put(`${base}/books/${bid}`, { doc: doc2026(), baseVersion: 1 })).status, 403);
  assert.equal((await bestemor.put(`${base}/books/${newId()}`, { doc: doc2026(), baseVersion: 0 })).status, 403);
  assert.equal((await bestemor.del(`${base}/books/${bid}`)).status, 403);
  assert.equal((await kari.get(`${base}/books/${bid}`)).body.book.version, 1, 'ingenting ble endret');

  // En bidragsyter kan slette, og sletting to ganger er greit.
  assert.equal((await ola.del(`${base}/books/${bid}`)).status, 204);
  assert.equal((await ola.del(`${base}/books/${bid}`)).status, 204);
  assert.equal((await kari.get(`${base}/books/${bid}`)).status, 404);
  // Den som fortsatt hadde boka åpen, får beskjed om at den er borte.
  assert.equal((await kari.put(`${base}/books/${bid}`, { doc: doc2026(), baseVersion: 1 })).status, 404);
});

test('familier er adskilt: en annen families bok kan verken leses, endres, slettes eller kapres', async (t) => {
  const { app, kari, base, family } = await household(t);
  const bid = newId();
  await kari.put(`${base}/books/${bid}`, { doc: doc2026(), baseVersion: 0 });

  const per = app.login('per@example.no', 'Per');
  const other = app.seedFamily(per, 'Familien Olsen');
  const theirs = `/api/families/${other.id}`;
  const theirChild = app.seedChild(other, { name: 'Mia' });

  // Per bruker sin egen familie i adressen og Karis bok-ID.
  assert.equal((await per.get(`${theirs}/books/${bid}`)).status, 404);
  assert.equal((await per.put(`${theirs}/books/${bid}`, { doc: doc2026({ title: 'Kapret' }), baseVersion: 0 })).status, 404);
  assert.equal((await per.put(`${theirs}/books/${bid}`, { doc: doc2026({ title: 'Kapret' }), baseVersion: 1 })).status, 404);
  assert.equal((await per.del(`${theirs}/books/${bid}`)).status, 204);
  const mine = (await kari.get(`${base}/books/${bid}`)).body.book;
  assert.equal(mine.title, 'Året vårt 2026');
  assert.equal(mine.version, 1);
  assert.deepEqual((await per.get(`${theirs}/books`)).body.books, []);

  // En bok kan ikke handle om en annen families barn.
  const foreign = await kari.put(`${base}/books/${newId()}`, { doc: doc2026({ childIds: [theirChild.id] }), baseVersion: 0 });
  assert.equal(foreign.status, 400);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM books WHERE family_id = ?', family.id).n, 1);
});

test('ugyldige dokumenter avvises med feltnavn, og ingenting lagres', async (t) => {
  const { app, kari, base } = await household(t);
  const put = (body, id = newId()) => kari.put(`${base}/books/${id}`, body);
  const good = doc2026();
  for (const body of [
    {},
    { doc: good },
    { doc: good, baseVersion: -1 },
    { doc: good, baseVersion: '0' },
    { doc: null, baseVersion: 0 },
    { doc: 'bok', baseVersion: 0 },
    { doc: { ...good, year: 1500 }, baseVersion: 0 },
    { doc: { ...good, title: 'x'.repeat(500) }, baseVersion: 0 },
    { doc: { ...good, format: 'a3' }, baseVersion: 0 },
    { doc: { ...good, theme: 'neon' }, baseVersion: 0 },
    { doc: { ...good, schema: 99 }, baseVersion: 0 },
    { doc: { ...good, pages: [] }, baseVersion: 0 },
    { doc: { ...good, pages: [{ id: 'side001', template: 'finnes-ikke', items: [] }, good.pages[1]] }, baseVersion: 0 },
    { doc: { ...good, childIds: ['ikke-en-id'] }, baseVersion: 0 },
    { doc: { ...good, childIds: [newId()] }, baseVersion: 0 },
  ]) {
    const res = await put(body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal(res.body.error.code, 'invalid');
  }
  assert.equal((await put({ doc: good, baseVersion: 0 }, 'ikke-en-id')).status, 400);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM books').n, 0);

  // Ukjente felter fjernes i stedet for å lagres.
  const extra = await put({ doc: { ...good, ondsinnet: '<script>', pages: good.pages.map((page) => ({ ...page, hemmelig: 1 })) }, baseVersion: 0 });
  assert.equal(extra.status, 201);
  assert.equal(extra.body.book.doc.ondsinnet, undefined);
  assert.equal(extra.body.book.doc.pages[0].hemmelig, undefined);
});

test('et barn som slettes, gjør ikke bøkene om det umulige å lagre – men nye barn må finnes', async (t) => {
  const { app, kari, ola, family, emma, base } = await household(t);
  const noah = app.seedChild(family, { name: 'Noah', sort: 1 });
  const bid = newId();
  const created = await kari.put(`${base}/books/${bid}`, { doc: doc2026({ childIds: [emma.id, noah.id] }), baseVersion: 0 });
  assert.equal(created.status, 201);

  // Noah slettes. Redigereren kan ikke ta ham ut av lista, og boka skal fortsatt kunne lagres.
  assert.equal((await kari.del(`${base}/children/${noah.id}`)).status, 204);
  const doc = created.body.book.doc;
  const saved = await ola.put(`${base}/books/${bid}`, { doc: { ...doc, title: 'Året med Emma' }, baseVersion: 1 });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual([saved.body.book.title, saved.body.book.version, saved.body.book.doc.childIds], ['Året med Emma', 2, [emma.id, noah.id]]);

  // Et barn som ikke sto i boka fra før, må finnes i familien – også når boka er der fra før.
  const ghost = await kari.put(`${base}/books/${bid}`, { doc: { ...doc, childIds: [emma.id, newId()] }, baseVersion: 2 });
  assert.equal(ghost.status, 400);
  assert.equal(ghost.body.field, 'doc.childIds');
  const fresh = await kari.put(`${base}/books/${newId()}`, { doc: doc2026({ childIds: [noah.id] }), baseVersion: 0 });
  assert.equal(fresh.status, 400);
  assert.equal((await kari.get(`${base}/books/${bid}`)).body.book.version, 2);
});

test('for store dokumenter og for mange bøker stoppes', async (t) => {
  const { app, kari, family, base } = await household(t);
  const huge = await kari.put(`${base}/books/${newId()}`, { doc: { ...doc2026(), fyll: 'x'.repeat(2 * 1024 * 1024) }, baseVersion: 0 });
  assert.equal(huge.status, 413);

  const doc = JSON.stringify(doc2026());
  for (let i = 0; i < 50; i += 1) {
    app.db.run(
      `INSERT INTO books (id, family_id, title, year, doc, page_count, version, created_at, updated_at) VALUES (?, ?, 'Bok', 2026, ?, 2, 1, 0, 0)`,
      newId(), family.id, doc,
    );
  }
  const full = await kari.put(`${base}/books/${newId()}`, { doc: doc2026(), baseVersion: 0 });
  assert.equal(full.status, 409);
  assert.equal(full.body.error.code, 'limit_reached');
});

test('når familien slettes, forsvinner bøkene', async (t) => {
  const { app, kari, family, base } = await household(t);
  await kari.put(`${base}/books/${newId()}`, { doc: doc2026(), baseVersion: 0 });
  app.db.run('DELETE FROM families WHERE id = ?', family.id);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM books').n, 0);
});
