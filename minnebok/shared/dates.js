// Datoer og alder. Et minne har en ren kalenderdato («2026-05-17») uten klokkeslett
// og tidssone: 17. mai skal være 17. mai uansett hvor telefonen befinner seg.
// All regning her skjer derfor på år, måned og dag, aldri på millisekunder.

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const MONTHS = [
  'januar', 'februar', 'mars', 'april', 'mai', 'juni',
  'juli', 'august', 'september', 'oktober', 'november', 'desember',
];
const MONTHS_SHORT = ['jan.', 'feb.', 'mars', 'apr.', 'mai', 'juni', 'juli', 'aug.', 'sep.', 'okt.', 'nov.', 'des.'];
const WEEKDAYS = ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'];

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate(); // month er 1–12
}

/** { year, month, day } for en gyldig kalenderdato, ellers null. */
export function parseIsoDate(value) {
  if (typeof value !== 'string') return null;
  const m = ISO_DATE_RE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

export function isIsoDate(value) {
  return parseIsoDate(value) !== null;
}

export function toIsoDate(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Dagens dato der brukeren er (ikke UTC: kl. 00.30 i Norge er fortsatt «i dag»). */
export function todayIso(now = new Date()) {
  return toIsoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** Flytter en dato et antall dager fram eller tilbake. */
export function addDays(iso, days) {
  const d = parseIsoDate(iso);
  if (!d) return null;
  const t = new Date(Date.UTC(d.year, d.month - 1, d.day + days));
  return toIsoDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Kalenderdatoen i et lokalt tidsstempel fra et bilde («2026-05-17T10:22:31»). */
export function dateOfTimestamp(value) {
  if (typeof value !== 'string') return null;
  const head = value.slice(0, 10);
  return isIsoDate(head) ? head : null;
}

export function yearOf(iso) {
  return Number(iso.slice(0, 4));
}

/** «2026-05» – nøkkel for å gruppere minner per måned. */
export function monthKey(iso) {
  return iso.slice(0, 7);
}

/**
 * Alderen på en gitt dato som { years, months, days }, eller null hvis datoen er før
 * fødselen eller en av datoene mangler. Født 31. januar regnes som én måned gammel
 * siste dag i februar (det finnes ingen 31. februar å vente på).
 */
export function ageAt(birthdate, date) {
  const b = parseIsoDate(birthdate);
  const d = parseIsoDate(date);
  if (!b || !d) return null;
  if (date < birthdate) return null;

  let months = (d.year - b.year) * 12 + (d.month - b.month);
  const birthdayThisMonth = Math.min(b.day, daysInMonth(d.year, d.month));
  if (d.day < birthdayThisMonth) months -= 1;

  // Dager siden forrige «månedsdag».
  const anchorYear = b.year + Math.floor((b.month - 1 + months) / 12);
  const anchorMonth = ((b.month - 1 + months) % 12) + 1;
  const anchorDay = Math.min(b.day, daysInMonth(anchorYear, anchorMonth));
  const days = Math.round(
    (Date.UTC(d.year, d.month - 1, d.day) - Date.UTC(anchorYear, anchorMonth - 1, anchorDay)) / 86_400_000,
  );
  return { years: Math.floor(months / 12), months: months % 12, days };
}

/**
 * Alder slik foreldre sier den: «3 dager», «5 uker», «7 mnd», «2 år 3 mnd», «8 år».
 * Fra seks år og oppover er månedene støy og utelates.
 */
export function formatAge(age) {
  if (!age) return '';
  const { years, months, days } = age;
  if (years >= 6) return `${years} år`;
  if (years >= 1) return months ? `${years} år ${months} mnd` : `${years} år`;
  if (months >= 2) return `${months} mnd`;
  const totalDays = months * 30 + days; // bare brukt de første ukene, der omtrentlig er nøyaktig nok
  if (totalDays >= 14) return `${Math.floor(totalDays / 7)} uker`;
  if (totalDays === 0) return 'nyfødt';
  return totalDays === 1 ? '1 dag' : `${totalDays} dager`;
}

/** «Emma, 3 år 2 mnd» – eller bare navnet når fødselsdatoen mangler. */
export function nameWithAge(child, date) {
  const age = formatAge(ageAt(child.birthdate, date));
  return age ? `${child.name}, ${age}` : child.name;
}

/**
 * Norsk datotekst uten å gå veien om Date og tidssoner.
 *   long: «17. mai 2026»   short: «17. mai»   month: «mai 2026»   weekday: «søndag 17. mai»
 *   compact: «17. mai» i år, ellers «17. mai 2024»
 */
export function formatDate(iso, style = 'long', today = todayIso()) {
  const d = parseIsoDate(iso);
  if (!d) return '';
  const month = MONTHS[d.month - 1];
  switch (style) {
    case 'short':
      return `${d.day}. ${month}`;
    case 'month':
      return `${month} ${d.year}`;
    case 'monthShort':
      return `${d.day}. ${MONTHS_SHORT[d.month - 1]}`;
    case 'weekday': {
      const weekday = WEEKDAYS[new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay()];
      return `${weekday} ${d.day}. ${month}`;
    }
    case 'compact':
      return d.year === yearOf(today) ? `${d.day}. ${month}` : `${d.day}. ${month} ${d.year}`;
    default:
      return `${d.day}. ${month} ${d.year}`;
  }
}

export function monthName(month) {
  return MONTHS[month - 1] ?? '';
}

/** «I dag», «I går», ellers kompakt dato. */
export function formatRelativeDate(iso, today = todayIso()) {
  if (iso === today) return 'I dag';
  if (iso === addDays(today, -1)) return 'I går';
  return formatDate(iso, 'compact', today);
}
