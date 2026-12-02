// Innlogging med engangskode på e-post, sett utenfra: hele flyten gjennom API-et, med
// e-postene fanget opp av testleverandøren.

import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, HOUR, MINUTE, startApp } from './helpers.js';

const KARI = 'kari@example.no';

async function start(t, env = {}) {
  const app = await startApp({ OWNER_EMAILS: KARI, ...env });
  t.after(() => app.close());
  return app;
}

const codeIn = (mail) => /\b(\d{6})\b/.exec(mail.text)[1];
// Sendingen ventes ikke på i lukket modus: gi den et øyeblikk til å nå testleverandøren.
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Ber om kode og logger inn. Returnerer klienten (med kjeks) og svaret fra verify. */
async function signIn(app, email, client = app.client()) {
  const before = app.sent.length;
  const asked = await client.post('/api/auth/request-code', { email });
  assert.equal(asked.status, 200);
  await settle();
  assert.equal(app.sent.length, before + 1, 'det skulle gått ut én e-post');
  const verified = await client.post('/api/auth/verify', { email, code: codeIn(app.sent.at(-1)) });
  return { client, verified };
}

test('eieren ber om kode, får den på e-post og logger inn', async (t) => {
  const app = await start(t);
  const client = app.client();
  const asked = await client.post('/api/auth/request-code', { email: '  Kari@Example.NO ' });
  assert.equal(asked.status, 200);
  assert.deepEqual(asked.body, { ok: true, email: KARI, resendAfter: 60, expiresIn: 600 });
  await settle();

  assert.equal(app.sent.length, 1);
  const mail = app.sent[0];
  assert.equal(mail.to, KARI);
  const code = codeIn(mail);
  assert.ok(mail.subject.startsWith(code), 'koden står først i emnet, så den synes i varselet');
  assert.ok(mail.html.includes(code));
  // Koden ligger ikke i klartekst i databasen.
  assert.ok(!JSON.stringify(app.db.all('SELECT * FROM otp_codes')).includes(code));

  assert.equal((await client.get('/api/me')).status, 401);
  const verified = await client.post('/api/auth/verify', { email: KARI, code: `${code.slice(0, 3)} ${code.slice(3)}` });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.isNew, true);
  assert.equal(verified.body.user.email, KARI);
  assert.match(verified.headers.get('set-cookie'), /^minnebok=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);

  const me = await client.get('/api/me');
  assert.equal(me.status, 200);
  assert.deepEqual(me.body, { user: { id: verified.body.user.id, email: KARI, name: '' }, families: [], invites: [], canCreateFamily: true, dev: false });

  // Neste gang er hun ikke ny.
  app.clock.advance(2 * MINUTE);
  const again = await signIn(app, KARI);
  assert.equal(again.verified.body.isNew, false);
  assert.equal(again.verified.body.user.id, verified.body.user.id);
});

test('en kode virker én gang, i ti minutter, og bare den nyeste gjelder', async (t) => {
  const app = await start(t);
  const client = app.client();
  const invalid = async (code) => {
    const res = await client.post('/api/auth/verify', { email: KARI, code });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'invalid_code');
  };

  // Brukt kode.
  const first = await signIn(app, KARI, client);
  assert.equal(first.verified.status, 200);
  await invalid(codeIn(app.sent.at(-1)));

  // Utløpt kode.
  app.clock.advance(2 * MINUTE);
  await client.post('/api/auth/request-code', { email: KARI });
  await settle();
  const expired = codeIn(app.sent.at(-1));
  app.clock.advance(10 * MINUTE + 1000);
  await invalid(expired);

  // En ny kode gjør den forrige ugyldig.
  await client.post('/api/auth/request-code', { email: KARI });
  await settle();
  const older = codeIn(app.sent.at(-1));
  app.clock.advance(2 * MINUTE);
  await client.post('/api/auth/request-code', { email: KARI });
  await settle();
  const newer = codeIn(app.sent.at(-1));
  if (older !== newer) await invalid(older);
  assert.equal((await client.post('/api/auth/verify', { email: KARI, code: newer })).status, 200);

  // Tull i stedet for kode gir samme svar, eller en valideringsfeil – aldri innlogging.
  await invalid('abcdef');
  await invalid('12345');
  assert.equal((await client.post('/api/auth/verify', { email: KARI, code: 123456 })).status, 400);
  assert.equal((await client.post('/api/auth/verify', { email: 'tull', code: '123456' })).status, 400);
});

test('fem feil koder, og koden er brukt opp – også for den som så får riktig kode', async (t) => {
  const app = await start(t);
  const client = app.client();
  await client.post('/api/auth/request-code', { email: KARI });
  await settle();
  const code = codeIn(app.sent[0]);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await client.post('/api/auth/verify', { email: KARI, code: wrong })).status, 400);
  }
  assert.equal((await client.post('/api/auth/verify', { email: KARI, code })).status, 400);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM otp_codes').n, 0);
  assert.equal((await client.get('/api/me')).status, 401);
});

test('for mange feil koder stopper videre forsøk for adressen fra samme sted en time', async (t) => {
  const app = await start(t);
  const client = app.client();
  let status;
  for (let i = 0; i < 11; i += 1) {
    status = (await client.post('/api/auth/verify', { email: KARI, code: '000000' })).status;
  }
  assert.equal(status, 429);
  app.clock.advance(HOUR + MINUTE);
  assert.equal((await client.post('/api/auth/verify', { email: KARI, code: '000000' })).status, 400);
});

/** En klient som ser ut til å komme fra en bestemt IP-adresse (bak en proxy vi stoler på). */
function from(app, ip) {
  const client = app.client();
  const call = client.call;
  client.call = (method, path, options = {}) =>
    call(method, path, { ...options, headers: { ...options.headers, 'x-forwarded-for': ip } });
  return client;
}

test('andres feil koder sperrer ikke den som har riktig kode', async (t) => {
  const app = await start(t, { TRUST_PROXY: '1' });
  const stranger = from(app, '198.51.100.66');
  let status;
  for (let i = 0; i < 11; i += 1) {
    status = (await stranger.post('/api/auth/verify', { email: KARI, code: '000000' })).status;
  }
  assert.equal(status, 429, 'den som gjetter, stoppes');

  const kari = from(app, '203.0.113.5');
  assert.equal((await kari.post('/api/auth/request-code', { email: KARI })).status, 200);
  await settle();
  const verified = await kari.post('/api/auth/verify', { email: KARI, code: codeIn(app.sent.at(-1)) });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  // Den som gjettet, er fortsatt stoppet.
  assert.equal((await stranger.post('/api/auth/verify', { email: KARI, code: '000000' })).status, 429);
});

test('IPv6: adressene i ett /64-nett deler grensa per IP', async (t) => {
  const app = await start(t, { TRUST_PROXY: '1', SIGNUP_MODE: 'open' });
  const statuses = [];
  for (let i = 1; i <= 21; i += 1) {
    const client = from(app, `2001:db8:1:2::${i.toString(16)}`);
    statuses.push((await client.post('/api/auth/request-code', { email: `person${i}@example.no` })).status);
  }
  assert.deepEqual(statuses, [...Array(20).fill(200), 429]);
  // Et annet nett har sin egen grense.
  assert.equal((await from(app, '2001:db8:1:3::1').post('/api/auth/request-code', { email: 'ny@example.no' })).status, 200);
});

test('lukket modus: en ukjent adresse får samme svar, men ingen e-post, ingen kode og ingen konto', async (t) => {
  const app = await start(t);
  const known = await app.anon.post('/api/auth/request-code', { email: KARI });
  const unknown = await app.anon.post('/api/auth/request-code', { email: 'fremmed@example.no' });
  await settle();
  assert.equal(unknown.status, 200);
  assert.deepEqual({ ...unknown.body, email: '' }, { ...known.body, email: '' });
  assert.deepEqual(app.sent.map((mail) => mail.to), [KARI]);
  assert.equal(app.db.get("SELECT COUNT(*) AS n FROM otp_codes WHERE email = 'fremmed@example.no'").n, 0);
  assert.equal((await app.anon.post('/api/auth/verify', { email: 'fremmed@example.no', code: '123456' })).status, 400);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM users').n, 0);

  // Grensene gjelder likt for ukjente adresser, ellers ville grensa selv røpet hvem som er med.
  const again = await app.anon.post('/api/auth/request-code', { email: 'fremmed@example.no' });
  assert.equal(again.status, 429);
  assert.ok(again.body.retryAfter > 0);
});

test('åpen modus: hvem som helst kan logge inn, og får vite det hvis e-posten ikke gikk ut', async (t) => {
  const app = await start(t, { SIGNUP_MODE: 'open', OWNER_EMAILS: '' });
  const { client, verified } = await signIn(app, 'ny@example.no');
  assert.equal(verified.status, 200);
  assert.equal((await client.get('/api/me')).body.canCreateFamily, true);

  app.mail.failNext = new Error('tjeneren svarte ikke');
  const failed = await app.anon.post('/api/auth/request-code', { email: 'annen@example.no' });
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error.code, 'mail_failed');
});

test('en invitert adresse blir medlem idet den logger inn, og kan ikke lage egen minnebok', async (t) => {
  const app = await start(t);
  const kari = app.login(KARI, 'Kari');
  const family = app.seedFamily(kari, 'Familien Hansen');
  const invited = await kari.post(`/api/families/${family.id}/invites`, { email: 'bestemor@example.no', name: 'Bestemor', role: 'viewer', sendMail: false });
  assert.equal(invited.status, 201);

  const { client, verified } = await signIn(app, 'bestemor@example.no');
  assert.equal(verified.status, 200);
  assert.equal(verified.body.isNew, true);
  const me = (await client.get('/api/me')).body;
  assert.deepEqual(me.families, [{ id: family.id, name: 'Familien Hansen', role: 'viewer' }]);
  assert.equal(me.canCreateFamily, false);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM invites').n, 0);
  assert.equal((await client.get(`/api/families/${family.id}`)).status, 200);
  assert.equal((await client.post('/api/families', { name: 'Min egen' })).status, 403);
});

test('en invitasjon som trekkes tilbake før innlogging gir ingen tilgang, selv med gyldig kode', async (t) => {
  const app = await start(t);
  const kari = app.login(KARI, 'Kari');
  const family = app.seedFamily(kari);
  const { invite } = (await kari.post(`/api/families/${family.id}/invites`, { email: 'onkel@example.no', role: 'editor', sendMail: false })).body;
  await app.anon.post('/api/auth/request-code', { email: 'onkel@example.no' });
  await settle();
  const code = codeIn(app.sent.at(-1));
  assert.equal((await kari.del(`/api/families/${family.id}/invites/${invite.id}`)).status, 204);
  assert.equal((await app.anon.post('/api/auth/verify', { email: 'onkel@example.no', code })).status, 400);
  assert.equal(app.db.get("SELECT COUNT(*) AS n FROM users WHERE email = 'onkel@example.no'").n, 0);
});

test('grenser for å be om kode: én i minuttet, fem i timen og ti i døgnet per adresse', async (t) => {
  const app = await start(t);
  const ask = async () => (await app.anon.post('/api/auth/request-code', { email: KARI })).status;
  assert.equal(await ask(), 200);
  assert.equal(await ask(), 429);
  for (let i = 0; i < 4; i += 1) {
    app.clock.advance(MINUTE + 1000);
    assert.equal(await ask(), 200);
  }
  app.clock.advance(MINUTE + 1000);
  assert.equal(await ask(), 429, 'sjette i samme time');
  app.clock.advance(HOUR);
  for (let i = 0; i < 5; i += 1) {
    assert.equal(await ask(), 200);
    app.clock.advance(MINUTE + 1000);
  }
  app.clock.advance(HOUR);
  assert.equal(await ask(), 429, 'ellevte i samme døgn');
  app.clock.advance(DAY);
  assert.equal(await ask(), 200);
});

test('grense per IP-adresse: én maskin kan ikke gå gjennom mange adresser', async (t) => {
  const app = await start(t);
  let last;
  for (let i = 0; i < 21; i += 1) {
    last = await app.anon.post('/api/auth/request-code', { email: `person${i}@example.no` });
  }
  assert.equal(last.status, 429);
  assert.equal((await app.anon.post('/api/auth/request-code', { email: KARI })).status, 429);
});

test('nødbremsen: aldri flere e-poster i døgnet enn MAIL_DAILY_CAP – og den som ikke får kode, får vite det', async (t) => {
  const app = await start(t, { SIGNUP_MODE: 'open', MAIL_DAILY_CAP: '3' });
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await app.anon.post('/api/auth/request-code', { email: `person${i}@example.no` })).status, 200);
  }
  for (const email of ['person3@example.no', KARI]) {
    const res = await app.anon.post('/api/auth/request-code', { email });
    assert.equal(res.status, 503);
    assert.equal(res.body.error.code, 'mail_unavailable');
  }
  assert.equal(app.sent.length, 3);
  app.clock.advance(DAY + MINUTE);
  assert.equal((await app.anon.post('/api/auth/request-code', { email: 'person3@example.no' })).status, 200);
  assert.equal(app.sent.length, 4);
});

test('nødbremsen: en del av kvoten er holdt av, så de som har konto alltid kan logge inn', async (t) => {
  // 10 i døgnet: 8 for hvem som helst, 2 bare for dem som har konto.
  const app = await start(t, { SIGNUP_MODE: 'open', OWNER_EMAILS: '', MAIL_DAILY_CAP: '10', TRUST_PROXY: '1' });
  app.login(KARI, 'Kari');
  app.login('ola@example.no', 'Ola');
  // Med åpen registrering gjelder det kontoer som har noen dager på baken (neste test).
  app.clock.advance(8 * DAY);
  const ask = (email, i) => from(app, `198.51.100.${i}`).post('/api/auth/request-code', { email });
  for (let i = 0; i < 8; i += 1) assert.equal((await ask(`ny${i}@example.no`, i)).status, 200);
  const refused = await ask('ny8@example.no', 8);
  assert.equal(refused.status, 503, 'med åpen registrering får den nye vite at koden ikke kommer');
  assert.equal(refused.body.error.code, 'mail_unavailable');

  assert.equal((await ask(KARI, 9)).status, 200);
  assert.equal((await ask('ola@example.no', 10)).status, 200);
  assert.deepEqual(app.sent.slice(-2).map((mail) => mail.to), [KARI, 'ola@example.no']);
  assert.equal(app.sent.length, 10);
  // Nå er alt brukt.
  app.clock.advance(2 * MINUTE);
  assert.equal((await ask(KARI, 11)).status, 503);
  assert.equal(app.sent.length, 10);
});

test('nødbremsen, åpen registrering: kontoer laget for anledningen kan ikke tømme det som er holdt av', async (t) => {
  // 20 i døgnet: 16 for hvem som helst, 4 holdt av.
  const app = await start(t, { SIGNUP_MODE: 'open', OWNER_EMAILS: '', MAIL_DAILY_CAP: '20', TRUST_PROXY: '1' });
  app.login(KARI, 'Kari');
  // En som lager seg to kontoer i dag og en for lenge siden.
  app.login('gammel@example.no', 'Gammel');
  app.clock.advance(8 * DAY);
  app.login('fersk1@example.no', 'Fersk');
  app.login('fersk2@example.no', 'Fersk');
  let ip = 0;
  const ask = (email) => from(app, `198.51.100.${(ip += 1)}`).post('/api/auth/request-code', { email });
  for (let i = 0; i < 16; i += 1) assert.equal((await ask(`spam${i}@example.no`)).status, 200);

  // Kontoer som er laget nylig, får ikke bruke det som er holdt av.
  for (const email of ['fersk1@example.no', 'fersk2@example.no']) {
    const res = await ask(email);
    assert.equal(res.status, 503, email);
    assert.equal(res.body.error.code, 'mail_unavailable');
  }
  // En eldre konto får to koder i døgnet fra det som er holdt av – ikke flere.
  assert.equal((await ask('gammel@example.no')).status, 200);
  app.clock.advance(2 * MINUTE);
  assert.equal((await ask('gammel@example.no')).status, 200);
  app.clock.advance(2 * MINUTE);
  assert.equal((await ask('gammel@example.no')).status, 503);
  assert.equal(app.sent.length, 18);
  // Det som er igjen, er der fortsatt for Kari.
  assert.equal((await ask(KARI)).status, 200);
  assert.equal(app.sent.at(-1).to, KARI);
});

test('åpen registrering: nye kontoer lages bare i et visst tempo fra samme sted', async (t) => {
  const app = await start(t, { SIGNUP_MODE: 'open', OWNER_EMAILS: '', TRUST_PROXY: '1' });
  app.login(KARI, 'Kari');
  const here = '203.0.113.7';
  const signUp = async (email, ip = here) => {
    const client = from(app, ip);
    assert.equal((await client.post('/api/auth/request-code', { email })).status, 200);
    return client.post('/api/auth/verify', { email, code: codeIn(app.sent.at(-1)) });
  };
  for (let i = 0; i < 10; i += 1) assert.equal((await signUp(`ny${i}@example.no`)).status, 200);

  // Den ellevte får vite hvorfor – først etter riktig kode, så svaret ikke røper noe.
  const client = from(app, here);
  assert.equal((await client.post('/api/auth/request-code', { email: 'ny10@example.no' })).status, 200);
  const code = codeIn(app.sent.at(-1));
  const wrong = await client.post('/api/auth/verify', { email: 'ny10@example.no', code: code === '000000' ? '111111' : '000000' });
  assert.equal(wrong.status, 400);
  const blocked = await client.post('/api/auth/verify', { email: 'ny10@example.no', code });
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error.message, /for mange nye kontoer herfra/);
  assert.equal(app.db.get("SELECT COUNT(*) AS n FROM users WHERE email = 'ny10@example.no'").n, 0);

  // Den som alt har konto, logger inn som vanlig herfra. Og fra et annet sted går det bra,
  // med den samme koden – avslaget brukte den ikke opp.
  assert.equal((await signUp(KARI)).status, 200);
  const elsewhere = await from(app, '198.51.100.1').post('/api/auth/verify', { email: 'ny10@example.no', code });
  assert.deepEqual([elsewhere.status, elsewhere.body.isNew], [200, true]);
});

test('nødbremsen med lukket registrering røper ikke hvem som er med', async (t) => {
  // 5 i døgnet: 4 for hvem som helst, 1 bare for dem som har konto (her: eieren).
  const app = await start(t, { MAIL_DAILY_CAP: '5' });
  const kari = app.login(KARI, 'Kari');
  const family = app.seedFamily(kari);
  for (let i = 0; i < 5; i += 1) {
    const res = await kari.post(`/api/families/${family.id}/invites`, { email: `gjest${i}@example.no`, role: 'viewer', sendMail: false });
    assert.equal(res.status, 201);
  }
  const ask = async (email) => {
    const res = await app.anon.post('/api/auth/request-code', { email });
    await settle();
    return res;
  };
  for (let i = 0; i < 4; i += 1) assert.equal((await ask(`gjest${i}@example.no`)).status, 200);
  assert.equal(app.sent.length, 4);

  // Det som er igjen, er holdt av: en invitert uten konto får ingen kode – men samme svar
  // som en adresse som ikke er med.
  const invited = await ask('gjest4@example.no');
  const stranger = await ask('fremmed@example.no');
  assert.deepEqual([invited.status, stranger.status], [200, 200]);
  assert.deepEqual({ ...invited.body, email: '' }, { ...stranger.body, email: '' });
  assert.equal(app.sent.length, 4);

  assert.equal((await ask(KARI)).status, 200);
  assert.deepEqual(app.sent.at(-1).to, KARI);

  // Hele kvoten er brukt: alle får samme beskjed, også den som ikke er med.
  app.clock.advance(2 * MINUTE);
  for (const email of ['gjest4@example.no', 'fremmed@example.no', 'ola@example.no']) {
    const res = await ask(email);
    assert.equal(res.status, 503, email);
    assert.equal(res.body.error.code, 'mail_unavailable');
  }
  assert.equal(app.sent.length, 5);
});

test('utviklingsmodus viser koden i svaret – ellers aldri', async (t) => {
  // Lukket modus også i utvikling her, så vi ser at en ukjent adresse ikke får noen kode.
  const dev = await start(t, { MINNEBOK_DEV: '1', SIGNUP_MODE: 'invite' });
  const res = await dev.anon.post('/api/auth/request-code', { email: KARI });
  await settle();
  assert.equal(res.body.devCode, codeIn(dev.sent[0]));
  assert.equal((await dev.anon.post('/api/auth/request-code', { email: 'fremmed@example.no' })).body.devCode, undefined);

  const prod = await start(t);
  assert.equal((await prod.anon.post('/api/auth/request-code', { email: KARI })).body.devCode, undefined);
});

test('ugyldig e-postadresse avvises med feltnavn, og ingenting sendes', async (t) => {
  const app = await start(t);
  for (const email of ['', 'kari', 'kari@', 'Kari <kari@example.no>', 'kari@example.no\r\nBcc: x@example.no', null, 42]) {
    const res = await app.anon.post('/api/auth/request-code', { email });
    assert.equal(res.status, 400, JSON.stringify(email));
    assert.equal(res.body.field, 'email');
  }
  assert.equal(app.sent.length, 0);
});

test('logg ut avslutter denne enheten, logg ut overalt avslutter alle', async (t) => {
  const app = await start(t);
  const phone = (await signIn(app, KARI)).client;
  app.clock.advance(2 * MINUTE);
  const laptop = (await signIn(app, KARI)).client;
  app.clock.advance(2 * MINUTE);
  const tablet = (await signIn(app, KARI)).client;
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM sessions').n, 3);

  const oldCookie = phone.cookie;
  const out = await phone.post('/api/auth/logout');
  assert.equal(out.status, 204);
  assert.match(out.headers.get('set-cookie'), /^minnebok=; .*Max-Age=0/);
  assert.equal(out.headers.get('clear-site-data'), '"cache"');
  // Kjeksen er verdiløs også om noen har tatt vare på den.
  assert.equal((await app.client(oldCookie).get('/api/me')).status, 401);
  assert.equal((await laptop.get('/api/me')).status, 200);

  assert.equal((await laptop.post('/api/auth/logout-all')).status, 204);
  assert.equal((await tablet.get('/api/me')).status, 401);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM sessions').n, 0);

  // «Logg ut» på nettbrettet etterpå: innloggingen der er alt borte, men kjeksen og
  // bildene i mellomlageret skal likevel bort fra maskinen.
  for (const [client, path] of [[tablet, '/api/auth/logout'], [tablet, '/api/auth/logout-all'], [app.anon, '/api/auth/logout']]) {
    const res = await client.post(path);
    assert.equal(res.status, 204, path);
    assert.match(res.headers.get('set-cookie'), /^minnebok=; .*Max-Age=0/);
    assert.equal(res.headers.get('clear-site-data'), '"cache"');
  }
  // Og en kjeks som er gått ut av seg selv, rører ingen andres innlogging.
  const desk = app.login(KARI, 'Kari');
  const phoneAgain = app.login(KARI, 'Kari');
  app.db.run('UPDATE sessions SET expires_at = 0 WHERE token_hash = (SELECT MIN(token_hash) FROM sessions)');
  const [expired, live] = (await desk.get('/api/me')).status === 401 ? [desk, phoneAgain] : [phoneAgain, desk];
  assert.equal((await expired.post('/api/auth/logout-all')).status, 204);
  assert.equal((await live.get('/api/me')).status, 200);
});

test('tømming av mellomlageret etter et 401 rører verken kjeksen eller innloggingen', async (t) => {
  const app = await start(t);
  // Svaret på 401 kan komme etter at brukeren har logget inn på nytt i en annen fane: da
  // har nettleseren alt den nye kjeksen, og den skal virke videre.
  const { client } = await signIn(app, KARI);
  for (const who of [client, app.anon]) {
    const res = await who.post('/api/auth/clear-cache');
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('clear-site-data'), '"cache"');
    assert.equal(res.headers.get('set-cookie'), null, 'ingen kjeks settes eller slettes');
  }
  assert.equal((await client.get('/api/me')).status, 200, 'innloggingen virker fortsatt');
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM sessions').n, 1);
});

test('ny innlogging i samme nettleser erstatter den gamle', async (t) => {
  const app = await start(t, { SIGNUP_MODE: 'open' });
  const { client } = await signIn(app, KARI);
  const first = client.cookie;
  await signIn(app, 'ola@example.no', client);
  assert.equal((await client.get('/api/me')).body.user.email, 'ola@example.no');
  assert.equal((await app.client(first).get('/api/me')).status, 401);
});

test('navnet kan endres, og kontrolleres', async (t) => {
  const app = await start(t);
  const kari = app.login(KARI, '');
  const ok = await kari.patch('/api/me', { name: '  Kari   Hansen ' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.name, 'Kari Hansen');
  assert.equal((await kari.get('/api/me')).body.user.name, 'Kari Hansen');
  for (const name of ['', '   ', 'x'.repeat(61), 42, null]) {
    assert.equal((await kari.patch('/api/me', { name })).status, 400, JSON.stringify(name));
  }
  assert.equal((await app.anon.patch('/api/me', { name: 'Hvem' })).status, 401);
});

test('utløpte koder ryddes bort', async (t) => {
  const app = await start(t);
  await app.anon.post('/api/auth/request-code', { email: KARI });
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM otp_codes').n, 1);
  app.clock.advance(11 * MINUTE);
  app.app.runMaintenance();
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM otp_codes').n, 0);
});
