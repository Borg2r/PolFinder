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

/** «kari.hansen@example.no» → «ka•••@example.no»: nok til å kjenne igjen, for lite til å misbruke. */
export function maskEmail(email) {
  const value = String(email ?? '');
  const at = value.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${value.slice(0, Math.min(2, at))}•••${value.slice(at)}`;
}
