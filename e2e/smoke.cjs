#!/usr/bin/env node
// Røyktest av PolFinder i ekte Chromium, med simulert posisjon og kompass.
//
//   npm install --no-save playwright && npx playwright install chromium
//   npm run test:e2e            (skjermbilder: sett POLFINDER_SHOTS=<mappe>)
//
// Kjøres ikke av «npm test»: den trenger en nettleser. Enhetstestene dekker matten;
// denne dekker at delene henger sammen – tillatelser, feilsituasjoner og tegning.

const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'docs');
const SHOTS = process.env.POLFINDER_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'polfinder-e2e-'));
fs.mkdirSync(SHOTS, { recursive: true });

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};
let stalled = false; // true = ta imot forespørsler uten å svare (hengende nett)
const server = http.createServer((req, res) => {
  if (stalled) return;
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});

const OSLO = { latitude: 59.9139, longitude: 10.7522, accuracy: 12 };
const STORES = {
  stores: [
    { id: 'v1', name: 'Vinmonopolet Majorstuen', lat: 59.92912, lon: 10.71503 },
    { id: 'v2', name: 'Vinmonopolet Oslo City', lat: 59.91273, lon: 10.75229, addr: 'Stenersgata 1' },
    { id: 'v3', name: 'Vinmonopolet Bergen storsenter', lat: 60.38931, lon: 5.33302 },
    { id: 'v4', name: 'Vinmonopolet Kirkenes', lat: 69.72712, lon: 30.04578 },
  ],
};

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const angleDiff = (a, b) => ((((b - a + 180) % 360) + 360) % 360) - 180;
const rotationOf = async (page, id = 'arrow') => {
  const m = /rotate\((-?[\d.]+)\)/.exec((await page.locator('#' + id).getAttribute('transform')) || '');
  return m ? Number(m[1]) : null;
};
const view = (page) => page.locator('#app').getAttribute('data-view');
const text = (page, id) => page.locator('#' + id).textContent();
const untilView = (page, wanted, timeout = 6000) =>
  page.waitForFunction((v) => document.getElementById('app').dataset.view === v, wanted, { timeout }).catch(() => {});
const geo = (page, name, ...args) => page.evaluate(async ([n, a]) => (await import('./js/geo.js'))[n](...a), [name, args]);
const decl = (page, lat, lon) => page.evaluate(async ([a, b]) => (await import('./js/declination.js')).declination(a, b), [lat, lon]);

const fire = (page, type, init, extra = {}) =>
  page.evaluate(([t, i, x]) => {
    const e = new DeviceOrientationEvent(t, i);
    for (const [k, v] of Object.entries(x)) Object.defineProperty(e, k, { value: v });
    window.dispatchEvent(e);
  }, [type, init, extra]);
const hold = async (page, type, init, extra) => {
  for (let i = 0; i < 30; i++) { await fire(page, type, init, extra); await page.waitForTimeout(25); }
  await page.waitForTimeout(700);
};

/**
 * @param {'ios'|'android'|'native'} platform  ios: krever trykk for kompass, bare webkitCompassHeading.
 *   android: klassisk Chrome uten tillatelses-API. native: Chromium som den er.
 * @param {object|string|null} stores  objekt = innhold i stores.json, 'real' = fila i repoet,
 *   'fail' = HTTP 500, 'hang' = svarer aldri
 */
async function open(browser, { platform = 'android', position = OSLO, grant = true, stores = STORES, viewport = { width: 390, height: 844 }, colorScheme = 'light', orientation, slowFix = 0, serviceWorkers = 'block' } = {}) {
  const context = await browser.newContext({
    viewport, deviceScaleFactor: 1, colorScheme, hasTouch: true, isMobile: true, serviceWorkers,
    geolocation: position || undefined, permissions: grant ? ['geolocation'] : [],
  });
  const page = await context.newPage();
  const log = { errors: [], external: [], storeMode: stores, loads: 0 };
  page.on('console', (m) => { if (m.type() === 'error') log.errors.push(m.text()); });
  page.on('pageerror', (e) => log.errors.push('pageerror: ' + e.message));
  page.on('load', () => { log.loads += 1; });
  page.on('request', (r) => { if (!r.url().startsWith('http://127.0.0.1')) log.external.push(r.url()); });
  await page.route('**/data/stores.json', (route) => {
    const mode = log.storeMode;
    if (mode === 'real') return route.continue();
    if (mode === 'fail') return route.fulfill({ status: 500, body: 'feil' });
    if (mode === 'hang') return undefined; // svarer aldri
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(mode) });
  });
  await page.addInitScript(([plat, angle, delay]) => {
    if (plat === 'ios') {
      // Etterligner iOS Safari: spørsmålet krever et ferskt trykk, ellers avvises kallet.
      window.__permissionCalls = 0;
      DeviceOrientationEvent.requestPermission = () => {
        window.__permissionCalls += 1;
        if (!navigator.userActivation.isActive) return Promise.reject(new DOMException('requires a user gesture', 'NotAllowedError'));
        return Promise.resolve(window.__iosAnswer || 'granted');
      };
      delete window.ondeviceorientationabsolute;
      delete Object.getPrototypeOf(window).ondeviceorientationabsolute;
    } else if (plat === 'android') {
      delete DeviceOrientationEvent.requestPermission;
    }
    if (angle !== null) Object.defineProperty(window, 'orientation', { get: () => angle, configurable: true });
    if (delay) {
      const real = navigator.geolocation.watchPosition.bind(navigator.geolocation);
      navigator.geolocation.watchPosition = (ok, err, opts) => real((p) => setTimeout(() => ok(p), delay), err, opts);
    }
  }, [platform, orientation ?? null, slowFix]);
  return { context, page, log };
}

(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const bearingOsloCity = { lat: 59.91273, lon: 10.75229 };

  // 1) iOS: startskjerm, trykk, tillatelse, mål, kompass, framme, målbytte
  {
    const { context, page, log } = await open(browser, { platform: 'ios' });
    await page.goto(base);
    await page.waitForTimeout(400);
    check('start: venter på trykk når kompasset krever det (iOS)', (await view(page)) === 'start');
    check('start: tittel, knapp og ingen lenke ennå', (await text(page, 'title')) === 'Nærmeste pol' && (await page.locator('#start').isVisible()) && (await page.locator('#directions').isHidden()));
    check('start: alt får plass uten rulling', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight + 1));
    await page.screenshot({ path: `${SHOTS}/01-start.png` });

    await page.locator('#start').focus();
    await page.keyboard.press('Enter');
    await untilView(page, 'tracking');
    check('tastatur: fokus flyttes til overskriften når startknappen forsvinner', (await page.evaluate(() => document.activeElement.id)) === 'title');
    const shapes = await page.evaluate(() => [...document.querySelectorAll('.compass svg *')].filter((n) => n.getBBox && getComputedStyle(n).opacity !== '0' && !n.children.length).map((n) => n.tagName));
    check('midten viser bare en pil', shapes.length === 1 && shapes[0] === 'path' && (await page.locator('.compass svg *').count()) === 3, JSON.stringify(shapes));
    check('iOS: tillatelsen prøves stille ved lasting og spørres fra trykket', (await page.evaluate(() => window.__permissionCalls)) === 2);
    check('mål: nærmeste butikk øverst', (await text(page, 'title')) === 'Vinmonopolet Oslo City', await text(page, 'title'));
    check('mål: avstand (og adresse når den finnes)', /^1[2-4]0 m · Stenersgata 1$/.test(await text(page, 'meta')), await text(page, 'meta'));
    const href = await page.locator('#directions').getAttribute('href');
    check('lenke: Google Maps-veibeskrivelse til butikkens koordinater', href === 'https://www.google.com/maps/dir/?api=1&destination=59.91273%2C10.75229', href);
    check('lenke: synlig, ekte lenke som åpner i ny fane; startknappen er borte', (await page.locator('#directions').isVisible()) && (await page.locator('#directions').getAttribute('target')) === '_blank' && (await page.locator('#directions').getAttribute('rel')) === 'noopener' && (await page.locator('#start').isHidden()));

    const bearing = await geo(page, 'bearingDeg', OSLO.latitude, OSLO.longitude, bearingOsloCity.lat, bearingOsloCity.lon);
    const d = await decl(page, OSLO.latitude, OSLO.longitude);
    await hold(page, 'deviceorientation', { alpha: 12, beta: 30, gamma: 2, absolute: false }, { webkitCompassHeading: 100, webkitCompassAccuracy: 10 });
    check('iOS: pila = peiling − (magnetisk kurs + misvisning)', Math.abs(angleDiff(await rotationOf(page), bearing - (100 + d))) < 1.5, `vist ${await rotationOf(page)}, ventet ${(bearing - 100 - d).toFixed(1)}`);
    check('hint: skjult når alt virker', await page.locator('#hint').isHidden());
    await page.screenshot({ path: `${SHOTS}/02-tracking.png` });

    await fire(page, 'deviceorientation', {}, { webkitCompassHeading: 0, webkitCompassAccuracy: -1 });
    await page.waitForTimeout(400);
    check('iOS: ugyldig måling (nøyaktighet −1) flytter ikke pila', Math.abs(angleDiff(await rotationOf(page), bearing - (100 + d))) < 1.5);
    await fire(page, 'deviceorientation', {}, { webkitCompassHeading: 100, webkitCompassAccuracy: 45 });
    await page.waitForTimeout(150);
    check('hint: unøyaktig kompass', /unøyaktig.*åttetall/.test(await text(page, 'hint')), await text(page, 'hint'));
    check('skjermleser: mål, avstand og retning', /^Vinmonopolet Oslo City, 1[2-4]0 m, /.test(await text(page, 'announcer')), await text(page, 'announcer'));

    await context.setGeolocation({ latitude: 59.91274, longitude: 10.7523, accuracy: 8 });
    await page.waitForFunction(() => document.getElementById('app').dataset.arrived === 'true', null, { timeout: 4000 }).catch(() => {});
    check('framme: «Du er framme.»', (await text(page, 'meta')) === 'Du er framme.');
    await page.screenshot({ path: `${SHOTS}/03-arrived.png` });

    await context.setGeolocation({ latitude: 59.9285, longitude: 10.716, accuracy: 10 });
    await page.waitForFunction(() => document.getElementById('title').textContent.includes('Majorstuen'), null, { timeout: 4000 }).catch(() => {});
    check('bytter mål når en annen butikk er klart nærmere', (await text(page, 'title')) === 'Vinmonopolet Majorstuen');
    check('iOS-flyt: ingen konsollfeil', log.errors.length === 0, log.errors.join(' | '));
    await context.close();
  }

  // 2) iOS: brukeren avslår kompasset → nord opp + forklaring, resten virker
  {
    const { context, page } = await open(browser, { platform: 'ios' });
    await page.addInitScript(() => { window.__iosAnswer = 'denied'; });
    await page.goto(base);
    await page.locator('#start').click();
    await untilView(page, 'tracking');
    const bearing = await geo(page, 'bearingDeg', OSLO.latitude, OSLO.longitude, bearingOsloCity.lat, bearingOsloCity.lon);
    await page.waitForTimeout(500);
    check('avslått kompass: butikk og lenke vises likevel', (await text(page, 'title')) === 'Vinmonopolet Oslo City' && (await page.locator('#directions').isVisible()));
    check('avslått kompass: hintet forklarer og sier hvordan man blir spurt igjen', /ikke fått tilgang til kompasset.*nord opp.*Lukk nettleseren helt/.test(await text(page, 'hint')), await text(page, 'hint'));
    check('avslått kompass: pila viser peilingen med nord opp', Math.abs(angleDiff(await rotationOf(page), bearing)) < 1.5);
    await context.close();
  }

  // 3) iOS i liggende format: webkitCompassHeading + window.orientation
  for (const [angle, expected] of [[90, 190], [-90, 10]]) {
    const { context, page } = await open(browser, { platform: 'ios', orientation: angle, viewport: { width: 844, height: 390 } });
    await page.goto(base);
    await page.locator('#start').click();
    await untilView(page, 'tracking');
    const bearing = await geo(page, 'bearingDeg', OSLO.latitude, OSLO.longitude, bearingOsloCity.lat, bearingOsloCity.lon);
    const d = await decl(page, OSLO.latitude, OSLO.longitude);
    await hold(page, 'deviceorientation', {}, { webkitCompassHeading: 100, webkitCompassAccuracy: 10 });
    check(`iOS liggende (${angle}°): kursen korrigeres for skjermrotasjonen`, Math.abs(angleDiff(await rotationOf(page), bearing - (expected + d))) < 1.5, `vist ${await rotationOf(page)}`);
    const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, w: innerWidth, h: innerHeight, link: document.getElementById('directions').getBoundingClientRect().bottom, svg: document.querySelector('.compass svg').getBoundingClientRect().width }));
    check(`liggende (${angle}°): alt får plass, pila er stor nok`, m.sw <= m.w && m.sh <= m.h + 1 && m.link <= m.h && m.svg >= 120, JSON.stringify(m));
    if (angle === 90) await page.screenshot({ path: `${SHOTS}/04-landscape.png` });
    await context.close();
  }

  // 4) Android: starter av seg selv, absolutte hendelser, mørkt tema
  {
    const { context, page, log } = await open(browser, { colorScheme: 'dark' });
    await page.goto(base);
    await untilView(page, 'tracking');
    check('Android: starter automatisk når posisjon allerede er tillatt', (await view(page)) === 'tracking');
    const bearing = await geo(page, 'bearingDeg', OSLO.latitude, OSLO.longitude, bearingOsloCity.lat, bearingOsloCity.lon);
    const d = await decl(page, OSLO.latitude, OSLO.longitude);

    for (let i = 0; i < 5; i++) await fire(page, 'deviceorientation', { alpha: 222, beta: 10, gamma: 0, absolute: false });
    await fire(page, 'deviceorientationabsolute', { alpha: null, beta: null, gamma: null, absolute: true });
    await page.waitForTimeout(300);
    check('Android: relative og tomme hendelser flytter ikke pila', Math.abs(angleDiff(await rotationOf(page), bearing)) < 1.5);

    await hold(page, 'deviceorientationabsolute', { alpha: 60, beta: 25, gamma: 0, absolute: true });
    check('Android: pila = peiling − ((360 − alpha) + misvisning)', Math.abs(angleDiff(await rotationOf(page), bearing - (300 + d))) < 1.5, `vist ${await rotationOf(page)}`);
    check('Android: kort kalibreringstips ved oppstart', /åttetall/.test(await text(page, 'hint')));
    await page.screenshot({ path: `${SHOTS}/05-dark.png` });

    await hold(page, 'deviceorientationabsolute', { alpha: 60, beta: 125, gamma: 0, absolute: true });
    check('Android: telefonen holdt over ansiktet snur ikke pila', Math.abs(angleDiff(await rotationOf(page), bearing - (300 + d))) < 1.5, `vist ${await rotationOf(page)}`);

    const before = await rotationOf(page);
    for (let i = 0; i < 40; i++) { await fire(page, 'deviceorientationabsolute', { alpha: 60 - i * 3, beta: 25, gamma: 0, absolute: true }); await page.waitForTimeout(20); }
    await page.waitForTimeout(700);
    const after = await rotationOf(page);
    check('pila tar korteste vei forbi nord (ingen runddans)', Math.abs(after - before + 117) < 3, `endring ${(after - before).toFixed(1)}, ventet −117`);
    check('Android-flyt: ingen konsollfeil', log.errors.length === 0, log.errors.join(' | '));
    await context.close();
  }

  // 5) Android i liggende format: skjermvinkelen legges til
  {
    const { context, page } = await open(browser, { orientation: 90, viewport: { width: 844, height: 390 } });
    await page.goto(base);
    await untilView(page, 'tracking');
    const bearing = await geo(page, 'bearingDeg', OSLO.latitude, OSLO.longitude, bearingOsloCity.lat, bearingOsloCity.lon);
    const d = await decl(page, OSLO.latitude, OSLO.longitude);
    await hold(page, 'deviceorientationabsolute', { alpha: 60, beta: 5, gamma: -20, absolute: true });
    check('Android liggende: kursen følger skjermens overkant', Math.abs(angleDiff(await rotationOf(page), bearing - (300 + 90 + d))) < 1.5, `vist ${await rotationOf(page)}`);
    await context.close();
  }

  // 6) Kompassmåling FØR første posisjon, i Kirkenes (17° misvisning), og så stille telefon
  {
    const kirkenes = { latitude: 69.7269, longitude: 30.0456, accuracy: 10 };
    const { context, page } = await open(browser, { position: kirkenes, slowFix: 1500 });
    await page.goto(base);
    await untilView(page, 'locating');
    await fire(page, 'deviceorientationabsolute', { alpha: 300, beta: 10, gamma: 0, absolute: true });
    await untilView(page, 'tracking');
    await page.waitForTimeout(600);
    const bearing = await geo(page, 'bearingDeg', kirkenes.latitude, kirkenes.longitude, 69.72712, 30.04578);
    const d = await decl(page, kirkenes.latitude, kirkenes.longitude);
    check('misvisningen legges til også for en måling som kom før posisjonen', d > 16 && Math.abs(angleDiff(await rotationOf(page), bearing - (60 + d))) < 1.5, `misvisning ${d.toFixed(1)}, vist ${await rotationOf(page)}`);
    await context.close();
  }

  // 7) Chromium med eget tillatelses-API: kompasset virker uansett hva det svarer
  {
    const { context, page, log } = await open(browser, { platform: 'native' });
    await page.goto(base);
    await page.waitForTimeout(500);
    if ((await view(page)) === 'start') await page.locator('#start').click();
    await untilView(page, 'tracking');
    const bearing = await geo(page, 'bearingDeg', OSLO.latitude, OSLO.longitude, bearingOsloCity.lat, bearingOsloCity.lon);
    const d = await decl(page, OSLO.latitude, OSLO.longitude);
    await hold(page, 'deviceorientationabsolute', { alpha: 350, beta: 10, gamma: 0, absolute: true });
    check('Chromium med tillatelses-API: kompasset virker', Math.abs(angleDiff(await rotationOf(page), bearing - (10 + d))) < 1.5);
    check('Chromium: ingen konsollfeil', log.errors.length === 0, log.errors.join(' | '));
    await context.close();
  }

  // 8) Uten kompass (PC): nord opp + hint
  {
    const { context, page } = await open(browser, { viewport: { width: 1280, height: 800 } });
    await page.goto(base);
    await untilView(page, 'tracking');
    const bearing = await geo(page, 'bearingDeg', OSLO.latitude, OSLO.longitude, bearingOsloCity.lat, bearingOsloCity.lon);
    await page.waitForTimeout(4600);
    check('uten kompass: pila viser peilingen med nord opp', Math.abs(angleDiff(await rotationOf(page), bearing)) < 1.5);
    check('uten kompass: forklarende hint', /nord opp/.test(await text(page, 'hint')));
    await page.screenshot({ path: `${SHOTS}/06-desktop.png` });
    await context.close();
  }

  // 9) Posisjon avslått: feilmelding, og «Prøv igjen» laster siden på nytt
  {
    const { context, page, log } = await open(browser, { grant: false, position: null });
    await page.goto(base);
    await page.waitForTimeout(300);
    check('avslått posisjon: starter ikke av seg selv', (await view(page)) === 'start');
    await page.locator('#start').click();
    await untilView(page, 'error');
    check('avslått posisjon: feilmelding med «Prøv igjen»', (await text(page, 'title')) === 'Ingen tilgang til posisjon' && (await text(page, 'start')) === 'Prøv igjen' && (await page.locator('#start').isVisible()));
    check('avslått posisjon: lest opp for skjermleser', /^Ingen tilgang til posisjon\./.test(await text(page, 'announcer')));
    await page.screenshot({ path: `${SHOTS}/07-denied.png` });
    const loads = log.loads;
    await page.locator('#start').click();
    await page.waitForFunction(() => document.getElementById('title').textContent === 'Nærmeste pol', null, { timeout: 5000 }).catch(() => {});
    await page.waitForLoadState('load');
    await page.waitForTimeout(200);
    check('avslått posisjon: «Prøv igjen» laster siden på nytt (Safari husker avslaget ellers)', log.loads === loads + 1 && (await view(page)) === 'start', `lastinger ${loads} → ${log.loads}`);
    check('avslått posisjon: ingen konsollfeil', log.errors.length === 0, log.errors.join(' | '));
    await context.close();
  }

  // 10) Butikklista lar seg ikke hente → feil, én forespørsel per forsøk, og «Prøv igjen» virker
  {
    const { context, page, log } = await open(browser, { stores: 'fail' });
    let requests = 0;
    page.on('request', (r) => { if (r.url().endsWith('/data/stores.json')) requests += 1; });
    await page.goto(base);
    await untilView(page, 'error');
    check('butikkliste nede: tydelig feilmelding', (await text(page, 'title')) === 'Fikk ikke hentet butikklista' && (await page.locator('#start').isVisible()));
    await context.setGeolocation({ latitude: 59.914, longitude: 10.7522, accuracy: 12 });
    await page.waitForTimeout(2500);
    check('butikkliste nede: maser ikke på tjeneren mens feilen vises', requests <= 2, `${requests} forespørsler`);
    log.storeMode = STORES;
    await page.locator('#start').click();
    await untilView(page, 'tracking');
    check('butikkliste nede: «Prøv igjen» henter lista og viser butikken', (await text(page, 'title')) === 'Vinmonopolet Oslo City', await text(page, 'title'));
    await context.close();
  }

  // 11) Butikklista henger → gir opp etter ti sekunder i stedet for å stå og vente
  {
    const { context, page } = await open(browser, { stores: 'hang' });
    await page.goto(base);
    await untilView(page, 'locating');
    await page.waitForTimeout(1500);
    check('butikkliste henger: sier hva som skjer mens den venter', (await text(page, 'meta')) === 'Henter butikklista …', await text(page, 'meta'));
    await untilView(page, 'error', 12000);
    check('butikkliste henger: feilmelding etter tidsgrensa', (await text(page, 'title')) === 'Fikk ikke hentet butikklista');
    await context.close();
  }

  // 12) Omtrentlig posisjon → hint, og ikke «framme»
  {
    const { context, page } = await open(browser, { position: { ...OSLO, accuracy: 3400 } });
    await page.goto(base);
    await untilView(page, 'tracking');
    check('omtrentlig posisjon: hint med ± km', /omtrentlig \(± 3 km\)/.test(await text(page, 'hint')), await text(page, 'hint'));
    check('omtrentlig posisjon: ikke «framme»', (await page.locator('#app').getAttribute('data-arrived')) === 'false');
    await context.close();
  }

  // 13) Den ekte butikklista: laster, ingen feil, og ingenting sendes ut av siden
  {
    const { context, page, log } = await open(browser, { stores: 'real' });
    await page.goto(base);
    await untilView(page, 'tracking');
    const meta = await text(page, 'meta');
    check('ekte butikkliste: finner et pol i Oslo sentrum', /^Vinmonopolet /.test(await text(page, 'title')) && /^\d+ m/.test(meta), `${await text(page, 'title')} – ${meta}`);
    await hold(page, 'deviceorientationabsolute', { alpha: 10, beta: 20, gamma: 0, absolute: true });
    check('personvern: siden gjør ingen forespørsler til andre tjenere', log.external.length === 0, log.external.join(', '));
    check('ekte butikkliste: ingen konsollfeil (CSP)', log.errors.length === 0, log.errors.join(' | '));
    await context.close();
  }

  // 14) Forstørret tekst på en liten telefon: pila beholder plassen sin, siden ruller heller
  {
    const { context, page } = await open(browser, { viewport: { width: 375, height: 667 }, stores: { stores: [{ id: 'x', name: 'Vinmonopolet Kristiansund sentrum', lat: 59.9145, lon: 10.7522 }] } });
    await page.goto(base);
    await untilView(page, 'tracking');
    await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });
    await page.waitForTimeout(4600); // til hintet om manglende kompass vises
    const m = await page.evaluate(() => ({ svg: document.querySelector('.compass svg').getBoundingClientRect().width, hint: !document.getElementById('hint').hidden, sw: document.documentElement.scrollWidth, w: innerWidth }));
    check('forstørret tekst (150 %): pila krymper ikke bort', m.hint && m.svg >= 150 && m.sw <= m.w, JSON.stringify(m));
    await page.screenshot({ path: `${SHOTS}/09-stor-tekst.png` });
    await context.close();
  }

  // 15) Service worker: nettet henger etter første besøk → appen og butikklista hentes fra lageret
  {
    const { context, page, log } = await open(browser, { stores: 'real', serviceWorkers: 'allow' });
    await page.goto(base);
    await untilView(page, 'tracking');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 8000 }).catch(() => {});
    const cachedFiles = await page.evaluate(async () => (await (await caches.open('polfinder-v2')).keys()).length);
    check('service worker: installert, styrer siden og har lagret appen', (await page.evaluate(() => navigator.serviceWorker.controller !== null)) && cachedFiles >= 13, `${cachedFiles} filer`);
    stalled = true;
    const started = Date.now();
    await page.reload({ waitUntil: 'commit', timeout: 20000 }).catch(() => {});
    await untilView(page, 'tracking', 25000);
    const seconds = (Date.now() - started) / 1000;
    check('service worker: på hengende nett starter appen fra lageret', (await view(page)) === 'tracking' && /^Vinmonopolet /.test(await text(page, 'title')), `${seconds.toFixed(1)} s, visning ${await view(page)}`);
    stalled = false;
    check('service worker: ingen konsollfeil', log.errors.length === 0, log.errors.join(' | '));
    await context.close();
  }

  // 16) Skjermstørrelser: langt navn, liten telefon, nettbrett
  for (const [name, viewport] of [['liten', { width: 320, height: 568 }], ['nettbrett', { width: 820, height: 1180 }]]) {
    const long = { stores: [{ id: 'x', name: 'Vinmonopolet Kristiansand Sørlandssenteret', lat: 59.9145, lon: 10.7522, addr: 'Barstølveien 31–35' }] };
    const { context, page } = await open(browser, { viewport, stores: long });
    await page.goto(base);
    await untilView(page, 'tracking');
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const svg = document.querySelector('.compass svg').getBoundingClientRect();
      const title = document.getElementById('title').getBoundingClientRect();
      return { sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, w: innerWidth, h: innerHeight, svg: [svg.width, svg.height], svgTop: svg.top, titleBottom: title.bottom, link: document.getElementById('directions').getBoundingClientRect().bottom };
    });
    check(`${name}: ingen rulling, lenka innenfor skjermen`, m.sw <= m.w && m.sh <= m.h + 1 && m.link <= m.h, JSON.stringify(m));
    check(`${name}: pila er kvadratisk, stor nok og under navnet`, m.svg[0] >= 120 && Math.abs(m.svg[0] - m.svg[1]) < 1 && m.svgTop >= m.titleBottom, JSON.stringify(m));
    await page.screenshot({ path: `${SHOTS}/08-${name}.png` });
    await context.close();
  }

  await browser.close();
  server.closeAllConnections?.();
  server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} bestått. Skjermbilder: ${SHOTS}`);
  process.exit(failed.length ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(2); });
