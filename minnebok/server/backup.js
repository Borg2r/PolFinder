#!/usr/bin/env node
// Sikkerhetskopi av databasen, også mens tjeneren kjører:
//
//   node --disable-warning=ExperimentalWarning server/backup.js [målfil]
//
// Uten målfil havner kopien i kopi.db i DATA_DIR. SQLite sin VACUUM INTO nekter å skrive
// over en fil som finnes, så en fast kommando ville feilet hver gang etter den første – og
// latt en stadig eldre kopi bli liggende. Kopien skrives derfor til en midlertidig fil og
// får navnet sitt først når den er ferdig: den forrige erstattes, og en kopiering som
// stopper halvveis, etterlater aldri en halv kopi under det vanlige navnet.

import { existsSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

/**
 * Kopierer databasen i `dataDir` til `target`. Kaster med en norsk melding hvis det ikke går.
 * @returns {string} hele stien til kopien
 */
export function backup(dataDir, target = join(dataDir, 'kopi.db')) {
  const source = join(dataDir, 'minnebok.db');
  // Uten denne sjekken ville SQLite laget en tom database – og en tom «kopi».
  if (!existsSync(source)) throw new Error(`Fant ingen database i ${source}. Stemmer DATA_DIR?`);
  const destination = resolve(target);
  const partial = `${destination}.ny`;
  rmSync(partial, { force: true });
  const db = new DatabaseSync(source);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(`VACUUM INTO '${partial.replaceAll("'", "''")}'`);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  } finally {
    db.close();
  }
  renameSync(partial, destination);
  return destination;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const saved = backup(resolve(process.env.DATA_DIR || 'data'), process.argv[2]);
    console.log(`Sikkerhetskopien er lagret i ${saved}`);
  } catch (error) {
    console.error(`Sikkerhetskopien ble ikke laget: ${error?.message ?? error}`);
    process.exit(1);
  }
}
