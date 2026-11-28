import test from 'node:test';
import assert from 'node:assert/strict';
import {
  angleDiff,
  bearingDeg,
  compassWord,
  distanceM,
  formatDistance,
  nearestStore,
  norm360,
  pickTarget,
} from '../docs/js/geo.js';

const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label ?? ''} ventet ${expected} ± ${tolerance}, fikk ${actual}`);

const OSLO = [59.9139, 10.7522];
const BERGEN = [60.3913, 5.3221];
const TROMSO = [69.6492, 18.9553];

test('norm360 håndterer negative og store vinkler', () => {
  assert.equal(norm360(0), 0);
  assert.equal(norm360(360), 0);
  assert.equal(norm360(-90), 270);
  assert.equal(norm360(725), 5);
});

test('angleDiff gir korteste vei med fortegn', () => {
  assert.equal(angleDiff(350, 10), 20);
  assert.equal(angleDiff(10, 350), -20);
  assert.equal(angleDiff(0, 180), -180);
  assert.equal(angleDiff(90, 90), 0);
  // Virker også på «uavviklede» vinkler langt utenfor 0–360.
  assert.equal(angleDiff(725, -350), 5);
});

test('avstand Oslo–Bergen og Oslo–Tromsø', () => {
  near(distanceM(...OSLO, ...BERGEN), 305_000, 2_000, 'Oslo–Bergen');
  near(distanceM(...OSLO, ...TROMSO), 1_149_000, 6_000, 'Oslo–Tromsø');
  assert.equal(distanceM(...OSLO, ...OSLO), 0);
});

test('én breddegrad er ca. 111,2 km', () => {
  near(distanceM(60, 10, 61, 10), 111_195, 50);
});

test('peiling i hovedretningene', () => {
  near(bearingDeg(60, 10, 61, 10), 0, 0.01, 'nord');
  near(bearingDeg(60, 10, 59, 10), 180, 0.01, 'sør');
  near(bearingDeg(60, 10, 60, 10.01), 90, 0.01, 'øst');
  near(bearingDeg(60, 10, 60, 9.99), 270, 0.01, 'vest');
});

test('peiling Oslo → Bergen er vest-nordvest, og tilbake øst-sørøst', () => {
  near(bearingDeg(...OSLO, ...BERGEN), 282, 2);
  near(bearingDeg(...BERGEN, ...OSLO), 97.5, 2);
});

test('nearestStore finner nærmeste og tåler tom liste', () => {
  const stores = [
    { id: 'a', name: 'Bergen', lat: BERGEN[0], lon: BERGEN[1] },
    { id: 'b', name: 'Oslo', lat: OSLO[0], lon: OSLO[1] },
    { id: 'c', name: 'Tromsø', lat: TROMSO[0], lon: TROMSO[1] },
  ];
  assert.equal(nearestStore(stores, 59.74, 10.2).store.id, 'b'); // Drammen
  assert.equal(nearestStore(stores, 68.4, 17.4).store.id, 'c');  // Narvik
  assert.equal(nearestStore([], 60, 10), null);
});

test('pickTarget bytter ikke mål før en annen butikk er klart nærmere', () => {
  const a = { id: 'a', name: 'A', lat: 60, lon: 10 };
  const b = { id: 'b', name: 'B', lat: 60, lon: 10.02 }; // ca. 1,1 km øst for A
  const stores = [a, b];

  // Midt imellom, ørlite nærmere B: behold A.
  const almost = pickTarget(stores, 60, 10.0101, a);
  assert.equal(almost.store.id, 'a');

  // Tydelig nærmere B: bytt.
  const clearly = pickTarget(stores, 60, 10.015, a);
  assert.equal(clearly.store.id, 'b');

  // Uten tidligere mål velges alltid nærmeste.
  assert.equal(pickTarget(stores, 60, 10.0101, null).store.id, 'b');

  // Et mål som er forsvunnet fra lista erstattes.
  assert.equal(pickTarget([b], 60, 10, a).store.id, 'b');
  assert.equal(pickTarget([], 60, 10, a), null);
});

test('formatDistance bruker meter, kilometer og norsk komma', () => {
  assert.equal(formatDistance(3), '5 m');
  assert.equal(formatDistance(42), '40 m');
  assert.equal(formatDistance(47.6), '50 m');
  assert.equal(formatDistance(454), '450 m');
  assert.equal(formatDistance(996), '1,0 km');
  assert.equal(formatDistance(1249), '1,2 km');
  assert.equal(formatDistance(9940), '9,9 km');
  assert.equal(formatDistance(9960), '10 km');
  assert.equal(formatDistance(34_400), '34 km');
  assert.equal(formatDistance(NaN), '');
});

test('compassWord dekker alle åtte retninger', () => {
  assert.equal(compassWord(0), 'nord');
  assert.equal(compassWord(44), 'nordøst');
  assert.equal(compassWord(90), 'øst');
  assert.equal(compassWord(135), 'sørøst');
  assert.equal(compassWord(180), 'sør');
  assert.equal(compassWord(225), 'sørvest');
  assert.equal(compassWord(270), 'vest');
  assert.equal(compassWord(315), 'nordvest');
  assert.equal(compassWord(350), 'nord');
  assert.equal(compassWord(-45), 'nordvest');
});
