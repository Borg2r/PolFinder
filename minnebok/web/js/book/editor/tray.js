// «Ubrukte»: minnene fra bokas år (og barn) som ikke står i boka. Lista lagres aldri –
// den regnes ut av boka og minnene (trayUnits), så nye minner dukker opp av seg selv og
// alt som fjernes fra en side, havner her.
//
// Trykk på et minne: inn i valgt plass (eller i byttemodus: bytt). Uten valgt plass legges
// det på den åpne siden, og malen tilpasses. På stor skjerm kan det også dras til en plass.

import { trayUnits } from '/shared/book/model.js';
import { formatDate, monthName, parseIsoDate } from '/shared/dates.js';
import { api } from '../../api.js';
import { Chip, Segmented } from '../../components/choice.js';
import { Icon } from '../../icons.js';
import { cx } from '../../lib/cx.js';
import { html, useEffect, useMemo, useState } from '../../lib/ui.js';
import { slotAt, trackDrag } from './drag.js';

const monthOf = (entry) => parseIsoDate(entry?.date)?.month ?? 0;
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** Måneden siden handler om: den første tingen på siden som peker på et minne. */
function pageMonth(page, ctx) {
  for (const item of page.items) {
    const entry = item?.entryId ? ctx.entries.get(item.entryId) : null;
    if (entry) return monthOf(entry);
  }
  return 0;
}

function namesOf(entry, ctx) {
  return (entry.childIds ?? []).map((id) => ctx.children.get(id)?.name).filter(Boolean).join(' og ');
}

/**
 * @param {{ ed: object, kind?: 'photo'|'text' }} props kind: hvilken fane som åpnes først
 */
export function Tray({ ed }) {
  const { doc, ctx } = ed;
  const units = useMemo(() => (ctx ? trayUnits(doc, ctx) : { photos: [], texts: [] }), [doc, ctx]);
  const target = ed.sel && ed.sel.kind !== 'label' ? ed.sel.kind : null;
  const [tab, setTab] = useState(target === 'text' ? 'texts' : target === 'photo' ? 'photos' : units.photos.length || !units.texts.length ? 'photos' : 'texts');
  useEffect(() => {
    if (target) setTab(target === 'text' ? 'texts' : 'photos');
  }, [target, ed.sel?.pageId, ed.sel?.slot]);

  const list = tab === 'photos' ? units.photos : units.texts;
  const month = pageMonth(ed.page, ctx);
  const months = useMemo(() => [...new Set(list.map((u) => monthOf(ctx.entries.get(u.entryId))))].filter(Boolean).sort((a, b) => a - b), [list]);
  const kids = useMemo(() => {
    const ids = new Set(list.flatMap((u) => ctx.entries.get(u.entryId)?.childIds ?? []));
    return [...ctx.children.values()].filter((child) => ids.has(child.id)).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  }, [list, ctx]);
  const hasFavorites = list.some((u) => ctx.entries.get(u.entryId)?.favorite);

  // Forhåndsvalgt: måneden til siden man står på, når den har noe å by på.
  const [filter, setFilter] = useState(null);
  const active = filter ?? (months.includes(month) ? `m${month}` : 'all');
  const shown = list.filter((u) => {
    const entry = ctx.entries.get(u.entryId);
    if (!entry) return false;
    if (active === 'all') return true;
    if (active === 'fav') return entry.favorite;
    if (active.startsWith('m')) return monthOf(entry) === Number(active.slice(1));
    return (entry.childIds ?? []).includes(active.slice(1));
  });
  const valid = active === 'all' || active === 'fav' ? true : active.startsWith('m') ? months.includes(Number(active.slice(1))) : kids.some((k) => `c${k.id}` === active);
  useEffect(() => {
    if (!valid) setFilter('all');
  }, [valid]);

  const startDrag = (event, unit) => {
    if (!ed.desktop || ed.readOnly) return;
    const source = event.currentTarget;
    const kind = unit.mediaId ? 'photo' : 'text';
    trackDrag(event, {
      ghost: () => {
        const el = source.cloneNode(true);
        el.removeAttribute('id');
        el.style.width = `${source.offsetWidth}px`;
        return el;
      },
      onMove: (x, y, el) => {
        const at = slotAt(el);
        ed.setDrop(at && at.kind === kind ? at : null);
      },
      onDrop: (x, y, el) => {
        const at = slotAt(el);
        ed.setDrop(null);
        if (at && at.kind === kind) ed.placeUnit(unit, at);
      },
      onCancel: () => ed.setDrop(null),
    });
  };

  const label = (u) => {
    const entry = ctx.entries.get(u.entryId);
    const when = formatDate(entry.date, 'short');
    const who = namesOf(entry, ctx);
    if (u.mediaId) return `${entry.text || 'Bilde'}, ${[who, when].filter(Boolean).join(' ')}`;
    return `${entry.type === 'milestone' ? 'Milepæl' : 'Sitat'}: ${entry.text.slice(0, 80)}`;
  };

  return html`
    <div class="ed-tray">
      <${Segmented}
        block
        size="sm"
        label="Hva slags minner"
        value=${tab}
        onChange=${(value) => {
          setTab(value);
          setFilter(null);
        }}
        options=${[
          { value: 'photos', label: `Bilder (${units.photos.length})` },
          { value: 'texts', label: `Tekster (${units.texts.length})` },
        ]}
      />
      ${list.length > 0 &&
      html`
        <div class="chip-row chip-row-scroll ed-tray-filter" role="group" aria-label="Vis">
          <${Chip} selected=${active === 'all'} onClick=${() => setFilter('all')}>Alle<//>
          ${months.map((m) => html`<${Chip} key=${`m${m}`} selected=${active === `m${m}`} onClick=${() => setFilter(`m${m}`)}>${capital(monthName(m))}<//>`)}
          ${hasFavorites && html`<${Chip} icon="star" selected=${active === 'fav'} onClick=${() => setFilter('fav')}>Favoritter<//>`}
          ${kids.length > 1 && kids.map((child) => html`<${Chip} key=${child.id} selected=${active === `c${child.id}`} onClick=${() => setFilter(`c${child.id}`)}>${child.name}<//>`)}
        </div>
      `}
      ${list.length === 0
        ? html`
            <p class="ed-tray-empty">
              <${Icon} name="circle-check" size=${20} />
              ${tab === 'photos' ? `Alle bildene fra ${doc.year} er med i boka.` : `Alle sitatene og milepælene fra ${doc.year} er med i boka.`}
            </p>
          `
        : html`
            <ul class=${cx('ed-tray-list', tab === 'photos' ? 'is-photos' : 'is-texts')} aria-label=${tab === 'photos' ? 'Ubrukte bilder' : 'Ubrukte tekster'}>
              ${shown.map((u) => {
                const entry = ctx.entries.get(u.entryId);
                return html`
                  <li key=${u.mediaId ?? u.entryId}>
                    <button
                      type="button"
                      class=${u.mediaId ? 'ed-tray-photo' : 'ed-tray-text'}
                      data-entry=${u.entryId}
                      data-media=${u.mediaId}
                      aria-label=${label(u)}
                      onPointerDown=${(event) => startDrag(event, u)}
                      onClick=${() => ed.placeUnit(u)}
                    >
                      ${u.mediaId
                        ? html`<img src=${api.mediaUrl(ed.familyId, u.mediaId, 'thumb')} alt="" loading="lazy" decoding="async" draggable=${false} />`
                        : html`
                            <span class="ed-tray-type"><${Icon} name=${entry.type === 'milestone' ? 'milestone' : 'quote'} size=${16} /></span>
                            <span class="ed-tray-quote">${entry.text}</span>
                            <span class="ed-tray-meta">${[namesOf(entry, ctx), formatDate(entry.date, 'short')].filter(Boolean).join(' · ')}</span>
                          `}
                      ${entry.favorite && html`<span class="ed-tray-star"><${Icon} name="star" size=${14} filled /></span>`}
                    </button>
                  </li>
                `;
              })}
            </ul>
          `}
    </div>
  `;
}
