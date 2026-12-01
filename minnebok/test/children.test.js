// Barneprofilene: hvem som får opprette, endre og slette dem, at alt som sendes inn
// kontrolleres, at profilbildet bare kan være familiens eget bilde – og at ingenting kan
// leses eller endres på tvers av familier.

import test from 'node:test';
import assert from 'node:assert/strict';
import { isUuid, newId } from '../shared/ids.js';
import { DAY, fakeJpeg, MINUTE, startApp, T0 } from './helpers.js';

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
  const ola = app.login('ola@example.no', 'Ola');
  app.addMember(family, ola, 'editor');
  const bestemor = app.login('bestemor@example.no', 'Bestemor');
  app.addMember(family, bestemor, 'viewer');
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

async function created(res) {
  const response = await res;
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.child;
}

const SIZES = { thumb: [480, 360], medium: [1600, 1200], full: [4032, 3024] };

/** Laster opp et bilde i de oppgitte størrelsene og returnerer ID-en. */
async function uploadMedia(client, base, variants = ['thumb', 'medium', 'full']) {
  const id = newId();
  for (const variant of variants) {
    const res = await client.upload(`${base}/media/${id}/${variant}`, fakeJpeg(...SIZES[variant], 1024));
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  return id;
}

const rowOf = (app, id) => app.db.get('SELECT * FROM children WHERE id = ?', id);
const childrenOf = (app, family) => app.db.get('SELECT COUNT(*) AS n FROM children WHERE family_id = ?', family.id).n;

// ---------- Opprette ----------

test('nytt barn: får navn, fødselsdato, første ledige farge og havner sist', async (t) => {
  const { app, kari, ola, family, base } = await household(t);

  const res = await ola.post(`${base}/children`, { name: '  Emma   Sofie ', birthdate: '2023-03-15' });
  assert.equal(res.status, 201);
  const emma = res.body.child;
  assert.ok(isUuid(emma.id));
  assert.deepEqual(res.body, {
    child: {
      id: emma.id, name: 'Emma Sofie', birthdate: '2023-03-15', color: 'c1',
      avatarMediaId: null, archived: false, sort: 0, createdAt: iso(T0),
    },
  });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(rowOf(app, emma.id).family_id, family.id);

  app.clock.advance(MINUTE);
  // Uten fødselsdato, og med tom eller null fødselsdato: da mangler den bare.
  const noah = await created(kari.post(`${base}/children`, { name: 'Noah' }));
  assert.deepEqual(
    { birthdate: noah.birthdate, color: noah.color, sort: noah.sort, createdAt: noah.createdAt },
    { birthdate: null, color: 'c2', sort: 1, createdAt: iso(T0 + MINUTE) },
  );
  const liv = await created(kari.post(`${base}/children`, { name: 'Liv', birthdate: '', color: null }));
  assert.deepEqual([liv.birthdate, liv.color, liv.sort], [null, 'c3', 2]);
  const ask = await created(kari.post(`${base}/children`, { name: 'Ask', birthdate: null, color: 'c7' }));
  assert.deepEqual([ask.birthdate, ask.color, ask.sort], [null, 'c7', 3]);

  const list = await kari.get(`${base}/children`);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body, { children: [emma, noah, liv, ask] });
});

test('nytt barn: felter som ikke hører hjemme ved opprettelse, har ingen virkning', async (t) => {
  const { app, kari, other, base } = await household(t);
  const foreign = app.seedChild(other, { name: 'Fremmed' });
  const child = await created(kari.post(`${base}/children`, {
    name: 'Emma', id: foreign.id, familyId: other.id, family_id: other.id, archived: true, sort: 99,
    avatarMediaId: newId(), createdAt: '2000-01-01T00:00:00.000Z', __proto__: { name: 'Hacket' },
  }));
  assert.notEqual(child.id, foreign.id);
  assert.deepEqual(
    { name: child.name, archived: child.archived, sort: child.sort, avatarMediaId: child.avatarMediaId, createdAt: child.createdAt },
    { name: 'Emma', archived: false, sort: 0, avatarMediaId: null, createdAt: iso(T0) },
  );
  assert.equal(childrenOf(app, other), 1);
  assert.equal(rowOf(app, foreign.id).name, 'Fremmed');
});

test('nytt barn: fargen er den første ingen andre barn i familien bruker – arkiverte teller med', async (t) => {
  const { app, kari, per, other, base, otherBase } = await household(t);
  // Den andre familiens farger angår ikke denne.
  app.seedChild(other, { color: 'c1' });
  app.seedChild(other, { color: 'c2' });

  const first = await created(kari.post(`${base}/children`, { name: 'Første', color: 'c2' }));
  assert.equal(first.color, 'c2');
  const second = await created(kari.post(`${base}/children`, { name: 'Andre' }));
  assert.equal(second.color, 'c1');
  // Et arkivert barn vises fortsatt på minnene sine, og beholder fargen for seg selv.
  assert.equal((await kari.patch(`${base}/children/${second.id}`, { archived: true })).status, 200);
  const third = await created(kari.post(`${base}/children`, { name: 'Tredje' }));
  assert.equal(third.color, 'c3');

  // Når alle åtte er i bruk, begynner vi forfra.
  for (const color of ['c4', 'c5', 'c6', 'c7', 'c8']) {
    assert.equal((await created(kari.post(`${base}/children`, { name: `Barn ${color}` }))).color, color);
  }
  assert.equal((await created(kari.post(`${base}/children`, { name: 'Niende' }))).color, 'c1');
  // Samme farge kan velges for flere når det bes om det.
  assert.equal((await created(kari.post(`${base}/children`, { name: 'Tiende', color: 'c8' }))).color, 'c8');
  assert.equal((await created(per.post(`${otherBase}/children`, { name: 'Hos Olsen' }))).color, 'c3');
});

test('nytt barn: navn, fødselsdato og farge kontrolleres', async (t) => {
  const { app, kari, family, base } = await household(t);
  const post = (body) => kari.post(`${base}/children`, body);

  invalid(await post({}), 'name');
  invalid(await post({ name: '' }), 'name');
  invalid(await post({ name: '   ' }), 'name');
  invalid(await post({ name: null }), 'name');
  invalid(await post({ name: 7 }), 'name');
  invalid(await post({ name: ['Emma'] }), 'name');
  invalid(await post({ name: { toString: 'Emma' } }), 'name');
  invalid(await post({ name: 'a'.repeat(41) }), 'name');
  // Bare usynlige tegn er ikke et navn.
  invalid(await post({ name: '\u0000\u0007‮' }), 'name');

  invalid(await post({ name: 'Emma', birthdate: '15.03.2023' }), 'birthdate');
  invalid(await post({ name: 'Emma', birthdate: '2023-02-30' }), 'birthdate');
  invalid(await post({ name: 'Emma', birthdate: '1899-12-31' }), 'birthdate');
  invalid(await post({ name: 'Emma', birthdate: 20230315 }), 'birthdate');
  invalid(await post({ name: 'Emma', birthdate: ['2023-03-15'] }), 'birthdate');
  invalid(await post({ name: 'Emma', birthdate: '2023-03-15T00:00:00Z' }), 'birthdate');
  // Klokka er 15. juni 2026 kl. 10 UTC. I morgen går (tidssoner), i overmorgen ikke.
  invalid(await post({ name: 'Emma', birthdate: '2026-06-17' }), 'birthdate');
  invalid(await post({ name: 'Emma', birthdate: '2126-01-01' }), 'birthdate');

  invalid(await post({ name: 'Emma', color: 'c9' }), 'color');
  invalid(await post({ name: 'Emma', color: 'c0' }), 'color');
  invalid(await post({ name: 'Emma', color: '#ff0000' }), 'color');
  invalid(await post({ name: 'Emma', color: 1 }), 'color');
  invalid(await post({ name: 'Emma', color: ['c1'] }), 'color');
  invalid(await post({ name: 'Emma', color: 'C1' }), 'color');

  // Innholdet må være et JSON-objekt.
  refused(await kari.call('POST', `${base}/children`, { json: ['Emma'] }), 400, 'invalid');
  refused(await kari.call('POST', `${base}/children`, { json: 'Emma' }), 400, 'invalid');
  refused(await kari.call('POST', `${base}/children`, { bytes: Buffer.from('{"name":'), type: 'application/json' }), 400, 'invalid');
  const form = await kari.call('POST', `${base}/children`, { bytes: Buffer.from('name=Emma'), type: 'application/x-www-form-urlencoded' });
  assert.equal(form.status, 415);
  const huge = await post({ name: 'Emma', filler: 'x'.repeat(300 * 1024) });
  refused(huge, 413, 'too_large');
  assert.equal(childrenOf(app, family), 0);

  // På grensa går det bra.
  const ok = await created(post({ name: 'a'.repeat(40), birthdate: '2026-06-16', color: 'c8' }));
  assert.equal(ok.birthdate, '2026-06-16');
  assert.equal((await created(post({ name: 'Oldemor', birthdate: '1900-01-01' }))).birthdate, '1900-01-01');
});

test('nytt barn: navnet ryddes for usynlige tegn, og tekst som ligner kode er bare tekst', async (t) => {
  const { app, kari, family, base } = await household(t);
  const tidy = await created(kari.post(`${base}/children`, { name: 'Em\u0000ma‮\tSofie\nHansen' }));
  assert.equal(tidy.name, 'Emma Sofie Hansen');

  const sql = "Robert'); DROP TABLE children;--";
  const bobby = await created(kari.post(`${base}/children`, { name: sql }));
  assert.equal(bobby.name, sql);
  const html = await created(kari.post(`${base}/children`, { name: '<img src=x onerror=alert(1)>' }));
  assert.equal(html.name, '<img src=x onerror=alert(1)>');
  const wild = await created(kari.post(`${base}/children`, { name: '%_%' }));
  assert.equal(wild.name, '%_%');
  assert.equal(childrenOf(app, family), 4);
  assert.deepEqual((await kari.get(`${base}/children`)).body.children.map((child) => child.name), [
    'Emma Sofie Hansen', sql, '<img src=x onerror=alert(1)>', '%_%',
  ]);
});

test('nytt barn: høyst 20 i en minnebok – arkiverte teller med, andre familier ikke', async (t) => {
  const { app, kari, per, family, other, base, otherBase } = await household(t);
  const ids = [];
  for (let i = 1; i <= 20; i += 1) ids.push((await created(kari.post(`${base}/children`, { name: `Barn ${i}` }))).id);
  assert.equal((await kari.patch(`${base}/children/${ids[0]}`, { archived: true })).status, 200);
  refused(await kari.post(`${base}/children`, { name: 'Barn 21' }), 409, 'limit_reached');
  assert.equal(childrenOf(app, family), 20);

  assert.equal((await per.post(`${otherBase}/children`, { name: 'Hos Olsen' })).status, 201);
  assert.equal(childrenOf(app, other), 1);

  // Når et barn slettes, blir det plass igjen – og det nye havner fortsatt sist.
  assert.equal((await kari.del(`${base}/children/${ids[5]}`)).status, 204);
  const late = await created(kari.post(`${base}/children`, { name: 'Barn 21' }));
  assert.equal(late.sort, 20);
  const list = (await kari.get(`${base}/children`)).body.children;
  assert.equal(list.length, 20);
  assert.equal(list.at(-1).id, late.id);
});

// ---------- Roller ----------

test('roller: alle medlemmer ser barna, bidragsytere og eiere kan opprette og endre, bare eiere kan slette', async (t) => {
  const { app, kari, ola, bestemor, per, family, base } = await household(t);
  const emma = app.seedChild(family, { name: 'Emma' });
  const one = `${base}/children/${emma.id}`;

  // Ikke innlogget: 401. Innlogget, men ikke medlem: familien finnes ikke.
  refused(await app.anon.get(`${base}/children`), 401, 'unauthorized');
  refused(await app.anon.post(`${base}/children`, { name: 'Noah' }), 401, 'unauthorized');
  refused(await app.anon.patch(one, { name: 'Noah' }), 401, 'unauthorized');
  refused(await app.anon.del(one), 401, 'unauthorized');
  refused(await per.get(`${base}/children`), 404, 'not_found');
  refused(await per.post(`${base}/children`, { name: 'Noah' }), 404, 'not_found');
  refused(await per.patch(one, { name: 'Noah' }), 404, 'not_found');
  refused(await per.del(one), 404, 'not_found');

  // Leser: ser, men endrer ikke.
  assert.deepEqual((await bestemor.get(`${base}/children`)).body.children.map((child) => child.id), [emma.id]);
  refused(await bestemor.post(`${base}/children`, { name: 'Noah' }), 403, 'forbidden');
  refused(await bestemor.patch(one, { name: 'Noah' }), 403, 'forbidden');
  refused(await bestemor.patch(one, { archived: true }), 403, 'forbidden');
  refused(await bestemor.del(one), 403, 'forbidden');
  // Avslaget kommer før innholdet vurderes: det røper ikke hva som ellers ville vært gyldig.
  refused(await bestemor.post(`${base}/children`, {}), 403, 'forbidden');
  refused(await bestemor.patch(`${base}/children/${newId()}`, { name: 'Noah' }), 403, 'forbidden');
  assert.equal(childrenOf(app, family), 1);
  assert.equal(rowOf(app, emma.id).name, 'Emma');
  assert.equal(rowOf(app, emma.id).archived_at, null);

  // Bidragsyter: ser, oppretter og endrer – men sletter ikke.
  assert.equal((await ola.get(`${base}/children`)).status, 200);
  const noah = await created(ola.post(`${base}/children`, { name: 'Noah' }));
  assert.equal((await ola.patch(one, { name: 'Emma Sofie' })).status, 200);
  refused(await ola.del(one), 403, 'forbidden');
  refused(await ola.del(`${base}/children/${noah.id}`), 403, 'forbidden');
  assert.equal(childrenOf(app, family), 2);

  // Eier: alt.
  assert.equal((await kari.get(`${base}/children`)).status, 200);
  assert.equal((await kari.post(`${base}/children`, { name: 'Liv' })).status, 201);
  assert.equal((await kari.patch(one, { name: 'Emma' })).status, 200);
  assert.equal((await kari.del(one)).status, 204);
  assert.equal(rowOf(app, emma.id), undefined);
  assert.equal(childrenOf(app, family), 2);
});

// ---------- Endre ----------

test('endre barn: bare feltene som sendes, endres', async (t) => {
  const { app, kari, ola, family, base } = await household(t);
  const emma = app.seedChild(family, { name: 'Emma', birthdate: '2023-03-15', color: 'c1' });
  const one = `${base}/children/${emma.id}`;
  const expected = {
    id: emma.id, name: 'Emma', birthdate: '2023-03-15', color: 'c1',
    avatarMediaId: null, archived: false, sort: 0, createdAt: iso(T0),
  };
  app.clock.advance(MINUTE);

  // Ingenting å endre: profilen kommer tilbake som den er.
  const nothing = await ola.patch(one, {});
  assert.equal(nothing.status, 200);
  assert.deepEqual(nothing.body, { child: expected });
  assert.deepEqual((await ola.patch(one, { ukjent: 'felt', id: newId() })).body, { child: expected });
  assert.equal(rowOf(app, emma.id).updated_at, T0);

  const steps = [
    [{ name: ' Emma  Sofie ' }, { name: 'Emma Sofie' }],
    [{ birthdate: '2023-03-16' }, { birthdate: '2023-03-16' }],
    [{ color: 'c5' }, { color: 'c5' }],
    [{ sort: 7 }, { sort: 7 }],
    [{ sort: -3 }, { sort: -3 }],
    [{ archived: true }, { archived: true }],
    [{ archived: false }, { archived: false }],
    [{ birthdate: null }, { birthdate: null }],
    [{ birthdate: '2023-03-15' }, { birthdate: '2023-03-15' }],
    [{ birthdate: '' }, { birthdate: null }],
    [{ name: 'Emma', color: 'c1', sort: 0 }, { name: 'Emma', color: 'c1', sort: 0 }],
  ];
  for (const [body, change] of steps) {
    Object.assign(expected, change);
    const res = await ola.patch(one, body);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(res.body, { child: expected }, JSON.stringify(body));
  }
  // Når profilen ble opprettet, endres aldri.
  assert.equal(rowOf(app, emma.id).created_at, T0);
  assert.equal(rowOf(app, emma.id).updated_at, T0 + MINUTE);
  assert.deepEqual((await kari.get(`${base}/children`)).body, { children: [expected] });
});

test('endre barn: arkivering er et merke som kan settes og fjernes, og tidspunktet står ved gjentakelse', async (t) => {
  const { app, kari, family, base } = await household(t);
  const emma = app.seedChild(family);
  const one = `${base}/children/${emma.id}`;

  app.clock.advance(MINUTE);
  assert.equal((await kari.patch(one, { archived: true })).body.child.archived, true);
  assert.equal(rowOf(app, emma.id).archived_at, T0 + MINUTE);
  app.clock.advance(DAY);
  assert.equal((await kari.patch(one, { archived: true, name: 'Emma S.' })).body.child.archived, true);
  assert.equal(rowOf(app, emma.id).archived_at, T0 + MINUTE);

  // Et arkivert barn er fortsatt med i lista, og kan fortsatt merkes på minner.
  assert.deepEqual((await kari.get(`${base}/children`)).body.children.map((child) => [child.name, child.archived]), [['Emma S.', true]]);
  const entry = await kari.put(`${base}/entries/${newId()}`, { type: 'quote', date: '2026-06-01', text: 'Hei', childIds: [emma.id] });
  assert.equal(entry.status, 201);
  assert.deepEqual(entry.body.entry.childIds, [emma.id]);

  assert.equal((await kari.patch(one, { archived: false })).body.child.archived, false);
  assert.equal(rowOf(app, emma.id).archived_at, null);
});

test('endre barn: rekkefølgen følger sort, deretter når barnet ble lagt inn', async (t) => {
  const { app, kari, family, base } = await household(t);
  const a = app.seedChild(family, { name: 'A', sort: 0 });
  app.clock.advance(MINUTE);
  const b = app.seedChild(family, { name: 'B', sort: 0 });
  app.clock.advance(MINUTE);
  const c = app.seedChild(family, { name: 'C', sort: 0 });
  const names = async () => (await kari.get(`${base}/children`)).body.children.map((child) => child.name);
  assert.deepEqual(await names(), ['A', 'B', 'C']);

  assert.equal((await kari.patch(`${base}/children/${c.id}`, { sort: -1 })).status, 200);
  assert.deepEqual(await names(), ['C', 'A', 'B']);
  assert.equal((await kari.patch(`${base}/children/${a.id}`, { sort: 5 })).status, 200);
  assert.deepEqual(await names(), ['C', 'B', 'A']);
  // Familiens egen side viser samme rekkefølge.
  assert.deepEqual((await kari.get(base)).body.children.map((child) => child.name), ['C', 'B', 'A']);
  // Nye barn havner etter den høyeste plassen som er i bruk.
  assert.equal((await created(kari.post(`${base}/children`, { name: 'D' }))).sort, 6);
  assert.deepEqual(await names(), ['C', 'B', 'A', 'D']);
  assert.equal(rowOf(app, b.id).sort, 0);
});

test('endre barn: ugyldige verdier avvises, og da endres ingenting – heller ikke de gyldige feltene', async (t) => {
  const { app, kari, family, base } = await household(t);
  const emma = app.seedChild(family, { name: 'Emma', birthdate: '2023-03-15', color: 'c1' });
  const one = `${base}/children/${emma.id}`;
  const before = rowOf(app, emma.id);
  app.clock.advance(MINUTE);

  invalid(await kari.patch(one, { name: '' }), 'name');
  invalid(await kari.patch(one, { name: null }), 'name');
  invalid(await kari.patch(one, { name: 'a'.repeat(41) }), 'name');
  invalid(await kari.patch(one, { name: 5 }), 'name');
  invalid(await kari.patch(one, { birthdate: 'i går' }), 'birthdate');
  invalid(await kari.patch(one, { birthdate: '2026-06-17' }), 'birthdate');
  invalid(await kari.patch(one, { birthdate: false }), 'birthdate');
  invalid(await kari.patch(one, { color: 'rød' }), 'color');
  invalid(await kari.patch(one, { color: null }), 'color');
  invalid(await kari.patch(one, { archived: 'ja' }), 'archived');
  invalid(await kari.patch(one, { archived: 1 }), 'archived');
  invalid(await kari.patch(one, { archived: null }), 'archived');
  invalid(await kari.patch(one, { sort: 1.5 }), 'sort');
  invalid(await kari.patch(one, { sort: '1' }), 'sort');
  invalid(await kari.patch(one, { sort: null }), 'sort');
  invalid(await kari.patch(one, { sort: 1e12 }), 'sort');
  invalid(await kari.patch(one, { sort: -1e12 }), 'sort');
  invalid(await kari.patch(one, { avatarMediaId: 'tull' }), 'avatarMediaId');
  invalid(await kari.patch(one, { avatarMediaId: 7 }), 'avatarMediaId');
  invalid(await kari.patch(one, { avatarMediaId: '' }), 'avatarMediaId');
  // Ett ugyldig felt velter hele endringen.
  invalid(await kari.patch(one, { name: 'Nytt navn', color: 'c3', sort: 'sist' }), 'sort');
  invalid(await kari.patch(one, { archived: true, birthdate: '2023-13-01' }), 'birthdate');
  refused(await kari.call('PATCH', one, { json: [{ name: 'X' }] }), 400, 'invalid');
  assert.equal((await kari.call('PATCH', one, { bytes: Buffer.from('name=X'), type: 'text/plain' })).status, 415);

  assert.deepEqual(rowOf(app, emma.id), before);
});

test('barn: ukjente ID-er og triks i adressen gir 404', async (t) => {
  const { app, kari, family, base } = await household(t);
  const emma = app.seedChild(family);
  const tricks = [
    newId(), 'tull', emma.id.toUpperCase(), `${emma.id}x`, `%20${emma.id}`, `${emma.id}%00`, '%25', '_',
    "'%20OR%20'1'='1", '..%2F..%2F..%2Fetc%2Fpasswd', `${emma.id}%2F..%2F${emma.id}`,
  ];
  for (const id of tricks) {
    refused(await kari.patch(`${base}/children/${id}`, { name: 'Hacket' }), 404, 'not_found');
    refused(await kari.del(`${base}/children/${id}`), 404, 'not_found');
  }
  // En adresse som ikke lar seg dekode, er en ugyldig forespørsel – ikke en feil hos oss.
  refused(await kari.patch(`${base}/children/%E0%A4%A`, { name: 'Hacket' }), 400, 'invalid');
  refused(await kari.del(`${base}/children/%E0%A4%A`), 400, 'invalid');
  // Et ukjent barn er svaret, uansett hva som ellers ble sendt.
  refused(await kari.patch(`${base}/children/${newId()}`, { name: '' }), 404, 'not_found');
  assert.equal(rowOf(app, emma.id).name, 'Emma');
  assert.equal(childrenOf(app, family), 1);
  // Metoder som ikke finnes på stien.
  assert.equal((await kari.get(`${base}/children/${emma.id}`)).status, 405);
  assert.equal((await kari.put(`${base}/children/${emma.id}`, { name: 'X' })).status, 405);
  assert.equal((await kari.del(`${base}/children`)).status, 405);
});

// ---------- Profilbilde ----------

test('profilbilde: et løst bilde i familien, lastet opp som thumb og medium', async (t) => {
  const { app, kari, ola, bestemor, family, base } = await household(t);
  const emma = app.seedChild(family);
  const noah = app.seedChild(family, { name: 'Noah', sort: 1 });
  const one = `${base}/children/${emma.id}`;
  // Profilbilder trenger ikke utskriftsstørrelsen.
  const avatar = await uploadMedia(ola, base, ['thumb', 'medium']);

  const set = await ola.patch(one, { avatarMediaId: avatar });
  assert.equal(set.status, 200);
  assert.equal(set.body.child.avatarMediaId, avatar);
  assert.equal(rowOf(app, emma.id).avatar_media_id, avatar);
  // Alle i familien ser det, både i barnelista og på familiens side.
  assert.equal((await bestemor.get(`${base}/children`)).body.children[0].avatarMediaId, avatar);
  assert.equal((await bestemor.get(base)).body.children[0].avatarMediaId, avatar);
  assert.equal((await bestemor.get(`${base}/media/${avatar}/medium`)).status, 200);

  // Andre endringer rører ikke bildet, og det kan byttes og fjernes.
  assert.equal((await kari.patch(one, { name: 'Emma S.' })).body.child.avatarMediaId, avatar);
  const next = await uploadMedia(kari, base);
  assert.equal((await kari.patch(one, { avatarMediaId: next })).body.child.avatarMediaId, next);
  // Samme bilde kan stå på to profiler (søsken på samme bilde).
  assert.equal((await kari.patch(`${base}/children/${noah.id}`, { avatarMediaId: next })).body.child.avatarMediaId, next);
  const cleared = await kari.patch(one, { avatarMediaId: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.child.avatarMediaId, null);
  assert.equal(rowOf(app, emma.id).avatar_media_id, null);
  assert.equal(rowOf(app, noah.id).avatar_media_id, next);
});

test('profilbilde: uferdige bilder, bilder som hører til et minne og ukjente bilder avvises likt', async (t) => {
  const { app, kari, family, base } = await household(t);
  const emma = app.seedChild(family);
  const one = `${base}/children/${emma.id}`;

  const unknown = invalid(await kari.patch(one, { avatarMediaId: newId() }), 'avatarMediaId');
  const same = (res) => assert.deepEqual(invalid(res, 'avatarMediaId').body, unknown.body);

  same(await kari.patch(one, { avatarMediaId: await uploadMedia(kari, base, ['thumb']) }));
  same(await kari.patch(one, { avatarMediaId: await uploadMedia(kari, base, ['medium', 'full']) }));

  // Et bilde som er brukt i et minne, kan ikke også være profilbilde …
  const used = await uploadMedia(kari, base);
  const eid = newId();
  assert.equal((await kari.put(`${base}/entries/${eid}`, { type: 'photo', date: '2026-06-01', mediaIds: [used] })).status, 201);
  same(await kari.patch(one, { avatarMediaId: used }));
  // … heller ikke mens minnet ligger slettet og kan angres.
  assert.equal((await kari.del(`${base}/entries/${eid}`)).status, 204);
  same(await kari.patch(one, { avatarMediaId: used }));
  assert.equal(rowOf(app, emma.id).avatar_media_id, null);

  // Og omvendt: et profilbilde kan ikke legges i et minne.
  const avatar = await uploadMedia(kari, base);
  assert.equal((await kari.patch(one, { avatarMediaId: avatar })).status, 200);
  invalid(await kari.put(`${base}/entries/${newId()}`, { type: 'photo', date: '2026-06-01', mediaIds: [avatar] }), 'mediaIds');
  assert.equal(app.db.get('SELECT entry_id FROM media WHERE id = ?', avatar).entry_id, null);
  // Når det ikke lenger er profilbilde, er det et vanlig løst bilde igjen.
  assert.equal((await kari.patch(one, { avatarMediaId: null })).status, 200);
  assert.equal((await kari.put(`${base}/entries/${newId()}`, { type: 'photo', date: '2026-06-01', mediaIds: [avatar] })).status, 201);
});

test('profilbilde: en annen families bilde kan ikke brukes, og ser ut som et bilde som ikke finnes', async (t) => {
  const { app, kari, per, family, other, base, otherBase } = await household(t);
  const emma = app.seedChild(family);
  const theirs = app.seedChild(other, { name: 'Fremmed' });
  const hansenPhoto = await uploadMedia(kari, base);
  const olsenPhoto = await uploadMedia(per, otherBase);

  const unknown = invalid(await kari.patch(`${base}/children/${emma.id}`, { avatarMediaId: newId() }), 'avatarMediaId');
  const foreign = invalid(await kari.patch(`${base}/children/${emma.id}`, { avatarMediaId: olsenPhoto }), 'avatarMediaId');
  assert.deepEqual(foreign.body, unknown.body);
  assert.deepEqual(invalid(await per.patch(`${otherBase}/children/${theirs.id}`, { avatarMediaId: hansenPhoto }), 'avatarMediaId').body, unknown.body);
  assert.equal(rowOf(app, emma.id).avatar_media_id, null);
  assert.equal(rowOf(app, theirs.id).avatar_media_id, null);

  // En som er med i begge familiene, kan heller ikke flytte bilder mellom dem.
  const tante = app.login('tante@example.no', 'Tante');
  app.addMember(family, tante, 'editor');
  app.addMember(other, tante, 'owner');
  assert.deepEqual(invalid(await tante.patch(`${otherBase}/children/${theirs.id}`, { avatarMediaId: hansenPhoto }), 'avatarMediaId').body, unknown.body);
  assert.deepEqual(invalid(await tante.patch(`${base}/children/${emma.id}`, { avatarMediaId: olsenPhoto }), 'avatarMediaId').body, unknown.body);
  assert.equal((await tante.patch(`${base}/children/${emma.id}`, { avatarMediaId: hansenPhoto })).status, 200);

  // Skulle en fremmed ID likevel ha havnet i databasen, kommer den aldri ut gjennom API-et.
  app.db.run('UPDATE children SET avatar_media_id = ? WHERE id = ?', olsenPhoto, emma.id);
  assert.equal((await kari.get(`${base}/children`)).body.children[0].avatarMediaId, null);
  assert.equal((await kari.get(base)).body.children[0].avatarMediaId, null);
  assert.equal((await kari.patch(`${base}/children/${emma.id}`, { name: 'Emma S.' })).body.child.avatarMediaId, null);
  assert.equal(rowOf(app, emma.id).avatar_media_id, null);
});

// ---------- Slette ----------

test('slette barn: profilen forsvinner for godt, minnene blir stående uten merket', async (t) => {
  const { app, kari, bestemor, family, base } = await household(t);
  const emma = app.seedChild(family, { name: 'Emma' });
  const noah = app.seedChild(family, { name: 'Noah', sort: 1 });
  const both = newId();
  const alone = newId();
  await kari.put(`${base}/entries/${both}`, { type: 'quote', date: '2026-06-01', text: 'Begge', childIds: [emma.id, noah.id] });
  await kari.put(`${base}/entries/${alone}`, { type: 'milestone', date: '2026-06-02', text: 'Første skritt', childIds: [emma.id] });
  const avatar = await uploadMedia(kari, base, ['thumb', 'medium']);
  await kari.patch(`${base}/children/${emma.id}`, { avatarMediaId: avatar });

  const res = await kari.del(`${base}/children/${emma.id}`);
  assert.equal(res.status, 204);
  assert.equal(res.buffer.length, 0);
  assert.equal(rowOf(app, emma.id), undefined);
  assert.deepEqual((await bestemor.get(`${base}/children`)).body.children.map((child) => child.name), ['Noah']);

  // Minnene er der fortsatt. Bare merkingen med barnet er borte.
  assert.deepEqual((await bestemor.get(`${base}/entries/${both}`)).body.entry.childIds, [noah.id]);
  const orphan = await bestemor.get(`${base}/entries/${alone}`);
  assert.equal(orphan.status, 200);
  assert.deepEqual([orphan.body.entry.text, orphan.body.entry.childIds], ['Første skritt', []]);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM entry_children WHERE child_id = ?', emma.id).n, 0);
  const stats = (await bestemor.get(`${base}/stats`)).body;
  assert.equal(stats.total, 2);
  assert.deepEqual(stats.children, [{ childId: noah.id, total: 1, quote: 1, milestone: 0, photo: 0 }]);
  assert.deepEqual((await bestemor.get(`${base}/entries?childId=${emma.id}`)).body.entries, []);

  // Det slettede barnet kan verken endres, slettes en gang til eller merkes på nye minner.
  // Et minne som ble skrevet før barnet ble slettet (og sendes nå), lagres uten merket.
  refused(await kari.patch(`${base}/children/${emma.id}`, { name: 'Emma' }), 404, 'not_found');
  refused(await kari.del(`${base}/children/${emma.id}`), 404, 'not_found');
  const late = await kari.put(`${base}/entries/${newId()}`, { type: 'quote', date: '2026-06-03', text: 'Hei', childIds: [emma.id, noah.id] });
  assert.equal(late.status, 201);
  assert.deepEqual(late.body.entry.childIds, [noah.id]);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM entry_children WHERE child_id = ?', emma.id).n, 0);
  // Profilbildet er nå et løst bilde uten eier, tatt ut av bruk nå (og ryddes bort et døgn senere).
  assert.deepEqual(app.db.get('SELECT entry_id, detached_at FROM media WHERE id = ?', avatar), {
    entry_id: null,
    detached_at: app.clock.now(),
  });
});

// ---------- På tvers av familier ----------

test('barn: ingenting kan leses, endres eller slettes på tvers av familier', async (t) => {
  const { app, kari, per, family, other, base, otherBase } = await household(t);
  const emma = app.seedChild(family, { name: 'Emma' });
  const theirs = app.seedChild(other, { name: 'Fremmed' });
  // Tante er leser hos Hansen og eier hos Olsen: eierrollen ett sted gir ingenting et annet.
  const tante = app.login('tante@example.no', 'Tante');
  app.addMember(family, tante, 'viewer');
  app.addMember(other, tante, 'owner');
  const before = { emma: rowOf(app, emma.id), theirs: rowOf(app, theirs.id) };

  // Hver familie ser bare sine egne barn.
  assert.deepEqual((await kari.get(`${base}/children`)).body.children.map((child) => child.id), [emma.id]);
  assert.deepEqual((await per.get(`${otherBase}/children`)).body.children.map((child) => child.id), [theirs.id]);
  refused(await kari.get(`${otherBase}/children`), 404, 'not_found');
  refused(await per.get(`${base}/children`), 404, 'not_found');

  // Egen familie i adressen, den andre familiens barn som ID: barnet finnes ikke der.
  const missing = refused(await per.patch(`${otherBase}/children/${newId()}`, { name: 'Hacket' }), 404, 'not_found');
  for (const client of [per, tante]) {
    const res = refused(await client.patch(`${otherBase}/children/${emma.id}`, { name: 'Hacket', archived: true }), 404, 'not_found');
    assert.deepEqual(res.body, missing.body);
    refused(await client.del(`${otherBase}/children/${emma.id}`), 404, 'not_found');
  }
  refused(await kari.patch(`${base}/children/${theirs.id}`, { name: 'Hacket' }), 404, 'not_found');
  refused(await kari.del(`${base}/children/${theirs.id}`), 404, 'not_found');
  // Den andre familien i adressen: da finnes ikke familien.
  refused(await per.patch(`${base}/children/${emma.id}`, { name: 'Hacket' }), 404, 'not_found');
  refused(await per.del(`${base}/children/${emma.id}`), 404, 'not_found');
  refused(await kari.patch(`${otherBase}/children/${theirs.id}`, { name: 'Hacket' }), 404, 'not_found');
  refused(await kari.del(`${otherBase}/children/${theirs.id}`), 404, 'not_found');
  // Leser hos Hansen, eier hos Olsen: fortsatt bare leser hos Hansen.
  refused(await tante.patch(`${base}/children/${emma.id}`, { name: 'Hacket' }), 403, 'forbidden');
  refused(await tante.del(`${base}/children/${emma.id}`), 403, 'forbidden');
  refused(await tante.post(`${base}/children`, { name: 'Ny' }), 403, 'forbidden');

  assert.deepEqual({ emma: rowOf(app, emma.id), theirs: rowOf(app, theirs.id) }, before);
  assert.deepEqual([childrenOf(app, family), childrenOf(app, other)], [1, 1]);
});
