// Valg mellom noen få ting: brytere på rad (Segmented), brikker (Chip) og
// brikker for barna (ChildChips).

import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { html, useRef } from '../lib/ui.js';
import { activeChildren, useStore } from '../store.js';
import { Avatar } from './avatar.js';
import { useField } from './form.js';

/**
 * To–fire valg der akkurat ett gjelder. Oppfører seg som radioknapper: piltastene
 * flytter valget.
 * @param {{ options: Array<{ value: string, label: string, icon?: string } | string>, value: string, onChange: (value: string) => void, label?: string, block?: boolean, size?: 'sm'|'md' }} props
 */
export function Segmented({ options, value, onChange, label, block = false, size = 'md', class: className }) {
  const field = useField();
  const ref = useRef(null);
  const items = options.map((option) => (typeof option === 'string' ? { value: option, label: option } : option));

  const onKeyDown = (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const index = Math.max(0, items.findIndex((item) => item.value === value));
    const next = items[(index + step + items.length) % items.length];
    onChange?.(next.value);
    // Fokus følger valget, slik radioknapper gjør.
    requestAnimationFrame(() => ref.current?.querySelector('[aria-checked="true"]')?.focus());
  };

  return html`
    <div
      ref=${ref}
      class=${cx('segmented', `segmented-${size}`, block && 'segmented-block', className)}
      role="radiogroup"
      aria-label=${label}
      aria-labelledby=${label ? undefined : field?.labelId}
      onKeyDown=${onKeyDown}
    >
      ${items.map((item) => {
        const checked = item.value === value;
        return html`
          <button
            key=${item.value}
            type="button"
            role="radio"
            class=${cx('segmented-item', checked && 'is-selected')}
            aria-checked=${String(checked)}
            tabindex=${checked || (value == null && item === items[0]) ? 0 : -1}
            onClick=${() => !checked && onChange?.(item.value)}
          >
            ${item.icon && html`<${Icon} name=${item.icon} size=${16} />`}
            <span>${item.label}</span>
          </button>
        `;
      })}
    </div>
  `;
}

/**
 * En brikke: et filter som er av eller på, eller et forslag det går an å trykke på.
 * @param {{ selected?: boolean, onClick?: Function, icon?: string, disabled?: boolean }} props
 *   Gi `selected` (true/false) for av/på-brikker; utelat det for forslag.
 */
export function Chip({ selected, onClick, icon, disabled = false, class: className, children, ...rest }) {
  return html`
    <button
      type="button"
      class=${cx('chip', selected && 'is-selected', className)}
      aria-pressed=${selected === undefined ? undefined : String(Boolean(selected))}
      disabled=${disabled}
      onClick=${onClick}
      ...${rest}
    >
      ${icon && html`<${Icon} name=${icon} size=${16} />`}
      <span class="chip-label">${children}</span>
    </button>
  `;
}

/** Brikker på rad som brytes over flere linjer – eller ruller sidelengs med `scroll`. */
export function ChipRow({ scroll = false, label, class: className, children }) {
  const field = useField();
  return html`
    <div
      class=${cx('chip-row', scroll && 'chip-row-scroll', className)}
      role="group"
      aria-label=${label}
      aria-labelledby=${label ? undefined : field?.labelId}
    >
      ${children}
    </div>
  `;
}

/**
 * Hvem handler minnet om? Én brikke per barn, med barnets farge.
 * @param {{ value: string[], onChange: (ids: string[]) => void, multiple?: boolean, options?: object[], scroll?: boolean, label?: string }} props
 *   `value` er alltid en liste med ID-er (tom = ingen valgt). Med `multiple=false`
 *   kan høyst ett barn være valgt. `options` overstyrer barna fra den åpne familien.
 */
export function ChildChips({ value = [], onChange, multiple = true, options, scroll = false, label = 'Barn', class: className }) {
  // Les fra tilstanden også når `options` er gitt: kroker må kalles likt hver gang.
  const fromStore = useStore(() => activeChildren());
  const list = options ?? fromStore;
  const selected = new Set(value);

  const toggle = (id) => {
    if (multiple) {
      const next = new Set(selected);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      // Behold barnas faste rekkefølge, uansett hvilken som ble trykket først.
      onChange?.(list.filter((child) => next.has(child.id)).map((child) => child.id));
    } else {
      onChange?.(selected.has(id) ? [] : [id]);
    }
  };

  return html`
    <${ChipRow} scroll=${scroll} label=${label} class=${className}>
      ${list.map(
        (child) => html`
          <button
            key=${child.id}
            type="button"
            class=${cx('chip', 'chip-child', selected.has(child.id) && 'is-selected')}
            data-child-color=${child.color ?? 'c1'}
            aria-pressed=${String(selected.has(child.id))}
            onClick=${() => toggle(child.id)}
          >
            <span class="chip-face">
              <${Avatar} child=${child} size=${24} />
              ${selected.has(child.id) && html`<span class="chip-check"><${Icon} name="check" size=${12} strokeWidth=${3} /></span>`}
            </span>
            <span class="chip-label">${child.name}</span>
          </button>
        `,
      )}
    <//>
  `;
}
