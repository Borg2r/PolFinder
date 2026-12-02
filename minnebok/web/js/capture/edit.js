// Endring av et minne som alt er lagret: det samme skjemaet som for et nytt minne,
// også for å legge til og fjerne bilder.
//
// Her går lagringen rett til tjeneren og ikke via utboksen. En endring er sjelden
// hastverk, og et minne som ligger både på tjeneren og som «venter» i køen, ville
// stått to ganger i tidslinja. Uten nett får brukeren beskjed, og arket blir stående.
//
// Andre i familien kan endre det samme minnet mens arket er åpent. Lagringen sier derfor
// hvilken versjon den bygger på (baseUpdatedAt). Har noen lagret noe annet i mellomtiden,
// flettes endringen inn i deres (mergeEdit): det bare én har endret, beholdes. Har begge
// endret det samme, sier arket fra, og neste «Lagre» bruker brukerens versjon.

import { api, errorMessage } from '../api.js';
import { Button } from '../components/button.js';
import { Banner } from '../components/feedback.js';
import { openSheet } from '../components/overlays.js';
import { entryBody, entryCache, mergeEdit } from '../lib/entries.js';
import { useUid } from '../lib/hooks.js';
import { html, useEffect, useRef, useState } from '../lib/ui.js';
import { store, useStore } from '../store.js';
import { EntryFields, useEntryForm } from './form.js';
import { GuardedSheet } from './guarded-sheet.js';
import { VARIANTS } from './outbox.js';

const TITLES = { quote: 'Endre sitatet', milestone: 'Endre milepælen', photo: 'Endre bildet' };
// Så mange ganger flettes og prøves det på nytt når andre lagrer akkurat samtidig.
const MAX_MERGES = 3;

const FIELD_NAMES = {
  text: { quote: 'sitatet', milestone: 'milepælen', photo: 'bildeteksten' },
  note: 'notatet',
  date: 'datoen',
  type: 'typen',
};

/** «sitatet og datoen» – det begge har endret. */
function conflictText(fields, type) {
  const names = fields
    .map((field) => (field === 'text' ? FIELD_NAMES.text[type] : FIELD_NAMES[field]))
    .filter(Boolean);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} og ${names.at(-1)}` : (names[0] ?? 'minnet');
  return `Noen andre har endret ${list} mens du skrev. Trykk «Lagre» igjen for å bruke din versjon, eller lukk arket for å beholde deres.`;
}

function EditEntrySheet({ entry, close }) {
  const familyId = store.get().familyId;
  const formId = useUid('entry-edit');
  const form = useEntryForm({ mode: 'edit', familyId, entry });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [waiting, setWaiting] = useState(false);
  // Hva endringen bygger på: minnet slik det var da arket ble åpnet (og slik skjemaet ville
  // sendt det uendret), og den nyeste versjonen vi kjenner til fra tjeneren.
  const opened = useRef(null);
  opened.current ??= form.editPlan().body;
  const known = useRef(entry);
  const preferMine = useRef(false);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  // Et 401 kan være gammelt: forespørselen gikk med en innlogging som er avsluttet, men
  // brukeren har logget inn på nytt i en annen fane. Da bekrefter appen innloggingen (se
  // sessionEnded i store.js), og endringen lagres på nytt – uten at brukeren må gjøre noe.
  const authFailed = useRef(false);
  const confirmed = useStore((state) => state.sessionConfirmed);
  useEffect(() => {
    if (!authFailed.current) return;
    authFailed.current = false;
    save();
  }, [confirmed]);

  /** Tar imot en nyere versjon fra tjeneren. Det brukeren har sagt ja til, gjaldt den forrige. */
  function learn(current) {
    if (!current || current.updatedAt === known.current.updatedAt) return;
    known.current = current;
    preferMine.current = false;
  }

  async function commit() {
    const { body: mine, uploads } = form.editPlan();
    // Stjernen kan være satt, eller lista hentet på nytt, på skjermen bak mens arket var åpent.
    const cached = entryCache.get(familyId, entry.id);
    if (cached && (cached.updatedAt ?? '') > (known.current.updatedAt ?? '')) learn(cached);
    setBusy(true);
    setError(null);
    try {
      for (let i = 0; i < uploads.length; i += 1) {
        const upload = uploads[i];
        if (uploads.length > 1) setProgress(`Laster opp bilde ${i + 1} av ${uploads.length} …`);
        else setProgress('Laster opp bildet …');
        for (const variant of VARIANTS) {
          await api.uploadMedia(familyId, upload.id, variant, upload.variants[variant], { takenAt: upload.takenAt ?? undefined });
        }
      }
      setProgress(null);
      for (let attempt = 0; ; attempt += 1) {
        const theirs = known.current;
        const { body, conflicts } = mergeEdit(entryBody(entry), mine, entryBody(theirs), {
          opened: opened.current,
          preferMine: preferMine.current,
        });
        if (conflicts.length > 0 && !preferMine.current) {
          preferMine.current = true;
          if (!alive.current) return;
          setError(conflictText(conflicts, entry.type));
          setBusy(false);
          return;
        }
        try {
          const result = await api.putEntry(familyId, entry.id, { ...body, baseUpdatedAt: theirs.updatedAt });
          entryCache.upsert(familyId, result.entry);
          close(result.entry);
          return;
        } catch (failure) {
          // Noen lagret rett før oss: flett inn i det som gjelder nå, og prøv igjen.
          const current = failure?.code === 'entry_conflict' ? failure.extra?.current : null;
          if (!current || attempt >= MAX_MERGES) throw failure;
          entryCache.upsert(familyId, current);
          learn(current);
        }
      }
    } catch (failure) {
      if (!alive.current) return;
      // Økta gikk ut midt i: arket blir stående over innloggingen (se closeAllSheets), så
      // teksten ikke forsvinner. Si hva som skjedde, og hva som kan gjøres. (Var svaret
      // gammelt, prøves det igjen av seg selv – se over.)
      authFailed.current = failure?.code === 'unauthorized';
      setError(
        failure?.code === 'unauthorized'
          ? 'Du er blitt logget ut, så endringen er ikke lagret. Kopier teksten om du vil ta vare på den, lukk arket og logg inn igjen.'
          : errorMessage(failure),
      );
      setProgress(null);
      setBusy(false);
    }
  }

  function save() {
    if (busy) return;
    // Ingenting er endret: ingen grunn til å spørre tjeneren.
    if (!form.dirty) {
      close();
      return;
    }
    if (!form.validate()) return;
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

  return html`
    <${GuardedSheet}
      title=${entry.type === 'photo' && (entry.media?.length ?? 0) > 1 ? 'Endre bildene' : (TITLES[entry.type] ?? 'Endre minnet')}
      dirty=${form.dirty}
      busy=${busy}
      onClose=${() => close()}
      discard=${{ title: 'Forkaste endringene?', text: 'Minnet blir som det var.', cancelLabel: 'Fortsett å endre' }}
      class="cap-edit"
      footer=${html`
        ${(progress || waiting) && html`<span class="cap-waiting" role="status">${progress ?? 'Gjør bildene klare …'}</span>`}
        <${Button} variant="primary" type="submit" form=${formId} busy=${busy || waiting} class="cap-save">Lagre<//>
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
        onKeyDown=${(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            save();
          }
        }}
      >
        ${error && html`<${Banner} tone="danger" class="cap-error">${error}<//>`}
        <${EntryFields} form=${form} autofocus=${false} />
      </form>
    <//>
  `;
}

/**
 * Åpner arket for å endre et minne.
 * @returns {Promise<object|undefined>} minnet slik tjeneren lagret det, eller undefined når arket ble lukket
 */
export function editEntry(entry) {
  return openSheet(EditEntrySheet, { entry });
}
