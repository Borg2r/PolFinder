// PLASSHOLDER: den som bygger denne skjermen bytter ut innholdet i fila.
// app.js trenger bare eksporten LoginView, som får { params, query, path }.
// Skjermen vises uten skallet rundt (ingen meny), så den må ha sin egen vei ut.

import { Button } from '../components/button.js';
import { EmptyState } from '../components/feedback.js';
import { Page } from '../components/page.js';
import { html } from '../lib/ui.js';

export function LoginView() {
  return html`
    <${Page} title="Logg inn">
      <${EmptyState}
        icon="log-in"
        title="Kommer snart"
        text="Her logger du inn med en engangskode på e-post."
        action=${html`<${Button} href="/" icon="arrow-left">Til tidslinja<//>`}
      />
    <//>
  `;
}
