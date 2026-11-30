// Vern som gjelder alle ruter: hvor forespørselen kommer fra, IP-adresse bak proxy,
// og at oppsettet avviser farlige kombinasjoner.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, loadConfig } from '../server/config.js';
import { checkOrigin, clientIp, securityHeaders } from '../server/http/security.js';
import { maskPhone } from '../server/log.js';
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

test('maskPhone viser nok til å kjenne igjen, ikke nok til å ringe', () => {
  assert.equal(maskPhone('+4791234567'), '+47•••••567');
  assert.equal(maskPhone('123'), '•••');
  assert.equal(maskPhone(undefined), '•••');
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
  assert.deepEqual(dev.allowedCountryCodes, ['+47']);
  assert.equal(dev.sms.provider, 'console');
  assert.equal(dev.trustProxy, 0);
  assert.ok(dev.secret.length >= 32);
  assert.equal(loadConfig({ ...base, MINNEBOK_DEV: '1' }).dev, true);
});

test('oppsett: produksjon nekter å starte usikkert', () => {
  const prod = { NODE_ENV: 'production', PUBLIC_URL: 'https://minnebok.example.no', SMS_PROVIDER: 'twilio' };
  assert.equal(loadConfig({ ...base, ...prod }).secure, true);
  refuses({ ...prod, SMS_PROVIDER: 'console' }, /console/);
  refuses({ ...prod, SMS_PROVIDER: undefined }, /console/);
  refuses({ ...prod, MINNEBOK_DEV: '1' }, /MINNEBOK_DEV/);
  refuses({ ...prod, PUBLIC_URL: 'http://minnebok.example.no' }, /https/);
});

test('oppsett: skrivefeil gir forståelige meldinger', () => {
  refuses({ PORT: 'åtti' }, /PORT/);
  refuses({ PORT: '70000' }, /PORT/);
  refuses({ PUBLIC_URL: 'minnebok' }, /PUBLIC_URL/);
  refuses({ PUBLIC_URL: 'https://example.no/minnebok' }, /uten sti/);
  refuses({ SIGNUP_MODE: 'alle' }, /SIGNUP_MODE/);
  refuses({ SMS_PROVIDER: 'telenor' }, /SMS_PROVIDER/);
  refuses({ ALLOWED_COUNTRY_CODES: '47' }, /landskode/);
  refuses({ SECRET: 'kort' }, /SECRET/);
  refuses({ TRUST_PROXY: 'ja' }, /TRUST_PROXY/);
  assert.deepEqual(loadConfig({ ...base, ALLOWED_COUNTRY_CODES: '+47, +46' }).allowedCountryCodes, ['+47', '+46']);
});

test('misbruksteller: kvoten brukes opp og frigjøres når vinduet har passert', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { limiter } = app.services;
  const rule = { max: 3, windowMs: HOUR, message: 'For mange forsøk.' };
  for (let i = 0; i < 3; i += 1) limiter.consume('sms', '+4791234567', rule);
  assert.throws(
    () => limiter.consume('sms', '+4791234567', rule),
    (error) => error.status === 429 && error.extra.retryAfter > 3500 && error.headers['retry-after'] === String(error.extra.retryAfter),
  );
  // Andre numre og andre typer hendelser har egne kvoter.
  limiter.consume('sms', '+4798765432', rule);
  limiter.consume('verify_fail', '+4791234567', rule);
  app.clock.advance(HOUR + 1000);
  limiter.consume('sms', '+4791234567', rule);
  assert.equal(limiter.count('sms', '+4791234567', HOUR), 1);
  limiter.reset('sms', '+4791234567');
  assert.equal(limiter.count('sms', '+4791234567', HOUR), 0);
});
