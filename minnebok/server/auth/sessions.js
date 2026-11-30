// Innloggede enheter. Nettleseren får en tilfeldig nøkkel i en kjeks som JavaScript
// ikke kan lese. Databasen lagrer bare en hash av nøkkelen, så en kopi av databasen
// ikke kan brukes til å logge inn som noen.
//
// Innloggingen varer lenge og forlenges ved bruk: appen skal kunne åpnes og et sitat
// skrives ned på sekunder, uten ny engangskode hver gang.

import { createHash, randomBytes } from 'node:crypto';

const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 90 * DAY_MS;
// Forleng høyst én gang i døgnet: sparer en skriving til databasen per forespørsel.
const RENEW_AFTER_MS = DAY_MS;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function createSessions({ db, config, clock }) {
  // «__Host-» får nettleseren til å nekte kjeksen hvis den ikke er Secure, har en annen
  // sti enn / eller er satt for et domene – men krever HTTPS, så lokalt brukes et vanlig navn.
  const cookieName = config.secure ? '__Host-minnebok' : 'minnebok';

  function cookie(token, expiresAt) {
    const maxAge = Math.max(0, Math.floor((expiresAt - clock()) / 1000));
    return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.secure ? '; Secure' : ''}`;
  }

  function clearCookie() {
    return `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${config.secure ? '; Secure' : ''}`;
  }

  function readToken(req) {
    const header = req.headers.cookie;
    if (!header) return null;
    for (const part of header.split(';')) {
      const index = part.indexOf('=');
      if (index === -1) continue;
      if (part.slice(0, index).trim() !== cookieName) continue;
      const value = part.slice(index + 1).trim();
      return TOKEN_RE.test(value) ? value : null;
    }
    return null;
  }

  /** Lager en ny innlogging. Returnerer nøkkelen (bare her finnes den i klartekst). */
  function create(userId, userAgent = '') {
    const token = randomBytes(32).toString('base64url');
    const now = clock();
    const expiresAt = now + SESSION_TTL_MS;
    db.run(
      'INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
      hashToken(token),
      userId,
      now,
      now,
      expiresAt,
      String(userAgent).slice(0, 200),
    );
    return { token, expiresAt, cookie: cookie(token, expiresAt) };
  }

  /**
   * Hvem sender denne forespørselen?
   * @returns {{ user: {id, email, name}, session: {tokenHash, expiresAt}, refreshCookie?: string } | null}
   */
  function authenticate(req) {
    const token = readToken(req);
    if (!token) return null;
    const tokenHash = hashToken(token);
    const row = db.get(
      `SELECT s.expires_at, s.last_seen_at, u.id, u.email, u.name
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`,
      tokenHash,
    );
    const now = clock();
    if (!row || row.expires_at <= now) return null;

    const auth = {
      user: { id: row.id, email: row.email, name: row.name },
      session: { tokenHash, expiresAt: row.expires_at },
    };
    if (now - row.last_seen_at >= RENEW_AFTER_MS) {
      const expiresAt = now + SESSION_TTL_MS;
      db.run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?', now, expiresAt, tokenHash);
      auth.session.expiresAt = expiresAt;
      auth.refreshCookie = cookie(token, expiresAt);
    }
    return auth;
  }

  /** Logger ut denne enheten. */
  function destroy(tokenHash) {
    db.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
  }

  /** Logger ut alle enhetene til en bruker. */
  function destroyAllForUser(userId) {
    db.run('DELETE FROM sessions WHERE user_id = ?', userId);
  }

  function purgeExpired() {
    db.run('DELETE FROM sessions WHERE expires_at <= ?', clock());
  }

  return { create, authenticate, destroy, destroyAllForUser, purgeExpired, cookie, clearCookie, cookieName };
}
