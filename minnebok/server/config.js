// Oppsett fra miljøvariabler. Alt leses og kontrolleres ved oppstart, så en skrivefeil
// stopper tjeneren med en forståelig melding i stedet for å gi rare feil senere.
// Variablene er beskrevet i .env.example og README.

import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export class ConfigError extends Error {}

function integer(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} må være et heltall mellom ${min} og ${max} (fikk «${raw}»).`);
  }
  return value;
}

function choice(env, name, allowed, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!allowed.includes(raw)) throw new ConfigError(`${name} må være en av: ${allowed.join(', ')} (fikk «${raw}»).`);
  return raw;
}

function list(env, name) {
  return String(env[name] ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

// Hemmeligheten som engangskodene signeres med. Kan gis i SECRET; ellers lages den
// én gang og legges ved siden av databasen, så den overlever omstarter.
function loadSecret(env, dataDir, inMemory) {
  if (env.SECRET) {
    if (env.SECRET.length < 32) throw new ConfigError('SECRET må være minst 32 tegn.');
    return env.SECRET;
  }
  if (inMemory) return randomBytes(32).toString('base64url');
  const path = join(dataDir, 'secret');
  if (existsSync(path)) return readFileSync(path, 'utf8').trim();
  mkdirSync(dataDir, { recursive: true });
  const secret = randomBytes(32).toString('base64url');
  writeFileSync(path, `${secret}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return secret;
}

/**
 * @param {Record<string, string|undefined>} env
 * @returns {object} ferdig kontrollert oppsett
 */
export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const port = integer(env, 'PORT', 8787, { max: 65535 });
  const host = env.HOST || (production ? '0.0.0.0' : '127.0.0.1');

  let publicUrl;
  try {
    publicUrl = new URL(env.PUBLIC_URL || `http://localhost:${port}`);
  } catch {
    throw new ConfigError(`PUBLIC_URL er ikke en gyldig adresse (fikk «${env.PUBLIC_URL}»).`);
  }
  if (!['http:', 'https:'].includes(publicUrl.protocol)) throw new ConfigError('PUBLIC_URL må begynne med http:// eller https://.');
  if (publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash) {
    throw new ConfigError('PUBLIC_URL må være bare adressen til nettstedet, uten sti (f.eks. https://minnebok.example.no).');
  }
  const secure = publicUrl.protocol === 'https:';
  if (production && !secure && !['localhost', '127.0.0.1'].includes(publicUrl.hostname)) {
    throw new ConfigError('PUBLIC_URL må være https i produksjon: innlogging og bilder skal ikke gå ukryptert.');
  }

  const inMemory = env.DATA_DIR === ':memory:';
  const dataDir = inMemory ? ':memory:' : resolve(env.DATA_DIR || 'data');

  const smsProvider = choice(env, 'SMS_PROVIDER', ['console', 'twilio', 'sveve'], 'console');
  if (production && smsProvider === 'console') {
    throw new ConfigError('SMS_PROVIDER=console skriver kodene i loggen og kan ikke brukes i produksjon. Velg twilio eller sveve.');
  }
  // Utviklingsmodus viser koden i nettleseren. Aldri i produksjon, og bare når ingen SMS sendes.
  const dev = !production && env.MINNEBOK_DEV === '1';
  if (production && env.MINNEBOK_DEV === '1') {
    throw new ConfigError('MINNEBOK_DEV=1 kan ikke kombineres med NODE_ENV=production.');
  }

  const countryCodes = list(env, 'ALLOWED_COUNTRY_CODES');
  for (const code of countryCodes) {
    if (!/^\+[1-9]\d{0,3}$/.test(code)) throw new ConfigError(`ALLOWED_COUNTRY_CODES: «${code}» er ikke en landskode (f.eks. +47).`);
  }

  return {
    production,
    dev,
    port,
    host,
    /** Adressen brukerne når appen på, uten skråstrek til slutt. Brukes i SMS-er og til å kjenne igjen egne forespørsler. */
    origin: publicUrl.origin,
    hostname: publicUrl.hostname,
    secure,
    dataDir,
    dbPath: inMemory ? ':memory:' : join(dataDir, 'minnebok.db'),
    mediaDir: inMemory ? null : join(dataDir, 'media'),
    secret: loadSecret(env, dataDir, inMemory),
    /** Antall proxyer vi står bak (0 = ingen, stol ikke på X-Forwarded-For). */
    trustProxy: integer(env, 'TRUST_PROXY', 0, { max: 5 }),
    logLevel: choice(env, 'LOG_LEVEL', ['silent', 'error', 'warn', 'info'], 'info'),

    /** invite: bare eiere (OWNER_PHONES), eksisterende brukere og inviterte numre får kode. open: alle. */
    signupMode: choice(env, 'SIGNUP_MODE', ['invite', 'open'], 'invite'),
    /** Rå verdier – normaliseres til E.164 av innloggingsmodulen. */
    ownerPhones: list(env, 'OWNER_PHONES'),
    allowedCountryCodes: countryCodes.length ? countryCodes : ['+47'],

    sms: {
      provider: smsProvider,
      /** Høyst så mange SMS i døgnet totalt – en nødbrems mot misbruk som koster penger. */
      dailyCap: integer(env, 'SMS_DAILY_CAP', 200, { min: 1 }),
      twilio: {
        accountSid: env.TWILIO_ACCOUNT_SID ?? '',
        authToken: env.TWILIO_AUTH_TOKEN ?? '',
        apiKeySid: env.TWILIO_API_KEY_SID ?? '',
        apiKeySecret: env.TWILIO_API_KEY_SECRET ?? '',
        from: env.TWILIO_FROM ?? '',
        messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID ?? '',
      },
      sveve: {
        user: env.SVEVE_USER ?? '',
        password: env.SVEVE_PASSWORD ?? '',
        from: env.SVEVE_FROM ?? 'Minnebok',
      },
    },

    limits: {
      /** Største samlede bildelagring per familie. */
      familyQuotaBytes: integer(env, 'FAMILY_QUOTA_MB', 20_000, { min: 1 }) * 1024 * 1024,
    },
  };
}
