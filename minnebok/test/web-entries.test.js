// Det felles lageret for minner som er hentet (tidslinja og skjermen for ett minne).
// Ren logikk: svarene fra tjeneren gis inn for hånd, og klokka styres av testen.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareEntries,
  createEntryCache,
  entryBody,
  filterQuery,
  groupByMonth,
  isFiltered,
  matchesFilter,
  mergeEdit,
  normalizeFilter,
  PAGE_SIZE,
} from '../web/js/lib/entries.js';

const F = 'f0000000-0000-4000-8000-000000000001';
const OTHER = 'f0000000-0000-4000-8000-000000000002';
const EMMA = 'c0000000-0000-4000-8000-00000000000e';
const JONAS = 'c0000000-0000-4000-8000-00000000000j';

let counter = 0;
function entry(fields = {}) {
  counter += 1;
  return {
    id: `e${String(counter).padStart(7, '0')}-0000-4000-8000-000000000000`,
    type: 'quote',
    date: '2026-05-17',
    text: 'Hei',
    note: '',
    childIds: [EMMA],
    media: [],
    favorite: false,
    createdAt: `2026-05-17T10:00:${String(counter % 60).padStart(2, '0')}.000Z`,
    ...fields,
  };
}

const ids = (list) => list.map((item) => item.id);

test('rekkefølgen er tjenerens: dato synkende, så nyest skrevet, så ID', () => {
  const a = entry({ date: '2026-05-01' });
  const b = entry({ date: '2026-06-01' });
  const c = entry({ date: '2026-06-01', createdAt: '2026-06-02T00:00:00.000Z' });
  const d = { ...c, id: `${c.id.slice(0, -1)}1` };
  assert.deepEqual(ids([a, b, c].sort(compareEntries)), [c.id, b.id, a.id]);
  assert.ok(compareEntries(c, d) < 0, 'lik dato og tid: lavest ID først');
  assert.equal(compareEntries(a, a), 0);
});

test('filteret normaliseres, og tomme valg er ikke et filter', () => {
  assert.deepEqual(normalizeFilter(), { childId: null, type: null, favorite: false, to: null });
  assert.deepEqual(normalizeFilter({ childId: '', type: 'quote', favorite: 1 }), { childId: null, type: 'quote', favorite: true, to: null });
  assert.equal(isFiltered({}), false);
  assert.equal(isFiltered({ type: null, favorite: false }), false);
  assert.equal(isFiltered({ to: '2025-12-31' }), true);
  assert.deepEqual(filterQuery({ childId: EMMA }, { cursor: 'x' }), {
    childId: EMMA,
    type: null,
    favorite: false,
    to: null,
    limit: PAGE_SIZE,
    cursor: 'x',
  });
});

test('et minne passer et filter på barn, type, stjerne og «fram til»-dato', () => {
  const quote = entry({ date: '2025-11-02', childIds: [EMMA, JONAS], favorite: true });
  assert.ok(matchesFilter(quote, {}));
  assert.ok(matchesFilter(quote, { childId: JONAS, type: 'quote', favorite: true, to: '2025-12-31' }));
  assert.equal(matchesFilter(quote, { type: 'photo' }), false);
  assert.equal(matchesFilter(quote, { to: '2025-11-01' }), false);
  assert.equal(matchesFilter({ ...quote, favorite: false }, { favorite: true }), false);
  assert.equal(matchesFilter({ ...quote, childIds: undefined }, { childId: EMMA }), false);
});

test('PUT-kroppen har alt minnet består av, også når bare stjernen endres', () => {
  const photo = entry({ type: 'photo', media: [{ id: 'm1', width: 1 }, { id: 'm2' }], note: 'Notat' });
  assert.deepEqual(entryBody(photo, { favorite: true }), {
    type: 'photo',
    date: photo.date,
    text: 'Hei',
    note: 'Notat',
    childIds: [EMMA],
    mediaIds: ['m1', 'm2'],
    favorite: true,
  });
  assert.deepEqual(entryBody({ id: 'x', type: 'quote', date: '2026-01-01' }).mediaIds, []);
});

test('fletting: det bare én har endret, beholdes – også bilder og barn den andre la til', () => {
  const base = { type: 'photo', date: '2026-05-17', text: 'Stranda', note: '', childIds: [EMMA], mediaIds: ['m1'], favorite: false };
  // Ola la til et bilde, Jonas og en stjerne. Kari rettet teksten og tok bort Emma.
  const theirs = { ...base, childIds: [EMMA, JONAS], mediaIds: ['m1', 'm2'], favorite: true };
  const mine = { ...base, text: 'Stranda i juni', childIds: [] };
  assert.deepEqual(mergeEdit(base, mine, theirs), {
    body: { ...base, text: 'Stranda i juni', childIds: [JONAS], mediaIds: ['m1', 'm2'], favorite: true },
    conflicts: [],
  });
  // Mine nye bilder kommer etter deres, og det jeg tok bort, er borte også hos dem.
  const added = { ...base, mediaIds: ['m3'] };
  assert.deepEqual(mergeEdit(base, added, theirs).body.mediaIds, ['m2', 'm3']);
  // Ingen andre har lagret: det jeg sender, er mitt.
  assert.deepEqual(mergeEdit(base, mine, base), { body: mine, conflicts: [] });
  // Har bare de endret noe, er det deres som sendes.
  assert.deepEqual(mergeEdit(base, { ...base }, theirs).body, theirs);
});

test('fletting: har begge endret samme felt, sier den fra – og bruker mitt først når jeg sier ja', () => {
  const base = { type: 'quote', date: '2026-05-17', text: 'Jeg er en dinosaur', note: '', childIds: [], mediaIds: [], favorite: false };
  const theirs = { ...base, text: 'Jeg er en dinosaurus', note: 'Med brøl' };
  const mine = { ...base, text: 'Jeg er en T. rex', date: '2026-05-16' };
  const asked = mergeEdit(base, mine, theirs);
  assert.deepEqual(asked.conflicts, ['text']);
  assert.deepEqual(asked.body, { ...base, text: 'Jeg er en dinosaurus', note: 'Med brøl', date: '2026-05-16' });
  assert.deepEqual(mergeEdit(base, mine, theirs, { preferMine: true }).body, { ...base, text: 'Jeg er en T. rex', note: 'Med brøl', date: '2026-05-16' });
  // Samme endring hos begge er ingen konflikt.
  assert.deepEqual(mergeEdit(base, { ...base, text: 'Jeg er en dinosaurus' }, theirs).conflicts, []);
});

test('fletting: skjemaets egen opprydding av teksten regnes ikke som en endring', () => {
  // Tjeneren har sitatet med «», skjemaet viser og sender det uten.
  const base = { type: 'quote', date: '2026-05-17', text: '«Hei»', note: '', childIds: [], mediaIds: [], favorite: false };
  const opened = { ...base, text: 'Hei' };
  const theirs = { ...base, text: '«Hei på deg»' };
  const mine = { ...opened, note: 'Til bestemor' };
  assert.deepEqual(mergeEdit(base, mine, theirs, { opened }), { body: { ...theirs, note: 'Til bestemor' }, conflicts: [] });
  // Uendret felt sendes slik det er lagret, ikke slik skjemaet ville skrevet det.
  assert.equal(mergeEdit(base, mine, base, { opened }).body.text, '«Hei»');
});

test('månedene samles i den rekkefølgen lista har', () => {
  const list = [entry({ date: '2026-06-03' }), entry({ date: '2026-06-01' }), entry({ date: '2026-05-30' }), entry({ date: '2025-06-30' })];
  assert.deepEqual(
    groupByMonth(list).map((group) => [group.key, group.entries.length]),
    [
      ['2026-06', 2],
      ['2026-05', 1],
      ['2025-06', 1],
    ],
  );
  assert.deepEqual(groupByMonth([]), []);
});

test('en strøm hentes, får neste side lagt til nederst, og husker minnene enkeltvis', () => {
  const cache = createEntryCache({ now: () => 100 });
  const first = [entry({ date: '2026-06-02' }), entry({ date: '2026-06-01' })];
  const second = [entry({ date: '2026-05-01' }), first[1]];
  assert.equal(cache.feed(F, {}), null);
  cache.setFeed(F, {}, { entries: first, nextCursor: 'side-2' });
  assert.deepEqual(ids(cache.feed(F, {}).entries), ids(first));
  assert.equal(cache.feed(F, {}).nextCursor, 'side-2');
  assert.equal(cache.feed(F, {}).loadedAt, 100);
  cache.appendFeed(F, {}, { entries: second, nextCursor: null });
  assert.deepEqual(ids(cache.feed(F, {}).entries), [first[0].id, first[1].id, second[0].id], 'ingen dubletter');
  assert.equal(cache.feed(F, {}).nextCursor, null);
  assert.equal(cache.get(F, second[0].id), second[0]);
  assert.equal(cache.get(OTHER, second[0].id), null, 'et minne hører til én familie');
  // Neste side til en strøm som ikke finnes (filteret byttet underveis): ingenting skjer.
  cache.appendFeed(F, { type: 'photo' }, { entries: second, nextCursor: null });
  assert.equal(cache.feed(F, { type: 'photo' }), null);
});

test('en ny henting av toppen beholder det som alt var hentet lenger ned', () => {
  let clock = 1;
  const cache = createEntryCache({ now: () => clock });
  const old = [entry({ date: '2026-06-05' }), entry({ date: '2026-06-04' }), entry({ date: '2026-06-03' }), entry({ date: '2026-06-02' })];
  cache.setFeed(F, {}, { entries: old.slice(0, 2), nextCursor: 'a' });
  cache.appendFeed(F, {}, { entries: old.slice(2), nextCursor: 'b' });
  clock = 2;
  const fresh = entry({ date: '2026-06-06' });
  cache.refreshFeed(F, {}, { entries: [fresh, old[0]], nextCursor: 'ny' });
  const feed = cache.feed(F, {});
  assert.deepEqual(ids(feed.entries), [fresh.id, ...ids(old)]);
  assert.equal(feed.nextCursor, 'b', 'fortsetter der den lengste lista slapp');
  assert.equal(feed.loadedAt, 2);

  // Hele lista fikk plass på første side: det gamle er utdatert og byttes ut.
  cache.refreshFeed(F, {}, { entries: [fresh], nextCursor: null });
  assert.deepEqual(ids(cache.feed(F, {}).entries), [fresh.id]);
});

test('et nytt eller endret minne havner riktig i alle strømmene det hører hjemme i', () => {
  const cache = createEntryCache();
  const a = entry({ date: '2026-06-03' });
  const b = entry({ date: '2026-06-01', type: 'milestone' });
  cache.setFeed(F, {}, { entries: [a, b], nextCursor: null });
  cache.setFeed(F, { type: 'quote' }, { entries: [a], nextCursor: null });
  cache.setFeed(F, { favorite: true }, { entries: [], nextCursor: null });

  const added = entry({ date: '2026-06-02' });
  cache.upsert(F, added);
  assert.deepEqual(ids(cache.feed(F, {}).entries), [a.id, added.id, b.id], 'sortert inn på datoen');
  assert.deepEqual(ids(cache.feed(F, { type: 'quote' }).entries), [a.id, added.id]);
  assert.deepEqual(cache.feed(F, { favorite: true }).entries, []);

  // Stjernen settes: inn i favorittene. Tas den bort igjen: ut.
  cache.upsert(F, { ...a, favorite: true });
  assert.deepEqual(ids(cache.feed(F, { favorite: true }).entries), [a.id]);
  assert.equal(cache.get(F, a.id).favorite, true);
  cache.upsert(F, { ...a, favorite: false });
  assert.deepEqual(cache.feed(F, { favorite: true }).entries, []);
  assert.equal(cache.feed(F, {}).entries.length, 3, 'samme minne står bare én gang');
});

test('et minne eldre enn alt som er hentet, venter til neste side når mer gjenstår', () => {
  const cache = createEntryCache();
  const a = entry({ date: '2026-06-03' });
  cache.setFeed(F, {}, { entries: [a], nextCursor: 'mer' });
  cache.upsert(F, entry({ date: '2020-01-01' }));
  assert.deepEqual(ids(cache.feed(F, {}).entries), [a.id]);
  // Uten mer å hente er lista komplett, og det gamle minnet hører med.
  cache.setFeed(F, {}, { entries: [a], nextCursor: null });
  const old = entry({ date: '2020-01-01' });
  cache.upsert(F, old);
  assert.deepEqual(ids(cache.feed(F, {}).entries), [a.id, old.id]);
});

test('sletting fjerner minnet overalt og gir det tilbake til «Angre»', () => {
  const cache = createEntryCache();
  const a = entry();
  cache.setFeed(F, {}, { entries: [a], nextCursor: null });
  cache.setFeed(F, { type: 'quote' }, { entries: [a], nextCursor: null });
  assert.equal(cache.remove(F, a.id), a);
  assert.deepEqual(cache.feed(F, {}).entries, []);
  assert.deepEqual(cache.feed(F, { type: 'quote' }).entries, []);
  assert.equal(cache.get(F, a.id), null);
  assert.equal(cache.remove(F, a.id), null, 'trygt å gjenta');
});

test('andre familiers strømmer røres ikke, og invalidate/clear gjør det de sier', () => {
  const cache = createEntryCache({ now: () => 50 });
  const mine = entry();
  const theirs = entry();
  cache.setFeed(F, {}, { entries: [mine], nextCursor: null });
  cache.setFeed(OTHER, {}, { entries: [theirs], nextCursor: null });
  cache.upsert(F, entry());
  assert.equal(cache.feed(OTHER, {}).entries.length, 1);

  cache.invalidate(F);
  assert.equal(cache.feed(F, {}).loadedAt, 0, 'hentes på nytt ved første anledning');
  assert.equal(cache.feed(OTHER, {}).loadedAt, 50);
  cache.invalidate();
  assert.equal(cache.feed(OTHER, {}).loadedAt, 0);

  cache.clear();
  assert.equal(cache.feed(F, {}), null);
  assert.equal(cache.get(F, mine.id), null);
});

test('lytterne får beskjed om hver endring, og kan melde seg av', () => {
  const cache = createEntryCache();
  let calls = 0;
  const off = cache.subscribe(() => {
    calls += 1;
  });
  cache.setFeed(F, {}, { entries: [], nextCursor: null });
  cache.upsert(F, entry());
  cache.invalidate(F);
  assert.equal(calls, 3);
  off();
  cache.clear();
  assert.equal(calls, 3);
});

test('mange ulike filtre: de eldste strømmene viker, de som brukes blir', () => {
  const cache = createEntryCache();
  cache.setFeed(F, {}, { entries: [], nextCursor: null });
  for (let i = 0; i < 10; i += 1) {
    cache.setFeed(F, { to: `2010-01-${String(i + 1).padStart(2, '0')}` }, { entries: [], nextCursor: null });
    // Hovedstrømmen brukes hele tiden og skal ikke vike.
    cache.setFeed(F, {}, { entries: [], nextCursor: null });
  }
  assert.ok(cache.feed(F, {}));
  assert.equal(cache.feed(F, { to: '2010-01-01' }), null);
  assert.ok(cache.feed(F, { to: '2010-01-10' }));
});

test('et svar som var underveis, visker ikke ut det som ble sendt, endret eller slettet i mellomtiden', () => {
  const cache = createEntryCache({ now: () => 1 });
  const a = entry({ date: '2026-06-03' });
  const b = entry({ date: '2026-06-02' });
  const c = entry({ date: '2026-06-01' });
  cache.setFeed(F, {}, { entries: [a, b, c], nextCursor: null });

  // Tidslinja ber om toppen på nytt …
  const since = cache.mark();
  // … og mens svaret er underveis, sendes et minne fra utboksen, b får stjerne, og c slettes.
  const sent = entry({ date: '2026-06-04' });
  cache.upsert(F, sent);
  cache.upsert(F, { ...b, favorite: true });
  cache.remove(F, c.id);
  // Svaret ble regnet ut før alt dette.
  cache.refreshFeed(F, {}, { entries: [a, b, c], nextCursor: null }, { since });
  const feed = cache.feed(F, {});
  assert.deepEqual(ids(feed.entries), [sent.id, a.id, b.id], 'det sendte står, det slettede er borte');
  assert.equal(feed.entries.find((item) => item.id === b.id).favorite, true, 'stjernen står');
  assert.equal(cache.get(F, b.id).favorite, true);
  assert.equal(cache.get(F, c.id), null);

  // Uten merke (eller med et ferskt) er svaret fasiten, som før.
  cache.refreshFeed(F, {}, { entries: [a], nextCursor: null }, { since: cache.mark() });
  assert.deepEqual(ids(cache.feed(F, {}).entries), [a.id]);
});
