// Bøkene: familiens fotobøker som små bøker på en hylle, og veien til en ny.
//
// Lista fra tjeneren har bare sammendrag. Forsiden tegnes med den ekte sidetegneren, så
// hver bok hentes for seg (og minnene forsiden peker på) – i bakgrunnen, mens kortene
// alt står der.
//
// En bok kan lages eller endres på en annen enhet mens hylla står fremme. Hylla spør derfor
// etter lista hvert minutt mens den synes, og henter bare forsidene som er nye eller endret.

import { formatOf } from '/shared/book/formats.js';
import { formatDate } from '/shared/dates.js';
import { api, errorMessage } from '../api.js';
import { loadCoverCtx } from '../book/book-data.js';
import { CoverThumb } from '../book/thumbs.js';
import { Button } from '../components/button.js';
import { Banner, EmptyState, Skeleton } from '../components/feedback.js';
import { Menu } from '../components/menu.js';
import { confirm, toast } from '../components/overlays.js';
import { Page } from '../components/page.js';
import { Icon } from '../icons.js';
import { useIsDesktop } from '../lib/hooks.js';
import { usePolling } from '../lib/poll.js';
import { html, useEffect, useRef, useState } from '../lib/ui.js';
import { Link } from '../router.js';
import { canEdit, useStore } from '../store.js';

/** Hvor mange bøker som hentes samtidig for å tegne forsidene. */
const PARALLEL = 4;

/**
 * «akkurat nå», «for 5 minutter siden», «i dag», «i går», «for 3 dager siden», ellers en dato.
 * @param {string} iso tidspunkt (ISO)
 */
export function timeAgo(iso, now = Date.now()) {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return '';
  const minutes = Math.round((now - then) / 60_000);
  if (minutes < 1) return 'akkurat nå';
  if (minutes < 60) return minutes === 1 ? 'for ett minutt siden' : `for ${minutes} minutter siden`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? 'for en time siden' : `for ${hours} timer siden`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'i går';
  if (days < 7) return `for ${days} dager siden`;
  const local = new Date(then);
  const date = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
  return formatDate(date, 'compact');
}

/** «Sist endret av Kari for 2 dager siden» / «… av deg …». */
export function changedLine(book, userId, now = Date.now()) {
  const when = timeAgo(book.updatedAt, now);
  const who = book.updatedBy ? (book.updatedBy.id === userId ? 'deg' : book.updatedBy.name) : '';
  if (!when) return '';
  return who ? `Sist endret av ${who} ${when}` : `Sist endret ${when}`;
}

// Stegene er for den som lager bøker. Den som bare kan se, får én setning i stedet.
const STEPS = [
  { icon: 'images', title: 'Samle året', text: 'Sitatene, milepælene og bildene dere legger inn, blir stoffet i boka.' },
  { icon: 'magic', title: 'Få et forslag', text: 'Minnebok setter sammen sidene for deg, måned for måned.' },
  { icon: 'layout-template', title: 'Juster', text: 'Bytt bilder, maler og tekst til det sitter.' },
  { icon: 'print', title: 'Skriv ut', text: 'Lagre som PDF og skriv ut hjemme, eller send den til et trykkeri.' },
];

function Intro({ editable }) {
  return html`
    <section class="bk-intro" aria-labelledby="bk-intro-title">
      <div class="bk-intro-head">
        <span class="bk-intro-mark" aria-hidden="true"><${Icon} name="book-heart" size=${28} strokeWidth=${1.5} /></span>
        <h2 class="bk-intro-title" id="bk-intro-title">Årets minner som en bok du kan holde i</h2>
        <p class="bk-intro-text">
          ${editable
            ? 'Når året er omme, blir det dere har skrevet ned og tatt bilder av, til en fotobok.'
            : 'Når noen i familien lager en bok av årets minner, dukker den opp her. Da kan du bla i den og skrive den ut.'}
        </p>
      </div>
      ${editable &&
      html`
        <ol class="bk-steps">
          ${STEPS.map(
            (step, i) => html`
              <li key=${step.title} class="bk-step">
                <span class="bk-step-icon" aria-hidden="true"><${Icon} name=${step.icon} size=${20} /></span>
                <span class="bk-step-body">
                  <span class="bk-step-title"><span class="bk-step-n">${i + 1}</span>${step.title}</span>
                  <span class="bk-step-text">${step.text}</span>
                </span>
              </li>
            `,
          )}
        </ol>
      `}
      ${editable && html`<div class="bk-intro-action"><${Button} variant="primary" size="lg" icon="book-plus" href="/boker/ny">Lag ny bok<//></div>`}
    </section>
  `;
}

/** «21 × 21 cm», «A4 liggende» – kort nok til en linje på mobil. */
export function shortFormat(id) {
  const format = formatOf(id);
  if (!format) return '';
  return format.cls === 'sq' ? `${format.w / 10} × ${format.h / 10} cm` : format.name;
}

function BookCard({ book, cover, userId, editable, size, onDelete }) {
  const format = shortFormat(cover?.doc?.format);
  return html`
    <li class="bk-card" data-book=${book.id}>
      <${Link} href=${`/bok/${book.id}`} class="bk-card-link" aria-label=${`Åpne ${book.title}`}>
        <${CoverThumb} doc=${cover?.doc} ctx=${cover?.ctx} size=${size} format=${cover?.doc?.format} />
      <//>
      <div class="bk-card-body">
        <h2 class="bk-card-title">${book.title}</h2>
        <p class="bk-card-meta t-num">${book.pageCount} sider${format ? ` · ${format}` : ''}</p>
        <p class="bk-card-changed">${changedLine(book, userId)}</p>
        <div class="bk-card-actions">
          <${Button} size="sm" icon=${editable ? 'pen-line' : 'book-open'} href=${`/bok/${book.id}`}>${editable ? 'Åpne' : 'Se boka'}<//>
          <${Button} size="sm" variant="ghost" icon="print" href=${`/bok/${book.id}/utskrift`}>Skriv ut<//>
        </div>
      </div>
      ${editable &&
      html`
        <${Menu}
          class="bk-card-menu"
          label=${`Flere valg for ${book.title}`}
          items=${[{ label: 'Slett boka', icon: 'trash', danger: true, onSelect: () => onDelete(book) }]}
        />
      `}
    </li>
  `;
}

export function BooksView() {
  const familyId = useStore((state) => state.familyId);
  const family = useStore((state) => state.family);
  const userId = useStore((state) => state.user?.id);
  const online = useStore((state) => state.online);
  useStore((state) => state.role);
  const editable = canEdit();
  const desktop = useIsDesktop();
  const [state, setState] = useState({ status: 'loading', books: [], error: null });
  const [covers, setCovers] = useState(() => new Map());
  const [attempt, setAttempt] = useState(0);
  // Hentingen som gjelder nå (familien kan byttes mens et svar er underveis).
  const current = useRef(null);

  useEffect(() => {
    if (!familyId) return undefined;
    // Forsiden til hver bok, i den utgaven som er hentet eller underveis.
    const coverOf = new Map();
    // deleted: bøker slettet her. Et svar som var underveis da, kjenner ikke til det.
    const run = { familyId, alive: true, busy: false, loadedAt: 0, deleted: 0 };
    current.current = run;

    const fetchCovers = (books) => {
      const queue = books.filter((book) => coverOf.get(book.id) !== book.version);
      for (const book of queue) coverOf.set(book.id, book.version);
      // Noen få om gangen, så lista ikke venter på den tregeste.
      const next = async () => {
        const book = queue.shift();
        if (!book || !run.alive) return;
        try {
          const { book: full } = await api.book(familyId, book.id);
          const ctx = await loadCoverCtx(familyId, full.doc);
          if (run.alive) setCovers((old) => new Map(old).set(book.id, { doc: full.doc, ctx, version: full.version }));
        } catch {
          // Uten forside står kortet med en tom bok; resten av lista er like brukbar. Neste
          // gang lista hentes, prøver vi igjen.
          coverOf.delete(book.id);
        }
        await next();
      };
      for (let i = 0; i < Math.min(PARALLEL, queue.length); i += 1) next();
    };

    /** @param {boolean} quiet i bakgrunnen: en feil lar lista som står, stå */
    run.load = async (quiet) => {
      if (run.busy || !run.alive) return;
      run.busy = true;
      if (!quiet) setState((old) => ({ ...old, status: old.books.length ? 'ready' : 'loading', error: null }));
      const deleted = run.deleted;
      try {
        const { books } = await api.books(familyId);
        if (!run.alive || run.deleted !== deleted) return;
        run.loadedAt = Date.now();
        // Ingenting nytt: ingen grunn til å tegne hylla på nytt.
        setState((old) =>
          old.status === 'ready' && JSON.stringify(old.books) === JSON.stringify(books) ? old : { status: 'ready', books, error: null },
        );
        fetchCovers(books);
      } catch (error) {
        if (run.alive && !quiet) setState({ status: 'error', books: [], error });
      } finally {
        run.busy = false;
      }
    };

    run.load(false);
    return () => {
      run.alive = false;
      if (current.current === run) current.current = null;
    };
  }, [familyId, attempt]);

  // Hylla står fremme: se etter nye og endrede bøker hvert minutt. Bare lista hentes; en
  // forside hentes bare når boka er ny eller har fått en ny versjon.
  // Gikk første henting galt, retter dette det opp av seg selv når nettet er tilbake.
  usePolling(() => current.current?.load(true), {
    online,
    freshAt: () => current.current?.loadedAt ?? 0,
  });

  const remove = async (book) => {
    const ok = await confirm({
      title: `Slette «${book.title}»?`,
      text: 'Boka forsvinner for hele familien. Minnene i den blir liggende i tidslinja.',
      confirmLabel: 'Slett boka',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteBook(familyId, book.id);
      if (current.current) current.current.deleted += 1;
      setState((old) => ({ ...old, books: old.books.filter((item) => item.id !== book.id) }));
      toast('Boka er slettet');
    } catch (error) {
      toast(errorMessage(error), { tone: 'danger' });
    }
  };

  const size = desktop ? 168 : 112;
  const { status, books, error } = state;
  const newButton = editable && books.length > 0 && html`<${Button} variant="primary" icon="plus" href="/boker/ny">Lag ny bok<//>`;

  let body;
  if (status === 'loading') {
    body = html`
      <ul class="bk-shelf" aria-hidden="true">
        ${[0, 1].map((i) => html`<li key=${i} class="bk-card"><${Skeleton} variant="block" width=${size} height=${size} /><${Skeleton} lines=${3} /></li>`)}
      </ul>
    `;
  } else if (status === 'error') {
    body = html`<${Banner} tone="danger" action=${html`<${Button} size="sm" onClick=${() => setAttempt((n) => n + 1)}>Prøv igjen<//>`}>${errorMessage(error)}<//>`;
  } else if (books.length === 0) {
    body = html`<${Intro} editable=${editable} />`;
  } else {
    body = html`
      <ul class="bk-shelf">
        ${books.map(
          (book) => html`
            <${BookCard}
              key=${book.id}
              book=${book}
              cover=${covers.get(book.id)}
              userId=${userId}
              editable=${editable}
              size=${size}
              onDelete=${remove}
            />
          `,
        )}
      </ul>
    `;
  }

  return html`
    <${Page} title="Bøker" kicker=${family?.name} actions=${newButton} width="wide">
      ${body}
    <//>
  `;
}
