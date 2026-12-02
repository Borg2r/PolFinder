// Innlogging med engangskode på e-post, og brukerens egen konto.
//
// Det finnes ingen passord. Den som kan lese e-posten til en adresse, er den adressen.
// Med lukket registrering blir en invitasjon til adressen derfor til et medlemskap i det
// øyeblikket noen logger inn med den. Med åpen registrering kan hvem som helst invitere,
// og da venter invitasjonen til brukeren selv sier ja (se routes/families.js).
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
import { canCreateFamily, invitesFor } from './families.js';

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

// Hvor mange feil koder som tåles. Gjetting er først og fremst begrenset av at hver kode
// tåler fem feil, og at det sendes høyst ti koder til en adresse i døgnet. Grensene her
// stopper den som prøver mange adresser, eller samme adresse om og om igjen, fra samme
// sted. Feil telles aldri på adressen alene: da kunne hvem som helst sperre en annens
// innlogging i en time ved å skrive inn ti feil koder.
//
// Kjent svakhet: de fem feilene en kode tåler, telles uansett hvem som gjetter
// (auth/otp.js). Den som kjenner adressen, kan derfor gjøre en kode som nettopp er sendt,
// ubrukelig, og eieren må be om en ny. Å telle feil per sted ville gitt den som har mange
// IP-adresser flere forsøk på å gjette koden. Den egentlige løsningen er å knytte koden
// til enheten som ba om den – det er ikke gjort ennå.
const TOO_MANY_WRONG = 'For mange feil koder. Vent en stund før du prøver igjen.';
const FAILURES_PER_ADDRESS_HERE = [{ max: 10, windowMs: HOUR_MS, message: TOO_MANY_WRONG }];
const FAILURES_PER_IP = [{ max: 30, windowMs: HOUR_MS, message: TOO_MANY_WRONG }];

const MAIL_UNAVAILABLE = 'Vi kan ikke sende e-post akkurat nå. Prøv igjen senere.';

// Den delen av e-postkvoten som er holdt av til dem som har konto (mail/budget.js). Med
// åpen registrering kan hvem som helst lage kontoer – én e-post hver – og så be om koder
// til dem fra den avsatte delen. Derfor, med åpen registrering:
//   - bare kontoer som er minst en uke gamle, får bruke den (og eierne i OWNER_EMAILS)
//   - nye kontoer kan bare lages i et visst tempo fra hvert sted
// og uansett oppsett får hver adresse bare to koder i døgnet fra den avsatte delen. Å tømme
// den krever da mange kontoer, laget dager i forveien fra mange steder.
const RESERVE_ACCOUNT_AGE_MS = 7 * DAY_MS;
const RESERVE_PER_ADDRESS = { max: 2, windowMs: DAY_MS };
const SIGNUPS_PER_IP = [
  { max: 10, windowMs: DAY_MS, message: 'Det er laget for mange nye kontoer herfra i dag. Prøv igjen i morgen.' },
];

const NAME_RULE = { min: 1, max: 60, label: 'Navnet' };
// Norsk rekkefølge (æ, ø, å sist), og «Familie 2» foran «Familie 10».
const byName = new Intl.Collator('nb', { numeric: true, sensitivity: 'base' });

function userToApi(user) {
  return { id: user.id, email: user.email, name: user.name };
}

export default function register(router, services) {
  const { db, config, log, limiter, mailBudget, sessions } = services;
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

  /**
   * eligible: skal adressen få en kode? Med åpen registrering: alle.
   * reserve: kan koden også bruke den delen av e-postkvoten som er holdt av (se øverst)?
   * Eierne, og de som har konto – med åpen registrering bare kontoer som er en uke gamle.
   */
  function classify(email, now) {
    // Spørringen kjøres alltid, så svartiden er den samme for alle slags adresser.
    const row = db.get(
      'SELECT (SELECT created_at FROM users WHERE email = ?) AS created, EXISTS (SELECT 1 FROM invites WHERE email = ?) AS invited',
      email,
      email,
    );
    const hasUser = row.created !== null;
    const known = hasUser || owners.has(email);
    const established = hasUser && (config.signupMode !== 'open' || row.created <= now - RESERVE_ACCOUNT_AGE_MS);
    return {
      eligible: config.signupMode === 'open' || known || row.invited === 1,
      reserve: owners.has(email) || established,
    };
  }
  const isEligible = (email, now) => classify(email, now).eligible;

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

    const { eligible, reserve } = classify(email, ctx.now());
    // Nødbremsen: skulle alt annet svikte, sender vi likevel aldri mer enn MAIL_DAILY_CAP
    // e-poster i døgnet. Er kvoten brukt opp, sier vi fra i stedet for å la noen vente på
    // en kode som aldri kommer – og svarer likt for alle adresser, også dem som uansett
    // ikke ville fått noen kode. Ellers ville svaret røpet hvem som er med.
    if (mailBudget.exhausted()) {
      if (eligible) {
        log.error(
          `Nødbremsen for e-post slo inn: ${mailBudget.cap} e-poster er sendt det siste døgnet (MAIL_DAILY_CAP). ` +
            `Engangskoden til ${maskEmail(email)} ble ikke sendt.`,
        );
      }
      throw new HttpError(503, 'mail_unavailable', MAIL_UNAVAILABLE);
    }

    let code = null;
    if (eligible) {
      let room = mailBudget.room({ reserve });
      if (room === 'reserve' && limiter.exceeded('mail_reserve', email, RESERVE_PER_ADDRESS)) room = false;
      if (!room) {
        // Resten av døgnets kvote er holdt av til dem som allerede har konto.
        log.error(
          `Nødbremsen for e-post: det meste av MAIL_DAILY_CAP (${mailBudget.cap}) er brukt det siste døgnet. ` +
            `Resten er holdt av til dem som allerede har konto, så engangskoden til ${maskEmail(email)} ble ikke sendt.`,
        );
        // Med åpen registrering får den som venter vite det, som når sendingen feiler. Så
        // lenge det varer, viser svaret om adressen har en konto som får bruke den avsatte
        // delen. Det er en kjent svakhet: den som først bruker opp det meste av kvoten, kan
        // deretter se hvilke adresser som har en eldre konto. Alternativet – å svare som
        // om koden er sendt – lar nye brukere vente på en kode som aldri kommer. Med
        // lukket registrering er svaret det samme som for alle andre adresser.
        if (config.signupMode === 'open') throw new HttpError(503, 'mail_unavailable', MAIL_UNAVAILABLE);
      } else {
        mailBudget.take();
        if (room === 'reserve') limiter.hit('mail_reserve', email);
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

    // Adressen sammen med IP-adressen: andres feil fra andre steder sperrer ingen.
    const here = `${email} ${ctx.ip}`;
    assertWithin('verify_fail_ip', ctx.ip, FAILURES_PER_IP);
    assertWithin('verify_fail', here, FAILURES_PER_ADDRESS_HERE);

    const now = ctx.now();
    const login = db.tx(() => {
      if (!otp.verify(email, body.code)) return null;
      // Tilgangen vurderes når det logges inn, ikke da koden ble sendt: en invitasjon som
      // er trukket tilbake i mellomtiden, gir ingen konto.
      if (!isEligible(email, now)) return null;

      let user = db.get('SELECT id, email, name FROM users WHERE email = ?', email);
      const isNew = !user;
      if (isNew) {
        if (config.signupMode === 'open') {
          // Nye kontoer bare i et visst tempo fra hvert sted (se øverst). Sjekkes først når
          // koden har vist at adressen er deres, så svaret ikke røper hvem som har konto.
          // Avslaget ruller tilbake transaksjonen: koden virker fortsatt.
          assertWithin('signup_ip', ctx.ip, SIGNUPS_PER_IP);
          limiter.hit('signup_ip', ctx.ip);
        }
        user = { id: newId(), email, name: '' };
        db.run('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)', user.id, email, user.name, now);
      }
      // Koden har vist at adressen er brukerens. Med lukket registrering kommer alle
      // invitasjoner fra noen eierne har sluppet inn, og de blir til medlemskap – unntatt
      // der brukeren allerede er med, og da gjelder rollen som er.
      //
      // Med åpen registrering kan en fremmed ha invitert adressen, også uten å sende
      // e-post. Da ville en vanlig innlogging (ny telefon, etter «Logg ut») lagt brukeren
      // til i den fremmedes minnebok, vist navnet og adressen til den som inviterte – og
      // kanskje åpnet den minneboka først. Invitasjonene venter derfor i GET /api/me til
      // brukeren selv sier ja eller nei, enten brukeren er ny eller ikke.
      if (config.signupMode !== 'open') {
        db.run(
          `INSERT INTO memberships (family_id, user_id, role, created_at)
           SELECT family_id, ?, role, ? FROM invites WHERE email = ?
           ON CONFLICT (family_id, user_id) DO NOTHING`,
          user.id,
          now,
          email,
        );
        db.run('DELETE FROM invites WHERE email = ?', email);
      }
      db.run('UPDATE users SET last_login_at = ? WHERE id = ?', now, user.id);
      return { user, isNew };
    });

    if (!login) {
      limiter.hit('verify_fail_ip', ctx.ip);
      limiter.hit('verify_fail', here);
      // Samme svar enten koden er feil, utløpt, brukt, brukt opp eller aldri sendt.
      throw new HttpError(400, 'invalid_code', 'Koden er feil eller utløpt. Sjekk koden, eller be om en ny.');
    }
    limiter.reset('verify_fail', here);

    // Var nettleseren allerede logget inn (kanskje som en annen), avsluttes den
    // innloggingen: kjeksen byttes uansett ut nå.
    const previous = sessions.authenticate(ctx.req);
    if (previous) sessions.destroy(previous.session.tokenHash);
    const session = sessions.create(login.user.id, ctx.req.headers['user-agent'] ?? '');
    return json({ user: userToApi(login.user), isNew: login.isNew }, 200, { 'set-cookie': session.cookie });
  });

  // Kjeksen slettes i nettleseren, og nettleseren bes tømme mellomlageret sitt: bilder
  // og svar som ligger der, skal ikke bli igjen på en delt maskin.
  //
  // Utlogging krever ikke at innloggingen fortsatt gjelder. Den kan ha gått ut, eller være
  // avsluttet med «Logg ut alle enheter» fra telefonen – og nettopp da skal «Logg ut» på
  // den lånte maskinen likevel tømme mellomlageret for bilder. Svaret er det samme uansett.
  const loggedOut = () => empty({ 'set-cookie': sessions.clearCookie(), 'clear-site-data': '"cache"' });

  router.post('/api/auth/logout', { access: 'public' }, (ctx) => {
    const auth = sessions.authenticate(ctx.req);
    if (auth) sessions.destroy(auth.session.tokenHash);
    return loggedOut();
  });

  // Appen fikk 401: innloggingen er avsluttet et annet sted. Da skal nettleseren tømme
  // mellomlageret – men denne ruta leser ingen kjeks og rører ingen. Svaret på 401 kan være
  // sent: kom det etter at brukeren logget inn på nytt i en annen fane, ville en vanlig
  // utlogging her ha avsluttet den nye innloggingen og slettet kjeksen dens.
  router.post('/api/auth/clear-cache', { access: 'public' }, () => empty({ 'clear-site-data': '"cache"' }));

  // «Logg ut overalt»: for den som har mistet en telefon eller logget inn på en lånt maskin.
  // Uten gyldig innlogging her vet vi ikke hvem det gjelder: da logges bare denne ut.
  router.post('/api/auth/logout-all', { access: 'public' }, (ctx) => {
    const auth = sessions.authenticate(ctx.req);
    if (auth) sessions.destroyAllForUser(auth.user.id);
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
      // Invitasjoner som venter på at brukeren sier ja (se routes/families.js).
      invites: invitesFor(db, ctx.user.email),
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
