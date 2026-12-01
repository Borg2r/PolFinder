// Arket for å skrive ned et nytt minne – appens viktigste skjerm. Alt her er valgt for
// fart: fra åpen app til lagret sitat er det trykk på opptaksknappen → (sitat er
// valgt) → skriv → «Lagre». Barna er forhåndsvalgt fra sist, datoen er i dag, og
// «Lagre» legger minnet i utboksen og lukker arket med en gang – sendingen skjer i
// bakgrunnen, og tåler at nettet er borte.
//
// Arket åpnes med openCapture() fra hvor som helst (skallet, barneprofilen, velkomsten)
// og tegnes av <CaptureHost/>, som står én gang i <App/>.

import { Button } from '../components/button.js';
import { Segmented } from '../components/choice.js';
import { toast } from '../components/overlays.js';
import { cx } from '../lib/cx.js';
import { useUid } from '../lib/hooks.js';
import { html, useEffect, useLayoutEffect, useRef, useState } from '../lib/ui.js';
import { canEdit, store, useStore } from '../store.js';
import { EntryFields, TYPE_OPTIONS, TYPES, useEntryForm } from './form.js';
import { GuardedSheet } from './guarded-sheet.js';
import { outbox } from './pending.js';

const TITLES = { quote: 'Nytt sitat', milestone: 'Ny milepæl', photo: 'Nytt bilde' };
// Må stemme med animasjonen i capture.css (og Sheet sin egen).
const LEAVE_MS = 180;

/** @type {{ id: number, type: string, preset: object, leaving: boolean } | null} */
let current = null;
let counter = 0;
const listeners = new Set();
/** Beskjeden om forrige lagring skal ikke ligge over arket når det åpnes igjen. */
let savedToast = null;

/**
 * Det som må finnes FØR arket er tegnet. En nettleser åpner filvelgeren – og et
 * telefontastatur kommer opp – bare mens fingeren er på skjermen. Derfor står en
 * filvelger og et usynlig «tastaturfang» klare i CaptureHost, og openCapture() bruker
 * dem i samme trykk som åpner arket.
 */
const host = {
  picker: null,
  keyboard: null,
  /** Der fokus var før arket, så det kan gå tilbake dit (og ikke bli liggende i fanget). */
  returnFocus: null,
  /** Skjemaet i det åpne arket tar imot bildene herfra. */
  onFiles: null,
  /** Bilder som kom før arket rakk å melde seg. */
  queued: null,
};

function emit() {
  for (const listener of [...listeners]) listener(current);
}

function reducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Tastaturet på telefonen kommer bare opp om et felt får fokus i selve trykket. */
function catchKeyboard() {
  const input = host.keyboard;
  if (!input || typeof matchMedia !== 'function' || !matchMedia('(pointer: coarse)').matches) return;
  try {
    input.focus({ preventScroll: true });
  } catch {
    // Ikke verre enn at brukeren trykker i feltet selv.
  }
}

/**
 * Åpner arket for et nytt minne. Kall det rett fra et trykk (ikke etter en venting),
 * så filvelgeren og tastaturet kan komme opp med en gang.
 * @param {'quote'|'milestone'|'photo'} [type] uten: sitat
 * @param {{ childIds?: string[], date?: string, text?: string, note?: string }} [preset] forhåndsutfylte verdier
 * @returns {boolean} om arket ble åpnet
 */
export function openCapture(type = 'quote', preset = {}) {
  const { role } = store.get();
  // Rollen er ikke kjent ennå (familien hentes): ikke si noe galt, bare la være.
  if (!role) return false;
  if (!canEdit()) {
    // Lesere har ingen knapp for dette, men en snarvei (?ny=sitat) kan likevel føre hit.
    toast('Du kan se minnene i denne minneboka, men ikke legge til nye.');
    return false;
  }
  if (current && !current.leaving) return false;
  savedToast?.();
  savedToast = null;
  const kind = TYPES[type] ? type : 'quote';
  host.returnFocus = document.activeElement;
  host.queued = null;
  if (kind === 'photo') host.picker?.click();
  else catchKeyboard();
  counter += 1;
  current = { id: counter, type: kind, preset: preset ?? {}, leaving: false };
  emit();
  return true;
}

/** Lukker arket (det glir ut). Det som står i det, er borte – spør først om det trengs. */
export function closeCapture() {
  if (!current || current.leaving) return;
  if (reducedMotion()) {
    current = null;
    emit();
    return;
  }
  const { id } = current;
  current = { ...current, leaving: true };
  emit();
  setTimeout(() => {
    if (current?.id !== id) return;
    current = null;
    emit();
  }, LEAVE_MS);
}

/** Arket har alt glidd ut av seg selv (Escape, kryss, trykk utenfor). */
function closeNow() {
  current = null;
  emit();
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

function savedMessage(type, count, online) {
  if (count > 1) return online ? `${count} minner er lagret` : `${count} minner er lagret på enheten og sendes når nettet er tilbake.`;
  return online ? TYPES[type].saved : `${TYPES[type].saved} på enheten og sendes når nettet er tilbake.`;
}

function CaptureSheet({ type, preset }) {
  const familyId = useStore((state) => state.familyId);
  const formId = useUid('capture');
  const form = useEntryForm({ mode: 'create', familyId, type, preset });
  const [waiting, setWaiting] = useState(false);
  const arrowKeys = useRef(false);
  // Hvert lagret minne får nye ID-er: et ekstra Ctrl+Enter mens arket glir ut, ville gitt det dobbelt.
  const committed = useRef(false);
  const formRef = useRef(form);
  formRef.current = form;

  // Bildene fra filvelgeren som åpnet seg i samme trykk som arket.
  useEffect(() => {
    host.onFiles = (files) => formRef.current.addFiles(files);
    if (host.queued) {
      formRef.current.addFiles(host.queued);
      host.queued = null;
    }
    return () => {
      host.onFiles = null;
    };
  }, []);

  function commit() {
    if (committed.current) return;
    const plans = form.plans();
    if (plans.length === 0) return;
    committed.current = true;
    const userId = store.get().user?.id ?? null;
    for (const plan of plans) {
      outbox.add({ familyId, userId, entry: plan.entry, media: plan.media }).catch(() => {
        toast('Fikk ikke lagret minnet på enheten. Prøv igjen.', { tone: 'danger' });
      });
    }
    if (form.kids.length > 0) form.rememberChildren();
    savedToast = toast(savedMessage(form.type, plans.length, store.get().online), { tone: 'ok' });
    closeCapture();
  }

  function save() {
    if (committed.current || !form.validate()) return;
    // Bildene gjøres fortsatt klare: lagre i det øyeblikket de er ferdige.
    if (form.working) {
      setWaiting(true);
      return;
    }
    commit();
  }

  useEffect(() => {
    if (!waiting || form.working) return;
    setWaiting(false);
    save();
  }, [waiting, form.working]);

  const switchType = (next) => {
    const viaArrows = arrowKeys.current;
    form.setType(next);
    if (viaArrows) return;
    // Bilde: rett til bildene. Ellers: rett til skrivingen.
    if (next === 'photo') {
      if (form.photos.length === 0) form.openPicker();
    } else {
      requestAnimationFrame(() => formRef.current.mainRef.current?.focus());
    }
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    }
  };

  return html`
    <${GuardedSheet}
      title=${TITLES[form.type]}
      hideTitle
      dirty=${form.dirty}
      onClose=${(reason) => (reason === 'discard' ? closeCapture() : closeNow())}
      class="cap-new"
      footer=${html`
        <span class="cap-shortcut" aria-hidden="true"><kbd>${IS_MAC ? '⌘' : 'Ctrl'}</kbd> + <kbd>Enter</kbd> lagrer</span>
        ${waiting && html`<span class="cap-waiting" role="status">Gjør bildene klare …</span>`}
        <${Button}
          variant="primary"
          type="submit"
          form=${formId}
          busy=${waiting}
          class="cap-save"
          aria-keyshortcuts="Control+Enter Meta+Enter"
        >
          Lagre
        <//>
      `}
    >
      <form
        id=${formId}
        class="cap-form"
        novalidate
        onSubmit=${(event) => {
          event.preventDefault();
          save();
        }}
        onKeyDown=${onKeyDown}
      >
        <div
          class="cap-type"
          onKeyDownCapture=${(event) => {
            arrowKeys.current = event.key.startsWith('Arrow');
          }}
          onPointerDownCapture=${() => {
            arrowKeys.current = false;
          }}
        >
          <${Segmented} block label="Hva vil du ta vare på?" options=${TYPE_OPTIONS} value=${form.type} onChange=${switchType} />
        </div>
        <${EntryFields} form=${form} />
      </form>
    <//>
  `;
}

/** Tegner arket når det er åpent. Står én gang, i <App/>. */
export function CaptureHost() {
  const [state, setState] = useState(current);
  const editable = useStore((s) => s.status === 'ready' && (s.role === 'owner' || s.role === 'editor'));
  const pickerRef = useRef(null);
  const keyboardRef = useRef(null);

  useEffect(() => {
    listeners.add(setState);
    setState(current);
    return () => listeners.delete(setState);
  }, []);

  useLayoutEffect(() => {
    host.picker = pickerRef.current;
    host.keyboard = keyboardRef.current;
    return () => {
      host.picker = null;
      host.keyboard = null;
    };
  }, []);

  // Rollen ble tatt fra oss (eller vi ble logget ut) mens arket sto åpent.
  useEffect(() => {
    if (current && !editable) closeNow();
  }, [editable]);

  // Arket er borte: har fokus havnet i tastaturfanget, går det tilbake dit det var.
  const open = Boolean(state);
  useLayoutEffect(() => {
    if (open) return;
    const back = host.returnFocus;
    host.returnFocus = null;
    if (document.activeElement !== host.keyboard) return;
    if (back instanceof HTMLElement && back.isConnected && back !== host.keyboard) back.focus({ preventScroll: true });
    else host.keyboard?.blur();
  }, [open]);

  const onPicked = (event) => {
    const files = Array.from(event.currentTarget.files ?? []);
    // Tøm, ellers skjer ingenting om samme bilde velges en gang til.
    event.currentTarget.value = '';
    if (files.length === 0) return;
    if (host.onFiles) host.onFiles(files);
    else host.queued = files;
  };

  return html`
    <div class="cap-host">
      <input ref=${pickerRef} type="file" accept="image/*" multiple class="sr-only" tabindex="-1" aria-hidden="true" data-capture-picker onChange=${onPicked} />
      <input ref=${keyboardRef} type="text" class="cap-keyboard" tabindex="-1" aria-hidden="true" autocomplete="off" />
      ${state &&
      editable &&
      html`
        <div class=${cx('cap-layer', state.leaving && 'is-leaving')}>
          <${CaptureSheet} key=${state.id} type=${state.type} preset=${state.preset} />
        </div>
      `}
    </div>
  `;
}
