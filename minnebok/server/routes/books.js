// Bøker: en bok er ett JSON-dokument (sider, maler, hvilke minner som står hvor) som
// nettleseren bygger og redigerer. Tjeneren kontrollerer dokumentet, lagrer det, og
// passer på at to som redigerer samtidig ikke overskriver hverandre uten å merke det.

import { iso } from '../db.js';
import { conflict, empty, HttpError, json, notFound } from '../http/respond.js';
import { summarize, validateDoc } from '../../shared/book/model.js';
import * as v from '../../shared/validate.js';
import { confirmRole } from './families.js';

const BODY_LIMIT = 2 * 1024 * 1024;
const MAX_BOOKS_PER_FAMILY = 50;

const SUMMARY_COLUMNS = `b.id, b.title, b.year, b.page_count, b.cover_media_id, b.version, b.created_at, b.updated_at,
  b.updated_by, u.name AS updated_by_name`;
const FROM_BOOKS = 'FROM books b LEFT JOIN users u ON u.id = b.updated_by';

function summaryToApi(row) {
  return {
    id: row.id,
    title: row.title,
    year: row.year,
    pageCount: row.page_count,
    version: row.version,
    coverMediaId: row.cover_media_id,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    updatedBy: row.updated_by ? { id: row.updated_by, name: row.updated_by_name ?? '' } : null,
  };
}

export default function register(router, { db }) {
  const summaryOf = (fid, bid) => db.get(`SELECT ${SUMMARY_COLUMNS} ${FROM_BOOKS} WHERE b.id = ? AND b.family_id = ?`, bid, fid);

  function bookToApi(fid, bid) {
    const row = db.get(`SELECT ${SUMMARY_COLUMNS}, b.doc ${FROM_BOOKS} WHERE b.id = ? AND b.family_id = ?`, bid, fid);
    return row ? { ...summaryToApi(row), doc: JSON.parse(row.doc) } : null;
  }

  router.get('/api/families/:fid/books', { access: 'viewer' }, (ctx) => {
    const rows = db.all(
      `SELECT ${SUMMARY_COLUMNS} ${FROM_BOOKS} WHERE b.family_id = ? ORDER BY b.year DESC, b.updated_at DESC, b.id`,
      ctx.family.id,
    );
    return json({ books: rows.map(summaryToApi) });
  });

  router.get('/api/families/:fid/books/:bid', { access: 'viewer' }, (ctx) => {
    const bid = v.uuid(ctx.params.bid, 'bid');
    const book = bookToApi(ctx.family.id, bid);
    if (!book) throw notFound('Fant ikke boka.');
    return json({ book });
  });

  router.put('/api/families/:fid/books/:bid', { access: 'editor' }, async (ctx) => {
    const fid = ctx.family.id;
    const bid = v.uuid(ctx.params.bid, 'bid');
    const body = await ctx.readJson({ limit: BODY_LIMIT });
    const baseVersion = v.integer(body.baseVersion, 'baseVersion', { min: 0, label: 'Versjonen' });
    const doc = validateDoc(body.doc);
    const text = JSON.stringify(doc);
    const summary = summarize(doc);
    const now = ctx.now();

    const created = db.tx(() => {
      // Et dokument på opptil 2 MB kan bruke lang tid på å komme fram. Den som er fjernet
      // fra familien eller gjort til leser i mellomtiden, skal ikke få lagret det.
      confirmRole(db, ctx, 'editor');
      const existing = db.get('SELECT family_id, version, doc, updated_by FROM books WHERE id = ?', bid);
      // En ID som finnes i en annen familie, «finnes ikke» – og kan ikke tas herfra.
      if (existing && existing.family_id !== fid) throw notFound('Fant ikke boka.');

      // Boka kan bare handle om familiens egne barn. Et barn som sto i boka fra før, men
      // er slettet siden, får stå: det var familiens, og ingenting i redigereren kan ta
      // det ut av lista. Ellers ville hver lagring av boka blitt avvist for godt.
      const before = new Set(existing ? JSON.parse(existing.doc).childIds ?? [] : []);
      for (const childId of doc.childIds) {
        if (before.has(childId)) continue;
        if (!db.get('SELECT 1 AS found FROM children WHERE id = ? AND family_id = ?', childId, fid)) {
          throw new v.ValidationError('doc.childIds', 'Boka viser til et barn som ikke finnes i minneboka.');
        }
      }

      if (!existing) {
        // Boka er borte (slettet av en annen), eller har aldri funnes.
        if (baseVersion !== 0) throw notFound('Boka finnes ikke lenger.');
        const { n } = db.get('SELECT COUNT(*) AS n FROM books WHERE family_id = ?', fid);
        if (n >= MAX_BOOKS_PER_FAMILY) {
          throw new HttpError(409, 'limit_reached', `En minnebok kan ha høyst ${MAX_BOOKS_PER_FAMILY} bøker. Slett en du ikke trenger.`);
        }
        db.run(
          `INSERT INTO books (id, family_id, title, year, doc, page_count, cover_media_id, version, created_by, created_at, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
          bid, fid, summary.title, summary.year, text, summary.pageCount, summary.coverMediaId, ctx.user.id, now, ctx.user.id, now,
        );
        return true;
      }

      if (existing.version !== baseVersion) {
        // Samme lagring en gang til (svaret forsvant på veien, og nettleseren prøvde igjen):
        // det er ingen konflikt, boka er allerede slik den skulle bli.
        const sameSave = existing.version === baseVersion + 1 && existing.updated_by === ctx.user.id && existing.doc === text;
        if (sameSave) return false;
        throw conflict('Noen andre har endret boka i mellomtiden.', 'version_conflict', {
          current: summaryToApi(summaryOf(fid, bid)),
        });
      }
      db.run(
        `UPDATE books SET title = ?, year = ?, doc = ?, page_count = ?, cover_media_id = ?, version = version + 1, updated_by = ?, updated_at = ?
          WHERE id = ? AND family_id = ?`,
        summary.title, summary.year, text, summary.pageCount, summary.coverMediaId, ctx.user.id, now, bid, fid,
      );
      return false;
    });

    return json({ book: bookToApi(fid, bid) }, created ? 201 : 200);
  });

  router.delete('/api/families/:fid/books/:bid', { access: 'editor' }, (ctx) => {
    const bid = v.uuid(ctx.params.bid, 'bid');
    db.run('DELETE FROM books WHERE id = ? AND family_id = ?', bid, ctx.family.id);
    return empty();
  });
}
