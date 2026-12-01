// PLASSHOLDER: den som bygger denne skjermen bytter ut innholdet i fila.
// app.js trenger bare eksporten BookPrintView, som får { params, query, path }.
// Skjermen vises uten skallet rundt (ingen meny), så den må ha sin egen vei ut.

import { Button } from '../components/button.js';
import { EmptyState } from '../components/feedback.js';
import { Page } from '../components/page.js';
import { html } from '../lib/ui.js';

export function BookPrintView() {
  return html`
    <${Page} title="Utskrift">
      <${EmptyState}
        icon="print"
        title="Kommer snart"
        text="Her skriver du ut boka eller lagrer den som PDF."
        action=${html`<${Button} href="/" icon="arrow-left">Til tidslinja<//>`}
      />
    <//>
  `;
}
