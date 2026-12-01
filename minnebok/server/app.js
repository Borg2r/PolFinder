// Setter sammen tjeneren: database, tjenester og ruter → én funksjon som svarer på
// HTTP-forespørsler. Alt som skal være likt for alle ruter skjer her, én gang:
// sikkerhetshoder, vern mot forfalskede forespørsler, innlogging, tilgang til
// familien, feilhåndtering og skriving av svaret.

import { createReadStream, mkdirSync } from 'node:fs';
import { pipeline } from 'node:stream';
import { isUuid } from '../shared/ids.js';
import { ValidationError } from '../shared/validate.js';
import { createSessions } from './auth/sessions.js';
import { openDb } from './db.js';
import { readBytes, readJson } from './http/body.js';
import { errorBody, forbidden, HttpError, json, notFound, unauthorized } from './http/respond.js';
import { createRouter, roleAtLeast, ROLES } from './http/router.js';
import { checkOrigin, clientIp, securityHeaders } from './http/security.js';
import { serveStatic } from './http/static.js';
import { createLimiter } from './limiter.js';
import { createLogger } from './log.js';
import { createMailBudget } from './mail/budget.js';
import { createMailProvider } from './mail/index.js';
import { createMediaStore } from './media-store.js';

import registerAuth from './routes/auth.js';
import registerBooks from './routes/books.js';
import registerChildren from './routes/children.js';
import registerEntries from './routes/entries.js';
import registerFamilies from './routes/families.js';
import registerMedia from './routes/media.js';

const MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * @param {object} config fra loadConfig()
 * @param {object} [overrides] for tester: { db, mail, clock, log }
 */
export function createApp(config, overrides = {}) {
  const clock = overrides.clock ?? Date.now;
  const log = overrides.log ?? createLogger(config);
  if (config.dbPath !== ':memory:') mkdirSync(config.dataDir, { recursive: true });
  const db = overrides.db ?? openDb(config.dbPath);

  /** Det rutene får å jobbe med. */
  const services = { config, db, clock, log, tasks: [] };
  services.limiter = createLimiter(services);
  services.mailBudget = createMailBudget(services);
  services.sessions = createSessions(services);
  services.media = createMediaStore(services);
  services.mail = overrides.mail ?? createMailProvider(services);
  /** Registrerer rydding som kjøres ved oppstart og deretter hver time. */
  services.onMaintenance = (task) => services.tasks.push(task);
  services.onMaintenance(() => services.sessions.purgeExpired());
  services.onMaintenance(() => services.limiter.purge());

  const router = createRouter();
  // For overvåking (Docker, lastbalanserer): svarer bare når databasen også svarer.
  router.get('/api/health', { access: 'public' }, () => {
    db.get('SELECT 1 AS ok');
    return json({ ok: true });
  });
  for (const register of [registerAuth, registerFamilies, registerChildren, registerEntries, registerMedia, registerBooks]) {
    register(router, services);
  }

  // ---------- Tilgang ----------

  function authorize(ctx, route) {
    if (route.access === 'public') return;
    const auth = services.sessions.authenticate(ctx.req);
    if (!auth) throw unauthorized();
    ctx.user = auth.user;
    ctx.session = auth.session;
    ctx.refreshCookie = auth.refreshCookie ?? null;
    if (!ROLES.includes(route.access)) return;

    // Ikke medlem og «finnes ikke» gir samme svar, så ingen kan prøve seg fram til
    // hvilke familier som finnes.
    const { fid } = ctx.params;
    const row = isUuid(fid)
      ? db.get(
          `SELECT f.id, f.name, f.created_at, m.role
             FROM memberships m JOIN families f ON f.id = m.family_id
            WHERE m.family_id = ? AND m.user_id = ?`,
          fid,
          auth.user.id,
        )
      : undefined;
    if (!row) throw notFound();
    if (!roleAtLeast(row.role, route.access)) {
      throw forbidden(
        route.access === 'owner'
          ? 'Bare eiere av minneboka kan gjøre dette.'
          : 'Du har lesetilgang og kan ikke gjøre endringer.',
      );
    }
    ctx.family = { id: row.id, name: row.name, createdAt: row.created_at };
    ctx.role = row.role;
  }

  // ---------- Forespørsler ----------

  async function respondApi(ctx) {
    // Først av alt: en fremmed nettside skal ikke engang få vite hvilke ruter som finnes.
    checkOrigin(ctx.req, config);
    const found = router.match(ctx.method === 'HEAD' ? 'GET' : ctx.method, ctx.path);
    if (!found) throw notFound();
    if (found.allowed) {
      throw new HttpError(405, 'method_not_allowed', 'Metoden støttes ikke her.', { headers: { allow: found.allowed.join(', ') } });
    }
    ctx.params = found.params;
    authorize(ctx, found.route);
    return found.route.handler(ctx);
  }

  function toErrorReply(error, ctx) {
    if (error instanceof HttpError) {
      return json(errorBody(error.code, error.message, error.extra), error.status, error.headers);
    }
    if (error instanceof ValidationError) {
      return json(errorBody('invalid', error.message, { field: error.field }), 400);
    }
    log.error(`${ctx.method} ${ctx.path}: ${error?.stack ?? error}`);
    return json(errorBody('internal', 'Noe gikk galt hos oss. Prøv igjen om litt.'), 500);
  }

  function write(ctx, reply) {
    const { req, res } = ctx;
    if (res.headersSent) return;
    const headers = { ...securityHeaders(config, ctx.isApi), ...reply.headers };
    // Innloggingen forlenges mens appen er i bruk. Ruter som selv setter kjeksen
    // (logg inn, logg ut) bestemmer over den.
    if (ctx.refreshCookie && !headers['set-cookie']) headers['set-cookie'] = ctx.refreshCookie;
    if (reply.filePath) {
      res.writeHead(reply.status, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      pipeline(createReadStream(reply.filePath), res, (error) => {
        if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') log.warn(`Avbrutt filsvar ${ctx.path}: ${error.message}`);
      });
      return;
    }
    const body = reply.body ?? null;
    if (body !== null) headers['content-length'] = String(Buffer.byteLength(body));
    res.writeHead(reply.status, headers);
    res.end(req.method === 'HEAD' ? undefined : (body ?? undefined));
  }

  async function handler(req, res) {
    const ctx = {
      req,
      res,
      method: req.method ?? 'GET',
      path: '/',
      query: new URLSearchParams(),
      params: {},
      isApi: false,
      user: null,
      session: null,
      refreshCookie: null,
      family: null,
      role: null,
      ip: clientIp(req, config),
      now: clock,
      readJson: (options) => readJson(req, options),
      readBytes: (options) => readBytes(req, options),
    };
    let reply;
    try {
      let url;
      try {
        url = new URL(req.url ?? '/', 'http://localhost');
        ctx.path = decodeURI(url.pathname);
      } catch {
        throw new HttpError(400, 'invalid', 'Ugyldig adresse.');
      }
      ctx.query = url.searchParams;
      ctx.isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');

      if (ctx.isApi) {
        // Rutene matches mot den rå stien: parametre dekodes hver for seg i ruteren.
        ctx.path = url.pathname;
        reply = await respondApi(ctx);
      } else if (ctx.method === 'GET' || ctx.method === 'HEAD') {
        reply = (await serveStatic(ctx.path, req.headers)) ?? {
          status: 404,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
          body: 'Fant ikke siden.',
        };
      } else {
        throw new HttpError(405, 'method_not_allowed', 'Metoden støttes ikke her.', { headers: { allow: 'GET, HEAD' } });
      }
      if (!reply) throw new Error(`Ruta ${ctx.method} ${ctx.path} returnerte ikke noe svar`);
    } catch (error) {
      reply = toErrorReply(error, ctx);
      // Kan vi ikke lese ferdig det klienten sender (for stort, avbrutt), stenger vi
      // forbindelsen etter svaret i stedet for å ta imot resten.
      if (!req.complete) reply.headers = { ...reply.headers, connection: 'close' };
    }
    write(ctx, reply);
  }

  // ---------- Rydding ----------

  function runMaintenance() {
    for (const task of services.tasks) {
      try {
        const result = task();
        if (result && typeof result.catch === 'function') result.catch((error) => log.error(`Rydding feilet: ${error?.stack ?? error}`));
      } catch (error) {
        log.error(`Rydding feilet: ${error?.stack ?? error}`);
      }
    }
  }
  let timer = null;

  return {
    handler,
    services,
    runMaintenance,
    /** Starter den faste ryddingen (ikke i tester, som kaller runMaintenance selv). */
    startMaintenance() {
      runMaintenance();
      timer = setInterval(runMaintenance, MAINTENANCE_INTERVAL_MS);
      timer.unref();
    },
    close() {
      if (timer) clearInterval(timer);
      if (!overrides.db) db.close();
    },
  };
}
