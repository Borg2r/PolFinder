#!/usr/bin/env node
// Starter Minnebok:  npm start  →  http://localhost:8787
// Oppsettet leses fra miljøvariabler, se .env.example.

import { createServer } from 'node:http';
import { createApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';

// .env leses her og ikke med --env-file-if-exists: Nodes klokke-modus (npm run dev) krasjer
// når fila det får beskjed om, ikke finnes. Variabler som alt er satt, vinner over fila.
try {
  process.loadEnvFile('.env');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

let config;
let app;
try {
  config = loadConfig();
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
