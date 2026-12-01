// Leverandøren «resend»: sender e-post gjennom Resend sitt API over HTTPS. For verter som
// sperrer de utgående SMTP-portene. Ett kall per e-post:
//
//   POST https://api.resend.com/emails
//   Authorization: Bearer <RESEND_API_KEY>
//   { from, to, subject, text, html }  →  { id }
//
// API-et krever også et User-Agent-hode (ellers 403), så det settes uttrykkelig.

import { ConfigError } from '../config.js';
import { maskEmail } from '../../shared/email.js';
import { checkMessage, MailError, parseSender, safeText } from './index.js';

const ENDPOINT = 'https://api.resend.com/emails';
const TIMEOUT_MS = 15_000;
const USER_AGENT = 'minnebok/0.1';

/** «Navn <adresse>» slik API-et vil ha avsenderen. */
function formatSender({ name, address }) {
  if (!name) return address;
  const plain = /^[\p{L}\p{N} ._-]+$/u.test(name);
  return `${plain ? name : `"${name.replace(/["\\]/g, '\\$&')}"`} <${address}>`;
}

/**
 * @param {{ config: object }} services
 * @param {{ fetch?: typeof fetch, timeoutMs?: number }} [overrides] for tester
 */
export function createResendProvider({ config }, overrides = {}) {
  const apiKey = config.mail.resend.apiKey;
  if (!apiKey) {
    throw new ConfigError('RESEND_API_KEY mangler. Med MAIL_PROVIDER=resend må du oppgi API-nøkkelen fra resend.com/api-keys.');
  }
  // Nøkkelen settes inn i et HTTP-hode. Luft eller linjeskift der betyr at noe er limt inn feil.
  if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new ConfigError('RESEND_API_KEY inneholder mellomrom, linjeskift eller andre ugyldige tegn.');
  const from = formatSender(parseSender(config.mail.from));
  const doFetch = overrides.fetch ?? globalThis.fetch;
  const timeoutMs = overrides.timeoutMs ?? TIMEOUT_MS;

  return {
    name: 'resend',
    async send(message) {
      const { to, subject, text, html } = checkMessage(message);
      // Svar fra API-et kan sitere både nøkkelen og mottakeren. Ingen av delene skal i loggen.
      const clean = (value) => safeText(value, [[apiKey, '***'], [to, maskEmail(to)]]);

      // Egen klokke i stedet for AbortSignal.timeout(): den holder ikke prosessen i live, så
      // et kall som henger kunne ellers bli stående uten noen gang å gi feil.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new DOMException('Tidsavbrudd', 'TimeoutError')), timeoutMs);
      let response;
      let raw;
      try {
        response = await doFetch(ENDPOINT, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            'user-agent': USER_AGENT,
          },
          body: JSON.stringify({ from, to: [to], subject, text, html }),
          // API-et skal aldri sende oss videre. Gjør det det likevel, følger ikke nøkkelen med.
          redirect: 'error',
          signal: controller.signal,
        });
        raw = await response.text();
      } catch (error) {
        const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        const reason = timedOut
          ? `svarte ikke innen ${timeoutMs / 1000} s`
          : `fikk ikke kontakt (${clean(error?.cause?.code ?? error?.message ?? error)})`;
        throw new MailError(`Resend: ${reason}.`, { temporary: true });
      } finally {
        clearTimeout(timer);
      }

      let body = null;
      try {
        body = JSON.parse(raw);
      } catch {
        // Ikke JSON (f.eks. en feilside fra en mellomtjener). Statusen forteller nok.
      }
      if (response.ok) return { providerId: typeof body?.id === 'string' ? body.id : null };

      // Feil kommer som { statusCode, name, message }. 429 (for fort, eller kvoten er brukt
      // opp) og 5xx kan gå over av seg selv. Resten må rettes: nøkkel, avsenderdomene, adresse.
      const detail = clean(`${body?.name ?? ''} ${body?.message ?? ''}`) || 'uten forklaring';
      throw new MailError(`Resend avviste e-posten (HTTP ${response.status}: ${detail}).`, {
        temporary: response.status === 429 || response.status >= 500,
      });
    },
  };
}
