// PLASSHOLDER: den som bygger denne skjermen bytter ut innholdet i fila.
// app.js trenger bare eksporten AccountView, som får { params, query, path }.

import { EmptyState } from '../components/feedback.js';
import { Page } from '../components/page.js';
import { html } from '../lib/ui.js';

export function AccountView() {
  return html`
    <${Page} title="Meg">
      <${EmptyState} icon="user" title="Kommer snart" text="Her endrer du navnet ditt, bytter minnebok og logger ut." />
    <//>
  `;
}
