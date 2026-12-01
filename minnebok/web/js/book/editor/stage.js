// Én side på lerretet i editoren: den ekte sidetegneren (PageView i 'edit') pluss et lag
// oppå med det som hører til redigeringen og aldri skal på papir – byttemerker (⇄),
// varselmerker og markeringen av hvor noe slippes.
//
// Laget ligger utenfor selve siden med vilje: knapper inne i en plass som selv er en
// knapp, er ugyldig for skjermlesere, og her kan merkene ha faste skjermmål (48 px å
// treffe) uansett hvor mye siden er skalert ned.

import { formatOf, pageSide } from '/shared/book/formats.js';
import { resolveSlot } from '/shared/book/model.js';
import { isBarePage, slotRect, templateOf } from '/shared/book/templates.js';
import { pageAspect, PageView, slotLabel } from '../page-view.js';
import { Icon } from '../../icons.js';
import { html, useMemo } from '../../lib/ui.js';

const BADGE = 48;
const WARN = 26;

/** Plassenes rektangler i skjermpiksler, klippet til siden (utfallende bilder stikker ut). */
export function slotBoxes(doc, index, width) {
  const page = doc.pages[index];
  const template = templateOf(page?.template);
  if (!template) return [];
  const format = formatOf(doc.format);
  const side = pageSide(index, doc.pages.length);
  const height = width * pageAspect(format);
  const k = width / 100;
  const bare = isBarePage(page);
  return template.slots.map((slot, i) => {
    const r = slotRect(template, i, format, side, { bare });
    const left = Math.max(0, r.x * k);
    const top = Math.max(0, r.y * k);
    const right = Math.min(width, (r.x + r.w) * k);
    const bottom = Math.min(height, (r.y + r.h) * k);
    return { kind: slot.kind, left, top, width: right - left, height: bottom - top };
  });
}

const SEVERITY_RANK = { error: 3, warn: 2, info: 1 };

/** Den alvorligste advarselen i en liste, eller null. */
export function worst(list) {
  let best = null;
  for (const w of list ?? []) if (!best || SEVERITY_RANK[w.severity] > SEVERITY_RANK[best.severity]) best = w;
  return best;
}

/**
 * @param {object} props
 * @param {object} props.doc
 * @param {number} props.index
 * @param {object} props.ctx
 * @param {number} props.width
 * @param {boolean} props.editable  false: bare visning (ingen plasser å trykke på, ingen plassholdere)
 * @param {number|null} props.selected valgt plass på denne siden
 * @param {boolean} [props.swapBadges] vis ⇄ på de andre plassene av samme slag
 * @param {(slot: number) => void} [props.onSwap]
 * @param {Map<number, object[]>} [props.warnings] plass → advarsler (lint + tekst som ikke får plass)
 * @param {number|null} [props.drop] plassen noe er i ferd med å slippes på
 * @param {string} [props.label]
 */
export function PageStage({
  doc,
  index,
  ctx,
  width,
  editable,
  selected = null,
  swapBadges = false,
  onSwap,
  warnings,
  drop = null,
  label,
  onSlotClick,
  onSlotKeyDown,
  onFit,
  onPointerDown,
  onWheel,
  current = false,
}) {
  const page = doc.pages[index];
  const height = Math.round(width * pageAspect(doc.format));
  const boxes = useMemo(() => slotBoxes(doc, index, width), [page, doc.format, doc.pages.length, index, width]);
  const template = templateOf(page.template);

  let badges = null;
  if (editable && swapBadges && selected !== null) {
    const kind = template.slots[selected]?.kind;
    if (kind === 'photo' || kind === 'text') {
      badges = boxes.map((box, i) => {
        if (i === selected || box.kind !== kind || box.width < 8 || box.height < 8) return null;
        const resolved = resolveSlot(doc, page, i, ctx);
        const what = slotLabel(template, i, resolved, ctx);
        return html`
          <button
            key=${`swap-${i}`}
            type="button"
            class="ed-swap"
            data-slot=${i}
            aria-label=${`Bytt med ${what.charAt(0).toLowerCase()}${what.slice(1)}`}
            title="Bytt plass"
            style=${{ left: `${box.left + box.width / 2 - BADGE / 2}px`, top: `${box.top + box.height / 2 - BADGE / 2}px` }}
            onClick=${(event) => {
              event.stopPropagation();
              onSwap?.(i);
            }}
          >
            <${Icon} name="arrow-up-down" size=${22} class="ed-swap-icon" />
          </button>
        `;
      });
    }
  }

  const marks = editable && warnings
    ? boxes.map((box, i) => {
        const w = worst(warnings.get(i));
        if (!w || w.severity === 'info') return null;
        return html`
          <span
            key=${`warn-${i}`}
            class="ed-mark"
            data-severity=${w.severity}
            aria-hidden="true"
            style=${{ left: `${box.left + box.width - WARN - 6}px`, top: `${box.top + 6}px` }}
          >
            <${Icon} name=${w.severity === 'error' ? 'alert' : 'warning'} size=${16} />
          </span>
        `;
      })
    : null;

  const dropBox = drop !== null ? boxes[drop] : null;
  // Valgt plass får ringen sin her, over bildet: plassens eget omriss ligger under bildet.
  const selBox = editable && selected !== null ? boxes[selected] : null;

  return html`
    <div
      class="ed-page"
      data-page-id=${page.id}
      data-current=${current ? 'true' : undefined}
      style=${{ width: `${width}px`, height: `${height}px` }}
      onPointerDown=${onPointerDown}
      onWheel=${onWheel}
    >
      <${PageView}
        doc=${doc}
        page=${page}
        index=${index}
        ctx=${ctx}
        mode="edit"
        width=${width}
        selected=${editable ? selected : null}
        placeholders=${editable}
        label=${label}
        onSlotClick=${editable ? onSlotClick : undefined}
        onSlotKeyDown=${editable ? onSlotKeyDown : undefined}
        onFit=${onFit}
      />
      ${(badges || marks || dropBox || selBox) &&
      html`
        <div class="ed-overlay">
          ${selBox &&
          html`<span
            class="ed-sel"
            style=${{ left: `${selBox.left}px`, top: `${selBox.top}px`, width: `${selBox.width}px`, height: `${selBox.height}px` }}
          ></span>`}
          ${marks} ${badges}
          ${dropBox &&
          html`<span
            class="ed-drop"
            style=${{ left: `${dropBox.left}px`, top: `${dropBox.top}px`, width: `${dropBox.width}px`, height: `${dropBox.height}px` }}
          ></span>`}
        </div>
      `}
    </div>
  `;
}
