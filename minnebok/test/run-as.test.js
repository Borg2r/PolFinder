// Oppstart som root (Docker-bildet): datamappa gis til en vanlig bruker, og tjeneren bytter
// til den før noe annet skjer. Testene som bytter eier, krever root og hoppes ellers over
// (som i GitHub Actions). Docker-bildet prøves for seg i arbeidsflyten.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, chownSync, linkSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError } from '../server/config.js';
import { claimDataDir, dropRoot, lookupUser } from '../server/run-as.js';

const isRoot = process.getuid?.() === 0;
const asRoot = { skip: isRoot ? false : 'krever root' };
const silent = { info() {}, warn() {}, error() {} };

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'minnebok-runas-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const owner = (path) => {
  const { uid, gid } = lstatSync(path);
  return `${uid}:${gid}`;
};

test('RUN_AS: brukernavn slås opp i /etc/passwd, tall brukes som de er', (t) => {
  const passwd = join(tempDir(t), 'passwd');
  writeFileSync(passwd, 'root:x:0:0:root:/root:/bin/sh\nnode:x:1000:1000::/home/node:/bin/sh\nødelagt:x:abc:1\n');
  assert.deepEqual(lookupUser('node', passwd), { name: 'node', uid: 1000, gid: 1000 });
  assert.deepEqual(lookupUser('1001', passwd), { name: '1001', uid: 1001, gid: 1001 });
  assert.deepEqual(lookupUser('1001:50', passwd), { name: '1001:50', uid: 1001, gid: 50 });
  assert.throws(() => lookupUser('ukjent', passwd), (error) => error instanceof ConfigError && /RUN_AS=ukjent/.test(error.message));
  assert.throws(() => lookupUser('ødelagt', passwd), ConfigError);
  assert.throws(() => lookupUser('node', join(tempDir(t), 'finnes-ikke')), ConfigError);
});

/** En prosess å late som med: husker hva som ble gjort, i rekkefølge. */
function fakeProcess(uid, { ignoreSetuid = false } = {}) {
  const calls = [];
  let current = { uid, gid: uid };
  return {
    calls,
    getuid: () => current.uid,
    geteuid: () => current.uid,
    getgid: () => current.gid,
    setgroups: (groups) => calls.push(['setgroups', groups]),
    setgid: (gid) => {
      calls.push(['setgid', gid]);
      current = { ...current, gid };
    },
    setuid: (id) => {
      calls.push(['setuid', id]);
      if (!ignoreSetuid) current = { ...current, uid: id };
    },
  };
}

test('RUN_AS: en vanlig bruker kjører bare videre, root bytter til RUN_AS', () => {
  const log = silent;

  // Ikke root (npm start, docker run --user): ingenting skjer.
  const user = fakeProcess(1000);
  assert.equal(dropRoot({ RUN_AS: 'node', DATA_DIR: ':memory:' }, { log, proc: user }), null);
  assert.deepEqual(user.calls, []);
  // Windows har ikke getuid.
  assert.equal(dropRoot({ RUN_AS: 'node' }, { log, proc: {} }), null);

  // Root uten RUN_AS: kjører som før. main.js sier fra i loggen (se testen under).
  const bare = fakeProcess(0);
  assert.equal(dropRoot({ DATA_DIR: ':memory:' }, { log, proc: bare }), null);
  assert.deepEqual(bare.calls, []);

  // Root med RUN_AS: grupper og gid først, uid til slutt – etterpå er det for sent.
  const root = fakeProcess(0);
  assert.deepEqual(dropRoot({ RUN_AS: '1234:2345', DATA_DIR: ':memory:' }, { log, proc: root }), { name: '1234:2345', uid: 1234, gid: 2345 });
  assert.deepEqual(root.calls, [
    ['setgroups', [2345]],
    ['setgid', 2345],
    ['setuid', 1234],
  ]);

  // Aldri «bytt» til root, og aldri fortsett hvis byttet ikke tok.
  assert.throws(() => dropRoot({ RUN_AS: '0', DATA_DIR: ':memory:' }, { log, proc: fakeProcess(0) }), ConfigError);
  assert.throws(() => dropRoot({ RUN_AS: '1234', DATA_DIR: ':memory:' }, { log, proc: fakeProcess(0, { ignoreSetuid: true }) }), /lyktes ikke/);

  // Root uten rettigheten til å bytte bruker (--cap-drop ALL): en melding på én linje som
  // sier hva som må gjøres, ikke en rå feil fra Node. Andre feil slippes gjennom som de er.
  const capless = fakeProcess(0);
  capless.setgroups = () => {
    throw Object.assign(new Error('EPERM, Operation not permitted'), { code: 'EPERM', syscall: 'setgroups' });
  };
  assert.throws(
    () => dropRoot({ RUN_AS: '1234:2345', DATA_DIR: ':memory:' }, { log, proc: capless }),
    (error) => error instanceof ConfigError && /SETUID og SETGID/.test(error.message) && /--user 1234:2345/.test(error.message),
  );
  const broken = fakeProcess(0);
  broken.setgid = () => {
    throw Object.assign(new Error('noe annet'), { code: 'EINVAL' });
  };
  assert.throws(
    () => dropRoot({ RUN_AS: '1234', DATA_DIR: ':memory:' }, { log, proc: broken }),
    (error) => !(error instanceof ConfigError) && error.code === 'EINVAL',
  );
});

test('datamappa gis til brukeren uten å følge lenker ut av mappa', asRoot, (t) => {
  const root = tempDir(t);
  const data = join(root, 'data');
  const outside = join(root, 'utenfor.txt');
  writeFileSync(outside, 'hemmelig');
  mkdirSync(join(data, 'media', 'familie', 'bilde'), { recursive: true });
  writeFileSync(join(data, 'minnebok.db'), '');
  writeFileSync(join(data, 'secret'), 'x');
  writeFileSync(join(data, 'media', 'familie', 'bilde', 'full.jpg'), 'jpg');
  symlinkSync(outside, join(data, 'lenke'));
  symlinkSync(root, join(data, 'media', 'mappelenke'));
  linkSync(outside, join(data, 'hardlenke'));

  const user = { uid: 4321, gid: 4322 };
  const changed = claimDataDir(data, user);
  for (const path of ['', 'minnebok.db', 'secret', 'media', 'media/familie', 'media/familie/bilde', 'media/familie/bilde/full.jpg']) {
    assert.equal(owner(join(data, path)), '4321:4322', `${path || 'DATA_DIR'} skal tilhøre brukeren`);
  }
  assert.equal(changed, 7);
  // Det lenkene peker på, og fila med to navn, er ikke rørt.
  assert.equal(owner(outside), '0:0');
  assert.equal(owner(root), '0:0');
  assert.equal(owner(join(data, 'lenke')), '0:0');
  assert.equal(owner(join(data, 'hardlenke')), '0:0');

  // Neste oppstart: ingenting å gjøre.
  assert.equal(claimDataDir(data, user), 0);
});

test('datamappa: bare det som har feil eier, gås gjennom – ikke alle bildene hver gang', asRoot, (t) => {
  const data = join(tempDir(t), 'data');
  mkdirSync(join(data, 'media', 'familie', 'bilde'), { recursive: true });
  writeFileSync(join(data, 'media', 'familie', 'bilde', 'full.jpg'), 'jpg');
  const user = { uid: 4321, gid: 4321 };
  claimDataDir(data, user);

  // Noen har lagt en kopi øverst i mappa som root, og et bilde inni en mappe som alt
  // tilhører brukeren. Det første rettes; det andre ligger der tjeneren selv skriver og
  // sjekkes ikke ved hver oppstart.
  writeFileSync(join(data, 'gjenopprett.db'), '');
  writeFileSync(join(data, 'media', 'familie', 'bilde', 'thumb.jpg'), 'jpg');
  assert.equal(claimDataDir(data, user), 1);
  assert.equal(owner(join(data, 'gjenopprett.db')), '4321:4321');
  assert.equal(owner(join(data, 'media', 'familie', 'bilde', 'thumb.jpg')), '0:0');

  // En mappe med feil eier gås gjennom helt.
  chownSync(join(data, 'media'), 0, 0);
  chownSync(join(data, 'media', 'familie'), 0, 0);
  assert.equal(claimDataDir(data, user), 3);
  assert.equal(owner(join(data, 'media', 'familie', 'bilde', 'thumb.jpg')), '4321:4321');

  // Et volum verten setter inn som root ved hver start: bare toppen må rettes.
  chownSync(data, 0, 0);
  assert.equal(claimDataDir(data, user), 1);
});

test('som root: tjeneren bytter bruker for godt og eier datamappa etterpå', asRoot, (t) => {
  const root = tempDir(t);
  chmodSync(root, 0o755);
  const data = join(root, 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'minnebok.db'), '');
  const runAs = fileURLToPath(new URL('../server/run-as.js', import.meta.url));
  const script = `
    import { writeFileSync } from 'node:fs';
    const { dropRoot } = await import(${JSON.stringify(runAs)});
    const log = { info() {}, warn() {}, error() {} };
    dropRoot(process.env, { log });
    writeFileSync(process.env.DATA_DIR + '/skrevet', 'ok');
    let back = 'nei';
    try { process.setuid(0); back = 'ja'; } catch {}
    console.log(JSON.stringify({ uid: process.getuid(), euid: process.geteuid(), gid: process.getgid(), groups: process.getgroups(), back }));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { PATH: process.env.PATH, RUN_AS: '65534:65534', DATA_DIR: data },
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(out), { uid: 65534, euid: 65534, gid: 65534, groups: [65534], back: 'nei' });
  assert.equal(owner(data), '65534:65534');
  assert.equal(owner(join(data, 'minnebok.db')), '65534:65534');
  assert.equal(owner(join(data, 'skrevet')), '65534:65534');
});

/** Starter server/main.js og venter til den lytter. Returnerer det den skrev. */
async function startMain(t, env) {
  const cwd = tempDir(t);
  chmodSync(cwd, 0o755);
  const main = fileURLToPath(new URL('../server/main.js', import.meta.url));
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', main], {
    cwd,
    env: { PATH: process.env.PATH, DATA_DIR: join(cwd, 'data'), HOST: '127.0.0.1', PORT: '0', ...env },
  });
  t.after(() => child.kill('SIGKILL'));
  let output = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tjeneren startet ikke:\n${output}`)), 15_000);
    const onData = (chunk) => {
      output += chunk;
      if (!/Data: /.test(output)) return;
      clearTimeout(timer);
      // Linjene etter «Data:» skrives i samme slengen.
      setTimeout(resolve, 100);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => reject(new Error(`tjeneren avsluttet med kode ${code}:\n${output}`)));
  });
  return { output, dataDir: join(cwd, 'data') };
}

test('main.js som root: bytter til RUN_AS og sier det, eller advarer når RUN_AS mangler', asRoot, async (t) => {
  const dropped = await startMain(t, { RUN_AS: '65534:65534' });
  assert.match(dropped.output, /INFO {2}Kjører som 65534:65534 \(uid 65534\), ikke root/);
  assert.doesNotMatch(dropped.output, /kjører som root/);
  assert.equal(owner(join(dropped.dataDir, 'minnebok.db')), '65534:65534');

  const root = await startMain(t, {});
  assert.match(root.output, /ADVAR Tjeneren kjører som root\. Sett RUN_AS/);
});
