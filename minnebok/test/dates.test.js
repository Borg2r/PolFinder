import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, ageAt, dateOfTimestamp, formatAge, formatDate, formatRelativeDate, isIsoDate, monthKey, nameWithAge,
  parseIsoDate, todayIso,
} from '../shared/dates.js';

test('isIsoDate godtar bare ekte kalenderdatoer', () => {
  assert.equal(isIsoDate('2026-05-17'), true);
  assert.equal(isIsoDate('2024-02-29'), true);
  assert.equal(isIsoDate('2026-02-29'), false);
  assert.equal(isIsoDate('2026-13-01'), false);
  assert.equal(isIsoDate('2026-00-10'), false);
  assert.equal(isIsoDate('2026-5-17'), false);
  assert.equal(isIsoDate('17.05.2026'), false);
  assert.equal(isIsoDate('2026-05-17T10:00:00'), false);
  assert.equal(isIsoDate(20260517), false);
  assert.equal(isIsoDate(null), false);
  assert.deepEqual(parseIsoDate('2026-05-17'), { year: 2026, month: 5, day: 17 });
});

test('todayIso bruker lokal dato, ikke UTC', () => {
  assert.equal(todayIso(new Date(2026, 4, 17, 0, 30)), '2026-05-17');
  assert.equal(todayIso(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
});

test('addDays krysser måneds- og årsskifter', () => {
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2024-03-01', -1), '2024-02-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('tull', 1), null);
});

test('dateOfTimestamp plukker datoen ut av kameraets tidsstempel', () => {
  assert.equal(dateOfTimestamp('2026-05-17T10:22:31'), '2026-05-17');
  assert.equal(dateOfTimestamp('0000-00-00T00:00:00'), null);
  assert.equal(dateOfTimestamp(undefined), null);
});

test('ageAt regner i hele måneder og dager', () => {
  assert.deepEqual(ageAt('2023-03-15', '2026-05-17'), { years: 3, months: 2, days: 2 });
  assert.deepEqual(ageAt('2023-03-15', '2026-03-14'), { years: 2, months: 11, days: 27 });
  assert.deepEqual(ageAt('2023-03-15', '2026-03-15'), { years: 3, months: 0, days: 0 });
  assert.deepEqual(ageAt('2026-05-17', '2026-05-17'), { years: 0, months: 0, days: 0 });
});

test('ageAt: født siste dag i måneden fyller måned siste dag i kortere måneder', () => {
  assert.deepEqual(ageAt('2026-01-31', '2026-02-27'), { years: 0, months: 0, days: 27 });
  assert.deepEqual(ageAt('2026-01-31', '2026-02-28'), { years: 0, months: 1, days: 0 });
  assert.deepEqual(ageAt('2024-02-29', '2025-02-28'), { years: 1, months: 0, days: 0 });
  assert.deepEqual(ageAt('2024-02-29', '2025-02-27'), { years: 0, months: 11, days: 29 });
});

test('ageAt gir null før fødselen og uten gyldige datoer', () => {
  assert.equal(ageAt('2026-05-17', '2026-05-16'), null);
  assert.equal(ageAt(null, '2026-05-16'), null);
  assert.equal(ageAt('2026-05-17', 'tull'), null);
});

test('formatAge snakker som foreldre', () => {
  const at = (birth, date) => formatAge(ageAt(birth, date));
  assert.equal(at('2026-05-17', '2026-05-17'), 'nyfødt');
  assert.equal(at('2026-05-17', '2026-05-18'), '1 dag');
  assert.equal(at('2026-05-17', '2026-05-27'), '10 dager');
  assert.equal(at('2026-05-01', '2026-05-17'), '2 uker');
  assert.equal(at('2026-05-01', '2026-06-20'), '7 uker');
  assert.equal(at('2026-05-01', '2026-07-01'), '2 mnd');
  assert.equal(at('2025-05-01', '2026-05-01'), '1 år');
  assert.equal(at('2023-03-15', '2026-05-17'), '3 år 2 mnd');
  assert.equal(at('2018-05-17', '2026-08-20'), '8 år');
  assert.equal(formatAge(null), '');
});

test('nameWithAge tåler at fødselsdatoen mangler', () => {
  assert.equal(nameWithAge({ name: 'Emma', birthdate: '2023-03-15' }, '2026-05-17'), 'Emma, 3 år 2 mnd');
  assert.equal(nameWithAge({ name: 'Emma', birthdate: null }, '2026-05-17'), 'Emma');
  assert.equal(nameWithAge({ name: 'Emma', birthdate: '2027-01-01' }, '2026-05-17'), 'Emma');
});

test('formatDate skriver norske datoer', () => {
  assert.equal(formatDate('2026-05-17'), '17. mai 2026');
  assert.equal(formatDate('2026-05-17', 'short'), '17. mai');
  assert.equal(formatDate('2026-05-17', 'month'), 'mai 2026');
  assert.equal(formatDate('2026-05-17', 'weekday'), 'søndag 17. mai');
  assert.equal(formatDate('2026-05-17', 'compact', '2026-11-30'), '17. mai');
  assert.equal(formatDate('2024-05-17', 'compact', '2026-11-30'), '17. mai 2024');
  assert.equal(formatDate('tull'), '');
  assert.equal(monthKey('2026-05-17'), '2026-05');
});

test('formatRelativeDate kjenner i dag og i går', () => {
  assert.equal(formatRelativeDate('2026-11-30', '2026-11-30'), 'I dag');
  assert.equal(formatRelativeDate('2026-11-29', '2026-11-30'), 'I går');
  assert.equal(formatRelativeDate('2026-11-01', '2026-11-30'), '1. november');
  assert.equal(formatRelativeDate('2025-12-31', '2026-01-01'), 'I går');
});
