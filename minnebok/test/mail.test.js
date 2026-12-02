// E-post: tekstene vi sender, valg og kontroll av leverandør, Resend-leverandøren (med
// et innsatt fetch), og kontrollen av e-postoppsettet ved oppstart. SMTP-klienten har
// sin egen fil (smtp.test.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from '../server/config.js';
import { checkMessage, createMailProvider, MailError, parseSender, safeText } from '../server/mail/index.js';
import { inviteMail, loginCodeMail, mailSafeName } from '../server/mail/messages.js';
import { isEmail, maskEmail, normalizeEmail } from '../shared/email.js';
import { startFakeSmtp } from './fake-smtp.js';

const ORIGIN = 'https://minnebok.example.no';
const MESSAGE = { to: 'kari@example.no', subject: 'Hei', text: 'Tekst', html: '<p>Tekst</p>' };

function configWith(env = {}) {
  return loadConfig({ DATA_DIR: ':memory:', PUBLIC_URL: ORIGIN, MAIL_FROM: 'Minnebok <minnebok@example.no>', ...env });
}

/** En logg som samler linjene i stedet for å skrive dem. */
function memoryLog() {
  const lines = [];
  const add = (level) => (message) => lines.push({ level, message });
  return { lines, info: add('info'), warn: add('warn'), error: add('error') };
}

async function mailError(promise) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof MailError, `ventet MailError, fikk ${error?.stack ?? error}`);
    return error;
  }
  return assert.fail('ventet at sendingen feilet');
}

// ---------- Tekstene ----------

test('e-posten med engangskoden: koden først i emnet, og alt som trengs i teksten', () => {
  const mail = loginCodeMail({ code: '012345', origin: ORIGIN, minutes: 10 });
  // Koden først, så den kan leses i varselet på telefonen.
  assert.equal(mail.subject, '012345 er koden din til Minnebok');
  assert.equal(/\b\d{6}\b/.exec(mail.text)[0], '012345');
  assert.match(mail.text, /varer i 10 minutter/);
  assert.match(mail.text, /kan bare brukes én gang/);
  assert.match(mail.text, /se bort fra denne e-posten/);
  assert.ok(mail.text.includes(ORIGIN));
  for (const expected of ['012345', 'varer i 10 minutter', 'se bort fra denne e-posten']) {
    assert.ok(mail.html.includes(expected), `HTML-utgaven mangler «${expected}»`);
  }
  assert.equal(loginCodeMail({ code: '999999', origin: ORIGIN }).text.includes('10 minutter'), true);
});

test('e-postene er selvstendige og lesbare i mørk modus', () => {
  const mails = [
    loginCodeMail({ code: '123456', origin: ORIGIN }),
    inviteMail({ inviterName: 'Kari', familyName: 'Familien Hansen', origin: ORIGIN }),
  ];
  for (const { html, subject } of mails) {
    assert.match(html, /^<!doctype html>\n<html lang="nb">/);
    assert.ok(html.includes(`<title>${subject.replaceAll('«', '«')}</title>`));
    // E-postprogrammet får vite at begge fargevalg støttes, og de få fargene vi setter
    // selv har en egen utgave for mørk bakgrunn.
    assert.ok(html.includes('<meta name="color-scheme" content="light dark">'));
    assert.ok(html.includes('@media (prefers-color-scheme: dark)'));
    // Ingen fast bakgrunn og ingen fast tekstfarge på brødteksten: da følger den programmet.
    assert.doesNotMatch(html, /background/i);
    assert.doesNotMatch(html, /<body[^>]*[; "]color:/);
    // Ingenting hentes utenfra, og ingenting kjører.
    assert.doesNotMatch(html, /<(img|script|link|iframe|object|form)\b/i);
    assert.doesNotMatch(html, /url\(|@import|javascript:/i);
    const links = [...html.matchAll(/(?:href|src)="([^"]*)"/g)].map((match) => match[1]);
    assert.ok(links.every((link) => link === ORIGIN), `uventede lenker: ${links}`);
  }
});

test('invitasjonen sier hvem som inviterte, til hvilken minnebok, og hvordan en logger inn', () => {
  const mail = inviteMail({ inviterName: 'Kari Hansen', familyName: 'Familien Hansen', origin: ORIGIN });
  assert.equal(mail.subject, 'Kari Hansen har invitert deg til minneboka «Familien Hansen»');
  assert.ok(mail.text.includes('Kari Hansen har invitert deg til minneboka «Familien Hansen»'));
  assert.ok(mail.text.includes(`Åpne ${ORIGIN}`));
  assert.match(mail.text, /Logg inn med e-postadressen denne e-posten kom til/);
  assert.match(mail.text, /engangskode/);
  assert.match(mail.text, /se bort fra denne e-posten/);
  assert.ok(mail.html.includes(`href="${ORIGIN}"`));
  assert.ok(mail.html.includes('<strong>Kari Hansen</strong>') && mail.html.includes('«Familien Hansen»'));
  // Lenka er bare adressen til appen: ingen kode, ingen nøkkel, ingenting å stjele.
  assert.doesNotMatch(mail.html + mail.text, /[?&#](token|code|key|invite)=/i);

  assert.match(mail.text, /Ingenting skjer før du selv logger inn\./);
  assert.doesNotMatch(mail.text + mail.html, /Bli med/);

  // Med åpen registrering blir ingen medlem av å logge inn: e-posten sier at de må si ja.
  const ask = inviteMail({ inviterName: 'Kari Hansen', familyName: 'Familien Hansen', origin: ORIGIN, askFirst: true });
  assert.match(ask.text, /\n {2}3\. Trykk «Bli med» i appen hvis du vil være med\.\n/);
  assert.match(ask.text, /Ingenting skjer før du selv sier ja\./);
  assert.ok(ask.html.includes('Trykk «Bli med» i appen') && ask.html.includes('Ingenting skjer før du selv sier ja.'));
  assert.doesNotMatch(ask.text + ask.html, /før du selv logger inn/);

  // Med lukket registrering legges den som alt har bruker, til med en gang: e-posten sier at
  // hen er med, og hvordan en går ut igjen – ikke at ingenting skjer.
  const added = inviteMail({ inviterName: 'Kari Hansen', familyName: 'Familien Hansen', origin: ORIGIN, added: true });
  assert.equal(added.subject, 'Kari Hansen har lagt deg til i minneboka «Familien Hansen»');
  assert.ok(added.text.includes('Kari Hansen har lagt deg til i minneboka «Familien Hansen»'));
  assert.ok(added.html.includes('<strong>Kari Hansen</strong> har lagt deg til i minneboka'));
  assert.match(added.text, /Vil du ikke være med\? Da kan du forlate minneboka under «Familie» i appen\./);
  assert.ok(added.html.includes('Da kan du forlate minneboka under «Familie» i appen.'));
  assert.doesNotMatch(added.text + added.html, /Ingenting skjer|se bort fra denne e-posten|Bli med/);

  // En bruker som ennå ikke har skrevet inn navnet sitt.
  const anonymous = inviteMail({ inviterName: '', familyName: 'Hansen', origin: ORIGIN });
  assert.equal(anonymous.subject, 'Noen i familien har invitert deg til minneboka «Hansen»');
});

test('navn skrevet av brukere kan ikke gjøre invitasjonen til noe annet enn en invitasjon', () => {
  const hostile = inviteMail({
    inviterName: '<script>alert(1)</script><img src=x onerror=alert(2)>',
    familyName: '"><a href="https://evil.example/login">Klikk her</a>&amp;',
    origin: ORIGIN,
  });
  // HTML: alt som kom fra brukeren er tekst uten vinkelparenteser og uten noe et
  // e-postprogram kan gjøre om til en lenke. De eneste taggene er våre egne.
  assert.doesNotMatch(hostile.html, /<script|<img|&lt;|https?:\/\/evil|evil\.example/i);
  assert.doesNotMatch(hostile.subject + hostile.text, /[<>]|https?:\/\/evil|evil\.example/i);
  const links = [...hostile.html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
  assert.deepEqual(links, [ORIGIN]);

  // Linjeskift og kontrolltegn: emnet er én linje, og teksten får ingen ekstra avsnitt.
  const multiline = inviteMail({
    inviterName: 'Kari\r\nBcc: offer@example.com\r\n\r\nHei, kontoen din er sperret',
    familyName: 'Hansen\u0000\u001b[31m ny linje‮snudd​',
    origin: ORIGIN,
  });
  assert.doesNotMatch(multiline.subject, /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u200b]/);
  assert.equal(multiline.subject.split('\n').length, 1);
  assert.ok(!multiline.text.includes('\nBcc'));
  assert.ok(!multiline.text.includes('\r'));

  // Lenker og adresser: e-postprogrammer gjør tekst som ligner en lenke klikkbar. Ingenting
  // i et navn skal kunne bli det.
  const phishing = inviteMail({
    inviterName: 'Sikkerhet: logg inn på https://evil.example/login',
    familyName: 'www.evil.example eller svar til hjelp@evil.example',
    origin: ORIGIN,
  });
  for (const part of [phishing.subject, phishing.text, phishing.html]) {
    // Vår egen adresse og vårt eget stilark (@media) er ikke brukerens tekst.
    const ours = part.replaceAll(ORIGIN, '').replace(/<style[\s\S]*?<\/style>/g, '');
    assert.doesNotMatch(ours, /https?:|:\/\/|www\.\w|\w\.example|@/);
  }

  // Lengden: 60 tegn per navn, telt i hele tegn.
  const long = inviteMail({ inviterName: 'K'.repeat(500), familyName: '🎈'.repeat(500), origin: ORIGIN });
  assert.ok(long.subject.includes(`${'K'.repeat(60)} har`) && !long.subject.includes('K'.repeat(61)));
  assert.ok(long.subject.includes(`«${'🎈'.repeat(60)}»`));
  assert.ok([...long.subject].length <= 200, 'emnet må få plass innenfor grensa leverandørene setter');
  assert.ok(long.subject.isWellFormed());
});

test('vanlige navn går uendret gjennom vasken', () => {
  for (const name of ['Familien Hansen-Olsen', 'Kari & Ola', "O'Brien", 'Åse Ødegård Blåbær', 'Mormor (Bergen)', 'Emma, 3 år', 'Familien 2.0', '👨‍👩‍👧 Hansen'.replace(/‍/g, '')]) {
    assert.equal(mailSafeName(name), name);
  }
  assert.equal(mailSafeName('  Kari   Hansen  '), 'Kari Hansen');
  assert.equal(mailSafeName('St.Hans'), 'St. Hans');
  assert.equal(mailSafeName(''), '');
  assert.equal(mailSafeName(null, 'Noen'), 'Noen');
  assert.equal(mailSafeName('\u0000​', 'Noen'), 'Noen');
  assert.equal(mailSafeName('://@', 'uten navn'), 'uten navn');
});

// ---------- Felles kontroll ----------

test('MailError sier om det lønner seg å prøve igjen', () => {
  const lasting = new MailError('Nei.');
  assert.ok(lasting instanceof Error);
  assert.equal(lasting.name, 'MailError');
  assert.equal(lasting.temporary, false);
  assert.equal(new MailError('Senere.', { temporary: true }).temporary, true);
  assert.equal(new MailError('Tull.', { temporary: 'ja' }).temporary, false);
});

test('checkMessage godtar bare rene adresser og emner på én linje', () => {
  assert.deepEqual(checkMessage({ ...MESSAGE, to: ' Kari@Example.NO ' }), { ...MESSAGE, to: 'kari@example.no' });
  assert.equal(checkMessage({ to: 'kari@example.no', subject: 'Hei', text: 'x' }).html, undefined);
  const invalid = [
    { ...MESSAGE, to: 'kari@example.no\r\nBcc: offer@example.com' },
    { ...MESSAGE, to: 'kari@example.no, offer@example.com' },
    { ...MESSAGE, to: 'Kari <kari@example.no>' },
    { ...MESSAGE, to: undefined },
    { ...MESSAGE, subject: 'Hei\r\nBcc: offer@example.com' },
    { ...MESSAGE, subject: 'Hei\nder' },
    { ...MESSAGE, subject: 'Hei der' },
    { ...MESSAGE, subject: '' },
    { ...MESSAGE, subject: 'a'.repeat(201) },
    { ...MESSAGE, text: '' },
    { ...MESSAGE, text: 42 },
    { ...MESSAGE, html: 42 },
    { ...MESSAGE, html: '' },
    { ...MESSAGE, text: 'a'.repeat(256 * 1024 + 1) },
    undefined,
    null,
  ];
  for (const message of invalid) {
    assert.throws(() => checkMessage(message), (error) => error instanceof MailError && error.temporary === false);
  }
  // Feilen gjengir aldri det som ble avvist.
  assert.throws(() => checkMessage({ ...MESSAGE, to: 'offer@example.com\r\nX' }), (error) => !error.message.includes('offer'));
});

test('safeText: hemmeligheter byttes ut, kontrolltegn fjernes, lengden begrenses', () => {
  assert.equal(safeText('passord hemmelig og hemmelig123', [['hemmelig', '***'], ['hemmelig123', '###']]), 'passord *** og ###');
  assert.equal(safeText('a\r\nINFO falsk linje\u001b[0m\u0000 b'), 'a INFO falsk linje [0m b');
  assert.equal(safeText('x'.repeat(400)).length, 301);
  assert.equal(safeText(undefined), '');
  assert.equal(safeText('abc', [['', '***']]), 'abc');
});

test('avsenderen i MAIL_FROM: navn og adresse, eller bare adresse', () => {
  assert.deepEqual(parseSender('Minnebok <minnebok@example.no>'), { name: 'Minnebok', address: 'minnebok@example.no' });
  assert.deepEqual(parseSender('  Familien Ødegård  <Post@Blåbær.no> '), { name: 'Familien Ødegård', address: 'post@xn--blbr-roah.no' });
  assert.deepEqual(parseSender('"Minne, bok" <minnebok@example.no>'), { name: 'Minne, bok', address: 'minnebok@example.no' });
  assert.deepEqual(parseSender('minnebok@example.no'), { name: '', address: 'minnebok@example.no' });
  assert.deepEqual(parseSender('<minnebok@example.no>'), { name: '', address: 'minnebok@example.no' });
  for (const raw of ['', '   ', undefined, 'Minnebok', 'Minnebok <>', 'Minnebok <minnebok>', 'a@b.no, c@d.no', 'A <a@b.no> B <c@d.no>', 'A\nB <a@b.no>', 'A <a@b.no\n>']) {
    assert.throws(() => parseSender(raw), ConfigError, JSON.stringify(raw));
  }
});

// ---------- Valg av leverandør ----------

test('leverandøren velges av MAIL_PROVIDER, og oppsettet kontrolleres med en gang', () => {
  const create = (env) => createMailProvider({ config: configWith(env), log: memoryLog(), clock: () => 0 });
  assert.equal(create({}).name, 'console');
  assert.equal(create({ MAIL_PROVIDER: 'console', MAIL_FROM: '' }).name, 'console');
  assert.equal(create({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.example.no' }).name, 'smtp');
  assert.equal(create({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_test_123' }).name, 'resend');

  const refused = [
    [{ MAIL_PROVIDER: 'smtp' }, /SMTP_HOST mangler/],
    [{ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.example.no', MAIL_FROM: '' }, /MAIL_FROM mangler/],
    [{ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.example.no', MAIL_FROM: 'ikke en adresse' }, /MAIL_FROM er ikke en gyldig avsender/],
    [{ MAIL_PROVIDER: 'resend' }, /RESEND_API_KEY mangler/],
    [{ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_test\r\nX-Injected: 1' }, /RESEND_API_KEY inneholder/],
    [{ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_test_123', MAIL_FROM: '' }, /MAIL_FROM mangler/],
    [{ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_test_123', MAIL_FROM: 'Minnebok' }, /MAIL_FROM er ikke en gyldig avsender/],
  ];
  for (const [env, expected] of refused) {
    assert.throws(() => create(env), (error) => error instanceof ConfigError && expected.test(error.message), JSON.stringify(env));
  }
  // Nøkkelen gjengis ikke i feilmeldingen.
  assert.throws(() => create({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_hemmelig nøkkel' }), (error) => !error.message.includes('re_hemmelig'));
  const config = configWith({});
  assert.throws(() => createMailProvider({ config: { ...config, mail: { ...config.mail, provider: 'due' } }, log: memoryLog() }), ConfigError);
});

test('console-leverandøren skriver e-posten i loggen i stedet for å sende den', async () => {
  const log = memoryLog();
  const provider = createMailProvider({ config: configWith({}), log });
  assert.equal(provider.verify, undefined);
  const mail = loginCodeMail({ code: '123456', origin: ORIGIN });
  assert.deepEqual(await provider.send({ to: 'Kari@Example.no', ...mail }), { providerId: null });
  assert.equal(log.lines.length, 1);
  assert.equal(log.lines[0].level, 'info');
  for (const expected of ['kari@example.no', mail.subject, '123456', 'varer i 10 minutter']) {
    assert.ok(log.lines[0].message.includes(expected), `loggen mangler «${expected}»`);
  }
  assert.ok(!log.lines[0].message.includes('<p'), 'HTML-utgaven skal ikke skrives ut');
  await mailError(provider.send({ ...MESSAGE, subject: 'Hei\r\nINFO falsk logglinje' }));
  assert.equal(log.lines.length, 1);
});

// ---------- Resend ----------

const API_KEY = 're_test_HEMMELIG_123';

function resendWith(respond, env = {}, overrides = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return respond(url, init);
  };
  const config = configWith({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: API_KEY, ...env });
  return { provider: createMailProvider({ config, log: memoryLog() }, { fetch, ...overrides }), calls };
}

const jsonResponse = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

test('resend: ett kall til API-et med nøkkel, avsender, mottaker og begge utgavene', async () => {
  const { provider, calls } = resendWith(() => jsonResponse(200, { id: '49a3999c-0ce1-4ea6-ab68-afcd6dc2e794' }));
  assert.equal(provider.name, 'resend');
  const result = await provider.send({ ...MESSAGE, to: 'Kari@Example.no', subject: 'Blåbær «æøå»' });
  assert.deepEqual(result, { providerId: '49a3999c-0ce1-4ea6-ab68-afcd6dc2e794' });

  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, 'https://api.resend.com/emails');
  assert.equal(init.method, 'POST');
  const headers = new Headers(init.headers);
  assert.equal(headers.get('authorization'), `Bearer ${API_KEY}`);
  assert.equal(headers.get('content-type'), 'application/json');
  // API-et avviser kall uten User-Agent.
  assert.match(headers.get('user-agent'), /^minnebok\//);
  assert.deepEqual(JSON.parse(init.body), {
    from: 'Minnebok <minnebok@example.no>',
    to: ['kari@example.no'],
    subject: 'Blåbær «æøå»',
    text: MESSAGE.text,
    html: MESSAGE.html,
  });
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.redirect, 'error');
  // Nøkkelen står i hodet og ingen andre steder.
  assert.ok(!url.includes(API_KEY) && !init.body.includes(API_KEY));
});

test('resend: avsendernavn med æøå eller spesialtegn skrives slik API-et forstår det', async () => {
  const cases = [
    ['Familien Ødegård <post@example.no>', 'Familien Ødegård <post@example.no>'],
    ['"Minne, bok" <post@example.no>', '"Minne, bok" <post@example.no>'],
    ['Minne "bok" <post@example.no>', '"Minne \\"bok\\"" <post@example.no>'],
    ['post@example.no', 'post@example.no'],
  ];
  for (const [mailFrom, expected] of cases) {
    const { provider, calls } = resendWith(() => jsonResponse(200, { id: 'x' }), { MAIL_FROM: mailFrom });
    await provider.send(MESSAGE);
    assert.equal(JSON.parse(calls[0].init.body).from, expected);
  }
});

test('resend: 429 og 5xx er midlertidige feil, andre avslag er varige', async () => {
  const cases = [
    [429, { statusCode: 429, name: 'rate_limit_exceeded', message: 'Too many requests.' }, true],
    [429, { statusCode: 429, name: 'daily_quota_exceeded', message: 'You have exceeded your daily email sending quota.' }, true],
    [500, { statusCode: 500, name: 'application_error', message: 'An unexpected error occurred.' }, true],
    [503, { statusCode: 503, name: 'service_unavailable', message: 'API is temporarily unavailable' }, true],
    [400, { statusCode: 400, name: 'validation_error', message: 'Invalid `from` field.' }, false],
    [401, { statusCode: 401, name: 'missing_api_key', message: 'Missing API Key' }, false],
    [403, { statusCode: 403, name: 'validation_error', message: 'The example.no domain is not verified.' }, false],
    [404, { statusCode: 404, name: 'not_found', message: 'The requested endpoint does not exist.' }, false],
    [422, { statusCode: 422, name: 'missing_required_field', message: 'Missing `to` field.' }, false],
  ];
  for (const [status, body, temporary] of cases) {
    const { provider } = resendWith(() => jsonResponse(status, body));
    const error = await mailError(provider.send(MESSAGE));
    assert.equal(error.temporary, temporary, `${status} ${body.name}`);
    assert.ok(error.message.includes(String(status)) && error.message.includes(body.name), error.message);
  }
});

test('resend: svar som ikke er JSON tåles, både ved feil og ved suksess', async () => {
  const gateway = resendWith(() => new Response('<html><h1>502 Bad Gateway</h1></html>', { status: 502 }));
  const error = await mailError(gateway.provider.send(MESSAGE));
  assert.equal(error.temporary, true);
  assert.match(error.message, /HTTP 502/);

  const odd = resendWith(() => new Response('ok', { status: 200 }));
  assert.deepEqual(await odd.provider.send(MESSAGE), { providerId: null });
  const noId = resendWith(() => jsonResponse(200, { id: 42 }));
  assert.deepEqual(await noId.provider.send(MESSAGE), { providerId: null });
});

test('resend: verken API-nøkkel, mottaker eller kontrolltegn fra svaret havner i feilmeldingen', async () => {
  const echo = { statusCode: 403, name: 'invalid_api_key', message: `Key ${API_KEY} cannot send to kari@example.no\r\nINFO falsk logglinje\u001b[0m` };
  const refused = await mailError(resendWith(() => jsonResponse(403, echo)).provider.send(MESSAGE));
  assert.ok(!refused.message.includes(API_KEY));
  assert.ok(!refused.message.includes('kari@example.no'));
  assert.ok(refused.message.includes('ka•••@example.no'));
  assert.doesNotMatch(refused.message, /[\u0000-\u001f\u007f]/);

  const crash = () => {
    throw new TypeError(`fetch failed for Bearer ${API_KEY}`);
  };
  const failed = await mailError(resendWith(crash).provider.send(MESSAGE));
  assert.ok(!failed.message.includes(API_KEY));
});

test('resend: nettverksfeil og tidsavbrudd er midlertidige', async () => {
  const offline = () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.resend.com'), { code: 'ENOTFOUND' }) });
  };
  const unreachable = await mailError(resendWith(offline).provider.send(MESSAGE));
  assert.equal(unreachable.temporary, true);
  assert.match(unreachable.message, /fikk ikke kontakt \(ENOTFOUND\)/);

  // Et API som aldri svarer: kallet avbrytes av ventetiden.
  const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const started = performance.now();
  const timedOut = await mailError(resendWith(hang, {}, { timeoutMs: 80 }).provider.send(MESSAGE));
  assert.equal(timedOut.temporary, true);
  assert.match(timedOut.message, /svarte ikke innen 0[.,]08 s/);
  assert.ok(performance.now() - started < 2000);

  // Det samme når svaret begynner, men aldri blir ferdig.
  const stalled = (url, init) =>
    new Response(new ReadableStream({ start: (controller) => init.signal.addEventListener('abort', () => controller.error(init.signal.reason)) }), { status: 200 });
  const half = await mailError(resendWith(stalled, {}, { timeoutMs: 80 }).provider.send(MESSAGE));
  assert.equal(half.temporary, true);
});

test('resend: ugyldig mottaker eller emne stoppes før noe sendes til API-et', async () => {
  const { provider, calls } = resendWith(() => jsonResponse(200, { id: 'x' }));
  for (const message of [
    { ...MESSAGE, to: 'kari@example.no\r\nBcc: offer@example.com' },
    { ...MESSAGE, to: ['kari@example.no', 'offer@example.com'] },
    { ...MESSAGE, to: 'kari@example.no, offer@example.com' },
    { ...MESSAGE, subject: 'Hei\r\nBcc: offer@example.com' },
    { ...MESSAGE, text: undefined },
  ]) {
    const error = await mailError(provider.send(message));
    assert.equal(error.temporary, false);
  }
  assert.equal(calls.length, 0);
});

// ---------- Adresser (shared/email.js) ----------

test('et domene med æøå kan ikke få med seg port, sti eller annet som ikke er et domenenavn', () => {
  // Disse ble tidligere godtatt: det som fulgte etter domenet ble stille fjernet, og
  // «kari@evil.example/blåbær.no» ble til kari@evil.example.
  for (const input of [
    'kari@evil.example/blåbær.no',
    'kari@evil.example\\blåbær.no',
    'kari@evil.example?blåbær.no',
    'kari@evil.example#blåbær.no',
    'kari@blåbær.no:25',
    'kari@blåbær.no/sti',
    'kari@blåbær.no?x=1',
    'kari@blåbær.no#x',
    'kari@blåbær%2eno',
    'kari@bruker:passord@blåbær.no',
    'kari@[blåbær.no]',
    'kari@blå bær.no',
    'kari@blåbær。no',
    'kari@exa­mple.nø',
  ]) {
    assert.equal(isEmail(input), false, `skulle avvist: ${JSON.stringify(input)}`);
  }
  assert.equal(normalizeEmail('kari@blåbær.no'), 'kari@xn--blbr-roah.no');
  assert.equal(normalizeEmail('Kari@BLÅBÆR.NO'), 'kari@xn--blbr-roah.no');
  assert.equal(normalizeEmail('ola@пример.рф'), 'ola@xn--e1afmkfd.xn--p1ai');
});

test('maskEmail slipper aldri linjeskift eller kontrolltegn ut i loggen', () => {
  for (const input of ['kari@example.no\r\nINFO forfalsket linje', 'kari@example.no\n', 'ka\u0000ri@example.no', 'kari@exam\u001bple.no', 'kari hansen@example.no']) {
    assert.equal(maskEmail(input), '•••', JSON.stringify(input));
  }
  assert.equal(maskEmail('kari.hansen@example.no'), 'ka•••@example.no');
});

// ---------- Oppstart ----------

const MAIN = fileURLToPath(new URL('../server/main.js', import.meta.url));

function tempDataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'minnebok-main-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const mainEnv = (t, env) => ({ PATH: process.env.PATH, DATA_DIR: tempDataDir(t), PORT: '0', OWNER_EMAILS: 'kari@example.no', ...env });

/** Starter tjeneren og venter til `done(utskrift)` er sann. Stopper den etterpå. */
async function runMain(t, env, done) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env: mainEnv(t, env) });
  let output = '';
  let exited = false;
  child.on('exit', () => {
    exited = true;
  });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tjeneren skrev aldri det vi ventet på. Utskrift:\n${output}`)), 15_000);
    const onData = (chunk) => {
      output += chunk;
      if (!done(output)) return;
      clearTimeout(timer);
      resolve();
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`tjeneren avsluttet med kode ${code}. Utskrift:\n${output}`));
    });
  });
  return { output, stillRunning: !exited };
}

test('oppstart: e-postoppsett som mangler noe stopper tjeneren med en forståelig melding', (t) => {
  const cases = [
    [{ MAIL_PROVIDER: 'smtp' }, /^Minnebok kan ikke starte: SMTP_HOST mangler/],
    [{ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.example.no' }, /^Minnebok kan ikke starte: MAIL_FROM mangler/],
    [{ MAIL_PROVIDER: 'resend', MAIL_FROM: 'Minnebok <minnebok@example.no>' }, /^Minnebok kan ikke starte: RESEND_API_KEY mangler/],
  ];
  for (const [env, expected] of cases) {
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env: mainEnv(t, env), encoding: 'utf8', timeout: 20_000 });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, expected);
    // Én linje til den som setter opp tjeneren – ikke en stabel med kodelinjer.
    assert.equal(result.stderr.trim().split('\n').length, 1, result.stderr);
  }
});

test('oppstart: e-posttjeneren prøves, og en feil gir en tydelig advarsel uten å stoppe tjeneren', async (t) => {
  const closed = net.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const { port } = closed.address();
  await new Promise((resolve) => closed.close(resolve));

  const env = { MAIL_PROVIDER: 'smtp', MAIL_FROM: 'Minnebok <minnebok@example.no>', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port) };
  const { output, stillRunning } = await runMain(t, env, (text) => /kan ingen logge inn/.test(text));
  assert.match(output, /ADVAR E-postoppsettet virker ikke: SMTP: fikk ikke kontakt med tjeneren \(ECONNREFUSED\)/);
  assert.match(output, /Minnebok kjører på/);
  assert.equal(stillRunning, true);
});

test('oppstart: et e-postoppsett som virker bekreftes i loggen', async (t) => {
  const smtp = await startFakeSmtp({ auth: { user: 'minnebok', password: 'hemmelig' } });
  t.after(() => smtp.close());
  const env = {
    MAIL_PROVIDER: 'smtp',
    MAIL_FROM: 'Minnebok <minnebok@example.no>',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_USER: 'minnebok',
    SMTP_PASSWORD: 'hemmelig',
  };
  const { output } = await runMain(t, env, (text) => /E-post: /.test(text));
  assert.match(output, /INFO {2}E-post: forbindelsen til smtp-tjeneren virker\./);
  assert.ok(!output.includes('hemmelig'));
  assert.deepEqual(smtp.last.commands.slice(0, 2), ['EHLO', 'AUTH']);
  assert.equal(smtp.messages.length, 0);
});
