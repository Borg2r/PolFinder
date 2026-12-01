// Små sider: miniatyrer, oppslag (to sider ved siden av hverandre, slik boka ligger
// åpen) og hjelpere for å velge hvilke sider som skal vises som smakebit.

import { pageSide } from '/shared/book/formats.js';
import { html } from '../lib/ui.js';
import { PageView, pageAspect } from './page-view.js';

/**
 * Oppslagene i en bok med `count` sider: forsiden alene, så (1,2), (3,4) …, og baksiden
 * alene. Samme regel som pageSide(): oddetall til venstre, partall til høyre.
 * @returns {number[][]} sideindekser per oppslag
 */
export function spreadsOf(count) {
  if (count <= 0) return [];
  const spreads = [[0]];
  for (let i = 1; i < count - 1; i += 2) spreads.push(i + 1 < count - 1 ? [i, i + 1] : [i]);
  if (count > 1) spreads.push([count - 1]);
  return spreads;
}

/** «Side 3 av 40», «Forside», «Bakside». */
export function pageName(index, count) {
  if (index === 0) return 'Forsiden';
  if (index === count - 1) return 'Baksiden';
  return `Side ${index + 1} av ${count}`;
}

/**
 * Miniatyr av én side. Ren pynt for skjermlesere med mindre `label` er gitt.
 * @param {{ doc: object, index: number, ctx: object, width: number, label?: string, familyId?: string }} props
 */
export function PageThumb({ doc, index, ctx, width, label, familyId, class: className }) {
  const page = doc.pages[index];
  if (!page) return null;
  return html`<${PageView} doc=${doc} page=${page} index=${index} ctx=${ctx} mode="thumb" width=${width} label=${label} familyId=${familyId} class=${className} />`;
}

/**
 * Et oppslag: én eller to sider side om side, med ryggen i midten. En venstreside som
 * står alene (siste side før baksiden) holder plassen til høyresiden tom.
 * @param {{ doc: object, indexes: number[], ctx: object, width: number }} props width per side
 */
export function SpreadThumb({ doc, indexes, ctx, width, familyId }) {
  const count = doc.pages.length;
  const single = indexes.length === 1;
  const side = single ? pageSide(indexes[0], count) : 'spread';
  const height = Math.round(width * pageAspect(doc.format));
  return html`
    <div class="bk-spread" data-side=${side} aria-label=${indexes.map((i) => pageName(i, count)).join(' og ')} role="group">
      ${single && side === 'right' && html`<span class="bk-spread-gap" style=${{ width: `${width}px`, height: `${height}px` }}></span>`}
      ${indexes.map((i) => html`<${PageThumb} key=${doc.pages[i].id} doc=${doc} index=${i} ctx=${ctx} width=${width} familyId=${familyId} />`)}
      ${single && side === 'left' && html`<span class="bk-spread-gap" style=${{ width: `${width}px`, height: `${height}px` }}></span>`}
    </div>
  `;
}

/**
 * Forsiden som en liten bok: står i en kvadratisk hylleplass med bunnen ned, så bøker i
 * ulike formater står på linje. Uten doc (ennå ikke hentet) vises en tom bok i riktig form.
 * @param {{ doc?: object, ctx?: object, size: number, format?: string }} props size = hyllens side i px
 */
export function CoverThumb({ doc, ctx, size, format, familyId }) {
  const fmt = doc?.format ?? format ?? 'sq21';
  const aspect = pageAspect(fmt);
  const width = Math.round(aspect > 1 ? size / aspect : size);
  const height = Math.round(width * aspect);
  return html`
    <span class="bk-cover" style=${{ width: `${size}px`, height: `${size}px` }}>
      <span class="bk-cover-book" style=${{ width: `${width}px`, height: `${height}px` }}>
        ${doc && ctx
          ? html`<${PageView} doc=${doc} page=${doc.pages[0]} index=${0} ctx=${ctx} mode="thumb" width=${width} familyId=${familyId} />`
          : html`<span class="bk-cover-blank"></span>`}
      </span>
    </span>
  `;
}

// Sider som viser fram et tema best: tekst og bilde sammen, så store sitater og milepæler.
const SHOWCASE = ['pt-l', 'pt-p', 'ms', 't1', 't2', 'p3-hero-l', 'p3-hero-p', 'p2-pl', 'list-5', 'p4-grid'];

/**
 * Siden som best viser hvordan et tema ser ut med familiens egne minner. Forsiden når
 * boka ikke har noe bedre.
 */
export function showcaseIndex(doc) {
  for (const id of SHOWCASE) {
    const index = doc.pages.findIndex((page) => page.template === id && page.items.some(Boolean));
    if (index > 0) return index;
  }
  return 0;
}
