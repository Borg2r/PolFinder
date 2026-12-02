// Minner: sitater, milepæler og bilder – selve innholdet i minneboka – og tellingene
// som vises på forsiden og i barneprofilene.
//
// Et minne får ID-en sin i nettleseren og lagres med PUT. Da kan telefonen sende det
// samme minnet på nytt etter et brudd på forbindelsen uten at det blir to av det.
//
// Flere i familien kan endre det samme minnet, og en PUT erstatter alt. Derfor sier
// appen hva den bygger på:
//   createOnly: true      – et nytt minne fra utboksen. Finnes det fra før, var det et
//                           tidligere forsøk som kom fram; det som er gjort med minnet
//                           siden (endret eller slettet av en annen), blir stående.
//   baseUpdatedAt: «…»    – en endring av minnet slik det så ut da. Har noen andre lagret
//                           noe annet i mellomtiden, svarer vi 409 med minnet slik det er nå.
//   ingen av delene        – bygger på ingenting: et nytt minne lagres, og samme minne
//                           sendt på nytt gir 200. Et minne som finnes med annet innhold,
//                           gir 409 som over, og et slettet gir 404. En PUT erstatter
//                           aldri et minne uten å si hvilken versjon den bygger på, og
//                           henter aldri tilbake et slettet minne (det gjør bare «Angre»).
// Stjernen settes med PATCH og rører ikke resten.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { addDays, isIsoDate } from '../../shared/dates.js';
import { isUuid } from '../../shared/ids.js';
import * as v from '../../shared/validate.js';
import { iso } from '../db.js';
import { conflict, empty, json, notFound } from '../http/respond.js';
import { confirmRole } from './families.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// Så lenge kan en sletting angres. Etterpå forsvinner minnet for godt.
export const TRASH_KEEP_MS = 30 * DAY_MS;

const TYPES = ['quote', 'milestone', 'photo'];
// Hva «text» er, kommer an på typen: selve sitatet, navnet på milepælen eller bildeteksten.
const TEXT_RULES = {
  quote: { min: 1, max: 2000, multiline: true, label: 'Sitatet' },
  milestone: { min: 1, max: 200, label: 'Milepælen' },
  photo: { max: 2000, multiline: true, label: 'Bildeteksten' },
};
const NOTE_RULES = { max: 2000, multiline: true, label: 'Notatet' };
const MAX_CHILDREN = 20;
const MAX_MEDIA = 30;
// Ti minner om dagen i tjue år er rundt 70 000. Grensa er der for at ingen med tilgang
// skal kunne fylle disken med tekst, og for at tellingene alltid har en øvre ramme.
export const MAX_ENTRIES_PER_FAMILY = 100_000;
const DEFAULT_LIMIT = 60;
const MAX_LIMIT = 2000;
const MAX_CURSOR_LENGTH = 300;

const invalid = (field, message) => new v.ValidationError(field, message);

// Lista over ID-er sendes til SQLite som én JSON-tekst (json_each). Da er SQL-en den
// samme uansett hvor mange ID-er det er.
const idList = (ids) => JSON.stringify(ids);

function sameSet(a, b) {
  const known = new Set(a);
  return a.length === b.length && b.every((id) => known.has(id));
}

function sameOrder(a, b) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function mediaToApi(row) {
  return { id: row.id, width: row.width, height: row.height, takenAt: row.taken_at };
}

function toApi(row, childIds, media) {
  return {
    id: row.id,
    type: row.type,
    date: row.date,
    text: row.text,
    note: row.note,
    childIds,
    media,
    favorite: row.favorite === 1,
    // Brukeren kan være slettet siden. Minnet står igjen uten navn.
    createdBy: row.creator_id ? { id: row.creator_id, name: row.creator_name } : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** Innholdet i et minne slik det skal lagres. Kaster ValidationError med felt og melding. */
function parseEntry(body, now) {
  const type = v.oneOf(body.type, 'type', TYPES, { label: 'Typen' });
  const date = v.isoDate(body.date, 'date');
  // Tjeneren regner i UTC, og hos brukeren kan det allerede være i morgen. Lenger fram
  // enn det er en skrivefeil.
  if (date > addDays(iso(now).slice(0, 10), 1)) throw invalid('date', 'Datoen kan ikke være fram i tid.');
  const entry = {
    type,
    date,
    text: v.text(body.text, 'text', TEXT_RULES[type]),
    note: v.text(body.note, 'note', NOTE_RULES),
    childIds: v.uuidList(body.childIds, 'childIds', { max: MAX_CHILDREN, label: 'Lista over barn' }),
    mediaIds: v.uuidList(body.mediaIds, 'mediaIds', { max: MAX_MEDIA, label: 'Lista over bilder' }),
    favorite: v.boolean(body.favorite, 'favorite'),
  };
  if (type === 'photo' && entry.mediaIds.length === 0) throw invalid('mediaIds', 'Et bildeminne må ha minst ett bilde.');
  return entry;
}

function parseLimit(value) {
  if (value === null || value === '') return DEFAULT_LIMIT;
  if (!/^\d{1,4}$/.test(value)) throw invalid('limit', 'Antallet er ikke gyldig.');
  return v.integer(Number(value), 'limit', { min: 1, max: MAX_LIMIT, label: 'Antallet' });
}

/** Hva en PUT bygger på (se øverst i fila). */
function parseBasis(body) {
  const createOnly = v.boolean(body.createOnly, 'createOnly');
  let baseUpdatedAt = null;
  if (body.baseUpdatedAt !== undefined && body.baseUpdatedAt !== null) {
    if (typeof body.baseUpdatedAt !== 'string' || body.baseUpdatedAt.length > 40) {
      throw invalid('baseUpdatedAt', 'Ugyldig verdi.');
    }
    baseUpdatedAt = body.baseUpdatedAt;
  }
  if (createOnly && baseUpdatedAt !== null) throw invalid('createOnly', 'Et nytt minne kan ikke bygge på en tidligere versjon.');
  return { createOnly, baseUpdatedAt };
}

function parseFlag(value, field) {
  if (value === null || value === '' || value === '0' || value === 'false') return false;
  if (value === '1' || value === 'true') return true;
  throw invalid(field, 'Ugyldig verdi.');
}

export default function register(router, services) {
  const { db, config, clock, log } = services;

  // ---------- Lesing ----------

  const ENTRY_COLUMNS = `e.id, e.type, e.date, e.text, e.note, e.favorite, e.created_at, e.updated_at,
    u.id AS creator_id, u.name AS creator_name`;

  /**
   * Gjør rader om til ferdige minner. Barn og bilder hentes for hele sida på én gang –
   * to spørringer uansett hvor mange minner det er.
   */
  function withDetails(fid, rows) {
    if (rows.length === 0) return [];
    const ids = idList(rows.map((row) => row.id));
    const childIds = new Map(rows.map((row) => [row.id, []]));
    const media = new Map(rows.map((row) => [row.id, []]));
    // CROSS JOIN ber SQLite gå ut fra ID-lista og slå opp hvert minne i indeksen, i stedet
    // for å lese gjennom alt familien har. Av samme grunn står det «+» foran family_id der
    // en mer treffsikker indeks finnes: betingelsen gjelder like fullt, men SQLite velger
    // ikke familieindeksen (som ville bety å lese alle familiens bilder for hvert oppslag).
    const tags = db.all(
      `SELECT ec.entry_id, ec.child_id
         FROM json_each(?) AS wanted
        CROSS JOIN entry_children ec ON ec.entry_id = wanted.value
         JOIN children c ON c.id = ec.child_id
        WHERE c.family_id = ?
        ORDER BY c.sort, c.created_at, c.id`,
      ids,
      fid,
    );
    for (const tag of tags) childIds.get(tag.entry_id).push(tag.child_id);
    const photos = db.all(
      `SELECT m.id, m.entry_id, m.width, m.height, m.taken_at
         FROM json_each(?) AS wanted
        CROSS JOIN media m ON m.entry_id = wanted.value
        WHERE +m.family_id = ?
        ORDER BY m.position, m.id`,
      ids,
      fid,
    );
    for (const photo of photos) media.get(photo.entry_id).push(mediaToApi(photo));
    return rows.map((row) => toApi(row, childIds.get(row.id), media.get(row.id)));
  }

  /** Ett minne i denne familien, eller undefined. Slettede minner finnes ikke for leserne. */
  function findEntry(fid, eid) {
    const row = db.get(
      `SELECT ${ENTRY_COLUMNS}
         FROM entries e LEFT JOIN users u ON u.id = e.created_by
        WHERE e.id = ? AND e.family_id = ? AND e.deleted_at IS NULL`,
      eid,
      fid,
    );
    return row ? withDetails(fid, [row])[0] : undefined;
  }

  // Sidemarkøren sier hvor forrige side sluttet: (dato, opprettet, ID) for det siste
  // minnet. Den signeres og bindes til familien, så den ikke kan skrives om eller brukes
  // et annet sted. For nettleseren er den bare en tekst å sende tilbake.
  function signCursor(fid, payload) {
    return createHmac('sha256', config.secret).update(`cursor\n${fid}\n${payload}`).digest('base64url');
  }

  function encodeCursor(fid, row) {
    const payload = Buffer.from(JSON.stringify([row.date, row.created_at, row.id])).toString('base64url');
    return `${payload}.${signCursor(fid, payload)}`;
  }

  function decodeCursor(fid, value) {
    const bad = () => invalid('cursor', 'Sidemarkøren er ikke gyldig. Last lista på nytt.');
    if (value.length > MAX_CURSOR_LENGTH) throw bad();
    const [payload, signature, ...rest] = value.split('.');
    if (!payload || !signature || rest.length > 0) throw bad();
    // Signaturen sammenlignes som tekst, tegn for tegn: en markør har bare én gyldig
    // skrivemåte. (Dekodet ville flere tekster gitt de samme bytene.)
    const given = Buffer.from(signature);
    const expected = Buffer.from(signCursor(fid, payload));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw bad();
    let parts;
    try {
      parts = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw bad();
    }
    if (!Array.isArray(parts) || parts.length !== 3) throw bad();
    const [date, createdAt, id] = parts;
    if (!isIsoDate(date) || !Number.isSafeInteger(createdAt) || !isUuid(id)) throw bad();
    return { date, createdAt, id };
  }

  router.get('/api/families/:fid/entries', { access: 'viewer' }, (ctx) => {
    const fid = ctx.family.id;
    const query = ctx.query;
    const from = v.optionalIsoDate(query.get('from'), 'from');
    const to = v.optionalIsoDate(query.get('to'), 'to');
    const childId = query.get('childId') ? v.uuid(query.get('childId'), 'childId') : null;
    const type = query.get('type') ? v.oneOf(query.get('type'), 'type', TYPES, { label: 'Typen' }) : null;
    const favorite = parseFlag(query.get('favorite'), 'favorite');
    const limit = parseLimit(query.get('limit'));
    const cursor = query.get('cursor') ? decodeCursor(fid, query.get('cursor')) : null;

    const where = ['e.family_id = ?', 'e.deleted_at IS NULL'];
    const params = [fid];
    const add = (condition, ...values) => {
      where.push(condition);
      params.push(...values);
    };
    if (from) add('e.date >= ?', from);
    if (to) add('e.date <= ?', to);
    if (type) add('e.type = ?', type);
    if (favorite) add('e.favorite = 1');
    if (childId) {
      add(
        `EXISTS (SELECT 1 FROM entry_children ec JOIN children c ON c.id = ec.child_id
                  WHERE ec.entry_id = e.id AND ec.child_id = ? AND c.family_id = e.family_id)`,
        childId,
      );
    }
    if (cursor) {
      // Fortsetter rett etter det siste minnet på forrige side, i samme rekkefølge som
      // ORDER BY. Flere minner på samme dato og tidspunkt skilles av ID-en. Dette holder
      // seg riktig – og like raskt – også når nye minner kommer til mens noen blar.
      add(
        '(e.date < ? OR (e.date = ? AND (e.created_at < ? OR (e.created_at = ? AND e.id > ?))))',
        cursor.date,
        cursor.date,
        cursor.createdAt,
        cursor.createdAt,
        cursor.id,
      );
    }

    // Én rad ekstra forteller om det finnes en side til.
    const rows = db.all(
      `SELECT ${ENTRY_COLUMNS}
         FROM entries e LEFT JOIN users u ON u.id = e.created_by
        WHERE ${where.join(' AND ')}
        ORDER BY e.date DESC, e.created_at DESC, e.id
        LIMIT ?`,
      ...params,
      limit + 1,
    );
    const page = rows.slice(0, limit);
    const nextCursor = rows.length > limit ? encodeCursor(fid, page[page.length - 1]) : null;
    return json({ entries: withDetails(fid, page), nextCursor });
  });

  router.get('/api/families/:fid/entries/:eid', { access: 'viewer' }, (ctx) => {
    const { eid } = ctx.params;
    const entry = isUuid(eid) ? findEntry(ctx.family.id, eid) : undefined;
    if (!entry) throw notFound();
    return json({ entry });
  });

  // ---------- Lagring ----------

  // Barn som ikke finnes i familien, hoppes over i stedet for å avvise hele minnet. Et
  // minne som ble skrevet uten nett, kan være merket med et barn som er slettet før det
  // kom fram – det skal ikke bli stående fast i utboksen av den grunn. En ID fra en annen
  // familie behandles likt: herfra ser den ut som om den aldri har eksistert, og den kan
  // uansett ikke havne i minnet (se setChildren).
  function knownChildren(fid, childIds) {
    if (childIds.length === 0) return [];
    const known = new Set(
      db
        .all('SELECT id FROM children WHERE family_id = ? AND id IN (SELECT value FROM json_each(?))', fid, idList(childIds))
        .map((row) => row.id),
    );
    return childIds.filter((id) => known.has(id));
  }

  function checkMedia(fid, eid, mediaIds) {
    if (mediaIds.length === 0) return;
    const rows = db.all(
      `SELECT m.id, m.entry_id,
              (m.thumb_bytes IS NOT NULL AND m.medium_bytes IS NOT NULL AND m.full_bytes IS NOT NULL) AS complete,
              EXISTS (SELECT 1 FROM children c WHERE c.family_id = m.family_id AND c.avatar_media_id = m.id) AS avatar
         FROM media m
        WHERE +m.family_id = ? AND m.id IN (SELECT value FROM json_each(?))`,
      fid,
      idList(mediaIds),
    );
    // Et bilde som mangler, kan være ryddet bort fordi minnet lot vente på seg (se
    // media.js). Utboksen har det fortsatt på telefonen og kan laste det opp på nytt –
    // derfor en egen kode, og lista over hvilke. Et bilde i en annen familie står på
    // lista som et hvilket som helst ukjent bilde.
    const ready = new Set(rows.filter((row) => row.complete).map((row) => row.id));
    const missing = mediaIds.filter((id) => !ready.has(id));
    if (missing.length > 0) {
      throw conflict('Et av bildene mangler eller er ikke ferdig lastet opp.', 'media_missing', { field: 'mediaIds', missing });
    }
    if (rows.some((row) => row.entry_id !== null && row.entry_id !== eid)) {
      throw invalid('mediaIds', 'Et av bildene er allerede brukt i et annet minne.');
    }
    if (rows.some((row) => row.avatar)) throw invalid('mediaIds', 'Et av bildene er i bruk som profilbilde.');
  }

  function setChildren(fid, eid, childIds) {
    const ids = idList(childIds);
    db.run(
      `DELETE FROM entry_children
        WHERE entry_id = (SELECT id FROM entries WHERE id = ? AND family_id = ?)
          AND child_id NOT IN (SELECT value FROM json_each(?))`,
      eid,
      fid,
      ids,
    );
    // Henter barna fra familiens egne rader: en fremmed ID kan ikke havne her, uansett.
    db.run(
      `INSERT OR IGNORE INTO entry_children (entry_id, child_id)
       SELECT ?, id FROM children WHERE family_id = ? AND id IN (SELECT value FROM json_each(?))`,
      eid,
      fid,
      ids,
    );
  }

  function setMedia(fid, eid, mediaIds, now) {
    const ids = idList(mediaIds);
    // Bilder som er tatt ut av minnet, blir stående uten tilhørighet og ryddes bort et
    // døgn senere (se media.js).
    db.run(
      `UPDATE media SET entry_id = NULL, position = 0, detached_at = ?
        WHERE +family_id = ? AND entry_id = ? AND id NOT IN (SELECT value FROM json_each(?))`,
      now,
      fid,
      eid,
      ids,
    );
    // Plassen i minnet er plassen i lista (json_each gir den som «key»).
    db.run(
      `UPDATE media
          SET entry_id = ?, position = (SELECT wanted.key FROM json_each(?) AS wanted WHERE wanted.value = media.id),
              detached_at = NULL
        WHERE +family_id = ? AND id IN (SELECT value FROM json_each(?))`,
      eid,
      ids,
      fid,
      ids,
    );
  }

  /**
   * Oppretter eller oppdaterer minnet. Alt skjer i én transaksjon, så et minne aldri blir
   * stående halvt lagret.
   * @returns {'created'|'saved'|'kept'|'gone'} kept/gone: createOnly, og minnet fantes
   *   fra før (gone: det er slettet siden)
   */
  function save(ctx, eid, requested, { createOnly, baseUpdatedAt }) {
    const fid = ctx.family.id;
    return db.tx(() => {
      confirmRole(db, ctx, 'editor');
      // ID-en kan være i bruk hos en annen familie. Da finnes den ikke for oss, og
      // minnet deres røres ikke.
      if (db.get('SELECT 1 AS taken FROM entries WHERE id = ? AND family_id <> ?', eid, fid)) throw notFound();
      const current = db.get(
        'SELECT type, date, text, note, favorite, updated_at, deleted_at FROM entries WHERE id = ? AND family_id = ?',
        eid,
        fid,
      );
      if (createOnly && current) return current.deleted_at === null ? 'kept' : 'gone';
      // En endring av et minne som er slettet i mellomtiden, skal ikke hente det tilbake.
      // Det gjelder også en PUT som ikke sier hva den bygger på.
      const deleted = Boolean(current) && current.deleted_at !== null;
      if (deleted || (baseUpdatedAt !== null && !current)) {
        throw notFound('Minnet finnes ikke lenger. Noen kan ha slettet det.');
      }
      const input = { ...requested, childIds: knownChildren(fid, requested.childIds) };
      checkMedia(fid, eid, input.mediaIds);

      const now = ctx.now();
      const favorite = input.favorite ? 1 : 0;
      if (!current) {
        // Også minner som ligger slettet og venter, teller med til de er borte for godt.
        const { n } = db.get('SELECT COUNT(*) AS n FROM entries WHERE family_id = ?', fid);
        if (n >= MAX_ENTRIES_PER_FAMILY) {
          throw conflict('Det er ikke plass til flere minner i denne minneboka.', 'limit_reached');
        }
        db.run(
          `INSERT INTO entries (id, family_id, type, date, text, note, favorite, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          eid,
          fid,
          input.type,
          input.date,
          input.text,
          input.note,
          favorite,
          ctx.user.id,
          now,
          now,
        );
        setChildren(fid, eid, input.childIds);
        setMedia(fid, eid, input.mediaIds, now);
        return 'created';
      }

      const currentChildIds = db
        .all(
          `SELECT ec.child_id FROM entry_children ec JOIN entries e ON e.id = ec.entry_id
            WHERE e.family_id = ? AND ec.entry_id = ?`,
          fid,
          eid,
        )
        .map((row) => row.child_id);
      const currentMediaIds = db
        .all('SELECT id FROM media WHERE family_id = ? AND entry_id = ? ORDER BY position, id', fid, eid)
        .map((row) => row.id);
      const unchanged =
        current.deleted_at === null &&
        current.type === input.type &&
        current.date === input.date &&
        current.text === input.text &&
        current.note === input.note &&
        current.favorite === favorite &&
        sameSet(currentChildIds, input.childIds) &&
        sameOrder(currentMediaIds, input.mediaIds);
      // Samme innhold en gang til (telefonen fikk aldri svaret og prøver igjen): ingenting
      // skrives, og «sist endret» blir stående.
      if (unchanged) return 'saved';
      // Noen andre har lagret siden denne versjonen ble hentet. Det de gjorde, skal ikke
      // forsvinne i det stille: appen får minnet slik det er nå, og fletter inn eller spør.
      // Sier lagringen ikke hva den bygger på, kan den ikke ha sett det som er lagret.
      if (baseUpdatedAt === null || iso(current.updated_at) !== baseUpdatedAt) {
        throw conflict('Noen andre har endret minnet mens du skrev.', 'entry_conflict', { current: findEntry(fid, eid) });
      }

      // Hvem som opprettet minnet og når, endres aldri. Minnet er ikke slettet her (se over).
      db.run(
        `UPDATE entries SET type = ?, date = ?, text = ?, note = ?, favorite = ?, updated_at = ?
          WHERE id = ? AND family_id = ?`,
        input.type,
        input.date,
        input.text,
        input.note,
        favorite,
        now,
        eid,
        fid,
      );
      setChildren(fid, eid, input.childIds);
      setMedia(fid, eid, input.mediaIds, now);
      return 'saved';
    });
  }

  router.put('/api/families/:fid/entries/:eid', { access: 'editor' }, async (ctx) => {
    const eid = v.uuid(ctx.params.eid, 'id');
    const body = await ctx.readJson();
    const input = parseEntry(body, ctx.now());
    const outcome = save(ctx, eid, input, parseBasis(body));
    // «gone»: minnet kom fram tidligere, men er slettet siden. Utboksen er ferdig med det.
    return json({ entry: outcome === 'gone' ? null : findEntry(ctx.family.id, eid) }, outcome === 'created' ? 201 : 200);
  });

  // Stjernen alene. Den rører ikke resten av minnet, så et trykk på et kort som er hentet
  // for en stund siden, kan ikke ta bort det en annen har skrevet i mellomtiden.
  router.patch('/api/families/:fid/entries/:eid', { access: 'editor' }, async (ctx) => {
    const { eid } = ctx.params;
    const body = await ctx.readJson();
    if (typeof body.favorite !== 'boolean') throw invalid('favorite', 'Ugyldig verdi.');
    const fid = ctx.family.id;
    db.tx(() => {
      confirmRole(db, ctx, 'editor');
      const result = isUuid(eid)
        ? db.run(
            `UPDATE entries SET favorite = ?, updated_at = ?
              WHERE id = ? AND family_id = ? AND deleted_at IS NULL AND favorite <> ?`,
            body.favorite ? 1 : 0,
            ctx.now(),
            eid,
            fid,
            body.favorite ? 1 : 0,
          )
        : { changes: 0 };
      if (result.changes === 0 && !(isUuid(eid) && findEntry(fid, eid))) throw notFound();
    });
    return json({ entry: findEntry(fid, eid) });
  });

  // Sletting kan angres: minnet merkes som slettet og forsvinner for godt først etter en
  // stund (se ryddingen nederst). Å slette det samme minnet to ganger er ikke en feil.
  router.delete('/api/families/:fid/entries/:eid', { access: 'editor' }, (ctx) => {
    const { eid } = ctx.params;
    if (!isUuid(eid)) throw notFound();
    // Første sletting bestemmer fristen. En gjentatt sletting forlenger den ikke.
    const result = db.run(
      'UPDATE entries SET deleted_at = COALESCE(deleted_at, ?) WHERE id = ? AND family_id = ?',
      ctx.now(),
      eid,
      ctx.family.id,
    );
    if (result.changes === 0) throw notFound();
    return empty();
  });

  router.post('/api/families/:fid/entries/:eid/restore', { access: 'editor' }, (ctx) => {
    const { eid } = ctx.params;
    if (!isUuid(eid)) throw notFound();
    const result = db.run('UPDATE entries SET deleted_at = NULL WHERE id = ? AND family_id = ?', eid, ctx.family.id);
    if (result.changes === 0) throw notFound();
    return json({ entry: findEntry(ctx.family.id, eid) });
  });

  // ---------- Tellinger ----------

  router.get('/api/families/:fid/stats', { access: 'viewer' }, (ctx) => {
    const fid = ctx.family.id;
    const years = db.all(
      `SELECT CAST(substr(date, 1, 4) AS INTEGER) AS year, COUNT(*) AS total, MAX(date) AS last_date,
              SUM(type = 'quote') AS quote, SUM(type = 'milestone') AS milestone, SUM(type = 'photo') AS photo
         FROM entries
        WHERE family_id = ? AND deleted_at IS NULL
        GROUP BY year ORDER BY year DESC`,
      fid,
    );
    // Antall bilder er noe annet enn antall bildeminner: ett minne kan ha mange bilder,
    // og også en milepæl kan ha bilde.
    const photosPerYear = new Map(
      db
        .all(
          `SELECT CAST(substr(e.date, 1, 4) AS INTEGER) AS year, COUNT(*) AS media
             FROM media m JOIN entries e ON e.id = m.entry_id
            WHERE m.family_id = ? AND e.family_id = m.family_id AND e.deleted_at IS NULL
            GROUP BY year`,
          fid,
        )
        .map((row) => [row.year, row.media]),
    );
    // Alle barna er med, også de uten minner ennå, så profilen kan vise «0».
    const children = db.all(
      `SELECT c.id AS child_id, COUNT(e.id) AS total,
              COALESCE(SUM(e.type = 'quote'), 0) AS quote,
              COALESCE(SUM(e.type = 'milestone'), 0) AS milestone,
              COALESCE(SUM(e.type = 'photo'), 0) AS photo
         FROM children c
         LEFT JOIN entry_children ec ON ec.child_id = c.id
         LEFT JOIN entries e ON e.id = ec.entry_id AND e.family_id = c.family_id AND e.deleted_at IS NULL
        WHERE c.family_id = ?
        GROUP BY c.id ORDER BY c.sort, c.created_at, c.id`,
      fid,
    );
    return json({
      total: years.reduce((sum, row) => sum + row.total, 0),
      years: years.map((row) => ({
        year: row.year,
        total: row.total,
        quote: row.quote,
        milestone: row.milestone,
        photo: row.photo,
        media: photosPerYear.get(row.year) ?? 0,
      })),
      children: children.map((row) => ({
        childId: row.child_id,
        total: row.total,
        quote: row.quote,
        milestone: row.milestone,
        photo: row.photo,
      })),
      lastEntryDate: years[0]?.last_date ?? null,
    });
  });

  // ---------- Rydding ----------

  // Minner som har ligget slettet lenge nok, fjernes for godt. Bildene deres mister da
  // tilhørigheten sin (entry_id blir NULL) og tas av bilderyddingen, som kjører rett etter.
  // Gjelder alle familier: dette er tjenerens egen rydding, ikke noe en bruker ber om.
  services.onMaintenance(() => {
    const cutoff = clock() - TRASH_KEEP_MS;
    const purged = db.tx(() => {
      // Bildene har ventet i papirkurven sammen med minnet sitt. De regnes som tatt ut av
      // bruk da minnet ble slettet, så bilderyddingen tar dem med en gang.
      db.run(
        `UPDATE media SET detached_at = (SELECT e.deleted_at FROM entries e WHERE e.id = media.entry_id)
          WHERE entry_id IN (SELECT id FROM entries WHERE deleted_at IS NOT NULL AND deleted_at < ?)`,
        cutoff,
      );
      return db.run('DELETE FROM entries WHERE deleted_at IS NOT NULL AND deleted_at < ?', cutoff).changes;
    });
    if (purged > 0) log.info(`Fjernet ${purged} slettede minner for godt`);
  });
}
