// Skjemaet for et minne – det samme enten minnet er nytt (opptaksarket) eller endres
// (fra skjermen for ett minne). Tilstanden bor i kroken useEntryForm; EntryFields
// tegner feltene for typen som er valgt.
//
// Rekkefølgen på feltene er valgt for fart: det man skal skrive står øverst og har
// fokus, resten er forhåndsvalgt (barn fra sist, dato i dag) og kan stå urørt.

import { ageAt, dateOfTimestamp, formatDate, todayIso } from '/shared/dates.js';
import { newId } from '/shared/ids.js';
import { api } from '../api.js';
import { ChildChips, Chip, ChipRow, Segmented } from '../components/choice.js';
import { DateField } from '../components/date-field.js';
import { Spinner } from '../components/feedback.js';
import { Field, TextArea, TextInput } from '../components/form.js';
import { toast } from '../components/overlays.js';
import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { getPref, setPref } from '../lib/prefs.js';
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from '../lib/ui.js';
import { activeChildren, childById, useStore } from '../store.js';
import { prepareImage } from './image.js';
import { MILESTONE_GROUPS, milestoneGroupFor } from './milestones.js';
import { cleanText, stripOuterQuotes } from './text.js';

export { stripOuterQuotes };

/** Tjenerens grense for bilder i ett minne. */
export const MAX_PHOTOS = 30;
const TEXT_MAX = { quote: 2000, milestone: 200, photo: 2000 };
const NOTE_MAX = 2000;
const CHILDREN_PREF = 'capture-children';

export const TYPES = {
  quote: {
    label: 'Sitat',
    icon: 'quote',
    textLabel: 'Sitat',
    placeholder: 'Hva sa de?',
    who: 'Hvem sa det?',
    noteLabel: 'Sammenheng',
    notePlaceholder: 'Hva skjedde rundt? Ved middagsbordet, på vei til barnehagen …',
    missing: 'Skriv hva som ble sagt.',
    saved: 'Sitatet er lagret',
  },
  milestone: {
    label: 'Milepæl',
    icon: 'milestone',
    textLabel: 'Milepæl',
    placeholder: 'Hva klarte de?',
    who: 'Hvem?',
    noteLabel: 'Notat',
    notePlaceholder: 'Noe du vil huske fra dagen?',
    missing: 'Gi milepælen et navn.',
    saved: 'Milepælen er lagret',
  },
  photo: {
    label: 'Bilde',
    icon: 'camera',
    textLabel: 'Bildetekst',
    placeholder: 'Bildetekst – hva skjer her?',
    who: 'Hvem er med?',
    noteLabel: 'Notat',
    notePlaceholder: 'Noe du vil huske fra dagen?',
    missing: 'Velg minst ett bilde.',
    saved: 'Bildet er lagret',
  },
};

export const TYPE_OPTIONS = Object.entries(TYPES).map(([value, info]) => ({ value, label: info.label, icon: info.icon }));

// ---------- Små rene hjelpere ----------

const clean = cleanText;

/** Datoen et bilde ble tatt – hvis kameraet visste det og klokka ikke var helt på jordet. */
function photoDay(photo, today) {
  const day = dateOfTimestamp(photo.prepared?.takenAt ?? null);
  return day && day <= today && day >= '1900-01-01' ? day : null;
}

/** «12. mai, 14. mai og 17. mai» */
function listDays(days, today) {
  const names = days.map((day) => formatDate(day, 'compact', today));
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} og ${names[names.length - 1]}`;
}

function rememberedChildren(familyId) {
  const saved = getPref(CHILDREN_PREF, {});
  return Array.isArray(saved?.[familyId]) ? saved[familyId] : null;
}

function rememberChildren(familyId, ids) {
  const saved = getPref(CHILDREN_PREF, {});
  setPref(CHILDREN_PREF, { ...(saved && typeof saved === 'object' ? saved : {}), [familyId]: ids });
}

// ---------- Tilstanden ----------

/**
 * @param {object} options
 * @param {'create'|'edit'} options.mode
 * @param {string} options.familyId
 * @param {'quote'|'milestone'|'photo'} [options.type]
 * @param {object} [options.entry] minnet som endres (mode «edit»)
 * @param {{ childIds?: string[], date?: string, text?: string, note?: string }} [options.preset] forhåndsutfylt (mode «create»)
 */
export function useEntryForm({ mode, familyId, type: initialType = 'quote', entry = null, preset = {} }) {
  const today = todayIso();
  const active = useStore(() => activeChildren());
  const everyone = useStore((state) => state.children);
  // Et arkivert barn som alt står på minnet som endres, må synes – ellers kan det ikke
  // velges bort, og ChildChips ville sluppet det stille ved neste trykk.
  const kids = useMemo(() => {
    if (!entry) return active;
    const shown = new Set(active.map((child) => child.id));
    const archived = (entry.childIds ?? [])
      .filter((id) => !shown.has(id))
      .map((id) => everyone.find((child) => child.id === id))
      .filter(Boolean);
    return [...active, ...archived];
  }, [active, everyone, entry]);

  const initial = useMemo(() => {
    if (entry) {
      return {
        type: entry.type,
        text: entry.text ?? '',
        note: entry.note ?? '',
        childIds: [...(entry.childIds ?? [])],
        date: entry.date,
        photos: (entry.media ?? []).map((media) => ({ key: media.id, mediaId: media.id, status: 'ready', existing: true, media })),
      };
    }
    const present = activeChildren();
    const known = new Set(present.map((child) => child.id));
    // Sist valgte barn – det er oftest det samme barnet som sier noe morsomt i dag også.
    const wanted = preset.childIds ?? rememberedChildren(familyId) ?? (present.length === 1 ? [present[0].id] : []);
    return {
      type: TYPES[initialType] ? initialType : 'quote',
      text: preset.text ?? '',
      note: preset.note ?? '',
      childIds: wanted.filter((id) => known.has(id)),
      date: preset.date && preset.date <= today ? preset.date : today,
      photos: [],
    };
  }, []);

  const [type, setTypeState] = useState(initial.type);
  const [text, setTextState] = useState(initial.text);
  const [note, setNoteState] = useState(initial.note);
  const [noteOpen, setNoteOpen] = useState(Boolean(initial.note));
  const [childIds, setChildIds] = useState(initial.childIds);
  const [date, setDateState] = useState(initial.date);
  const [dateTouched, setDateTouched] = useState(Boolean(entry || preset.date));
  const [photos, setPhotos] = useState(initial.photos);
  const [split, setSplit] = useState('day');
  const [group, setGroup] = useState(null);
  const [errors, setErrors] = useState({});

  const fileRef = useRef(null);
  const mainRef = useRef(null);
  const noteRef = useRef(null);
  const queue = useRef([]);
  const pumping = useRef(false);
  const alive = useRef(true);
  const removed = useRef(new Set());
  const handedOver = useRef(new Set());
  const photosRef = useRef(photos);
  photosRef.current = photos;

  // Rydd opp forhåndsvisningene når arket lukkes – unntatt dem utboksen har overtatt.
  useEffect(
    () => () => {
      alive.current = false;
      for (const photo of photosRef.current) {
        const url = photo.prepared?.previewUrl;
        if (url && !handedOver.current.has(url)) URL.revokeObjectURL(url);
      }
    },
    [],
  );

  const patchPhoto = (key, patch) => setPhotos((list) => list.map((photo) => (photo.key === key ? { ...photo, ...patch } : photo)));

  // Ett bilde om gangen: tre utgaver av et tolv megapikslers bilde bruker mye minne,
  // og en telefon som går tom, laster hele siden på nytt.
  async function pump() {
    if (pumping.current) return;
    pumping.current = true;
    while (queue.current.length > 0 && alive.current) {
      const job = queue.current.shift();
      if (removed.current.has(job.key)) continue;
      try {
        const prepared = await prepareImage(job.file);
        if (!alive.current || removed.current.has(job.key)) URL.revokeObjectURL(prepared.previewUrl);
        else patchPhoto(job.key, { status: 'ready', prepared });
      } catch (error) {
        if (alive.current) patchPhoto(job.key, { status: 'error', error: error?.message || 'Fikk ikke åpnet bildet.' });
      }
    }
    pumping.current = false;
  }

  function addFiles(fileList) {
    const files = Array.from(fileList ?? []).filter((file) => file && typeof file.size === 'number');
    if (files.length === 0) return;
    const room = MAX_PHOTOS - photosRef.current.length;
    if (files.length > room) toast(`Et minne kan ha høyst ${MAX_PHOTOS} bilder. Resten ble ikke tatt med.`);
    const added = files.slice(0, Math.max(0, room)).map((file) => ({ key: newId(), mediaId: newId(), status: 'working', file }));
    if (added.length === 0) return;
    setPhotos((list) => [...list, ...added]);
    setErrors((current) => ({ ...current, photos: null }));
    queue.current.push(...added);
    pump();
  }

  function removePhoto(key) {
    removed.current.add(key);
    const photo = photosRef.current.find((item) => item.key === key);
    if (photo?.prepared?.previewUrl) URL.revokeObjectURL(photo.prepared.previewUrl);
    setPhotos((list) => list.filter((item) => item.key !== key));
  }

  const openPicker = () => fileRef.current?.click();

  const ready = photos.filter((photo) => photo.status === 'ready');
  const working = photos.some((photo) => photo.status === 'working');

  // Datoen følger det første bildet som vet når det ble tatt – til brukeren velger selv.
  // Før skjermen tegnes (layout-effekt): ellers ville bildet stå ferdig et øyeblikk med
  // dagens dato i feltet, og den som rekker å lagre da, får feil dato.
  const firstPhotoDay =
    mode === 'create' && type === 'photo' ? (ready.map((photo) => photoDay(photo, today)).find(Boolean) ?? null) : null;
  useLayoutEffect(() => {
    if (firstPhotoDay && !dateTouched) setDateState(firstPhotoDay);
  }, [firstPhotoDay, dateTouched]);

  // Bilder fra flere dager: én bunke per dag. Bilder uten dato følger datoen i skjemaet.
  const dayGroups = useMemo(() => {
    if (mode !== 'create' || type !== 'photo') return [];
    const byDay = new Map();
    for (const photo of ready) {
      const day = photoDay(photo, today) ?? date;
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day).push(photo);
    }
    return [...byDay].map(([day, list]) => ({ date: day, photos: list })).sort((a, b) => (a.date < b.date ? -1 : 1));
  }, [mode, type, photos, date, today]);
  const canSplit = dayGroups.length > 1;
  const splitting = canSplit && split === 'day';

  const setType = (next) => {
    if (!TYPES[next] || next === type) return;
    setTypeState(next);
    setErrors({});
  };
  const setText = (value) => {
    setTextState(value);
    if (errors.text) setErrors((current) => ({ ...current, text: null }));
  };
  const setDate = (value) => {
    setDateState(value);
    setDateTouched(true);
  };

  const dirty = entry
    ? clean(text) !== clean(initial.text) ||
      clean(note) !== clean(initial.note) ||
      date !== initial.date ||
      childIds.join() !== initial.childIds.join() ||
      photos.map((photo) => photo.key).join() !== initial.photos.map((photo) => photo.key).join()
    : clean(text) !== '' || clean(note) !== '' || photos.length > 0;

  /** Det ryddede innholdet, uten ID og bilder. */
  function fields() {
    let value = clean(text, type === 'milestone');
    if (type === 'quote') value = stripOuterQuotes(value);
    return { type, text: value, note: clean(note), childIds: [...childIds] };
  }

  /** @returns {boolean} true når skjemaet kan lagres. Setter feilmeldinger og fokus ellers. */
  function validate() {
    const info = TYPES[type];
    const value = fields();
    const next = {};
    if (type !== 'photo' && !value.text) next.text = info.missing;
    else if (value.text.length > TEXT_MAX[type]) next.text = `Teksten er for lang (høyst ${TEXT_MAX[type]} tegn).`;
    if (value.note.length > NOTE_MAX) next.note = `Teksten er for lang (høyst ${NOTE_MAX} tegn).`;
    if (type === 'photo' && ready.length === 0 && !working) next.photos = info.missing;
    setErrors(next);
    if (next.text) mainRef.current?.focus();
    else if (next.note) noteRef.current?.focus();
    return Object.keys(next).length === 0;
  }

  const toMedia = (photo, first) => {
    const { prepared } = photo;
    // Det første bildet vises stort på kortet: gi det en skarpere forhåndsvisning.
    let previewUrl = prepared.previewUrl;
    if (first) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(prepared.variants.medium);
    }
    handedOver.current.add(prepared.previewUrl);
    return { id: photo.mediaId, width: prepared.width, height: prepared.height, takenAt: prepared.takenAt, variants: prepared.variants, previewUrl };
  };

  /**
   * Minnene skjemaet blir til (flere når bildene deles per dag), klare for utboksen.
   * Eldste først, så det nyeste havner øverst i tidslinja.
   * @returns {Array<{ entry: object, media: object[] }>}
   */
  function plans() {
    const base = { ...fields(), favorite: false };
    if (splitting) {
      return dayGroups.map((bunch) => ({
        entry: { ...base, id: newId(), date: bunch.date },
        media: bunch.photos.map((photo, index) => toMedia(photo, index === 0)),
      }));
    }
    return [{ entry: { ...base, id: newId(), date }, media: ready.map((photo, index) => toMedia(photo, index === 0)) }];
  }

  /**
   * Endringen av et eksisterende minne: hele PUT-kroppen (tjeneren erstatter alt), og
   * bildene som er lagt til og må lastes opp først. Rekkefølgen på bildene er den i skjemaet.
   * @returns {{ body: object, uploads: Array<{ id: string, takenAt: string|null, variants: object }> }}
   */
  function editPlan() {
    const kept = photos.filter((photo) => photo.status === 'ready');
    return {
      body: { ...fields(), date, mediaIds: kept.map((photo) => photo.mediaId), favorite: Boolean(entry?.favorite) },
      uploads: kept
        .filter((photo) => !photo.existing)
        .map((photo) => ({ id: photo.mediaId, takenAt: photo.prepared.takenAt ?? null, variants: photo.prepared.variants })),
    };
  }

  // Forslagene til milepæler følger alderen til barnet det gjelder.
  const subject = childIds.map((id) => childById(id)).find((child) => child?.birthdate) ?? kids.find((child) => child.birthdate) ?? null;
  const suggestedGroup = milestoneGroupFor(subject ? ageAt(subject.birthdate, date) : null);

  return {
    mode,
    familyId,
    today,
    kids,
    type,
    setType,
    text,
    setText,
    note,
    setNote: setNoteState,
    noteOpen,
    setNoteOpen,
    childIds,
    setChildIds,
    date,
    setDate,
    photos,
    ready,
    working,
    addFiles,
    removePhoto,
    openPicker,
    fileRef,
    mainRef,
    noteRef,
    split,
    setSplit,
    canSplit,
    splitting,
    dayGroups,
    group: group ?? suggestedGroup,
    setGroup,
    errors,
    dirty,
    fields,
    validate,
    plans,
    editPlan,
    rememberChildren: () => rememberChildren(familyId, childIds),
  };
}

// ---------- Feltene ----------

function PhotoTile({ photo, index, familyId, onRemove }) {
  const src = photo.existing ? api.mediaUrl(familyId, photo.media.id, 'thumb') : photo.prepared?.previewUrl;
  const label = `Bilde ${index + 1}`;
  return html`
    <li class=${cx('cap-photo', `is-${photo.status}`)}>
      ${photo.status === 'ready' && html`<img class="cap-photo-img" src=${src} alt=${label} draggable=${false} />`}
      ${photo.status === 'working' && html`<span class="cap-photo-wait"><${Spinner} size=${20} label=${`${label} gjøres klart`} /></span>`}
      ${photo.status === 'error' && html`<span class="cap-photo-wait" role="img" aria-label=${`${label} kunne ikke leses`}><${Icon} name="image-off" size=${22} /></span>`}
      <button type="button" class="cap-photo-remove" aria-label=${`Fjern ${label.toLowerCase()}`} onClick=${() => onRemove(photo.key)}>
        <${Icon} name="x" size=${14} strokeWidth=${2.5} />
      </button>
    </li>
  `;
}

function Photos({ form }) {
  const { photos, type } = form;
  const failed = photos.find((photo) => photo.status === 'error');
  if (photos.length === 0) {
    if (type !== 'photo') return null;
    return html`
      <div class="cap-block">
        <button type="button" class=${cx('cap-drop', form.errors.photos && 'is-invalid')} onClick=${form.openPicker}>
          <span class="cap-drop-icon"><${Icon} name="images" size=${26} strokeWidth=${1.5} /></span>
          <span class="cap-drop-title">Velg bilder</span>
          <span class="cap-drop-hint">Du kan ta med flere om gangen</span>
        </button>
        ${form.errors.photos && html`<p class="field-error" role="alert"><${Icon} name="alert" size=${16} />${form.errors.photos}</p>`}
      </div>
    `;
  }
  return html`
    <div class="cap-block">
      <ul class="cap-photos" aria-label="Valgte bilder">
        ${photos.map(
          (photo, index) => html`<${PhotoTile} key=${photo.key} photo=${photo} index=${index} familyId=${form.familyId} onRemove=${form.removePhoto} />`,
        )}
        ${photos.length < MAX_PHOTOS &&
        html`
          <li class="cap-photo cap-photo-more">
            <button type="button" class="cap-photo-add" onClick=${form.openPicker} aria-label="Legg til flere bilder">
              <${Icon} name="plus" size=${22} />
            </button>
          </li>
        `}
      </ul>
      ${failed && html`<p class="field-error" role="alert"><${Icon} name="alert" size=${16} />${failed.error} Fjern det og prøv et annet.</p>`}
      ${form.errors.photos && html`<p class="field-error" role="alert"><${Icon} name="alert" size=${16} />${form.errors.photos}</p>`}
    </div>
  `;
}

function Suggestions({ form }) {
  const group = MILESTONE_GROUPS.find((item) => item.key === form.group) ?? MILESTONE_GROUPS[0];
  const current = clean(form.text, true);
  return html`
    <div class="cap-suggest">
      <div class="cap-suggest-head">
        <span class="t-caps" id="cap-suggest-label">Forslag</span>
        <label class="cap-suggest-group">
          <span class="sr-only">Aldersgruppe</span>
          <select value=${group.key} onChange=${(event) => form.setGroup(event.currentTarget.value)}>
            ${MILESTONE_GROUPS.map(
              (item) => html`<option key=${item.key} value=${item.key} selected=${item.key === group.key}>${item.label} · ${item.range}</option>`,
            )}
          </select>
          <${Icon} name="chevron-down" size=${14} />
        </label>
      </div>
      <${ChipRow} scroll label="Forslag til milepæler" class="cap-suggest-chips">
        ${group.items.map(
          (item) => html`
            <${Chip}
              key=${item}
              selected=${current === item}
              onClick=${() => {
                form.setText(current === item ? '' : item);
              }}
            >
              ${item}
            <//>
          `,
        )}
      <//>
    </div>
  `;
}

function MainText({ form, autofocus }) {
  const info = TYPES[form.type];
  const error = form.errors.text;
  const common = {
    inputRef: form.mainRef,
    value: form.text,
    'aria-label': info.textLabel,
    'aria-describedby': error ? 'cap-text-error' : undefined,
    invalid: Boolean(error),
    placeholder: info.placeholder,
    maxlength: TEXT_MAX[form.type],
    'data-autofocus': autofocus ? 'true' : undefined,
    onInput: (event) => form.setText(event.currentTarget.value),
  };
  let field;
  if (form.type === 'quote') {
    field = html`
      <div class="cap-quote">
        <span class="cap-quote-mark t-quote" aria-hidden="true">«</span>
        <${TextArea} ...${common} autoGrow rows=${2} class="cap-quote-input t-quote" autocapitalize="sentences" enterkeyhint="enter" />
      </div>
    `;
  } else if (form.type === 'milestone') {
    field = html`<${TextInput} ...${common} class="cap-title-input" autocomplete="off" autocapitalize="sentences" enterkeyhint="done" />`;
  } else {
    field = html`<${TextArea} ...${common} autoGrow rows=${1} class="cap-caption-input" autocapitalize="sentences" />`;
  }
  return html`
    <div class="cap-block">
      ${field}
      ${error && html`<p class="field-error" id="cap-text-error" role="alert"><${Icon} name="alert" size=${16} />${error}</p>`}
    </div>
  `;
}

function SplitChoice({ form }) {
  const days = form.dayGroups.map((bunch) => bunch.date);
  return html`
    <${Field}
      label=${`Bildene er fra ${days.length} ulike dager`}
      hint=${form.splitting ? `Blir ${days.length} minner: ${listDays(days, form.today)}.` : 'Alle bildene samles i ett minne med datoen under.'}
    >
      <${Segmented}
        block
        value=${form.split}
        onChange=${form.setSplit}
        options=${[
          { value: 'day', label: 'Ett minne per dag' },
          { value: 'one', label: 'Samle i ett minne' },
        ]}
      />
    <//>
  `;
}

/**
 * Feltene for typen som er valgt. Fila-velgeren ligger alltid i skjemaet (skjult), så
 * den kan åpnes rett fra et trykk.
 * @param {{ form: ReturnType<typeof useEntryForm>, autofocus?: boolean }} props
 */
export function EntryFields({ form, autofocus = true }) {
  const info = TYPES[form.type];
  const isPhoto = form.type === 'photo';

  return html`
    <input
      ref=${form.fileRef}
      type="file"
      accept="image/*"
      multiple
      hidden
      data-capture-files
      onChange=${(event) => {
        form.addFiles(event.currentTarget.files);
        // Tøm, ellers skjer ingenting om samme bilde velges en gang til.
        event.currentTarget.value = '';
      }}
    />

    ${isPhoto && html`<${Photos} form=${form} />`}
    <${MainText} form=${form} autofocus=${autofocus && !isPhoto} />
    ${form.type === 'milestone' && html`<${Suggestions} form=${form} />`}

    ${form.kids.length > 0 &&
    html`
      <${Field} label=${info.who}>
        <${ChildChips} value=${form.childIds} onChange=${form.setChildIds} options=${form.kids} label=${info.who} />
      <//>
    `}

    ${form.canSplit && html`<${SplitChoice} form=${form} />`}
    ${!form.splitting &&
    html`
      <${Field} label="Når?">
        <${DateField} value=${form.date} onChange=${form.setDate} />
      <//>
    `}

    ${form.noteOpen &&
    html`
      <${Field} label=${info.noteLabel} optional error=${form.errors.note}>
        <${TextArea}
          inputRef=${form.noteRef}
          autoGrow
          rows=${2}
          value=${form.note}
          placeholder=${info.notePlaceholder}
          maxlength=${NOTE_MAX}
          onInput=${(event) => form.setNote(event.currentTarget.value)}
        />
      <//>
    `}

    ${!isPhoto && html`<${Photos} form=${form} />`}

    ${(!form.noteOpen || (!isPhoto && form.photos.length === 0)) &&
    html`
      <div class="cap-extras">
        ${!form.noteOpen &&
        html`
          <button
            type="button"
            class="cap-extra"
            onClick=${() => {
              form.setNoteOpen(true);
              requestAnimationFrame(() => form.noteRef.current?.focus());
            }}
          >
            <${Icon} name="plus" size=${16} />${info.noteLabel}
          </button>
        `}
        ${!isPhoto &&
        form.photos.length === 0 &&
        html`<button type="button" class="cap-extra" onClick=${form.openPicker}><${Icon} name="image-plus" size=${16} />Bilde</button>`}
      </div>
    `}
  `;
}
