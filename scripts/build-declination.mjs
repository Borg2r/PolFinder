#!/usr/bin/env node
// Lager docs/js/declination.js: en liten tabell med magnetisk misvisning over Norge,
// regnet ut fra World Magnetic Model (WMM2025) via npm-pakken «geomagnetism».
//
// Kjøres bare når tabellen skal fornyes (WMM2025 gjelder ut 2029):
//   npm install --no-save geomagnetism
//   node scripts/build-declination.mjs

import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const geomagnetism = require('geomagnetism');

const LAT0 = 57, LAT1 = 72, LAT_STEP = 1;   // Lindesnes–Nordkapp med margin
const LON0 = 3, LON1 = 33, LON_STEP = 2;    // vestkysten–Varanger med margin
const EPOCH = 2027;                          // referanseår for tabellen

const atYear = (year) => geomagnetism.model(new Date(Date.UTC(year, 0, 1)));
const base = atYear(EPOCH);
const next = atYear(EPOCH + 1);

const values = [];
const rates = [];
for (let lat = LAT0; lat <= LAT1; lat += LAT_STEP) {
  const row = [];
  const rateRow = [];
  for (let lon = LON0; lon <= LON1; lon += LON_STEP) {
    const d0 = base.point([lat, lon]).decl;
    const d1 = next.point([lat, lon]).decl;
    row.push(Number(d0.toFixed(2)));
    rateRow.push(Number((d1 - d0).toFixed(2)));
  }
  values.push(row);
  rates.push(rateRow);
}

const fmt = (grid) => grid.map((row) => `  [${row.join(', ')}],`).join('\n');

const out = `// GENERERT av scripts/build-declination.mjs – ikke rediger for hånd.
// Magnetisk misvisning (grader, positiv mot øst) fra ${base.name}, per 1.1.${EPOCH},
// samt årlig endring. Telefonens kompass viser magnetisk nord; kartretninger
// regnes fra geografisk nord. I Norge skiller de fra ca. 3° (Vestlandet) til 17° (Varanger).

const LAT0 = ${LAT0}, LAT_STEP = ${LAT_STEP};
const LON0 = ${LON0}, LON_STEP = ${LON_STEP};
const EPOCH = ${EPOCH};

// Rader: breddegrad ${LAT0}°–${LAT1}° N. Kolonner: lengdegrad ${LON0}°–${LON1}° Ø.
const DECL = [
${fmt(values)}
];

// Årlig endring i grader for de samme punktene.
const RATE = [
${fmt(rates)}
];

function bilinear(grid, lat, lon) {
  const rows = grid.length;
  const cols = grid[0].length;
  const y = Math.min(rows - 1, Math.max(0, (lat - LAT0) / LAT_STEP));
  const x = Math.min(cols - 1, Math.max(0, (lon - LON0) / LON_STEP));
  const y0 = Math.min(rows - 2, Math.floor(y));
  const x0 = Math.min(cols - 2, Math.floor(x));
  const fy = y - y0;
  const fx = x - x0;
  const top = grid[y0][x0] * (1 - fx) + grid[y0][x0 + 1] * fx;
  const bottom = grid[y0 + 1][x0] * (1 - fx) + grid[y0 + 1][x0 + 1] * fx;
  return top * (1 - fy) + bottom * fy;
}

/**
 * Magnetisk misvisning i grader (positiv mot øst) for et sted i eller nær Norge.
 * geografisk kurs = magnetisk kurs + misvisning.
 * Utenfor tabellen brukes nærmeste kantverdi.
 */
export function declination(lat, lon, date = new Date()) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 0;
  const year = date.getUTCFullYear() + date.getUTCMonth() / 12;
  // Modellen er gyldig ut 2029; begrens framskrivingen så en gammel tabell ikke løper løpsk.
  const dt = Math.min(5, Math.max(-3, year - EPOCH));
  return bilinear(DECL, lat, lon) + bilinear(RATE, lat, lon) * dt;
}
`;

const target = fileURLToPath(new URL('../docs/js/declination.js', import.meta.url));
writeFileSync(target, out);
console.log(`Skrev ${target} (${values.length}×${values[0].length} punkter, ${base.name})`);
