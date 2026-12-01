// Oppstart. Rekkefølgen er valgt for at appen skal være brukbar så fort som mulig:
// vis det vi husker fra sist med en gang, og spør tjeneren etterpå.

import { App } from './app.js';
import { startOutbox } from './capture/pending.js';
import { html, render } from './lib/ui.js';
import { watchKeyboard } from './lib/viewport.js';
import { loadSession, restoreSnapshot, watchConnection } from './store.js';

restoreSnapshot();
watchConnection();
watchKeyboard();

const root = document.getElementById('app');
// Fjern «åpner …»-teksten fra index.html før Preact tar over.
root.textContent = '';
render(html`<${App} />`, root);

loadSession();
// Det som ble skrevet ned uten nett (eller før appen ble lukket), sendes nå.
startOutbox();

// Tjenestearbeideren lagrer appens egne filer, så den åpner uten nett. Registreres
// etter at siden er ferdig lastet: den skal ikke konkurrere med første visning.
if ('serviceWorker' in navigator) {
  const register = () => navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

// Skjermer som lastes ved behov hentes også i en rolig stund, så de ligger klare
// (og i lageret til tjenestearbeideren) når nettet er borte.
const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 3000));
idle(() => {
  if (navigator.connection?.saveData) return;
  import('./views/book-new.js').catch(() => {});
  import('./views/book-editor.js').catch(() => {});
  import('./views/book-print.js').catch(() => {});
});
