// Tekstene i e-postene vi sender. Plassholder – endelige tekster fylles inn sammen med
// e-postleverandørene. Hver funksjon returnerer { subject, text, html }.

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** E-posten med engangskoden. */
export function loginCodeMail({ code, origin, minutes = 10 }) {
  const text = `Koden din er ${code}\n\nSkriv den inn i Minneboka for å logge inn. Koden varer i ${minutes} minutter.\n\nVar det ikke du som ba om den? Da kan du se bort fra denne e-posten.\n\n${origin}`;
  return {
    subject: `${code} er koden din til Minneboka`,
    text,
    html: `<p>Koden din er <strong>${escapeHtml(code)}</strong></p><p>Skriv den inn i Minneboka for å logge inn. Koden varer i ${minutes} minutter.</p><p>Var det ikke du som ba om den? Da kan du se bort fra denne e-posten.</p>`,
  };
}

/** E-posten til en som er lagt til i en familie. Lenka har ingen hemmelighet: den åpner bare appen. */
export function inviteMail({ inviterName, familyName, origin }) {
  const who = inviterName || 'Noen i familien';
  const text = `${who} har lagt deg til i minneboka «${familyName}».\n\nLogg inn med denne e-postadressen:\n${origin}\n\nKjenner du ikke til dette? Da kan du se bort fra denne e-posten.`;
  return {
    subject: `Du er lagt til i minneboka «${familyName}»`,
    text,
    html: `<p>${escapeHtml(who)} har lagt deg til i minneboka «${escapeHtml(familyName)}».</p><p>Logg inn med denne e-postadressen: <a href="${escapeHtml(origin)}">${escapeHtml(origin)}</a></p><p>Kjenner du ikke til dette? Da kan du se bort fra denne e-posten.</p>`,
  };
}
