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

function currentUrl() {
  return typeof location === 'undefined' ? '/' : location.pathname + location.search;
}

function update() {
  current = resolveRoute(routes, currentUrl());
  for (const listener of [...listeners]) listener(current);
}

function start() {
  if (started || typeof window === 'undefined') return;
  started = true;
  // Fram- og tilbakeknappene i nettleseren.
  window.addEventListener('popstate', update);
}

/** Melder inn rutetabellen. Kalles én gang av app.js før første tegning. */
export function setRoutes(table) {
  routes = table;
  start();
  current = resolveRoute(routes, currentUrl());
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
