// PLASSHOLDER: den som bygger denne skjermen bytter ut innholdet i fila.
// app.js trenger bare eksporten ChildView, som får { params, query, path }.

import { EmptyState } from '../components/feedback.js';
import { Page } from '../components/page.js';
import { html } from '../lib/ui.js';

export function ChildView() {
  return html`
    <${Page} title="Barn">
      <${EmptyState} icon="smile" title="Kommer snart" text="Her kommer barnets profil med milepæler, sitater og bilder." />
    <//>
  `;
}
