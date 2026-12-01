// Kontrollen av opplastede bilder. Innholdet kommer utenfra, så testene her handler
// mest om alt som IKKE er et vanlig JPEG-bilde: avkortede filer, løgnaktige lengder og
// andre filtyper som bare har fått nytt navn.

import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectJpeg, MAX_SIDE } from '../server/jpeg.js';
import { ValidationError } from '../shared/validate.js';
import { fakeJpeg } from './helpers.js';

// Ekte, bittesmå JPEG-bilder (laget med libjpeg, som nettleserne også bruker).
const BASELINE_3X2 = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6' +
    '/+b9//j/2wBDASstLTw1PHZBQXb4pYyl+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj/wAARCAAC' +
    'AAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAH/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABP/EABQR' +
    'AQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKAKS//Z',
  'base64',
);
const PROGRESSIVE_5X4 = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6' +
    '/+b9//j/2wBDASstLTw1PHZBQXb4pYyl+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj/wgARCAAE' +
    'AAUDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQBAQAAAAAAAAAAAAAAAAAAAAP/2gAMAwEAAhADEAAAAQJP/8QAFBABAAAAAAAA' +
    'AAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEB' +
    'PwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABD3' +
    '/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPxB//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPxB//8QAFBABAAAAAAAAAAAAAAAA' +
    'AAAAAP/aAAgBAQABPxB//9k=',
  'base64',
);
const GRAY_2X3 = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6' +
    '/+b9//j/wAALCAADAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z',
  'base64',
);
const REAL = [BASELINE_3X2, PROGRESSIVE_5X4, GRAY_2X3];
// Der rammehodet (FF C0) står i BASELINE_3X2: markøren, og de to bytene med lengden etter den.
const SOF_AT = 158;

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/** Et segment: FF, markør, lengde (som teller med seg selv) og innhold. */
function segment(marker, payload = Buffer.alloc(0), declaredLength = payload.length + 2) {
  const head = Buffer.from([0xff, marker, (declaredLength >> 8) & 0xff, declaredLength & 0xff]);
  return Buffer.concat([head, Buffer.from(payload)]);
}

/** Et rammehode (SOF) med gitte mål. */
function frame(marker, width, height, { components = 3, precision = 8 } = {}) {
  const payload = Buffer.alloc(6 + 3 * components, 0x11);
  payload[0] = precision;
  payload.writeUInt16BE(height, 1);
  payload.writeUInt16BE(width, 3);
  payload[5] = components;
  return segment(marker, payload);
}

const APP0 = segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'));
const SCAN = Buffer.concat([segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x12, 0x34, 0x56])]);
const jpeg = (...parts) => Buffer.concat([SOI, ...parts, EOI]);

/** Kaster kallet en ValidationError (felt «image») med en melding som passer? */
function rejects(bytes, pattern, label = '') {
  assert.throws(
    () => inspectJpeg(bytes),
    (error) => {
      assert.ok(error instanceof ValidationError, `${label} ga ${error?.name}: ${error?.message}`);
      assert.equal(error.field, 'image');
      assert.match(error.message, pattern, label);
      return true;
    },
    label,
  );
}
const NOT_JPEG = /ikke et JPEG-bilde/;
const DAMAGED = /skadet eller ufullstendig/;
const UNSUPPORTED = /støttes ikke/;
const TOO_BIG = /for stort/;

/** Skal aldri gi annet enn mål eller ValidationError – uansett hva som kommer inn. */
function survives(bytes, label) {
  try {
    const { width, height } = inspectJpeg(bytes);
    assert.ok(Number.isInteger(width) && width >= 1 && width <= MAX_SIDE, `${label}: bredde ${width}`);
    assert.ok(Number.isInteger(height) && height >= 1 && height <= MAX_SIDE, `${label}: høyde ${height}`);
  } catch (error) {
    assert.ok(error instanceof ValidationError, `${label} ga ${error?.name}: ${error?.message}`);
  }
}

test('ekte JPEG-bilder godtas, og målene leses fra rammehodet', () => {
  assert.deepEqual(inspectJpeg(BASELINE_3X2), { width: 3, height: 2 });
  assert.deepEqual(inspectJpeg(PROGRESSIVE_5X4), { width: 5, height: 4 });
  assert.deepEqual(inspectJpeg(GRAY_2X3), { width: 2, height: 3 });
  // Det samme innholdet som en vanlig Uint8Array (ikke Buffer).
  assert.deepEqual(inspectJpeg(new Uint8Array(BASELINE_3X2)), { width: 3, height: 2 });
});

test('testbildene fra fakeJpeg godtas, opp til største tillatte side', () => {
  assert.deepEqual(inspectJpeg(fakeJpeg(1600, 1200, 2048)), { width: 1600, height: 1200 });
  assert.deepEqual(inspectJpeg(fakeJpeg(1, 1, 0)), { width: 1, height: 1 });
  assert.deepEqual(inspectJpeg(fakeJpeg(MAX_SIDE, MAX_SIDE, 300_000)), { width: MAX_SIDE, height: MAX_SIDE });
});

test('andre filtyper med nytt navn avvises', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  const html = Buffer.from('<!doctype html><html><body><script>alert(document.cookie)</script></body></html>');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="1" height="1"/></svg>');
  const webp = Buffer.from('RIFF\x1a\0\0\0WEBPVP8L\x0d\0\0\0\x2f\0\0\0\x10\x07\x10\x11\x11\x88\x88\xfe\x07\0', 'latin1');
  for (const [label, bytes] of Object.entries({ png, gif, html, svg, webp })) {
    rejects(bytes, NOT_JPEG, label);
    // Heller ikke når noen har limt på en JPEG-slutt.
    rejects(Buffer.concat([bytes, EOI]), NOT_JPEG, `${label} med JPEG-slutt`);
  }
});

test('tomt, for kort og feil type inn avvises uten andre feil', () => {
  rejects(Buffer.alloc(0), NOT_JPEG);
  rejects(Buffer.from([0xff]), NOT_JPEG);
  rejects(Buffer.from([0xff, 0xd8]), NOT_JPEG);
  rejects(Buffer.from([0xff, 0xd8, 0xff]), NOT_JPEG);
  rejects(Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9]), NOT_JPEG);
  rejects(Buffer.from([0xd8, 0xff, 0xff, 0xd9]), NOT_JPEG);
  for (const value of [undefined, null, '', 'ÿØÿ', 42, {}, [0xff, 0xd8, 0xff, 0xd9]]) rejects(value, NOT_JPEG, String(value));
  // Bare start og slutt: ingenting imellom.
  rejects(jpeg(), DAMAGED);
});

test('avkortede filer avvises, uansett hvor de er kuttet', () => {
  for (const [index, image] of REAL.entries()) {
    for (let length = 0; length < image.length; length += 1) {
      const cut = image.subarray(0, length);
      assert.throws(() => inspectJpeg(cut), ValidationError, `bilde ${index} kuttet ved ${length}`);
      // Med en påklistret slutt slipper ikke fila gjennom sluttkontrollen alene: da må
      // gjennomgangen av segmentene tåle at de er kuttet midt i.
      survives(Buffer.concat([cut, EOI]), `bilde ${index} kuttet ved ${length} + slutt`);
    }
  }
  // Kuttet midt i rammehodet, med «riktig» slutt: målene mangler.
  rejects(Buffer.concat([BASELINE_3X2.subarray(0, SOF_AT + 7), EOI]), DAMAGED);
  rejects(Buffer.concat([BASELINE_3X2.subarray(0, SOF_AT + 2), EOI]), DAMAGED);
});

test('manglende eller feilplassert slutt avvises', () => {
  rejects(BASELINE_3X2.subarray(0, BASELINE_3X2.length - 2), DAMAGED);
  rejects(BASELINE_3X2.subarray(0, BASELINE_3X2.length - 1), DAMAGED);
  rejects(Buffer.concat([BASELINE_3X2, Buffer.from('<script>')]), DAMAGED);
  // Uten bildedata: slutten må være det aller siste.
  rejects(jpeg(APP0, frame(0xc0, 10, 10), EOI, Buffer.from('ekstra')), DAMAGED);
  // Bildedata uten plass til en slutt etterpå: de to siste bytene hører til segmentet.
  rejects(Buffer.concat([SOI, frame(0xc0, 10, 10), segment(0xda, Buffer.from([1, 1, 0, 0, 0xff, 0xd9]))]), DAMAGED);
});

test('segmentlengder som er null, for korte eller peker utenfor fila avvises', () => {
  for (const declared of [0, 1]) {
    rejects(jpeg(segment(0xe0, Buffer.alloc(0), declared), frame(0xc0, 10, 10)), DAMAGED, `lengde ${declared}`);
  }
  // Lengden sier 65 535, men fila er nesten tom.
  rejects(jpeg(segment(0xe0, Buffer.from('JFIF'), 0xffff), frame(0xc0, 10, 10)), DAMAGED);
  // Én byte for langt: segmentet ville slukt siste byte i fila.
  const tail = frame(0xc0, 10, 10);
  rejects(jpeg(segment(0xfe, tail, tail.length + 2 + 2 + 1)), DAMAGED);
  // Lengden mangler helt: markøren står sist før slutten.
  rejects(Buffer.concat([SOI, frame(0xc0, 10, 10), Buffer.from([0xff, 0xe1]), Buffer.from([0xff, 0xd9])]), DAMAGED);
  rejects(Buffer.concat([SOI, Buffer.from([0xff, 0xe1, 0xff, 0xd9])]), DAMAGED);
  // Rammehode med lengde som ikke stemmer med antall komponenter, eller for kort til å ha mål.
  const sof = frame(0xc0, 10, 10);
  rejects(jpeg(segment(0xc0, sof.subarray(4), sof.length - 2 - 3), Buffer.alloc(0)), DAMAGED);
  rejects(jpeg(segment(0xc0, Buffer.from([8, 0, 10, 0])), APP0), DAMAGED);
  rejects(jpeg(Buffer.concat([sof, Buffer.alloc(0)]), segment(0xc0, Buffer.concat([sof.subarray(4), Buffer.from([1, 2, 3])]))), UNSUPPORTED);
});

test('fil uten rammehode avvises', () => {
  rejects(jpeg(APP0), DAMAGED);
  rejects(jpeg(APP0, segment(0xdb, Buffer.alloc(65)), segment(0xc4, Buffer.alloc(20))), DAMAGED);
  // Bildedata før målene er kjent.
  rejects(jpeg(APP0, SCAN), DAMAGED);
  rejects(jpeg(APP0, SCAN, frame(0xc0, 10, 10)), DAMAGED);
});

test('et rammehode gjemt inne i et annet segment blir ikke lest som bildets mål', () => {
  const hidden = frame(0xc0, 4000, 3000);
  assert.deepEqual(inspectJpeg(jpeg(APP0, segment(0xe1, hidden), segment(0xfe, hidden), frame(0xc0, 30, 20), SCAN)), {
    width: 30,
    height: 20,
  });
  rejects(jpeg(APP0, segment(0xe1, hidden), SCAN), DAMAGED);
  // Etter bildedataene leser vi ikke: et rammehode der teller ikke.
  rejects(jpeg(APP0, SCAN, hidden), DAMAGED);
});

test('tapsfri, hierarkisk og aritmetisk kodet JPEG avvises', () => {
  for (const marker of [0xc3, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]) {
    const label = `SOF-markør ${marker.toString(16)}`;
    rejects(jpeg(APP0, frame(marker, 10, 10), SCAN), UNSUPPORTED, label);
    // Samme i et ellers ekte bilde.
    const patched = Buffer.from(BASELINE_3X2);
    assert.equal(patched[SOF_AT + 1], 0xc0);
    patched[SOF_AT + 1] = marker;
    rejects(patched, UNSUPPORTED, `${label} i ekte bilde`);
  }
  // De tre vanlige typene godtas.
  for (const marker of [0xc0, 0xc1, 0xc2]) {
    assert.deepEqual(inspectJpeg(jpeg(APP0, frame(marker, 640, 480), SCAN)), { width: 640, height: 480 });
  }
  // Huffman- og aritmetikktabeller ligger i samme nummerområde, men er ikke rammehoder.
  assert.deepEqual(inspectJpeg(jpeg(segment(0xc4, Buffer.alloc(20)), segment(0xcc, Buffer.alloc(2)), frame(0xc0, 8, 8), SCAN)), {
    width: 8,
    height: 8,
  });
  // To rammer i én fil er hierarkisk JPEG.
  rejects(jpeg(frame(0xc0, 10, 10), frame(0xc0, 20, 20), SCAN), UNSUPPORTED);
  rejects(jpeg(frame(0xc2, 10, 10), frame(0xc2, 10, 10)), UNSUPPORTED);
});

test('uvanlig fargedybde og antall fargekanaler avvises', () => {
  rejects(jpeg(frame(0xc1, 10, 10, { precision: 12 }), SCAN), UNSUPPORTED);
  rejects(jpeg(frame(0xc0, 10, 10, { precision: 0 }), SCAN), UNSUPPORTED);
  rejects(jpeg(frame(0xc0, 10, 10, { precision: 16 }), SCAN), UNSUPPORTED);
  for (const components of [0, 2, 4, 5, 255]) {
    rejects(jpeg(frame(0xc0, 10, 10, { components }), SCAN), UNSUPPORTED, `${components} kanaler`);
  }
  assert.deepEqual(inspectJpeg(jpeg(frame(0xc0, 10, 12, { components: 1 }), SCAN)), { width: 10, height: 12 });
});

test('målene må være mellom 1 og 8192 piksler per side', () => {
  assert.equal(MAX_SIDE, 8192);
  assert.deepEqual(inspectJpeg(jpeg(frame(0xc0, 8192, 1), SCAN)), { width: 8192, height: 1 });
  assert.deepEqual(inspectJpeg(jpeg(frame(0xc2, 1, 8192), SCAN)), { width: 1, height: 8192 });
  rejects(jpeg(frame(0xc0, 8193, 100), SCAN), TOO_BIG);
  rejects(jpeg(frame(0xc0, 100, 8193), SCAN), TOO_BIG);
  rejects(jpeg(frame(0xc0, 65535, 65535), SCAN), TOO_BIG);
  rejects(fakeJpeg(8193, 8193), TOO_BIG);
  rejects(jpeg(frame(0xc0, 0, 100), SCAN), DAMAGED);
  rejects(jpeg(frame(0xc0, 100, 0), SCAN), DAMAGED);
  rejects(jpeg(frame(0xc0, 0, 0), SCAN), DAMAGED);
});

test('fyllbyter foran en markør og markører uten innhold håndteres riktig', () => {
  const fill = Buffer.alloc(7, 0xff);
  // FF-fyll foran rammehodet i et ekte bilde.
  const padded = Buffer.concat([BASELINE_3X2.subarray(0, SOF_AT), fill, BASELINE_3X2.subarray(SOF_AT)]);
  assert.deepEqual(inspectJpeg(padded), { width: 3, height: 2 });
  assert.deepEqual(inspectJpeg(jpeg(fill, APP0, fill, frame(0xc0, 11, 12), fill, SCAN)), { width: 11, height: 12 });
  assert.deepEqual(inspectJpeg(jpeg(APP0, frame(0xc0, 11, 12), fill)), { width: 11, height: 12 });

  // TEM og RST0–RST7 har verken lengde eller innhold: de neste to bytene er ikke en lengde.
  const standalone = Buffer.from([0xff, 0x01, 0xff, 0xd0, 0xff, 0xd3, 0xff, 0xd7]);
  assert.deepEqual(inspectJpeg(jpeg(standalone, APP0, standalone, frame(0xc0, 21, 22), SCAN)), { width: 21, height: 22 });

  // En ny bildestart, FF 00 eller en byte som ikke er FF der en markør skal stå, er ikke JPEG-struktur.
  rejects(jpeg(APP0, SOI, frame(0xc0, 10, 10), SCAN), DAMAGED);
  rejects(jpeg(APP0, Buffer.from([0xff, 0x00]), frame(0xc0, 10, 10), SCAN), DAMAGED);
  rejects(jpeg(APP0, Buffer.from([0x00]), frame(0xc0, 10, 10), SCAN), DAMAGED);
  rejects(jpeg(APP0, Buffer.from('<svg>'), frame(0xc0, 10, 10), SCAN), DAMAGED);
});

test('fiendtlig innhold verken henger eller leser utenfor fila', () => {
  const started = performance.now();
  const size = 15 * 1024 * 1024;
  // Bare fyll, fra start til slutt.
  rejects(Buffer.concat([SOI, Buffer.alloc(size, 0xff), EOI]), DAMAGED);
  rejects(Buffer.alloc(size, 0xff), NOT_JPEG);
  // Millioner av markører uten innhold: gjennomgangen gir seg lenge før slutten.
  const markers = Buffer.alloc(size);
  for (let i = 0; i < size; i += 2) {
    markers[i] = 0xff;
    markers[i + 1] = 0xd0;
  }
  rejects(jpeg(markers, frame(0xc0, 10, 10)), DAMAGED);
  // Millioner av bittesmå segmenter.
  const tiny = Buffer.alloc(size);
  for (let i = 0; i < size; i += 4) tiny.set([0xff, 0xfe, 0x00, 0x02], i);
  rejects(jpeg(tiny, frame(0xc0, 10, 10)), DAMAGED);
  // Bare nuller etter starten, og bare starten gjentatt.
  rejects(Buffer.concat([SOI, Buffer.from([0xff]), Buffer.alloc(size), EOI]), DAMAGED);
  rejects(Buffer.concat([Buffer.alloc(size, Buffer.from([0xff, 0xd8])), EOI]), DAMAGED);
  assert.ok(performance.now() - started < 5000, 'kontrollen skal være rask også på det verste innholdet');
});

test('tilfeldig ødelagte bilder gir aldri annet enn mål eller en vanlig avvisning', () => {
  // Fast frø: testen skal feile likt hver gang hvis den feiler.
  let seed = 20260615;
  const random = (max) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  for (let round = 0; round < 20_000; round += 1) {
    const mutated = Buffer.from(REAL[round % REAL.length]);
    const changes = 1 + random(4);
    for (let i = 0; i < changes; i += 1) {
      // De fleste endringene legges i hodet, der gjennomgangen faktisk leser.
      const position = random(4) === 0 ? random(mutated.length) : random(Math.min(mutated.length, 300));
      mutated[position] = random(3) === 0 ? 0xff : random(256);
    }
    survives(mutated, `runde ${round}`);
  }
  // Helt tilfeldig innhold mellom riktig start og slutt.
  for (let round = 0; round < 5000; round += 1) {
    const noise = Buffer.alloc(random(200));
    for (let i = 0; i < noise.length; i += 1) noise[i] = random(5) === 0 ? 0xff : random(256);
    survives(Buffer.concat([SOI, Buffer.from([0xff]), noise, EOI]), `støy ${round}`);
  }
});
