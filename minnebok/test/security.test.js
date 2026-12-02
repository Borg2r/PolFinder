// Vern som gjelder alle ruter: hvor forespørselen kommer fra, IP-adresse bak proxy,
// og at oppsettet avviser farlige kombinasjoner.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, loadConfig } from '../server/config.js';
import { checkOrigin, clientIp, securityHeaders } from '../server/http/security.js';
import { maskEmail } from '../server/log.js';
import { HOUR, startApp } from './helpers.js';

const config = { origin: 'https://minnebok.example.no', secure: true, trustProxy: 0 };
const request = (method, headers = {}, remoteAddress = '203.0.113.9') => ({ method, headers, socket: { remoteAddress } });
const blocked = (req) =>
  assert.throws(() => checkOrigin(req, config), (error) => error.status === 403 && error.code === 'cross_origin');

test('lesing sjekkes ikke for opphav', () => {
  checkOrigin(request('GET', { 'sec-fetch-site': 'cross-site', origin: 'https://ond.example' }), config);
  checkOrigin(request('HEAD', { origin: 'https://ond.example' }), config);
});

test('endringer fra en annen nettside avvises', () => {
  blocked(request('POST', { 'sec-fetch-site': 'cross-site', origin: 'https://ond.example' }));
  blocked(request('POST', { 'sec-fetch-site': 'same-site', origin: 'https://annet.example.no' }));
  blocked(request('PUT', { 'sec-fetch-site': 'cross-site' }));
  blocked(request('DELETE', { origin: 'https://ond.example' }));
  blocked(request('POST', { origin: 'null' }));
  blocked(request('PATCH', { origin: 'http://minnebok.example.no' }));
  blocked(request('POST', { origin: 'https://minnebok.example.no.ond.example' }));
});

test('endringer fra appen selv og fra programmer uten nettleser slipper gjennom', () => {
  checkOrigin(request('POST', { 'sec-fetch-site': 'same-origin', origin: 'https://minnebok.example.no' }), config);
  checkOrigin(request('POST', { 'sec-fetch-site': 'same-origin' }), config);
  checkOrigin(request('POST', { origin: 'https://minnebok.example.no' }), config);
  // Bak en proxy som snakker http innover kan nettleseren si «cross-site» om egen side: da gjelder Origin.
  checkOrigin(request('POST', { 'sec-fetch-site': 'cross-site', origin: 'https://minnebok.example.no' }), config);
  checkOrigin(request('POST', {}), config);
});

test('en fremmed nettside når ikke fram til API-et selv med gyldig kjeks', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const kari = app.login();
  const res = await kari.post('/api/auth/logout', {}, { headers: { origin: 'https://ond.example', 'sec-fetch-site': 'cross-site' } });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'cross_origin');
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM sessions').n, 1);
});

test('X-Forwarded-For brukes bare når vi står bak en proxy vi stoler på', () => {
  const headers = { 'x-forwarded-for': '198.51.100.7, 10.0.0.2' };
  assert.equal(clientIp(request('GET', headers), { trustProxy: 0 }), '203.0.113.9');
  // Én proxy: den siste adressen er lagt til av proxyen vår. Det klienten selv skrev foran, er ikke til å stole på.
  assert.equal(clientIp(request('GET', headers), { trustProxy: 1 }), '10.0.0.2');
  assert.equal(clientIp(request('GET', headers), { trustProxy: 2 }), '198.51.100.7');
  assert.equal(clientIp(request('GET', { 'x-forwarded-for': 'tull' }), { trustProxy: 1 }), '203.0.113.9');
  assert.equal(clientIp(request('GET', {}), { trustProxy: 1 }), '203.0.113.9');
  assert.equal(clientIp(request('GET', {}, '::ffff:127.0.0.1'), { trustProxy: 0 }), '127.0.0.1');
});

test('IPv6 telles per /64-nett: én maskin kan ikke bytte seg rundt grensene per IP', () => {
  const net = '2001:db8:1:2::/64';
  for (const address of ['2001:db8:1:2::1', '2001:db8:1:2::208', '2001:0DB8:0001:0002:ffff:ffff:ffff:ffff', '2001:db8:1:2:a:b:c:d%eth0']) {
    assert.equal(clientIp(request('GET', {}, address), { trustProxy: 0 }), net, address);
  }
  assert.equal(clientIp(request('GET', { 'x-forwarded-for': '2001:db8:1:2:dead:beef::1' }), { trustProxy: 1 }), net);
  assert.equal(clientIp(request('GET', {}, '2001:db8:1:3::1'), { trustProxy: 0 }), '2001:db8:1:3::/64');
  assert.equal(clientIp(request('GET', {}, '::1'), { trustProxy: 0 }), '0:0:0:0::/64');
  assert.equal(clientIp(request('GET', {}, '2001:db8::'), { trustProxy: 0 }), '2001:db8:0:0::/64');
  assert.equal(clientIp(request('GET', {}, '64:ff9b:1:2::192.0.2.1'), { trustProxy: 0 }), '64:ff9b:1:2::/64');
  assert.equal(clientIp(request('GET', {}, '1:2:3:4:5:6:192.0.2.1'), { trustProxy: 0 }), '1:2:3:4::/64');
  // IPv4 i IPv6-drakt telles som IPv4-adressen, uansett skrivemåte – ellers delte alle
  // slike klienter (og ::1) én grense.
  for (const spelling of ['::ffff:192.0.2.1', '::FFFF:192.0.2.1', '0:0:0:0:0:ffff:192.0.2.1', '::ffff:c000:201', '64:ff9b::192.0.2.1', '64:FF9B::c000:0201']) {
    assert.equal(clientIp(request('GET', {}, spelling), { trustProxy: 0 }), '192.0.2.1', spelling);
    assert.equal(clientIp(request('GET', { 'x-forwarded-for': spelling }, '10.0.0.1'), { trustProxy: 1 }), '192.0.2.1', spelling);
  }
  assert.equal(clientIp(request('GET', {}, '64:ff9b::198.51.100.7'), { trustProxy: 0 }), '198.51.100.7');
  // IPv4 er som før.
  assert.equal(clientIp(request('GET', {}, '198.51.100.7'), { trustProxy: 0 }), '198.51.100.7');
});

test('sikkerhetshoder: streng CSP på sider, enda strengere på API-svar, HSTS bare på https', () => {
  const page = securityHeaders(config, false);
  assert.match(page['content-security-policy'], /default-src 'self'/);
  assert.match(page['content-security-policy'], /script-src 'self'(;|$)/);
  assert.doesNotMatch(page['content-security-policy'], /unsafe-inline|unsafe-eval/);
  assert.match(page['content-security-policy'], /frame-ancestors 'none'/);
  assert.ok(page['strict-transport-security']);
  assert.equal(page['x-content-type-options'], 'nosniff');
  assert.equal(page['referrer-policy'], 'no-referrer');
  assert.equal(securityHeaders(config, true)['content-security-policy'], "default-src 'none'; frame-ancestors 'none'");
  assert.equal(securityHeaders({ ...config, secure: false }, false)['strict-transport-security'], undefined);
});

test('maskEmail viser nok til å kjenne igjen, ikke nok til å skrive til', () => {
  assert.equal(maskEmail('kari.hansen@example.no'), 'ka•••@example.no');
  assert.equal(maskEmail('k@example.no'), 'k•••@example.no');
  assert.equal(maskEmail('tull'), '•••');
  assert.equal(maskEmail(undefined), '•••');
});

const base = { DATA_DIR: ':memory:' };
const refuses = (env, pattern) => assert.throws(() => loadConfig({ ...base, ...env }), (error) => error instanceof ConfigError && pattern.test(error.message));

test('oppsett: fornuftige standardverdier for utvikling', () => {
  const dev = loadConfig(base);
  assert.equal(dev.production, false);
  assert.equal(dev.dev, false);
  assert.equal(dev.origin, 'http://localhost:8787');
  assert.equal(dev.secure, false);
  assert.equal(dev.signupMode, 'invite');
  assert.deepEqual(dev.ownerEmails, []);
  assert.equal(dev.mail.provider, 'console');
  assert.equal(dev.mail.smtp.port, 587);
  assert.equal(dev.trustProxy, 0);
  assert.ok(dev.secret.length >= 32);
  const devMode = loadConfig({ ...base, MINNEBOK_DEV: '1' });
  assert.equal(devMode.dev, true);
  assert.equal(devMode.signupMode, 'open', 'npm run dev skal virke uten oppsett');
  assert.equal(devMode.host, '127.0.0.1');
  assert.equal(loadConfig({ ...base, MINNEBOK_DEV: '1', SIGNUP_MODE: 'invite' }).signupMode, 'invite');
});

test('oppsett: produksjon nekter å starte usikkert', () => {
  const prod = { NODE_ENV: 'production', PUBLIC_URL: 'https://minnebok.example.no', MAIL_PROVIDER: 'smtp' };
  assert.equal(loadConfig({ ...base, ...prod }).secure, true);
  refuses({ ...prod, MAIL_PROVIDER: 'console' }, /console/);
  refuses({ ...prod, MAIL_PROVIDER: undefined }, /console/);
  refuses({ ...prod, MINNEBOK_DEV: '1' }, /MINNEBOK_DEV/);
  refuses({ ...prod, PUBLIC_URL: 'http://minnebok.example.no' }, /https/);
  // En linje som falt ut av .env, skal ikke gi lenker til localhost og en kjeks uten Secure.
  refuses({ ...prod, PUBLIC_URL: undefined }, /PUBLIC_URL må settes/);
  refuses({ ...prod, PUBLIC_URL: '' }, /PUBLIC_URL må settes/);
  // Satt med vilje til localhost (prøve produksjonsoppsettet på egen maskin) går fortsatt.
  assert.equal(loadConfig({ ...base, ...prod, PUBLIC_URL: 'http://localhost:8787' }).origin, 'http://localhost:8787');
});

test('oppsett: på Fly.io er adressen appnavn.fly.dev når PUBLIC_URL mangler', () => {
  const fly = { NODE_ENV: 'production', MAIL_PROVIDER: 'smtp', FLY_APP_NAME: 'minnebok-familien' };
  const config = loadConfig({ ...base, ...fly });
  assert.equal(config.origin, 'https://minnebok-familien.fly.dev');
  assert.equal(config.hostname, 'minnebok-familien.fly.dev');
  assert.equal(config.secure, true);
  assert.equal(config.originFrom, 'FLY_APP_NAME', 'main.js logger at adressen kom fra Fly');

  // Et eget domene vinner over Fly-navnet.
  const own = loadConfig({ ...base, ...fly, PUBLIC_URL: 'https://minnebok.example.no' });
  assert.equal(own.origin, 'https://minnebok.example.no');
  assert.equal(own.originFrom, 'PUBLIC_URL');

  // De andre vernene gjelder fortsatt.
  refuses({ ...fly, MAIL_PROVIDER: 'console' }, /console/);
  refuses({ ...fly, MINNEBOK_DEV: '1' }, /MINNEBOK_DEV/);
  refuses({ ...fly, PUBLIC_URL: 'http://minnebok.example.no' }, /https/);
  // Noe som ikke er et appnavn, skal ikke bli en del av adressen i e-postene.
  for (const name of ['Minnebok', 'ond.example/sti', 'a b', '-minnebok', 'x'.repeat(64)]) {
    refuses({ ...fly, FLY_APP_NAME: name }, /FLY_APP_NAME/);
  }
  // Hos Fly står appens egen adresse sist i X-Forwarded-For og klienten rett foran, derfor
  // TRUST_PROXY=2 i fly.toml. Det klienten selv skriver i hodet, telles ikke.
  const viaFly = (xff) => clientIp(request('POST', { 'x-forwarded-for': xff }, '172.16.1.2'), { trustProxy: 2 });
  assert.equal(viaFly('203.0.113.9, 66.241.124.10'), '203.0.113.9');
  assert.equal(viaFly('1.2.3.4, 203.0.113.9, 66.241.124.10'), '203.0.113.9');
  assert.equal(loadConfig({ ...base, ...fly, TRUST_PROXY: '2' }).trustProxy, 2);

  // Utenfor produksjon brukes FLY_APP_NAME ikke: der er standarden localhost.
  assert.equal(loadConfig({ ...base, FLY_APP_NAME: 'minnebok-familien' }).origin, 'http://localhost:8787');
  assert.equal(loadConfig(base).originFrom, null);
});

test('oppsett: en DATA_DIR som ikke kan brukes, gir en forståelig melding – ikke en rå feil fra Node', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'minnebok-config-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'en-fil');
  writeFileSync(file, 'x');
  refuses({ DATA_DIR: join(file, 'data') }, /^DATA_DIR \(.+\) kan ikke brukes: en del av stien er en fil/);
  refuses({ DATA_DIR: file }, /^DATA_DIR \(.+\) kan ikke brukes: det finnes en fil/);
  // Også når hemmeligheten ikke lar seg lese.
  const odd = join(root, 'odd');
  mkdirSync(join(odd, 'secret'), { recursive: true });
  refuses({ DATA_DIR: odd }, /^DATA_DIR \(.+\) kan ikke brukes: det ligger en mappe der en fil skulle vært/);
  // En mappe som ikke finnes ennå, lages.
  const fresh = join(root, 'ny', 'data');
  assert.equal(loadConfig({ DATA_DIR: fresh }).dataDir, fresh);
});

test('oppsett: hemmeligheten lages én gang, og en tom eller avkortet hemmelighet godtas ikke', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'minnebok-secret-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = loadConfig({ DATA_DIR: root });
  assert.ok(first.secret.length >= 32);
  assert.equal(loadConfig({ DATA_DIR: root }).secret, first.secret, 'den samme etter en omstart');
  assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('secret')), ['secret'], 'ingen halvskrevne filer igjen');
  // En full disk midt i skrivingen kunne etterlatt en tom fil. Den skal ikke brukes.
  for (const content of ['', '\n', 'kort\n']) {
    writeFileSync(join(root, 'secret'), content);
    refuses({ DATA_DIR: root }, /Hemmeligheten i .+ er tom eller for kort\. Slett fila/);
  }
});

test('oppsett: skrivefeil gir forståelige meldinger', () => {
  refuses({ PORT: 'åtti' }, /PORT/);
  refuses({ PORT: '70000' }, /PORT/);
  refuses({ PUBLIC_URL: 'minnebok' }, /PUBLIC_URL/);
  refuses({ PUBLIC_URL: 'https://example.no/minnebok' }, /uten sti/);
  refuses({ SIGNUP_MODE: 'alle' }, /SIGNUP_MODE/);
  refuses({ MAIL_PROVIDER: 'due' }, /MAIL_PROVIDER/);
  refuses({ SMTP_PORT: 'smtp' }, /SMTP_PORT/);
  refuses({ SMTP_SECURE: 'ja' }, /SMTP_SECURE/);
  refuses({ SECRET: 'kort' }, /SECRET/);
  refuses({ TRUST_PROXY: 'ja' }, /TRUST_PROXY/);
  assert.deepEqual(loadConfig({ ...base, OWNER_EMAILS: 'kari@example.no, ola@example.no' }).ownerEmails, ['kari@example.no', 'ola@example.no']);
});

test('misbruksteller: kvoten brukes opp og frigjøres når vinduet har passert', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { limiter } = app.services;
  const rule = { max: 3, windowMs: HOUR, message: 'For mange forsøk.' };
  for (let i = 0; i < 3; i += 1) limiter.consume('code_mail', 'kari@example.no', rule);
  assert.throws(
    () => limiter.consume('code_mail', 'kari@example.no', rule),
    (error) => error.status === 429 && error.extra.retryAfter > 3500 && error.headers['retry-after'] === String(error.extra.retryAfter),
  );
  // Andre adresser og andre typer hendelser har egne kvoter.
  limiter.consume('code_mail', 'ola@example.no', rule);
  limiter.consume('verify_fail', 'kari@example.no', rule);
  app.clock.advance(HOUR + 1000);
  limiter.consume('code_mail', 'kari@example.no', rule);
  assert.equal(limiter.count('code_mail', 'kari@example.no', HOUR), 1);
  limiter.reset('code_mail', 'kari@example.no');
  assert.equal(limiter.count('code_mail', 'kari@example.no', HOUR), 0);
});
