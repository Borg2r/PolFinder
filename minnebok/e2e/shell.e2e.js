// Skallet: appen starter uten feil, alle skjermer lar seg åpne, og navigasjonen virker
// på mobil og PC.

import { createServer, request as httpRequest } from 'node:http';
import { DESKTOP, MOBILE } from './helpers.js';

/**
 * En mellomtjener foran testtjeneren. Med den kan testen late som det kommer en ny utgave
 * av appen (sw.js får en annen BUILD), og la nettet svikte for utvalgte filer – uten å
 * røre filene i web/. Arbeideren kjører her som i Safari 15 (iOS 15), som appen skal virke
 * i: uten AbortSignal.timeout og AbortSignal.any.
 *   control.build: ny utgave i sw.js (null: som tjeneren sender den)
 *   control.mark: en kommentar som legges til siden og alle modulene (utenom sw.js), som
 *                 om filene var byttet ut – eller null
 *   control.fail(path): 'drop' (forbindelsen brytes), 'stall' (svaret kommer aldri),
 *                       et statustall, eller null
 */
async function startProxy(target) {
  const upstream = new URL(target);
  const control = { build: null, mark: null, fail: null };
  const server = createServer((req, res) => {
    const path = new URL(req.url, upstream).pathname;
    const failure = control.fail?.(path) ?? null;
    if (failure === 'drop') {
      req.socket.destroy();
      return;
    }
    if (failure === 'stall') return; // forbindelsen står åpen til mellomtjeneren stenges
    if (typeof failure === 'number') {
      res.writeHead(failure, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Finnes ikke her.\n'.repeat(4000));
      return;
    }
    const worker = path === '/sw.js';
    const mark = control.mark !== null && (path === '/' || (path.endsWith('.js') && !worker));
    const rewrite = worker || mark;
    const headers = { ...req.headers, host: upstream.host };
    if (rewrite) {
      delete headers['if-none-match'];
      delete headers['if-modified-since'];
    }
    const forward = httpRequest({ hostname: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers }, (answer) => {
      if (!rewrite) {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
        return;
      }
      const chunks = [];
      answer.on('data', (chunk) => chunks.push(chunk));
      answer.on('end', () => {
        let text = Buffer.concat(chunks).toString('utf8');
        if (worker) text = `delete AbortSignal.timeout;\ndelete AbortSignal.any;\n${text}`;
        if (worker && control.build !== null) text = text.replace(/const BUILD = '[^']*';/, `const BUILD = '${control.build}';`);
        if (mark) text += path === '/' ? `\n<!-- ${control.mark} -->\n` : `\n// ${control.mark}\n`;
        const body = Buffer.from(text);
        const { 'content-length': _length, etag: _etag, ...rest } = answer.headers;
        res.writeHead(answer.statusCode, { ...rest, 'content-length': String(body.length) });
        res.end(body);
      });
    });
    forward.on('error', () => res.destroy());
    req.pipe(forward);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    control,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

/** Lagrene til tjenestearbeideren: navn → antall filer. */
const cacheSizes = (page) =>
  page.evaluate(async () => {
    const sizes = {};
    for (const name of await caches.keys()) sizes[name] = (await (await caches.open(name)).keys()).length;
    return sizes;
  });

/**
 * Ber nettleseren se etter en ny tjenestearbeider, og venter til den nye er tatt i bruk
 * ('activated') eller avvist ('redundant').
 */
const updateWorker = (page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const found = new Promise((resolve) => registration.addEventListener('updatefound', () => resolve(registration.installing), { once: true }));
    registration.update().catch(() => {});
    const worker = await Promise.race([found, new Promise((resolve) => setTimeout(() => resolve(null), 10_000))]);
    if (!worker) return 'ingen ny arbeider';
    const done = () => worker.state === 'activated' || worker.state === 'redundant';
    if (done()) return worker.state;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(`henger i «${worker.state}»`), 40_000);
      worker.addEventListener('statechange', () => {
        if (!done()) return;
        clearTimeout(timer);
        resolve(worker.state);
      });
    });
  });

export default async function ({ check, startE2E }) {
  const e2e = await startE2E();
  try {
    const anon = await e2e.newPage();
    await e2e.open(anon.page, '/');
    check('uinnlogget sendes til innlogging', new URL(anon.page.url()).pathname === '/logg-inn');

    const { page, user } = await e2e.newUserPage('kari@example.no', 'Kari');
    const family = e2e.seedFamily(user, 'Familien Hansen');
    e2e.seedChild(family, { name: 'Emma' });
    for (const path of ['/', '/barn', '/familie', '/boker', '/meg']) {
      await e2e.open(page, path);
      check(`åpner ${path}`, new URL(page.url()).pathname === path && (await page.locator('h1').count()) > 0);
    }
    await e2e.open(page, '/');
    await page.getByRole('link', { name: 'Barn' }).first().click();
    await page.waitForURL('**/barn');
    check('navigasjon i bunnlinja (mobil)', true);
    await e2e.shot(page, 'shell-mobile');

    const desktop = await e2e.newPage({ viewport: DESKTOP, cookie: user.cookie });
    await e2e.open(desktop.page, '/');
    check('PC viser siderail med «Nytt minne»', await desktop.page.getByRole('button', { name: 'Nytt minne' }).isVisible());
    await e2e.shot(desktop.page, 'shell-desktop');

    const dark = await e2e.newPage({ viewport: MOBILE, colorScheme: 'dark', cookie: user.cookie });
    await e2e.open(dark.page, '/');
    await e2e.shot(dark.page, 'shell-mobile-dark');

    const sw = await page.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration()));
    check('tjenestearbeideren er registrert', sw);
    check('ingen feil i nettleseren', e2e.problems.length === 0, e2e.problems.slice(0, 5).join(' | '));

    // Første økt på en ny enhet (innloggingen) henter alle modulene før tjenestearbeideren
    // tar over. Neste oppstart uten nett skal likevel gi appen, ikke bare «Minnebok».
    const fresh = await e2e.newPage({ viewport: MOBILE, cookie: user.cookie });
    await e2e.open(fresh.page, '/');
    await fresh.page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 15_000 });
    const stored = await fresh.page.evaluate(async () => {
      // Lageret er oppkalt etter utgaven av appen (tjeneren skriver den inn i sw.js).
      const names = (await caches.keys()).filter((name) => name.startsWith('minnebok-'));
      const cache = await caches.open(names[0]);
      return { names, paths: (await cache.keys()).map((request) => new URL(request.url).pathname) };
    });
    check(
      'tjenestearbeideren lagrer hele appen ved første besøk, i ett lager for denne utgaven',
      stored.names.length === 1 && /^minnebok-[0-9a-f]{16}$/.test(stored.names[0]) &&
        ['/', '/js/main.js', '/js/app.js', '/vendor/htm-preact.js', '/css/base.css', '/js/capture/outbox.js', '/shared/dates.js'].every((path) =>
          stored.paths.includes(path),
        ),
      `${stored.names.join()}: ${stored.paths.length} filer`,
    );
    // En lenke rett til en fil i appen er også en «sidevisning», men skal ikke erstatte appen i lageret.
    await fresh.page.goto(`${e2e.url}/icons/icon.svg`, { waitUntil: 'networkidle' });
    await fresh.context.setOffline(true);
    await fresh.page.goto(`${e2e.url}/`, { waitUntil: 'load' }).catch(() => {});
    const offlineRoute = await fresh.page
      .waitForSelector('#app-shell[data-route="timeline"] h1', { timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    check('appen starter uten nett etter første besøk', offlineRoute);
    await e2e.shot(fresh.page, 'shell-offline-start');

    // ---------- En ny utgave av appen mens nettet svikter ----------
    //
    // En installasjon som ikke fikk med seg alle filene, skal aldri tas i bruk: da ville
    // det gamle, komplette lageret blitt slettet, og appen ikke startet uten nett.
    const proxy = await startProxy(e2e.url);
    try {
      const device = await e2e.newPage({ viewport: MOBILE, cookie: user.cookie });
      await device.page.goto(`${proxy.url}/`, { waitUntil: 'networkidle' });
      const installed = await device.page
        .waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 15_000 })
        .then(() => true, () => false);
      check('tjenestearbeideren installeres også uten AbortSignal.timeout (Safari 15)', installed);
      const before = await cacheSizes(device.page);
      const [oldCache] = Object.keys(before);
      proxy.control.build = 'feedface0e2e0001';
      const failures = [
        ['forbindelsen brytes for skjermene', (path) => (path.startsWith('/js/views/') ? 'drop' : null)],
        // Feilsvar som ikke leses, holder på forbindelsen. Da må installasjonen likevel bli ferdig.
        ['tjeneren svarer 404 for skjermene og innleggingen', (path) => (/^\/js\/(views|capture)\//.test(path) ? 404 : null)],
        // Et svar som aldri kommer, skal heller ikke la installasjonen henge for alltid.
        ['svaret på én fil aldri kommer', (path) => (path === '/js/views/timeline.js' ? 'stall' : null)],
      ];
      for (const [label, fail] of failures) {
        proxy.control.fail = fail;
        const state = await updateWorker(device.page);
        proxy.control.fail = null;
        const after = await cacheSizes(device.page);
        check(
          `ny utgave mens ${label}: den nye arbeideren avvises, og det gamle lageret står helt`,
          state === 'redundant' && JSON.stringify(after) === JSON.stringify(before),
          `${state}; før ${JSON.stringify(before)}, etter ${JSON.stringify(after)}`,
        );
      }
      // Tjeneren sender nye filer, men den gamle arbeideren står. Et vanlig besøk med nett
      // skal ikke legge noe av det nye inn i det gamle lageret: da ville appen uten nett fått
      // ny index.html og nye moduler ved siden av gamle. (sw.js er den samme her, så besøket
      // ikke starter en ny installasjon.)
      proxy.control.build = null;
      proxy.control.mark = 'ny utgave';
      const visit = await device.context.newPage();
      const visited = await visit.goto(`${proxy.url}/`, { waitUntil: 'networkidle' });
      const visitedFresh = await visited.text().then((text) => text.includes('ny utgave'), () => 'ukjent');
      await visit.close();
      proxy.control.mark = null;
      proxy.control.build = 'feedface0e2e0001';
      const mixed = await device.page.evaluate(async (name) => {
        const cache = await caches.open(name);
        const found = [];
        for (const request of await cache.keys()) {
          const path = new URL(request.url).pathname;
          if (path !== '/' && !path.endsWith('.js')) continue;
          if ((await (await cache.match(request)).text()).includes('ny utgave')) found.push(path);
        }
        return found;
      }, oldCache);
      check(
        'et besøk med nett mens den gamle arbeideren står, blander ikke nye filer inn i det gamle lageret',
        mixed.length === 0 && JSON.stringify(await cacheSizes(device.page)) === JSON.stringify(before),
        `${visitedFresh}; ${mixed.length} nye: ${mixed.slice(0, 4).join(', ')}`,
      );

      await device.context.setOffline(true);
      await device.page.goto(`${proxy.url}/`, { waitUntil: 'load' }).catch(() => {});
      const offlineAfter = await device.page
        .waitForSelector('#app-shell[data-route="timeline"] h1', { timeout: 10_000 })
        .then(() => true)
        .catch(() => false);
      check('appen starter fortsatt uten nett etter de mislykte oppdateringene', offlineAfter);
      await device.context.setOffline(false);

      const retried = await updateWorker(device.page);
      const fresh = await cacheSizes(device.page);
      check(
        'neste forsøk med nett tar i bruk den nye utgaven, med et komplett lager',
        retried === 'activated' && Object.keys(fresh).join() === 'minnebok-feedface0e2e0001' && fresh['minnebok-feedface0e2e0001'] === before[oldCache],
        `${retried}; ${JSON.stringify(fresh)} (før: ${JSON.stringify(before)})`,
      );
    } finally {
      await proxy.close();
    }
  } finally {
    await e2e.close();
  }
}
