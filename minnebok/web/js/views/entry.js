// Ett minne, stort: bildene som man kan bla i (og åpne i full størrelse), ordene,
// hvem det gjelder og hvor gamle de var da, og hvem som skrev det ned. Den som kan
// bidra, kan også stjernemerke, endre og slette – med «Angre» et lite øyeblikk etterpå.
//
// Minnet vises med en gang fra det felles lageret når man kommer fra tidslinja, og
// hentes likevel på nytt i bakgrunnen (noen andre kan ha endret det).

import { ageAt, formatAge, formatDate, nameWithAge, todayIso } from '/shared/dates.js';
import { api, errorMessage } from '../api.js';
import { deleteWithUndo, setFavorite } from '../capture/actions.js';
import { editEntry } from '../capture/edit.js';
import { Avatar } from '../components/avatar.js';
import { Button, IconButton } from '../components/button.js';
import { Seal } from '../components/entry-card.js';
import { Banner, EmptyState, Loading } from '../components/feedback.js';
import { openSheet, toast } from '../components/overlays.js';
import { Page } from '../components/page.js';
import { Photo } from '../components/photo.js';
import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { entryCache } from '../lib/entries.js';
import { lockPage, trapFocus } from '../lib/focus.js';
import { html, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from '../lib/ui.js';
import { goBack } from '../router.js';
import { canEdit, useStore } from '../store.js';

const KIND = { quote: 'Sitat', milestone: 'Milepæl', photo: 'Bilde' };

// Svært høye eller brede bilder vises litt beskåret i rammen; i full størrelse vises alt.
const clampRatio = (media) => Math.min(1.8, Math.max(0.66, media.width && media.height ? media.width / media.height : 4 / 3));

/** «Søndag 17. mai 2026» */
function longDate(iso) {
  const text = `${formatDate(iso, 'weekday')} ${iso.slice(0, 4)}`;
  return text.charAt(0).toLocaleUpperCase('nb') + text.slice(1);
}

/** Lytter etter piltaster når ikke noe felt eller ark har dem. */
function useArrowKeys(onStep, active = true) {
  const handler = useRef(onStep);
  handler.current = onStep;
  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step) return;
      if (document.documentElement.classList.contains('is-locked')) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], [role="radiogroup"]')) return;
      event.preventDefault();
      handler.current(step);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [active]);
}

/** Holder rede på hvilket bilde som vises i en sidelengs rullende stripe. */
function useStrip(count, start = 0) {
  const trackRef = useRef(null);
  const [index, setIndex] = useState(start);
  const go = (next, smooth = true) => {
    const track = trackRef.current;
    if (!track) return;
    const target = Math.max(0, Math.min(count - 1, next));
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.scrollTo({ left: target * track.clientWidth, behavior: smooth && !reduced ? 'smooth' : 'auto' });
    setIndex(target);
  };
  const onScroll = () => {
    const track = trackRef.current;
    if (!track || !track.clientWidth) return;
    setIndex(Math.max(0, Math.min(count - 1, Math.round(track.scrollLeft / track.clientWidth))));
  };
  return { trackRef, index, go, onScroll };
}

// ---------- Bilder i full størrelse ----------

function Lightbox({ familyId, media, start, alt, close }) {
  const rootRef = useRef(null);
  const closeRef = useRef(null);
  const strip = useStrip(media.length, start);
  // Fullstørrelsen kan være mange megabyte: hent bare den som vises og naboene.
  const [wanted, setWanted] = useState(() => new Set([start - 1, start, start + 1]));

  useLayoutEffect(() => {
    const unlock = lockPage();
    const release = trapFocus(rootRef.current, { initial: closeRef.current });
    strip.go(start, false);
    return () => {
      // Lås opp først: fokus kan ikke gis tilbake til en knapp i en sperret (inert) side.
      unlock();
      release();
    };
  }, []);

  useEffect(() => {
    setWanted((set) => (set.has(strip.index - 1) && set.has(strip.index + 1) ? set : new Set([...set, strip.index - 1, strip.index, strip.index + 1])));
  }, [strip.index]);

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close(strip.index);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      strip.go(strip.index + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  };

  return html`
    <div ref=${rootRef} class="ev-lightbox" role="dialog" aria-modal="true" aria-label="Bildet i full størrelse" tabindex="-1" onKeyDown=${onKeyDown}>
      <div ref=${strip.trackRef} class="ev-lb-track" onScroll=${strip.onScroll}>
        ${media.map(
          (item, i) => html`
            <div key=${item.id} class="ev-lb-slide" aria-hidden=${i === strip.index ? undefined : 'true'}>
              <img class="ev-lb-img" src=${api.mediaUrl(familyId, item.id, 'medium')} alt=${i === strip.index ? alt : ''} draggable=${false} />
              ${wanted.has(i) &&
              html`<img
                class="ev-lb-img ev-lb-full"
                src=${api.mediaUrl(familyId, item.id, 'full')}
                alt=""
                draggable=${false}
                onLoad=${(event) => event.currentTarget.classList.add('is-loaded')}
              />`}
            </div>
          `,
        )}
      </div>
      <div class="ev-lb-bar">
        ${media.length > 1 &&
        html`
          <${IconButton} icon="chevron-left" label="Forrige bilde" class="ev-lb-nav" disabled=${strip.index === 0} onClick=${() => strip.go(strip.index - 1)} />
          <span class="ev-lb-count t-num" aria-live="polite">${strip.index + 1} av ${media.length}</span>
          <${IconButton}
            icon="chevron-right"
            label="Neste bilde"
            class="ev-lb-nav"
            disabled=${strip.index === media.length - 1}
            onClick=${() => strip.go(strip.index + 1)}
          />
        `}
      </div>
      <button ref=${closeRef} type="button" class="ev-lb-close" aria-label="Lukk" title="Lukk" onClick=${() => close(strip.index)}>
        <${Icon} name="x" size=${24} />
      </button>
    </div>
  `;
}

// ---------- Bildene på siden ----------

function Gallery({ familyId, media, alt }) {
  const strip = useStrip(media.length);
  const many = media.length > 1;
  // Stripa er like høy som bildet som vises: et stående bilde lenger ut skal ikke gi
  // et liggende bilde luft over og under seg.
  const [height, setHeight] = useState(null);

  useLayoutEffect(() => {
    const slide = strip.trackRef.current?.children[strip.index];
    if (!many || !slide) return undefined;
    const measure = () => setHeight(slide.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(slide);
    return () => observer.disconnect();
  }, [strip.index, many]);

  useArrowKeys((step) => strip.go(strip.index + step), many);

  const enlarge = async (index) => {
    const last = await openSheet(Lightbox, { familyId, media, start: index, alt });
    if (typeof last === 'number' && last !== strip.index) strip.go(last, false);
  };

  return html`
    <figure class=${cx('ev-gallery', many && 'is-many')} aria-label=${many ? `${media.length} bilder` : undefined}>
      <div ref=${strip.trackRef} class="ev-track" style=${{ height: height ? `${height}px` : undefined }} onScroll=${strip.onScroll}>
        ${media.map(
          (item, i) => html`
            <div key=${item.id} class="ev-slide" aria-hidden=${many && i !== strip.index ? 'true' : undefined}>
              <button
                type="button"
                class="ev-print"
                style=${{ '--ratio': String(clampRatio(item)) }}
                tabindex=${many && i !== strip.index ? -1 : 0}
                aria-label=${many ? `Bilde ${i + 1} av ${media.length}. Vis i full størrelse` : 'Vis bildet i full størrelse'}
                onClick=${() => enlarge(i)}
              >
                <${Photo} framed media=${item} familyId=${familyId} variant="medium" ratio=${clampRatio(item)} eager=${i < 2} alt=${alt} />
              </button>
            </div>
          `,
        )}
      </div>
      ${many &&
      html`
        <div class="ev-strip-nav">
          <${IconButton} icon="chevron-left" label="Forrige bilde" size="sm" disabled=${strip.index === 0} onClick=${() => strip.go(strip.index - 1)} />
          <span class="ev-dots" aria-hidden="true">
            ${media.map((item, i) => html`<span key=${item.id} class=${cx('ev-dot', i === strip.index && 'is-on')}></span>`)}
          </span>
          <span class="sr-only" aria-live="polite">Bilde ${strip.index + 1} av ${media.length}</span>
          <${IconButton}
            icon="chevron-right"
            label="Neste bilde"
            size="sm"
            disabled=${strip.index === media.length - 1}
            onClick=${() => strip.go(strip.index + 1)}
          />
        </div>
      `}
    </figure>
  `;
}

// ---------- Selve minnet ----------

function Who({ kids, date }) {
  if (kids.length === 0) return null;
  return html`
    <ul class="ev-who" aria-label="Hvem">
      ${kids.map((child) => {
        const age = formatAge(ageAt(child.birthdate, date));
        return html`
          <li key=${child.id} class="ev-person" data-child-color=${child.color ?? 'c1'}>
            <${Avatar} child=${child} size=${40} />
            <span class="sr-only">${nameWithAge(child, date)}</span>
            <span class="ev-person-text" aria-hidden="true">
              <span class="ev-person-name">${child.name}</span>
              ${age && html`<span class="ev-person-age t-hand">${age}</span>`}
            </span>
          </li>
        `;
      })}
    </ul>
  `;
}

function Byline({ entry, userId }) {
  const by = entry.createdBy;
  if (!by) return null;
  const created = entry.createdAt ? todayIso(new Date(entry.createdAt)) : null;
  const name = by.id === userId ? 'deg' : by.name || 'et familiemedlem';
  return html`
    <p class="ev-byline">
      <${Icon} name="pen-line" size=${16} />
      <span>Skrevet ned av ${name}${created && created !== entry.date ? `, ${formatDate(created, 'compact')}` : ''}</span>
    </p>
  `;
}

function Memory({ entry, familyId, kids, userId }) {
  const media = entry.media ?? [];
  const who = (entry.childIds ?? []).map((id) => kids.find((child) => child.id === id)).filter(Boolean);
  const alt = entry.text || (who.length > 0 ? `Bilde av ${who.map((child) => child.name).join(' og ')}` : 'Bilde');
  const gallery = media.length > 0 && html`<${Gallery} familyId=${familyId} media=${media} alt=${alt} />`;
  const heading =
    entry.type === 'milestone' ? `Milepæl: ${entry.text}` : `${KIND[entry.type] ?? 'Minne'} fra ${formatDate(entry.date, 'long')}`;

  return html`
    <article class=${cx('ev-memory', `ev-memory-${entry.type}`)}>
      <h1 class="sr-only">${heading}</h1>
      ${entry.type === 'photo' && gallery}
      ${entry.type === 'quote' &&
      html`
        <blockquote class=${cx('ev-quote', 't-quote', (entry.text ?? '').length > 140 && 'is-long')}>
          <p>${entry.text}</p>
        </blockquote>
      `}
      ${entry.type === 'milestone' &&
      html`
        <div class="ev-milestone">
          <${Seal} size=${68} />
          <div class="ev-milestone-text">
            <p class="t-caps ev-kicker">Milepæl</p>
            <p class="ev-title">${entry.text}</p>
          </div>
        </div>
      `}
      ${entry.type === 'photo' && entry.text && html`<p class="ev-caption">${entry.text}</p>`}
      ${entry.note && html`<p class="ev-note">${entry.note}</p>`}
      ${entry.type !== 'photo' && gallery}

      <footer class="ev-facts">
        <${Who} kids=${who} date=${entry.date} />
        <p class="ev-date">
          <${Icon} name="calendar-days" size=${16} />
          <time datetime=${entry.date}>${longDate(entry.date)}</time>
        </p>
        <${Byline} entry=${entry} userId=${userId} />
      </footer>
    </article>
  `;
}

export function EntryView({ params }) {
  const familyId = useStore((state) => state.familyId);
  const kids = useStore((state) => state.children);
  const userId = useStore((state) => state.user?.id ?? null);
  const role = useStore((state) => state.role);
  const editable = Boolean(role) && canEdit();
  const [, rerender] = useReducer((n) => n + 1, 0);
  const cached = familyId ? entryCache.get(familyId, params.id) : null;
  const [status, setStatus] = useState(cached ? 'ready' : 'loading'); // loading | ready | missing | error
  const [error, setError] = useState(null);
  const [deleting, setDeleting] = useState(false);
  // Mens siden lukkes etter en sletting, vises minnet slik det var – ikke «fant ikke».
  const lastShown = useRef(cached);
  if (cached) lastShown.current = cached;
  const entry = cached ?? (deleting ? lastShown.current : null);

  useEffect(() => entryCache.subscribe(rerender), []);

  const load = useCallback(async () => {
    if (!familyId) return;
    try {
      const result = await api.entry(familyId, params.id);
      entryCache.upsert(familyId, result.entry);
      setError(null);
      setStatus('ready');
    } catch (failure) {
      if (failure?.status === 404) {
        entryCache.remove(familyId, params.id);
        setStatus('missing');
        return;
      }
      setError(errorMessage(failure));
      // Har vi minnet fra før, er det godt nok å vise det.
      setStatus(entryCache.get(familyId, params.id) ? 'ready' : 'error');
    }
  }, [familyId, params.id]);

  useEffect(() => {
    load();
  }, [load]);

  if (!entry) {
    if (status === 'loading') return html`<${Loading} class="view-loading" />`;
    if (status === 'error') {
      return html`
        <${Page}>
          <${EmptyState}
            icon="wifi-off"
            title="Fikk ikke hentet minnet"
            text=${error}
            action=${html`
              <${Button}
                icon="refresh"
                onClick=${() => {
                  setStatus('loading');
                  load();
                }}
              >
                Prøv igjen
              <//>
            `}
          />
        <//>
      `;
    }
    return html`
      <${Page}>
        <${EmptyState}
          icon="book-open"
          title="Fant ikke minnet"
          text="Det kan være slettet, eller så hører det til en annen minnebok."
          action=${html`<${Button} href="/" icon="arrow-left">Til tidslinja<//>`}
        />
      <//>
    `;
  }

  const favorite = Boolean(entry.favorite);

  const edit = async () => {
    const updated = await editEntry(entry);
    if (updated) toast('Endringene er lagret', { tone: 'ok' });
  };

  const remove = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await deleteWithUndo(familyId, entry);
      goBack('/');
    } catch (failure) {
      toast(errorMessage(failure), { tone: 'danger' });
      setDeleting(false);
    }
  };

  return html`
    <${Page} class="ev">
      <${Memory} entry=${entry} familyId=${familyId} kids=${kids} userId=${userId} />
      ${editable
        ? html`
            <div class="ev-actions" role="group" aria-label="Gjør med minnet">
              <${Button}
                icon="star"
                class=${cx('ev-fav', favorite && 'is-on')}
                aria-pressed=${String(favorite)}
                title=${favorite ? 'Fjern fra favoritter' : 'Merk som favoritt'}
                onClick=${() => setFavorite(familyId, entry, !favorite)}
              >
                Favoritt
              <//>
              <${Button} icon="edit" onClick=${edit}>Endre<//>
              <${Button} icon="trash" variant="ghost" class="ev-delete" busy=${deleting} onClick=${remove}>Slett<//>
            </div>
          `
        : favorite && html`<p class="ev-fav-static"><${Icon} name="star" size=${18} filled />Favoritt</p>`}
      ${status === 'ready' && error && html`<${Banner} tone="warn" class="ev-stale">Viser det som var lagret sist. ${error}<//>`}
    <//>
  `;
}
