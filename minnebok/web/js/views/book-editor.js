// Bokredigereren (/bok/:id): her blir forslaget til familiens egen bok.
//
// Skjermen henter boka og året den bygger på, og gir resten til editoren i
// js/book/editor/: én kontroller (controller.js) med to ansikter – mobil (phone.js) og
// stor skjerm (desktop.js). Den som bare kan se, får den samme visningen uten noe å
// endre med: bla i boka og skriv den ut.
//
// Skjermen vises uten appens meny (layout 'bare'), så den har sin egen vei tilbake.

import { errorMessage, api } from '../api.js';
import { ensureEntries, referencedEntryIds, useBook } from '../book/book-data.js';
import { readOnlySession, useEditor } from '../book/editor/controller.js';
import { replaceQuestion, restoreQuestion } from '../book/editor/chrome.js';
import { DesktopEditor } from '../book/editor/desktop.js';
import { PhoneEditor } from '../book/editor/phone.js';
import { EditorSession } from '../book/editor/session.js';
import { Button } from '../components/button.js';
import { EmptyState, Spinner } from '../components/feedback.js';
import { ask, confirm, toast } from '../components/overlays.js';
import { useMediaQuery } from '../lib/hooks.js';
import { html, useEffect, useMemo, useRef } from '../lib/ui.js';
import { canEdit, useStore } from '../store.js';

/** Fra denne bredden får editoren tre felt: sidelista, oppslaget og verktøyene. */
const DESKTOP = '(min-width: 960px)';

function Editor({ book, ctx, familyId, userId, editable, desktop, initialIndex }) {
  const session = useMemo(
    () =>
      editable
        ? new EditorSession({
            api,
            familyId,
            book,
            userId,
            askReplace: async (info) => ((await confirm(replaceQuestion(info))) ? 'mine' : 'theirs'),
            // Bare «Behold boka slik den er» glemmer kopien. Går brukeren fra spørsmålet,
            // kommer det igjen neste gang boka åpnes.
            askRestore: async (info) => {
              const answer = await ask(restoreQuestion(info));
              return answer === true ? 'mine' : answer === false ? 'theirs' : 'later';
            },
          })
        : readOnlySession(book.doc),
    [],
  );
  useEffect(() => {
    if (session.getState().restored) toast('Endringer som ikke var lagret sist, er hentet fram igjen.');
    return () => session.dispose?.();
  }, []);
  // Et 401 som viste seg å være gammelt (se sessionEnded i store.js): lagringen stoppet på
  // det, men brukeren er fortsatt innlogget. Prøv igjen, i stedet for å bli stående med
  // «Du må logge inn» til brukeren trykker «Prøv igjen».
  const confirmed = useStore((state) => state.sessionConfirmed);
  const seenConfirmed = useRef(confirmed);
  useEffect(() => {
    if (confirmed === seenConfirmed.current) return;
    seenConfirmed.current = confirmed;
    if (session.getState().save === 'error') session.retry?.();
  }, [confirmed]);

  const ed = useEditor({ session, ctx, readOnly: !editable, initialIndex, desktop, familyId, bookId: book.id });

  // useBook slår opp minnene boka pekte på da den ble åpnet. Et minne som er lagt inn under
  // redigeringen, kan også bli slettet eller få en dato i et annet år mens editoren er åpen –
  // da må det slås opp herfra, ellers står plassen som «fikk ikke hentet minnet» resten av
  // økta. Bare det som ikke er i året (og ikke er avklart), hentes.
  const refKey = referencedEntryIds(ed.doc).join(',');
  useEffect(() => {
    ensureEntries(familyId, book.doc.year, refKey ? refKey.split(',') : []).catch(() => {});
  }, [refKey, ctx]);

  return desktop ? html`<${DesktopEditor} ed=${ed} />` : html`<${PhoneEditor} ed=${ed} />`;
}

export function BookEditorView({ params, query }) {
  const familyId = useStore((state) => state.familyId);
  const userId = useStore((state) => state.user?.id ?? null);
  useStore((state) => state.role);
  const editable = canEdit();
  const desktop = useMediaQuery(DESKTOP);
  const { status, book, ctx, error, reload } = useBook(familyId, params.id);

  if (status === 'error' && (!book || !ctx)) {
    const missing = error?.status === 404;
    return html`
      <div class="ed-state">
        <${EmptyState}
          icon=${missing ? 'book' : 'wifi-off'}
          title=${missing ? 'Fant ikke boka' : 'Fikk ikke hentet boka'}
          text=${missing ? 'Den kan være slettet, eller lenken er feil.' : errorMessage(error)}
          action=${missing
            ? html`<${Button} href="/boker" icon="arrow-left">Til bøkene<//>`
            : html`<${Button} variant="primary" icon="refresh" onClick=${reload}>Prøv igjen<//>`}
        />
      </div>
    `;
  }
  if (!book || !ctx) {
    return html`
      <div class="ed-state" role="status" aria-label="Henter boka">
        <${Spinner} size=${28} />
        <p class="ed-state-text">Henter boka …</p>
      </div>
    `;
  }

  const side = Number.parseInt(query?.side, 10);
  const initialIndex = Number.isInteger(side) && side > 0 ? side - 1 : 0;
  // Ny nøkkel = ny økt: bytter man fra å kunne se til å kunne redigere, starter editoren på nytt.
  return html`
    <${Editor}
      key=${`${book.id}|${editable ? 'edit' : 'view'}`}
      book=${book}
      ctx=${ctx}
      familyId=${familyId}
      userId=${userId}
      editable=${editable}
      desktop=${desktop}
      initialIndex=${initialIndex}
    />
  `;
}
