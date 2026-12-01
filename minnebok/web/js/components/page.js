// Rammen rundt en skjerm: overskrift, eventuelle knapper til høyre, og innholdet i
// en kolonne med lik bredde og luft på alle sider.

import { cx } from '../lib/cx.js';
import { html } from '../lib/ui.js';

/**
 * @param {object} props
 * @param {string} [props.title] sidens overskrift (h1)
 * @param {string} [props.kicker] liten tekst over overskriften
 * @param {string} [props.lead] en setning under overskriften
 * @param {any} [props.actions] knapper på linje med overskriften
 * @param {'column'|'wide'|'full'} [props.width] column = 720 px (standard), wide = 1080 px, full = hele bredden
 */
export function Page({ title, kicker, lead, actions, width = 'column', class: className, children }) {
  return html`
    <div class=${cx('page', `page-${width}`, className)}>
      ${(title || actions) &&
      html`
        <header class="page-head">
          <div class="page-heading">
            ${kicker && html`<p class="page-kicker t-caps">${kicker}</p>`}
            ${title && html`<h1 class="page-title">${title}</h1>`}
            ${lead && html`<p class="page-lead">${lead}</p>`}
          </div>
          ${actions && html`<div class="page-actions">${actions}</div>`}
        </header>
      `}
      ${children}
    </div>
  `;
}

/** En navngitt del av en side. */
export function Section({ title, action, class: className, children }) {
  return html`
    <section class=${cx('section', className)}>
      ${(title || action) &&
      html`
        <div class="section-head">
          ${title && html`<h2 class="section-title">${title}</h2>`}
          ${action}
        </div>
      `}
      ${children}
    </section>
  `;
}
