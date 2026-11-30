#!/usr/bin/env node
// Starter Minnebok:  npm start  →  http://localhost:8787
// Oppsettet leses fra miljøvariabler, se .env.example.

import { createServer } from 'node:http';
import { createApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';

let config;
try {
  config = loadConfig();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`Minnebok kan ikke starte: ${error.message}`);
  process.exit(1);
}

const app = createApp(config);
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
});
app.startMaintenance();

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
