// Adresser som ikke finnes: en skrivefeil, eller en lenke til noe som er slettet.

import { Button } from '../components/button.js';
import { EmptyState } from '../components/feedback.js';
import { Page } from '../components/page.js';
import { html } from '../lib/ui.js';

export function NotFoundView() {
  return html`
    <${Page}>
      <${EmptyState}
        icon="bookmark"
        title="Denne siden finnes ikke"
        text="Lenken kan være skrevet feil, eller så er det den pekte på slettet."
        action=${html`<${Button} variant="primary" href="/">Til tidslinja<//>`}
      />
    <//>
  `;
}
