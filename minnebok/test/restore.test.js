// Gjenoppretting (server/restore.js): en kopi lagt i DATA_DIR som gjenopprett.db tas i bruk
// ved neste oppstart. Den forrige databasen flyttes til side, og en kopi som ikke kan
// brukes, rører ikke databasen.

import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backup } from '../server/backup.js';
import { openDb } from '../server/db.js';
import { RESTORE_FILE, restoreIfRequested } from '../server/restore.js';

const NOW = Date.UTC(2026, 11, 2, 10, 11, 12);

function tempDir(t, prefix = 'minnebok-restore-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t) {
  const dataDir = tempDir(t);
  const lines = [];
  const log = { info: (m) => lines.push(`info ${m}`), warn: (m) => lines.push(`warn ${m}`), error: (m) => lines.push(`error ${m}`) };
  const config = { dataDir, dbPath: join(dataDir, 'minnebok.db') };
  const restore = () => restoreIfRequested(config, { log, now: () => NOW });
  return { dataDir, config, lines, restore };
}

const addFamily = (db, name) => db.run('INSERT INTO families (id, name, created_at) VALUES (?, ?, 0)', name, name);
const familiesIn = (path) => {
  const db = new DatabaseSync(path);
  try {
    return db.prepare('SELECT name FROM families ORDER BY name').all().map((row) => row.name);
  } finally {
    db.close();
  }
};
const asideFiles = (dir) => readdirSync(dir).filter((name) => name.startsWith('minnebok-forrige'));

test('gjenoppretting: kopien tar plassen, og den forrige databasen ligger trygt ved siden av', (t) => {
  const { dataDir, config, lines, restore } = setup(t);
  // Sikkerhetskopien tas mens bare «Før» finnes, og legges der den skal tas i bruk.
  const db = openDb(config.dbPath);
  addFamily(db, 'Før');
  renameSync(backup(dataDir), join(dataDir, RESTORE_FILE));
  // Tjeneren stoppet brått etter neste endring: den ligger fortsatt bare i -wal.
  addFamily(db, 'Etter');
  assert.ok(existsSync(`${config.dbPath}-wal`));

  const aside = restore();
  db.close();
  assert.equal(aside, join(dataDir, 'minnebok-forrige-2026-12-02T10-11-12-000Z.db'));
  assert.deepEqual(familiesIn(config.dbPath), ['Før']);
  assert.ok(!existsSync(join(dataDir, RESTORE_FILE)));
  assert.match(lines.join('\n'), /^info Databasen er gjenopprettet fra gjenopprett\.db\. Den forrige ligger i .*minnebok-forrige-/);

  // Ingenting er tapt: den forrige har fått med seg sin -wal og har begge familiene.
  assert.deepEqual(familiesIn(aside), ['Etter', 'Før']);
  // Neste oppstart gjør ingenting, og databasen åpnes som vanlig.
  assert.equal(restore(), null);
  const reopened = openDb(config.dbPath);
  assert.deepEqual(reopened.all('SELECT name FROM families').map((row) => row.name), ['Før']);
  reopened.close();
});

test('gjenoppretting: på en tom datamappe blir kopien databasen', (t) => {
  const { dataDir, config, lines, restore } = setup(t);
  const source = tempDir(t, 'minnebok-restore-kilde-');
  const db = openDb(join(source, 'minnebok.db'));
  addFamily(db, 'Hansen');
  db.close();
  backup(source, join(dataDir, RESTORE_FILE));

  assert.equal(restore(), null);
  assert.deepEqual(familiesIn(config.dbPath), ['Hansen']);
  assert.deepEqual(asideFiles(dataDir), []);
  assert.doesNotMatch(lines.join('\n'), /forrige ligger/);
});

test('gjenoppretting: en kopi som ikke kan brukes, legges til side og databasen er urørt', (t) => {
  const { dataDir, config, lines, restore } = setup(t);
  const db = openDb(config.dbPath);
  addFamily(db, 'Hansen');
  db.close();

  // En database fra en nyere utgave av appen enn denne.
  const newer = join(tempDir(t, 'minnebok-restore-ny-'), 'ny.db');
  const future = openDb(newer);
  future.exec('PRAGMA user_version = 9999');
  future.close();
  // En SQLite-database, men ikke fra Minnebok.
  const other = join(tempDir(t, 'minnebok-restore-annen-'), 'annen.db');
  const foreign = new DatabaseSync(other);
  foreign.exec('CREATE TABLE ting (id INTEGER); PRAGMA user_version = 3');
  foreign.close();

  const target = join(dataDir, RESTORE_FILE);
  const cases = [
    [() => writeFileSync(target, 'Dette er ikke en database, bare tekst som er lang nok til å ligne en fil.'), /kan ikke leses som en database/],
    [() => writeFileSync(target, ''), /ikke en database fra Minnebok/],
    [() => copyFileSync(other, target), /ikke en database fra Minnebok/],
    [() => copyFileSync(newer, target), /nyere versjon/],
  ];
  for (const [put, reason] of cases) {
    lines.length = 0;
    put();
    assert.equal(restore(), null);
    assert.match(lines.join('\n'), reason);
    assert.match(lines.join('\n'), /^error gjenopprett\.db ble ikke tatt i bruk: .*\. Fila heter nå gjenopprett\.db\.avvist, og databasen er som før\.$/);
    assert.ok(existsSync(`${target}.avvist`));
    assert.ok(!existsSync(target));
    assert.deepEqual(familiesIn(config.dbPath), ['Hansen']);
    assert.deepEqual(asideFiles(dataDir), []);
  }
});

test('gjenoppretting: uten datamappe (tester) skjer ingenting', () => {
  assert.equal(restoreIfRequested({ dataDir: ':memory:', dbPath: ':memory:' }, { log: {} }), null);
});
