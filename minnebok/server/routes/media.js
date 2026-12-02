// Bilder: opplasting, visning og rydding.
//
// Et bilde lastes opp i tre størrelser, hver for seg, før minnet det hører til lagres.
// Nettleseren har allerede krympet og kodet bildene på nytt (da forsvinner også
// posisjonsdata fra kameraet). Tjeneren stoler likevel ikke på noe av det: størrelse,
// innhold og plass kontrolleres her, og bildene vises bare til medlemmer av familien.

import { dateOfTimestamp, isIsoDate } from '../../shared/dates.js';
import { isUuid } from '../../shared/ids.js';
import * as v from '../../shared/validate.js';
import { file, HttpError, json, notFound } from '../http/respond.js';
import { inspectJpeg } from '../jpeg.js';
import { confirmRole } from './families.js';

const KB = 1024;
const MB = 1024 * KB;
/** Største fil per størrelse. Nettleseren lager dem godt under dette. */
export const VARIANT_LIMITS = { thumb: 300 * KB, medium: 2 * MB, full: 15 * MB };
export const MAX_MEDIA_PER_FAMILY = 20_000;
// Så mye av disken holdes alltid ledig for databasen. Blir disken helt full, kan SQLite
// ikke skrive noe: da får ingen logget inn, og ingen minner blir lagret. Bildene er det
// eneste som tar mye plass, så det er de som må stoppe først.
export const DISK_RESERVE_BYTES = 200 * MB;
const DAY_MS = 24 * 60 * 60 * 1000;
// Et bilde som aldri har vært i bruk, er en opplasting der minnet ennå ikke er sendt.
// Utboksen på telefonen laster opp bildene først og minnet til slutt, og kan bli liggende
// midt imellom i dagevis: telefonen låst midt i en sending, en uke på hytta, tjeneren nede
// en helg. Fristen er derfor lang, og regnes fra siste opplasting.
export const UPLOAD_KEEP_MS = 30 * DAY_MS;
// Et bilde som er tatt ut av minnet sitt eller ikke lenger er profilbilde, er ikke i bruk
// av noen. Det får et døgn, regnet fra da det skjedde, før det ryddes bort.
export const DETACHED_KEEP_MS = DAY_MS;

// Kolonnenavnene står her som faste tekster, så SQL aldri settes sammen av noe utenfra.
const BYTES_COLUMN = { thumb: 'thumb_bytes', medium: 'medium_bytes', full: 'full_bytes' };

const TAKEN_AT_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

/**
 * Tidspunktet bildet ble tatt, slik kameraet oppga det. Kameraklokker er ofte feil eller
 * nullstilt, og et bilde skal ikke avvises av den grunn: ugyldige verdier blir bare borte.
 */
function parseTakenAt(value) {
  const m = TAKEN_AT_RE.exec(value ?? '');
  if (!m || !isIsoDate(m[1])) return null;
  return Number(m[2]) < 24 && Number(m[3]) < 60 && Number(m[4]) < 60 ? value : null;
}

/**
 * Kø med én plass per nøkkel: oppgaver med samme nøkkel kjøres etter hverandre. Uten den
 * kunne to opplastinger samtidig begge få plass i en kvote som bare har rom for én, og
 * ryddingen kunne slette fila til et bilde som i samme øyeblikk lastes opp på nytt.
 */
function createQueue() {
  const tails = new Map();
  return function enqueue(key, task) {
    const run = (tails.get(key) ?? Promise.resolve()).then(task);
    // Neste i køen skal slippe til uansett hvordan det gikk med denne.
    const tail = run.then(
      () => {},
      () => {},
    );
    tails.set(key, tail);
    tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}

export default function register(router, services) {
  const { db, config, clock, log, media } = services;
  const inFamily = createQueue();

  function variantsOf(row) {
    return media.VARIANTS.filter((variant) => row[BYTES_COLUMN[variant]] !== null);
  }

  /**
   * Bilde-ID-er lages i nettleseren og er unike på tvers av familier. Finnes ID-en hos en
   * annen familie, svarer vi som om den ikke finnes – og rører verken rad eller fil.
   */
  function refuseForeign(fid, mid) {
    if (db.get('SELECT 1 AS taken FROM media WHERE id = ? AND family_id <> ?', mid, fid)) throw notFound();
  }

  /**
   * Kontrollerer at familien har plass, og sørger for at bildet har en rad før fila
   * skrives. Raden kommer først med vilje: da finnes det aldri en fil på disk som
   * databasen ikke vet om, selv om tjeneren stopper midt i en opplasting. En rad uten
   * ferdig bilde ryddes bort av seg selv.
   */
  function reserve(ctx, mid, variant, size) {
    const fid = ctx.family.id;
    db.tx(() => {
      // Et stort bilde kan ha vært minutter underveis. Rollen leses på nytt før noe lagres.
      confirmRole(db, ctx, 'editor');
      refuseForeign(fid, mid);
      const row = db.get('SELECT thumb_bytes, medium_bytes, full_bytes FROM media WHERE id = ? AND family_id = ?', mid, fid);
      const usage = db.get(
        `SELECT COUNT(*) AS count,
                COALESCE(SUM(COALESCE(thumb_bytes, 0) + COALESCE(medium_bytes, 0) + COALESCE(full_bytes, 0)), 0) AS bytes
           FROM media WHERE family_id = ?`,
        fid,
      );
      // Det som erstattes, frigjør plassen sin: å laste opp samme bilde på nytt koster ingenting.
      const replaced = row?.[BYTES_COLUMN[variant]] ?? 0;
      const full = usage.bytes - replaced + size > config.limits.familyQuotaBytes;
      if (full || (!row && usage.count >= MAX_MEDIA_PER_FAMILY)) {
        throw new HttpError(413, 'quota_exceeded', 'Det er ikke plass til flere bilder i denne minneboka.');
      }
      // Kvoten gjelder hver familie for seg, men alle deler samme disk (også papirkurven og
      // sikkerhetskopien). Den siste plassen går til databasen.
      if (media.freeBytes() - size < DISK_RESERVE_BYTES) {
        log.warn(`Disken er nesten full: under ${DISK_RESERVE_BYTES / MB} MB ledig. Nye bilder avvises til det er ryddet eller disken er gjort større.`);
        throw new HttpError(413, 'disk_full', 'Tjeneren er full, så bildet kan ikke lagres nå. Si fra til den som har satt opp Minnebok.');
      }
      if (!row) {
        db.run(
          'INSERT INTO media (id, family_id, created_by, created_at, uploaded_at) VALUES (?, ?, ?, ?, ?)',
          mid,
          fid,
          ctx.user.id,
          ctx.now(),
          ctx.now(),
        );
      }
    });
  }

  /** Noterer den lagrede størrelsen på raden. Returnerer raden, eller undefined hvis den er borte. */
  function record(fid, mid, variant, { size, width, height, takenAt }) {
    // Målene til bildet er målene til den største størrelsen. De andre er forminskninger.
    const isFull = variant === 'full';
    return db.get(
      `UPDATE media
          SET ${BYTES_COLUMN[variant]} = ?,
              uploaded_at = ?,
              width = COALESCE(?, width),
              height = COALESCE(?, height),
              taken_at = COALESCE(?, taken_at)
        WHERE id = ? AND family_id = ?
        RETURNING thumb_bytes, medium_bytes, full_bytes`,
      size,
      clock(),
      isFull ? width : null,
      isFull ? height : null,
      takenAt,
      mid,
      fid,
    );
  }

  /**
   * Rydder etter en opplasting som ikke lenger har noen rad å høre til: familien ble
   * slettet mens fila ble skrevet. Ingenting av bildet skal bli liggende igjen.
   */
  async function discard(fid, mid) {
    if (db.get('SELECT 1 AS found FROM families WHERE id = ?', fid)) await media.remove(fid, mid);
    else await media.removeFamily(fid);
  }

  async function store(ctx, mid, variant, buffer, details) {
    const fid = ctx.family.id;
    reserve(ctx, mid, variant, buffer.length);
    let row;
    try {
      await media.write(fid, mid, variant, buffer);
      row = record(fid, mid, variant, { size: buffer.length, ...details });
    } catch (error) {
      if (db.get('SELECT 1 AS found FROM media WHERE id = ? AND family_id = ?', mid, fid)) throw error;
      // Mappa forsvant under oss fordi familien ble slettet: det er ikke en feil hos oss.
    }
    if (!row) {
      await discard(fid, mid);
      throw notFound();
    }
    return row;
  }

  router.put('/api/families/:fid/media/:mid/:variant', { access: 'editor' }, async (ctx) => {
    const fid = ctx.family.id;
    const mid = v.uuid(ctx.params.mid, 'mid');
    const variant = v.oneOf(ctx.params.variant, 'variant', media.VARIANTS, { label: 'Bildestørrelsen' });
    // Sjekkes før vi tar imot en eneste byte, og en gang til når bildet er lest: ting kan
    // ha endret seg mens opplastingen pågikk.
    refuseForeign(fid, mid);

    const buffer = await ctx.readBytes({ limit: VARIANT_LIMITS[variant], type: 'image/jpeg' });
    const { width, height } = inspectJpeg(buffer);
    const takenAt = parseTakenAt(ctx.query.get('takenAt'));

    const row = await inFamily(fid, () => store(ctx, mid, variant, buffer, { width, height, takenAt }));
    return json({ media: { id: mid, variants: variantsOf(row) } });
  });

  router.get('/api/families/:fid/media/:mid/:variant', { access: 'viewer' }, async (ctx) => {
    const fid = ctx.family.id;
    const { mid, variant } = ctx.params;
    if (!isUuid(mid) || !media.VARIANTS.includes(variant)) throw notFound();
    const row = db.get(
      `SELECT m.thumb_bytes, m.medium_bytes, m.full_bytes, m.taken_at,
              e.date AS entry_date, e.deleted_at AS entry_deleted_at
         FROM media m LEFT JOIN entries e ON e.id = m.entry_id AND e.family_id = m.family_id
        WHERE m.id = ? AND m.family_id = ?`,
      mid,
      fid,
    );
    if (!row || row[BYTES_COLUMN[variant]] === null) throw notFound();
    // Bildene til et slettet minne vises ikke, selv om de ligger der til sletting kan angres.
    if (row.entry_deleted_at !== null) throw notFound();

    const size = await media.size(fid, mid, variant);
    if (size === null) {
      log.warn(`Bildefil mangler på disk: ${fid}/${mid}/${variant}`);
      throw notFound();
    }
    // Navnet brukes hvis noen lagrer bildet. Dato og ID inneholder bare tall, bokstaver og bindestrek.
    const name = row.entry_date ?? dateOfTimestamp(row.taken_at) ?? mid;
    return file(media.path(fid, mid, variant), {
      type: 'image/jpeg',
      size,
      headers: {
        // Bare denne brukerens nettleser får ta vare på bildet – ingen mellomlagre på veien.
        'cache-control': 'private, max-age=31536000, immutable',
        'content-disposition': `inline; filename="${name}.jpg"`,
      },
    });
  });

  // ---------- Rydding ----------

  // Bilder som ikke hører til noe minne og ikke er profilbildet til et barn, og som har
  // ligget slik lenge nok (se fristene øverst). For et bilde som aldri har vært i bruk,
  // regnes fristen fra siste opplasting: en telefon som fortsetter der den slapp, skal ikke
  // miste bildet idet det blir komplett. Parametrene er de to grensene, i den rekkefølgen.
  const ABANDONED = `entry_id IS NULL
    AND CASE WHEN detached_at IS NULL THEN uploaded_at < ? ELSE detached_at < ? END
    AND NOT EXISTS (SELECT 1 FROM children c WHERE c.family_id = media.family_id AND c.avatar_media_id = media.id)`;

  /**
   * Sletter de forlatte bildene til én familie. Raden tømmes for størrelser først: fra da
   * av kan bildet verken vises eller legges i et minne. Så slettes filene, og raden
   * forsvinner til slutt. Stopper tjeneren underveis, står den tømte raden igjen og tas
   * ved neste rydding – det blir aldri liggende filer som ingen rad peker på.
   */
  async function collectFamily(fid, cutoffs) {
    const doomed = db.all(
      `UPDATE media SET thumb_bytes = NULL, medium_bytes = NULL, full_bytes = NULL
        WHERE family_id = ? AND ${ABANDONED}
        RETURNING id`,
      fid,
      ...cutoffs,
    );
    let removed = 0;
    for (const { id } of doomed) {
      try {
        await media.remove(fid, id);
        removed += db.run(
          `DELETE FROM media
            WHERE id = ? AND family_id = ? AND entry_id IS NULL
              AND thumb_bytes IS NULL AND medium_bytes IS NULL AND full_bytes IS NULL`,
          id,
          fid,
        ).changes;
      } catch (error) {
        log.warn(`Kunne ikke slette bildefilene til ${fid}/${id}: ${error.message}`);
      }
    }
    return removed;
  }

  // Gjelder alle familier: dette er tjenerens egen rydding, ikke noe en bruker ber om.
  services.onMaintenance(async () => {
    const cutoffs = [clock() - UPLOAD_KEEP_MS, clock() - DETACHED_KEEP_MS];
    const families = db.all(`SELECT DISTINCT family_id FROM media WHERE ${ABANDONED}`, ...cutoffs);
    let removed = 0;
    for (const { family_id: fid } of families) {
      removed += await inFamily(fid, () => collectFamily(fid, cutoffs));
    }
    if (removed > 0) log.info(`Ryddet bort ${removed} bilder som ikke hørte til noe minne`);
  });
}
