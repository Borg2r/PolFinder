// PLASSHOLDER: den som bygger tidslinja bytter ut innholdet i fila.
// app.js trenger bare eksporten TimelineView, som får { params, query, path }.

import { openCapture } from '../capture/index.js';
import { EmptyState } from '../components/feedback.js';
import { Page } from '../components/page.js';
import { html, useEffect } from '../lib/ui.js';
import { navigate } from '../router.js';
import { useStore } from '../store.js';

// Snarveiene fra hjemskjermen (manifest.webmanifest) åpner appen med ?ny=…
const CAPTURE_BY_QUERY = { sitat: 'quote', milepael: 'milestone', bilde: 'photo' };

export function TimelineView({ query }) {
  const family = useStore((state) => state.family);

  useEffect(() => {
    const type = CAPTURE_BY_QUERY[query.ny];
    if (!type) return;
    // Fjern ?ny fra adressen, ellers åpnes arket igjen ved neste innlasting.
    navigate('/', { replace: true });
    openCapture(type);
  }, [query.ny]);

  return html`
    <${Page} title="Tidslinje" kicker=${family?.name}>
      <${EmptyState} icon="timeline" title="Kommer snart" text="Her kommer minnene, måned for måned." />
    <//>
  `;
}
