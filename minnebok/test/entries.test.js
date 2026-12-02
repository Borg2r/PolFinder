// Minnene – sitater, milepæler og bilder – og tellingene av dem: at samme lagring to
// ganger gir ett minne, at lista kan blas i uten hull og dobbeltføringer, at sletting kan
// angres en stund, og at ingen kan lese eller endre noe utenfor sin egen familie og rolle.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { MAX_ENTRIES_PER_FAMILY } from '../server/routes/entries.js';
import { newId } from '../shared/ids.js';
import { DAY, fakeJpeg, HOUR, MINUTE, startApp, T0 } from './helpers.js';

const iso = (ms) => new Date(ms).toISOString();

/**
 * Familien Hansen: Kari (eier), Ola (bidragsyter) og Bestemor (leser), med barna Emma og
 * Noah. Ved siden av finnes Familien Olsen, som Per eier, med barnet Fremmed.
 */
async function household(t, env = {}) {
  const app = await startApp(env);
  t.after(() => app.close());
  const kari = app.login('kari@example.no', 'Kari');
  const family = app.seedFamily(kari, 'Familien Hansen');
  const ola = app.login('ola@example.no', 'Ola');
  app.addMember(family, ola, 'editor');
  const bestemor = app.login('bestemor@example.no', 'Bestemor');
  app.addMember(family, bestemor, 'viewer');
  const per = app.login('per@example.no', 'Per');
  const other = app.seedFamily(per, 'Familien Olsen');
  const emma = app.seedChild(family, { name: 'Emma', sort: 0 });
  const noah = app.seedChild(family, { name: 'Noah', color: 'c2', sort: 1 });
  const stranger = app.seedChild(other, { name: 'Fremmed' });
  return {
    app, kari, ola, bestemor, per, family, other, emma, noah, stranger,
    base: `/api/families/${family.id}`,
    otherBase: `/api/families/${other.id}`,
  };
}

function refused(res, status, code) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.equal(typeof res.body.error.message, 'string');
  return res;
}

function invalid(res, field) {
  refused(res, 400, 'invalid');
  assert.equal(res.body.field, field);
  return res;
}

const quote = (fields = {}) => ({ type: 'quote', date: '2026-06-01', text: 'Hei', ...fields });

/** Lagrer et minne og forventer at det går bra. Returnerer minnet slik API-et gir det. */
async function save(client, base, fields = {}, id = newId()) {
  const res = await client.put(`${base}/entries/${id}`, quote(fields));
  assert.ok(res.status === 200 || res.status === 201, JSON.stringify(res.body));
  return res.body.entry;
}

const SIZES = { thumb: [480, 360], medium: [1600, 1200], full: [4032, 3024] };

/** Laster opp et bilde i de oppgitte størrelsene og returnerer ID-en. */
async function uploadMedia(client, base, { variants = ['thumb', 'medium', 'full'], takenAt = null } = {}) {
  const id = newId();
  for (const variant of variants) {
    const query = takenAt ? `?takenAt=${takenAt}` : '';
    const res = await client.upload(`${base}/media/${id}/${variant}${query}`, fakeJpeg(...SIZES[variant], 1024));
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  return id;
}

/** Kjører ryddingen og venter til også den delen som sletter filer, er ferdig. */
async function runMaintenance(app) {
  const { tasks } = app.services;
  const original = [...tasks];
  const pending = [];
  tasks.splice(0, tasks.length, ...original.map((task) => () => {
    const result = task();
    pending.push(result);
    return result;
  }));
  try {
    app.app.runMaintenance();
  } finally {
    tasks.splice(0, tasks.length, ...original);
  }
  await Promise.all(pending);
}

const entryRow = (app, id) => app.db.get('SELECT * FROM entries WHERE id = ?', id);
const entryCount = (app, family) => app.db.get('SELECT COUNT(*) AS n FROM entries WHERE family_id = ?', family.id).n;
const mediaRow = (app, id) => app.db.get('SELECT * FROM media WHERE id = ?', id);
const hasFiles = (app, family, mid) => existsSync(app.services.media.path(family.id, mid, 'thumb'));
const idsOf = (res) => res.body.entries.map((entry) => entry.id);

/** Blar gjennom hele lista, side for side. Returnerer sidene. */
async function pages(client, base, query = '') {
  const result = [];
  let cursor = null;
  do {
    const res = await client.get(`${base}/entries?${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    result.push(res.body.entries);
    cursor = res.body.nextCursor;
    assert.ok(result.length < 100, 'lista tar aldri slutt');
  } while (cursor);
  return result;
}

// ---------- Lagre ----------

test('nytt minne: et sitat lagres og kommer tilbake med alle feltene', async (t) => {
  const { app, ola, bestemor, family, emma, base } = await household(t);
  const eid = newId();

  const res = await ola.put(`${base}/entries/${eid}`, {
    type: 'quote', date: '2026-06-01', text: '  «Jeg er ikke trøtt»  ', note: 'Sa hun,\nog sovnet.', childIds: [emma.id], favorite: true,
  });
  assert.equal(res.status, 201);
  const expected = {
    id: eid, type: 'quote', date: '2026-06-01', text: '«Jeg er ikke trøtt»', note: 'Sa hun,\nog sovnet.',
    childIds: [emma.id], media: [], favorite: true,
    createdBy: { id: ola.user.id, name: 'Ola' }, createdAt: iso(T0), updatedAt: iso(T0),
  };
  assert.deepEqual(res.body, { entry: expected });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(entryRow(app, eid).family_id, family.id);

  const one = await bestemor.get(`${base}/entries/${eid}`);
  assert.equal(one.status, 200);
  assert.deepEqual(one.body, { entry: expected });
  const list = await bestemor.get(`${base}/entries`);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body, { entries: [expected], nextCursor: null });
  // HEAD svarer som GET, uten innhold.
  const head = await fetch(`${app.url}${base}/entries`, { method: 'HEAD', headers: { cookie: bestemor.cookie } });
  assert.deepEqual([head.status, (await head.arrayBuffer()).byteLength], [200, 0]);
});

test('nytt minne: det enkleste sitatet har bare type, dato og tekst', async (t) => {
  const { kari, base } = await household(t);
  const eid = newId();
  const res = await kari.put(`${base}/entries/${eid}`, { type: 'quote', date: '2026-06-16', text: 'Hei' });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.entry, {
    id: eid, type: 'quote', date: '2026-06-16', text: 'Hei', note: '', childIds: [], media: [], favorite: false,
    createdBy: { id: kari.user.id, name: 'Kari' }, createdAt: iso(T0), updatedAt: iso(T0),
  });
});

test('nytt minne: milepæl og bildeminne, med bildene i den rekkefølgen de ble sendt', async (t) => {
  const { app, kari, emma, noah, base } = await household(t);
  const first = await uploadMedia(kari, base, { takenAt: '2026-05-17T10:22:31' });
  const second = await uploadMedia(kari, base);
  const third = await uploadMedia(kari, base);

  // Bildeteksten er valgfri, og barna kommer alltid i familiens rekkefølge.
  const photo = await kari.put(`${base}/entries/${newId()}`, {
    type: 'photo', date: '2026-05-17', childIds: [noah.id, emma.id], mediaIds: [second, first],
  });
  assert.equal(photo.status, 201);
  assert.deepEqual(
    { text: photo.body.entry.text, childIds: photo.body.entry.childIds, media: photo.body.entry.media },
    {
      text: '',
      childIds: [emma.id, noah.id],
      media: [
        { id: second, width: 4032, height: 3024, takenAt: null },
        { id: first, width: 4032, height: 3024, takenAt: '2026-05-17T10:22:31' },
      ],
    },
  );
  assert.deepEqual(
    app.db.all('SELECT id, position FROM media WHERE entry_id = ? ORDER BY position', photo.body.entry.id),
    [{ id: second, position: 0 }, { id: first, position: 1 }],
  );

  // Også en milepæl (og et sitat) kan ha bilde.
  const milestone = await kari.put(`${base}/entries/${newId()}`, {
    type: 'milestone', date: '2026-05-18', text: 'Første skritt', childIds: [emma.id], mediaIds: [third],
  });
  assert.equal(milestone.status, 201);
  assert.deepEqual(milestone.body.entry.media.map((media) => media.id), [third]);
  assert.equal(milestone.body.entry.type, 'milestone');
});

test('samme lagring to ganger gir ett minne: 201, så 200, og «sist endret» står', async (t) => {
  const { app, kari, ola, family, emma, noah, base } = await household(t);
  const m1 = await uploadMedia(ola, base);
  const m2 = await uploadMedia(ola, base);
  const eid = newId();
  const body = {
    type: 'photo', date: '2026-06-01', text: '  På stranda ', note: 'Fint vær', childIds: [emma.id, noah.id], mediaIds: [m1, m2], favorite: true,
  };

  const first = await ola.put(`${base}/entries/${eid}`, body);
  assert.equal(first.status, 201);
  app.clock.advance(HOUR);
  // Telefonen fikk aldri svaret og sender det samme en gang til.
  const second = await ola.put(`${base}/entries/${eid}`, body);
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, first.body);
  assert.equal(second.body.entry.updatedAt, iso(T0));

  // Samme innhold fra en annen i familien, med barna i en annen rekkefølge og ID-er gjentatt.
  app.clock.advance(HOUR);
  const third = await kari.put(`${base}/entries/${eid}`, {
    ...body, text: 'På stranda', childIds: [noah.id, emma.id, noah.id], mediaIds: [m1, m2, m1],
  });
  assert.equal(third.status, 200);
  assert.deepEqual(third.body, first.body);

  assert.equal(entryCount(app, family), 1);
  assert.deepEqual(
    { created: entryRow(app, eid).created_at, updated: entryRow(app, eid).updated_at, by: entryRow(app, eid).created_by },
    { created: T0, updated: T0, by: ola.user.id },
  );

  // En virkelig endring flytter «sist endret» – men aldri hvem som opprettet minnet og når.
  const changed = await kari.put(`${base}/entries/${eid}`, { ...body, text: 'På stranda i Mandal', baseUpdatedAt: first.body.entry.updatedAt });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body.entry, {
    ...first.body.entry, text: 'På stranda i Mandal', updatedAt: iso(T0 + 2 * HOUR),
  });
  app.clock.advance(HOUR);
  const again = await ola.put(`${base}/entries/${eid}`, { ...body, text: 'På stranda i Mandal' });
  assert.deepEqual(again.body, changed.body);

  // Rekkefølgen på bildene er innhold: byttes den, er minnet endret.
  const swapped = await ola.put(`${base}/entries/${eid}`, {
    ...body, text: 'På stranda i Mandal', mediaIds: [m2, m1], baseUpdatedAt: changed.body.entry.updatedAt,
  });
  assert.equal(swapped.status, 200);
  assert.deepEqual(swapped.body.entry.media.map((media) => media.id), [m2, m1]);
  assert.equal(swapped.body.entry.updatedAt, iso(T0 + 3 * HOUR));
  assert.equal(entryCount(app, family), 1);
});

test('lagring erstatter hele minnet: det som ikke sendes, er ikke lenger med', async (t) => {
  const { app, kari, emma, noah, base } = await household(t);
  const m1 = await uploadMedia(kari, base);
  const m2 = await uploadMedia(kari, base);
  const m3 = await uploadMedia(kari, base);
  const eid = newId();
  const url = `${base}/entries/${eid}`;
  const created = await kari.put(url, {
    type: 'milestone', date: '2026-06-01', text: 'Syklet uten støttehjul', note: 'I gata', childIds: [emma.id, noah.id],
    mediaIds: [m1, m2, m3], favorite: true,
  });
  app.clock.advance(MINUTE);

  // Ett bilde tas ut, ett barn tas ut, og de to bildene som blir igjen bytter plass.
  const trimmed = await kari.put(url, {
    type: 'milestone', date: '2026-06-02', text: 'Syklet uten støttehjul', childIds: [noah.id], mediaIds: [m3, m1],
    baseUpdatedAt: created.body.entry.updatedAt,
  });
  assert.equal(trimmed.status, 200);
  assert.deepEqual(
    {
      date: trimmed.body.entry.date, note: trimmed.body.entry.note, favorite: trimmed.body.entry.favorite,
      childIds: trimmed.body.entry.childIds, media: trimmed.body.entry.media.map((media) => media.id),
    },
    { date: '2026-06-02', note: '', favorite: false, childIds: [noah.id], media: [m3, m1] },
  );
  // Bildet som ble tatt ut, er et løst bilde igjen (og ryddes bort av seg selv senere).
  assert.deepEqual([mediaRow(app, m2).entry_id, mediaRow(app, m2).position], [null, 0]);
  assert.deepEqual([mediaRow(app, m3).position, mediaRow(app, m1).position], [0, 1]);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM entry_children WHERE entry_id = ?', eid).n, 1);

  // Typen kan endres, og da gjelder reglene for den nye typen.
  const basis = { baseUpdatedAt: trimmed.body.entry.updatedAt };
  invalid(await kari.put(url, { type: 'photo', date: '2026-06-02', ...basis }), 'mediaIds');
  const asQuote = await kari.put(url, { type: 'quote', date: '2026-06-02', text: 'Se, jeg sykler!', ...basis });
  assert.equal(asQuote.status, 200);
  assert.deepEqual([asQuote.body.entry.type, asQuote.body.entry.media, asQuote.body.entry.childIds], ['quote', [], []]);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM media WHERE entry_id = ?', eid).n, 0);
  // Et løst bilde kan brukes i et annet minne.
  assert.equal((await kari.put(`${base}/entries/${newId()}`, { type: 'photo', date: '2026-06-03', mediaIds: [m2] })).status, 201);
});

test('lagring: type, dato, tekst og lister kontrolleres', async (t) => {
  const { app, kari, family, emma, base } = await household(t);
  const put = (body, id = newId()) => kari.put(`${base}/entries/${id}`, body);

  invalid(await put({ date: '2026-06-01', text: 'Hei' }), 'type');
  invalid(await put(quote({ type: 'video' })), 'type');
  invalid(await put(quote({ type: ['quote'] })), 'type');
  invalid(await put(quote({ type: 'Quote' })), 'type');
  invalid(await put(quote({ type: null })), 'type');

  invalid(await put({ type: 'quote', text: 'Hei' }), 'date');
  invalid(await put(quote({ date: '01.06.2026' })), 'date');
  invalid(await put(quote({ date: '2026-02-30' })), 'date');
  invalid(await put(quote({ date: '2026-06-01T12:00:00Z' })), 'date');
  invalid(await put(quote({ date: 20260601 })), 'date');
  invalid(await put(quote({ date: null })), 'date');
  invalid(await put(quote({ date: '1899-12-31' })), 'date');
  // Klokka er 15. juni 2026 kl. 10 UTC. I morgen går (tidssoner), i overmorgen ikke.
  invalid(await put(quote({ date: '2026-06-17' })), 'date');
  invalid(await put(quote({ date: '2199-01-01' })), 'date');

  invalid(await put(quote({ text: '' })), 'text');
  invalid(await put(quote({ text: '  \n ' })), 'text');
  invalid(await put(quote({ text: null })), 'text');
  invalid(await put({ type: 'quote', date: '2026-06-01' }), 'text');
  invalid(await put(quote({ text: 42 })), 'text');
  invalid(await put(quote({ text: ['Hei'] })), 'text');
  invalid(await put(quote({ text: 'a'.repeat(2001) })), 'text');
  invalid(await put({ type: 'milestone', date: '2026-06-01', text: '' }), 'text');
  invalid(await put({ type: 'milestone', date: '2026-06-01', text: 'a'.repeat(201) }), 'text');
  invalid(await put({ type: 'photo', date: '2026-06-01', text: 'a'.repeat(2001), mediaIds: [newId()] }), 'text');
  // Bare usynlige tegn er ikke en tekst.
  invalid(await put(quote({ text: '\u0000\u0001‮⁦' })), 'text');

  invalid(await put(quote({ note: 'a'.repeat(2001) })), 'note');
  invalid(await put(quote({ note: 5 })), 'note');
  invalid(await put(quote({ note: { tekst: 'x' } })), 'note');

  invalid(await put(quote({ childIds: emma.id })), 'childIds');
  invalid(await put(quote({ childIds: { 0: emma.id } })), 'childIds');
  invalid(await put(quote({ childIds: ['tull'] })), 'childIds[0]');
  invalid(await put(quote({ childIds: [emma.id, 7] })), 'childIds[1]');
  invalid(await put(quote({ childIds: [emma.id, null] })), 'childIds[1]');
  invalid(await put(quote({ childIds: [[emma.id]] })), 'childIds[0]');
  invalid(await put(quote({ childIds: [emma.id.toUpperCase()] })), 'childIds[0]');
  invalid(await put(quote({ childIds: Array.from({ length: 21 }, () => newId()) })), 'childIds');
  // Mange gjentakelser av samme ID er fortsatt for mange.
  invalid(await put(quote({ childIds: Array.from({ length: 21 }, () => emma.id) })), 'childIds');

  invalid(await put(quote({ mediaIds: 'alle' })), 'mediaIds');
  invalid(await put(quote({ mediaIds: ['../../etc/passwd'] })), 'mediaIds[0]');
  invalid(await put(quote({ mediaIds: [`${newId()}/full`] })), 'mediaIds[0]');
  invalid(await put(quote({ mediaIds: Array.from({ length: 31 }, () => newId()) })), 'mediaIds');
  invalid(await put({ type: 'photo', date: '2026-06-01', text: 'Uten bilde' }), 'mediaIds');
  invalid(await put({ type: 'photo', date: '2026-06-01', mediaIds: [] }), 'mediaIds');

  invalid(await put(quote({ favorite: 'ja' })), 'favorite');
  invalid(await put(quote({ favorite: 1 })), 'favorite');

  // ID-en i adressen må være en UUID slik nettleseren lager dem.
  invalid(await put(quote(), 'tull'), 'id');
  invalid(await put(quote(), newId().toUpperCase()), 'id');
  invalid(await put(quote(), `${newId()}x`), 'id');
  invalid(await put(quote(), '..%2F..%2Fetc%2Fpasswd'), 'id');
  invalid(await put(quote(), '%25'), 'id');

  // Innholdet må være et JSON-objekt av rimelig størrelse.
  const url = `${base}/entries/${newId()}`;
  refused(await kari.call('PUT', url, { json: [quote()] }), 400, 'invalid');
  refused(await kari.call('PUT', url, { json: null }), 400, 'invalid');
  refused(await kari.call('PUT', url, { bytes: Buffer.from('{"type":"quote",'), type: 'application/json' }), 400, 'invalid');
  assert.equal((await kari.call('PUT', url, { bytes: Buffer.from(JSON.stringify(quote())), type: 'text/plain' })).status, 415);
  assert.equal((await kari.call('PUT', url)).status, 415);
  refused(await put(quote({ text: 'a'.repeat(300 * 1024) })), 413, 'too_large');

  assert.equal(entryCount(app, family), 0);

  // På grensene går det bra.
  assert.equal((await put(quote({ text: 'a'.repeat(2000), note: 'b'.repeat(2000), date: '2026-06-16' }))).status, 201);
  assert.equal((await put({ type: 'milestone', date: '1900-01-01', text: 'a'.repeat(200) })).status, 201);
  assert.equal((await put(quote({ favorite: null, note: null, childIds: null, mediaIds: null }))).status, 201);
  assert.equal(entryCount(app, family), 3);
});

test('lagring: teksten ryddes for usynlige tegn, og tekst som ligner kode er bare tekst', async (t) => {
  const { app, kari, emma, base } = await household(t);

  const tidy = await save(kari, base, { text: ' Hei\u0000 på‮ deg\r\n\r\nNy linje\t! ', note: 'Linje 1\rLinje 2\u0007' });
  assert.equal(tidy.text, 'Hei på deg\n\nNy linje\t!');
  assert.equal(tidy.note, 'Linje 1\nLinje 2');
  // En milepæl er én linje: linjeskift og gjentatt luft blir til ett mellomrom.
  const milestone = await save(kari, base, { type: 'milestone', text: 'Første \n\n  tann   ute' });
  assert.equal(milestone.text, 'Første tann ute');

  const hostile = [
    "'; DROP TABLE entries; --",
    '" OR ""="',
    '%_% \\ %00 ${fid} {{7*7}}',
    '<script>alert(1)</script><img src=x onerror=alert(1)>',
    '👶🏽 Æ e itj trøtt, sa\'n – «æ bare kvile auan» 🙂',
  ];
  for (const text of hostile) {
    const entry = await save(kari, base, { text, note: text, childIds: [emma.id] });
    assert.equal(entry.text, text);
    assert.equal(entry.note, text);
    assert.equal((await kari.get(`${base}/entries/${entry.id}`)).body.entry.text, text);
  }
  assert.equal((await kari.get(`${base}/entries`)).body.entries.length, hostile.length + 2);
  assert.equal(app.db.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'entries'").n, 1);
});

test('lagring: felter klienten ikke bestemmer over, har ingen virkning', async (t) => {
  const { app, kari, ola, per, family, other, base } = await household(t);
  const eid = newId();
  const res = await ola.put(`${base}/entries/${eid}`, {
    ...quote(), id: newId(), familyId: other.id, family_id: other.id, createdBy: { id: per.user.id, name: 'Per' },
    created_by: per.user.id, createdAt: '2000-01-01T00:00:00.000Z', updatedAt: '2000-01-01T00:00:00.000Z',
    deletedAt: '2000-01-01T00:00:00.000Z', media: [{ id: newId() }], ukjent: { dypt: ['nede'] },
  });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.entry, {
    id: eid, type: 'quote', date: '2026-06-01', text: 'Hei', note: '', childIds: [], media: [], favorite: false,
    createdBy: { id: ola.user.id, name: 'Ola' }, createdAt: iso(T0), updatedAt: iso(T0),
  });
  assert.deepEqual(
    { family: entryRow(app, eid).family_id, by: entryRow(app, eid).created_by, deleted: entryRow(app, eid).deleted_at },
    { family: family.id, by: ola.user.id, deleted: null },
  );
  assert.equal(entryCount(app, other), 0);

  // Den som opprettet minnet, står der også etter at noen andre har endret det.
  app.clock.advance(MINUTE);
  const edited = await kari.put(`${base}/entries/${eid}`, quote({
    text: 'Hei igjen', createdBy: { id: kari.user.id }, baseUpdatedAt: res.body.entry.updatedAt,
  }));
  assert.deepEqual(edited.body.entry.createdBy, { id: ola.user.id, name: 'Ola' });
  assert.equal(edited.body.entry.createdAt, iso(T0));
  // Forsvinner brukeren, står minnet igjen uten navn.
  app.db.run('DELETE FROM users WHERE id = ?', ola.user.id);
  assert.equal((await kari.get(`${base}/entries/${eid}`)).body.entry.createdBy, null);
  assert.equal((await kari.get(`${base}/entries`)).body.entries[0].createdBy, null);
});

test('lagring: barn som ikke finnes i familien – ukjente, slettede og fremmede – hoppes over likt', async (t) => {
  const { app, kari, per, family, other, emma, noah, stranger, base, otherBase } = await household(t);
  const put = (body, client = kari, at = base) => client.put(`${at}/entries/${newId()}`, body);
  const tagged = (res, childIds) => {
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.entry.childIds, childIds);
  };

  // Et minne skrevet uten nett kan være merket med et barn som er slettet før det kom fram.
  // Minnet lagres uten det merket, og et fremmed barn ser likt ut som et som aldri fantes.
  tagged(await put(quote({ childIds: [newId()] })), []);
  tagged(await put(quote({ childIds: [stranger.id] })), []);
  tagged(await put(quote({ childIds: [emma.id, stranger.id] })), [emma.id]);
  tagged(await put(quote({ childIds: [emma.id, noah.id, newId()] })), [emma.id, noah.id]);
  tagged(await put(quote({ childIds: [emma.id] }), per, otherBase), []);
  tagged(await put(quote({ childIds: [stranger.id, emma.id] }), per, otherBase), [stranger.id]);
  // Også når et eksisterende minne endres.
  const existing = await save(kari, base, { childIds: [emma.id] });
  const edited = await kari.put(`${base}/entries/${existing.id}`, quote({ childIds: [emma.id, stranger.id] }));
  assert.deepEqual([edited.status, edited.body.entry.childIds], [200, [emma.id]]);

  // Ingen merking krysser familiegrensa.
  assert.equal(entryCount(app, family), 5);
  assert.equal(entryCount(app, other), 2);
  assert.equal(
    app.db.get(
      `SELECT COUNT(*) AS n FROM entry_children ec JOIN entries e ON e.id = ec.entry_id JOIN children c ON c.id = ec.child_id
        WHERE e.family_id <> c.family_id`,
    ).n,
    0,
  );

  // Arkiverte barn er fortsatt familiens barn. Slettede er det ikke.
  assert.equal((await kari.patch(`${base}/children/${noah.id}`, { archived: true })).status, 200);
  assert.deepEqual((await save(kari, base, { childIds: [noah.id] })).childIds, [noah.id]);
  assert.equal((await kari.del(`${base}/children/${noah.id}`)).status, 204);
  tagged(await put(quote({ childIds: [noah.id] })), []);
});

test('lagring: bildene må være familiens egne, ferdig lastet opp og ikke brukt i et annet minne', async (t) => {
  const { app, kari, ola, per, family, other, base, otherBase } = await household(t);
  const photo = (mediaIds, id = newId(), client = kari, at = base) =>
    client.put(`${at}/entries/${id}`, { type: 'photo', date: '2026-06-01', mediaIds });

  // Et bilde som mangler eller ikke er ferdig, får en egen kode og står på lista: utboksen
  // laster det da opp på nytt fra telefonen (bildet kan være ryddet bort mens minnet ventet).
  const missing = (res, ids) => {
    refused(res, 409, 'media_missing');
    assert.equal(res.body.field, 'mediaIds');
    assert.deepEqual(res.body.missing, ids);
    return res;
  };
  const ghost = newId();
  const unknown = missing(await photo([ghost]), [ghost]);

  // Uferdige bilder: alle tre størrelsene må være på plass.
  const halfway = await uploadMedia(kari, base, { variants: ['thumb', 'medium'] });
  missing(await photo([halfway]), [halfway]);
  const fullOnly = await uploadMedia(kari, base, { variants: ['full'] });
  missing(await photo([fullOnly]), [fullOnly]);
  const complete = await uploadMedia(kari, base);
  const partly = await uploadMedia(kari, base, { variants: ['thumb', 'full'] });
  missing(await photo([complete, partly]), [partly]);
  assert.equal(mediaRow(app, complete).entry_id, null);

  // En annen families bilde ser ut som et bilde som ikke finnes – begge veier.
  const theirs = await uploadMedia(per, otherBase);
  const same = (res, ids) => assert.deepEqual(missing(res, ids).body.error, unknown.body.error);
  same(await photo([theirs]), [theirs]);
  same(await photo([complete, theirs]), [theirs]);
  same(await photo([complete], newId(), per, otherBase), [complete]);
  assert.deepEqual([mediaRow(app, theirs).family_id, mediaRow(app, theirs).entry_id], [other.id, null]);
  assert.deepEqual([mediaRow(app, complete).family_id, mediaRow(app, complete).entry_id], [family.id, null]);

  // Et bilde hører til høyst ett minne.
  const first = newId();
  assert.equal((await photo([complete], first)).status, 201);
  const taken = invalid(await photo([complete]), 'mediaIds');
  assert.notDeepEqual(taken.body, unknown.body);
  invalid(await ola.put(`${base}/entries/${newId()}`, quote({ mediaIds: [complete] })), 'mediaIds');
  assert.equal(mediaRow(app, complete).entry_id, first);
  // Heller ikke mens det første minnet ligger slettet: slettingen kan angres.
  assert.equal((await kari.del(`${base}/entries/${first}`)).status, 204);
  invalid(await photo([complete]), 'mediaIds');
  assert.equal((await kari.post(`${base}/entries/${first}/restore`)).status, 200);
  // Minnet kan lagres på nytt med sitt eget bilde, og gi det fra seg.
  const kept = await photo([complete], first);
  assert.equal(kept.status, 200);
  assert.equal((await kari.put(`${base}/entries/${first}`, quote({ baseUpdatedAt: kept.body.entry.updatedAt }))).status, 200);
  assert.equal(mediaRow(app, complete).entry_id, null);
  const second = newId();
  assert.equal((await photo([complete], second)).status, 201);
  assert.equal(mediaRow(app, complete).entry_id, second);

  assert.equal(entryCount(app, family), 2);
  assert.equal(entryCount(app, other), 0);
});

// ---------- Roller ----------

test('roller: alle medlemmer leser, bidragsytere og eiere lagrer, sletter og angrer', async (t) => {
  const { app, kari, ola, bestemor, per, family, base } = await household(t);
  const existing = await save(kari, base, { text: 'Fra før' });
  const one = `${base}/entries/${existing.id}`;
  const reads = [`${base}/entries`, one, `${base}/stats`];

  // Ikke innlogget: 401. Innlogget, men ikke medlem: familien finnes ikke.
  for (const [client, status, code] of [[app.anon, 401, 'unauthorized'], [per, 404, 'not_found']]) {
    for (const path of reads) refused(await client.get(path), status, code);
    refused(await client.put(`${base}/entries/${newId()}`, quote()), status, code);
    refused(await client.put(one, quote({ text: 'Endret' })), status, code);
    refused(await client.del(one), status, code);
    refused(await client.post(`${one}/restore`), status, code);
  }

  // Leser: ser alt, endrer ingenting.
  for (const path of reads) assert.equal((await bestemor.get(path)).status, 200, path);
  refused(await bestemor.put(`${base}/entries/${newId()}`, quote()), 403, 'forbidden');
  refused(await bestemor.put(one, quote({ text: 'Endret' })), 403, 'forbidden');
  refused(await bestemor.del(one), 403, 'forbidden');
  refused(await bestemor.post(`${one}/restore`), 403, 'forbidden');
  // Avslaget kommer før innholdet vurderes: det røper ikke hva som ellers ville vært gyldig.
  refused(await bestemor.put(`${base}/entries/tull`, {}), 403, 'forbidden');
  refused(await bestemor.del(`${base}/entries/${newId()}`), 403, 'forbidden');
  assert.equal(entryCount(app, family), 1);
  assert.deepEqual([entryRow(app, existing.id).text, entryRow(app, existing.id).deleted_at], ['Fra før', null]);

  // Bidragsyter og eier: alt.
  for (const client of [ola, kari]) {
    for (const path of reads) assert.equal((await client.get(path)).status, 200, path);
    const eid = newId();
    const created = await client.put(`${base}/entries/${eid}`, quote());
    assert.equal(created.status, 201);
    const basis = { baseUpdatedAt: created.body.entry.updatedAt };
    assert.equal((await client.put(`${base}/entries/${eid}`, quote({ text: 'Endret', ...basis }))).status, 200);
    assert.equal((await client.del(`${base}/entries/${eid}`)).status, 204);
    assert.equal((await client.post(`${base}/entries/${eid}/restore`)).status, 200);
    // De kan også endre og slette hverandres minner.
    const current = (await client.get(one)).body.entry;
    const edit = quote({ text: `Endret av ${client.user.name}`, baseUpdatedAt: current.updatedAt });
    assert.equal((await client.put(one, edit)).status, 200);
  }
  assert.equal((await ola.del(one)).status, 204);
  assert.equal(entryCount(app, family), 3);

  // Metoder som ikke finnes på stiene.
  assert.equal((await kari.post(`${base}/entries`, quote())).status, 405);
  assert.equal((await kari.post(one, quote())).status, 405);
  assert.equal((await kari.put(`${base}/stats`, {})).status, 405);
});

// ---------- På tvers av familier ----------

test('minner: ingenting kan leses, endres, slettes eller angres på tvers av familier', async (t) => {
  const { app, kari, per, family, other, emma, base, otherBase } = await household(t);
  const media = await uploadMedia(kari, base);
  const ours = await save(kari, base, { type: 'photo', text: 'Hemmelig', childIds: [emma.id], mediaIds: [media] });
  const gone = await save(kari, base, { text: 'Slettet hos Hansen' });
  await kari.del(`${base}/entries/${gone.id}`);
  const theirs = await save(per, otherBase, { text: 'Hos Olsen' });
  // Tante er leser hos Hansen og eier hos Olsen: eierrollen ett sted gir ingenting et annet.
  const tante = app.login('tante@example.no', 'Tante');
  app.addMember(family, tante, 'viewer');
  app.addMember(other, tante, 'owner');
  const before = app.db.all('SELECT * FROM entries ORDER BY id');
  const missing = refused(await per.get(`${otherBase}/entries/${newId()}`), 404, 'not_found');

  for (const client of [per, tante]) {
    // Egen familie i adressen, Hansens minne som ID: det finnes ikke der.
    for (const id of [ours.id, gone.id]) {
      assert.deepEqual(refused(await client.get(`${otherBase}/entries/${id}`), 404, 'not_found').body, missing.body);
      refused(await client.put(`${otherBase}/entries/${id}`, quote({ text: 'Overskrevet' })), 404, 'not_found');
      refused(await client.del(`${otherBase}/entries/${id}`), 404, 'not_found');
      refused(await client.post(`${otherBase}/entries/${id}/restore`), 404, 'not_found');
    }
    // Lista og tellingene viser bare egne minner, også når det filtreres på Hansens barn.
    assert.deepEqual(idsOf(await client.get(`${otherBase}/entries`)), [theirs.id]);
    assert.deepEqual(idsOf(await client.get(`${otherBase}/entries?childId=${emma.id}`)), []);
    const stats = (await client.get(`${otherBase}/stats`)).body;
    assert.equal(stats.total, 1);
    assert.equal(JSON.stringify(stats).includes(emma.id), false);
  }
  // Hansens familie i adressen: Per er ikke medlem, Tante er bare leser.
  refused(await per.get(`${base}/entries/${ours.id}`), 404, 'not_found');
  refused(await per.put(`${base}/entries/${ours.id}`, quote({ text: 'Overskrevet' })), 404, 'not_found');
  refused(await per.del(`${base}/entries/${ours.id}`), 404, 'not_found');
  refused(await per.post(`${base}/entries/${gone.id}/restore`), 404, 'not_found');
  refused(await tante.put(`${base}/entries/${ours.id}`, quote({ text: 'Overskrevet' })), 403, 'forbidden');
  refused(await tante.del(`${base}/entries/${ours.id}`), 403, 'forbidden');
  refused(await tante.post(`${base}/entries/${gone.id}/restore`), 403, 'forbidden');
  // Og Kari når ikke Olsens minne, verken gjennom sin egen eller deres adresse.
  refused(await kari.get(`${base}/entries/${theirs.id}`), 404, 'not_found');
  refused(await kari.put(`${base}/entries/${theirs.id}`, quote({ text: 'Overskrevet' })), 404, 'not_found');
  refused(await kari.del(`${base}/entries/${theirs.id}`), 404, 'not_found');
  refused(await kari.post(`${base}/entries/${theirs.id}/restore`), 404, 'not_found');
  refused(await kari.get(`${otherBase}/entries/${theirs.id}`), 404, 'not_found');
  refused(await kari.get(`${otherBase}/entries`), 404, 'not_found');
  refused(await kari.get(`${otherBase}/stats`), 404, 'not_found');

  assert.deepEqual(app.db.all('SELECT * FROM entries ORDER BY id'), before);
  assert.equal(mediaRow(app, media).entry_id, ours.id);
  assert.deepEqual(idsOf(await kari.get(`${base}/entries`)), [ours.id]);
});

test('minner: ukjente ID-er og triks i adressen gir 404 ved lesing, sletting og angring', async (t) => {
  const { app, kari, family, base } = await household(t);
  const entry = await save(kari, base);
  const tricks = [
    newId(), 'tull', entry.id.toUpperCase(), `${entry.id}x`, `%20${entry.id}`, `${entry.id}%00`, '%25', '_',
    "'%20OR%20'1'='1", '..%2F..%2F..%2Fetc%2Fpasswd', `${entry.id}%2Frestore`,
  ];
  for (const id of tricks) {
    refused(await kari.get(`${base}/entries/${id}`), 404, 'not_found');
    refused(await kari.del(`${base}/entries/${id}`), 404, 'not_found');
    refused(await kari.post(`${base}/entries/${id}/restore`), 404, 'not_found');
  }
  assert.equal(entryRow(app, entry.id).deleted_at, null);
  assert.equal(entryCount(app, family), 1);
});

// ---------- Lista ----------

test('lista: nyeste dato først, og sidene henger sammen uten hull og dobbeltføringer', async (t) => {
  const { app, kari, bestemor, base } = await household(t);
  const known = [];
  const add = async (date, text) => {
    const entry = await save(kari, base, { date, text });
    known.push({ id: entry.id, date, createdAt: app.clock.now() });
    return entry;
  };
  // Mange minner på samme dato, flere av dem lagret i samme millisekund.
  for (const text of ['a', 'b', 'c', 'd']) await add('2026-06-10', text);
  await add('2026-06-09', 'dagen før');
  app.clock.advance(MINUTE);
  for (const text of ['e', 'f']) await add('2026-06-10', text);
  await add('2026-06-11', 'dagen etter');
  await add('2025-12-24', 'i fjor');
  app.clock.advance(MINUTE);
  await add('2026-06-10', 'g');
  await add('2026-06-09', 'dagen før, lagt inn sist');

  // Rekkefølgen regnes ut her, uavhengig av tjeneren: dato, så sist lagret, så ID.
  const expected = [...known]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1)))
    .map((entry) => entry.id);
  assert.equal(expected.length, 11);

  const all = await bestemor.get(`${base}/entries`);
  assert.deepEqual(idsOf(all), expected);
  assert.equal(all.body.nextCursor, null);

  for (const limit of [1, 2, 3, 5, 10, 11, 12]) {
    const result = await pages(bestemor, base, `limit=${limit}`);
    assert.deepEqual(result.flat().map((entry) => entry.id), expected, `limit=${limit}`);
    assert.equal(result.length, Math.ceil(11 / limit), `antall sider med limit=${limit}`);
    assert.ok(result.slice(0, -1).every((page) => page.length === limit), `fulle sider med limit=${limit}`);
  }
  // Sidene inneholder hele minner, ikke bare ID-er.
  const [firstPage] = await pages(bestemor, base, 'limit=4');
  assert.deepEqual(firstPage, all.body.entries.slice(0, 4));
});

test('lista: det som kommer til eller slettes mens noen blar, forstyrrer ikke resten', async (t) => {
  const { kari, base } = await household(t);
  const ids = [];
  for (let day = 1; day <= 6; day += 1) ids.unshift((await save(kari, base, { date: `2026-05-0${day}` })).id);

  const first = await kari.get(`${base}/entries?limit=2`);
  assert.deepEqual(idsOf(first), ids.slice(0, 2));
  // Et nytt minne øverst, et nytt midt i det som alt er lest, og ett som slettes lenger ned.
  await save(kari, base, { date: '2026-06-01' });
  await save(kari, base, { date: '2026-05-06' });
  assert.equal((await kari.del(`${base}/entries/${ids[3]}`)).status, 204);

  const second = await kari.get(`${base}/entries?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`);
  assert.deepEqual(idsOf(second), [ids[2], ids[4]]);
  const third = await kari.get(`${base}/entries?limit=2&cursor=${encodeURIComponent(second.body.nextCursor)}`);
  assert.deepEqual(idsOf(third), [ids[5]]);
  assert.equal(third.body.nextCursor, null);
  // Samme markør gir samme svar hver gang.
  const again = await kari.get(`${base}/entries?limit=2&cursor=${encodeURIComponent(second.body.nextCursor)}`);
  assert.deepEqual(again.body, third.body);
});

test('lista: en sidemarkør som er tuklet med eller hører til en annen familie, avvises', async (t) => {
  const { app, kari, per, family, other, base, otherBase } = await household(t);
  for (let day = 1; day <= 4; day += 1) await save(kari, base, { date: `2026-05-0${day}` });
  for (let day = 1; day <= 4; day += 1) await save(per, otherBase, { date: `2026-05-0${day}` });
  const tante = app.login('tante@example.no', 'Tante');
  app.addMember(family, tante, 'viewer');
  app.addMember(other, tante, 'owner');

  const { nextCursor } = (await tante.get(`${base}/entries?limit=2`)).body;
  assert.equal(typeof nextCursor, 'string');
  assert.match(nextCursor, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const [payload, signature] = nextCursor.split('.');
  const use = (cursor, at = base) => tante.get(`${at}/entries?limit=2&cursor=${encodeURIComponent(cursor)}`);
  assert.equal((await use(nextCursor)).status, 200);

  // Markøren gjelder familien den ble laget for – også for en som er med i begge.
  invalid(await use(nextCursor, otherBase), 'cursor');

  // Innholdet kan ikke skrives om: signaturen passer ikke lenger.
  const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  const forge = (parts) => Buffer.from(JSON.stringify(parts)).toString('base64url');
  invalid(await use(`${forge(['2099-01-01', decoded[1], decoded[2]])}.${signature}`), 'cursor');
  invalid(await use(`${forge([decoded[0], decoded[1] + 1, decoded[2]])}.${signature}`), 'cursor');
  invalid(await use(`${forge([decoded[0], decoded[1], newId()])}.${signature}`), 'cursor');
  // En signatur laget med en annen nøkkel, eller for en annen familie, duger ikke.
  const sign = (key, fid, body) => createHmac('sha256', key).update(`cursor\n${fid}\n${body}`).digest('base64url');
  invalid(await use(`${payload}.${sign('gjettet-hemmelighet', family.id, payload)}`), 'cursor');
  invalid(await use(`${payload}.${sign(app.config.secret, other.id, payload)}`), 'cursor');
  assert.equal((await use(`${payload}.${sign(app.config.secret, family.id, payload)}`)).status, 200);

  // Signaturen kan heller ikke endres – ikke engang til en annen skrivemåte av de samme bytene.
  const flipped = signature[0] === 'A' ? 'B' : 'A';
  invalid(await use(`${payload}.${flipped}${signature.slice(1)}`), 'cursor');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const last = alphabet.indexOf(signature.at(-1));
  const respelled = signature.slice(0, -1) + alphabet[last ^ 1];
  assert.deepEqual(Buffer.from(respelled, 'base64url'), Buffer.from(signature, 'base64url'));
  invalid(await use(`${payload}.${respelled}`), 'cursor');
  invalid(await use(`${payload}.${signature}=`), 'cursor');
  invalid(await use(`${payload}.${signature}.`), 'cursor');
  invalid(await use(`${payload}.${signature}.${signature}`), 'cursor');
  invalid(await use(`${payload}.`), 'cursor');
  invalid(await use(`.${signature}`), 'cursor');
  invalid(await use(payload), 'cursor');
  invalid(await use(signature), 'cursor');
  invalid(await use('tull'), 'cursor');
  invalid(await use('.'), 'cursor');
  invalid(await use('%00'), 'cursor');
  invalid(await use(`${'A'.repeat(400)}.${signature}`), 'cursor');
  invalid(await use('A'.repeat(5000)), 'cursor');

  // Etter alt dette virker den ekte markøren fortsatt.
  assert.equal((await use(nextCursor)).body.entries.length, 2);
});

test('lista: filtrering på periode, barn, type og favoritter', async (t) => {
  const { kari, bestemor, emma, noah, base } = await household(t);
  const media = await uploadMedia(kari, base);
  const a = await save(kari, base, { date: '2026-01-10', text: 'A', childIds: [emma.id], favorite: true });
  const b = await save(kari, base, { type: 'milestone', date: '2026-03-05', text: 'B', childIds: [noah.id] });
  const c = await save(kari, base, { type: 'photo', date: '2026-03-05', text: 'C', childIds: [emma.id, noah.id], mediaIds: [media], favorite: true });
  const d = await save(kari, base, { date: '2025-12-31', text: 'D' });
  const e = await save(kari, base, { date: '2026-06-01', text: 'E (slettet)', childIds: [emma.id], favorite: true });
  await kari.del(`${base}/entries/${e.id}`);

  const find = async (query) => {
    const res = await bestemor.get(`${base}/entries?${query}`);
    assert.equal(res.status, 200, `${query}: ${JSON.stringify(res.body)}`);
    return res.body.entries.map((entry) => entry.text).sort().join('');
  };
  assert.equal(await find(''), 'ABCD');
  // Fra og til er med i perioden.
  assert.equal(await find('from=2026-01-10'), 'ABC');
  assert.equal(await find('from=2026-01-11'), 'BC');
  assert.equal(await find('to=2026-01-10'), 'AD');
  assert.equal(await find('to=2026-01-09'), 'D');
  assert.equal(await find('from=2026-03-05&to=2026-03-05'), 'BC');
  assert.equal(await find('from=2026-01-01&to=2026-12-31'), 'ABC');
  assert.equal(await find('from=2026-03-06&to=2026-03-04'), '');
  assert.equal(await find(`childId=${emma.id}`), 'AC');
  assert.equal(await find(`childId=${noah.id}`), 'BC');
  assert.equal(await find(`childId=${newId()}`), '');
  assert.equal(await find('type=quote'), 'AD');
  assert.equal(await find('type=milestone'), 'B');
  assert.equal(await find('type=photo'), 'C');
  assert.equal(await find('favorite=1'), 'AC');
  assert.equal(await find('favorite=true'), 'AC');
  assert.equal(await find('favorite=0'), 'ABCD');
  assert.equal(await find('favorite='), 'ABCD');
  // Flere filtre samtidig snevrer inn.
  assert.equal(await find(`type=quote&childId=${emma.id}`), 'A');
  assert.equal(await find(`favorite=1&childId=${noah.id}&from=2026-03-01`), 'C');
  assert.equal(await find(`type=photo&childId=${emma.id}&to=2026-01-31`), '');
  // Tomme verdier er det samme som ingen.
  assert.equal(await find('from=&to=&childId=&type=&limit=&cursor='), 'ABCD');
  // Ukjente parametre har ingen virkning.
  assert.equal(await find('before=2026-01-01&familyId=x&deleted=1&order=asc'), 'ABCD');
  // Filtrene gjelder også når det blas.
  const result = await pages(bestemor, base, `limit=1&childId=${emma.id}`);
  assert.deepEqual(result.map((page) => page.map((entry) => entry.text)), [['C'], ['A']]);
  assert.deepEqual([a.text, b.text, c.text, d.text], ['A', 'B', 'C', 'D']);
});

test('lista: ugyldige filtre og antall avvises med beskjed om hvilket felt', async (t) => {
  const { kari, base } = await household(t);
  for (let i = 0; i < 3; i += 1) await save(kari, base);
  const get = (query) => kari.get(`${base}/entries?${query}`);

  invalid(await get('from=tull'), 'from');
  invalid(await get('from=2026-02-30'), 'from');
  invalid(await get('from=2026-1-1'), 'from');
  invalid(await get('to=i%20dag'), 'to');
  invalid(await get('to=2026-06-01%27%20OR%201=1'), 'to');
  invalid(await get('childId=tull'), 'childId');
  invalid(await get('childId=%25'), 'childId');
  invalid(await get("childId=' OR '1'='1"), 'childId');
  invalid(await get('type=video'), 'type');
  invalid(await get('type=%25'), 'type');
  invalid(await get('type=quote,photo'), 'type');
  invalid(await get('favorite=kanskje'), 'favorite');
  invalid(await get('favorite=2'), 'favorite');
  for (const limit of ['0', '-1', '2001', '99999', '1.5', '1e3', 'abc', '0x10', '%201', '10;DROP']) {
    invalid(await get(`limit=${limit}`), 'limit');
  }
  assert.equal((await get('limit=1')).body.entries.length, 1);
  assert.equal((await get('limit=2000')).body.entries.length, 3);
  assert.equal((await get('limit=0002')).body.entries.length, 2);
});

test('lista: 60 minner om gangen når ikke annet er bedt om', async (t) => {
  const { app, kari, family, base } = await household(t);
  const now = app.clock.now();
  app.db.tx(() => {
    for (let i = 0; i < 130; i += 1) {
      app.db.run(
        `INSERT INTO entries (id, family_id, type, date, text, created_by, created_at, updated_at)
         VALUES (?, ?, 'quote', '2026-06-01', ?, ?, ?, ?)`,
        newId(), family.id, `Sitat ${i}`, kari.user.id, now + i, now + i,
      );
    }
  });
  const result = await pages(kari, base, '');
  assert.deepEqual(result.map((page) => page.length), [60, 60, 10]);
  assert.equal(new Set(result.flat().map((entry) => entry.id)).size, 130);
  assert.deepEqual(result.flat().map((entry) => entry.text), Array.from({ length: 130 }, (_, i) => `Sitat ${129 - i}`));
});

// ---------- Slette og angre ----------

test('sletting kan angres: minnet forsvinner fra alt, og kommer tilbake som det var', async (t) => {
  const { app, kari, ola, bestemor, emma, base } = await household(t);
  const media = await uploadMedia(kari, base);
  const entry = await save(kari, base, { type: 'photo', text: 'Tur', childIds: [emma.id], mediaIds: [media], favorite: true });
  const keep = await save(kari, base, { text: 'Blir stående' });
  const one = `${base}/entries/${entry.id}`;
  app.clock.advance(HOUR);

  const res = await ola.del(one);
  assert.equal(res.status, 204);
  assert.equal(res.buffer.length, 0);
  assert.equal(entryRow(app, entry.id).deleted_at, T0 + HOUR);

  // Borte for alle: enkeltvis, i lista, i tellingene – og bildene vises ikke.
  refused(await bestemor.get(one), 404, 'not_found');
  assert.deepEqual(idsOf(await bestemor.get(`${base}/entries`)), [keep.id]);
  assert.deepEqual(idsOf(await bestemor.get(`${base}/entries?childId=${emma.id}`)), []);
  assert.deepEqual(idsOf(await bestemor.get(`${base}/entries?favorite=1`)), []);
  const stats = (await bestemor.get(`${base}/stats`)).body;
  assert.deepEqual([stats.total, stats.years[0].photo, stats.years[0].media, stats.children[0].total], [1, 0, 0, 0]);
  refused(await bestemor.get(`${base}/media/${media}/medium`), 404, 'not_found');

  // Å slette en gang til er ikke en feil, og forlenger ikke fristen for å angre.
  app.clock.advance(DAY);
  assert.equal((await kari.del(one)).status, 204);
  assert.equal(entryRow(app, entry.id).deleted_at, T0 + HOUR);

  const restored = await ola.post(`${one}/restore`);
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.body, { entry });
  assert.equal(entryRow(app, entry.id).deleted_at, null);
  assert.deepEqual((await bestemor.get(one)).body, { entry });
  assert.deepEqual(idsOf(await bestemor.get(`${base}/entries`)).sort(), [entry.id, keep.id].sort());
  assert.equal((await bestemor.get(`${base}/stats`)).body.total, 2);
  assert.equal((await bestemor.get(`${base}/media/${media}/medium`)).status, 200);

  // Å angre noe som ikke er slettet, endrer ingenting. Ukjente minner finnes ikke.
  assert.deepEqual((await kari.post(`${one}/restore`)).body, { entry });
  refused(await kari.post(`${base}/entries/${newId()}/restore`), 404, 'not_found');
  refused(await kari.del(`${base}/entries/${newId()}`), 404, 'not_found');
});

test('en PUT som ikke sier hva den bygger på, overskriver aldri noe – og henter ikke tilbake et slettet minne', async (t) => {
  const { app, kari, ola, family, emma, base } = await household(t);
  const media = await uploadMedia(kari, base);
  const fields = { type: 'photo', text: 'Første versjon', childIds: [emma.id], mediaIds: [media] };
  const entry = await save(ola, base, fields);
  const one = `${base}/entries/${entry.id}`;
  app.clock.advance(HOUR);

  // Samme innhold på nytt (svaret ble borte) går bra, og ingenting skrives.
  const replay = await kari.put(one, quote(fields));
  assert.deepEqual([replay.status, replay.body], [200, { entry }]);

  // Noe annet uten å si hva det bygger på: 409 med minnet slik det er, som når noen andre
  // har lagret i mellomtiden. Bildet blir værende i minnet.
  const blind = refused(await kari.put(one, quote({ text: 'Overskrevet', mediaIds: [] })), 409, 'entry_conflict');
  assert.deepEqual(blind.body.current, entry);
  assert.equal(entryRow(app, entry.id).text, 'Første versjon');
  assert.equal(mediaRow(app, media).entry_id, entry.id);

  // Et slettet minne kommer ikke tilbake: bare «Angre» henter det fram.
  await ola.del(one);
  app.clock.advance(HOUR);
  refused(await kari.put(one, quote(fields)), 404, 'not_found');
  refused(await kari.put(one, quote({ ...fields, text: 'Ny tekst' })), 404, 'not_found');
  assert.notEqual(entryRow(app, entry.id).deleted_at, null);
  assert.deepEqual(idsOf(await kari.get(`${base}/entries`)), []);
  assert.equal(entryCount(app, family), 1);
});

test('createOnly: et nytt minne fra utboksen overskriver aldri det som er gjort med det siden', async (t) => {
  const { app, kari, ola, family, emma, noah, base } = await household(t);
  const eid = newId();
  const one = `${base}/entries/${eid}`;
  const sent = quote({ text: 'Jeg er en dinosaur', childIds: [emma.id], createOnly: true });
  const first = await kari.put(one, sent);
  assert.equal(first.status, 201);
  // Samme sending en gang til (svaret ble borte): ingenting endres.
  const again = await kari.put(one, sent);
  assert.deepEqual([again.status, again.body], [200, first.body]);

  // Ola retter teksten. Så kommer Karis telefon med et forsøk som hang igjen: Olas rettelse står.
  app.clock.advance(MINUTE);
  const fixed = await ola.put(one, quote({ text: 'Jeg er en dinosaurus', note: 'Med brøl', childIds: [emma.id, noah.id], baseUpdatedAt: first.body.entry.updatedAt }));
  assert.equal(fixed.status, 200);
  app.clock.advance(MINUTE);
  const late = await kari.put(one, sent);
  assert.deepEqual([late.status, late.body], [200, fixed.body]);
  assert.equal(entryRow(app, eid).text, 'Jeg er en dinosaurus');

  // Ola sletter minnet. Et nytt forsøk fra telefonen henter det ikke tilbake – svaret sier
  // at det ikke finnes lenger, og utboksen er ferdig med det.
  assert.equal((await ola.del(one)).status, 204);
  const gone = await kari.put(one, sent);
  assert.deepEqual([gone.status, gone.body], [200, { entry: null }]);
  assert.notEqual(entryRow(app, eid).deleted_at, null);
  refused(await kari.get(one), 404, 'not_found');
  assert.equal(entryCount(app, family), 1);

  // Et nytt og et som bygger på en versjon, er ikke det samme.
  invalid(await kari.put(`${base}/entries/${newId()}`, quote({ createOnly: true, baseUpdatedAt: iso(T0) })), 'createOnly');
  invalid(await kari.put(`${base}/entries/${newId()}`, quote({ createOnly: 'ja' })), 'createOnly');
  invalid(await kari.put(`${base}/entries/${newId()}`, quote({ baseUpdatedAt: 7 })), 'baseUpdatedAt');
});

test('baseUpdatedAt: en endring bygd på en gammel versjon gir 409 med minnet slik det er nå', async (t) => {
  const { app, kari, ola, emma, noah, base } = await household(t);
  const media = await uploadMedia(kari, base);
  const entry = await save(kari, base, { type: 'photo', text: 'Stranda', childIds: [emma.id], mediaIds: [media] });
  const one = `${base}/entries/${entry.id}`;
  const body = (fields) => ({ type: 'photo', date: entry.date, text: 'Stranda', childIds: [emma.id], mediaIds: [media], ...fields });

  // Ola legger til et bilde og Noah.
  app.clock.advance(MINUTE);
  const added = await uploadMedia(ola, base);
  const olas = await ola.put(one, body({ childIds: [emma.id, noah.id], mediaIds: [media, added], baseUpdatedAt: entry.updatedAt }));
  assert.equal(olas.status, 200);

  // Kari hadde arket åpent fra før. Lagringen hennes ville tatt bort Olas bilde og Noah.
  app.clock.advance(MINUTE);
  const stale = refused(await kari.put(one, body({ text: 'Stranda i juni', baseUpdatedAt: entry.updatedAt })), 409, 'entry_conflict');
  assert.deepEqual(stale.body.current, olas.body.entry);
  assert.equal(entryRow(app, entry.id).text, 'Stranda');
  assert.equal(mediaRow(app, added).entry_id, entry.id);

  // Bygd på det som gjelder nå, går det bra.
  const merged = await kari.put(one, body({ text: 'Stranda i juni', childIds: [emma.id, noah.id], mediaIds: [media, added], baseUpdatedAt: olas.body.entry.updatedAt }));
  assert.equal(merged.status, 200);
  assert.deepEqual(merged.body.entry.media.map((m) => m.id), [media, added]);
  // Samme lagring på nytt (svaret ble borte): det er ingen konflikt.
  const replay = await kari.put(one, body({ text: 'Stranda i juni', childIds: [emma.id, noah.id], mediaIds: [media, added], baseUpdatedAt: olas.body.entry.updatedAt }));
  assert.deepEqual([replay.status, replay.body], [200, merged.body]);

  // Slettet i mellomtiden: endringen lagres ikke, og minnet blir ikke hentet tilbake.
  assert.equal((await ola.del(one)).status, 204);
  refused(await kari.put(one, body({ text: 'For sent', baseUpdatedAt: merged.body.entry.updatedAt })), 404, 'not_found');
  assert.notEqual(entryRow(app, entry.id).deleted_at, null);
  assert.equal(entryRow(app, entry.id).text, 'Stranda i juni');
  refused(await kari.put(`${base}/entries/${newId()}`, quote({ baseUpdatedAt: iso(T0) })), 404, 'not_found');
});

test('stjerne (PATCH): rører ikke resten av minnet, så et kort hentet for lenge siden ikke kan ta bort andres endringer', async (t) => {
  const { app, kari, ola, bestemor, per, emma, base } = await household(t);
  const media = await uploadMedia(kari, base);
  const entry = await save(kari, base, { type: 'photo', text: 'Skrivefeil i sittatet', childIds: [emma.id], mediaIds: [media] });
  const one = `${base}/entries/${entry.id}`;

  // Ola retter teksten og legger til et bilde.
  app.clock.advance(MINUTE);
  const added = await uploadMedia(ola, base);
  const fixed = await ola.put(one, { type: 'photo', date: entry.date, text: 'Rettet sitat', note: 'Notat', childIds: [emma.id], mediaIds: [media, added], baseUpdatedAt: entry.updatedAt });
  assert.equal(fixed.status, 200);

  // Kari har den gamle versjonen på skjermen og trykker på stjernen.
  app.clock.advance(MINUTE);
  const starred = await kari.patch(one, { favorite: true });
  assert.equal(starred.status, 200);
  assert.deepEqual(starred.body.entry, { ...fixed.body.entry, favorite: true, updatedAt: iso(app.clock.now()) });
  // Samme stjerne en gang til endrer ingenting – heller ikke «sist endret».
  app.clock.advance(MINUTE);
  assert.deepEqual((await kari.patch(one, { favorite: true })).body, starred.body);
  assert.equal((await kari.patch(one, { favorite: false })).body.entry.favorite, false);

  // Olas bilde er fortsatt i minnet, og ryddingen tar det ikke.
  app.clock.advance(2 * DAY);
  await runMaintenance(app);
  assert.equal(mediaRow(app, added).entry_id, entry.id);

  // Bare stjernen, som sant/usant. Lesere og andre familier får ikke.
  invalid(await kari.patch(one, {}), 'favorite');
  invalid(await kari.patch(one, { favorite: 'ja', text: 'x' }), 'favorite');
  refused(await bestemor.patch(one, { favorite: true }), 403, 'forbidden');
  refused(await per.patch(one, { favorite: true }), 404, 'not_found');
  refused(await kari.patch(`${base}/entries/${newId()}`, { favorite: true }), 404, 'not_found');
  refused(await kari.patch(`${base}/entries/tull`, { favorite: true }), 404, 'not_found');
  // Et slettet minne får ingen stjerne.
  assert.equal((await kari.del(one)).status, 204);
  refused(await kari.patch(one, { favorite: true }), 404, 'not_found');
  assert.equal(entryRow(app, entry.id).favorite, 0);
});

test('rydding: minner som har ligget slettet i 30 dager, forsvinner for godt – med bildene sine', async (t) => {
  const { app, kari, per, family, other, emma, base, otherBase } = await household(t);
  const doomedMedia = [await uploadMedia(kari, base), await uploadMedia(kari, base)];
  const savedMedia = await uploadMedia(kari, base);
  const liveMedia = await uploadMedia(kari, base);
  const theirMedia = await uploadMedia(per, otherBase);
  const doomed = await save(kari, base, { type: 'photo', text: 'Slettes', childIds: [emma.id], mediaIds: doomedMedia });
  const saved = await save(kari, base, { type: 'photo', text: 'Angres i tide', mediaIds: [savedMedia] });
  const live = await save(kari, base, { type: 'photo', text: 'Aldri slettet', mediaIds: [liveMedia] });
  const late = await save(kari, base, { text: 'Slettes senere' });
  const theirs = await save(per, otherBase, { type: 'photo', text: 'Olsens slettede', mediaIds: [theirMedia] });

  app.clock.advance(HOUR);
  const deletedAt = app.clock.now();
  await kari.del(`${base}/entries/${doomed.id}`);
  await kari.del(`${base}/entries/${saved.id}`);
  await per.del(`${otherBase}/entries/${theirs.id}`);
  app.clock.advance(10 * DAY);
  await kari.del(`${base}/entries/${late.id}`);

  // Dag 29: ingenting er borte, og slettingen kan fortsatt angres.
  app.clock.advance(19 * DAY);
  await runMaintenance(app);
  assert.equal(entryCount(app, family), 4);
  assert.equal(entryCount(app, other), 1);
  assert.ok(doomedMedia.every((mid) => mediaRow(app, mid).entry_id === doomed.id && hasFiles(app, family, mid)));
  assert.equal((await kari.post(`${base}/entries/${saved.id}/restore`)).status, 200);

  // Nøyaktig 30 dager etter slettingen: fortsatt der. Ett millisekund senere: borte.
  app.clock.advance(deletedAt + 30 * DAY - app.clock.now());
  await runMaintenance(app);
  assert.equal(entryRow(app, doomed.id).deleted_at, deletedAt);
  app.clock.advance(1);
  await runMaintenance(app);

  assert.equal(entryRow(app, doomed.id), undefined);
  assert.equal(entryRow(app, theirs.id), undefined);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM entry_children WHERE entry_id = ?', doomed.id).n, 0);
  // Radene OG filene til bildene er borte – i begge familiene.
  for (const mid of doomedMedia) {
    assert.equal(mediaRow(app, mid), undefined);
    assert.equal(hasFiles(app, family, mid), false);
  }
  assert.equal(mediaRow(app, theirMedia), undefined);
  assert.equal(hasFiles(app, other, theirMedia), false);
  // Det som ble angret, det som aldri ble slettet og det som ble slettet senere, er urørt.
  assert.equal(entryRow(app, saved.id).deleted_at, null);
  assert.equal(entryRow(app, live.id).deleted_at, null);
  assert.equal(entryRow(app, late.id).deleted_at, deletedAt + 10 * DAY);
  for (const mid of [savedMedia, liveMedia]) {
    assert.notEqual(mediaRow(app, mid).entry_id, null);
    assert.equal(hasFiles(app, family, mid), true);
    assert.equal((await kari.get(`${base}/media/${mid}/full`)).status, 200);
  }
  assert.deepEqual(idsOf(await kari.get(`${base}/entries`)).sort(), [saved.id, live.id].sort());

  // Nå er det for sent å angre. ID-ene er ledige igjen.
  refused(await kari.post(`${base}/entries/${doomed.id}/restore`), 404, 'not_found');
  refused(await kari.get(`${base}/entries/${doomed.id}`), 404, 'not_found');
  refused(await kari.del(`${base}/entries/${doomed.id}`), 404, 'not_found');
  assert.equal((await kari.put(`${base}/entries/${doomed.id}`, quote())).status, 201);

  // Og 30 dager etter den siste slettingen går også det minnet.
  app.clock.advance(10 * DAY);
  await runMaintenance(app);
  assert.equal(entryRow(app, late.id), undefined);
  assert.equal(entryCount(app, family), 3);
});

// ---------- Tellinger ----------

test('tellinger: per år, type og barn – uten slettede minner og løse bilder', async (t) => {
  const { app, kari, bestemor, per, family, emma, noah, base, otherBase } = await household(t);
  const liv = app.seedChild(family, { name: 'Liv', color: 'c3', sort: 2 });
  app.db.run('UPDATE children SET archived_at = ? WHERE id = ?', app.clock.now(), liv.id);
  const media = [];
  for (let i = 0; i < 6; i += 1) media.push(await uploadMedia(kari, base));

  await save(kari, base, { date: '2026-01-05', childIds: [emma.id] });
  await save(kari, base, { date: '2026-02-01', childIds: [emma.id, noah.id] });
  await save(kari, base, { type: 'milestone', date: '2026-02-14', text: 'Første tann', childIds: [noah.id], mediaIds: [media[0]] });
  await save(kari, base, { type: 'photo', date: '2026-05-17', childIds: [emma.id], mediaIds: [media[1], media[2]] });
  await save(kari, base, { type: 'photo', date: '2026-04-01', text: 'Hele gjengen', mediaIds: [media[3]] });
  await save(kari, base, { type: 'milestone', date: '2025-08-20', text: 'Første skoledag', childIds: [emma.id] });
  await save(kari, base, { type: 'photo', date: '2025-12-24', childIds: [noah.id], mediaIds: [media[4]] });
  await save(kari, base, { date: '2024-07-01' });
  // Et slettet minne – med den nyeste datoen og et bilde – teller ikke noe sted.
  const deleted = await save(kari, base, { date: '2026-06-10', childIds: [emma.id, noah.id], mediaIds: [media[5]] });
  await kari.del(`${base}/entries/${deleted.id}`);
  // Et løst bilde og en annen families minner teller heller ikke.
  await uploadMedia(kari, base);
  await save(per, otherBase, { date: '2026-06-15' });
  await save(per, otherBase, { date: '2023-01-01' });

  const res = await bestemor.get(`${base}/stats`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    total: 8,
    years: [
      { year: 2026, total: 5, quote: 2, milestone: 1, photo: 2, media: 4 },
      { year: 2025, total: 2, quote: 0, milestone: 1, photo: 1, media: 1 },
      { year: 2024, total: 1, quote: 1, milestone: 0, photo: 0, media: 0 },
    ],
    children: [
      { childId: emma.id, total: 4, quote: 2, milestone: 1, photo: 1 },
      { childId: noah.id, total: 3, quote: 1, milestone: 1, photo: 1 },
      { childId: liv.id, total: 0, quote: 0, milestone: 0, photo: 0 },
    ],
    lastEntryDate: '2026-05-17',
  });
  assert.equal(res.headers.get('cache-control'), 'no-store');

  // Angres slettingen, er minnet med igjen.
  await kari.post(`${base}/entries/${deleted.id}/restore`);
  const after = (await bestemor.get(`${base}/stats`)).body;
  assert.deepEqual([after.total, after.lastEntryDate], [9, '2026-06-10']);
  assert.deepEqual(after.years[0], { year: 2026, total: 6, quote: 3, milestone: 1, photo: 2, media: 5 });
  assert.deepEqual(after.children[0], { childId: emma.id, total: 5, quote: 3, milestone: 1, photo: 1 });
});

test('tellinger: en tom minnebok har nuller, ikke hull', async (t) => {
  const { app, kari, per, emma, noah, base, otherBase } = await household(t);
  assert.deepEqual((await kari.get(`${base}/stats`)).body, {
    total: 0,
    years: [],
    children: [
      { childId: emma.id, total: 0, quote: 0, milestone: 0, photo: 0 },
      { childId: noah.id, total: 0, quote: 0, milestone: 0, photo: 0 },
    ],
    lastEntryDate: null,
  });
  app.db.run('DELETE FROM children');
  assert.deepEqual((await per.get(`${otherBase}/stats`)).body, { total: 0, years: [], children: [], lastEntryDate: null });
});

// ---------- Tak ----------

test('en minnebok har plass til 100 000 minner – ikke uendelig mange', async (t) => {
  const { app, kari, per, family, base, otherBase } = await household(t);
  const existing = await save(kari, base, { text: 'Fra før' });
  const now = app.clock.now();
  app.db.run(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
     INSERT INTO entries (id, family_id, type, date, text, created_at, updated_at)
     SELECT printf('fyll-%06d', i), ?, 'quote', '2020-01-01', 'x', ?, ? FROM n`,
    MAX_ENTRIES_PER_FAMILY - 2, family.id, now, now,
  );
  const last = await save(kari, base, { text: 'Det siste det er plass til' });
  assert.equal(entryCount(app, family), MAX_ENTRIES_PER_FAMILY);

  refused(await kari.put(`${base}/entries/${newId()}`, quote()), 409, 'limit_reached');
  // Slettede minner opptar plassen sin til de er borte for godt.
  await kari.del(`${base}/entries/${last.id}`);
  refused(await kari.put(`${base}/entries/${newId()}`, quote()), 409, 'limit_reached');
  assert.equal(entryCount(app, family), MAX_ENTRIES_PER_FAMILY);

  // Det som finnes, kan fortsatt endres og gjenopplives, og andre familier merker ingenting.
  const edit = quote({ text: 'Endret', baseUpdatedAt: existing.updatedAt });
  assert.equal((await kari.put(`${base}/entries/${existing.id}`, edit)).status, 200);
  assert.equal((await kari.post(`${base}/entries/${last.id}/restore`)).status, 200);
  assert.equal((await per.put(`${otherBase}/entries/${newId()}`, quote())).status, 201);
  // Lista og tellingene svarer som normalt.
  assert.equal((await kari.get(`${base}/entries`)).body.entries.length, 60);
  assert.equal((await kari.get(`${base}/stats`)).body.total, MAX_ENTRIES_PER_FAMILY);
});
