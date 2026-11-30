// Logg til terminalen. Aldri koder, kjekser eller hele telefonnumre her – se maskPhone.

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

/** «+4791234567» → «+47•••••567»: nok til å kjenne igjen, for lite til å misbruke. */
export function maskPhone(phone) {
  const value = String(phone ?? '');
  if (value.length < 7) return '•••';
  return `${value.slice(0, 3)}${'•'.repeat(value.length - 6)}${value.slice(-3)}`;
}
