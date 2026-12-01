// Tekstinnpassing for boksidene: hver tekstplass får den største størrelsen på stigen
// (textLadder) der teksten får plass, målt i sidens faste layout på 1600 px.
//
// Hvorfor målingen holder overalt: en side legges alltid ut 1600 px bred og skaleres med
// transform (se page-view.js). clientHeight, offsetHeight og scrollWidth er layoutmål
// som transform ikke rører, så miniatyren, editoren og utskriften måler nøyaktig det
// samme – og får samme trinn og samme linjeskift.
//
// Hvorfor hurtiglager: den samme teksten i samme plass på samme tema og format gir
// alltid samme svar. Nøkkelen bygges av alt som påvirker resultatet, så en side som
// tegnes på nytt (eller vises både som miniatyr og stor) slipper å måles igjen.
//
// Hvorfor vi venter på skriftene: måler vi med reserveskriften, blir svaret feil og
// huskes feil. Ingenting måles eller huskes før bokas skrifter er lastet.

import { hash32 } from '/shared/book/suggest.js';
import { TEXT_SIZES, textLadder } from '/shared/book/templates.js';

// ---------- Skriftene ----------

// Hver fil er en variabel skrift, så én vekt per fil holder for å laste hele fila.
// Figtree kursiv brukes ikke i boka.
const BOOK_FACES = ['400 16px Figtree', 'italic 400 16px Fraunces', '600 16px Fraunces', '600 16px Caveat'];

let fontsReady = false;
let fontsPromise = null;

/** Er bokas skrifter lastet? Da kan tekst måles. */
export function fontsAreReady() {
  return fontsReady;
}

/**
 * Laster skriftene boka bruker og venter til de er klare. `document.fonts.ready` alene
 * holder ikke: en skrift som ingen side har bedt om ennå (Caveat før første «varm»-side)
 * er ikke «på vei», og da er ready allerede oppfylt. Feiler en skrift, måles det med
 * reserveskriften heller enn aldri.
 * @returns {Promise<void>}
 */
export function bookFontsReady() {
  if (fontsPromise) return fontsPromise;
  if (typeof document === 'undefined' || !document.fonts) {
    fontsReady = true;
    fontsPromise = Promise.resolve();
    return fontsPromise;
  }
  fontsPromise = Promise.all(BOOK_FACES.map((face) => document.fonts.load(face).catch(() => [])))
    .then(() => document.fonts.ready)
    .catch(() => {})
    .then(() => {
      fontsReady = true;
    });
  return fontsPromise;
}

// ---------- Hurtiglageret ----------

const MAX_CACHE = 5000;
const cache = new Map();

/**
 * Nøkkelen for én plass: tema, format, størrelse, type, plassens mål og teksten.
 * @param {{ theme: string, format: string, size: string, type?: string, w: number, h: number, parts: string[] }} info
 */
export function fitKey({ theme, format, size, type = '', w, h, parts }) {
  const text = parts.join('\u0001');
  return `${theme}|${format}|${size}|${type}|${w}x${h}|${hash32(text).toString(36)}:${text.length}`;
}

/** Det som er målt for nøkkelen: { fs, fits, lines }, eller null. */
export function cachedFit(key) {
  return cache.get(key) ?? null;
}

function remember(key, result) {
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, result);
}

/** Glem alt som er målt (brukes av tester og når skriftene byttes). */
export function clearFitCache() {
  cache.clear();
}

// ---------- Målingen ----------

const px = (value) => Number.parseFloat(value) || 0;

/**
 * Finner største trinn på stigen der teksten får plass i plassen.
 *
 * Forventet oppbygning: `slot` (fast størrelse, padding, overflow: hidden) → `inner`
 * (blokk med auto-marger, så overløp bare går nedover og kan måles) → `main` (selve
 * teksten, font-size regnet fra --mb-fs). Lange ord får ikke brytes under målingen
 * (overflow-wrap: normal), så et ord som stikker ut, gir mindre skrift i stedet for et
 * ord delt på midten.
 *
 * @param {HTMLElement} slot
 * @param {{ ladder: readonly number[], maxLines?: number }} options
 * @returns {{ fs: number, fits: boolean, lines: number } | null} null når plassen ikke er
 *   lagt ut (skjult) og ikke kan måles
 */
export function measureFit(slot, { ladder, maxLines = 0 }) {
  const inner = slot.firstElementChild;
  const main = inner?.querySelector('[data-fit-main]');
  if (!inner || !main || ladder.length === 0) return null;
  if (slot.clientWidth === 0 || slot.clientHeight === 0) return null;

  const style = getComputedStyle(slot);
  const availH = slot.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
  const availW = slot.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
  slot.setAttribute('data-fit', 'measuring');

  const set = (k) => slot.style.setProperty('--mb-fs', String(ladder[k]));
  const lineHeight = () => px(getComputedStyle(main).lineHeight) || main.offsetHeight;
  const fits = () => {
    if (inner.offsetHeight > availH + 1 || inner.scrollWidth > availW + 1) return false;
    if (maxLines > 0 && main.offsetHeight > maxLines * lineHeight() + 1) return false;
    return true;
  };

  const last = ladder.length - 1;
  let k = 0;
  set(0);
  let ok = fits();
  if (!ok) {
    // Minste k som passer. Antar at «passer» blir sannere jo mindre skrift; sjekkes etterpå.
    let lo = 1;
    let hi = last;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      set(mid);
      if (fits()) hi = mid;
      else lo = mid + 1;
    }
    k = lo;
    set(k);
    ok = fits();
    while (!ok && k < last) {
      k += 1;
      set(k);
      ok = fits();
    }
  }

  let lines = 0;
  if (!ok) {
    // Får ikke plass selv på minste trinn: så mange hele linjer som rommes, resten kuttes.
    const height = lineHeight();
    const room = availH - (inner.offsetHeight - main.offsetHeight);
    lines = Math.max(1, Math.floor((room + 1) / height));
    if (maxLines > 0) lines = Math.min(lines, maxLines);
  }
  return { fs: ladder[k], fits: ok, lines };
}

/** Skriver et resultat inn i plassen (det samme som tegnes når resultatet kommer fra lageret). */
export function applyFit(slot, result) {
  slot.style.setProperty('--mb-fs', String(result.fs));
  if (result.fits) slot.style.removeProperty('--mb-lines');
  else slot.style.setProperty('--mb-lines', String(result.lines));
  slot.setAttribute('data-fit', result.fits ? 'ok' : 'overflow');
}

/**
 * Tilpasser én plass: fra lageret når nøkkelen er kjent, ellers målt (og husket).
 * Gjør ingenting før skriftene er klare.
 * @param {HTMLElement} slot
 * @param {{ key: string, size: string }} info `size` er nøkkelen i TEXT_SIZES
 * @returns {{ fs: number, fits: boolean, lines: number } | null}
 */
export function fitSlot(slot, { key, size }) {
  if (!fontsReady) return null;
  let result = cachedFit(key);
  if (!result) {
    result = measureFit(slot, { ladder: textLadder(size), maxLines: TEXT_SIZES[size]?.maxLines ?? 0 });
    if (!result) {
      slot.setAttribute('data-fit', 'pending');
      return null;
    }
    remember(key, result);
  }
  applyFit(slot, result);
  return result;
}

// ---------- Like høye bildetekster ----------

/**
 * Bilder som står side om side, skal slutte på samme linje selv om bare ett av dem har
 * bildetekst. Plassene er gruppert etter underkant (data-row); hver gruppe får like høy
 * tekststripe som den høyeste i gruppa.
 * @param {HTMLElement} page `.mb-page`
 */
export function equalizeCaptions(page) {
  const caps = page.querySelectorAll('.mb-photo[data-row] > .mb-cap');
  if (caps.length === 0) return;
  const groups = new Map();
  for (const cap of caps) {
    cap.style.removeProperty('min-height');
    const row = cap.parentElement.getAttribute('data-row');
    if (!groups.has(row)) groups.set(row, []);
    groups.get(row).push(cap);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const tallest = Math.max(...list.map((cap) => cap.offsetHeight));
    if (tallest > 0) for (const cap of list) cap.style.minHeight = `${tallest}px`;
  }
}
