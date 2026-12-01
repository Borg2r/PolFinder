// Merket: en åpen bok der sidene til sammen blir et hjerte, med et bokmerke i gull.
// Samme tegning som app-ikonet (icons/icon.svg). Fargene er merkets egne og like i
// lys og mørk drakt.

import { cx } from '../lib/cx.js';
import { html } from '../lib/ui.js';

const PAGES = 'M256 186C231 146 171 133 131 162C90 191 85 256 121 298L256 404L391 298C427 256 422 191 381 162C341 133 281 146 256 186Z';
const COVER = 'M256 214C231 174 171 161 131 190C90 219 85 284 121 326L256 432L391 326C427 284 422 219 381 190C341 161 281 174 256 214Z';
const LINES = 'M226 222C206 202 176 196 152 208M226 256C208 240 180 234 156 244M226 290C212 280 194 275 178 277';
const BOOKMARK = 'M318 148V246L335 231L352 246V154C341 149 329 147 318 148Z';

/** Bokhjertet alene. Pynt – navnet står alltid ved siden av. */
export function BrandMark({ size = 28, class: className }) {
  return html`
    <svg class=${cx('brand-mark', className)} width=${size} height=${size} viewBox="0 0 512 512" aria-hidden="true" focusable="false">
      <rect class="brand-bg" width="512" height="512" rx="116" />
      <g transform="translate(256 256) scale(1.12) translate(-256 -283)">
        <path class="brand-cover" d=${COVER} />
        <path class="brand-pages" d=${PAGES} />
        <path class="brand-spine" d="M256 186V404" fill="none" stroke-width="10" stroke-linecap="round" />
        <path class="brand-lines" d=${LINES} fill="none" stroke-width="7" stroke-linecap="round" />
        <path class="brand-bookmark" d=${BOOKMARK} />
      </g>
    </svg>
  `;
}

/** Merke og navn sammen, slik det står øverst i appen og på innloggingssiden. */
export function Wordmark({ size = 'md', class: className }) {
  return html`
    <span class=${cx('wordmark', `wordmark-${size}`, className)}>
      <${BrandMark} size=${size === 'lg' ? 48 : 28} />
      <span class="wordmark-name">Minnebok</span>
    </span>
  `;
}
