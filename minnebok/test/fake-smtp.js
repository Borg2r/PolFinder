// En falsk SMTP-tjener til tester. Den snakker akkurat nok SMTP til at klienten vår kan
// prøves mot alt en ekte tjener kan finne på: flerlinjede svar, STARTTLS, TLS fra start,
// innlogging, avslag, taushet, brudd og rent tull. Den er streng der det teller: alt
// klienten sender blir tatt vare på byte for byte, og brudd på reglene (enslige CR/LF,
// for lange linjer, passord i klartekst) samles i `violations`.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';

/**
 * Lager selvsignerte bruk-og-kast-sertifikater med openssl. De beskytter ingenting og
 * finnes bare i minnet mens testene kjører.
 * @returns {{ valid: { key, cert }, wrongName: { key, cert } } | null} null når openssl
 *   ikke finnes på maskinen. `valid` gjelder for navnene i `names` og for 127.0.0.1;
 *   `wrongName` er utstedt til et helt annet navn.
 */
export function generateCertificates(names = ['localhost']) {
  const dir = mkdtempSync(join(tmpdir(), 'minnebok-cert-'));
  const make = (commonName, subjectAltName) => {
    const key = join(dir, `${commonName}.key`);
    const cert = join(dir, `${commonName}.crt`);
    execFileSync(
      'openssl',
      [
        'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2',
        '-subj', `/CN=${commonName}`, '-addext', `subjectAltName=${subjectAltName}`, '-keyout', key, '-out', cert,
      ],
      { stdio: 'ignore', timeout: 30_000 },
    );
    return { key: readFileSync(key), cert: readFileSync(cert) };
  };
  try {
    return {
      valid: make(names[0], [...names.map((name) => `DNS:${name}`), 'IP:127.0.0.1'].join(',')),
      wrongName: make('feil.example', 'DNS:feil.example'),
    };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Spesialsvar: si ingenting (klienten skal gi opp selv). */
export const SILENT = Symbol('silent');
/** Spesialsvar: legg på. */
export const DROP = Symbol('drop');

const b64decode = (text) => Buffer.from(text, 'base64').toString('utf8');

/**
 * @param {object} [options]
 * @param {'plain'|'starttls'|'tls'} [options.mode] plain: aldri kryptering. starttls: tilbyr
 *   og krever STARTTLS. tls: kryptert fra første byte (port 465-stil).
 * @param {{ key, cert }} [options.certificate] påkrevd for starttls og tls, se generateCertificates()
 * @param {{ user: string, password: string } | null} [options.auth] krever innlogging når satt
 * @param {string[]} [options.mechanisms] standard ['PLAIN', 'LOGIN']
 * @param {boolean} [options.offerStarttls] overstyrer om STARTTLS står i EHLO-svaret
 * @param {boolean} [options.authBeforeTls] tilbyr AUTH også før kryptering
 * @param {boolean} [options.legacyAuthLine] skriver «AUTH=PLAIN LOGIN» slik eldre tjenere gjør
 * @param {Record<string, string | symbol | Function>} [options.replies] egne svar per steg:
 *   greeting, ehlo, starttls, auth, mail, rcpt, data, body, quit. Verdien er hele svaret
 *   («550 5.1.1 Ukjent»; flere linjer skilles med \r\n), SILENT, DROP eller en funksjon
 *   (session, argument) → en av delene.
 * @param {boolean} [options.chunked] deler svarene i småbiter (prøver klientens lesing)
 * @param {string} [options.afterStarttls] klartekst som sendes rett etter «220» på STARTTLS
 * @returns {Promise<object>} { port, host, messages, sessions, violations, close() }
 */
export async function startFakeSmtp(options = {}) {
  const {
    mode = 'plain',
    certificate = null,
    auth = null,
    mechanisms = ['PLAIN', 'LOGIN'],
    offerStarttls = mode === 'starttls',
    authBeforeTls = false,
    legacyAuthLine = false,
    replies = {},
    chunked = false,
    afterStarttls = '',
  } = options;

  if (mode !== 'plain' && !certificate) throw new TypeError('startFakeSmtp: starttls og tls trenger et sertifikat');
  const messages = [];
  const sessions = [];
  const violations = [];
  const sockets = new Set();
  let queued = 0;

  function onConnection(rawSocket, alreadySecure) {
    let socket = rawSocket;
    const session = {
      secure: alreadySecure,
      /** Alt klienten sendte utenom selve innholdet: [{ secure, text }] */
      lines: [],
      /** Bare kommandoordene, i rekkefølge: ['EHLO', 'STARTTLS', 'EHLO', 'AUTH', 'MAIL', …] */
      commands: [],
      auth: null,
      ehlo: null,
    };
    sessions.push(session);
    sockets.add(rawSocket);
    rawSocket.on('close', () => sockets.delete(rawSocket));
    rawSocket.on('error', () => {});

    let buffer = Buffer.alloc(0);
    let state = 'command'; // command | data | auth-plain | auth-login-user | auth-login-password | dead
    let greeted = false;
    let envelope = { from: null, to: [] };
    let loginUser = '';
    let writing = Promise.resolve();

    function write(text) {
      const bytes = Buffer.from(text, 'utf8');
      writing = writing.then(async () => {
        if (socket.destroyed) return;
        if (!chunked) {
          socket.write(bytes);
          return;
        }
        for (let i = 0; i < bytes.length; i += 3) {
          if (socket.destroyed) return;
          socket.write(bytes.subarray(i, i + 3));
          await new Promise((resolve) => setImmediate(resolve));
        }
      });
      return writing;
    }

    /** Sender standardsvaret, eller det testen har bestemt for dette steget. */
    async function reply(step, fallback, argument) {
      let custom = replies[step];
      if (typeof custom === 'function') custom = await custom(session, argument);
      if (custom === SILENT) return false;
      if (custom === DROP) {
        state = 'dead';
        socket.destroy();
        return false;
      }
      const text = custom ?? fallback;
      await write(text.endsWith('\n') ? text : `${text}\r\n`);
      // Bare 2xx og 3xx betyr at steget gikk gjennom.
      return /^[23]/.test(text);
    }

    function ehloReply(name) {
      const lines = [`fake.test hilser ${name}`, 'PIPELINING', 'SIZE 10485760', '8BITMIME'];
      if (offerStarttls && !session.secure) lines.push('STARTTLS');
      const authAllowed = auth && (session.secure || mode === 'plain' || authBeforeTls);
      if (authAllowed) lines.push(legacyAuthLine ? `AUTH=${mechanisms.join(' ')}` : `AUTH ${mechanisms.join(' ')}`);
      lines.push('ENHANCEDSTATUSCODES');
      return lines.map((line, index) => `250${index === lines.length - 1 ? ' ' : '-'}${line}`).join('\r\n');
    }

    async function finishAuth(mechanism, user, password) {
      state = 'command';
      if (!session.secure && mode !== 'plain') violations.push('passord sendt i klartekst');
      const ok = auth && user === auth.user && password === auth.password;
      session.authAttempt = { mechanism, user, password, secure: session.secure };
      const accepted = await reply('auth', ok ? '235 2.7.0 Authentication successful' : '535 5.7.8 Authentication credentials invalid', { user, password });
      if (accepted) session.auth = { mechanism, user };
    }

    async function onCommand(line) {
      const space = line.indexOf(' ');
      const verb = (space === -1 ? line : line.slice(0, space)).toUpperCase();
      const argument = space === -1 ? '' : line.slice(space + 1);
      session.commands.push(verb);
      if (line.length > 510) violations.push(`kommando på ${line.length} tegn`);

      switch (verb) {
        case 'EHLO':
          session.ehlo = argument;
          envelope = { from: null, to: [] };
          await reply('ehlo', ehloReply(argument), argument);
          return;
        case 'STARTTLS': {
          if (session.secure || !offerStarttls) {
            await write('503 5.5.1 STARTTLS not available\r\n');
            return;
          }
          const ok = await reply('starttls', `220 2.0.0 Ready to start TLS${afterStarttls ? `\r\n${afterStarttls}` : ''}`);
          if (!ok) return;
          await writing;
          if (buffer.length) violations.push('klienten sendte data i klartekst etter STARTTLS');
          buffer = Buffer.alloc(0);
          rawSocket.off('data', onData);
          const secureSocket = new tls.TLSSocket(rawSocket, {
            isServer: true,
            secureContext: tls.createSecureContext(certificate),
          });
          secureSocket.on('error', () => {});
          secureSocket.on('data', onData);
          socket = secureSocket;
          session.secure = true;
          session.ehlo = null;
          return;
        }
        case 'AUTH': {
          const [mechanism, initial] = argument.split(' ');
          const name = (mechanism ?? '').toUpperCase();
          if (!session.secure && mode !== 'plain') violations.push('AUTH forsøkt i klartekst');
          if (name === 'PLAIN') {
            if (initial === undefined) {
              state = 'auth-plain';
              await write('334 \r\n');
              return;
            }
            const [, user, password] = b64decode(initial).split('\x00');
            await finishAuth('PLAIN', user, password);
            return;
          }
          if (name === 'LOGIN') {
            state = 'auth-login-user';
            await write('334 VXNlcm5hbWU6\r\n');
            return;
          }
          await write('504 5.5.4 Unrecognized authentication type\r\n');
          return;
        }
        case 'MAIL': {
          if (mode === 'starttls' && !session.secure) {
            violations.push('MAIL forsøkt i klartekst');
            await write('530 5.7.0 Must issue a STARTTLS command first\r\n');
            return;
          }
          if (auth && !session.auth) {
            await write('530 5.7.0 Authentication required\r\n');
            return;
          }
          const match = /^FROM:<([^<>\s]*)>( .*)?$/i.exec(argument);
          if (!match) {
            await write('501 5.5.4 Syntax: MAIL FROM:<address>\r\n');
            return;
          }
          if (await reply('mail', '250 2.1.0 Ok', match[1])) envelope.from = match[1];
          return;
        }
        case 'RCPT': {
          const match = /^TO:<([^<>\s]+)>( .*)?$/i.exec(argument);
          if (envelope.from === null || !match) {
            await write(envelope.from === null ? '503 5.5.1 Need MAIL first\r\n' : '501 5.5.4 Syntax: RCPT TO:<address>\r\n');
            return;
          }
          if (await reply('rcpt', '250 2.1.5 Ok', match[1])) envelope.to.push(match[1]);
          return;
        }
        case 'DATA':
          if (!envelope.to.length) {
            await write('503 5.5.1 Need RCPT first\r\n');
            return;
          }
          if (await reply('data', '354 End data with <CR><LF>.<CR><LF>')) state = 'data';
          return;
        case 'RSET':
          envelope = { from: null, to: [] };
          await write('250 2.0.0 Ok\r\n');
          return;
        case 'NOOP':
          await write('250 2.0.0 Ok\r\n');
          return;
        case 'QUIT':
          await reply('quit', '221 2.0.0 Bye');
          await writing;
          state = 'dead';
          socket.end();
          return;
        default:
          await write('500 5.5.2 Unknown command\r\n');
      }
    }

    async function onMessage(raw) {
      // `raw` er innholdet slik det kom, uten sluttmerket. Streng tolkning (RFC 5321 4.5.2):
      // bare CRLF er linjeskift, og et ledende punktum på hver linje fjernes.
      const text = raw.toString('latin1');
      const withoutCrlf = text.replace(/\r\n/g, '');
      if (withoutCrlf.includes('\r')) violations.push('enslig CR i innholdet');
      if (withoutCrlf.includes('\n')) violations.push('enslig LF i innholdet');
      if (/[^\x00-\x7f]/.test(text)) violations.push('8-bits tegn i innholdet');
      const lines = text.split('\r\n');
      const longest = Math.max(...lines.map((line) => line.length));
      if (longest > 998) violations.push(`linje på ${longest} tegn i innholdet`);
      const data = lines.map((line) => (line.startsWith('.') ? line.slice(1) : line)).join('\r\n');
      state = 'command';
      const message = {
        from: envelope.from,
        to: envelope.to,
        /** Innholdet etter at punktum-doblingen er fjernet: det mottakeren får. */
        data,
        raw: text,
        secure: session.secure,
        authenticatedAs: session.auth?.user ?? null,
        longestLine: longest,
      };
      envelope = { from: null, to: [] };
      queued += 1;
      if (await reply('body', `250 2.0.0 Ok: queued as FAKE${String(queued).padStart(4, '0')}`, message)) messages.push(message);
    }

    let busy = Promise.resolve();
    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      busy = busy.then(drain).catch((error) => {
        violations.push(`feil i den falske tjeneren: ${error.stack}`);
      });
    }

    async function drain() {
      for (;;) {
        if (state === 'dead') return;
        if (!greeted) violations.push('klienten snakket før hilsenen');
        if (state === 'data') {
          // Sluttmerket er «CRLF . CRLF» – eller «. CRLF» helt først, for en tom melding.
          let end = buffer.indexOf('\r\n.\r\n');
          let skip = 5;
          if (buffer.subarray(0, 3).toString('latin1') === '.\r\n') {
            end = 0;
            skip = 3;
          }
          if (end === -1) return;
          const raw = buffer.subarray(0, end);
          buffer = buffer.subarray(end + skip);
          await onMessage(raw);
          continue;
        }
        const end = buffer.indexOf('\n');
        if (end === -1) return;
        let line = buffer.subarray(0, end).toString('latin1');
        buffer = buffer.subarray(end + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        else violations.push('kommando avsluttet med enslig LF');
        if (line.includes('\r')) violations.push('enslig CR i kommando');
        session.lines.push({ secure: session.secure, text: line });

        if (state === 'auth-plain') {
          const [, user, password] = b64decode(line).split('\x00');
          await finishAuth('PLAIN', user, password);
        } else if (state === 'auth-login-user') {
          loginUser = b64decode(line);
          state = 'auth-login-password';
          await write('334 UGFzc3dvcmQ6\r\n');
        } else if (state === 'auth-login-password') {
          await finishAuth('LOGIN', loginUser, b64decode(line));
        } else {
          await onCommand(line);
        }
      }
    }

    rawSocket.on('data', onData);
    reply('greeting', '220-fake.test ESMTP\r\n220 Klar').then(() => {
      greeted = true;
    });
  }

  const server =
    mode === 'tls'
      ? tls.createServer({ ...certificate }, (socket) => onConnection(socket, true))
      : net.createServer((socket) => onConnection(socket, false));
  // Rå forbindelser som aldri blir ferdige med TLS-håndtrykket, må også kunne ryddes bort.
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    host: '127.0.0.1',
    port: server.address().port,
    messages,
    sessions,
    violations,
    /** Siste samtale. */
    get last() {
      return sessions[sessions.length - 1];
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** En tjener som tar imot forbindelsen og aldri sier et ord (heller ikke TLS). */
export async function startSilentServer() {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    host: '127.0.0.1',
    port: server.address().port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
