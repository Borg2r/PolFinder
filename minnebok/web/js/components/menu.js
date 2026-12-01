// En liten meny som åpnes fra en knapp: «flere valg» på et minne, bytte familie.

import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { useDismiss, useUid } from '../lib/hooks.js';
import { html, useEffect, useLayoutEffect, useRef, useState } from '../lib/ui.js';
import { navigate } from '../router.js';
import { IconButton } from './button.js';

/**
 * @param {object} props
 * @param {Array<{ label: string, icon?: string, onSelect?: Function, href?: string, danger?: boolean, disabled?: boolean, checked?: boolean, hint?: string } | 'separator'>} props.items
 * @param {string} [props.label] navnet på knappen (leses opp)
 * @param {string} [props.icon] ikonet på knappen
 * @param {'start'|'end'} [props.align] hvilken kant av knappen menyen flukter med
 * @param {(props: object, open: boolean) => any} [props.trigger] egen knapp i stedet for
 *   ikonknappen: få `props` og spre dem på knappen din.
 */
export function Menu({ items, label = 'Flere valg', icon = 'more', align = 'end', trigger, class: className }) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState('bottom');
  const rootRef = useRef(null);
  const listRef = useRef(null);
  const menuId = useUid('menu');

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) rootRef.current?.querySelector('[aria-haspopup]')?.focus();
  };
  useDismiss(rootRef, (reason) => close(reason === 'escape'), open);

  // Åpne oppover når det ikke er plass under (nederst på en mobilskjerm).
  useLayoutEffect(() => {
    if (!open || !listRef.current || !rootRef.current) return;
    const anchor = rootRef.current.getBoundingClientRect();
    const height = listRef.current.offsetHeight;
    const below = window.innerHeight - anchor.bottom;
    setPlacement(below < height + 16 && anchor.top > below ? 'top' : 'bottom');
  }, [open]);

  useEffect(() => {
    if (open) listRef.current?.querySelector('[role^="menuitem"]:not([disabled])')?.focus();
  }, [open]);

  const onListKeyDown = (event) => {
    const options = Array.from(listRef.current?.querySelectorAll('[role^="menuitem"]:not([disabled])') ?? []);
    const index = options.indexOf(document.activeElement);
    let next = null;
    if (event.key === 'ArrowDown') next = options[(index + 1) % options.length];
    else if (event.key === 'ArrowUp') next = options[(index - 1 + options.length) % options.length];
    else if (event.key === 'Home') next = options[0];
    else if (event.key === 'End') next = options[options.length - 1];
    else if (event.key === 'Tab') close(false);
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };

  const select = (item) => {
    close();
    if (item.href) navigate(item.href);
    item.onSelect?.();
  };

  const triggerProps = {
    'aria-haspopup': 'menu',
    'aria-expanded': String(open),
    'aria-controls': open ? menuId : undefined,
    onClick: () => setOpen((value) => !value),
  };

  return html`
    <span ref=${rootRef} class=${cx('menu', className)}>
      ${trigger ? trigger(triggerProps, open) : html`<${IconButton} icon=${icon} label=${label} ...${triggerProps} />`}
      ${open &&
      html`
        <div
          ref=${listRef}
          id=${menuId}
          class=${cx('menu-list', `menu-${align}`, `menu-${placement}`)}
          role="menu"
          aria-label=${label}
          onKeyDown=${onListKeyDown}
        >
          ${items.map((item, index) => {
            if (item === 'separator' || item?.separator) return html`<div key=${index} class="menu-sep" role="separator"></div>`;
            const checkable = item.checked !== undefined;
            return html`
              <button
                key=${index}
                type="button"
                role=${checkable ? 'menuitemradio' : 'menuitem'}
                aria-checked=${checkable ? String(Boolean(item.checked)) : undefined}
                class=${cx('menu-item', item.danger && 'is-danger')}
                disabled=${item.disabled}
                tabindex="-1"
                onClick=${() => select(item)}
              >
                ${item.icon && html`<${Icon} name=${item.icon} size=${18} />`}
                <span class="menu-label">
                  ${item.label}
                  ${item.hint && html`<span class="menu-hint">${item.hint}</span>`}
                </span>
                ${item.checked && html`<${Icon} name="check" size=${18} class="menu-check" />`}
              </button>
            `;
          })}
        </div>
      `}
    </span>
  `;
}
