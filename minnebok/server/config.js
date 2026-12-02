// Oppsett fra miljøvariabler. Alt leses og kontrolleres ved oppstart, så en skrivefeil
// stopper tjeneren med en forståelig melding i stedet for å gi rare feil senere.
// Variablene er beskrevet i .env.example og README.

import { randomBytes } from 'node:crypto';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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

const DISK_PROBLEMS = {
  EACCES: 'tjeneren har ikke lov til å skrive der',
  EPERM: 'tjeneren har ikke lov til å skrive der',
  EEXIST: 'det finnes en fil med det navnet, ikke en mappe',
  ENOTDIR: 'en del av stien er en fil, ikke en mappe',
  EISDIR: 'det ligger en mappe der en fil skulle vært',
  EROFS: 'disken er skrivebeskyttet',
  ENOSPC: 'disken er full',
};

/** Feil fra disken blir til en melding som sier hva som er galt og hva som kan gjøres. */
function dataDirError(dataDir, error) {
  const reason = DISK_PROBLEMS[error?.code] ?? String(error?.code ?? error?.message ?? error);
  return new ConfigError(
    `DATA_DIR (${dataDir}) kan ikke brukes: ${reason}. Velg en mappe tjeneren kan skrive til ` +
      '(i Docker er det volumet /data, ellers f.eks. ./data).',
  );
}

// Mappa kontrolleres før noe annet skjer. Ellers ville det første forsøket på å lage
// hemmeligheten eller databasen stoppe tjeneren med en rå feilmelding fra Node.
function prepareDataDir(dataDir) {
  try {
    mkdirSync(dataDir, { recursive: true });
    accessSync(dataDir, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch (error) {
    throw dataDirError(dataDir, error);
  }
}

// Hemmeligheten som engangskodene signeres med. Kan gis i SECRET; ellers lages den
// én gang og legges ved siden av databasen, så den overlever omstarter.
//
// Fila skrives først under et annet navn og flyttes på plass når den er hel: en full
// disk midt i skrivingen skal ikke etterlate en tom «secret» som brukes ved neste
// oppstart. En tom eller avkortet fil godtas heller ikke – da ville kodene vært signert
// med en nøkkel hvem som helst kan gjette.
function loadSecret(env, dataDir, inMemory) {
  if (env.SECRET) {
    if (env.SECRET.length < 32) throw new ConfigError('SECRET må være minst 32 tegn.');
    return env.SECRET;
  }
  if (inMemory) return randomBytes(32).toString('base64url');
  const path = join(dataDir, 'secret');
  const partial = `${path}.ny`;
  try {
    if (existsSync(path)) {
      const stored = readFileSync(path, 'utf8').trim();
      if (stored.length < 32) {
        throw new ConfigError(
          `Hemmeligheten i ${path} er tom eller for kort. Slett fila, så lages en ny ved neste oppstart ` +
            '(engangskoder som allerede er sendt, slutter da å virke).',
        );
      }
      return stored;
    }
    const secret = randomBytes(32).toString('base64url');
    writeFileSync(partial, `${secret}\n`, { mode: 0o600 });
    chmodSync(partial, 0o600);
    renameSync(partial, path);
    return secret;
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    rmSync(partial, { force: true });
    throw dataDirError(dataDir, error);
  }
}

/** DATA_DIR slik tjeneren tolker den: «:memory:» (bare i tester) eller en hel sti. */
export function dataDirOf(env) {
  return env.DATA_DIR === ':memory:' ? ':memory:' : resolve(env.DATA_DIR || 'data');
}

/**
 * @param {Record<string, string|undefined>} env
 * @returns {object} ferdig kontrollert oppsett
 */
export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const port = integer(env, 'PORT', 8787, { max: 65535 });
  const host = env.HOST || (production ? '0.0.0.0' : '127.0.0.1');

  // På Fly.io har appen alltid adressen https://<appnavn>.fly.dev, og Fly oppgir appnavnet
  // i FLY_APP_NAME. Da trengs PUBLIC_URL først når du tar i bruk et eget domene.
  let rawPublicUrl = env.PUBLIC_URL;
  let originFrom = rawPublicUrl ? 'PUBLIC_URL' : null;
  if (production && !rawPublicUrl && env.FLY_APP_NAME) {
    // Fly tillater bare små bokstaver, tall og bindestrek. Noe annet her er ikke et appnavn,
    // og skal ikke bli en del av adressen i e-postene.
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(env.FLY_APP_NAME)) {
      throw new ConfigError(`FLY_APP_NAME ser ikke ut som et appnavn fra Fly (fikk «${env.FLY_APP_NAME}»). Sett PUBLIC_URL.`);
    }
    rawPublicUrl = `https://${env.FLY_APP_NAME}.fly.dev`;
    originFrom = 'FLY_APP_NAME';
  }

  // Uten PUBLIC_URL ville e-postene lenke til localhost, kjeksen mistet Secure, og eldre
  // nettlesere som bare sender Origin, ville fått alle endringer avvist. Det skal ikke skje
  // fordi en linje falt ut av .env.
  if (production && !rawPublicUrl) {
    throw new ConfigError('PUBLIC_URL må settes i produksjon, til adressen familien bruker (f.eks. https://minnebok.example.no).');
  }
  let publicUrl;
  try {
    publicUrl = new URL(rawPublicUrl || `http://localhost:${port}`);
  } catch {
    throw new ConfigError(`PUBLIC_URL er ikke en gyldig adresse (fikk «${rawPublicUrl}»).`);
  }
  if (!['http:', 'https:'].includes(publicUrl.protocol)) throw new ConfigError('PUBLIC_URL må begynne med http:// eller https://.');
  if (publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash) {
    throw new ConfigError('PUBLIC_URL må være bare adressen til nettstedet, uten sti (f.eks. https://minnebok.example.no).');
  }
  const secure = publicUrl.protocol === 'https:';
  if (production && !secure && !['localhost', '127.0.0.1'].includes(publicUrl.hostname)) {
    throw new ConfigError('PUBLIC_URL må være https i produksjon: innlogging og bilder skal ikke gå ukryptert.');
  }

  const dataDir = dataDirOf(env);
  const inMemory = dataDir === ':memory:';
  if (!inMemory) prepareDataDir(dataDir);

  const mailProvider = choice(env, 'MAIL_PROVIDER', ['console', 'smtp', 'resend'], 'console');
  if (production && mailProvider === 'console') {
    throw new ConfigError('MAIL_PROVIDER=console skriver kodene i loggen og kan ikke brukes i produksjon. Velg smtp eller resend.');
  }
  // Utviklingsmodus viser koden i nettleseren. Aldri i produksjon.
  const dev = !production && env.MINNEBOK_DEV === '1';
  if (production && env.MINNEBOK_DEV === '1') {
    throw new ConfigError('MINNEBOK_DEV=1 kan ikke kombineres med NODE_ENV=production.');
  }

  return {
    production,
    dev,
    port,
    host,
    /** Adressen brukerne når appen på, uten skråstrek til slutt. Brukes i e-poster og til å kjenne igjen egne forespørsler. */
    origin: publicUrl.origin,
    /** Hvor adressen kom fra: 'PUBLIC_URL', 'FLY_APP_NAME', eller null (localhost under utvikling). */
    originFrom,
    hostname: publicUrl.hostname,
    secure,
    dataDir,
    dbPath: inMemory ? ':memory:' : join(dataDir, 'minnebok.db'),
    mediaDir: inMemory ? null : join(dataDir, 'media'),
    secret: loadSecret(env, dataDir, inMemory),
    /** Antall proxyer vi står bak (0 = ingen, stol ikke på X-Forwarded-For). */
    trustProxy: integer(env, 'TRUST_PROXY', 0, { max: 5 }),
    logLevel: choice(env, 'LOG_LEVEL', ['silent', 'error', 'warn', 'info'], 'info'),

    /**
     * invite: bare eiere (OWNER_EMAILS), eksisterende brukere og inviterte adresser får kode. open: alle.
     * I utviklingsmodus er standarden open, så «npm run dev» virker uten oppsett. Tjeneren
     * lytter da bare på denne maskinen.
     */
    signupMode: choice(env, 'SIGNUP_MODE', ['invite', 'open'], dev ? 'open' : 'invite'),
    /** Rå verdier – normaliseres av innloggingsmodulen. */
    ownerEmails: list(env, 'OWNER_EMAILS'),

    mail: {
      provider: mailProvider,
      /** Avsender, f.eks. «Minnebok <minnebok@example.no>». Må være en adresse leverandøren lar oss sende fra. */
      from: env.MAIL_FROM ?? '',
      /** Høyst så mange e-poster i døgnet totalt – en nødbrems mot misbruk. */
      dailyCap: integer(env, 'MAIL_DAILY_CAP', 500, { min: 1 }),
      smtp: {
        host: env.SMTP_HOST ?? '',
        port: integer(env, 'SMTP_PORT', 587, { min: 1, max: 65535 }),
        /** true = kryptert fra første byte (port 465). Ellers oppgraderes forbindelsen med STARTTLS. */
        secure: choice(env, 'SMTP_SECURE', ['true', 'false'], 'false') === 'true',
        user: env.SMTP_USER ?? '',
        password: env.SMTP_PASSWORD ?? '',
      },
      resend: {
        apiKey: env.RESEND_API_KEY ?? '',
      },
    },

    limits: {
      /** Største samlede bildelagring per familie. */
      familyQuotaBytes: integer(env, 'FAMILY_QUOTA_MB', 20_000, { min: 1 }) * 1024 * 1024,
    },
  };
}
