// SMTP-klienten prøvd mot en falsk tjener (test/fake-smtp.js): hele samtalen, kryptering,
// innlogging, avslag, taushet – og forsøk på å lure inn ekstra kommandoer og hodefelt.

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { ConfigError, loadConfig } from '../server/config.js';
import { MailError } from '../server/mail/index.js';
import { buildMessage, clientNameFor, createSmtpProvider, encodeData, parseCapabilities, smtpSend } from '../server/mail/smtp.js';
import { DROP, generateCertificates, SILENT, startFakeSmtp, startSilentServer } from './fake-smtp.js';
import { T0 } from './helpers.js';

// Et navn som ikke er denne maskinen, så reglene for «ekte» tjenere gjelder. Navnet slås
// opp til 127.0.0.1 av `lookup` under, der den falske tjeneren står.
const REMOTE = 'smtp.minnebok.test';
const lookup = (hostname, options, callback) =>
  options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4);

const certs = generateCertificates([REMOTE, 'localhost']);
const needsTls = certs ? {} : { skip: 'openssl finnes ikke på denne maskinen: TLS-testene kan ikke lage sertifikat og hoppes over' };
const trusted = () => ({ lookup, tls: { ca: certs.valid.cert } });

const MESSAGE = {
  to: 'kari@example.no',
  subject: '123456 er koden din til Minneboka',
  text: 'Koden din er 123456.\nDen varer i 10 minutter.\n',
  html: '<p>Koden din er <strong>123456</strong>.</p>',
};
const CREDENTIALS = { user: 'minnebok@example.no', password: 'hemmelig pæssord 123' };
const WITH_LOGIN = { SMTP_USER: CREDENTIALS.user, SMTP_PASSWORD: CREDENTIALS.password };
const b64 = (value) => Buffer.from(value, 'utf8').toString('base64');

async function fakeServer(t, options) {
  const server = await startFakeSmtp(options);
  t.after(() => server.close());
  return server;
}

function configFor(server, env = {}) {
  return loadConfig({
    DATA_DIR: ':memory:',
    PUBLIC_URL: 'https://minnebok.example.no',
    MAIL_PROVIDER: 'smtp',
    MAIL_FROM: 'Minnebok <minnebok@example.no>',
    SMTP_HOST: server.host,
    SMTP_PORT: String(server.port),
    ...env,
  });
}

function providerFor(server, env = {}, overrides = {}) {
  return createSmtpProvider({ config: configFor(server, env), clock: () => T0 }, { timeoutMs: 2000, ...overrides });
}

/** Innstillingene smtpSend() trenger, for testene som sender en rå melding. */
function settingsFor(server, extra = {}) {
  return {
    host: server.host,
    port: server.port,
    secure: false,
    user: '',
    password: '',
    clientName: '[127.0.0.1]',
    timeoutMs: 2000,
    tlsOptions: {},
    lookup: undefined,
    ...extra,
  };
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

/** Lar tjeneren bli ferdig med det klienten rakk å sende før forbindelsen ble stengt. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** Hodefelt (brettede linjer satt sammen igjen) og innhold. */
function parseMessage(data) {
  const split = data.indexOf('\r\n\r\n');
  const head = data.slice(0, split);
  const headers = new Map();
  for (const line of head.replace(/\r\n(?=[ \t])/g, '').split('\r\n')) {
    const colon = line.indexOf(':');
    headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  return { headers, headerLines: head.split('\r\n'), body: data.slice(split + 4) };
}

/** Delene i en multipart-melding, dekodet fra base64: [{ type, text }]. */
function parseParts(message) {
  const boundary = /boundary="([^"]+)"/.exec(message.headers.get('content-type'))[1];
  const chunks = message.body.split(`--${boundary}`);
  assert.equal(chunks.at(-1).trim(), '--', 'meldingen skal slutte med avsluttende skille');
  return chunks.slice(1, -1).map((chunk) => {
    const part = parseMessage(chunk.replace(/^\r\n/, ''));
    assert.equal(part.headers.get('content-transfer-encoding'), 'base64');
    return { type: part.headers.get('content-type'), text: Buffer.from(part.body, 'base64').toString('utf8') };
  });
}

/** Kodede ord (RFC 2047) → tekst. Luft mellom to kodede ord hører ikke med. */
function decodeWords(value) {
  return value
    .replace(/(\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g, (match, encoded) => Buffer.from(encoded, 'base64').toString('utf8'));
}

// ---------- Hele samtalen ----------

test('en e-post leveres: konvolutt, hodefelt og begge utgavene av innholdet', async (t) => {
  const server = await fakeServer(t);
  const result = await providerFor(server).send(MESSAGE);

  assert.equal(server.messages.length, 1);
  assert.deepEqual(server.violations, []);
  assert.deepEqual(server.last.commands, ['EHLO', 'MAIL', 'RCPT', 'DATA', 'QUIT']);
  assert.equal(server.last.ehlo, 'minnebok.example.no');
  const [mail] = server.messages;
  assert.equal(mail.from, 'minnebok@example.no');
  assert.deepEqual(mail.to, ['kari@example.no']);

  const message = parseMessage(mail.data);
  assert.equal(message.headers.get('date'), 'Mon, 15 Jun 2026 10:00:00 +0000');
  assert.equal(message.headers.get('from'), '"Minnebok" <minnebok@example.no>');
  assert.equal(message.headers.get('to'), 'kari@example.no');
  assert.equal(message.headers.get('subject'), MESSAGE.subject);
  assert.match(message.headers.get('message-id'), /^<[a-z0-9]+\.[0-9a-f]{24}@minnebok\.example\.no>$/);
  assert.equal(result.providerId, message.headers.get('message-id'));
  assert.equal(message.headers.get('mime-version'), '1.0');
  assert.equal(message.headers.get('auto-submitted'), 'auto-generated');
  assert.match(message.headers.get('content-type'), /^multipart\/alternative; boundary="/);

  const parts = parseParts(message);
  assert.deepEqual(parts.map((part) => part.type), ['text/plain; charset=utf-8', 'text/html; charset=utf-8']);
  // Linjeskift i teksten er CRLF, slik MIME krever.
  assert.equal(parts[0].text, MESSAGE.text.replaceAll('\n', '\r\n'));
  assert.equal(parts[1].text, MESSAGE.html);
  // 7-bits ASCII og korte linjer hele veien: går gjennom enhver tjener uendret.
  assert.ok(mail.longestLine <= 76, `lengste linje er ${mail.longestLine}`);
  assert.match(mail.raw, /^[\x00-\x7f]*$/);
});

test('to e-poster får hver sin Message-ID', async (t) => {
  const server = await fakeServer(t);
  const provider = providerFor(server);
  const first = await provider.send(MESSAGE);
  const second = await provider.send(MESSAGE);
  assert.notEqual(first.providerId, second.providerId);
  assert.equal(server.messages.length, 2);
});

test('svar i småbiter og over flere linjer leses riktig', async (t) => {
  const server = await fakeServer(t, { chunked: true, auth: CREDENTIALS });
  await providerFor(server, WITH_LOGIN).send(MESSAGE);
  assert.equal(server.messages.length, 1);
  assert.deepEqual(server.violations, []);
});

test('uten HTML sendes en ren tekstmelding', async (t) => {
  const server = await fakeServer(t);
  await providerFor(server).send({ to: MESSAGE.to, subject: MESSAGE.subject, text: 'Bare tekst, med æøå.' });
  const message = parseMessage(server.messages[0].data);
  assert.equal(message.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(Buffer.from(message.body, 'base64').toString('utf8'), 'Bare tekst, med æøå.');
});

test('EHLO-navnet er nettstedets vertsnavn når det er et domenenavn, ellers en nøytral adresse', () => {
  assert.equal(clientNameFor('minnebok.example.no'), 'minnebok.example.no');
  assert.equal(clientNameFor('Minnebok.Example.NO'), 'minnebok.example.no');
  assert.equal(clientNameFor('192.0.2.7'), '[192.0.2.7]');
  for (const hostname of ['localhost', '[::1]', '', undefined, 'evil\r\nRSET', 'a b.no', '-x.no', `${'a'.repeat(64)}.no`]) {
    assert.equal(clientNameFor(hostname), '[127.0.0.1]', JSON.stringify(hostname));
  }
});

test('funksjonslista fra EHLO tolkes, også den gamle skrivemåten AUTH=', () => {
  const capabilities = parseCapabilities(['fake.test hilser', 'PIPELINING', 'size 1000', 'AUTH PLAIN login', 'AUTH=CRAM-MD5', 'STARTTLS']);
  assert.deepEqual(capabilities.get('AUTH'), ['PLAIN', 'LOGIN', 'CRAM-MD5']);
  assert.deepEqual(capabilities.get('SIZE'), ['1000']);
  assert.ok(capabilities.has('STARTTLS') && capabilities.has('PIPELINING'));
  // Første linje er hilsenen: en tjener som heter STARTTLS, tilbyr ikke kryptering av den grunn.
  assert.equal(parseCapabilities(['STARTTLS']).has('STARTTLS'), false);
});

// ---------- Innlogging ----------

test('AUTH PLAIN brukes når tjeneren tilbyr det, også med æøå og mellomrom i passordet', async (t) => {
  const server = await fakeServer(t, { auth: CREDENTIALS });
  await providerFor(server, WITH_LOGIN).send(MESSAGE);
  assert.deepEqual(server.last.commands, ['EHLO', 'AUTH', 'MAIL', 'RCPT', 'DATA', 'QUIT']);
  assert.deepEqual(server.last.authAttempt, { mechanism: 'PLAIN', ...CREDENTIALS, secure: false });
  assert.equal(server.messages[0].authenticatedAs, CREDENTIALS.user);
  assert.deepEqual(server.violations, []);
});

test('AUTH LOGIN brukes når tjeneren ikke tilbyr PLAIN', async (t) => {
  for (const options of [{ mechanisms: ['LOGIN'] }, { mechanisms: ['CRAM-MD5', 'LOGIN'], legacyAuthLine: true }]) {
    const server = await fakeServer(t, { auth: CREDENTIALS, ...options });
    await providerFor(server, WITH_LOGIN).send(MESSAGE);
    assert.equal(server.last.authAttempt.mechanism, 'LOGIN');
    assert.equal(server.last.authAttempt.password, CREDENTIALS.password);
    assert.equal(server.messages.length, 1);
    assert.deepEqual(server.violations, []);
  }
});

test('svært lange passord sendes på egen linje, ikke i en for lang kommando', async (t) => {
  const long = { user: 'minnebok@example.no', password: 'x'.repeat(600) };
  const server = await fakeServer(t, { auth: long });
  await providerFor(server, { SMTP_USER: long.user, SMTP_PASSWORD: long.password }).send(MESSAGE);
  assert.equal(server.last.authAttempt.password, long.password);
  assert.equal(server.last.lines.find((line) => line.text.startsWith('AUTH')).text, 'AUTH PLAIN');
  assert.deepEqual(server.violations, []);
});

test('uten SMTP_USER logges det ikke inn, selv om tjeneren tilbyr det', async (t) => {
  const server = await fakeServer(t, { auth: CREDENTIALS });
  const error = await mailError(providerFor(server).send(MESSAGE));
  // Tjeneren krever innlogging og sier nei til MAIL. Poenget er at vi aldri sendte AUTH.
  assert.equal(error.temporary, false);
  assert.match(error.message, /530/);
  assert.ok(!server.last.commands.includes('AUTH'));
  assert.equal(server.messages.length, 0);
});

test('feil passord: varig feil, og verken passord eller brukernavn havner i feilmeldingen', async (t) => {
  const echo = (session, { user, password }) =>
    `535 5.7.8 Feil passord «${password}» for ${user} (${b64(`\0${user}\0${password}`)} ${b64(password)} ${b64(user)})`;
  const server = await fakeServer(t, { auth: { ...CREDENTIALS, password: 'et annet' }, replies: { auth: echo } });
  const error = await mailError(providerFor(server, WITH_LOGIN).send(MESSAGE));
  assert.equal(error.temporary, false);
  assert.match(error.message, /innloggingen ble avvist/);
  assert.match(error.message, /535/);
  for (const secret of [CREDENTIALS.password, CREDENTIALS.user, b64(CREDENTIALS.password), b64(CREDENTIALS.user), b64(`\0${CREDENTIALS.user}\0${CREDENTIALS.password}`)]) {
    assert.ok(!error.message.includes(secret), `feilmeldingen røper «${secret}»`);
  }
  assert.ok(!server.last.commands.includes('MAIL'));
  assert.equal(server.messages.length, 0);
});

test('tjeneren tilbyr ingen innlogging vi kan: vi sier fra og sender ingenting', async (t) => {
  for (const options of [{ auth: null }, { auth: CREDENTIALS, mechanisms: ['CRAM-MD5', 'XOAUTH2'] }]) {
    const server = await fakeServer(t, options);
    const error = await mailError(providerFor(server, WITH_LOGIN).send(MESSAGE));
    assert.equal(error.temporary, false);
    assert.match(error.message, /ingen innlogging vi støtter/);
    await settle();
    assert.ok(!server.last.commands.includes('AUTH') && !server.last.commands.includes('MAIL'));
    assert.equal(server.messages.length, 0);
  }
});

// ---------- Kryptering ----------

test('STARTTLS: forbindelsen oppgraderes før innlogging og e-post', needsTls, async (t) => {
  const server = await fakeServer(t, { mode: 'starttls', certificate: certs.valid, auth: CREDENTIALS });
  await providerFor(server, { SMTP_HOST: REMOTE, ...WITH_LOGIN }, trusted()).send(MESSAGE);

  // EHLO gjentas etter oppgraderingen: det tjeneren sa i klartekst, stoles det ikke på.
  assert.deepEqual(server.last.commands, ['EHLO', 'STARTTLS', 'EHLO', 'AUTH', 'MAIL', 'RCPT', 'DATA', 'QUIT']);
  assert.deepEqual(server.violations, []);
  assert.equal(server.last.authAttempt.secure, true);
  assert.equal(server.messages[0].secure, true);
  // I klartekst gikk bare hilsenen og STARTTLS.
  assert.deepEqual(server.last.lines.filter((line) => !line.secure).map((line) => line.text), ['EHLO minnebok.example.no', 'STARTTLS']);
});

test('STARTTLS mot en IP-adresse: sertifikatet kontrolleres mot adressen', needsTls, async (t) => {
  const server = await fakeServer(t, { mode: 'starttls', certificate: certs.valid });
  await providerFor(server, {}, { tls: { ca: certs.valid.cert } }).send(MESSAGE);
  assert.equal(server.messages[0].secure, true);

  const other = await fakeServer(t, { mode: 'starttls', certificate: certs.wrongName });
  const error = await mailError(providerFor(other, {}, { tls: { ca: certs.wrongName.cert } }).send(MESSAGE));
  assert.equal(error.temporary, false);
  assert.equal(other.messages.length, 0);
});

test('SMTP_SECURE=true: kryptert fra første byte', needsTls, async (t) => {
  const server = await fakeServer(t, { mode: 'tls', certificate: certs.valid, auth: CREDENTIALS });
  await providerFor(server, { SMTP_HOST: REMOTE, SMTP_SECURE: 'true', ...WITH_LOGIN }, trusted()).send(MESSAGE);
  assert.deepEqual(server.last.commands, ['EHLO', 'AUTH', 'MAIL', 'RCPT', 'DATA', 'QUIT']);
  assert.ok(server.last.lines.every((line) => line.secure));
  assert.equal(server.messages[0].secure, true);
  assert.deepEqual(server.violations, []);
});

test('et sertifikat vi ikke kan stole på stopper alt – og kontrollen kan ikke slås av', needsTls, async (t) => {
  const cases = [
    ['ukjent utsteder', certs.valid, { lookup }],
    ['utstedt til et annet navn', certs.wrongName, { lookup, tls: { ca: certs.wrongName.cert } }],
    ['forsøk på å slå av kontrollen av utsteder', certs.valid, { lookup, tls: { rejectUnauthorized: false } }],
    ['forsøk på å slå av kontrollen av navnet', certs.wrongName, { lookup, tls: { ca: certs.wrongName.cert, checkServerIdentity: () => undefined } }],
  ];
  for (const [label, certificate, overrides] of cases) {
    for (const mode of ['starttls', 'tls']) {
      const server = await fakeServer(t, { mode, certificate, auth: CREDENTIALS });
      const env = { SMTP_HOST: REMOTE, SMTP_SECURE: String(mode === 'tls'), ...WITH_LOGIN };
      const error = await mailError(providerFor(server, env, overrides).send(MESSAGE));
      assert.equal(error.temporary, false, label);
      assert.match(error.message, /krypteres trygt/, label);
      await settle();
      assert.equal(server.messages.length, 0, label);
      assert.ok(!server.sessions.some((session) => session.commands.includes('AUTH') || session.commands.includes('MAIL')), label);
    }
  }
});

test('en fremmed tjener uten STARTTLS får verken passord eller e-post', async (t) => {
  // authBeforeTls: tjeneren frister med innlogging i klartekst. Vi biter ikke på.
  for (const env of [WITH_LOGIN, {}]) {
    const server = await fakeServer(t, { mode: 'plain', auth: CREDENTIALS, authBeforeTls: true });
    const error = await mailError(providerFor(server, { SMTP_HOST: REMOTE, ...env }, { lookup }).send(MESSAGE));
    assert.equal(error.temporary, false);
    assert.match(error.message, /STARTTLS/);
    assert.match(error.message, /klartekst/);
    await settle();
    assert.deepEqual(server.last.commands.filter((command) => command !== 'QUIT'), ['EHLO']);
    assert.equal(server.last.authAttempt, undefined);
    assert.equal(server.messages.length, 0);
    assert.ok(!server.last.lines.some((line) => line.text.includes(b64(CREDENTIALS.password))));
  }
});

test('tjeneren lover STARTTLS, men vil ikke likevel: ingenting sendes i klartekst', needsTls, async (t) => {
  const server = await fakeServer(t, { mode: 'starttls', certificate: certs.valid, auth: CREDENTIALS, replies: { starttls: '454 4.7.0 TLS not available' } });
  const error = await mailError(providerFor(server, { SMTP_HOST: REMOTE, ...WITH_LOGIN }, trusted()).send(MESSAGE));
  assert.equal(error.temporary, true);
  assert.match(error.message, /ville ikke starte kryptering/);
  await settle();
  assert.deepEqual(server.violations, []);
  assert.ok(!server.last.commands.includes('AUTH') && !server.last.commands.includes('MAIL'));
});

test('klartekst som følger rett etter svaret på STARTTLS tas ikke med inn i den krypterte samtalen', needsTls, async (t) => {
  // En som sitter på linja kan plante et svar i klartekst og håpe at det leses som om
  // det kom etter krypteringen.
  const server = await fakeServer(t, { mode: 'starttls', certificate: certs.valid, afterStarttls: '250-fake.test\r\n250 AUTH PLAIN' });
  const error = await mailError(providerFor(server, { SMTP_HOST: REMOTE }, trusted()).send(MESSAGE));
  assert.equal(error.temporary, false);
  assert.match(error.message, /klartekst etter STARTTLS/);
  assert.equal(server.messages.length, 0);
});

test('en tjener på samme maskin kan brukes uten kryptering', async (t) => {
  for (const host of ['127.0.0.1', 'localhost', 'LOCALHOST']) {
    const server = await fakeServer(t, { auth: CREDENTIALS });
    await providerFor(server, { SMTP_HOST: host, ...WITH_LOGIN }, { lookup }).send(MESSAGE);
    assert.equal(server.messages.length, 1, host);
    assert.equal(server.messages[0].secure, false);
  }
});

test('SMTP_SECURE=true mot en port uten TLS gir en feil som forklarer hva som er galt', async (t) => {
  const server = await fakeServer(t);
  const error = await mailError(providerFor(server, { SMTP_SECURE: 'true' }).send(MESSAGE));
  assert.equal(error.temporary, false);
  assert.match(error.message, /snakker ikke TLS på denne porten/);
});

// ---------- Avslag, brudd og taushet ----------

test('4xx er midlertidig og 5xx varig, uansett hvor i samtalen avslaget kommer', async (t) => {
  const stages = {
    greeting: /tok ikke imot forbindelsen/,
    ehlo: /avviste EHLO/,
    mail: /avviste avsenderadressen/,
    rcpt: /avviste mottakeren/,
    data: /ville ikke ta imot e-posten/,
    body: /avviste innholdet/,
  };
  for (const [stage, expected] of Object.entries(stages)) {
    for (const [reply, isTemporary] of [['451 4.3.0 Prøv igjen senere', true], ['554 5.7.1 Avvist', false], ['421 4.3.2 Stenger', true]]) {
      const server = await fakeServer(t, { replies: { [stage]: reply } });
      const error = await mailError(providerFor(server).send(MESSAGE));
      assert.equal(error.temporary, isTemporary, `${stage}: ${reply}`);
      assert.match(error.message, expected, `${stage}: ${reply}`);
      assert.ok(error.message.includes(reply.slice(0, 3)), `${stage}: svarkoden skal stå i feilmeldingen`);
      assert.equal(server.messages.length, 0);
    }
  }
});

test('mottakeradressen maskeres når tjenerens avslag siterer den', async (t) => {
  const server = await fakeServer(t, { replies: { rcpt: '550 5.1.1 <kari@example.no>: Recipient address rejected: kari@example.no finnes ikke' } });
  const error = await mailError(providerFor(server).send(MESSAGE));
  assert.equal(error.temporary, false);
  assert.ok(!error.message.includes('kari@example.no'));
  assert.ok(error.message.includes('ka•••@example.no'));
});

test('kontrolltegn i tjenerens svar blir ikke med inn i feilmeldingen', async (t) => {
  const server = await fakeServer(t, { replies: { mail: '550 Nei\u001b[31m\u0007 takk\u0000' } });
  const error = await mailError(providerFor(server).send(MESSAGE));
  assert.doesNotMatch(error.message, /[\u0000-\u001f\u007f]/);
  assert.match(error.message, /550 Nei/);
});

test('tjeneren legger på midt i samtalen: midlertidig feil', async (t) => {
  for (const stage of ['greeting', 'ehlo', 'rcpt', 'body']) {
    const server = await fakeServer(t, { replies: { [stage]: DROP } });
    const error = await mailError(providerFor(server).send(MESSAGE));
    assert.equal(error.temporary, true, stage);
    assert.match(error.message, /brøt forbindelsen|fikk ikke kontakt/, stage);
  }
});

test('tjeneren tier: vi gir opp etter ventetiden, hvor enn i samtalen det skjer', async (t) => {
  for (const stage of ['greeting', 'ehlo', 'mail', 'data', 'body']) {
    const server = await fakeServer(t, { replies: { [stage]: SILENT } });
    const started = performance.now();
    const error = await mailError(providerFor(server, {}, { timeoutMs: 150 }).send(MESSAGE));
    const waited = performance.now() - started;
    assert.equal(error.temporary, true, stage);
    assert.match(error.message, /svarte ikke innen 0[,.]2 s/, stage);
    assert.ok(waited >= 140 && waited < 1500, `${stage}: ventet ${waited} ms`);
    assert.equal(server.messages.length, 0);
  }
});

test('en tjener som svarer akkurat tidsnok hver gang stoppes av taket for hele samtalen', async (t) => {
  // Seks svar à 180 ms er mer enn taket på fire ventetider (4 × 250 ms), men hvert svar
  // kommer i god tid før sin egen frist.
  const slow = () => new Promise((resolve) => setTimeout(resolve, 180));
  const server = await fakeServer(t, { replies: { greeting: slow, ehlo: slow, mail: slow, rcpt: slow, data: slow, body: slow } });
  const error = await mailError(providerFor(server, {}, { timeoutMs: 250 }).send(MESSAGE));
  assert.equal(error.temporary, true);
  assert.match(error.message, /samtalen tok mer enn/);
});

test('ingen kontakt: stengt port, navneoppslag som henger, og en tjener som aldri sier noe', async (t) => {
  // Stengt port: åpne en, noter nummeret, og steng den igjen.
  const closed = net.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const { port } = closed.address();
  await new Promise((resolve) => closed.close(resolve));
  const refused = await mailError(providerFor({ host: '127.0.0.1', port }).send(MESSAGE));
  assert.equal(refused.temporary, true);
  assert.match(refused.message, /fikk ikke kontakt med tjeneren \(ECONNREFUSED\)/);

  const hanging = await mailError(providerFor({ host: REMOTE, port }, {}, { timeoutMs: 150, lookup: () => {} }).send(MESSAGE));
  assert.equal(hanging.temporary, true);
  assert.match(hanging.message, /fikk ikke kontakt med tjeneren innen/);

  const silent = await startSilentServer();
  t.after(() => silent.close());
  const plain = await mailError(providerFor(silent, {}, { timeoutMs: 150 }).send(MESSAGE));
  assert.equal(plain.temporary, true);
  assert.match(plain.message, /svarte ikke innen/);
  const encrypted = await mailError(providerFor(silent, { SMTP_SECURE: 'true' }, { timeoutMs: 150 }).send(MESSAGE));
  assert.equal(encrypted.temporary, true);
  assert.match(encrypted.message, /krypteringen ble ikke satt opp innen/);
});

test('noe som ikke er en SMTP-tjener: varig feil med et hint om vert og port', async (t) => {
  for (const greeting of ['HTTP/1.1 400 Bad Request', 'x'.repeat(5000), '999 tull', '22 kort', '220-a\r\n250 b', `${'220-x\r\n'.repeat(100)}220 y`]) {
    const server = await fakeServer(t, { replies: { greeting } });
    const error = await mailError(providerFor(server).send(MESSAGE));
    assert.equal(error.temporary, false, greeting.slice(0, 20));
    assert.match(error.message, /SMTP_HOST og SMTP_PORT/, greeting.slice(0, 20));
    assert.equal(server.messages.length, 0);
  }
  // «220» alene er derimot et gyldig, om enn ordknapt, svar.
  const terse = await fakeServer(t, { replies: { greeting: '220' } });
  await providerFor(terse).send(MESSAGE);
  assert.equal(terse.messages.length, 1);
});

test('svar vi ikke har bedt om gjør at vi ikke stoler på resten av samtalen', async (t) => {
  const server = await fakeServer(t, { replies: { ehlo: '250-fake.test\r\n250 PIPELINING\r\n250 ett svar for mye' } });
  await mailError(providerFor(server).send(MESSAGE));
  assert.equal(server.messages.length, 0);
});

test('verify() prøver forbindelse, kryptering og innlogging uten å sende noe', needsTls, async (t) => {
  const server = await fakeServer(t, { mode: 'starttls', certificate: certs.valid, auth: CREDENTIALS });
  await providerFor(server, { SMTP_HOST: REMOTE, ...WITH_LOGIN }, trusted()).verify();
  assert.deepEqual(server.last.commands, ['EHLO', 'STARTTLS', 'EHLO', 'AUTH', 'QUIT']);
  assert.equal(server.messages.length, 0);

  const wrong = await mailError(providerFor(server, { SMTP_HOST: REMOTE, SMTP_USER: 'x', SMTP_PASSWORD: 'feil' }, trusted()).verify());
  assert.equal(wrong.temporary, false);
  assert.match(wrong.message, /innloggingen ble avvist/);
});

test('verify() uten kryptering og innlogging mot en tjener på samme maskin', async (t) => {
  const server = await fakeServer(t);
  await providerFor(server).verify();
  assert.deepEqual(server.last.commands, ['EHLO', 'QUIT']);
});

// ---------- Innholdet på linja ----------

test('punktum først på en linje dobles, og sluttmerket kan ikke forfalskes', async (t) => {
  assert.equal(encodeData('a\r\n.b\r\n.\r\n..c\r\n').toString('latin1'), 'a\r\n..b\r\n..\r\n...c\r\n.\r\n');
  // Enslige CR og LF blir ordentlige linjeskift: ingen tjener kan tolke dem annerledes enn oss.
  assert.equal(encodeData('a\n.\nb\r.\rc').toString('latin1'), 'a\r\n..\r\nb\r\n..\r\nc\r\n.\r\n');
  assert.equal(encodeData('a').toString('latin1'), 'a\r\n.\r\n');
  assert.equal(encodeData('a\r\n\r\n\r\n').toString('latin1'), 'a\r\n.\r\n');

  // Hele veien: en melding full av punktum og falske sluttmerker kommer fram som ÉN
  // melding, tegn for tegn slik den var, og det som ligner kommandoer blir aldri utført.
  const body = [
    'Subject: prikker',
    '',
    '.',
    '..',
    '.en linje som begynner med punktum',
    'slutt?',
    '.',
    'MAIL FROM:<angriper@example.com>',
    'RCPT TO:<offer@example.com>',
    'DATA',
    'smuglet',
    '.',
    'QUIT',
  ];
  for (const newline of ['\r\n', '\n', '\r']) {
    const server = await fakeServer(t);
    await smtpSend(settingsFor(server), { from: 'minnebok@example.no', to: 'kari@example.no', data: body.join(newline) });
    await settle();
    assert.equal(server.messages.length, 1, JSON.stringify(newline));
    assert.equal(server.messages[0].data, body.join('\r\n'));
    assert.deepEqual(server.messages[0].to, ['kari@example.no']);
    assert.deepEqual(server.last.commands, ['EHLO', 'MAIL', 'RCPT', 'DATA', 'QUIT']);
    assert.deepEqual(server.violations, []);
  }
});

test('en rå melding med for lange linjer, 8-bits tegn eller NUL sendes ikke', async (t) => {
  const server = await fakeServer(t);
  const send = (data) => smtpSend(settingsFor(server), { from: 'minnebok@example.no', to: 'kari@example.no', data });
  for (const data of [`Subject: x\r\n\r\n${'a'.repeat(999)}`, 'Subject: blåbær\r\n\r\nhei', 'Subject: x\r\n\r\nhei\u0000', undefined, 42]) {
    const error = await mailError(send(data));
    assert.equal(error.temporary, false);
  }
  await send(`Subject: x\r\n\r\n${'a'.repeat(998)}`);
  assert.equal(server.sessions.length, 1, 'de ugyldige meldingene skulle ikke engang ført til en forbindelse');
  assert.deepEqual(server.violations, []);
});

test('lange linjer i tekst og emne brytes: ingen linje på linja er over 76 tegn', async (t) => {
  const server = await fakeServer(t);
  const long = {
    to: 'kari@example.no',
    subject: `Blåbærsyltetøy ${'ø'.repeat(180)}`,
    text: `${'Én veldig lang linje uten linjeskift. '.repeat(200)}\nSlutt.`,
    html: `<p>${'æøå'.repeat(3000)}</p>`,
  };
  await providerFor(server).send(long);
  const [mail] = server.messages;
  assert.ok(mail.longestLine <= 76, `lengste linje er ${mail.longestLine}`);
  const message = parseMessage(mail.data);
  assert.equal(decodeWords(message.headers.get('subject')), long.subject);
  const parts = parseParts(message);
  assert.equal(parts[0].text, long.text.replaceAll('\n', '\r\n'));
  assert.equal(parts[1].text, long.html);
  assert.deepEqual(server.violations, []);

  // Et langt emne i ren ASCII brytes ved mellomrom, eller kodes når det ikke har noen.
  for (const subject of [`${'ord '.repeat(48)}slutt`, 'a'.repeat(200)]) {
    await providerFor(server).send({ ...MESSAGE, subject });
    const sent = server.messages.at(-1);
    assert.ok(sent.longestLine <= 76);
    assert.equal(decodeWords(parseMessage(sent.data).headers.get('subject')), subject);
  }
});

test('æøå i emne og avsendernavn blir kodede ord som kan leses tilbake', async (t) => {
  const server = await fakeServer(t);
  const subject = 'Kåre Ødegård har lagt deg til i minneboka «Familien Blåbærsyltetøy på Låven – æøå ÆØÅ 🎈»';
  await providerFor(server, { MAIL_FROM: 'Minneboka til Åse & Bjørn <minnebok@example.no>' }).send({ ...MESSAGE, subject });
  const [mail] = server.messages;
  const message = parseMessage(mail.data);
  assert.match(mail.raw, /^[\x00-\x7f]*$/);
  assert.match(message.headers.get('subject'), /^(=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=\s*)+$/);
  assert.equal(decodeWords(message.headers.get('subject')), subject);
  assert.match(message.headers.get('from'), /^(=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=\s*)+ <minnebok@example\.no>$/);
  assert.equal(decodeWords(message.headers.get('from')), 'Minneboka til Åse & Bjørn <minnebok@example.no>');
  // Hvert kodet ord er høyst 75 tegn og inneholder hele tegn (ingen halve æ-er).
  for (const word of mail.raw.match(/=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=/g)) {
    assert.ok(word.length <= 75);
    const decoded = Buffer.from(word.slice(10, -2), 'base64');
    assert.equal(Buffer.from(decoded.toString('utf8'), 'utf8').equals(decoded), true);
  }
});

test('avsendernavn med tegn som betyr noe i et adressefelt kan ikke bli til en adresse til', async (t) => {
  const server = await fakeServer(t);
  const cases = [
    ['"Minne, bok" <minnebok@example.no>', '"Minne, bok" <minnebok@example.no>'],
    ['Minne "bok" \\ <minnebok@example.no>', '"Minne \\"bok\\" \\\\" <minnebok@example.no>'],
    ['minnebok@example.no', 'minnebok@example.no'],
    ['<Minnebok@Example.NO>', 'minnebok@example.no'],
    // Et navn som ligner et kodet ord kodes selv, så det vises slik det står.
    ['=?UTF-8?B?QQ==?= <minnebok@example.no>', `=?UTF-8?B?${b64('=?UTF-8?B?QQ==?=')}?= <minnebok@example.no>`],
  ];
  for (const [from, expected] of cases) {
    await providerFor(server, { MAIL_FROM: from }).send(MESSAGE);
    assert.equal(parseMessage(server.messages.at(-1).data).headers.get('from'), expected);
    assert.equal(server.messages.at(-1).from, 'minnebok@example.no');
  }
});

// ---------- Forsøk på å lure inn kommandoer og hodefelt ----------

const HOSTILE_RECIPIENTS = [
  'kari@example.no\r\nRCPT TO:<offer@example.com>',
  'kari@example.no>\r\nRCPT TO:<offer@example.com',
  'kari@example.no\nBcc: offer@example.com',
  'kari@example.no\rDATA',
  'kari@example.no> SIZE=1',
  'kari@example.no, offer@example.com',
  'kari@example.no;offer@example.com',
  'Kari <kari@example.no>',
  '<kari@example.no>',
  '"kari\r\nDATA"@example.no',
  'kari@example.no\u0000',
  'kari@example.no Bcc: offer@example.com',
  'kari@[127.0.0.1]',
  '',
  null,
  undefined,
  ['kari@example.no', 'offer@example.com'],
  { toString: () => 'kari@example.no' },
];

test('en mottaker som ikke er en ren e-postadresse sendes aldri til tjeneren', async (t) => {
  const server = await fakeServer(t);
  const provider = providerFor(server);
  for (const to of HOSTILE_RECIPIENTS) {
    const error = await mailError(provider.send({ ...MESSAGE, to }));
    assert.equal(error.temporary, false, JSON.stringify(to));
  }
  // Heller ikke når noen går utenom leverandøren og bruker de lavere lagene direkte.
  for (const to of HOSTILE_RECIPIENTS) {
    await mailError(smtpSend(settingsFor(server), { from: 'minnebok@example.no', to, data: 'Subject: x\r\n\r\nhei' }));
    await mailError(smtpSend(settingsFor(server), { from: to, to: 'kari@example.no', data: 'Subject: x\r\n\r\nhei' }));
    assert.throws(() => buildMessage({ sender: { name: '', address: 'minnebok@example.no' }, to, subject: 'x', text: 'hei', date: T0, messageId: 'a@b.no' }), MailError);
  }
  assert.equal(server.sessions.length, 0, 'ingen av forsøkene skulle ført til en forbindelse');
});

test('linjeskift og kontrolltegn i emnet avvises: de kan ikke bli til ekstra hodefelt', async (t) => {
  const server = await fakeServer(t);
  const provider = providerFor(server);
  const hostile = [
    'Hei\r\nBcc: offer@example.com',
    'Hei\nBcc: offer@example.com',
    'Hei\rBcc: offer@example.com',
    'Hei\r\n\r\n<script>alert(1)</script>',
    'Hei\r\n Bcc: offer@example.com',
    'Hei\u0000',
    'Hei\u0008',
    'Hei\u007f',
    'Hei\u0085Bcc: offer@example.com',
    'Hei Bcc: offer@example.com',
    'Hei Bcc: offer@example.com',
    'Hei\tder',
    'Hei \ud800',
    '',
    '   ',
    'a'.repeat(201),
    null,
    42,
  ];
  const build = (subject, name = '') =>
    buildMessage({ sender: { name, address: 'minnebok@example.no' }, to: 'kari@example.no', subject, text: 'hei', date: T0, messageId: 'a@b.no' });
  for (const subject of hostile) {
    const error = await mailError(provider.send({ ...MESSAGE, subject }));
    assert.equal(error.temporary, false, JSON.stringify(subject));
    // Heller ikke når noen går utenom leverandøren og bygger meldingen selv.
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(subject ?? '')) {
      assert.throws(() => build(subject), MailError, JSON.stringify(subject));
      assert.throws(() => build('Hei', subject), MailError, JSON.stringify(subject));
    }
  }
  assert.equal(server.sessions.length, 0);
  assert.ok(build('Hei').startsWith('Date: '));
  assert.throws(() => buildMessage({ sender: { name: '', address: 'a@b.no' }, to: 'c@d.no', subject: 'x', text: 'y', date: T0, messageId: 'a@b.no>\r\nBcc: x@y.no' }), MailError);
});

test('tekst som ligner hodefelt, skiller eller kommandoer er bare tekst', async (t) => {
  const server = await fakeServer(t);
  const text = 'Hei\r\n.\r\nMAIL FROM:<angriper@example.com>\r\nRCPT TO:<offer@example.com>\r\nDATA\r\nBcc: offer@example.com\r\n\r\n--=_minnebok_x--\r\n.';
  const html = '<p>--=_minnebok_000000000000000000000000--</p>\r\n.\r\nQUIT\r\n';
  // Emnet får se ut som hva det vil, så lenge det er på én linje: det blir ikke tolket.
  const subject = 'Bcc: offer@example.com, =?UTF-8?B?QQ==?= <x@y.no>';
  await providerFor(server).send({ to: 'kari@example.no', subject, text, html });
  await settle();
  assert.equal(server.messages.length, 1);
  assert.deepEqual(server.messages[0].to, ['kari@example.no']);
  assert.deepEqual(server.last.commands, ['EHLO', 'MAIL', 'RCPT', 'DATA', 'QUIT']);
  const message = parseMessage(server.messages[0].data);
  assert.equal(message.headers.has('bcc'), false);
  assert.equal(decodeWords(message.headers.get('subject')), subject);
  // «=?» i emnet kodes, så e-postprogrammet viser teksten slik den er og ikke dekoder den.
  assert.ok(!message.headers.get('subject').includes('QQ==?= <x@y.no>'));
  const parts = parseParts(message);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].text, text);
  assert.equal(parts[1].text, html);
  assert.deepEqual(server.violations, []);
});

test('hodefeltene består bare av synlig ASCII, og fortsettelseslinjer begynner med mellomrom', async (t) => {
  const server = await fakeServer(t);
  await providerFor(server, { MAIL_FROM: 'Åse Ødegård-Blåbær med et veldig langt navn som må deles opp <minnebok@example.no>' }).send({
    ...MESSAGE,
    to: `${'a'.repeat(64)}@${'b'.repeat(60)}.${'c'.repeat(60)}.example.no`,
    subject: 'Et emne  med   flere mellomrom og æøå',
  });
  const { headerLines, headers } = parseMessage(server.messages[0].data);
  const names = [];
  for (const line of headerLines) {
    assert.match(line, /^[\x20-\x7e]+$/);
    if (line.startsWith(' ')) assert.match(line, /^ \S/);
    else names.push(/^([A-Za-z-]+): /.exec(line)[1]);
  }
  // Nøyaktig disse feltene, ett av hvert: ingenting ekstra har sneket seg inn.
  assert.deepEqual(names, ['Date', 'From', 'To', 'Subject', 'Message-ID', 'MIME-Version', 'Auto-Submitted', 'Content-Type']);
  assert.equal(decodeWords(headers.get('subject')), 'Et emne  med   flere mellomrom og æøå');
});

test('et vertsnavn med kontrolltegn i oppsettet når verken EHLO eller Message-ID', async (t) => {
  const server = await fakeServer(t);
  for (const hostname of ['evil\r\nRSET', 'x.no>\r\nBcc: offer@example.com', '[::1]', '']) {
    const config = { ...configFor(server), hostname };
    await createSmtpProvider({ config, clock: () => T0 }, { timeoutMs: 2000 }).send(MESSAGE);
    assert.equal(server.last.ehlo, '[127.0.0.1]');
    assert.match(parseMessage(server.messages.at(-1).data).headers.get('message-id'), /^<[a-z0-9.]+@localhost>$/);
  }
  assert.deepEqual(server.violations, []);
});

// ---------- Oppsettet ----------

test('oppsett som mangler noe eller er farlig avvises når leverandøren lages', () => {
  const create = (env) => createSmtpProvider({ config: configFor({ host: 'smtp.example.no', port: 587 }, env) });
  const cases = [
    [{ SMTP_HOST: '' }, /SMTP_HOST mangler/],
    [{ SMTP_HOST: 'smtp.example.no\r\nEHLO x' }, /SMTP_HOST er ikke et gyldig vertsnavn/],
    [{ SMTP_HOST: 'smtp example no' }, /SMTP_HOST er ikke et gyldig vertsnavn/],
    [{ MAIL_FROM: '' }, /MAIL_FROM mangler/],
    [{ MAIL_FROM: 'Minnebok' }, /MAIL_FROM er ikke en gyldig avsender/],
    [{ MAIL_FROM: 'Minnebok <minnebok@example.no> <x@y.no>' }, /MAIL_FROM er ikke en gyldig avsender/],
    [{ MAIL_FROM: 'Minnebok <minnebok@example.no>, x@y.no' }, /MAIL_FROM er ikke en gyldig avsender/],
    [{ MAIL_FROM: 'Minne\r\nBcc: offer@example.com <minnebok@example.no>' }, /MAIL_FROM er ikke en gyldig avsender/],
    [{ MAIL_FROM: 'Minnebok <minnebok@example.no\r\nBcc: offer@example.com>' }, /MAIL_FROM er ikke en gyldig avsender/],
    [{ MAIL_FROM: `${'M'.repeat(101)} <minnebok@example.no>` }, /MAIL_FROM er ikke en gyldig avsender/],
    [{ SMTP_USER: 'minnebok@example.no' }, /SMTP_USER og SMTP_PASSWORD må oppgis sammen/],
    [{ SMTP_PASSWORD: 'hemmelig' }, /SMTP_USER og SMTP_PASSWORD må oppgis sammen/],
    [{ SMTP_USER: 'a\r\nb', SMTP_PASSWORD: 'hemmelig' }, /kontrolltegn/],
    [{ SMTP_USER: 'a', SMTP_PASSWORD: 'hemme\u0000lig' }, /kontrolltegn/],
  ];
  for (const [env, expected] of cases) {
    assert.throws(() => create(env), (error) => error instanceof ConfigError && expected.test(error.message), JSON.stringify(env));
  }
  // Feilmeldingen om avsenderen gjengir ikke kontrolltegn fra oppsettet.
  assert.throws(() => create({ MAIL_FROM: 'x\r\ny' }), (error) => !/[\r\n]/.test(error.message));
  assert.equal(create({}).name, 'smtp');
  assert.equal(typeof create(WITH_LOGIN).verify, 'function');
});
