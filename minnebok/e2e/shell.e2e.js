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
  } finally {
    await e2e.close();
  }
}
