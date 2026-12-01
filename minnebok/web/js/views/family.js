// PLASSHOLDER: den som bygger denne skjermen bytter ut innholdet i fila.
// app.js trenger bare eksporten FamilyView, som får { params, query, path }.

import { EmptyState } from '../components/feedback.js';
import { Page } from '../components/page.js';
import { html } from '../lib/ui.js';

export function FamilyView() {
  return html`
    <${Page} title="Familie">
      <${EmptyState} icon="family" title="Kommer snart" text="Her ser du hvem som er med i minneboka, og kan invitere flere." />
    <//>
  `;
}
