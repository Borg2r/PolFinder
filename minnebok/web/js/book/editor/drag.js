// Dra og slipp på stor skjerm – som en snarvei, aldri som eneste vei. Alt som kan dras,
// kan også gjøres med trykk og tastatur, og et slipp gir nøyaktig de samme operasjonene.
//
// Pekerhendelser i stedet for HTML-ens dra-og-slipp: den samme koden flytter ting fra
// lista over ubrukte til en plass, bytter to plasser og ordner sider i sidelista, og den
// lar seg styre presist (terskel før et dra begynner, Escape avbryter, et dra blir aldri
// samtidig et klikk).

const THRESHOLD = 6;

/** Et klikk som kommer rett etter et dra, er ikke ment som et klikk. */
function swallowNextClick() {
  const stop = (event) => {
    event.stopPropagation();
    event.preventDefault();
  };
  window.addEventListener('click', stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
}

/**
 * Begynner å følge pekeren fra en pointerdown. Først når den har flyttet seg litt, regnes
 * det som et dra: da kalles `onStart`, så `onMove` for hvert steg, og `onDrop` (eller
 * `onCancel` på Escape) til slutt. En liten kopi (`ghost`) kan følge pekeren.
 *
 * @param {PointerEvent} event
 * @param {object} handlers
 * @param {(x: number, y: number) => void} [handlers.onStart]
 * @param {(x: number, y: number, el: Element|null) => void} [handlers.onMove]
 * @param {(x: number, y: number, el: Element|null) => void} [handlers.onDrop]
 * @param {() => void} [handlers.onCancel]
 * @param {() => HTMLElement|null} [handlers.ghost] lager det som følger pekeren
 * @param {number} [handlers.threshold]
 */
export function trackDrag(event, { onStart, onMove, onDrop, onCancel, ghost, threshold = THRESHOLD }) {
  if (event.button !== 0 || event.pointerType === 'touch') return;
  const startX = event.clientX;
  const startY = event.clientY;
  let dragging = false;
  let ghostEl = null;

  const at = (x, y) => {
    if (ghostEl) ghostEl.hidden = true;
    const el = document.elementFromPoint(x, y);
    if (ghostEl) ghostEl.hidden = false;
    return el;
  };

  const place = (x, y) => {
    if (!ghostEl) return;
    ghostEl.style.transform = `translate(${Math.round(x + 12)}px, ${Math.round(y + 12)}px)`;
  };

  const move = (e) => {
    if (!dragging) {
      if (Math.hypot(e.clientX - startX, e.clientY - startY) < threshold) return;
      dragging = true;
      document.documentElement.classList.add('ed-dragging');
      onStart?.(e.clientX, e.clientY);
      ghostEl = ghost?.() ?? null;
      if (ghostEl) {
        ghostEl.classList.add('ed-ghost');
        document.body.append(ghostEl);
      }
    }
    e.preventDefault();
    place(e.clientX, e.clientY);
    onMove?.(e.clientX, e.clientY, at(e.clientX, e.clientY));
  };

  const finish = (e, cancelled) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', key, true);
    if (!dragging) {
      ghostEl?.remove();
      return;
    }
    // Hva som er under pekeren, finnes før merkene på siden blir trykkbare igjen.
    const target = cancelled ? null : at(e.clientX, e.clientY);
    ghostEl?.remove();
    document.documentElement.classList.remove('ed-dragging');
    swallowNextClick();
    if (cancelled) onCancel?.();
    else onDrop?.(e.clientX, e.clientY, target);
  };
  const up = (e) => finish(e, false);
  const cancel = (e) => finish(e, true);
  const key = (e) => {
    if (e.key !== 'Escape' || !dragging) return;
    e.preventDefault();
    e.stopPropagation();
    finish(e, true);
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', key, true);
}

/** Plassen (side-ID og indeks) under et element på lerretet, eller null. */
export function slotAt(el) {
  // Et byttemerk ligger oppå plassen sin.
  const badge = el?.closest?.('.ed-swap[data-slot]');
  if (badge) el = badge.closest('.ed-page')?.querySelector(`.mb-slot[data-slot="${badge.getAttribute('data-slot')}"]`) ?? null;
  const slot = el?.closest?.('.mb-slot');
  const page = slot?.closest('[data-page-id]');
  if (!slot || !page || !page.closest('.ed-canvas')) return null;
  return { pageId: page.getAttribute('data-page-id'), slot: Number(slot.getAttribute('data-slot')), kind: slot.getAttribute('data-kind') };
}
