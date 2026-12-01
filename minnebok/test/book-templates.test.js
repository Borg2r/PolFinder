// Malkatalogen: reglene malene er tegnet etter (innenfor boksen, ingen overlapp), de
// faste tallene fra spesifikasjonen, og tekststigen.

import test from 'node:test';
import assert from 'node:assert/strict';
import { contentBox, FORMAT_IDS, FORMATS, pageEm } from '../shared/book/formats.js';
import {
  FIXED_TEMPLATE_IDS, geoOf, isFixedTemplate, LADDER_STEP, PICKABLE_TEMPLATES, slotCounts, slotIndexes, slotRect,
  slotRectMm, slotRects, TEMPLATE_BY_ID, TEMPLATE_IDS, templateOf, TEMPLATES, TEXT_SIZES, textLadder, textSizeOf,
} from '../shared/book/templates.js';

const SIDES = ['left', 'right', 'none'];
const CLASSES = ['sq', 'land', 'port'];
const formats = FORMAT_IDS.map((id) => FORMATS[id]);

test('katalogen har 28 maler med unike ID-er og navn', () => {
  assert.equal(TEMPLATES.length, 28);
  assert.equal(new Set(TEMPLATE_IDS).size, 28);
  assert.equal(new Set(TEMPLATES.map((t) => t.name)).size, 28);
  for (const t of TEMPLATES) {
    assert.match(t.id, /^[a-z0-9-]+$/);
    assert.ok(['special', 'photo', 'mixed', 'text'].includes(t.group), t.id);
    assert.equal(TEMPLATE_BY_ID[t.id], t);
    assert.equal(templateOf(t.id), t);
  }
  assert.equal(templateOf('finnes-ikke'), null);
  assert.equal(templateOf('constructor'), null);
  assert.equal(templateOf(undefined), null);
});

test('spesialsidene er de fem fra spesifikasjonen, og bare forside og bakside står fast', () => {
  assert.deepEqual(TEMPLATES.filter((t) => t.group === 'special').map((t) => t.id), ['cover', 'back', 'section', 'child', 'blank']);
  assert.deepEqual(FIXED_TEMPLATE_IDS, ['cover', 'back']);
  assert.ok(isFixedTemplate('cover') && isFixedTemplate('back'));
  assert.ok(!isFixedTemplate('section') && !isFixedTemplate('p1'));
  assert.equal(PICKABLE_TEMPLATES.length, 23);
  assert.ok(PICKABLE_TEMPLATES.every((t) => t.group !== 'special'));
});

test('plassene er de spesifikasjonen lister, i riktig rekkefølge', () => {
  const short = (slot) => {
    if (slot.kind === 'photo') return slot.box === 'page' ? 'P*' : slot.hero ? 'H' : 'P';
    if (slot.kind === 'text') return `${slot.role}/${slot.size}`;
    return slot.role;
  };
  const expected = {
    cover: 'P* title subtitle',
    back: 'P subtitle',
    section: 'title subtitle',
    child: 'P title subtitle',
    blank: '',
    'p1-full': 'P*',
    p1: 'P',
    'p1-l': 'P',
    'p1-p': 'P',
    'p2-pp': 'P P',
    'p2-ll': 'P P',
    'p2-pl': 'P P',
    'p3-hero-p': 'H P P',
    'p3-hero-l': 'H P P',
    'p3-row': 'P P P',
    'p4-grid': 'P P P P',
    'p4-hero': 'H P P P',
    p5: 'P P P P P',
    'p6-grid': 'P P P P P P',
    'pt-l': 'P quote/l',
    'pt-p': 'P quote/l',
    ms: 'P* milestone/xl',
    t1: 'quote/xl',
    t2: 'quote/l quote/l',
    t3: 'quote/m quote/m quote/m',
    t4: 'quote/m quote/m quote/m quote/m',
    'list-5': `title ${Array(5).fill('milestone/row').join(' ')}`,
    'list-8': `title ${Array(8).fill('milestone/row').join(' ')}`,
  };
  assert.deepEqual(Object.keys(expected), TEMPLATE_IDS);
  for (const t of TEMPLATES) assert.equal(t.slots.map(short).join(' '), expected[t.id], t.id);
  assert.equal(TEMPLATE_BY_ID['list-5'].slots[0].default, 'Milepæler');
  assert.equal(TEMPLATE_BY_ID['list-8'].slots[0].default, 'Milepæler');
});

test('hver tekstplass har rolle og størrelse, hver etikett har rolle', () => {
  for (const t of TEMPLATES) {
    for (const slot of t.slots) {
      assert.ok(['photo', 'text', 'label'].includes(slot.kind), t.id);
      if (slot.kind === 'text') {
        assert.ok(['quote', 'milestone'].includes(slot.role), t.id);
        assert.ok(['xl', 'l', 'm', 'row'].includes(slot.size), t.id);
        assert.equal(textSizeOf(slot), slot.size);
      }
      if (slot.kind === 'label') {
        assert.ok(['title', 'subtitle'].includes(slot.role), t.id);
        assert.equal(textSizeOf(slot), slot.role);
      }
      if (slot.kind === 'photo') assert.equal(textSizeOf(slot), null);
    }
    // En mal har høyst én etikett per rolle: setTemplate flytter titler etter rolle.
    const roles = t.slots.filter((s) => s.kind === 'label').map((s) => s.role);
    assert.equal(new Set(roles).size, roles.length, t.id);
  }
});

test('slotIndexes og slotCounts teller plassene per type', () => {
  assert.deepEqual(slotCounts(TEMPLATE_BY_ID.cover), { photo: 1, text: 0, label: 2 });
  assert.deepEqual(slotCounts(TEMPLATE_BY_ID['list-8']), { photo: 0, text: 8, label: 1 });
  assert.deepEqual(slotCounts(TEMPLATE_BY_ID.blank), { photo: 0, text: 0, label: 0 });
  assert.deepEqual(slotIndexes(TEMPLATE_BY_ID['pt-l'], 'photo'), [0]);
  assert.deepEqual(slotIndexes(TEMPLATE_BY_ID['pt-l'], 'text'), [1]);
  assert.deepEqual(slotIndexes(TEMPLATE_BY_ID['list-5'], 'text'), [1, 2, 3, 4, 5]);
  assert.deepEqual(slotIndexes(TEMPLATE_BY_ID.child, 'label'), [1, 2]);
});

test('hver mal har geometri for kvadratisk format og like mange rektangler som plasser i alle klasser', () => {
  for (const t of TEMPLATES) {
    assert.ok(Array.isArray(t.geo.sq), t.id);
    for (const cls of CLASSES) {
      if (t.geo[cls]) assert.equal(t.geo[cls].length, t.slots.length, `${t.id} ${cls}`);
    }
    assert.equal(geoOf(t, FORMATS.sq30), t.geo.sq);
    assert.equal(geoOf(t, FORMATS.a4l), t.geo.land ?? t.geo.sq);
    assert.equal(geoOf(t, FORMATS.a4p), t.geo.port ?? t.geo.sq);
  }
});

test('rektanglene ligger innenfor [0,1]², og plasser i samme boks overlapper ikke', () => {
  const eps = 1e-9;
  for (const t of TEMPLATES) {
    for (const cls of CLASSES) {
      const geo = t.geo[cls];
      if (!geo) continue;
      geo.forEach(([x, y, w, h], i) => {
        const where = `${t.id} ${cls} plass ${i}`;
        assert.ok(w > 0 && h > 0, where);
        assert.ok(x >= -eps && y >= -eps && x + w <= 1 + eps && y + h <= 1 + eps, where);
        geo.forEach(([x2, y2, w2, h2], j) => {
          if (j <= i) return;
          if ((t.slots[i].box === 'page') !== (t.slots[j].box === 'page')) return;
          const ox = Math.min(x + w, x2 + w2) - Math.max(x, x2);
          const oy = Math.min(y + h, y2 + h2) - Math.max(y, y2);
          assert.ok(!(ox > 1e-6 && oy > 1e-6), `${where} overlapper plass ${j}`);
        });
      });
    }
  }
});

test('på siden overlapper ingen plasser, i noe format eller på noen side av oppslaget', () => {
  for (const t of TEMPLATES) {
    for (const format of formats) {
      for (const side of SIDES) {
        const rects = slotRects(t, format, side);
        assert.equal(rects.length, t.slots.length);
        rects.forEach((a, i) => {
          rects.forEach((b, j) => {
            if (j <= i) return;
            const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
            const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
            assert.ok(!(ox > 0.01 && oy > 0.01), `${t.id} ${format.id} ${side}: plass ${i} og ${j} overlapper`);
          });
        });
      }
    }
  }
});

test('vanlige plasser holder seg i innholdsboksen; utfallende plasser går 3 mm forbi kantene de berører', () => {
  for (const t of TEMPLATES) {
    for (const format of formats) {
      const page = pageEm(format);
      const bleed = 3 / (format.w / 100);
      for (const side of SIDES) {
        const box = contentBox(format, side);
        t.slots.forEach((slot, i) => {
          const r = slotRect(t, i, format, side);
          const where = `${t.id} ${format.id} ${side} plass ${i}`;
          assert.ok(r.w > 0 && r.h > 0, where);
          if (slot.box === 'page') {
            assert.ok(r.x >= -bleed - 0.001 && r.y >= -bleed - 0.001, where);
            assert.ok(r.x + r.w <= page.w + bleed + 0.002 && r.y + r.h <= page.h + bleed + 0.002, where);
            const [fx, fy] = geoOf(t, format)[i];
            if (fx === 0) assert.ok(Math.abs(r.x + bleed) < 0.001, where);
            if (fy === 0) assert.ok(Math.abs(r.y + bleed) < 0.001, where);
          } else {
            assert.ok(r.x >= box.x - 0.001 && r.y >= box.y - 0.001, where);
            assert.ok(r.x + r.w <= box.x + box.w + 0.002 && r.y + r.h <= box.y + box.h + 0.002, where);
          }
        });
      }
    }
  }
});

test('en plass er like stor på venstre- og høyresider – bare forskjøvet bort fra ryggen', () => {
  for (const t of TEMPLATES) {
    for (const format of formats) {
      const gutter = format.gutter / (format.w / 100);
      t.slots.forEach((slot, i) => {
        const left = slotRect(t, i, format, 'left');
        const right = slotRect(t, i, format, 'right');
        assert.ok(Math.abs(left.w - right.w) <= 0.001 && Math.abs(left.h - right.h) <= 0.001, `${t.id} ${format.id}`);
        assert.ok(Math.abs(left.y - right.y) <= 0.001);
        const shift = slot.box === 'page' ? 0 : gutter;
        assert.ok(Math.abs(right.x - left.x - shift) <= 0.002, `${t.id} ${format.id} plass ${i}`);
      });
    }
  }
});

test('slotRect gir eksemplene fra spesifikasjonen', () => {
  const sq21 = FORMATS.sq21;
  assert.deepEqual(slotRect(TEMPLATE_BY_ID['p3-hero-p'], 0, sq21, 'left'), { x: 5.714, y: 5.714, w: 54.514, h: 88.571 });
  assert.deepEqual(slotRect(TEMPLATE_BY_ID['p3-hero-p'], 2, sq21, 'right'), { x: 64.038, y: 50.952, w: 30.248, h: 43.333 });
  assert.deepEqual(slotRect(TEMPLATE_BY_ID.cover, 0, sq21, 'none'), { x: -1.429, y: -1.429, w: 102.857, h: 67.429 });
  for (const side of SIDES) {
    assert.deepEqual(slotRect(TEMPLATE_BY_ID['p1-full'], 0, FORMATS.a4l, side), { x: -1.01, y: -1.01, w: 102.02, h: 72.727 });
  }
});

test('slotRect tar også imot ID-er, og slotRectMm regner om til millimeter', () => {
  assert.deepEqual(slotRect('p1', 0, 'sq21', 'left'), slotRect(TEMPLATE_BY_ID.p1, 0, FORMATS.sq21, 'left'));
  assert.deepEqual(slotRect(TEMPLATE_BY_ID.p1, 0, FORMATS.sq21), slotRect(TEMPLATE_BY_ID.p1, 0, FORMATS.sq21, 'none'));
  const mm = slotRectMm('p1', 0, 'sq21', 'left');
  // Innholdsboksen på 21 × 21 cm: 210 − 2·12 − 4 = 182 mm bred, 186 mm høy.
  assert.ok(Math.abs(mm.w - 182) < 0.01 && Math.abs(mm.h - 186) < 0.01, JSON.stringify(mm));
  assert.ok(Math.abs(mm.x - 12) < 0.01 && Math.abs(mm.y - 12) < 0.01);
  const sq30 = slotRectMm('p1', 0, 'sq30', 'right');
  assert.ok(Math.abs(sq30.w - 260) < 0.01 && Math.abs(sq30.x - 23) < 0.01, JSON.stringify(sq30));
});

test('formen på bildeplassene følger tabellen i spesifikasjonen', () => {
  // Bredde/høyde etter slotRect på en venstreside, to desimaler.
  const golden = {
    cover: { sq21: [1.53], a4l: [0.81], a4p: [1.19] },
    back: { sq21: [0.98], a4l: [0.97], a4p: [0.92] },
    child: { sq21: [0.81], a4l: [0.66], a4p: [0.86] },
    'p1-full': { sq21: [1.0], a4l: [1.4], a4p: [0.71] },
    p1: { sq21: [0.98], a4l: [1.46], a4p: [0.66] },
    'p1-l': { sq21: [1.32], a4l: [1.32], a4p: [1.36] },
    'p1-p': { sq21: [0.72], a4l: [0.74], a4p: [0.75] },
    'p2-pp': { sq21: [0.75, 0.75], a4l: [0.72, 0.72], a4p: [0.78, 0.78] },
    'p2-ll': { sq21: [1.56, 1.56], a4l: [1.33, 1.33], a4p: [1.34, 1.34] },
    'p2-pl': { sq21: [0.75, 1.33], a4l: [0.66, 1.34], a4p: [0.72, 1.46] },
    'p3-hero-p': { sq21: [0.62, 0.7, 0.7], a4l: [0.72, 1.47, 1.47], a4p: [1.05, 0.92, 0.92] },
    'p3-hero-l': { sq21: [1.56, 1.37, 1.37], a4l: [0.89, 1.11, 1.11], a4p: [1.34, 0.66, 0.66] },
    'p3-row': { sq21: [0.66, 0.64, 0.66], a4l: [0.68, 0.66, 0.68], a4p: [1.5, 1.53, 1.5] },
    'p4-grid': { sq21: [0.98, 0.98, 0.98, 0.98], a4l: [1.47, 1.47, 1.47, 1.47], a4p: [0.66, 0.66, 0.66, 0.66] },
    'p4-hero': { sq21: [1.56, 0.9, 0.87, 0.9], a4l: [0.89, 1.68, 1.74, 1.68], a4p: [1.05, 0.6, 0.58, 0.6] },
    p5: { sq21: [0.87, 0.87, 0.73, 0.71, 0.73], a4l: [1.31, 1.31, 1.11, 1.08, 1.11], a4p: [0.74, 0.74, 0.87, 0.89, 0.87] },
    'p6-grid': {
      sq21: [0.64, 0.62, 0.64, 0.64, 0.62, 0.64],
      a4l: [0.97, 0.95, 0.97, 0.97, 0.95, 0.97],
      a4p: [0.99, 0.99, 1.02, 1.02, 0.99, 0.99],
    },
    'pt-l': { sq21: [1.56], a4l: [0.92], a4p: [1.34] },
    'pt-p': { sq21: [0.6], a4l: [0.72], a4p: [0.93] },
    ms: { sq21: [1.62], a4l: [0.7], a4p: [1.3] },
  };
  const withPhotos = TEMPLATES.filter((t) => slotCounts(t).photo > 0).map((t) => t.id);
  assert.deepEqual(Object.keys(golden).sort(), [...withPhotos].sort());
  for (const [id, byFormat] of Object.entries(golden)) {
    const t = TEMPLATE_BY_ID[id];
    for (const [formatId, aspects] of Object.entries(byFormat)) {
      const actual = slotIndexes(t, 'photo').map((i) => {
        const r = slotRect(t, i, FORMATS[formatId], 'left');
        return r.w / r.h;
      });
      assert.equal(actual.length, aspects.length, `${id} ${formatId}`);
      actual.forEach((aspect, k) => {
        assert.ok(Math.abs(aspect - aspects[k]) < 0.0051, `${id} ${formatId} bilde ${k}: ${aspect.toFixed(3)} skulle vært ${aspects[k]}`);
      });
    }
  }
});

test('de to kvadratiske formatene gir bildeplasser med samme form (innenfor to prosent)', () => {
  for (const t of TEMPLATES) {
    for (const i of slotIndexes(t, 'photo')) {
      const a = slotRect(t, i, FORMATS.sq21, 'left');
      const b = slotRect(t, i, FORMATS.sq30, 'left');
      assert.ok(Math.abs((a.w / a.h) / (b.w / b.h) - 1) < 0.02, `${t.id} plass ${i}`);
    }
  }
});

test('tekststørrelsene følger tabellen', () => {
  const table = {
    xl: [6.4, 2.6, 1.18],
    l: [4.4, 2.0, 1.22],
    m: [3.2, 1.8, 1.25],
    row: [2.0, 1.6, 1.25],
    title: [9.0, 3.6, 1.05],
    subtitle: [2.8, 1.8, 1.2],
    caption: [1.5, 1.5, 1.3],
    meta: [1.25, 1.25, 1.3],
  };
  assert.deepEqual(Object.keys(TEXT_SIZES), Object.keys(table));
  for (const [size, [max, min, lineHeight]] of Object.entries(table)) {
    assert.equal(TEXT_SIZES[size].max, max);
    assert.equal(TEXT_SIZES[size].min, min);
    assert.equal(TEXT_SIZES[size].lineHeight, lineHeight);
  }
  assert.equal(TEXT_SIZES.caption.maxLines, 3);
  assert.equal(TEXT_SIZES.meta.maxLines, 1);
  assert.equal(TEXT_SIZES.row.maxLines, 2);
});

test('tekststigen går fra største til minste størrelse i trinn på 8 %, og ender på minste', () => {
  assert.equal(LADDER_STEP, 0.92);
  for (const size of Object.keys(TEXT_SIZES)) {
    const ladder = textLadder(size);
    const { max, min } = TEXT_SIZES[size];
    assert.equal(ladder[0], max, size);
    assert.equal(ladder[ladder.length - 1], min, size);
    for (let k = 1; k < ladder.length; k++) {
      assert.ok(ladder[k] < ladder[k - 1], `${size}: synkende`);
      // Hvert trinn er 8 % ned, unntatt det siste som lander på minstestørrelsen.
      if (k < ladder.length - 1) assert.ok(Math.abs(ladder[k] - max * 0.92 ** k) < 0.0006, `${size} trinn ${k}`);
      else assert.ok(ladder[k] >= ladder[k - 1] * 0.92 - 0.0006, `${size}: siste trinn er ikke større enn de andre`);
    }
    assert.equal(textLadder(size), ladder, 'samme liste hver gang');
    assert.ok(Object.isFrozen(ladder));
  }
  assert.deepEqual(textLadder('caption'), [1.5]);
  assert.deepEqual(textLadder('meta'), [1.25]);
  assert.deepEqual(textLadder('row'), [2, 1.84, 1.693, 1.6]);
  assert.equal(textLadder('xl').length, 12);
  assert.deepEqual(textLadder('finnes-ikke'), []);
});

test('katalogen kan ikke endres ved et uhell', () => {
  assert.ok(Object.isFrozen(TEMPLATES));
  assert.ok(Object.isFrozen(TEMPLATE_BY_ID.cover.slots[0]));
  assert.ok(Object.isFrozen(TEMPLATE_BY_ID.cover.geo.sq[0]));
  assert.ok(Object.isFrozen(TEXT_SIZES.xl));
});
