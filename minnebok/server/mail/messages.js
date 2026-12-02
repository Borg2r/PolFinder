// Tekstene i e-postene vi sender. Hver funksjon returnerer { subject, text, html }.
//
// E-postene er små og selvstendige: ingen bilder, ingen skrifter eller annet som hentes
// utenfra (det ville røpet til avsenderen at e-posten ble åpnet), og ingen farget
// bakgrunn. Teksten bruker e-postprogrammets egne farger, så den er like lesbar i mørk
// modus som i lys. De få fargene som settes, er mellomtoner som synes på begge.

const NAME_MAX = 60;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * Navn på personer og minnebøker skrives av brukerne selv, og invitasjonen går til en
 * som ikke har bedt om e-post fra oss. Uten vask kunne et «navn» vært en hel
 * svindelmelding med lenke, sendt fra vår adresse. Derfor:
 *   - kontrolltegn og usynlige tegn fjernes (ingen linjeskift, ingen snudd skriveretning)
 *   - tegnene som gjør tekst til en lenke eller adresse (/ \ : @) fjernes, og et punktum
 *     midt i et ord får luft etter seg, så e-postprogrammet ikke lager lenker av navnet
 *   - lengden begrenses
 * Vanlige navn («Familien Hansen-Olsen», «Kari & Ola») går uendret gjennom.
 */
export function mailSafeName(value, fallback = '') {
  const cleaned = String(value ?? '')
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[\p{Cf}\p{Co}\p{Cs}]/gu, '')
    .replace(/[/\\:@<>]/g, ' ')
    .replace(/\.(?=\p{L})/gu, '. ')
    .replace(/\s+/gu, ' ')
    .trim();
  // Telles i hele tegn, så et tegn aldri deles i to.
  return [...cleaned].slice(0, NAME_MAX).join('').trim() || fallback;
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const P = 'margin:0 0 16px';
const MUTED = 'margin:0 0 16px;font-size:14px;color:#757575';

/** Rammen rundt innholdet. `title` og `body` må være ferdig HTML. */
function page(title, body) {
  return `<!doctype html>
<html lang="nb">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${title}</title>
<style>
:root { color-scheme: light dark; }
@media (prefers-color-scheme: dark) {
  .muted { color: #a8a8a8 !important; }
  .box { border-color: #8a8a8a !important; }
}
</style>
</head>
<body style="margin:0;padding:24px 16px;font-family:${FONT};font-size:16px;line-height:1.5">
<div style="max-width:440px;margin:0 auto">
${body}
<p class="muted" style="${MUTED}">Hilsen Minnebok</p>
</div>
</body>
</html>
`;
}

/**
 * E-posten med engangskoden. Koden står først i emnet, så den kan leses rett fra
 * varselet på telefonen uten å åpne e-posten.
 */
export function loginCodeMail({ code, origin, minutes = 10 }) {
  const subject = `${code} er koden din til Minnebok`;
  const text = `Koden din til Minnebok er:

    ${code}

Skriv den inn i appen for å logge inn. Koden varer i ${minutes} minutter og kan bare brukes én gang.

Var det ikke du som ba om koden? Da kan du se bort fra denne e-posten. Ingen kommer inn uten koden, så ikke gi den til andre.

Hilsen Minnebok
${origin}
`;
  const codeBox =
    'margin:0 0 16px;padding:14px 8px 14px 14px;border:2px solid #9a9a9a;border-radius:12px;text-align:center;' +
    "font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Courier New',monospace;font-size:32px;font-weight:700;letter-spacing:6px";
  const html = page(
    escapeHtml(subject),
    `<p style="${P}">Koden din til Minnebok er:</p>
<p class="box" style="${codeBox}">${escapeHtml(code)}</p>
<p style="${P}">Skriv den inn i appen for å logge inn. Koden varer i ${escapeHtml(minutes)} minutter og kan bare brukes én gang.</p>
<p class="muted" style="${MUTED}">Var det ikke du som ba om koden? Da kan du se bort fra denne e-posten. Ingen kommer inn uten koden, så ikke gi den til andre.</p>`,
  );
  return { subject, text, html };
}

/**
 * E-posten til en som er invitert til en minnebok. Lenka har ingen hemmelighet: den åpner
 * bare appen. Det er engangskoden ved innlogging som viser at adressen er mottakerens.
 * «Minnebok» er appen; «minneboka» er familiens egen.
 *
 * askFirst: med åpen registrering blir ingen medlem av å logge inn – mottakeren må selv si
 * ja i appen (routes/families.js). Da skal e-posten si det, så ingen tror at det å la være
 * å svare er det samme som å si nei, eller at innloggingen alene gjør dem til medlem.
 *
 * added: med lukket registrering legges den som alt har bruker, til med en gang. Da er
 * mottakeren med allerede, og e-posten skal ikke love at ingenting skjer – den sier hvordan
 * en går ut igjen.
 */
export function inviteMail({ inviterName, familyName, origin, askFirst = false, added = false }) {
  const who = mailSafeName(inviterName, 'Noen i familien');
  const family = mailSafeName(familyName, 'uten navn');
  const did = added ? 'har lagt deg til i' : 'har invitert deg til';
  const subject = `${who} ${did} minneboka «${family}»`;
  const login = 'Logg inn med e-postadressen denne e-posten kom til. Du får en engangskode på e-post og trenger ikke noe passord.';
  const answer = 'Trykk «Bli med» i appen hvis du vil være med.';
  const nothingYet = added
    ? 'Vil du ikke være med? Da kan du forlate minneboka under «Familie» i appen.'
    : `Vet du ikke hva dette gjelder? Da kan du se bort fra denne e-posten. ${askFirst ? 'Ingenting skjer før du selv sier ja.' : 'Ingenting skjer før du selv logger inn.'}`;
  const text = `Hei,

${who} ${did} minneboka «${family}» – et sted der familien samler sitater, milepæler og bilder av ungene.

Slik kommer du inn:

  1. Åpne ${origin}
  2. ${login}
${askFirst ? `  3. ${answer}
` : ''}
${nothingYet}

Hilsen Minnebok
`;
  const button =
    'display:inline-block;padding:12px 22px;border:2px solid #9a9a9a;border-radius:999px;font-weight:600;text-decoration:none';
  const html = page(
    escapeHtml(subject),
    `<p style="${P}">Hei,</p>
<p style="${P}"><strong>${escapeHtml(who)}</strong> ${did} minneboka <strong>«${escapeHtml(family)}»</strong> – et sted der familien samler sitater, milepæler og bilder av ungene.</p>
<p style="margin:0 0 20px"><a class="box" href="${escapeHtml(origin)}" style="${button}">Åpne Minnebok</a></p>
<p style="${P}">${escapeHtml(login)}${askFirst ? ` ${escapeHtml(answer)}` : ''}</p>
<p class="muted" style="${MUTED}">Virker ikke knappen? Åpne ${escapeHtml(origin)} i nettleseren.</p>
<p class="muted" style="${MUTED}">${escapeHtml(nothingYet)}</p>`,
  );
  return { subject, text, html };
}
