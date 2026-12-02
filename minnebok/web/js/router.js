// Ruteren: adressen i nettleseren bestemmer hvilken skjerm som vises, og appen bytter
// skjerm uten å laste siden på nytt (History-API). Tjeneren svarer med index.html på
// alle adresser, så en lenke rett til /barn/123 virker.
//
// Rutetabellen eies av app.js og meldes inn med setRoutes().

import { resolveRoute, splitUrl } from './lib/routes.js';
import { h, useEffect, useReducer } from './lib/ui.js';

let routes = [];
let current = null;
let started = false;
const listeners = new Set();

/**
 * Ark som har lagt et eget steg i historikken (se holdBack). Tilbake-knappen – på Android
 * den vanligste måten å lukke et ark på – skal lukke det øverste arket, ikke bytte skjerm
 * og kaste det som er skrevet i det.
 * @type {Array<{ token: string, url: string, onBack: () => void }>}
 */
const holds = [];
let holdCounter = 0;
/** Tilbake-steg vi selv har bedt om (et ark lukket seg), som ikke skal tolkes som brukerens. */
let ownBacks = 0;
/** En navigate() som kom mens et slikt steg var underveis: utføres når det er ferdig. */
let deferred = null;

function currentUrl() {
  return typeof location === 'undefined' ? '/' : location.pathname + location.search;
}

/** Adressen skjermen sist ble tegnet for. */
let shownUrl = null;

function update() {
  shownUrl = currentUrl();
  current = resolveRoute(routes, shownUrl);
  for (const listener of [...listeners]) listener(current);
}

function onPopState(event) {
  if (ownBacks > 0) {
    ownBacks -= 1;
    // Bare arkets eget steg ble tatt bort: samme adresse, ingenting å tegne på nytt.
    if (currentUrl() !== shownUrl) update();
    if (ownBacks === 0 && deferred) {
      const [to, options] = deferred;
      deferred = null;
      navigate(to, options);
    }
    return;
  }
  const top = holds.at(-1);
  if (top && event.state?.sheet !== top.token) {
    // Brukeren gikk tilbake fra arkets steg. Steget er borte; arket bestemmer selv om det
    // lukkes eller spør først (og da legger det et nytt steg).
    holds.pop();
    top.onBack();
    // Er adressen en annen enn den skjermen viser (ble den byttet mens arket var åpent),
    // tegnes skjermen for adressen – ellers ville de to vist hver sin ting.
    if (currentUrl() !== shownUrl) update();
    return;
  }
  update();
}

function start() {
  if (started || typeof window === 'undefined') return;
  started = true;
  // Fram- og tilbakeknappene i nettleseren.
  window.addEventListener('popstate', onPopState);
}

/**
 * Legger et steg i historikken for et åpent ark, så tilbake-knappen kaller `onBack` i
 * stedet for å forlate skjermen. Kall den returnerte funksjonen når arket lukkes av seg
 * selv (kryss, lagre): da tas steget bort igjen.
 * @param {() => void} onBack
 * @returns {() => void} slipp
 */
export function holdBack(onBack) {
  start();
  if (typeof history === 'undefined') return () => {};
  holdCounter += 1;
  const hold = { token: `ark-${holdCounter}`, url: currentUrl(), onBack };
  history.pushState({ ...history.state, sheet: hold.token }, '', hold.url);
  holds.push(hold);
  return () => {
    const index = holds.indexOf(hold);
    if (index < 0) return;
    holds.splice(index, 1);
    // Står arkets steg fortsatt øverst, tas det bort. (Er adressen byttet i mellomtiden,
    // er steget allerede historie – da lar vi det ligge.)
    if (history.state?.sheet === hold.token) {
      ownBacks += 1;
      history.back();
    }
  };
}

/** Melder inn rutetabellen. Kalles én gang av app.js før første tegning. */
export function setRoutes(table) {
  routes = table;
  start();
  shownUrl = currentUrl();
  current = resolveRoute(routes, shownUrl);
}

/** Ruta akkurat nå: { path, params, query, route, name }. */
export function getRoute() {
  if (!current) current = resolveRoute(routes, currentUrl());
  return current;
}

/** @returns {() => void} meld av */
export function onRouteChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Går til en annen skjerm.
 * @param {string} to f.eks. '/barn' eller '/?ny=sitat'
 * @param {{ replace?: boolean, keepScroll?: boolean }} [options] `replace`: bytt ut
 *   nåværende steg i historikken (omdirigering) i stedet for å legge til et nytt.
 */
export function navigate(to, { replace = false, keepScroll = false } = {}) {
  start();
  // Et ark tar akkurat bort steget sitt: vent til det er gjort, ellers havner den nye
  // adressen under (eller i stedet for) steget som fjernes.
  if (ownBacks > 0) {
    deferred = [to, { replace, keepScroll }];
    return;
  }
  const { path, search } = splitUrl(to);
  const url = path + search;
  const same = url === currentUrl();
  const depth = (history.state?.depth ?? 0) + (replace || same ? 0 : 1);
  if (replace || same) history.replaceState({ depth }, '', url);
  else history.pushState({ depth }, '', url);
  update();
  // En ny skjerm begynner øverst. Tilbake-knappen lar nettleseren huske plassen selv.
  if (!same && !keepScroll) window.scrollTo(0, 0);
}

/**
 * Tilbake dit brukeren kom fra. Kom de rett inn på denne siden (lenke, bokmerke),
 * finnes det ikke noe «tilbake» i appen – da går vi til `fallback`.
 */
export function goBack(fallback = '/') {
  if ((history.state?.depth ?? 0) > 0) history.back();
  else navigate(fallback, { replace: true });
}

/** Ruta som en krok: komponenten tegnes på nytt når adressen endres. */
export function useRoute() {
  const [, rerender] = useReducer((n) => n + 1, 0);
  useEffect(() => onRouteChange(rerender), []);
  return getRoute();
}

/** Skal nettleseren få håndtere klikket selv (ny fane, nedlasting, annen side)? */
function leaveToBrowser(event, anchor) {
  return (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    (anchor.target && anchor.target !== '_self') ||
    anchor.hasAttribute('download') ||
    anchor.origin !== location.origin
  );
}

/**
 * En lenke til en skjerm i appen. Er en helt vanlig <a href>, så høyreklikk, «åpne i
 * ny fane» og skjermlesere virker som ellers – bare vanlige klikk tas hånd om her.
 * @param {{ href: string, replace?: boolean, onClick?: Function }} props pluss alt en <a> tar
 */
export function Link({ href, replace = false, onClick, children, ...rest }) {
  const handleClick = (event) => {
    onClick?.(event);
    if (leaveToBrowser(event, event.currentTarget)) return;
    event.preventDefault();
    navigate(href, { replace });
  };
  return h('a', { href, onClick: handleClick, ...rest }, children);
}
