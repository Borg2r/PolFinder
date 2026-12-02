// Statiske filer: nettsiden (web/) og modulene som deles med tjeneren (shared/).
// Bare filer under disse to mappene kan nås, og bare filtyper vi kjenner.

import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, relative as relativePath, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bytes, file } from './respond.js';

const WEB_ROOT = resolve(fileURLToPath(new URL('../../web', import.meta.url)));
const SHARED_ROOT = resolve(fileURLToPath(new URL('../../shared', import.meta.url)));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// Skrifttypene endrer seg i praksis aldri og får ligge en uke i nettleseren. Resten
// spørres det etter hver gang (med ETag), så en ny versjon av appen slår inn med en gang.
const LONG_LIVED = /^\/fonts\//;

// Tjenestearbeideren får et fingeravtrykk av appens filer skrevet inn (BUILD i web/sw.js).
// Endres én eneste fil, endres sw.js, og nettleseren henter en ny arbeider som lagrer hele
// den nye utgaven i et eget lager – og sletter det gamle når den tar over. Uten det kunne
// en telefon blandet gamle og nye moduler etter en oppdatering.
const BUILD_LINE = "const BUILD = 'dev';";

/**
 * Fingeravtrykket: sti, størrelse og endringstid for alle filene under web/ og shared/.
 * Regnes ut når sw.js hentes, så det stemmer også når filene endres mens tjeneren kjører
 * (npm run dev). Det er de samme opplysningene som ETag for hver fil bygger på: en
 * utgave som ikke gir ny ETag, ville uansett ikke gitt nye filer i nettleseren.
 */
export async function buildId() {
  const hash = createHash('sha256');
  for (const root of [WEB_ROOT, SHARED_ROOT]) {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    const paths = entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort();
    for (const path of paths) {
      const info = await stat(path).catch(() => null);
      if (info) hash.update(`${relativePath(root, path)}\0${info.size}\0${Math.floor(info.mtimeMs)}\n`);
    }
  }
  return hash.digest('hex').slice(0, 16);
}

// sw.js hentes ved hver sidevisning, og uten innlogging. Forespørsler som kommer samtidig,
// deler én gjennomgang av filene, så en flom av dem ikke legger beslag på trådene som også
// leser bilder og filer. Svikter gjennomgangen (en mappe kan ikke leses), gjelder utgaven
// fra forrige gang – ellers ville sw.js svart 500, og ingen fått nye utgaver.
let scanning = null;
let lastBuild = null;

function currentBuild() {
  scanning ??= buildId()
    .then((build) => {
      lastBuild = build;
      return build;
    })
    .catch((error) => {
      if (lastBuild === null) throw error;
      return lastBuild;
    })
    .finally(() => {
      scanning = null;
    });
  return scanning;
}

async function serviceWorker(found, requestHeaders, headers) {
  const build = await currentBuild();
  const etag = `"sw-${build}"`;
  const withTag = { ...headers, etag };
  if (requestHeaders['if-none-match'] === etag) return { status: 304, headers: withTag, body: null };
  const source = await readFile(found.path, 'utf8');
  return bytes(Buffer.from(source.replace(BUILD_LINE, `const BUILD = '${build}';`)), found.type, withTag);
}

async function lookup(root, relative) {
  // Stien er allerede dekodet. Avvis alt som prøver å klatre ut eller peker på skjulte filer.
  if (relative.includes('\0') || relative.includes('\\')) return null;
  const parts = relative.split('/').filter(Boolean);
  if (parts.some((part) => part === '..' || part.startsWith('.'))) return null;
  const path = join(root, ...parts);
  if (path !== root && !path.startsWith(root + sep)) return null;
  const type = TYPES[extname(path).toLowerCase()];
  if (!type) return null;
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
    return { path, type, size: info.size, etag: `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"` };
  } catch {
    return null;
  }
}

/**
 * Svarer på en GET/HEAD utenfor /api. Returnerer null når ingenting passer (→ 404).
 * Ukjente stier uten filendelse er sider i appen og får index.html, så en lenke rett
 * til /bok/123 virker.
 */
export async function serveStatic(path, requestHeaders) {
  let found;
  if (path.startsWith('/shared/')) {
    found = path.endsWith('.js') ? await lookup(SHARED_ROOT, path.slice('/shared/'.length)) : null;
  } else {
    found = await lookup(WEB_ROOT, path === '/' ? 'index.html' : path.slice(1));
    if (!found && !extname(path)) found = await lookup(WEB_ROOT, 'index.html');
  }
  if (!found) return null;

  const headers = {
    etag: found.etag,
    'cache-control': LONG_LIVED.test(path) ? 'public, max-age=604800' : 'no-cache',
  };
  // Tjenestearbeideren må få styre hele nettstedet, uansett hvor fila ligger.
  if (path === '/sw.js') {
    headers['service-worker-allowed'] = '/';
    return serviceWorker(found, requestHeaders, headers);
  }
  if (requestHeaders['if-none-match'] === found.etag) {
    return { status: 304, headers, body: null };
  }
  return file(found.path, { type: found.type, size: found.size, headers });
}
