// Kortet for ett minne – det som gir appen utseendet sitt. Tre utgaver:
//   sitat:    ordene stort i kursiv, med hengende «
//   milepæl:  et lite gullsegl og en tittel
//   bilde:    papirkopier som ligger litt på skrå
// Kortet viser bare det det får inn; det henter ingenting selv.

import { ageAt, formatAge, formatDate, formatRelativeDate } from '/shared/dates.js';
import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { html } from '../lib/ui.js';
import { store } from '../store.js';
import { ChildDot } from './avatar.js';
import { Spinner } from './feedback.js';
import { Photo } from './photo.js';

// Seglet: en sirkel med bølget kant, som lakkseglet på et diplom. Regnes ut én gang.
const SEAL_PATH = (() => {
  const scallops = 14;
  const outer = 22;
  const inner = 19.4;
  const steps = scallops * 2;
  const point = (i, radius) => {
    const angle = (i / steps) * Math.PI * 2 - Math.PI / 2;
    return `${(24 + Math.cos(angle) * radius).toFixed(2)} ${(24 + Math.sin(angle) * radius).toFixed(2)}`;
  };
  let d = `M${point(0, outer)}`;
  for (let i = 1; i <= steps; i += 2) d += `Q${point(i, inner - 1.6)} ${point(i + 1, outer)}`;
  return `${d}Z`;
})();
const STAR_PATH =
  'M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z';

/** Gullseglet som merker en milepæl. */
export function Seal({ size = 44, class: className }) {
  return html`
    <svg class=${cx('seal', className)} width=${size} height=${size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path class="seal-body" d=${SEAL_PATH} />
      <circle class="seal-ring" cx="24" cy="24" r="15.2" fill="none" stroke-width="0.9" stroke-dasharray="1.4 2.2" stroke-linecap="round" />
      <path class="seal-star" d=${STAR_PATH} transform="translate(14.4 14.1) scale(0.8)" />
    </svg>
  `;
}

/** «Emma», «Emma og Jonas», «Emma, Jonas og Ada». */
export function joinNames(names) {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} og ${names[names.length - 1]}`;
}

// Lange sitater settes et hakk mindre, så kortet ikke blir en vegg av kursiv.
const LONG_QUOTE = 110;

const PENDING = {
  pending: { icon: 'cloud-off', text: 'Venter på nett' },
  sending: { icon: null, text: 'Lagrer …' },
  failed: { icon: 'alert', text: 'Ikke lagret' },
};

function Meta({ entry, who, today, pending, favorite, onToggleFavorite }) {
  // Ett barn: navn og alder den dagen («Emma 3 år 2 mnd»). Flere: bare navnene.
  const name = joinNames(who.map((child) => child.name));
  const age = who.length === 1 ? formatAge(ageAt(who[0].birthdate, entry.date)) : '';
  const state = pending ? (PENDING[pending] ?? PENDING.pending) : null;
  return html`
    <footer class="entry-meta">
      <span class="entry-who">
        <span class="entry-who-line">
          ${(who.length > 0 || name) &&
          html`
            <span class="entry-who-names">
              ${who.length > 0 &&
              html`<span class="entry-dots">${who.map((child) => html`<${ChildDot} key=${child.id} child=${child} />`)}</span>`}
              ${name && html`<span class="entry-name">${name}</span>`}
            </span>
          `}
          ${age && html`<span class="entry-age t-hand">${age}</span>`}
          <time class="entry-date" datetime=${entry.date}>${formatRelativeDate(entry.date, today)}</time>
        </span>
      </span>
      ${state &&
      html`
        <span class=${cx('entry-pending', `is-${pending === true ? 'pending' : pending}`)}>
          ${state.icon ? html`<${Icon} name=${state.icon} size=${14} />` : html`<${Spinner} size=${14} />`}
          ${state.text}
        </span>
      `}
      ${onToggleFavorite
        ? html`
            <button
              type="button"
              class=${cx('entry-fav', favorite && 'is-on')}
              aria-pressed=${String(favorite)}
              aria-label=${favorite ? 'Favoritt. Trykk for å fjerne' : 'Merk som favoritt'}
              title=${favorite ? 'Fjern fra favoritter' : 'Merk som favoritt'}
              onClick=${(event) => {
                event.stopPropagation();
                onToggleFavorite(entry, !favorite);
              }}
            >
              <${Icon} name="star" size=${20} filled=${favorite} />
            </button>
          `
        : favorite && html`<span class="entry-fav is-on is-static"><${Icon} name="star" size=${18} filled label="Favoritt" /></span>`}
    </footer>
  `;
}

function PhotoPile({ entry, familyId, today }) {
  const media = entry.media ?? [];
  const shown = media.slice(0, 3);
  const more = media.length - shown.length;
  const alt = entry.text || 'Bilde';
  if (shown.length === 1) {
    const [one] = shown;
    // Svært høye eller brede bilder beskjæres litt, så ett kort ikke fyller hele skjermen.
    const natural = one.width && one.height ? one.width / one.height : 4 / 3;
    const ratio = Math.min(1.78, Math.max(0.8, natural));
    return html`
      <div class="entry-prints entry-prints-1">
        <${Photo} framed media=${one} familyId=${familyId} variant="medium" alt=${alt} ratio=${ratio} class="entry-print">
          <span class="entry-stamp t-hand">${formatDate(entry.date, 'compact', today)}</span>
        <//>
      </div>
    `;
  }
  return html`
    <div class=${cx('entry-prints', `entry-prints-${shown.length}`)}>
      ${shown.map(
        (item, index) => html`
          <${Photo}
            key=${item.id ?? index}
            framed
            media=${item}
            familyId=${familyId}
            variant=${index === 0 ? 'medium' : 'thumb'}
            alt=${index === 0 ? alt : ''}
            ratio=${shown.length === 2 ? 4 / 5 : index === 0 ? 1 : 1.02}
            class="entry-print"
          >
            ${more > 0 && index === shown.length - 1 && html`<span class="entry-more">+${more}</span>`}
          <//>
        `,
      )}
    </div>
  `;
}

/**
 * @param {object} props
 * @param {object} props.entry et minne slik API-et gir det ({ id, type, date, text, note, childIds, media, favorite })
 * @param {object[]} [props.children] barna i familien (kortet plukker ut dem minnet gjelder).
 *   Kan også gis som `kids`. Uten: barna i den åpne familien.
 * @param {(entry: object) => void} [props.onOpen] gjør hele kortet trykkbart
 * @param {(entry: object, favorite: boolean) => void} [props.onToggleFavorite] uten denne vises stjernen bare når den er satt
 * @param {boolean|'pending'|'sending'|'failed'} [props.pending] minnet er ikke bekreftet lagret ennå
 * @param {string} [props.familyId] for bildeadresser. Standard: den åpne familien
 * @param {string} [props.today] «ÅÅÅÅ-MM-DD» – bare for tester og stilguiden
 */
export function EntryCard({ entry, children, kids, onOpen, onToggleFavorite, pending = false, familyId, today, class: className }) {
  const all = Array.isArray(kids) ? kids : Array.isArray(children) && children.every((item) => item && item.id) ? children : store.get().children;
  const who = (entry.childIds ?? []).map((id) => all.find((child) => child.id === id)).filter(Boolean);
  const favorite = Boolean(entry.favorite);
  const pendingState = pending === true ? 'pending' : pending || null;
  const openLabel =
    entry.type === 'quote' ? 'Åpne sitatet' : entry.type === 'milestone' ? `Åpne milepælen ${entry.text ?? ''}` : 'Åpne bildet';

  let body;
  if (entry.type === 'quote') {
    body = html`
      <blockquote class=${cx('entry-quote', 't-quote', (entry.text ?? '').length > LONG_QUOTE && 'is-long')}><p>${entry.text}</p></blockquote>
      ${entry.note && html`<p class="entry-note">${entry.note}</p>`}
    `;
  } else if (entry.type === 'milestone') {
    body = html`
      <div class="entry-milestone">
        <${Seal} />
        <div class="entry-milestone-text">
          <p class="entry-kicker t-caps">Milepæl</p>
          <h3 class="entry-title">${entry.text}</h3>
          ${entry.note && html`<p class="entry-note">${entry.note}</p>`}
        </div>
      </div>
    `;
  } else {
    body = html`
      <${PhotoPile} entry=${entry} familyId=${familyId} today=${today} />
      ${entry.text && html`<p class="entry-caption">${entry.text}</p>`}
      ${entry.note && html`<p class="entry-note">${entry.note}</p>`}
    `;
  }

  return html`
    <article
      class=${cx('entry', `entry-${entry.type}`, pendingState && 'is-pending', favorite && 'is-favorite', onOpen && 'is-openable', className)}
      data-entry-id=${entry.id}
    >
      ${onOpen && html`<button type="button" class="entry-open" aria-label=${openLabel.trim()} onClick=${() => onOpen(entry)}></button>`}
      ${body}
      <${Meta}
        entry=${entry}
        who=${who}
        today=${today}
        pending=${pendingState}
        favorite=${favorite}
        onToggleFavorite=${onToggleFavorite}
      />
    </article>
  `;
}

/**
 * Overskriften over en måned i tidslinja: «MAI 2026 ———— 12».
 * @param {{ label: string, count?: number }} props
 */
export function MonthHeader({ label, count, class: className }) {
  return html`
    <h2 class=${cx('month-header', className)}>
      <span class="month-label t-caps">${label}</span>
      <span class="month-rule" aria-hidden="true"></span>
      ${count != null && html`<span class="month-count t-num" aria-label=${count === 1 ? '1 minne' : `${count} minner`}>${count}</span>`}
    </h2>
  `;
}
