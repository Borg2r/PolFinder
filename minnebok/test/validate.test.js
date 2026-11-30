import test from 'node:test';
import assert from 'node:assert/strict';
import * as v from '../shared/validate.js';
import { isUuid, newId } from '../shared/ids.js';

const invalid = (fn, field) =>
  assert.throws(fn, (error) => error instanceof v.ValidationError && (field === undefined || error.field === field));

test('newId lager gyldige, ulike UUID-er', () => {
  const a = newId();
  const b = newId();
  assert.ok(isUuid(a));
  assert.notEqual(a, b);
  assert.equal(isUuid('ikke-en-id'), false);
  assert.equal(isUuid('../../etc/passwd'), false);
  assert.equal(isUuid(a.toUpperCase()), false);
});

test('text rydder, og avviser for kort og for lang tekst', () => {
  assert.equal(v.text('  Hei   der \n', 'text'), 'Hei der');
  assert.equal(v.text('linje 1\r\nlinje 2', 'text', { multiline: true }), 'linje 1\nlinje 2');
  assert.equal(v.text(undefined, 'text'), '');
  assert.equal(v.text('a\u0000b‮c', 'text'), 'abc');
  invalid(() => v.text('', 'text', { min: 1 }), 'text');
  invalid(() => v.text('   ', 'text', { min: 1 }), 'text');
  invalid(() => v.text('x'.repeat(11), 'text', { max: 10 }), 'text');
  invalid(() => v.text(42, 'text'), 'text');
  invalid(() => v.text({}, 'text'), 'text');
});

test('text normaliserer sammensatte tegn, så «å» alltid er ett tegn', () => {
  assert.equal(v.text('å', 'text'), 'å');
});

test('datoer, ID-er og valg', () => {
  assert.equal(v.isoDate('2026-05-17'), '2026-05-17');
  invalid(() => v.isoDate('2026-02-30'), 'date');
  assert.equal(v.optionalIsoDate('', 'birthdate'), null);
  assert.equal(v.optionalIsoDate(null, 'birthdate'), null);
  invalid(() => v.optionalIsoDate('i går', 'birthdate'), 'birthdate');
  const id = newId();
  assert.equal(v.uuid(id), id);
  invalid(() => v.uuid('1'), 'id');
  assert.equal(v.oneOf('quote', 'type', ['quote', 'photo']), 'quote');
  invalid(() => v.oneOf('video', 'type', ['quote', 'photo']), 'type');
  invalid(() => v.oneOf(undefined, 'type', ['quote', 'photo']), 'type');
});

test('tall og sannhetsverdier', () => {
  assert.equal(v.boolean(undefined, 'favorite'), false);
  assert.equal(v.boolean(true, 'favorite'), true);
  invalid(() => v.boolean('true', 'favorite'), 'favorite');
  assert.equal(v.integer(3, 'n', { min: 1, max: 5 }), 3);
  invalid(() => v.integer(3.5, 'n'));
  invalid(() => v.integer(9, 'n', { max: 5 }));
  invalid(() => v.integer('3', 'n'));
  assert.equal(v.number(0.5, 'x', { min: 0, max: 1 }), 0.5);
  invalid(() => v.number(NaN, 'x'));
  invalid(() => v.number(2, 'x', { max: 1 }));
});

test('lister', () => {
  const a = newId();
  const b = newId();
  assert.deepEqual(v.uuidList([a, b, a], 'childIds'), [a, b]);
  assert.deepEqual(v.uuidList(undefined, 'childIds'), []);
  invalid(() => v.uuidList([a, 'x'], 'childIds'), 'childIds[1]');
  invalid(() => v.uuidList('x', 'childIds'), 'childIds');
  invalid(() => v.array([1, 2, 3], 'xs', { max: 2 }), 'xs');
  invalid(() => v.uuidList([], 'mediaIds', { min: 1 }), 'mediaIds');
});

test('object avviser alt som ikke er et rent objekt', () => {
  assert.deepEqual(v.object({ a: 1 }), { a: 1 });
  invalid(() => v.object(null));
  invalid(() => v.object([]));
  invalid(() => v.object('x'));
});
