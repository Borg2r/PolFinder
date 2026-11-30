// Leser innholdet i en forespørsel med en øvre grense. Uten grense kunne hvem som
// helst fylle minnet på tjeneren med én stor opplasting.

import { badRequest, HttpError, tooLarge } from './respond.js';

const DEFAULT_JSON_LIMIT = 256 * 1024;

function mediaType(req) {
  return String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
}

/**
 * Leser hele innholdet som en Buffer. Avbryter så snart grensa er passert – også når
 * content-length lyver eller mangler.
 */
export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      // Les ikke resten: steng forbindelsen når svaret er sendt.
      req.resume();
      reject(tooLarge());
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      fn(value);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        req.resume();
        finish(reject, tooLarge());
        return;
      }
      if (!done) chunks.push(chunk);
    });
    req.on('end', () => finish(resolve, Buffer.concat(chunks)));
    req.on('aborted', () => finish(reject, new HttpError(400, 'aborted', 'Forespørselen ble avbrutt.')));
    req.on('error', (error) => finish(reject, error));
  });
}

/**
 * Leser et JSON-objekt. Krever content-type application/json: det gjør at et skjema
 * på en fremmed nettside ikke kan sende noe som ser ut som et gyldig kall.
 */
export async function readJson(req, { limit = DEFAULT_JSON_LIMIT } = {}) {
  if (mediaType(req) !== 'application/json') {
    throw new HttpError(415, 'unsupported_media_type', 'Innholdet må være JSON.');
  }
  const raw = await readBody(req, limit);
  let value;
  try {
    value = JSON.parse(raw.toString('utf8'));
  } catch {
    throw badRequest('Innholdet er ikke gyldig JSON.');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('Innholdet må være et JSON-objekt.');
  }
  return value;
}

/** Leser rå bytes av en bestemt type, f.eks. image/jpeg. */
export async function readBytes(req, { limit, type }) {
  if (mediaType(req) !== type) {
    throw new HttpError(415, 'unsupported_media_type', `Innholdet må være ${type}.`);
  }
  const raw = await readBody(req, limit);
  if (raw.length === 0) throw badRequest('Innholdet er tomt.');
  return raw;
}
