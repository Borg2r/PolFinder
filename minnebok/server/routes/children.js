// Barneprofilene: navn, fødselsdato, farge og profilbilde. Minnene merkes med barn, og
// alderen på et minne regnes ut fra fødselsdatoen – derfor er en profil mer enn et navn.
//
// Alt her gjelder én familie: hvert oppslag har family_id i selve spørringen, så en ID
// fra en annen familie er det samme som en ID som ikke finnes.

import { iso } from '../db.js';
import { conflict, empty, json, notFound } from '../http/respond.js';
import { addDays } from '../../shared/dates.js';
import { isUuid, newId } from '../../shared/ids.js';
import * as v from '../../shared/validate.js';
// Familiemodulen henter barnelista herfra, og denne henter rollekontrollen derfra. Begge
// brukes først når en forespørsel behandles, så rekkefølgen modulene lastes i er likegyldig.
import { confirmRole } from './families.js';

/** Nøklene i barnepaletten. Selve fargene bor i stilarkene. */
export const CHILD_COLORS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'];

const MAX_CHILDREN = 20;
const NAME_RULE = { min: 1, max: 40, label: 'Navnet' };
const SORT_RULE = { min: -1_000_000, max: 1_000_000, label: 'Rekkefølgen' };
const PATCHABLE = ['name', 'birthdate', 'color', 'avatarMediaId', 'archived', 'sort'];

// avatar_media_id har ingen fremmednøkkel i skjemaet. Bildet slås derfor opp – i samme
// familie – hver gang profilen leses: er bildet borte, er det også borte herfra, og en
// ID fra en annen familie kan aldri komme ut denne veien.
const SELECT_CHILD = `
  SELECT c.id, c.name, c.birthdate, c.color, c.sort, c.archived_at, c.created_at,
         (SELECT m.id FROM media m WHERE m.id = c.avatar_media_id AND m.family_id = c.family_id) AS avatar_media_id
    FROM children c`;

function toApi(row) {
  return {
    id: row.id,
    name: row.name,
    birthdate: row.birthdate,
    color: row.color,
    avatarMediaId: row.avatar_media_id,
    archived: row.archived_at !== null,
    sort: row.sort,
    createdAt: iso(row.created_at),
  };
}

/** Alle barna i familien, også de arkiverte, i rekkefølgen de skal vises. */
export function listChildren(db, familyId) {
  return db.all(`${SELECT_CHILD} WHERE c.family_id = ? ORDER BY c.sort, c.created_at, c.id`, familyId).map(toApi);
}

function findChild(db, familyId, childId) {
  const row = isUuid(childId)
    ? db.get(`${SELECT_CHILD} WHERE c.id = ? AND c.family_id = ?`, childId, familyId)
    : undefined;
  if (!row) throw notFound();
  return row;
}

// Et barn kan ikke være født fram i tid. Tjeneren regner i UTC, og hos den som skriver
// kan det allerede være neste dag (i Norge fra midnatt til klokka ett–to), så
// morgendagen slipper gjennom: en nyfødt skal kunne legges inn med en gang.
function birthdateOf(value, now) {
  const date = v.optionalIsoDate(value, 'birthdate', { label: 'Fødselsdatoen' });
  const today = new Date(now).toISOString().slice(0, 10);
  if (date !== null && date > addDays(today, 1)) {
    throw new v.ValidationError('birthdate', 'Fødselsdatoen kan ikke være fram i tid.');
  }
  return date;
}

function colorOf(value) {
  return v.oneOf(value, 'color', CHILD_COLORS, { label: 'Fargen' });
}

// Første farge ingen av barna bruker. Arkiverte barn teller med: de vises fortsatt på
// minnene sine, og to barn med samme farge der er til å ta feil av. Er alle åtte i bruk,
// begynner vi forfra.
function freeColor(db, familyId) {
  const used = db.all('SELECT DISTINCT color FROM children WHERE family_id = ?', familyId);
  const taken = new Set(used.map((row) => row.color));
  return CHILD_COLORS.find((color) => !taken.has(color)) ?? CHILD_COLORS[0];
}

// Profilbildet må være et bilde i denne familien som er ferdig lastet opp i størrelsene
// som vises (thumb og medium), og som ikke hører til et minne. Svaret er det samme
// uansett hva som mangler, så ingen kan prøve seg fram til bilder i andre familier.
function avatarOf(db, familyId, value) {
  if (value === null) return null;
  const mediaId = v.uuid(value, 'avatarMediaId');
  const media = db.get(
    `SELECT id FROM media
      WHERE id = ? AND family_id = ? AND entry_id IS NULL
        AND thumb_bytes IS NOT NULL AND medium_bytes IS NOT NULL`,
    mediaId,
    familyId,
  );
  if (!media) throw new v.ValidationError('avatarMediaId', 'Bildet finnes ikke, eller er ikke ferdig lastet opp.');
  return media.id;
}

// Et profilbilde som ingen barn bruker lenger, er ute av bruk fra nå av, og ryddes bort
// et døgn senere (se routes/media.js). Brukes det av et annet barn, står det.
function releaseAvatar(db, familyId, mediaId, now) {
  if (!mediaId) return;
  db.run(
    `UPDATE media SET detached_at = ?
      WHERE id = ? AND family_id = ? AND entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM children c WHERE c.family_id = media.family_id AND c.avatar_media_id = media.id)`,
    now,
    mediaId,
    familyId,
  );
}

// Tidspunktet barnet ble arkivert beholdes om «arkivert» sendes en gang til.
function archivedAtOf(value, current, now) {
  if (typeof value !== 'boolean') throw new v.ValidationError('archived', 'Ugyldig verdi.');
  if (!value) return null;
  return current ?? now;
}

/** Raden slik den blir etter endringene i `body`. Felter som ikke er med, står urørt. */
function withChanges(db, familyId, current, body, now) {
  const next = { ...current };
  if (body.name !== undefined) next.name = v.text(body.name, 'name', NAME_RULE);
  if (body.birthdate !== undefined) next.birthdate = birthdateOf(body.birthdate, now);
  if (body.color !== undefined) next.color = colorOf(body.color);
  if (body.avatarMediaId !== undefined) next.avatar_media_id = avatarOf(db, familyId, body.avatarMediaId);
  if (body.archived !== undefined) next.archived_at = archivedAtOf(body.archived, current.archived_at, now);
  if (body.sort !== undefined) next.sort = v.integer(body.sort, 'sort', SORT_RULE);
  return next;
}

export default function register(router, services) {
  const { db } = services;

  router.get('/api/families/:fid/children', { access: 'viewer' }, (ctx) => {
    return json({ children: listChildren(db, ctx.family.id) });
  });

  router.post('/api/families/:fid/children', { access: 'editor' }, async (ctx) => {
    const body = await ctx.readJson();
    const now = ctx.now();
    const familyId = ctx.family.id;
    const name = v.text(body.name, 'name', NAME_RULE);
    const birthdate = birthdateOf(body.birthdate, now);
    const chosenColor = body.color === undefined || body.color === null ? null : colorOf(body.color);
    const id = newId();

    // Telling, fargevalg og innsetting i én transaksjon: to barn som legges inn samtidig
    // skal verken sprenge grensa eller få samme farge.
    db.tx(() => {
      confirmRole(db, ctx, 'editor');
      const { n, last } = db.get('SELECT COUNT(*) AS n, MAX(sort) AS last FROM children WHERE family_id = ?', familyId);
      if (n >= MAX_CHILDREN) {
        throw conflict(`Det er ikke plass til flere enn ${MAX_CHILDREN} barn i en minnebok.`, 'limit_reached');
      }
      db.run(
        `INSERT INTO children (id, family_id, name, birthdate, color, sort, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        familyId,
        name,
        birthdate,
        chosenColor ?? freeColor(db, familyId),
        // Nye barn havner sist, også etter at rekkefølgen er endret for hånd.
        last === null ? 0 : last + 1,
        now,
        now,
      );
    });
    return json({ child: toApi(findChild(db, familyId, id)) }, 201);
  });

  router.patch('/api/families/:fid/children/:cid', { access: 'editor' }, async (ctx) => {
    const body = await ctx.readJson();
    const now = ctx.now();
    const familyId = ctx.family.id;
    const { cid } = ctx.params;

    const row = db.tx(() => {
      confirmRole(db, ctx, 'editor');
      const current = findChild(db, familyId, cid);
      if (!PATCHABLE.some((key) => body[key] !== undefined)) return current;
      const next = withChanges(db, familyId, current, body, now);
      db.run(
        `UPDATE children
            SET name = ?, birthdate = ?, color = ?, avatar_media_id = ?, archived_at = ?, sort = ?, updated_at = ?
          WHERE id = ? AND family_id = ?`,
        next.name,
        next.birthdate,
        next.color,
        next.avatar_media_id,
        next.archived_at,
        next.sort,
        now,
        cid,
        familyId,
      );
      if (next.avatar_media_id !== current.avatar_media_id) releaseAvatar(db, familyId, current.avatar_media_id, now);
      return findChild(db, familyId, cid);
    });
    return json({ child: toApi(row) });
  });

  // Sletter profilen for godt. Minnene blir stående; bare merkingen med barnet forsvinner
  // (entry_children følger barnet). Appen foreslår heller å arkivere.
  router.delete('/api/families/:fid/children/:cid', { access: 'owner' }, (ctx) => {
    const { cid } = ctx.params;
    const familyId = ctx.family.id;
    const removed =
      isUuid(cid) &&
      db.tx(() => {
        const child = db.get('SELECT avatar_media_id FROM children WHERE id = ? AND family_id = ?', cid, familyId);
        if (!child) return false;
        db.run('DELETE FROM children WHERE id = ? AND family_id = ?', cid, familyId);
        releaseAvatar(db, familyId, child.avatar_media_id, ctx.now());
        return true;
      });
    if (!removed) throw notFound();
    return empty();
  });
}
