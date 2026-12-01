// Layoutforslaget: egenskaper som må holde for ethvert år, uansett hvor mange minner
// det har og hvilket frø som brukes. Testene lager tilfeldige år fra et frø, så en feil
// alltid lar seg gjenskape.

import test from 'node:test';
import assert from 'node:assert/strict';
import { FORMAT_IDS } from '../shared/book/formats.js';
import { lint, makeCtx, newDoc, resolveSlot, trayUnits, usedRefs, validateDoc } from '../shared/book/model.js';
import { apply, applyAll } from '../shared/book/ops.js';
import { addUnitOps, LENGTHS, nextTemplate, suggest, templateChoices } from '../shared/book/suggest.js';
import { templateOf } from '../shared/book/templates.js';
import { makeBook, makeYear, refsOf } from './book-fixtures.js';

const SIZES = [0, 1, 2, 3, 7, 15, 40, 150, 400, 1500];
const interior = (doc) => doc.pages.slice(1, -1);
// Forside, bakside, skillesider og barnesider. De får låne bilder som også står inni boka.
const isSpecial = (page) => templateOf(page.template).group === 'special';
const contentPages = (doc) => doc.pages.filter((page) => !isSpecial(page));

/** Sjekker alt som alltid skal være sant om en foreslått bok. */
function assertSound({ doc, ctx, empty }, label) {
  // Gyldig dokument, med forside først og bakside sist – og bare der.
  assert.deepEqual(validateDoc(doc), doc, `${label}: forslaget er et gyldig, ferdig normalisert dokument`);
  assert.equal(doc.pages[0].template, 'cover', label);
  assert.equal(doc.pages.at(-1).template, 'back', label);
  assert.ok(interior(doc).every((page) => !['cover', 'back'].includes(page.template)), label);
  assert.equal(new Set(doc.pages.map((page) => page.id)).size, doc.pages.length, `${label}: unike side-ID-er`);
  assert.equal(doc.pages.length % 2, 0, `${label}: partall sider (${doc.pages.length})`);

  // Hver ting passer plassen sin, og peker på noe som finnes.
  for (const page of doc.pages) {
    const template = templateOf(page.template);
    assert.equal(page.items.length, template.slots.length, `${label}: ${page.template}`);
    page.items.forEach((item, slot) => {
      const state = resolveSlot(doc, page, slot, ctx).state;
      assert.notEqual(state, 'stale', `${label}: ${page.template}[${slot}] peker på noe som ikke finnes`);
      if (!item) return;
      const { kind } = template.slots[slot];
      if (kind === 'photo') assert.ok(item.entryId && item.mediaId, `${label}: bildeplass uten bilde`);
      if (kind === 'text') assert.ok(item.entryId && !item.mediaId, `${label}: tekstplass med feil innhold`);
      if (kind === 'label') assert.ok(!item.entryId && typeof item.text === 'string', `${label}: etikett med minne`);
    });
  }

  // Ingenting står to ganger på innholdssidene. (Forsiden, baksiden, skillesider og
  // barnesider låner bilder som også står inni boka.)
  const refs = refsOf({ pages: contentPages(doc) });
  assert.equal(new Set(refs).size, refs.length, `${label}: et minne eller bilde er brukt flere ganger`);

  // Alt som finnes er enten i boka eller blant de ubrukte – ingenting forsvinner.
  const used = usedRefs(doc);
  const tray = trayUnits(doc, ctx);
  for (const entry of ctx.entries.values()) {
    if (Number(entry.date.slice(0, 4)) !== doc.year) continue;
    for (const media of entry.media ?? []) {
      const inBook = used.media.has(media.id);
      const inTray = tray.photos.some((unit) => unit.mediaId === media.id);
      assert.ok(inBook !== inTray, `${label}: bilde ${media.id} er ${inBook ? 'både i boka og ubrukt' : 'borte'}`);
    }
  }
  assert.ok(empty.pages.length === 2, 'utgangspunktet er uendret');
}

test('forslaget holder alle regler for år med 0 til 1500 minner, i alle lengder', () => {
  for (const n of SIZES) {
    for (const length of Object.keys(LENGTHS)) {
      const book = makeBook(n, 7 + n, { doc: { options: { length } } });
      assertSound(book, `${n} minner, ${length}`);
      const [, max] = LENGTHS[length];
      assert.ok(book.doc.pages.length <= max, `${n} minner, ${length}: ${book.doc.pages.length} sider er over ${max}`);
    }
  }
});

test('et år med nok minner fyller minst det korteste sidetallet for lengden', () => {
  for (const [length, [min, max]] of Object.entries(LENGTHS)) {
    const { doc } = makeBook(1500, 3, { doc: { options: { length } } });
    assert.ok(doc.pages.length >= min && doc.pages.length <= max, `${length}: ${doc.pages.length} sider`);
  }
});

test('et tomt år gir en bok med bare forside og bakside, ikke en feil', () => {
  const { doc, stats } = makeBook(0, 1);
  assert.equal(doc.pages.length, 2);
  assert.equal(stats.units, 0);
  assert.equal(stats.used, 0);
});

test('samme minner og samme frø gir nøyaktig samme bok – uansett rekkefølgen minnene kom i', () => {
  for (const n of [15, 150, 600]) {
    const { entries, children } = makeYear(n, 11);
    const doc = newDoc({ year: 2026, options: { seed: 5 } });
    const a = suggest(doc, makeCtx(entries, children));
    const b = suggest(doc, makeCtx([...entries].reverse(), [...children].reverse()));
    assert.deepEqual(a.pages, b.pages, `${n} minner`);
    assert.deepEqual(a.stats, b.stats);
  }
});

test('et nytt frø gir et annet forslag med de samme reglene', () => {
  const { entries, children } = makeYear(150, 21);
  const ctx = makeCtx(entries, children);
  const layouts = new Set();
  for (const seed of [1, 2, 3, 4, 5]) {
    const empty = newDoc({ year: 2026, options: { seed } });
    const { pages } = suggest(empty, ctx);
    const doc = apply(empty, { type: 'setPages', pages, seed });
    assertSound({ doc, ctx, empty }, `frø ${seed}`);
    assert.equal(doc.options.seed, seed);
    layouts.add(JSON.stringify(doc.pages.map((page) => page.template)));
  }
  assert.ok(layouts.size > 1, 'fem frø ga fem like bøker');
});

test('forslaget virker i alle formater', () => {
  for (const format of FORMAT_IDS) {
    assertSound(makeBook(150, 4, { doc: { format } }), format);
  }
});

test('boka for ett barn inneholder bare minner om det barnet', () => {
  const { entries, children } = makeYear(200, 9, { children: 3 });
  const [emma] = children;
  const ctx = makeCtx(entries, children);
  const empty = newDoc({ year: 2026, childIds: [emma.id] });
  const doc = apply(empty, { type: 'setPages', pages: suggest(empty, ctx).pages });
  assertSoundScoped(doc, ctx, emma.id);
});

function assertSoundScoped(doc, ctx, childId) {
  let seen = 0;
  for (const page of doc.pages) {
    for (const item of page.items) {
      if (!item?.entryId) continue;
      seen += 1;
      assert.ok(ctx.entries.get(item.entryId).childIds.includes(childId), 'et minne om et annet barn kom med');
    }
  }
  assert.ok(seen > 0);
}

test('minner fra andre år kommer aldri med', () => {
  const { entries, children } = makeYear(60, 2, { year: 2026 });
  const other = makeYear(60, 3, { year: 2025 });
  const ctx = makeCtx([...entries, ...other.entries], children);
  const empty = newDoc({ year: 2026 });
  const doc = apply(empty, { type: 'setPages', pages: suggest(empty, ctx).pages });
  for (const ref of refsOf(doc)) {
    assert.equal(ctx.entries.get(ref.split('/')[0]).date.slice(0, 4), '2026');
  }
});

test('favoritter prioriteres når året har flere minner enn boka rommer', () => {
  const { entries, children } = makeYear(1500, 5, { favorite: 0.1 });
  const ctx = makeCtx(entries, children);
  const empty = newDoc({ year: 2026, options: { length: 'kort' } });
  const doc = apply(empty, { type: 'setPages', pages: suggest(empty, ctx).pages });
  const usedEntries = new Set(refsOf(doc).map((ref) => ref.split('/')[0]));
  const share = (list) => list.filter((entry) => usedEntries.has(entry.id)).length / Math.max(1, list.length);
  const favorites = entries.filter((entry) => entry.favorite);
  const others = entries.filter((entry) => !entry.favorite);
  assert.ok(share(favorites) > share(others) * 1.5, `favoritter ${share(favorites).toFixed(2)} mot andre ${share(others).toFixed(2)}`);
});

test('1500 minner foreslås raskt nok til å kjøre på en telefon', () => {
  const { entries, children } = makeYear(1500, 8);
  const ctx = makeCtx(entries, children);
  const doc = newDoc({ year: 2026, options: { length: 'lang' } });
  suggest(doc, ctx); // varm opp
  const started = performance.now();
  for (let i = 0; i < 5; i += 1) suggest(doc, ctx);
  const each = (performance.now() - started) / 5;
  assert.ok(each < 200, `${each.toFixed(0)} ms per forslag`);
});

test('en ny foreslått bok har ingen alvorlige advarsler', () => {
  const book = makeBook(150, 6);
  const problems = lint(book.doc, book.ctx).filter((warning) => warning.type === 'stale' || warning.type === 'empty-page');
  assert.deepEqual(problems, []);
});

test('«nytt forslag» for en side går i ring gjennom maler som rommer det samme innholdet', () => {
  const { doc, ctx } = makeBook(150, 12);
  let cycled = 0;
  for (const page of interior(doc)) {
    if (isSpecial(page)) {
      assert.equal(nextTemplate(doc, page.id, ctx), null, `${page.template} er ikke med i runden`);
      continue;
    }
    const start = refsOf({ pages: [page] });
    if (start.length === 0) continue;
    let current = doc;
    const seen = [page.template];
    for (let i = 0; i < 40; i += 1) {
      const next = nextTemplate(current, page.id, ctx);
      if (!next) break;
      current = apply(current, { type: 'setTemplate', pageId: page.id, ...next });
      const now = current.pages.find((p) => p.id === page.id);
      assert.deepEqual(refsOf({ pages: [now] }), start, 'innholdet på siden skal være det samme');
      if (now.template === page.template) break;
      seen.push(now.template);
    }
    assert.deepEqual(validateDoc(current), current);
    if (seen.length > 1) {
      cycled += 1;
      const back = current.pages.find((p) => p.id === page.id);
      assert.equal(back.template, page.template, `runden kom ikke tilbake til ${page.template}: ${seen.join(' → ')}`);
    }
  }
  assert.ok(cycled > 3, 'for få sider hadde alternativer å gå gjennom');
  assert.equal(nextTemplate(doc, doc.pages[0].id, ctx), null, 'forsiden har fast mal');
});

test('malvelgeren viser hva som passer og hva som må vike, og valget lar seg bruke', () => {
  const { doc, ctx } = makeBook(150, 13);
  const page = contentPages(doc).find((p) => p.items.filter(Boolean).length >= 3);
  const choices = templateChoices(doc, page.id, ctx);
  assert.ok(choices.length > 3);
  assert.equal(choices.filter((choice) => choice.current).length, 1);
  const firstMiss = choices.findIndex((choice) => !choice.fits);
  assert.ok(firstMiss === -1 || choices.slice(firstMiss).every((choice) => !choice.fits), 'maler som passer står først');
  for (const choice of choices) {
    const changed = apply(doc, { type: 'setTemplate', pageId: page.id, template: choice.template, photoOrder: choice.photoOrder });
    assert.deepEqual(validateDoc(changed), changed);
    const before = refsOf({ pages: [page] }).length;
    const after = refsOf({ pages: [changed.pages.find((p) => p.id === page.id)] }).length;
    assert.equal(before - after, choice.dropped.photos + choice.dropped.texts, `${choice.template}: «dropped» stemmer ikke`);
  }
  assert.deepEqual(templateChoices(doc, doc.pages[0].id, ctx), []);
});

test('et ubrukt minne kan legges på en side, og forsvinner da fra de ubrukte', () => {
  const { doc, ctx } = makeBook(600, 14, { doc: { options: { length: 'kort' } } });
  const tray = trayUnits(doc, ctx);
  assert.ok(tray.photos.length > 0 && tray.texts.length > 0, 'et stort år i en kort bok har ubrukte minner');
  let placed = 0;
  for (const unit of [tray.photos[0], tray.texts[0]]) {
    for (const page of contentPages(doc)) {
      const ops = addUnitOps(doc, page.id, unit, ctx);
      if (!ops) continue;
      const next = applyAll(doc, ops);
      assert.deepEqual(validateDoc(next), next);
      const key = unit.mediaId ? `${unit.entryId}/${unit.mediaId}` : unit.entryId;
      assert.ok(refsOf(next).includes(key), 'minnet havnet ikke i boka');
      assert.equal(refsOf(next).length, refsOf(doc).length + 1, 'noe annet forsvant fra boka');
      const after = trayUnits(next, ctx);
      assert.equal(after.photos.length + after.texts.length, tray.photos.length + tray.texts.length - 1);
      placed += 1;
      break;
    }
  }
  assert.equal(placed, 2);
});
