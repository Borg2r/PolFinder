// Engangskoder for innlogging: seks sifre som sendes på e-post og skrives inn i appen.
//
// En kode på seks sifre er lett å gjette for en maskin (én av en million), så alt her
// handler om å gi få forsøk: koden varer kort, tåler få feil, virker én gang, og det
// finnes høyst én om gangen per adresse. Databasen lagrer bare en HMAC av koden, låst
// til adressen og til tjenerens hemmelighet: en kopi av databasen røper ingen koder, og
// uten hemmeligheten kan ingen prøve seg fram til dem heller.

import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export const CODE_LENGTH = 6;
export const CODE_TTL_MS = 10 * 60 * 1000;
/** Så mange feil tåler én kode før den slettes. */
export const MAX_ATTEMPTS = 5;

/**
 * Koden slik brukeren skrev den → seks sifre, eller null. Mellomrom godtas («123 456»):
 * mange skriver koden slik de leser den.
 */
export function normalizeCode(input) {
  if (typeof input !== 'string' || input.length > 32) return null;
  const digits = input.replace(/\s+/g, '');
  return /^[0-9]{6}$/.test(digits) ? digits : null;
}

export function createOtp({ db, config, clock }) {
  function hash(email, code) {
    return createHmac('sha256', config.secret).update(`${email}:${code}`).digest();
  }

  /**
   * Lager en ny kode for adressen og returnerer den. En kode som fantes fra før, slutter
   * å virke: bare den nyeste e-posten gjelder.
   * @param {string} email normalisert adresse
   */
  function issue(email) {
    const code = String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, '0');
    const now = clock();
    db.run(
      `INSERT INTO otp_codes (email, code_hash, created_at, expires_at, attempts) VALUES (?, ?, ?, ?, 0)
       ON CONFLICT (email) DO UPDATE SET
         code_hash = excluded.code_hash, created_at = excluded.created_at, expires_at = excluded.expires_at, attempts = 0`,
      email,
      hash(email, code).toString('hex'),
      now,
      now + CODE_TTL_MS,
    );
    return code;
  }

  /**
   * Er dette koden som ble sendt til adressen? Riktig kode brukes opp med det samme.
   * Feil kode teller som et forsøk, og etter MAX_ATTEMPTS feil slettes koden. Svaret er
   * bare ja eller nei: hvorfor det ble nei, skal ingen utenfor få vite.
   * @param {string} email normalisert adresse
   * @param {unknown} input koden slik brukeren skrev den
   */
  function verify(email, input) {
    return db.tx(() => {
      const row = db.get('SELECT code_hash, expires_at, attempts FROM otp_codes WHERE email = ?', email);
      const candidate = normalizeCode(input);
      // Regnes ut og sammenlignes også når det ikke finnes noen kode, så tidsbruken ikke
      // røper om adressen har en kode som venter.
      const given = hash(email, candidate ?? '');
      const stored = Buffer.from(row?.code_hash ?? '', 'hex');
      const matches = timingSafeEqual(given, stored.length === given.length ? stored : Buffer.alloc(given.length));
      if (!row) return false;
      if (row.expires_at <= clock()) {
        discard(email);
        return false;
      }
      if (matches && candidate !== null) {
        discard(email);
        return true;
      }
      if (row.attempts + 1 >= MAX_ATTEMPTS) discard(email);
      else db.run('UPDATE otp_codes SET attempts = attempts + 1 WHERE email = ?', email);
      return false;
    });
  }

  function discard(email) {
    db.run('DELETE FROM otp_codes WHERE email = ?', email);
  }

  function purgeExpired() {
    db.run('DELETE FROM otp_codes WHERE expires_at <= ?', clock());
  }

  return { issue, verify, discard, purgeExpired };
}
