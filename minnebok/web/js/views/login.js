// Innlogging: e-postadresse inn, engangskode på e-post, koden skrives inn her.
//
// Koden skrives inn for hånd (ingen lenke i e-posten): appen er installert på
// hjemskjermen, og en lenke ville åpnet nettleseren – der innloggingen ikke hjelper.
// Det betyr at brukeren forlater appen for å lese e-posten. Derfor husker vi på
// enheten hvor vi var (adresse og tidspunkt, aldri koden), så de kommer rett tilbake
// til kodefeltet om telefonen har lastet appen på nytt i mellomtiden.

import { parseEmail } from '/shared/email.js';
import { api, errorMessage } from '../api.js';
import { BrandMark } from '../components/brand.js';
import { Button } from '../components/button.js';
import { Field, TextInput } from '../components/form.js';
import { cx } from '../lib/cx.js';
import { getPref, setPref } from '../lib/prefs.js';
import { html, useEffect, useRef, useState } from '../lib/ui.js';
import { navigate } from '../router.js';
import { loadSession } from '../store.js';

const PENDING_KEY = 'login';
const CODE_LENGTH = 6;

/**
 * Hvor brukeren skal etter innlogging: nye og navnløse til velkomsten, resten dit de var
 * (`next`, fra ?neste=) eller hjem.
 */
export function pathAfterLogin(state, next = null) {
  if (state.families.length === 0 || !state.user?.name) return '/velkommen';
  return safeNext(next) ?? '/';
}

/**
 * Bare adresser i appen selv – aldri en lenke ut (//annen.no) eller tilbake til innloggingen.
 * Adressen tolkes slik nettleseren gjør det: den fjerner tabulator og linjeskift, så
 * «/<tab>/annen.no» blir «//annen.no». Svaret er stien slik nettleseren leser den.
 */
export function safeNext(value) {
  if (typeof value !== 'string' || value.length > 500) return null;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const here = 'http://minnebok.invalid';
  let url;
  try {
    url = new URL(value, here);
  } catch {
    return null;
  }
  if (url.origin !== here) return null;
  if (url.pathname === '/logg-inn' || url.pathname.startsWith('/logg-inn/')) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Rammen rundt innlogging og velkomst: merket øverst og en smal kolonne midt på siden.
 * @param {{ tagline?: string, footer?: any, compact?: boolean }} props
 *   `compact`: lite merke (velkomsten – der er det innholdet som skal ha plassen).
 */
export function AuthFrame({ tagline, footer, compact = false, class: className, children }) {
  return html`
    <div class=${cx('login', compact && 'login-compact', className)}>
      <div class="login-column">
        <header class="login-brand">
          <${BrandMark} size=${compact ? 40 : 64} />
          <p class="login-name">Minnebok</p>
          ${tagline && html`<p class="login-tagline">${tagline}</p>`}
        </header>
        ${children}
      </div>
      ${footer}
    </div>
  `;
}

/** Sekunder igjen til et tidspunkt, talt ned mens komponenten vises. */
function useSecondsUntil(timestamp) {
  const [, tick] = useState(0);
  const left = Math.max(0, Math.ceil((timestamp - Date.now()) / 1000));
  useEffect(() => {
    if (left <= 0) return undefined;
    // Regnes fra klokka hver gang, så nedtellingen stemmer også etter at fanen har sovet.
    const timer = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [timestamp, left <= 0]);
  return left;
}

function readPending() {
  const saved = getPref(PENDING_KEY, null);
  if (!saved || typeof saved.email !== 'string' || typeof saved.sentAt !== 'number') return null;
  const age = Date.now() - saved.sentAt;
  // Koden er utløpt (eller klokka er stilt): begynn forfra.
  if (age < 0 || age > (saved.expiresIn ?? 600) * 1000) return null;
  return saved;
}

// Et eksempel på hva en minnebok er, i appens egen stil. Sier mer enn en punktliste.
function Sample() {
  return html`
    <figure class="login-sample" aria-hidden="true">
      <blockquote class="login-sample-quote t-quote">Pappa, hvorfor er månen våken om dagen?</blockquote>
      <figcaption class="login-sample-by">
        <span class="login-sample-dot"></span>
        <span>Emma</span>
        <span class="login-sample-age t-hand">3 år 2 mnd</span>
      </figcaption>
    </figure>
  `;
}

export function LoginView({ query } = {}) {
  const [pending, setPending] = useState(readPending);
  const [step, setStep] = useState(pending ? 'code' : 'email');
  const [email, setEmail] = useState(pending?.email ?? '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [devCode, setDevCode] = useState(null);
  const emailRef = useRef(null);
  const codeRef = useRef(null);
  // Koden er godtatt, men vi fikk ikke hentet resten: neste forsøk skal ikke bruke koden om igjen.
  const verified = useRef(false);

  const resendIn = useSecondsUntil(pending ? pending.sentAt + (pending.resendAfter ?? 60) * 1000 : 0);

  // Fokus følger steget, så tastaturet er oppe og skjermleseren er på rett sted.
  useEffect(() => {
    (step === 'code' ? codeRef : emailRef).current?.focus();
  }, [step]);

  const remember = (reply, address) => {
    const next = {
      email: reply.email ?? address,
      sentAt: Date.now(),
      resendAfter: reply.resendAfter ?? 60,
      expiresIn: reply.expiresIn ?? 600,
    };
    setPref(PENDING_KEY, next);
    setPending(next);
    setEmail(next.email);
    setDevCode(reply.devCode ?? null);
  };

  const requestCode = async (event) => {
    event?.preventDefault();
    if (busy) return;
    const parsed = parseEmail(email);
    if (!parsed.ok) {
      setError(parsed.message);
      emailRef.current?.focus();
      return;
    }
    // Samme adresse som nettopp fikk en kode («Bytt e-postadresse» og tilbake igjen):
    // koden gjelder fortsatt, og tjeneren ville bare bedt oss vente.
    if (pending && pending.email === parsed.email && resendIn > 0) {
      setError(null);
      setStep('code');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      remember(await api.requestCode(parsed.email), parsed.email);
      setCode('');
      setStep('code');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    if (busy || resendIn > 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      remember(await api.requestCode(email), email);
      setCode('');
      setNotice('Vi har sendt en ny kode. Den forrige gjelder ikke lenger.');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
      codeRef.current?.focus();
    }
  };

  const finish = async () => {
    const state = await loadSession();
    if (state.status !== 'ready') {
      setError('Du er logget inn, men vi fikk ikke hentet minneboka. Prøv igjen.');
      return;
    }
    setPref(PENDING_KEY, null);
    navigate(pathAfterLogin(state, query?.neste ?? null), { replace: true });
  };

  const verify = async (value) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (!verified.current) {
        await api.verify(email, value);
        verified.current = true;
      }
      await finish();
    } catch (failure) {
      setError(errorMessage(failure));
      // Behold sifrene: ofte er det ett som er feil, og det er raskere å rette enn å begynne på nytt.
      requestAnimationFrame(() => codeRef.current?.focus());
    } finally {
      setBusy(false);
    }
  };

  const onCodeInput = (event) => {
    // Koder limes ofte inn med mellomrom («123 456») eller med tekst rundt. Bare sifrene teller.
    const digits = event.currentTarget.value.replace(/\D/g, '').slice(0, CODE_LENGTH);
    // Skriv tilbake selv: endrer ikke tilstanden seg (en bokstav ble tastet), tegnes ikke feltet på nytt.
    event.currentTarget.value = digits;
    setCode(digits);
    setError(null);
    // Seks sifre er hele koden – ikke noe å vente på.
    if (digits.length === CODE_LENGTH && digits !== code) verify(digits);
  };

  const submitCode = (event) => {
    event.preventDefault();
    if (code.length !== CODE_LENGTH && !verified.current) {
      setError('Koden har seks sifre.');
      codeRef.current?.focus();
      return;
    }
    verify(code);
  };

  const changeEmail = () => {
    setStep('email');
    setCode('');
    setError(null);
    setNotice(null);
    setDevCode(null);
    verified.current = false;
  };

  const useDevCode = () => {
    setCode(devCode);
    setError(null);
    verify(devCode);
  };

  return html`
    <${AuthFrame}
      tagline="Det ungene sier, det de får til og bildene dere tar – samlet, og til en bok når året er omme."
      footer=${html`<${Sample} />`}
    >
      ${step === 'email'
        ? html`
            <form class="login-card" onSubmit=${requestCode} novalidate>
              <h1 class="login-title">Logg inn</h1>
              <${Field} label="E-postadresse" error=${error} hint="Du får en engangskode på e-post. Ingen passord å huske.">
                <${TextInput}
                  inputRef=${emailRef}
                  type="email"
                  name="email"
                  inputmode="email"
                  autocomplete="email"
                  autocapitalize="none"
                  autocorrect="off"
                  spellcheck=${false}
                  enterkeyhint="send"
                  placeholder="navn@eksempel.no"
                  value=${email}
                  onInput=${(event) => {
                    setEmail(event.currentTarget.value);
                    setError(null);
                  }}
                />
              <//>
              <${Button} type="submit" variant="primary" size="lg" block busy=${busy}>Send meg en kode<//>
            </form>
          `
        : html`
            <form class="login-card" onSubmit=${submitCode} novalidate>
              <h1 class="login-title">Sjekk e-posten din</h1>
              <p class="login-lead">
                Vi har sendt en kode på seks sifre til <strong class="login-address">${email}</strong>.
              </p>
              <${Field} label="Engangskode" error=${error}>
                <${TextInput}
                  inputRef=${codeRef}
                  class="login-code"
                  type="text"
                  name="code"
                  inputmode="numeric"
                  autocomplete="one-time-code"
                  pattern="[0-9]*"
                  autocapitalize="none"
                  autocorrect="off"
                  spellcheck=${false}
                  enterkeyhint="done"
                  placeholder="······"
                  readonly=${busy}
                  value=${code}
                  onInput=${onCodeInput}
                />
              <//>
              <${Button} type="submit" variant="primary" size="lg" block busy=${busy}>Logg inn<//>

              <p class="login-notice" role="status">${notice}</p>

              <div class="login-actions">
                <${Button} variant="ghost" size="sm" disabled=${busy || resendIn > 0} onClick=${resend}>
                  ${resendIn > 0 ? html`Send ny kode om <span class="t-num">${resendIn}</span> s` : 'Send ny kode'}
                <//>
                <${Button} variant="ghost" size="sm" disabled=${busy} onClick=${changeEmail}>Bytt e-postadresse<//>
              </div>
              <p class="login-hint">Kom den ikke fram? Sjekk søppelposten. Koden varer i ti minutter.</p>

              ${devCode &&
              html`
                <button type="button" class="login-dev" onClick=${useDevCode} disabled=${busy}>
                  <span class="login-dev-label">Utviklingsmodus</span>
                  <span>Koden er <span class="login-dev-code t-num">${devCode}</span> – trykk for å bruke den</span>
                </button>
              `}
            </form>
          `}
    <//>
  `;
}
