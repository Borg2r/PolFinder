#!/usr/bin/env node
// Kjører testene i e2e/*.e2e.js i en ekte nettleser:  npm run test:e2e  [filnavn-del …]
//
// Kjøres ikke av «npm test»: de trenger Chromium (Playwright). Hver fil eksporterer
//   export default async function ({ check, startE2E }) { … }
// der check(navn, ok, detalj) registrerer ett resultat.

import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startE2E } from './helpers.js';

const dir = fileURLToPath(new URL('.', import.meta.url));
const wanted = process.argv.slice(2);
const files = readdirSync(dir)
  .filter((name) => name.endsWith('.e2e.js'))
  .filter((name) => wanted.length === 0 || wanted.some((part) => name.includes(part)))
  .sort();

let failed = 0;
for (const file of files) {
  console.log(`\n== ${file}`);
  const check = (name, ok, detail = '') => {
    if (!ok) failed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  };
  try {
    const { default: run } = await import(new URL(file, import.meta.url));
    await run({ check, startE2E });
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${file} stoppet: ${error?.stack ?? error}`);
  }
}
console.log(failed ? `\n${failed} feil` : `\nAlt i orden (${files.length} filer)`);
process.exit(failed ? 1 : 0);
