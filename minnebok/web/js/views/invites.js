// Invitasjoner til meg: en som alt har bruker og blir invitert til en annens minnebok
// (åpen registrering), blir ikke med før de selv sier ja. Ellers kunne hvem som helst ha
// lagt dem til i en minnebok de aldri har bedt om – og den kunne blitt den som åpnes.
//
// Vises øverst på tidslinja for den som alt har en minnebok, og som eget steg i
// velkomsten for den som ikke har noen.

import { errorMessage } from '../api.js';
import { Button } from '../components/button.js';
import { Banner } from '../components/feedback.js';
import { toast } from '../components/overlays.js';
import { cx } from '../lib/cx.js';
import { html, useState } from '../lib/ui.js';
import { acceptInvite, declineInvite } from '../store.js';

const ROLE_TEXT = {
  owner: 'Du blir eier, og kan gjøre alt.',
  editor: 'Du kan legge til og endre minner, barn og bøker.',
  viewer: 'Du kan se alt, men ikke endre noe.',
};

function InviteOffer({ invite, onJoined }) {
  const [busy, setBusy] = useState(null); // null | 'yes' | 'no'
  const name = invite.family.name;

  const answer = async (yes) => {
    if (busy) return;
    setBusy(yes ? 'yes' : 'no');
    try {
      if (yes) {
        const family = await acceptInvite(invite.id);
        toast(`Du er med i ${family.name}`, { tone: 'ok' });
        onJoined?.(family);
      } else {
        await declineInvite(invite.id);
        toast(`Du takket nei til ${name}`);
      }
    } catch (failure) {
      toast(errorMessage(failure), { tone: 'danger' });
      setBusy(null);
    }
  };

  return html`
    <${Banner} tone="info" icon="mail" title=${`Bli med i ${name}?`} class="invite-offer">
      <p>${invite.invitedBy || 'En i familien'} har invitert deg. ${ROLE_TEXT[invite.role] ?? ''}</p>
      <div class="invite-offer-actions">
        <${Button} variant="primary" size="sm" busy=${busy === 'yes'} disabled=${busy === 'no'} onClick=${() => answer(true)}>
          Bli med
        <//>
        <${Button} variant="ghost" size="sm" busy=${busy === 'no'} disabled=${busy === 'yes'} onClick=${() => answer(false)}>
          Nei takk
        <//>
      </div>
    <//>
  `;
}

/**
 * Invitasjonene som venter på svar. Tegner ingenting når det ikke er noen.
 * @param {{ invites: object[], onJoined?: (family: object) => void }} props
 */
export function InviteOffers({ invites, onJoined, class: className }) {
  if (!invites?.length) return null;
  return html`
    <section class=${cx('invite-offers', className)} aria-label="Invitasjoner">
      ${invites.map((invite) => html`<${InviteOffer} key=${invite.id} invite=${invite} onJoined=${onJoined} />`)}
    </section>
  `;
}
