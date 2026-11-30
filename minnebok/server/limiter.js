// Teller hendelser for å bremse misbruk: sendte e-poster per adresse og IP, feil koder,
// invitasjoner. Tellerne ligger i databasen, så en omstart nullstiller dem ikke.

import { tooMany } from './http/respond.js';

const KEEP_MS = 48 * 60 * 60 * 1000;

export function createLimiter({ db, clock }) {
  /** Antall hendelser av typen `kind` for `subject` de siste `windowMs`. */
  function count(kind, subject, windowMs) {
    return db.get(
      'SELECT COUNT(*) AS n FROM rate_events WHERE kind = ? AND subject = ? AND created_at > ?',
      kind,
      subject,
      clock() - windowMs,
    ).n;
  }

  /** Registrerer én hendelse. */
  function hit(kind, subject) {
    db.run('INSERT INTO rate_events (kind, subject, created_at) VALUES (?, ?, ?)', kind, subject, clock());
  }

  /** Sekunder til den eldste hendelsen i vinduet faller ut, altså til det er plass igjen. */
  function retryAfter(kind, subject, windowMs) {
    const oldest = db.get(
      'SELECT MIN(created_at) AS t FROM rate_events WHERE kind = ? AND subject = ? AND created_at > ?',
      kind,
      subject,
      clock() - windowMs,
    ).t;
    return oldest === null ? 0 : Math.max(1, Math.ceil((oldest + windowMs - clock()) / 1000));
  }

  /** Er grensa nådd? Registrerer ikke noe. */
  function exceeded(kind, subject, { max, windowMs }) {
    return count(kind, subject, windowMs) >= max;
  }

  /**
   * Bruker én av `max` tillatte hendelser i vinduet, eller kaster 429 med `message`
   * når kvoten er brukt opp.
   */
  function consume(kind, subject, { max, windowMs, message }) {
    if (exceeded(kind, subject, { max, windowMs })) {
      throw tooMany(message, retryAfter(kind, subject, windowMs));
    }
    hit(kind, subject);
  }

  /** Nullstiller telleren, f.eks. feil koder etter en vellykket innlogging. */
  function reset(kind, subject) {
    db.run('DELETE FROM rate_events WHERE kind = ? AND subject = ?', kind, subject);
  }

  function purge() {
    db.run('DELETE FROM rate_events WHERE created_at < ?', clock() - KEEP_MS);
  }

  return { count, hit, exceeded, consume, retryAfter, reset, purge };
}
