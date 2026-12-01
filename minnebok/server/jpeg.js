// Kontroll av opplastede bilder. Nettleseren lager JPEG-filene selv (tegner bildet på et
// lerret og koder det på nytt), så alt annet enn et helt vanlig JPEG-bilde er enten en
// feil eller noen som prøver seg. Tjeneren dekoder aldri bildet: den går gjennom
// segmenthodene, finner målene og forsikrer seg om at fila begynner og slutter riktig.
//
// Innholdet kommer utenfra og kan være hva som helst. Hver lesing er derfor kontrollert
// mot lengden først, og løkka flytter seg alltid framover.

import { ValidationError } from '../shared/validate.js';

export const MAX_SIDE = 8192;

// Et bilde fra en nettleser har rundt ti segmenter før bildedataene. Grensa stopper
// filer som bare er laget for å holde oss opptatt.
const MAX_SEGMENTS = 1024;

const SOI = 0xd8; // start på bildet
const EOI = 0xd9; // slutt på bildet
const SOS = 0xda; // herfra kommer de komprimerte bildedataene
const DHT = 0xc4;
const DAC = 0xcc;
const TEM = 0x01;
const RST0 = 0xd0;
const RST7 = 0xd7;
// Rammetypene nettlesere lager og viser: vanlig (SOF0), utvidet (SOF1) og progressiv (SOF2).
const SUPPORTED_FRAMES = [0xc0, 0xc1, 0xc2];

const fail = (message) => new ValidationError('image', message);
const notJpeg = () => fail('Fila er ikke et JPEG-bilde.');
const damaged = () => fail('Bildet er skadet eller ufullstendig.');
const unsupported = () => fail('Denne typen JPEG-bilde støttes ikke.');

// C0–CF er rammehoder (SOF), bortsett fra de to tabellsegmentene som ligger i samme område.
function isFrameHeader(marker) {
  return marker >= 0xc0 && marker <= 0xcf && marker !== DHT && marker !== DAC;
}

function readFrame(bytes, offset, length, marker) {
  // Tapsfri, hierarkisk og aritmetisk kodet JPEG kommer aldri fra en nettleser, og de
  // færreste programmer kan vise dem.
  if (!SUPPORTED_FRAMES.includes(marker)) throw unsupported();
  // lengde (2) + presisjon (1) + høyde (2) + bredde (2) + antall komponenter (1) + 3 per komponent
  if (length < 8) throw damaged();
  const precision = bytes[offset + 2];
  const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
  const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
  const components = bytes[offset + 7];
  // Gråtoner eller farger med 8 bit. CMYK og 12 bit hører hjemme i trykkerier, ikke her.
  if (precision !== 8 || (components !== 1 && components !== 3)) throw unsupported();
  if (length !== 8 + 3 * components) throw damaged();
  // Høyde 0 betyr «kommer senere» i standarden. Det bruker ingen, og vi trenger målene nå.
  if (width === 0 || height === 0) throw damaged();
  if (width > MAX_SIDE || height > MAX_SIDE) {
    throw fail(`Bildet er for stort (høyst ${MAX_SIDE} piksler per side).`);
  }
  return { width, height };
}

/**
 * Kontrollerer at innholdet er et troverdig JPEG-bilde og returnerer målene.
 * @param {Uint8Array} bytes hele fila
 * @returns {{ width: number, height: number }}
 * @throws {ValidationError} (felt «image») med en melding som kan vises til brukeren
 */
export function inspectJpeg(bytes) {
  if (!(bytes instanceof Uint8Array)) throw notJpeg();
  const end = bytes.length;
  if (end < 4 || bytes[0] !== 0xff || bytes[1] !== SOI || bytes[2] !== 0xff) throw notJpeg();
  // Alle JPEG-bilder slutter med EOI. Mangler den, er opplastingen avkortet.
  if (bytes[end - 2] !== 0xff || bytes[end - 1] !== EOI) throw damaged();

  let frame = null;
  let offset = 2;
  for (let segments = 0; ; segments += 1) {
    if (segments >= MAX_SEGMENTS) throw damaged();
    // Et segment begynner med FF og en markør. Flere FF på rad er lovlig fyll.
    if (offset >= end || bytes[offset] !== 0xff) throw damaged();
    while (offset < end && bytes[offset] === 0xff) offset += 1;
    if (offset >= end) throw damaged();
    const marker = bytes[offset];
    offset += 1;

    if (marker === EOI) {
      // Slutt uten bildedata (uten SOS) godtas så lenge ingenting kommer etterpå.
      if (offset !== end) throw damaged();
      break;
    }
    if (marker === 0x00 || marker === SOI) throw damaged();
    // Markører som står alene, uten lengde og innhold.
    if (marker === TEM || (marker >= RST0 && marker <= RST7)) continue;

    if (offset + 2 > end) throw damaged();
    const length = (bytes[offset] << 8) | bytes[offset + 1]; // teller med seg selv
    if (length < 2 || offset + length > end) throw damaged();

    if (isFrameHeader(marker)) {
      // Flere rammer i samme fil er hierarkisk JPEG.
      if (frame) throw unsupported();
      frame = readFrame(bytes, offset, length, marker);
    } else if (marker === SOS) {
      // Bildedataene følger, og dem leser vi ikke. Sluttmarkøren må ligge etter dette segmentet.
      if (offset + length + 2 > end) throw damaged();
      break;
    }
    offset += length;
  }
  // Målene skal stå før bildedataene.
  if (!frame) throw damaged();
  return frame;
}
