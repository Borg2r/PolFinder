// Editoren på stor skjerm: sidelista i oppslag til venstre, oppslaget man står i på
// midten, og til høyre en inspektør med det mobilen har i handlingslinja og panelene –
// her hele tiden synlig. Dra og slipp, hjulet og hurtigtastene er snarveier oppå det
// samme; alt kan også gjøres med trykk og tastatur.

import { formatOf } from '/shared/book/formats.js';
import { cropOf, pageIndex } from '/shared/book/model.js';
import { templateOf } from '/shared/book/templates.js';
import { pageAspect, PageView } from '../page-view.js';
import { pageName, spreadsOf } from '../thumbs.js';
import { Button } from '../../components/button.js';
import { Segmented } from '../../components/choice.js';
import { Icon } from '../../icons.js';
import { cx } from '../../lib/cx.js';
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from '../../lib/ui.js';
import { Banners, EditorTop, pageHeading, selectionLabel } from './chrome.js';
import { useShortcuts } from './controller.js';
import { slotAt, trackDrag } from './drag.js';
import { BookPanel, CropPanel, ShowPanel, SlotWarnings, TemplatePicker, TextPanel } from './panels.js';
import { PageStage, worst } from './stage.js';
import { Tray } from './tray.js';

const spreadOf = (spreads, index) => spreads.find((pair) => pair.includes(index)) ?? [index];

// ---------- Sidelista ----------

function Strip({ ed }) {
  const listRef = useRef(null);
  const [drop, setDrop] = useState(null);
  const { doc } = ed;
  const spreads = useMemo(() => spreadsOf(doc.pages.length), [doc.pages.length]);
  const thumb = doc.format === 'a4l' ? 84 : 76;
  const height = Math.round(thumb * pageAspect(doc.format));

  useEffect(() => {
    const here = listRef.current?.querySelector('[aria-current="page"]');
    here?.scrollIntoView({ block: 'nearest' });
    // Flyttet med piltastene: fokus følger siden som nå er valgt.
    if (listRef.current?.contains(document.activeElement) && document.activeElement !== here) here?.focus({ preventScroll: true });
  }, [ed.index]);

  // Sidelista er ett stopp for Tab (bare siden som er valgt, kan få fokus); piltastene,
  // Home og End blar. Ellers måtte tastaturet gjennom hver eneste side for å nå oppslaget.
  const onKeyDown = (event) => {
    const last = doc.pages.length - 1;
    const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
    let to = null;
    if (step) to = Math.max(0, Math.min(last, ed.index + step));
    else if (event.key === 'Home') to = 0;
    else if (event.key === 'End') to = last;
    if (to === null) return;
    event.preventDefault();
    if (to !== ed.index) ed.goTo(to);
  };

  const startDrag = (event, page, i) => {
    if (ed.readOnly || i === 0 || i === doc.pages.length - 1) return;
    const source = event.currentTarget;
    trackDrag(event, {
      ghost: () => {
        const el = source.cloneNode(true);
        el.style.width = `${source.offsetWidth}px`;
        return el;
      },
      onMove: (x, y, el) => {
        const target = el?.closest?.('.ed-strip-page');
        if (!target) return setDrop(null);
        const rect = target.getBoundingClientRect();
        setDrop({ id: target.getAttribute('data-page-id'), after: x > rect.left + rect.width / 2 });
      },
      onDrop: (x, y, el) => {
        const target = el?.closest?.('.ed-strip-page');
        setDrop(null);
        if (!target) return;
        const id = target.getAttribute('data-page-id');
        const rect = target.getBoundingClientRect();
        const after = x > rect.left + rect.width / 2;
        const to = pageIndex(ed.doc, id);
        const from = pageIndex(ed.doc, page.id);
        if (to < 0 || id === page.id) return;
        let toIndex = after ? to + 1 : to;
        if (from < toIndex) toIndex -= 1;
        ed.movePage(page.id, toIndex);
        ed.goTo(page.id);
      },
      onCancel: () => setDrop(null),
    });
  };

  return html`
    <nav class="ed-strip" aria-label="Sidene i boka">
      <ol class="ed-strip-list" ref=${listRef} onKeyDown=${onKeyDown}>
        ${spreads.map((pair) => {
          const current = pair.includes(ed.index);
          const single = pair.length === 1;
          const side = single ? (pair[0] === 0 ? 'right' : 'left') : 'both';
          return html`
            <li key=${doc.pages[pair[0]].id} class=${cx('ed-strip-spread', current && 'is-current')} data-side=${side}>
              ${pair.map((i) => {
                const page = doc.pages[i];
                const w = worst(ed.byPage.get(page.id)?.list);
                const here = i === ed.index;
                return html`
                  <button
                    key=${page.id}
                    type="button"
                    class=${cx('ed-strip-page', here && 'is-here', drop?.id === page.id && (drop.after ? 'is-drop-after' : 'is-drop-before'))}
                    data-page-id=${page.id}
                    tabindex=${here ? '0' : '-1'}
                    aria-current=${here ? 'page' : undefined}
                    aria-label=${`${pageName(i, doc.pages.length)}${w && w.severity !== 'info' ? ', har noe å se på' : ''}`}
                    onPointerDown=${(event) => startDrag(event, page, i)}
                    onClick=${() => ed.goTo(i)}
                  >
                    <span class="ed-strip-thumb" style=${{ width: `${thumb}px`, height: `${height}px` }}>
                      <${PageView} doc=${doc} page=${page} index=${i} ctx=${ed.ctx} mode="thumb" width=${thumb} familyId=${ed.familyId} />
                    </span>
                    <span class="ed-strip-num">
                      ${i === 0 ? 'Forside' : i === doc.pages.length - 1 ? 'Bakside' : i + 1}
                      ${w && w.severity !== 'info' && html`<span class="ed-dot" data-severity=${w.severity} aria-hidden="true"></span>`}
                    </span>
                  </button>
                `;
              })}
            </li>
          `;
        })}
      </ol>
    </nav>
  `;
}

// ---------- Oppslaget ----------

/** Dra inne i et valgt bilde flytter det viktigste; hjulet zoomer. Dra en annen plass for å bytte. */
function usePointerTools(ed) {
  const onPointerDown = (event, pageId) => {
    if (ed.readOnly) return;
    const slotEl = event.target.closest('.mb-slot');
    if (!slotEl || event.target.closest('.ed-swap')) return;
    const slot = Number(slotEl.getAttribute('data-slot'));
    const kind = slotEl.getAttribute('data-kind');
    const state = slotEl.getAttribute('data-state');
    if (state !== 'ok' || kind === 'label') return;
    const selected = ed.sel && ed.sel.pageId === pageId && ed.sel.slot === slot;

    if (selected && kind === 'photo' && ed.selResolved?.state === 'ok') {
      // Flytt det viktigste: punktet under pekeren følger pekeren (se layout-A §7.2).
      const box = slotEl.querySelector('.mb-photo__box').getBoundingClientRect();
      const { media } = ed.selResolved;
      const start = cropOf(ed.selItem);
      const s = Math.max(box.width / media.width, box.height / media.height);
      const spanX = media.width * s * start.z - box.width;
      const spanY = media.height * s * start.z - box.height;
      const x0 = event.clientX;
      const y0 = event.clientY;
      event.preventDefault();
      trackDrag(event, {
        threshold: 2,
        onMove: (x, y) => {
          ed.setCrop({
            x: spanX > 0.5 ? start.x - (x - x0) / spanX : start.x,
            y: spanY > 0.5 ? start.y - (y - y0) / spanY : start.y,
            z: start.z,
          });
        },
      });
      return;
    }

    // Bytt plass med en annen av samme slag (også på nabosiden).
    const img = slotEl.querySelector('img');
    trackDrag(event, {
      ghost: () => {
        const el = document.createElement('div');
        el.className = 'ed-ghost-slot';
        if (img) {
          const copy = img.cloneNode();
          copy.removeAttribute('style');
          el.append(copy);
        } else {
          el.textContent = slotEl.textContent.trim().slice(0, 60);
        }
        return el;
      },
      onMove: (x, y, el) => {
        const at = slotAt(el);
        ed.setDrop(at && at.kind === kind && !(at.pageId === pageId && at.slot === slot) ? at : null);
      },
      onDrop: (x, y, el) => {
        const at = slotAt(el);
        ed.setDrop(null);
        if (!at || at.kind !== kind || (at.pageId === pageId && at.slot === slot)) return;
        if (ed.run({ type: 'swapItems', a: { pageId, slot }, b: { pageId: at.pageId, slot: at.slot } }, { message: 'Byttet' })) {
          ed.setUi({ pageId: at.pageId, sel: { pageId: at.pageId, slot: at.slot }, swap: false });
        }
      },
      onCancel: () => ed.setDrop(null),
    });
  };

  const onWheel = (event, pageId) => {
    if (ed.readOnly || !ed.sel || ed.sel.pageId !== pageId || ed.sel.kind !== 'photo' || ed.selResolved?.state !== 'ok') return;
    const slotEl = event.target.closest('.mb-slot');
    if (!slotEl || Number(slotEl.getAttribute('data-slot')) !== ed.sel.slot) return;
    event.preventDefault();
    const crop = cropOf(ed.selItem);
    const z = Math.min(4, Math.max(1, crop.z * Math.exp(-event.deltaY * 0.0015)));
    ed.setCrop({ x: crop.x, y: crop.y, z });
  };

  return { onPointerDown, onWheel };
}

function Spread({ ed }) {
  const ref = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const tools = usePointerTools(ed);

  const spreads = spreadsOf(ed.count);
  const pair = spreadOf(spreads, ed.index);
  const at = spreads.indexOf(pair);
  const aspect = pageAspect(ed.doc.format);
  const labelH = 34;
  const width = Math.max(0, Math.floor(Math.min((size.w - 48) / 2, (size.h - labelH - 32) / aspect)));
  const single = pair.length === 1;
  const side = single ? (pair[0] === 0 ? 'right' : 'left') : 'both';

  const onClick = (event) => {
    if (event.target.closest('.mb-slot, button, a')) return;
    const pageEl = event.target.closest('[data-page-id]');
    if (pageEl) {
      ed.goTo(pageEl.getAttribute('data-page-id'));
      if (ed.sel) ed.deselect();
      return;
    }
    if (ed.swap) ed.setUi({ swap: false });
    else if (ed.sel) ed.deselect();
  };

  const first = pair[0] + 1;
  const range = pair[0] === 0 ? 'Forsiden' : pair[0] === ed.count - 1 ? 'Baksiden' : single ? `Side ${first}` : `Side ${first}–${first + 1}`;

  return html`
    <div class="ed-spread-wrap">
      <div class="ed-spread ed-canvas" ref=${ref} data-side=${side} data-swap=${ed.swap ? ed.sel.kind : undefined} onClick=${onClick}>
        ${width > 0 &&
        html`
          <div class="ed-spread-pages">
            ${side === 'right' && html`<span class="ed-spread-gap" style=${{ width: `${width}px` }}></span>`}
            ${pair.map((i) => {
              const page = ed.doc.pages[i];
              const selected = ed.sel && ed.sel.pageId === page.id ? ed.sel.slot : null;
              return html`
                <figure key=${page.id} class=${cx('ed-spread-page', i === ed.index && 'is-here')}>
                  <${PageStage}
                    doc=${ed.doc}
                    index=${i}
                    ctx=${ed.ctx}
                    width=${width}
                    editable=${!ed.readOnly}
                    selected=${selected}
                    swapBadges=${!ed.swap}
                    onSwap=${(slot) => ed.swapWith({ pageId: page.id, slot })}
                    warnings=${ed.byPage.get(page.id)?.slots}
                    drop=${ed.drop && ed.drop.pageId === page.id ? ed.drop.slot : null}
                    label=${pageName(i, ed.count)}
                    current=${i === ed.index}
                    onSlotClick=${(slot, event, info) => ed.slotClick(page.id, slot, info)}
                    onSlotKeyDown=${(slot, event) => ed.slotKey(page.id, slot, event)}
                    onFit=${ed.onFit}
                    onPointerDown=${(event) => tools.onPointerDown(event, page.id)}
                    onWheel=${(event) => tools.onWheel(event, page.id)}
                  />
                  <figcaption class="ed-spread-label">
                    <button type="button" class="ed-spread-name" aria-pressed=${String(i === ed.index)} onClick=${() => ed.goTo(i)}>
                      ${i === 0 ? 'Forsiden' : i === ed.count - 1 ? 'Baksiden' : `Side ${i + 1}`}
                    </button>
                  </figcaption>
                </figure>
              `;
            })}
            ${side === 'left' && html`<span class="ed-spread-gap" style=${{ width: `${width}px` }}></span>`}
          </div>
        `}
      </div>
      <div class="ed-spread-nav">
        <${Button} variant="ghost" icon="chevron-left" disabled=${at <= 0} onClick=${() => ed.goTo(spreads[at - 1][0])}>Forrige<//>
        <span class="ed-spread-where" aria-live="polite">${range} <span class="ed-muted">av ${ed.count}</span></span>
        <${Button} variant="ghost" iconEnd="chevron-right" disabled=${at >= spreads.length - 1} onClick=${() => ed.goTo(spreads[at + 1][0])}>Neste<//>
      </div>
    </div>
  `;
}

// ---------- Inspektøren ----------

function Section({ title, sub, children, class: className }) {
  return html`
    <section class=${cx('ed-section', className)}>
      ${title && html`<h2 class="ed-section-title">${title}</h2>`}
      ${sub && html`<p class="ed-section-sub">${sub}</p>`}
      ${children}
    </section>
  `;
}

function SlotSection({ ed }) {
  const { sel, selResolved: r } = ed;
  if (!sel || !r) return null;
  const ok = r.state === 'ok';
  if (r.state === 'stale' && r.reason === 'unresolved') {
    return html`
      <${Section} title="Fikk ikke hentet minnet" class="ed-slot-section">
        <p class="ed-hint">Minnet er ikke slettet, men det kunne ikke hentes nå. Sjekk at du er på nett, så kommer det tilbake.</p>
      <//>
    `;
  }
  if (r.state === 'stale') {
    return html`
      <${Section} title="Minnet er slettet" class="ed-slot-section">
        <p class="ed-hint">Minnet eller bildet finnes ikke lenger. Plassen blir blank i boka.</p>
        <div class="ed-row"><${Button} variant="danger" icon="trash" onClick=${ed.clearSelected}>Fjern<//></div>
      <//>
    `;
  }
  if (r.state === 'empty' && sel.kind !== 'label') {
    return html`
      <${Section} title=${sel.kind === 'photo' ? 'Tom bildeplass' : 'Tom tekstplass'} class="ed-slot-section">
        <p class="ed-hint">Velg et minne fra «Ubrukte» – eller dra det hit.</p>
        <div class="ed-row"><${Button} variant="primary" icon="image-plus" onClick=${() => ed.setTab('tray')}>Velg minne<//></div>
      <//>
    `;
  }
  return html`
    <${Section} title=${selectionLabel(ed)} class="ed-slot-section">
      <${SlotWarnings} ed=${ed} />
      ${sel.kind !== 'label' &&
      html`
        <div class="ed-row">
          <${Button} size="sm" icon="arrow-up-down" class="ed-swap-btn" onClick=${ed.startSwap}>Bytt<//>
          <${Button} size="sm" variant="ghost" icon="trash" onClick=${ed.clearSelected}>Fjern<//>
          <${Button} size="sm" variant="ghost" class="ed-row-end" onClick=${ed.deselect}>Ferdig<//>
        </div>
      `}
      ${sel.kind === 'photo' && ok && html`<h3 class="ed-sub">Beskjær</h3><${CropPanel} ed=${ed} maxHeight=${190} />`}
      <${TextPanel} ed=${ed} />
      ${sel.kind !== 'label' && ok && html`<h3 class="ed-sub">Vis</h3><${ShowPanel} ed=${ed} />`}
    <//>
  `;
}

function PageSection({ ed }) {
  const [adding, setAdding] = useState(false);
  useEffect(() => setAdding(false), [ed.pageId]);
  const pageWarnings = (ed.byPage.get(ed.pageId)?.list ?? []).filter((w) => w.slot === undefined);
  const template = templateOf(ed.page.template);
  return html`
    <${Section} title=${pageHeading(ed)} class="ed-page-section">
      ${pageWarnings.map((w) => html`<p key=${w.code} class="ed-fit is-overflow"><${Icon} name="info" size=${16} />${w.message}</p>`)}
      ${ed.fixed
        ? html`
            <p class="ed-hint">
              ${ed.index === 0 ? 'Forsiden' : 'Baksiden'} har fast plass og mal. Trykk på bildet eller teksten for å endre dem, eller dra inn et
              bilde fra «Ubrukte».
            </p>
            <div class="ed-row">
              <${Button} size="sm" variant="ghost" icon="plus" aria-expanded=${String(adding)} onClick=${() => setAdding(!adding)}>
                ${ed.index === 0 ? 'Ny side etter forsiden' : 'Ny side før baksiden'}
              <//>
            </div>
          `
        : html`
            <div class="ed-row">
              <${Button} size="sm" icon="magic" disabled=${!ed.suggestion} onClick=${ed.nextSuggestion}>Nytt forslag<//>
              <${Button} size="sm" icon="shuffle" disabled=${!ed.canShuffle} onClick=${ed.shuffle}>Stokk om<//>
            </div>
            <div class="ed-row">
              <${Button} size="sm" variant="ghost" icon="plus" aria-expanded=${String(adding)} onClick=${() => setAdding(!adding)}>Ny side<//>
              <${Button} size="sm" variant="ghost" icon="copy" onClick=${ed.duplicatePage}>Dupliser<//>
              <${Button} size="sm" variant="ghost" icon="trash" onClick=${ed.deletePage}>Slett<//>
            </div>
            <div class="ed-row">
              <${Button} size="sm" variant="ghost" icon="arrow-up" disabled=${ed.index <= 1} onClick=${() => ed.moveBy(-1)} title="Alt+pil opp">Tidligere<//>
              <${Button} size="sm" variant="ghost" icon="arrow-down" disabled=${ed.index >= ed.count - 2} onClick=${() => ed.moveBy(1)} title="Alt+pil ned">
                Senere
              <//>
            </div>
          `}
      ${adding &&
      html`
        <h3 class="ed-sub">${ed.index >= ed.count - 1 ? 'Ny side før baksiden' : 'Ny side etter denne'}</h3>
        <${TemplatePicker} ed=${ed} mode="add" />
      `}
      ${!ed.fixed &&
      html`
        <h3 class="ed-sub">Mal <span class="ed-muted">· ${template?.name}</span></h3>
        <${TemplatePicker} ed=${ed} />
      `}
    <//>
  `;
}

function Inspector({ ed }) {
  return html`
    <aside class="ed-inspector" aria-label="Verktøy">
      <div class="ed-tabs">
        <${Segmented}
          block
          size="sm"
          label="Verktøy"
          value=${ed.tab}
          onChange=${ed.setTab}
          options=${[
            { value: 'edit', label: 'Rediger' },
            { value: 'tray', label: 'Ubrukte' },
            { value: 'book', label: 'Boka' },
          ]}
        />
      </div>
      <div class="ed-inspector-body">
        ${ed.tab === 'edit' && html`<${SlotSection} ed=${ed} /><${PageSection} ed=${ed} />`}
        ${ed.tab === 'tray' &&
        html`
          <${Section} class="ed-tray-section">
            ${ed.swap
              ? html`<p class="ed-hint">Trykk på et minne for å bytte det inn, eller på en plass i boka.</p>`
              : ed.sel && ed.selResolved?.state === 'empty'
                ? html`<p class="ed-hint">Trykk på et minne for å sette det i plassen, eller dra det dit.</p>`
                : html`<p class="ed-hint">Dra et minne til en plass, eller trykk for å legge det på siden.</p>`}
            <${Tray} ed=${ed} />
          <//>
        `}
        ${ed.tab === 'book' && html`<${Section}><${BookPanel} ed=${ed} /><//>`}
      </div>
    </aside>
  `;
}

export function DesktopEditor({ ed }) {
  const spreads = () => spreadsOf(ed.count);
  useShortcuts(ed, {
    spreads,
    onEscape: () => {
      if (ed.swap) ed.setUi({ swap: false });
      else if (ed.sel) ed.deselect();
      else return false;
      return true;
    },
  });
  const format = formatOf(ed.doc.format);
  return html`
    <div class=${cx('ed ed-desktop', ed.readOnly && 'is-readonly')} data-format=${format?.cls}>
      <${EditorTop} ed=${ed}>
        <${Button} variant=${ed.readOnly ? 'primary' : 'secondary'} icon="print" href=${`/bok/${ed.bookId}/utskrift`}>Skriv ut<//>
      <//>
      <div class="ed-body">
        <${Strip} ed=${ed} />
        <main class="ed-center">
          <${Banners} ed=${ed} />
          <${Spread} ed=${ed} />
        </main>
        ${!ed.readOnly && html`<${Inspector} ed=${ed} />`}
      </div>
    </div>
  `;
}
