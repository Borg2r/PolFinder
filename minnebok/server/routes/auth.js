// Innlogging med engangskode på e-post, og brukerens egen konto.
//
// Det finnes ingen passord. Den som kan lese e-posten til en adresse, er den adressen –
// og en invitasjon til en adresse blir derfor til et medlemskap i det øyeblikket noen
// logger inn med den.
//
// Appen er privat: med SIGNUP_MODE=invite sendes koder bare til adresser som er eiere
// (OWNER_EMAILS), allerede brukere, eller invitert. Utad ser alt likt ut uansett – samme
// svar, samme grenser, samme svartid – så ingen kan bruke innloggingen til å finne ut
// hvem som er med, eller til å sende e-post til fremmede.

import { CODE_TTL_MS, createOtp } from '../auth/otp.js';
import { empty, HttpError, json, tooMany } from '../http/respond.js';
import { maskEmail } from '../log.js';
import { loginCodeMail } from '../mail/messages.js';
import { normalizeEmail, parseEmail } from '../../shared/email.js';
import { newId } from '../../shared/ids.js';
import * as v from '../../shared/validate.js';
import { canCreateFamily } from './families.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const RESEND_AFTER_MS = MINUTE_MS;

// Hvor ofte det kan bes om kode. Per adresse: så ingen kan fylle en annens innboks.
// Per IP-adresse: så én maskin ikke kan gå gjennom mange adresser.
const WAIT_A_MINUTE = 'Du har nettopp bedt om en kode. Vent litt før du ber om en ny.';
const TOO_MANY_CODES = 'Det er bedt om for mange koder til denne adressen. Prøv igjen senere.';
const TOO_MANY_FROM_HERE = 'Det er bedt om for mange koder herfra. Prøv igjen senere.';
const REQUESTS_PER_ADDRESS = [
  { max: 1, windowMs: RESEND_AFTER_MS, message: WAIT_A_MINUTE },
  { max: 5, windowMs: HOUR_MS, message: TOO_MANY_CODES },
  { max: 10, windowMs: DAY_MS, message: TOO_MANY_CODES },
];
const REQUESTS_PER_IP = [
  { max: 20, windowMs: HOUR_MS, message: TOO_MANY_FROM_HERE },
  { max: 60, windowMs: DAY_MS, message: TOO_MANY_FROM_HERE },
];

// Hvor mange feil koder som tåles. Sammen med de fem forsøkene hver kode har, gjør dette
// at seks sifre ikke kan gjettes i praksis.
const TOO_MANY_WRONG = 'For mange feil koder. Vent en stund før du prøver igjen.';
const FAILURES_PER_ADDRESS = [{ max: 10, windowMs: HOUR_MS, message: TOO_MANY_WRONG }];
const FAILURES_PER_IP = [{ max: 30, windowMs: HOUR_MS, message: TOO_MANY_WRONG }];

const NAME_RULE = { min: 1, max: 60, label: 'Navnet' };
// Norsk rekkefølge (æ, ø, å sist), og «Familie 2» foran «Familie 10».
const byName = new Intl.Collator('nb', { numeric: true, sensitivity: 'base' });

function userToApi(user) {
  return { id: user.id, email: user.email, name: user.name };
}

export default function register(router, services) {
  const { db, config, log, limiter, sessions } = services;
  const otp = createOtp(services);
  services.onMaintenance(() => otp.purgeExpired());

  // Eierne fra oppsettet, normalisert likt som ved innlogging. En skrivefeil der gir
  // ingen tilgang til noen, men bør oppdages.
  const owners = new Set();
  for (const entry of config.ownerEmails ?? []) {
    const parsed = parseEmail(entry);
    if (parsed.ok) owners.add(parsed.email);
    else log.warn(`OWNER_EMAILS: «${maskEmail(entry)}» er ikke en gyldig e-postadresse og ble hoppet over.`);
  }
  if (config.signupMode === 'invite' && owners.size === 0 && !db.get('SELECT 1 AS found FROM users LIMIT 1')) {
    log.warn('Ingen kan logge inn ennå: sett OWNER_EMAILS til din egen e-postadresse (eller SIGNUP_MODE=open).');
  }

  /** Skal denne adressen få en kode? Med åpen registrering: alle. */
  function isEligible(email) {
    // Spørringen kjøres alltid, så svartiden er den samme for alle slags adresser.
    const { known } = db.get(
      'SELECT EXISTS (SELECT 1 FROM users WHERE email = ?) OR EXISTS (SELECT 1 FROM invites WHERE email = ?) AS known',
      email,
      email,
    );
    return config.signupMode === 'open' || owners.has(email) || known === 1;
  }

  /** Kaster 429 hvis en av grensene er nådd. Registrerer ingenting. */
  function assertWithin(kind, subject, limits) {
    for (const limit of limits) {
      if (limiter.exceeded(kind, subject, limit)) throw tooMany(limit.message, limiter.retryAfter(kind, subject, limit.windowMs));
    }
  }

  async function sendCode(email, code) {
    const message = loginCodeMail({ code, origin: config.origin, minutes: CODE_TTL_MS / MINUTE_MS });
    await services.mail.send({ to: email, ...message });
  }

  function logSendFailure(email, code, error) {
    // Feilmeldinger fra e-posttjenere siterer gjerne mottakeren, og emnet inneholder koden.
    // Ingen av delene skal i loggen.
    const reason = String(error?.message ?? error)
      .replaceAll(email, maskEmail(email))
      .replaceAll(code, '······');
    log.error(`Engangskoden til ${maskEmail(email)} kunne ikke sendes: ${reason}`);
  }

  // ---------- Innlogging ----------

  router.post('/api/auth/request-code', { access: 'public' }, async (ctx) => {
    const body = await ctx.readJson();
    const email = normalizeEmail(body.email, 'email');

    // Grensene gjelder og telles for alle forespørsler, også for adresser som ikke får
    // noen kode. Ellers ville grensa selv røpet hvem som er med.
    assertWithin('code_request_ip', ctx.ip, REQUESTS_PER_IP);
    assertWithin('code_request', email, REQUESTS_PER_ADDRESS);
    limiter.hit('code_request_ip', ctx.ip);
    limiter.hit('code_request', email);

    let code = null;
    if (isEligible(email)) {
      // Nødbremsen: skulle alt annet svikte, sender vi likevel aldri mer enn dette i døgnet.
      if (limiter.exceeded('mail', '*', { max: config.mail.dailyCap, windowMs: DAY_MS })) {
        log.error(
          `Nødbremsen for e-post slo inn: ${config.mail.dailyCap} e-poster er sendt det siste døgnet (MAIL_DAILY_CAP). ` +
            `Engangskoden til ${maskEmail(email)} ble ikke sendt.`,
        );
      } else {
        limiter.hit('mail', '*');
        code = otp.issue(email);
        const sending = sendCode(email, code);
        if (config.signupMode === 'open') {
          // Alle får kode, så svartiden røper ingenting – og brukeren får vite det med en
          // gang hvis e-posten ikke gikk ut.
          try {
            await sending;
          } catch (error) {
            logSendFailure(email, code, error);
            throw new HttpError(502, 'mail_failed', 'Vi fikk ikke sendt e-posten med koden. Prøv igjen om litt.');
          }
        } else {
          // Sendingen ventes ikke på: da ville svartiden vist hvem som får e-post.
          sending.catch((error) => logSendFailure(email, code, error));
        }
      }
    }

    const reply = { ok: true, email, resendAfter: RESEND_AFTER_MS / 1000, expiresIn: CODE_TTL_MS / 1000 };
    // Utviklingsmodus: koden vises i nettleseren, så innlogging kan prøves uten e-post.
    if (config.dev && code) reply.devCode = code;
    return json(reply);
  });

  router.post('/api/auth/verify', { access: 'public' }, async (ctx) => {
    const body = await ctx.readJson();
    const email = normalizeEmail(body.email, 'email');
    if (typeof body.code !== 'string') throw new v.ValidationError('code', 'Skriv inn koden fra e-posten.');

    assertWithin('verify_fail_ip', ctx.ip, FAILURES_PER_IP);
    assertWithin('verify_fail', email, FAILURES_PER_ADDRESS);

    const now = ctx.now();
    const login = db.tx(() => {
      if (!otp.verify(email, body.code)) return null;
      // Tilgangen vurderes når det logges inn, ikke da koden ble sendt: en invitasjon som
      // er trukket tilbake i mellomtiden, gir ingen konto.
      if (!isEligible(email)) return null;

      let user = db.get('SELECT id, email, name FROM users WHERE email = ?', email);
      const isNew = !user;
      if (isNew) {
        user = { id: newId(), email, name: '' };
        db.run('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)', user.id, email, user.name, now);
      }
      // Koden har vist at adressen er brukerens. Alle invitasjoner til adressen blir til
      // medlemskap – unntatt der brukeren allerede er med, og da gjelder rollen som er.
      db.run(
        `INSERT INTO memberships (family_id, user_id, role, created_at)
         SELECT family_id, ?, role, ? FROM invites WHERE email = ?
         ON CONFLICT (family_id, user_id) DO NOTHING`,
        user.id,
        now,
        email,
      );
      db.run('DELETE FROM invites WHERE email = ?', email);
      db.run('UPDATE users SET last_login_at = ? WHERE id = ?', now, user.id);
      return { user, isNew };
    });

    if (!login) {
      limiter.hit('verify_fail_ip', ctx.ip);
      limiter.hit('verify_fail', email);
      // Samme svar enten koden er feil, utløpt, brukt, brukt opp eller aldri sendt.
      throw new HttpError(400, 'invalid_code', 'Koden er feil eller utløpt. Sjekk koden, eller be om en ny.');
    }
    limiter.reset('verify_fail', email);

    // Var nettleseren allerede logget inn (kanskje som en annen), avsluttes den
    // innloggingen: kjeksen byttes uansett ut nå.
    const previous = sessions.authenticate(ctx.req);
    if (previous) sessions.destroy(previous.session.tokenHash);
    const session = sessions.create(login.user.id, ctx.req.headers['user-agent'] ?? '');
    return json({ user: userToApi(login.user), isNew: login.isNew }, 200, { 'set-cookie': session.cookie });
  });

  // Kjeksen slettes i nettleseren, og nettleseren bes tømme mellomlageret sitt: bilder
  // og svar som ligger der, skal ikke bli igjen på en delt maskin.
  const loggedOut = () => empty({ 'set-cookie': sessions.clearCookie(), 'clear-site-data': '"cache"' });

  router.post('/api/auth/logout', { access: 'user' }, (ctx) => {
    sessions.destroy(ctx.session.tokenHash);
    return loggedOut();
  });

  // «Logg ut overalt»: for den som har mistet en telefon eller logget inn på en lånt maskin.
  router.post('/api/auth/logout-all', { access: 'user' }, (ctx) => {
    sessions.destroyAllForUser(ctx.user.id);
    return loggedOut();
  });

  // ---------- Kontoen ----------

  router.get('/api/me', { access: 'user' }, (ctx) => {
    const families = db
      .all(
        `SELECT f.id, f.name, m.role
           FROM memberships m JOIN families f ON f.id = m.family_id
          WHERE m.user_id = ?`,
        ctx.user.id,
      )
      .sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
    return json({
      user: userToApi(ctx.user),
      families: families.map((row) => ({ id: row.id, name: row.name, role: row.role })),
      canCreateFamily: canCreateFamily(config, ctx.user),
      dev: config.dev,
    });
  });

  router.patch('/api/me', { access: 'user' }, async (ctx) => {
    const body = await ctx.readJson();
    const name = v.text(body.name, 'name', NAME_RULE);
    db.run('UPDATE users SET name = ? WHERE id = ?', name, ctx.user.id);
    return json({ user: userToApi({ ...ctx.user, name }) });
  });
}
