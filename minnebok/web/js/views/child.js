// Profilen til ett barn: hvem det er, hvor gammelt akkurat nå, og alt som er skrevet ned
// om det – milepælene som en tidslinje med alderen ved hver, sitatene og bildene.

import { ageAt, formatAge, formatDate, todayIso } from '/shared/dates.js';
import { newId } from '/shared/ids.js';
import { api, errorMessage } from '../api.js';
import { openCapture } from '../capture/index.js';
import { Avatar } from '../components/avatar.js';
import { Button, IconButton } from '../components/button.js';
import { Segmented } from '../components/choice.js';
import { EntryCard, Seal } from '../components/entry-card.js';
import { Banner, EmptyState, Loading, Skeleton } from '../components/feedback.js';
import { Menu } from '../components/menu.js';
import { confirm, openSheet, toast } from '../components/overlays.js';
import { Page } from '../components/page.js';
import { Photo } from '../components/photo.js';
import { Sheet } from '../components/sheet.js';
import { Icon } from '../icons.js';
import { useUid } from '../lib/hooks.js';
import { html, useCallback, useEffect, useRef, useState } from '../lib/ui.js';
import { Link, navigate } from '../router.js';
import { canEdit, isOwner, refreshFamily, store, useStore } from '../store.js';
import { birthdaySoon, childBody, childDraft, childErrors, ChildFields, validateChildDraft } from './children.js';

const TABS = [
  { value: 'milestone', label: 'Milepæler' },
  { value: 'quote', label: 'Sitater' },
  { value: 'photo', label: 'Bilder' },
];

// Hvor mange minner som hentes om gangen. Bilder er små og mange; kort er store.
const PAGE_SIZE = { milestone: 20, quote: 12, photo: 18 };

const CAPTURE = [
  { type: 'quote', label: 'Sitat', hint: 'Noe de sa', icon: 'quote' },
  { type: 'milestone', label: 'Milepæl', hint: 'Noe de klarte', icon: 'milestone' },
  { type: 'photo', label: 'Bilde', hint: 'Noe dere så', icon: 'camera' },
];

const EMPTY = {
  milestone: { icon: 'milestone', title: 'Ingen milepæler ennå', text: 'Første smil, første skritt, første skoledag – de havner her, med alderen ved siden av.' },
  quote: { icon: 'quote', title: 'Ingen sitater ennå', text: 'Det de sier forsvinner fort. Skriv det ned mens du husker det.' },
  photo: { icon: 'camera', title: 'Ingen bilder ennå', text: 'Bildene du legger inn av barnet, samles her.' },
};

/** Til den som bare kan se (besteforeldre): ikke be dem gjøre noe de ikke kan. */
function emptyText(type, name, editable) {
  if (editable) return EMPTY[type].text;
  if (type === 'milestone') return `Når noen skriver ned noe ${name} har klart, dukker det opp her – med alderen ved siden av.`;
  if (type === 'quote') return `Når noen skriver ned noe ${name} har sagt, dukker det opp her.`;
  return `Når noen legger inn bilder av ${name}, samles de her.`;
}

// ---------- Henting av minnene ----------

/**
 * Minnene til barnet, én liste per type, hentet først når fanen åpnes og husket mens
 * profilen er oppe (så det ikke blinker når man blar mellom fanene).
 */
function useChildEntries(familyId, childId) {
  const [lists, setLists] = useState({});
  const listsRef = useRef(lists);
  listsRef.current = lists;
  // Økes når listene nullstilles, så svar som er underveis for de gamle, blir forkastet.
  const epoch = useRef(0);

  const load = useCallback(
    async (type, more = false) => {
      const current = listsRef.current[type];
      if (more && (!current?.cursor || current.loadingMore)) return;
      if (!more && current?.status === 'loading') return;
      const started = epoch.current;
      setLists((all) => ({
        ...all,
        [type]: more ? { ...all[type], loadingMore: true, error: null } : { items: [], cursor: null, status: 'loading' },
      }));
      try {
        const result = await api.entries(familyId, {
          childId,
          type,
          limit: PAGE_SIZE[type],
          cursor: more ? current.cursor : undefined,
        });
        if (epoch.current !== started) return;
        setLists((all) => ({
          ...all,
          [type]: {
            items: more ? [...(all[type]?.items ?? []), ...result.entries] : result.entries,
            cursor: result.nextCursor ?? null,
            status: 'ready',
          },
        }));
      } catch (failure) {
        if (epoch.current !== started) return;
        const message = errorMessage(failure);
        setLists((all) => ({
          ...all,
          [type]: more ? { ...all[type], loadingMore: false, error: message } : { items: [], cursor: null, status: 'error', error: message },
        }));
      }
    },
    [familyId, childId],
  );

  const reset = useCallback(() => {
    epoch.current += 1;
    setLists({});
  }, []);

  return { lists, load, reset };
}

// ---------- Fanene ----------

function Milestones({ items, child }) {
  return html`
    <ol class="child-timeline">
      ${items.map((entry) => {
        const age = formatAge(ageAt(child.birthdate, entry.date));
        const [media] = entry.media ?? [];
        return html`
          <li key=${entry.id} class="child-ms">
            <span class="child-ms-mark" aria-hidden="true"><${Seal} size=${30} /></span>
            <${Link} href=${`/minne/${entry.id}`} class="child-ms-body">
              <span class="child-ms-text">
                <span class="child-ms-when">
                  ${age && html`<span class="child-ms-age t-hand">${age}</span>`}
                  <time class="child-ms-date" datetime=${entry.date}>${formatDate(entry.date, 'long')}</time>
                </span>
                <span class="child-ms-title">${entry.text}</span>
                ${entry.note && html`<span class="child-ms-note">${entry.note}</span>`}
              </span>
              ${media && html`<${Photo} framed media=${media} variant="thumb" ratio=${1} alt="" class="child-ms-photo" />`}
            <//>
          </li>
        `;
      })}
    </ol>
  `;
}

function Quotes({ items, child }) {
  return html`
    <div class="child-quotes">
      ${items.map(
        (entry) => html`<${EntryCard} key=${entry.id} entry=${entry} kids=${[child]} onOpen=${() => navigate(`/minne/${entry.id}`)} />`,
      )}
    </div>
  `;
}

function Photos({ items, child }) {
  // Én rute per bildeminne (det er det tallet øverst teller). Har minnet flere bilder,
  // vises det første med et lite merke – resten ligger ett trykk unna.
  return html`
    <ul class="child-photos">
      ${items.map((entry) => {
        const media = entry.media ?? [];
        if (media.length === 0) return null;
        const date = formatDate(entry.date, 'long');
        return html`
          <li key=${entry.id}>
            <${Link}
              href=${`/minne/${entry.id}`}
              class="child-photo"
              aria-label=${media.length > 1 ? `Åpne ${media.length} bilder fra ${date}` : `Åpne bildet fra ${date}`}
            >
              <${Photo} framed media=${media[0]} variant="thumb" ratio=${1} alt=${entry.text || `Bilde av ${child.name}`}>
                ${media.length > 1 &&
                html`<span class="child-photo-more" aria-hidden="true"><${Icon} name="images" size=${13} />${media.length}</span>`}
              <//>
            <//>
          </li>
        `;
      })}
    </ul>
  `;
}

function ListSkeleton({ type }) {
  if (type === 'photo') {
    return html`
      <div class="child-photos" aria-hidden="true">
        ${[0, 1, 2, 3, 4, 5].map((i) => html`<${Skeleton} key=${i} variant="block" class="child-photo-skeleton" />`)}
      </div>
    `;
  }
  return html`
    <div class="child-quotes" aria-hidden="true">
      <${Skeleton} variant="block" height=${type === 'quote' ? 132 : 84} />
      <${Skeleton} variant="block" height=${type === 'quote' ? 132 : 84} />
    </div>
  `;
}

function TabPanel({ type, list, child, editable, onMore, onRetry }) {
  if (!list || list.status === 'loading') return html`<${ListSkeleton} type=${type} />`;
  if (list.status === 'error') {
    return html`
      <${Banner} tone="danger" action=${html`<${Button} size="sm" onClick=${onRetry}>Prøv igjen<//>`}>${list.error}<//>
    `;
  }
  if (list.items.length === 0) {
    const empty = EMPTY[type];
    return html`
      <${EmptyState}
        compact
        icon=${empty.icon}
        title=${empty.title}
        text=${emptyText(type, child.name, editable)}
        action=${editable &&
        !child.archived &&
        html`<${Button} icon="plus" onClick=${() => openCapture(type, { childIds: [child.id] })}>
          ${type === 'quote' ? 'Skriv ned et sitat' : type === 'milestone' ? 'Legg til en milepæl' : 'Legg til et bilde'}
        <//>`}
      />
    `;
  }
  const List = type === 'milestone' ? Milestones : type === 'quote' ? Quotes : Photos;
  return html`
    <${List} items=${list.items} child=${child} />
    ${list.error && html`<${Banner} tone="danger" class="child-more-error">${list.error}<//>`}
    ${list.cursor &&
    html`
      <div class="child-more">
        <${Button} busy=${list.loadingMore} onClick=${onMore}>Vis flere<//>
      </div>
    `}
  `;
}

// ---------- Redigering ----------

/**
 * Arket «Rediger profilen». Gir 'saved', 'archived', 'restored' eller 'deleted' til close().
 */
function EditChildSheet({ child, close }) {
  const formId = useUid('child-edit');
  const familyId = store.get().familyId;
  const [draft, setDraft] = useState(() => childDraft(child));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(null); // null | 'save' | 'photo' | 'archive' | 'delete'
  // Nytt bilde som er valgt, men ikke lastet opp: { variants, previewUrl }.
  const [picked, setPicked] = useState(null);
  const [removePhoto, setRemovePhoto] = useState(false);
  const [photoError, setPhotoError] = useState(null);
  const fileRef = useRef(null);
  const nameRef = useRef(null);
  const pickedRef = useRef(null);
  pickedRef.current = picked;

  // Forhåndsvisningen er en blob:-adresse vi eier: slipp den når arket lukkes.
  useEffect(() => () => pickedRef.current && URL.revokeObjectURL(pickedRef.current.previewUrl), []);

  const hasPhoto = picked || (child.avatarMediaId && !removePhoto);
  const preview = {
    name: draft.name || child.name,
    color: draft.color,
    avatarMediaId: removePhoto ? null : child.avatarMediaId,
    avatarUrl: picked?.previewUrl,
  };

  const pick = async (event) => {
    const [file] = event.currentTarget.files ?? [];
    // Tøm feltet, så samme fil kan velges en gang til (etter en feil).
    event.currentTarget.value = '';
    if (!file) return;
    setBusy('photo');
    setPhotoError(null);
    try {
      // Bildebehandlingen hentes først når noen faktisk bytter bilde.
      const { prepareImage } = await import('../capture/image.js');
      const prepared = await prepareImage(file);
      if (pickedRef.current) URL.revokeObjectURL(pickedRef.current.previewUrl);
      setPicked({ variants: prepared.variants, previewUrl: prepared.previewUrl });
      setRemovePhoto(false);
    } catch (failure) {
      // prepareImage skriver meldingene sine for brukeren.
      setPhotoError(failure instanceof Error && failure.message ? failure.message : 'Fikk ikke åpnet bildet.');
    } finally {
      setBusy(null);
    }
  };

  const dropPhoto = () => {
    if (picked) URL.revokeObjectURL(picked.previewUrl);
    setPicked(null);
    setRemovePhoto(true);
    setPhotoError(null);
  };

  const save = async (event) => {
    event.preventDefault();
    if (busy) return;
    const invalid = validateChildDraft(draft);
    if (invalid) {
      setErrors(invalid);
      if (invalid.name) nameRef.current?.focus();
      return;
    }
    setBusy('save');
    setErrors({});
    try {
      const patch = childBody(draft);
      if (picked) {
        // Bildet lastes opp under en ny ID og knyttes til profilen etterpå. De to små
        // utgavene er alt et rundt profilbilde trenger.
        const mediaId = newId();
        await Promise.all([
          api.uploadMedia(familyId, mediaId, 'thumb', picked.variants.thumb),
          api.uploadMedia(familyId, mediaId, 'medium', picked.variants.medium),
        ]);
        patch.avatarMediaId = mediaId;
      } else if (removePhoto && child.avatarMediaId) {
        patch.avatarMediaId = null;
      }
      await api.updateChild(familyId, child.id, patch);
      await refreshFamily().catch(() => {});
      close('saved');
    } catch (failure) {
      setErrors(failure?.field === 'avatarMediaId' ? { form: errorMessage(failure) } : childErrors(failure));
      setBusy(null);
    }
  };

  const setArchived = async (archived) => {
    if (busy) return;
    setBusy('archive');
    setErrors({});
    try {
      await api.updateChild(familyId, child.id, { archived });
      await refreshFamily().catch(() => {});
      close(archived ? 'archived' : 'restored');
    } catch (failure) {
      setErrors({ form: errorMessage(failure) });
      setBusy(null);
    }
  };

  const remove = async () => {
    if (busy) return;
    const ok = await confirm({
      title: `Slette profilen til ${child.name}?`,
      text: `Minnene blir stående, men er ikke lenger merket med ${child.name}. Dette kan ikke angres. Vil du bare rydde, kan du arkivere i stedet.`,
      confirmLabel: 'Slett profilen',
      danger: true,
    });
    if (!ok) return;
    setBusy('delete');
    setErrors({});
    try {
      await api.deleteChild(familyId, child.id);
      await refreshFamily().catch(() => {});
      close('deleted');
    } catch (failure) {
      setErrors({ form: errorMessage(failure) });
      setBusy(null);
    }
  };

  return html`
    <${Sheet}
      title="Rediger profilen"
      onClose=${() => close()}
      dismissible=${!busy}
      footer=${html`
        <${Button} variant="ghost" disabled=${Boolean(busy)} onClick=${() => close()}>Avbryt<//>
        <${Button} variant="primary" type="submit" form=${formId} busy=${busy === 'save'} disabled=${Boolean(busy) && busy !== 'save'}>
          Lagre
        <//>
      `}
    >
      <form id=${formId} class="child-form" onSubmit=${save} novalidate>
        ${errors.form && html`<${Banner} tone="danger">${errors.form}<//>`}

        <div class="child-edit-photo" data-child-color=${draft.color}>
          <${Avatar} child=${preview} size=${72} ring />
          <div class="child-edit-photo-actions">
            <input
              ref=${fileRef}
              type="file"
              class="sr-only"
              accept="image/*"
              tabindex="-1"
              aria-hidden="true"
              data-testid="child-photo-input"
              onChange=${pick}
            />
            <${Button} size="sm" icon="camera" busy=${busy === 'photo'} disabled=${Boolean(busy)} onClick=${() => fileRef.current?.click()}>
              ${hasPhoto ? 'Bytt bilde' : 'Velg profilbilde'}
            <//>
            ${hasPhoto &&
            html`<${Button} size="sm" variant="ghost" disabled=${Boolean(busy)} onClick=${dropPhoto}>Fjern bildet<//>`}
          </div>
          ${photoError && html`<p class="field-error child-edit-photo-error" role="alert"><${Icon} name="alert" size=${16} />${photoError}</p>`}
        </div>

        <${ChildFields} draft=${draft} onChange=${setDraft} errors=${errors} setErrors=${setErrors} nameRef=${nameRef} />

        <div class="child-edit-more">
          <div class="child-edit-row">
            <p class="child-edit-row-text">
              ${child.archived
                ? `${child.name} er arkivert og vises ikke når du skriver ned nye minner.`
                : `Arkiver for å skjule ${child.name} fra valgene når du skriver ned minner. Minnene blir stående.`}
            </p>
            <${Button}
              size="sm"
              icon=${child.archived ? 'unarchive' : 'archive'}
              busy=${busy === 'archive'}
              disabled=${Boolean(busy)}
              onClick=${() => setArchived(!child.archived)}
            >
              ${child.archived ? 'Hent tilbake' : 'Arkiver'}
            <//>
          </div>
          ${isOwner() &&
          html`
            <div class="child-edit-row">
              <p class="child-edit-row-text">Slett profilen for godt. Minnene beholdes, uten merkingen.</p>
              <${Button} size="sm" variant="ghost" class="child-edit-delete" icon="trash" busy=${busy === 'delete'} disabled=${Boolean(busy)} onClick=${remove}>
                Slett
              <//>
            </div>
          `}
        </div>
      </form>
    <//>
  `;
}

// ---------- Skjermen ----------

function Stat({ count, one, many }) {
  return html`
    <div class="child-stat">
      <dt class="child-stat-label t-caps">${count === 1 ? one : many}</dt>
      <dd class="child-stat-count t-num">${count ?? '–'}</dd>
    </div>
  `;
}

export function ChildView({ params }) {
  const familyId = useStore((state) => state.familyId);
  const family = useStore((state) => state.family);
  const child = useStore((state) => state.children.find((item) => item.id === params.id) ?? null);
  // Rollen leses for å tegne på nytt når den endres; canEdit() gjør selve vurderingen.
  useStore((state) => state.role);
  const editable = canEdit();
  const [tab, setTab] = useState('milestone');
  const [stats, setStats] = useState(null);
  const statsRef = useRef(null);
  const { lists, load, reset } = useChildEntries(familyId, params.id);
  const today = todayIso();

  // Tallene øverst. Endrer de seg (et minne er lagt til eller slettet et annet sted i
  // appen), hentes listene på nytt – ellers får de stå i fred.
  const refreshStats = useCallback(async () => {
    if (!familyId) return;
    try {
      const result = await api.stats(familyId);
      const mine = (result.children ?? []).find((row) => row.childId === params.id) ?? null;
      const before = statsRef.current;
      statsRef.current = mine;
      setStats(mine);
      if (before && mine && (before.quote !== mine.quote || before.milestone !== mine.milestone || before.photo !== mine.photo)) reset();
    } catch {
      // Tallene er pynt: uten dem vises en strek.
    }
  }, [familyId, params.id, reset]);

  useEffect(() => {
    refreshStats();
  }, [refreshStats]);

  // Et minne kan være lagt til mens profilen sto åpen: fra arket for nytt minne (siden
  // låses opp når arket lukkes), eller fra en annen enhet (appen hentes fram igjen).
  // Lagringen går i bakgrunnen, så vi ser etter med en gang og en gang til litt senere.
  useEffect(() => {
    let timer = 0;
    const root = document.documentElement;
    let locked = root.classList.contains('is-locked');
    const check = () => {
      refreshStats();
      clearTimeout(timer);
      timer = setTimeout(refreshStats, 2500);
    };
    const observer = new MutationObserver(() => {
      const now = root.classList.contains('is-locked');
      if (locked && !now) check();
      locked = now;
    });
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    const onVisible = () => document.visibilityState === 'visible' && refreshStats();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshStats]);

  const active = lists[tab];
  useEffect(() => {
    if (familyId && child && !active) load(tab);
  }, [familyId, Boolean(child), tab, active === undefined, load]);

  if (!family) return html`<${Loading} class="view-loading" />`;
  if (!child) {
    return html`
      <${Page}>
        <${EmptyState}
          icon="smile"
          title="Fant ikke barnet"
          text="Profilen kan være slettet, eller så hører den til en annen minnebok."
          action=${html`<${Button} href="/barn" icon="arrow-left">Til barna<//>`}
        />
      <//>
    `;
  }

  const age = formatAge(ageAt(child.birthdate, today));
  const soon = birthdaySoon(child.birthdate, today);

  const edit = async () => {
    const result = await openSheet(EditChildSheet, { child });
    if (result === 'saved') toast('Profilen er lagret', { tone: 'ok' });
    else if (result === 'archived') toast(`${child.name} er arkivert`);
    else if (result === 'restored') toast(`${child.name} er hentet tilbake`, { tone: 'ok' });
    else if (result === 'deleted') {
      toast(`Profilen til ${child.name} er slettet`);
      navigate('/barn', { replace: true });
    }
  };

  return html`
    <${Page} class="child-page">
      <header class="child-head" data-child-color=${child.color}>
        <${Avatar} child=${child} size=${104} ring class="child-head-avatar" />
        <div class="child-head-text">
          <h1 class="child-name">${child.name}</h1>
          ${age && html`<p class="child-age t-hand">${age}</p>`}
          <p class="child-born">
            ${child.birthdate ? html`<span>Født ${formatDate(child.birthdate, 'long')}</span>` : html`<span>Fødselsdato ikke lagt inn</span>`}
            ${soon && html`<span class="child-soon"><${Icon} name="cake" size=${16} />${soon}</span>`}
          </p>
        </div>
        ${editable && html`<${IconButton} icon="edit" label="Rediger profilen" variant="soft" class="child-head-edit" onClick=${edit} />`}
      </header>

      ${child.archived &&
      html`
        <${Banner} icon="archive" class="child-archived-note">
          ${child.name} er arkivert. Minnene er her fortsatt, men profilen vises ikke når du skriver ned nye.
        <//>
      `}

      <dl class="child-stats" aria-label=${`Minner om ${child.name}`}>
        <${Stat} count=${stats?.milestone} one="milepæl" many="milepæler" />
        <${Stat} count=${stats?.quote} one="sitat" many="sitater" />
        <${Stat} count=${stats?.photo} one="bilde" many="bilder" />
      </dl>

      ${editable &&
      !child.archived &&
      html`
        <${Menu}
          class="child-new"
          align="start"
          label=${`Nytt minne om ${child.name}`}
          items=${CAPTURE.map((item) => ({
            label: item.label,
            hint: item.hint,
            icon: item.icon,
            onSelect: () => openCapture(item.type, { childIds: [child.id] }),
          }))}
          trigger=${(props) => html`<${Button} variant="primary" icon="plus" block ...${props}>Nytt minne om ${child.name}<//>`}
        />
      `}

      <div class="child-tabs">
        <${Segmented} block label=${`Minner om ${child.name}`} options=${TABS} value=${tab} onChange=${setTab} />
      </div>

      <section class="child-panel" aria-label=${TABS.find((item) => item.value === tab).label}>
        <${TabPanel}
          type=${tab}
          list=${active}
          child=${child}
          editable=${editable}
          onMore=${() => load(tab, true)}
          onRetry=${() => load(tab)}
        />
      </section>
    <//>
  `;
}
