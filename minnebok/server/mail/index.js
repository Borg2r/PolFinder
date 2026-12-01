// E-post ut av Minneboka: engangskoder og invitasjoner. Hvilken leverandør som brukes,
// bestemmes av MAIL_PROVIDER. Alle har samme form:
//
//   { name, async send({ to, subject, text, html }) → { providerId }, async verify?() }
//
// Feil kastes som MailError. Det som er felles for leverandørene ligger her: feiltypen,
// kontrollen av det som skal sendes, og tolkingen av avsenderen i MAIL_FROM.
//
// (console.js, smtp.js og resend.js henter fellesdelene herfra, og denne fila henter dem.
// Sirkelen er trygg så lenge ingen av filene bruker de andres ting før alle er lastet –
// altså bare inne i funksjoner, aldri på toppnivå.)

import { ConfigError } from '../config.js';
import { parseEmail } from '../../shared/email.js';
import { createConsoleProvider } from './console.js';
import { createResendProvider } from './resend.js';
import { createSmtpProvider } from './smtp.js';

export class MailError extends Error {
  /**
   * @param {string} message norsk tekst til loggen. Inneholder aldri passord, API-nøkler
   *   eller hele mottakeradresser.
   * @param {{ temporary?: boolean }} [details] temporary: true når den samme e-posten kan
   *   gå gjennom om litt (nettverk, tidsavbrudd, 4xx). false: noe må rettes først
   *   (adresse, passord, oppsett, 5xx).
   */
  constructor(message, { temporary = false } = {}) {
    super(message);
    this.name = 'MailError';
    this.temporary = temporary === true;
  }
}

// Kontrolltegn (C0, DEL, C1) og Unicode-linjeskift. Ingen av dem hører hjemme i et
// hodefelt eller på en logglinje.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const CONTROL_ALL = new RegExp(CONTROL.source, 'g');
const MAX_SUBJECT = 200;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_SENDER_NAME = 100;

export function hasControlChars(value) {
  return CONTROL.test(value);
}

/**
 * Tekst fra en fremmed tjener (eller fra oppsettet) på vei inn i en feilmelding:
 * hemmeligheter og adresser byttes ut, kontrolltegn fjernes (ingen falske logglinjer),
 * og lengden begrenses.
 * @param {unknown} text
 * @param {Array<[string, string]>} [replacements] [det som skal bort, det som settes inn]
 */
export function safeText(text, replacements = [], max = 300) {
  let value = String(text ?? '');
  // Lengst først, så det ikke blir stående igjen en rest av noe som overlapper.
  for (const [needle, replacement] of [...replacements].sort((a, b) => b[0].length - a[0].length)) {
    if (needle) value = value.split(needle).join(replacement);
  }
  value = value.replace(CONTROL_ALL, ' ').replace(/ {2,}/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * Kontrollen alle leverandører gjør før noe sendes. Mottakeren må være en ren
 * e-postadresse, og emnet kan ikke inneholde linjeskift eller andre kontrolltegn: slik
 * kan ingenting som kommer utenfra bli til et ekstra hodefelt, en ekstra mottaker eller
 * en SMTP-kommando. Ugyldig innhold avvises – det «vaskes» ikke, for en e-post som må
 * vaskes er det noe galt med.
 * @returns {{ to: string, subject: string, text: string, html: string | undefined }}
 *   `to` er adressen i normalisert form
 */
export function checkMessage(message) {
  const { to, subject, text, html } = message ?? {};
  const invalid = (what) => new MailError(`E-posten ble ikke sendt: ${what}.`);
  const recipient = parseEmail(to);
  if (!recipient.ok) throw invalid('mottakeren er ikke en gyldig e-postadresse');
  if (typeof subject !== 'string' || subject.trim() === '') throw invalid('emnet mangler');
  // Telt i hele tegn, som navnene: 60 ballonger er 60 tegn, ikke 120.
  if ([...subject].length > MAX_SUBJECT) throw invalid('emnet er for langt');
  if (hasControlChars(subject) || !subject.isWellFormed()) throw invalid('emnet inneholder linjeskift eller kontrolltegn');
  if (typeof text !== 'string' || text === '') throw invalid('teksten mangler');
  if (html !== undefined && (typeof html !== 'string' || html === '')) throw invalid('HTML-teksten er ikke tekst');
  if (Buffer.byteLength(text) > MAX_BODY_BYTES || Buffer.byteLength(html ?? '') > MAX_BODY_BYTES) throw invalid('innholdet er for langt');
  return { to: recipient.email, subject, text, html };
}

/**
 * Avsenderen i MAIL_FROM: «Minnebok <minnebok@example.no>» eller bare adressen.
 * @returns {{ name: string, address: string }}
 */
export function parseSender(raw) {
  const value = String(raw ?? '').trim();
  if (!value) {
    throw new ConfigError('MAIL_FROM mangler. Oppgi avsenderen av e-postene, f.eks. MAIL_FROM="Minnebok <minnebok@example.no>".');
  }
  const bracketed = /^([^<>]*)<([^<>]*)>$/.exec(value);
  const address = parseEmail(bracketed ? bracketed[2] : value);
  let name = bracketed ? bracketed[1].trim() : '';
  // «"Minne, bok" <…>»: anførselstegnene er skrivemåte, ikke en del av navnet.
  if (name.length >= 2 && name.startsWith('"') && name.endsWith('"')) name = name.slice(1, -1).replace(/\\(["\\])/g, '$1').trim();
  if (!address.ok || hasControlChars(value) || !name.isWellFormed() || name.length > MAX_SENDER_NAME) {
    throw new ConfigError(
      `MAIL_FROM er ikke en gyldig avsender (fikk «${safeText(value, [], 120)}»). Skriv navn og adresse slik: Minnebok <minnebok@example.no>.`,
    );
  }
  return { name, address: address.email };
}

/**
 * Lager leverandøren oppsettet ber om. Oppsettet kontrolleres her, ved oppstart: mangler
 * noe, kastes ConfigError med en melding som sier hva.
 * @param {{ config: object, log: object, clock?: () => number }} services
 * @param {object} [overrides] for tester: { fetch, tls, lookup, timeoutMs }
 */
export function createMailProvider(services, overrides = {}) {
  const { provider } = services.config.mail;
  if (provider === 'smtp') return createSmtpProvider(services, overrides);
  if (provider === 'resend') return createResendProvider(services, overrides);
  if (provider === 'console') return createConsoleProvider(services);
  throw new ConfigError(`MAIL_PROVIDER må være en av: console, smtp, resend (fikk «${safeText(provider, [], 40)}»).`);
}
