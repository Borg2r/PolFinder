// PLASSHOLDER: den som bygger denne skjermen bytter ut innholdet i fila.
// app.js trenger bare eksporten BooksView, som får { params, query, path }.

import { EmptyState } from '../components/feedback.js';
import { Page } from '../components/page.js';
import { html } from '../lib/ui.js';

export function BooksView() {
  return html`
    <${Page} title="Bøker">
      <${EmptyState} icon="book-image" title="Kommer snart" text="Her blir årets minner til en fotobok." />
    <//>
  `;
}
