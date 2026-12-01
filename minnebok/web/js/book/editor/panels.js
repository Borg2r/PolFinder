// Innholdet i editorens paneler: mal, utsnitt, tekst, hva som vises, boka og
// sideoversikten. Panelene vet ikke hvor de står – på mobil i en skuff nederst, på stor
// skjerm i inspektøren til høyre – og bruker bare handlingene fra controller.js.

import { FORMATS, FORMAT_IDS, formatOf, pageSide } from '/shared/book/formats.js';
import { cropWindow, LIMITS, showOf, ZOOM_STEPS } from '/shared/book/model.js';
import { apply } from '/shared/book/ops.js';
import { templateChoices } from '/shared/book/suggest.js';
import { PICKABLE_TEMPLATES, slotRect, templateOf } from '/shared/book/templates.js';
import { THEMES } from '/shared/book/themes.js';
import { api } from '../../api.js';
import { Button, IconButton } from '../../components/button.js';
import { Field, TextArea, TextInput } from '../../components/form.js';
import { Icon } from '../../icons.js';
import { cx } from '../../lib/cx.js';
import { useUid } from '../../lib/hooks.js';
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from '../../lib/ui.js';
import { PageView } from '../page-view.js';
import { pageName } from '../thumbs.js';
import { withPage } from './controller.js';
import { worst } from './stage.js';

/** Bredden et element har, målt fortløpende. */
export function useWidth(ref) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setWidth(Math.floor(el.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return width;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** «2 bilder flyttes til ubrukte». */
function droppedNote(dropped) {
  const parts = [];
  if (dropped.photos) parts.push(plural(dropped.photos, 'bilde', 'bilder'));
  if (dropped.texts) parts.push(plural(dropped.texts, 'tekst', 'tekster'));
  return parts.length ? `${parts.join(' og ')} flyttes til ubrukte` : '';
}

// ---------- Mal ----------

let blankPages = null;
/** Malene til «Ny side» (lages én gang). */
function blankTemplatePages() {
  if (!blankPages) blankPages = PICKABLE_TEMPLATES.map((template) => ({ template: template.id, name: template.name }));
  return blankPages;
}

const SKETCH_LINES = { text: [72, 86, 58], title: [52], subtitle: [34] };

/**
 * En tom mal som skisse: bildeplasser som flater, tekst som streker. En tom side tegnet
 * som på papir er bare hvit – her skal man se hvordan siden blir.
 */
function TemplateSketch({ template, format, side, width }) {
  const fmt = formatOf(format) ?? FORMATS.sq21;
  const height = Math.round((width * fmt.h) / fmt.w);
  const k = width / 100;
  return html`
    <span class="ed-sketch" style=${{ width: `${width}px`, height: `${height}px` }} aria-hidden="true">
      ${template.slots.map((slot, i) => {
        const r = slotRect(template, i, fmt, side);
        const left = Math.max(0, r.x * k);
        const top = Math.max(0, r.y * k);
        const style = { left: `${left}px`, top: `${top}px`, width: `${Math.min(width, (r.x + r.w) * k) - left}px`, height: `${Math.min(height, (r.y + r.h) * k) - top}px` };
        const lines = slot.kind === 'photo' ? [] : SKETCH_LINES[slot.kind === 'text' ? (slot.size === 'row' ? 'subtitle' : 'text') : slot.role] ?? [];
        return html`
          <span key=${i} class="ed-sketch-slot" data-kind=${slot.kind} data-role=${slot.role} style=${style}>
            ${lines.map((w, j) => html`<i key=${j} class="ed-sketch-line" style=${{ width: `${w}%` }}></i>`)}
          </span>
        `;
      })}
    </span>
  `;
}

/**
 * Malene som ekte sider i miniatyr – med sidens eget innhold satt inn på nytt.
 * @param {{ ed: object, mode?: 'change'|'add', columns?: number }} props
 *   mode 'add': tomme maler for en ny side etter den åpne
 */
export function TemplatePicker({ ed, mode = 'change', columns = 3 }) {
  const ref = useRef(null);
  const width = useWidth(ref);
  const { doc, ctx, index, page } = ed;
  const basePage = mode === 'change' ? ed.templateBase() : null;

  const choices = useMemo(() => {
    if (mode === 'add') return blankTemplatePages();
    const baseDoc = withPage(doc, index, basePage);
    return templateChoices(baseDoc, page.id, ctx).map((choice) => {
      const next = apply(baseDoc, { type: 'setTemplate', pageId: page.id, template: choice.template, photoOrder: choice.photoOrder });
      return { ...choice, page: next.pages[index] };
    });
  }, [mode, basePage, doc.format, ctx, index]);

  const gap = 10;
  const thumb = width > 0 ? Math.floor((width - gap * (columns - 1)) / columns) : 0;
  // Den nye siden havner etter den åpne (før baksiden når man står der).
  const newSide = pageSide(Math.min(index + 1, doc.pages.length - 1), doc.pages.length + 1);

  return html`
    <div ref=${ref} class="ed-tpl-grid" data-columns=${columns} role="list" aria-label=${mode === 'add' ? 'Maler for den nye siden' : 'Maler'}>
      ${thumb > 0 &&
      choices.map((choice) => {
        const current = mode === 'change' && choice.template === page.template;
        const note = mode === 'change' && choice.dropped ? droppedNote(choice.dropped) : '';
        return html`
          <div role="listitem" key=${choice.template} class="ed-tpl-cell">
            <button
              type="button"
              class=${cx('ed-tpl', current && 'is-current')}
              data-template=${choice.template}
              aria-pressed=${mode === 'change' ? String(current) : undefined}
              aria-label=${note ? `${choice.name}. ${note}.` : choice.name}
              onClick=${() => (mode === 'add' ? ed.addPage(choice.template) : ed.pickTemplate(choice))}
            >
              <span class="ed-tpl-thumb">
                ${mode === 'add'
                  ? html`<${TemplateSketch} template=${templateOf(choice.template)} format=${doc.format} side=${newSide} width=${thumb} />`
                  : html`<${PageView} doc=${doc} page=${choice.page} index=${index} ctx=${ctx} mode="thumb" width=${thumb} familyId=${ed.familyId} />`}
                ${current && html`<span class="ed-tpl-check"><${Icon} name="check" size=${14} strokeWidth=${2.5} /></span>`}
              </span>
              <span class="ed-tpl-name">${choice.name}</span>
              ${note && html`<span class="ed-tpl-note">${note}</span>`}
            </button>
          </div>
        `;
      })}
    </div>
  `;
}

// ---------- Utsnitt ----------

/** Fotoboksen på lerretet (uten bildetekst) i layoutpiksler – eller plassen fra malen. */
function photoBox(ed) {
  const { sel, doc } = ed;
  const el = document.querySelector(`.ed-canvas [data-page-id="${sel.pageId}"] .mb-slot[data-slot="${sel.slot}"] .mb-photo__box`);
  if (el && el.offsetWidth > 0) return { w: el.offsetWidth, h: el.offsetHeight };
  const page = doc.pages[sel.index];
  const r = slotRect(templateOf(page.template), sel.slot, formatOf(doc.format), pageSide(sel.index, doc.pages.length));
  return { w: r.w, h: r.h };
}

const zoomLabel = (z) => `${String(Math.round(z * 100) / 100).replace('.', ',')}×`;

/**
 * Hele bildet med et trådkors: trykk (eller dra) på det viktigste, så holdes det synlig.
 * Zoom i faste trinn med − og +, eller glidebryteren. Siden oppdateres mens man holder på.
 */
export function CropPanel({ ed, maxHeight = 220 }) {
  const ref = useRef(null);
  const padRef = useRef(null);
  const width = useWidth(ref);
  const r = ed.selResolved;
  const [box, setBox] = useState(null);
  useLayoutEffect(() => {
    if (ed.sel) setBox(photoBox(ed));
  }, [ed.sel?.pageId, ed.sel?.slot, ed.page, ed.doc.format]);
  if (!r || r.state !== 'ok' || r.kind !== 'photo') return null;

  const { media, crop } = r;
  const aspect = media.width / media.height;
  const padH = Math.max(80, Math.min(maxHeight, width / aspect));
  const padW = Math.min(width, padH * aspect);
  const view = box ? cropWindow(media.width, media.height, box.w, box.h, crop) : null;
  const variant = padW * (devicePixelRatio || 1) > 480 ? 'medium' : 'thumb';
  const zoomIndex = ZOOM_STEPS.findIndex((z) => Math.abs(z - crop.z) < 0.01);

  const setFocus = (event) => {
    const rect = padRef.current.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    ed.setCrop({ x, y, z: crop.z });
  };
  const onPointerDown = (event) => {
    event.preventDefault();
    padRef.current.setPointerCapture?.(event.pointerId);
    padRef.current.focus({ preventScroll: true });
    setFocus(event);
  };
  const onPointerMove = (event) => {
    if (event.buttons === 0 && event.pointerType === 'mouse') return;
    if (!padRef.current.hasPointerCapture?.(event.pointerId)) return;
    setFocus(event);
  };
  const onKeyDown = (event) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!d) return;
    event.preventDefault();
    event.stopPropagation();
    ed.setCrop({ x: crop.x + d[0], y: crop.y + d[1], z: crop.z });
  };
  const zoomTo = (z) => ed.setCrop({ x: crop.x, y: crop.y, z });
  const smaller = [...ZOOM_STEPS].reverse().find((z) => z < crop.z - 0.001);
  const larger = ZOOM_STEPS.find((z) => z > crop.z + 0.001);
  const isDefault = crop.x === 0.5 && crop.y === 0.4 && crop.z === 1;
  const pct = (n) => `${Math.round(n * 1000) / 10}%`;

  return html`
    <div class="ed-crop" ref=${ref}>
      <div class="ed-crop-stage">
        ${width > 0 &&
        html`
          <div
            ref=${padRef}
            class="ed-crop-pad"
            role="group"
            tabindex="0"
            aria-label=${`Det viktigste i bildet: ${Math.round(crop.x * 100)} % fra venstre, ${Math.round(crop.y * 100)} % fra toppen. Trykk eller bruk piltastene for å flytte.`}
            style=${{ width: `${Math.round(padW)}px`, height: `${Math.round(padH)}px` }}
            onPointerDown=${onPointerDown}
            onPointerMove=${onPointerMove}
            onKeyDown=${onKeyDown}
          >
            <img src=${api.mediaUrl(ed.familyId, media.id, variant)} alt="" draggable=${false} />
            ${view &&
            html`<span
              class="ed-crop-window"
              style=${{ left: pct(view.x0), top: pct(view.y0), width: pct(view.x1 - view.x0), height: pct(view.y1 - view.y0) }}
            ></span>`}
            <span class="ed-crop-dot" style=${{ left: pct(crop.x), top: pct(crop.y) }}></span>
          </div>
        `}
      </div>
      <p class="ed-hint">Trykk på det viktigste i bildet. Det holdes alltid synlig, uansett plass og format.</p>
      <div class="ed-zoom">
        <${IconButton} icon="zoom-out" label="Zoom ut" variant="soft" disabled=${!smaller} onClick=${() => smaller && zoomTo(smaller)} />
        <input
          type="range"
          class="ed-range"
          min="1"
          max=${LIMITS.maxZoom}
          step="0.05"
          value=${crop.z}
          aria-label="Zoom"
          aria-valuetext=${zoomLabel(crop.z)}
          onInput=${(event) => zoomTo(Number(event.currentTarget.value))}
        />
        <${IconButton} icon="zoom-in" label="Zoom inn" variant="soft" disabled=${!larger} onClick=${() => larger && zoomTo(larger)} />
        <span class="ed-zoom-value" aria-hidden="true">${zoomIndex >= 0 ? zoomLabel(ZOOM_STEPS[zoomIndex]) : zoomLabel(crop.z)}</span>
      </div>
      <div class="ed-row">
        <${Button} variant="ghost" size="sm" icon="rotate-ccw" disabled=${isDefault} onClick=${() => ed.setCrop(null)}>Tilbakestill<//>
      </div>
    </div>
  `;
}

// ---------- Tekst ----------

const TEXT_LIMIT = { photo: LIMITS.caption, text: LIMITS.text, label: LIMITS.label };

/** Egen tekst for denne plassen – bare i boka; minnet selv endres aldri herfra. */
export function TextPanel({ ed }) {
  const { sel, selItem, selResolved: r } = ed;
  const id = useUid('ed-text');
  const kind = sel?.kind;
  const entry = r?.entry ?? null;
  const original = kind === 'label' ? '' : (entry?.text ?? '');
  const current = kind === 'label' ? (selItem?.text ?? '') : (selItem?.text ?? original);
  const [value, setValue] = useState(current);
  const key = sel ? `${sel.pageId}|${sel.slot}` : '';
  // Ny plass, eller teksten er endret utenfra (angre): vis det som gjelder. Mens man
  // skriver, er det lagrede bare en ryddet utgave av feltet (uten doble mellomrom) –
  // da skal markøren få stå i fred.
  const focused = useRef(false);
  const tidy = (text) => text.replace(/\s+/g, ' ').trim();
  useEffect(() => {
    if (!focused.current || tidy(value) !== tidy(current)) setValue(current);
  }, [key, current]);

  if (!sel || (kind !== 'label' && r?.state === 'stale')) return null;
  if (kind !== 'label' && !selItem) return null;

  const onInput = (event) => {
    const next = event.currentTarget.value;
    setValue(next);
    if (kind === 'label') ed.setText(next);
    else ed.setText(next.trim() === '' || next.trim() === original.trim() ? null : next);
  };
  const overrides = kind !== 'label' && selItem?.text !== undefined;
  const overflow = (ed.overflow.get(sel.pageId) ?? []).includes(sel.slot);
  const label =
    kind === 'label'
      ? templateOf(ed.doc.pages[sel.index].template).slots[sel.slot].role === 'title' ? 'Tittel' : 'Undertittel'
      : kind === 'photo' ? 'Bildetekst' : entry?.type === 'milestone' ? 'Milepælen' : entry?.type === 'quote' ? 'Sitatet' : 'Teksten';
  const common = {
    id,
    value,
    maxLength: TEXT_LIMIT[kind],
    onInput,
    onFocus: () => {
      focused.current = true;
    },
    onBlur: () => {
      focused.current = false;
    },
  };

  return html`
    <div class="ed-text">
      <${Field}
        label=${label}
        hint=${kind === 'label' ? 'Står bare i boka.' : 'Endringen gjelder bare i denne boka. Minnet er som før.'}
      >
        ${kind === 'text' ? html`<${TextArea} autoGrow rows=${3} ...${common} />` : html`<${TextInput} ...${common} />`}
      <//>
      ${kind !== 'photo' &&
      html`
        <p class=${cx('ed-fit', overflow && 'is-overflow')} role="status">
          <${Icon} name=${overflow ? 'warning' : 'circle-check'} size=${16} />
          ${overflow ? 'Teksten får ikke plass. Kort den ned eller velg en mal med større tekstfelt.' : 'Teksten får plass.'}
        </p>
      `}
      ${overrides &&
      html`
        <div class="ed-row">
          <${Button}
            variant="ghost"
            size="sm"
            icon="rotate-ccw"
            onClick=${() => {
              setValue(original);
              ed.setText(null);
            }}
          >
            Tilbakestill til minnet
          <//>
        </div>
      `}
    </div>
  `;
}

// ---------- Vis ----------

function Switch({ label, hint, checked, onChange, disabled }) {
  const id = useUid('ed-switch');
  return html`
    <label class="ed-switch" for=${id}>
      <span class="ed-switch-text">
        <span class="ed-switch-label">${label}</span>
        ${hint && html`<span class="ed-switch-hint">${hint}</span>`}
      </span>
      <input id=${id} type="checkbox" role="switch" checked=${checked} disabled=${disabled} onChange=${(event) => onChange(event.currentTarget.checked)} />
      <span class="ed-switch-track" aria-hidden="true"><span class="ed-switch-thumb"></span></span>
    </label>
  `;
}

/** Dato, alder og bildetekst/notat for denne ene tingen. */
export function ShowPanel({ ed }) {
  const { sel, selItem } = ed;
  if (!sel || !selItem || sel.kind === 'label') return null;
  const show = showOf(ed.doc, selItem);
  const own = selItem.show ?? {};
  const inherits = Object.keys(own).length === 0;
  const book = ed.doc.options.show;
  const hint = (key) => (key in own ? (own[key] === book[key] ? null : 'Annerledes enn resten av boka') : null);
  return html`
    <div class="ed-show">
      <${Switch} label="Dato" hint=${hint('date')} checked=${show.date} onChange=${(on) => ed.setShow({ date: on })} />
      <${Switch} label="Alder" hint=${hint('age')} checked=${show.age} onChange=${(on) => ed.setShow({ age: on })} />
      <${Switch}
        label=${sel.kind === 'photo' ? 'Bildetekst' : 'Notat'}
        hint=${hint('caption')}
        checked=${show.caption}
        onChange=${(on) => ed.setShow({ caption: on })}
      />
      <div class="ed-row">
        <${Button} variant="ghost" size="sm" icon="rotate-ccw" disabled=${inherits} onClick=${() => ed.setShow({ date: null, age: null, caption: null })}>
          Følg bokas innstilling
        <//>
      </div>
    </div>
  `;
}

/** Bokas egne innstillinger: tittel, tema, format, hva som vises, utfall, nytt forslag. */
export function BookPanel({ ed }) {
  const { doc } = ed;
  const [title, setTitle] = useState(doc.title);
  useEffect(() => setTitle(doc.title), [doc.title]);
  const coverDocs = useMemo(() => Object.fromEntries(THEMES.map((t) => [t.id, { ...doc, theme: t.id }])), [doc.pages[0], doc.format, doc.options.show]);
  const odd = doc.pages.length % 2 === 1;
  return html`
    <div class="ed-book">
      <${Field} label="Tittel" hint=${title.trim() === '' ? 'Boka må ha en tittel.' : undefined}>
        <${TextInput}
          value=${title}
          maxLength=${LIMITS.title}
          onInput=${(event) => {
            const value = event.currentTarget.value;
            setTitle(value);
            if (value.trim()) ed.setBook({ title: value.trim() }, 'setBook|title');
          }}
        />
      <//>

      <fieldset class="ed-fieldset">
        <legend class="field-label">Tema</legend>
        <div class="ed-themes">
          ${THEMES.map(
            (theme) => html`
              <label key=${theme.id} class=${cx('ed-theme', doc.theme === theme.id && 'is-selected')}>
                <input type="radio" name="ed-theme" value=${theme.id} checked=${doc.theme === theme.id} onChange=${() => ed.setBook({ theme: theme.id })} />
                <span class="ed-theme-thumb">
                  <${PageView} doc=${coverDocs[theme.id]} page=${doc.pages[0]} index=${0} ctx=${ed.ctx} mode="thumb" width=${84} familyId=${ed.familyId} />
                </span>
                <span class="ed-theme-name">${theme.name}</span>
              </label>
            `,
          )}
        </div>
        ${THEMES.find((t) => t.id === doc.theme)?.note && html`<p class="ed-hint">${THEMES.find((t) => t.id === doc.theme).note}.</p>`}
      </fieldset>

      <fieldset class="ed-fieldset">
        <legend class="field-label">Format</legend>
        <div class="ed-formats">
          ${FORMAT_IDS.map(
            (id) => html`
              <label key=${id} class=${cx('ed-format', doc.format === id && 'is-selected')}>
                <input type="radio" name="ed-format" value=${id} checked=${doc.format === id} onChange=${() => ed.setBook({ format: id })} />
                <span class="ed-format-shape" data-format=${id} aria-hidden="true"></span>
                <span>${FORMATS[id].name}</span>
              </label>
            `,
          )}
        </div>
      </fieldset>

      <fieldset class="ed-fieldset">
        <legend class="field-label">Vis i hele boka</legend>
        <${Switch} label="Dato" checked=${doc.options.show.date} onChange=${(on) => ed.setBook({ options: { show: { date: on } } })} />
        <${Switch} label="Alder" checked=${doc.options.show.age} onChange=${(on) => ed.setBook({ options: { show: { age: on } } })} />
        <${Switch} label="Bildetekster og notater" checked=${doc.options.show.caption} onChange=${(on) => ed.setBook({ options: { show: { caption: on } } })} />
      </fieldset>

      <fieldset class="ed-fieldset">
        <legend class="field-label">Utskrift</legend>
        <${Switch}
          label="Utfall (3 mm)"
          hint="For trykkerier. Hjemme lar du det være av."
          checked=${doc.options.bleed}
          onChange=${(on) => ed.setBook({ options: { bleed: on } })}
        />
        ${odd &&
        html`
          <p class="ed-fit is-overflow">
            <${Icon} name="warning" size=${16} />
            Boka har et oddetall sider. Legg til eller fjern en side før utskrift.
          </p>
        `}
        <div class="ed-row">
          <${Button} variant="secondary" icon="print" href=${`/bok/${ed.bookId}/utskrift`}>Skriv ut<//>
        </div>
      </fieldset>

      <fieldset class="ed-fieldset">
        <legend class="field-label">Nytt forslag</legend>
        <p class="ed-hint">Lager alle sidene på nytt fra minnene, med et nytt utvalg og nye maler. Kan angres.</p>
        <div class="ed-row">
          <${Button} variant="secondary" icon="magic" onClick=${ed.resuggestAll}>Nytt forslag for hele boka<//>
        </div>
      </fieldset>
    </div>
  `;
}

// ---------- Sideoversikten (flytte sider på mobil) ----------

/**
 * Alle sidene i et rutenett. Trykk på en side for å velge den, flytt den ett steg med
 * pilene – eller «Flytt til …» og trykk på siden den skal stå foran.
 */
export function Overview({ ed, onClose }) {
  const ref = useRef(null);
  const width = useWidth(ref);
  const [moveTo, setMoveTo] = useState(false);
  const { doc } = ed;
  const columns = width >= 520 ? 4 : 3;
  const gap = 12;
  const thumb = width > 0 ? Math.floor((width - gap * (columns - 1)) / columns) : 0;
  const fixed = ed.fixed;

  useEffect(() => {
    ref.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'center' });
  }, [width > 0]);

  const onPick = (page, i) => {
    if (ed.readOnly) {
      ed.goTo(i);
      onClose();
      return;
    }
    if (moveTo) {
      if (page.id !== ed.pageId) ed.moveBefore(ed.pageId, page.id);
      setMoveTo(false);
      return;
    }
    ed.goTo(i);
  };

  return html`
    <div class="ed-overview">
      ${moveTo && html`<p class="ed-overview-hint" role="status">Trykk på siden den skal stå foran.</p>`}
      <div ref=${ref} class="ed-overview-grid" data-columns=${columns} role="list" aria-label="Alle sidene">
        ${thumb > 0 &&
        doc.pages.map((page, i) => {
          const w = worst(ed.byPage.get(page.id)?.list);
          const current = page.id === ed.pageId;
          return html`
            <div role="listitem" key=${page.id}>
              <button
                type="button"
                class=${cx('ed-ov-page', current && 'is-current')}
                data-page-id=${page.id}
                aria-current=${current ? 'true' : undefined}
                aria-label=${`${pageName(i, doc.pages.length)}${current ? ', valgt' : ''}`}
                disabled=${moveTo && (i === 0)}
                onClick=${() => onPick(page, i)}
              >
                <${PageView} doc=${doc} page=${page} index=${i} ctx=${ed.ctx} mode="thumb" width=${thumb} familyId=${ed.familyId} />
                <span class="ed-ov-num">
                  ${i === 0 ? 'Forside' : i === doc.pages.length - 1 ? 'Bakside' : i + 1}
                  ${w && w.severity !== 'info' && html`<span class="ed-dot" data-severity=${w.severity} aria-hidden="true"></span>`}
                </span>
              </button>
            </div>
          `;
        })}
      </div>
      <div class="ed-overview-bar">
        ${!ed.readOnly &&
        html`
        <${Button} variant="secondary" icon="arrow-left" disabled=${fixed || ed.index <= 1} onClick=${() => ed.moveBy(-1)}>Tidligere<//>
        <${Button} variant="secondary" iconEnd="arrow-right" disabled=${fixed || ed.index >= doc.pages.length - 2} onClick=${() => ed.moveBy(1)}>Senere<//>
        <${Button} variant=${moveTo ? 'primary' : 'secondary'} icon="move" disabled=${fixed} aria-pressed=${String(moveTo)} onClick=${() => setMoveTo(!moveTo)}>
          ${moveTo ? 'Velg sted' : 'Flytt til …'}
        <//>
        `}
        <${Button} variant="primary" onClick=${onClose}>Ferdig<//>
      </div>
    </div>
  `;
}

/** Varslene for den valgte plassen, i klartekst (merket på siden er bare et symbol). */
export function SlotWarnings({ ed }) {
  if (!ed.sel) return null;
  const list = (ed.byPage.get(ed.sel.pageId)?.slots.get(ed.sel.slot) ?? []).filter((w) => w.code !== 'empty-slot');
  if (list.length === 0) return null;
  return html`
    <ul class="ed-warnings">
      ${list.map(
        (w, i) => html`
          <li key=${`${w.code}-${i}`} data-severity=${w.severity}>
            <${Icon} name=${w.severity === 'error' ? 'alert' : w.severity === 'warn' ? 'warning' : 'info'} size=${16} />
            <span>${w.message}</span>
          </li>
        `,
      )}
    </ul>
  `;
}
