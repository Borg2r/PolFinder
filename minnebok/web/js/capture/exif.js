// Når ble bildet tatt? Kameraet skriver tidspunktet inn i JPEG-fila (Exif), og vi
// leser det før bildet kodes på nytt – etterpå er alle slike opplysninger borte.
// Datoen brukes som forslag til minnets dato, så bilder fra i sommer havner i sommer.
//
// Vi leser bare det ene feltet vi trenger, rett fra bytene. Fila kommer fra brukerens
// kamerarull, men kan like gjerne være ødelagt eller laget for å lure en leser: hver
// lesing kontrolleres mot lengden, alle løkker har et tak, og ingenting her kaster.

/** Så mye av fila ser vi på. Exif står helt først; 256 kB dekker også filer med store forhåndsvisninger foran. */
export const EXIF_SCAN_BYTES = 256 * 1024;

const MAX_SEGMENTS = 64;
const MAX_IFD_ENTRIES = 512;

const TAG_DATE_TIME = 0x0132; // sist endret – reserve når kameraet ikke oppgir mer
const TAG_EXIF_IFD = 0x8769; // peker til underkatalogen med opptaksdata
const TAG_DATE_TIME_ORIGINAL = 0x9003; // da lukkeren gikk
const TAG_DATE_TIME_DIGITIZED = 0x9004; // da bildet ble digitalisert (skannere)
const TYPE_ASCII = 2;
const TYPE_LONG = 4;

const EXIF_DATE_RE = /^(\d{4})[:\-.](\d{2})[:\-.](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/;

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * «2026:05:17 10:22:31» → «2026-05-17T10:22:31». Kameraer uten stilt klokke skriver
 * nuller eller mellomrom: da er svaret null, ikke en dato i år 0.
 */
export function normalizeExifDate(text) {
  const m = EXIF_DATE_RE.exec(String(text ?? ''));
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
}

/** Leser én katalog (IFD) og gir tilbake feltene vi bryr oss om. `base` er starten på TIFF-delen. */
function readIfd(view, base, end, offset, little) {
  const found = {};
  const at = base + offset;
  if (offset < 8 || at + 2 > end) return found;
  const count = Math.min(view.getUint16(at, little), MAX_IFD_ENTRIES);
  for (let i = 0; i < count; i += 1) {
    const entry = at + 2 + i * 12;
    if (entry + 12 > end) break;
    const tag = view.getUint16(entry, little);
    const type = view.getUint16(entry + 2, little);
    const size = view.getUint32(entry + 4, little);
    if (tag === TAG_EXIF_IFD && type === TYPE_LONG && size === 1) {
      found.exifIfd = view.getUint32(entry + 8, little);
    } else if ((tag === TAG_DATE_TIME || tag === TAG_DATE_TIME_ORIGINAL || tag === TAG_DATE_TIME_DIGITIZED) && type === TYPE_ASCII) {
      // Standarden sier 20 tegn. Vi godtar litt slingring, men leser aldri mer enn 32.
      if (size < 19 || size > 32) continue;
      const start = base + view.getUint32(entry + 8, little);
      if (start < base || start + 19 > end) continue;
      let text = '';
      for (let j = 0; j < 19; j += 1) text += String.fromCharCode(view.getUint8(start + j));
      found[tag] = text;
    }
  }
  return found;
}

function parseTiff(view, base, end) {
  if (base + 8 > end) return null;
  const order = view.getUint16(base, false);
  // «II» = Intel (minste byte først), «MM» = Motorola. Begge finnes i vanlige kameraer.
  const little = order === 0x4949;
  if (!little && order !== 0x4d4d) return null;
  if (view.getUint16(base + 2, little) !== 42) return null;

  const main = readIfd(view, base, end, view.getUint32(base + 4, little), little);
  const exif = main.exifIfd ? readIfd(view, base, end, main.exifIfd, little) : {};
  return (
    normalizeExifDate(exif[TAG_DATE_TIME_ORIGINAL]) ??
    normalizeExifDate(exif[TAG_DATE_TIME_DIGITIZED]) ??
    normalizeExifDate(main[TAG_DATE_TIME])
  );
}

/**
 * Finner opptakstidspunktet i starten av en JPEG-fil.
 * @param {ArrayBuffer | ArrayBufferView} input de første bytene av fila (hele eller avkortet)
 * @returns {string | null} «ÅÅÅÅ-MM-DDTTT:MM:SS» i kameraets lokale tid, eller null
 */
export function parseExifDate(input) {
  try {
    const bytes = ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : new Uint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = view.byteLength;
    if (length < 4 || view.getUint16(0) !== 0xffd8) return null;

    let pos = 2;
    for (let segment = 0; segment < MAX_SEGMENTS && pos + 4 <= length; segment += 1) {
      if (view.getUint8(pos) !== 0xff) return null;
      const marker = view.getUint8(pos + 1);
      // Fyllbyte: 0xFF kan gjentas foran en markør.
      if (marker === 0xff) {
        pos += 1;
        continue;
      }
      // Markører uten lengde (RSTn, TEM) – finnes knapt foran bildedataene, men er lovlige.
      if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        pos += 2;
        continue;
      }
      // Bildedataene (SOS) eller slutten: Exif står alltid foran, så det er ikke noe mer å finne.
      if (marker === 0xda || marker === 0xd9) return null;

      const size = view.getUint16(pos + 2);
      if (size < 2) return null;
      const start = pos + 4;
      // Er fila avkortet midt i segmentet, leser vi det som er der.
      const end = Math.min(pos + 2 + size, length);
      // APP1 som begynner med «Exif\0\0». (XMP bruker også APP1, med et annet navn.)
      if (marker === 0xe1 && end - start >= 14 && view.getUint32(start) === 0x45786966 && view.getUint16(start + 4) === 0) {
        const date = parseTiff(view, start + 6, end);
        if (date) return date;
      }
      pos += 2 + size;
    }
    return null;
  } catch {
    // En sjekk vi glemte skal aldri stoppe et bilde fra å bli lagret.
    return null;
  }
}

/**
 * Når bildet ble tatt, ifølge kameraet.
 * @param {Blob} blob bildefila slik den kom fra brukeren (før den kodes på nytt)
 * @returns {Promise<string | null>} «ÅÅÅÅ-MM-DDTTT:MM:SS», eller null når fila ikke sier noe
 */
export async function readExifDate(blob) {
  try {
    if (!blob || typeof blob.slice !== 'function') return null;
    const head = await blob.slice(0, EXIF_SCAN_BYTES).arrayBuffer();
    return parseExifDate(head);
  } catch {
    return null;
  }
}
