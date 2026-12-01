// Tegner én bokside – den samme komponenten i miniatyrer, i editoren og på utskrift.
//
// Siden legges alltid ut 1600 px bred med font-size 16 px (1em = 1/100 sidebredde) og
// skaleres til visningsstørrelsen med transform: scale(). Da blir linjeskift og
// tekststørrelser identiske på skjerm og papir (layout-A.md §7.1, målt i Chromium):
// skalering via font-size flytter linjeskift, transform gjør det aldri.
//
// Komponenten vet ingenting om redigering. Den tegner, melder fra om tekst som ikke får
// plass, og gir editoren det den trenger for å bygge oppå: trykk og taster på en plass,
// markering av valgt plass, data-attributter (data-slot, data-kind, data-state) og et
// sted å legge egne merker (slotDecor).

import { FORMATS, PAGE_PX, formatOf, pageSide, printScale, sheetMm } from '/shared/book/formats.js';
import { chooseVariant, cropStyle, metaLine, quoteText, resolveSlot } from '/shared/book/model.js';
import { geoOf, isBarePage, slotRect, slotRectMm, templateOf } from '/shared/book/templates.js';
import { formatDate } from '/shared/dates.js';
import { api } from '../api.js';
import { Component, html, useLayoutEffect, useRef, useState } from '../lib/ui.js';
import { store } from '../store.js';
import { bookFontsReady, cachedFit, equalizeCaptions, fitKey, fitSlot, fontsAreReady } from './fit.js';

const EPS = 1e-6;

/** Sidens høyde delt på bredden. */
export function pageAspect(format) {
  const fmt = typeof format === 'string' ? formatOf(format) : format;
  return (fmt ?? FORMATS.sq21).h / (fmt ?? FORMATS.sq21).w;
}

/**
 * Mål og stiler for rammen rundt en side.
 * Skjerm: rammen er `width` px bred og like høy som siden (eller arket på utskrift).
 * Utskrift: rammen er arket i mm (med 3 mm utfall rundt når `bleed`), og siden ligger
 * `inset` inn. På skjermen vises arket i samme form, bare skalert.
 * @returns {{ width: number, height: number, scale: number, style: object }}
 */
export function frameGeometry(format, { mode = 'thumb', width = 160, bleed = false } = {}) {
  const fmt = typeof format === 'string' ? (formatOf(format) ?? FORMATS.sq21) : format;
  const print = mode === 'print';
  const sheet = sheetMm(fmt, print && bleed);
  const layoutW = (PAGE_PX * sheet.w) / fmt.w;
  const layoutH = (PAGE_PX * sheet.h) / fmt.w;
  const scale = width / layoutW;
  const height = layoutH * scale;
  const style = {
    width: `${width}px`,
    height: `${height}px`,
    '--mb-scale': String(scale),
    '--mb-ts': String(fmt.ts),
  };
  if (print) {
    style['--mb-print-scale'] = String(printScale(fmt));
    style['--mb-sheet-w'] = `${sheet.w}mm`;
    style['--mb-sheet-h'] = `${sheet.h}mm`;
    style['--mb-inset'] = `${sheet.inset}mm`;
    style['--mb-inset-screen'] = `${((PAGE_PX * sheet.inset) / fmt.w) * scale}px`;
  }
  return { width, height, scale, style };
}

/**
 * Bare rammen (papiret), uten innhold: til plassholdere mens en side lastes, og til
 * den som vil tegne noe eget i samme mål.
 * @param {{ format: string, theme: string, mode?: string, width: number, side?: string, bleed?: boolean }} props
 */
export function PageFrame({ format, theme, mode = 'thumb', width, side = 'none', bleed = false, class: className, children, ...rest }) {
  const geometry = frameGeometry(format, { mode, width, bleed });
  return html`
    <div
      class=${className ? `mb-frame ${className}` : 'mb-frame'}
      data-mode=${mode}
      data-theme=${theme}
      data-format=${typeof format === 'string' ? format : format.id}
      data-side=${side}
      style=${geometry.style}
      ...${rest}
    >
      ${children}
    </div>
  `;
}

// ---------- Tekst til skjermlesere ----------

const KIND_NAME = { photo: 'Bilde', text: 'Tekst', label: 'Tittel' };
const TYPE_NAME = { quote: 'Sitat', milestone: 'Milepæl', photo: 'Tekst' };

function whoAndWhen(entry, ctx) {
  const names = metaLine(entry, ctx, { age: false, date: false }) || '';
  const date = formatDate(entry.date, 'short');
  return [names, date].filter(Boolean).join(' ');
}

/** «Bilde 2 av 3, Emma 12. mai», «Sitat, Emma 3. mars», «Tittel: Vår», «Tom bildeplass». */
export function slotLabel(template, i, resolved, ctx) {
  const slot = template.slots[i];
  if (resolved.state === 'stale') return resolved.reason === 'unresolved' ? PLACEHOLDER.unresolved : PLACEHOLDER.stale;
  if (slot.kind === 'label') {
    const name = slot.role === 'title' ? 'Tittel' : 'Undertittel';
    return resolved.state === 'ok' ? `${name}: ${resolved.text}` : `${name}, tom`;
  }
  if (resolved.state !== 'ok') return slot.kind === 'photo' ? 'Tom bildeplass' : 'Tom tekstplass';
  if (slot.kind === 'photo') {
    const photos = template.slots.filter((s) => s.kind === 'photo').length;
    const nth = template.slots.slice(0, i + 1).filter((s) => s.kind === 'photo').length;
    const where = photos > 1 ? `Bilde ${nth} av ${photos}` : 'Bilde';
    const who = whoAndWhen(resolved.entry, ctx);
    return who ? `${where}, ${who}` : where;
  }
  const who = whoAndWhen(resolved.entry, ctx);
  return `${TYPE_NAME[resolved.type] ?? KIND_NAME.text}, ${who || resolved.main.slice(0, 60)}`;
}

function photoAlt(entry, ctx) {
  if (entry.text) return entry.text;
  const who = metaLine(entry, ctx, { age: false, date: false });
  const date = formatDate(entry.date, 'long');
  return who ? `Bilde av ${who}, ${date}` : `Bilde fra ${date}`;
}

const PLACEHOLDER = {
  photo: 'Legg til bilde',
  text: 'Legg til tekst',
  title: 'Legg til tittel',
  subtitle: 'Legg til undertittel',
  stale: 'Minnet er slettet',
  // Minnet mangler, men er ikke bekreftet borte (nettet sviktet, eller det er ikke sjekket ennå).
  unresolved: 'Fikk ikke hentet minnet',
};

// ---------- Siden ----------

/**
 * Én bokside.
 *
 * Props:
 *  doc        boka (format, tema, options.show og pages – for sideplassering)
 *  page       siden som skal tegnes (doc.pages[index])
 *  index      sidens plass i boka; avgjør venstre/høyre side (marg mot ryggen)
 *  ctx        makeCtx(minner, barn) – fra useBookData
 *  mode       'thumb' | 'edit' | 'print'
 *  width      synlig bredde i px (på utskrift: forhåndsvisningen av arket på skjermen)
 *  bleed      bare utskrift: arket får 3 mm utfall (standard doc.options.bleed)
 *  count      antall sider (standard doc.pages.length)
 *  side       overstyrer 'left' | 'right' | 'none'
 *  familyId   standard: den åpne familien (bildeadressene)
 *  selected   plassindeksen som er valgt i editoren, eller null
 *  onSlotClick(slot, event, info)   gjør plassene til knapper (bare i 'edit')
 *  onSlotKeyDown(slot, event, info) alle taster på en plass (Enter/mellomrom kaller også onSlotClick)
 *  slotDecor(slot, info)            ekstra innhold inni plassen (merker i editoren); bør være stabil
 *  onFit({ pageId, index, overflow: number[], ready: boolean })  etter hver innpassing når noe endret seg
 *  label      navn på siden for skjermlesere; i miniatyrer uten label er siden pynt
 *  placeholders  false: tomme og foreldede plasser tegnes som på papir også i 'edit'
 *             (bokvisningen for den som bare kan se – bildene velges fortsatt som i editoren)
 *
 * `info` = { slot, kind, state, resolved }.
 */
export class PageView extends Component {
  constructor(props) {
    super(props);
    this.pageEl = null;
    this.lastReport = '';
    this.waitingForFonts = false;
    this.setPageEl = (el) => {
      this.pageEl = el;
    };
  }

  shouldComponentUpdate(next) {
    const p = this.props;
    const ctxChanged = p.ctx !== next.ctx && (p.ctx?.rev !== next.ctx?.rev || !next.ctx?.rev);
    return (
      ctxChanged ||
      p.page !== next.page ||
      p.index !== next.index ||
      (p.count ?? p.doc.pages.length) !== (next.count ?? next.doc.pages.length) ||
      p.side !== next.side ||
      p.doc.format !== next.doc.format ||
      p.doc.theme !== next.doc.theme ||
      p.doc.options?.show !== next.doc.options?.show ||
      p.doc.options?.bleed !== next.doc.options?.bleed ||
      p.mode !== next.mode ||
      p.width !== next.width ||
      p.bleed !== next.bleed ||
      p.selected !== next.selected ||
      p.familyId !== next.familyId ||
      p.label !== next.label ||
      p.placeholders !== next.placeholders ||
      p.slotDecor !== next.slotDecor ||
      Boolean(p.onSlotClick) !== Boolean(next.onSlotClick) ||
      p.class !== next.class
    );
  }

  componentDidMount() {
    this.afterRender();
  }

  componentDidUpdate() {
    this.afterRender();
  }

  componentWillUnmount() {
    this.pageEl = null;
  }

  /** Tilpasser teksten (fra lageret eller målt) og melder fra om det som ikke fikk plass. */
  afterRender() {
    const pageEl = this.pageEl;
    if (!pageEl) return;
    if (!fontsAreReady()) {
      this.report([], false);
      if (!this.waitingForFonts) {
        this.waitingForFonts = true;
        bookFontsReady().then(() => {
          this.waitingForFonts = false;
          this.afterRender();
        });
      }
      return;
    }
    const overflow = [];
    let ready = true;
    // Sitater på samme side (to, tre, fire sitater, milepælslister) skal ha samme
    // størrelse: alle får den minste som trengs. Mindre enn det som passer, passer alltid.
    const groups = new Map();
    for (const el of pageEl.querySelectorAll('[data-fit-key]')) {
      const result = fitSlot(el, { key: el.getAttribute('data-fit-key'), size: el.getAttribute('data-fit-size') });
      if (!result) {
        ready = false;
        continue;
      }
      if (!result.fits) overflow.push(Number(el.getAttribute('data-slot')));
      if (el.classList.contains('mb-text')) {
        const size = el.getAttribute('data-fit-size');
        if (!groups.has(size)) groups.set(size, []);
        groups.get(size).push({ el, fs: result.fs });
      }
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const smallest = Math.min(...list.map((item) => item.fs));
      for (const item of list) if (item.fs > smallest) item.el.style.setProperty('--mb-fs', String(smallest));
    }
    equalizeCaptions(pageEl);
    this.report(overflow, ready);
  }

  report(overflow, ready) {
    const { onFit, page, index } = this.props;
    const signature = `${page.id}|${index}|${overflow.join(',')}|${ready}`;
    if (signature === this.lastReport) return;
    this.lastReport = signature;
    onFit?.({ pageId: page.id, index, overflow, ready });
  }

  slotEvents(i, info) {
    const { mode, onSlotClick } = this.props;
    if (mode !== 'edit' || typeof onSlotClick !== 'function') return {};
    return {
      role: 'button',
      tabindex: 0,
      'aria-pressed': String(this.props.selected === i),
      onClick: (event) => this.props.onSlotClick?.(i, event, info),
      onKeyDown: (event) => {
        this.props.onSlotKeyDown?.(i, event, info);
        if (event.defaultPrevented) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          this.props.onSlotClick?.(i, event, info);
        }
      },
    };
  }

  render() {
    const { doc, page, index = 0, ctx, mode = 'thumb', selected = null, label, slotDecor } = this.props;
    const format = formatOf(doc.format) ?? FORMATS.sq21;
    const count = this.props.count ?? doc.pages.length;
    const side = this.props.side ?? pageSide(index, count);
    const template = templateOf(page?.template) ?? templateOf('blank');
    const familyId = this.props.familyId ?? store.get().familyId;
    const bleed = mode === 'print' && (this.props.bleed ?? Boolean(doc.options?.bleed));
    const width = this.props.width ?? (mode === 'thumb' ? 160 : 480);
    const geometry = frameGeometry(format, { mode, width, bleed });
    const editing = mode === 'edit';
    const dpr = typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1;
    // Forside eller barneside uten bilde: teksten midt på siden (se isBarePage).
    const bare = isBarePage(page);
    const geo = geoOf(template, format, { bare });

    // Bilder som slutter på samme høyde, får like høye bildetekster (se equalizeCaptions).
    const rects = template.slots.map((_, i) => slotRect(template, i, format, side, { bare }));
    const bottoms = new Map();
    template.slots.forEach((slot, i) => {
      if (slot.kind !== 'photo' || slot.box === 'page') return;
      const bottom = Math.round((rects[i].y + rects[i].h) * 10);
      bottoms.set(bottom, (bottoms.get(bottom) ?? 0) + 1);
    });

    // Flere bilder fra samme minne på en side: bildeteksten står bare under det første.
    const captioned = new Set();

    const slots = template.slots.map((slot, i) => {
      const rect = rects[i];
      const [fx, fy] = geo[i];
      const resolved = resolveSlot(doc, page, i, ctx);
      const info = { slot: i, kind: slot.kind, state: resolved.state, resolved };
      const style = { left: `${rect.x}em`, top: `${rect.y}em`, width: `${rect.w}em`, height: `${rect.h}em` };
      const common = {
        key: i,
        'data-slot': i,
        'data-kind': slot.kind,
        'data-state': resolved.state,
        'data-box': slot.box,
        'data-top': fy <= EPS ? 'true' : undefined,
        'data-left': fx <= EPS ? 'true' : undefined,
        'data-selected': editing && selected === i ? 'true' : undefined,
        'aria-label': editing ? slotLabel(template, i, resolved, ctx) : undefined,
        ...this.slotEvents(i, info),
      };
      const decor = editing && slotDecor ? slotDecor(i, info) : null;

      if (resolved.state !== 'ok') {
        if (!editing || this.props.placeholders === false) return html`<div class="mb-slot mb-void" ...${common} style=${style}></div>`;
        const text =
          resolved.state === 'stale'
            ? PLACEHOLDER[resolved.reason === 'unresolved' ? 'unresolved' : 'stale']
            : slot.kind === 'label'
              ? PLACEHOLDER[slot.role]
              : PLACEHOLDER[slot.kind];
        return html`
          <div class="mb-slot mb-ph" ...${common} data-role=${slot.role} style=${style}>
            <span class="mb-ph__label">${text}</span>
            ${decor}
          </div>
        `;
      }

      if (resolved.kind === 'photo') {
        const z = resolved.crop.z;
        let variant = 'thumb';
        if (mode === 'print') {
          const mm = slotRectMm(template, i, format, side);
          variant = chooseVariant('print', resolved.media, { w: mm.w, h: mm.h, z });
        } else if (editing) {
          const k = 16 * geometry.scale;
          variant = chooseVariant('edit', resolved.media, { w: rect.w * k, h: rect.h * k, z, dpr });
        }
        const src = familyId ? api.mediaUrl(familyId, resolved.media.id, variant) : '';
        const row = Math.round((rect.y + rect.h) * 10);
        const strip = slot.box !== 'page';
        const repeat = captioned.has(resolved.entry.id);
        if (strip && (resolved.caption || resolved.meta)) captioned.add(resolved.entry.id);
        const caption = repeat ? '' : resolved.caption;
        const meta = repeat ? '' : resolved.meta;
        return html`
          <div class="mb-slot mb-photo" ...${common} data-row=${strip && bottoms.get(row) > 1 ? row : undefined} style=${style}>
            <div class="mb-photo__box">
              <img
                class="mb-photo__img"
                src=${src}
                alt=${photoAlt(resolved.entry, ctx)}
                loading=${mode === 'print' ? 'eager' : 'lazy'}
                decoding="async"
                draggable=${false}
                data-variant=${variant}
                style=${cropStyle(resolved.crop)}
              />
            </div>
            ${strip &&
            html`
              <div class="mb-cap" data-empty=${caption || meta ? undefined : 'true'}>
                ${caption ? html`<p class="mb-cap__text">${caption}</p>` : null}
                ${meta ? html`<p class="mb-meta">${meta}</p>` : null}
              </div>
            `}
            ${decor}
          </div>
        `;
      }

      if (resolved.kind === 'text') {
        const row = slot.size === 'row';
        const main = resolved.type === 'quote' ? quoteText(resolved.main) : resolved.main;
        let parts;
        let inner;
        if (row) {
          const date = resolved.show.date ? formatDate(resolved.entry.date, 'short') : '';
          const who = metaLine(resolved.entry, ctx, { ...resolved.show, date: false });
          parts = [date, main, who];
          inner = html`
            <div class="mb-text__inner mb-row">
              <p class="mb-row__date">${date}</p>
              <p class="mb-text__main" data-fit-main>${main}</p>
              <p class="mb-row__who">${who}</p>
            </div>
          `;
        } else {
          parts = [main, resolved.note, resolved.meta];
          inner = html`
            <div class="mb-text__inner">
              <p class="mb-text__main" data-fit-main>${main}</p>
              ${resolved.note ? html`<p class="mb-text__note">${resolved.note}</p>` : null}
              ${resolved.meta ? html`<p class="mb-meta">${resolved.meta}</p>` : null}
            </div>
          `;
        }
        const key = fitKey({ theme: doc.theme, format: format.id, size: `${template.id}/${slot.size}`, type: resolved.type, w: rect.w, h: rect.h, parts });
        const fit = cachedFit(key);
        const fitStyle = fit ? { ...style, '--mb-fs': String(fit.fs), ...(fit.fits ? {} : { '--mb-lines': String(fit.lines) }) } : style;
        return html`
          <div
            class="mb-slot mb-text"
            ...${common}
            data-type=${resolved.type}
            data-size=${slot.size}
            data-child=${resolved.childColor ?? undefined}
            data-fit=${fit ? (fit.fits ? 'ok' : 'overflow') : 'pending'}
            data-fit-key=${key}
            data-fit-size=${slot.size}
            style=${fitStyle}
          >
            ${inner}
            ${decor}
          </div>
        `;
      }

      // Etikett: tittel eller undertittel som står i selve siden.
      const key = fitKey({ theme: doc.theme, format: format.id, size: `${template.id}/${slot.role}`, w: rect.w, h: rect.h, parts: [resolved.text] });
      const fit = cachedFit(key);
      const fitStyle = fit ? { ...style, '--mb-fs': String(fit.fs), ...(fit.fits ? {} : { '--mb-lines': String(fit.lines) }) } : style;
      return html`
        <div
          class="mb-slot mb-label"
          ...${common}
          data-role=${slot.role}
          data-fit=${fit ? (fit.fits ? 'ok' : 'overflow') : 'pending'}
          data-fit-key=${key}
          data-fit-size=${slot.role}
          style=${fitStyle}
        >
          <div class="mb-label__inner"><p class="mb-label__text" data-fit-main>${resolved.text}</p></div>
          ${decor}
        </div>
      `;
    });

    const a11y = editing
      ? { role: 'group', 'aria-label': label }
      : label
        ? { role: 'img', 'aria-label': label }
        : { 'aria-hidden': 'true' };

    return html`
      <div
        class=${this.props.class ? `mb-frame ${this.props.class}` : 'mb-frame'}
        data-mode=${mode}
        data-theme=${doc.theme}
        data-format=${format.id}
        data-side=${side}
        data-page-id=${page.id}
        data-index=${index}
        style=${geometry.style}
        ...${a11y}
      >
        <article ref=${this.setPageEl} class="mb-page" data-template=${template.id} data-bare=${bare ? 'true' : undefined}>${slots}</article>
      </div>
    `;
  }
}

/**
 * En side som fyller bredden til forelderen (og, med `contain`, også passer i høyden).
 * Måler med ResizeObserver og gir PageView bredden; alt annet går rett videre.
 * @param {object} props som PageView, pluss `contain` (passe inn i forelderens høyde også)
 */
export function FluidPageView({ contain = false, ...props }) {
  const ref = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setSize({ w: Math.floor(el.clientWidth), h: Math.floor(el.clientHeight) });
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const aspect = pageAspect(props.doc.format);
  const width = contain && size.h > 0 ? Math.min(size.w, Math.floor(size.h / aspect)) : size.w;
  return html`
    <div ref=${ref} class=${contain ? 'mb-fluid mb-fluid-contain' : 'mb-fluid'}>
      ${width > 0 && html`<${PageView} ...${props} width=${width} />`}
    </div>
  `;
}

// ---------- Advarsler fra tegningen ----------

/**
 * Advarslene «text-overflow» i samme form som lint(): én per plass som ikke fikk plass.
 * @param {object} doc
 * @param {Map<string, number[]>} overflowByPage pageId → plassindekser (fra onFit)
 */
export function overflowWarnings(doc, overflowByPage) {
  const out = [];
  doc.pages.forEach((page, index) => {
    for (const slot of overflowByPage?.get(page.id) ?? []) {
      out.push({
        code: 'text-overflow',
        severity: 'warn',
        page: index,
        pageId: page.id,
        slot,
        message: 'Teksten får ikke plass. Kort den ned eller velg en mal med større tekstfelt.',
      });
    }
  });
  return out;
}

/** lint() og text-overflow i én liste: bokas egne først, så side for side. */
export function mergeWarnings(lintList, overflowList) {
  const rank = (w) => (w.page === undefined ? -1 : w.page);
  return [...lintList, ...overflowList].sort((a, b) => rank(a) - rank(b) || (a.slot ?? -1) - (b.slot ?? -1));
}
