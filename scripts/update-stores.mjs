#!/usr/bin/env node
// Henter alle Vinmonopol i Norge fra OpenStreetMap og skriver docs/data/stores.json.
//
//   node scripts/update-stores.mjs
//
// Fila skrives bare når butikklista faktisk er endret, og aldri når svaret ser
// ufullstendig ut (for få butikker, eller et kraftig fall fra forrige liste).

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { countryQuery, normalizeElements, runOverpass } from './osm.mjs';

const TARGET = fileURLToPath(new URL('../docs/data/stores.json', import.meta.url));

// Vinmonopolet har rundt 350 butikker. Langt færre betyr at svaret er avkortet.
const MIN_STORES = 250;
const MAX_STORES = 600;
const MAX_DROP = 0.85; // godta ikke at lista krymper til under 85 % av forrige
const MAX_DATA_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Fastlands-Norge med god margin.
const BOUNDS = { minLat: 57.5, maxLat: 71.5, minLon: 4, maxLon: 31.8 };

function validate(stores, previousCount) {
  const problems = [];
  if (stores.length < MIN_STORES) problems.push(`bare ${stores.length} butikker (venter minst ${MIN_STORES})`);
  if (stores.length > MAX_STORES) problems.push(`hele ${stores.length} butikker (venter høyst ${MAX_STORES})`);
  if (previousCount >= MIN_STORES && stores.length < previousCount * MAX_DROP) {
    problems.push(`lista krympet fra ${previousCount} til ${stores.length}`);
  }
  const outside = stores.filter(
    (s) => s.lat < BOUNDS.minLat || s.lat > BOUNDS.maxLat || s.lon < BOUNDS.minLon || s.lon > BOUNDS.maxLon,
  );
  if (outside.length) problems.push(`${outside.length} butikker utenfor Norge, f.eks. ${outside[0].name} (${outside[0].lat}, ${outside[0].lon})`);
  return problems;
}

async function readPrevious() {
  try {
    const data = JSON.parse(await readFile(TARGET, 'utf8'));
    return Array.isArray(data.stores) ? data.stores : [];
  } catch {
    return [];
  }
}

// De offentlige Overpass-tjenerne avviser forespørsler uten en beskrivende User-Agent,
// og ber om en pause før nytt forsøk når de er opptatt. Sett gjerne
// OVERPASS_USER_AGENT til noe med en kontaktadresse.
const userAgent = process.env.OVERPASS_USER_AGENT || 'vinmonopol-butikkliste/1.0 (ukentlig oppdatering av butikkliste)';

const previous = await readPrevious();
const { elements, timestamp, endpoint } = await runOverpass(countryQuery(), {
  timeoutMs: 90_000, // tjenerne kan bruke over et minutt på å slippe spørringen til
  rounds: 2,
  pauseMs: 40_000,
  maxAgeMs: MAX_DATA_AGE_MS,
  headers: { 'User-Agent': userAgent, Accept: 'application/json' },
});
const stores = normalizeElements(elements, (message) => console.log(`  ${message}`));

const named = stores.filter((s) => s.name !== 'Vinmonopolet').length;
const numbered = stores.filter((s) => s.id.startsWith('v')).length;
console.log(`${new URL(endpoint).host} (kartdata per ${timestamp}): ${elements.length} elementer → ${stores.length} butikker`);
console.log(`  med eget navn: ${named}, med Vinmonopolets butikknummer: ${numbered}`);

const problems = validate(stores, previous.length);
if (problems.length) {
  console.error(`Avviser svaret: ${problems.join('; ')}. Beholder eksisterende liste.`);
  process.exit(1);
}

if (JSON.stringify(previous) === JSON.stringify(stores)) {
  console.log('Ingen endringer i butikklista.');
  process.exit(0);
}

const previousIds = new Set(previous.map((s) => s.id));
const currentIds = new Set(stores.map((s) => s.id));
if (previous.length) {
  for (const s of stores.filter((x) => !previousIds.has(x.id))) console.log(`  + ${s.name} (${s.lat}, ${s.lon})`);
  for (const s of previous.filter((x) => !currentIds.has(x.id))) console.log(`  − ${s.name} (${s.lat}, ${s.lon})`);
}

// Én butikk per linje: lesbare diffs når butikker kommer og går.
const body = [
  '{',
  `  "generated": ${JSON.stringify(new Date().toISOString())},`,
  '  "source": "OpenStreetMap via Overpass API",',
  '  "license": "ODbL 1.0 – © OpenStreetMap-bidragsytere",',
  `  "count": ${stores.length},`,
  '  "stores": [',
  stores.map((s) => `    ${JSON.stringify(s)}`).join(',\n'),
  '  ]',
  '}',
  '',
].join('\n');

await writeFile(TARGET, body);
console.log(`Skrev ${stores.length} butikker til docs/data/stores.json`);
