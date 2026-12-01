// PLASSHOLDER: den som bygger denne skjermen bytter ut innholdet i fila.
// app.js trenger bare eksporten EntryView, som får { params, query, path }.

import { EmptyState } from '../components/feedback.js';
import { Page } from '../components/page.js';
import { html } from '../lib/ui.js';

export function EntryView() {
  return html`
    <${Page} title="Minne">
      <${EmptyState} icon="book-open" title="Kommer snart" text="Her vises minnet, og du kan endre eller slette det." />
    <//>
  `;
}
