// Arket for å skrive ned et nytt minne. PLASSHOLDER: den som bygger opptaket bytter ut
// innholdet i denne fila. Det skallet (app.js) trenger, er de to eksportene under.

import { EmptyState } from '../components/feedback.js';
import { Sheet } from '../components/sheet.js';
import { html, useEffect, useState } from '../lib/ui.js';

const TITLES = { quote: 'Nytt sitat', milestone: 'Ny milepæl', photo: 'Nytt bilde' };
const ICONS = { quote: 'quote', milestone: 'milestone', photo: 'camera' };

let current = null;
const listeners = new Set();

function emit() {
  for (const listener of [...listeners]) listener(current);
}

/**
 * Åpner arket for et nytt minne.
 * @param {'quote'|'milestone'|'photo'} [type] uten: sitat
 * @param {object} [preset] forhåndsutfylte verdier (f.eks. { childIds, date })
 */
export function openCapture(type = 'quote', preset = {}) {
  current = { type: TITLES[type] ? type : 'quote', preset };
  emit();
}

export function closeCapture() {
  current = null;
  emit();
}

/** Tegner arket når det er åpent. Står én gang, i <App/>. */
export function CaptureHost() {
  const [state, setState] = useState(current);
  useEffect(() => {
    listeners.add(setState);
    return () => listeners.delete(setState);
  }, []);
  if (!state) return null;
  return html`
    <${Sheet} title=${TITLES[state.type]} onClose=${closeCapture}>
      <${EmptyState} compact icon=${ICONS[state.type]} title="Kommer snart" text="Her skal du kunne skrive ned minnet på noen sekunder." />
    <//>
  `;
}
