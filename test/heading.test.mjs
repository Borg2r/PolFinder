import test from 'node:test';
import assert from 'node:assert/strict';
import { headingFromAngles, readHeading } from '../docs/js/heading.js';
import { angleDiff } from '../docs/js/geo.js';
import { declination } from '../docs/js/declination.js';

const near = (actual, expected, tolerance = 0.01, label = '') => {
  assert.notEqual(actual, null, `${label} ga null`);
  assert.ok(
    Math.abs(angleDiff(actual, expected)) <= tolerance,
    `${label} ventet ${expected}° ± ${tolerance}, fikk ${actual}°`,
  );
};

// --- Uavhengig fasit: bygg rotasjonsmatrisen fra W3C-definisjonen og les av aksene. ---
const rad = (d) => (d * Math.PI) / 180;
const mul = (A, B) => A.map((row, i) => B[0].map((_, j) => row.reduce((sum, _v, k) => sum + A[i][k] * B[k][j], 0)));
function rotation(alpha, beta, gamma) {
  const [a, b, g] = [rad(alpha), rad(beta), rad(gamma)];
  const Rz = [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const Rx = [[1, 0, 0], [0, Math.cos(b), -Math.sin(b)], [0, Math.sin(b), Math.cos(b)]];
  const Ry = [[Math.cos(g), 0, Math.sin(g)], [0, 1, 0], [-Math.sin(g), 0, Math.cos(g)]];
  return mul(mul(Rz, Rx), Ry);
}
/** Kursen (med klokka fra nord) til en vektor gitt i enhetens ramme. */
function headingOfDeviceVector(alpha, beta, gamma, [x, y, z]) {
  const R = rotation(alpha, beta, gamma);
  const east = R[0][0] * x + R[0][1] * y + R[0][2] * z;
  const north = R[1][0] * x + R[1][1] * y + R[1][2] * z;
  return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
}

test('flat telefon: kursen er 360 − alpha', () => {
  near(headingFromAngles(0, 0, 0), 0);
  near(headingFromAngles(90, 0, 0), 270, 0.01, 'toppen mot vest');
  near(headingFromAngles(180, 0, 0), 180);
  near(headingFromAngles(270, 0, 0), 90, 0.01, 'toppen mot øst');
  near(headingFromAngles(37, 0, 0), 323);
});

test('vippet mot brukeren (0–50°): fortsatt toppkantens kurs', () => {
  for (const alpha of [0, 45, 133, 301]) {
    for (const beta of [10, 30, 50]) {
      near(headingFromAngles(alpha, beta, 0), 360 - alpha, 0.01, `alpha=${alpha} beta=${beta}`);
    }
  }
});

test('sideveis rull forstyrrer ikke kursen når telefonen ligger noenlunde flatt', () => {
  for (const gamma of [-40, -15, 15, 40]) {
    near(headingFromAngles(120, 0, gamma), 240, 0.01, `gamma=${gamma}`);
    near(headingFromAngles(120, 30, gamma), headingOfDeviceVector(120, 30, gamma, [0, 1, 0]), 0.01, `beta=30 gamma=${gamma}`);
  }
});

test('stemmer med rotasjonsmatrisen for toppkanten i hele det flate området', () => {
  for (let alpha = 0; alpha < 360; alpha += 35) {
    for (const beta of [-50, -20, 0, 25, 54]) {
      for (const gamma of [-60, -20, 0, 35, 70]) {
        const expected = headingOfDeviceVector(alpha, beta, gamma, [0, 1, 0]);
        // Hopp over stillinger der toppkanten peker brattere enn 55° (da blandes baksiden inn).
        const R = rotation(alpha, beta, gamma);
        if (Math.abs(R[2][1]) > 0.82) continue;
        near(headingFromAngles(alpha, beta, gamma), expected, 0.01, `a=${alpha} b=${beta} g=${gamma}`);
      }
    }
  }
});

test('oppreist telefon: kursen er retningen baksiden vender', () => {
  near(headingFromAngles(0, 90, 0), 0);
  near(headingFromAngles(90, 90, 0), 270);
  near(headingFromAngles(200, 85, 0), 160);
  // Dreid som en dør (gamma) mens den står oppreist.
  for (const gamma of [-30, 20]) {
    near(headingFromAngles(50, 90, gamma), headingOfDeviceVector(50, 90, gamma, [0, 0, -1]), 0.01, `gamma=${gamma}`);
  }
});

test('ingen sprang i overgangen mellom flat og oppreist', () => {
  let previous = headingFromAngles(75, 40, 5);
  for (let beta = 41; beta <= 110; beta += 1) {
    const current = headingFromAngles(75, beta, 5);
    assert.ok(Math.abs(angleDiff(previous, current)) < 3, `sprang ved beta=${beta}: ${previous} → ${current}`);
    previous = current;
  }
  near(headingFromAngles(75, 110, 0), 285, 0.01, 'vippet forbi loddrett peker fortsatt framover');
});

test('liggende skjerm: kursen følger skjermens overkant', () => {
  // Telefonen dreid mot klokka (toppkanten mot venstre): skjermvinkel 90, innholdets «opp» = høyre kant.
  near(headingFromAngles(0, 0, 0, 90), 90);
  near(headingFromAngles(90, 0, 0, 90), 0, 0.01, 'toppkant mot vest, skjerm-opp mot nord');
  near(headingFromAngles(0, 0, 0, 270), 270);
  near(headingFromAngles(0, 0, 0, 180), 180);
  for (const [alpha, beta, gamma] of [[10, 5, -30], [200, -10, 40]]) {
    near(headingFromAngles(alpha, beta, gamma, 90), headingOfDeviceVector(alpha, beta, gamma, [1, 0, 0]), 0.01);
    near(headingFromAngles(alpha, beta, gamma, 270), headingOfDeviceVector(alpha, beta, gamma, [-1, 0, 0]), 0.01);
  }
});

test('ugyldige vinkler gir null', () => {
  assert.equal(headingFromAngles(null, 0, 0), null);
  assert.equal(headingFromAngles(NaN, 0, 0), null);
  assert.equal(headingFromAngles(10, undefined, 0), null);
});

test('readHeading: iOS webkitCompassHeading brukes direkte og korrigeres for skjermrotasjon', () => {
  assert.deepEqual(readHeading({ webkitCompassHeading: 123, webkitCompassAccuracy: 15, alpha: 5, absolute: false }), {
    heading: 123,
    accuracy: 15,
    source: 'webkit',
  });
  assert.equal(readHeading({ webkitCompassHeading: 350 }, 90).heading, 80);
  assert.equal(readHeading({ webkitCompassHeading: 10 }, -90).heading, 280);
  // Negativ nøyaktighet = ugyldig måling.
  assert.equal(readHeading({ webkitCompassHeading: 0, webkitCompassAccuracy: -1 }), null);
});

test('readHeading: absolutte Android-hendelser regnes om, relative forkastes', () => {
  const reading = readHeading({ absolute: true, alpha: 90, beta: 20, gamma: 0 });
  assert.equal(reading.source, 'absolute');
  near(reading.heading, 270);

  assert.equal(readHeading({ absolute: false, alpha: 90, beta: 0, gamma: 0 }), null);
  assert.equal(readHeading({ alpha: 90, beta: 0, gamma: 0 }), null);
  assert.equal(readHeading({ absolute: true, alpha: null, beta: null, gamma: null }), null);
  assert.equal(readHeading(null), null);
});

test('misvisning: stemmer med WMM2025 for norske byer (1.1.2027)', () => {
  const date = new Date(Date.UTC(2027, 0, 1));
  const expected = {
    Oslo: [59.91, 10.75, 5.11],
    Bergen: [60.39, 5.32, 2.9],
    Kristiansand: [58.15, 8.0, 3.91],
    Trondheim: [63.43, 10.4, 5.37],
    Tromsø: [69.65, 18.96, 11.33],
    Kirkenes: [69.73, 30.05, 17.36],
  };
  for (const [city, [lat, lon, decl]] of Object.entries(expected)) {
    const actual = declination(lat, lon, date);
    assert.ok(Math.abs(actual - decl) < 0.1, `${city}: ventet ${decl}, fikk ${actual.toFixed(2)}`);
  }
});

test('misvisning: øker østover, endres sakte over tid og holder seg innenfor tabellen', () => {
  const date = new Date(Date.UTC(2027, 0, 1));
  assert.ok(declination(69.7, 30, date) > declination(60.4, 5.3, date) + 10);
  const drift = declination(59.9, 10.75, new Date(Date.UTC(2029, 0, 1))) - declination(59.9, 10.75, date);
  assert.ok(drift > 0 && drift < 1.5, `drift over to år: ${drift}`);
  // Langt utenfor tabellen: nærmeste kantverdi, ikke ekstrapolering.
  assert.equal(declination(40, -20, date), declination(57, 3, date));
  assert.equal(declination(NaN, 10, date), 0);
});
