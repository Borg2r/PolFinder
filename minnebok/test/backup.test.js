// Sikkerhetskopien (server/backup.js): kan kjøres om og om igjen mens tjeneren skriver,
// og hver kjøring gir en fersk kopi.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { backup } from '../server/backup.js';
import { openDb } from '../server/db.js';

function dataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'minnebok-backup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const familiesIn = (path) => {
  const copy = new DatabaseSync(path, { readOnly: true });
  try {
    return copy.prepare('SELECT name FROM families ORDER BY name').all().map((row) => row.name);
  } finally {
    copy.close();
  }
};

test('sikkerhetskopi: hver kjøring erstatter den forrige kopien med en fersk en', (t) => {
  const dir = dataDir(t);
  // Tjeneren har databasen åpen (WAL) og skriver mens kopiene tas.
  const db = openDb(join(dir, 'minnebok.db'));
  t.after(() => db.close());
  const addFamily = (name) => db.run('INSERT INTO families (id, name, created_at) VALUES (?, ?, 0)', name, name);

  addFamily('Først');
  const target = join(dir, 'kopi.db');
  assert.equal(backup(dir), target);
  assert.deepEqual(familiesIn(target), ['Først']);

  addFamily('Senere');
  backup(dir);
  assert.deepEqual(familiesIn(target), ['Først', 'Senere'], 'andre kjøring virker og gir en fersk kopi');
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith('kopi')), ['kopi.db'], 'ingen halve kopier ligger igjen');
});

test('sikkerhetskopi: uten database lages ingen tom kopi, og en mislykket kjøring lar den forrige stå', (t) => {
  const dir = dataDir(t);
  assert.throws(() => backup(dir), /Fant ingen database/);
  assert.equal(existsSync(join(dir, 'minnebok.db')), false);
  assert.equal(existsSync(join(dir, 'kopi.db')), false);

  const db = openDb(join(dir, 'minnebok.db'));
  t.after(() => db.close());
  db.run("INSERT INTO families (id, name, created_at) VALUES ('a', 'Først', 0)");
  backup(dir);
  assert.throws(() => backup(dir, join(dir, 'finnes-ikke', 'kopi.db')));
  assert.deepEqual(familiesIn(join(dir, 'kopi.db')), ['Først']);
});

test('sikkerhetskopi: kommandoen i README virker to ganger på rad', (t) => {
  const dir = dataDir(t);
  const db = openDb(join(dir, 'minnebok.db'));
  t.after(() => db.close());
  const script = fileURLToPath(new URL('../server/backup.js', import.meta.url));
  const run = () =>
    execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', script], {
      env: { ...process.env, DATA_DIR: dir },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  assert.match(run(), /Sikkerhetskopien er lagret i .*kopi\.db/);
  assert.match(run(), /Sikkerhetskopien er lagret i .*kopi\.db/);
  assert.ok(existsSync(join(dir, 'kopi.db')));
});
