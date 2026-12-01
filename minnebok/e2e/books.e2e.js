// Et realistisk år for bøkene: to barn, sitater og milepæler gjennom hele året, og
// bildeminner. Brukes av books.e2e.js.
//
// Bildene tegnes i nettleseren (canvas → JPEG), slik appen selv lager dem. Er
// MINNEBOK_PHOTOS satt til en mappe med JPEG-filer, brukes de i stedet – da kan
// skjermbildene av sidene vurderes med ekte fotografier.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newId } from '../shared/ids.js';
import { MOBILE } from './helpers.js';

export const YEAR = 2026;

/** Sitater og milepæler uten bilde. `kid`: 'e' (Emma), 'n' (Noah) eller 'en' (begge). */
export const TEXTS = [
  ['2026-01-08', 'quote', 'e', 'Når jeg blir stor skal jeg være både lege og prinsesse. Om dagen lege.', 'Ved frokostbordet, helt alvorlig.'],
  ['2026-01-21', 'milestone', 'n', 'Sa «takk» helt av seg selv'],
  ['2026-02-14', 'quote', 'e', 'Pappa, hvorfor har ikke fisker øyelokk?', 'I badekaret, etter å ha stirret lenge på en gummifisk.', true],
  ['2026-03-02', 'quote', 'e', 'Jeg er ikke sint, jeg er bare litt lei av alle sammen.'],
  ['2026-03-28', 'quote', 'n', 'Mamma, månen følger etter bilen vår!'],
  ['2026-04-12', 'milestone', 'e', 'Fem år – og ønsket seg en ekte hammer'],
  ['2026-04-20', 'quote', 'e', 'Vet du hva, når man dør blir man til en stjerne, men bare hvis man har vært snill. Har man vært litt slem, blir man en sånn stjerne som ikke lyser så mye, men den er fin likevel. Og oldefar er den store der borte ved siden av månen.'],
  ['2026-05-06', 'quote', 'n', 'Den bilen er sint fordi den har sinte lys.'],
  ['2026-05-17', 'quote', 'e', 'Hurra for meg og for Norge og for is!'],
  ['2026-05-29', 'milestone', 'n', 'Sparket seg fram på sparkesykkel uten hjelp'],
  ['2026-06-11', 'quote', 'e', 'Jeg kan ikke rydde nå, jeg har så vondt i armene av å leke.'],
  ['2026-06-24', 'milestone', 'e', 'Svømte fem tak uten armringer'],
  ['2026-07-03', 'quote', 'n', 'Sola er varm fordi den har på seg genser.'],
  ['2026-07-22', 'milestone', 'n', 'Holdt en krabbe helt selv'],
  ['2026-08-09', 'quote', 'e', 'Bestemor, du er gammel, men du er ikke ødelagt.', '', true],
  ['2026-08-28', 'quote', 'n', 'Nei! Jeg er ikke liten, jeg er Noah.'],
  ['2026-09-14', 'quote', 'e', 'Læreren sa at jeg var flink. To ganger.'],
  ['2026-09-30', 'milestone', 'n', 'Kledde på seg regndressen helt selv (bak fram)'],
  ['2026-10-12', 'quote', 'e', 'Høsten er når trærne tar av seg klærne og vi tar på oss flere.'],
  ['2026-10-31', 'quote', 'n', 'Jeg er et spøkelse, men et snilt et som liker rosiner.'],
  ['2026-11-08', 'milestone', 'e', 'Mistet den første tanna'],
  ['2026-11-14', 'milestone', 'n', 'Sang hele «Lille Petter Edderkopp» alene'],
  ['2026-11-20', 'quote', 'n', 'Når snøen kommer, skal jeg spise den.'],
];

// Bildefilene (MINNEBOK_PHOTOS) heter <nr>-<L|P|S>.jpg; uten mappe tegnes et bilde i samme form.
const SHAPE = { L: [2400, 1600], P: [1600, 2400], S: [2000, 2000] };

/** Bildeminner (og sitater/milepæler med bilde). */
export const PHOTOS = [
  ['2026-01-17', 'photo', 'en', 'Første snødag på tunet', ['188-L', '186-P']],
  ['2026-03-15', 'milestone', 'e', 'Gikk på ski hele veien til hytta', ['140-P'], 'Med kakao i sekken som belønning.', true],
  ['2026-04-27', 'photo', 'e', 'Kirsebærtreet blomstrer', ['025-L', '082-P']],
  ['2026-05-17', 'photo', 'en', '17. mai i sentrum', ['106-L']],
  ['2026-06-08', 'photo', 'n', 'Bringebær rett fra busken', ['102-L'], '', true],
  ['2026-06-20', 'photo', 'en', 'Bare føtter i gresset', ['103-L', '152-S']],
  ['2026-07-08', 'photo', 'en', 'Stranda på Hvaler', ['013-L', '092-P', '156-S', '199-L'], '', true],
  ['2026-07-15', 'quote', 'e', 'Kan vi bo på hytta for alltid? Til jeg blir sju i hvert fall.', ['085-L']],
  ['2026-07-18', 'photo', 'en', 'Morgenbad ved hytta', ['128-L', '124-L']],
  ['2026-07-26', 'photo', 'n', '', ['146-P']],
  ['2026-08-02', 'photo', 'en', 'Kua på fjellet som ville hilse', ['200-L'], '', true],
  ['2026-08-19', 'milestone', 'e', 'Første skoledag', ['064-L', '065-P'], 'Sekken var nesten like stor som henne.', true],
  ['2026-09-21', 'photo', 'en', 'Fjelltur i solnedgang', ['206-L', '177-P', '010-L']],
  ['2026-10-04', 'photo', 'en', 'Høstløv overalt', ['167-L', '017-P']],
  ['2026-10-18', 'photo', 'n', 'Noah og Bamse', ['169-L']],
  ['2026-11-02', 'photo', 'en', 'Kveldstur', ['054-L', '129-L']],
];

/**
 * Laster opp bilder (tre størrelser, som appen) og lagrer minnet gjennom API-et.
 * @param page innlogget side som har åpnet appen
 * @param {{ id: string }} family
 * @param {object} entry { type, date, text, note, childIds, favorite }
 * @param {string[]} names bildefilnavn uten .jpg, f.eks. '188-L'
 */
export async function uploadPhotoEntry(page, family, entry, names) {
  const dir = process.env.MINNEBOK_PHOTOS;
  const photos = names.map((name, i) => {
    const file = dir ? join(dir, `${name}.jpg`) : null;
    const [w, h] = SHAPE[name.slice(-1)] ?? [1600, 1200];
    return { b64: file && existsSync(file) ? readFileSync(file).toString('base64') : null, w, h, hue: (Number.parseInt(name, 10) * 47 + i * 31) % 360, label: entry.text || name };
  });
  return page.evaluate(
    async ({ fid, entry, photos, eid, mids }) => {
      const source = async ({ b64, w, h, hue, label }) => {
        if (b64) {
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
        }
        // Et enkelt «landskap»: himmel, åser og sol, så sidene får noe å vise.
        const canvas = new OffscreenCanvas(w, h);
        const g = canvas.getContext('2d');
        g.fillStyle = `hsl(${hue} 45% 74%)`;
        g.fillRect(0, 0, w, h);
        g.fillStyle = `hsl(${(hue + 30) % 360} 60% 86%)`;
        g.beginPath();
        g.arc(w * 0.7, h * 0.3, Math.min(w, h) * 0.12, 0, Math.PI * 2);
        g.fill();
        for (let layer = 0; layer < 3; layer += 1) {
          g.fillStyle = `hsl(${(hue + 140 + layer * 12) % 360} ${30 + layer * 8}% ${48 - layer * 12}%)`;
          g.beginPath();
          g.moveTo(0, h);
          for (let x = 0; x <= w; x += w / 8) g.lineTo(x, h * (0.55 + layer * 0.12) + Math.sin(x / w * 6 + layer * 2 + hue) * h * 0.06);
          g.lineTo(w, h);
          g.fill();
        }
        g.fillStyle = 'rgba(255,255,255,0.85)';
        g.font = `600 ${Math.round(h * 0.05)}px sans-serif`;
        g.fillText(label, w * 0.05, h * 0.93);
        return canvas.transferToImageBitmap();
      };
      for (let i = 0; i < photos.length; i += 1) {
        const bitmap = await source(photos[i]);
        for (const [variant, edge] of [['thumb', 480], ['medium', 1600], ['full', 4096]]) {
          const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(bitmap.width * scale);
          canvas.height = Math.round(bitmap.height * scale);
          const g = canvas.getContext('2d');
          g.imageSmoothingQuality = 'high';
          g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
          const res = await fetch(`/api/families/${fid}/media/${mids[i]}/${variant}`, {
            method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob,
          });
          if (!res.ok) throw new Error(`Opplasting feilet: ${res.status} ${await res.text()}`);
        }
      }
      const res = await fetch(`/api/families/${fid}/entries/${eid}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...entry, mediaIds: mids }),
      });
      if (!res.ok) throw new Error(`Lagring feilet: ${res.status} ${await res.text()}`);
      return (await res.json()).entry;
    },
    { fid: family.id, entry, photos, eid: newId(), mids: photos.map(() => newId()) },
  );
}

/**
 * Legger inn hele året. @returns {{ emma, noah, texts: number, photos: number }}
 * @param e2e fra startE2E()
 * @param page innlogget side (eieren) som har åpnet appen
 * @param {{ user }} owner klienten fra newUserPage
 */
export async function seedYear(e2e, page, family, owner) {
  const emma = e2e.seedChild(family, { name: 'Emma', birthdate: '2021-04-12', color: 'c1', sort: 0 });
  const noah = e2e.seedChild(family, { name: 'Noah', birthdate: '2024-02-03', color: 'c4', sort: 1 });
  const kids = (code) => (code === 'en' ? [emma.id, noah.id] : code === 'e' ? [emma.id] : [noah.id]);
  for (const [date, type, kid, text, note = '', favorite = false] of TEXTS) {
    e2e.seedEntry(family, owner, { type, date, text, note, childIds: kids(kid), favorite });
  }
  for (const [date, type, kid, text, names, note = '', favorite = false] of PHOTOS) {
    await uploadPhotoEntry(page, family, { type, date, text, note, childIds: kids(kid), favorite }, names);
  }
  return { emma, noah, texts: TEXTS.length, photos: PHOTOS.length };
}

// ---------------------------------------------------------------------------------
// Testen
// ---------------------------------------------------------------------------------

const MM_TO_PT = 72 / 25.4;
const pathOf = (page) => new URL(page.url()).pathname;
const settle = (page, ms = 350) => page.waitForTimeout(ms);
const getJson = (page, url) => page.evaluate((target) => fetch(target).then((r) => (r.ok ? r.json() : { status: r.status })), url);

/** Antall sider og sidestørrelsene i en PDF fra Chromium (objektstrømmer er ikke komprimert). */
export function pdfInfo(buffer) {
  const text = buffer.toString('latin1');
  const pages = (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;
  const boxes = [...text.matchAll(/\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/g)].map((m) => ({
    w: Number(m[3]) - Number(m[1]),
    h: Number(m[4]) - Number(m[2]),
  }));
  return { pages, boxes, jpegs: (text.match(/\/DCTDecode/g) ?? []).length };
}

/** Stemmer alle sidene med arket (mm), ±1 pt? */
function boxesMatch(info, wMm, hMm) {
  const w = wMm * MM_TO_PT;
  const h = hMm * MM_TO_PT;
  return info.boxes.length > 0 && info.boxes.every((box) => Math.abs(box.w - w) <= 1 && Math.abs(box.h - h) <= 1);
}

/** Åpner utskriften og venter til knappen er klar (skrifter, tekst og bilder). */
async function openPrint(e2e, page, bookId) {
  await e2e.open(page, `/bok/${bookId}/utskrift`);
  await page.locator('.bk-print[data-ready="true"]').waitFor({ timeout: 90_000 });
}

/** Skjermbilde av oppslag nr. `first` og det neste i utskriftsvisningen (to sider side om side). */
async function shotSpread(e2e, page, name, first) {
  const sheets = page.locator('.bk-print-sheet > .mb-frame');
  await sheets.nth(first).scrollIntoViewIfNeeded();
  await settle(page, 150);
  const a = await sheets.nth(first).boundingBox();
  const b = await sheets.nth(first + 1).boundingBox();
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const clip = { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
  return e2e.shot(page, name, { clip });
}

export default async function ({ check, startE2E }) {
  const e2e = await startE2E();
  try {
    const kari = await e2e.newUserPage('kari@example.no', 'Kari', { viewport: MOBILE });
    const page = kari.page;
    const family = e2e.seedFamily(kari.user, 'Familien Berg');
    const bestemorClient = e2e.app.login('bestemor@example.no', 'Bestemor');
    e2e.addMember(family, bestemorClient, 'viewer');

    // ---------- Tom hylle ----------

    await e2e.open(page, '/boker');
    await page.locator('.bk-intro').waitFor();
    check(
      'tom hylle forklarer ideen i fire steg og tilbyr «Lag ny bok»',
      (await page.locator('.bk-step').count()) === 4 &&
        (await page.getByRole('link', { name: 'Lag ny bok' }).count()) === 1 &&
        (await page.locator('.bk-intro').textContent()).includes('Skriv ut'),
    );
    await e2e.shot(page, 'books-empty-mobile', { fullPage: true });

    // ---------- Et år med minner ----------

    const seeded = await seedYear(e2e, page, family, kari.user);
    const total = seeded.texts + seeded.photos;

    // ---------- Veiviseren ----------

    await page.getByRole('link', { name: 'Lag ny bok' }).click();
    await page.waitForURL('**/boker/ny');
    await page.locator('[data-preview] .mb-frame').first().waitFor({ timeout: 20_000 });
    await page.locator('[data-preview] [data-fit="pending"]').waitFor({ state: 'detached' }).catch(() => {});
    const yearOption = page.getByRole('radio', { name: new RegExp(`${YEAR}`) });
    check('året er valgt og viser antall minner', (await yearOption.isChecked()) && (await page.locator('.bk-year').first().textContent()).includes(`${total} minner`));
    check('tittelen foreslås etter barna', (await page.getByLabel('Tittel på forsiden').inputValue()) === `Emma og Noah ${YEAR}`);
    const lengthTexts = await page.locator('.bk-length-pages').allTextContents();
    check('lengdene viser omtrentlig sidetall', lengthTexts.length === 3 && lengthTexts.every((t) => /^ca\. \d+ sider$/.test(t)), lengthTexts.join(' | '));
    check('formatene vises med forsiden i riktig form', (await page.locator('.bk-format .mb-frame').count()) === 4);
    check('temaene vises som ekte sider', (await page.locator('.bk-theme .mb-frame[data-theme]').count()) === 3);
    await e2e.shot(page, 'books-wizard-mobile', { fullPage: true });

    await page.getByRole('radio', { name: /Middels/ }).check();
    await settle(page, 200);
    const pagesText = await page.locator('.bk-preview-sum').textContent();
    await page.getByRole('button', { name: 'Lag boka' }).click();
    await page.waitForURL((url) => /^\/bok\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 20_000 });
    const bookId = pathOf(page).split('/')[2];
    const { book } = await getJson(page, `/api/families/${family.id}/books/${bookId}`);
    check(
      'veiviseren lager boka med forslaget og åpner den',
      book?.doc?.title === `Emma og Noah ${YEAR}` && book.doc.options.length === 'middels' && book.doc.pages.length >= 20 && book.version === 1 &&
        pagesText.startsWith(`${book.doc.pages.length} sider`),
      `${book?.doc?.pages?.length} sider, forhåndsvisning: ${pagesText}`,
    );

    // ---------- Hylla ----------

    await e2e.open(page, '/boker');
    const card = page.locator(`[data-book="${bookId}"]`);
    await card.locator('.mb-frame [data-fit="ok"]').first().waitFor({ timeout: 20_000 });
    const cardText = await card.textContent();
    check(
      'hylla viser boka med forside, år, sidetall og hvem som endret den',
      cardText.includes(`Emma og Noah ${YEAR}`) && cardText.includes(`${book.doc.pages.length} sider`) && cardText.includes('Sist endret av deg') &&
        (await card.locator('.mb-frame img').count()) === 1,
      cardText,
    );
    await settle(page);
    await e2e.shot(page, 'books-list-mobile');
    const thumbFs = await card.locator('.mb-label[data-role="title"]').evaluate((el) => el.style.getPropertyValue('--mb-fs'));

    const dark = await e2e.newPage({ viewport: MOBILE, colorScheme: 'dark', cookie: kari.user.cookie });
    await e2e.open(dark.page, '/boker');
    await dark.page.locator(`[data-book="${bookId}"] .mb-frame img`).waitFor();
    await settle(dark.page);
    await e2e.shot(dark.page, 'books-list-mobile-dark');

    // ---------- Utskrift ----------

    const desk = await e2e.newPage({ viewport: { width: 1600, height: 1000 }, cookie: kari.user.cookie });
    await openPrint(e2e, desk.page, bookId);
    const sheetCount = await desk.page.locator('.bk-print-sheet').count();
    check('utskriften har ett ark per side', sheetCount === book.doc.pages.length);
    check('all tekst er tilpasset før knappen slås på', (await desk.page.locator('.bk-print [data-fit="pending"], .bk-print [data-fit="measuring"]').count()) === 0);
    check('knappen «Skriv ut / lagre som PDF» er klar', await desk.page.getByRole('button', { name: 'Skriv ut / lagre som PDF' }).isEnabled());
    const printFs = await desk.page.locator('.bk-print-sheet').first().locator('.mb-label[data-role="title"]').evaluate((el) => el.style.getPropertyValue('--mb-fs'));
    check('forsidetittelen har samme størrelse i miniatyr og på utskrift', thumbFs !== '' && thumbFs === printFs, `${thumbFs} / ${printFs}`);
    check(
      'utskriften bruker bilder i utskriftsstørrelse',
      (await desk.page.locator('.bk-print-sheet img[data-variant="thumb"]').count()) === 0 && (await desk.page.locator('.bk-print-sheet img').count()) > 10,
    );
    await e2e.shot(desk.page, 'books-print-desktop');

    let pdf = pdfInfo(await desk.page.pdf({ preferCSSPageSize: true, printBackground: true }));
    check('PDF-en har like mange sider som boka', pdf.pages === book.doc.pages.length, `${pdf.pages} / ${book.doc.pages.length}`);
    check('hver PDF-side er 21 × 21 cm', boxesMatch(pdf, 210, 210), JSON.stringify(pdf.boxes[0]));
    check('bildene ligger i PDF-en som JPEG', pdf.jpegs > 10, `${pdf.jpegs}`);

    await desk.page.getByLabel(/Utfall/).check();
    await desk.page.waitForFunction(() => getComputedStyle(document.querySelector('.bk-print-sheet > .mb-frame')).getPropertyValue('--mb-sheet-w').trim() === '216mm');
    await desk.page.locator('.bk-print[data-ready="true"]').waitFor({ timeout: 60_000 });
    pdf = pdfInfo(await desk.page.pdf({ preferCSSPageSize: true, printBackground: true }));
    check('med utfall er hver side 3 mm større på alle kanter', pdf.pages === book.doc.pages.length && boxesMatch(pdf, 216, 216), JSON.stringify(pdf.boxes[0]));
    await desk.page.getByLabel(/Utfall/).uncheck();

    const preflight = desk.page.locator('.bk-print-side');
    check('sjekklista før utskrift står der, med veiledning for nettleserne', (await preflight.textContent()).includes('Før du skriver ut') && (await preflight.textContent()).includes('Safari'));

    // ---------- Et annet format: A4 liggende, mørkt galleri – gjennom veiviseren på stor skjerm ----------

    await e2e.open(desk.page, '/boker/ny');
    await desk.page.locator('[data-preview] .mb-frame').first().waitFor({ timeout: 20_000 });
    await desk.page.getByRole('radio', { name: /A4 liggende/ }).check();
    await desk.page.getByRole('radio', { name: /Mørk galleri/ }).check();
    await desk.page.getByLabel('Tittel på forsiden').fill('Året vårt');
    await settle(desk.page, 400);
    await e2e.shot(desk.page, 'books-wizard-desktop');
    await desk.page.getByRole('button', { name: 'Lag boka' }).click();
    await desk.page.waitForURL((url) => /^\/bok\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 20_000 });
    const landId = pathOf(desk.page).split('/')[2];
    const land = (await getJson(desk.page, `/api/families/${family.id}/books/${landId}`)).book;
    check('boka nr. to har eget format, tema og tittel', land.doc.format === 'a4l' && land.doc.theme === 'natt' && land.doc.title === 'Året vårt');
    await openPrint(e2e, desk.page, landId);
    pdf = pdfInfo(await desk.page.pdf({ preferCSSPageSize: true, printBackground: true }));
    check('A4 liggende: riktig sidetall og 297 × 210 mm', pdf.pages === land.doc.pages.length && boxesMatch(pdf, 297, 210), `${pdf.pages} / ${land.doc.pages.length} ${JSON.stringify(pdf.boxes[0])}`);
    await shotSpread(e2e, desk.page, 'books-theme-natt-a4l', 3);

    // ---------- Temaene, oppslag for oppslag ----------

    const variants = { lys: bookId, natt: null, varm: null };
    for (const theme of ['natt', 'varm']) {
      const id = newId();
      const res = await kari.user.put(`/api/families/${family.id}/books/${id}`, { doc: { ...book.doc, theme, title: `${book.doc.title}` }, baseVersion: 0 });
      variants[theme] = res.status === 201 ? id : null;
    }
    check('samme bok i alle tre temaer', Boolean(variants.natt && variants.varm));
    for (const [theme, id] of Object.entries(variants)) {
      if (!id) continue;
      await openPrint(e2e, desk.page, id);
      const types = await desk.page.locator('.bk-print-sheet .mb-page').evaluateAll((els) => els.map((el) => el.dataset.template));
      // Oppslag med det mest typiske: bilde + tekst, sitater, milepæler, bildesider.
      const wanted = ['ms', 'pt-l', 'pt-p', 't2', 'p3-hero-l', 'p2-pl'];
      const picks = [1];
      for (const id2 of wanted) {
        const index = types.indexOf(id2);
        const first = index % 2 === 1 ? index : index - 1;
        if (index > 0 && first > 0 && first + 1 < types.length - 1 && !picks.includes(first)) picks.push(first);
        if (picks.length >= 4) break;
      }
      for (const first of picks) await shotSpread(e2e, desk.page, `books-theme-${theme}-${String(first).padStart(2, '0')}`, first);
      await desk.page.locator('.bk-print-sheet').first().scrollIntoViewIfNeeded();
      await e2e.shot(desk.page, `books-theme-${theme}-cover`, { clip: await desk.page.locator('.bk-print-sheet > .mb-frame').first().boundingBox() });
    }

    // Hylla med fire bøker på stor skjerm.
    const shelf = await e2e.newPage({ viewport: { width: 1280, height: 800 }, cookie: kari.user.cookie });
    await e2e.open(shelf.page, '/boker');
    await shelf.page.locator('.bk-card .mb-frame img').nth(3).waitFor({ timeout: 20_000 });
    check('hylla viser alle bøkene med forside', (await shelf.page.locator('.bk-card').count()) === 4 && (await shelf.page.locator('.bk-card .mb-frame').count()) === 4);
    await settle(shelf.page);
    await e2e.shot(shelf.page, 'books-list-desktop');

    // ---------- Sidetegneren i redigeringsmodus (det editoren bygger på) ----------

    const edit = await desk.page.evaluate(async ({ doc }) => {
      const { html, render } = await import('/js/lib/ui.js');
      const { PageView } = await import('/js/book/page-view.js');
      const { makeCtx } = await import('/shared/book/model.js');
      const host = document.createElement('div');
      document.body.append(host);
      const clicks = [];
      const keys = [];
      const gone = { entryId: '00000000-0000-4000-8000-000000000000', mediaId: '00000000-0000-4000-8000-000000000001' };
      const page = { id: 'testpg1', template: 'p2-ll', items: [null, gone] };
      render(
        html`<${PageView} doc=${doc} page=${page} index=${1} ctx=${makeCtx([], [], 99)} mode="edit" width=${400} selected=${0}
          onSlotClick=${(slot) => clicks.push(slot)} onSlotKeyDown=${(slot, event) => keys.push(`${slot}:${event.key}`)} />`,
        host,
      );
      host.querySelector('[data-slot="1"]').click();
      host.querySelector('[data-slot="0"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const result = {
        placeholders: [...host.querySelectorAll('.mb-ph')].map((el) => el.textContent.trim()),
        selected: host.querySelector('[data-selected]')?.getAttribute('data-slot'),
        role: host.querySelector('[data-slot="0"]').getAttribute('role'),
        label: host.querySelector('[data-slot="1"]').getAttribute('aria-label'),
        states: [...host.querySelectorAll('.mb-slot')].map((el) => el.getAttribute('data-state')),
        clicks,
        keys,
      };
      render(null, host);
      host.remove();
      return result;
    }, { doc: book.doc });
    check(
      'redigeringsmodus: plassholdere, valgt plass og trykk/taster går til editoren',
      edit.placeholders.join('|') === 'Legg til bilde|Minnet er slettet' && edit.selected === '0' && edit.role === 'button' &&
        edit.states.join() === 'empty,stale' && edit.clicks.join() === '1,0' && edit.keys.join() === '0:Enter' && edit.label === 'Minnet er slettet',
      JSON.stringify(edit),
    );

    // ---------- Den som bare kan se ----------

    const bestemor = await e2e.newPage({ viewport: MOBILE, cookie: bestemorClient.cookie });
    await e2e.open(bestemor.page, '/boker');
    await bestemor.page.locator('.bk-card').first().waitFor();
    check(
      'leseren ser bøkene, men ikke «Lag ny bok»',
      (await bestemor.page.locator('.bk-card').count()) === 4 && (await bestemor.page.getByRole('link', { name: 'Lag ny bok' }).count()) === 0,
    );
    const viewerCard = bestemor.page.locator(`[data-book="${bookId}"]`);
    check(
      'leseren kan se og skrive ut, men ikke slette',
      (await viewerCard.getByRole('link', { name: 'Skriv ut' }).count()) === 1 &&
        (await viewerCard.getByRole('link', { name: 'Se boka' }).count()) === 1 &&
        (await viewerCard.getByRole('button', { name: /Flere valg/ }).count()) === 0,
    );
    await e2e.shot(bestemor.page, 'books-list-viewer-mobile');
    await e2e.open(bestemor.page, '/boker/ny');
    check('veiviseren sier fra til leseren', await bestemor.page.getByText('Du kan se bøkene, men ikke lage nye').isVisible());
    await openPrint(e2e, bestemor.page, bookId);
    check('leseren kan åpne utskriften', await bestemor.page.getByRole('button', { name: 'Skriv ut / lagre som PDF' }).isEnabled());
    await e2e.shot(bestemor.page, 'books-print-viewer-mobile');

    check('ingen feil i nettleseren underveis', e2e.problems.length === 0, e2e.problems.slice(0, 5).join(' | '));
  } finally {
    await e2e.close();
  }
}
