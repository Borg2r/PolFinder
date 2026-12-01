// Editoren på mobil (og smale nettbrett): én side om gangen, sveip mellom sidene, og alt
// innen rekkevidde for tommelen. Nederst står en handlingslinje som skifter med det som
// er valgt; paneler (mal, utsnitt, tekst, ubrukte …) reiser seg derfra og dekker aldri
// mer enn drøyt halve skjermen, så siden ses mens man endrer den.
//
// Ingenting krever at man drar. Bytte, flytte og legge til går med trykk.

import { pageAspect } from '../page-view.js';
import { Button, IconButton } from '../../components/button.js';
import { Menu } from '../../components/menu.js';
import { Icon } from '../../icons.js';
import { cx } from '../../lib/cx.js';
import { html, useEffect, useLayoutEffect, useRef, useState } from '../../lib/ui.js';
import { pageName } from '../thumbs.js';
import { Banners, EditorTop, PageCounter, selectionLabel } from './chrome.js';
import { useShortcuts } from './controller.js';
import { BookPanel, CropPanel, Overview, ShowPanel, SlotWarnings, TemplatePicker, TextPanel } from './panels.js';
import { PageStage } from './stage.js';
import { Tray } from './tray.js';

const NAV_H = 56;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Sidene som en sveipbar rad. Bare siden man står på og naboene tegnes. */
function Carousel({ ed }) {
  const stageRef = useRef(null);
  const trackRef = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const settle = useRef(null);

  useLayoutEffect(() => {
    const el = stageRef.current;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Rullet til siden som er åpen – mykt når det er nabosiden, ellers med en gang.
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track || !size.w) return;
    const target = ed.index * size.w;
    const distance = Math.abs(track.scrollLeft - target);
    if (distance < 2) return;
    const smooth = distance <= size.w * 1.5 && !reducedMotion();
    track.scrollTo({ left: target, behavior: smooth ? 'smooth' : 'instant' });
  }, [ed.index, size.w, ed.count]);

  const onSettled = () => {
    const track = trackRef.current;
    if (!track || !size.w) return;
    const i = Math.round(track.scrollLeft / size.w);
    if (i !== ed.index && Math.abs(track.scrollLeft - i * size.w) < 4) ed.goTo(i);
  };
  const onScroll = () => {
    clearTimeout(settle.current);
    settle.current = setTimeout(onSettled, 120);
  };
  useEffect(() => () => clearTimeout(settle.current), []);

  const aspect = pageAspect(ed.doc.format);
  const width = Math.max(0, Math.floor(Math.min(size.w - 32, (size.h - NAV_H - 20) / aspect)));
  const height = Math.round(width * aspect);

  // Et trykk ved siden av siden slipper valget (eller avbryter byttet).
  const onClick = (event) => {
    if (event.target.closest('.mb-slot, button, a')) return;
    if (ed.swap) ed.setUi({ swap: false, panel: null });
    else if (ed.sel) ed.deselect();
  };

  return html`
    <div class="ed-stage ed-canvas" ref=${stageRef} data-swap=${ed.swap ? ed.sel.kind : undefined} onClick=${onClick}>
      <div class="ed-track" ref=${trackRef} onScroll=${onScroll} onScrollEnd=${onSettled}>
        ${size.w > 0 &&
        ed.doc.pages.map((page, i) => {
          const near = Math.abs(i - ed.index) <= 1;
          const selected = ed.sel && ed.sel.pageId === page.id ? ed.sel.slot : null;
          return html`
            <div key=${page.id} class="ed-slide" style=${{ width: `${size.w}px`, paddingBottom: `${NAV_H}px` }} aria-hidden=${i === ed.index ? undefined : 'true'} inert=${i !== ed.index}>
              ${near && width > 0
                ? html`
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
                      label=${pageName(i, ed.count)}
                      current=${i === ed.index}
                      onSlotClick=${(slot, event, info) => ed.slotClick(page.id, slot, info)}
                      onSlotKeyDown=${(slot, event) => ed.slotKey(page.id, slot, event)}
                      onFit=${ed.onFit}
                    />
                  `
                : html`<div class="ed-slide-blank" style=${{ width: `${width}px`, height: `${height}px` }}></div>`}
            </div>
          `;
        })}
      </div>
      <p class="sr-only" aria-live="polite">${pageName(ed.index, ed.count)}</p>
      <div class="ed-pagenav">
        <${IconButton} icon="chevron-left" label="Forrige side" disabled=${ed.index === 0} onClick=${() => ed.goTo(ed.index - 1)} />
        <${PageCounter} ed=${ed} onOpen=${() => ed.setUi({ panel: 'overview', sel: null, swap: false })} />
        <${IconButton} icon="chevron-right" label="Neste side" disabled=${ed.index >= ed.count - 1} onClick=${() => ed.goTo(ed.index + 1)} />
      </div>
    </div>
  `;
}

function BarButton({ icon, label, onClick, disabled, danger, class: className, ...rest }) {
  return html`
    <button type="button" class=${cx('ed-bar-btn', danger && 'is-danger', className)} disabled=${disabled} onClick=${onClick} ...${rest}>
      <${Icon} name=${icon} size=${22} />
      <span>${label}</span>
    </button>
  `;
}

/** Handlingslinja nederst: sidens handlinger, eller det som kan gjøres med valgt plass. */
function ActionBar({ ed }) {
  const { sel, selResolved: r } = ed;
  if (sel && r) {
    const ok = r.state === 'ok';
    const stale = r.state === 'stale';
    const empty = r.state === 'empty' && sel.kind !== 'label';
    let buttons;
    if (stale) {
      buttons = html`<${BarButton} icon="trash" label="Fjern" danger onClick=${ed.clearSelected} />`;
    } else if (empty) {
      buttons = html`<${BarButton} icon="image-plus" label="Velg minne" data-opens="tray" onClick=${() => ed.openPanel('tray')} />`;
    } else if (sel.kind === 'label') {
      buttons = html`<${BarButton} icon="type" label="Tekst" data-opens="text" onClick=${() => ed.openPanel('text')} />`;
    } else {
      buttons = html`
        <${BarButton} icon="arrow-up-down" label="Bytt" class="ed-swap-btn" data-opens="tray" onClick=${ed.startSwap} />
        ${sel.kind === 'photo' && html`<${BarButton} icon="crop" label="Beskjær" data-opens="crop" disabled=${!ok} onClick=${() => ed.openPanel('crop')} />`}
        <${BarButton} icon="type" label="Tekst" data-opens="text" disabled=${!ok} onClick=${() => ed.openPanel('text')} />
        <${BarButton} icon="eye" label="Vis" data-opens="show" disabled=${!ok} onClick=${() => ed.openPanel('show')} />
        <${BarButton} icon="trash" label="Fjern" onClick=${ed.clearSelected} />
      `;
    }
    return html`
      <div class="ed-bar" role="toolbar" aria-label="Valgt plass">
        <div class="ed-bar-head">
          <span class="ed-bar-what">${stale ? (r.reason === 'unresolved' ? 'Fikk ikke hentet minnet' : 'Minnet er slettet') : selectionLabel(ed)}</span>
          <${Button} size="sm" variant="ghost" onClick=${ed.deselect}>Ferdig<//>
        </div>
        <${SlotWarnings} ed=${ed} />
        <div class="ed-bar-row">${buttons}</div>
      </div>
    `;
  }
  return html`
    <div class="ed-bar" role="toolbar" aria-label="Siden">
      <div class="ed-bar-row">
        <${BarButton} icon="layout-template" label="Mal" data-opens="template" disabled=${ed.fixed} onClick=${() => ed.openPanel('template')} />
        <${BarButton} icon="magic" label="Nytt forslag" disabled=${!ed.suggestion} onClick=${ed.nextSuggestion} />
        <${BarButton} icon="shuffle" label="Stokk om" disabled=${!ed.canShuffle} onClick=${ed.shuffle} />
        <${BarButton} icon="plus" label="Side" aria-label="Ny side" data-opens="add" onClick=${() => ed.openPanel('add')} />
        <${Menu}
          label="Mer for siden"
          items=${[
            { label: 'Dupliser siden', icon: 'copy', disabled: ed.fixed, onSelect: ed.duplicatePage },
            { label: 'Flytt siden', icon: 'move', onSelect: () => ed.setUi({ panel: 'overview' }) },
            { label: 'Slett siden', icon: 'trash', danger: true, disabled: ed.fixed, onSelect: ed.deletePage },
          ]}
          trigger=${(props) => html`<${BarButton} icon="more" label="Mer" aria-label="Mer for siden" ...${props} />`}
        />
      </div>
    </div>
  `;
}

const PANEL_TITLE = {
  template: 'Mal for siden',
  add: 'Ny side',
  crop: 'Beskjær',
  text: 'Tekst',
  show: 'Vis',
  tray: 'Ubrukte minner',
  book: 'Boka',
  overview: 'Alle sidene',
};

/** Et panel i skuffen nederst. Fokus flyttes inn når det åpnes, og tilbake når det lukkes. */
function Panel({ ed, panel }) {
  const headRef = useRef(null);
  const opener = useRef(null);
  useLayoutEffect(() => {
    opener.current = document.activeElement;
    headRef.current?.focus({ preventScroll: true });
    return () => {
      // Handlingslinja tegnes på nytt når panelet lukkes: finn knappen som åpnet det.
      const before = opener.current;
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        const back = before instanceof HTMLElement && before.isConnected && !before.closest('[inert]')
          ? before
          : document.querySelector(`.ed-dock [data-opens="${panel}"]`);
        back?.focus({ preventScroll: true });
      });
    };
  }, [panel]);

  const close = () => ed.closePanel();
  let title = PANEL_TITLE[panel];
  if (panel === 'tray' && ed.swap) title = 'Bytt med et ubrukt minne';
  else if (panel === 'tray' && ed.sel && ed.selResolved?.state === 'empty') title = 'Velg et minne til plassen';
  else if (panel === 'add') title = ed.index >= ed.count - 1 ? 'Ny side før baksiden' : 'Ny side etter denne';

  let body = null;
  if (panel === 'template') body = html`<${TemplatePicker} ed=${ed} />`;
  else if (panel === 'add') body = html`<${TemplatePicker} ed=${ed} mode="add" />`;
  else if (panel === 'crop') body = html`<${CropPanel} ed=${ed} maxHeight=${200} />`;
  else if (panel === 'text') body = html`<${TextPanel} ed=${ed} />`;
  else if (panel === 'show') body = html`<${ShowPanel} ed=${ed} />`;
  else if (panel === 'tray') body = html`<${Tray} ed=${ed} />`;
  else if (panel === 'book') body = html`<${BookPanel} ed=${ed} />`;
  else if (panel === 'overview') body = html`<${Overview} ed=${ed} onClose=${close} />`;

  return html`
    <section class=${cx('ed-panel', `ed-panel-${panel}`)} aria-labelledby="ed-panel-title" data-panel=${panel}>
      <header class="ed-panel-head">
        <h2 class="ed-panel-title" id="ed-panel-title" tabindex="-1" ref=${headRef}>${title}</h2>
        ${panel !== 'overview' && html`<${Button} size="sm" variant="ghost" class="ed-panel-done" onClick=${close}>Ferdig<//>`}
      </header>
      <div class="ed-panel-body">${body}</div>
    </section>
  `;
}

export function PhoneEditor({ ed }) {
  const dockRef = useRef(null);
  useShortcuts(ed, {
    onEscape: () => {
      if (ed.swap) ed.setUi({ swap: false, panel: null });
      else if (ed.panel) ed.closePanel();
      else if (ed.sel) ed.deselect();
      else return false;
      return true;
    },
  });

  // Korte beskjeder (toast) skal stå over skuffen, ikke oppå den.
  useLayoutEffect(() => {
    const el = dockRef.current;
    const root = document.documentElement;
    if (!el) return undefined;
    const update = () => root.style.setProperty('--ed-dock-h', `${el.offsetHeight}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--ed-dock-h');
    };
  }, []);

  const overview = ed.panel === 'overview';
  const menu = [
    { label: 'Tema, format og visning', icon: 'palette', onSelect: () => ed.setUi({ panel: 'book', sel: null, swap: false }) },
    { label: 'Alle sidene', icon: 'layout-grid', onSelect: () => ed.setUi({ panel: 'overview', sel: null, swap: false }) },
    { label: 'Nytt forslag for hele boka', icon: 'magic', onSelect: ed.resuggestAll },
    'separator',
    { label: 'Skriv ut', icon: 'print', href: `/bok/${ed.bookId}/utskrift` },
  ];

  return html`
    <div class="ed ed-phone" data-panel=${ed.panel ?? undefined}>
      <${EditorTop} ed=${ed}>
        ${ed.readOnly
          ? html`<${IconButton} icon="print" label="Skriv ut" href=${`/bok/${ed.bookId}/utskrift`} />`
          : html`<${Menu} label="Mer for boka" items=${menu} />`}
      <//>
      <${Banners} ed=${ed} />
      ${!overview && html`<${Carousel} ed=${ed} />`}
      ${(!ed.readOnly || overview) &&
      html`
        <div class=${cx('ed-dock', overview && 'is-full')} ref=${dockRef}>
          ${ed.panel ? html`<${Panel} key=${ed.panel} ed=${ed} panel=${ed.panel} />` : !ed.readOnly && html`<${ActionBar} ed=${ed} />`}
        </div>
      `}
    </div>
  `;
}
