// E-postadresser: kontroll og normalisering. Adressen er det en bruker kjennes på, så
// «Kari@Example.no » og «kari@example.no» må bli samme adresse – men vi gjetter aldri
// (ingen fjerning av punktum eller «+merke» slik noen leverandører tolker dem).

import { ValidationError } from './validate.js';

const MAX_LENGTH = 254;
const MAX_LOCAL = 64;
// Tegnene som er tillatt uten anførselstegn foran @. Vi godtar ikke anførselstegn,
// kommentarer eller «Navn <adresse>»: ingen vanlige adresser trenger det, og de åpner
// for triks i e-posthodene.
const LOCAL_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function toAsciiDomain(domain) {
  if (/^[\x00-\x7f]*$/.test(domain)) return domain;
  // URL-tolkeren under leser en hel nettadresse, ikke bare et domenenavn. Uten denne
  // kontrollen ble «kari@evil.example/blåbær.no» godtatt som kari@evil.example, og port,
  // sti og spørring etter domenet ble stille fjernet.
  if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(domain)) return null;
  // Domener med æøå («blåbær.no») gjøres om til formen e-posttjenere bruker (xn--…).
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return null;
  }
}

/**
 * @returns {{ ok: true, email: string } | { ok: false, message: string }}
 */
export function parseEmail(input) {
  const invalid = { ok: false, message: 'E-postadressen ser ikke riktig ut.' };
  if (typeof input !== 'string') return invalid;
  const value = input.trim().toLowerCase();
  if (!value) return { ok: false, message: 'Skriv inn e-postadressen din.' };
  if (value.length > MAX_LENGTH || /[\s\u0000-\u001f\u007f]/.test(value)) return invalid;
  const at = value.lastIndexOf('@');
  if (at < 1 || value.indexOf('@') !== at) return invalid;
  const local = value.slice(0, at);
  const domain = toAsciiDomain(value.slice(at + 1));
  if (!domain || local.length > MAX_LOCAL || !LOCAL_RE.test(local)) return invalid;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((label) => LABEL_RE.test(label))) return invalid;
  // Toppdomenet er aldri bare tall (det ville vært en IP-adresse) og har minst to tegn.
  const top = labels[labels.length - 1];
  if (top.length < 2 || /^\d+$/.test(top)) return invalid;
  const email = `${local}@${domain}`;
  if (email.length > MAX_LENGTH) return invalid;
  return { ok: true, email };
}

/** Normalisert adresse, eller ValidationError med en melding som kan vises. */
export function normalizeEmail(input, field = 'email') {
  const result = parseEmail(input);
  if (!result.ok) throw new ValidationError(field, result.message);
  return result.email;
}

export function isEmail(input) {
  return parseEmail(input).ok;
}

/** «kari.hansen@example.no» → «ka•••@example.no»: nok til å kjenne igjen, for lite til å misbruke. */
export function maskEmail(email) {
  const value = String(email ?? '');
  const at = value.lastIndexOf('@');
  // Brukes i loggen, også på tekst som ikke er kontrollert: linjeskift og andre
  // kontrolltegn skal aldri slippe gjennom og bli til en falsk logglinje.
  if (at < 1 || /[\s\p{Cc}]/u.test(value)) return '•••';
  return `${value.slice(0, Math.min(2, at))}•••${value.slice(at)}`;
}
