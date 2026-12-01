// Skjemafelt. Field kobler ledetekst, hjelpetekst og feilmelding til feltet inni, så
// den som bruker skjermleser hører alt sammen – uten at hver skjerm må holde styr på ID-er.

import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { useUid } from '../lib/hooks.js';
import { createContext, html, useContext, useLayoutEffect, useRef } from '../lib/ui.js';

const FieldContext = createContext(null);

/** For egne felt som skal stå i en Field: { id, labelId, describedBy, invalid } eller null. */
export function useField() {
  return useContext(FieldContext);
}

/**
 * @param {{ label: string, hint?: string, error?: string|null, optional?: boolean }} props
 *   `error` vises i stedet for `hint` og merker feltet som ugyldig.
 */
export function Field({ label, hint, error, optional = false, class: className, children }) {
  const id = useUid('field');
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = error ? errorId : hint ? hintId : undefined;
  const context = { id, labelId, describedBy, invalid: Boolean(error) };
  return html`
    <div class=${cx('field', error && 'is-invalid', className)}>
      <label class="field-label" id=${labelId} for=${id}>
        ${label}${optional && html`<span class="field-optional"> – valgfritt</span>`}
      </label>
      <${FieldContext.Provider} value=${context}>${children}<//>
      ${error
        ? html`<p class="field-error" id=${errorId} role="alert"><${Icon} name="alert" size=${16} />${error}</p>`
        : hint && html`<p class="field-hint" id=${hintId}>${hint}</p>`}
    </div>
  `;
}

function fieldProps(field, { id, invalid }) {
  return {
    id: id ?? field?.id,
    'aria-describedby': field?.describedBy,
    'aria-invalid': invalid || field?.invalid ? 'true' : undefined,
  };
}

/**
 * Et tekstfelt på én linje. Tar alt en <input> tar (type, inputmode, autocomplete …).
 * @param {{ value?: string, onInput?: Function, icon?: string, inputRef?: object, invalid?: boolean }} props
 */
export function TextInput({ type = 'text', icon, inputRef, invalid, id, class: className, ...rest }) {
  const field = useField();
  const input = html`
    <input
      ref=${inputRef}
      type=${type}
      class=${cx('input', icon && 'input-with-icon', !icon && className)}
      ...${fieldProps(field, { id, invalid })}
      ...${rest}
    />
  `;
  if (!icon) return input;
  return html`<span class=${cx('input-wrap', className)}><${Icon} name=${icon} size=${18} class="input-icon" />${input}</span>`;
}

/**
 * Et tekstfelt på flere linjer.
 * @param {{ value?: string, autoGrow?: boolean, rows?: number, inputRef?: object }} props
 *   `autoGrow`: feltet vokser med teksten i stedet for å få rullefelt.
 */
export function TextArea({ autoGrow = false, rows = 3, inputRef, invalid, id, class: className, value, ...rest }) {
  const field = useField();
  const ownRef = useRef(null);
  const ref = inputRef ?? ownRef;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!autoGrow || !el) return;
    // Nullstill først, ellers krymper feltet aldri når tekst slettes.
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`;
  }, [autoGrow, value, ref]);

  return html`
    <textarea
      ref=${ref}
      class=${cx('input', 'textarea', autoGrow && 'textarea-grow', className)}
      rows=${rows}
      value=${value}
      ...${fieldProps(field, { id, invalid })}
      ...${rest}
    />
  `;
}

/**
 * Nedtrekksliste. Nettleserens egen, så den virker med tastatur og på mobil som ventet.
 * @param {{ value?: string, onChange?: Function, options?: Array<{ value: string, label: string, disabled?: boolean } | string> }} props
 */
export function Select({ options, value, invalid, id, class: className, children, ...rest }) {
  const field = useField();
  return html`
    <span class=${cx('select', className)}>
      <select class="input select-input" value=${value} ...${fieldProps(field, { id, invalid })} ...${rest}>
        ${options
          ? options.map((option) => {
              const item = typeof option === 'string' ? { value: option, label: option } : option;
              return html`<option key=${item.value} value=${item.value} disabled=${item.disabled} selected=${item.value === value}>
                ${item.label}
              </option>`;
            })
          : children}
      </select>
      <${Icon} name="chevron-down" size=${18} class="select-chevron" />
    </span>
  `;
}
