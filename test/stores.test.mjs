import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheCovers } from '../docs/js/stores.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 28);

// Et oppslag gjort i Oslo sentrum med 150 km radius.
const entry = (overrides = {}) => ({
  lat: 59.9139,
  lon: 10.7522,
  radius: 150_000,
  time: NOW - DAY,
  stores: [
    { id: 'v114', name: 'Vinmonopolet Oslo City', lat: 59.91273, lon: 10.75229 },
    { id: 'v200', name: 'Vinmonopolet Drammen', lat: 59.7441, lon: 10.2045 },
  ],
  ...overrides,
});

test('cacheCovers: ferskt oppslag dekker samme sted og steder i nærheten', () => {
  assert.equal(cacheCovers(entry(), 59.9139, 10.7522, NOW), true);
  assert.equal(cacheCovers(entry(), 59.75, 10.21, NOW), true, 'Drammen, ca. 35 km unna');
});

test('cacheCovers: dekker ikke når nærmeste kjente butikk kan være slått av en ukjent', () => {
  // Lillehammer: ca. 135 km fra sentrum av oppslaget og 135 km til nærmeste butikk i lista.
  // En butikk rett utenfor søkeradien kan være nærmere, så lista er ikke til å stole på.
  assert.equal(cacheCovers(entry(), 61.115, 10.466, NOW), false);
});

test('cacheCovers: for gammelt, tomt eller manglende oppslag dekker aldri', () => {
  assert.equal(cacheCovers(entry({ time: NOW - 8 * DAY }), 59.9139, 10.7522, NOW), false);
  assert.equal(cacheCovers(entry({ stores: [] }), 59.9139, 10.7522, NOW), false);
  assert.equal(cacheCovers(null, 59.9139, 10.7522, NOW), false);
  assert.equal(cacheCovers(undefined, 59.9139, 10.7522, NOW), false);
});
