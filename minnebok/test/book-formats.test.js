// Bokformatene: at tallene i tabellen stemmer, at innholdsboksen er like stor på begge
// sider av oppslaget, og at utskriftsarket får riktig fysisk størrelse.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLEED_MM, contentBox, DEFAULT_FORMAT, emMm, FORMAT_IDS, formatOf, FORMATS, PAGE_PX, pageEm, pagePx, pageSide,
  printScale, sheetMm,
} from '../shared/book/formats.js';
import { DEFAULT_THEME, THEME_IDS, themeOf, THEMES } from '../shared/book/themes.js';

const near = (actual, expected, tolerance = 0.0006) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} skulle vært ${expected}`);

test('de fire formatene finnes, og standardformatet er ett av dem', () => {
  assert.deepEqual(FORMAT_IDS, ['sq21', 'sq30', 'a4l', 'a4p']);
  assert.ok(FORMAT_IDS.includes(DEFAULT_FORMAT));
  for (const id of FORMAT_IDS) {
    assert.equal(FORMATS[id].id, id);
    assert.equal(formatOf(id), FORMATS[id]);
    assert.ok(FORMATS[id].name.length > 0);
  }
  assert.equal(formatOf('a5'), null);
  assert.equal(formatOf('toString'), null);
  assert.deepEqual(FORMAT_IDS.map((id) => FORMATS[id].cls), ['sq', 'sq', 'land', 'port']);
});

test('en em er en hundredel av sidebredden, og siden er alltid 100 em bred', () => {
  const expected = {
    sq21: { em: 2.1, h: 100 },
    sq30: { em: 3.0, h: 100 },
    a4l: { em: 2.97, h: 70.707 },
    a4p: { em: 2.1, h: 141.429 },
  };
  for (const id of FORMAT_IDS) {
    near(emMm(FORMATS[id]), expected[id].em, 1e-9);
    assert.deepEqual(pageEm(FORMATS[id]), { w: 100, h: expected[id].h });
    assert.equal(pagePx(FORMATS[id]).w, PAGE_PX);
    near(pagePx(FORMATS[id]).h, expected[id].h * 16, 0.01);
  }
});

test('marg, fals og luft i em følger tabellen', () => {
  const table = {
    sq21: [5.714, 1.905, 1.905, 1.0],
    sq30: [5.667, 2.0, 1.833, 0.8],
    a4l: [4.714, 1.347, 1.347, 0.75],
    a4p: [6.667, 1.905, 1.905, 1.0],
  };
  for (const id of FORMAT_IDS) {
    const f = FORMATS[id];
    const [margin, gutter, gap, ts] = table[id];
    near(f.margin / emMm(f), margin);
    near(f.gutter / emMm(f), gutter);
    near(f.gap / emMm(f), gap);
    assert.equal(f.ts, ts);
  }
});

test('innholdsboksen har tabellens mål og samme størrelse på venstre- og høyresider', () => {
  const table = {
    sq21: [86.667, 88.571, 0.978],
    sq30: [86.667, 88.667, 0.977],
    a4l: [89.226, 61.279, 1.456],
    a4p: [84.762, 128.096, 0.662],
  };
  for (const id of FORMAT_IDS) {
    const f = FORMATS[id];
    const left = contentBox(f, 'left');
    const right = contentBox(f, 'right');
    const none = contentBox(f, 'none');
    const [w, h, aspect] = table[id];
    near(left.w, w, 0.001);
    near(left.h, h, 0.001);
    near(left.w / left.h, aspect, 0.001);
    for (const box of [right, none]) {
      near(box.w, left.w, 1e-9);
      near(box.h, left.h, 1e-9);
      near(box.y, left.y, 1e-9);
    }
    // Falsen ligger mot ryggen: til høyre på en venstreside, til venstre på en høyreside.
    const margin = f.margin / emMm(f);
    const gutter = f.gutter / emMm(f);
    near(left.x, margin, 1e-9);
    near(right.x, margin + gutter, 1e-9);
    near(none.x, margin + gutter / 2, 1e-9);
    near(100 - (left.x + left.w), margin + gutter, 1e-9);
    near(100 - (right.x + right.w), margin, 1e-9);
    assert.deepEqual(contentBox(f), none);
  }
});

test('forsiden og baksiden står alene, ellers er oddetall venstresider og partall høyresider', () => {
  assert.deepEqual([0, 1].map((i) => pageSide(i, 2)), ['none', 'none']);
  assert.deepEqual([0, 1, 2, 3].map((i) => pageSide(i, 4)), ['none', 'left', 'right', 'none']);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => pageSide(i, 5)), ['none', 'left', 'right', 'left', 'none']);
  assert.equal(pageSide(7, 120), 'left');
  assert.equal(pageSide(118, 120), 'right');
  assert.equal(pageSide(119, 120), 'none');
});

test('utskriftsarket er siden selv, eller 3 mm større på hver kant med utfall', () => {
  assert.equal(BLEED_MM, 3);
  assert.deepEqual(sheetMm(FORMATS.sq21), { w: 210, h: 210, inset: 0 });
  assert.deepEqual(sheetMm(FORMATS.sq21, true), { w: 216, h: 216, inset: 3 });
  assert.deepEqual(sheetMm(FORMATS.a4l, true), { w: 303, h: 216, inset: 3 });
  assert.deepEqual(sheetMm(FORMATS.a4p, false), { w: 210, h: 297, inset: 0 });
});

test('utskriftsskalaen gir siden fysisk bredde ved 96 punkter per tomme', () => {
  for (const id of FORMAT_IDS) {
    const f = FORMATS[id];
    const widthMm = (PAGE_PX * printScale(f) * 25.4) / 96;
    near(widthMm, f.w, 1e-9);
  }
});

test('formatene kan ikke endres ved et uhell', () => {
  assert.ok(Object.isFrozen(FORMATS));
  assert.ok(Object.isFrozen(FORMATS.sq21));
  assert.throws(() => {
    'use strict';
    FORMATS.sq21.w = 1;
  }, TypeError);
});

test('temaene har ID, navn og beskrivelse, og mørkt tema advarer om blekk', () => {
  assert.deepEqual(THEME_IDS, ['lys', 'varm', 'natt']);
  assert.ok(THEME_IDS.includes(DEFAULT_THEME));
  assert.deepEqual(THEMES.map((t) => t.name), ['Lys og luftig', 'Varm og håndskrevet', 'Mørk galleri']);
  for (const theme of THEMES) {
    assert.equal(themeOf(theme.id), theme);
    assert.ok(theme.description.length > 0);
  }
  assert.equal(themeOf('natt').note, 'Bruker mye blekk på hjemmeskriver');
  assert.equal(themeOf('lys').note, '');
  assert.equal(themeOf('rosa'), null);
});
