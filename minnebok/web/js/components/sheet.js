// Et ark som legger seg over siden: nederfra på mobil, som en dialog midt på skjermen
// på større flater. Mens det er åpent er siden bak låst, fokus holdes inne i arket,
// og Escape eller et trykk utenfor lukker det.

import { cx } from '../lib/cx.js';
import { lockPage, trapFocus } from '../lib/focus.js';
import { useUid } from '../lib/hooks.js';
import { html, useEffect, useLayoutEffect, useRef, useState } from '../lib/ui.js';
import { IconButton } from './button.js';

// Må stemme med animasjonen «sheet-out» i components.css.
const LEAVE_MS = 180;

/**
 * @param {object} props
 * @param {string} props.title overskriften (leses opp som dialogens navn)
 * @param {() => void} props.onClose kalles når arket skal bort – etter at det har glidd ut
 * @param {any} [props.footer] knapperad nederst, alltid synlig
 * @param {'sm'|'md'|'lg'} [props.size] bredde på større skjermer
 * @param {boolean} [props.dismissible] false: kan ikke lukkes med Escape/trykk utenfor (mens noe lagres)
 * @param {boolean} [props.alert] en dialog som krever svar (bekreftelser)
 * @param {string} [props.kicker] liten tekst over tittelen
 */
export function Sheet({
  title,
  onClose,
  footer,
  size = 'md',
  dismissible = true,
  alert = false,
  kicker,
  hideTitle = false,
  class: className,
  children,
}) {
  const titleId = useUid('sheet');
  const panelRef = useRef(null);
  const [leaving, setLeaving] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Før første maling: da rekker ikke siden bak å rulle, og fokus er på plass når
  // skjermleseren får øye på dialogen.
  useLayoutEffect(() => {
    const unlock = lockPage();
    const release = trapFocus(panelRef.current);
    return () => {
      // Lås opp først: fokus kan ikke gis tilbake til en knapp i en sperret (inert) side.
      unlock();
      release();
    };
  }, []);

  useEffect(() => {
    if (!leaving) return undefined;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = setTimeout(() => closeRef.current?.(), reduced ? 0 : LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  const requestClose = () => {
    if (dismissible && !leaving) setLeaving(true);
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      // Bare det øverste arket skal lukkes.
      event.stopPropagation();
      requestClose();
    }
  };

  return html`
    <div class=${cx('sheet-layer', leaving && 'is-leaving')} onKeyDown=${onKeyDown}>
      <div class="sheet-scrim" onClick=${requestClose}></div>
      <div
        ref=${panelRef}
        class=${cx('sheet', `sheet-${size}`, className)}
        role=${alert ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby=${titleId}
        tabindex="-1"
      >
        <header class=${cx('sheet-head', hideTitle && 'sheet-head-bare')}>
          <div class="sheet-heading">
            ${kicker && html`<p class="sheet-kicker t-caps">${kicker}</p>`}
            <h2 class=${cx('sheet-title', hideTitle && 'sr-only')} id=${titleId}>${title}</h2>
          </div>
          ${dismissible && html`<${IconButton} icon="x" label="Lukk" class="sheet-close" onClick=${requestClose} />`}
        </header>
        <div class="sheet-body">${children}</div>
        ${footer && html`<footer class="sheet-foot">${footer}</footer>`}
      </div>
    </div>
  `;
}
