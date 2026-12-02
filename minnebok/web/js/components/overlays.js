// Ark, bekreftelser og små beskjeder som kan åpnes fra hvor som helst i koden – også
// utenfor en komponent – og som alle tegnes ett sted: <OverlayHost/> i roten av appen.
// (Preact-utgaven vår har ikke portaler, og dette er uansett ryddigere.)
//
//   const child = await openSheet(EditChildSheet, { child });   // det arket ga til close()
//   if (await confirm({ title: 'Slette minnet?', danger: true })) …
//   toast('Minnet er slettet', { action: { label: 'Angre', onClick: restore } });

import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { createContext, html, useEffect, useReducer } from '../lib/ui.js';
import { Button } from './button.js';
import { Sheet } from './sheet.js';

const TOAST_MS = 4500;
const TOAST_WITH_ACTION_MS = 8000;
const MAX_TOASTS = 3;

let nextId = 1;
let sheets = [];
let toasts = [];
const listeners = new Set();

function emit() {
  for (const listener of [...listeners]) listener();
}

/**
 * Åpner et ark. Komponenten får egenskapene sine pluss `close(result)`, og tegner
 * vanligvis en <Sheet onClose=${() => close()}>.
 * @returns {Promise<any>} det arket ga til close() – undefined når det bare ble lukket
 */
export function openSheet(Component, props = {}) {
  quietToasts();
  return new Promise((resolve) => {
    const id = nextId++;
    const close = (result) => {
      if (!sheets.some((sheet) => sheet.id === id)) return;
      sheets = sheets.filter((sheet) => sheet.id !== id);
      emit();
      resolve(result);
    };
    sheets = [...sheets, { id, Component, props, close, dirty: false }];
    emit();
  });
}

/**
 * Arket som tegnes, for komponentene inni det: GuardedSheet merker det som «skitten»
 * (`dirty`) så lenge noe som er skrevet, ville gått tapt.
 */
export const OverlayContext = createContext(null);

/**
 * Lukker alle åpne ark (f.eks. ved utlogging eller når siden byttes).
 * @param {{ keepDirty?: boolean }} [options] keepDirty: ark med noe ulagret blir stående –
 *   det som er skrevet, skal aldri forsvinne uten at brukeren har sagt ja til det.
 */
export function closeAllSheets({ keepDirty = false } = {}) {
  for (const sheet of [...sheets]) {
    if (keepDirty && sheet.dirty) continue;
    sheet.close(undefined);
  }
}

function ConfirmSheet({ title, text, confirmLabel = 'OK', cancelLabel = 'Avbryt', danger = false, notNow = false, close }) {
  // Ved noe som ikke kan angres står fokus på «Avbryt»: et uheldig trykk på Enter
  // skal ikke slette noe.
  return html`
    <${Sheet}
      title=${title}
      size="sm"
      alert
      onClose=${() => close(notNow ? undefined : false)}
      footer=${html`
        <${Button} variant="ghost" data-autofocus=${danger ? 'true' : undefined} onClick=${() => close(false)}>${cancelLabel}<//>
        <${Button} variant=${danger ? 'danger' : 'primary'} data-autofocus=${danger ? undefined : 'true'} onClick=${() => close(true)}>
          ${confirmLabel}
        <//>
      `}
    >
      ${text && html`<p class="confirm-text">${text}</p>`}
    <//>
  `;
}

/**
 * Spør før noe som ikke kan gjøres om. Navngi knappen etter det som skjer
 * («Slett», «Forlat familien»), ikke «OK».
 * @param {{ title: string, text?: string, confirmLabel?: string, cancelLabel?: string, danger?: boolean }} options
 * @returns {Promise<boolean>}
 */
export function confirm(options) {
  return openSheet(ConfirmSheet, options).then(Boolean);
}

/**
 * Som confirm(), men skiller et svar fra det å gå fra spørsmålet: true (confirmLabel),
 * false (cancelLabel), eller undefined når arket bare ble lukket – Escape, trykk utenfor,
 * krysset, tilbake-knappen eller et bytte av side. Til spørsmål der «ikke nå» ikke er det
 * samme som «nei».
 * @returns {Promise<boolean|undefined>}
 */
export function ask(options) {
  return openSheet(ConfirmSheet, { ...options, notNow: true });
}

/**
 * En kort beskjed nederst på skjermen som går bort av seg selv.
 * @param {string} message
 * @param {{ action?: { label: string, onClick: Function }, tone?: 'neutral'|'ok'|'danger', duration?: number, sticky?: boolean }} [options]
 *   sticky: en advarsel brukeren må få lest – den blir stående når et ark åpnes (se quietToasts)
 * @returns {() => void} fjern beskjeden nå
 */
export function toast(message, { action, tone = 'neutral', duration, sticky = false } = {}) {
  const id = nextId++;
  const dismiss = () => {
    const item = toasts.find((entry) => entry.id === id);
    if (!item) return;
    clearTimeout(item.timer);
    toasts = toasts.filter((entry) => entry.id !== id);
    emit();
  };
  const timer = setTimeout(dismiss, duration ?? (action ? TOAST_WITH_ACTION_MS : TOAST_MS));
  toasts = [...toasts, { id, message, action, tone, sticky, timer, dismiss }];
  // Blir det for mange, må den eldste vike.
  while (toasts.length > MAX_TOASTS) toasts[0].dismiss();
  emit();
  return dismiss;
}

/**
 * Et ark åpnes: beskjeder om det forrige som ble gjort («Navnet er endret»), har sagt sitt
 * og skal ikke ligge over feltene i arket. Beskjeder med en knapp («Angre») får stå, og
 * advarsler som må leses (sticky) – den som skriver flere minner på rad, åpner neste ark
 * med en gang.
 */
export function quietToasts() {
  for (const item of [...toasts]) if (!item.action && !item.sticky) item.dismiss();
}

const TOAST_ICON = { ok: 'circle-check', danger: 'alert' };

/** Tegner alt som er åpent. Skal stå én gang, i <App/>. */
export function OverlayHost() {
  const [, rerender] = useReducer((n) => n + 1, 0);
  useEffect(() => {
    listeners.add(rerender);
    return () => listeners.delete(rerender);
  }, []);

  return html`
    ${sheets.map(
      (sheet) => html`
        <${OverlayContext.Provider} key=${sheet.id} value=${sheet}>
          <${sheet.Component} ...${sheet.props} close=${sheet.close} />
        <//>
      `,
    )}
    <div class="toasts" role="status" aria-live="polite">
      ${toasts.map(
        (item) => html`
          <div key=${item.id} class=${cx('toast', `toast-${item.tone}`)}>
            ${TOAST_ICON[item.tone] && html`<${Icon} name=${TOAST_ICON[item.tone]} size=${18} class="toast-icon" />`}
            <span class="toast-text">${item.message}</span>
            ${item.action &&
            html`
              <button
                type="button"
                class="toast-action"
                onClick=${() => {
                  item.dismiss();
                  item.action.onClick?.();
                }}
              >
                ${item.action.label}
              </button>
            `}
          </div>
        `,
      )}
    </div>
  `;
}
