import test from 'node:test';
import assert from 'node:assert/strict';
import { headingFromAngles, readHeading } from '../docs/js/heading.js';
import { screenAngle } from '../docs/js/compass.js';
import { angleDiff } from '../docs/js/geo.js';
import { declination } from '../docs/js/declination.js';

const near = (actual, expected, tolerance = 0.01, label = '') => {
  assert.notEqual(actual, null, `${label} ga null`);
  assert.ok(
    Math.abs(angleDiff(actual, expected)) <= tolerance,
    `${label} ventet ${expected}° ± ${tolerance}, fikk ${actual}°`,
  );
};

// --- Uavhengig fasit: bygg rotasjonsmatrisen fra W3C-definisjonen, legg skjermen ---
// --- flatt med en eksplisitt akse/vinkel-rotasjon (Rodrigues) og les av retningen. ---
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const mul = (A, B) => A.map((row, i) => B[0].map((_, j) => row.reduce((sum, _v, k) => sum + A[i][k] * B[k][j], 0)));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function rotation(alpha, beta, gamma) {
  const [a, b, g] = [rad(alpha), rad(beta), rad(gamma)];
  const Rz = [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const Rx = [[1, 0, 0], [0, Math.cos(b), -Math.sin(b)], [0, Math.sin(b), Math.cos(b)]];
  const Ry = [[Math.cos(g), 0, Math.sin(g)], [0, 1, 0], [-Math.sin(g), 0, Math.cos(g)]];
  return mul(mul(Rz, Rx), Ry);
}

/** En vektor gitt i enhetens ramme, uttrykt i jordas ramme (øst, nord, opp). */
function toEarth(alpha, beta, gamma, v) {
  const R = rotation(alpha, beta, gamma);
  return R.map((row) => dot(row, v));
}

const headingOf = ([east, north]) => (deg(Math.atan2(east, north)) + 360) % 360;

/** Kursen til en vektor i enhetens ramme, projisert rett ned på bakken. */
const projectedHeading = (alpha, beta, gamma, v) => headingOf(toEarth(alpha, beta, gamma, v));

/** Fasit: kursen til «opp på skjermen» etter at skjermen er lagt flatt med korteste dreining. */
function layFlatHeading(alpha, beta, gamma, screen = 0) {
  const up = toEarth(alpha, beta, gamma, [Math.sin(rad(screen)), Math.cos(rad(screen)), 0]);
  const normal = toEarth(alpha, beta, gamma, [0, 0, 1]);
  const axis = cross(normal, [0, 0, 1]);
  const length = Math.hypot(...axis);
  if (length < 1e-12) return normal[2] > 0 ? headingOf(up) : null;
  const k = axis.map((c) => c / length);
  const theta = Math.atan2(length, normal[2]);
  const kxv = cross(k, up);
  const flat = up.map((c, i) => c * Math.cos(theta) + kxv[i] * Math.sin(theta) + k[i] * dot(k, up) * (1 - Math.cos(theta)));
  assert.ok(Math.abs(flat[2]) < 1e-9, 'fasiten skal ligge vannrett');
  return headingOf(flat);
}

test('flat telefon: kursen er 360 − alpha', () => {
  near(headingFromAngles(0, 0, 0), 0);
  near(headingFromAngles(90, 0, 0), 270, 0.01, 'toppen mot vest');
  near(headingFromAngles(180, 0, 0), 180);
  near(headingFromAngles(270, 0, 0), 90, 0.01, 'toppen mot øst');
  near(headingFromAngles(37, 0, 0), 323);
});

test('vippet mot brukeren, oppreist og forbi loddrett: fortsatt retningen framover', () => {
  for (const alpha of [0, 45, 133, 301]) {
    for (const beta of [10, 30, 50, 75, 89, 90, 91, 110, 135, 160, 175]) {
      near(headingFromAngles(alpha, beta, 0), 360 - alpha, 0.01, `alpha=${alpha} beta=${beta}`);
    }
  }
});

test('oppreist telefon: kursen er retningen baksiden vender, også når den dreies som en dør', () => {
  near(headingFromAngles(0, 90, 0), 0);
  near(headingFromAngles(200, 90, 0), 160);
  for (const gamma of [-60, -30, 20, 45]) {
    near(headingFromAngles(50, 90, gamma), projectedHeading(50, 90, gamma, [0, 0, -1]), 0.01, `gamma=${gamma}`);
  }
});

test('telefonen holdt over ansiktet (skjermen vender ned): pila speilvendes ikke', () => {
  // Liggende på ryggen med hodet mot sør og telefonen over ansiktet: toppkanten
  // peker mot sør, men «opp» i synsfeltet tilsvarer fortsatt nord i terrenget.
  near(headingFromAngles(0, 170, 0), 0);
  near(headingFromAngles(90, 150, 0), 270);
});

test('ren sideveis rull endrer ikke kursen', () => {
  for (const gamma of [-80, -40, -15, 15, 40, 80]) {
    near(headingFromAngles(120, 0, gamma), 240, 0.01, `gamma=${gamma}`);
  }
});

test('stemmer med fasiten (legg skjermen flatt) i alle stillinger og skjermretninger', () => {
  let checked = 0;
  for (let alpha = 0; alpha < 360; alpha += 35) {
    for (const beta of [-170, -120, -89, -50, -20, 0, 25, 54, 80, 90, 100, 140, 170]) {
      for (const gamma of [-85, -60, -20, 0, 35, 70, 89]) {
        for (const screen of [0, 90, 180, 270]) {
          const expected = layFlatHeading(alpha, beta, gamma, screen);
          const normalUp = toEarth(alpha, beta, gamma, [0, 0, 1])[2];
          if (expected === null || normalUp < -0.999) continue; // skjermen rett ned: ubestemt
          near(headingFromAngles(alpha, beta, gamma, screen), expected, 1e-6, `a=${alpha} b=${beta} g=${gamma} s=${screen}`);
          checked += 1;
        }
      }
    }
  }
  assert.ok(checked > 3000, `bare ${checked} stillinger ble sjekket`);
});

test('skjermen behandles som et stivt kart: «høyre» ligger alltid 90° med klokka fra «opp»', () => {
  // Derfor peker en pil riktig uansett hvilken vinkel den tegnes i – ikke bare rett opp.
  for (const [alpha, beta, gamma] of [[10, 5, -30], [200, 60, 25], [75, 95, -10], [320, 130, 40], [33, -40, 70]]) {
    const up = headingFromAngles(alpha, beta, gamma, 0);
    near(headingFromAngles(alpha, beta, gamma, 90), up + 90, 1e-6, `høyre a=${alpha} b=${beta} g=${gamma}`);
    near(headingFromAngles(alpha, beta, gamma, 180), up + 180, 1e-6, 'ned');
    near(headingFromAngles(alpha, beta, gamma, 270), up + 270, 1e-6, 'venstre');
  }
});

test('ingen sprang mens telefonen reises fra flat til godt forbi loddrett', () => {
  let previous = headingFromAngles(75, 0, 5);
  for (let beta = 1; beta <= 160; beta += 1) {
    const current = headingFromAngles(75, beta, 5);
    assert.ok(Math.abs(angleDiff(previous, current)) < 1.5, `sprang ved beta=${beta}: ${previous} → ${current}`);
    previous = current;
  }
});

test('liggende skjerm: kursen følger skjermens overkant', () => {
  // Telefonen dreid mot klokka (toppkanten mot venstre): skjermvinkel 90, innholdets «opp» = høyre kant.
  near(headingFromAngles(0, 0, 0, 90), 90);
  near(headingFromAngles(90, 0, 0, 90), 0, 0.01, 'toppkant mot vest, skjerm-opp mot nord');
  near(headingFromAngles(0, 0, 0, 270), 270);
  near(headingFromAngles(0, 0, 0, 180), 180);
  // Liggende og oppreist: toppkanten mot vest (alpha 90), skjermen loddrett mot brukeren i sør.
  near(headingFromAngles(90, 0, -89.999, 90), 0, 0.01, 'liggende og oppreist');
});

test('skjermen rett ned og ugyldige vinkler gir null', () => {
  assert.equal(headingFromAngles(40, 180, 0), null);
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
  assert.equal(readHeading({ webkitCompassHeading: 10 }, 270).heading, 280);
  // Negativ nøyaktighet = ugyldig måling (iOS sender da kurs 0).
  assert.equal(readHeading({ webkitCompassHeading: 0, webkitCompassAccuracy: -1 }), null);
});

test('readHeading: absolutte Android-hendelser regnes om, også i liggende format', () => {
  const reading = readHeading({ absolute: true, alpha: 90, beta: 20, gamma: 0 });
  assert.equal(reading.source, 'absolute');
  assert.equal(reading.accuracy, null);
  near(reading.heading, 270);

  near(readHeading({ absolute: true, alpha: 90, beta: 0, gamma: 0 }, 90).heading, 0, 0.01, 'skjermvinkel 90');
  near(readHeading({ absolute: true, alpha: 270, beta: 0, gamma: 0 }, 270).heading, 0, 0.01, 'skjermvinkel 270');
});

test('readHeading: relative og tomme hendelser forkastes', () => {
  assert.equal(readHeading({ absolute: false, alpha: 90, beta: 0, gamma: 0 }), null);
  assert.equal(readHeading({ alpha: 90, beta: 0, gamma: 0 }), null);
  assert.equal(readHeading({ absolute: true, alpha: null, beta: null, gamma: null }), null);
  assert.equal(readHeading(null), null);
});

test('screenAngle: foretrekker window.orientation, ellers screen.orientation.angle, ellers 0', () => {
  const saved = { orientation: globalThis.orientation, screen: globalThis.screen };
  try {
    globalThis.orientation = -90; // toppkanten mot høyre
    globalThis.screen = { orientation: { angle: 90 } }; // iOS 16.4 meldte denne speilvendt
    assert.equal(screenAngle(), 270);
    globalThis.orientation = 90;
    assert.equal(screenAngle(), 90);
    globalThis.orientation = 180;
    assert.equal(screenAngle(), 180);

    delete globalThis.orientation;
    assert.equal(screenAngle(), 90, 'faller tilbake på screen.orientation.angle');

    globalThis.orientation = 'landscape'; // ugyldig verdi overses
    assert.equal(screenAngle(), 90);

    delete globalThis.orientation;
    globalThis.screen = undefined;
    assert.equal(screenAngle(), 0);
  } finally {
    if (saved.orientation === undefined) delete globalThis.orientation;
    else globalThis.orientation = saved.orientation;
    globalThis.screen = saved.screen;
  }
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
  assert.equal(declination(undefined, undefined, date), 0);
});
