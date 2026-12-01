// Kjernen i tjeneren: ruting, tilgangskontroll, sikkerhetshoder og statiske filer.

import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync, utimesSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRouter, roleAtLeast } from '../server/http/router.js';
import { json } from '../server/http/respond.js';
import { startApp, DAY } from './helpers.js';

test('ruteren krever at hver rute sier hvem som slipper til', () => {
  const router = createRouter();
  const handler = () => json({});
  assert.throws(() => router.get('/api/x', {}, handler), /access/);
  assert.throws(() => router.get('/api/x', { access: 'alle' }, handler), /access/);
  assert.throws(() => router.get('/api/families/:fid/x', { access: 'user' }, handler), /rolle/);
  assert.throws(() => router.get('/api/x', { access: 'editor' }, handler), /:fid/);
  router.get('/api/x', { access: 'user' }, handler);
  assert.throws(() => router.get('/api/x', { access: 'user' }, handler), /to ganger/);
});

test('ruteren finner rute og parametre, og skiller 404 fra 405', () => {
  const router = createRouter();
  router.get('/api/families/:fid/entries/:eid', { access: 'viewer' }, () => json({}));
  router.put('/api/families/:fid/entries/:eid', { access: 'editor' }, () => json({}));
  const hit = router.match('GET', '/api/families/abc/entries/x%20y');
  assert.deepEqual(hit.params, { fid: 'abc', eid: 'x y' });
  assert.deepEqual(router.match('DELETE', '/api/families/abc/entries/1').allowed, ['GET', 'PUT']);
  assert.equal(router.match('GET', '/api/families/abc/entries'), null);
  assert.equal(router.match('GET', '/api/families/abc/entries/1/2'), null);
  assert.equal(router.match('GET', '/api/families/abc/entries/%E0%A4%A'), null);
});

test('roller er ordnet: eier kan alt en bidragsyter kan, som kan alt en leser kan', () => {
  assert.equal(roleAtLeast('owner', 'editor'), true);
  assert.equal(roleAtLeast('editor', 'editor'), true);
  assert.equal(roleAtLeast('viewer', 'editor'), false);
  assert.equal(roleAtLeast('editor', 'owner'), false);
  assert.equal(roleAtLeast('admin', 'viewer'), false);
  assert.equal(roleAtLeast(undefined, 'viewer'), false);
});

test('ukjent API-sti gir 404 som JSON, med sikkerhetshoder', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const res = await app.anon.get('/api/finnes-ikke');
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'not_found');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
});

test('helsesjekken svarer uten innlogging', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const res = await app.anon.get('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
});

test('statiske filer: bare kjente filer under web/ og shared/, aldri utenfor', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const shared = await app.anon.get('/shared/dates.js');
  assert.equal(shared.status, 200);
  assert.match(shared.headers.get('content-type'), /text\/javascript/);
  assert.match(shared.headers.get('content-security-policy'), /script-src 'self'/);

  for (const path of [
    '/shared/../server/config.js',
    '/shared/%2e%2e/server/config.js',
    '/..%2fserver/config.js',
    '/%2e%2e/package.json',
    '/shared/..%5cserver%5cconfig.js',
    '/.env',
    '/shared/.hidden.js',
    '/fonts/../../package.json',
    '/vendor/finnes-ikke.js',
  ]) {
    const res = await fetch(app.url + path);
    const text = await res.text();
    assert.ok(!text.includes('loadConfig') && !text.includes('"scripts"'), `${path} lakk en fil`);
    assert.ok([200, 404].includes(res.status), `${path} ga ${res.status}`);
    if (res.status === 200) assert.match(res.headers.get('content-type'), /text\/html/, `${path} skal høyst gi appens forside`);
  }
});

test('ETag gir 304 når fila er uendret', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const first = await app.anon.get('/shared/ids.js');
  const etag = first.headers.get('etag');
  assert.ok(etag);
  const second = await app.anon.get('/shared/ids.js', { headers: { 'if-none-match': etag } });
  assert.equal(second.status, 304);
  assert.equal(second.buffer.length, 0);
});

test('sw.js får utgaven av appen skrevet inn, og den endres når en fil i appen endres', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const res = await app.anon.get('/sw.js');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/javascript/);
  assert.equal(res.headers.get('service-worker-allowed'), '/');
  const text = res.buffer.toString('utf8');
  const build = /const BUILD = '([0-9a-f]{16})';/.exec(text)?.[1];
  assert.ok(build, 'utgaven står i fila');
  assert.ok(!text.includes("const BUILD = 'dev';"));
  assert.equal(res.headers.get('etag'), `"sw-${build}"`);
  assert.equal(Number(res.headers.get('content-length')), res.buffer.length);
  assert.equal((await app.anon.get('/sw.js', { headers: { 'if-none-match': `"sw-${build}"` } })).status, 304);

  // En annen utgave av en fil (her: ny endringstid) gir ny utgave – og dermed en ny
  // tjenestearbeider med et eget lager i nettleseren.
  const touched = fileURLToPath(new URL('../shared/ids.js', import.meta.url));
  const before = statSync(touched);
  t.after(() => utimesSync(touched, before.atimeMs / 1000, before.mtimeMs / 1000));
  utimesSync(touched, before.atime, new Date(before.mtimeMs + 60_000));
  const after = await app.anon.get('/sw.js', { headers: { 'if-none-match': `"sw-${build}"` } });
  assert.equal(after.status, 200);
  assert.notEqual(/const BUILD = '([0-9a-f]{16})';/.exec(after.buffer.toString('utf8'))?.[1], build);
});

test('andre metoder enn GET utenfor /api avvises', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const res = await app.anon.call('POST', '/index.html', { json: {} });
  assert.equal(res.status, 405);
});

test('innlogging: kjeksen gir tilgang, utløper, og forlenges ved bruk', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { sessions } = app.services;
  const kari = app.login('kari@example.no', 'Kari');
  const request = (cookie) => ({ headers: cookie ? { cookie } : {} });

  assert.equal(sessions.authenticate(request(kari.cookie)).user.id, kari.user.id);
  assert.equal(sessions.authenticate(request(null)), null);
  assert.equal(sessions.authenticate(request('minnebok=tull')), null);
  assert.equal(sessions.authenticate(request(`minnebok=${'A'.repeat(43)}`)), null);

  // Etter et døgn forlenges innloggingen, og nettleseren får kjeksen på nytt.
  app.clock.advance(2 * DAY);
  const renewed = sessions.authenticate(request(kari.cookie));
  assert.ok(renewed.refreshCookie.includes('Max-Age=7776000'));
  assert.equal(sessions.authenticate(request(kari.cookie)).refreshCookie, undefined);

  // 89 dager uten bruk: fortsatt inne. 91 dager: ute.
  app.clock.advance(89 * DAY);
  assert.ok(sessions.authenticate(request(kari.cookie)));
  app.clock.advance(91 * DAY);
  assert.equal(sessions.authenticate(request(kari.cookie)), null);
});

test('databasen lagrer bare en hash av kjeksen', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const kari = app.login();
  const token = kari.cookie.split('=')[1];
  const rows = app.db.all('SELECT token_hash FROM sessions');
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, token);
  assert.ok(!JSON.stringify(rows).includes(token));
});

test('kjeksen er HttpOnly og SameSite=Lax, og Secure med __Host- på https', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const local = app.services.sessions.create(app.login().user.id).cookie;
  assert.match(local, /^minnebok=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);

  const https = await startApp({ PUBLIC_URL: 'https://minnebok.example.no' });
  t.after(() => https.close());
  const secure = https.services.sessions.create(https.login().user.id).cookie;
  assert.match(secure, /^__Host-minnebok=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
});
