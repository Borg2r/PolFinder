// Familien: hvem som er med i minneboka, og hva hver av dem får gjøre.
//
// Deling skjer ved å legge til en e-postadresse – det finnes ingen lenke å sende
// videre. Den som logger inn med adressen, er med. Derfor står det alltid forklart
// ved siden av skjemaet at det er akkurat den adressen de må bruke.

import { formatDate } from '/shared/dates.js';
import { parseEmail } from '/shared/email.js';
import { api, errorMessage } from '../api.js';
import { Avatar } from '../components/avatar.js';
import { Button } from '../components/button.js';
import { Segmented } from '../components/choice.js';
import { Banner, Skeleton } from '../components/feedback.js';
import { Field, TextInput } from '../components/form.js';
import { Menu } from '../components/menu.js';
import { confirm, openSheet, toast } from '../components/overlays.js';
import { Page, Section } from '../components/page.js';
import { Sheet } from '../components/sheet.js';
import { Icon } from '../icons.js';
import { useUid } from '../lib/hooks.js';
import { html, useEffect, useRef, useState } from '../lib/ui.js';
import { navigate } from '../router.js';
import { loadSession, refreshFamily, store, useStore } from '../store.js';

export const ROLE_LABEL = { owner: 'Eier', editor: 'Kan bidra', viewer: 'Kan se' };

/** Rollene i rekkefølgen de forklares, med hva de betyr i praksis. */
export const ROLES = [
  { value: 'owner', label: ROLE_LABEL.owner, icon: 'crown', text: 'Kan alt: invitere, endre roller og slette minneboka.' },
  { value: 'editor', label: ROLE_LABEL.editor, icon: 'pen-line', text: 'Kan legge til og endre minner, barn og bøker.' },
  { value: 'viewer', label: ROLE_LABEL.viewer, icon: 'eye', text: 'Kan se alt, men ikke endre noe. Fint for besteforeldre.' },
];

// Det som står i beskjeden etter at en rolle er endret: «Bestemor kan nå bidra».
const ROLE_NOW = { owner: 'er nå eier', editor: 'kan nå bidra', viewer: 'kan nå bare se' };

// Én setning øverst om hva du selv kan her.
const YOUR_ROLE = {
  owner: 'De som er med i minneboka, og hva de kan gjøre.',
  editor: 'Du kan bidra i minneboka. Eierne styrer hvem som er med.',
  viewer: 'Du kan se alt i minneboka. Eierne styrer hvem som er med.',
};

const roleInfo = (role) => ROLES.find((item) => item.value === role) ?? ROLES[2];

/** Datoen i et tidsstempel fra tjeneren («2026-05-17T10:22:31.000Z» → «17. mai 2026»). */
function dayOf(timestamp) {
  return formatDate(String(timestamp ?? '').slice(0, 10), 'compact');
}

// ---------- Ark ----------

/** Legg til et familiemedlem. Gir svaret fra tjeneren til close(). */
function InviteSheet({ familyName, close }) {
  const formId = useUid('invite');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState('editor');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const emailRef = useRef(null);

  const send = async (event) => {
    event.preventDefault();
    if (busy) return;
    const parsed = parseEmail(email);
    if (!parsed.ok) {
      setErrors({ email: email.trim() ? parsed.message : 'Skriv inn e-postadressen.' });
      emailRef.current?.focus();
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      const body = { email: parsed.email, role };
      if (name.trim()) body.name = name.trim();
      const result = await api.invite(store.get().familyId, body);
      await refreshFamily().catch(() => {});
      close({ ...result, email: parsed.email });
    } catch (failure) {
      const message = errorMessage(failure);
      // «Allerede med» handler om adressen, selv om tjeneren ikke peker på feltet.
      const field = failure?.field ?? (failure?.code === 'already_member' ? 'email' : null);
      setErrors(field === 'email' || field === 'name' ? { [field]: message } : { form: message });
      setBusy(false);
      if (field === 'email') emailRef.current?.focus();
    }
  };

  return html`
    <${Sheet}
      title="Legg til i familien"
      onClose=${() => close()}
      dismissible=${!busy}
      footer=${html`
        <${Button} variant="ghost" disabled=${busy} onClick=${() => close()}>Avbryt<//>
        <${Button} variant="primary" type="submit" form=${formId} icon="send" busy=${busy}>Send invitasjon<//>
      `}
    >
      <form id=${formId} class="fam-form" onSubmit=${send} novalidate>
        <p class="fam-form-lead">
          Vi sender en invitasjon på e-post. De logger inn med akkurat denne adressen – da er de med i ${familyName}.
        </p>
        ${errors.form && html`<${Banner} tone="danger">${errors.form}<//>`}
        <${Field} label="E-postadresse" error=${errors.email}>
          <${TextInput}
            inputRef=${emailRef}
            type="email"
            name="invite-email"
            inputmode="email"
            autocomplete="off"
            autocapitalize="none"
            autocorrect="off"
            spellcheck=${false}
            placeholder="bestemor@eksempel.no"
            data-autofocus="true"
            value=${email}
            onInput=${(event) => {
              setEmail(event.currentTarget.value);
              setErrors({});
            }}
          />
        <//>
        <${Field} label="Navn" optional error=${errors.name}>
          <${TextInput}
            name="invite-name"
            autocomplete="off"
            autocapitalize="words"
            maxlength="60"
            placeholder="Bestemor"
            value=${name}
            onInput=${(event) => setName(event.currentTarget.value)}
          />
        <//>
        <${Field} label="Hva skal de kunne gjøre?" hint=${roleInfo(role).text}>
          <${Segmented}
            block
            options=${[ROLES[1], ROLES[2], ROLES[0]].map(({ value, label }) => ({ value, label }))}
            value=${role}
            onChange=${setRole}
          />
        <//>
      </form>
    <//>
  `;
}

function RenameSheet({ family, close }) {
  const formId = useUid('rename');
  const [name, setName] = useState(family.name);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const save = async (event) => {
    event.preventDefault();
    if (busy) return;
    const value = name.trim();
    if (!value) {
      setError('Minneboka må ha et navn.');
      return;
    }
    if (value === family.name) {
      close();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.updateFamily(family.id, { name: value });
      await refreshFamily().catch(() => {});
      close(value);
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };

  return html`
    <${Sheet}
      title="Gi minneboka nytt navn"
      size="sm"
      onClose=${() => close()}
      dismissible=${!busy}
      footer=${html`
        <${Button} variant="ghost" disabled=${busy} onClick=${() => close()}>Avbryt<//>
        <${Button} variant="primary" type="submit" form=${formId} busy=${busy}>Lagre<//>
      `}
    >
      <form id=${formId} class="fam-form" onSubmit=${save} novalidate>
        <${Field} label="Navn på minneboka" error=${error}>
          <${TextInput}
            name="family-name"
            autocomplete="off"
            autocapitalize="words"
            maxlength="60"
            data-autofocus="true"
            value=${name}
            onInput=${(event) => {
              setName(event.currentTarget.value);
              setError(null);
            }}
          />
        <//>
      </form>
    <//>
  `;
}

/** Sletting krever at navnet skrives inn: et feiltrykk skal ikke kunne fjerne en hel barndom. */
function DeleteSheet({ family, close }) {
  const formId = useUid('delete');
  const [typed, setTyped] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  // Samme sammenligning som tjeneren gjør: uten luft i endene, og store og små bokstaver er likt.
  const matches = typed.trim().toLowerCase() === family.name.trim().toLowerCase();

  const remove = async (event) => {
    event.preventDefault();
    if (busy || !matches) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteFamily(family.id, typed.trim());
      close(true);
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };

  return html`
    <${Sheet}
      title="Slette minneboka?"
      size="sm"
      alert
      onClose=${() => close()}
      dismissible=${!busy}
      footer=${html`
        <${Button} variant="ghost" data-autofocus="true" disabled=${busy} onClick=${() => close()}>Avbryt<//>
        <${Button} variant="danger" type="submit" form=${formId} busy=${busy} disabled=${!matches}>Slett for godt<//>
      `}
    >
      <form id=${formId} class="fam-form" onSubmit=${remove} novalidate>
        <p class="fam-form-lead">
          Alt i <strong>${family.name}</strong> forsvinner for alle som er med: minnene, bildene, bøkene og profilene til barna.
          Dette kan ikke angres.
        </p>
        <${Field} label=${`Skriv «${family.name}» for å bekrefte`} error=${error}>
          <${TextInput}
            name="confirm-name"
            autocomplete="off"
            autocapitalize="none"
            autocorrect="off"
            spellcheck=${false}
            value=${typed}
            onInput=${(event) => {
              setTyped(event.currentTarget.value);
              setError(null);
            }}
          />
        <//>
      </form>
    <//>
  `;
}

// ---------- Radene ----------

function MemberRow({ member, manage, onRole, onRemove }) {
  const label = ROLE_LABEL[member.role] ?? member.role;
  const name = member.name || 'Uten navn';
  return html`
    <li class="fam-row" data-member=${member.userId}>
      <${Avatar} user=${member} size=${44} />
      <div class="fam-row-text">
        <p class="fam-row-name">
          <span>${name}</span>
          ${member.isYou && html`<span class="fam-you">deg</span>`}
        </p>
        <p class="fam-row-sub">${member.email}</p>
      </div>
      ${manage && !member.isYou
        ? html`
            <${Menu}
              class="fam-role-menu"
              label=${`Rollen til ${name}`}
              items=${[
                ...ROLES.map((item) => ({
                  label: item.label,
                  hint: item.text,
                  checked: item.value === member.role,
                  onSelect: () => item.value !== member.role && onRole(member, item.value),
                })),
                'separator',
                { label: 'Fjern fra minneboka', icon: 'trash', danger: true, onSelect: () => onRemove(member) },
              ]}
              trigger=${(props) => html`
                <button type="button" class="fam-role fam-role-button" aria-label=${`Rollen til ${name}: ${label}. Endre`} ...${props}>
                  <span>${label}</span>
                  <${Icon} name="chevron-down" size=${16} />
                </button>
              `}
            />
          `
        : html`<span class="fam-role">${label}</span>`}
    </li>
  `;
}

function InviteRow({ invite, onResend, onRevoke }) {
  return html`
    <li class="fam-row" data-invite=${invite.id}>
      <span class="fam-row-icon" aria-hidden="true"><${Icon} name="mail" size=${20} /></span>
      <div class="fam-row-text">
        <p class="fam-row-name"><span>${invite.name || invite.email}</span></p>
        <p class="fam-row-sub">
          ${invite.name ? `${invite.email} · ` : ''}${ROLE_LABEL[invite.role]} · invitert ${dayOf(invite.createdAt)}
        </p>
      </div>
      <${Menu}
        label=${`Invitasjonen til ${invite.name || invite.email}`}
        items=${[
          { label: 'Send invitasjonen på nytt', icon: 'send', onSelect: () => onResend(invite) },
          { label: 'Trekk tilbake', icon: 'x', danger: true, onSelect: () => onRevoke(invite) },
        ]}
      />
    </li>
  `;
}

function RowsSkeleton() {
  return html`
    <ul class="fam-list" aria-hidden="true">
      ${[0, 1].map(
        (i) => html`
          <li key=${i} class="fam-row">
            <${Skeleton} variant="circle" width=${44} height=${44} />
            <div class="fam-row-text"><${Skeleton} width="45%" /><${Skeleton} width="70%" /></div>
          </li>
        `,
      )}
    </ul>
  `;
}

// ---------- Skjermen ----------

export function FamilyView() {
  const familyId = useStore((state) => state.familyId);
  const family = useStore((state) => state.family);
  const role = useStore((state) => state.role);
  const members = useStore((state) => state.members);
  const invites = useStore((state) => state.invites);
  const user = useStore((state) => state.user);
  const [lastOwner, setLastOwner] = useState(null);
  const owner = role === 'owner';

  // Medlemmer og invitasjoner lagres ikke på enheten, og andre kan ha endret dem: hent ferskt.
  useEffect(() => {
    if (familyId) refreshFamily().catch(() => {});
  }, [familyId]);

  const fail = (failure) => toast(errorMessage(failure), { tone: 'danger' });

  const invite = async () => {
    const result = await openSheet(InviteSheet, { familyName: family.name });
    if (!result) return;
    if (result.member) toast(`${result.member.name || result.email} er lagt til i minneboka`, { tone: 'ok' });
    else if (result.mailSent) toast(`Invitasjon sendt til ${result.email}`, { tone: 'ok' });
    else toast(`${result.email} er lagt til, men e-posten ble ikke sendt. Si fra til dem selv.`, { duration: 8000 });
  };

  const changeRole = async (member, next) => {
    try {
      await api.setMemberRole(familyId, member.userId, next);
      await refreshFamily();
      toast(`${member.name || member.email} ${ROLE_NOW[next]}`, { tone: 'ok' });
    } catch (failure) {
      fail(failure);
    }
  };

  const removeMember = async (member) => {
    const name = member.name || member.email;
    const ok = await confirm({
      title: `Fjerne ${name} fra minneboka?`,
      text: `${name} mister tilgangen med en gang. Minnene ${name} har lagt inn, blir stående.`,
      confirmLabel: 'Fjern',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.removeMember(familyId, member.userId);
      await refreshFamily();
      toast(`${name} er fjernet`);
    } catch (failure) {
      fail(failure);
    }
  };

  const resendInvite = async (item) => {
    try {
      const result = await api.invite(familyId, { email: item.email, role: item.role, sendMail: true });
      toast(result.mailSent ? `Invitasjonen er sendt på nytt til ${item.email}` : 'E-posten ble ikke sendt nå. Prøv igjen senere.', {
        tone: result.mailSent ? 'ok' : 'neutral',
      });
      await refreshFamily();
    } catch (failure) {
      fail(failure);
    }
  };

  const revokeInvite = async (item) => {
    try {
      await api.revokeInvite(familyId, item.id);
      await refreshFamily();
      toast(`Invitasjonen til ${item.email} er trukket tilbake`);
    } catch (failure) {
      fail(failure);
    }
  };

  const rename = async () => {
    const name = await openSheet(RenameSheet, { family });
    if (name) toast('Navnet er endret', { tone: 'ok' });
  };

  // Etter at brukeren er ute av minneboka (forlatt eller slettet): finn ut hva som er igjen.
  // Skallet sender videre til velkomsten hvis det ikke er noen.
  const afterGone = async (message) => {
    await loadSession();
    toast(message);
    navigate('/', { replace: true });
  };

  const remove = async () => {
    const name = family.name;
    if (await openSheet(DeleteSheet, { family })) await afterGone(`${name} er slettet`);
  };

  const leave = async () => {
    const owners = members.filter((member) => member.role === 'owner');
    // Vi vet det allerede: spar brukeren for et spørsmål som ender i et nei.
    if (owner && owners.length === 1 && members.length > 0) {
      setLastOwner(
        members.length > 1
          ? 'Du er den eneste eieren. Gjør noen andre til eier før du forlater minneboka, eller slett den.'
          : 'Du er den eneste i minneboka. Vil du ikke ha den lenger, kan du slette den.',
      );
      return;
    }
    const ok = await confirm({
      title: `Forlate ${family.name}?`,
      text: 'Du mister tilgangen til minnene og bildene. En eier kan legge deg til igjen senere.',
      confirmLabel: 'Forlat minneboka',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.removeMember(familyId, user.id);
      await afterGone(`Du har forlatt ${family.name}`);
    } catch (failure) {
      // Tjeneren har siste ord (en annen eier kan ha trukket seg i mellomtiden).
      if (failure?.code === 'last_owner') setLastOwner(errorMessage(failure));
      else fail(failure);
    }
  };

  if (!family) {
    return html`
      <${Page} title="Familie">
        <${RowsSkeleton} />
      <//>
    `;
  }

  return html`
    <${Page}
      title=${family.name}
      kicker="Familie"
      lead=${YOUR_ROLE[role] ?? YOUR_ROLE.viewer}
      actions=${owner && html`<${Button} variant="primary" icon="user-plus" onClick=${invite}>Legg til<//>`}
    >
      <${Section} title="Medlemmer" class="fam-first">
        ${members.length === 0
          ? html`<${RowsSkeleton} />`
          : html`
              <ul class="fam-list">
                ${members.map(
                  (member) => html`<${MemberRow} key=${member.userId} member=${member} manage=${owner} onRole=${changeRole} onRemove=${removeMember} />`,
                )}
              </ul>
            `}
      <//>

      ${owner &&
      invites.length > 0 &&
      html`
        <${Section} title="Invitert">
          <p class="fam-note">Har fått e-post, men har ikke logget inn ennå.</p>
          <ul class="fam-list">
            ${invites.map((item) => html`<${InviteRow} key=${item.id} invite=${item} onResend=${resendInvite} onRevoke=${revokeInvite} />`)}
          </ul>
        <//>
      `}

      <${Section} title="Rollene">
        <dl class="fam-roles">
          ${ROLES.map(
            (item) => html`
              <div key=${item.value} class="fam-roles-item">
                <dt class="fam-roles-name"><${Icon} name=${item.icon} size=${18} />${item.label}</dt>
                <dd class="fam-roles-text">${item.text}</dd>
              </div>
            `,
          )}
        </dl>
      <//>

      <${Section} title="Minneboka">
        <div class="fam-actions">
          ${owner &&
          html`
            <div class="fam-action">
              <div class="fam-action-text">
                <p class="fam-action-title">Navn</p>
                <p class="fam-action-sub">${family.name}</p>
              </div>
              <${Button} size="sm" icon="edit" onClick=${rename}>Gi nytt navn<//>
            </div>
          `}
          <div class="fam-action">
            <div class="fam-action-text">
              <p class="fam-action-title">Forlat minneboka</p>
              <p class="fam-action-sub">Du mister tilgangen. Minnene du har lagt inn, blir stående.</p>
            </div>
            <${Button} size="sm" icon="log-out" onClick=${leave}>Forlat minneboka<//>
          </div>
          ${lastOwner && html`<${Banner} tone="warn" title="Minneboka må ha en eier" class="fam-last-owner">${lastOwner}<//>`}
          ${owner &&
          html`
            <div class="fam-action">
              <div class="fam-action-text">
                <p class="fam-action-title">Slett minneboka</p>
                <p class="fam-action-sub">Fjerner alle minner, bilder, bøker og barneprofiler – for alle.</p>
              </div>
              <${Button} size="sm" variant="ghost" class="fam-danger" icon="trash" onClick=${remove}>Slett<//>
            </div>
          `}
        </div>
      <//>
    <//>
  `;
}
