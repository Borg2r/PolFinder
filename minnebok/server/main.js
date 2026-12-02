#!/usr/bin/env node
// Starter Minnebok:  npm start  →  http://localhost:8787
// Oppsettet leses fra miljøvariabler, se .env.example.

import { createServer } from 'node:http';
import { createApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createLogger } from './log.js';
import { restoreIfRequested } from './restore.js';
import { dropRoot } from './run-as.js';

// .env leses her og ikke med --env-file-if-exists: Nodes klokke-modus (npm run dev) krasjer
// når fila det får beskjed om, ikke finnes. Variabler som alt er satt, vinner over fila.
try {
  process.loadEnvFile('.env');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

let config;
let app;
let runAs;
try {
  // Før noe annet: startet som root (Docker-bildet), gis datamappa til en vanlig bruker, og
  // resten kjører som den. Se run-as.js.
  runAs = dropRoot(process.env, { log: createLogger({ logLevel: process.env.LOG_LEVEL }) });
  config = loadConfig();
  // En sikkerhetskopi lagt i DATA_DIR som gjenopprett.db tas i bruk før databasen åpnes.
  restoreIfRequested(config, { log: createLogger(config) });
  // E-postoppsettet kontrolleres når leverandøren lages, og kan også stoppe oppstarten.
  app = createApp(config);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`Minnebok kan ikke starte: ${error.message}`);
  process.exit(1);
}

const { log } = app.services;
const server = createServer(app.handler);
// Et bilde på flere megabyte kan ta tid på dårlig mobilnett, men ingen forespørsel får
// stå åpen i det uendelige.
server.requestTimeout = 5 * 60 * 1000;
server.headersTimeout = 30 * 1000;
server.keepAliveTimeout = 65 * 1000;

server.listen(config.port, config.host, () => {
  log.info(`Minnebok kjører på ${config.origin} (lytter på ${config.host}:${config.port})`);
  log.info(`Data: ${config.dataDir} – e-post: ${config.mail.provider} – påmelding: ${config.signupMode}`);
  if (runAs) log.info(`Kjører som ${runAs.name} (uid ${runAs.uid}), ikke root`);
  else if (process.getuid?.() === 0) log.warn('Tjeneren kjører som root. Sett RUN_AS til en vanlig bruker (Docker-bildet bruker node).');
  if (config.originFrom === 'FLY_APP_NAME') {
    log.info(`PUBLIC_URL er ikke satt, så adressen er hentet fra Fly: ${config.origin}. Sett PUBLIC_URL hvis du tar i bruk et eget domene.`);
  }
  if (config.dev) log.warn('Utviklingsmodus: engangskoden vises i nettleseren. Ikke bruk dette på nett.');
  checkMail();
});
app.startMaintenance();

// Prøver e-postoppsettet med en gang (koble til, kryptere, logge inn), så feil passord
// eller en sperret port oppdages nå og ikke av den første som prøver å logge inn.
// Tjeneren starter likevel: e-posttjeneren kan være nede bare akkurat nå.
async function checkMail() {
  const { mail } = app.services;
  if (!mail.verify) return;
  try {
    await mail.verify();
    log.info(`E-post: forbindelsen til ${config.mail.provider}-tjeneren virker.`);
  } catch (error) {
    log.warn(`E-postoppsettet virker ikke: ${error?.message ?? error}`);
    log.warn('Ingen får engangskode, og dermed kan ingen logge inn, før dette er rettet. Se MAIL_* og SMTP_* i .env.example.');
  }
}

function shutdown(signal) {
  log.info(`${signal}: avslutter`);
  server.close(() => {
    app.close();
    process.exit(0);
  });
  // Åpne forbindelser som ikke gir seg, får ikke holde oss igjen.
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
