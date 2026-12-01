// Lesing av opptakstidspunkt fra JPEG (Exif), og regningen bak bildestørrelsene.
// Bildene her er bygd for hånd, byte for byte, så testen vet nøyaktig hva som står i dem.

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeExifDate, parseExifDate, readExifDate } from '../web/js/capture/exif.js';
import { fitSize, VARIANT_SPECS } from '../web/js/capture/image.js';

const TAG_DATE_TIME = 0x0132;
const TAG_EXIF_IFD = 0x8769;
const TAG_ORIGINAL = 0x9003;
const TAG_DIGITIZED = 0x9004;

/**
 * Bygger TIFF-delen av en Exif-blokk.
 * @param {{ little?: boolean, dateTime?: string, original?: string, digitized?: string, junkEntries?: number }} fields
 */
function tiff({ little = true, dateTime, original, digitized, junkEntries = 0 } = {}) {
  const u16 = (n) => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
  const u32 = (n) =>
    little
      ? [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]
      : [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  const ascii = (text) => [...Buffer.from(`${text}\0`, 'latin1')];
  const entry = (tag, type, count, value) => [...u16(tag), ...u16(type), ...u32(count), ...u32(value)];

  const hasExif = original !== undefined || digitized !== undefined;
  const mainCount = junkEntries + (dateTime !== undefined ? 1 : 0) + (hasExif ? 1 : 0);
  const exifCount = (original !== undefined ? 1 : 0) + (digitized !== undefined ? 1 : 0);
  const mainAt = 8;
  const mainSize = 2 + mainCount * 12 + 4;
  const exifAt = mainAt + mainSize;
  const exifSize = hasExif ? 2 + exifCount * 12 + 4 : 0;
  let dataAt = exifAt + exifSize;
  const data = [];
  const place = (text) => {
    const at = dataAt + data.length;
    data.push(...ascii(text));
    return at;
  };

  const main = [...u16(mainCount)];
  // Felter vi ikke bryr oss om (bredde, kameramerke …) skal bare hoppes over.
  for (let i = 0; i < junkEntries; i += 1) main.push(...entry(0x0100 + i, 3, 1, 4000));
  if (dateTime !== undefined) main.push(...entry(TAG_DATE_TIME, 2, dateTime.length + 1, place(dateTime)));
  if (hasExif) main.push(...entry(TAG_EXIF_IFD, 4, 1, exifAt));
  main.push(...u32(0));

  const exif = [];
  if (hasExif) {
    exif.push(...u16(exifCount));
    if (original !== undefined) exif.push(...entry(TAG_ORIGINAL, 2, original.length + 1, place(original)));
    if (digitized !== undefined) exif.push(...entry(TAG_DIGITIZED, 2, digitized.length + 1, place(digitized)));
    exif.push(...u32(0));
  }

  const header = little ? [0x49, 0x49, ...u16(42), ...u32(8)] : [0x4d, 0x4d, ...u16(42), ...u32(8)];
  return Buffer.from([...header, ...main, ...exif, ...data]);
}

function segment(marker, payload) {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const JFIF = segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'));
const exifSegment = (tiffBytes) => segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiffBytes]));
const SOS = segment(0xda, Buffer.alloc(10));

function jpeg(...segments) {
  return Buffer.concat([SOI, ...segments, SOS, Buffer.alloc(64, 0x55), EOI]);
}

test('leser DateTimeOriginal i begge byterekkefølger', () => {
  for (const little of [true, false]) {
    const bytes = jpeg(exifSegment(tiff({ little, dateTime: '2026:06:01 08:00:00', original: '2026:05:17 10:22:31' })));
    assert.equal(parseExifDate(bytes), '2026-05-17T10:22:31', little ? 'II' : 'MM');
  }
});

test('faller tilbake på DateTimeDigitized og så DateTime', () => {
  assert.equal(parseExifDate(jpeg(exifSegment(tiff({ digitized: '2025:12:24 17:05:09', dateTime: '2026:01:02 03:04:05' })))), '2025-12-24T17:05:09');
  assert.equal(parseExifDate(jpeg(exifSegment(tiff({ dateTime: '2026:01:02 03:04:05' })))), '2026-01-02T03:04:05');
  assert.equal(parseExifDate(jpeg(exifSegment(tiff({ little: false, dateTime: '2026:01:02 03:04:05' })))), '2026-01-02T03:04:05');
});

test('en ugyldig opptaksdato hoppes over til fordel for neste felt', () => {
  const bytes = jpeg(exifSegment(tiff({ original: '0000:00:00 00:00:00', dateTime: '2024:02:29 23:59:59' })));
  assert.equal(parseExifDate(bytes), '2024-02-29T23:59:59');
});

test('finner Exif bak andre segmenter og fyllbyter', () => {
  const xmp = segment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>', 'latin1'));
  const comment = segment(0xfe, Buffer.alloc(300, 0x20));
  const fill = Buffer.from([0xff, 0xff, 0xff]);
  const bytes = Buffer.concat([SOI, JFIF, xmp, comment, fill, exifSegment(tiff({ junkEntries: 6, original: '2023:03:15 06:45:00' })), SOS, EOI]);
  assert.equal(parseExifDate(bytes), '2023-03-15T06:45:00');
});

test('tar imot ArrayBuffer, Uint8Array med forskyvning og DataView', () => {
  const bytes = jpeg(exifSegment(tiff({ original: '2026:05:17 10:22:31' })));
  const padded = Buffer.concat([Buffer.alloc(7), bytes]);
  const exact = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  assert.equal(parseExifDate(exact), '2026-05-17T10:22:31');
  assert.equal(parseExifDate(new Uint8Array(padded.buffer, padded.byteOffset + 7, bytes.length)), '2026-05-17T10:22:31');
  assert.equal(parseExifDate(new DataView(padded.buffer, padded.byteOffset + 7, bytes.length)), '2026-05-17T10:22:31');
});

test('gir null når det ikke finnes noe tidspunkt', () => {
  assert.equal(parseExifDate(jpeg(JFIF)), null, 'uten Exif');
  assert.equal(parseExifDate(jpeg(exifSegment(tiff({ junkEntries: 3 })))), null, 'Exif uten dato');
  assert.equal(parseExifDate(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')), null, 'ikke JPEG');
  assert.equal(parseExifDate(new ArrayBuffer(0)), null, 'tom');
  assert.equal(parseExifDate(SOI), null, 'bare starten');
  assert.equal(parseExifDate(null), null);
  assert.equal(parseExifDate('tekst'), null);
});

test('leser ikke forbi bildedataene', () => {
  // Exif etter SOS finnes ikke i ekte filer; det som står der er bildedata som tilfeldigvis ligner.
  const bytes = Buffer.concat([SOI, JFIF, SOS, exifSegment(tiff({ original: '2026:05:17 10:22:31' })), EOI]);
  assert.equal(parseExifDate(bytes), null);
});

test('normaliserer og avviser datoer', () => {
  assert.equal(normalizeExifDate('2026:05:17 10:22:31'), '2026-05-17T10:22:31');
  assert.equal(normalizeExifDate('2026-05-17T10:22:31+02:00'), '2026-05-17T10:22:31');
  for (const bad of ['', '    :  :     :  :  ', '0000:00:00 00:00:00', '2026:13:01 00:00:00', '2026:02:30 00:00:00', '2025:02:29 12:00:00',
    '2026:05:17 24:00:00', '2026:05:17 10:60:00', '2026:05:17 10:22:61', '1899:12:31 10:00:00', '2026:05:17', undefined, null, 42]) {
    assert.equal(normalizeExifDate(bad), null, String(bad));
  }
});

test('ødelagte og fiendtlige filer gir null og kaster aldri', () => {
  const good = jpeg(JFIF, exifSegment(tiff({ junkEntries: 4, dateTime: '2026:01:02 03:04:05', original: '2026:05:17 10:22:31' })));

  // Avkortet på hvert eneste sted.
  for (let length = 0; length < good.length; length += 1) {
    const result = parseExifDate(good.subarray(0, length));
    assert.ok(result === null || result === '2026-05-17T10:22:31' || result === '2026-01-02T03:04:05', `lengde ${length}: ${result}`);
  }

  // Hver byte i Exif-blokka byttet ut med ytterverdier: pekere ut i løse lufta, kjempetall, nuller.
  const exifAt = good.indexOf(Buffer.from('Exif\0\0', 'latin1'));
  for (let i = exifAt; i < exifAt + 120 && i < good.length; i += 1) {
    for (const value of [0x00, 0xff, 0x7f, 0x80]) {
      const broken = Buffer.from(good);
      broken[i] = value;
      const result = parseExifDate(broken);
      assert.ok(result === null || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(result), `byte ${i} = ${value}: ${result}`);
    }
  }

  // En katalog som peker på seg selv, og en som påstår å ha 65 535 felt.
  const loop = tiff({ original: '2026:05:17 10:22:31' });
  loop.writeUInt32LE(8, 8 + 2 + 8); // Exif-pekeren → hovedkatalogen
  assert.equal(parseExifDate(jpeg(exifSegment(loop))), null);
  const huge = tiff({ dateTime: '2026:01:02 03:04:05' });
  huge.writeUInt16LE(0xffff, 8);
  assert.doesNotThrow(() => parseExifDate(jpeg(exifSegment(huge))));

  // Segmentlengde 0 og 1 er ugyldig, og må ikke gi en evig løkke.
  for (const size of [0, 1]) {
    const bad = Buffer.concat([SOI, Buffer.from([0xff, 0xe1, 0x00, size]), Buffer.alloc(32)]);
    assert.equal(parseExifDate(bad), null);
  }

  // Bare fyllbyter, og rent støy.
  assert.equal(parseExifDate(Buffer.concat([SOI, Buffer.alloc(5000, 0xff)])), null);
  let seed = 12345;
  const noise = Buffer.alloc(4096);
  for (let round = 0; round < 200; round += 1) {
    for (let i = 0; i < noise.length; i += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      noise[i] = seed >> 16;
    }
    noise[0] = 0xff;
    noise[1] = 0xd8;
    noise[2] = 0xff;
    noise[3] = 0xe1;
    noise.write('Exif\0\0II*\0', 6, 'latin1');
    assert.doesNotThrow(() => parseExifDate(noise));
  }
});

test('readExifDate leser bare starten av fila og tåler alt', async () => {
  const bytes = jpeg(exifSegment(tiff({ little: false, original: '2026:05:17 10:22:31' })));
  const big = new Blob([bytes, new Uint8Array(600_000)]);
  let read = 0;
  const spy = {
    slice(start, end) {
      read = end - start;
      return big.slice(start, end);
    },
  };
  assert.equal(await readExifDate(spy), '2026-05-17T10:22:31');
  assert.ok(read <= 256 * 1024, `leste ${read} byte`);

  assert.equal(await readExifDate(new Blob([bytes])), '2026-05-17T10:22:31');
  assert.equal(await readExifDate(new Blob(['ikke et bilde'])), null);
  assert.equal(await readExifDate(null), null);
  assert.equal(await readExifDate({}), null);
  assert.equal(await readExifDate({ slice: () => ({ arrayBuffer: () => Promise.reject(new Error('lesefeil')) }) }), null);
});

test('bildestørrelser: lengste side, aldri forstørret, under lerretsgrensen', () => {
  assert.deepEqual(fitSize(4032, 3024, VARIANT_SPECS.thumb.edge), { width: 480, height: 360 });
  assert.deepEqual(fitSize(3024, 4032, VARIANT_SPECS.medium.edge), { width: 1200, height: 1600 });
  assert.deepEqual(fitSize(4032, 3024, VARIANT_SPECS.full.edge), { width: 4032, height: 3024 });
  assert.deepEqual(fitSize(8064, 6048, VARIANT_SPECS.full.edge), { width: 4096, height: 3072 });
  assert.deepEqual(fitSize(320, 200, VARIANT_SPECS.full.edge), { width: 320, height: 200 }, 'små bilder forstørres ikke');

  // Kvadratisk 4096 × 4096 er akkurat iPhone-grensa: vi skal ligge under.
  const square = fitSize(6000, 6000, VARIANT_SPECS.full.edge);
  assert.ok(square.width * square.height <= 16_000_000 * 1.001, JSON.stringify(square));
  assert.ok(square.width <= 4096 && square.width === square.height);

  // Ekstreme formater blir aldri 0 piksler.
  assert.deepEqual(fitSize(20_000, 10, 480), { width: 480, height: 1 });
  assert.deepEqual(fitSize(1, 1, 480), { width: 1, height: 1 });
});
