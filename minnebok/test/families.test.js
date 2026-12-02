// Familier, medlemmer og invitasjoner: hvem som får gjøre hva, at den siste eieren
// aldri forsvinner, at invitasjoner ikke kan brukes til å plage noen – og at ingenting
// lekker eller kan endres på tvers av familier.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { dirname } from 'node:path';
import { canCreateFamily, DELETED_FILES_GRACE_MS } from '../server/routes/families.js';
import { newDoc } from '../shared/book/model.js';
import { isUuid, newId } from '../shared/ids.js';
import { DAY, fakeJpeg, HOUR, MINUTE, startApp, T0 } from './helpers.js';

const iso = (ms) => new Date(ms).toISOString();

/**
 * Familien Hansen: Kari (eier), Ola (bidragsyter) og Bestemor (leser). Ved siden av
 * finnes Familien Olsen, som Per eier. De to familiene har ingenting med hverandre å gjøre.
 */
async function household(t, env = {}) {
  const app = await startApp(env);
  t.after(() => app.close());
  const kari = app.login('kari@example.no', 'Kari');
  const family = app.seedFamily(kari, 'Familien Hansen');
  app.clock.advance(MINUTE);
  const ola = app.login('ola@example.no', 'Ola');
  app.addMember(family, ola, 'editor');
  app.clock.advance(MINUTE);
  const bestemor = app.login('bestemor@example.no', 'Bestemor');
  app.addMember(family, bestemor, 'viewer');
  app.clock.advance(MINUTE);
  const per = app.login('per@example.no', 'Per');
  const other = app.seedFamily(per, 'Familien Olsen');
  return {
    app, kari, ola, bestemor, per, family, other,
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

const roleOf = (app, family, client) =>
  app.db.get('SELECT role FROM memberships WHERE family_id = ? AND user_id = ?', family.id, client.user.id)?.role ?? null;

const count = (app, table, family) =>
  app.db.get(`SELECT COUNT(*) AS n FROM ${table} WHERE family_id = ?`, family.id).n;

const invitesOf = (app, family) =>
  app.db.all('SELECT id, email, name, role, created_by FROM invites WHERE family_id = ? ORDER BY created_at, id', family.id);

/** Samler opp det som logges på et nivå (loggen er ellers taus i tester). */
function captureLog(app, level) {
  const lines = [];
  app.services.log[level] = (message) => lines.push(message);
  return lines;
}

/** Bytter ut slettingen av bildefiler med en som bare husker hva den ble bedt om. */
function captureRemoveFamily(app) {
  const calls = [];
  app.services.media.removeFamily = async (familyId) => {
    calls.push(familyId);
  };
  return calls;
}

/** Litt av hvert som tilhører en familie, rett i databasen. */
function seedContent(app, family, owner) {
  const now = app.clock.now();
  const child = app.seedChild(family);
  const entryId = newId();
  app.db.run(
    `INSERT INTO entries (id, family_id, type, date, text, created_by, created_at, updated_at)
     VALUES (?, ?, 'quote', '2026-06-01', 'Hei', ?, ?, ?)`,
    entryId, family.id, owner.user.id, now, now,
  );
  app.db.run('INSERT INTO entry_children (entry_id, child_id) VALUES (?, ?)', entryId, child.id);
  app.db.run(
    'INSERT INTO media (id, family_id, entry_id, thumb_bytes, medium_bytes, full_bytes, created_at, uploaded_at) VALUES (?, ?, ?, 1, 2, 3, ?, 0)',
    newId(), family.id, entryId, now,
  );
  app.db.run(
    "INSERT INTO books (id, family_id, title, year, doc, created_at, updated_at) VALUES (?, ?, '2026', 2026, '{}', ?, ?)",
    newId(), family.id, now, now,
  );
  app.db.run(
    "INSERT INTO invites (id, family_id, email, role, created_by, created_at) VALUES (?, ?, 'tante@example.no', 'viewer', ?, ?)",
    newId(), family.id, owner.user.id, now,
  );
}

const FAMILY_TABLES = ['memberships', 'invites', 'children', 'entries', 'media', 'books'];
const contentOf = (app, family) => Object.fromEntries(FAMILY_TABLES.map((table) => [table, count(app, table, family)]));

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

/** Laster opp et bilde (alle tre størrelsene) og returnerer ID-en. */
async function uploadMedia(client, base) {
  const id = newId();
  for (const variant of ['thumb', 'medium', 'full']) {
    const res = await client.upload(`${base}/media/${id}/${variant}`, fakeJpeg());
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  return id;
}

const mediaDirOf = (app, family, mid) => dirname(app.services.media.path(family.id, mid, 'thumb'));
const familyDirOf = (app, family) => dirname(mediaDirOf(app, family, newId()));
const pendingDeletions = (app) => app.db.all('SELECT id, deleted_at FROM deleted_families ORDER BY deleted_at, id');

/**
 * Sender en forespørsel i to biter, og kjører `between` etter at tjeneren har kontrollert
 * tilgangen, men før den har fått resten av innholdet. `payload` er JSON, eller ferdige
 * bytes sammen med innholdstypen deres.
 */
function sendSlowly(app, client, method, path, payload, between, type = 'application/json') {
  const { sessions } = app.services;
  const original = sessions.authenticate;
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  return new Promise((resolve, reject) => {
    const req = request(
      app.url + path,
      { method, headers: { cookie: client.cookie, 'content-type': type, 'content-length': body.length } },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null });
        });
      },
    );
    req.on('error', reject);
    sessions.authenticate = (incoming) => {
      sessions.authenticate = original;
      const auth = original(incoming);
      // Tilgangskontrollen gjøres ferdig i samme åndedrag. Etterpå venter tjeneren på resten.
      setImmediate(() => {
        between();
        req.end(body.subarray(1));
      });
      return auth;
    };
    req.write(body.subarray(0, 1));
  });
}

// ---------- Hvem får opprette ----------

test('canCreateFamily: alle ved åpen registrering, ellers bare adressene i OWNER_EMAILS', () => {
  const kari = { id: newId(), email: 'kari@example.no', name: 'Kari' };
  assert.equal(canCreateFamily({ signupMode: 'open', ownerEmails: [] }, kari), true);
  assert.equal(canCreateFamily({ signupMode: 'invite', ownerEmails: [] }, kari), false);
  assert.equal(canCreateFamily({ signupMode: 'invite', ownerEmails: ['ola@example.no'] }, kari), false);
  // Adressene i oppsettet normaliseres som ved innlogging.
  assert.equal(canCreateFamily({ signupMode: 'invite', ownerEmails: ['ola@example.no', ' Kari@Example.NO '] }, kari), true);
  // Ugyldige oppføringer hoppes over – de gir ingen tilgang og velter ingenting.
  assert.equal(canCreateFamily({ signupMode: 'invite', ownerEmails: ['ikke en adresse', '', 'kari@'] }, kari), false);
  assert.equal(canCreateFamily({ signupMode: 'invite', ownerEmails: ['tull', 'kari@example.no'] }, kari), true);
  assert.equal(canCreateFamily({ signupMode: 'invite', ownerEmails: ['tull'] }, { email: 'tull' }), false);
  assert.equal(canCreateFamily({ signupMode: 'invite', ownerEmails: ['kari@example.no'] }, null), false);
  assert.equal(canCreateFamily({ signupMode: 'invite' }, kari), false);
});

test('ny minnebok: den som oppretter den, blir eier', async (t) => {
  const app = await startApp({ OWNER_EMAILS: 'ola@example.no, Kari@Example.no' });
  t.after(() => app.close());
  const kari = app.login('kari@example.no', 'Kari');

  const res = await kari.post('/api/families', { name: '  Familien   Hansen ' });
  assert.equal(res.status, 201);
  const { family } = res.body;
  assert.ok(isUuid(family.id));
  assert.deepEqual(res.body, { family: { id: family.id, name: 'Familien Hansen', role: 'owner' } });

  const detail = await kari.get(`/api/families/${family.id}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body, {
    family: { id: family.id, name: 'Familien Hansen', createdAt: iso(T0) },
    role: 'owner',
    members: [{ userId: kari.user.id, name: 'Kari', email: 'kari@example.no', role: 'owner', joinedAt: iso(T0), isYou: true }],
    invites: [],
    children: [],
  });
  assert.equal(app.db.get('SELECT created_by FROM families WHERE id = ?', family.id).created_by, kari.user.id);
});

test('ny minnebok: med lukket registrering kan bare adressene i OWNER_EMAILS opprette', async (t) => {
  const app = await startApp({ OWNER_EMAILS: 'kari@example.no' });
  t.after(() => app.close());
  const ola = app.login('ola@example.no', 'Ola');
  refused(await ola.post('/api/families', { name: 'Olas minnebok' }), 403, 'forbidden');
  // Avslaget kommer uansett hva som sendes: det røper ikke hva som ellers ville vært gyldig.
  refused(await ola.post('/api/families', {}), 403, 'forbidden');
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM families').n, 0);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM memberships').n, 0);

  const open = await startApp({ SIGNUP_MODE: 'open' });
  t.after(() => open.close());
  const anyone = open.login('ola@example.no', 'Ola');
  assert.equal((await anyone.post('/api/families', { name: 'Olas minnebok' })).status, 201);
});

test('ny minnebok: navnet kontrolleres, og uinnloggede slipper ikke til', async (t) => {
  const app = await startApp({ SIGNUP_MODE: 'open' });
  t.after(() => app.close());
  const kari = app.login();
  invalid(await kari.post('/api/families', {}), 'name');
  invalid(await kari.post('/api/families', { name: '   ' }), 'name');
  invalid(await kari.post('/api/families', { name: 5 }), 'name');
  invalid(await kari.post('/api/families', { name: 'a'.repeat(61) }), 'name');
  const form = await kari.call('POST', '/api/families', { bytes: Buffer.from('name=x'), type: 'application/x-www-form-urlencoded' });
  assert.equal(form.status, 415);
  refused(await app.anon.post('/api/families', { name: 'Familien Hansen' }), 401, 'unauthorized');
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM families').n, 0);
  assert.equal((await kari.post('/api/families', { name: 'a'.repeat(60) })).status, 201);
});

test('ny minnebok: høyst ti per bruker – men det andre legger deg til i, teller ikke', async (t) => {
  const app = await startApp({ SIGNUP_MODE: 'open' });
  t.after(() => app.close());
  const kari = app.login('kari@example.no', 'Kari');
  const ola = app.login('ola@example.no', 'Ola');
  const created = [];
  for (let i = 1; i <= 10; i += 1) {
    const res = await kari.post('/api/families', { name: `Minnebok ${i}` });
    assert.equal(res.status, 201);
    created.push(res.body.family);
    app.addMember(res.body.family, ola, 'owner');
  }
  refused(await kari.post('/api/families', { name: 'Minnebok 11' }), 409, 'limit_reached');
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM families').n, 10);

  // Ola er eier i ti minnebøker han ikke selv har opprettet, og har plassen sin i behold.
  assert.equal((await ola.post('/api/families', { name: 'Olas egen' })).status, 201);

  // Når en minnebok slettes, blir det plass igjen.
  captureRemoveFamily(app);
  assert.equal((await kari.del(`/api/families/${created[0].id}`, { json: { confirmName: 'Minnebok 1' } })).status, 204);
  assert.equal((await kari.post('/api/families', { name: 'Minnebok 11' })).status, 201);
});

// ---------- Familien ----------

test('familien: eieren ser medlemmer med hele adresser, ventende invitasjoner og alle barna', async (t) => {
  const { app, kari, ola, bestemor, family, other, per, base } = await household(t);
  const emma = app.seedChild(family, { name: 'Emma', sort: 1 });
  const noah = app.seedChild(family, { name: 'Noah', birthdate: null, color: 'c2', sort: 0 });
  app.db.run('UPDATE children SET archived_at = ? WHERE id = ?', app.clock.now(), noah.id);
  app.seedChild(other, { name: 'Fremmed' });
  const invited = await kari.post(`${base}/invites`, { email: 'tante@example.no', name: 'Tante Liv', role: 'viewer', sendMail: false });
  await per.post(`/api/families/${other.id}/invites`, { email: 'onkel@example.no', role: 'editor', sendMail: false });
  const now = app.clock.now();

  const res = await kari.get(base);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    family: { id: family.id, name: 'Familien Hansen', createdAt: iso(T0) },
    role: 'owner',
    members: [
      { userId: kari.user.id, name: 'Kari', email: 'kari@example.no', role: 'owner', joinedAt: iso(T0), isYou: true },
      { userId: ola.user.id, name: 'Ola', email: 'ola@example.no', role: 'editor', joinedAt: iso(T0 + MINUTE), isYou: false },
      {
        userId: bestemor.user.id, name: 'Bestemor', email: 'bestemor@example.no', role: 'viewer',
        joinedAt: iso(T0 + 2 * MINUTE), isYou: false,
      },
    ],
    invites: [
      {
        id: invited.body.invite.id, email: 'tante@example.no', name: 'Tante Liv', role: 'viewer',
        createdAt: iso(now), invitedBy: 'Kari',
      },
    ],
    children: [
      { id: noah.id, name: 'Noah', birthdate: null, color: 'c2', avatarMediaId: null, archived: true, sort: 0, createdAt: iso(now) },
      { id: emma.id, name: 'Emma', birthdate: '2023-03-15', color: 'c1', avatarMediaId: null, archived: false, sort: 1, createdAt: iso(now) },
    ],
  });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  // Barnelista er den samme som den egne ruta for barn gir.
  assert.deepEqual((await kari.get(`${base}/children`)).body.children, res.body.children);
});

test('familien: andre enn eiere ser maskerte adresser og ingen invitasjoner', async (t) => {
  const { kari, ola, bestemor, base } = await household(t);
  await kari.post(`${base}/invites`, { email: 'tante@example.no', role: 'viewer', sendMail: false });

  for (const [client, role, ownEmail] of [[ola, 'editor', 'ola@example.no'], [bestemor, 'viewer', 'bestemor@example.no']]) {
    const res = await client.get(base);
    assert.equal(res.status, 200);
    assert.equal(res.body.role, role);
    assert.deepEqual(res.body.invites, []);
    const emails = Object.fromEntries(res.body.members.map((member) => [member.name, member.email]));
    const expected = { Kari: 'ka•••@example.no', Ola: 'ol•••@example.no', Bestemor: 'be•••@example.no' };
    expected[client.user.name] = ownEmail;
    assert.deepEqual(emails, expected);
    assert.deepEqual(res.body.members.filter((member) => member.isYou).map((member) => member.userId), [client.user.id]);
    // Ingen andres adresse står noe sted i svaret, heller ikke den inviterte.
    const raw = res.buffer.toString('utf8');
    for (const email of ['kari@example.no', 'ola@example.no', 'bestemor@example.no', 'tante@example.no']) {
      assert.equal(raw.includes(email), email === ownEmail, `${email} i svaret til ${client.user.name}`);
    }
  }
});

test('familien: bare medlemmer kommer inn – for alle andre finnes den ikke', async (t) => {
  const { app, kari, per, base, otherBase } = await household(t);
  refused(await app.anon.get(base), 401, 'unauthorized');
  const outsider = refused(await per.get(base), 404, 'not_found');
  const missing = refused(await per.get(`/api/families/${newId()}`), 404, 'not_found');
  // Samme svar enten familien ikke finnes eller du bare ikke er med.
  assert.deepEqual(outsider.body, missing.body);
  refused(await per.get('/api/families/tull'), 404, 'not_found');
  refused(await kari.get(otherBase), 404, 'not_found');
  assert.equal(JSON.stringify(outsider.body).includes('Hansen'), false);
});

test('familien: eieren kan gi den nytt navn, ingen andre', async (t) => {
  const { app, kari, ola, bestemor, per, family, other, base, otherBase } = await household(t);
  const nameOf = (f) => app.db.get('SELECT name FROM families WHERE id = ?', f.id).name;

  refused(await ola.patch(base, { name: 'Olas' }), 403, 'forbidden');
  refused(await bestemor.patch(base, { name: 'Bestemors' }), 403, 'forbidden');
  refused(await per.patch(base, { name: 'Pers' }), 404, 'not_found');
  refused(await kari.patch(otherBase, { name: 'Karis' }), 404, 'not_found');
  refused(await app.anon.patch(base, { name: 'Ingens' }), 401, 'unauthorized');
  invalid(await kari.patch(base, {}), 'name');
  invalid(await kari.patch(base, { name: '' }), 'name');
  invalid(await kari.patch(base, { name: 'a'.repeat(61) }), 'name');
  assert.equal(nameOf(family), 'Familien Hansen');

  const res = await kari.patch(base, { name: ' Hansen-gjengen ' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { family: { id: family.id, name: 'Hansen-gjengen', createdAt: iso(T0) } });
  assert.equal(nameOf(family), 'Hansen-gjengen');
  assert.equal((await ola.get(base)).body.family.name, 'Hansen-gjengen');
  assert.equal(nameOf(other), 'Familien Olsen');
});

test('slette minneboka: eieren bekrefter med navnet, og alt som tilhører familien forsvinner', async (t) => {
  const { app, kari, ola, per, family, other, base, otherBase } = await household(t);
  seedContent(app, family, kari);
  seedContent(app, other, per);
  const removed = captureRemoveFamily(app);
  const users = app.db.get('SELECT COUNT(*) AS n FROM users').n;
  const untouched = contentOf(app, other);
  assert.deepEqual(contentOf(app, family), { memberships: 3, invites: 1, children: 1, entries: 1, media: 1, books: 1 });

  // Store og små bokstaver og luft rundt spiller ingen rolle.
  const res = await kari.del(base, { json: { confirmName: '  familien HANSEN ' } });
  assert.equal(res.status, 204);
  assert.equal(res.buffer.length, 0);

  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM families WHERE id = ?', family.id).n, 0);
  assert.deepEqual(contentOf(app, family), { memberships: 0, invites: 0, children: 0, entries: 0, media: 0, books: 0 });
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM entry_children').n, 1);
  // Bildefilene fjernes også – akkurat denne familiens.
  assert.deepEqual(removed, [family.id]);
  // Brukerne består, og den andre familien er urørt.
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM users').n, users);
  assert.deepEqual(contentOf(app, other), untouched);
  assert.equal((await per.get(otherBase)).status, 200);
  refused(await kari.get(base), 404, 'not_found');
  refused(await ola.get(base), 404, 'not_found');
});

test('slette minneboka: feil eller manglende navn sletter ingenting', async (t) => {
  const { app, kari, family, base } = await household(t);
  seedContent(app, family, kari);
  const removed = captureRemoveFamily(app);
  const before = contentOf(app, family);

  invalid(await kari.del(base, { json: { confirmName: 'Familien Hanssen' } }), 'confirmName');
  invalid(await kari.del(base, { json: { confirmName: 'Familien Olsen' } }), 'confirmName');
  invalid(await kari.del(base, { json: { confirmName: '' } }), 'confirmName');
  invalid(await kari.del(base, { json: { confirmName: true } }), 'confirmName');
  invalid(await kari.del(base, { json: {} }), 'confirmName');
  // Uten innhold i det hele tatt er det ikke en gyldig forespørsel.
  assert.equal((await kari.del(base)).status, 415);

  assert.deepEqual(contentOf(app, family), before);
  assert.deepEqual(removed, []);
  assert.equal((await kari.get(base)).status, 200);
});

test('slette minneboka: bare eiere, og aldri en annen families', async (t) => {
  const { app, kari, ola, bestemor, per, family, other, base, otherBase } = await household(t);
  const removed = captureRemoveFamily(app);
  const confirmName = 'Familien Hansen';

  refused(await ola.del(base, { json: { confirmName } }), 403, 'forbidden');
  refused(await bestemor.del(base, { json: { confirmName } }), 403, 'forbidden');
  refused(await per.del(base, { json: { confirmName } }), 404, 'not_found');
  refused(await app.anon.del(base, { json: { confirmName } }), 401, 'unauthorized');
  // Kari eier sin egen familie, men det gir henne ingenting i Pers.
  refused(await kari.del(otherBase, { json: { confirmName: 'Familien Olsen' } }), 404, 'not_found');
  refused(await kari.del(otherBase, { json: { confirmName } }), 404, 'not_found');

  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM families').n, 2);
  assert.equal(count(app, 'memberships', family), 3);
  assert.equal(count(app, 'memberships', other), 1);
  assert.deepEqual(removed, []);
});

test('slette minneboka: at bildefilene ikke lar seg fjerne, logges – slettingen står', async (t) => {
  const { app, kari, family, base } = await household(t);
  const errors = captureLog(app, 'error');
  app.services.media.removeFamily = async () => {
    throw new Error('disken svarer ikke');
  };
  const res = await kari.del(base, { json: { confirmName: 'Familien Hansen' } });
  assert.equal(res.status, 204);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM families WHERE id = ?', family.id).n, 0);
  assert.equal(errors.length, 1);
  assert.ok(errors[0].includes(family.id) && errors[0].includes('disken svarer ikke'));
});

test('slette minneboka: bildefilene forsvinner fra disken – denne familiens, og bare den', async (t) => {
  const { app, kari, ola, per, family, other, base, otherBase } = await household(t);
  const emma = app.seedChild(family);
  const inEntry = await uploadMedia(ola, base);
  const loose = await uploadMedia(kari, base);
  const avatar = await uploadMedia(kari, base);
  await kari.put(`${base}/entries/${newId()}`, { type: 'photo', date: '2026-06-01', mediaIds: [inEntry] });
  await kari.patch(`${base}/children/${emma.id}`, { avatarMediaId: avatar });
  const theirs = await uploadMedia(per, otherBase);
  assert.ok([inEntry, loose, avatar].every((mid) => existsSync(mediaDirOf(app, family, mid))));

  assert.equal((await kari.del(base, { json: { confirmName: 'Familien Hansen' } })).status, 204);
  assert.equal(existsSync(familyDirOf(app, family)), false);
  assert.equal(count(app, 'media', family), 0);
  // Ingen av bildene kan hentes lenger, av noen.
  for (const client of [kari, ola, per]) refused(await client.get(`${base}/media/${inEntry}/full`), 404, 'not_found');
  // Den andre familiens bilder er urørt.
  assert.equal(existsSync(mediaDirOf(app, other, theirs)), true);
  assert.equal((await per.get(`${otherBase}/media/${theirs}/full`)).status, 200);

  // Familien står på lista over slettinger en stund til: en opplasting som var underveis,
  // kan ha lagt igjen en fil etter at mappa ble fjernet. Den tas av ryddingen.
  assert.deepEqual(pendingDeletions(app), [{ id: family.id, deleted_at: app.clock.now() }]);
  await app.services.media.write(family.id, newId(), 'full', fakeJpeg());
  assert.equal(existsSync(familyDirOf(app, family)), true);
  app.clock.advance(DELETED_FILES_GRACE_MS);
  await runMaintenance(app);
  assert.equal(existsSync(familyDirOf(app, family)), false);
  assert.equal(pendingDeletions(app).length, 1);
  app.clock.advance(1);
  await runMaintenance(app);
  assert.deepEqual(pendingDeletions(app), []);
  assert.equal(existsSync(mediaDirOf(app, other, theirs)), true);
});

test('slette minneboka: lar filene seg ikke fjerne, prøver ryddingen igjen til de er borte', async (t) => {
  const { app, kari, per, family, other, base, otherBase } = await household(t);
  const mid = await uploadMedia(kari, base);
  const theirs = await uploadMedia(per, otherBase);
  await per.put(`${otherBase}/entries/${newId()}`, { type: 'photo', date: '2026-06-01', mediaIds: [theirs] });
  // En mappe ingen familie i databasen svarer til (f.eks. etter at en eldre sikkerhetskopi
  // av databasen er lagt tilbake). Ryddingen skal aldri gjette at slikt kan slettes.
  const unknownFamily = { id: newId() };
  await app.services.media.write(unknownFamily.id, newId(), 'thumb', fakeJpeg());
  const errors = captureLog(app, 'error');
  const { removeFamily } = app.services.media;
  app.services.media.removeFamily = async () => {
    throw new Error('disken svarer ikke');
  };

  // For brukeren er slettingen gjennomført: radene er borte, og ingen når bildene.
  assert.equal((await kari.del(base, { json: { confirmName: 'Familien Hansen' } })).status, 204);
  assert.equal(count(app, 'media', family), 0);
  refused(await kari.get(`${base}/media/${mid}/full`), 404, 'not_found');
  assert.equal(existsSync(mediaDirOf(app, family, mid)), true);
  assert.equal(errors.length, 1);
  assert.deepEqual(pendingDeletions(app), [{ id: family.id, deleted_at: app.clock.now() }]);

  // Så lenge filene ikke lar seg fjerne, blir familien stående på lista – uansett hvor lenge.
  app.clock.advance(3 * DAY);
  await runMaintenance(app);
  assert.equal(errors.length, 2);
  assert.ok(errors.every((line) => line.includes(family.id) && line.includes('disken svarer ikke')));
  assert.equal(pendingDeletions(app).length, 1);
  assert.equal(existsSync(mediaDirOf(app, family, mid)), true);

  // Når disken svarer igjen, fullføres slettingen.
  app.services.media.removeFamily = removeFamily;
  await runMaintenance(app);
  assert.equal(existsSync(familyDirOf(app, family)), false);
  assert.deepEqual(pendingDeletions(app), []);
  assert.equal(errors.length, 2);

  // Bare den slettede familien ble rørt.
  assert.equal(existsSync(mediaDirOf(app, other, theirs)), true);
  assert.equal(existsSync(familyDirOf(app, unknownFamily)), true);
  assert.equal((await per.get(`${otherBase}/media/${theirs}/thumb`)).status, 200);
});

// ---------- Medlemmer ----------

test('roller: eieren kan endre rollen til et medlem, og den virker med en gang', async (t) => {
  const { app, kari, ola, family, base } = await household(t);
  const down = await kari.patch(`${base}/members/${ola.user.id}`, { role: 'viewer' });
  assert.equal(down.status, 200);
  assert.deepEqual(down.body, {
    member: { userId: ola.user.id, name: 'Ola', email: 'ola@example.no', role: 'viewer', joinedAt: iso(T0 + MINUTE), isYou: false },
  });
  assert.equal(roleOf(app, family, ola), 'viewer');
  refused(await ola.post(`${base}/children`, { name: 'Emma' }), 403, 'forbidden');

  const up = await kari.patch(`${base}/members/${ola.user.id}`, { role: 'owner' });
  assert.equal(up.body.member.role, 'owner');
  assert.equal((await ola.patch(base, { name: 'Hansen og Olsen' })).status, 200);

  // Samme rolle en gang til er ufarlig.
  assert.equal((await kari.patch(`${base}/members/${ola.user.id}`, { role: 'owner' })).status, 200);
  assert.equal(roleOf(app, family, ola), 'owner');
});

test('roller: ugyldig rolle og ukjente medlemmer avvises', async (t) => {
  const { app, kari, ola, family, base } = await household(t);
  invalid(await kari.patch(`${base}/members/${ola.user.id}`, { role: 'admin' }), 'role');
  invalid(await kari.patch(`${base}/members/${ola.user.id}`, {}), 'role');
  invalid(await kari.patch(`${base}/members/${ola.user.id}`, { role: ['owner'] }), 'role');
  refused(await kari.patch(`${base}/members/${newId()}`, { role: 'viewer' }), 404, 'not_found');
  refused(await kari.patch(`${base}/members/tull`, { role: 'viewer' }), 404, 'not_found');
  // Finnes ikke medlemmet, er det svaret – uansett hva som ellers ble sendt.
  refused(await kari.patch(`${base}/members/${newId()}`, { role: 'admin' }), 404, 'not_found');
  assert.equal(roleOf(app, family, ola), 'editor');
});

test('roller: bare eiere kan endre dem', async (t) => {
  const { app, kari, ola, bestemor, per, family, base } = await household(t);
  refused(await ola.patch(`${base}/members/${ola.user.id}`, { role: 'owner' }), 403, 'forbidden');
  refused(await ola.patch(`${base}/members/${bestemor.user.id}`, { role: 'editor' }), 403, 'forbidden');
  refused(await bestemor.patch(`${base}/members/${bestemor.user.id}`, { role: 'editor' }), 403, 'forbidden');
  refused(await bestemor.patch(`${base}/members/${kari.user.id}`, { role: 'viewer' }), 403, 'forbidden');
  refused(await per.patch(`${base}/members/${ola.user.id}`, { role: 'owner' }), 404, 'not_found');
  refused(await per.patch(`${base}/members/${per.user.id}`, { role: 'owner' }), 404, 'not_found');
  refused(await app.anon.patch(`${base}/members/${ola.user.id}`, { role: 'owner' }), 401, 'unauthorized');
  assert.deepEqual(
    [kari, ola, bestemor, per].map((client) => roleOf(app, family, client)),
    ['owner', 'editor', 'viewer', null],
  );
});

test('roller: den siste eieren kan ikke gjøres til noe annet', async (t) => {
  const { app, kari, ola, family, base } = await household(t);
  refused(await kari.patch(`${base}/members/${kari.user.id}`, { role: 'editor' }), 409, 'last_owner');
  refused(await kari.patch(`${base}/members/${kari.user.id}`, { role: 'viewer' }), 409, 'last_owner');
  assert.equal(roleOf(app, family, kari), 'owner');
  // Å «endre» den siste eieren til eier er ingen endring.
  assert.equal((await kari.patch(`${base}/members/${kari.user.id}`, { role: 'owner' })).status, 200);

  // Med to eiere kan den ene tre tilbake.
  await kari.patch(`${base}/members/${ola.user.id}`, { role: 'owner' });
  const stepDown = await kari.patch(`${base}/members/${kari.user.id}`, { role: 'editor' });
  assert.equal(stepDown.status, 200);
  assert.deepEqual(
    { role: stepDown.body.member.role, isYou: stepDown.body.member.isYou, email: stepDown.body.member.email },
    { role: 'editor', isYou: true, email: 'kari@example.no' },
  );
  // Nå er Kari ikke lenger eier, og Ola er den siste.
  refused(await kari.patch(`${base}/members/${ola.user.id}`, { role: 'viewer' }), 403, 'forbidden');
  refused(await ola.patch(`${base}/members/${ola.user.id}`, { role: 'editor' }), 409, 'last_owner');
  assert.deepEqual([roleOf(app, family, kari), roleOf(app, family, ola)], ['editor', 'owner']);

  // En eier kan også ta eierrollen fra en annen eier – så lenge det blir én igjen.
  await ola.patch(`${base}/members/${kari.user.id}`, { role: 'owner' });
  assert.equal((await kari.patch(`${base}/members/${ola.user.id}`, { role: 'viewer' })).status, 200);
  assert.deepEqual([roleOf(app, family, kari), roleOf(app, family, ola)], ['owner', 'viewer']);
});

test('roller: en bruker fra en annen familie er ikke et medlem her, og omvendt', async (t) => {
  const { app, kari, ola, per, family, other, base, otherBase } = await household(t);
  // Tante er leser hos Hansen og eier hos Olsen: eierrollen ett sted gir ingenting et annet.
  const tante = app.login('tante@example.no', 'Tante');
  app.addMember(family, tante, 'viewer');
  app.addMember(other, tante, 'owner');

  refused(await kari.patch(`${base}/members/${per.user.id}`, { role: 'viewer' }), 404, 'not_found');
  refused(await kari.patch(`${otherBase}/members/${per.user.id}`, { role: 'viewer' }), 404, 'not_found');
  refused(await tante.patch(`${otherBase}/members/${ola.user.id}`, { role: 'owner' }), 404, 'not_found');
  refused(await tante.patch(`${otherBase}/members/${kari.user.id}`, { role: 'viewer' }), 404, 'not_found');
  refused(await tante.patch(`${base}/members/${tante.user.id}`, { role: 'owner' }), 403, 'forbidden');

  assert.deepEqual(
    [kari, ola, tante, per].map((client) => roleOf(app, family, client)),
    ['owner', 'editor', 'viewer', null],
  );
  assert.deepEqual(
    [kari, ola, tante, per].map((client) => roleOf(app, other, client)),
    [null, null, 'owner', 'owner'],
  );
});

test('medlemmer: eieren kan fjerne et medlem – brukeren består', async (t) => {
  const { app, kari, ola, family, other, base, otherBase } = await household(t);
  app.addMember(other, ola, 'viewer');
  const res = await kari.del(`${base}/members/${ola.user.id}`);
  assert.equal(res.status, 204);
  assert.equal(roleOf(app, family, ola), null);
  assert.equal(count(app, 'memberships', family), 2);
  // Brukeren finnes fortsatt, er fortsatt innlogget, og er fortsatt med i den andre familien.
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM users WHERE id = ?', ola.user.id).n, 1);
  refused(await ola.get(base), 404, 'not_found');
  assert.equal((await ola.get(otherBase)).status, 200);
  assert.equal(roleOf(app, other, ola), 'viewer');
  // En gang til: da er det ikke noe medlem å fjerne.
  refused(await kari.del(`${base}/members/${ola.user.id}`), 404, 'not_found');
});

test('medlemmer: alle kan melde seg ut selv, men bare eiere kan fjerne andre', async (t) => {
  const { app, kari, ola, bestemor, per, family, base } = await household(t);
  refused(await ola.del(`${base}/members/${bestemor.user.id}`), 403, 'forbidden');
  refused(await ola.del(`${base}/members/${kari.user.id}`), 403, 'forbidden');
  refused(await bestemor.del(`${base}/members/${ola.user.id}`), 403, 'forbidden');
  refused(await bestemor.del(`${base}/members/${kari.user.id}`), 403, 'forbidden');
  // Heller ikke ved å gjette på ID-er får andre enn eiere vite noe.
  refused(await ola.del(`${base}/members/${newId()}`), 403, 'forbidden');
  refused(await per.del(`${base}/members/${ola.user.id}`), 404, 'not_found');
  refused(await per.del(`${base}/members/${per.user.id}`), 404, 'not_found');
  refused(await app.anon.del(`${base}/members/${ola.user.id}`), 401, 'unauthorized');
  refused(await kari.del(`${base}/members/${newId()}`), 404, 'not_found');
  refused(await kari.del(`${base}/members/tull`), 404, 'not_found');
  assert.equal(count(app, 'memberships', family), 3);

  assert.equal((await bestemor.del(`${base}/members/${bestemor.user.id}`)).status, 204);
  assert.equal((await ola.del(`${base}/members/${ola.user.id}`)).status, 204);
  assert.deepEqual(
    [kari, ola, bestemor].map((client) => roleOf(app, family, client)),
    ['owner', null, null],
  );
  refused(await ola.get(base), 404, 'not_found');
});

test('medlemmer: den siste eieren kan ikke forlate minneboka', async (t) => {
  const { app, kari, ola, family, base } = await household(t);
  const res = refused(await kari.del(`${base}/members/${kari.user.id}`), 409, 'last_owner');
  assert.match(res.body.error.message, /eier/);
  assert.equal(roleOf(app, family, kari), 'owner');

  // Med to eiere kan den ene gå. Den som blir igjen, er da den siste.
  await kari.patch(`${base}/members/${ola.user.id}`, { role: 'owner' });
  assert.equal((await kari.del(`${base}/members/${kari.user.id}`)).status, 204);
  refused(await ola.del(`${base}/members/${ola.user.id}`), 409, 'last_owner');
  assert.deepEqual([roleOf(app, family, kari), roleOf(app, family, ola)], [null, 'owner']);

  // En eier kan fjerne en annen eier, men aldri slik at ingen står igjen.
  app.addMember(family, kari, 'owner');
  assert.equal((await ola.del(`${base}/members/${kari.user.id}`)).status, 204);
  assert.deepEqual([roleOf(app, family, kari), roleOf(app, family, ola)], [null, 'owner']);
  assert.equal(app.db.get("SELECT COUNT(*) AS n FROM memberships WHERE family_id = ? AND role = 'owner'", family.id).n, 1);
});

test('medlemmer: ingen kan fjernes fra en annen familie enn den i adressen', async (t) => {
  const { app, kari, ola, per, family, other, base, otherBase } = await household(t);
  const tante = app.login('tante@example.no', 'Tante');
  app.addMember(family, tante, 'viewer');
  app.addMember(other, tante, 'owner');

  refused(await kari.del(`${base}/members/${per.user.id}`), 404, 'not_found');
  refused(await kari.del(`${otherBase}/members/${per.user.id}`), 404, 'not_found');
  refused(await kari.del(`${otherBase}/members/${kari.user.id}`), 404, 'not_found');
  // Tante eier Olsen-familien, men Ola og Kari er ikke medlemmer der.
  refused(await tante.del(`${otherBase}/members/${ola.user.id}`), 404, 'not_found');
  refused(await tante.del(`${otherBase}/members/${kari.user.id}`), 404, 'not_found');
  // … og hos Hansen er hun bare leser.
  refused(await tante.del(`${base}/members/${ola.user.id}`), 403, 'forbidden');

  assert.equal(count(app, 'memberships', family), 4);
  assert.equal(count(app, 'memberships', other), 2);
});

// ---------- Invitasjoner ----------

test('invitasjon: en ny adresse blir invitert og får e-post', async (t) => {
  const { app, kari, family, base } = await household(t);
  const res = await kari.post(`${base}/invites`, { email: ' Tante.Liv@Example.NO ', name: ' Tante Liv ', role: 'viewer' });
  assert.equal(res.status, 201);
  const { invite } = res.body;
  assert.ok(isUuid(invite.id));
  assert.deepEqual(res.body, {
    invite: {
      id: invite.id, email: 'tante.liv@example.no', name: 'Tante Liv', role: 'viewer',
      createdAt: iso(app.clock.now()), invitedBy: 'Kari',
    },
    mailSent: true,
  });

  assert.equal(app.sent.length, 1);
  const [mail] = app.sent;
  assert.equal(mail.to, 'tante.liv@example.no');
  assert.match(mail.subject, /Familien Hansen/);
  assert.ok(mail.text.includes('Kari') && mail.text.includes(app.config.origin));
  assert.ok(mail.html.includes('Familien Hansen'));

  assert.deepEqual(invitesOf(app, family), [
    { id: invite.id, email: 'tante.liv@example.no', name: 'Tante Liv', role: 'viewer', created_by: kari.user.id },
  ]);
  // Ingen bruker og ikke noe medlemskap før adressen selv har logget inn.
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM users WHERE email = ?', 'tante.liv@example.no').n, 0);
  assert.equal(count(app, 'memberships', family), 3);
  assert.deepEqual((await kari.get(base)).body.invites, [invite]);
});

test('invitasjon: uten e-post når det bes om det', async (t) => {
  const { app, kari, per, base } = await household(t);
  const invited = await kari.post(`${base}/invites`, { email: 'tante@example.no', role: 'editor', sendMail: false });
  assert.equal(invited.status, 201);
  assert.equal(invited.body.mailSent, false);
  assert.equal(invited.body.invite.name, '');
  const added = await kari.post(`${base}/invites`, { email: per.user.email, role: 'viewer', sendMail: false });
  assert.equal(added.status, 200);
  assert.equal(added.body.mailSent, false);
  assert.equal(app.sent.length, 0);
});

test('invitasjon: en adresse som allerede har bruker, blir medlem med en gang', async (t) => {
  const { app, kari, per, family, base } = await household(t);
  refused(await per.get(base), 404, 'not_found');

  const res = await kari.post(`${base}/invites`, { email: 'PER@example.no', name: 'Blir ikke brukt', role: 'editor' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    member: {
      userId: per.user.id, name: 'Per', email: 'per@example.no', role: 'editor',
      joinedAt: iso(app.clock.now()), isYou: false,
    },
    mailSent: true,
  });
  assert.equal(roleOf(app, family, per), 'editor');
  assert.deepEqual(invitesOf(app, family), []);
  assert.deepEqual(app.sent.map((mail) => mail.to), ['per@example.no']);

  const detail = await per.get(base);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.role, 'editor');
});

test('invitasjon, åpen registrering: en som har bruker, får samme svar som en ny adresse – og legges ikke til', async (t) => {
  const { app, kari, per, family, other, base } = await household(t, { SIGNUP_MODE: 'open' });
  const known = await kari.post(`${base}/invites`, { email: 'PER@example.no', role: 'editor' });
  const unknown = await kari.post(`${base}/invites`, { email: 'ingen@example.no', role: 'editor' });
  assert.deepEqual([known.status, unknown.status], [201, 201]);
  const shape = (body) => ({ ...body, invite: { ...body.invite, id: '', email: '' } });
  assert.deepEqual(shape(known.body), shape(unknown.body), 'svaret røper ikke om adressen har bruker');
  assert.equal(JSON.stringify(known.body).includes('Per'), false);
  assert.equal(JSON.stringify(known.body).includes(per.user.id), false);
  assert.equal(roleOf(app, family, per), null);
  refused(await per.get(base), 404, 'not_found');
  assert.deepEqual(app.sent.map((mail) => mail.to), ['per@example.no', 'ingen@example.no']);

  // Per ser invitasjonen, og bestemmer selv.
  const me = (await per.get('/api/me')).body;
  assert.deepEqual(me.families, [{ id: other.id, name: 'Familien Olsen', role: 'owner' }]);
  assert.deepEqual(me.invites, [
    { id: known.body.invite.id, family: { id: family.id, name: 'Familien Hansen' }, role: 'editor', invitedBy: 'Kari', createdAt: iso(app.clock.now()) },
  ]);
  const accepted = await per.post(`/api/me/invites/${known.body.invite.id}/accept`);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.deepEqual(accepted.body, { family: { id: family.id, name: 'Familien Hansen', role: 'editor' } });
  assert.equal(roleOf(app, family, per), 'editor');
  assert.deepEqual((await per.get('/api/me')).body.invites, []);
  assert.deepEqual(invitesOf(app, family).map((row) => row.email), ['ingen@example.no']);
  assert.equal((await per.get(base)).status, 200);
  // Én gang er nok.
  refused(await per.post(`/api/me/invites/${known.body.invite.id}/accept`), 404, 'not_found');
});

test('invitasjon til meg: kan avslås, og bare av den den er til', async (t) => {
  const { app, kari, ola, per, family, base } = await household(t, { SIGNUP_MODE: 'open' });
  const { invite } = (await kari.post(`${base}/invites`, { email: per.user.email, role: 'viewer', sendMail: false })).body;
  // Andre – også eieren som sendte den – kan verken ta imot eller avslå den.
  for (const client of [kari, ola]) {
    refused(await client.post(`/api/me/invites/${invite.id}/accept`), 404, 'not_found');
    refused(await client.del(`/api/me/invites/${invite.id}`), 404, 'not_found');
  }
  refused(await per.post('/api/me/invites/tull/accept'), 404, 'not_found');
  assert.equal((await app.anon.post(`/api/me/invites/${invite.id}/accept`)).status, 401);
  assert.equal(count(app, 'invites', family), 1);

  assert.equal((await per.del(`/api/me/invites/${invite.id}`)).status, 204);
  assert.equal(count(app, 'invites', family), 0);
  assert.equal(roleOf(app, family, per), null);
  refused(await per.del(`/api/me/invites/${invite.id}`), 404, 'not_found');
});

/** Logger inn med kode på en ny enhet, slik appen gjør det. */
async function signInWithCode(app, email) {
  assert.equal((await app.anon.post('/api/auth/request-code', { email })).status, 200);
  const code = /\b(\d{6})\b/.exec(app.sent.at(-1).text)[1];
  const client = app.client();
  const verified = await client.post('/api/auth/verify', { email, code });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  return { client, verified };
}

test('invitasjon, åpen registrering: å logge inn med kode gjør ingen til medlem – invitasjonen venter på et ja', async (t) => {
  const { app, kari, per, family, other, base } = await household(t, { SIGNUP_MODE: 'open' });
  // En fremmed kan invitere uten å sende e-post. Per merker ingenting før han logger inn.
  const { invite } = (await kari.post(`${base}/invites`, { email: per.user.email, role: 'owner', sendMail: false })).body;

  // Per logger inn på en ny telefon (eller etter «Logg ut»).
  const { client, verified } = await signInWithCode(app, per.user.email);
  assert.equal(verified.body.isNew, false);
  assert.equal(roleOf(app, family, per), null);
  const me = (await client.get('/api/me')).body;
  assert.deepEqual(me.families, [{ id: other.id, name: 'Familien Olsen', role: 'owner' }]);
  assert.deepEqual(me.invites.map((row) => [row.id, row.family.id, row.role]), [[invite.id, family.id, 'owner']]);
  // Den som inviterte, ser verken navnet eller adressen hans blant medlemmene.
  const members = (await kari.get(base)).body.members;
  assert.equal(members.some((member) => member.userId === per.user.id), false);
  assert.equal(JSON.stringify(members).includes('per@example.no'), false);
  refused(await client.get(base), 404, 'not_found');

  // Først når han sier ja, er han med – med rollen fra invitasjonen.
  const accepted = await client.post(`/api/me/invites/${invite.id}/accept`);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(roleOf(app, family, per), 'owner');
  assert.deepEqual((await client.get('/api/me')).body.invites, []);
});

test('invitasjon, åpen registrering: en ny adresse som logger inn, får spørsmålet – ikke medlemskapet', async (t) => {
  const { app, kari, family, base } = await household(t, { SIGNUP_MODE: 'open' });
  const { invite } = (await kari.post(`${base}/invites`, { email: 'ny@example.no', role: 'editor', sendMail: false })).body;

  const { client, verified } = await signInWithCode(app, 'ny@example.no');
  assert.equal(verified.body.isNew, true);
  const me = (await client.get('/api/me')).body;
  assert.deepEqual(me.families, []);
  assert.deepEqual(me.invites.map((row) => [row.id, row.family.name]), [[invite.id, 'Familien Hansen']]);
  assert.equal(me.canCreateFamily, true);
  assert.equal(count(app, 'memberships', family), 3);
  refused(await client.get(base), 404, 'not_found');

  // Nei takk: invitasjonen er borte, og brukeren står fritt til å lage sin egen minnebok.
  assert.equal((await client.del(`/api/me/invites/${invite.id}`)).status, 204);
  assert.deepEqual((await client.get('/api/me')).body.invites, []);
  assert.equal((await client.post('/api/families', { name: 'Min egen' })).status, 201);
  assert.deepEqual(invitesOf(app, family), []);
});

test('invitasjon: en ventende invitasjon ryddes bort når adressen blir medlem direkte', async (t) => {
  const { app, kari, family, base } = await household(t);
  assert.equal((await kari.post(`${base}/invites`, { email: 'ny@example.no', role: 'viewer', sendMail: false })).status, 201);
  // Adressen får en bruker uten at invitasjonen ble løst inn (f.eks. via en annen familie).
  const ny = app.login('ny@example.no', 'Ny');
  const res = await kari.post(`${base}/invites`, { email: 'ny@example.no', role: 'editor', sendMail: false });
  assert.equal(res.status, 200);
  assert.equal(res.body.member.userId, ny.user.id);
  assert.equal(roleOf(app, family, ny), 'editor');
  assert.deepEqual(invitesOf(app, family), []);
});

test('invitasjon: den som alt har bruker og legges til med en gang, får vite at hen er med – ikke at ingenting skjer', async (t) => {
  const { app, kari, family, base } = await household(t);
  const per = app.login('per@example.no', 'Per');
  const res = await kari.post(`${base}/invites`, { email: 'per@example.no', role: 'viewer' });
  assert.equal(res.status, 200);
  assert.equal(res.body.member.userId, per.user.id);
  assert.equal(res.body.mailSent, true);
  const [mail] = app.sent;
  assert.equal(mail.to, 'per@example.no');
  assert.match(mail.subject, /har lagt deg til i minneboka «/);
  assert.match(mail.text, /forlate minneboka under «Familie» i appen/);
  assert.doesNotMatch(mail.text + mail.html, /Ingenting skjer|se bort fra denne e-posten/);
  assert.equal(roleOf(app, family, per), 'viewer');
});

test('invitasjon: den som allerede er med, kan ikke inviteres på nytt', async (t) => {
  const { app, kari, ola, family, base } = await household(t);
  refused(await kari.post(`${base}/invites`, { email: 'Ola@example.no', role: 'owner' }), 409, 'already_member');
  refused(await kari.post(`${base}/invites`, { email: 'kari@example.no', role: 'viewer' }), 409, 'already_member');
  // Rollen endres ikke bakveien.
  assert.equal(roleOf(app, family, ola), 'editor');
  assert.equal(roleOf(app, family, kari), 'owner');
  assert.equal(count(app, 'memberships', family), 3);
  assert.deepEqual(invitesOf(app, family), []);
  assert.equal(app.sent.length, 0);
});

test('invitasjon: en adresse som alt er invitert, får invitasjonen rettet – uten ny e-post', async (t) => {
  const { app, kari, family, base } = await household(t);
  const first = await kari.post(`${base}/invites`, { email: 'tante@example.no', name: 'Tante', role: 'viewer' });
  assert.equal(first.status, 201);
  assert.equal(app.sent.length, 1);
  app.clock.advance(HOUR);

  const second = await kari.post(`${base}/invites`, { email: 'TANTE@example.no', role: 'editor' });
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, { invite: { ...first.body.invite, role: 'editor' }, mailSent: false });
  assert.equal(app.sent.length, 1);

  const third = await kari.post(`${base}/invites`, { email: 'tante@example.no', name: 'Tante Liv', role: 'owner', sendMail: true });
  assert.equal(third.status, 200);
  assert.deepEqual(third.body, { invite: { ...first.body.invite, role: 'owner', name: 'Tante Liv' }, mailSent: true });
  assert.equal(app.sent.length, 2);

  const fourth = await kari.post(`${base}/invites`, { email: 'tante@example.no', name: '', role: 'viewer', sendMail: false });
  assert.deepEqual(fourth.body, { invite: { ...first.body.invite, role: 'viewer', name: '' }, mailSent: false });
  assert.equal(app.sent.length, 2);
  assert.equal(invitesOf(app, family).length, 1);
});

test('invitasjon: adresse, rolle og navn kontrolleres', async (t) => {
  const { app, kari, family, base } = await household(t);
  invalid(await kari.post(`${base}/invites`, { role: 'viewer' }), 'email');
  invalid(await kari.post(`${base}/invites`, { email: 'tull', role: 'viewer' }), 'email');
  invalid(await kari.post(`${base}/invites`, { email: 'tante@example', role: 'viewer' }), 'email');
  invalid(await kari.post(`${base}/invites`, { email: 'Tante <tante@example.no>', role: 'viewer' }), 'email');
  invalid(await kari.post(`${base}/invites`, { email: ['tante@example.no'], role: 'viewer' }), 'email');
  invalid(await kari.post(`${base}/invites`, { email: 'tante@example.no' }), 'role');
  invalid(await kari.post(`${base}/invites`, { email: 'tante@example.no', role: 'admin' }), 'role');
  invalid(await kari.post(`${base}/invites`, { email: 'tante@example.no', role: 'viewer', name: 'a'.repeat(61) }), 'name');
  invalid(await kari.post(`${base}/invites`, { email: 'tante@example.no', role: 'viewer', name: 7 }), 'name');
  invalid(await kari.post(`${base}/invites`, { email: 'tante@example.no', role: 'viewer', sendMail: 'ja' }), 'sendMail');
  assert.deepEqual(invitesOf(app, family), []);
  assert.equal(app.sent.length, 0);
});

test('invitasjon: bare eiere kan invitere', async (t) => {
  const { app, kari, ola, bestemor, per, family, other, base, otherBase } = await household(t);
  const body = { email: 'tante@example.no', role: 'viewer' };
  refused(await ola.post(`${base}/invites`, body), 403, 'forbidden');
  refused(await bestemor.post(`${base}/invites`, body), 403, 'forbidden');
  refused(await per.post(`${base}/invites`, body), 404, 'not_found');
  refused(await kari.post(`${otherBase}/invites`, body), 404, 'not_found');
  refused(await app.anon.post(`${base}/invites`, body), 401, 'unauthorized');
  // En bidragsyter kan heller ikke gjøre seg selv eller andre til eier denne veien.
  refused(await ola.post(`${base}/invites`, { email: 'per@example.no', role: 'owner' }), 403, 'forbidden');
  assert.deepEqual(invitesOf(app, family), []);
  assert.deepEqual(invitesOf(app, other), []);
  assert.equal(roleOf(app, family, per), null);
  assert.equal(app.sent.length, 0);
});

test('invitasjon: samme adresse kan være invitert til to familier, hver for seg', async (t) => {
  const { app, kari, per, family, other, base, otherBase } = await household(t);
  const here = await kari.post(`${base}/invites`, { email: 'tante@example.no', name: 'Tante', role: 'viewer', sendMail: false });
  const there = await per.post(`${otherBase}/invites`, { email: 'tante@example.no', name: 'Liv', role: 'owner', sendMail: false });
  assert.equal(here.status, 201);
  assert.equal(there.status, 201);
  assert.notEqual(here.body.invite.id, there.body.invite.id);
  assert.equal(there.body.invite.invitedBy, 'Per');

  assert.deepEqual((await kari.get(base)).body.invites, [here.body.invite]);
  assert.deepEqual((await per.get(otherBase)).body.invites, [there.body.invite]);
  assert.deepEqual(invitesOf(app, family).map((row) => row.role), ['viewer']);
  assert.deepEqual(invitesOf(app, other).map((row) => row.role), ['owner']);
});

test('invitasjon: høyst 30 kan vente samtidig', async (t) => {
  const { app, kari, per, family, base } = await household(t);
  for (let i = 1; i <= 30; i += 1) {
    const res = await kari.post(`${base}/invites`, { email: `gjest${i}@example.no`, role: 'viewer', sendMail: false });
    assert.equal(res.status, 201);
  }
  refused(await kari.post(`${base}/invites`, { email: 'gjest31@example.no', role: 'viewer', sendMail: false }), 409, 'limit_reached');
  assert.equal(count(app, 'invites', family), 30);

  // Å rette en som alt venter, og å legge til en som alt har bruker, trenger ingen ny plass.
  assert.equal((await kari.post(`${base}/invites`, { email: 'gjest7@example.no', role: 'editor', sendMail: false })).status, 200);
  assert.equal((await kari.post(`${base}/invites`, { email: per.user.email, role: 'viewer', sendMail: false })).status, 200);

  const [first] = invitesOf(app, family);
  assert.equal((await kari.del(`${base}/invites/${first.id}`)).status, 204);
  assert.equal((await kari.post(`${base}/invites`, { email: 'gjest31@example.no', role: 'viewer', sendMail: false })).status, 201);
  assert.equal(app.sent.length, 0);
});

test('invitasjon: høyst 20 e-poster per familie i døgnet – invitasjonen lagres likevel', async (t) => {
  const { app, kari, per, family, base, otherBase } = await household(t);
  const warnings = captureLog(app, 'warn');
  for (let i = 1; i <= 20; i += 1) {
    const res = await kari.post(`${base}/invites`, { email: `gjest${i}@example.no`, role: 'viewer' });
    assert.deepEqual([res.status, res.body.mailSent], [201, true]);
  }
  assert.equal(app.sent.length, 20);
  assert.deepEqual(warnings, []);

  const over = await kari.post(`${base}/invites`, { email: 'gjest21@example.no', role: 'viewer' });
  assert.deepEqual([over.status, over.body.mailSent], [201, false]);
  assert.equal(over.body.invite.email, 'gjest21@example.no');
  assert.equal(count(app, 'invites', family), 21);
  assert.equal(app.sent.length, 20);
  // Heller ikke når det bes uttrykkelig om ny e-post, eller når mottakeren alt har bruker.
  const again = await kari.post(`${base}/invites`, { email: 'gjest1@example.no', role: 'viewer', sendMail: true });
  assert.deepEqual([again.status, again.body.mailSent], [200, false]);
  const direct = await kari.post(`${base}/invites`, { email: per.user.email, role: 'viewer' });
  assert.deepEqual([direct.status, direct.body.mailSent], [200, false]);
  assert.equal(app.sent.length, 20);
  assert.equal(warnings.length, 3);
  assert.ok(warnings.every((line) => !/gjest\d+@|per@/.test(line)), 'hele adresser skal ikke i loggen');

  // Grensa gjelder familien, ikke hele tjeneren.
  const elsewhere = await per.post(`${otherBase}/invites`, { email: 'onkel@example.no', role: 'viewer' });
  assert.deepEqual([elsewhere.status, elsewhere.body.mailSent], [201, true]);

  // Et døgn senere er det plass igjen.
  app.clock.advance(DAY + MINUTE);
  const nextDay = await kari.post(`${base}/invites`, { email: 'gjest22@example.no', role: 'viewer' });
  assert.deepEqual([nextDay.status, nextDay.body.mailSent], [201, true]);
  assert.equal(app.sent.length, 22);
});

test('invitasjon: høyst 30 e-poster per avsender i døgnet – også om minneboka slettes og lages på nytt', async (t) => {
  const { app, kari, family } = await household(t, { OWNER_EMAILS: 'kari@example.no' });
  const warnings = captureLog(app, 'warn');
  const second = app.seedFamily(kari, 'Familien Hansen 2');
  const invite = (familyId, i) => kari.post(`/api/families/${familyId}/invites`, { email: `gjest${i}@example.no`, role: 'viewer' });
  for (let i = 0; i < 20; i += 1) assert.equal((await invite(family.id, i)).body.mailSent, true);
  for (let i = 20; i < 30; i += 1) assert.equal((await invite(second.id, i)).body.mailSent, true);
  assert.equal(app.sent.length, 30);

  // En ny minnebok begynner ikke på nytt.
  assert.equal((await kari.del(`/api/families/${second.id}`, { json: { confirmName: 'Familien Hansen 2' } })).status, 204);
  const created = await kari.post('/api/families', { name: 'Ny start' });
  assert.equal(created.status, 201);
  const over = await invite(created.body.family.id, 30);
  assert.deepEqual([over.status, over.body.mailSent], [201, false]);
  assert.equal(app.sent.length, 30);
  assert.equal(warnings.length, 1);

  // Andre avsendere rammes ikke, og neste døgn er det plass igjen.
  const ola = app.login('ola@example.no');
  app.addMember(created.body.family, ola, 'owner');
  assert.equal((await ola.post(`/api/families/${created.body.family.id}/invites`, { email: 'onkel@example.no', role: 'viewer' })).body.mailSent, true);
  app.clock.advance(DAY + MINUTE);
  assert.equal((await invite(created.body.family.id, 31)).body.mailSent, true);
});

test('invitasjon: teller med i MAIL_DAILY_CAP, og tar aldri den delen som er holdt av til innlogging', async (t) => {
  // 5 i døgnet: 4 for hvem som helst, 1 bare for engangskoder til dem som har konto.
  const { app, kari, base } = await household(t, { MAIL_DAILY_CAP: '5' });
  const errors = captureLog(app, 'error');
  for (let i = 0; i < 4; i += 1) {
    assert.equal((await kari.post(`${base}/invites`, { email: `gjest${i}@example.no`, role: 'viewer' })).body.mailSent, true);
  }
  const over = await kari.post(`${base}/invites`, { email: 'gjest4@example.no', role: 'viewer' });
  assert.deepEqual([over.status, over.body.mailSent], [201, false]);
  assert.equal(app.sent.length, 4);
  assert.equal(errors.length, 1);
  assert.ok(errors[0].includes('MAIL_DAILY_CAP') && !errors[0].includes('gjest4@example.no'));

  // Kari kan likevel logge inn på en ny enhet.
  assert.equal((await app.anon.post('/api/auth/request-code', { email: 'kari@example.no' })).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(app.sent.at(-1).to, 'kari@example.no');
});

test('invitasjon: høyst 3 e-poster til samme adresse i døgnet, uansett hvilken familie som sender', async (t) => {
  const { app, kari, per, family, other, base, otherBase } = await household(t);
  const body = { email: 'tante@example.no', role: 'viewer', sendMail: true };
  assert.deepEqual((await kari.post(`${base}/invites`, body)).body.mailSent, true);
  assert.deepEqual((await kari.post(`${base}/invites`, body)).body.mailSent, true);
  const third = await per.post(`${otherBase}/invites`, { ...body, email: 'Tante@Example.no' });
  assert.deepEqual([third.status, third.body.mailSent], [201, true]);
  assert.equal(app.sent.length, 3);

  // Fjerde gang – fra den ene familien eller den andre, eller fra en helt ny – sendes ingenting.
  assert.deepEqual((await kari.post(`${base}/invites`, body)).body.mailSent, false);
  assert.deepEqual((await per.post(`${otherBase}/invites`, body)).body.mailSent, false);
  const siri = app.login('siri@example.no', 'Siri');
  const third_family = app.seedFamily(siri, 'Familien Berg');
  const fresh = await siri.post(`/api/families/${third_family.id}/invites`, body);
  assert.deepEqual([fresh.status, fresh.body.mailSent], [201, false]);
  assert.equal(app.sent.length, 3);
  assert.deepEqual([count(app, 'invites', family), count(app, 'invites', other), count(app, 'invites', third_family)], [1, 1, 1]);

  // Andre mottakere rammes ikke.
  assert.equal((await kari.post(`${base}/invites`, { ...body, email: 'onkel@example.no' })).body.mailSent, true);

  app.clock.advance(DAY + MINUTE);
  assert.deepEqual((await siri.post(`/api/families/${third_family.id}/invites`, body)).body.mailSent, true);
  assert.equal(app.sent.length, 5);
});

test('invitasjon: svikter e-postleverandøren, står invitasjonen – og loggen får bare en maskert adresse', async (t) => {
  const { app, kari, per, family, base } = await household(t);
  const warnings = captureLog(app, 'warn');

  app.mail.failNext = new Error('550 5.1.1 <tante@example.no>: mottakeren tante@example.no finnes ikke');
  const invited = await kari.post(`${base}/invites`, { email: 'tante@example.no', role: 'viewer' });
  assert.equal(invited.status, 201);
  assert.equal(invited.body.mailSent, false);
  assert.equal(invited.body.invite.email, 'tante@example.no');
  assert.equal(count(app, 'invites', family), 1);

  app.mail.failNext = new Error('tidsavbrudd');
  const added = await kari.post(`${base}/invites`, { email: per.user.email, role: 'editor' });
  assert.equal(added.status, 200);
  assert.equal(added.body.mailSent, false);
  assert.equal(roleOf(app, family, per), 'editor');

  assert.equal(app.sent.length, 0);
  assert.equal(warnings.length, 2);
  assert.ok(warnings[0].includes('ta•••@example.no') && warnings[0].includes('550 5.1.1'));
  assert.ok(warnings[1].includes('pe•••@example.no') && warnings[1].includes('tidsavbrudd'));
  assert.ok(warnings.every((line) => !line.includes('tante@example.no') && !line.includes('per@example.no')));

  // Neste forsøk går gjennom som vanlig.
  const retry = await kari.post(`${base}/invites`, { email: 'tante@example.no', role: 'viewer', sendMail: true });
  assert.deepEqual([retry.status, retry.body.mailSent], [200, true]);
  assert.deepEqual(app.sent.map((mail) => mail.to), ['tante@example.no']);
});

test('invitasjon: eieren kan trekke den tilbake', async (t) => {
  const { app, kari, family, base } = await household(t);
  const { invite } = (await kari.post(`${base}/invites`, { email: 'tante@example.no', role: 'viewer', sendMail: false })).body;
  const res = await kari.del(`${base}/invites/${invite.id}`);
  assert.equal(res.status, 204);
  assert.deepEqual(invitesOf(app, family), []);
  assert.deepEqual((await kari.get(base)).body.invites, []);
  refused(await kari.del(`${base}/invites/${invite.id}`), 404, 'not_found');
  refused(await kari.del(`${base}/invites/${newId()}`), 404, 'not_found');
  refused(await kari.del(`${base}/invites/tull`), 404, 'not_found');
});

test('invitasjon: bare eiere kan trekke tilbake, og bare i sin egen familie', async (t) => {
  const { app, kari, ola, bestemor, per, family, other, base, otherBase } = await household(t);
  const tante = app.login('tante@example.no', 'Tante');
  app.addMember(family, tante, 'viewer');
  app.addMember(other, tante, 'owner');
  const here = (await kari.post(`${base}/invites`, { email: 'gjest@example.no', role: 'viewer', sendMail: false })).body.invite;
  const there = (await per.post(`${otherBase}/invites`, { email: 'gjest@example.no', role: 'viewer', sendMail: false })).body.invite;

  refused(await ola.del(`${base}/invites/${here.id}`), 403, 'forbidden');
  refused(await bestemor.del(`${base}/invites/${here.id}`), 403, 'forbidden');
  refused(await per.del(`${base}/invites/${here.id}`), 404, 'not_found');
  refused(await app.anon.del(`${base}/invites/${here.id}`), 401, 'unauthorized');
  // En ID fra en annen familie finnes ikke her – heller ikke for en som er eier der ID-en hører hjemme.
  refused(await per.del(`${otherBase}/invites/${here.id}`), 404, 'not_found');
  refused(await tante.del(`${otherBase}/invites/${here.id}`), 404, 'not_found');
  refused(await kari.del(`${base}/invites/${there.id}`), 404, 'not_found');
  refused(await kari.del(`${otherBase}/invites/${there.id}`), 404, 'not_found');
  refused(await tante.del(`${base}/invites/${there.id}`), 403, 'forbidden');

  assert.deepEqual(invitesOf(app, family).map((row) => row.id), [here.id]);
  assert.deepEqual(invitesOf(app, other).map((row) => row.id), [there.id]);
});

// ---------- Rollen kontrolleres på nytt når endringen skjer ----------

test('en eier som mister rollen mens forespørselen er underveis, får ikke gjennomført den', async (t) => {
  const { app, kari, ola, bestemor, family, base } = await household(t);
  app.db.run("UPDATE memberships SET role = 'owner' WHERE family_id = ? AND user_id = ?", family.id, bestemor.user.id);
  const removed = captureRemoveFamily(app);
  const demote = () =>
    app.db.run("UPDATE memberships SET role = 'viewer' WHERE family_id = ? AND user_id = ?", family.id, kari.user.id);
  const restore = () =>
    app.db.run("UPDATE memberships SET role = 'owner' WHERE family_id = ? AND user_id = ?", family.id, kari.user.id);

  const attempts = [
    ['PATCH', `${base}/members/${ola.user.id}`, { role: 'owner' }],
    ['POST', `${base}/invites`, { email: 'tante@example.no', role: 'owner' }],
    ['PATCH', base, { name: 'Karis minnebok' }],
    ['DELETE', base, { confirmName: 'Familien Hansen' }],
  ];
  for (const [method, path, payload] of attempts) {
    const res = await sendSlowly(app, kari, method, path, payload, demote);
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.equal(res.body.error.code, 'forbidden');
    restore();
  }
  // Og er hun helt ute av familien, finnes den ikke for henne.
  const gone = await sendSlowly(app, kari, 'DELETE', base, { confirmName: 'Familien Hansen' }, () =>
    app.db.run('DELETE FROM memberships WHERE family_id = ? AND user_id = ?', family.id, kari.user.id),
  );
  assert.equal(gone.status, 404);

  assert.equal(roleOf(app, family, ola), 'editor');
  assert.deepEqual(invitesOf(app, family), []);
  assert.equal(app.db.get('SELECT name FROM families WHERE id = ?', family.id).name, 'Familien Hansen');
  assert.deepEqual(removed, []);
  assert.equal(app.sent.length, 0);

  // Uten at noe endres underveis, går den samme forespørselen gjennom.
  app.addMember(family, kari, 'owner');
  const fine = await sendSlowly(app, kari, 'PATCH', `${base}/members/${ola.user.id}`, { role: 'owner' }, () => {});
  assert.equal(fine.status, 200);
  assert.equal(roleOf(app, family, ola), 'owner');
});

test('en bidragsyter som mister rollen mens forespørselen er underveis, får ikke lagret noe', async (t) => {
  const { app, kari, ola, family, base } = await household(t);
  const emma = app.seedChild(family, { name: 'Emma' });
  const existing = newId();
  const created = await ola.put(`${base}/entries/${existing}`, { type: 'quote', date: '2026-06-01', text: 'Fra før' });
  assert.equal(created.status, 201);
  const mid = await uploadMedia(ola, base);
  const book = newId();
  assert.equal((await ola.put(`${base}/books/${book}`, { doc: newDoc({ title: 'Fra før', year: 2026 }), baseVersion: 0 })).status, 201);
  const before = {
    entries: app.db.all('SELECT * FROM entries ORDER BY id'),
    children: app.db.all('SELECT * FROM children ORDER BY id'),
    media: app.db.all('SELECT * FROM media ORDER BY id'),
    books: app.db.all('SELECT * FROM books ORDER BY id'),
  };
  const setRole = (role) =>
    app.db.run('UPDATE memberships SET role = ? WHERE family_id = ? AND user_id = ?', role, family.id, ola.user.id);
  const image = fakeJpeg(480, 360, 5000);

  const attempts = [
    ['PUT', `${base}/entries/${newId()}`, { type: 'quote', date: '2026-06-01', text: 'Nytt' }],
    ['PUT', `${base}/entries/${existing}`, { type: 'quote', date: '2026-06-01', text: 'Endret', baseUpdatedAt: created.body.entry.updatedAt }],
    ['POST', `${base}/children`, { name: 'Noah' }],
    ['PATCH', `${base}/children/${emma.id}`, { name: 'Endret', archived: true }],
    ['PUT', `${base}/media/${newId()}/thumb`, image, 'image/jpeg'],
    ['PUT', `${base}/media/${mid}/thumb`, image, 'image/jpeg'],
    ['PUT', `${base}/books/${newId()}`, { doc: newDoc({ title: 'Ny bok', year: 2026 }), baseVersion: 0 }],
    ['PUT', `${base}/books/${book}`, { doc: newDoc({ title: 'Overskrevet', year: 2026 }), baseVersion: 1 }],
  ];
  for (const [method, path, payload, type] of attempts) {
    // Gjort til leser underveis: avslag, som for enhver leser.
    const demoted = await sendSlowly(app, ola, method, path, payload, () => setRole('viewer'), type);
    assert.equal(demoted.status, 403, `${method} ${path}`);
    assert.equal(demoted.body.error.code, 'forbidden');
    setRole('editor');
    // Fjernet fra familien underveis: da finnes den ikke.
    const removed = await sendSlowly(app, ola, method, path, payload, () => {
      app.db.run('DELETE FROM memberships WHERE family_id = ? AND user_id = ?', family.id, ola.user.id);
    }, type);
    assert.equal(removed.status, 404, `${method} ${path}`);
    app.addMember(family, ola, 'editor');
  }

  assert.deepEqual(app.db.all('SELECT * FROM entries ORDER BY id'), before.entries);
  assert.deepEqual(app.db.all('SELECT * FROM children ORDER BY id'), before.children);
  assert.deepEqual(app.db.all('SELECT * FROM media ORDER BY id'), before.media);
  assert.deepEqual(app.db.all('SELECT * FROM books ORDER BY id'), before.books);
  assert.deepEqual((await kari.get(`${base}/media/${mid}/thumb`)).buffer, fakeJpeg());

  // Uten at noe endres underveis, går de samme forespørslene gjennom.
  for (const [method, path, payload, type] of attempts) {
    const fine = await sendSlowly(app, ola, method, path, payload, () => {}, type);
    assert.ok(fine.status === 200 || fine.status === 201, `${method} ${path}: ${JSON.stringify(fine.body)}`);
  }
  assert.equal(count(app, 'entries', family), 2);
  assert.equal(count(app, 'children', family), 2);
  assert.equal(count(app, 'media', family), 2);
  assert.equal(count(app, 'books', family), 2);
  assert.equal(app.db.get('SELECT title FROM books WHERE id = ?', book).title, 'Overskrevet');
  assert.deepEqual((await kari.get(`${base}/media/${mid}/thumb`)).buffer, image);
});

test('en bok som er underveis mens familien slettes, gir 404 – ikke en feil hos oss', async (t) => {
  const { app, ola, family, base } = await household(t);
  const errors = captureLog(app, 'error');
  const res = await sendSlowly(app, ola, 'PUT', `${base}/books/${newId()}`, { doc: newDoc({ year: 2026 }), baseVersion: 0 }, () => {
    app.db.run('DELETE FROM families WHERE id = ?', family.id);
  });
  assert.equal(res.status, 404);
  assert.deepEqual(errors, []);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM books').n, 0);
});
