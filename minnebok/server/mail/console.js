// Leverandøren for utvikling: «sender» e-posten ved å skrive den i loggen, så
// engangskoden kan leses i terminalen. Oppsettet nekter å bruke den i produksjon – der
// ville kodene blitt liggende i loggen.

import { checkMessage } from './index.js';

export function createConsoleProvider({ log }) {
  return {
    name: 'console',
    async send(message) {
      const { to, subject, text } = checkMessage(message);
      const body = text.replace(/^/gm, '  | ');
      log.info(`E-post (skrives bare her, MAIL_PROVIDER=console)\n  Til:  ${to}\n  Emne: ${subject}\n${body}`);
      return { providerId: null };
    },
  };
}
