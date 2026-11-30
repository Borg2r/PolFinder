// Felles hjelpere for API-testene. Hver test starter sin egen tjener på en ledig port,
// med egen midlertidig datamappe, en klokke testen selv stiller, og en e-postleverandør
// som bare samler opp meldingene.

import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { newId } from '../shared/ids.js';

export const T0 = Date.parse('2026-06-15T10:00:00Z');
export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * Starter en tjener for én test.
 * @param {object} [env] ekstra miljøvariabler (f.eks. { SIGNUP_MODE: 'open' })
 * @returns {Promise<TestApp>} husk `await t.close()` (bruk `t.after(() => app.close())`)
 */
export async function startApp(env = {}) {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}`;
  const dataDir = mkdtempSync(join(tmpdir(), 'minnebok-test-'));

  let now = T0;
  const sent = [];
  const mail = {
    name: 'test',
    /** Sett til en Error for å la neste sending feile. */
    failNext: null,
    async send({ to, subject, text, html }) {
      if (mail.failNext) {
        const error = mail.failNext;
        mail.failNext = null;
        throw error;
      }
      sent.push({ to, subject, text, html });
      return { providerId: `test-${sent.length}` };
    },
  };

  const config = loadConfig({ DATA_DIR: dataDir, PUBLIC_URL: url, PORT: String(port), LOG_LEVEL: 'silent', ...env });
  const app = createApp(config, { mail, clock: () => now });
  server.on('request', app.handler);
  const { db, sessions } = app.services;

  /** En «nettleser»: husker kjeksen sin og snakker JSON. */
  function client(cookie = null) {
    const self = {
      cookie,
      /**
       * @param {string} method
       * @param {string} path f.eks. '/api/me'
       * @param {{ json?: object, bytes?: Buffer, type?: string, headers?: object }} [options]
       * @returns {Promise<{ status: number, headers: Headers, body: any, buffer: Buffer }>}
       */
      async call(method, path, { json, bytes, type, headers = {} } = {}) {
        const init = { method, headers: { ...headers }, redirect: 'manual' };
        if (self.cookie) init.headers.cookie = self.cookie;
        if (json !== undefined) {
          init.headers['content-type'] = 'application/json';
          init.body = JSON.stringify(json);
        } else if (bytes !== undefined) {
          init.headers['content-type'] = type ?? 'image/jpeg';
          init.body = bytes;
        }
        const response = await fetch(url + path, init);
        const buffer = Buffer.from(await response.arrayBuffer());
        let body = null;
        if ((response.headers.get('content-type') ?? '').includes('application/json')) {
          body = JSON.parse(buffer.toString('utf8'));
        }
        // Ta vare på kjeksen slik en nettleser ville gjort (også når den slettes).
        const setCookie = response.headers.getSetCookie?.()[0];
        if (setCookie) {
          const pair = setCookie.split(';')[0];
          self.cookie = pair.endsWith('=') ? null : pair;
        }
        return { status: response.status, headers: response.headers, body, buffer };
      },
      get: (path, options) => self.call('GET', path, options),
      post: (path, json = {}, options) => self.call('POST', path, { json, ...options }),
      put: (path, json = {}, options) => self.call('PUT', path, { json, ...options }),
      patch: (path, json = {}, options) => self.call('PATCH', path, { json, ...options }),
      del: (path, options) => self.call('DELETE', path, options),
      /** Laster opp rå bytes (bilder). */
      upload: (path, bytes, type = 'image/jpeg', options) => self.call('PUT', path, { bytes, type, ...options }),
    };
    return self;
  }

  /**
   * En innlogget bruker, uten å gå veien om e-post: brukeren og innloggingen legges rett
   * i databasen. Kall flere ganger med ulike adresser for flere brukere.
   * @returns klient med `.user` ({ id, email, name })
   */
  function login(email = 'kari@example.no', name = 'Kari') {
    let user = db.get('SELECT id, email, name FROM users WHERE email = ?', email);
    if (!user) {
      user = { id: newId(), email, name };
      db.run('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)', user.id, email, name, now);
    }
    const session = sessions.create(user.id, 'test');
    const self = client(session.cookie.split(';')[0]);
    self.user = { id: user.id, email: user.email, name: user.name };
    return self;
  }

  /**
   * En familie rett i databasen, med `owner` som eier.
   * @param {{ user: { id: string } }} owner klient fra login()
   * @returns {{ id: string, name: string }}
   */
  function seedFamily(owner, name = 'Familien Test') {
    const family = { id: newId(), name };
    db.run('INSERT INTO families (id, name, created_by, created_at) VALUES (?, ?, ?, ?)', family.id, name, owner.user.id, now);
    addMember(family, owner, 'owner');
    return family;
  }

  /** Gjør brukeren til medlem av familien med gitt rolle. */
  function addMember(family, member, role = 'editor') {
    db.run(
      'INSERT INTO memberships (family_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      family.id,
      member.user.id,
      role,
      now,
    );
  }

  /** Et barn rett i databasen. */
  function seedChild(family, fields = {}) {
    const child = { id: newId(), name: 'Emma', birthdate: '2023-03-15', color: 'c1', ...fields };
    db.run(
      'INSERT INTO children (id, family_id, name, birthdate, color, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      child.id,
      family.id,
      child.name,
      child.birthdate,
      child.color,
      fields.sort ?? 0,
      now,
      now,
    );
    return child;
  }

  return {
    url,
    config,
    app,
    db,
    services: app.services,
    /** E-postene som er «sendt»: [{ to, subject, text, html }] */
    sent,
    mail,
    clock: {
      now: () => now,
      /** Skru klokka fram. */
      advance(ms) {
        now += ms;
      },
    },
    anon: client(),
    client,
    login,
    seedFamily,
    addMember,
    seedChild,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      app.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/**
 * Bytes som ser ut som et JPEG-bilde med gitte mål: riktig start, en SOF0-ramme med
 * høyde og bredde, og riktig slutt. Tjeneren dekoder aldri bilder, den leser bare hodet.
 */
export function fakeJpeg(width = 1600, height = 1200, totalBytes = 2048) {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sof0 = Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  ]);
  const eoi = Buffer.from([0xff, 0xd9]);
  const fixed = soi.length + app0.length + sof0.length + eoi.length;
  // Fyll opp med kommentarsegmenter (høyst 65 535 byte hver) til ønsket størrelse.
  const parts = [soi, app0, sof0];
  let remaining = Math.max(0, totalBytes - fixed);
  while (remaining > 0) {
    const size = Math.min(remaining, 65_535 + 2);
    if (size < 4) break;
    const segment = Buffer.alloc(size, 0x20);
    segment[0] = 0xff;
    segment[1] = 0xfe;
    segment.writeUInt16BE(size - 2, 2);
    parts.push(segment);
    remaining -= size;
  }
  parts.push(eoi);
  return Buffer.concat(parts);
}
