// Felles rigg for testene som kjører hele appen i en ekte nettleser (Chromium).
// Hver test får sin egen tjener med tom database, og logger inn uten å gå veien om
// e-post: innloggingen legges rett i databasen og kjeksen settes i nettleseren.
//
// Skjermbilder havner i mappa MINNEBOK_SHOTS (ellers en midlertidig mappe).

import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp, T0 } from '../test/helpers.js';
import { newId } from '../shared/ids.js';

// Playwright ligger installert i maskinen, men finnes bare via require.
const { chromium } = createRequire(import.meta.url)('playwright');

export const MOBILE = { width: 390, height: 844 };
export const DESKTOP = { width: 1280, height: 800 };

const SHOTS = process.env.MINNEBOK_SHOTS || mkdtempSync(join(tmpdir(), 'minnebok-shots-'));
mkdirSync(SHOTS, { recursive: true });

/**
 * Starter tjener og nettleser.
 * @param {object} [env] ekstra miljøvariabler til tjeneren
 */
export async function startE2E(env = {}) {
  const app = await startApp({ MINNEBOK_DEV: '1', SIGNUP_MODE: 'open', ...env });
  // Testtjeneren har en klokke som står stille. Nettleseren bruker dagens dato, så
  // tjeneren må være enig om hvilken dag det er.
  app.clock.advance(Date.now() - T0);
  const browser = await chromium.launch();
  /** Feil nettleseren har meldt: konsollfeil, brudd på CSP, unntak, 5xx. */
  const problems = [];

  /**
   * En ny «enhet». @returns {{ page, context }}
   * @param {{ viewport?, colorScheme?, cookie?: string }} [options]
   */
  async function newPage({ viewport = MOBILE, colorScheme = 'light', cookie } = {}) {
    const context = await browser.newContext({ viewport, colorScheme, locale: 'nb-NO', hasTouch: viewport.width < 600 });
    if (cookie) {
      const [name, value] = cookie.split('=');
      await context.addCookies([{ name, value, url: app.url }]);
    }
    const page = await context.newPage();
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      // Uinnlogget er /api/me ment å svare 401, og nettleseren logger det som en feil.
      if (text.includes('401')) return;
      problems.push(`konsoll: ${text.slice(0, 300)}`);
    });
    page.on('pageerror', (error) => problems.push(`unntak: ${String(error).slice(0, 300)}`));
    page.on('response', (response) => {
      if (response.status() >= 500) problems.push(`HTTP ${response.status()} ${response.url().replace(app.url, '')}`);
    });
    return { page, context };
  }

  /**
   * En innlogget bruker i sin egen nettleser.
   * @returns {{ page, context, user }} user = API-klienten fra test/helpers.js (user.user.id, user.get/put/…)
   */
  async function newUserPage(email, name, options = {}) {
    const user = app.login(email, name);
    const { page, context } = await newPage({ ...options, cookie: user.cookie });
    return { page, context, user };
  }

  /** Åpner en side i appen og venter til den er ferdig tegnet. */
  async function open(page, path = '/') {
    await page.goto(app.url + path, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
  }

  /** Skjermbilde. Returnerer filstien. */
  async function shot(page, name, options = {}) {
    const path = join(SHOTS, `${name}.png`);
    await page.screenshot({ path, ...options });
    return path;
  }

  /**
   * Et minne rett i databasen (uten bilder).
   * @param {{ id: string }} family fra app.seedFamily
   * @param {{ user: { id: string } }} author
   * @param {{ type?, date?, text?, note?, childIds?, favorite? }} fields
   */
  function seedEntry(family, author, fields = {}) {
    const entry = { id: newId(), type: 'quote', date: '2026-05-17', text: 'Hei', note: '', childIds: [], favorite: false, ...fields };
    const now = app.clock.now();
    app.db.run(
      `INSERT INTO entries (id, family_id, type, date, text, note, favorite, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.id, family.id, entry.type, entry.date, entry.text, entry.note, entry.favorite ? 1 : 0, author.user.id, now, now,
    );
    for (const childId of entry.childIds) {
      app.db.run('INSERT INTO entry_children (entry_id, child_id) VALUES (?, ?)', entry.id, childId);
    }
    // Minner laget i samme millisekund ville fått tilfeldig rekkefølge.
    app.clock.advance(1);
    return entry;
  }

  /**
   * Et bildeminne med ekte JPEG-filer, tegnet i nettleseren og lastet opp gjennom API-et
   * (tjeneren godtar bare ekte JPEG, og skjermbildene trenger bilder som kan vises).
   * @param page en innlogget side (må ha åpnet appen)
   * @param {{ id: string }} family
   * @param {{ type?, date?, text?, note?, childIds?, favorite?, photos?: Array<{ w, h, hue?, label? }> }} fields
   * @returns {Promise<object>} minnet slik API-et returnerer det
   */
  async function seedPhotoEntry(page, family, fields = {}) {
    const { photos = [{ w: 1600, h: 1200 }], ...rest } = fields;
    const entry = { type: 'photo', date: '2026-05-17', text: '', note: '', childIds: [], favorite: false, ...rest };
    return page.evaluate(
      async ({ fid, entry, photos, eid, mids }) => {
        const draw = async (w, h, hue, label, edge) => {
          const scale = Math.min(1, edge / Math.max(w, h));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(w * scale);
          canvas.height = Math.round(h * scale);
          const g = canvas.getContext('2d');
          const sky = g.createLinearGradient(0, 0, 0, canvas.height);
          sky.addColorStop(0, `hsl(${hue} 55% 78%)`);
          sky.addColorStop(1, `hsl(${(hue + 40) % 360} 45% 52%)`);
          g.fillStyle = sky;
          g.fillRect(0, 0, canvas.width, canvas.height);
          g.fillStyle = `hsl(${(hue + 200) % 360} 40% 30% / 0.55)`;
          g.beginPath();
          g.arc(canvas.width * 0.5, canvas.height * 0.42, Math.min(canvas.width, canvas.height) * 0.22, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = 'rgba(255,255,255,0.9)';
          g.font = `600 ${Math.round(canvas.height * 0.07)}px sans-serif`;
          g.fillText(label, canvas.width * 0.06, canvas.height * 0.92);
          return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
        };
        for (let i = 0; i < photos.length; i += 1) {
          const { w, h, hue = (i * 67 + 20) % 360, label = `Bilde ${i + 1}` } = photos[i];
          for (const [variant, edge] of [['thumb', 480], ['medium', 1600], ['full', 4096]]) {
            const blob = await draw(w, h, hue, label, edge);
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

  return {
    app,
    url: app.url,
    browser,
    problems,
    newPage,
    newUserPage,
    open,
    shot,
    seedFamily: app.seedFamily,
    addMember: app.addMember,
    seedChild: app.seedChild,
    seedEntry,
    seedPhotoEntry,
    shotsDir: SHOTS,
    async close() {
      await browser.close();
      await app.close();
    },
  };
}
