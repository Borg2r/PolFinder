// Utboksen i nettleseren: køen som sørger for at et minne aldri går tapt på dårlig nett.
// Her testes bare logikken – med et lager i minnet, en liksom-tjener og en klokke og
// tidsur testen styrer selv.

import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyError, createMemoryStorage, createOutbox, retryDelay, VARIANTS } from '../web/js/capture/outbox.js';

const FAMILY = 'f0000000-0000-4000-8000-000000000001';
const KARI = 'u0000000-0000-4000-8000-00000000000a';

function apiError(status, message = 'Feil', code) {
  return Object.assign(new Error(message), { status, code: code ?? (status === 401 ? 'unauthorized' : status === 0 ? 'network' : 'error') });
}
const NETWORK = () => apiError(0, 'Ingen forbindelse. Prøv igjen.', 'network');

/** En tjener som husker alt den blir bedt om, og som kan bes om å feile. */
function fakeApi() {
  const api = {
    calls: [],
    /** Feil som kastes, i tur og orden, av de neste kallene. `null` = dette kallet går bra. */
    failures: [],
    /** Sett til en funksjon for å avgjøre selv: (kall) => Error | null */
    decide: null,
    entries: new Map(),
    async handle(call) {
      api.calls.push(call);
      await Promise.resolve();
      const error = api.decide ? api.decide(call) : (api.failures.shift() ?? null);
      if (error) throw error;
    },
    async uploadMedia(fid, mid, variant, blob, options = {}) {
      await api.handle({ op: 'upload', fid, mid, variant, size: blob.size, type: blob.type, takenAt: options.takenAt });
      return { media: { id: mid, variants: [variant] } };
    },
    async putEntry(fid, eid, body) {
      await api.handle({ op: 'entry', fid, eid, body });
      const entry = { id: eid, ...body, media: (body.mediaIds ?? []).map((id) => ({ id })), createdAt: 'nå' };
      api.entries.set(eid, entry);
      return { entry };
    },
    ops: () => api.calls.map((call) => (call.op === 'upload' ? `${call.mid}/${call.variant}` : `entry:${call.eid}`)),
  };
  return api;
}

function fakeTimers() {
  let nextId = 1;
  const pending = new Map();
  return {
    pending,
    set(fn, ms) {
      const id = nextId++;
      pending.set(id, { fn, ms });
      return id;
    },
    clear(id) {
      pending.delete(id);
    },
    /** Kjører tidsurene som venter (ikke de som blir satt underveis). */
    async run(filter = () => true) {
      const due = [...pending].filter(([, timer]) => filter(timer));
      for (const [id, timer] of due) {
        pending.delete(id);
        await timer.fn();
      }
    },
  };
}

function rig(options = {}) {
  const storage = options.storage === undefined ? createMemoryStorage() : options.storage;
  const api = options.api ?? fakeApi();
  const timers = fakeTimers();
  const clock = { now: 1_000_000 };
  const user = { id: KARI };
  const outbox = createOutbox({
    storage,
    api,
    now: () => clock.now,
    timers,
    random: () => 0.5,
    getUserId: () => user.id,
    ...options.deps,
  });
  return { storage, api, timers, clock, user, outbox };
}

let counter = 0;
function quote(fields = {}) {
  counter += 1;
  return { id: `e${String(counter).padStart(7, '0')}-0000-4000-8000-000000000000`, type: 'quote', date: '2026-05-17', text: 'Jeg er ikke trøtt, jeg bare hviler øynene', childIds: ['c1'], ...fields };
}

function photo(id, bytes = 10) {
  return {
    id,
    width: 4000,
    height: 3000,
    takenAt: '2026-05-17T10:22:31',
    variants: { thumb: new Blob([new Uint8Array(bytes)]), medium: new Blob([new Uint8Array(bytes * 2)]), full: new Uint8Array(bytes * 3).buffer },
  };
}

/** Lar alle løfter som er i gang få gjøre seg ferdige. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('et minne lagres på enheten før noe sendes, og vises med en gang', async () => {
  const { outbox, storage, api } = rig();
  const seen = [];
  outbox.subscribe(() => seen.push(outbox.list().map((item) => item.status).join(',')));

  const entry = quote();
  const adding = outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1')] });
  // Synlig for skjermen i samme øyeblikk – før lageret er ferdig og lenge før nettet.
  assert.equal(outbox.list().length, 1);
  assert.equal(outbox.list()[0].status, 'pending');
  assert.equal(outbox.list()[0].entry.text, entry.text);
  assert.deepEqual(outbox.list()[0].entry.media.map((m) => [m.id, m.width, m.height]), [['m1', 4000, 3000]]);
  assert.equal(api.calls.length, 0);

  await adding;
  assert.ok(storage.items.has(entry.id), 'minnet ligger i lageret');
  assert.deepEqual([...storage.blobs.keys()], ['m1/thumb', 'm1/medium', 'm1/full']);
  assert.ok([...storage.blobs.values()].every((value) => value instanceof ArrayBuffer), 'bilder lagres som rå bytes');
  assert.deepEqual([...storage.blobs.values()].map((value) => value.byteLength), [10, 20, 30]);

  await outbox.flush();
  assert.ok(seen.includes('pending') && seen.includes('sending'));
  assert.deepEqual(outbox.list(), []);
});

test('sender hver bildeutgave og så minnet, og rydder opp etterpå', async () => {
  const { outbox, storage, api } = rig();
  const sent = [];
  outbox.onSent((entry, item) => sent.push({ entry, item }));

  const entry = quote({ type: 'photo', text: 'På stranda', note: '', favorite: true });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1'), photo('m2')] });
  await outbox.flush();

  assert.deepEqual(api.ops(), ['m1/thumb', 'm1/medium', 'm1/full', 'm2/thumb', 'm2/medium', 'm2/full', `entry:${entry.id}`]);
  const upload = api.calls[0];
  assert.equal(upload.fid, FAMILY);
  assert.equal(upload.type, 'image/jpeg');
  assert.equal(upload.size, 10);
  assert.equal(upload.takenAt, '2026-05-17T10:22:31');
  // Sendes som et nytt minne: kom et tidligere forsøk fram, skal det ikke overskrive noe.
  assert.deepEqual(api.calls.at(-1).body, {
    type: 'photo', date: '2026-05-17', text: 'På stranda', note: '', childIds: ['c1'], favorite: true, mediaIds: ['m1', 'm2'],
    createOnly: true,
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].entry.id, entry.id);
  assert.equal(sent[0].item.familyId, FAMILY);
  assert.equal(storage.items.size, 0, 'minnet er ute av køen');
  assert.equal(storage.blobs.size, 0, 'bildene er slettet fra enheten');
  assert.deepEqual(outbox.list(), []);
});

test('uten nett venter minnet, og sendes når tidsuret går', async () => {
  const { outbox, api, timers, clock } = rig();
  api.failures.push(NETWORK());
  const entry = quote();
  await outbox.add({ familyId: FAMILY, userId: KARI, entry });
  await outbox.flush();

  const [item] = outbox.list();
  assert.equal(item.status, 'pending');
  assert.equal(item.attempts, 1);
  assert.equal(item.error, null);
  assert.deepEqual([...timers.pending.values()].map((timer) => timer.ms), [2000], 'nytt forsøk om to sekunder');

  // For tidlig: ingenting skjer.
  await outbox.flush();
  assert.equal(api.calls.length, 1);

  clock.now += 2000;
  await timers.run();
  await outbox.flush();
  assert.equal(api.calls.length, 2);
  assert.deepEqual(outbox.list(), []);
  assert.equal(timers.pending.size, 0);
});

test('ventetiden dobles for hvert forsøk, og kick() hopper over den', async () => {
  const { outbox, api, timers, clock } = rig();
  api.decide = () => NETWORK();
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: quote() });
  await outbox.flush();
  const waits = [];
  for (let i = 0; i < 4; i += 1) {
    const [timer] = [...timers.pending.values()];
    waits.push(timer.ms);
    clock.now += timer.ms;
    await timers.run();
    await outbox.flush();
  }
  assert.deepEqual(waits, [2000, 4000, 8000, 16000]);
  assert.equal(outbox.list()[0].attempts, 5);

  // Nettet er tilbake (hendelsen «online»): ikke vent ut de 32 sekundene.
  api.decide = null;
  await outbox.kick();
  assert.deepEqual(outbox.list(), []);
});

test('retryDelay: 2 s, 4 s, 8 s … høyst fem minutter, med slingring', () => {
  assert.equal(retryDelay(1, () => 0.5), 2000);
  assert.equal(retryDelay(2, () => 0.5), 4000);
  assert.equal(retryDelay(5, () => 0.5), 32000);
  assert.equal(retryDelay(50, () => 0.5), 300_000);
  assert.equal(retryDelay(0, () => 0.5), 2000);
  assert.equal(retryDelay(3, () => 0), 6400);
  assert.equal(retryDelay(3, () => 1), 9600);
  for (let attempts = 1; attempts < 40; attempts += 1) {
    const delay = retryDelay(attempts);
    assert.ok(delay >= 1600 && delay <= 360_000, `${attempts}: ${delay}`);
  }
});

test('classifyError skiller mellom vent, prøv igjen og gi opp', () => {
  assert.equal(classifyError(apiError(401)), 'auth');
  assert.equal(classifyError({ code: 'unauthorized' }), 'auth');
  for (const status of [400, 403, 404, 409, 413, 415, 422]) assert.equal(classifyError(apiError(status)), 'fatal', String(status));
  for (const status of [408, 429, 500, 502, 503]) assert.equal(classifyError(apiError(status)), 'retry', String(status));
  assert.equal(classifyError(NETWORK()), 'retry');
  assert.equal(classifyError(new TypeError('uventet')), 'retry');
  assert.equal(classifyError(null), 'retry');
});

test('en avbrutt opplasting fortsetter der den slapp', async () => {
  const { outbox, api, clock, timers } = rig();
  // thumb og medium går bra, full ryker.
  api.failures.push(null, null, NETWORK());
  const entry = quote({ type: 'photo', text: '' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1')] });
  await outbox.flush();
  assert.deepEqual(api.ops(), ['m1/thumb', 'm1/medium', 'm1/full']);
  assert.equal(outbox.list()[0].status, 'pending');

  api.calls.length = 0;
  clock.now += 5000;
  await timers.run();
  await outbox.flush();
  assert.deepEqual(api.ops(), ['m1/full', `entry:${entry.id}`], 'det som var ferdig, sendes ikke på nytt');
  assert.deepEqual(outbox.list(), []);
});

const mediaMissing = (missing) =>
  Object.assign(apiError(409, 'Et av bildene mangler eller er ikke ferdig lastet opp.', 'media_missing'), {
    field: 'mediaIds',
    extra: { missing },
  });

test('bilder tjeneren har ryddet bort mens minnet ventet, lastes opp på nytt fra enheten', async () => {
  const { outbox, api, clock, timers, storage } = rig();
  // Alle bildene kom fram, men telefonen ble låst før selve minnet ble sendt.
  api.decide = (call) => (call.op === 'entry' ? NETWORK() : null);
  const entry = quote({ type: 'photo', text: 'Hytta' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1'), photo('m2')] });
  await outbox.flush();
  assert.equal(outbox.list()[0].status, 'pending');
  assert.deepEqual(storage.items.get(entry.id).media.map((m) => Object.keys(m.done).length), [3, 3]);

  // Et par uker senere har tjeneren ryddet bort det første bildet (det andre var nettopp
  // lastet opp på nytt fra en annen fane, f.eks.). Svaret sier hvilket som mangler.
  api.calls.length = 0;
  let refused = false;
  api.decide = (call) => {
    if (call.op === 'entry' && !refused) {
      refused = true;
      return mediaMissing(['m1']);
    }
    return null;
  };
  clock.now += 14 * 24 * 60 * 60 * 1000;
  await timers.run();
  await outbox.kick();
  assert.deepEqual(api.ops(), [`entry:${entry.id}`, 'm1/thumb', 'm1/medium', 'm1/full', `entry:${entry.id}`]);
  assert.deepEqual(outbox.list(), [], 'sendt – ikke «failed»');
  assert.equal(storage.blobs.size, 0);
});

test('mangler bildene fortsatt etter ny opplasting, gir det «failed» – og Prøv igjen laster opp alt på nytt', async () => {
  const { outbox, api } = rig();
  let answers = [mediaMissing(['m1']), mediaMissing(['m1'])];
  api.decide = (call) => (call.op === 'entry' ? (answers.shift() ?? null) : null);
  const entry = quote({ type: 'photo', text: '' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1')] });
  await outbox.flush();
  // Én ny opplasting med en gang, ikke flere: noe annet er galt, og brukeren får vite det.
  assert.deepEqual(api.ops(), ['m1/thumb', 'm1/medium', 'm1/full', `entry:${entry.id}`, 'm1/thumb', 'm1/medium', 'm1/full', `entry:${entry.id}`]);
  const [item] = outbox.list();
  assert.equal(item.status, 'failed');
  assert.equal(item.error, 'Et av bildene mangler eller er ikke ferdig lastet opp.');

  // Prøv igjen: alle utgavene sendes på nytt, ikke bare minnet.
  api.calls.length = 0;
  answers = [];
  await outbox.retry(entry.id);
  assert.deepEqual(api.ops(), ['m1/thumb', 'm1/medium', 'm1/full', `entry:${entry.id}`]);
  assert.deepEqual(outbox.list(), []);
});

test('køen overlever at siden lastes på nytt', async () => {
  const storage = createMemoryStorage();
  const first = rig({ storage });
  first.api.failures.push(null, NETWORK());
  const entry = quote({ type: 'milestone', text: 'Første skritt' });
  await first.outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1')] });
  await first.outbox.flush();
  assert.deepEqual(first.api.ops(), ['m1/thumb', 'm1/medium']);

  // Fanen lukkes midt i en sending: det som står i lageret sier «sending».
  const stored = storage.items.get(entry.id);
  stored.status = 'sending';

  const second = rig({ storage });
  await second.outbox.ready;
  const [item] = second.outbox.list();
  assert.equal(item.id, entry.id);
  assert.equal(item.status, 'pending', 'en avbrutt sending tas opp igjen');
  assert.equal(item.entry.text, 'Første skritt');

  await second.outbox.kick();
  assert.deepEqual(second.api.ops(), ['m1/medium', 'm1/full', `entry:${entry.id}`], 'thumb ble husket som ferdig');
  assert.equal(storage.items.size, 0);
  assert.equal(storage.blobs.size, 0);
});

test('et nei fra tjeneren (4xx) gir «failed» med tjenerens melding – og Prøv igjen / Forkast', async () => {
  const { outbox, api, storage, timers } = rig();
  api.failures.push(apiError(400, 'Sitatet er for langt (høyst 2000 tegn).', 'invalid'));
  const entry = quote();
  await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [] });
  await outbox.flush();

  let [item] = outbox.list();
  assert.equal(item.status, 'failed');
  assert.equal(item.error, 'Sitatet er for langt (høyst 2000 tegn).');
  assert.equal(timers.pending.size, 0, 'ikke noe automatisk nytt forsøk');
  await outbox.kick();
  assert.equal(api.calls.length, 1, 'heller ikke når nettet kommer tilbake');
  assert.equal(storage.items.get(entry.id).status, 'failed', 'tilstanden er lagret');

  // Prøv igjen: feiler på nytt med en annen melding.
  api.failures.push(apiError(413, 'Det er ikke plass til flere bilder i denne minneboka.', 'quota_exceeded'));
  await outbox.retry(entry.id);
  [item] = outbox.list();
  assert.equal(item.status, 'failed');
  assert.equal(item.error, 'Det er ikke plass til flere bilder i denne minneboka.');

  // Prøv igjen: nå går det.
  await outbox.retry(entry.id);
  assert.deepEqual(outbox.list(), []);
  assert.equal(api.entries.size, 1);
});

test('Forkast sletter minnet og bildene fra enheten uten å sende', async () => {
  const { outbox, api, storage } = rig();
  api.decide = (call) => (call.op === 'entry' ? apiError(403, 'Du har ikke tilgang til dette.') : null);
  const entry = quote({ type: 'photo', text: '' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1')] });
  await outbox.flush();
  assert.equal(outbox.list()[0].status, 'failed');
  assert.equal(storage.blobs.size, 3);

  await outbox.discard(entry.id);
  assert.deepEqual(outbox.list(), []);
  assert.equal(storage.items.size, 0);
  assert.equal(storage.blobs.size, 0);
  await outbox.discard('finnes-ikke');
  await outbox.retry('finnes-ikke');
});

test('408, 429 og 5xx prøves igjen', async () => {
  for (const status of [408, 429, 500, 503]) {
    const { outbox, api, timers } = rig();
    api.failures.push(apiError(status, 'Vent litt'));
    await outbox.add({ familyId: FAMILY, userId: KARI, entry: quote() });
    await outbox.flush();
    assert.equal(outbox.list()[0].status, 'pending', String(status));
    assert.equal(timers.pending.size, 1, String(status));
    await outbox.kick();
    assert.deepEqual(outbox.list(), [], String(status));
  }
});

test('401 setter køen på vent til brukeren er logget inn igjen', async () => {
  const { outbox, api, timers } = rig();
  api.failures.push(apiError(401, 'Du er logget ut. Logg inn på nytt.'));
  const a = quote({ text: 'A' });
  const b = quote({ text: 'B' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: a });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: b });
  await outbox.flush();

  assert.equal(api.calls.length, 1, 'det neste minnet prøves ikke en gang');
  assert.ok(outbox.isPaused());
  assert.deepEqual(outbox.list().map((item) => [item.entry.text, item.status, item.attempts]), [['B', 'pending', 0], ['A', 'pending', 0]]);
  assert.equal(timers.pending.size, 0);

  // Nett-hendelser vekker ikke køen mens den venter på innlogging.
  await outbox.kick();
  await outbox.flush();
  assert.equal(api.calls.length, 1);

  await outbox.resume();
  assert.ok(!outbox.isPaused());
  assert.deepEqual(api.ops(), [`entry:${a.id}`, `entry:${a.id}`, `entry:${b.id}`], 'eldste først');
  assert.deepEqual(outbox.list(), []);
});

test('uten nett stopper runden: de neste minnene prøves ikke, og rekkefølgen holdes', async () => {
  const { outbox, api } = rig();
  api.decide = () => NETWORK();
  const a = quote({ text: 'A' });
  const b = quote({ text: 'B' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: a });
  await outbox.flush();
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: b });
  await outbox.flush();
  // A venter på tidsuret sitt; B ble prøvd én gang.
  assert.deepEqual(api.ops(), [`entry:${a.id}`, `entry:${b.id}`]);

  api.calls.length = 0;
  await outbox.kick();
  assert.deepEqual(api.ops(), [`entry:${a.id}`], 'A feilet på nett → B ble ikke forsøkt');

  api.calls.length = 0;
  api.decide = null;
  await outbox.kick();
  assert.deepEqual(api.ops(), [`entry:${a.id}`, `entry:${b.id}`]);
});

test('en tjenerfeil på ett minne stopper ikke de neste', async () => {
  const { outbox, api } = rig();
  const a = quote({ text: 'A' });
  const b = quote({ text: 'B' });
  api.decide = (call) => (call.eid === a.id ? apiError(400, 'Nei') : null);
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: a });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: b });
  await outbox.flush();
  assert.deepEqual(outbox.list().map((item) => [item.entry.text, item.status]), [['A', 'failed']]);
  assert.ok(api.entries.has(b.id));
});

test('bare én sending om gangen, også når flush() kalles i munnen på hverandre', async () => {
  const requests = [];
  const locks = {
    held: 0,
    async request(name, task) {
      requests.push(name);
      assert.equal(locks.held, 0, 'låsen holdes av én om gangen');
      locks.held += 1;
      try {
        return await task();
      } finally {
        locks.held -= 1;
      }
    },
  };
  const { outbox, api } = rig({ deps: { locks } });
  let active = 0;
  let peak = 0;
  const original = api.handle;
  api.handle = async (call) => {
    active += 1;
    peak = Math.max(peak, active);
    await settle();
    try {
      return await original(call);
    } finally {
      active -= 1;
    }
  };

  const entries = [quote(), quote(), quote()];
  await Promise.all(entries.map((entry) => outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo(`m-${entry.id}`)] })));
  await Promise.all([outbox.flush(), outbox.flush(), outbox.kick(), outbox.flush()]);
  await outbox.flush();

  assert.equal(peak, 1, 'aldri to forespørsler samtidig');
  assert.equal(api.calls.length, entries.length * 4, 'ingenting sendt dobbelt');
  assert.deepEqual(outbox.list(), []);
  assert.ok(requests.length >= 1 && requests.every((name) => name === 'minnebok-outbox'));
});

test('svikter låsen, sendes det likevel', async () => {
  const locks = { request: async () => { throw new Error('SecurityError'); } };
  const { outbox, api } = rig({ deps: { locks } });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: quote() });
  await outbox.flush();
  assert.equal(api.calls.length, 1);
  assert.deepEqual(outbox.list(), []);
});

test('uten IndexedDB brukes minnet, og minnet sendes likevel', async () => {
  const broken = {};
  for (const name of ['all', 'put', 'remove', 'putBlob', 'getBlob', 'removeBlobs']) {
    broken[name] = async () => {
      throw new Error('IndexedDB er sperret');
    };
  }
  for (const storage of [broken, null]) {
    const { outbox, api } = rig({ storage });
    api.failures.push(NETWORK());
    const entry = quote({ type: 'photo', text: '' });
    await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1')] });
    await outbox.flush();
    assert.equal(outbox.list().length, 1);
    assert.ok(outbox.isVolatile(entry.id), 'ligger bare i minnet');
    await outbox.kick();
    assert.deepEqual(api.ops().slice(-4), ['m1/thumb', 'm1/medium', 'm1/full', `entry:${entry.id}`]);
    assert.deepEqual(outbox.list(), []);
  }
});

test('et lager som blir fullt underveis mister ikke minnet', async () => {
  const inner = createMemoryStorage();
  let allowed = 2;
  const storage = {
    ...inner,
    async putBlob(key, buffer) {
      if (allowed-- <= 0) throw new Error('QuotaExceededError');
      return inner.putBlob(key, buffer);
    },
  };
  const { outbox, api } = rig({ storage });
  api.failures.push(NETWORK());
  const entry = quote({ type: 'photo', text: '' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1'), photo('m2')] });
  // Bildene som ikke fikk plass, ligger bare i minnet: brukeren må få vite det.
  assert.equal(outbox.isVolatile(entry.id), true);
  await outbox.flush();
  await outbox.kick();
  assert.deepEqual(api.calls.filter((call) => call.op === 'upload').map((call) => call.size).slice(-6), [10, 20, 30, 10, 20, 30]);
  assert.ok(api.entries.has(entry.id));
});

test('én bildestørrelse som ikke fikk plass i lageret, gjør at brukeren varsles – før appen lukkes', async () => {
  const inner = createMemoryStorage();
  const storage = {
    ...inner,
    async putBlob(key, buffer) {
      if (key.endsWith('/full')) throw new Error('QuotaExceededError');
      return inner.putBlob(key, buffer);
    },
  };
  const { outbox, api } = rig({ storage });
  api.decide = () => NETWORK();
  const entry = quote({ type: 'photo', text: '' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1')] });
  // Posten om minnet fikk plass, det største bildet ikke.
  assert.ok(inner.items.has(entry.id));
  assert.equal(inner.blobs.has('m1/full'), false);
  assert.equal(outbox.isVolatile(entry.id), true, 'brukeren får beskjed om å holde appen åpen');

  // Et minne uten bilder, eller med alle bildene på plass, tåler en omlasting.
  const text = quote();
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: text });
  assert.equal(outbox.isVolatile(text.id), false);

  // Ble appen lukket likevel, står minnet med en forklaring – ikke som sendt.
  const reopened = rig({ storage, api }).outbox;
  await reopened.kick();
  api.decide = null;
  await reopened.kick();
  const failed = reopened.list().find((item) => item.id === entry.id);
  assert.equal(failed?.status, 'failed');
  assert.match(failed.error, /Bildet ble borte/);
});

test('et bilde som er borte fra lageret gir en forklaring i stedet for evige forsøk', async () => {
  const { outbox, api, storage } = rig();
  api.failures.push(NETWORK());
  const entry = quote({ type: 'photo', text: '' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1')] });
  await outbox.flush();
  storage.blobs.delete('m1/full');
  storage.blobs.delete('m1/thumb');
  await outbox.kick();
  const [item] = outbox.list();
  assert.equal(item.status, 'failed');
  assert.match(item.error, /Bildet ble borte/);
  assert.ok(!api.entries.has(entry.id));
});

test('minner skrevet av en annen bruker på samme enhet sendes ikke i feil navn', async () => {
  const { outbox, api, user } = rig();
  const entry = quote();
  await outbox.add({ familyId: FAMILY, userId: KARI, entry });
  // Lagt i kø rett før utlogging; nå er en annen logget inn.
  api.calls.length = 0;
  api.entries.clear();
  const mine = quote({ text: 'Fra Ola' });
  user.id = 'ola';
  const { outbox: later, api: laterApi, user: laterUser, storage } = rig();
  laterUser.id = null;
  await later.add({ familyId: FAMILY, userId: KARI, entry: mine });
  await later.flush();
  assert.equal(laterApi.calls.length, 0, 'ingen er logget inn');
  laterUser.id = 'ola';
  await later.kick();
  assert.equal(laterApi.calls.length, 0, 'feil bruker er logget inn');
  assert.equal(storage.items.size, 1, 'minnet ligger trygt og venter');
  laterUser.id = KARI;
  await later.kick();
  assert.equal(laterApi.calls.length, 1);
  assert.deepEqual(later.list(), []);
  assert.ok(outbox);
});

test('to faner deler lager: det den andre la til sendes, det den andre sendte forsvinner', async () => {
  const storage = createMemoryStorage();
  const a = rig({ storage });
  const b = rig({ storage });
  await Promise.all([a.outbox.ready, b.outbox.ready]);

  // Fane A er uten nett og lagrer et minne.
  a.api.decide = () => NETWORK();
  const entry = quote();
  await a.outbox.add({ familyId: FAMILY, userId: KARI, entry });
  await a.outbox.flush();
  assert.equal(a.outbox.list().length, 1);
  assert.equal(b.outbox.list().length, 0);

  // Fane B våkner, finner minnet i lageret og sender det.
  await b.outbox.kick();
  assert.deepEqual(b.api.ops(), [`entry:${entry.id}`]);
  assert.equal(storage.items.size, 0);

  // Fane A oppdager at det er borte, og sier fra så lista kan hentes på nytt.
  const gone = [];
  a.outbox.onSent((sentEntry, item) => gone.push([sentEntry, item.id]));
  a.api.calls.length = 0;
  a.api.decide = null;
  await a.outbox.kick();
  assert.deepEqual(a.outbox.list(), []);
  assert.equal(a.api.calls.length, 0, 'sendes ikke en gang til');
  assert.deepEqual(gone, [[null, entry.id]]);
});

test('forhåndsvisninger lages for kortene og ryddes bort etter sending', async () => {
  const created = [];
  const revoked = [];
  const previews = {
    create(buffer) {
      const url = `blob:test/${created.length + 1}-${buffer.byteLength}`;
      created.push(url);
      return url;
    },
    revoke: (url) => revoked.push(url),
  };
  const storage = createMemoryStorage();
  const { outbox, api, timers } = rig({ storage, deps: { previews } });
  api.decide = () => NETWORK();
  const entry = quote({ type: 'photo', text: '' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [photo('m1'), photo('m2')] });
  await outbox.flush();
  // Første bilde vises stort (medium), resten smått (thumb).
  assert.deepEqual(outbox.list()[0].entry.media.map((m) => m.previewUrl), ['blob:test/1-20', 'blob:test/2-10']);

  // Etter omlasting lages de på nytt fra lageret.
  const reloaded = rig({ storage, deps: { previews } });
  await reloaded.outbox.ready;
  assert.deepEqual(reloaded.outbox.list()[0].entry.media.map((m) => m.previewUrl), ['blob:test/3-20', 'blob:test/4-10']);

  api.decide = null;
  await outbox.kick();
  assert.deepEqual(revoked, [], 'adressen lever til kortet har byttet bilde');
  await timers.run((timer) => timer.ms === 10_000);
  assert.deepEqual(revoked, ['blob:test/1-20', 'blob:test/2-10']);
});

test('lista er den samme til noe endrer seg, og lytterne kan melde seg av', async () => {
  const { outbox, api } = rig();
  api.decide = () => NETWORK();
  let calls = 0;
  const off = outbox.subscribe(() => {
    calls += 1;
  });
  assert.equal(outbox.list(), outbox.list());
  const before = outbox.list();
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: quote() });
  await outbox.flush();
  assert.notEqual(outbox.list(), before);
  assert.ok(calls > 0);
  off();
  const seen = calls;
  await outbox.kick();
  assert.equal(calls, seen);
  assert.deepEqual(VARIANTS, ['thumb', 'medium', 'full']);
});

test('en forhåndsvisning skjemaet alt har laget, vises fra første øyeblikk og ryddes av køen', async () => {
  const revoked = [];
  const previews = { create: () => 'blob:test/laget-av-koen', revoke: (url) => revoked.push(url) };
  const { outbox, api, timers } = rig({ deps: { previews } });
  api.decide = () => NETWORK();
  const entry = quote({ type: 'photo', text: '' });
  const adding = outbox.add({ familyId: FAMILY, userId: KARI, entry, media: [{ ...photo('m1'), previewUrl: 'blob:test/fra-skjemaet' }] });
  // Før noe er skrevet til lageret: kortet har bildet sitt, og spør ikke tjeneren.
  assert.equal(outbox.list()[0].entry.media[0].previewUrl, 'blob:test/fra-skjemaet');
  await adding;
  await outbox.flush();
  assert.equal(outbox.list()[0].entry.media[0].previewUrl, 'blob:test/fra-skjemaet', 'køen lager ikke en ny når den har en');

  api.decide = null;
  await outbox.kick();
  await timers.run((timer) => timer.ms === 10_000);
  assert.deepEqual(revoked, ['blob:test/fra-skjemaet']);
});

test('én lesefeil i lageret tømmer ikke køen: minnene vises og sendes fortsatt', async () => {
  const inner = createMemoryStorage();
  let failReads = false;
  const storage = {
    ...inner,
    async all() {
      if (failReads) throw new Error('InvalidStateError: The database connection is closing.');
      return inner.all();
    },
  };
  const { outbox, api } = rig({ storage });
  const sent = [];
  outbox.onSent((entry, item) => sent.push(item.id));
  api.decide = () => NETWORK();
  const entry = quote();
  await outbox.add({ familyId: FAMILY, userId: KARI, entry });
  await outbox.flush();
  failReads = true;
  await outbox.kick();
  failReads = false;
  assert.deepEqual(outbox.list().map((item) => item.id), [entry.id], 'minnet står fortsatt i lista');
  assert.deepEqual(sent, [], 'ingen tror det er sendt');
  api.decide = null;
  await outbox.kick();
  assert.ok(api.entries.has(entry.id), 'og det sendes når nettet er tilbake');
  assert.deepEqual(outbox.list(), []);
});

test('lageret prøves igjen etter en skrivefeil: bare minnet som kom under feilen, ligger i minnet', async () => {
  const inner = createMemoryStorage();
  let failWrites = true;
  const storage = {
    ...inner,
    async put(item) {
      if (failWrites) throw new Error('UnknownError');
      return inner.put(item);
    },
  };
  const { outbox, api } = rig({ storage });
  api.decide = () => NETWORK();
  const first = quote();
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: first });
  assert.equal(outbox.isVolatile(first.id), true);
  failWrites = false;
  const second = quote();
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: second });
  assert.equal(outbox.isVolatile(second.id), false, 'det neste minnet tåler en omlasting igjen');
  assert.ok(inner.items.has(second.id));
});

test('utlogging sletter brukerens ventende minner og bilder fra enheten, men ikke andres', async () => {
  const storage = createMemoryStorage();
  const { outbox, api, user } = rig({ storage });
  api.decide = () => apiError(400, 'Datoen er ugyldig');
  const mine = quote({ type: 'photo', text: '' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: mine, media: [photo('m1')] });
  const failed = quote({ text: 'Hemmelig kode 4512' });
  await outbox.add({ familyId: FAMILY, userId: KARI, entry: failed });
  await outbox.flush();
  user.id = 'ola';
  const olas = quote({ text: 'Fra Ola' });
  await outbox.add({ familyId: FAMILY, userId: 'ola', entry: olas });
  user.id = KARI;

  assert.equal((await outbox.pendingFor(KARI)).length, 2);
  assert.equal(await outbox.discardFor(KARI), 2);
  assert.deepEqual([...storage.items.keys()], [olas.id], 'bare Olas minne er igjen');
  assert.equal(storage.blobs.size, 0, 'bildene er slettet');
  assert.deepEqual((await outbox.pendingFor(KARI)).length, 0);
});
