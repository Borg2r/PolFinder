// PLASSHOLDER: den som bygger denne skjermen bytter ut innholdet i fila.
// app.js trenger bare eksporten BookNewView, som får { params, query, path }.

import { EmptyState } from '../components/feedback.js';
import { Page } from '../components/page.js';
import { html } from '../lib/ui.js';

export function BookNewView() {
  return html`
    <${Page} title="Ny bok">
      <${EmptyState} icon="book-plus" title="Kommer snart" text="Her velger du år, barn, format og stil for boka." />
    <//>
  `;
}
