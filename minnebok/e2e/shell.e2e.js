// Skallet: appen starter uten feil, alle skjermer lar seg åpne, og navigasjonen virker
// på mobil og PC.

import { DESKTOP, MOBILE } from './helpers.js';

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
  } finally {
    await e2e.close();
  }
}
