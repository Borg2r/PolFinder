// Menneskene i minneboka: innlogging, første gang, konto, familie og deling, barn.
// Alt drives gjennom skjermene slik en bruker ville gjort det, og kontrolleres mot
// tjeneren etterpå. Testen feiler på enhver feil nettleseren melder underveis.

import { addDays, isIsoDate, todayIso } from '../shared/dates.js';
import { DESKTOP, MOBILE } from './helpers.js';

const pathOf = (page) => new URL(page.url()).pathname;
/** Ark og menyer glir inn: vent til de står stille før et skjermbilde. */
const settle = (page, ms = 400) => page.waitForTimeout(ms);
const getJson = (page, url) => page.evaluate((target) => fetch(target).then((response) => (response.ok ? response.json() : { status: response.status })), url);

/** Datoen `years` år før `iso` (29. februar blir 28.). */
function yearsBefore(iso, years) {
  const moved = `${Number(iso.slice(0, 4)) - years}${iso.slice(4)}`;
  return isIsoDate(moved) ? moved : addDays(`${Number(iso.slice(0, 4)) - years}-03-01`, -1);
}

export default async function ({ check, startE2E }) {
  const e2e = await startE2E();
  const today = todayIso();

  /**
   * Noen steg ber med vilje om noe tjeneren avviser (feil kode). Nettleseren logger
   * svaret som en konsollfeil; de ventede fjernes, alt annet blir stående.
   */
  async function expectingRejection(page, pattern, action) {
    const before = e2e.problems.length;
    await action();
    await page.waitForTimeout(100);
    for (let i = e2e.problems.length - 1; i >= before; i -= 1) {
      if (pattern.test(e2e.problems[i])) e2e.problems.splice(i, 1);
    }
  }

  /** Fra innloggingssiden til kodefeltet. Gir koden tjeneren viser i utviklingsmodus. */
  async function requestCode(page, email) {
    await page.getByLabel('E-postadresse').fill(email);
    await page.getByRole('button', { name: 'Send meg en kode' }).click();
    await page.getByLabel('Engangskode').waitFor();
    return (await page.locator('.login-dev-code').textContent()).trim();
  }

  /** En ny «enhet» med samme innlogging som `page` (for skjermbilder i andre størrelser). */
  async function sameUser(page, options) {
    const cookie = (await page.context().cookies()).find((item) => item.httpOnly);
    return e2e.newPage({ ...options, cookie: `${cookie.name}=${cookie.value}` });
  }

  try {
    // ---------- Innlogging ----------

    const kari = await e2e.newPage();
    const page = kari.page;
    await e2e.open(page, '/');
    check('uinnlogget havner på innloggingen', pathOf(page) === '/logg-inn');
    check('innloggingen har merke, overskrift og e-postfelt', (await page.locator('h1').textContent()) === 'Logg inn' && (await page.locator('.brand-mark').count()) > 0);
    await e2e.shot(page, 'people-login-mobile');

    await page.getByLabel('E-postadresse').fill('ikke en adresse');
    await page.getByRole('button', { name: 'Send meg en kode' }).click();
    check('ugyldig adresse gir feilmelding ved feltet', await page.getByText('E-postadressen ser ikke riktig ut.').isVisible());

    const code = await requestCode(page, 'Kari@Example.no ');
    check('kodesteget viser adressen (normalisert) og utviklingskoden', (await page.locator('.login-address').textContent()) === 'kari@example.no' && /^\d{6}$/.test(code));
    const codeField = page.getByLabel('Engangskode');
    check(
      'kodefeltet er laget for engangskoder',
      (await codeField.getAttribute('autocomplete')) === 'one-time-code' && (await codeField.getAttribute('inputmode')) === 'numeric',
    );
    check('ny kode kan ikke bes om med en gang (nedtelling)', await page.getByRole('button', { name: /Send ny kode om \d+ s/ }).isDisabled());
    check('hint om søppelpost', await page.getByText(/Sjekk søppelposten/).isVisible());
    await e2e.shot(page, 'people-login-code-mobile');

    const wrong = code === '000000' ? '111111' : '000000';
    await expectingRejection(page, /400/, async () => {
      // Limes inn med mellomrom: bare sifrene teller, og seks sifre sendes av seg selv.
      await codeField.fill(`${wrong.slice(0, 3)} ${wrong.slice(3)}`);
      await page.getByText(/Koden er feil eller utløpt/).waitFor();
    });
    check('feil kode gir meldingen fra tjeneren, og sifrene står igjen', (await codeField.inputValue()) === wrong && pathOf(page) === '/logg-inn');
    await e2e.shot(page, 'people-login-wrong-code');

    await codeField.fill(code);
    await page.waitForURL('**/velkommen');
    check('riktig kode logger inn, og en ny bruker sendes til velkomsten', true);

    // ---------- Første gang ----------

    await page.getByLabel('Navnet ditt').fill('Kari Hansen');
    await e2e.shot(page, 'people-welcome-name');
    await page.getByRole('button', { name: 'Fortsett' }).click();
    const familyField = page.getByLabel('Navn på minneboka');
    await familyField.waitFor();
    check('minneboka foreslås etter etternavnet', (await familyField.inputValue()) === 'Familien Hansen');
    await e2e.shot(page, 'people-welcome-family');
    await page.getByRole('button', { name: 'Opprett minneboka' }).click();

    await page.getByRole('heading', { name: 'Hvem handler den om?' }).waitFor();
    // Bursdag om tolv dager, så profilen får vise nedtellingen.
    const emmaBorn = yearsBefore(addDays(today, 12), 4);
    await page.getByLabel('Navn', { exact: true }).fill('Emma');
    await page.getByLabel(/Fødselsdato/).fill(emmaBorn);
    await page.getByRole('radio', { name: 'Furu' }).check();
    check('forhåndsvisningen følger skjemaet', (await page.locator('.welcome-preview').textContent()).includes('Emma') && (await page.locator('.welcome-preview').getAttribute('data-child-color')) === 'c2');
    await e2e.shot(page, 'people-welcome-child');
    await page.getByRole('button', { name: 'Legg til og fortsett' }).click();
    await page.waitForURL((url) => url.pathname === '/');
    await page.getByRole('dialog').waitFor();
    check('velkomsten ender på tidslinja med arket for det første minnet', pathOf(page) === '/' && (await page.getByRole('dialog').isVisible()));
    await e2e.shot(page, 'people-welcome-done');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });

    const me = await getJson(page, '/api/me');
    const family = me.families[0];
    const detail = await getJson(page, `/api/families/${family.id}`);
    const emma = detail.children[0];
    check(
      'tjeneren har brukeren, minneboka og barnet',
      me.user.name === 'Kari Hansen' && family?.name === 'Familien Hansen' && family.role === 'owner' && emma?.name === 'Emma' && emma.birthdate === emmaBorn && emma.color === 'c2',
    );

    // ---------- Familien: invitasjon ----------

    await e2e.open(page, '/familie');
    check('familiesiden viser minneboka og meg som eier', (await page.locator('h1').textContent()) === 'Familien Hansen' && (await page.locator('[data-member]').textContent()).includes('deg') && (await page.locator('[data-member]').textContent()).includes('Eier'));

    await page.getByRole('button', { name: 'Legg til', exact: true }).click();
    const inviteSheet = page.getByRole('dialog', { name: 'Legg til i familien' });
    await inviteSheet.getByLabel('E-postadresse').fill('bestemor@example.no');
    await inviteSheet.getByLabel(/Navn/).fill('Bestemor');
    await inviteSheet.getByRole('radio', { name: 'Kan se' }).click();
    check('arket forklarer at de må logge inn med adressen', await inviteSheet.getByText(/logger inn med akkurat denne adressen/).isVisible());
    await settle(page);
    await e2e.shot(page, 'people-family-invite-sheet');
    await inviteSheet.getByRole('button', { name: 'Send invitasjon' }).click();
    await page.locator('[data-invite]').waitFor();
    const pendingRow = page.locator('[data-invite]');
    check(
      'invitasjonen står som ventende, og e-posten er sendt',
      (await pendingRow.textContent()).includes('bestemor@example.no') && (await pendingRow.textContent()).includes('Kan se') && e2e.app.sent.some((mail) => mail.to === 'bestemor@example.no'),
    );
    await settle(page);
    await e2e.shot(page, 'people-family-mobile', { fullPage: true });

    // Den inviterte logger inn på sin egen enhet. Med åpen registrering blir ingen med av å
    // logge inn: velkomsten spør først. Etter «Bli med» er hun med, uten å bli bedt om å
    // lage en minnebok.
    const bestemor = await e2e.newPage();
    await e2e.open(bestemor.page, '/logg-inn');
    const bestemorCode = await requestCode(bestemor.page, 'bestemor@example.no');
    await bestemor.page.getByLabel('Engangskode').fill(bestemorCode);
    await bestemor.page.waitForURL('**/velkommen');
    await bestemor.page.getByRole('heading', { name: 'Du er invitert til Familien Hansen' }).waitFor();
    const bestemorAsked = await getJson(bestemor.page, '/api/me');
    check(
      'innloggingen alene gjør henne ikke til medlem: invitasjonen venter på et ja',
      bestemorAsked.families.length === 0 && bestemorAsked.invites.length === 1 &&
        (await bestemor.page.getByRole('button', { name: 'Nei takk' }).count()) === 1,
    );
    await bestemor.page.getByRole('button', { name: 'Bli med' }).click();
    await bestemor.page.getByRole('heading', { name: 'Velkommen til Familien Hansen' }).waitFor();
    check('den inviterte blir bare spurt om navnet', (await bestemor.page.getByLabel('Navn på minneboka').count()) === 0 && (await bestemor.page.locator('.welcome-step').count()) === 0);
    await e2e.shot(bestemor.page, 'people-welcome-invited');
    await bestemor.page.getByLabel('Navnet ditt').fill('Bestemor');
    await bestemor.page.getByRole('button', { name: 'Fortsett' }).click();
    await bestemor.page.waitForURL((url) => url.pathname === '/');
    const bestemorMe = await getJson(bestemor.page, '/api/me');
    check('den inviterte er med i familien som leser', bestemorMe.families.length === 1 && bestemorMe.families[0].id === family.id && bestemorMe.families[0].role === 'viewer');

    // ---------- Den som bare kan se ----------

    await e2e.open(bestemor.page, '/familie');
    check(
      'leseren ser medlemmene, men ingen måter å endre dem på',
      (await bestemor.page.locator('[data-member]').count()) === 2 &&
        (await bestemor.page.getByRole('button', { name: 'Legg til', exact: true }).count()) === 0 &&
        (await bestemor.page.locator('.fam-role-button').count()) === 0 &&
        (await bestemor.page.getByRole('button', { name: 'Gi nytt navn' }).count()) === 0 &&
        (await bestemor.page.getByRole('button', { name: 'Slett' }).count()) === 0 &&
        (await bestemor.page.getByRole('button', { name: 'Forlat minneboka' }).count()) === 1,
    );
    check('andres adresser er skjult for leseren', (await bestemor.page.locator('[data-member]', { hasText: 'Kari' }).textContent()).includes('ka•••@example.no'));
    await e2e.shot(bestemor.page, 'people-family-viewer', { fullPage: true });
    await e2e.open(bestemor.page, '/barn');
    check('leseren kan ikke legge til barn', (await bestemor.page.getByRole('button', { name: 'Legg til barn' }).count()) === 0 && (await bestemor.page.locator('.child-card').count()) === 1);
    await e2e.open(bestemor.page, `/barn/${emma.id}`);
    check(
      'leseren ser profilen uten redigering og uten «Nytt minne»',
      (await bestemor.page.locator('h1').textContent()) === 'Emma' &&
        (await bestemor.page.getByRole('button', { name: 'Rediger profilen' }).count()) === 0 &&
        (await bestemor.page.getByRole('button', { name: /Nytt minne/ }).count()) === 0,
    );

    // ---------- Familien: roller, invitasjoner, siste eier ----------

    await e2e.open(page, '/familie');
    check('den inviterte står nå som medlem, ikke som invitert', (await page.locator('[data-member]').count()) === 2 && (await page.locator('[data-invite]').count()) === 0);
    await page.getByRole('button', { name: /Rollen til Bestemor: Kan se/ }).click();
    await settle(page, 200);
    await e2e.shot(page, 'people-family-role-menu');
    await page.getByRole('menuitemradio', { name: /Kan bidra/ }).click();
    await page.getByRole('button', { name: /Rollen til Bestemor: Kan bidra/ }).waitFor();
    const afterRole = await getJson(page, `/api/families/${family.id}`);
    check('rollen er endret på tjeneren', afterRole.members.find((member) => member.name === 'Bestemor')?.role === 'editor');
    await e2e.open(bestemor.page, '/barn');
    check('med ny rolle kan hun bidra', (await bestemor.page.getByRole('button', { name: 'Legg til barn' }).count()) === 1);

    await page.getByRole('button', { name: 'Legg til', exact: true }).click();
    await inviteSheet.getByLabel('E-postadresse').fill('onkel@example.no');
    await inviteSheet.getByRole('button', { name: 'Send invitasjon' }).click();
    await page.locator('[data-invite]').waitFor();
    await page.getByRole('button', { name: 'Invitasjonen til onkel@example.no' }).click();
    await page.getByRole('menuitem', { name: 'Trekk tilbake' }).click();
    await page.locator('[data-invite]').waitFor({ state: 'detached' });
    check('en invitasjon kan trekkes tilbake', ((await getJson(page, `/api/families/${family.id}`)).invites ?? []).length === 0);

    // Åpen registrering: en som alt har bruker og sin egen minnebok, blir ikke lagt til
    // uten å si ja selv. Invitasjonen venter øverst på tidslinja.
    const nabo = await e2e.newUserPage('nabo@example.no', 'Nils Nabo');
    e2e.seedFamily(nabo.user, 'Familien Nabo');
    await page.getByRole('button', { name: 'Legg til', exact: true }).click();
    await inviteSheet.getByLabel('E-postadresse').fill('nabo@example.no');
    await inviteSheet.getByRole('radio', { name: 'Kan bidra' }).click();
    await inviteSheet.getByRole('button', { name: 'Send invitasjon' }).click();
    await page.locator('[data-invite]').waitFor();
    const naboBefore = (await nabo.user.get('/api/me')).body;
    check(
      'en som alt har bruker, er invitert – ikke lagt til',
      naboBefore.families.length === 1 && naboBefore.invites.length === 1 && naboBefore.invites[0].family.name === 'Familien Hansen',
    );
    // Logger han inn med kode på en ny enhet, er han fortsatt ikke med. Appen åpner hans
    // egen minnebok (ikke «Familien Hansen», som kommer først i alfabetet), og spør.
    const naboNew = await e2e.newPage();
    await e2e.open(naboNew.page, '/logg-inn');
    const naboCode = await requestCode(naboNew.page, 'nabo@example.no');
    await naboNew.page.getByLabel('Engangskode').fill(naboCode);
    await naboNew.page.waitForURL((url) => url.pathname === '/');
    await naboNew.page.getByRole('region', { name: 'Invitasjoner' }).getByText('Bli med i Familien Hansen?').waitFor();
    const naboNewState = await naboNew.page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return { familyId: store.get().familyId, families: store.get().families.map((item) => item.name) };
    });
    check(
      'ny innlogging med kode: ikke med, egen minnebok åpen, og spørsmålet står der',
      naboNewState.families.join() === 'Familien Nabo' && naboNewState.familyId === naboBefore.families[0].id &&
        (await nabo.user.get(`/api/families/${family.id}`)).status === 404,
    );
    await naboNew.context.close();
    await e2e.open(nabo.page, '/');
    const offer = nabo.page.getByRole('region', { name: 'Invitasjoner' });
    await offer.getByText('Bli med i Familien Hansen?').waitFor();
    check('invitasjonen står øverst på tidslinja, med hvem som sendte den', (await offer.textContent()).includes('Kari Hansen har invitert deg'));
    await e2e.shot(nabo.page, 'people-invite-offer');
    await offer.getByRole('button', { name: 'Bli med' }).click();
    await offer.waitFor({ state: 'detached' });
    const naboAfter = (await nabo.user.get('/api/me')).body;
    const naboOpen = await nabo.page.evaluate(async () => (await import('/js/store.js')).store.get().familyId);
    check(
      '«Bli med»: med i minneboka som bidragsyter, og den er åpen',
      naboAfter.families.some((item) => item.id === family.id && item.role === 'editor') && naboAfter.invites.length === 0 && naboOpen === family.id,
    );

    // Uten egen minnebok kommer invitasjonen som første steg i velkomsten – og «Nei takk»
    // går videre til å lage sin egen.
    const tante = await e2e.newUserPage('tante@example.no', 'Tante Tove');
    await page.getByRole('button', { name: 'Legg til', exact: true }).click();
    await inviteSheet.getByLabel('E-postadresse').fill('tante@example.no');
    await inviteSheet.getByRole('button', { name: 'Send invitasjon' }).click();
    await page.locator('[data-invite]').waitFor();
    await e2e.open(tante.page, '/');
    await tante.page.waitForURL('**/velkommen');
    await tante.page.getByRole('heading', { name: 'Du er invitert til Familien Hansen' }).waitFor();
    await e2e.shot(tante.page, 'people-welcome-invites');
    await tante.page.getByRole('button', { name: 'Nei takk' }).click();
    await tante.page.getByLabel('Navn på minneboka').waitFor();
    await e2e.open(page, '/familie');
    check(
      '«Nei takk»: invitasjonen er borte for begge, og velkomsten går videre',
      (await page.locator('[data-invite]').count()) === 0 && ((await tante.user.get('/api/me')).body.invites ?? []).length === 0,
    );

    await page.getByRole('button', { name: 'Forlat minneboka' }).click();
    check('eneste eier får forklart hvorfor hun ikke kan forlate', await page.getByText(/Du er den eneste eieren/).isVisible());
    await settle(page);

    const kariDesktop = await sameUser(page, { viewport: DESKTOP });
    await e2e.open(kariDesktop.page, '/familie');
    await e2e.shot(kariDesktop.page, 'people-family-desktop', { fullPage: true });
    const kariDark = await sameUser(page, { viewport: MOBILE, colorScheme: 'dark' });
    await e2e.open(kariDark.page, '/familie');
    await e2e.shot(kariDark.page, 'people-family-dark', { fullPage: true });

    // ---------- Barna ----------

    const author = { user: { id: me.user.id } };
    e2e.seedEntry(family, author, { type: 'milestone', date: addDays(emmaBorn, 400), text: 'Første skritt', note: 'Fra sofaen til pappa – tre skritt, og så rett ned på rumpa.', childIds: [emma.id] });
    e2e.seedEntry(family, author, { type: 'milestone', date: addDays(emmaBorn, 880), text: 'Sluttet med bleie', childIds: [emma.id] });
    e2e.seedEntry(family, author, { type: 'milestone', date: addDays(today, -20), text: 'Syklet uten støttehjul', note: 'Hele veien bort til postkassene.', childIds: [emma.id], favorite: true });
    const sayings = [
      'Pappa, hvorfor er månen våken om dagen?',
      'Jeg er ikke trøtt, det er bare øynene mine som vil sove.',
      'Når jeg blir stor skal jeg bli brannbil.',
      'Kan vi ha lørdag i morgen også?',
    ];
    for (let i = 0; i < 14; i += 1) {
      e2e.seedEntry(family, author, { type: 'quote', date: addDays(today, -3 - i * 9), text: sayings[i % sayings.length], childIds: [emma.id], favorite: i === 1 });
    }
    await e2e.seedPhotoEntry(page, family, { date: addDays(today, -6), text: 'På hytta', childIds: [emma.id], photos: [{ w: 1600, h: 1200, hue: 28 }, { w: 1200, h: 1600, hue: 190 }] });
    await e2e.seedPhotoEntry(page, family, { date: addDays(today, -40), text: 'Første snø', childIds: [emma.id], photos: [{ w: 1600, h: 1067, hue: 210 }] });
    await e2e.seedPhotoEntry(page, family, { date: addDays(today, -75), childIds: [emma.id], photos: [{ w: 1200, h: 1200, hue: 95 }] });

    await e2e.open(page, '/barn');
    check('lista har et kort for Emma med alder', (await page.locator('.child-card').count()) === 1 && /3 år 11 mnd/.test(await page.locator('.child-card').textContent()));
    // Tastaturbrukere skal tilbake til knappen de kom fra når arket lukkes – ikke til toppen av siden.
    const addChildButton = page.getByRole('button', { name: 'Legg til barn' });
    await addChildButton.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: 'Nytt barn' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Nytt barn' }).waitFor({ state: 'detached' });
    check('fokus går tilbake til knappen når arket lukkes', await addChildButton.evaluate((el) => el === document.activeElement));
    await addChildButton.click();
    const addSheet = page.getByRole('dialog', { name: 'Nytt barn' });
    await addSheet.getByRole('button', { name: 'Legg til', exact: true }).click();
    check('et barn uten navn stoppes ved feltet', await addSheet.getByText('Skriv inn navnet.').isVisible());
    await addSheet.getByLabel('Navn', { exact: true }).fill('Jonas');
    check(
      'feilen forsvinner når navnet er skrevet inn',
      (await addSheet.getByText('Skriv inn navnet.').count()) === 0 && (await addSheet.locator('[aria-invalid="true"]').count()) === 0,
    );
    await addSheet.getByLabel(/Fødselsdato/).fill(addDays(today, -200));
    check('neste ledige farge er valgt', await addSheet.getByRole('radio', { name: 'Korall' }).isChecked());
    await settle(page);
    await e2e.shot(page, 'people-children-add-sheet');
    await addSheet.getByRole('button', { name: 'Legg til', exact: true }).click();
    await page.locator('.child-card').nth(1).waitFor();
    check('det nye barnet står i lista', (await page.locator('.child-card').nth(1).textContent()).includes('Jonas'));
    await settle(page);
    await e2e.shot(page, 'people-children-mobile');

    await page.locator('.child-card').first().click();
    await page.waitForURL(`**/barn/${emma.id}`);
    await page.locator('.child-ms').first().waitFor();
    const stats = await page.locator('.child-stat-count').allTextContents();
    check('profilen viser navn, alder, bursdag og tall', (await page.locator('h1').textContent()) === 'Emma' && (await page.locator('.child-age').textContent()) === '3 år 11 mnd' && (await page.locator('.child-soon').textContent()).includes('fyller 4 år om 12 dager') && stats.join(',') === '3,14,3', stats.join(','));
    const milestoneAges = await page.locator('.child-ms-age').allTextContents();
    check('milepælene står som en tidslinje med alderen ved hver', (await page.locator('.child-ms').count()) === 3 && milestoneAges.includes('1 år 1 mnd'), milestoneAges.join(' | '));
    await settle(page);
    await e2e.shot(page, 'people-child-mobile', { fullPage: true });

    await page.getByRole('radio', { name: 'Sitater' }).click();
    await page.locator('.child-quotes article').first().waitFor();
    check('sitatene hentes side for side', (await page.locator('.child-quotes article').count()) === 12 && (await page.getByRole('button', { name: 'Vis flere' }).isVisible()));
    await page.getByRole('button', { name: 'Vis flere' }).click();
    await page.locator('.child-quotes article').nth(13).waitFor();
    check('«Vis flere» henter resten', (await page.locator('.child-quotes article').count()) === 14 && (await page.getByRole('button', { name: 'Vis flere' }).count()) === 0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await e2e.shot(page, 'people-child-quotes-mobile');

    await page.getByRole('radio', { name: 'Bilder' }).click();
    await page.locator('.child-photo img').first().waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('.child-photo img')].every((img) => img.complete && img.naturalWidth > 0));
    check('bildene vises i et rutenett, ett per bildeminne', (await page.locator('.child-photo').count()) === 3 && (await page.locator('.child-photo-more').textContent()).trim() === '2');
    await settle(page);
    await e2e.shot(page, 'people-child-photos-mobile', { fullPage: true });

    // «Nytt minne om Emma» åpner arket med barnet valgt.
    await page.getByRole('button', { name: 'Nytt minne om Emma' }).click();
    await page.getByRole('menuitem', { name: /Sitat/ }).click();
    await page.getByRole('dialog').waitFor();
    check('«Nytt minne om Emma» åpner arket for et nytt minne', await page.getByRole('dialog').isVisible());
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });

    // ---------- Redigering av profilen ----------

    await page.getByRole('button', { name: 'Rediger profilen' }).click();
    const editSheet = page.getByRole('dialog', { name: 'Rediger profilen' });
    await editSheet.getByLabel('Navn', { exact: true }).fill('Emma Sofie');
    await editSheet.getByRole('radio', { name: 'Blå' }).check();
    const jpeg = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 900;
      canvas.height = 1200;
      const g = canvas.getContext('2d');
      g.fillStyle = '#e8c9a8';
      g.fillRect(0, 0, 900, 1200);
      g.fillStyle = '#7a4a34';
      g.beginPath();
      g.arc(450, 520, 260, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#f4e6d6';
      g.beginPath();
      g.arc(450, 560, 200, 0, Math.PI * 2);
      g.fill();
      return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
    });
    await editSheet.locator('[data-testid="child-photo-input"]').setInputFiles({ name: 'emma.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg, 'base64') });
    await editSheet.locator('.avatar-img[src^="blob:"]').waitFor();
    check('valgt bilde forhåndsvises i arket', await editSheet.getByRole('button', { name: 'Bytt bilde' }).isVisible());
    await settle(page);
    await e2e.shot(page, 'people-child-edit-sheet');
    await editSheet.getByRole('button', { name: 'Lagre' }).click();
    await editSheet.waitFor({ state: 'detached' });
    await page.locator('.child-head .avatar-img').waitFor();
    const edited = (await getJson(page, `/api/families/${family.id}`)).children.find((child) => child.id === emma.id);
    check('navn, farge og profilbilde er lagret', edited.name === 'Emma Sofie' && edited.color === 'c4' && Boolean(edited.avatarMediaId) && (await page.locator('h1').textContent()) === 'Emma Sofie');
    const avatarOk = await page.evaluate(async (url) => (await fetch(url)).headers.get('content-type'), `/api/families/${family.id}/media/${edited.avatarMediaId}/thumb`);
    check('profilbildet kan hentes fra tjeneren', avatarOk === 'image/jpeg');
    await page.waitForFunction(() => {
      const img = document.querySelector('.child-head .avatar-img');
      return img && img.complete && img.naturalWidth > 0;
    });
    await page.getByRole('radio', { name: 'Milepæler' }).click();
    await page.locator('.child-ms').first().waitFor();
    await settle(page, 4800); // la beskjeden nederst gå bort før skjermbildet
    await e2e.shot(page, 'people-child-edited-mobile');

    // Arkivering: Jonas flyttes ned under «Arkiverte».
    const jonas = (await getJson(page, `/api/families/${family.id}`)).children.find((child) => child.name === 'Jonas');
    await e2e.open(page, `/barn/${jonas.id}`);
    await page.getByRole('button', { name: 'Rediger profilen' }).click();
    await editSheet.getByRole('button', { name: 'Arkiver' }).click();
    await editSheet.waitFor({ state: 'detached' });
    check('arkivert profil sier fra', await page.getByText(/Jonas er arkivert\. Minnene er her fortsatt/).isVisible());
    await e2e.open(page, '/barn');
    check('arkiverte barn ligger sammenslått nederst', (await page.locator('.child-card').count()) === 1 && (await page.locator('.child-archived-summary').textContent()).includes('Arkiverte') && !(await page.locator('.child-archived-item').isVisible()));
    await page.locator('.child-archived-summary').click();
    check('og kan brettes ut', (await page.locator('.child-archived-item').textContent()).includes('Jonas'));
    await settle(page);
    await e2e.shot(page, 'people-children-archived');

    // Skjermbilder i de andre størrelsene.
    await e2e.open(kariDesktop.page, '/barn');
    await e2e.shot(kariDesktop.page, 'people-children-desktop');
    await e2e.open(kariDesktop.page, `/barn/${emma.id}`);
    await kariDesktop.page.locator('.child-ms').first().waitFor();
    await e2e.shot(kariDesktop.page, 'people-child-desktop', { fullPage: true });
    await kariDesktop.page.getByRole('radio', { name: 'Bilder' }).click();
    await kariDesktop.page.waitForFunction(() => {
      const images = [...document.querySelectorAll('.child-photo img')];
      return images.length === 3 && images.every((img) => img.complete && img.naturalWidth > 0);
    });
    await settle(kariDesktop.page);
    await e2e.shot(kariDesktop.page, 'people-child-photos-desktop', { fullPage: true });
    await e2e.open(kariDark.page, `/barn/${emma.id}`);
    await kariDark.page.locator('.child-ms').first().waitFor();
    await e2e.shot(kariDark.page, 'people-child-dark', { fullPage: true });
    await e2e.open(kariDark.page, '/barn');
    await e2e.shot(kariDark.page, 'people-children-dark');

    // ---------- Kontoen ----------

    await e2e.open(page, '/meg');
    const nameField = page.getByLabel('Navn', { exact: true });
    check('kontoen viser navn og adresse, og adressen kan ikke endres', (await nameField.inputValue()) === 'Kari Hansen' && (await page.getByLabel('E-postadresse').getAttribute('readonly')) !== null);
    check('«Lagre» venter på en endring', await page.getByRole('button', { name: 'Lagre' }).isDisabled());
    await nameField.fill('Kari H.');
    await page.getByRole('button', { name: 'Lagre' }).click();
    await page.getByText('Navnet er lagret').waitFor();
    check('navnet er endret på tjeneren og i toppen av siden', (await getJson(page, '/api/me')).user.name === 'Kari H.' && (await page.locator('.acct-who-name').textContent()) === 'Kari H.');
    await e2e.shot(page, 'people-account-mobile', { fullPage: true });
    await e2e.open(kariDesktop.page, '/meg');
    await e2e.shot(kariDesktop.page, 'people-account-desktop');

    // Flere minnebøker: bytt hvilken som er åpen.
    const hytta = (await page.evaluate(() => fetch('/api/families', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Hytteboka' }) }).then((response) => response.json()))).family;
    await e2e.open(page, '/meg');
    await page.getByRole('radio', { name: /Hytteboka/ }).click();
    await page.getByRole('radio', { name: /Hytteboka/, checked: true }).waitFor();
    await e2e.shot(page, 'people-account-families');
    await e2e.open(page, '/familie');
    check('byttet minnebok er den som åpnes', (await page.locator('h1').textContent()) === 'Hytteboka');

    // ---------- Navn og sletting av en minnebok ----------

    await page.getByRole('button', { name: 'Gi nytt navn' }).click();
    const renameSheet = page.getByRole('dialog', { name: 'Gi minneboka nytt navn' });
    await renameSheet.getByLabel('Navn på minneboka').fill('Hytta på Golsfjellet');
    await renameSheet.getByRole('button', { name: 'Lagre' }).click();
    await renameSheet.waitFor({ state: 'detached' });
    check('minneboka har fått nytt navn', (await page.locator('h1').textContent()) === 'Hytta på Golsfjellet');

    await page.getByRole('button', { name: 'Slett', exact: true }).click();
    const deleteSheet = page.getByRole('alertdialog', { name: 'Slette minneboka?' });
    const deleteButton = deleteSheet.getByRole('button', { name: 'Slett for godt' });
    check('sletting forklarer hva som forsvinner, og venter på navnet', (await deleteSheet.getByText(/minnene, bildene, bøkene og profilene til barna/).isVisible()) && (await deleteButton.isDisabled()));
    await deleteSheet.getByRole('textbox').fill('hytta på golsfjellet ');
    await settle(page);
    await e2e.shot(page, 'people-family-delete-sheet');
    await deleteButton.click();
    await page.waitForURL((url) => url.pathname === '/');
    const afterDelete = await getJson(page, '/api/me');
    check('minneboka er slettet, og den andre er åpen igjen', afterDelete.families.length === 1 && afterDelete.families[0].id === family.id && !afterDelete.families.some((item) => item.id === hytta.id));

    // ---------- Utlogging ----------

    await e2e.open(bestemor.page, '/meg');
    await bestemor.page.getByRole('button', { name: 'Logg ut', exact: true }).click();
    await bestemor.page.waitForURL('**/logg-inn');
    check('«Logg ut» ender på innloggingen, og kjeksen virker ikke lenger', (await getJson(bestemor.page, '/api/me')).status === 401);

    // En lenke med tabulator i ?neste= peker ut av appen når nettleseren har tolket den
    // («/<tab>/example.org» blir «//example.org»). Innloggingen skal ende i appen.
    e2e.app.clock.advance(2 * 60_000);
    await e2e.open(bestemor.page, '/logg-inn?neste=%2F%09%2Fexample.org%2F');
    const againCode = await requestCode(bestemor.page, 'bestemor@example.no');
    await bestemor.page.getByLabel('Engangskode').fill(againCode);
    const landed = await bestemor.page
      .locator('#app-shell[data-route="timeline"]')
      .waitFor({ timeout: 10_000 })
      .then(() => true, () => false);
    check('?neste= som peker ut av appen, ender på tidslinja', landed && pathOf(bestemor.page) === '/', pathOf(bestemor.page));

    await e2e.open(page, '/meg');
    await page.getByRole('button', { name: 'Logg ut alle enheter' }).click();
    const confirmSheet = page.getByRole('alertdialog', { name: 'Logge ut alle enheter?' });
    await confirmSheet.getByRole('button', { name: 'Logg ut alle' }).click();
    await page.waitForURL('**/logg-inn');
    // Den andre enheten oppdager at innloggingen er borte – og tjeneren ber nettleseren der
    // tømme mellomlageret for familiens bilder.
    const clearedThere = kariDesktop.page
      .waitForResponse((response) => response.url().endsWith('/api/auth/clear-cache') && response.request().method() === 'POST', { timeout: 10_000 })
      .then(async (response) => (await response.allHeaders())['clear-site-data'] === '"cache"', () => false);
    await e2e.open(kariDesktop.page, '/meg');
    await kariDesktop.page.waitForURL('**/logg-inn');
    check('«Logg ut alle enheter» logger også ut de andre enhetene', pathOf(kariDesktop.page) === '/logg-inn');
    check('og den andre enheten blir bedt om å tømme mellomlageret', await clearedThere);

    // Innloggingen i stort format og i mørk drakt.
    await e2e.shot(kariDesktop.page, 'people-login-desktop');
    const darkLogin = await e2e.newPage({ viewport: MOBILE, colorScheme: 'dark' });
    await e2e.open(darkLogin.page, '/logg-inn');
    await e2e.shot(darkLogin.page, 'people-login-dark');

    // ---------- Et sent 401 logger ikke ut en ny innlogging ----------
    //
    // To faner deler kjeks. Innloggingen avsluttes fra en annen enhet mens fane B har et kall
    // på vei med den gamle kjeksen, og svaret (401) blir forsinket. I mellomtiden logger
    // brukeren inn på nytt i fane A. Når det sene svaret kommer fram i B, skal den nye
    // innloggingen leve videre – i begge fanene.
    const fetter = await e2e.newUserPage('fetter@example.no', 'Fetter');
    const fetterFamily = e2e.seedFamily(fetter.user, 'Familien Dahl');
    const tabA = fetter.page;
    await e2e.open(tabA, '/');
    const tabB = await fetter.context.newPage();
    await e2e.open(tabB, '/');
    await fetter.user.post('/api/auth/logout-all');
    let answered;
    let release;
    const staleStatus = new Promise((resolve) => (answered = resolve));
    const held = new Promise((resolve) => (release = resolve));
    await tabB.route('**/api/families/*/children', async (route) => {
      const response = await route.fetch();
      answered(response.status());
      await held;
      await route.fulfill({ response });
    });
    const authCalls = [];
    tabB.on('request', (request) => {
      if (request.url().includes('/api/auth/')) authCalls.push(new URL(request.url()).pathname);
    });
    const lateCall = tabB.evaluate(
      (fid) => import('/js/api.js').then(({ api }) => api.children(fid)).then(() => 'ok', (error) => error.code),
      fetterFamily.id,
    );
    const firstAnswer = await staleStatus;
    await e2e.open(tabA, '/');
    await tabA.waitForURL('**/logg-inn');
    await tabA.getByLabel('Engangskode').fill(await requestCode(tabA, 'fetter@example.no'));
    await tabA.locator('#app-shell[data-route="timeline"]').waitFor({ timeout: 10_000 });
    const probed = tabB.waitForResponse((response) => response.url().endsWith('/api/me'), { timeout: 10_000 }).catch(() => null);
    release();
    const lateResult = await lateCall;
    await probed;
    await settle(tabB, 800);
    const stillIn = (await getJson(tabA, '/api/me')).user?.email === 'fetter@example.no';
    const cookieKept = (await fetter.context.cookies()).some((item) => item.httpOnly);
    check(
      'et sent 401 fra før en ny innlogging, logger ikke ut den nye',
      firstAnswer === 401 && lateResult === 'unauthorized' && stillIn && cookieKept && authCalls.length === 0,
      `${firstAnswer} ${lateResult} ${stillIn} ${cookieKept} ${authCalls.join(',')}`,
    );
    const tabBUser = await tabB.evaluate(async () => (await import('/js/store.js')).store.get().user?.email ?? null);
    check('og fanen som fikk det sene svaret, er fortsatt innlogget', tabBUser === 'fetter@example.no' && pathOf(tabB) === '/', `${tabBUser} ${pathOf(tabB)}`);

    // Det samme når det sene svaret går til utboksen. Den stopper ved et 401 til brukeren er
    // innlogget igjen – og viser det seg at svaret var gammelt, skal den fortsette av seg
    // selv, ikke vente til siden lastes på nytt.
    const savedTexts = () => e2e.app.db.all('SELECT text FROM entries WHERE family_id = ?', fetterFamily.id).map((row) => row.text);
    async function captureQuote(text) {
      await tabB.locator('.bar .capture-btn').click();
      await tabB.getByRole('dialog', { name: 'Nytt minne' }).getByRole('button', { name: 'Sitat' }).click();
      const sheet = tabB.getByRole('dialog', { name: 'Nytt sitat' });
      await sheet.waitFor();
      await tabB.keyboard.type(text);
      await sheet.getByRole('button', { name: 'Lagre' }).click();
      await sheet.waitFor({ state: 'detached' });
    }
    e2e.app.clock.advance(2 * 60_000);
    await tabB.evaluate(() => fetch('/api/auth/logout-all', { method: 'POST' }));
    let outboxAnswered;
    let outboxRelease;
    const outboxStatus = new Promise((resolve) => (outboxAnswered = resolve));
    const outboxHeld = new Promise((resolve) => (outboxRelease = resolve));
    let firstPut = true;
    await tabB.route('**/api/families/*/entries/*', async (route) => {
      if (route.request().method() !== 'PUT' || !firstPut) return route.continue();
      firstPut = false;
      const response = await route.fetch();
      outboxAnswered(response.status());
      await outboxHeld;
      await route.fulfill({ response });
    });
    await captureQuote('Første sitat fra fane B');
    const putAnswer = await outboxStatus;
    await e2e.open(tabA, '/');
    await tabA.waitForURL('**/logg-inn');
    await tabA.getByLabel('Engangskode').fill(await requestCode(tabA, 'fetter@example.no'));
    await tabA.locator('#app-shell[data-route="timeline"]').waitFor({ timeout: 10_000 });
    // Fanen som logget inn, lukkes: ellers kunne dens utboks ha sendt det som venter.
    await tabA.close();
    const confirmedProbe = tabB.waitForResponse((response) => response.url().endsWith('/api/me'), { timeout: 10_000 }).catch(() => null);
    outboxRelease();
    await confirmedProbe;
    await captureQuote('Andre sitat fra fane B');
    let sent = [];
    for (let i = 0; i < 40 && sent.length < 2; i += 1) {
      await settle(tabB, 250);
      sent = savedTexts();
    }
    const paused = await tabB.evaluate(async () => (await import('/js/capture/pending.js')).outbox.isPaused());
    check(
      'og utboksen som fikk det sene svaret, sender det som venter uten at siden lastes på nytt',
      putAnswer === 401 && sent.includes('Første sitat fra fane B') && sent.includes('Andre sitat fra fane B') && !paused,
      `${putAnswer} ${sent.join(' / ')} pauset=${paused}`,
    );

    check('ingen feil i nettleseren', e2e.problems.length === 0, e2e.problems.slice(0, 5).join(' | '));
  } finally {
    await e2e.close();
  }

  // ---------- Privat oppsett: den som ikke er invitert ----------

  const closed = await startE2E({ SIGNUP_MODE: 'invite', OWNER_EMAILS: 'eier@example.no' });
  try {
    const owner = closed.app.login('eier@example.no', 'Eier');
    const family = closed.seedFamily(owner, 'Familien Berg');
    const guest = await closed.newUserPage('gjest@example.no', 'Gjest');
    await closed.open(guest.page, '/');
    check(
      'uten minnebok og uten lov til å lage en: forklaring og vei ut',
      pathOf(guest.page) === '/velkommen' &&
        (await guest.page.getByRole('heading', { name: 'Du er ikke med i en minnebok ennå' }).isVisible()) &&
        (await guest.page.locator('.welcome-address').textContent()) === 'gjest@example.no' &&
        (await guest.page.getByRole('button', { name: 'Logg ut' }).isVisible()) &&
        (await guest.page.getByLabel('Navn på minneboka').count()) === 0,
    );
    await closed.shot(guest.page, 'people-welcome-waiting');
    await guest.page.getByRole('button', { name: 'Sjekk på nytt' }).click();
    await guest.page.getByText(/Ikke ennå/).waitFor();
    closed.addMember(family, guest.user, 'viewer');
    await guest.page.getByRole('button', { name: 'Sjekk på nytt' }).click();
    await guest.page.waitForURL((url) => url.pathname === '/');
    check('når adressen er lagt til, slipper «Sjekk på nytt» brukeren inn', true);

    const stranger = await closed.newUserPage('fremmed@example.no', 'Fremmed');
    await closed.open(stranger.page, '/meg');
    await stranger.page.getByRole('button', { name: 'Logg ut' }).click();
    await stranger.page.waitForURL('**/logg-inn');
    check('velkomsten har sin egen «Logg ut»', true);
    check('ingen feil i nettleseren (privat oppsett)', closed.problems.length === 0, closed.problems.slice(0, 5).join(' | '));
  } finally {
    await closed.close();
  }
}
