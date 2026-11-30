// Logg til terminalen. Aldri koder, kjekser eller hele e-postadresser her – se maskEmail.

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3 };

export function createLogger(config) {
  const level = LEVELS[config.logLevel] ?? LEVELS.info;
  const line = (label, message) => `${new Date().toISOString()} ${label} ${message}`;
  return {
    info: (message) => level >= LEVELS.info && console.log(line('INFO ', message)),
    warn: (message) => level >= LEVELS.warn && console.warn(line('ADVAR', message)),
    error: (message) => level >= LEVELS.error && console.error(line('FEIL ', message)),
  };
}

// Maskeringen deles med API-et, som viser maskerte adresser til andre enn eiere.
export { maskEmail } from '../shared/email.js';
