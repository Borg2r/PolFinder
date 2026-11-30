// Statiske filer: nettsiden (web/) og modulene som deles med tjeneren (shared/).
// Bare filer under disse to mappene kan nås, og bare filtyper vi kjenner.

import { stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { file } from './respond.js';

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
  if (path === '/sw.js') headers['service-worker-allowed'] = '/';
  if (requestHeaders['if-none-match'] === found.etag) {
    return { status: 304, headers, body: null };
  }
  return file(found.path, { type: found.type, size: found.size, headers });
}
