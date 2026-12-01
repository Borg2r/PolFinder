// Databasen: én SQLite-fil, åpnet med Nodes innebygde node:sqlite. Kallene er
// synkrone – for én familie (eller noen få) er det både raskest og enklest, og en
// transaksjon kan aldri bli flettet sammen med en annen forespørsel.

import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './schema.js';

/**
 * @param {string} path filsti, eller ':memory:' i tester
 * @returns {Db}
 */
export function openDb(path) {
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA journal_mode = WAL');
  raw.exec('PRAGMA synchronous = NORMAL');
  raw.exec('PRAGMA foreign_keys = ON');
  raw.exec('PRAGMA busy_timeout = 5000');

  const statements = new Map();
  function prepare(sql) {
    let statement = statements.get(sql);
    if (!statement) {
      statement = raw.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  }

  let depth = 0;

  // node:sqlite gir rader uten prototype. Vanlige objekter oppfører seg som alt annet i
  // koden (sammenligning i tester, JSON, spredning) og koster ingenting i denne skalaen.
  const plain = (row) => (row === undefined ? undefined : { ...row });

  const db = {
    /** Første rad, eller undefined. Parametre: posisjonelle (?) eller ett objekt (:navn). */
    get: (sql, ...params) => plain(prepare(sql).get(...params)),
    /** Alle rader. */
    all: (sql, ...params) => prepare(sql).all(...params).map(plain),
    /** Kjører en endring. Returnerer { changes, lastInsertRowid }. */
    run: (sql, ...params) => prepare(sql).run(...params),
    /** Kjører rå SQL uten parametre (flere setninger går bra). */
    exec: (sql) => raw.exec(sql),

    /**
     * Kjører `fn` i en transaksjon: alt eller ingenting. Kan nøstes; den ytterste
     * bestemmer. `fn` må være synkron – en await midt i ville sluppet andre
     * forespørsler inn i transaksjonen.
     */
    tx(fn) {
      if (depth > 0) return fn();
      raw.exec('BEGIN IMMEDIATE');
      depth += 1;
      try {
        const result = fn();
        if (result && typeof result.then === 'function') {
          throw new TypeError('db.tx: funksjonen må være synkron');
        }
        raw.exec('COMMIT');
        return result;
      } catch (error) {
        raw.exec('ROLLBACK');
        throw error;
      } finally {
        depth -= 1;
      }
    },

    close() {
      statements.clear();
      raw.close();
    },
  };

  migrate(db);
  return db;
}

// Skjemaet bygges opp av nummererte steg som aldri endres etter at de er tatt i bruk.
// Nye behov legges til som et nytt steg, så en eksisterende database oppgraderes av
// seg selv ved neste oppstart.
function migrate(db) {
  const current = db.get('PRAGMA user_version').user_version;
  if (current > MIGRATIONS.length) {
    throw new Error(
      `Databasen er laget av en nyere versjon av Minnebok (skjema ${current}, denne kjenner ${MIGRATIONS.length}).`,
    );
  }
  for (let version = current; version < MIGRATIONS.length; version += 1) {
    db.tx(() => {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
  }
}

/** Tidsstempel i databasen (millisekunder) → ISO-tekst i API-et. */
export function iso(ms) {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString();
}
