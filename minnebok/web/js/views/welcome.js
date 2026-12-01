// Første gang: hva heter du, hva skal minneboka hete, og hvem handler den om.
// Tre korte steg, og så rett til det appen er til for – å skrive ned det første minnet.
//
// Den som er lagt til i en annens minnebok, har alt det andre på plass og blir bare
// spurt om navnet. Den som verken har en minnebok eller får lage en (privat oppsett),
// får en forklaring på hva som må til, i stedet for en blindvei.

import { ageAt, formatAge, todayIso } from '/shared/dates.js';
import { api, errorMessage } from '../api.js';
import { openCapture } from '../capture/index.js';
import { confirmUnsentBeforeLogout, forgetUnsent } from '../capture/pending.js';
import { Avatar } from '../components/avatar.js';
import { Button } from '../components/button.js';
import { Banner } from '../components/feedback.js';
import { Field, TextInput } from '../components/form.js';
import { clearPrefs } from '../lib/prefs.js';
import { html, useEffect, useRef, useState } from '../lib/ui.js';
import { navigate } from '../router.js';
import { loadSession, logout, refreshFamily, store, useStore } from '../store.js';
import { childBody, childDraft, childErrors, ChildFields, validateChildDraft } from './children.js';
import { InviteOffers } from './invites.js';
import { AuthFrame } from './login.js';

/** Stegene denne brukeren skal gjennom, bestemt én gang når velkomsten åpnes. */
function planFor(state) {
  const hasFamily = state.families.length > 0;
  // Invitert til en annens minnebok: svar på det først (eller lag din egen i stedet).
  if (!hasFamily && state.myInvites?.length > 0) return ['invites'];
  if (!hasFamily && !state.canCreateFamily) return ['waiting'];
  const steps = [];
  if (!state.user?.name) steps.push('name');
  if (!hasFamily) steps.push('family', 'child');
  return steps;
}

/** «Kari Hansen» → «Familien Hansen». Bare fornavn: ikke noe å foreslå. */
function suggestFamilyName(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? `Familien ${parts[parts.length - 1]}` : '';
}

function Steps({ plan, step }) {
  if (plan.length < 2) return null;
  const index = plan.indexOf(step);
  return html`
    <p class="welcome-steps">
      <span class="sr-only">Steg ${index + 1} av ${plan.length}</span>
      ${plan.map((name, i) => html`<span key=${name} class=${i === index ? 'welcome-step is-current' : i < index ? 'welcome-step is-done' : 'welcome-step'} aria-hidden="true"></span>`)}
    </p>
  `;
}

function NameStep({ familyName, onDone }) {
  const [name, setName] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  useEffect(() => ref.current?.focus(), []);

  const save = async (event) => {
    event.preventDefault();
    if (busy) return;
    const value = name.trim();
    if (!value) {
      setError('Skriv inn navnet ditt.');
      ref.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { user } = await api.updateMe({ name: value });
      store.set({ user });
      await onDone(user);
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };

  return html`
    <form class="login-card" onSubmit=${save} novalidate>
      <h1 class="login-title">${familyName ? `Velkommen til ${familyName}` : 'Velkommen'}</h1>
      <p class="login-lead">
        ${familyName
          ? 'Du er lagt til i minneboka. Hva skal vi kalle deg?'
          : 'Fint at du er her. Først: hva heter du?'}
      </p>
      <${Field} label="Navnet ditt" error=${error} hint="Vises for resten av familien, ved minnene du skriver ned.">
        <${TextInput}
          inputRef=${ref}
          name="name"
          autocomplete="name"
          autocapitalize="words"
          maxlength="60"
          enterkeyhint="done"
          value=${name}
          onInput=${(event) => {
            setName(event.currentTarget.value);
            setError(null);
          }}
        />
      <//>
      <${Button} type="submit" variant="primary" size="lg" block busy=${busy}>Fortsett<//>
    </form>
  `;
}

function FamilyStep({ suggestion, onDone }) {
  const [name, setName] = useState(suggestion);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.focus();
    // Forslaget er merket, så det er like lett å skrive noe annet som å beholde det.
    ref.current?.select();
  }, []);

  const save = async (event) => {
    event.preventDefault();
    if (busy) return;
    const value = name.trim();
    if (!value) {
      setError('Gi minneboka et navn.');
      ref.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.createFamily({ name: value });
      // Henter den nye minneboka inn i appen (den blir den åpne).
      const state = await loadSession();
      if (!state.familyId) throw new Error('missing');
      onDone();
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };

  return html`
    <form class="login-card" onSubmit=${save} novalidate>
      <h1 class="login-title">Hva skal minneboka hete?</h1>
      <p class="login-lead">Minneboka er familiens felles sted. Du kan invitere flere etterpå, og bytte navn når du vil.</p>
      <${Field} label="Navn på minneboka" error=${error}>
        <${TextInput}
          inputRef=${ref}
          name="family-name"
          autocomplete="off"
          autocapitalize="words"
          maxlength="60"
          enterkeyhint="done"
          placeholder="Familien Hansen"
          value=${name}
          onInput=${(event) => {
            setName(event.currentTarget.value);
            setError(null);
          }}
        />
      <//>
      <${Button} type="submit" variant="primary" size="lg" block busy=${busy}>Opprett minneboka<//>
    </form>
  `;
}

function ChildStep({ onDone }) {
  const [draft, setDraft] = useState(() => childDraft());
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const nameRef = useRef(null);
  useEffect(() => nameRef.current?.focus(), []);

  const age = formatAge(ageAt(draft.birthdate, todayIso()));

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
      await refreshFamily().catch(() => {});
      onDone(child);
    } catch (failure) {
      setErrors(childErrors(failure));
      setBusy(false);
    }
  };

  return html`
    <form class="login-card" onSubmit=${save} novalidate>
      <h1 class="login-title">Hvem handler den om?</h1>
      <p class="login-lead">Legg til det første barnet. Flere kan du legge til under Barn etterpå.</p>

      <div class="welcome-preview" data-child-color=${draft.color} aria-hidden="true">
        <${Avatar} child=${{ name: draft.name || '?', color: draft.color }} size=${56} ring />
        <span class="welcome-preview-text">
          <span class="welcome-preview-name">${draft.name.trim() || 'Navnet'}</span>
          ${age && html`<span class="welcome-preview-age t-hand">${age}</span>`}
        </span>
      </div>

      ${errors.form && html`<${Banner} tone="danger">${errors.form}<//>`}
      <div class="welcome-fields">
        <${ChildFields} draft=${draft} onChange=${setDraft} errors=${errors} setErrors=${setErrors} nameRef=${nameRef} />
      </div>
      <${Button} type="submit" variant="primary" size="lg" block busy=${busy}>Legg til og fortsett<//>
      <${Button} variant="ghost" disabled=${busy} onClick=${() => onDone(null)}>Hopp over nå<//>
    </form>
  `;
}

/**
 * Velkomsten har ingen meny rundt seg, og den som mangler minnebok slipper ikke videre
 * til «Meg». Veien ut må derfor finnes her: hvem du er logget inn som, og «Logg ut».
 */
function SignedInAs({ email }) {
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState(null);

  const leave = async () => {
    const userId = store.get().user?.id ?? null;
    if (!(await confirmUnsentBeforeLogout(userId))) return;
    setLeaving(true);
    setError(null);
    try {
      await logout();
      // Ingenting om familien skal ligge igjen på en enhet som er logget ut.
      clearPrefs();
      await forgetUnsent(userId);
    } catch (failure) {
      setError(errorMessage(failure));
      setLeaving(false);
    }
  };

  return html`
    <footer class="welcome-foot">
      <p class="welcome-foot-who">Logget inn som <span class="welcome-foot-email">${email}</span></p>
      <${Button} variant="ghost" size="sm" icon="log-out" busy=${leaving} onClick=${leave}>Logg ut<//>
      ${error && html`<p class="welcome-foot-error" role="alert">${error}</p>`}
    </footer>
  `;
}

function InvitesStep({ invites, canCreate, onJoined, onSkip }) {
  if (invites.length === 0) return null;
  return html`
    <div class="login-card">
      <h1 class="login-title">${invites.length > 1 ? 'Du er invitert' : `Du er invitert til ${invites[0].family.name}`}</h1>
      <p class="login-lead">Si ja for å bli med. Den som inviterte deg, får se at du er med.</p>
      <${InviteOffers} invites=${invites} onJoined=${() => onJoined(store.get())} class="welcome-invites" />
      ${canCreate && html`<${Button} variant="ghost" onClick=${onSkip}>Lag din egen minnebok i stedet<//>`}
    </div>
  `;
}

function Waiting({ email, onJoined }) {
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState(null);

  const check = async () => {
    setChecking(true);
    setNotice(null);
    const state = await loadSession();
    setChecking(false);
    if (state.status !== 'ready') return;
    if (state.families.length > 0 || state.myInvites.length > 0) onJoined(state);
    else setNotice('Ikke ennå. Adressen din er ikke lagt til i noen minnebok.');
  };

  return html`
    <div class="login-card">
      <h1 class="login-title">Du er ikke med i en minnebok ennå</h1>
      <p class="login-lead">
        Minnebok er privat. For å komme inn må en som har en minnebok, legge til e-postadressen din under Familie:
      </p>
      <p class="welcome-address">${email}</p>
      <p class="login-lead">Når det er gjort, er du med neste gang du åpner appen.</p>
      <p class="login-notice" role="status">${notice}</p>
      <${Button} variant="primary" size="lg" block icon="refresh" busy=${checking} onClick=${check}>Sjekk på nytt<//>
    </div>
  `;
}

export function WelcomeView() {
  const user = useStore((state) => state.user);
  const families = useStore((state) => state.families);
  const myInvites = useStore((state) => state.myInvites);
  const canCreateFamily = useStore((state) => state.canCreateFamily);
  // Planen legges én gang: underveis endrer tilstanden seg (navnet settes, minneboka
  // opprettes), og stegene skal ikke flytte seg under brukeren av den grunn.
  const [plan, setPlan] = useState(() => planFor(store.get()));
  const [step, setStep] = useState(plan[0] ?? null);
  const invitedTo = plan.length === 1 && plan[0] === 'name' ? families[0]?.name : null;

  // Ingenting å spørre om (noen åpnet /velkommen av seg selv): hjem.
  useEffect(() => {
    if (!step) navigate('/', { replace: true });
  }, [step]);

  const next = () => {
    const following = plan[plan.indexOf(step) + 1];
    if (following) setStep(following);
    else navigate('/', { replace: true });
  };

  const finishWithChild = (child) => {
    navigate('/', { replace: true });
    // Rett på sak: arket for et nytt sitat, med barnet valgt.
    if (child) openCapture('quote', { childIds: [child.id] });
  };

  // Noen la til adressen mens brukeren ventet: legg en ny plan ut fra det som gjelder nå.
  const replan = (state) => {
    const fresh = planFor(state);
    setPlan(fresh);
    setStep(fresh[0] ?? null);
  };

  // Takket nei til alle invitasjonene: videre til det som ellers ville vært neste steg.
  useEffect(() => {
    if (step === 'invites' && myInvites.length === 0) replan(store.get());
  }, [step, myInvites.length]);

  if (!step) return null;

  return html`
    <${AuthFrame} compact class="welcome" footer=${html`<${SignedInAs} email=${user?.email} />`}>
      <${Steps} plan=${plan} step=${step} />
      ${step === 'invites' &&
      html`
        <${InvitesStep}
          invites=${myInvites}
          canCreate=${canCreateFamily}
          onJoined=${replan}
          onSkip=${() => replan({ ...store.get(), myInvites: [] })}
        />
      `}
      ${step === 'waiting' && html`<${Waiting} email=${user?.email} onJoined=${replan} />`}
      ${step === 'name' && html`<${NameStep} familyName=${invitedTo} onDone=${next} />`}
      ${step === 'family' && html`<${FamilyStep} suggestion=${suggestFamilyName(user?.name)} onDone=${next} />`}
      ${step === 'child' && html`<${ChildStep} onDone=${finishWithChild} />`}
    <//>
  `;
}
