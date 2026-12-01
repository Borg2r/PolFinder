// Utskrift og PDF: hele boka i fysisk størrelse, klar for nettleserens «Skriv ut» /
// «Lagre som PDF».
//
// På skjermen: en verktøylinje, en sjekkliste før utskrift og en forhåndsvisning av
// arkene. På papir: bare arkene, ett per side, i nøyaktig bokas mål (@page settes her,
// med et konstruert stilark – CSP-en stopper <style> laget av skript).
//
// Utskriftsknappen slås ikke på før skriftene er lastet, hver tekst er tilpasset og
// hvert bilde er dekodet. Skriver man ut for tidlig, kommer sider med reserveskrift eller
// hull der bildene skulle vært.

import { formatOf, sheetMm } from '/shared/book/formats.js';
import { lint } from '/shared/book/model.js';
import { errorMessage } from '../api.js';
import { pageName } from '../book/thumbs.js';
import { bookFontsReady } from '../book/fit.js';
import { mergeWarnings, overflowWarnings, PageView } from '../book/page-view.js';
import { useBook } from '../book/book-data.js';
import { Button, IconButton } from '../components/button.js';
import { Banner, EmptyState, Loading, Spinner } from '../components/feedback.js';
import { Icon } from '../icons.js';
import { useIsDesktop } from '../lib/hooks.js';
import { html, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from '../lib/ui.js';
import { goBack, Link } from '../router.js';
import { canEdit, useStore } from '../store.js';

const SEVERITY_ICON = { error: 'alert', warn: 'warning', info: 'info' };

/** Bredden forhåndsvisningen kan bruke, målt på elementet. */
function useWidth(ref) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setWidth(Math.floor(el.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return width;
}

/** Arkets mål til @page. Byttes når formatet eller utfallet endres. */
function usePageRule(format, bleed) {
  useEffect(() => {
    if (!format) return undefined;
    const sheet = sheetMm(format, bleed);
    const rule = new CSSStyleSheet();
    rule.replaceSync(`@page { size: ${sheet.w}mm ${sheet.h}mm; margin: 0; }`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, rule];
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== rule);
    };
  }, [format?.id, bleed]);
}

/**
 * Venter til alle bildene i `root` er dekodet. Gir { done, total, failed }.
 * `signature` endres når bildene endres (annen bok, nye minner).
 */
function useImagesDecoded(rootRef, signature, active) {
  const [state, setState] = useState({ done: 0, total: 0, failed: 0, ready: false });
  useEffect(() => {
    const root = rootRef.current;
    if (!active || !root) return undefined;
    let alive = true;
    const images = [...root.querySelectorAll('img')];
    let done = 0;
    let failed = 0;
    setState({ done: 0, total: images.length, failed: 0, ready: images.length === 0 });
    const step = () => alive && setState({ done, total: images.length, failed, ready: done === images.length });
    for (const img of images) {
      img
        .decode()
        .catch(() => {
          failed += 1;
        })
        .finally(() => {
          done += 1;
          step();
        });
    }
    return () => {
      alive = false;
    };
  }, [signature, active]);
  return state;
}

function Preflight({ warnings, bookId, editable, count }) {
  const important = warnings.filter((w) => w.severity !== 'info');
  const info = warnings.filter((w) => w.severity === 'info');
  const item = (w, i) => {
    const where = w.page === undefined ? 'Hele boka' : pageName(w.page, count);
    const href = editable ? `/bok/${bookId}?side=${w.page + 1}` : `#side-${w.page + 1}`;
    return html`
      <li key=${`${w.code}-${w.pageId ?? ''}-${w.slot ?? ''}-${i}`} class="bk-pre-item" data-severity=${w.severity} data-code=${w.code}>
        <${Icon} name=${SEVERITY_ICON[w.severity] ?? 'info'} size=${20} class="bk-pre-icon" />
        <span>
          <span class="bk-pre-where">${where}</span>
          ${w.message}
          ${w.page !== undefined &&
          html`
            <br />
            ${editable
              ? html`<${Link} class="bk-pre-link" href=${href}>Gå til side ${w.page + 1}<${Icon} name="arrow-right" size=${14} /><//>`
              : html`<a class="bk-pre-link" href=${href}>Vis side ${w.page + 1}</a>`}
          `}
        </span>
      </li>
    `;
  };
  return html`
    <section class="bk-print-card" aria-labelledby="bk-pre-title">
      <h2 class="bk-print-card-title" id="bk-pre-title">Før du skriver ut</h2>
      ${important.length === 0
        ? html`<p class="bk-pre-ok"><${Icon} name="circle-check" size=${20} />Ingenting å rette. Boka er klar.</p>`
        : html`<ul class="bk-pre-list" data-preflight>${important.map(item)}</ul>`}
      ${info.length > 0 &&
      html`
        <details class="bk-pre-more">
          <summary><${Icon} name="chevron-right" size=${16} />Til informasjon (${info.length})</summary>
          <ul class="bk-pre-list">${info.map(item)}</ul>
        </details>
      `}
    </section>
  `;
}

/** Veiledning per nettleser. Sammenslått på mobil, så forhåndsvisningen ikke havner langt ned. */
function HowTo({ open }) {
  return html`
    <details class="bk-print-card bk-howto-card" open=${open}>
      <summary class="bk-print-card-title bk-howto-summary">
        <${Icon} name="chevron-right" size=${16} />Slik lagrer du PDF
      </summary>
      <div class="bk-howto">
        <div>
          <h3>Chrome og Edge</h3>
          <p>Velg «Lagre som PDF» som skriver. Sidestørrelsen følger boka av seg selv. Huk av for «Bakgrunnsgrafikk» under «Flere innstillinger».</p>
        </div>
        <div>
          <h3>Safari</h3>
          <p>Safari følger ikke alltid bokas sidestørrelse og kan legge sidene på A4 med hvite kanter. Ser forhåndsvisningen feil ut, bruk Chrome eller Edge.</p>
        </div>
        <div>
          <h3>Firefox</h3>
          <p>Velg «Lagre til PDF», sett marger til «Ingen» og slå på «Skriv ut bakgrunner». Eldre versjoner bruker A4 i stedet for bokas størrelse.</p>
        </div>
        <div>
          <h3>På mobil</h3>
          <p>Telefonen lager som regel A4-sider. Lag PDF-en fra en datamaskin.</p>
        </div>
      </div>
    </details>
  `;
}

export function BookPrintView({ params }) {
  const familyId = useStore((state) => state.familyId);
  useStore((state) => state.role);
  const editable = canEdit();
  const desktop = useIsDesktop();
  const bookId = params.id;
  const { status, book, ctx, error, reload } = useBook(familyId, bookId);
  const doc = book?.doc ?? null;
  const format = doc ? (formatOf(doc.format) ?? formatOf('sq21')) : null;
  const [bleed, setBleed] = useState(null);
  const useBleed = bleed ?? Boolean(doc?.options?.bleed);
  const [fonts, setFonts] = useState(false);
  const [fitted, setFitted] = useState(() => new Map());
  const sheetsRef = useRef(null);
  const width = useWidth(sheetsRef);

  usePageRule(format, useBleed);

  // Klassen skrur på utskriftsreglene i print.css bare mens denne siden er åpen.
  useEffect(() => {
    document.documentElement.classList.add('mb-printing');
    bookFontsReady().then(() => setFonts(true));
    return () => document.documentElement.classList.remove('mb-printing');
  }, []);

  const onFit = useCallback(({ pageId, overflow, ready }) => {
    setFitted((old) => {
      const prev = old.get(pageId);
      if (prev && prev.ready === ready && prev.overflow.join() === overflow.join()) return old;
      const next = new Map(old);
      next.set(pageId, { ready, overflow });
      return next;
    });
  }, []);

  const pages = doc?.pages ?? [];
  const showPages = status === 'ready' && width > 0;
  const imageSignature = showPages ? `${bookId}|${ctx?.rev}|${useBleed}|${pages.map((p) => p.id).join(',')}` : '';
  const images = useImagesDecoded(sheetsRef, imageSignature, showPages);
  const fittedCount = pages.filter((page) => fitted.get(page.id)?.ready).length;
  const textReady = showPages && fittedCount === pages.length;
  const ready = fonts && textReady && images.ready;

  const warnings = useMemo(() => {
    if (!doc || !ctx) return [];
    const overflow = new Map([...fitted].map(([id, value]) => [id, value.overflow]));
    return mergeWarnings(lint(doc, ctx), overflowWarnings(doc, overflow));
  }, [doc, ctx, fitted]);

  const back = () => goBack(editable ? `/bok/${bookId}` : '/boker');

  if (status === 'error' && !book) {
    const missing = error?.status === 404;
    return html`
      <div class="bk-print">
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

  // Med plass til to sider vises boka som oppslag – slik den ligger åpen – ellers én og
  // én side. Størrelsen holdes nede så en hel side (eller et oppslag) ses om gangen.
  const spreads = width >= 640;
  const cap = !format ? 0 : format.w > format.h ? 620 : format.h > format.w ? 420 : 540;
  const preview = spreads ? Math.min(Math.floor(width / 2), cap) : Math.min(width, cap);
  const progress = images.total ? images.done / images.total : 0;

  return html`
    <div class="bk-print" data-ready=${ready ? 'true' : 'false'} aria-busy=${ready ? 'false' : 'true'}>
      <header class="bk-print-bar">
        <${IconButton} icon="arrow-left" label="Tilbake" onClick=${back} />
        <div class="bk-print-heading">
          <h1 class="bk-print-title">${doc ? doc.title : 'Utskrift'}</h1>
          <p class="bk-print-sub">${doc ? `${pages.length} sider · ${format.name}` : 'Henter boka …'}</p>
        </div>
        <div class="bk-print-go">
          <${Button} variant="primary" icon="print" busy=${!ready && status !== 'error'} disabled=${!ready} onClick=${() => window.print()}>
            ${ready ? 'Skriv ut / lagre som PDF' : 'Gjør klar …'}
          <//>
        </div>
      </header>

      <div class="bk-print-layout">
        <aside class="bk-print-side" aria-label="Innstillinger og sjekkliste">
          ${status === 'error' && html`<${Banner} tone="danger" action=${html`<${Button} size="sm" onClick=${reload}>Prøv igjen<//>`}>${errorMessage(error)}<//>`}
          <section class="bk-print-card">
            <p class="bk-print-status" data-ready=${ready ? 'true' : 'false'} role="status">
              ${ready ? html`<${Icon} name="circle-check" size=${20} />` : html`<${Spinner} size=${18} />`}
              ${ready
                ? 'Klar til utskrift.'
                : !showPages
                  ? 'Henter boka …'
                  : !fonts || !textReady
                    ? 'Tilpasser teksten …'
                    : `Henter bildene i full størrelse … ${images.done} av ${images.total}`}
            </p>
            ${!ready && images.total > 0 && html`<div class="bk-print-progress" aria-hidden="true"><span style=${{ width: `${Math.round(progress * 100)}%` }}></span></div>`}
            ${images.failed > 0 &&
            html`<p class="bk-pre-where">${images.failed === 1 ? 'Ett bilde' : `${images.failed} bilder`} kunne ikke hentes og blir blankt.</p>`}
          </section>
          <section class="bk-print-card">
            <label class="bk-check">
              <input type="checkbox" checked=${useBleed} onChange=${(event) => setBleed(event.currentTarget.checked)} />
              <span class="bk-check-label">Utfall (3 mm)</span>
              <span class="bk-check-hint">For trykkerier: bilder som går helt ut til kanten, får 3 mm ekstra som skjæres bort. Hjemme lar du det være av.</span>
            </label>
          </section>
          ${doc && ctx && html`<${Preflight} warnings=${warnings} bookId=${bookId} editable=${editable} count=${pages.length} />`}
          <${HowTo} open=${desktop} />
        </aside>

        <div ref=${sheetsRef} class="bk-print-sheets" data-spreads=${spreads ? 'true' : undefined}>
          ${status === 'loading' && html`<${Loading} text="Henter boka …" />`}
          ${showPages &&
          pages.map(
            (page, index) => html`
              <div key=${page.id} class="bk-print-sheet" id=${`side-${index + 1}`}>
                <${PageView}
                  doc=${doc}
                  page=${page}
                  index=${index}
                  ctx=${ctx}
                  mode="print"
                  bleed=${useBleed}
                  width=${preview}
                  label=${pageName(index, pages.length)}
                  onFit=${onFit}
                />
                <p class="bk-print-num" aria-hidden="true">${index === 0 ? 'Forside' : index === pages.length - 1 ? 'Bakside' : index + 1}</p>
              </div>
            `,
          )}
        </div>
      </div>
    </div>
  `;
}
