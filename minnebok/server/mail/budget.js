// Nødbremsen for e-post: MAIL_DAILY_CAP er det høyeste antallet e-poster tjeneren sender
// i løpet av et døgn – engangskoder og invitasjoner sammen.
//
// En del av kvoten holdes av til engangskoder for dem som allerede har en konto (og eierne
// i OWNER_EMAILS). Med åpen registrering kan hvem som helst be om koder og sende
// invitasjoner. Brukte noen opp hele kvoten på den måten, kunne ingen av dem som allerede
// bruker appen, logge inn før døgnet var omme.
//
// Hvem som får bruke den avsatte delen, og hvor mye hver adresse får av den, bestemmes i
// routes/auth.js. Med åpen registrering kan hvem som helst lage kontoer, så der er det
// ikke nok å ha en konto: kontoen må ha noen dager på baken, og hver adresse får bare et
// par koder fra den avsatte delen i døgnet.

const DAY_MS = 24 * 60 * 60 * 1000;
/** Andelen av MAIL_DAILY_CAP som bare engangskoder til kjente adresser kan bruke. */
const RESERVED_SHARE = 0.2;

/**
 * @param {{ config: { mail: { dailyCap: number } }, limiter: object }} services
 */
export function createMailBudget({ config, limiter }) {
  const cap = config.mail.dailyCap;
  const shared = cap - Math.floor(cap * RESERVED_SHARE);
  const sentToday = () => limiter.count('mail', '*', DAY_MS);

  /**
   * Hvilken del av kvoten kan én e-post til bruke? 'shared' (den vanlige delen),
   * 'reserve' (den avsatte – bare for engangskoder til adresser som får bruke den,
   * `reserve: true`), eller false: ingen.
   */
  function room({ reserve = false } = {}) {
    const sent = sentToday();
    if (sent < shared) return 'shared';
    if (reserve && sent < cap) return 'reserve';
    return false;
  }

  return {
    cap,
    /** Er hele døgnets kvote brukt opp? Da sendes ingenting, til noen. */
    exhausted: () => sentToday() >= cap,
    room,
    /** Er det plass til én e-post til? Se room(). */
    allows: (options) => room(options) !== false,
    /** Teller én e-post. Gjøres før sendingen: en leverandør som feiler, kan likevel ha levert. */
    take: () => limiter.hit('mail', '*'),
  };
}
