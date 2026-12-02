// Tidslinja: hjemmet i appen. Alle minnene i familien, nyeste først, måned for måned.
// Øverst står det som ennå ikke er sendt (utboksen), så det man nettopp skrev alltid
// synes – også uten nett. Filtrene (barn, type, favoritter, år) gir hver sin strøm i
// det felles lageret, så det går raskt å bla fram og tilbake mellom dem.
//
// Familien legger inn fra hver sin telefon, og kanskje fra en PC som står fremme hele
// dagen. Derfor henter tidslinja det nyeste av seg selv: når appen hentes fram, og hvert
// minutt mens den synes. Det som kommer inn øverst, flytter ikke på det du leser lenger ned.

import { formatDate, todayIso } from '/shared/dates.js';
import { api, errorMessage } from '../api.js';
import { setFavorite } from '../capture/actions.js';
import { openCapture } from '../capture/index.js';
import { outbox, useOutbox } from '../capture/pending.js';
import { Button } from '../components/button.js';
import { ChildChips, Chip, ChipRow } from '../components/choice.js';
import { EntryCard, MonthHeader } from '../components/entry-card.js';
import { Banner, EmptyState, Skeleton, Spinner } from '../components/feedback.js';
import { Menu } from '../components/menu.js';
import { confirm } from '../components/overlays.js';
import { Page } from '../components/page.js';
import { Icon } from '../icons.js';
import { entryCache, filterQuery, groupByMonth, isFiltered, matchesFilter, normalizeFilter, PAGE_SIZE } from '../lib/entries.js';
import { usePolling } from '../lib/poll.js';
import { html, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from '../lib/ui.js';
import { navigate } from '../router.js';
import { activeChildren, canEdit, useStore } from '../store.js';
import { InviteOffers } from './invites.js';

// Snarveiene fra hjemskjermen (manifest.webmanifest) åpner appen med ?ny=…
const CAPTURE_BY_QUERY = { sitat: 'quote', milepael: 'milestone', bilde: 'photo' };

const TYPE_FILTERS = [
  { value: null, label: 'Alle' },
  { value: 'quote', label: 'Sitater' },
  { value: 'milestone', label: 'Milepæler' },
  { value: 'photo', label: 'Bilder' },
];

const STARTERS = [
  { type: 'quote', label: 'Sitat', hint: 'Noe de sa', icon: 'quote' },
  { type: 'milestone', label: 'Milepæl', hint: 'Noe de klarte', icon: 'milestone' },
  { type: 'photo', label: 'Bilde', hint: 'Noe dere så', icon: 'camera' },
];

// Eldre enn dette når appen hentes fram igjen: spør tjeneren om det er kommet noe nytt.
const STALE_MS = 15_000;
// Så mange minner fornyes på én gang. Har noen bladd lenger ned enn dette, fornyes resten
// først når siden lastes på nytt.
const REFRESH_MAX = 500;
// Neste side hentes når bunnen er så nær.
const AHEAD_PX = 1200;

// Filteret huskes mens appen er åpen, så «tilbake» fra et minne lander der man var.
let remembered = { familyId: null, filter: normalizeFilter() };

const IDLE = Object.freeze({ busy: false, error: null, moreBusy: false, moreError: null });

function feedKey(familyId, filter) {
  return familyId ? `${familyId}|${JSON.stringify(normalizeFilter(filter))}` : null;
}

/** Hentet for lenge siden – eller «i framtida», fordi klokka på enheten er stilt tilbake. */
function isStale(feed) {
  const age = Date.now() - feed.loadedAt;
  return age > STALE_MS || age < 0;
}

/**
 * Strømmen for et filter: det som er hentet (fra det felles lageret), og hvordan
 * hentingen går. Første side hentes når filteret er nytt; ellers vises det som er
 * hentet fra før med en gang, og fornyes i bakgrunnen når det er gammelt.
 */
function useFeed(familyId, filter, online) {
  const [, rerender] = useReducer((n) => n + 1, 0);
  const statuses = useRef(new Map());
  const inFlight = useRef(new Set());
  const alive = useRef(true);
  const key = feedKey(familyId, filter);
  const live = useRef({ familyId, filter, key });
  live.current = { familyId, filter, key };

  useEffect(() => {
    const unsubscribe = entryCache.subscribe(rerender);
    return () => {
      alive.current = false;
      unsubscribe();
    };
  }, []);

  const patch = (k, changes) => {
    statuses.current.set(k, { ...(statuses.current.get(k) ?? IDLE), ...changes });
    if (alive.current) rerender();
  };

  const load = useCallback(async (mode = 'first') => {
    const { familyId: fid, filter: f, key: k } = live.current;
    if (!fid) return;
    const flight = `${mode === 'more' ? 'more' : 'first'}|${k}`;
    if (inFlight.current.has(flight)) return;
    const known = entryCache.feed(fid, f);
    if (mode === 'more' && !known?.nextCursor) return;
    inFlight.current.add(flight);
    // Når lista alt står på skjermen, hentes den i det stille: en melding om at forrige
    // forsøk feilet, blir stående til vi vet svaret. Ellers ville den forsvunnet og kommet
    // tilbake hvert minutt mens tjeneren er nede, og hele lista hoppet opp og ned.
    if (mode === 'more') patch(k, { moreBusy: true, moreError: null });
    else patch(k, known ? { busy: true } : { busy: true, error: null });
    // Det som sendes, endres eller slettes mens svaret er underveis, legges oppå svaret.
    const since = entryCache.mark();
    try {
      if (mode === 'more') {
        const result = await api.entries(fid, filterQuery(f, { cursor: known.nextCursor }));
        entryCache.appendFeed(fid, f, result, { since });
        patch(k, { moreBusy: false });
      } else {
        // Alt som er hentet, hentes på nytt, ikke bare første side: den som har bladd langt
        // ned, skal også se det de andre har endret, slettet eller lagt inn med en gammel
        // dato der. Plassen lenger ned beholdes.
        const limit = Math.min(REFRESH_MAX, Math.max(PAGE_SIZE, known?.entries.length ?? 0));
        const result = await api.entries(fid, filterQuery(f, { limit }));
        if (entryCache.feed(fid, f)) entryCache.refreshFeed(fid, f, result, { since });
        else entryCache.setFeed(fid, f, result, { since });
        patch(k, { busy: false, error: null });
      }
    } catch (error) {
      patch(k, mode === 'more' ? { moreBusy: false, moreError: errorMessage(error) } : { busy: false, error: errorMessage(error) });
    } finally {
      inFlight.current.delete(flight);
    }
  }, []);

  const feed = familyId ? entryCache.feed(familyId, filter) : null;
  const invalidated = feed?.loadedAt === 0;

  useEffect(() => {
    if (!key) return;
    const known = entryCache.feed(familyId, filter);
    if (!known || isStale(known)) load('first');
  }, [key, invalidated]);

  // Appen hentes fram igjen: noen andre i familien kan ha skrevet noe i mellomtiden.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      const { familyId: fid, filter: f } = live.current;
      const known = fid ? entryCache.feed(fid, f) : null;
      if (!known || isStale(known)) load('first');
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  // Står appen fremme hele tiden (en PC på kjøkkenbenken), skjer ingen av delene over.
  // Da spør vi hvert minutt. Svaret flettes inn som over.
  usePolling(() => load('first'), {
    online,
    freshAt: () => {
      const { familyId: fid, filter: f } = live.current;
      return (fid && entryCache.feed(fid, f)?.loadedAt) || 0;
    },
  });

  return { feed, status: statuses.current.get(key) ?? IDLE, load };
}

/**
 * Det øverste kortet som synes, og hvor det står. Tas før lista endres, så det kan stå
 * på samme sted etterpå. Øverst på siden trengs det ikke: der skal det nye synes.
 */
function scrollAnchor(key) {
  if (window.scrollY <= 0) return null;
  for (const card of document.querySelectorAll('.tl .tl-month [data-entry-id]')) {
    const { top, bottom } = card.getBoundingClientRect();
    if (bottom > 0) return { key, id: card.getAttribute('data-entry-id'), top, y: window.scrollY };
  }
  return null;
}

/**
 * Holder det brukeren leser, i ro når noe kommer inn eller forsvinner over det (fra en
 * annen enhet, eller når tidslinja henter seg selv). Chrome, Firefox og Safari fra versjon
 * 27 gjør dette selv (scroll anchoring); på eldre iPhoner og iPader ville innholdet hoppe.
 * Har nettleseren alt rettet det, eller har brukeren rullet i mellomtiden, gjøres ingenting.
 */
function useKeepScroll(key) {
  const anchor = useRef(null);
  const liveKey = useRef(key);
  liveKey.current = key;

  // Lageret sier fra før skjermen tegnes på nytt: da står kortene fortsatt der de stod.
  useEffect(
    () =>
      entryCache.subscribe(() => {
        if (!anchor.current) anchor.current = scrollAnchor(liveKey.current);
      }),
    [],
  );

  useLayoutEffect(() => {
    const saved = anchor.current;
    anchor.current = null;
    if (!saved || saved.key !== key || window.scrollY !== saved.y) return;
    const card = document.querySelector(`.tl .tl-month [data-entry-id="${saved.id}"]`);
    if (!card) return;
    const moved = card.getBoundingClientRect().top - saved.top;
    if (Math.abs(moved) >= 1) window.scrollBy(0, moved);
  });
}

// ---------- Deler av skjermen ----------

function Filters({ filter, onChange, kids }) {
  return html`
    <div class="tl-filters">
      <${ChipRow} scroll label="Vis" class="tl-filter-row">
        ${TYPE_FILTERS.map(
          (item) => html`
            <${Chip} key=${item.value ?? 'all'} selected=${filter.type === item.value} onClick=${() => onChange({ ...filter, type: item.value })}>
              ${item.label}
            <//>
          `,
        )}
        <span class="tl-filter-gap" aria-hidden="true"></span>
        <${Chip} icon="star" class="tl-filter-fav" selected=${filter.favorite} onClick=${() => onChange({ ...filter, favorite: !filter.favorite })}>
          Favoritter
        <//>
      <//>
      ${kids.length > 1 &&
      html`
        <${ChildChips}
          scroll
          multiple=${false}
          label="Barn"
          class="tl-filter-row"
          options=${kids}
          value=${filter.childId ? [filter.childId] : []}
          onChange=${(ids) => onChange({ ...filter, childId: ids[0] ?? null })}
        />
      `}
    </div>
  `;
}

function YearMenu({ years, filter, onChange }) {
  const newest = years[0];
  const chosen = filter.to ? Number(filter.to.slice(0, 4)) : null;
  const pick = (year) => onChange({ ...filter, to: !year || year === newest ? null : `${year}-12-31` });
  return html`
    <${Menu}
      class="tl-years"
      align="end"
      label="Hopp til år"
      items=${[
        { label: 'Nyeste først', checked: chosen === null, onSelect: () => pick(null) },
        'separator',
        ...years.map((year) => ({ label: String(year), checked: chosen === year, onSelect: () => pick(year) })),
      ]}
      trigger=${(props) => html`
        <${Button} size="sm" icon="calendar-days" iconEnd="chevron-down" aria-label=${chosen ? `Viser fra ${chosen}. Hopp til år` : 'Hopp til år'} ...${props}>
          ${chosen ?? 'År'}
        <//>
      `}
    />
  `;
}

function Waiting({ items }) {
  const count = items.length;
  const volatile = items.some((item) => outbox.isVolatile(item.id));
  return html`
    <p class="tl-waiting" role="status">
      <${Icon} name="cloud-off" size=${18} />
      <span>
        ${count === 1 ? 'Ett minne venter på nett.' : `${count} minner venter på nett.`}
        ${volatile ? ' Hold appen åpen til det er sendt.' : ' Det sendes av seg selv.'}
      </span>
    </p>
  `;
}

function PendingItem({ item, familyId }) {
  const discard = async () => {
    const ok = await confirm({
      title: 'Forkaste minnet?',
      text: 'Det er ikke lagret i minneboka, og blir borte for godt.',
      confirmLabel: 'Forkast',
      cancelLabel: 'Behold',
      danger: true,
    });
    if (ok) outbox.discard(item.id);
  };
  const card = html`<${EntryCard} entry=${item.entry} familyId=${familyId} pending=${item.state} />`;
  if (item.state !== 'failed') return html`<div class="tl-item" data-pending=${item.state}>${card}</div>`;
  return html`
    <div class="tl-item tl-failed" data-pending="failed">
      ${card}
      <div class="tl-failed-bar">
        <p class="tl-failed-text"><${Icon} name="alert" size=${16} /><span>${item.error || 'Minnet ble ikke lagret.'}</span></p>
        <div class="tl-failed-actions">
          <${Button} size="sm" icon="refresh" onClick=${() => outbox.retry(item.id)}>Prøv igjen<//>
          <${Button} size="sm" variant="ghost" onClick=${discard}>Forkast<//>
        </div>
      </div>
    </div>
  `;
}

function Starters({ kids }) {
  const first = kids[0]?.name;
  const names = kids.length === 1 ? first : kids.length === 2 ? `${kids[0].name} eller ${kids[1].name}` : 'ungene';
  return html`
    <section class="tl-welcome" aria-labelledby="tl-welcome-title">
      <p class="tl-welcome-kicker t-hand">Side 1</p>
      <h2 class="tl-welcome-title" id="tl-welcome-title">Her begynner minneboka</h2>
      <p class="tl-welcome-text">
        Det første minnet trenger ikke være stort. Hva sa ${names} sist som fikk deg til å le?
      </p>
      <div class="tl-starters">
        ${STARTERS.map(
          (item) => html`
            <button key=${item.type} type="button" class="tl-starter" onClick=${() => openCapture(item.type)}>
              <span class="tl-starter-icon"><${Icon} name=${item.icon} size=${26} strokeWidth=${1.6} /></span>
              <span class="tl-starter-label">${item.label}</span>
              <span class="tl-starter-hint">${item.hint}</span>
            </button>
          `,
        )}
      </div>
    </section>
  `;
}

function ListSkeleton() {
  return html`
    <div class="tl-skeleton" aria-hidden="true">
      <${Skeleton} width="38%" class="tl-skeleton-month" />
      <div class="tl-list">
        <${Skeleton} variant="block" height=${148} />
        <${Skeleton} variant="block" height=${240} />
        <${Skeleton} variant="block" height=${104} />
      </div>
    </div>
  `;
}

// ---------- Skjermen ----------

export function TimelineView({ query }) {
  const familyId = useStore((state) => state.familyId);
  const family = useStore((state) => state.family);
  const role = useStore((state) => state.role);
  const online = useStore((state) => state.online);
  const myInvites = useStore((state) => state.myInvites);
  const kids = useStore(() => activeChildren());
  const editable = Boolean(role) && canEdit();
  const [filter, setFilterState] = useState(() =>
    remembered.familyId === familyId ? remembered.filter : normalizeFilter(),
  );
  const [years, setYears] = useState([]);
  const sentinelRef = useRef(null);
  const today = todayIso();

  const setFilter = (next) => {
    const clean = normalizeFilter(next);
    remembered = { familyId, filter: clean };
    setFilterState(clean);
    window.scrollTo(0, 0);
  };

  // Ny familie: barna og årene i filteret hører til den gamle.
  useEffect(() => {
    if (remembered.familyId === familyId) return;
    remembered = { familyId, filter: normalizeFilter() };
    setFilterState(remembered.filter);
  }, [familyId]);

  const { feed, status, load } = useFeed(familyId, filter, online);
  useKeepScroll(feedKey(familyId, filter));
  const pendingAll = useOutbox();

  // ?ny=sitat|milepael|bilde: venter til rollen er kjent, så en leser får beskjed i stedet for et ark.
  useEffect(() => {
    const type = CAPTURE_BY_QUERY[query.ny];
    if (!type || !role) return;
    // Fjern ?ny fra adressen, ellers åpnes arket igjen ved neste innlasting.
    navigate('/', { replace: true });
    openCapture(type);
  }, [query.ny, role]);

  // Årene som finnes, til «hopp til år».
  const total = feed?.entries.length ?? 0;
  useEffect(() => {
    if (!familyId) return undefined;
    let alive = true;
    api
      .stats(familyId)
      .then((stats) => alive && setYears((stats.years ?? []).map((row) => row.year).sort((a, b) => b - a)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [familyId, total > 0]);

  // Nettet er tilbake etter en feil: prøv igjen av oss selv.
  useEffect(() => {
    if (online && status.error) load('first');
    if (online && status.moreError) load('more');
  }, [online]);

  // Tilbake fra et minne: rull dit brukeren var. Posisjonen ligger i historikken.
  useLayoutEffect(() => {
    const y = history.state?.timelineScroll;
    if (feed && typeof y === 'number' && y > 0) window.scrollTo(0, y);
  }, []);

  // Neste side, i god tid før bunnen.
  useEffect(() => {
    const target = sentinelRef.current;
    if (!target || !feed?.nextCursor) return undefined;
    const observer = new IntersectionObserver((entries) => entries.some((item) => item.isIntersecting) && load('more'), {
      rootMargin: `0px 0px ${AHEAD_PX}px 0px`,
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [feed?.nextCursor, feed?.entries.length, load]);

  const open = (entry) => {
    // Husk hvor vi var, så «tilbake» kan rulle hit igjen.
    history.replaceState({ ...history.state, timelineScroll: window.scrollY }, '');
    navigate(`/minne/${entry.id}`);
  };
  const toggleFavorite = (entry, favorite) => setFavorite(familyId, entry, favorite);

  // Det som venter i utboksen og hører hjemme i dette utvalget. Det som har feilet,
  // vises uansett filter: der må brukeren gjøre noe.
  const onServer = new Set((feed?.entries ?? []).map((entry) => entry.id));
  const pending = pendingAll.filter((item) => !onServer.has(item.id) && (item.state === 'failed' || matchesFilter(item.entry, filter)));
  const waiting = pendingAll.filter((item) => item.state === 'pending');
  const filtered = isFiltered(filter);
  const brandNew = feed && feed.entries.length === 0 && !filtered && pending.length === 0;
  const showFilters = feed ? feed.entries.length > 0 || filtered : filtered;

  let body;
  if (!feed && status.error) {
    body = html`
      <${Banner} tone="danger" action=${html`<${Button} size="sm" onClick=${() => load('first')}>Prøv igjen<//>`}>${status.error}<//>
    `;
  } else if (!feed) {
    body = html`<${ListSkeleton} />`;
  } else if (brandNew) {
    body = editable
      ? html`<${Starters} kids=${kids} />`
      : html`<${EmptyState} icon="book-heart" title="Ingen minner ennå" text="Når noen i familien skriver ned et minne, dukker det opp her." />`;
  } else if (feed.entries.length === 0) {
    body =
      pending.length > 0
        ? null
        : html`
            <${EmptyState}
              compact
              icon="search"
              title="Ingen minner her"
              text="Ingenting passer med det du har valgt."
              action=${html`<${Button} onClick=${() => setFilter({})}>Vis alle minnene<//>`}
            />
          `;
  } else {
    const groups = groupByMonth(feed.entries);
    body = html`
      ${groups.map((group, index) => {
        // Den siste måneden kan ha mer på neste side: da vet vi ikke hvor mange det blir.
        const complete = index < groups.length - 1 || !feed.nextCursor;
        return html`
          <section key=${group.key} class="tl-month">
            <${MonthHeader} label=${formatDate(`${group.key}-01`, 'month', today)} count=${complete ? group.entries.length : undefined} />
            <div class="tl-list">
              ${group.entries.map(
                (entry) => html`
                  <${EntryCard}
                    key=${entry.id}
                    entry=${entry}
                    familyId=${familyId}
                    onOpen=${open}
                    onToggleFavorite=${editable ? toggleFavorite : undefined}
                  />
                `,
              )}
            </div>
          </section>
        `;
      })}
      <div ref=${sentinelRef} class="tl-sentinel" aria-hidden="true"></div>
      ${status.moreBusy && html`<p class="tl-more" role="status"><${Spinner} size=${18} />Henter flere minner …</p>`}
      ${status.moreError &&
      html`
        <${Banner} tone="danger" class="tl-more-error" action=${html`<${Button} size="sm" onClick=${() => load('more')}>Prøv igjen<//>`}>
          ${status.moreError}
        <//>
      `}
      ${!feed.nextCursor && !filtered && feed.entries.length >= 3 && html`<p class="tl-end"><span>Her begynner minneboka</span></p>`}
    `;
  }

  return html`
    <${Page}
      title="Tidslinje"
      kicker=${family?.name}
      class="tl"
      actions=${years.length > 1 && !brandNew && html`<${YearMenu} years=${years} filter=${filter} onChange=${setFilter} />`}
    >
      <${InviteOffers} invites=${myInvites} class="tl-invites" />
      ${showFilters && html`<${Filters} filter=${filter} onChange=${setFilter} kids=${kids} />`}
      ${feed && status.error && online && html`<${Banner} tone="warn" class="tl-stale">Fikk ikke hentet det nyeste. ${status.error}<//>`}
      ${waiting.length > 0 && html`<${Waiting} items=${waiting} />`}
      ${pending.length > 0 &&
      html`
        <div class="tl-list tl-pending">
          ${pending.map((item) => html`<${PendingItem} key=${item.id} item=${item} familyId=${familyId} />`)}
        </div>
      `}
      ${body}
    <//>
  `;
}
