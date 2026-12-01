// Det appen sier tilbake: «vent litt», «her er det tomt», «noe du bør vite».

import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { html } from '../lib/ui.js';

/**
 * En liten sirkel som snurrer. Arver tekstfargen.
 * @param {{ size?: number, label?: string }} props `label` leses opp; uten er den pynt
 *   (da må teksten ved siden av si hva som skjer).
 */
export function Spinner({ size = 20, label, class: className }) {
  return html`
    <svg
      class=${cx('spinner', className)}
      width=${size}
      height=${size}
      viewBox="0 0 24 24"
      fill="none"
      role=${label ? 'img' : undefined}
      aria-label=${label || undefined}
      aria-hidden=${label ? undefined : 'true'}
    >
      <circle class="spinner-track" cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2.5" />
      <path class="spinner-head" d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" />
    </svg>
  `;
}

/** En hel flate som venter: sentrert spinner med tekst under. */
export function Loading({ text = 'Henter …', class: className }) {
  return html`
    <div class=${cx('loading', className)} role="status">
      <${Spinner} size=${24} />
      <span>${text}</span>
    </div>
  `;
}

/**
 * En grå form som holder plassen til innhold som er på vei, så siden ikke hopper når
 * det kommer.
 * @param {{ variant?: 'text'|'block'|'circle', width?: string|number, height?: string|number, lines?: number }} props
 */
export function Skeleton({ variant = 'text', width, height, lines = 1, class: className }) {
  const size = (value) => (typeof value === 'number' ? `${value}px` : value);
  const style = { width: size(width), height: size(height) };
  if (variant === 'text' && lines > 1) {
    return html`
      <span class=${cx('skeleton-lines', className)} aria-hidden="true">
        ${Array.from({ length: lines }, (_, i) => html`<span key=${i} class="skeleton skeleton-text" />`)}
      </span>
    `;
  }
  return html`<span class=${cx('skeleton', `skeleton-${variant}`, className)} style=${style} aria-hidden="true" />`;
}

/**
 * Når det ikke er noe å vise ennå: si det vennlig, og pek på neste steg.
 * @param {{ icon?: string, title: string, text?: string, action?: any, compact?: boolean }} props
 *   `action` er vanligvis en <Button>.
 */
export function EmptyState({ icon, title, text, action, compact = false, class: className, children }) {
  return html`
    <div class=${cx('empty', compact && 'empty-compact', className)}>
      ${icon && html`<div class="empty-icon"><${Icon} name=${icon} size=${compact ? 22 : 28} strokeWidth=${1.5} /></div>`}
      <h2 class="empty-title">${title}</h2>
      ${text && html`<p class="empty-text">${text}</p>`}
      ${children}
      ${action && html`<div class="empty-action">${action}</div>`}
    </div>
  `;
}

const BANNER_ICON = { info: 'info', ok: 'circle-check', warn: 'warning', danger: 'alert', offline: 'wifi-off' };

/**
 * En beskjed som hører til siden (ikke en som forsvinner – det er toast()).
 * @param {{ tone?: 'info'|'ok'|'warn'|'danger', icon?: string, title?: string, action?: any }} props
 */
export function Banner({ tone = 'info', icon, title, action, class: className, children }) {
  return html`
    <div class=${cx('banner', `banner-${tone}`, className)} role=${tone === 'danger' ? 'alert' : 'status'}>
      <${Icon} name=${icon ?? BANNER_ICON[tone] ?? 'info'} size=${20} class="banner-icon" />
      <div class="banner-body">
        ${title && html`<p class="banner-title">${title}</p>`}
        ${children != null && html`<div class="banner-text">${children}</div>`}
      </div>
      ${action && html`<div class="banner-action">${action}</div>`}
    </div>
  `;
}
