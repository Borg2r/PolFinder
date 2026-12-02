// Rammen rundt lerretet som mobil og stor skjerm deler: topplinja med lagrestatus,
// angre og gjenta, og beskjedene som hører til boka (slettede minner, fletting, feil).

import { templateOf } from '/shared/book/templates.js';
import { Button, IconButton } from '../../components/button.js';
import { Banner, Spinner } from '../../components/feedback.js';
import { Icon } from '../../icons.js';
import { cx } from '../../lib/cx.js';
import { html } from '../../lib/ui.js';
import { goBack } from '../../router.js';
import { slotLabel } from '../page-view.js';
import { pageName } from '../thumbs.js';

const SAVE_TEXT = {
  saved: 'Lagret',
  pending: 'Lagrer …',
  saving: 'Lagrer …',
  retry: 'Ikke lagret – prøver igjen',
  error: 'Ikke lagret',
};

/** Den stille lagrestatusen under tittelen. */
export function SaveStatus({ ed }) {
  if (ed.readOnly) return html`<p class="ed-save">Du kan se boka, men ikke endre den</p>`;
  const save = ed.state.save;
  return html`
    <p class="ed-save" data-save=${save} role="status" aria-live="polite">
      ${save === 'saved'
        ? html`<${Icon} name="check" size=${14} strokeWidth=${2.25} />`
        : save === 'retry' || save === 'error'
          ? html`<${Icon} name="cloud-off" size=${14} />`
          : html`<${Spinner} size=${12} />`}
      <span>${SAVE_TEXT[save]}</span>
    </p>
  `;
}

/** Tilbake til bokhylla – etter at det som venter, er sendt. */
export function leave(ed) {
  ed.session.flush?.();
  goBack('/boker');
}

/**
 * Topplinja. `children` havner til høyre (menyen på mobil, utskrift på stor skjerm).
 */
export function EditorTop({ ed, children }) {
  return html`
    <header class="ed-top">
      <${IconButton} icon="arrow-left" label="Tilbake til bøkene" onClick=${() => leave(ed)} />
      <div class="ed-heading">
        <h1 class="ed-title">${ed.doc.title}</h1>
        <${SaveStatus} ed=${ed} />
      </div>
      ${!ed.readOnly &&
      html`
        <div class="ed-history">
          <${IconButton} icon="undo" label="Angre" disabled=${!ed.state.canUndo} onClick=${ed.undo} />
          <${IconButton} icon="redo" label="Gjør om" disabled=${!ed.state.canRedo} onClick=${ed.redo} />
        </div>
      `}
      ${children}
    </header>
  `;
}

function possessive(name) {
  return /s$/i.test(name) ? `${name}'` : `${name}s`;
}

/** Spørsmålet når mitt nye forslag for hele boka møter noen andres endringer. */
export function replaceQuestion({ name, self }) {
  return {
    title: self ? 'Boka er endret i et annet vindu' : `${name} har endret boka i mellomtiden`,
    text: 'Du har laget et nytt forslag for hele boka. Vil du bruke det, eller beholde den andre versjonen?',
    confirmLabel: 'Bruk mitt nye forslag',
    cancelLabel: self ? 'Behold den andre' : `Behold ${possessive(name)} versjon`,
  };
}

/** «i går», «for 3 dager siden», «for 20 minutter siden» – når den ulagrede kopien ble skrevet. */
export function sinceText(at, now = Date.now()) {
  if (!at) return 'for en stund siden';
  const minutes = Math.max(1, Math.round((now - at) / 60_000));
  if (minutes < 60) return minutes === 1 ? 'for et minutt siden' : `for ${minutes} minutter siden`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? 'for en time siden' : `for ${hours} timer siden`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'i går';
  if (days < 14) return `for ${days} dager siden`;
  return `for ${Math.round(days / 7)} uker siden`;
}

/**
 * Spørsmålet når boka åpnes med ulagrede endringer fra sist, og andre har lagret boka
 * siden på en måte som gjør at de ikke kan flettes inn uten at noe går tapt.
 */
export function restoreQuestion({ name, self, at, replaced, lost }, now = Date.now()) {
  const since = self ? 'Boka er lagret fra et annet vindu siden.' : `${name} har endret boka siden.`;
  // Et tap som er telt, skal alltid nevnes – også når kopien er et nytt forslag.
  const missing = lost > 0 ? `${lost === 1 ? 'Én av endringene dine' : `${lost} av endringene dine`} passer ikke lenger inn.` : '';
  const what = replaced
    ? `Endringene dine er et nytt forslag for hele boka, og det vil erstatte sidene slik de er nå.${missing ? ` ${missing}` : ''}`
    : missing || 'Se over boka etterpå, så alt står slik du vil.';
  return {
    title: 'Hente fram endringer som ikke ble lagret?',
    text: `Du endret boka ${sinceText(at, now)}, men det ble ikke lagret. ${since} ${what}`,
    confirmLabel: 'Hent fram mine',
    cancelLabel: 'Behold boka slik den er',
    danger: Boolean(replaced),
  };
}

/**
 * Én setning om flettingen: hvem, og at ingenting er borte (eller hva som ikke kom med).
 * dropped: mitt nye forslag ble ikke brukt (den andre versjonen ble beholdt) – «Angre» henter det.
 */
export function mergeMessage({ name, self, lost, dropped = false }) {
  const who = self ? 'Boka ble også endret i et annet vindu' : `${name} endret boka mens du jobbet`;
  if (dropped) return `${who}, og det nye forslaget ditt ble ikke brukt. Trykk «Angre» for å hente det fram igjen.`;
  if (lost > 0) return `${who}, så ${lost === 1 ? 'én av endringene dine' : `${lost} av endringene dine`} kunne ikke flettes inn.`;
  return `${who} – begge endringene er tatt vare på.`;
}

/** Beskjeder over lerretet. Bare én eller to om gangen, og alltid med en vei videre. */
export function Banners({ ed }) {
  const { state } = ed;
  const out = [];
  if (!ed.readOnly && state.save === 'error' && state.error) {
    out.push(html`
      <${Banner}
        key="error"
        tone="danger"
        action=${html`<${Button} size="sm" onClick=${() => (ed.session.retry ?? ed.session.flush).call(ed.session)}>Prøv igjen<//>`}
      >
        ${state.error} Endringene ligger trygt på denne enheten.
      <//>
    `);
  }
  if (state.notice) {
    out.push(html`
      <${Banner}
        key="notice"
        tone=${state.notice.lost > 0 || state.notice.dropped ? 'warn' : 'info'}
        icon="users"
        class="ed-notice"
        action=${html`<${IconButton} icon="x" size="sm" label="Lukk beskjeden" onClick=${() => ed.session.dismissNotice()} />`}
      >
        ${mergeMessage(state.notice)}
      <//>
    `);
  }
  if (!ed.readOnly && ed.staleCount > 0) {
    out.push(html`
      <${Banner} key="stale" tone="warn" action=${html`<${Button} size="sm" onClick=${ed.cleanStale}>Rydd opp<//>`}>
        ${ed.staleCount === 1 ? 'Ett minne i boka finnes ikke lenger.' : `${ed.staleCount} minner i boka finnes ikke lenger.`}
      <//>
    `);
  }
  if (ed.swap) {
    out.push(html`
      <div key="swap" class="ed-swapbar" role="status">
        <${Icon} name="arrow-up-down" size=${18} class="ed-swap-icon" />
        <span>Trykk på plassen eller minnet du vil bytte med.</span>
        <${Button} size="sm" variant="ghost" onClick=${() => ed.setUi({ swap: false, panel: null })}>Avbryt<//>
      </div>
    `);
  }
  if (out.length === 0) return null;
  return html`<div class="ed-banners">${out}</div>`;
}

/** «Bilde 2 av 3, Emma 12. mai» for det som er valgt. */
export function selectionLabel(ed) {
  if (!ed.sel || !ed.selResolved) return '';
  const page = ed.doc.pages[ed.sel.index];
  return slotLabel(templateOf(page.template), ed.sel.slot, ed.selResolved, ed.ctx);
}

/** «Side 3 · Ett stort og tre små» – eller «Forsiden». */
export function pageHeading(ed) {
  const name = pageName(ed.index, ed.count);
  return ed.fixed ? name : `Side ${ed.index + 1} · ${templateOf(ed.page.template)?.name ?? ''}`;
}

export function PageCounter({ ed, onOpen }) {
  const text = ed.index === 0 ? 'Forsiden' : ed.index === ed.count - 1 ? 'Baksiden' : `${ed.index + 1} / ${ed.count}`;
  return html`
    <button type="button" class=${cx('ed-counter')} onClick=${onOpen} aria-label=${`${pageName(ed.index, ed.count)}. Vis alle sidene`}>
      <${Icon} name="layout-grid" size=${16} />
      <span>${text}</span>
    </button>
  `;
}
