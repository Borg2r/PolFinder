// Familien – selve «minneboka» som deles – og hvem som er med i den: medlemmer, roller
// og invitasjoner.
//
// Deling skjer ved å legge til en e-postadresse. Det finnes ingen hemmelig lenke å
// sende videre: den som logger inn med adressen, har vist at den er deres.
//
// Med lukket registrering (SIGNUP_MODE=invite) er alle som kan invitere, sluppet inn av
// eierne. Da er den som logger inn med en invitert adresse, med – og har adressen
// allerede en bruker, blir den medlem med en gang.
//
// Med åpen registrering kan hvem som helst lage en minnebok og invitere. Da venter
// invitasjonen til brukeren selv sier ja («Bli med»), også når brukeren logger inn, og
// svaret til den som inviterer er det samme som for en adresse uten bruker. Ellers kunne
// en fremmed brukt invitasjonen til å finne ut hvem som bruker appen og hva de heter, og
// lagt dem til i hva som helst.

import { iso } from '../db.js';
import { conflict, empty, forbidden, json, notFound } from '../http/respond.js';
import { roleAtLeast, ROLES } from '../http/router.js';
import { maskEmail } from '../log.js';
import { inviteMail } from '../mail/messages.js';
import { normalizeEmail, parseEmail } from '../../shared/email.js';
import { isUuid, newId } from '../../shared/ids.js';
import * as v from '../../shared/validate.js';
import { listChildren } from './children.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NAME_RULE = { min: 1, max: 60, label: 'Navnet' };
const NAME_RULE_OPTIONAL = { max: 60, label: 'Navnet' };
const MAX_FAMILIES_PER_USER = 10;
const MAX_INVITES = 30;

// Invitasjoner går til adresser som ikke har bedt om e-post fra oss. Grensene hindrer
// at en minnebok brukes til å plage noen: per familie, per avsender (ellers kunne den
// som sletter en minnebok og lager en ny, begynne på nytt) og per mottaker uansett
// hvilken familie som sender. I tillegg teller invitasjonene med i nødbremsen
// MAIL_DAILY_CAP (mail/budget.js).
const MAIL_PER_FAMILY = { max: 20, windowMs: DAY_MS };
const MAIL_PER_SENDER = { max: 30, windowMs: DAY_MS };
const MAIL_PER_RECIPIENT = { max: 3, windowMs: DAY_MS };

// En opplasting som var underveis da familien ble slettet, kan legge igjen en fil etter at
// mappa er fjernet. Den slettede familien står derfor på lista over uferdige slettinger
// en stund til (lenger enn noen forespørsel får vare), og mappa fjernes én gang til.
export const DELETED_FILES_GRACE_MS = 60 * 60 * 1000;

/**
 * Får denne brukeren opprette en ny minnebok? Med åpen registrering: alle. Ellers bare
 * adressene i OWNER_EMAILS – de som er invitert inn, er gjester i andres minnebok.
 * @param {{ signupMode: string, ownerEmails?: string[] }} config
 * @param {{ email: string } | null | undefined} user
 */
export function canCreateFamily(config, user) {
  if (config.signupMode === 'open') return true;
  const own = parseEmail(user?.email);
  if (!own.ok) return false;
  // Adressene i oppsettet er skrevet for hånd: de normaliseres likt som ved innlogging,
  // og en skrivefeil der gir ingen tilgang til noen.
  return (config.ownerEmails ?? []).some((entry) => {
    const owner = parseEmail(entry);
    return owner.ok && owner.email === own.email;
  });
}

function familyToApi(family) {
  return { id: family.id, name: family.name, createdAt: iso(family.createdAt) };
}

// Hele adressen vises bare til eiere (som styrer hvem som er med) og til en selv.
// Andre ser nok til å kjenne igjen hvem det er.
function memberToApi(row, viewerId, viewerIsOwner) {
  const isYou = row.user_id === viewerId;
  return {
    userId: row.user_id,
    name: row.name,
    email: isYou || viewerIsOwner ? row.email : maskEmail(row.email),
    role: row.role,
    joinedAt: iso(row.created_at),
    isYou,
  };
}

function inviteToApi(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: iso(row.created_at),
    invitedBy: row.invited_by ?? '',
  };
}

function sameName(a, b) {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Invitasjonene som venter på at denne adressen sier ja – til GET /api/me. Med lukket
 * registrering er lista som regel tom: der blir en som har bruker, medlem med en gang.
 */
export function invitesFor(db, email) {
  return db
    .all(
      `SELECT i.id, i.role, i.created_at, f.id AS family_id, f.name AS family_name, u.name AS invited_by
         FROM invites i
         JOIN families f ON f.id = i.family_id
         LEFT JOIN users u ON u.id = i.created_by
        WHERE i.email = ?
        ORDER BY i.created_at, i.id`,
      email,
    )
    .map((row) => ({
      id: row.id,
      family: { id: row.family_id, name: row.family_name },
      role: row.role,
      invitedBy: row.invited_by ?? '',
      createdAt: iso(row.created_at),
    }));
}

/**
 * Tilgangen ble kontrollert før innholdet i forespørselen var lest ferdig – og et bilde på
 * dårlig mobilnett kan bruke minutter på å komme fram. I mellomtiden kan brukeren ha mistet
 * rollen, være fjernet fra familien, eller familien kan være slettet. Ruter som leser
 * innhold, leser derfor rollen på nytt i samme transaksjon som endringen.
 * @param {'viewer'|'editor'|'owner'} needed
 */
export function confirmRole(db, ctx, needed) {
  const row = db.get('SELECT role FROM memberships WHERE family_id = ? AND user_id = ?', ctx.family.id, ctx.user.id);
  if (!row) throw notFound();
  if (!roleAtLeast(row.role, needed)) {
    throw forbidden(
      needed === 'owner' ? 'Bare eiere av minneboka kan gjøre dette.' : 'Du har lesetilgang og kan ikke gjøre endringer.',
    );
  }
}

export default function register(router, services) {
  const { db, config, clock, log, limiter, mailBudget } = services;

  const SELECT_MEMBER = `
    SELECT m.user_id, m.role, m.created_at, u.name, u.email
      FROM memberships m JOIN users u ON u.id = m.user_id`;
  const SELECT_INVITE = `
    SELECT i.id, i.email, i.name, i.role, i.created_at, u.name AS invited_by
      FROM invites i LEFT JOIN users u ON u.id = i.created_by`;

  function findMember(familyId, userId) {
    const row = isUuid(userId)
      ? db.get(`${SELECT_MEMBER} WHERE m.family_id = ? AND m.user_id = ?`, familyId, userId)
      : undefined;
    if (!row) throw notFound();
    return row;
  }

  function findInvite(familyId, inviteId) {
    return db.get(`${SELECT_INVITE} WHERE i.family_id = ? AND i.id = ?`, familyId, inviteId);
  }

  const confirmOwner = (ctx) => confirmRole(db, ctx, 'owner');

  // En minnebok uten eier kan ingen lenger styre eller slette. Kalles i samme
  // transaksjon som endringen, så to eiere ikke kan trekke seg i samme øyeblikk.
  function assertAnotherOwner(familyId, message) {
    const { n } = db.get("SELECT COUNT(*) AS n FROM memberships WHERE family_id = ? AND role = 'owner'", familyId);
    if (n <= 1) throw conflict(message, 'last_owner');
  }

  /**
   * Fjerner bildefilene til en slettet familie. Kaster aldri: familien står i
   * deleted_families til filene er borte, og ryddingen prøver igjen.
   */
  async function removeFiles(familyId) {
    try {
      await services.media.removeFamily(familyId);
      return true;
    } catch (error) {
      log.error(
        `Bildefilene til den slettede minneboka ${familyId} ble ikke fjernet (nytt forsøk ved neste rydding): ${error?.stack ?? error}`,
      );
      return false;
    }
  }

  /**
   * Sender invitasjonen på e-post. Returnerer om den ble sendt – aldri en feil: at
   * e-posten uteblir skal ikke velte invitasjonen, som allerede er lagret.
   * @param {{ added?: boolean }} [options] added: personen er alt lagt til (se inviteMail)
   */
  async function sendInviteMail(ctx, email, { added = false } = {}) {
    const masked = maskEmail(email);
    if (
      limiter.exceeded('invite_mail_family', ctx.family.id, MAIL_PER_FAMILY) ||
      limiter.exceeded('invite_mail_sender', ctx.user.id, MAIL_PER_SENDER) ||
      limiter.exceeded('invite_mail', email, MAIL_PER_RECIPIENT)
    ) {
      log.warn(`Invitasjon til ${masked} ble ikke sendt: døgnets grense for invitasjoner er nådd.`);
      return false;
    }
    // Invitasjoner får aldri bruke den delen av kvoten som er holdt av til engangskoder.
    if (!mailBudget.allows()) {
      log.error(
        `Nødbremsen for e-post: det meste av MAIL_DAILY_CAP (${mailBudget.cap}) er brukt det siste døgnet. ` +
          `Invitasjonen til ${masked} ble ikke sendt.`,
      );
      return false;
    }
    // Forsøket telles før sendingen. En leverandør som feiler kan likevel ha levert, og
    // gjentatte forsøk skal ikke gå utenom grensa.
    limiter.hit('invite_mail_family', ctx.family.id);
    limiter.hit('invite_mail_sender', ctx.user.id);
    limiter.hit('invite_mail', email);
    mailBudget.take();
    try {
      const message = inviteMail({
        inviterName: ctx.user.name,
        familyName: ctx.family.name,
        origin: config.origin,
        askFirst: config.signupMode === 'open',
        added,
      });
      await services.mail.send({ to: email, ...message });
      return true;
    } catch (error) {
      // Feilmeldinger fra e-posttjenere siterer gjerne mottakeren. Hele adressen skal ikke i loggen.
      const reason = String(error?.message ?? error).replaceAll(email, masked);
      log.warn(`Invitasjon til ${masked} kunne ikke sendes: ${reason}`);
      return false;
    }
  }

  // ---------- Familien ----------

  router.post('/api/families', { access: 'user' }, async (ctx) => {
    const body = await ctx.readJson();
    if (!canCreateFamily(config, ctx.user)) {
      throw forbidden('Du kan ikke opprette en ny minnebok her. Be en som har en, om å legge deg til.');
    }
    const name = v.text(body.name, 'name', NAME_RULE);
    const now = ctx.now();
    const id = newId();
    db.tx(() => {
      // Teller minnebøkene brukeren selv har opprettet – ikke dem andre har lagt
      // brukeren til i, for da kunne hvem som helst brukt opp plassen for en annen.
      const { n } = db.get('SELECT COUNT(*) AS n FROM families WHERE created_by = ?', ctx.user.id);
      if (n >= MAX_FAMILIES_PER_USER) {
        throw conflict(`Du kan ikke opprette flere enn ${MAX_FAMILIES_PER_USER} minnebøker.`, 'limit_reached');
      }
      db.run('INSERT INTO families (id, name, created_by, created_at) VALUES (?, ?, ?, ?)', id, name, ctx.user.id, now);
      db.run(
        "INSERT INTO memberships (family_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)",
        id,
        ctx.user.id,
        now,
      );
    });
    return json({ family: { id, name, role: 'owner' } }, 201);
  });

  router.get('/api/families/:fid', { access: 'viewer' }, (ctx) => {
    const familyId = ctx.family.id;
    const isOwner = ctx.role === 'owner';
    const members = db.all(`${SELECT_MEMBER} WHERE m.family_id = ? ORDER BY m.created_at, u.name, m.user_id`, familyId);
    // Ventende invitasjoner er hele adresser til folk som ennå ikke er med: bare for eiere.
    const invites = isOwner
      ? db.all(`${SELECT_INVITE} WHERE i.family_id = ? ORDER BY i.created_at, i.id`, familyId)
      : [];
    return json({
      family: familyToApi(ctx.family),
      role: ctx.role,
      members: members.map((row) => memberToApi(row, ctx.user.id, isOwner)),
      invites: invites.map(inviteToApi),
      children: listChildren(db, familyId),
    });
  });

  router.patch('/api/families/:fid', { access: 'owner' }, async (ctx) => {
    const body = await ctx.readJson();
    const name = v.text(body.name, 'name', NAME_RULE);
    db.tx(() => {
      confirmOwner(ctx);
      db.run('UPDATE families SET name = ? WHERE id = ?', name, ctx.family.id);
    });
    return json({ family: familyToApi({ ...ctx.family, name }) });
  });

  // Sletter alt: minner, bilder, bøker, barn og medlemskap. Kan ikke angres, så navnet
  // må skrives inn som bekreftelse – et feiltrykk skal ikke kunne gjøre dette.
  router.delete('/api/families/:fid', { access: 'owner' }, async (ctx) => {
    const body = await ctx.readJson();
    const confirmName = v.text(body.confirmName, 'confirmName', { max: 200, label: 'Navnet' });
    const familyId = ctx.family.id;
    db.tx(() => {
      confirmOwner(ctx);
      // Navnet leses på nytt: det kan være endret siden tilgangen ble kontrollert.
      const family = db.get('SELECT name FROM families WHERE id = ?', familyId);
      if (!family) throw notFound();
      if (!sameName(confirmName, family.name)) {
        throw new v.ValidationError(
          'confirmName',
          'Skriv navnet på minneboka slik det står, for å bekrefte slettingen.',
        );
      }
      // Noteres i samme transaksjon som radene forsvinner: stopper tjeneren før filene er
      // fjernet, vet ryddingen fortsatt at de skal bort.
      db.run('INSERT INTO deleted_families (id, deleted_at) VALUES (?, ?)', familyId, ctx.now());
      // Alt som tilhører familien følger med (ON DELETE CASCADE i skjemaet).
      db.run('DELETE FROM families WHERE id = ?', familyId);
    });
    log.info(`Minneboka ${familyId} ble slettet av bruker ${ctx.user.id}.`);
    // Radene er borte, så ingen når bildene lenger. Går fjerningen av filene galt, er
    // slettingen likevel gjennomført for brukeren, og ryddingen gjør resten.
    await removeFiles(familyId);
    return empty();
  });

  // Fullfører slettinger der filene ikke lot seg fjerne med en gang, eller der tjeneren
  // stoppet midt i. Bare familier som står på lista røres: bilder slettes aldri fordi
  // noe «ser ut» til å mangle i databasen.
  services.onMaintenance(async () => {
    const settled = clock() - DELETED_FILES_GRACE_MS;
    for (const { id, deleted_at: deletedAt } of db.all('SELECT id, deleted_at FROM deleted_families')) {
      if ((await removeFiles(id)) && deletedAt < settled) db.run('DELETE FROM deleted_families WHERE id = ?', id);
    }
  });

  // ---------- Medlemmer ----------

  router.patch('/api/families/:fid/members/:uid', { access: 'owner' }, async (ctx) => {
    const body = await ctx.readJson();
    const familyId = ctx.family.id;
    const { uid } = ctx.params;
    const member = db.tx(() => {
      confirmOwner(ctx);
      const current = findMember(familyId, uid);
      const role = v.oneOf(body.role, 'role', ROLES, { label: 'Rollen' });
      if (current.role === 'owner' && role !== 'owner') {
        assertAnotherOwner(familyId, 'Minneboka må ha minst én eier. Gjør noen andre til eier først.');
      }
      db.run('UPDATE memberships SET role = ? WHERE family_id = ? AND user_id = ?', role, familyId, uid);
      return memberToApi(findMember(familyId, uid), ctx.user.id, true);
    });
    return json({ member });
  });

  // Eiere kan fjerne hvem som helst; alle kan melde seg ut selv. Brukeren består og
  // kan være med i andre minnebøker – det er bare medlemskapet her som forsvinner.
  // Ruta leser ikke noe innhold, så rollen fra tilgangskontrollen er fersk.
  router.delete('/api/families/:fid/members/:uid', { access: 'viewer' }, (ctx) => {
    const familyId = ctx.family.id;
    const { uid } = ctx.params;
    const leaving = uid === ctx.user.id;
    if (!leaving && ctx.role !== 'owner') throw forbidden('Bare eiere kan fjerne andre fra minneboka.');
    db.tx(() => {
      const current = findMember(familyId, uid);
      if (current.role === 'owner') {
        assertAnotherOwner(
          familyId,
          leaving
            ? 'Du er den eneste eieren. Gjør noen andre til eier før du forlater minneboka, eller slett den.'
            : 'Minneboka må ha minst én eier.',
        );
      }
      db.run('DELETE FROM memberships WHERE family_id = ? AND user_id = ?', familyId, uid);
    });
    return empty();
  });

  // ---------- Invitasjoner ----------

  router.post('/api/families/:fid/invites', { access: 'owner' }, async (ctx) => {
    const body = await ctx.readJson();
    const email = normalizeEmail(body.email, 'email');
    const role = v.oneOf(body.role, 'role', ROLES, { label: 'Rollen' });
    // null = ikke oppgitt. For navnet: behold det som står. For sendMail: det skiller
    // «send som vanlig» fra et uttrykkelig ja.
    const name = body.name === undefined || body.name === null ? null : v.text(body.name, 'name', NAME_RULE_OPTIONAL);
    const sendMail = v.boolean(body.sendMail, 'sendMail', null);
    const familyId = ctx.family.id;
    const now = ctx.now();

    const outcome = db.tx(() => {
      confirmOwner(ctx);

      const user = db.get('SELECT id FROM users WHERE email = ?', email);
      // At adressen alt er med her, vet eieren fra før: medlemmene vises med hele adressen.
      if (user && db.get('SELECT 1 AS found FROM memberships WHERE family_id = ? AND user_id = ?', familyId, user.id)) {
        throw conflict('Denne adressen er allerede med i minneboka.', 'already_member');
      }
      // Adressen har en bruker: da er eierskapet til adressen allerede vist, og med lukket
      // registrering er det ingenting å vente på. Med åpen registrering blir det en
      // vanlig invitasjon som venter på et ja (se øverst i fila).
      if (user && config.signupMode !== 'open') {
        db.run(
          'INSERT INTO memberships (family_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
          familyId,
          user.id,
          role,
          now,
        );
        db.run('DELETE FROM invites WHERE family_id = ? AND email = ?', familyId, email);
        const member = memberToApi(findMember(familyId, user.id), ctx.user.id, true);
        return { status: 200, body: { member }, wantsMail: sendMail !== false, added: true };
      }

      // Allerede invitert: rollen (og navnet, om det er med) rettes. Ny e-post sendes bare
      // når det bes uttrykkelig om det, så et rettet feilvalg ikke blir til mas.
      const existing = db.get('SELECT id FROM invites WHERE family_id = ? AND email = ?', familyId, email);
      if (existing) {
        db.run(
          'UPDATE invites SET role = ?, name = COALESCE(?, name) WHERE id = ? AND family_id = ?',
          role,
          name,
          existing.id,
          familyId,
        );
        const invite = inviteToApi(findInvite(familyId, existing.id));
        return { status: 200, body: { invite }, wantsMail: sendMail === true };
      }

      const { n } = db.get('SELECT COUNT(*) AS n FROM invites WHERE family_id = ?', familyId);
      if (n >= MAX_INVITES) {
        throw conflict(
          `Det kan ikke vente flere enn ${MAX_INVITES} invitasjoner om gangen. Fjern noen først.`,
          'limit_reached',
        );
      }
      const id = newId();
      db.run(
        'INSERT INTO invites (id, family_id, email, name, role, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id,
        familyId,
        email,
        name ?? '',
        role,
        ctx.user.id,
        now,
      );
      const invite = inviteToApi(findInvite(familyId, id));
      return { status: 201, body: { invite }, wantsMail: sendMail !== false };
    });

    const mailSent = outcome.wantsMail ? await sendInviteMail(ctx, email, { added: outcome.added === true }) : false;
    return json({ ...outcome.body, mailSent }, outcome.status);
  });

  router.delete('/api/families/:fid/invites/:iid', { access: 'owner' }, (ctx) => {
    const { iid } = ctx.params;
    const removed = isUuid(iid)
      ? db.run('DELETE FROM invites WHERE id = ? AND family_id = ?', iid, ctx.family.id).changes
      : 0;
    if (!removed) throw notFound();
    return empty();
  });

  // ---------- Invitasjoner til meg ----------
  //
  // Med åpen registrering sier den som er invitert, selv ja eller nei – enten adressen
  // hadde bruker fra før eller ikke (listen står i GET /api/me). Innlogging alene gjør
  // ingen til medlem (se routes/auth.js).

  router.post('/api/me/invites/:iid/accept', { access: 'user' }, (ctx) => {
    const { iid } = ctx.params;
    const now = ctx.now();
    const family = db.tx(() => {
      const invite = isUuid(iid)
        ? db.get(
            `SELECT i.family_id, i.role, f.name
               FROM invites i JOIN families f ON f.id = i.family_id
              WHERE i.id = ? AND i.email = ?`,
            iid,
            ctx.user.email,
          )
        : undefined;
      if (!invite) throw notFound('Fant ikke invitasjonen. Den kan være trukket tilbake.');
      // Er brukeren alt med (lagt til på annen måte), gjelder rollen som er.
      db.run(
        `INSERT INTO memberships (family_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (family_id, user_id) DO NOTHING`,
        invite.family_id,
        ctx.user.id,
        invite.role,
        now,
      );
      db.run('DELETE FROM invites WHERE id = ?', iid);
      const { role } = db.get('SELECT role FROM memberships WHERE family_id = ? AND user_id = ?', invite.family_id, ctx.user.id);
      return { id: invite.family_id, name: invite.name, role };
    });
    return json({ family });
  });

  router.delete('/api/me/invites/:iid', { access: 'user' }, (ctx) => {
    const { iid } = ctx.params;
    const removed = isUuid(iid)
      ? db.run('DELETE FROM invites WHERE id = ? AND email = ?', iid, ctx.user.email).changes
      : 0;
    if (!removed) throw notFound('Fant ikke invitasjonen. Den kan være trukket tilbake.');
    return empty();
  });
}
