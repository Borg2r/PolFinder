// Bokformatene. Alt inni en bokside måles i em, der 1em = 1/100 av sidebredden: en side
// er alltid 100em bred, uansett om den vises som miniatyr, i editoren eller på papir.
// Marg, fals og luft mellom bildene oppgis i millimeter her og regnes om til em, så en
// mal trenger ikke vite hvilket format den havner i.

/** Utfall: så langt forbi skjærekanten går papirfarge og utfallende bilder (mm). */
export const BLEED_MM = 3;

/** Bredden en side alltid layoutes i (CSS-piksler); 1em = 16 px. Se book.css. */
export const PAGE_PX = 1600;

function format(id, name, w, h, cls, margin, gutter, gap, ts) {
  return Object.freeze({ id, name, w, h, cls, margin, gutter, gap, ts });
}

/**
 * w/h: ferdig skåret side i mm.  cls: formklassen malene har geometri for.
 * margin: trygg marg på alle fire sider.  gutter: ekstra marg mot ryggen.
 * gap: luft mellom naboplasser.  ts: tekstskala, så brødtekst blir 9–10 punkt i alle formater.
 */
export const FORMATS = Object.freeze({
  sq21: format('sq21', 'Kvadratisk 21 × 21 cm', 210, 210, 'sq', 12, 4, 4, 1.0),
  sq30: format('sq30', 'Kvadratisk 30 × 30 cm', 300, 300, 'sq', 17, 6, 5.5, 0.8),
  a4l: format('a4l', 'A4 liggende', 297, 210, 'land', 14, 4, 4, 0.75),
  a4p: format('a4p', 'A4 stående', 210, 297, 'port', 14, 4, 4, 1.0),
});

export const FORMAT_IDS = Object.freeze(Object.keys(FORMATS));
export const DEFAULT_FORMAT = 'sq21';

const round3 = (value) => Math.round(value * 1000) / 1000;

/** Formatet med denne ID-en, eller null. */
export function formatOf(id) {
  return Object.hasOwn(FORMATS, id) ? FORMATS[id] : null;
}

/** Hvor mange millimeter én em er i dette formatet. */
export function emMm(format) {
  return format.w / 100;
}

/** Sidens størrelse i em: alltid 100 bred. */
export function pageEm(format) {
  return { w: 100, h: round3((format.h / format.w) * 100) };
}

/** Sidens størrelse i layoutpiksler (før skalering med transform). */
export function pagePx(format) {
  return { w: PAGE_PX, h: (pageEm(format).h * PAGE_PX) / 100 };
}

/**
 * Hvilken side av oppslaget en side havner på. Forsiden og baksiden står alene
 * ('none'). Ellers er oddetallsindekser venstresider og partallsindekser høyresider:
 * slik blir det når en PDF med forsiden først skrives ut tosidig.
 * @returns {'none' | 'left' | 'right'}
 */
export function pageSide(index, pageCount) {
  if (index <= 0 || index >= pageCount - 1) return 'none';
  return index % 2 === 1 ? 'left' : 'right';
}

/**
 * Innholdsboksen i em: der alt unntatt utfallende bilder holder seg. Den er like stor
 * på begge sider av oppslaget – bare x flytter seg bort fra ryggen – så en side kan
 * bytte plass uten at beskjæring eller tekstinnpassing endrer seg.
 */
export function contentBox(format, side = 'none') {
  const em = emMm(format);
  const margin = format.margin / em;
  const gutter = format.gutter / em;
  const page = pageEm(format);
  const inner = side === 'right' ? gutter : side === 'none' ? gutter / 2 : 0;
  return { x: margin + inner, y: margin, w: page.w - 2 * margin - gutter, h: page.h - 2 * margin };
}

/**
 * Arket en side skrives ut på, i mm. Med utfall er arket 3 mm større på hver kant, og
 * den skårne siden ligger `inset` mm inn fra hjørnet.
 */
export function sheetMm(format, bleed = false) {
  const inset = bleed ? BLEED_MM : 0;
  return { w: format.w + 2 * inset, h: format.h + 2 * inset, inset };
}

/** Skaleringen som gir siden fysisk størrelse på utskrift (--mb-print-scale). */
export function printScale(format) {
  return (format.w * 96) / 25.4 / PAGE_PX;
}
