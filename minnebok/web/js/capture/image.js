// Gjør et bilde fra kamerarullen klart til minneboka: tre JPEG-utgaver laget her i
// nettleseren, før noe sendes.
//
//   thumb   480 px – lister og kort
//   medium 1600 px – visning på skjerm
//   full  ≤4096 px – trykk i boka
//
// Hvorfor her og ikke på tjeneren: opplastingen blir en brøkdel så stor (viktig på
// mobilnett), tjeneren slipper å dekode bilder fra fremmede, og når bildet tegnes på
// nytt forsvinner alt kameraet la ved – også hvor bildet ble tatt (GPS). Det eneste vi
// tar vare på er tidspunktet, som leses ut først.

import { readExifDate } from './exif.js';

/** Lengste side, startkvalitet og største filstørrelse per utgave. Tjeneren tillater litt mer (300 KiB / 2 MiB / 15 MiB). */
export const VARIANT_SPECS = {
  thumb: { edge: 480, quality: 0.8, maxBytes: 300_000 },
  medium: { edge: 1600, quality: 0.85, maxBytes: 2_000_000 },
  full: { edge: 4096, quality: 0.9, maxBytes: 15_000_000 },
};

// iPhone nekter lerreter over 16,7 millioner piksler (4096 × 4096) – de blir bare
// blanke, uten feilmelding. Vi holder oss et godt stykke under.
const MAX_CANVAS_AREA = 16_000_000;
const MIN_QUALITY = 0.4;
const QUALITY_STEP = 0.08;

const UNREADABLE = 'Fikk ikke åpnet bildet. Prøv et annet, helst JPEG eller PNG.';
const NOT_AN_IMAGE = 'Dette ser ikke ut som et bilde.';

/**
 * Målene en utgave får: lengste side høyst `edge`, aldri forstørret, og under
 * lerretsgrensen. Ren regning, så den kan testes uten nettleser.
 * @returns {{ width: number, height: number }}
 */
export function fitSize(width, height, edge, maxArea = MAX_CANVAS_AREA) {
  const scale = Math.min(1, edge / Math.max(width, height), Math.sqrt(maxArea / (width * height)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Dekoder fila til noe som kan tegnes, riktig vei (kameraet lagrer ofte bildet liggende med en lapp om å snu det). */
async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close?.() };
    } catch {
      // Eldre Safari kjenner ikke valgene, og noen formater går bare gjennom <img>. Prøv den veien.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('tomt bilde');
    // <img> snur bildet etter Exif av seg selv i alle nettlesere vi støtter.
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    throw new Error(UNREADABLE);
  }
}

function draw(source, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error(UNREADABLE);
  // JPEG har ikke gjennomsiktighet: uten hvit bunn blir gjennomsiktige PNG-er svarte.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

/** Slipper minnet med en gang – på en telefon med ti bilder i kø er det forskjellen på å klare seg og å bli stengt. */
function discard(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

function toJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob && blob.type === 'image/jpeg' && blob.size > 0 ? resolve(blob) : reject(new Error(UNREADABLE))),
      'image/jpeg',
      quality,
    );
  });
}

/**
 * Koder lerretet som JPEG innenfor størrelsesgrensen: først lavere kvalitet, og hvis
 * ikke det er nok (uvanlig – støyete kjempebilder), et mindre bilde.
 * @returns {Promise<{ blob: Blob, canvas: HTMLCanvasElement }>} lerretet kan være byttet ut med et mindre
 */
async function encodeWithin(canvas, { quality, maxBytes }) {
  let current = canvas;
  for (let shrink = 0; shrink < 4; shrink += 1) {
    for (let q = quality; q >= MIN_QUALITY - 1e-9; q -= QUALITY_STEP) {
      const blob = await toJpeg(current, q);
      if (blob.size <= maxBytes) return { blob, canvas: current };
    }
    const smaller = draw(current, Math.max(1, Math.round(current.width * 0.8)), Math.max(1, Math.round(current.height * 0.8)));
    if (current !== canvas) discard(current);
    current = smaller;
  }
  throw new Error('Bildet er for stort til å lagres.');
}

/**
 * @typedef {object} PreparedImage
 * @property {{ thumb: Blob, medium: Blob, full: Blob }} variants JPEG, klare for api.uploadMedia
 * @property {number} width  bredden på «full» i piksler
 * @property {number} height høyden på «full»
 * @property {string | null} takenAt «ÅÅÅÅ-MM-DDTTT:MM:SS» fra kameraet, ellers null
 * @property {string} previewUrl blob:-adresse til «thumb», til forhåndsvisning. Den som
 *   ber om bildet eier adressen og kaller URL.revokeObjectURL når den ikke trengs mer.
 */

/**
 * Gjør et bilde klart for opplasting.
 * @param {Blob} file fila brukeren valgte (File fra <input type="file"> eller en Blob)
 * @returns {Promise<PreparedImage>}
 * @throws {Error} med en melding som kan vises til brukeren når fila ikke lar seg åpne som bilde
 */
export async function prepareImage(file) {
  if (!file || typeof file.size !== 'number' || file.size === 0) throw new Error(NOT_AN_IMAGE);
  // Tom type forekommer (filer delt fra andre apper): la dekoderen avgjøre.
  if (file.type && !file.type.startsWith('image/')) throw new Error(NOT_AN_IMAGE);

  // Må leses fra originalen: etter omkodingen finnes ikke Exif lenger.
  const takenAt = await readExifDate(file);

  const decoded = await decode(file);
  const canvases = [];
  try {
    if (!decoded.width || !decoded.height) throw new Error(UNREADABLE);
    const variants = {};

    // Størst først, og hver mindre utgave tegnes fra den forrige: nedskalering i trinn
    // gir skarpere småbilder, og originalen trengs bare én gang.
    const fullSize = fitSize(decoded.width, decoded.height, VARIANT_SPECS.full.edge);
    let canvas = draw(decoded.source, fullSize.width, fullSize.height);
    canvases.push(canvas);
    decoded.release();
    decoded.release = () => {};

    let encoded = await encodeWithin(canvas, VARIANT_SPECS.full);
    if (encoded.canvas !== canvas) canvases.push(encoded.canvas);
    canvas = encoded.canvas;
    variants.full = encoded.blob;
    const { width, height } = canvas;

    for (const name of ['medium', 'thumb']) {
      const size = fitSize(canvas.width, canvas.height, VARIANT_SPECS[name].edge);
      const next = draw(canvas, size.width, size.height);
      canvases.push(next);
      encoded = await encodeWithin(next, VARIANT_SPECS[name]);
      if (encoded.canvas !== next) canvases.push(encoded.canvas);
      canvas = encoded.canvas;
      variants[name] = encoded.blob;
    }

    return { variants, width, height, takenAt, previewUrl: URL.createObjectURL(variants.thumb) };
  } catch (error) {
    // Bare våre egne meldinger er skrevet for brukeren. Alt annet (tomt for minne,
    // lerret som nektes) blir til den samme forklaringen.
    const known = error instanceof Error && [UNREADABLE, NOT_AN_IMAGE, 'Bildet er for stort til å lagres.'].includes(error.message);
    throw known ? error : new Error(UNREADABLE);
  } finally {
    decoded.release();
    for (const item of canvases) discard(item);
  }
}
