// Tastaturfokus i ark og menyer: hold Tab inne i det som er åpent, og gi fokus
// tilbake dit det var da det lukkes – ellers mister den som ikke bruker mus tråden.

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');

/** Alt i `root` som kan få fokus med Tab, i rekkefølge. */
export function focusableIn(root) {
  if (!root) return [];
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('inert') && !el.closest('[inert]') && el.getClientRects().length > 0,
  );
}

/**
 * Fanger fokus i `root` til den returnerte funksjonen kalles. Da går fokus tilbake
 * til elementet som hadde det fra før.
 * @param {HTMLElement} root
 * @param {{ initial?: HTMLElement | null }} [options] hva som skal få fokus først.
 *   Uten: det første med [autofocus] eller [data-autofocus], ellers selve rammen
 *   (ikke første knapp: en skjermleser skal begynne med overskriften, ikke «Lukk»).
 */
export function trapFocus(root, { initial = null } = {}) {
  const previous = document.activeElement;

  const first = initial ?? root.querySelector('[autofocus], [data-autofocus]');
  // Felt som viser tastatur skal ikke stjele fokus tilbake hvis komponenten selv
  // allerede har satt det (f.eks. i en effekt som kjørte før oss).
  if (!root.contains(document.activeElement) || document.activeElement === document.body) {
    (first ?? root).focus({ preventScroll: true });
  }

  function onKeyDown(event) {
    if (event.key !== 'Tab') return;
    const items = focusableIn(root);
    if (items.length === 0) {
      event.preventDefault();
      root.focus({ preventScroll: true });
      return;
    }
    const head = items[0];
    const tail = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === head || active === root || !root.contains(active))) {
      event.preventDefault();
      tail.focus();
    } else if (!event.shiftKey && (active === tail || !root.contains(active))) {
      event.preventDefault();
      head.focus();
    }
  }

  root.addEventListener('keydown', onKeyDown);
  return () => {
    root.removeEventListener('keydown', onKeyDown);
    // Elementet kan være borte (siden byttet mens arket var åpent).
    if (!(previous instanceof HTMLElement) || !previous.isConnected) return;
    previous.focus({ preventScroll: true });
    // Står det fortsatt i en sperret del av siden (et ark under er ikke lukket ennå, eller
    // låsen slippes etter oss), nekter nettleseren stille. Prøv igjen når den er sluppet –
    // men bare om fokus ikke har funnet et annet sted å være i mellomtiden.
    if (document.activeElement !== previous) {
      requestAnimationFrame(() => {
        const lost = !document.activeElement || document.activeElement === document.body;
        if (lost && previous.isConnected) previous.focus({ preventScroll: true });
      });
    }
  };
}

// ---------- Sperring av siden bak ----------

let locks = 0;

/**
 * Låser siden bak et ark: ingen rulling, og innholdet er utilgjengelig for tastatur
 * og skjermleser. Flere ark kan ligge oppå hverandre; siden slippes når det siste lukkes.
 * @returns {() => void} lås opp
 */
export function lockPage() {
  locks += 1;
  apply();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks = Math.max(0, locks - 1);
    apply();
  };
}

function apply() {
  const locked = locks > 0;
  document.documentElement.classList.toggle('is-locked', locked);
  const shell = document.getElementById('app-shell');
  if (shell) shell.inert = locked;
}
