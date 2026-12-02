// Flere enheter samtidig. Kari er logget inn på telefonen og på PC-en på kjøkkenbenken på
// én gang (hver med sin egen innlogging), og Ola er med i familien fra sin egen telefon.
// Det én legger inn, endrer eller lager, skal de andre se uten å laste siden på nytt –
// også det telefonen lagret uten nett. Og «Logg ut» på én enhet logger ikke ut de andre.
//
// En PC som står fremme, får aldri vite at fanen er «hentet fram igjen». Den ser det nye
// fordi tidslinja og hylla spør tjeneren hvert minutt (lib/poll.js). Testen venter ikke
// et helt minutt: klokka i hver nettleser er en Playwright-klokke som kan skrus fram.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addDays, todayIso } from '../shared/dates.js';
import { PAGE_SIZE } from '../web/js/lib/entries.js';
import { POLL_MS } from '../web/js/lib/poll.js';
import { DESKTOP, MOBILE } from './helpers.js';

const pathOf = (page) => new URL(page.url()).pathname;
/** Ark og menyer glir inn: vent til de står stille før et skjermbilde. */
const settle = (page, ms = 400) => page.waitForTimeout(ms);
const getJson = (page, url) =>
  page.evaluate((target) => fetch(target).then((response) => (response.ok ? response.json() : { status: response.status })), url);

/** En ekte JPEG, tegnet i nettleseren (Node har ikke noe lerret). */
async function drawJpeg(page, { w = 1600, h = 1200, hue = 30, label = '' } = {}) {
  const bytes = await page.evaluate(
    async ({ w, h, hue, label }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext('2d');
      const sky = g.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, `hsl(${hue} 55% 82%)`);
      sky.addColorStop(1, `hsl(${(hue + 30) % 360} 40% 56%)`);
      g.fillStyle = sky;
      g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(255,255,255,0.92)';
      g.beginPath();
      g.ellipse(w * 0.5, h * 1.05, w * 0.8, h * 0.4, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = `hsl(${(hue + 180) % 360} 45% 35%)`;
      g.beginPath();
      g.arc(w * 0.3, h * 0.62, Math.min(w, h) * 0.07, 0, Math.PI * 2);
      g.fill();
      g.font = `600 ${Math.round(h * 0.06)}px sans-serif`;
      g.fillText(label, w * 0.06, h * 0.12);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    },
    { w, h, hue, label },
  );
  return Buffer.from(bytes);
}

export default async function ({ check, startE2E }) {
  const e2e = await startE2E();
  const today = todayIso();
  const sessionsOf = (userId) => e2e.app.db.get('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', userId).n;

  /** Feil vi fremkaller med vilje (uten nett) fjernes; alt annet står. */
  function forgive(pattern, from) {
    for (let i = e2e.problems.length - 1; i >= from; i -= 1) {
      if (pattern.test(e2e.problems[i])) e2e.problems.splice(i, 1);
    }
  }

  /** En enhet: en innlogget nettleser med sin egen klokke, og forespørslene som er underveis. */
  async function device(email, name, viewport) {
    const result = await e2e.newUserPage(email, name, { viewport });
    // Klokka må på plass før appen lastes. Den går som vanlig til testen skrur den fram.
    await result.page.clock.install();
    const inflight = new Set();
    result.page.on('request', (request) => inflight.add(request));
    result.page.on('requestfinished', (request) => inflight.delete(request));
    result.page.on('requestfailed', (request) => inflight.delete(request));
    return { ...result, inflight };
  }

  /**
   * Et drøyt minutt går på enheten, uten at noen rører den. Ingen forespørsel får være
   * underveis i spranget: da ville tidsgrensen i api.js gått ut og sett ut som et brudd.
   */
  async function minutePasses(d) {
    for (let i = 0; i < 100 && d.inflight.size > 0; i += 1) await d.page.waitForTimeout(50);
    await d.page.clock.fastForward(POLL_MS + 1000);
  }

  /** Enhetene side om side i ett bilde, så de kan sammenlignes. */
  async function sideBySide(name, parts) {
    const page = await e2e.browser.newPage({ viewport: { width: 2200, height: 1200 } });
    const figures = parts
      .map(
        ({ path, label }) => `
          <figure>
            <img src="data:image/png;base64,${readFileSync(path).toString('base64')}" alt="">
            <figcaption>${label}</figcaption>
          </figure>`,
      )
      .join('');
    await page.setContent(`
      <style>
        body { margin: 0; background: #e7e1d8; font: 600 18px system-ui, sans-serif; color: #3b342c; }
        #wrap { display: inline-flex; gap: 40px; align-items: flex-start; padding: 40px; }
        figure { margin: 0; }
        img { display: block; border-radius: 14px; box-shadow: 0 10px 30px rgb(0 0 0 / 0.22); }
        figcaption { margin-top: 14px; }
      </style>
      <div id="wrap">${figures}</div>`);
    await page.waitForFunction(() => [...document.images].every((img) => img.complete));
    const path = join(e2e.shotsDir, `${name}.png`);
    await page.locator('#wrap').screenshot({ path });
    await page.close();
    return path;
  }

  try {
    // ---------- Tre enheter, to personer ----------

    const phone = await device('kari@example.no', 'Kari', MOBILE);
    const family = e2e.seedFamily(phone.user, 'Familien Berg');
    const emma = e2e.seedChild(family, { name: 'Emma', birthdate: addDays(today, -(365 * 4 + 20)), color: 'c2', sort: 0 });
    const jonas = e2e.seedChild(family, { name: 'Jonas', birthdate: addDays(today, -540), color: 'c1', sort: 1 });
    // Noen uker med minner fra før, så tidslinja er lang nok til å rulle i.
    const older = [
      'Kan vi ha pannekaker til middag i dag også?',
      'Jeg er ikke sliten, beina mine er bare litt lei.',
      'Når jeg blir stor skal jeg kjøre søppelbil.',
      'Hvorfor har ikke snøen farger?',
    ];
    for (let i = 0; i < 14; i += 1) {
      e2e.seedEntry(family, phone.user, {
        type: i % 4 === 3 ? 'milestone' : 'quote',
        date: addDays(today, -3 - i * 4),
        text: i % 4 === 3 ? `Klarte noe nytt (uke ${i})` : older[i % older.length],
        childIds: [i % 3 === 0 ? jonas.id : emma.id],
      });
    }
    // Og et halvt år til lenger tilbake, så tidslinja er lengre enn første side.
    for (let i = 0; i < PAGE_SIZE; i += 1) {
      e2e.seedEntry(family, phone.user, { date: addDays(today, -60 - i * 4), text: `Fra tidligere i år, nummer ${i + 1}`, childIds: [emma.id] });
    }
    const pc = await device('kari@example.no', 'Kari', DESKTOP);
    const ola = await device('ola@example.no', 'Ola', MOBILE);
    e2e.addMember(family, ola.user, 'editor');
    const kariId = phone.user.user.id;
    const entriesUrl = `/api/families/${family.id}/entries?limit=200`;
    const serverEntries = async () => (await phone.user.get(entriesUrl)).body.entries ?? [];
    // Tjenerens klokke står stille i testen. Den flyttes før hvert nytt minne, så det
    // nyeste også er sist skrevet – slik det er i virkeligheten.
    const tick = () => e2e.app.clock.advance(1000);

    check(
      'telefonen og PC-en er samme person, med hver sin innlogging',
      pc.user.user.id === kariId && pc.user.cookie !== phone.user.cookie && sessionsOf(kariId) === 2,
      `${sessionsOf(kariId)} innlogginger`,
    );

    for (const d of [phone, pc, ola]) {
      await e2e.open(d.page, '/');
      await d.page.locator('.tl-month .entry').first().waitFor();
    }
    check(
      'telefonen har menylinja nederst, PC-en sidemenyen',
      (await phone.page.locator('.bar .capture-btn').isVisible()) && (await pc.page.locator('.rail').isVisible()) && (await pc.page.locator('.bar').isHidden()),
    );

    // ---------- Et sitat fra telefonen dukker opp på PC-en ----------

    const quote = 'Mamma, er det i morgen nå?';
    tick();
    await phone.page.locator('.bar .capture-btn').click();
    await phone.page.getByRole('dialog', { name: 'Nytt minne' }).getByRole('button', { name: 'Sitat' }).click();
    let sheet = phone.page.getByRole('dialog', { name: 'Nytt sitat' });
    await sheet.waitFor();
    await phone.page.keyboard.type(quote);
    if ((await sheet.getByRole('button', { name: 'Emma' }).getAttribute('aria-pressed')) !== 'true') {
      await sheet.getByRole('button', { name: 'Emma' }).click();
    }
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    await sheet.waitFor({ state: 'detached' });
    await phone.page.locator('.tl-month .entry', { hasText: quote }).waitFor();
    const quoteEntry = (await serverEntries()).find((entry) => entry.text === quote);
    check('sitatet fra telefonen er lagret hos tjeneren', quoteEntry?.childIds.join() === emma.id);

    const quoteOnPc = pc.page.locator('.tl-month .entry', { hasText: quote });
    check('PC-en som står fremme, har ikke spurt etter det ennå', (await quoteOnPc.count()) === 0);
    await minutePasses(pc);
    await quoteOnPc.waitFor({ timeout: 10_000 });
    check(
      'et minutt senere står sitatet øverst på PC-en, uten at noen har rørt den',
      (await pc.page.locator('.tl-month .entry').first().getAttribute('data-entry-id')) === quoteEntry.id,
    );
    await minutePasses(ola);
    await ola.page.locator('.tl-month .entry', { hasText: quote }).waitFor({ timeout: 10_000 });
    check('Ola ser det også, på sin egen telefon', true);

    await settle(phone.page);
    await settle(pc.page);
    await sideBySide('devices-quote', [
      { path: await e2e.shot(phone.page, 'devices-quote-phone'), label: 'Telefonen: sitatet er nettopp lagret' },
      { path: await e2e.shot(pc.page, 'devices-quote-pc'), label: 'PC-en: et minutt senere, uten å laste på nytt' },
    ]);

    // ---------- Et bilde fra PC-en dukker opp på telefonen, med bildet ----------

    const caption = 'Første aketur i år';
    tick();
    const jpeg = await drawJpeg(pc.page, { hue: 205, label: 'Aketuren' });
    const chooser = pc.page.waitForEvent('filechooser');
    await pc.page.getByRole('button', { name: 'Nytt minne' }).click();
    await pc.page.getByRole('menuitem', { name: /Bilde/ }).click();
    await (await chooser).setFiles({ name: 'aketur.jpg', mimeType: 'image/jpeg', buffer: jpeg });
    sheet = pc.page.getByRole('dialog', { name: 'Nytt bilde' });
    await sheet.locator('.cap-photo.is-ready').waitFor({ timeout: 20_000 });
    await sheet.getByRole('textbox', { name: 'Bildetekst' }).fill(caption);
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    await sheet.waitFor({ state: 'detached' });
    const photoOnPc = pc.page.locator('.tl-month .entry-photo', { hasText: caption });
    await photoOnPc.waitFor({ timeout: 20_000 });
    const photoEntry = (await serverEntries()).find((entry) => entry.text === caption);
    check('bildeminnet fra PC-en er lagret med bildet', photoEntry?.type === 'photo' && photoEntry.media.length === 1 && photoEntry.date === today);

    const photoOnPhone = phone.page.locator('.tl-month .entry-photo', { hasText: caption });
    await minutePasses(phone);
    await photoOnPhone.waitFor({ timeout: 10_000 });
    const mediaId = photoEntry.media[0].id;
    await phone.page.waitForFunction(
      (id) => {
        const img = document.querySelector(`.tl-month [data-entry-id="${id}"] img`);
        return img?.complete && img.naturalWidth > 0;
      },
      photoEntry.id,
      { timeout: 10_000 },
    );
    const src = await photoOnPhone.locator('img').first().getAttribute('src');
    check('telefonen viser bildeminnet fra PC-en, med selve bildet', src.includes(`/media/${mediaId}/`), src);

    // ---------- Stjerne på telefonen, endring på PC-en ----------

    await photoOnPhone.getByRole('button', { name: 'Merk som favoritt' }).click();
    await phone.page.waitForFunction(
      async (url) => (await (await fetch(url)).json()).entry.favorite === true,
      `/api/families/${family.id}/entries/${photoEntry.id}`,
      { polling: 200, timeout: 5000 },
    );
    await minutePasses(pc);
    await pc.page.locator('.tl-month .entry-photo.is-favorite', { hasText: caption }).waitFor({ timeout: 10_000 });
    check('stjernen satt på telefonen, lyser på PC-en', true);

    const edited = 'Mamma, er det i morgen nå? Nei, nå er det i dag.';
    await quoteOnPc.getByRole('button', { name: 'Åpne sitatet' }).click();
    await pc.page.waitForURL(`**/minne/${quoteEntry.id}`);
    await pc.page.getByRole('button', { name: 'Endre' }).click();
    const editSheet = pc.page.getByRole('dialog', { name: 'Endre sitatet' });
    await editSheet.waitFor();
    tick();
    await editSheet.getByRole('textbox').first().fill(edited);
    await editSheet.getByRole('button', { name: 'Lagre' }).click();
    await editSheet.waitFor({ state: 'detached' });
    await pc.page.locator('.rail-nav').getByRole('link', { name: 'Tidslinje' }).click();
    await pc.page.locator('.tl-month .entry', { hasText: edited }).waitFor();
    check('endringen er lagret hos tjeneren', (await serverEntries()).find((entry) => entry.id === quoteEntry.id)?.text === edited);

    await minutePasses(phone);
    await phone.page.locator('.tl-month .entry', { hasText: 'Nei, nå er det i dag' }).waitFor({ timeout: 10_000 });
    check('endringen fra PC-en står i tidslinja på telefonen', (await phone.page.locator('.tl-month .entry .entry-quote', { hasText: quote }).count()) === 1);
    await phone.page.locator('.tl-month .entry', { hasText: edited }).getByRole('button', { name: 'Åpne sitatet' }).click();
    await phone.page.waitForURL(`**/minne/${quoteEntry.id}`);
    await phone.page.locator('.ev-quote').waitFor();
    check(
      'og på skjermen for minnet, skrevet ned av «deg» på begge enhetene',
      (await phone.page.locator('.ev-quote').textContent()).includes('Nei, nå er det i dag') &&
        (await phone.page.locator('.ev-byline').textContent()).includes('av deg'),
    );
    await phone.page.goBack();
    await phone.page.locator('.tl-month .entry').first().waitFor();

    await phone.page.evaluate(() => window.scrollTo(0, 0));
    // På PC-en tar bildet hele høyden: rull så stjernen og sitatet under synes.
    await pc.page.evaluate((id) => document.querySelector(`.tl-month [data-entry-id="${id}"] .entry-fav`).scrollIntoView({ block: 'center' }), photoEntry.id);
    await settle(phone.page);
    await settle(pc.page);
    await sideBySide('devices-photo', [
      { path: await e2e.shot(phone.page, 'devices-photo-phone'), label: 'Telefonen: bildet fra PC-en, med stjerne herfra' },
      { path: await e2e.shot(pc.page, 'devices-photo-pc'), label: 'PC-en: stjernen fra telefonen, sitatet endret her' },
    ]);
    await pc.page.evaluate(() => window.scrollTo(0, 0));

    // ---------- Uten nett på telefonen ----------

    const offlineFrom = e2e.problems.length;
    const offlineQuote = 'Er snøen kald fordi den bor ute?';
    await phone.context.setOffline(true);
    tick();
    await phone.page.locator('.bar .capture-btn').click();
    await phone.page.getByRole('dialog', { name: 'Nytt minne' }).getByRole('button', { name: 'Sitat' }).click();
    sheet = phone.page.getByRole('dialog', { name: 'Nytt sitat' });
    await sheet.waitFor();
    await phone.page.keyboard.type(offlineQuote);
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    await sheet.waitFor({ state: 'detached' });
    const waiting = phone.page.locator('.tl-pending .entry', { hasText: offlineQuote });
    await waiting.waitFor();
    await phone.page.locator('.tl-waiting').waitFor();
    check('uten nett står sitatet øverst på telefonen og venter', (await waiting.locator('.entry-pending').textContent()).includes('Venter på nett'));

    // Uten nett er det ingen vits i å spørre: tidslinja står stille til nettet er tilbake.
    let asked = 0;
    const countAsks = (request) => {
      if (request.url().includes('/entries?')) asked += 1;
    };
    phone.page.on('request', countAsks);
    await minutePasses(phone);
    await settle(phone.page, 600);
    phone.page.off('request', countAsks);
    check('uten nett spør ikke telefonen tjeneren hvert minutt', asked === 0, `${asked} forespørsler`);
    await settle(pc.page);
    await sideBySide('devices-offline', [
      { path: await e2e.shot(phone.page, 'devices-offline-phone'), label: 'Telefonen uten nett: sitatet venter' },
      { path: await e2e.shot(pc.page, 'devices-offline-pc'), label: 'PC-en: har ikke fått det ennå' },
    ]);

    await phone.context.setOffline(false);
    await phone.page.locator('.tl-month .entry', { hasText: offlineQuote }).waitFor({ timeout: 20_000 });
    await waiting.waitFor({ state: 'detached' });
    const offlineEntry = (await serverEntries()).find((entry) => entry.text === offlineQuote);
    check('med nett igjen sendes det av seg selv', Boolean(offlineEntry));
    forgive(/ERR_INTERNET_DISCONNECTED|Failed to fetch|net::ERR/, offlineFrom);

    await minutePasses(pc);
    await pc.page.locator('.tl-month .entry', { hasText: offlineQuote }).waitFor({ timeout: 10_000 });
    check('og dukker så opp på PC-en', (await pc.page.locator('.tl-month .entry').first().getAttribute('data-entry-id')) === offlineEntry.id);

    // ---------- Ola legger inn fra sin telefon ----------

    // Ola har ikke rørt telefonen siden det første sitatet. Et minutt senere har den alt.
    await minutePasses(ola);
    await ola.page.locator('.tl-month .entry', { hasText: offlineQuote }).waitFor({ timeout: 10_000 });
    const olaSees = (await ola.page.locator('.tl-month').allTextContents()).join(' ');
    check(
      'Ola ser alt Kari har lagt inn og endret, fra begge enhetene',
      [edited, caption, offlineQuote].every((text) => olaSees.includes(text)) &&
        (await ola.page.locator('.tl-month .entry-photo.is-favorite', { hasText: caption }).count()) === 1,
    );

    const milestone = 'Sa «Ola» for første gang';
    tick();
    await ola.page.locator('.bar .capture-btn').click();
    await ola.page.getByRole('dialog', { name: 'Nytt minne' }).getByRole('button', { name: 'Milepæl' }).click();
    sheet = ola.page.getByRole('dialog', { name: 'Ny milepæl' });
    await sheet.waitFor();
    await sheet.locator('.cap-title-input').fill(milestone);
    await sheet.getByRole('button', { name: 'Jonas' }).click();
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    await sheet.waitFor({ state: 'detached' });
    await ola.page.locator('.tl-month .entry.entry-milestone', { hasText: milestone }).waitFor();
    await minutePasses(pc);
    await minutePasses(phone);
    await pc.page.locator('.tl-month .entry.entry-milestone', { hasText: milestone }).waitFor({ timeout: 10_000 });
    await phone.page.locator('.tl-month .entry.entry-milestone', { hasText: milestone }).waitFor({ timeout: 10_000 });
    check('Olas milepæl dukker opp hos Kari, både på PC-en og på telefonen', true);
    await settle(phone.page);
    await settle(pc.page);
    await settle(ola.page);
    await sideBySide('devices-three', [
      { path: await e2e.shot(ola.page, 'devices-three-ola'), label: 'Olas telefon: milepælen er nettopp lagret' },
      { path: await e2e.shot(pc.page, 'devices-three-pc'), label: 'Karis PC' },
      { path: await e2e.shot(phone.page, 'devices-three-phone'), label: 'Karis telefon' },
    ]);

    // ---------- Rullet ned på PC-en: det nye øverst flytter ikke på det du leser ----------

    /** Et kort godt nede på siden (under toppen), og hvor det står. */
    const reading = () =>
      pc.page.evaluate(() => {
        const card = [...document.querySelectorAll('.tl .tl-month [data-entry-id]')].find((el) => el.getBoundingClientRect().top > 120);
        return { id: card.getAttribute('data-entry-id'), top: card.getBoundingClientRect().top, y: window.scrollY };
      });
    const topOf = (id) => pc.page.evaluate((target) => document.querySelector(`.tl .tl-month [data-entry-id="${target}"]`).getBoundingClientRect().top, id);
    /** Et nytt minne fra telefonen, rett gjennom API-et (skjermene for det er prøvd over). */
    const fromPhone = async (text) => {
      tick();
      const id = crypto.randomUUID();
      const response = await phone.user.put(`/api/families/${family.id}/entries/${id}`, {
        type: 'quote', date: today, text, note: '', childIds: [emma.id], mediaIds: [], favorite: false, createOnly: true,
      });
      if (response.status >= 300) throw new Error(`Lagring feilet: ${response.status}`);
      return id;
    };

    await pc.page.evaluate(() => window.scrollTo(0, 900));
    await settle(pc.page);
    let before = await reading();
    let newId = await fromPhone('Kan katten få en egen telefon?');
    await minutePasses(pc);
    await pc.page.locator(`.tl-month [data-entry-id="${newId}"]`).waitFor({ timeout: 10_000 });
    await settle(pc.page, 200);
    let after = { top: await topOf(before.id), y: await pc.page.evaluate(() => window.scrollY) };
    check(
      'rullet ned: kortet du leser, står der det stod når noe kommer inn øverst',
      Math.abs(after.top - before.top) <= 2 && after.y > before.y + 50,
      `topp ${before.top.toFixed(0)} → ${after.top.toFixed(0)}, rullet ${before.y} → ${after.y}`,
    );

    // Nettlesere uten «scroll anchoring» (Safari før versjon 27) lar innholdet hoppe. Her
    // slås den av, så det er tidslinja selv som holder plassen. (Et stilark laget i skript:
    // appens CSP stopper <style> i siden.)
    const anchoring = (on) =>
      pc.page.evaluate((enable) => {
        if (enable) {
          document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => !sheet.noAnchoring);
          return;
        }
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('* { overflow-anchor: none !important; }');
        sheet.noAnchoring = true;
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      }, on);
    await anchoring(false);
    check('nettleserens egen plassholding er slått av', (await pc.page.evaluate(() => getComputedStyle(document.body).overflowAnchor)) === 'none');
    before = await reading();
    newId = await fromPhone('Jeg vil ha is til frokost, for det er nesten jul.');
    await minutePasses(pc);
    await pc.page.locator(`.tl-month [data-entry-id="${newId}"]`).waitFor({ timeout: 10_000 });
    await settle(pc.page, 200);
    after = { top: await topOf(before.id), y: await pc.page.evaluate(() => window.scrollY) };
    check(
      'også i en nettleser som ikke holder plassen selv',
      Math.abs(after.top - before.top) <= 2 && after.y > before.y + 50,
      `topp ${before.top.toFixed(0)} → ${after.top.toFixed(0)}, rullet ${before.y} → ${after.y}`,
    );
    await anchoring(true);

    // Øverst på siden skal det nye synes, ikke rulles bort.
    await pc.page.evaluate(() => window.scrollTo(0, 0));
    newId = await fromPhone('Pappa, du har skjegg på feil side av hodet.');
    await minutePasses(pc);
    await pc.page.locator(`.tl-month [data-entry-id="${newId}"]`).waitFor({ timeout: 10_000 });
    await settle(pc.page, 200);
    check(
      'øverst på siden kommer det nye inn øverst, og synes',
      (await pc.page.evaluate(() => window.scrollY)) === 0 &&
        (await pc.page.locator('.tl-month .entry').first().getAttribute('data-entry-id')) === newId,
    );

    // ---------- Langt nede på PC-en: det som endres i eldre minner, kommer også fram ----------

    const cardsOnPc = pc.page.locator('.tl-month [data-entry-id]');
    const total = (await serverEntries()).length;
    for (let i = 0; i < 12 && (await cardsOnPc.count()) < total; i += 1) {
      await pc.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await settle(pc.page, 300);
    }
    check('PC-en har bladd helt ned: mer enn første side er hentet', (await cardsOnPc.count()) === total && total > PAGE_SIZE + 10, `${await cardsOnPc.count()} av ${total}`);

    // Telefonen endrer, sletter og stjernemerker minner under første side, og legger inn et
    // gammelt sitat med datoen det ble sagt.
    const list = await serverEntries();
    const [editTarget, goneTarget, starTarget] = [list[PAGE_SIZE + 2], list[PAGE_SIZE + 6], list[PAGE_SIZE + 10]];
    const entryUrl = (id) => `/api/families/${family.id}/entries/${id}`;
    const changes = [];
    tick();
    const current = (await phone.user.get(entryUrl(editTarget.id))).body.entry;
    changes.push(
      await phone.user.put(entryUrl(editTarget.id), {
        type: current.type, date: current.date, text: `${current.text}, husket bedre i dag`, note: current.note ?? '',
        childIds: current.childIds, mediaIds: [], favorite: current.favorite, baseUpdatedAt: current.updatedAt,
      }),
    );
    tick();
    changes.push(await phone.user.del(entryUrl(goneTarget.id)));
    tick();
    changes.push(await phone.user.patch(entryUrl(starTarget.id), { favorite: true }));
    tick();
    const backdatedId = crypto.randomUUID();
    changes.push(
      await phone.user.put(entryUrl(backdatedId), {
        type: 'quote', date: list[PAGE_SIZE + 4].date, text: 'Månen følger etter bilen vår.', note: '', childIds: [emma.id], mediaIds: [], favorite: false, createOnly: true,
      }),
    );
    check('telefonen har lagret alle fire endringene', changes.every((res) => res.status < 300), changes.map((res) => res.status).join(' '));

    const onPc = (id) => pc.page.locator(`.tl-month [data-entry-id="${id}"]`);
    await minutePasses(pc);
    await onPc(backdatedId).waitFor({ timeout: 10_000 });
    await onPc(goneTarget.id).waitFor({ state: 'detached', timeout: 10_000 });
    check(
      'et minutt senere har PC-en alt, også langt nede: endret, slettet, stjerne og et gammelt sitat',
      (await onPc(editTarget.id).textContent()).includes('husket bedre i dag') &&
        (await onPc(starTarget.id).getAttribute('class')).includes('is-favorite') &&
        (await onPc(goneTarget.id).count()) === 0 &&
        (await cardsOnPc.count()) === total,
    );
    await onPc(backdatedId).scrollIntoViewIfNeeded();
    await settle(pc.page);
    await e2e.shot(pc.page, 'devices-older');

    // ---------- Tjeneren er borte et øyeblikk (en ny utgave legges ut) ----------

    // Meldingen om at det nyeste ikke kunne hentes, skal stå i ro mens PC-en prøver igjen,
    // ikke forsvinne og komme tilbake hvert minutt så hele lista hopper.
    await pc.page.evaluate(() => window.scrollTo(0, 0));
    await settle(pc.page, 200);
    const downFrom = e2e.problems.length;
    const down = { on: true, held: null };
    const unavailable = async (route) => {
      if (!down.on) return route.continue();
      await new Promise((resolve) => (down.held = resolve));
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', message: 'Tjeneren starter.' } }) });
    };
    await pc.page.route(/\/entries\?/, unavailable);
    const stale = pc.page.locator('.tl-stale');
    const firstTop = () => pc.page.locator('.tl-month .entry').first().evaluate((el) => Math.round(el.getBoundingClientRect().top));
    /** Et minutt går, og PC-en spør. Svaret holdes igjen til testen slipper det. */
    const askAndHold = async () => {
      down.held = null;
      await minutePasses(pc);
      for (let i = 0; i < 100 && !down.held; i += 1) await pc.page.waitForTimeout(50);
      return Boolean(down.held);
    };

    const topBefore = await firstTop();
    check('PC-en spør mens tjeneren er borte', await askAndHold());
    down.held();
    await stale.waitFor({ timeout: 10_000 });
    const topWithBanner = await firstTop();
    check('PC-en spør igjen et minutt senere', await askAndHold());
    const during = { banner: await stale.isVisible(), top: await firstTop() };
    down.held();
    await settle(pc.page, 300);
    check(
      'meldingen står i ro mens PC-en prøver igjen, og lista flytter seg ikke',
      during.banner && during.top === topWithBanner && (await stale.isVisible()) && (await firstTop()) === topWithBanner,
      `topp ${topBefore} → ${topWithBanner}, under nytt forsøk ${during.top}, melding ${during.banner}`,
    );
    down.on = false;
    await minutePasses(pc);
    await stale.waitFor({ state: 'detached', timeout: 10_000 });
    check('når tjeneren er tilbake, forsvinner meldingen av seg selv', (await firstTop()) === topBefore);
    await pc.page.unroute(/\/entries\?/, unavailable);
    forgive(/HTTP 503|status of 503/, downFrom);

    // ---------- En bok laget på PC-en, åpnet på telefonen ----------

    await phone.page.locator('.bar').getByRole('link', { name: 'Bøker' }).click();
    await phone.page.locator('.bk-intro').waitFor();

    const title = 'Vinteren vår';
    await pc.page.locator('.rail-nav').getByRole('link', { name: 'Bøker' }).click();
    await pc.page.getByRole('link', { name: 'Lag ny bok' }).click();
    await pc.page.waitForURL('**/boker/ny');
    await pc.page.locator('[data-preview] .mb-frame').first().waitFor({ timeout: 20_000 });
    await pc.page.getByLabel('Tittel på forsiden').fill(title);
    tick();
    await pc.page.getByRole('button', { name: 'Lag boka' }).click();
    await pc.page.waitForURL((url) => /^\/bok\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 20_000 });
    const bookId = pathOf(pc.page).split('/')[2];
    await pc.page.locator('.ed-save[data-save="saved"]').waitFor({ timeout: 20_000 });
    const { book } = await getJson(pc.page, `/api/families/${family.id}/books/${bookId}`);
    check('boka er laget på PC-en og lagret hos tjeneren', book?.doc?.title === title && book.version === 1);

    const card = phone.page.locator(`[data-book="${bookId}"]`);
    await minutePasses(phone);
    await card.waitFor({ timeout: 10_000 });
    await card.locator('.mb-frame').first().waitFor({ timeout: 20_000 });
    const cardText = await card.textContent();
    check(
      'boka dukker opp i bokhylla på telefonen, laget av «deg»',
      cardText.includes(title) && cardText.includes(`${book.doc.pages.length} sider`) && cardText.includes('Sist endret av deg'),
      cardText,
    );
    await settle(phone.page);
    const shelfShot = await e2e.shot(phone.page, 'devices-book-phone-shelf');
    await card.locator('.bk-card-link').click();
    await phone.page.waitForURL(`**/bok/${bookId}`);
    await phone.page.locator('.ed-page[data-current="true"] .mb-frame').first().waitFor({ timeout: 20_000 });
    await phone.page.locator('.ed-save[data-save="saved"]').waitFor({ timeout: 10_000 });
    const coverText = await phone.page.locator('.ed-page[data-current="true"]').textContent();
    await phone.page.locator('.ed-counter').click();
    await phone.page.locator('.ed-ov-page').first().waitFor();
    const overview = await phone.page.locator('.ed-ov-page').count();
    await phone.page.getByRole('button', { name: 'Ferdig' }).click();
    await phone.page.locator('.ed-ov-page').first().waitFor({ state: 'detached' });
    check(
      'og åpnes i editoren der: forsiden med tittelen, og alle sidene',
      coverText.includes(title) && overview === book.doc.pages.length,
      `${overview} / ${book.doc.pages.length} sider`,
    );
    await settle(phone.page);
    await settle(pc.page);
    await sideBySide('devices-book', [
      { path: shelfShot, label: 'Telefonen: boka står i hylla' },
      { path: await e2e.shot(pc.page, 'devices-book-pc'), label: 'PC-en: boka er nettopp laget' },
      { path: await e2e.shot(phone.page, 'devices-book-phone-editor'), label: 'Telefonen: samme bok i editoren' },
    ]);

    // ---------- «Logg ut» på telefonen ----------

    await pc.page.getByRole('button', { name: 'Tilbake til bøkene' }).click();
    await pc.page.waitForURL((url) => !url.pathname.startsWith('/bok/'));
    // Hylla med boka, eller veiviseren (feil).
    await pc.page.locator(`[data-book="${bookId}"], [data-preview]`).first().waitFor();
    check('«Tilbake til bøkene» fra en ny bok går til hylla, ikke til veiviseren igjen', pathOf(pc.page) === '/boker', pathOf(pc.page));
    await pc.page.locator('.rail-nav').getByRole('link', { name: 'Tidslinje' }).click();
    await pc.page.locator('.tl-month .entry').first().waitFor();
    await e2e.open(phone.page, '/meg');
    await phone.page.getByRole('button', { name: 'Logg ut', exact: true }).click();
    await phone.page.waitForURL(/\/logg-inn/);
    check(
      '«Logg ut» på telefonen avslutter bare telefonens innlogging',
      (await getJson(phone.page, '/api/me')).status === 401 && sessionsOf(kariId) === 1,
      `${sessionsOf(kariId)} innlogginger igjen`,
    );
    await minutePasses(pc);
    await settle(pc.page, 600);
    const pcMe = await getJson(pc.page, '/api/me');
    check(
      'PC-en er fortsatt logget inn, også etter neste runde mot tjeneren',
      pcMe.user?.id === kariId && pathOf(pc.page) === '/' && (await pc.page.locator('.tl-month .entry').count()) > 0,
      `${pathOf(pc.page)} ${JSON.stringify(pcMe).slice(0, 80)}`,
    );
    check('og Ola merker ingenting', (await getJson(ola.page, '/api/me')).user?.name === 'Ola');

    // Alt ligger hos tjeneren: logger Kari inn på telefonen igjen, er alt der.
    await phone.page.getByLabel('E-postadresse').fill('kari@example.no');
    await phone.page.getByRole('button', { name: 'Send meg en kode' }).click();
    await phone.page.getByLabel('Engangskode').waitFor();
    await phone.page.getByLabel('Engangskode').fill((await phone.page.locator('.login-dev-code').textContent()).trim());
    await phone.page.waitForURL((url) => url.pathname !== '/logg-inn', { timeout: 10_000 });
    await e2e.open(phone.page, '/');
    await phone.page.locator('.tl-month .entry').first().waitFor();
    const shown = (await phone.page.locator('.tl-month').allTextContents()).join(' ');
    check(
      'inn igjen på telefonen: alt fra alle enhetene er der',
      [edited, caption, offlineQuote, milestone].every((text) => shown.includes(text)) && sessionsOf(kariId) === 2,
    );

    check('ingen feil i nettleseren', e2e.problems.length === 0, e2e.problems.slice(0, 5).join(' | '));
  } finally {
    await e2e.close();
  }
}
