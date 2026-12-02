// Bildene: at bare medlemmer av familien får se dem og bare bidragsytere får laste opp,
// at alt som lastes opp kontrolleres (type, størrelse, innhold, plass), at filene og radene
// i databasen følger hverandre – også når noe går galt underveis – og at ryddingen tar
// det som er forlatt og ingenting annet.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { createMediaStore, VARIANTS } from '../server/media-store.js';
import { DETACHED_KEEP_MS, DISK_RESERVE_BYTES, MAX_MEDIA_PER_FAMILY, UPLOAD_KEEP_MS, VARIANT_LIMITS } from '../server/routes/media.js';
import { newId } from '../shared/ids.js';
import { DAY, fakeJpeg, HOUR, MINUTE, startApp, T0 } from './helpers.js';

/**
 * Familien Hansen: Kari (eier), Ola (bidragsyter) og Bestemor (leser). Ved siden av
 * finnes Familien Olsen, som Per eier. De to familiene har ingenting med hverandre å gjøre.
 */
async function household(t, env = {}) {
  const app = await startApp(env);
  t.after(() => app.close());
  const kari = app.login('kari@example.no', 'Kari');
  const family = app.seedFamily(kari, 'Familien Hansen');
  const ola = app.login('ola@example.no', 'Ola');
  app.addMember(family, ola, 'editor');
  const bestemor = app.login('bestemor@example.no', 'Bestemor');
  app.addMember(family, bestemor, 'viewer');
  const per = app.login('per@example.no', 'Per');
  const other = app.seedFamily(per, 'Familien Olsen');
  return {
    app, kari, ola, bestemor, per, family, other,
    base: `/api/families/${family.id}`,
    otherBase: `/api/families/${other.id}`,
  };
}

function refused(res, status, code) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.equal(typeof res.body.error.message, 'string');
  return res;
}

function invalid(res, field) {
  refused(res, 400, 'invalid');
  assert.equal(res.body.field, field);
  return res;
}

const SIZES = { thumb: [480, 360], medium: [1600, 1200], full: [4032, 3024] };

/** Laster opp et bilde i de oppgitte størrelsene og returnerer ID-en. */
async function uploadMedia(client, base, { variants = VARIANTS, bytes = 1024, id = newId(), query = '' } = {}) {
  for (const variant of variants) {
    const res = await client.upload(`${base}/media/${id}/${variant}${query}`, fakeJpeg(...SIZES[variant], bytes));
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  return id;
}

/** Kjører ryddingen og venter til også den delen som sletter filer, er ferdig. */
async function runMaintenance(app) {
  const { tasks } = app.services;
  const original = [...tasks];
  const pending = [];
  tasks.splice(0, tasks.length, ...original.map((task) => () => {
    const result = task();
    pending.push(result);
    return result;
  }));
  try {
    app.app.runMaintenance();
  } finally {
    tasks.splice(0, tasks.length, ...original);
  }
  await Promise.all(pending);
}

/** HEAD rett mot tjeneren: klienten i helpers.js forventer innhold i alle JSON-svar. */
async function head(app, client, path) {
  const res = await fetch(app.url + path, { method: 'HEAD', headers: client.cookie ? { cookie: client.cookie } : {} });
  return { status: res.status, headers: res.headers, length: (await res.arrayBuffer()).byteLength };
}

/** Samler opp det som logges på et nivå (loggen er ellers taus i tester). */
function captureLog(app, level) {
  const lines = [];
  app.services.log[level] = (message) => lines.push(message);
  return lines;
}

const mediaRow = (app, id) => app.db.get('SELECT * FROM media WHERE id = ?', id);
const mediaCount = (app, family) => app.db.get('SELECT COUNT(*) AS n FROM media WHERE family_id = ?', family.id).n;
const filePath = (app, family, mid, variant) => app.services.media.path(family.id, mid, variant);
const mediaDir = (app, family, mid) => dirname(filePath(app, family, mid, 'thumb'));
const familyDir = (app, family) => dirname(mediaDir(app, family, newId()));
const hasFiles = (app, family, mid) => existsSync(mediaDir(app, family, mid));
const variantsOf = (row) => VARIANTS.filter((variant) => row[`${variant}_bytes`] !== null);

// ---------- Bildelageret ----------

test('bildelageret: stier bygges bare av gyldige ID-er og kjente størrelser', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'minnebok-lager-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createMediaStore({ config: { mediaDir: root }, log: {} });
  const fid = newId();
  const mid = newId();

  assert.deepEqual(store.VARIANTS, ['thumb', 'medium', 'full']);
  assert.equal(store.path(fid, mid, 'full'), join(root, fid, mid, 'full.jpg'));
  for (const variant of store.VARIANTS) assert.ok(store.path(fid, mid, variant).startsWith(root + sep));

  const badIds = [
    '', '.', '..', '../..', `../${fid}`, `${fid}/..`, `${fid}/../${fid}`, `${fid}\0`, fid.toUpperCase(), ` ${fid}`,
    fid.replaceAll('-', ''), 'thumb', '*', undefined, null, 7, {}, [fid],
  ];
  for (const bad of badIds) {
    assert.throws(() => store.path(bad, mid, 'thumb'), TypeError, `familie ${String(bad)}`);
    assert.throws(() => store.path(fid, bad, 'thumb'), TypeError, `bilde ${String(bad)}`);
  }
  for (const bad of ['', 'large', 'THUMB', 'thumb.jpg', '../thumb', 'thumb/../../x', 'full\0', undefined, null, 0, ['full']]) {
    assert.throws(() => store.path(fid, mid, bad), TypeError, `størrelse ${String(bad)}`);
  }
  // Ugyldige ID-er stoppes også der det skrives og slettes – før noe røres på disken.
  assert.throws(() => store.path('..', '..', 'thumb'), TypeError);
  return Promise.all([
    assert.rejects(store.write('..', mid, 'thumb', Buffer.from('x')), TypeError),
    assert.rejects(store.write(fid, mid, '../x', Buffer.from('x')), TypeError),
    assert.rejects(store.size(fid, '..', 'thumb'), TypeError),
    assert.rejects(store.remove(fid, '..'), TypeError),
    assert.rejects(store.remove('..', mid), TypeError),
    assert.rejects(store.removeFamily('..'), TypeError),
    assert.rejects(store.removeFamily(''), TypeError),
  ]).then(() => assert.deepEqual(readdirSync(root), []));
});

test('bildelageret: skriver hele filer, erstatter dem og rydder etter seg', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'minnebok-lager-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createMediaStore({ config: { mediaDir: root }, log: {} });
  const [fid, otherFid, mid, otherMid] = [newId(), newId(), newId(), newId()];

  assert.equal(await store.size(fid, mid, 'thumb'), null);
  await store.write(fid, mid, 'thumb', Buffer.from('første'));
  await store.write(fid, mid, 'full', Buffer.alloc(5000, 7));
  await store.write(fid, otherMid, 'thumb', Buffer.from('et annet bilde'));
  await store.write(otherFid, mid, 'thumb', Buffer.from('en annen familie'));
  assert.equal(readFileSync(store.path(fid, mid, 'thumb'), 'utf8'), 'første');
  assert.equal(await store.size(fid, mid, 'thumb'), 7);
  assert.equal(await store.size(fid, mid, 'full'), 5000);
  assert.equal(await store.size(fid, mid, 'medium'), null);
  assert.equal(await store.size(fid, newId(), 'thumb'), null);
  assert.equal(await store.size(newId(), mid, 'thumb'), null);

  // Samme størrelse en gang til erstatter den gamle, uten å legge igjen noe annet.
  await store.write(fid, mid, 'thumb', Buffer.from('andre gang'));
  assert.equal(readFileSync(store.path(fid, mid, 'thumb'), 'utf8'), 'andre gang');
  assert.deepEqual(readdirSync(join(root, fid, mid)).sort(), ['full.jpg', 'thumb.jpg']);
  // Bare tjeneren selv skal kunne lese bildene på maskinen.
  assert.equal(statSync(store.path(fid, mid, 'thumb')).mode & 0o777, 0o600);
  assert.equal(statSync(join(root, fid, mid)).mode & 0o777, 0o700);
  assert.equal(statSync(join(root, fid)).mode & 0o777, 0o700);

  // Går skrivingen galt, står det gamle bildet urørt og ingen halve filer ligger igjen.
  mkdirSync(store.path(fid, mid, 'medium'));
  await assert.rejects(store.write(fid, mid, 'medium', Buffer.from('kommer aldri fram')));
  assert.deepEqual(readdirSync(join(root, fid, mid)).sort(), ['full.jpg', 'medium.jpg', 'thumb.jpg']);
  assert.equal(await store.size(fid, mid, 'medium'), null);
  assert.equal(readFileSync(store.path(fid, mid, 'thumb'), 'utf8'), 'andre gang');

  // Sletting av ett bilde tar alle størrelsene – og bare det bildet.
  await store.remove(fid, mid);
  assert.equal(existsSync(join(root, fid, mid)), false);
  assert.equal(await store.size(fid, otherMid, 'thumb'), 14);
  assert.equal(await store.size(otherFid, mid, 'thumb'), 16);
  await store.remove(fid, mid);
  await store.remove(newId(), newId());

  // Sletting av en familie tar hele mappa – og bare den familien.
  await store.removeFamily(fid);
  assert.equal(existsSync(join(root, fid)), false);
  assert.equal(await store.size(otherFid, mid, 'thumb'), 16);
  await store.removeFamily(fid);
  await store.removeFamily(newId());
  assert.deepEqual(readdirSync(root), [otherFid]);
});

test('bildelageret: uten datamappe brukes en midlertidig mappe, laget først når den trengs', async (t) => {
  const warnings = [];
  const store = createMediaStore({ config: { mediaDir: null }, log: { warn: (message) => warnings.push(message) } });
  assert.deepEqual(warnings, []);
  const [fid, mid] = [newId(), newId()];
  const path = store.path(fid, mid, 'thumb');
  const root = dirname(dirname(dirname(path)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.ok(root.startsWith(tmpdir() + sep) && root !== tmpdir());
  assert.equal(warnings.length, 1);

  await store.write(fid, mid, 'thumb', Buffer.from('bilde'));
  assert.equal(await store.size(fid, mid, 'thumb'), 5);
  assert.equal(store.path(fid, mid, 'thumb'), path);
  assert.equal(warnings.length, 1);
});

// ---------- Laste opp ----------

test('opplasting: tre størrelser, hver for seg – målene kommer fra den største', async (t) => {
  const { app, kari, ola, family, base } = await household(t);
  const mid = newId();
  const url = (variant) => `${base}/media/${mid}/${variant}`;

  // Rekkefølgen størrelsene kommer i er likegyldig. Svaret lister dem alltid likt.
  const medium = await ola.upload(url('medium'), fakeJpeg(1600, 1200, 5000));
  assert.equal(medium.status, 200);
  assert.deepEqual(medium.body, { media: { id: mid, variants: ['medium'] } });
  assert.equal(medium.headers.get('cache-control'), 'no-store');
  assert.deepEqual(
    { family: mediaRow(app, mid).family_id, entry: mediaRow(app, mid).entry_id, width: mediaRow(app, mid).width, height: mediaRow(app, mid).height },
    { family: family.id, entry: null, width: null, height: null },
  );

  app.clock.advance(MINUTE);
  const full = await kari.upload(url('full'), fakeJpeg(4032, 3024, 9000));
  assert.deepEqual(full.body, { media: { id: mid, variants: ['medium', 'full'] } });
  const thumb = await ola.upload(url('thumb'), fakeJpeg(480, 360, 700));
  assert.deepEqual(thumb.body, { media: { id: mid, variants: ['thumb', 'medium', 'full'] } });

  const row = mediaRow(app, mid);
  assert.deepEqual(
    {
      thumb: row.thumb_bytes, medium: row.medium_bytes, full: row.full_bytes, width: row.width, height: row.height,
      takenAt: row.taken_at, by: row.created_by, at: row.created_at,
    },
    { thumb: 700, medium: 5000, full: 9000, width: 4032, height: 3024, takenAt: null, by: ola.user.id, at: T0 },
  );
  assert.equal(mediaCount(app, family), 1);
  assert.deepEqual(readdirSync(mediaDir(app, family, mid)).sort(), ['full.jpg', 'medium.jpg', 'thumb.jpg']);
  for (const [variant, size] of [['thumb', 700], ['medium', 5000], ['full', 9000]]) {
    assert.equal(statSync(filePath(app, family, mid, variant)).size, size);
  }
  // Bildet er løst til det legges i et minne. Da følger målene med.
  const entry = await kari.put(`${base}/entries/${newId()}`, { type: 'photo', date: '2026-06-01', mediaIds: [mid] });
  assert.deepEqual(entry.body.entry.media, [{ id: mid, width: 4032, height: 3024, takenAt: null }]);
});

test('opplasting: samme størrelse en gang til erstatter den forrige', async (t) => {
  const { app, kari, ola, family, base } = await household(t);
  const mid = await uploadMedia(ola, base);
  const before = mediaRow(app, mid);
  app.clock.advance(HOUR);

  const bytes = fakeJpeg(480, 360, 3333);
  const again = await kari.upload(`${base}/media/${mid}/thumb`, bytes);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, { media: { id: mid, variants: ['thumb', 'medium', 'full'] } });
  assert.deepEqual(mediaRow(app, mid), { ...before, thumb_bytes: 3333, uploaded_at: before.uploaded_at + HOUR });
  assert.deepEqual((await kari.get(`${base}/media/${mid}/thumb`)).buffer, bytes);
  assert.equal(mediaCount(app, family), 1);
  assert.deepEqual(readdirSync(mediaDir(app, family, mid)).sort(), ['full.jpg', 'medium.jpg', 'thumb.jpg']);

  // Bare den største størrelsen bestemmer målene.
  await kari.upload(`${base}/media/${mid}/medium`, fakeJpeg(800, 600));
  assert.deepEqual([mediaRow(app, mid).width, mediaRow(app, mid).height], [4032, 3024]);
  await kari.upload(`${base}/media/${mid}/full`, fakeJpeg(3024, 4032));
  assert.deepEqual([mediaRow(app, mid).width, mediaRow(app, mid).height], [3024, 4032]);
});

test('opplasting: tidspunktet bildet ble tatt lagres når det er gyldig, og velter aldri opplastingen', async (t) => {
  const { app, kari, base } = await household(t);
  const mid = newId();
  const put = (variant, takenAt, id = mid) =>
    kari.upload(`${base}/media/${id}/${variant}${takenAt === null ? '' : `?takenAt=${encodeURIComponent(takenAt)}`}`, fakeJpeg());
  const takenAt = (id = mid) => mediaRow(app, id).taken_at;

  assert.equal((await put('thumb', '2026-05-17T10:22:31')).status, 200);
  assert.equal(takenAt(), '2026-05-17T10:22:31');
  // Uten tidspunkt, eller med et ugyldig: det som står, blir stående.
  assert.equal((await put('medium', null)).status, 200);
  assert.equal((await put('full', 'i går')).status, 200);
  assert.equal(takenAt(), '2026-05-17T10:22:31');
  // Et nytt gyldig tidspunkt erstatter det gamle.
  assert.equal((await put('full', '2026-05-18T00:00:00')).status, 200);
  assert.equal(takenAt(), '2026-05-18T00:00:00');

  // Kameraklokker kan være rare. Alt som ikke er et rent lokalt tidspunkt, blir borte.
  const odd = [
    '2026-05-17', '2026-05-17 10:22:31', '2026-05-17T10:22:31Z', '2026-05-17T10:22:31+02:00', '2026-05-17T10:22',
    '2026-13-01T10:00:00', '2026-02-30T10:00:00', '2026-05-17T24:00:00', '2026-05-17T10:60:00', '2026-05-17T10:22:60',
    '0000-00-00T00:00:00', '1899-12-31T23:59:59', "2026-05-17T10:22:31'; DROP TABLE media;--", '2026-05-17T10:22:31\n', '',
  ];
  for (const value of odd) {
    const id = newId();
    assert.equal((await put('thumb', value, id)).status, 200, value);
    assert.equal(takenAt(id), null, value);
  }
  assert.equal(takenAt(), '2026-05-18T00:00:00');
});

test('opplasting: for store filer avvises før noe lagres', async (t) => {
  const { app, kari, family, base } = await household(t);
  assert.deepEqual(VARIANT_LIMITS, { thumb: 300 * 1024, medium: 2 * 1024 * 1024, full: 15 * 1024 * 1024 });

  for (const variant of VARIANTS) {
    const limit = VARIANT_LIMITS[variant];
    const tooBig = fakeJpeg(...SIZES[variant], limit + 1);
    assert.equal(tooBig.length, limit + 1);
    const mid = newId();
    const res = refused(await kari.upload(`${base}/media/${mid}/${variant}`, tooBig), 413, 'too_large');
    assert.equal(res.headers.get('connection'), 'close');
    assert.equal(mediaRow(app, mid), undefined);
    assert.equal(hasFiles(app, family, mid), false);
  }
  assert.equal(mediaCount(app, family), 0);

  // Akkurat på grensa går det bra.
  for (const variant of VARIANTS) {
    const limit = VARIANT_LIMITS[variant];
    const mid = newId();
    const res = await kari.upload(`${base}/media/${mid}/${variant}`, fakeJpeg(...SIZES[variant], limit));
    assert.equal(res.status, 200, variant);
    assert.equal(mediaRow(app, mid)[`${variant}_bytes`], limit);
  }
  // En fil som er liten nok for «full», er for stor som «thumb».
  refused(await kari.upload(`${base}/media/${newId()}/thumb`, fakeJpeg(480, 360, VARIANT_LIMITS.thumb + 1)), 413, 'too_large');
});

/** Laster opp bit for bit uten å si størrelsen på forhånd. Svaret kan komme før alt er sendt. */
function uploadChunked(app, client, path, chunks) {
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = request(app.url + path, { method: 'PUT', headers: { cookie: client.cookie, 'content-type': 'image/jpeg' } }, (res) => {
      answered = true;
      const parts = [];
      res.on('data', (part) => parts.push(part));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(parts).toString('utf8')) }));
      // Tjeneren stenger forbindelsen etter svaret. Det er ventet.
      res.on('error', () => {});
    });
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test('opplasting: grensa gjelder også når størrelsen ikke er oppgitt på forhånd', async (t) => {
  const { app, kari, family, base } = await household(t);
  const image = fakeJpeg(480, 360, VARIANT_LIMITS.thumb + 50_000);
  const chunks = [];
  for (let offset = 0; offset < image.length; offset += 50_000) chunks.push(image.subarray(offset, offset + 50_000));

  const mid = newId();
  const res = await uploadChunked(app, kari, `${base}/media/${mid}/thumb`, chunks);
  assert.deepEqual([res.status, res.body.error.code], [413, 'too_large']);
  assert.equal(mediaRow(app, mid), undefined);
  assert.equal(hasFiles(app, family, mid), false);

  // Samme vei, innenfor grensa, går bra.
  const small = fakeJpeg(480, 360, 120_000);
  const ok = await uploadChunked(app, kari, `${base}/media/${mid}/thumb`, [small.subarray(0, 60_000), small.subarray(60_000)]);
  assert.deepEqual([ok.status, ok.body], [200, { media: { id: mid, variants: ['thumb'] } }]);
  assert.equal(mediaRow(app, mid).thumb_bytes, 120_000);
});

test('opplasting: bare JPEG – feil innholdstype, andre filtyper og ødelagte bilder avvises', async (t) => {
  const { app, kari, family, base } = await household(t);
  const url = () => `${base}/media/${newId()}/medium`;
  const good = fakeJpeg(1600, 1200);

  // Innholdstypen må være image/jpeg, uansett hva innholdet er.
  for (const type of ['image/png', 'image/jpg', 'application/octet-stream', 'application/json', 'text/html', 'multipart/form-data; boundary=x', 'image/jpeg2000']) {
    refused(await kari.upload(url(), good, type), 415, 'unsupported_media_type');
  }
  refused(await kari.call('PUT', url(), { headers: { 'content-length': '0' } }), 415, 'unsupported_media_type');
  refused(await kari.put(url(), { image: good.toString('base64') }), 415, 'unsupported_media_type');

  // … og innholdet må faktisk være et JPEG-bilde, uansett hva innholdstypen sier.
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
  const impostors = {
    png,
    gif: Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00;', 'latin1'),
    html: Buffer.from('<!doctype html><script>alert(1)</script>'),
    svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
    'bare starten': Buffer.from([0xff, 0xd8, 0xff]),
    'avkortet': good.subarray(0, good.length - 2),
    'avkortet midt i': good.subarray(0, 30),
    'søppel etter slutten': Buffer.concat([good, Buffer.from('<script>alert(1)</script>')]),
    'for bredt': fakeJpeg(8193, 100),
    'for høyt': fakeJpeg(100, 8193),
    'uten mål': fakeJpeg(0, 0),
    nuller: Buffer.alloc(4096),
  };
  for (const [label, bytes] of Object.entries(impostors)) {
    const res = await kari.upload(url(), bytes);
    assert.equal(res.status, 400, label);
    assert.deepEqual([res.body.error.code, res.body.field], ['invalid', 'image'], label);
  }
  refused(await kari.upload(url(), Buffer.alloc(0)), 400, 'invalid');

  // Ingenting av dette har satt spor: ingen rader, ingen filer.
  assert.equal(mediaCount(app, family), 0);
  assert.equal(existsSync(familyDir(app, family)), false);

  // Det største som er lov, går bra. Innholdstypen kan ha parametre og store bokstaver.
  assert.equal((await kari.upload(url(), fakeJpeg(8192, 8192))).status, 200);
  assert.equal((await kari.upload(url(), good, 'Image/JPEG; charset=binary')).status, 200);
});

test('opplasting: bilde-ID og størrelse i adressen kontrolleres, og triks blir aldri til stier på disken', async (t) => {
  const { app, kari, family, other, base } = await household(t);
  const real = await uploadMedia(kari, base);
  const image = fakeJpeg();

  const badIds = [
    'tull', real.toUpperCase(), `${real}x`, `${real}%00`, '%25', '..%2F..', '..%2F..%2F..%2Fetc%2Fpasswd',
    `..%2F${other.id}%2F${real}`, `${real}%2Fthumb`, "'%20OR%20'1'='1", '%2e%2e%2f',
  ];
  for (const id of badIds) {
    invalid(await kari.upload(`${base}/media/${id}/thumb`, image), 'mid');
    refused(await kari.get(`${base}/media/${id}/thumb`), 404, 'not_found');
  }
  for (const variant of ['large', 'original', 'THUMB', 'thumb.jpg', 'full%00', '..%2Fthumb', `..%2F..%2F${real}%2Fthumb`, '%25', 'thumb%20']) {
    invalid(await kari.upload(`${base}/media/${real}/${variant}`, image), 'variant');
    invalid(await kari.upload(`${base}/media/${newId()}/${variant}`, image), 'variant');
    refused(await kari.get(`${base}/media/${real}/${variant}`), 404, 'not_found');
  }
  // Stier som ikke passer mønsteret i det hele tatt, finnes ikke.
  refused(await kari.upload(`${base}/media/${real}`, image), 404, 'not_found');
  refused(await kari.upload(`${base}/media/${real}/thumb/ekstra`, image), 404, 'not_found');
  refused(await kari.get(`${base}/media`), 404, 'not_found');
  assert.equal((await kari.del(`${base}/media/${real}/thumb`)).status, 405);
  assert.equal((await kari.post(`${base}/media/${real}/thumb`, {})).status, 405);

  assert.equal(mediaCount(app, family), 1);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM media').n, 1);
  // På disken finnes bare det ene bildet, der det skal være.
  const root = dirname(familyDir(app, family));
  assert.deepEqual(readdirSync(root), [family.id]);
  assert.deepEqual(readdirSync(familyDir(app, family)), [real]);
  assert.deepEqual(readdirSync(mediaDir(app, family, real)).sort(), ['full.jpg', 'medium.jpg', 'thumb.jpg']);
});

// ---------- Vise ----------

test('visning: bildet kommer som JPEG med hoder som lar nettleseren ta vare på det – men ingen andre', async (t) => {
  const { app, kari, bestemor, base } = await household(t);
  const mid = newId();
  const images = { thumb: fakeJpeg(480, 360, 1500), medium: fakeJpeg(1600, 1200, 40_000), full: fakeJpeg(4032, 3024, 250_000) };
  for (const variant of VARIANTS) await kari.upload(`${base}/media/${mid}/${variant}`, images[variant]);

  for (const variant of VARIANTS) {
    const res = await bestemor.get(`${base}/media/${mid}/${variant}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.buffer, images[variant]);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.equal(res.headers.get('content-length'), String(images[variant].length));
    assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal(res.headers.get('content-disposition'), `inline; filename="${mid}.jpg"`);
    // Sikkerhetshodene som gjelder alle svar, gjelder også bilder.
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
    assert.equal(res.headers.get('set-cookie'), null);

    // HEAD gir de samme hodene, uten innhold.
    const peek = await head(app, bestemor, `${base}/media/${mid}/${variant}`);
    assert.deepEqual([peek.status, peek.length], [200, 0]);
    for (const name of ['content-type', 'content-length', 'cache-control', 'content-disposition', 'x-content-type-options']) {
      assert.equal(peek.headers.get(name), res.headers.get(name), name);
    }
  }
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM media').n, 1);
});

test('visning: filnavnet er datoen for minnet, ellers datoen bildet ble tatt, ellers ID-en', async (t) => {
  const { kari, base } = await household(t);
  const name = async (mid) => (await kari.get(`${base}/media/${mid}/thumb`)).headers.get('content-disposition');

  const plain = await uploadMedia(kari, base);
  assert.equal(await name(plain), `inline; filename="${plain}.jpg"`);
  const dated = await uploadMedia(kari, base, { query: '?takenAt=2026-05-17T10:22:31' });
  assert.equal(await name(dated), 'inline; filename="2026-05-17.jpg"');
  const eid = newId();
  await kari.put(`${base}/entries/${eid}`, { type: 'photo', date: '2026-05-20', mediaIds: [dated, plain] });
  assert.equal(await name(dated), 'inline; filename="2026-05-20.jpg"');
  assert.equal(await name(plain), 'inline; filename="2026-05-20.jpg"');
});

test('visning: størrelser som ikke er lastet opp, ukjente bilder og bilder i slettede minner finnes ikke', async (t) => {
  const { app, kari, bestemor, family, base } = await household(t);
  const warnings = captureLog(app, 'warn');
  const partial = await uploadMedia(kari, base, { variants: ['thumb'] });
  assert.equal((await bestemor.get(`${base}/media/${partial}/thumb`)).status, 200);
  const missing = refused(await bestemor.get(`${base}/media/${partial}/full`), 404, 'not_found');
  assert.deepEqual(refused(await bestemor.get(`${base}/media/${newId()}/thumb`), 404, 'not_found').body, missing.body);
  const peek = await head(app, bestemor, `${base}/media/${newId()}/thumb`);
  assert.deepEqual([peek.status, peek.length], [404, 0]);
  assert.deepEqual(warnings, []);

  // Bildene til et slettet minne vises ikke – før slettingen eventuelt angres.
  const used = await uploadMedia(kari, base);
  const eid = newId();
  await kari.put(`${base}/entries/${eid}`, { type: 'photo', date: '2026-06-01', mediaIds: [used] });
  await kari.del(`${base}/entries/${eid}`);
  for (const variant of VARIANTS) refused(await bestemor.get(`${base}/media/${used}/${variant}`), 404, 'not_found');
  await kari.post(`${base}/entries/${eid}/restore`);
  assert.equal((await bestemor.get(`${base}/media/${used}/full`)).status, 200);

  // Mangler fila på disken selv om databasen kjenner bildet, er svaret 404 – og det logges.
  rmSync(filePath(app, family, used, 'medium'));
  refused(await bestemor.get(`${base}/media/${used}/medium`), 404, 'not_found');
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes(used) && warnings[0].includes('medium'));
  assert.equal((await bestemor.get(`${base}/media/${used}/thumb`)).status, 200);
});

// ---------- Roller ----------

test('roller: alle medlemmer ser bildene, bare bidragsytere og eiere laster opp', async (t) => {
  const { app, kari, ola, bestemor, per, family, base } = await household(t);
  const mid = await uploadMedia(kari, base);
  const image = fakeJpeg(480, 360, 2222);
  const before = mediaRow(app, mid);
  const stored = readFileSync(filePath(app, family, mid, 'thumb'));

  // Ikke innlogget: 401. Innlogget, men ikke medlem: familien finnes ikke.
  for (const [client, status, code] of [[app.anon, 401, 'unauthorized'], [per, 404, 'not_found']]) {
    refused(await client.get(`${base}/media/${mid}/thumb`), status, code);
    refused(await client.get(`${base}/media/${mid}/full`), status, code);
    assert.equal((await head(app, client, `${base}/media/${mid}/thumb`)).status, status);
    refused(await client.upload(`${base}/media/${mid}/thumb`, image), status, code);
    refused(await client.upload(`${base}/media/${newId()}/thumb`, image), status, code);
  }
  // En utløpt eller oppdiktet kjeks er det samme som ingen.
  const forged = app.client('minnebok=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  refused(await forged.get(`${base}/media/${mid}/thumb`), 401, 'unauthorized');
  const svar = await app.anon.get(`${base}/media/${mid}/thumb`);
  assert.equal(svar.buffer.includes(stored.subarray(0, 64)), false);

  // Leser: ser, men laster ikke opp – verken nytt eller over noe som finnes.
  assert.deepEqual((await bestemor.get(`${base}/media/${mid}/thumb`)).buffer, stored);
  assert.equal((await head(app, bestemor, `${base}/media/${mid}/thumb`)).status, 200);
  refused(await bestemor.upload(`${base}/media/${mid}/thumb`, image), 403, 'forbidden');
  refused(await bestemor.upload(`${base}/media/${newId()}/thumb`, image), 403, 'forbidden');
  refused(await bestemor.upload(`${base}/media/tull/tull`, Buffer.from('x'), 'text/plain'), 403, 'forbidden');
  assert.deepEqual(mediaRow(app, mid), before);
  assert.deepEqual(readFileSync(filePath(app, family, mid, 'thumb')), stored);
  assert.equal(mediaCount(app, family), 1);

  // Bidragsyter og eier: ser og laster opp, også over hverandres bilder.
  for (const client of [ola, kari]) {
    assert.equal((await client.get(`${base}/media/${mid}/thumb`)).status, 200);
    assert.equal((await client.upload(`${base}/media/${newId()}/thumb`, image)).status, 200);
    assert.equal((await client.upload(`${base}/media/${mid}/thumb`, image)).status, 200);
  }
  assert.deepEqual(readFileSync(filePath(app, family, mid, 'thumb')), image);
  assert.equal(mediaCount(app, family), 3);
});

// ---------- På tvers av familier ----------

test('bilder: en annen familie kan verken se, overskrive eller ta i bruk dem', async (t) => {
  const { app, kari, per, family, other, base, otherBase } = await household(t);
  const mid = await uploadMedia(kari, base, { bytes: 4000 });
  const eid = newId();
  await kari.put(`${base}/entries/${eid}`, { type: 'photo', date: '2026-06-01', mediaIds: [mid] });
  const loose = await uploadMedia(kari, base, { variants: ['thumb'] });
  // Tante er leser hos Hansen og eier hos Olsen: eierrollen ett sted gir ingenting et annet.
  const tante = app.login('tante@example.no', 'Tante');
  app.addMember(family, tante, 'viewer');
  app.addMember(other, tante, 'owner');
  const rows = app.db.all('SELECT * FROM media ORDER BY id');
  const stored = Object.fromEntries(VARIANTS.map((variant) => [variant, readFileSync(filePath(app, family, mid, variant))]));
  const evil = fakeJpeg(666, 666, 6666);
  const unknown = refused(await per.get(`${otherBase}/media/${newId()}/thumb`), 404, 'not_found');

  // Hansens familie i adressen: Per er ikke medlem.
  for (const variant of VARIANTS) {
    refused(await per.get(`${base}/media/${mid}/${variant}`), 404, 'not_found');
    refused(await per.upload(`${base}/media/${mid}/${variant}`, evil), 404, 'not_found');
  }
  assert.equal((await head(app, per, `${base}/media/${mid}/full`)).status, 404);

  // Egen familie i adressen, Hansens bilde som ID: bildet finnes ikke der – og Hansens
  // rad og filer røres ikke av forsøket på å laste opp «over» det.
  for (const client of [per, tante]) {
    for (const id of [mid, loose]) {
      for (const variant of VARIANTS) {
        const res = refused(await client.get(`${otherBase}/media/${id}/${variant}`), 404, 'not_found');
        assert.deepEqual(res.body, unknown.body);
        refused(await client.upload(`${otherBase}/media/${id}/${variant}`, evil), 404, 'not_found');
        // Avslaget kommer før innholdet vurderes, så det er likt uansett hva som sendes.
        refused(await client.upload(`${otherBase}/media/${id}/${variant}`, Buffer.from('ikke et bilde')), 404, 'not_found');
      }
      assert.equal((await head(app, client, `${otherBase}/media/${id}/thumb`)).status, 404);
    }
    // Hansens bilder kan heller ikke legges i Olsens minner eller på Olsens barn: der ser
    // de ut som bilder som ikke finnes.
    const borrowed = refused(await client.put(`${otherBase}/entries/${newId()}`, { type: 'photo', date: '2026-06-01', mediaIds: [mid] }), 409, 'media_missing');
    assert.deepEqual(borrowed.body.missing, [mid]);
  }
  // Leser hos Hansen: Tante ser bildet der, men kan ikke laste opp over det.
  assert.deepEqual((await tante.get(`${base}/media/${mid}/full`)).buffer, stored.full);
  refused(await tante.upload(`${base}/media/${mid}/full`, evil), 403, 'forbidden');
  // Og Kari når ikke Olsens familie.
  refused(await kari.get(`${otherBase}/media/${mid}/thumb`), 404, 'not_found');
  refused(await kari.upload(`${otherBase}/media/${newId()}/thumb`, evil), 404, 'not_found');

  assert.deepEqual(app.db.all('SELECT * FROM media ORDER BY id'), rows);
  assert.equal(mediaCount(app, other), 0);
  assert.equal(existsSync(familyDir(app, other)), false);
  for (const variant of VARIANTS) assert.deepEqual(readFileSync(filePath(app, family, mid, variant)), stored[variant]);
  assert.deepEqual((await kari.get(`${base}/media/${mid}/full`)).buffer, stored.full);

  // Etter forsøkene er ID-en fortsatt Hansens: Olsen får aldri «overta» den.
  assert.equal(mediaRow(app, mid).family_id, family.id);
  assert.equal(mediaRow(app, mid).entry_id, eid);
});

// ---------- Plass ----------

test('plass: familien har en kvote, og det som erstattes eller ryddes bort, frigjør plassen sin', async (t) => {
  const { app, kari, per, family, other, base, otherBase } = await household(t, { FAMILY_QUOTA_MB: '1' });
  const quota = 1024 * 1024;
  assert.equal(app.config.limits.familyQuotaBytes, quota);
  const a = newId();
  const b = newId();
  const used = () =>
    app.db.get(
      'SELECT COALESCE(SUM(COALESCE(thumb_bytes, 0) + COALESCE(medium_bytes, 0) + COALESCE(full_bytes, 0)), 0) AS n FROM media WHERE family_id = ?',
      family.id,
    ).n;

  assert.equal((await kari.upload(`${base}/media/${a}/medium`, fakeJpeg(1600, 1200, 600_000))).status, 200);
  const full = refused(await kari.upload(`${base}/media/${b}/medium`, fakeJpeg(1600, 1200, 500_000)), 413, 'quota_exceeded');
  assert.match(full.body.error.message, /plass/);
  // Det som ikke fikk plass, har ikke satt spor.
  assert.equal(mediaRow(app, b), undefined);
  assert.equal(hasFiles(app, family, b), false);
  assert.equal(used(), 600_000);

  // Å laste opp samme størrelse på nytt koster bare forskjellen.
  assert.equal((await kari.upload(`${base}/media/${a}/medium`, fakeJpeg(1600, 1200, 700_000))).status, 200);
  assert.equal((await kari.upload(`${base}/media/${a}/thumb`, fakeJpeg(480, 360, 300_000))).status, 200);
  assert.equal(used(), 1_000_000);
  refused(await kari.upload(`${base}/media/${a}/medium`, fakeJpeg(1600, 1200, 750_000)), 413, 'quota_exceeded');
  assert.equal(mediaRow(app, a).medium_bytes, 700_000);
  assert.equal(statSync(filePath(app, family, a, 'medium')).size, 700_000);

  // Helt opp til kvoten er lov. Én byte over er det ikke.
  assert.equal((await kari.upload(`${base}/media/${b}/thumb`, fakeJpeg(480, 360, quota - 1_000_000))).status, 200);
  assert.equal(used(), quota);
  refused(await kari.upload(`${base}/media/${newId()}/thumb`, fakeJpeg(480, 360, 100)), 413, 'quota_exceeded');
  assert.equal(mediaCount(app, family), 2);

  // Kvoten gjelder hver familie for seg.
  assert.equal((await per.upload(`${otherBase}/media/${newId()}/medium`, fakeJpeg(1600, 1200, 900_000))).status, 200);
  assert.equal(mediaCount(app, other), 1);

  // Når de løse bildene ryddes bort, er det plass igjen.
  app.clock.advance(UPLOAD_KEEP_MS + 1);
  await runMaintenance(app);
  assert.equal(used(), 0);
  assert.equal((await kari.upload(`${base}/media/${newId()}/medium`, fakeJpeg(1600, 1200, 900_000))).status, 200);
});

test('plass: to opplastinger samtidig kan ikke begge få den siste plassen', async (t) => {
  const { app, kari, ola, family, base } = await household(t, { FAMILY_QUOTA_MB: '1' });
  const results = await Promise.all([
    kari.upload(`${base}/media/${newId()}/medium`, fakeJpeg(1600, 1200, 600_000)),
    ola.upload(`${base}/media/${newId()}/medium`, fakeJpeg(1600, 1200, 600_000)),
    kari.upload(`${base}/media/${newId()}/medium`, fakeJpeg(1600, 1200, 600_000)),
  ]);
  assert.deepEqual(results.map((res) => res.status).sort(), [200, 413, 413]);
  assert.ok(results.filter((res) => res.status === 413).every((res) => res.body.error.code === 'quota_exceeded'));
  assert.equal(mediaCount(app, family), 1);
  assert.deepEqual(readdirSync(familyDir(app, family)).length, 1);
});

test('plass: når disken nesten er full, avvises bilder, men innlogging og minner virker', async (t) => {
  const { app, kari, family, base } = await household(t);
  const warnings = [];
  app.services.log.warn = (message) => warnings.push(message);
  let free = DISK_RESERVE_BYTES + 1_000_000;
  app.services.media.freeBytes = () => free;

  // Det er plass til dette bildet og den avsatte delen etterpå.
  assert.equal((await kari.upload(`${base}/media/${newId()}/medium`, fakeJpeg(1600, 1200, 900_000))).status, 200);
  free -= 900_000;
  const mid = newId();
  const full = refused(await kari.upload(`${base}/media/${mid}/medium`, fakeJpeg(1600, 1200, 200_000)), 413, 'disk_full');
  assert.match(full.body.error.message, /Tjeneren er full/);
  assert.equal(mediaRow(app, mid), undefined);
  assert.equal(hasFiles(app, family, mid), false);
  assert.ok(warnings.some((line) => /Disken er nesten full/.test(line)));

  // Plassen som er holdt av, gjør at databasen fortsatt kan skrive: et minne uten bilde lagres.
  const entry = newId();
  const saved = await kari.put(`${base}/entries/${entry}`, {
    type: 'quote', date: '2026-05-01', text: 'Fortsatt plass til ord', note: '', childIds: [], mediaIds: [], favorite: false, createOnly: true,
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));

  // Når det er ryddet eller disken er gjort større, går det igjen.
  free = 10 * DISK_RESERVE_BYTES;
  assert.equal((await kari.upload(`${base}/media/${mid}/medium`, fakeJpeg(1600, 1200, 200_000))).status, 200);
});

test('plass: disken leses fra mappa bildene ligger i', async (t) => {
  const { app } = await household(t);
  const free = app.services.media.freeBytes();
  assert.ok(Number.isFinite(free) && free > 0, String(free));
});

test('plass: høyst 20 000 bilder i en minnebok, uansett hvor små de er', async (t) => {
  const { app, kari, per, family, base, otherBase } = await household(t);
  const existing = await uploadMedia(kari, base, { variants: ['thumb'] });
  app.db.run(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
     INSERT INTO media (id, family_id, thumb_bytes, created_at, uploaded_at) SELECT printf('fyll-%05d', i), ?, 1, ?, 0 FROM n`,
    MAX_MEDIA_PER_FAMILY - 2, family.id, app.clock.now(),
  );
  assert.equal((await kari.upload(`${base}/media/${newId()}/thumb`, fakeJpeg())).status, 200);
  assert.equal(mediaCount(app, family), MAX_MEDIA_PER_FAMILY);

  const mid = newId();
  refused(await kari.upload(`${base}/media/${mid}/thumb`, fakeJpeg()), 413, 'quota_exceeded');
  assert.equal(mediaRow(app, mid), undefined);
  // Bilder som alt finnes, kan fortsatt fullføres, og andre familier merker ingenting.
  assert.equal((await kari.upload(`${base}/media/${existing}/medium`, fakeJpeg())).status, 200);
  assert.equal((await per.upload(`${otherBase}/media/${newId()}/thumb`, fakeJpeg())).status, 200);
  assert.equal(mediaCount(app, family), MAX_MEDIA_PER_FAMILY);
});

// ---------- Rydding ----------

test('rydding: bilder som er tatt ut av bruk, slettes et døgn etter – rader og filer – men aldri profilbilder eller bilder i minner', async (t) => {
  const { app, kari, family, base } = await household(t);
  const emma = app.seedChild(family);
  const avatar = await uploadMedia(kari, base, { variants: ['thumb', 'medium'] });
  const oldAvatar = await uploadMedia(kari, base, { variants: ['thumb', 'medium'] });
  const attached = await uploadMedia(kari, base);
  const trashed = await uploadMedia(kari, base);
  const removed = await uploadMedia(kari, base);
  const loose = await uploadMedia(kari, base);
  // Lastet opp lenge før det ble tatt ut av bruk: fristen regnes fra da det skjedde.
  app.clock.advance(10 * DAY);
  assert.equal((await kari.patch(`${base}/children/${emma.id}`, { avatarMediaId: oldAvatar })).status, 200);
  assert.equal((await kari.patch(`${base}/children/${emma.id}`, { avatarMediaId: avatar })).status, 200);
  const eid = newId();
  const both = await kari.put(`${base}/entries/${eid}`, { type: 'photo', date: '2026-06-01', mediaIds: [attached, removed] });
  const baseUpdatedAt = both.body.entry.updatedAt;
  assert.equal((await kari.put(`${base}/entries/${eid}`, { type: 'photo', date: '2026-06-01', mediaIds: [attached], baseUpdatedAt })).status, 200);
  const trashedEntry = newId();
  await kari.put(`${base}/entries/${trashedEntry}`, { type: 'photo', date: '2026-06-01', mediaIds: [trashed] });
  await kari.del(`${base}/entries/${trashedEntry}`);
  const everything = [avatar, oldAvatar, attached, trashed, removed, loose];

  // Nøyaktig ett døgn etter: ingenting er borte ennå.
  app.clock.advance(DETACHED_KEEP_MS);
  await runMaintenance(app);
  assert.equal(mediaCount(app, family), everything.length);
  assert.ok(everything.every((mid) => hasFiles(app, family, mid)));

  app.clock.advance(1);
  const infos = captureLog(app, 'info');
  await runMaintenance(app);

  // Borte, både fra databasen og disken: det som ble byttet ut som profilbilde og det som
  // ble tatt ut av minnet sitt.
  for (const mid of [oldAvatar, removed]) {
    assert.equal(mediaRow(app, mid), undefined, mid);
    assert.equal(hasFiles(app, family, mid), false, mid);
    refused(await kari.get(`${base}/media/${mid}/thumb`), 404, 'not_found');
  }
  assert.equal(infos.length, 1);
  assert.match(infos[0], /2 bilder/);

  // Står: profilbildet, bildet i minnet, bildet i det slettede minnet (kan angres) – og det
  // løse, som aldri har vært i bruk og har en lengre frist (neste test).
  for (const mid of [avatar, attached, trashed, loose]) {
    assert.notEqual(mediaRow(app, mid), undefined, mid);
    assert.deepEqual(readdirSync(mediaDir(app, family, mid)).sort(), mid === avatar ? ['medium.jpg', 'thumb.jpg'] : ['full.jpg', 'medium.jpg', 'thumb.jpg']);
  }
  assert.deepEqual(variantsOf(mediaRow(app, avatar)), ['thumb', 'medium']);
  assert.equal((await kari.get(`${base}/media/${avatar}/medium`)).status, 200);
  assert.equal((await kari.get(`${base}/children`)).body.children[0].avatarMediaId, avatar);
  assert.equal((await kari.get(`${base}/media/${attached}/full`)).status, 200);
  assert.equal((await kari.post(`${base}/entries/${trashedEntry}/restore`)).body.entry.media[0].id, trashed);
  assert.equal((await kari.get(`${base}/media/${trashed}/full`)).status, 200);

  // Profilbildet er vernet bare så lenge det er profilbilde – og får sitt døgn derfra.
  assert.equal((await kari.patch(`${base}/children/${emma.id}`, { avatarMediaId: null })).status, 200);
  await runMaintenance(app);
  assert.notEqual(mediaRow(app, avatar), undefined);
  app.clock.advance(DETACHED_KEEP_MS + 1);
  await runMaintenance(app);
  assert.equal(mediaRow(app, avatar), undefined);
  assert.equal(hasFiles(app, family, avatar), false);
  assert.deepEqual(readdirSync(familyDir(app, family)).sort(), [attached, trashed, loose].sort());

  // Et bilde som legges i et minne igjen, er i bruk – også etter fristen.
  const again = await uploadMedia(kari, base);
  await kari.put(`${base}/entries/${eid}`, { type: 'photo', date: '2026-06-01', mediaIds: [attached, again] });
  await kari.put(`${base}/entries/${eid}`, { type: 'photo', date: '2026-06-01', mediaIds: [attached] });
  await kari.put(`${base}/entries/${eid}`, { type: 'photo', date: '2026-06-01', mediaIds: [again, attached] });
  assert.equal(mediaRow(app, again).detached_at, null);
  app.clock.advance(2 * DAY);
  await runMaintenance(app);
  assert.deepEqual(variantsOf(mediaRow(app, again)), VARIANTS);
});

test('rydding: et bilde som aldri er brukt, får stå en måned fra siste opplasting – utboksen kan bli liggende lenge', async (t) => {
  const { app, kari, per, family, other, base, otherBase } = await household(t);
  // Telefonen lastet opp bildene, men rakk ikke å sende selve minnet før den ble låst …
  const waiting = await uploadMedia(kari, base);
  const partial = await uploadMedia(kari, base, { variants: ['thumb'] });
  const idle = await uploadMedia(kari, base, { variants: ['thumb'] });
  const theirs = await uploadMedia(per, otherBase);

  // … og kommer tilbake en uke senere, etter at tjeneren har ryddet mange ganger. Bildene
  // står der fortsatt, og minnet kan sendes uten å laste opp noe på nytt.
  app.clock.advance(7 * DAY);
  await runMaintenance(app);
  assert.deepEqual(variantsOf(mediaRow(app, waiting)), VARIANTS);
  const eid = newId();
  assert.equal((await kari.put(`${base}/entries/${eid}`, { type: 'photo', date: '2026-06-01', mediaIds: [waiting] })).status, 201);

  // Fortsetter der den slapp rett før fristen: fristen regnes fra siste opplasting.
  app.clock.advance(UPLOAD_KEEP_MS - 7 * DAY - MINUTE);
  await uploadMedia(kari, base, { variants: ['medium', 'full'], id: partial });
  const resumedAt = app.clock.now();
  app.clock.advance(MINUTE);
  await runMaintenance(app);
  assert.deepEqual(variantsOf(mediaRow(app, idle)), ['thumb']);

  app.clock.advance(1);
  const infos = captureLog(app, 'info');
  await runMaintenance(app);
  // Borte: det som ble forlatt for en måned siden – også hos den andre familien.
  assert.equal(mediaRow(app, idle), undefined);
  assert.equal(hasFiles(app, family, idle), false);
  assert.equal(mediaRow(app, theirs), undefined);
  assert.equal(hasFiles(app, other, theirs), false);
  assert.match(infos[0], /2 bilder/);
  // Står: det som er i et minne, og det som nettopp ble fullført.
  assert.deepEqual(variantsOf(mediaRow(app, partial)), VARIANTS);
  assert.deepEqual(readdirSync(mediaDir(app, family, partial)).sort(), ['full.jpg', 'medium.jpg', 'thumb.jpg']);
  assert.equal(mediaRow(app, waiting).entry_id, eid);
  assert.equal((await kari.get(`${base}/media/${waiting}/full`)).status, 200);

  // Blir også det liggende, går det samme vei – en måned etter siste opplasting.
  app.clock.advance(resumedAt + UPLOAD_KEEP_MS - app.clock.now());
  await runMaintenance(app);
  assert.notEqual(mediaRow(app, partial), undefined);
  app.clock.advance(1);
  await runMaintenance(app);
  assert.equal(mediaRow(app, partial), undefined);
  assert.equal(hasFiles(app, family, partial), false);
  assert.deepEqual(readdirSync(familyDir(app, family)), [waiting]);

  // En ID som er ryddet bort, er ledig igjen.
  assert.equal((await kari.upload(`${base}/media/${idle}/thumb`, fakeJpeg())).status, 200);
  assert.deepEqual(variantsOf(mediaRow(app, idle)), ['thumb']);
});

test('rydding: et slettet barns profilbilde blir et løst bilde og ryddes bort', async (t) => {
  const { app, kari, family, base } = await household(t);
  const emma = app.seedChild(family, { name: 'Emma' });
  const noah = app.seedChild(family, { name: 'Noah', sort: 1 });
  const shared = await uploadMedia(kari, base, { variants: ['thumb', 'medium'] });
  const own = await uploadMedia(kari, base, { variants: ['thumb', 'medium'] });
  await kari.patch(`${base}/children/${emma.id}`, { avatarMediaId: shared });
  await kari.patch(`${base}/children/${noah.id}`, { avatarMediaId: shared });
  app.clock.advance(2 * DAY);
  await kari.patch(`${base}/children/${emma.id}`, { avatarMediaId: own });
  app.clock.advance(2 * DAY);
  await runMaintenance(app);
  // Bildet er fortsatt Noahs profilbilde, selv om Emma har byttet.
  assert.equal(hasFiles(app, family, shared), true);
  assert.equal(mediaRow(app, shared).detached_at, null);

  assert.equal((await kari.del(`${base}/children/${emma.id}`)).status, 204);
  assert.equal((await kari.del(`${base}/children/${noah.id}`)).status, 204);
  app.clock.advance(DETACHED_KEEP_MS + 1);
  await runMaintenance(app);
  for (const mid of [shared, own]) {
    assert.equal(mediaRow(app, mid), undefined);
    assert.equal(hasFiles(app, family, mid), false);
  }
});

test('rydding: lar filene seg ikke slette, er bildet ute av bruk med en gang og tas ved neste forsøk', async (t) => {
  const { app, kari, family, base } = await household(t);
  const stuck = await uploadMedia(kari, base);
  const fine = await uploadMedia(kari, base);
  app.clock.advance(UPLOAD_KEEP_MS + DAY);
  const warnings = captureLog(app, 'warn');
  const { remove } = app.services.media;
  app.services.media.remove = async (fid, mid) => {
    if (mid === stuck) throw new Error('disken svarer ikke');
    return remove(fid, mid);
  };

  await runMaintenance(app);
  // Det ene bildet gikk som normalt. Det andre står igjen – som en tom rad med filene sine.
  assert.equal(mediaRow(app, fine), undefined);
  assert.equal(hasFiles(app, family, fine), false);
  assert.deepEqual(variantsOf(mediaRow(app, stuck)), []);
  assert.equal(hasFiles(app, family, stuck), true);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes(stuck) && warnings[0].includes('disken svarer ikke'));
  // Det kan verken vises eller legges i et minne i mellomtiden.
  refused(await kari.get(`${base}/media/${stuck}/thumb`), 404, 'not_found');
  refused(await kari.put(`${base}/entries/${newId()}`, { type: 'photo', date: '2026-06-01', mediaIds: [stuck] }), 409, 'media_missing');

  app.services.media.remove = remove;
  await runMaintenance(app);
  assert.equal(mediaRow(app, stuck), undefined);
  assert.equal(hasFiles(app, family, stuck), false);
  assert.equal(warnings.length, 1);
});

// ---------- Når noe går galt underveis ----------

test('skrivefeil på disken: opplastingen feiler uten å ødelegge det som var der, og neste går bra', async (t) => {
  const { app, kari, family, base } = await household(t);
  const errors = captureLog(app, 'error');
  const existing = await uploadMedia(kari, base, { variants: ['thumb'] });
  const stored = readFileSync(filePath(app, family, existing, 'thumb'));
  const before = mediaRow(app, existing);
  const { write } = app.services.media;
  app.services.media.write = async () => {
    throw new Error('ENOSPC: disken er full');
  };

  const mid = newId();
  refused(await kari.upload(`${base}/media/${mid}/thumb`, fakeJpeg()), 500, 'internal');
  refused(await kari.upload(`${base}/media/${existing}/thumb`, fakeJpeg(480, 360, 9999)), 500, 'internal');
  assert.equal(errors.length, 2);
  assert.ok(errors.every((line) => line.includes('ENOSPC')));
  // Det gamle bildet er urørt. Det nye finnes bare som en tom rad, som ryddes bort av seg selv.
  assert.deepEqual(mediaRow(app, existing), before);
  assert.deepEqual(readFileSync(filePath(app, family, existing, 'thumb')), stored);
  assert.deepEqual(variantsOf(mediaRow(app, mid)), []);
  assert.equal(hasFiles(app, family, mid), false);
  refused(await kari.get(`${base}/media/${mid}/thumb`), 404, 'not_found');

  // Feilen sitter ikke igjen: neste opplasting til samme familie går som normalt.
  app.services.media.write = write;
  assert.equal((await kari.upload(`${base}/media/${mid}/thumb`, fakeJpeg())).status, 200);
  assert.deepEqual(variantsOf(mediaRow(app, mid)), ['thumb']);
  assert.equal((await kari.get(`${base}/media/${mid}/thumb`)).status, 200);
});

test('slettes familien mens et bilde lastes opp, blir ingenting liggende igjen', async (t) => {
  const { app, kari, ola, per, family, other, base, otherBase } = await household(t);
  const earlier = await uploadMedia(ola, base);
  const theirs = await uploadMedia(per, otherBase);
  const { write } = app.services.media;
  // Familien slettes akkurat idet fila skal skrives: etter at plassen er kontrollert og
  // raden laget, men før bildet er på disk.
  app.services.media.write = async (...args) => {
    app.services.media.write = write;
    const deleted = await kari.del(base, { json: { confirmName: 'Familien Hansen' } });
    assert.equal(deleted.status, 204);
    return write(...args);
  };

  const mid = newId();
  refused(await ola.upload(`${base}/media/${mid}/full`, fakeJpeg(4032, 3024, 50_000)), 404, 'not_found');
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM families WHERE id = ?', family.id).n, 0);
  assert.equal(mediaCount(app, family), 0);
  assert.equal(existsSync(familyDir(app, family)), false);
  assert.equal(hasFiles(app, family, earlier), false);
  // Den andre familien er urørt.
  assert.equal(hasFiles(app, other, theirs), true);
  assert.equal((await per.get(`${otherBase}/media/${theirs}/full`)).status, 200);
});
