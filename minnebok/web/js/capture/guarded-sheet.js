// Et ark som passer på det brukeren har skrevet. Så lenge skjemaet er urørt, lukkes
// det som alle andre ark (kryss, Escape, trykk utenfor). Er det skrevet noe, gjør et
// uheldig trykk utenfor ingenting, og kryss eller Escape spør først.
//
// Sheet fra verktøykassa kan bare være «lukkbart» eller ikke. Vi slår derfor av dens
// egen lukking når det finnes noe å miste, og tegner vårt eget kryss på samme sted.

import { IconButton } from '../components/button.js';
import { confirm } from '../components/overlays.js';
import { Sheet } from '../components/sheet.js';
import { cx } from '../lib/cx.js';
import { html, useEffect, useRef } from '../lib/ui.js';

/**
 * @param {object} props
 * @param {string} props.title
 * @param {boolean} props.dirty finnes det noe som går tapt om arket lukkes?
 * @param {boolean} [props.busy] noe lagres: arket kan ikke lukkes nå
 * @param {(reason?: 'discard') => void} props.onClose kalles uten grunn når arket selv har glidd ut,
 *   og med 'discard' når brukeren svarte ja til å forkaste – da er arket fortsatt framme.
 * @param {{ title: string, text?: string, confirmLabel?: string, cancelLabel?: string }} [props.discard] spørsmålet som stilles
 * @param {boolean} [props.hideTitle] tittelen leses opp, men vises ikke
 */
export function GuardedSheet({ title, kicker, dirty, busy = false, onClose, discard, footer, size, hideTitle = false, class: className, children }) {
  const rootRef = useRef(null);
  const asking = useRef(false);
  const guarded = dirty && !busy;

  const ask = async () => {
    if (asking.current) return;
    asking.current = true;
    const ok = await confirm({
      title: 'Forkaste det du har skrevet?',
      text: 'Det er ikke lagret ennå.',
      confirmLabel: 'Forkast',
      cancelLabel: 'Fortsett å skrive',
      danger: true,
      ...discard,
    });
    asking.current = false;
    if (ok) onClose('discard');
  };
  const askRef = useRef(ask);
  askRef.current = ask;

  useEffect(() => {
    if (!guarded) return undefined;
    // I innfangingsfasen: Sheet stopper Escape før den når dokumentet på vanlig vis.
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const sheet = rootRef.current?.closest('.sheet');
      // Ligger et annet ark oppå (selve spørsmålet), er det dét Escape gjelder.
      if (!sheet || !sheet.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      askRef.current();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [guarded]);

  return html`
    <${Sheet}
      title=${title}
      kicker=${kicker}
      size=${size}
      hideTitle=${hideTitle}
      dismissible=${!dirty && !busy}
      onClose=${() => onClose()}
      footer=${footer}
      class=${cx('cap-sheet', guarded && 'is-guarded', className)}
    >
      <div ref=${rootRef} class="cap-guard">
        ${guarded && html`<${IconButton} icon="x" label="Lukk" class="cap-close" onClick=${ask} />`}
        ${children}
      </div>
    <//>
  `;
}
