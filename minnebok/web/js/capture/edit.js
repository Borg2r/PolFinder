// Endring av et minne som alt er lagret: det samme skjemaet som for et nytt minne,
// også for å legge til og fjerne bilder.
//
// Her går lagringen rett til tjeneren og ikke via utboksen. En endring er sjelden
// hastverk, og et minne som ligger både på tjeneren og som «venter» i køen, ville
// stått to ganger i tidslinja. Uten nett får brukeren beskjed, og arket blir stående.

import { api, errorMessage } from '../api.js';
import { Button } from '../components/button.js';
import { Banner } from '../components/feedback.js';
import { openSheet } from '../components/overlays.js';
import { entryCache } from '../lib/entries.js';
import { useUid } from '../lib/hooks.js';
import { html, useEffect, useRef, useState } from '../lib/ui.js';
import { store } from '../store.js';
import { EntryFields, useEntryForm } from './form.js';
import { GuardedSheet } from './guarded-sheet.js';
import { VARIANTS } from './outbox.js';

const TITLES = { quote: 'Endre sitatet', milestone: 'Endre milepælen', photo: 'Endre bildet' };

function EditEntrySheet({ entry, close }) {
  const familyId = store.get().familyId;
  const formId = useUid('entry-edit');
  const form = useEntryForm({ mode: 'edit', familyId, entry });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [waiting, setWaiting] = useState(false);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  async function commit() {
    const { body, uploads } = form.editPlan();
    // Stjernen kan være satt på skjermen bak etter at arket ble åpnet.
    body.favorite = Boolean(entryCache.get(familyId, entry.id)?.favorite ?? entry.favorite);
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
      const result = await api.putEntry(familyId, entry.id, body);
      entryCache.upsert(familyId, result.entry);
      close(result.entry);
    } catch (failure) {
      if (!alive.current) return;
      setError(errorMessage(failure));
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
      title=${TITLES[entry.type] ?? 'Endre minnet'}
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
