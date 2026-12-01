// Knapper. Én komponent for alle utgaver, så høyde, skrift og tilstander (opptatt,
// avslått, fokus) er like overalt.

import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { html } from '../lib/ui.js';
import { Link } from '../router.js';
import { Spinner } from './feedback.js';

const ICON_SIZE = { sm: 16, md: 18, lg: 20 };

/**
 * @param {object} props
 * @param {'primary'|'secondary'|'ghost'|'danger'} [props.variant] primary = sidens ene hovedhandling
 * @param {'sm'|'md'|'lg'} [props.size]
 * @param {string} [props.icon] ikonnavn foran teksten
 * @param {string} [props.iconEnd] ikonnavn etter teksten
 * @param {boolean} [props.busy] viser at noe pågår og sperrer for nye trykk
 * @param {boolean} [props.block] fyller bredden
 * @param {string} [props.href] gjør knappen til en lenke i appen
 */
export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  iconEnd,
  busy = false,
  disabled = false,
  block = false,
  type = 'button',
  href,
  onClick,
  class: className,
  children,
  ...rest
}) {
  const classes = cx('btn', `btn-${variant}`, `btn-${size}`, block && 'btn-block', busy && 'is-busy', className);
  const content = html`
    ${busy
      ? html`<${Spinner} size=${ICON_SIZE[size]} />`
      : icon && html`<${Icon} name=${icon} size=${ICON_SIZE[size]} />`}
    ${children != null && html`<span class="btn-label">${children}</span>`}
    ${iconEnd && html`<${Icon} name=${iconEnd} size=${ICON_SIZE[size]} />`}
  `;
  if (href && !disabled) {
    return html`<${Link} href=${href} class=${classes} onClick=${onClick} ...${rest}>${content}<//>`;
  }
  return html`
    <button
      type=${type}
      class=${classes}
      disabled=${disabled}
      aria-busy=${busy ? 'true' : undefined}
      onClick=${busy ? (event) => event.preventDefault() : onClick}
      ...${rest}
    >
      ${content}
    </button>
  `;
}

/**
 * En rund knapp med bare et ikon. `label` er påkrevd: det er navnet skjermlesere
 * leser opp, og det som vises når musa hviler over.
 * @param {{ icon: string, label: string, size?: 'sm'|'md'|'lg', variant?: 'ghost'|'soft'|'primary', pressed?: boolean, filled?: boolean, href?: string }} props
 */
export function IconButton({
  icon,
  label,
  size = 'md',
  variant = 'ghost',
  pressed,
  filled = false,
  disabled = false,
  type = 'button',
  href,
  onClick,
  class: className,
  ...rest
}) {
  const classes = cx('icon-btn', `icon-btn-${variant}`, `icon-btn-${size}`, className);
  const glyph = html`<${Icon} name=${icon} size=${size === 'sm' ? 18 : size === 'lg' ? 24 : 22} filled=${filled} />`;
  if (href && !disabled) {
    return html`<${Link} href=${href} class=${classes} aria-label=${label} title=${label} onClick=${onClick} ...${rest}>${glyph}<//>`;
  }
  return html`
    <button
      type=${type}
      class=${classes}
      aria-label=${label}
      title=${label}
      aria-pressed=${pressed === undefined ? undefined : String(Boolean(pressed))}
      disabled=${disabled}
      onClick=${onClick}
      ...${rest}
    >
      ${glyph}
    </button>
  `;
}
