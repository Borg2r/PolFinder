// Bokredigereren i en ekte nettleser: alt man kan gjøre med en side, angre og gjøre om,
// lagring som overlever en ny innlasting, to som redigerer samtidig, hurtigtaster og dra
// og slipp på stor skjerm, og den som bare kan se.
//
// Året og bildene er de samme som i books.e2e.js (MINNEBOK_PHOTOS gir ekte fotografier).

import { DESKTOP, MOBILE } from './helpers.js';
import { seedYear, uploadPhotoEntry, YEAR } from './books.e2e.js';

const settle = (page, ms = 300) => page.waitForTimeout(ms);

/** Lager en bok rett gjennom API-et, med forslaget fra suggest() – slik veiviseren gjør. */
async function createBook(page, familyId, { title, length = 'kort' }) {
  return page.evaluate(
    async ({ fid, title, length, year }) => {
      const { makeCtx, newDoc } = await import('/shared/book/model.js');
      const { suggest } = await import('/shared/book/suggest.js');
      const { apply } = await import('/shared/book/ops.js');
      const entries = (await (await fetch(`/api/families/${fid}/entries?from=${year}-01-01&to=${year}-12-31&limit=2000`)).json()).entries;
      const children = (await (await fetch(`/api/families/${fid}/children`)).json()).children;
      // Testen trenger en side med flere bilder og en sitatside. Hvilket forslag som gir
      // det, avhenger også av ID-ene (de avgjør når to valg står likt), og de er tilfeldige:
      // med ett fast frø manglet den ene av dem omtrent én gang av ti. Prøv noen frø – slik
      // brukeren kan be om et nytt forslag – og ta det første som har begge.
      const ctx = makeCtx(entries, children);
      const photos = (pg) => pg.items.filter((item) => item?.mediaId).length;
      const fits = (d) =>
        d.pages.some((pg, i) => i > 0 && i < d.pages.length - 1 && /^p[2-6]/.test(pg.template) && photos(pg) >= 2) &&
        d.pages.some((pg) => pg.template === 't1' && pg.items[0]);
      let doc;
      for (let seed = 1; seed <= 8; seed += 1) {
        doc = newDoc({ title, year, options: { length, dividers: 'season', seed } });
        doc = apply(doc, { type: 'setPages', pages: suggest(doc, ctx).pages });
        if (fits(doc)) break;
      }
      const id = crypto.randomUUID();
      const res = await fetch(`/api/families/${fid}/books/${id}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ doc, baseVersion: 0 }),
      });
      if (!res.ok) throw new Error(await res.text());
      return id;
    },
    { fid: familyId, title, length, year: YEAR },
  );
}

export default async function ({ check, startE2E }) {
  const e2e = await startE2E();
  try {
    const kari = await e2e.newUserPage('kari@example.no', 'Kari', { viewport: MOBILE });
    const page = kari.page;
    const family = e2e.seedFamily(kari.user, 'Familien Berg');
    const ola = e2e.app.login('ola@example.no', 'Ola');
    e2e.addMember(family, ola, 'editor');
    const bestemorClient = e2e.app.login('bestemor@example.no', 'Bestemor');
    e2e.addMember(family, bestemorClient, 'viewer');

    await e2e.open(page, '/');
    await seedYear(e2e, page, family, kari.user);
    const bookId = await createBook(page, family.id, { title: `Emma og Noah ${YEAR}` });
    // Bilder tatt etter at boka ble laget, dukker opp blant de ubrukte av seg selv.
    for (const [date, names] of [['2026-11-28', ['010-L', '124-L']], ['2026-11-30', ['092-P']]]) {
      await uploadPhotoEntry(page, family, { type: 'photo', date, text: 'Pepperkakebaking', note: '', childIds: [], favorite: false }, names);
    }
    const bookUrl = `/api/families/${family.id}/books/${bookId}`;
    const server = async () => (await kari.user.get(bookUrl)).body.book;
    /** Venter til tjeneren har en nyere versjon enn `version`, og editoren sier «Lagret». */
    const saved = async (p, version) => {
      for (let i = 0; i < 60; i += 1) {
        const book = await server();
        const status = await p.locator('.ed-save').getAttribute('data-save');
        if (book.version > version && status === 'saved') return book;
        await p.waitForTimeout(250);
      }
      return server();
    };

    let book = await server();
    const doc0 = book.doc;
    const version0 = book.version;
    /** Gå til en side gjennom sideoversikten. */
    const goToPage = async (p, id) => {
      await p.locator('.ed-counter').click();
      await p.locator(`.ed-ov-page[data-page-id="${id}"]`).click();
      await p.getByRole('button', { name: 'Ferdig' }).click();
      await p.locator(`.ed-page[data-current="true"][data-page-id="${id}"]`).waitFor();
    };
    /** Sidetallet i telleren (1-basert). */
    const pageNumber = async (p) => Number.parseInt((await p.locator('.ed-counter').textContent()).trim(), 10);
    const photoSlots = (pg) => pg.items.filter((item) => item?.mediaId).length;
    const multi = doc0.pages.findIndex((pg, i) => i > 0 && i < doc0.pages.length - 1 && /^p[2-6]/.test(pg.template) && photoSlots(pg) >= 2);
    const quotePage = doc0.pages.findIndex((pg) => pg.template === 't1' && pg.items[0]);
    const multiId = doc0.pages[multi]?.id;
    const quoteId = doc0.pages[quotePage]?.id;
    const indexIn = (doc, id) => doc.pages.findIndex((pg) => pg.id === id);
    check('forslaget har en side med flere bilder og en sitatside', multi > 0 && quotePage > 0, `${multi} / ${quotePage}`);

    // ---------- Mobil: velg, bytt, angre ----------

    await e2e.open(page, `/bok/${bookId}?side=${multi + 1}`);
    const current = page.locator('.ed-page[data-current="true"]');
    await current.locator('.mb-frame [data-fit="ok"], .mb-frame img').first().waitFor({ timeout: 20_000 });
    check(
      '?side=N åpner riktig side',
      (await current.getAttribute('data-page-id')) === doc0.pages[multi].id && (await page.locator('.ed-counter').textContent()).includes(`${multi + 1} / ${doc0.pages.length}`),
    );
    check('editoren viser «Lagret» og handlingslinja for siden', (await page.locator('.ed-save').textContent()).includes('Lagret') &&
      (await page.getByRole('toolbar', { name: 'Siden' }).count()) === 1);

    const imgs = () => current.locator('.mb-slot[data-kind="photo"] img').evaluateAll((els) => els.map((el) => el.getAttribute('src')));
    const before = await imgs();
    await current.locator('.mb-slot[data-kind="photo"]').first().click();
    check(
      'et trykk på en plass velger den og viser handlingene for bilder',
      (await current.locator('.mb-slot[data-selected]').getAttribute('data-slot')) === '0' &&
        (await page.getByRole('toolbar', { name: 'Valgt plass' }).getByRole('button', { name: 'Beskjær' }).count()) === 1,
    );
    const badges = current.locator('.ed-swap');
    check('de andre bildeplassene på siden får byttemerke', (await badges.count()) === photoSlots(doc0.pages[multi]) - 1, `${await badges.count()}`);
    await e2e.shot(page, 'editor-mobile-selected');
    await badges.first().click();
    await settle(page);
    const swapped = await imgs();
    check('byttemerket bytter to bilder på siden', swapped[0] === before[1] && swapped[1] === before[0] && (await page.locator('.toast').first().textContent()).includes('Byttet'));

    await page.locator('.ed-top').getByRole('button', { name: 'Angre' }).click();
    await settle(page);
    check('«Angre» setter bildene tilbake', (await imgs()).join() === before.join());
    await page.locator('.ed-top').getByRole('button', { name: 'Gjør om' }).click();
    await settle(page);
    check('«Gjør om» bytter dem igjen', (await imgs()).join() === swapped.join());

    // ---------- Beskjær ----------

    // Byttet valgte den andre plassen; slipp den først (ellers ligger byttemerket midt på den første).
    await page.getByRole('toolbar', { name: 'Valgt plass' }).getByRole('button', { name: 'Ferdig' }).click();
    await current.locator('.mb-slot[data-kind="photo"]').first().click();
    await page.getByRole('button', { name: 'Beskjær' }).click();
    const pad = page.locator('.ed-crop-pad');
    await pad.waitFor();
    const box = await pad.boundingBox();
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.3);
    await settle(page, 200);
    await page.getByRole('button', { name: 'Zoom inn' }).click();
    await settle(page, 200);
    const cropStyle = await current.locator('.mb-slot[data-slot="0"] img').evaluate((el) => ({ pos: el.style.objectPosition, t: el.style.transform }));
    check('beskjæring: trykk setter det viktigste, + zoomer – og siden følger med', /^2[45](\.\d)?% (29|30)(\.\d)?%$/.test(cropStyle.pos) && cropStyle.t === 'scale(1.25)', JSON.stringify(cropStyle));
    await e2e.shot(page, 'editor-mobile-crop');
    await page.locator('.ed-panel').getByRole('button', { name: 'Ferdig' }).click();

    // ---------- Vis ----------

    await page.getByRole('button', { name: 'Vis', exact: true }).click();
    const metaBefore = (await current.locator('.mb-slot[data-slot="0"] .mb-meta').textContent().catch(() => '')) ?? '';
    // Bryteren er en skjult avkrysningsboks bak et synlig spor. Trykk på det synlige: da
    // venter Playwright til panelet har glidd på plass. (Med force på selve boksen ble det
    // trykket der boksen var midt i animasjonen – og noen ganger traff trykket noe annet.)
    await page.locator('.ed-show .ed-switch', { hasText: 'Dato' }).click();
    await settle(page);
    const metaAfter = (await current.locator('.mb-slot[data-slot="0"] .mb-meta').count()) ? await current.locator('.mb-slot[data-slot="0"] .mb-meta').textContent() : '';
    check('«Vis»: datoen kan slås av for ett bilde', /\d+\. \p{L}+/u.test(metaBefore) && !/\d+\. \p{L}+/u.test(metaAfter), `${metaBefore} → ${metaAfter}`);
    await page.getByRole('button', { name: 'Følg bokas innstilling' }).click();
    await settle(page);
    check('«Følg bokas innstilling» tar datoen tilbake', (await current.locator('.mb-slot[data-slot="0"] .mb-meta').textContent()) === metaBefore);
    await page.locator('.ed-panel').getByRole('button', { name: 'Ferdig' }).click();
    await page.getByRole('toolbar', { name: 'Valgt plass' }).getByRole('button', { name: 'Ferdig' }).click();

    // ---------- Mal ----------

    const templateBefore = await current.locator('.mb-page').getAttribute('data-template');
    await page.getByRole('button', { name: 'Mal', exact: true }).click();
    const tiles = page.locator('.ed-tpl');
    await tiles.first().waitFor();
    await page.locator('.ed-tpl .mb-frame').first().waitFor();
    check('malvelgeren viser ekte sider i miniatyr, med den valgte merket', (await tiles.count()) >= 20 && (await page.locator('.ed-tpl[aria-pressed="true"]').getAttribute('data-template')) === templateBefore);
    await e2e.shot(page, 'editor-mobile-template');
    const other = page.locator(`.ed-tpl[aria-pressed="false"]:not([aria-label*="flyttes"])`).first();
    const otherId = await other.getAttribute('data-template');
    await other.click();
    await settle(page);
    check('å velge en mal bytter malen på siden og beholder bildene', (await current.locator('.mb-page').getAttribute('data-template')) === otherId &&
      (await current.locator('.mb-slot[data-kind="photo"][data-state="ok"]').count()) === photoSlots(doc0.pages[multi]));
    await page.locator('.ed-panel').getByRole('button', { name: 'Ferdig' }).click();

    // ---------- Tekst: egen tekst og tilbake til minnet ----------

    await goToPage(page, quoteId);
    await current.locator('.mb-text').first().waitFor();
    check('sideoversikten tar deg til siden du trykker på', (await current.getAttribute('data-page-id')) === quoteId);
    const quoteText = await current.locator('.mb-text__main').textContent();
    await current.locator('.mb-text').first().click();
    await page.getByRole('toolbar', { name: 'Valgt plass' }).getByRole('button', { name: 'Tekst' }).click();
    const field = page.locator('.ed-panel textarea');
    await field.fill('Bare i boka: en kortere versjon');
    await settle(page);
    check('egen tekst vises på siden med en gang', (await current.locator('.mb-text__main').textContent()).includes('Bare i boka: en kortere versjon') &&
      (await page.locator('.ed-panel').textContent()).includes('gjelder bare i denne boka'));
    await page.getByRole('button', { name: 'Tilbakestill til minnet' }).click();
    await settle(page);
    check('«Tilbakestill til minnet» henter teksten fra minnet igjen', (await current.locator('.mb-text__main').textContent()) === quoteText);
    await page.locator('.ed-panel').getByRole('button', { name: 'Ferdig' }).click();
    await page.getByRole('toolbar', { name: 'Valgt plass' }).getByRole('button', { name: 'Ferdig' }).click();

    // ---------- Sider: legg til, plasser fra ubrukte, dupliser, flytt, slett ----------

    const count0 = doc0.pages.length;
    const counter = () => page.locator('.ed-counter').textContent();
    await page.getByRole('button', { name: 'Ny side' }).click();
    await page.locator('.ed-tpl[data-template="p1"]').click();
    await settle(page);
    check('«+ Side» legger til en side etter denne og går dit', (await counter()).includes(`${quotePage + 2} / ${count0 + 1}`) &&
      (await current.locator('.mb-page').getAttribute('data-template')) === 'p1');
    await current.locator('.mb-slot[data-kind="photo"]').click();
    await page.locator('.ed-tray').waitFor();
    check('en tom plass åpner «Ubrukte» med bildene som ikke er i boka', (await page.locator('.ed-tray-photo').count()) > 0 &&
      (await page.locator('.ed-panel-title').textContent()).includes('Velg et minne'));
    await e2e.shot(page, 'editor-mobile-tray');
    const trayMedia = await page.locator('.ed-tray-photo').first().getAttribute('data-media');
    await page.locator('.ed-tray-photo').first().click();
    await settle(page);
    check('et trykk i «Ubrukte» setter bildet i plassen', (await current.locator('.mb-slot[data-kind="photo"]').getAttribute('data-state')) === 'ok' &&
      (await current.locator('.mb-slot[data-kind="photo"] img').getAttribute('src')).includes(trayMedia));
    await page.getByRole('toolbar', { name: 'Valgt plass' }).getByRole('button', { name: 'Fjern' }).click();
    await settle(page, 200);
    const removed = (await current.locator('.mb-slot[data-kind="photo"]').getAttribute('data-state')) === 'empty';
    const undoToast = page.locator('.toast').filter({ hasText: 'Flyttet til ubrukte' });
    await undoToast.getByRole('button', { name: 'Angre' }).click();
    await settle(page, 200);
    check('«Fjern» flytter bildet til ubrukte, og «Angre» i beskjeden henter det tilbake', removed &&
      (await current.locator('.mb-slot[data-kind="photo"] img').getAttribute('src')).includes(trayMedia));
    await current.locator('.mb-slot[data-kind="photo"]').click();
    await page.getByRole('toolbar', { name: 'Valgt plass' }).getByRole('button', { name: 'Ferdig' }).click();

    const newPageId = await current.getAttribute('data-page-id');
    await page.getByRole('button', { name: 'Mer for siden' }).click();
    await page.getByRole('menuitem', { name: 'Dupliser siden' }).click();
    await settle(page);
    check('«Dupliser» lager en kopi rett etter', (await counter()).includes(`${quotePage + 3} / ${count0 + 2}`) && (await current.getAttribute('data-page-id')) !== newPageId &&
      (await current.locator('.mb-slot[data-kind="photo"] img').getAttribute('src')).includes(trayMedia));
    await page.getByRole('button', { name: 'Mer for siden' }).click();
    await page.getByRole('menuitem', { name: 'Slett siden' }).click();
    await settle(page);
    check('«Slett» fjerner siden', (await counter()).includes(`/ ${count0 + 1}`) && (await page.locator('.toast').last().textContent()).includes('Siden er slettet'));

    // Står på siden etter den slettede: velg den nye siden i oversikten og flytt den ett steg tidligere.
    await page.locator('.ed-counter').click();
    await page.locator(`.ed-ov-page[data-page-id="${newPageId}"]`).click();
    await page.getByRole('button', { name: 'Tidligere' }).click();
    await settle(page);
    const order = await page.locator('.ed-ov-page').evaluateAll((els) => els.map((el) => el.getAttribute('data-page-id')));
    check('sideoversikten flytter siden ett steg tidligere', order[quotePage] === newPageId && order[quotePage + 1] === quoteId);
    await e2e.shot(page, 'editor-mobile-overview');
    await page.getByRole('button', { name: 'Ferdig' }).click();

    // ---------- Lagring som overlever en ny innlasting ----------

    book = await saved(page, book.version);
    const ids = book.doc.pages.map((pg) => pg.id);
    check(
      'endringene lagres av seg selv',
      book.version > 1 && ids.length === count0 + 1 && ids[quotePage] === newPageId && book.doc.pages[quotePage].items[0]?.mediaId === trayMedia &&
        book.doc.pages[indexIn(book.doc, multiId)].template === otherId,
      `v${book.version}, ${ids.length} sider`,
    );
    await page.reload({ waitUntil: 'networkidle' });
    await current.locator('.mb-frame').waitFor();
    await goToPage(page, newPageId);
    check('etter en ny innlasting er alt der', (await current.getAttribute('data-page-id')) === newPageId &&
      (await current.locator('.mb-slot[data-kind="photo"] img').getAttribute('src')).includes(trayMedia) && (await page.locator('.ed-save').textContent()).includes('Lagret'));

    // ---------- Bytt på tvers av sider ----------

    await goToPage(page, multiId);
    const farSrc = await current.locator('.mb-slot[data-kind="photo"] img').first().getAttribute('src');
    await current.locator('.mb-slot[data-kind="photo"]').first().click();
    await page.getByRole('toolbar', { name: 'Valgt plass' }).getByRole('button', { name: 'Bytt' }).click();
    check('«Bytt» viser hva som skjer og åpner «Ubrukte»', await page.getByText('Trykk på plassen eller minnet du vil bytte med.').isVisible() &&
      (await page.locator('.ed-panel-title').textContent()).includes('Bytt'));
    // Til den nye siden (bare ett bilde) med pilene, og trykk på bildet der.
    const goal = indexIn(book.doc, newPageId) + 1;
    for (let i = 0; i < 40 && (await pageNumber(page)) !== goal; i += 1) {
      await page.getByRole('button', { name: (await pageNumber(page)) < goal ? 'Neste side' : 'Forrige side' }).click();
      await settle(page, 250);
    }
    await current.locator('.mb-slot[data-kind="photo"]').click();
    await settle(page);
    check('i byttemodus kan du bla og bytte med en plass på en annen side', (await current.locator('.mb-slot[data-kind="photo"] img').getAttribute('src')) === farSrc &&
      (await page.locator('.ed-swapbar').count()) === 0);

    // ---------- Sveip ----------

    const at = await current.getAttribute('data-page-id');
    await page.locator('.ed-track').evaluate((el) => el.scrollBy({ left: el.clientWidth, behavior: 'instant' }));
    await page.waitForFunction((id) => document.querySelector('.ed-page[data-current="true"]')?.getAttribute('data-page-id') !== id, at, { timeout: 5000 }).catch(() => {});
    check('sveip til neste side', (await current.getAttribute('data-page-id')) !== at);

    // ---------- Tema fra menyen, og angre ----------

    await page.getByRole('button', { name: 'Mer for boka' }).click();
    await page.getByRole('menuitem', { name: /Tema, format/ }).click();
    await page.locator('.ed-theme').filter({ hasText: 'Varm og håndskrevet' }).click();
    await settle(page);
    check('temaet kan byttes fra boka-panelet', (await current.locator('.mb-frame').getAttribute('data-theme')) === 'varm');
    await e2e.shot(page, 'editor-mobile-book');
    await page.locator('.ed-panel').getByRole('button', { name: 'Ferdig' }).click();
    await page.locator('.ed-top').getByRole('button', { name: 'Angre' }).click();
    await settle(page);
    check('temabyttet kan angres', (await current.locator('.mb-frame').getAttribute('data-theme')) === 'lys');
    book = await saved(page, book.version);

    // ---------- Uten nett ----------

    await kari.context.setOffline(true);
    await page.locator('.ed-top').getByRole('button', { name: 'Gjør om' }).click();
    await page.locator('.ed-save[data-save="retry"]').waitFor({ timeout: 10_000 });
    const offlineText = await page.locator('.ed-save').textContent();
    await kari.context.setOffline(false);
    book = await saved(page, book.version);
    check('uten nett står det «Ikke lagret – prøver igjen», og det lagres når nettet er tilbake', offlineText.includes('Ikke lagret – prøver igjen') &&
      book.doc.theme === 'varm', `${offlineText} → ${book.doc.theme}`);
    await page.locator('.ed-top').getByRole('button', { name: 'Angre' }).click();
    book = await saved(page, book.version);

    // Et gammelt 401: svaret sier «logg inn», men innloggingen gjelder (brukeren har logget inn
    // på nytt i en annen fane). Appen bekrefter det, og lagringen prøves igjen av seg selv.
    let staleSave = true;
    await page.route('**/api/families/*/books/*', (route) => {
      if (route.request().method() !== 'PUT' || !staleSave) return route.continue();
      staleSave = false;
      return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthorized', message: 'Du må logge inn.' } }) });
    });
    await page.locator('.ed-top').getByRole('button', { name: 'Gjør om' }).click();
    book = await saved(page, book.version);
    await page.unroute('**/api/families/*/books/*');
    check('et gammelt 401 stopper ikke lagringen: den prøves igjen når innloggingen er bekreftet', !staleSave && book.doc.theme === 'varm' &&
      (await page.locator('.ed-save').getAttribute('data-save')) === 'saved', `${staleSave} ${book.doc.theme}`);
    await page.locator('.ed-top').getByRole('button', { name: 'Angre' }).click();
    book = await saved(page, book.version);

    // ---------- Lagret selv om siden lastes på nytt med en gang ----------

    await goToPage(page, multiId);
    const pre = await imgs();
    await current.locator('.mb-slot[data-kind="photo"]').first().click();
    await current.locator('.ed-swap').first().click();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await current.locator('.mb-frame').waitFor({ timeout: 20_000 });
    let kept = null;
    for (let i = 0; i < 40; i += 1) {
      const fresh = await server();
      const ids2 = fresh.doc.pages[indexIn(fresh.doc, multiId)].items.filter((item) => item?.mediaId).map((item) => item.mediaId);
      if (pre[0].includes(ids2[1]) && pre[1].includes(ids2[0])) {
        kept = fresh;
        break;
      }
      await settle(page, 250);
    }
    check('en endring rett før siden lastes på nytt, går ikke tapt', Boolean(kept));
    await page.locator('.ed-save[data-save="saved"]').waitFor({ timeout: 15_000 });
    book = await server();

    // ---------- To som redigerer samtidig ----------

    const theirs = structuredClone(book.doc);
    theirs.title = 'Sommerboka';
    const olaSave = await ola.put(bookUrl, { doc: theirs, baseVersion: book.version });
    check('Ola lagrer en endring mens Kari har boka åpen', olaSave.status === 200);
    await goToPage(page, multiId);
    const mine = await imgs();
    await current.locator('.mb-slot[data-kind="photo"]').first().click();
    await current.locator('.ed-swap').first().click();
    const notice = page.locator('.ed-notice');
    await notice.waitFor({ timeout: 15_000 });
    book = await saved(page, olaSave.body.book.version);
    const merged = book.doc.pages[indexIn(book.doc, multiId)].items.filter((item) => item?.mediaId).map((item) => item.mediaId);
    check(
      'konflikten forklares i én setning, og ingen mister noe',
      (await notice.textContent()).includes('Ola endret boka mens du jobbet') && book.doc.title === 'Sommerboka' &&
        mine[1].includes(merged[0]) && mine[0].includes(merged[1]) && (await page.locator('.ed-title').textContent()) === 'Sommerboka',
      `${await notice.textContent()} | ${book.doc.title}`,
    );
    await e2e.shot(page, 'editor-mobile-conflict');

    // ---------- En gammel kopi som ikke ble lagret: spørsmålet står til det er besvart ----------

    // Kari endret tittelen for over et døgn siden, men det kom aldri fram. Ola har lagret siden.
    const copyKey = `minnebok:book:${bookId}:pending:${kari.user.user.id}`;
    const question = page.getByRole('alertdialog', { name: 'Hente fram endringer som ikke ble lagret?' });
    const leftOnDevice = () => page.evaluate((id) => Object.keys(localStorage).filter((key) => key.startsWith(`minnebok:book:${id}:`)), bookId);
    await e2e.open(page, '/boker');
    await page.evaluate(
      ([key, copy]) => localStorage.setItem(key, JSON.stringify(copy)),
      [copyKey, { baseVersion: version0, base: doc0, mine: { ...doc0, title: 'Glemt tittel' }, at: Date.now() - 25 * 60 * 60 * 1000, userId: kari.user.user.id }],
    );
    await e2e.open(page, `/bok/${bookId}`);
    await question.waitFor({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await question.waitFor({ state: 'detached' });
    await e2e.open(page, '/boker');
    await e2e.open(page, `/bok/${bookId}`);
    const askedAgain = await question.waitFor({ timeout: 10_000 }).then(() => true, () => false);
    check('lukkes spørsmålet uten svar, ligger kopien der og spørsmålet kommer igjen', askedAgain, (await leftOnDevice()).join());
    await question.getByRole('button', { name: 'Behold boka slik den er' }).click();
    await question.waitFor({ state: 'detached' });
    await e2e.open(page, '/boker');
    await e2e.open(page, `/bok/${bookId}`);
    await current.locator('.mb-frame').waitFor();
    await settle(page, 500);
    check(
      '«Behold boka slik den er» glemmer kopien, og boka er urørt',
      (await question.count()) === 0 && (await leftOnDevice()).length === 0 && (await server()).doc.title === 'Sommerboka',
      (await leftOnDevice()).join(),
    );

    // To kopier som ikke lot seg slå sammen uten tap, venter hver for seg (se session.js): det
    // spørres om én om gangen, den nyeste først, og svaret gjelder bare den ene.
    const offerKey = `minnebok:book:${bookId}:offer:${kari.user.user.id}`;
    const onServer = (await server()).doc;
    const spare = doc0.pages.slice(1, -1).find((pg) => pg.id !== multiId && indexIn(onServer, pg.id) >= 0)?.id;
    const hour = 60 * 60 * 1000;
    await e2e.open(page, '/boker');
    await page.evaluate(
      ([key, copies]) => localStorage.setItem(key, JSON.stringify(copies)),
      [offerKey, [
        { baseVersion: version0, base: doc0, mine: { ...doc0, title: 'Nyeste tittel' }, at: Date.now() - hour, userId: kari.user.user.id },
        { baseVersion: version0, base: doc0, mine: { ...doc0, pages: doc0.pages.filter((pg) => pg.id !== spare) }, at: Date.now() - 26 * hour, userId: kari.user.user.id },
      ]],
    );
    await e2e.open(page, `/bok/${bookId}`);
    await question.waitFor({ timeout: 10_000 });
    const firstText = await question.textContent();
    await question.getByRole('button', { name: 'Hent fram mine' }).click();
    // Det neste spørsmålet gjelder den eldste kopien.
    const second = question.filter({ hasText: 'i går' });
    const secondShown = await second.waitFor({ timeout: 5_000 }).then(() => true, () => false);
    const secondText = await question.textContent();
    await question.getByRole('button', { name: 'Behold boka slik den er' }).click();
    await question.waitFor({ state: 'detached' });
    book = await saved(page, (await server()).version);
    check(
      'to kopier som venter hver for seg: den nyeste spørres om først, og hvert svar gjelder bare den ene',
      firstText.includes('for en time siden') && secondShown && book.doc.title === 'Nyeste tittel' &&
        indexIn(book.doc, spare) >= 0 && (await leftOnDevice()).length === 0,
      `${firstText} | ${secondText} | ${book.doc.title} | ${(await leftOnDevice()).join()}`,
    );
    // Et telt tap nevnes alltid – også når kopien er et nytt forslag for hele boka.
    const replacedText = await page.evaluate(async () => {
      const { restoreQuestion } = await import('/js/book/editor/chrome.js');
      return restoreQuestion({ name: 'Ola', self: false, at: Date.now(), replaced: true, lost: 2 }).text;
    });
    check('spørsmålet om et nytt forslag sier også hva som ikke passer inn', replacedText.includes('nytt forslag') && replacedText.includes('2 av endringene dine passer ikke lenger inn.'), replacedText);

    // ---------- Et minne som har fått dato i et annet år ----------

    const lastInner = book.doc.pages.length - 1;
    const movedId = book.doc.pages
      .findLast((pg, i) => i > 0 && i < lastInner && pg.items.some((item) => item?.entryId))
      ?.items.find((item) => item?.entryId).entryId;
    const movedEntry = (await kari.user.get(`/api/families/${family.id}/entries/${movedId}`)).body.entry;
    const moveRes = await kari.user.put(`/api/families/${family.id}/entries/${movedId}`, {
      type: movedEntry.type,
      date: `${YEAR - 1}-12-30`,
      text: movedEntry.text,
      note: movedEntry.note,
      childIds: movedEntry.childIds,
      mediaIds: movedEntry.media.map((media) => media.id),
      favorite: movedEntry.favorite,
      baseUpdatedAt: movedEntry.updatedAt,
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.ed-top').waitFor();
    await settle(page, 800);
    check(
      'et minne som har fått dato i et annet år, regnes ikke som slettet',
      moveRes.status === 200 && (await page.getByText(/finnes ikke lenger/).count()) === 0,
    );
    // Kontrollen før utskrift sier hva som har skjedd, så brukeren kan bestemme selv.
    const printer = await e2e.newPage({ viewport: { width: 1280, height: 900 }, cookie: kari.user.cookie });
    await e2e.open(printer.page, `/bok/${bookId}/utskrift`);
    await printer.page.locator('.bk-print[data-ready="true"]').waitFor({ timeout: 60_000 });
    check(
      'kontrollen før utskrift sier at minnet er flyttet – ikke at det er slettet',
      (await printer.page.getByText(`Minnet er flyttet til ${YEAR - 1}.`).count()) === 1 &&
        (await printer.page.getByText('Minnet er slettet.').count()) === 0,
    );
    await printer.context.close();

    // ---------- Slettede minner ----------

    const victim = book.doc.pages.find((pg, i) => i > 0 && pg.template === 't1' && pg.items[0] && pg.items[0].entryId !== movedId)?.items[0].entryId;
    await kari.user.del(`/api/families/${family.id}/entries/${victim}`);
    // Boka peker på et minne som ikke er i året: det slås opp enkeltvis, og tjeneren svarer
    // 404 for det slettede – ventet, men nettleseren logger det.
    const goneFrom = e2e.problems.length;
    await page.reload({ waitUntil: 'networkidle' });
    const stale = page.getByText('Ett minne i boka finnes ikke lenger.');
    await stale.waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Rydd opp' }).click();
    await settle(page);
    check('et slettet minne gir «Rydd opp», og opprydningen fjerner det', (await stale.count()) === 0);
    for (let i = e2e.problems.length - 1; i >= goneFrom; i -= 1) {
      if (e2e.problems[i].includes('status of 404')) e2e.problems.splice(i, 1);
    }

    // ---------- Stor skjerm ----------

    const desk = await e2e.newPage({ viewport: DESKTOP, cookie: kari.user.cookie });
    const d = desk.page;
    book = await saved(page, book.version);
    await e2e.open(d, `/bok/${bookId}?side=${indexIn(book.doc, multiId) + 1}`);
    await d.locator('.ed-spread .mb-frame img').first().waitFor({ timeout: 20_000 });
    check('stor skjerm: sideliste, oppslag og verktøy', (await d.locator('.ed-strip').count()) === 1 && (await d.locator('.ed-spread-page').count()) >= 1 &&
      (await d.locator('.ed-inspector').count()) === 1);
    const where = () => d.locator('.ed-spread-where').textContent();
    const w0 = await where();
    await d.keyboard.press('ArrowRight');
    await settle(d);
    const w1 = await where();
    await d.keyboard.press('ArrowLeft');
    await settle(d);
    check('← og → blar i oppslagene', w1 !== w0 && (await where()) === w0, `${w0} → ${w1}`);

    const spreadPage = d.locator(`.ed-spread .ed-page[data-page-id="${multiId}"]`);
    const slot0 = spreadPage.locator('.mb-slot[data-slot="0"]');
    await slot0.click();
    check('en valgt plass viser utsnitt, tekst og visning i verktøyfeltet', await d.locator('.ed-inspector').getByText('Beskjær', { exact: true }).isVisible());
    await e2e.shot(d, 'editor-desktop');
    await d.keyboard.press('Delete');
    await settle(d);
    check('Delete fjerner det valgte', (await slot0.getAttribute('data-state')) === 'empty');
    await d.keyboard.press('Control+z');
    await settle(d);
    check('Ctrl+Z angrer', (await slot0.getAttribute('data-state')) === 'ok');
    await d.keyboard.press('Control+Shift+z');
    await settle(d);
    const redone = (await slot0.getAttribute('data-state')) === 'empty';
    await d.keyboard.press('Control+z');
    await settle(d);
    check('Ctrl+Shift+Z gjør om', redone && (await slot0.getAttribute('data-state')) === 'ok');

    await slot0.click();
    await d.keyboard.press('Escape');
    check('Escape slipper valget', (await d.locator('.ed-spread .mb-slot[data-selected]').count()) === 0);

    const pageId = multiId;
    const indexOf = async () => d.locator('.ed-strip-page').evaluateAll((els, id) => els.findIndex((el) => el.getAttribute('data-page-id') === id), pageId);
    const i0 = await indexOf();
    await spreadPage.locator('.mb-slot[data-slot="0"]').click();
    await d.keyboard.press('Escape');
    await d.keyboard.press('Alt+ArrowDown');
    await settle(d);
    const i1 = await indexOf();
    await d.keyboard.press('Alt+ArrowUp');
    await settle(d);
    check('Alt+↓ og Alt+↑ flytter siden', i1 === i0 + 1 && (await indexOf()) === i0, `${i0} → ${i1}`);

    // Hjulet zoomer i et valgt bilde, og dra inne i det flytter det viktigste.
    await spreadPage.locator('.mb-slot[data-slot="0"]').click();
    const imgEl = spreadPage.locator('.mb-slot[data-slot="0"] img');
    const pb = await spreadPage.locator('.mb-slot[data-slot="0"] .mb-photo__box').boundingBox();
    const zoom0 = await imgEl.evaluate((el) => el.style.transform);
    await d.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
    await d.mouse.wheel(0, -240);
    await settle(d);
    const zoom1 = await imgEl.evaluate((el) => el.style.transform);
    check('hjulet zoomer i det valgte bildet', zoom1 !== zoom0 && /scale\(1\.[3-9]/.test(zoom1), `${zoom0} → ${zoom1}`);
    const pos0 = await imgEl.evaluate((el) => el.style.objectPosition);
    await d.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
    await d.mouse.down();
    await d.mouse.move(pb.x + pb.width / 2 + 30, pb.y + pb.height / 2 + 25, { steps: 6 });
    await d.mouse.up();
    await settle(d);
    const pos1 = await imgEl.evaluate((el) => el.style.objectPosition);
    check('dra i et valgt bilde flytter utsnittet', pos1 !== pos0 && (await spreadPage.locator('.mb-slot[data-selected]').count()) === 1, `${pos0} → ${pos1}`);

    // Dra fra «Ubrukte» til en plass.
    await d.getByRole('radio', { name: 'Ubrukte' }).click();
    const trayItem = d.locator('.ed-tray-photo').first();
    await trayItem.waitFor();
    const dragMedia = await trayItem.getAttribute('data-media');
    const tb = await trayItem.boundingBox();
    const target = spreadPage.locator('.mb-slot[data-slot="1"]');
    const sb = await target.boundingBox();
    await d.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
    await d.mouse.down();
    await d.mouse.move(tb.x - 40, tb.y + 10, { steps: 4 });
    await d.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2, { steps: 10 });
    const dropShown = (await d.locator('.ed-drop').count()) === 1;
    await d.mouse.up();
    await settle(d);
    const droppedSrc = (await target.locator('img').count()) ? await target.locator('img').getAttribute('src') : '';
    check('dra et minne fra «Ubrukte» til en plass', dropShown && droppedSrc.includes(dragMedia), `${dropShown} ${droppedSrc} ${dragMedia}`);
    await d.getByRole('radio', { name: 'Rediger' }).click();
    await d.keyboard.press('Escape');
    await settle(d, 600);
    await e2e.shot(d, 'editor-desktop-spread');

    // Dra en plass til en annen: de bytter.
    const srcs = async () => spreadPage.locator('.mb-slot[data-kind="photo"] img').evaluateAll((els) => els.map((el) => el.getAttribute('src').split('/media/')[1].split('/')[0]));
    const s0 = await srcs();
    const a0 = await spreadPage.locator('.mb-slot[data-slot="0"]').boundingBox();
    const a1 = await spreadPage.locator('.mb-slot[data-slot="1"]').boundingBox();
    await d.mouse.move(a0.x + a0.width * 0.3, a0.y + a0.height * 0.3);
    await d.mouse.down();
    await d.mouse.move(a1.x + a1.width * 0.3, a1.y + a1.height * 0.3, { steps: 10 });
    await d.mouse.up();
    await settle(d);
    const s1 = await srcs();
    check('dra en plass til en annen bytter dem', s1[0] === s0[1] && s1[1] === s0[0], `${s0.join()} → ${s1.join()}`);

    // Dra en side i sidelista for å flytte den.
    await d.keyboard.press('Escape');
    const from = await indexOf();
    // To plasser tidligere: slipp på venstre halvdel av den siden (= foran den). Står siden
    // helt først, to plasser senere: høyre halvdel (= etter den).
    const goalIndex = from >= 3 ? from - 2 : from + 2;
    await d.locator('.ed-strip-page').nth(goalIndex).scrollIntoViewIfNeeded();
    const stripFrom = await d.locator(`.ed-strip-page[data-page-id="${pageId}"]`).boundingBox();
    const stripTo = await d.locator('.ed-strip-page').nth(goalIndex).boundingBox();
    await d.mouse.move(stripFrom.x + stripFrom.width / 2, stripFrom.y + stripFrom.height / 2);
    await d.mouse.down();
    await d.mouse.move(stripTo.x + stripTo.width * (goalIndex < from ? 0.25 : 0.75), stripTo.y + stripTo.height / 2, { steps: 12 });
    await d.mouse.up();
    await settle(d);
    const moved = await indexOf();
    await d.keyboard.press('Control+z');
    await settle(d);
    check('dra en side i sidelista flytter den (og det kan angres)', moved === goalIndex && (await indexOf()) === from, `${from} → ${moved}`);

    // Nytt forslag for hele boka, med spørsmål først – og angre.
    await d.getByRole('radio', { name: 'Boka' }).click();
    await d.getByRole('button', { name: 'Nytt forslag for hele boka' }).click();
    await d.getByRole('button', { name: 'Lag nytt forslag' }).click();
    await settle(d);
    const firstIds = await d.locator('.ed-strip-page').evaluateAll((els) => els.map((el) => el.getAttribute('data-page-id')).join());
    await d.keyboard.press('Control+z');
    await settle(d);
    const backIds = await d.locator('.ed-strip-page').evaluateAll((els) => els.map((el) => el.getAttribute('data-page-id')).join());
    check('«Nytt forslag for hele boka» spør først, lager nye sider og kan angres', firstIds !== backIds && backIds.includes(pageId));

    const dark = await e2e.newPage({ viewport: DESKTOP, colorScheme: 'dark', cookie: kari.user.cookie });
    await e2e.open(dark.page, `/bok/${bookId}?side=${indexIn(book.doc, multiId) + 1}`);
    await dark.page.locator('.ed-spread .mb-frame img').first().waitFor({ timeout: 20_000 });
    await dark.page.getByRole('radio', { name: 'Ubrukte' }).click();
    await settle(dark.page, 800);
    await e2e.shot(dark.page, 'editor-desktop-dark');
    const darkMobile = await e2e.newPage({ viewport: MOBILE, colorScheme: 'dark', cookie: kari.user.cookie });
    await e2e.open(darkMobile.page, `/bok/${bookId}?side=${indexIn(book.doc, multiId) + 1}`);
    await darkMobile.page.locator('.ed-page[data-current="true"] .mb-frame img').first().waitFor({ timeout: 20_000 });
    await darkMobile.page.locator('.ed-page[data-current="true"] .mb-slot[data-kind="photo"]').first().click();
    await darkMobile.page.getByRole('button', { name: 'Beskjær' }).click();
    await settle(darkMobile.page, 600);
    await e2e.shot(darkMobile.page, 'editor-mobile-dark');

    // ---------- Den som bare kan se ----------

    const bestemor = await e2e.newPage({ viewport: MOBILE, cookie: bestemorClient.cookie });
    const b = bestemor.page;
    await e2e.open(b, `/bok/${bookId}`);
    await b.locator('.ed-page[data-current="true"] .mb-frame').waitFor({ timeout: 20_000 });
    check(
      'leseren ser boka uten noe å endre med',
      (await b.locator('.ed-bar, .ed-dock').count()) === 0 && (await b.getByRole('button', { name: 'Angre' }).count()) === 0 &&
        (await b.locator('.mb-slot[role="button"]').count()) === 0 && (await b.locator('.mb-ph').count()) === 0 &&
        (await b.getByRole('link', { name: 'Skriv ut' }).count()) === 1 && (await b.locator('.ed-save').textContent()).includes('ikke endre'),
    );
    await b.getByRole('button', { name: 'Neste side' }).click();
    await settle(b);
    check('leseren kan bla i boka', (await b.locator('.ed-counter').textContent()).includes('2 /'));
    await e2e.shot(b, 'editor-viewer-mobile');
    const bDesk = await e2e.newPage({ viewport: DESKTOP, cookie: bestemorClient.cookie });
    await e2e.open(bDesk.page, `/bok/${bookId}`);
    await bDesk.page.locator('.ed-spread .mb-frame').first().waitFor({ timeout: 20_000 });
    check('leseren på stor skjerm: sideliste og oppslag, ingen verktøy', (await bDesk.page.locator('.ed-inspector').count()) === 0 &&
      (await bDesk.page.locator('.ed-strip').count()) === 1 && (await bDesk.page.locator('.mb-slot[role="button"]').count()) === 0);

    // 409 fra samtidig redigering er ventet (og håndtert); nettleseren logger den likevel.
    // Og uten nett feiler hentingene, med vilje.
    const problems = e2e.problems.filter((text) => !text.includes('status of 409') && !text.includes('ERR_INTERNET_DISCONNECTED'));
    check('ingen feil i nettleseren underveis', problems.length === 0, problems.slice(0, 5).join(' | '));
  } finally {
    await e2e.close();
  }
}
