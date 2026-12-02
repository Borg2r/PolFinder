// Bildefilene på disk: <mediemappe>/<familie>/<bilde>/<størrelse>.jpg
//
// Stiene bygges bare av ID-er som er kontrollert som UUID og et kjent størrelsesnavn –
// aldri av tekst utenfra – så ingen forespørsel kan peke på noe utenfor mappa. Hvem som
// får lese og skrive, avgjøres av rutene. Her finnes bare filene.

import { randomBytes } from 'node:crypto';
import { mkdtempSync, statfsSync } from 'node:fs';
import { mkdir, open, rename, rm, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isUuid } from '../shared/ids.js';

export const VARIANTS = ['thumb', 'medium', 'full'];

export function createMediaStore({ config, log }) {
  let root = config.mediaDir;

  function rootDir() {
    if (!root) {
      // Uten datamappe (DATA_DIR=:memory:) finnes heller ikke bildene etter en omstart.
      // Mappa lages først når den trengs, så et oppsett som aldri lagrer bilder ikke
      // legger igjen noe.
      root = mkdtempSync(join(tmpdir(), 'minnebok-media-'));
      log.warn(`Ingen datamappe: bilder lagres midlertidig i ${root}`);
    }
    return root;
  }

  function familyDir(familyId) {
    if (!isUuid(familyId)) throw new TypeError('Bildelageret fikk en ugyldig familie-ID');
    return join(rootDir(), familyId);
  }

  function mediaDir(familyId, mediaId) {
    if (!isUuid(mediaId)) throw new TypeError('Bildelageret fikk en ugyldig bilde-ID');
    return join(familyDir(familyId), mediaId);
  }

  /** Full sti til en størrelse. Kaster hvis ID-ene ikke er UUID-er eller størrelsen er ukjent. */
  function path(familyId, mediaId, variant) {
    if (!VARIANTS.includes(variant)) throw new TypeError('Bildelageret fikk en ukjent bildestørrelse');
    return join(mediaDir(familyId, mediaId), `${variant}.jpg`);
  }

  /**
   * Lagrer en størrelse. Innholdet skrives til en midlertidig fil i samme mappe og får
   * riktig navn først når alt er på disk: den som leser, ser enten det gamle bildet eller
   * hele det nye – aldri et halvt, heller ikke etter et strømbrudd.
   */
  async function write(familyId, mediaId, variant, buffer) {
    const target = path(familyId, mediaId, variant);
    const dir = dirname(target);
    // Bare tjeneren selv skal kunne lese bildene på maskinen.
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, `.${variant}-${randomBytes(6).toString('hex')}.tmp`);
    let handle = null;
    try {
      handle = await open(temp, 'wx', 0o600);
      await handle.writeFile(buffer);
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(temp, target);
    } catch (error) {
      await handle?.close().catch(() => {});
      await unlink(temp).catch(() => {});
      throw error;
    }
  }

  /** Antall bytes i en lagret størrelse, eller null når fila ikke finnes. */
  async function size(familyId, mediaId, variant) {
    try {
      const info = await stat(path(familyId, mediaId, variant));
      return info.isFile() ? info.size : null;
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    }
  }

  /** Sletter alle størrelsene av et bilde. Går bra også når ingenting er lagret. */
  async function remove(familyId, mediaId) {
    await rm(mediaDir(familyId, mediaId), { recursive: true, force: true });
  }

  /** Sletter alle bildene til en familie. Går bra også når ingenting er lagret. */
  async function removeFamily(familyId) {
    await rm(familyDir(familyId), { recursive: true, force: true });
  }

  /** Ledig plass på disken bildene ligger på, i bytes. Kan den ikke leses, regnes den som nok. */
  function freeBytes() {
    // Bildemappa lages ved første opplasting. Før det spør vi datamappa den skal ligge i.
    for (const dir of [rootDir(), dirname(rootDir())]) {
      try {
        const { bavail, bsize } = statfsSync(dir);
        return Number(bavail) * Number(bsize);
      } catch {
        // Prøv neste.
      }
    }
    return Infinity;
  }

  return { VARIANTS, path, write, size, remove, removeFamily, freeBytes };
}
