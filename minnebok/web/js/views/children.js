// Barna i minneboka: ett kort per barn, og skjemaet for å legge til et nytt.
//
// Skjemadelene (navn, fødselsdato, farge) brukes tre steder – her, i velkomsten og når
// en profil redigeres – og bor derfor i denne fila, så de er like overalt.

import { ageAt, daysInMonth, formatAge, formatDate, parseIsoDate, todayIso, toIsoDate } from '/shared/dates.js';
import { api, errorMessage } from '../api.js';
import { Avatar } from '../components/avatar.js';
import { Button } from '../components/button.js';
import { Banner, EmptyState, Skeleton } from '../components/feedback.js';
import { Field, TextInput } from '../components/form.js';
import { openSheet, toast } from '../components/overlays.js';
import { Page } from '../components/page.js';
import { Sheet } from '../components/sheet.js';
import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { useUid } from '../lib/hooks.js';
import { html, useEffect, useRef, useState } from '../lib/ui.js';
import { Link } from '../router.js';
import { activeChildren, canEdit, refreshFamily, store, useStore } from '../store.js';

// ---------- Fargene ----------

/** Paletten barna velger fra. Nøklene er de tjeneren kjenner; fargene bor i tokens.css. */
export const CHILD_COLORS = [
  { key: 'c1', name: 'Korall' },
  { key: 'c2', name: 'Furu' },
  { key: 'c3', name: 'Sennep' },
  { key: 'c4', name: 'Blå' },
  { key: 'c5', name: 'Plomme' },
  { key: 'c6', name: 'Sjø' },
  { key: 'c7', name: 'Rose' },
  { key: 'c8', name: 'Mose' },
];

/** Første farge ingen av barna har – samme regel som tjeneren bruker når fargen ikke er valgt. */
export function nextFreeColor(children = []) {
  const taken = new Set(children.map((child) => child.color));
  return CHILD_COLORS.find((color) => !taken.has(color.key))?.key ?? 'c1';
}

/**
 * Åtte fargeprikker der én er valgt. Ekte radioknapper under, så piltaster og
 * skjermlesere virker som de skal uten egen kode.
 * @param {{ value: string, onChange: (key: string) => void, label?: string }} props
 */
export function ColorSwatches({ value, onChange, label = 'Farge' }) {
  const name = useUid('color');
  return html`
    <div class="child-swatches" role="radiogroup" aria-label=${label}>
      ${CHILD_COLORS.map(
        (color) => html`
          <label key=${color.key} class=${cx('child-swatch', value === color.key && 'is-selected')} data-child-color=${color.key}>
            <input
              type="radio"
              class="child-swatch-input"
              name=${name}
              value=${color.key}
              checked=${value === color.key}
              onChange=${() => onChange?.(color.key)}
            />
            <span class="child-swatch-dot" aria-hidden="true">
              ${value === color.key && html`<${Icon} name="check" size=${18} strokeWidth=${2.5} />`}
            </span>
            <span class="sr-only">${color.name}</span>
          </label>
        `,
      )}
    </div>
  `;
}

// ---------- Bursdag og tall ----------

/**
 * Neste bursdag: { date, turns, days } – eller null uten fødselsdato. Født 29. februar
 * feires 28. i år uten skuddag.
 */
export function nextBirthday(birthdate, today = todayIso()) {
  const born = parseIsoDate(birthdate);
  const now = parseIsoDate(today);
  if (!born || !now || birthdate >= today) return null;
  const inYear = (year) => toIsoDate(year, born.month, Math.min(born.day, daysInMonth(year, born.month)));
  let date = inYear(now.year);
  if (date < today) date = inYear(now.year + 1);
  const next = parseIsoDate(date);
  const days = Math.round((Date.UTC(next.year, next.month - 1, next.day) - Date.UTC(now.year, now.month - 1, now.day)) / 86_400_000);
  return { date, turns: next.year - born.year, days };
}

/** «fyller 4 år om 12 dager» når bursdagen nærmer seg (innen `within` dager), ellers tom tekst. */
export function birthdaySoon(birthdate, today = todayIso(), within = 31) {
  const next = nextBirthday(birthdate, today);
  if (!next || next.days > within) return '';
  if (next.days === 0) return `fyller ${next.turns} år i dag`;
  if (next.days === 1) return `fyller ${next.turns} år i morgen`;
  return `fyller ${next.turns} år om ${next.days} dager`;
}

/** «1 sitat», «3 sitater». */
export function countLabel(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

// ---------- Skjemaet ----------

/** Et tomt utkast, eller utkastet for et barn som finnes. */
export function childDraft(child = null, others = []) {
  return {
    name: child?.name ?? '',
    birthdate: child?.birthdate ?? '',
    color: child?.color ?? nextFreeColor(others),
  };
}

/** Feil per felt, eller null når utkastet kan sendes. Tjeneren kontrollerer uansett på nytt. */
export function validateChildDraft(draft) {
  const errors = {};
  const name = draft.name.trim();
  if (!name) errors.name = 'Skriv inn navnet.';
  else if (name.length > 40) errors.name = 'Navnet er for langt (høyst 40 tegn).';
  if (draft.birthdate && !parseIsoDate(draft.birthdate)) errors.birthdate = 'Fødselsdatoen er ikke gyldig.';
  else if (draft.birthdate && draft.birthdate > todayIso()) errors.birthdate = 'Fødselsdatoen kan ikke være fram i tid.';
  return Object.keys(errors).length ? errors : null;
}

/** Utkastet slik API-et vil ha det. */
export function childBody(draft) {
  return { name: draft.name.trim(), birthdate: draft.birthdate || null, color: draft.color };
}

/** Legger en feil fra tjeneren på riktig felt når den sier hvilket, ellers som en generell melding. */
export function childErrors(failure) {
  const message = errorMessage(failure);
  if (failure?.field === 'name' || failure?.field === 'birthdate') return { [failure.field]: message };
  return { form: message };
}

/**
 * Feltene for et barn: navn, fødselsdato og farge.
 * @param {{ draft: { name: string, birthdate: string, color: string }, onChange: (draft: object) => void, errors?: object,
 *   setErrors?: (update: (errors: object) => object) => void, nameRef?: object, autofocus?: boolean }} props
 *   setErrors: feilen ved et felt tas bort så snart feltet rettes – ellers står det rødt
 *   med en gammel melding til neste forsøk.
 */
export function ChildFields({ draft, onChange, errors = {}, setErrors, nameRef, autofocus = false }) {
  const set = (patch) => {
    onChange({ ...draft, ...patch });
    if (!setErrors || !Object.keys(patch).some((key) => errors[key])) return;
    setErrors((old) => {
      const next = { ...old };
      for (const key of Object.keys(patch)) delete next[key];
      return next;
    });
  };
  return html`
    <${Field} label="Navn" error=${errors.name}>
      <${TextInput}
        inputRef=${nameRef}
        name="child-name"
        autocomplete="off"
        autocapitalize="words"
        maxlength="40"
        enterkeyhint="next"
        data-autofocus=${autofocus ? 'true' : undefined}
        value=${draft.name}
        onInput=${(event) => set({ name: event.currentTarget.value })}
      />
    <//>
    <${Field} label="Fødselsdato" optional error=${errors.birthdate} hint="Da kan vi vise hvor gammel barnet var ved hvert minne.">
      <${TextInput}
        type="date"
        name="child-birthdate"
        class="child-date"
        min="1900-01-01"
        max=${todayIso()}
        value=${draft.birthdate}
        onInput=${(event) => set({ birthdate: event.currentTarget.value })}
      />
    <//>
    <${Field} label="Farge" hint="Fargen følger barnet i tidslinja og i boka.">
      <${ColorSwatches} value=${draft.color} onChange=${(color) => set({ color })} />
    <//>
  `;
}

/** Arket «Nytt barn». Gir barnet til close() når det er lagret. */
export function AddChildSheet({ close }) {
  const formId = useUid('child-form');
  const [draft, setDraft] = useState(() => childDraft(null, store.get().children));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const nameRef = useRef(null);

  const save = async (event) => {
    event.preventDefault();
    if (busy) return;
    const invalid = validateChildDraft(draft);
    if (invalid) {
      setErrors(invalid);
      if (invalid.name) nameRef.current?.focus();
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      const { child } = await api.createChild(store.get().familyId, childBody(draft));
      // Lista hentes på nytt i bakgrunnen; feiler det, står barnet der ved neste åpning.
      await refreshFamily().catch(() => {});
      close(child);
    } catch (failure) {
      setErrors(childErrors(failure));
      setBusy(false);
    }
  };

  return html`
    <${Sheet}
      title="Nytt barn"
      onClose=${() => close()}
      dismissible=${!busy}
      footer=${html`
        <${Button} variant="ghost" disabled=${busy} onClick=${() => close()}>Avbryt<//>
        <${Button} variant="primary" type="submit" form=${formId} busy=${busy}>Legg til<//>
      `}
    >
      <form id=${formId} class="child-form" onSubmit=${save} novalidate>
        ${errors.form && html`<${Banner} tone="danger">${errors.form}<//>`}
        <${ChildFields} draft=${draft} onChange=${setDraft} errors=${errors} setErrors=${setErrors} nameRef=${nameRef} autofocus />
      </form>
    <//>
  `;
}

// ---------- Lista ----------

function Counts({ stats }) {
  if (!stats) return null;
  const items = [
    { icon: 'quote', count: stats.quote, label: countLabel(stats.quote, 'sitat', 'sitater') },
    { icon: 'milestone', count: stats.milestone, label: countLabel(stats.milestone, 'milepæl', 'milepæler') },
    { icon: 'camera', count: stats.photo, label: countLabel(stats.photo, 'bilde', 'bilder') },
  ];
  return html`
    <span class="child-card-counts" aria-label=${items.map((item) => item.label).join(', ')}>
      ${items.map(
        (item) => html`
          <span key=${item.icon} class="child-card-count" aria-hidden="true">
            <${Icon} name=${item.icon} size=${15} />
            <span class="t-num">${item.count}</span>
          </span>
        `,
      )}
    </span>
  `;
}

function ChildCard({ child, stats, today }) {
  const age = formatAge(ageAt(child.birthdate, today));
  const soon = birthdaySoon(child.birthdate, today);
  return html`
    <li>
      <${Link} href=${`/barn/${child.id}`} class="child-card" data-child-color=${child.color}>
        <${Avatar} child=${child} size=${64} ring />
        <span class="child-card-body">
          <span class="child-card-head">
            <span class="child-card-name">${child.name}</span>
            ${age && html`<span class="child-card-age t-hand">${age}</span>`}
          </span>
          ${soon
            ? html`<span class="child-card-meta is-soon"><${Icon} name="cake" size=${15} />${soon[0].toLocaleUpperCase('nb') + soon.slice(1)}</span>`
            : html`<span class="child-card-meta">
                ${child.birthdate ? `Født ${formatDate(child.birthdate, 'long')}` : 'Fødselsdato ikke lagt inn'}
              </span>`}
          <${Counts} stats=${stats} />
        </span>
        <${Icon} name="chevron-right" size=${20} class="child-card-go" />
      <//>
    </li>
  `;
}

export function ChildrenView() {
  const familyId = useStore((state) => state.familyId);
  const family = useStore((state) => state.family);
  const children = useStore((state) => state.children);
  // Rollen leses for å tegne på nytt når den endres; canEdit() gjør selve vurderingen.
  useStore((state) => state.role);
  const editable = canEdit();
  const [stats, setStats] = useState(null);
  const today = todayIso();

  // Tallene på kortene er pynt: kommer de ikke, vises kortene uten.
  useEffect(() => {
    if (!familyId) return undefined;
    let alive = true;
    api
      .stats(familyId)
      .then((result) => alive && setStats(new Map((result.children ?? []).map((row) => [row.childId, row]))))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [familyId, children.length]);

  const active = activeChildren();
  const archived = children.filter((child) => child.archived);

  const add = async () => {
    const child = await openSheet(AddChildSheet);
    if (child) toast(`${child.name} er lagt til`, { tone: 'ok' });
  };

  const addButton = editable && html`<${Button} variant="primary" icon="plus" onClick=${add}>Legg til barn<//>`;

  let body;
  if (!family) {
    body = html`
      <div class="child-cards" aria-hidden="true">
        <${Skeleton} variant="block" height=${104} />
        <${Skeleton} variant="block" height=${104} />
      </div>
    `;
  } else if (active.length === 0) {
    body = html`
      <${EmptyState}
        icon="smile"
        title="Ingen barn ennå"
        text=${editable
          ? 'Legg til barna, så kan hvert minne merkes med hvem det handler om – og hvor gamle de var.'
          : 'Når noen i familien legger til barna, dukker de opp her.'}
        action=${addButton}
      />
    `;
  } else {
    body = html`
      <ul class="child-cards">
        ${active.map((child) => html`<${ChildCard} key=${child.id} child=${child} stats=${stats?.get(child.id)} today=${today} />`)}
      </ul>
    `;
  }

  return html`
    <${Page} title="Barn" kicker=${family?.name} actions=${active.length > 0 && addButton}>
      ${body}
      ${archived.length > 0 &&
      html`
        <details class="child-archived">
          <summary class="child-archived-summary">
            <${Icon} name="chevron-right" size=${18} class="child-archived-chevron" />
            <span>Arkiverte</span>
            <span class="child-archived-count t-num">${archived.length}</span>
          </summary>
          <ul class="child-archived-list">
            ${archived.map(
              (child) => html`
                <li key=${child.id}>
                  <${Link} href=${`/barn/${child.id}`} class="child-archived-item">
                    <${Avatar} child=${child} size=${40} />
                    <span class="child-archived-name">${child.name}</span>
                    <${Icon} name="chevron-right" size=${18} class="child-card-go" />
                  <//>
                </li>
              `,
            )}
          </ul>
        </details>
      `}
    <//>
  `;
}
