// Gjenoppretting av databasen fra en sikkerhetskopi (kopi.db fra server/backup.js).
//
// Databasen kan ikke byttes ut mens tjeneren kjører. Tjeneren har den åpen, og en gammel
// minnebok.db-wal ved siden av en ny database ville blitt spilt inn i den og ødelagt den.
// Derfor gjøres det ved oppstart: legg kopien i DATA_DIR som gjenopprett.db og start
// tjeneren på nytt. Før databasen åpnes, sjekkes kopien, den gamle databasen flyttes til
// side under et nytt navn (ingenting slettes), og kopien tar plassen.

import { existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './schema.js';

export const RESTORE_FILE = 'gjenopprett.db';

/** Hva som er galt med kopien, eller null når den kan brukes. */
function problemWith(path) {
  let db;
  try {
    db = new DatabaseSync(path);
    const check = Object.values(db.prepare('PRAGMA quick_check').get() ?? {})[0];
    if (check !== 'ok') return 'fila er skadet';
    const version = db.prepare('PRAGMA user_version').get().user_version;
    const tables = db
      .prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('users', 'families', 'entries')")
      .get().n;
    if (version < 1 || tables < 3) return 'fila er ikke en database fra Minnebok';
    if (version > MIGRATIONS.length) return 'kopien er laget av en nyere versjon av Minnebok enn denne';
    return null;
  } catch (error) {
    return `fila kan ikke leses som en database (${error.code ?? error.message})`;
  } finally {
    db?.close();
  }
}

/**
 * Tar i bruk DATA_DIR/gjenopprett.db hvis den finnes. Kalles før databasen åpnes.
 * En kopi som ikke kan brukes, får navnet gjenopprett.db.avvist, og tjeneren starter med
 * databasen den hadde.
 * @returns {string|null} der den forrige databasen ble lagt, når kopien ble tatt i bruk
 */
export function restoreIfRequested(config, { log, now = Date.now }) {
  if (config.dbPath === ':memory:') return null;
  const source = join(config.dataDir, RESTORE_FILE);
  if (!existsSync(source)) return null;

  const problem = problemWith(source);
  if (problem) {
    // Ellers ville den samme feilen kommet ved hver eneste oppstart.
    renameSync(source, `${source}.avvist`);
    for (const suffix of ['-wal', '-shm']) rmSync(source + suffix, { force: true });
    log.error(`${RESTORE_FILE} ble ikke tatt i bruk: ${problem}. Fila heter nå ${RESTORE_FILE}.avvist, og databasen er som før.`);
    return null;
  }

  const target = config.dbPath;
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
  const aside = join(config.dataDir, `minnebok-forrige-${stamp}.db`);
  // Rekkefølgen tåler at strømmen går midt i: før siste steg ligger kopien der fortsatt og
  // tas i bruk ved neste oppstart, og den forrige databasen er aldri borte.
  const hadDatabase = existsSync(target);
  if (hadDatabase) renameSync(target, aside);
  // En -wal hører til databasen sin og flyttes med den, også en som ble liggende igjen fordi
  // strømmen gikk midt i en tidligere gjenoppretting. Den skal aldri møte den nye databasen.
  // -shm lages på nytt av SQLite.
  if (existsSync(`${target}-wal`)) renameSync(`${target}-wal`, `${aside}-wal`);
  rmSync(`${target}-shm`, { force: true });
  rmSync(`${source}-shm`, { force: true });
  if (existsSync(`${source}-wal`)) renameSync(`${source}-wal`, `${target}-wal`);
  renameSync(source, target);
  log.info(
    `Databasen er gjenopprettet fra ${RESTORE_FILE}.` + (hadDatabase ? ` Den forrige ligger i ${aside}.` : ''),
  );
  return hadDatabase ? aside : null;
}
