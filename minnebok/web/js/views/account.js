// «Meg»: navnet mitt, adressen jeg logger inn med, hvilken minnebok som er åpen, og
// veien ut. Lite brukt, så den er holdt enkel: ett skjema og noen få knapper.

import { api, errorMessage } from '../api.js';
import { confirmUnsentBeforeLogout, forgetUnsent } from '../capture/pending.js';
import { Avatar } from '../components/avatar.js';
import { Button } from '../components/button.js';
import { Field, TextInput } from '../components/form.js';
import { confirm, toast } from '../components/overlays.js';
import { Page, Section } from '../components/page.js';
import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { clearPrefs } from '../lib/prefs.js';
import { html, useState } from '../lib/ui.js';
import { Link } from '../router.js';
import { logout, refreshFamily, selectFamily, store, useStore } from '../store.js';
import { ROLE_LABEL } from './family.js';

function NameForm({ user }) {
  const [name, setName] = useState(user.name ?? '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const changed = name.trim() !== (user.name ?? '');

  const save = async (event) => {
    event.preventDefault();
    if (busy || !changed) return;
    const value = name.trim();
    if (!value) {
      setError('Skriv inn navnet ditt.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.updateMe({ name: value });
      store.set({ user: result.user });
      setName(result.user.name);
      toast('Navnet er lagret', { tone: 'ok' });
      // Navnet står også i medlemslista til familien.
      refreshFamily().catch(() => {});
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return html`
    <form class="acct-form" onSubmit=${save} novalidate>
      <${Field} label="Navn" error=${error} hint="Vises for resten av familien, ved minnene du skriver ned.">
        <${TextInput}
          name="name"
          autocomplete="name"
          autocapitalize="words"
          maxlength="60"
          value=${name}
          onInput=${(event) => {
            setName(event.currentTarget.value);
            setError(null);
          }}
        />
      <//>
      <${Field} label="E-postadresse" hint="Du logger inn med denne adressen. Den kan ikke byttes her.">
        <${TextInput} type="email" name="email" value=${user.email} readonly />
      <//>
      <div class="acct-form-actions">
        <${Button} type="submit" variant="primary" busy=${busy} disabled=${!changed}>Lagre<//>
      </div>
    </form>
  `;
}

function Families({ families, familyId }) {
  const [switching, setSwitching] = useState(null);

  const choose = async (family) => {
    if (family.id === familyId || switching) return;
    setSwitching(family.id);
    try {
      await selectFamily(family.id);
      toast(`Nå er ${family.name} åpen`, { tone: 'ok' });
    } catch (failure) {
      toast(errorMessage(failure), { tone: 'danger' });
    } finally {
      setSwitching(null);
    }
  };

  if (families.length === 1) {
    const [only] = families;
    return html`
      <${Link} href="/familie" class="acct-family acct-family-link">
        <span class="acct-family-text">
          <span class="acct-family-name">${only.name}</span>
          <span class="acct-family-role">${ROLE_LABEL[only.role]}</span>
        </span>
        <span class="acct-family-go">Familie og deling<${Icon} name="chevron-right" size=${18} /></span>
      <//>
    `;
  }

  return html`
    <div class="acct-families" role="radiogroup" aria-label="Åpen minnebok">
      ${families.map((family) => {
        const selected = family.id === familyId;
        return html`
          <button
            key=${family.id}
            type="button"
            role="radio"
            aria-checked=${String(selected)}
            class=${cx('acct-family', selected && 'is-selected')}
            disabled=${Boolean(switching) && switching !== family.id}
            onClick=${() => choose(family)}
          >
            <span class="acct-family-mark" aria-hidden="true">${selected && html`<${Icon} name="check" size=${14} strokeWidth=${3} />`}</span>
            <span class="acct-family-text">
              <span class="acct-family-name">${family.name}</span>
              <span class="acct-family-role">${ROLE_LABEL[family.role]}${selected ? ' · åpen nå' : ''}</span>
            </span>
          </button>
        `;
      })}
    </div>
  `;
}

export function AccountView() {
  const user = useStore((state) => state.user);
  const families = useStore((state) => state.families);
  const familyId = useStore((state) => state.familyId);
  const [leaving, setLeaving] = useState(null); // null | 'here' | 'everywhere'

  const leave = async (everywhere) => {
    if (leaving) return;
    if (!(await confirmUnsentBeforeLogout(user.id))) return;
    if (everywhere) {
      const ok = await confirm({
        title: 'Logge ut alle enheter?',
        text: 'Du logges ut på denne enheten og alle andre steder du er logget inn – telefon, nettbrett og PC. Nyttig hvis du har mistet en enhet.',
        confirmLabel: 'Logg ut alle',
        danger: true,
      });
      if (!ok) return;
    }
    setLeaving(everywhere ? 'everywhere' : 'here');
    try {
      await logout({ everywhere });
      // Ingenting om familien skal ligge igjen på en enhet som er logget ut – heller
      // ikke minner som aldri ble sendt, med bildene sine.
      clearPrefs();
      await forgetUnsent(user.id);
    } catch (failure) {
      toast(errorMessage(failure), { tone: 'danger' });
      setLeaving(null);
    }
  };

  if (!user) return null;

  return html`
    <${Page} title="Meg" class="acct">
      <div class="acct-who">
        <${Avatar} user=${user} size=${64} />
        <div class="acct-who-text">
          <p class="acct-who-name">${user.name || 'Uten navn'}</p>
          <p class="acct-who-email">${user.email}</p>
        </div>
      </div>

      <${NameForm} key=${user.id} user=${user} />

      ${families.length > 0 &&
      html`
        <${Section} title=${families.length > 1 ? 'Minnebøkene dine' : 'Minneboka di'}>
          ${families.length > 1 && html`<p class="acct-note">Velg hvilken som skal være åpen. Alt du skriver ned, havner i den.</p>`}
          <${Families} families=${families} familyId=${familyId} />
        <//>
      `}

      <${Section} title="Logg ut">
        <p class="acct-note">Du må ha en ny kode på e-post for å logge inn igjen.</p>
        <div class="acct-out">
          <${Button} icon="log-out" busy=${leaving === 'here'} disabled=${leaving === 'everywhere'} onClick=${() => leave(false)}>Logg ut<//>
          <${Button} variant="ghost" busy=${leaving === 'everywhere'} disabled=${leaving === 'here'} onClick=${() => leave(true)}>
            Logg ut alle enheter
          <//>
        </div>
      <//>
    <//>
  `;
}
