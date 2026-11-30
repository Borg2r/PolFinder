// Små byggeklosser for å kontrollere data som kommer utenfra. Tjeneren stoler aldri
// på nettleseren og kontrollerer alt på nytt. Nettleseren bruker de samme reglene
// for å si fra tidlig, før noe sendes.
//
// Hver funksjon returnerer den ryddede verdien eller kaster ValidationError med en
// melding som kan vises til brukeren.

import { isIsoDate } from './dates.js';
import { isUuid } from './ids.js';

export class ValidationError extends Error {
  constructor(field, message) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
  }
}

function fail(field, message) {
  throw new ValidationError(field, message);
}

// Tegn som ikke hører hjemme i tekst: kontrolltegn (unntatt linjeskift og tabulator)
// og usynlige retningstegn som kan få tekst til å se ut som noe annet enn den er.
const FORBIDDEN_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g;

/** Et rent objekt (ikke array, ikke null). */
export function object(value, field = 'body') {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(field, 'Ugyldig innhold.');
  return value;
}

/**
 * Tekst. Fjerner kontrolltegn og luft i endene.
 *   max: største lengde   min: minste lengde (1 = påkrevd)   multiline: tillat linjeskift
 */
export function text(value, field, { min = 0, max = 200, multiline = false, label = 'Teksten' } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') fail(field, `${label} må være tekst.`);
  let cleaned = value.normalize('NFC').replace(/\r\n?/g, '\n').replace(FORBIDDEN_CHARS, '');
  if (!multiline) cleaned = cleaned.replace(/\s+/g, ' ');
  cleaned = cleaned.trim();
  if (cleaned.length < min) fail(field, min === 1 ? `${label} mangler.` : `${label} er for kort.`);
  if (cleaned.length > max) fail(field, `${label} er for lang (høyst ${max} tegn).`);
  return cleaned;
}

export function isoDate(value, field = 'date', { label = 'Datoen' } = {}) {
  if (!isIsoDate(value)) fail(field, `${label} er ikke gyldig.`);
  return value;
}

export function optionalIsoDate(value, field, options) {
  if (value === undefined || value === null || value === '') return null;
  return isoDate(value, field, options);
}

export function uuid(value, field = 'id') {
  if (!isUuid(value)) fail(field, 'Ugyldig ID.');
  return value;
}

export function oneOf(value, field, allowed, { label = 'Verdien' } = {}) {
  if (!allowed.includes(value)) fail(field, `${label} er ikke gyldig.`);
  return value;
}

export function boolean(value, field, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') fail(field, 'Ugyldig verdi.');
  return value;
}

export function integer(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER, label = 'Tallet' } = {}) {
  if (!Number.isInteger(value) || value < min || value > max) fail(field, `${label} er ikke gyldig.`);
  return value;
}

export function number(value, field, { min = -Infinity, max = Infinity, label = 'Tallet' } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(field, `${label} er ikke gyldig.`);
  return value;
}

/** Liste der hvert element kontrolleres med `of(item, field)`. Fjerner ikke duplikater. */
export function array(value, field, { max = 100, min = 0, of = (item) => item, label = 'Lista' } = {}) {
  if (value === undefined || value === null) value = [];
  if (!Array.isArray(value)) fail(field, `${label} er ikke gyldig.`);
  if (value.length < min) fail(field, `${label} er for kort.`);
  if (value.length > max) fail(field, `${label} er for lang (høyst ${max}).`);
  return value.map((item, index) => of(item, `${field}[${index}]`));
}

/** Liste med unike UUID-er, i rekkefølgen de kom. */
export function uuidList(value, field, { max = 100, min = 0, label = 'Lista' } = {}) {
  const ids = array(value, field, { max, min, of: uuid, label });
  return [...new Set(ids)];
}
