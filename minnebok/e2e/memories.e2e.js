// Minnene: arket for et nytt minne (sitat, milepæl, bilde), tidslinja, skjermen for ett
// minne, utboksen uten nett – og at den som bare kan se, ikke får skrive. Alt drives
// gjennom skjermene og kontrolleres mot tjeneren. Testen feiler på enhver feil
// nettleseren melder som ikke er ventet.

import { addDays, todayIso } from '../shared/dates.js';
import { DESKTOP, MOBILE } from './helpers.js';

const pathOf = (page) => new URL(page.url()).pathname;
/** Ark og menyer glir inn: vent til de står stille før et skjermbilde. */
const settle = (page, ms = 400) => page.waitForTimeout(ms);
const getJson = (page, url) =>
  page.evaluate((target) => fetch(target).then((response) => (response.ok ? response.json() : { status: response.status })), url);

/**
 * Legger en Exif-blokk med opptakstidspunkt inn i en JPEG, rett etter starten (slik
 * kameraer gjør). `when` er «ÅÅÅÅ:MM:DD TT:MM:SS».
 */
function withExifDate(jpeg, when) {
  const text = Buffer.from(`${when}\0`, 'latin1');
  const tiff = Buffer.alloc(44 + text.length);
  tiff.write('II', 0, 'latin1');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  // Hovedkatalogen: én oppføring som peker til Exif-katalogen.
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x8769, 10);
  tiff.writeUInt16LE(4, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt32LE(26, 18);
  tiff.writeUInt32LE(0, 22);
  // Exif-katalogen: DateTimeOriginal.
  tiff.writeUInt16LE(1, 26);
  tiff.writeUInt16LE(0x9003, 28);
  tiff.writeUInt16LE(2, 30);
  tiff.writeUInt32LE(text.length, 32);
  tiff.writeUInt32LE(44, 36);
  tiff.writeUInt32LE(0, 40);
  text.copy(tiff, 44);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff]);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

/** En ekte JPEG, tegnet i nettleseren (Node har ikke noe lerret). */
async function drawJpeg(page, { w = 1600, h = 1200, hue = 30, label = '' } = {}) {
  const bytes = await page.evaluate(
    async ({ w, h, hue, label }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext('2d');
      const sky = g.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, `hsl(${hue} 60% 80%)`);
      sky.addColorStop(1, `hsl(${(hue + 30) % 360} 45% 50%)`);
      g.fillStyle = sky;
      g.fillRect(0, 0, w, h);
      g.fillStyle = `hsl(${(hue + 180) % 360} 35% 32% / 0.6)`;
      g.beginPath();
      g.ellipse(w * 0.5, h * 0.95, w * 0.7, h * 0.3, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,0.85)';
      g.beginPath();
      g.arc(w * 0.72, h * 0.28, Math.min(w, h) * 0.09, 0, Math.PI * 2);
      g.fill();
      if (label) {
        g.font = `600 ${Math.round(h * 0.06)}px sans-serif`;
        g.fillText(label, w * 0.06, h * 0.9);
      }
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
  const year = Number(today.slice(0, 4));

  /** Feil vi fremkaller med vilje (uten nett, et nei fra tjeneren) fjernes; alt annet står. */
  function forgive(pattern, from) {
    for (let i = e2e.problems.length - 1; i >= from; i -= 1) {
      if (pattern.test(e2e.problems[i])) e2e.problems.splice(i, 1);
    }
  }

  try {
    const kari = await e2e.newUserPage('kari@example.no', 'Kari');
    const { page, user } = kari;
    const family = e2e.seedFamily(user, 'Familien Berg');
    const emma = e2e.seedChild(family, { name: 'Emma', birthdate: addDays(today, -(365 * 4 + 20)), color: 'c2', sort: 0 });
    const jonas = e2e.seedChild(family, { name: 'Jonas', birthdate: addDays(today, -540), color: 'c1', sort: 1 });
    const entriesUrl = `/api/families/${family.id}/entries?limit=200`;
    const serverEntries = async () => (await getJson(page, entriesUrl)).entries ?? [];

    // ---------- En helt ny familie ----------

    await e2e.open(page, '/');
    await page.locator('.tl-welcome').waitFor();
    check(
      'ny familie: tidslinja inviterer til det første minnet med tre store knapper',
      (await page.locator('.tl-starter').count()) === 3 && (await page.locator('.tl-filters').count()) === 0,
    );
    await e2e.shot(page, 'memories-empty-mobile');
    const kariDesktop = await e2e.newPage({ viewport: DESKTOP, cookie: user.cookie });
    await e2e.open(kariDesktop.page, '/');
    await kariDesktop.page.locator('.tl-welcome').waitFor();
    await e2e.shot(kariDesktop.page, 'memories-empty-desktop');

    // ---------- Sitat på færrest mulig trykk ----------

    const dial = () => page.getByRole('dialog', { name: 'Nytt minne' });
    async function openFromDial(label) {
      await page.locator('.bar .capture-btn').click();
      await dial().getByRole('button', { name: label }).click();
    }

    await openFromDial('Sitat');
    let sheet = page.getByRole('dialog', { name: 'Nytt sitat' });
    await sheet.waitFor();
    check(
      'arket åpner som sitat, med skrivefeltet i fokus og dagens dato',
      await page.evaluate(() => document.activeElement?.classList.contains('cap-quote-input')) &&
        (await sheet.locator('input[type="date"]').inputValue()) === today &&
        (await sheet.getByRole('radio', { name: 'Sitat' }).getAttribute('aria-checked')) === 'true',
    );
    await page.keyboard.type('Jeg er ikke trøtt, det er bare øynene mine som vil sove.');
    await sheet.getByRole('button', { name: 'Emma' }).click();
    await settle(page);
    await e2e.shot(page, 'memories-capture-quote-mobile');
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    await sheet.waitFor({ state: 'detached' });
    await page.getByText('Sitatet er lagret').waitFor();
    const firstCard = page.locator('.tl-month .entry', { hasText: 'bare øynene mine' });
    await firstCard.waitFor();
    let saved = (await serverEntries()).find((entry) => entry.text.startsWith('Jeg er ikke trøtt'));
    check(
      'sitatet er lagret hos tjeneren med barnet og dagens dato, og står i tidslinja',
      saved?.type === 'quote' && saved.date === today && saved.childIds.join() === emma.id && (await firstCard.isVisible()),
    );

    // Neste gang: trykk, skriv, lagre – barnet er husket fra sist.
    await openFromDial('Sitat');
    sheet = page.getByRole('dialog', { name: 'Nytt sitat' });
    await sheet.waitFor();
    check('barnet fra sist er valgt på forhånd', (await sheet.getByRole('button', { name: 'Emma' }).getAttribute('aria-pressed')) === 'true');
    await page.keyboard.type('«Kan vi ha lørdag i morgen også?»');
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    await sheet.waitFor({ state: 'detached' });
    await page.locator('.tl-month .entry', { hasText: 'lørdag i morgen' }).waitFor();
    saved = (await serverEntries()).find((entry) => entry.text.includes('lørdag i morgen'));
    check('fire trykk holder: sitatet er lagret med Emma, uten doble anførselstegn', saved?.text === 'Kan vi ha lørdag i morgen også?' && saved.childIds.join() === emma.id, saved?.text);

    // Tomt sitat stoppes ved feltet, og et uheldig trykk utenfor mister ikke teksten.
    await openFromDial('Sitat');
    sheet = page.getByRole('dialog', { name: 'Nytt sitat' });
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    check('et tomt sitat stoppes med en melding ved feltet', await sheet.getByText('Skriv hva som ble sagt.').isVisible());
    await page.keyboard.type('Halvferdig');
    await page.keyboard.press('Escape');
    const discard = page.getByRole('alertdialog', { name: 'Forkaste det du har skrevet?' });
    await discard.waitFor();
    check('Escape med tekst i arket spør før noe forkastes', await discard.isVisible());
    await discard.getByRole('button', { name: 'Fortsett å skrive' }).click();
    check('teksten står igjen etter «Fortsett å skrive»', (await sheet.locator('textarea').first().inputValue()) === 'Halvferdig');
    await sheet.getByRole('button', { name: 'Lukk' }).click();
    await discard.getByRole('button', { name: 'Forkast' }).click();
    await sheet.waitFor({ state: 'detached' });

    // PC: «Nytt minne» i sidemenyen, og Ctrl+Enter lagrer.
    const dpage = kariDesktop.page;
    await e2e.open(dpage, '/');
    await dpage.getByRole('button', { name: 'Nytt minne' }).click();
    await dpage.getByRole('menuitem', { name: /Sitat/ }).click();
    const dsheet = dpage.getByRole('dialog', { name: 'Nytt sitat' });
    await dsheet.waitFor();
    await dpage.keyboard.type('Pappa, hvorfor er månen våken om dagen?');
    await settle(dpage);
    await e2e.shot(dpage, 'memories-capture-quote-desktop');
    await dpage.keyboard.press('Control+Enter');
    await dsheet.waitFor({ state: 'detached' });
    await dpage.locator('.tl-month .entry', { hasText: 'månen våken' }).waitFor();
    check('Ctrl+Enter lagrer fra tastaturet', (await serverEntries()).some((entry) => entry.text.includes('månen våken')));

    // ---------- Milepæl med et forslag ----------

    await openFromDial('Milepæl');
    sheet = page.getByRole('dialog', { name: 'Ny milepæl' });
    await sheet.waitFor();
    check(
      'milepælen har forslag etter alderen til barnet (Emma er i barnehagealder)',
      (await sheet.locator('.cap-suggest select').inputValue()) === 'preschool' &&
        (await page.evaluate(() => document.activeElement?.classList.contains('cap-title-input'))),
    );
    await sheet.getByRole('button', { name: 'Syklet uten støttehjul' }).click();
    check('et trykk på forslaget fyller inn tittelen', (await sheet.locator('.cap-title-input').inputValue()) === 'Syklet uten støttehjul');
    await sheet.getByRole('button', { name: /Notat/ }).click();
    // Feltet dukker opp og får fokus av seg selv.
    await page.waitForFunction(() => document.activeElement?.closest('.field')?.textContent.includes('Notat'));
    await page.keyboard.type('Hele veien bort til postkassene.');
    await settle(page);
    await e2e.shot(page, 'memories-capture-milestone-mobile');
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    await sheet.waitFor({ state: 'detached' });
    await page.locator('.tl-month .entry-milestone').first().waitFor();
    saved = (await serverEntries()).find((entry) => entry.type === 'milestone');
    check('milepælen er lagret med forslaget som tittel og notatet', saved?.text === 'Syklet uten støttehjul' && saved.note === 'Hele veien bort til postkassene.', JSON.stringify(saved));

    // ---------- Bilde fra en ekte JPEG, med datoen fra kameraet ----------

    const summer = withExifDate(await drawJpeg(page, { hue: 32, label: 'Sommer' }), `${year}:06:21 14:03:00`);
    let chooser = page.waitForEvent('filechooser');
    await openFromDial('Bilde');
    await (await chooser).setFiles({ name: 'sommer.jpg', mimeType: 'image/jpeg', buffer: summer });
    sheet = page.getByRole('dialog', { name: 'Nytt bilde' });
    await sheet.waitFor();
    await sheet.locator('.cap-photo.is-ready').waitFor({ timeout: 20_000 });
    check('filvelgeren åpner seg med en gang, og datoen hentes fra bildet', (await sheet.locator('input[type="date"]').inputValue()) === `${year}-06-21`);
    await sheet.getByRole('textbox', { name: 'Bildetekst' }).fill('Første bad i sjøen');
    await settle(page);
    await e2e.shot(page, 'memories-capture-photo-mobile');
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    await sheet.waitFor({ state: 'detached' });
    await page.locator('.tl-month .entry-photo', { hasText: 'Første bad i sjøen' }).waitFor({ timeout: 20_000 });
    saved = (await serverEntries()).find((entry) => entry.type === 'photo');
    check(
      'bildeminnet er lagret med kameraets dato og alle tre utgavene',
      saved?.date === `${year}-06-21` && saved.media.length === 1 && saved.media[0].takenAt === `${year}-06-21T14:03:00` && saved.media[0].width === 1600,
      JSON.stringify(saved?.media),
    );

    // Bilder fra to ulike dager: ett minne per dag er standard.
    const dayA = withExifDate(await drawJpeg(page, { hue: 200, w: 1200, h: 1600 }), `${year}:08:02 10:00:00`);
    const dayB = withExifDate(await drawJpeg(page, { hue: 120 }), `${year}:08:04 18:30:00`);
    chooser = page.waitForEvent('filechooser');
    await openFromDial('Bilde');
    await (await chooser).setFiles([
      { name: 'a.jpg', mimeType: 'image/jpeg', buffer: dayA },
      { name: 'b.jpg', mimeType: 'image/jpeg', buffer: dayB },
    ]);
    sheet = page.getByRole('dialog', { name: 'Nytt bilde' });
    await sheet.locator('.cap-photo.is-ready').nth(1).waitFor({ timeout: 20_000 });
    check(
      'bilder fra to dager gir valget «Ett minne per dag» (valgt) eller «Samle i ett minne»',
      (await sheet.getByRole('radio', { name: 'Ett minne per dag' }).getAttribute('aria-checked')) === 'true' &&
        (await sheet.getByRole('radio', { name: 'Samle i ett minne' }).count()) === 1,
    );
    await settle(page);
    await e2e.shot(page, 'memories-capture-photo-split-mobile');
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    await sheet.waitFor({ state: 'detached' });
    await page.getByText('2 minner er lagret').waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.tl-pending .entry').length === 0, null, { timeout: 20_000 });
    const august = (await serverEntries()).filter((entry) => entry.type === 'photo' && entry.date.slice(5, 7) === '08');
    check('ett minne per dag: to bildeminner med hver sin dato', august.map((entry) => entry.date).sort().join() === `${year}-08-02,${year}-08-04`);

    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await e2e.shot(page, 'memories-timeline-fresh-mobile', { fullPage: true });

    // ---------- Mange minner: filtre, år og uendelig rulling ----------

    const author = { user: { id: user.user.id } };
    const sayings = [
      'Når jeg blir stor skal jeg bli brannbil.',
      'Mamma, du er den beste mammaen i hele verden og i Sverige.',
      'Jeg har ikke sølt, melken bare hoppet ut.',
      'Kan dinosaurer spise taco?',
    ];
    for (let i = 0; i < 46; i += 1) {
      const kid = i % 3 === 0 ? jonas : emma;
      const type = i % 5 === 0 ? 'milestone' : 'quote';
      e2e.seedEntry(family, author, {
        type,
        date: addDays(today, -12 - i * 11),
        text: type === 'milestone' ? `Milepæl nummer ${i}` : sayings[i % sayings.length],
        childIds: [kid.id],
        favorite: i % 7 === 0,
      });
    }
    const hytta = await e2e.seedPhotoEntry(page, family, {
      date: addDays(today, -5),
      text: 'På hytta i høstferien',
      note: 'Vi plukket blåbær til det ble mørkt.',
      childIds: [emma.id, jonas.id],
      photos: [
        { w: 1600, h: 1200, hue: 28, label: 'Hytta' },
        { w: 1200, h: 1600, hue: 190, label: 'Brygga' },
        { w: 1600, h: 1067, hue: 95, label: 'Skogen' },
      ],
    });

    await e2e.open(page, '/');
    await page.locator('.tl-month').first().waitFor();
    const firstBatch = await page.locator('.tl-month .entry').count();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForFunction((n) => document.querySelectorAll('.tl-month .entry').length > n, firstBatch, { timeout: 10_000 });
    const total = (await serverEntries()).length;
    await page.waitForFunction((n) => document.querySelectorAll('.tl-month .entry').length === n, total, { timeout: 10_000 }).catch(() => {});
    check(
      'uendelig rulling henter neste side med markør',
      firstBatch === 40 && (await page.locator('.tl-month .entry').count()) === total,
      `${firstBatch} → ${await page.locator('.tl-month .entry').count()} av ${total}`,
    );
    check('tidslinja ender med en liten avslutning', await page.locator('.tl-end').isVisible());

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('.tl-filters').getByRole('button', { name: 'Sitater' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.tl-month .entry').length > 0 && [...document.querySelectorAll('.tl-month .entry')].every((el) => el.classList.contains('entry-quote')));
    check('filteret «Sitater» viser bare sitater', (await page.locator('.tl-month .entry:not(.entry-quote)').count()) === 0);
    await page.locator('.tl-filters').getByRole('button', { name: 'Jonas' }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.tl-month .entry')].every((el) => el.textContent.includes('Jonas')));
    const jonasQuotes = (await serverEntries()).filter((entry) => entry.type === 'quote' && entry.childIds.includes(jonas.id)).length;
    check('barn og type kan kombineres', (await page.locator('.tl-month .entry').count()) === jonasQuotes, `${await page.locator('.tl-month .entry').count()} / ${jonasQuotes}`);
    await settle(page);
    await e2e.shot(page, 'memories-timeline-filtered-mobile');
    await page.locator('.tl-filters').getByRole('button', { name: 'Alle' }).click();
    await page.locator('.tl-filters').getByRole('button', { name: 'Jonas' }).click();
    await page.locator('.tl-filters').getByRole('button', { name: 'Favoritter' }).click();
    const favorites = (await serverEntries()).filter((entry) => entry.favorite).length;
    await page.waitForFunction((n) => document.querySelectorAll('.tl-month .entry').length === n, favorites, { timeout: 5000 }).catch(() => {});
    check('favorittene for seg', (await page.locator('.tl-month .entry').count()) === favorites && (await page.locator('.tl-month .entry:not(.is-favorite)').count()) === 0);
    await page.locator('.tl-filters').getByRole('button', { name: 'Favoritter' }).click();

    await page.getByRole('button', { name: 'Hopp til år' }).click();
    await page.getByRole('menuitemradio', { name: String(year - 1) }).click();
    await page.waitForFunction((y) => document.querySelector('.tl-month .month-label')?.textContent.endsWith(String(y)), year - 1);
    check('«Hopp til år» begynner lista i desember året før', (await page.locator('.tl-month .month-label').first().textContent()).startsWith('desember'));
    await page.getByRole('button', { name: /Hopp til år/ }).click();
    await page.getByRole('menuitemradio', { name: 'Nyeste først' }).click();
    await page.waitForFunction((y) => document.querySelector('.tl-month .month-label')?.textContent.endsWith(String(y)), year);

    // Stjernen settes rett fra tidslinja – med en gang, og hos tjeneren.
    const hyttaCard = page.locator('.tl-month .entry', { hasText: 'På hytta' });
    await hyttaCard.getByRole('button', { name: 'Merk som favoritt' }).click();
    check('stjernen lyser med en gang', (await hyttaCard.getAttribute('class')).includes('is-favorite'));
    await page.waitForFunction(
      async (url) => (await (await fetch(url)).json()).entry.favorite === true,
      `/api/families/${family.id}/entries/${hytta.id}`,
      { polling: 200, timeout: 5000 },
    );
    check('og er lagret hos tjeneren', true);
    await settle(page);
    await e2e.shot(page, 'memories-timeline-mobile');
    await e2e.open(dpage, '/');
    await dpage.locator('.tl-month').first().waitFor();
    await dpage.waitForFunction(() => [...document.querySelectorAll('.tl-month img')].slice(0, 4).every((img) => img.complete));
    await settle(dpage);
    await e2e.shot(dpage, 'memories-timeline-desktop');
    const dark = await e2e.newPage({ viewport: MOBILE, colorScheme: 'dark', cookie: user.cookie });
    await e2e.open(dark.page, '/');
    await dark.page.locator('.tl-month').first().waitFor();
    await settle(dark.page, 600);
    await e2e.shot(dark.page, 'memories-timeline-dark');

    // ---------- Ett minne ----------

    await hyttaCard.getByRole('button', { name: 'Åpne bildet' }).click();
    await page.waitForURL(`**/minne/${hytta.id}`);
    await page.locator('.ev-slide img').first().waitFor();
    check(
      'minnet vises stort: bilder, tekst, hvem med alder og hvem som skrev det',
      (await page.locator('.ev-slide').count()) === 3 &&
        (await page.locator('.ev-caption').textContent()) === 'På hytta i høstferien' &&
        (await page.locator('.ev-who li').count()) === 2 &&
        (await page.locator('.ev-who').textContent()).includes('Emma, 4 år') &&
        (await page.locator('.ev-byline').textContent()).includes('Skrevet ned av deg'),
    );
    await page.waitForFunction(() => [...document.querySelectorAll('.ev-slide img')].slice(0, 2).every((img) => img.complete && img.naturalWidth > 0));
    await settle(page);
    await e2e.shot(page, 'memories-entry-photo-mobile', { fullPage: true });
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelectorAll('.ev-dot')[1]?.classList.contains('is-on'));
    check('piltastene blar i bildene', true);
    await page.locator('.ev-slide').nth(1).locator('button').click();
    const lightbox = page.getByRole('dialog', { name: 'Bildet i full størrelse' });
    await lightbox.waitFor();
    await lightbox.locator('.ev-lb-full.is-loaded').first().waitFor({ timeout: 10_000 });
    check('et trykk viser bildet i full størrelse', (await lightbox.locator('.ev-lb-count').textContent()).trim() === '2 av 3');
    await settle(page);
    await e2e.shot(page, 'memories-entry-lightbox-mobile');
    await page.keyboard.press('Escape');
    await lightbox.waitFor({ state: 'detached' });

    // Stjerne, endring (tekst og bilder), sletting og angring.
    const favButton = page.locator('.ev-actions').getByRole('button', { name: 'Favoritt' });
    check('skjermen viser at minnet er favoritt', (await favButton.getAttribute('aria-pressed')) === 'true');
    await favButton.click();
    await page.locator('.ev-fav[aria-pressed="false"]').waitFor();
    await page.waitForFunction(
      async (url) => (await (await fetch(url)).json()).entry.favorite === false,
      `/api/families/${family.id}/entries/${hytta.id}`,
      { polling: 200, timeout: 5000 },
    );
    check('stjernen kan tas bort fra skjermen for minnet', true);

    await page.getByRole('button', { name: 'Endre' }).click();
    const edit = page.getByRole('dialog', { name: 'Endre bildene' });
    await edit.waitFor();
    await edit.getByRole('textbox', { name: 'Bildetekst' }).fill('På hytta i høstferien, med bestemor');
    await edit.getByRole('button', { name: 'Fjern bilde 3' }).click();
    chooser = page.waitForEvent('filechooser');
    await edit.getByRole('button', { name: 'Legg til flere bilder' }).click();
    await (await chooser).setFiles({ name: 'ny.jpg', mimeType: 'image/jpeg', buffer: await drawJpeg(page, { hue: 340, label: 'Ny' }) });
    await edit.locator('.cap-photo.is-ready').nth(2).waitFor({ timeout: 20_000 });
    await settle(page);
    await e2e.shot(page, 'memories-entry-edit-mobile');
    await edit.getByRole('button', { name: 'Lagre' }).click();
    await edit.waitFor({ state: 'detached', timeout: 20_000 });
    const afterEdit = (await getJson(page, `/api/families/${family.id}/entries/${hytta.id}`)).entry;
    check(
      'endringen er lagret: ny tekst, ett bilde fjernet og ett lagt til',
      afterEdit.text === 'På hytta i høstferien, med bestemor' &&
        afterEdit.media.length === 3 &&
        afterEdit.media[0].id === hytta.media[0].id &&
        !afterEdit.media.some((media) => media.id === hytta.media[2].id) &&
        (await page.locator('.ev-caption').textContent()) === afterEdit.text,
    );

    await page.getByRole('button', { name: 'Slett' }).click();
    await page.waitForURL((url) => url.pathname === '/');
    const undo = page.getByRole('button', { name: 'Angre' });
    await undo.waitFor();
    // Vår egen kontroll mot tjeneren svarer 404 med vilje (og nettleseren logger det).
    const goneFrom = e2e.problems.length;
    const gone = await getJson(page, `/api/families/${family.id}/entries/${hytta.id}`);
    await page.waitForTimeout(100);
    forgive(/status of 404/, goneFrom);
    check('sletting fjerner minnet og tilbyr «Angre»', gone.status === 404 && (await page.locator('.tl-month .entry', { hasText: 'På hytta' }).count()) === 0);
    await undo.click();
    await page.getByText('Minnet er tilbake').waitFor();
    await page.locator('.tl-month .entry', { hasText: 'På hytta' }).waitFor();
    check('«Angre» henter det tilbake', (await getJson(page, `/api/families/${family.id}/entries/${hytta.id}`)).entry?.id === hytta.id);

    // Et sitat og en milepæl stort, på PC og i mørk drakt.
    const quoteId = (await serverEntries()).find((entry) => entry.text.startsWith('Jeg er ikke trøtt')).id;
    await e2e.open(dpage, `/minne/${quoteId}`);
    await dpage.locator('.ev-quote').waitFor();
    await e2e.shot(dpage, 'memories-entry-quote-desktop');
    await e2e.open(dpage, `/minne/${hytta.id}`);
    await dpage.waitForFunction(() => [...document.querySelectorAll('.ev-slide img')].slice(0, 2).every((img) => img.complete && img.naturalWidth > 0));
    await settle(dpage);
    await e2e.shot(dpage, 'memories-entry-photo-desktop');
    const milestoneId = (await serverEntries()).find((entry) => entry.text === 'Syklet uten støttehjul').id;
    await e2e.open(dark.page, `/minne/${milestoneId}`);
    await dark.page.locator('.ev-milestone').waitFor();
    await e2e.shot(dark.page, 'memories-entry-milestone-dark');

    // ---------- Uten nett ----------

    await e2e.open(page, '/');
    await page.locator('.tl-month').first().waitFor();
    const offlineFrom = e2e.problems.length;
    await kari.context.setOffline(true);
    await openFromDial('Sitat');
    sheet = page.getByRole('dialog', { name: 'Nytt sitat' });
    await sheet.waitFor();
    await page.keyboard.type('Er det natt i Australia nå?');
    await sheet.getByRole('button', { name: 'Lagre' }).click();
    await sheet.waitFor({ state: 'detached' });
    const waitingCard = page.locator('.tl-pending .entry', { hasText: 'Australia' });
    await waitingCard.waitFor();
    await page.locator('.tl-waiting').waitFor();
    check(
      'uten nett: minnet står øverst som «Venter på nett», med en rolig beskjed',
      (await waitingCard.locator('.entry-pending').textContent()).includes('Venter på nett') && (await page.locator('.tl-waiting').isVisible()),
    );
    await settle(page);
    await e2e.shot(page, 'memories-offline-mobile');
    await kari.context.setOffline(false);
    await page.locator('.tl-month .entry', { hasText: 'Australia' }).waitFor({ timeout: 20_000 });
    await page.locator('.tl-pending .entry').waitFor({ state: 'detached' });
    check('med nett igjen sendes det av seg selv, og havner hos tjeneren', (await serverEntries()).some((entry) => entry.text === 'Er det natt i Australia nå?'));
    forgive(/ERR_INTERNET_DISCONNECTED|Failed to fetch|net::ERR/, offlineFrom);

    // Tjeneren sier nei (her: en dato før 1900): «Prøv igjen» og «Forkast».
    const rejectFrom = e2e.problems.length;
    await page.evaluate(async (familyId) => {
      const { outbox } = await import('/js/capture/pending.js');
      const id = crypto.randomUUID();
      await outbox.add({ familyId, entry: { id, type: 'quote', date: '1850-01-01', text: 'Fra oldefars tid' } });
    }, family.id);
    const failed = page.locator('.tl-failed');
    await failed.waitFor();
    check('et minne tjeneren avviser, får tjenerens forklaring og to valg', (await failed.locator('.tl-failed-text').textContent()).length > 5 && (await failed.getByRole('button', { name: 'Prøv igjen' }).isVisible()));
    await settle(page);
    await e2e.shot(page, 'memories-failed-mobile');
    await failed.getByRole('button', { name: 'Forkast' }).click();
    await page.getByRole('alertdialog', { name: 'Forkaste minnet?' }).getByRole('button', { name: 'Forkast' }).click();
    await failed.waitFor({ state: 'detached' });
    check('«Forkast» fjerner det fra enheten', (await page.locator('.tl-pending .entry').count()) === 0);
    forgive(/status of 400/, rejectFrom);

    // ---------- Den som bare kan se ----------

    const bestemor = await e2e.newUserPage('bestemor@example.no', 'Bestemor');
    e2e.addMember(family, bestemor.user, 'viewer');

    // Mens minnene hentes, holder skisser plassen (her gjort treg med vilje).
    await bestemor.page.route('**/entries?*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue().catch(() => {});
    });
    await bestemor.page.goto(`${e2e.url}/`, { waitUntil: 'domcontentloaded' });
    await bestemor.page.locator('.tl-skeleton').waitFor();
    await e2e.shot(bestemor.page, 'memories-timeline-loading');
    await bestemor.page.locator('.tl-month').first().waitFor();
    await bestemor.page.unrouteAll({ behavior: 'ignoreErrors' });
    await e2e.open(bestemor.page, '/');
    await bestemor.page.locator('.tl-month').first().waitFor();
    check(
      'leseren ser minnene, men ingen opptaksknapp og ingen stjerneknapper',
      (await bestemor.page.locator('.capture-btn').count()) === 0 && (await bestemor.page.locator('button.entry-fav').count()) === 0,
    );
    await e2e.open(bestemor.page, '/?ny=sitat');
    await bestemor.page.getByText('ikke legge til nye').waitFor();
    check('snarveien ?ny=sitat åpner ikke arket for en leser', (await bestemor.page.getByRole('dialog').count()) === 0);
    const opened = await bestemor.page.evaluate(async () => (await import('/js/capture/index.js')).openCapture('quote'));
    check('openCapture nekter også når den kalles direkte', opened === false && (await bestemor.page.getByRole('dialog').count()) === 0);
    await e2e.open(bestemor.page, `/minne/${hytta.id}`);
    await bestemor.page.locator('.ev-memory').waitFor();
    check('leseren ser minnet uten å kunne endre eller slette', (await bestemor.page.getByRole('button', { name: /Endre|Slett|favoritt/ }).count()) === 0);

    // ---------- Tilbake-knappen og en økt som går ut midt i en endring ----------

    const per = await e2e.newUserPage('per@example.no', 'Per');
    e2e.addMember(family, per.user, 'editor');
    const perEntry = (await serverEntries()).find((entry) => entry.type === 'quote');
    await e2e.open(per.page, '/');
    await e2e.open(per.page, `/minne/${perEntry.id}`);
    await per.page.getByRole('button', { name: 'Endre' }).click();
    const perSheet = per.page.getByRole('dialog', { name: 'Endre sitatet' });
    await perSheet.waitFor();
    await perSheet.getByRole('textbox').first().fill('En lang omskriving');
    await per.page.goBack();
    const discardEdit = per.page.getByRole('alertdialog', { name: 'Forkaste endringene?' });
    await discardEdit.waitFor();
    check('tilbake-knappen med noe skrevet i arket spør først, og blir på minnet', pathOf(per.page) === `/minne/${perEntry.id}`);
    // Et trykk til på tilbake mens spørsmålet står: ingenting byttes under arket.
    await per.page.goBack();
    await per.page.waitForTimeout(300);
    check(
      'tilbake en gang til mens spørsmålet står, blir også på minnet',
      pathOf(per.page) === `/minne/${perEntry.id}` && (await discardEdit.count()) === 1 && (await perSheet.count()) === 1 &&
        (await per.page.locator('#app-shell').getAttribute('data-route')) === 'entry',
      `${pathOf(per.page)} ${await per.page.locator('#app-shell').getAttribute('data-route')}`,
    );
    await discardEdit.getByRole('button', { name: 'Fortsett å endre' }).click();
    check('teksten står igjen etter «Fortsett å endre»', (await perSheet.getByRole('textbox').first().inputValue()) === 'En lang omskriving');

    // Økta slettes (som ved «Logg ut alle enheter» fra en annen enhet), så trykkes «Lagre».
    const expiredFrom = e2e.problems.length;
    e2e.app.db.run('DELETE FROM sessions WHERE user_id = ?', per.user.user.id);
    await perSheet.getByRole('button', { name: 'Lagre' }).click();
    await per.page.waitForURL(/\/logg-inn\?neste=/);
    await perSheet.locator('.cap-error').waitFor();
    check(
      'utløpt økt: arket med teksten blir stående og sier hva som skjedde',
      (await perSheet.getByRole('textbox').first().inputValue()) === 'En lang omskriving' && /logget ut/.test(await perSheet.locator('.cap-error').textContent()),
    );
    await perSheet.getByRole('button', { name: 'Lukk' }).first().click();
    await per.page.getByRole('alertdialog').getByRole('button', { name: 'Forkast' }).click();
    await perSheet.waitFor({ state: 'detached' });
    await per.page.getByLabel('E-postadresse').fill('per@example.no');
    await per.page.getByRole('button', { name: 'Send meg en kode' }).click();
    await per.page.getByLabel('Engangskode').waitFor();
    await per.page.getByLabel('Engangskode').fill((await per.page.locator('.login-dev-code').textContent()).trim());
    await per.page.waitForURL((url) => url.pathname === `/minne/${perEntry.id}`);
    // Og blir der: appen skal ikke sende videre til forsiden i det økta er på plass.
    await per.page.getByRole('button', { name: 'Endre' }).waitFor();
    await per.page.waitForTimeout(500);
    check('etter ny innlogging er man tilbake på minnet – og blir der', pathOf(per.page) === `/minne/${perEntry.id}`, pathOf(per.page));
    forgive(/401|Unauthorized/, expiredFrom);

    // Et gammelt 401: svaret sier «logg inn», men innloggingen gjelder (brukeren har logget inn
    // på nytt i en annen fane). Appen bekrefter det, og arket lagrer på nytt av seg selv.
    let staleEdit = true;
    await per.page.route('**/api/families/*/entries/*', (route) => {
      if (route.request().method() !== 'PUT' || !staleEdit) return route.continue();
      staleEdit = false;
      return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthorized', message: 'Du må logge inn.' } }) });
    });
    await per.page.getByRole('button', { name: 'Endre' }).click();
    await perSheet.waitFor();
    await perSheet.getByRole('textbox').first().fill('Lagret etter et gammelt 401');
    e2e.app.clock.advance(1000);
    await perSheet.getByRole('button', { name: 'Lagre' }).click();
    const selfSaved = await perSheet.waitFor({ state: 'detached', timeout: 10_000 }).then(() => true, () => false);
    await per.page.unroute('**/api/families/*/entries/*');
    const afterStale = (await serverEntries()).find((entry) => entry.id === perEntry.id);
    check(
      'et gammelt 401 i arket: endringen lagres på nytt av seg selv, uten ny innlogging',
      !staleEdit && selfSaved && afterStale?.text === 'Lagret etter et gammelt 401' && pathOf(per.page) === `/minne/${perEntry.id}`,
      `${staleEdit} ${selfSaved} ${afterStale?.text} ${pathOf(per.page)}`,
    );
    await e2e.open(per.page, `/minne/${perEntry.id}`);

    // ---------- To som endrer det samme minnet ----------

    // Kari endrer notatet og barna mens Per har arket åpent. Pers tekst flettes inn i Karis
    // versjon i stedet for å skrive over den. (Tjenerens klokke står stille i testen: den
    // flyttes, så Karis lagring får et nytt «sist endret».)
    const conflictFrom = e2e.problems.length;
    const entryUrl = `/api/families/${family.id}/entries/${perEntry.id}`;
    const fresh = async () => (await user.get(entryUrl)).body.entry;
    const editOf = (entry, fields) => ({
      type: entry.type, date: entry.date, text: entry.text, note: entry.note, childIds: entry.childIds,
      mediaIds: entry.media.map((media) => media.id), favorite: entry.favorite, baseUpdatedAt: entry.updatedAt, ...fields,
    });
    await per.page.getByRole('button', { name: 'Endre' }).click();
    let both = per.page.getByRole('dialog', { name: 'Endre sitatet' });
    await both.waitFor();
    await both.getByRole('textbox').first().fill('Pers versjon');
    e2e.app.clock.advance(1000);
    await user.put(entryUrl, editOf(await fresh(), { note: 'Karis notat', childIds: [emma.id] }));
    await both.getByRole('button', { name: 'Lagre' }).click();
    await both.waitFor({ state: 'detached' });
    const merged = await fresh();
    check(
      'to endrer samtidig: begges endringer står – flettet, ikke overskrevet',
      merged.text === 'Pers versjon' && merged.note === 'Karis notat' && merged.childIds.join() === emma.id,
      JSON.stringify([merged.text, merged.note, merged.childIds]),
    );

    // Begge endrer teksten: arket sier fra og lagrer ingenting før Per trykker «Lagre» igjen.
    await per.page.getByRole('button', { name: 'Endre' }).click();
    both = per.page.getByRole('dialog', { name: 'Endre sitatet' });
    await both.waitFor();
    await both.getByRole('textbox').first().fill('Pers andre versjon');
    e2e.app.clock.advance(1000);
    await user.put(entryUrl, editOf(await fresh(), { text: 'Karis versjon' }));
    await both.getByRole('button', { name: 'Lagre' }).click();
    await both.locator('.cap-error').waitFor();
    check(
      'begge endret teksten: arket sier fra, og Karis tekst står til Per bestemmer seg',
      /Noen andre har endret sitatet/.test(await both.locator('.cap-error').textContent()) && (await fresh()).text === 'Karis versjon',
    );
    await both.getByRole('button', { name: 'Lagre' }).click();
    await both.waitFor({ state: 'detached' });
    const chosen = await fresh();
    check('«Lagre» igjen bruker Pers tekst, og Karis notat står', chosen.text === 'Pers andre versjon' && chosen.note === 'Karis notat');
    forgive(/status of 409/, conflictFrom);

    // ---------- Utlogging med minner som ikke er sendt ----------

    const ola = await e2e.newUserPage('ola@example.no', 'Ola');
    e2e.addMember(family, ola.user, 'editor');
    await e2e.open(ola.page, '/');
    const olaFrom = e2e.problems.length;
    await ola.page.evaluate(async (familyId) => {
      const { outbox } = await import('/js/capture/pending.js');
      const { store } = await import('/js/store.js');
      await outbox.add({ familyId, userId: store.get().user.id, entry: { id: crypto.randomUUID(), type: 'quote', date: '1850-01-01', text: 'Mammas hemmelige kode' } });
    }, family.id);
    await ola.page.locator('.tl-failed').waitFor();
    await e2e.open(ola.page, '/meg');
    await ola.page.getByRole('button', { name: 'Logg ut', exact: true }).click();
    const unsent = ola.page.getByRole('alertdialog', { name: 'Ett minne er ikke sendt ennå' });
    await unsent.waitFor();
    check('utlogging med et minne som ikke er sendt, spør først', await unsent.getByRole('button', { name: 'Slett og logg ut' }).isVisible());
    await unsent.getByRole('button', { name: 'Slett og logg ut' }).click();
    await ola.page.waitForURL(/\/logg-inn/);
    const leftBehind = await ola.page.evaluate(
      () =>
        new Promise((resolve) => {
          const request = indexedDB.open('minnebok-outbox');
          request.onsuccess = () => {
            const count = request.result.transaction(['items'], 'readonly').objectStore('items').count();
            count.onsuccess = () => resolve(count.result);
          };
          request.onerror = () => resolve(-1);
        }),
    );
    check('etter utlogging ligger minnet ikke lenger på enheten', leftBehind === 0, String(leftBehind));
    forgive(/status of 400/, olaFrom);

    check('ingen feil i nettleseren', e2e.problems.length === 0, e2e.problems.slice(0, 5).join(' | '));
    void pathOf;
  } finally {
    await e2e.close();
  }
}
