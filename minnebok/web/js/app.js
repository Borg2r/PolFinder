// Appens ramme: hvilke adresser som finnes, hvem som slipper inn hvor, og skallet rundt
// skjermene – bunnlinje med opptaksknapp på mobil, sidemeny på større skjermer.
//
// Skjermene selv ligger i views/ og vet ingenting om skallet. En ny skjerm trenger
// bare en linje i ROUTES.

import { CaptureHost, openCapture } from './capture/index.js';
import { Avatar } from './components/avatar.js';
import { BrandMark, Wordmark } from './components/brand.js';
import { Button, IconButton } from './components/button.js';
import { EmptyState, Loading } from './components/feedback.js';
import { Menu } from './components/menu.js';
import { closeAllSheets, openSheet, OverlayHost } from './components/overlays.js';
import { Page } from './components/page.js';
import { Icon } from './icons.js';
import { cx } from './lib/cx.js';
import { lockPage, trapFocus } from './lib/focus.js';
import { html, useEffect, useErrorBoundary, useLayoutEffect, useRef, useState } from './lib/ui.js';
import { goBack, Link, navigate, setRoutes, useRoute } from './router.js';
import { canEdit, loadSession, selectFamily, useStore } from './store.js';
import { AccountView } from './views/account.js';
import { BooksView } from './views/books.js';
import { ChildView } from './views/child.js';
import { ChildrenView } from './views/children.js';
import { EntryView } from './views/entry.js';
import { FamilyView } from './views/family.js';
import { LoginView, safeNext } from './views/login.js';
import { NotFoundView } from './views/not-found.js';
import { TimelineView } from './views/timeline.js';
import { WelcomeView } from './views/welcome.js';

// ---------- Skjermer som hentes først når de trengs ----------

/**
 * Bokredigereren og stilguiden er store og brukes sjelden: de lastes ikke før noen
 * går dit, så appen åpner like raskt uansett hvor mye de vokser.
 */
function lazy(load, exportName) {
  let Loaded = null;
  let failed = false;
  return function LazyView(props) {
    const [, rerender] = useState(0);
    useEffect(() => {
      if (Loaded) return undefined;
      let alive = true;
      failed = false;
      load()
        .then((module) => {
          Loaded = module[exportName];
        })
        .catch(() => {
          failed = true;
        })
        .finally(() => alive && rerender((n) => n + 1));
      return () => {
        alive = false;
      };
    }, []);
    if (Loaded) return html`<${Loaded} ...${props} />`;
    if (failed) {
      return html`
        <${Page}>
          <${EmptyState}
            icon="wifi-off"
            title="Fikk ikke hentet siden"
            text="Sjekk forbindelsen og prøv igjen."
            action=${html`<${Button} onClick=${() => location.reload()}>Prøv igjen<//>`}
          />
        <//>
      `;
    }
    return html`<${Loading} class="view-loading" />`;
  };
}

const BookNewView = lazy(() => import('./views/book-new.js'), 'BookNewView');
const BookEditorView = lazy(() => import('./views/book-editor.js'), 'BookEditorView');
const BookPrintView = lazy(() => import('./views/book-print.js'), 'BookPrintView');

// ---------- Rutetabellen ----------
//
// layout:  'shell' (standard) – med meny og topplinje
//          'bare'  – skjermen alene (innlogging, velkomst, redigerer, utskrift)
// access:  'member' (standard) – innlogget og med i en familie
//          'user'   – innlogget, familie ikke påkrevd
//          'anon'   – bare for den som ikke er logget inn
//          'any'    – alle
// nav:     hvilket menypunkt som lyser
// back:    siden har en tilbakeknapp; verdien er dit den går når det ikke finnes
//          noen forrige side i appen (brukeren kom rett inn via en lenke)

export const ROUTES = [
  { path: '/logg-inn', name: 'login', view: LoginView, title: 'Logg inn', layout: 'bare', access: 'anon' },
  { path: '/velkommen', name: 'welcome', view: WelcomeView, title: 'Velkommen', layout: 'bare', access: 'user' },
  { path: '/', name: 'timeline', view: TimelineView, title: 'Tidslinje', nav: 'timeline' },
  { path: '/minne/:id', name: 'entry', view: EntryView, title: 'Minne', nav: 'timeline', back: '/' },
  { path: '/barn', name: 'children', view: ChildrenView, title: 'Barn', nav: 'children' },
  { path: '/barn/:id', name: 'child', view: ChildView, title: 'Barn', nav: 'children', back: '/barn' },
  { path: '/familie', name: 'family', view: FamilyView, title: 'Familie', nav: 'family' },
  { path: '/boker', name: 'books', view: BooksView, title: 'Bøker', nav: 'books' },
  { path: '/boker/ny', name: 'book-new', view: BookNewView, title: 'Ny bok', nav: 'books', back: '/boker' },
  { path: '/bok/:id', name: 'book-editor', view: BookEditorView, title: 'Bok', layout: 'bare' },
  { path: '/bok/:id/utskrift', name: 'book-print', view: BookPrintView, title: 'Utskrift', layout: 'bare' },
  { path: '/meg', name: 'account', view: AccountView, title: 'Meg', back: '/' },
];

setRoutes(ROUTES);

export const NAV = [
  { key: 'timeline', href: '/', label: 'Tidslinje', icon: 'timeline' },
  { key: 'children', href: '/barn', label: 'Barn', icon: 'smile' },
  { key: 'books', href: '/boker', label: 'Bøker', icon: 'book-open' },
  { key: 'family', href: '/familie', label: 'Familie', icon: 'family' },
];

export const CAPTURE_TYPES = [
  { type: 'quote', label: 'Sitat', hint: 'Noe de sa', icon: 'quote' },
  { type: 'milestone', label: 'Milepæl', hint: 'Noe de klarte', icon: 'milestone' },
  { type: 'photo', label: 'Bilde', hint: 'Noe dere så', icon: 'camera' },
];

/**
 * Hvor skal brukeren egentlig være? Gir adressen det skal omdirigeres til, eller null
 * når ruta kan vises. Ren funksjon, så reglene kan leses (og testes) på ett sted.
 */
export function redirectFor(route, state, url = '/') {
  const access = route?.access ?? 'member';
  if (access === 'any') return null;
  if (state.status === 'anon') {
    if (access === 'anon') return null;
    // Husk hvor brukeren var (en lenke rett til en bok, et minne som ble endret da økta
    // gikk ut): etter innloggingen skal de tilbake dit, ikke til forsiden. Ikke fra «Meg»:
    // der logger man ut med vilje, og den neste som logger inn, skal starte på forsiden.
    const remember = access === 'member' && url !== '/' && route?.name !== 'account';
    return remember ? `/logg-inn?neste=${encodeURIComponent(url)}` : '/logg-inn';
  }
  if (state.status !== 'ready') return null;
  // Innlogget: innloggingssiden har ikke noe å by på. Kom brukeren dit fra en annen side
  // (?neste=), går vi dit – samme sted som innloggingen selv sender dem. Ellers ville de
  // to dratt hver sin vei i det økta er på plass, og den siste vant.
  if (access === 'anon') return safeNext(new URL(url, 'http://minnebok.invalid').searchParams.get('neste')) ?? '/';
  // Uten navn eller uten minnebok er velkomsten eneste fornuftige sted.
  const needsWelcome = state.families.length === 0 || !state.user?.name;
  if (needsWelcome) return route?.name === 'welcome' ? null : '/velkommen';
  return null;
}

/** Spørringen tilbake som tekst ('?ny=sitat'), for å bygge adressen på nytt. */
function searchOf(query = {}) {
  const text = new URLSearchParams(query).toString();
  return text ? `?${text}` : '';
}

// ---------- Skallet ----------

function NavLink({ item, active, class: className }) {
  return html`
    <${Link} href=${item.href} class=${cx(className, active && 'is-active')} aria-current=${active ? 'page' : undefined}>
      <${Icon} name=${item.icon} size=${22} strokeWidth=${active ? 2 : 1.75} />
      <span>${item.label}</span>
    <//>
  `;
}

/**
 * De tre valgene som spretter opp fra opptaksknappen på mobil. Åpnes gjennom
 * openSheet(), så det tegnes utenfor skallet (som er låst mens valget er oppe).
 */
function CaptureDial({ close }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const unlock = lockPage();
    const release = trapFocus(ref.current, { initial: ref.current.querySelector('button') });
    return () => {
      // Lås opp først: fokus kan ikke gis tilbake til en knapp i en sperret (inert) side.
      unlock();
      release();
    };
  }, []);

  return html`
    <div
      class="dial-layer"
      onKeyDown=${(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div class="dial-scrim" onClick=${() => close()}></div>
      <div ref=${ref} class="dial" role="dialog" aria-modal="true" aria-label="Nytt minne" tabindex="-1">
        <div class="dial-items">
          ${CAPTURE_TYPES.map(
            (item) => html`
              <button key=${item.type} type="button" class="dial-item" onClick=${() => close(item.type)}>
                <span class="dial-icon"><${Icon} name=${item.icon} size=${24} /></span>
                <span class="dial-label">${item.label}</span>
              </button>
            `,
          )}
        </div>
        <button type="button" class="capture-btn dial-close" aria-label="Lukk" onClick=${() => close()}>
          <${Icon} name="x" size=${28} strokeWidth=${2} />
        </button>
      </div>
    </div>
  `;
}

function BottomBar({ active, editable }) {
  const [dialOpen, setDialOpen] = useState(false);
  const left = NAV.slice(0, 2);
  const right = NAV.slice(2);

  const openDial = async () => {
    setDialOpen(true);
    const type = await openSheet(CaptureDial);
    setDialOpen(false);
    if (type) openCapture(type);
  };

  return html`
    <nav class=${cx('bar', !editable && 'bar-plain')} aria-label="Hovedmeny">
      ${left.map((item) => html`<${NavLink} key=${item.key} item=${item} active=${active === item.key} class="bar-item" />`)}
      ${editable &&
      html`
        <span class="bar-capture">
          <button
            type="button"
            class="capture-btn"
            aria-label="Nytt minne"
            aria-haspopup="dialog"
            aria-expanded=${String(dialOpen)}
            onClick=${openDial}
          >
            <${Icon} name="plus" size=${28} strokeWidth=${2} />
          </button>
        </span>
      `}
      ${right.map((item) => html`<${NavLink} key=${item.key} item=${item} active=${active === item.key} class="bar-item" />`)}
    </nav>
  `;
}

function Rail({ active, editable }) {
  const families = useStore((state) => state.families);
  const familyId = useStore((state) => state.familyId);
  const family = families.find((item) => item.id === familyId);

  return html`
    <aside class="rail">
      <${Link} href="/" class="rail-brand" aria-label="Minnebok – til tidslinja"><${Wordmark} /><//>

      ${family &&
      (families.length > 1
        ? html`
            <${Menu}
              class="rail-family-menu"
              align="start"
              label="Bytt minnebok"
              items=${families.map((item) => ({
                label: item.name,
                checked: item.id === familyId,
                onSelect: () => item.id !== familyId && selectFamily(item.id).catch(() => {}),
              }))}
              trigger=${(props) => html`
                <button type="button" class="rail-family rail-family-switch" ...${props}>
                  <span class="rail-family-name">${family.name}</span>
                  <${Icon} name="chevron-down" size=${16} />
                </button>
              `}
            />
          `
        : html`<p class="rail-family"><span class="rail-family-name">${family.name}</span></p>`)}

      ${editable &&
      html`
        <${Menu}
          class="rail-new"
          align="start"
          label="Nytt minne"
          items=${CAPTURE_TYPES.map((item) => ({
            label: item.label,
            hint: item.hint,
            icon: item.icon,
            onSelect: () => openCapture(item.type),
          }))}
          trigger=${(props) => html`<${Button} variant="primary" size="lg" icon="plus" block ...${props}>Nytt minne<//>`}
        />
      `}

      <nav class="rail-nav" aria-label="Hovedmeny">
        ${NAV.map((item) => html`<${NavLink} key=${item.key} item=${item} active=${active === item.key} class="rail-item" />`)}
      </nav>
    </aside>
  `;
}

function TopBar({ route, user }) {
  const back = route.route?.back;
  return html`
    <header class="top">
      <div class="top-start">
        ${back
          ? html`<${IconButton} icon="arrow-left" label="Tilbake" class="top-back" onClick=${() => goBack(back)} />`
          : html`<${Link} href="/" class="top-brand" aria-label="Minnebok – til tidslinja"><${Wordmark} /><//>`}
      </div>
      <div class="top-end">
        ${user &&
        html`
          <${Link}
            href="/meg"
            class=${cx('top-me', route.name === 'account' && 'is-active')}
            aria-label="Meg og kontoen min"
            title=${user.name || 'Meg'}
            aria-current=${route.name === 'account' ? 'page' : undefined}
          >
            <${Avatar} user=${user} size=${36} />
          <//>
        `}
      </div>
    </header>
  `;
}

function OfflineBanner() {
  const online = useStore((state) => state.online);
  if (online) return null;
  return html`
    <div class="offline" role="status">
      <${Icon} name="wifi-off" size=${16} />
      <span>Uten nett. Det du skriver ned, lagres på enheten og sendes når nettet er tilbake.</span>
    </div>
  `;
}

function Shell({ route, children }) {
  const user = useStore((state) => state.user);
  const role = useStore((state) => state.role);
  const editable = Boolean(role) && canEdit();
  const active = route.route?.nav ?? null;
  const mainRef = useRef(null);

  return html`
    <div class="shell">
      <button type="button" class="skip-link" onClick=${() => mainRef.current?.focus()}>Hopp til innholdet</button>
      <${Rail} active=${active} editable=${editable} />
      <div class="shell-main">
        <${TopBar} route=${route} user=${user} />
        <${OfflineBanner} />
        <main ref=${mainRef} class="shell-content" id="innhold" tabindex="-1">${children}</main>
      </div>
      <${BottomBar} active=${active} editable=${editable} />
    </div>
  `;
}

// ---------- Rundt hver skjerm ----------

/** Feiler en skjerm, skal resten av appen stå: vis en vei videre i stedet for hvit side. */
function ViewBoundary({ children }) {
  const [error, reset] = useErrorBoundary((caught) => console.error(caught));
  if (!error) return children;
  return html`
    <${Page}>
      <${EmptyState}
        icon="alert"
        title="Noe gikk galt her"
        text="Det du har lagret er trygt. Prøv å laste siden på nytt."
        action=${html`
          <${Button}
            variant="primary"
            icon="refresh"
            onClick=${() => {
              reset();
              location.reload();
            }}
          >
            Last inn på nytt
          <//>
        `}
      />
    <//>
  `;
}

function Splash() {
  return html`
    <div class="boot" role="status" aria-label="Åpner Minnebok">
      <${BrandMark} size=${56} />
      <p class="boot-name">Minnebok</p>
    </div>
  `;
}

function BootError({ error }) {
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    await loadSession();
    setBusy(false);
  };
  return html`
    <div class="boot">
      <${BrandMark} size=${56} />
      <p class="boot-name">Minnebok</p>
      <p class="boot-text">${error?.code === 'network' ? 'Får ikke kontakt med minneboka. Sjekk forbindelsen.' : (error?.message ?? 'Noe gikk galt.')}</p>
      <${Button} variant="primary" busy=${busy} onClick=${retry}>Prøv igjen<//>
    </div>
  `;
}

export function App() {
  const route = useRoute();
  const status = useStore((state) => state.status);
  const loadError = useStore((state) => state.loadError);
  const families = useStore((state) => state.families);
  const user = useStore((state) => state.user);
  const access = route.route?.access ?? 'member';
  const redirect = redirectFor(route.route, { status, families, user }, route.path + searchOf(route.query));

  useEffect(() => {
    if (redirect) navigate(redirect, { replace: true });
  }, [redirect, route.path]);

  // Fanetittelen forteller hvor man er – også til skjermlesere, som leser den ved sidebytte.
  const title = route.route ? route.route.title : 'Fant ikke siden';
  useEffect(() => {
    document.title = route.name === 'timeline' ? 'Minnebok' : `${title} – Minnebok`;
  }, [title, route.name]);

  // Et ark hører til skjermen det ble åpnet fra – men et ark med noe ulagret i lukkes
  // ikke i det stille (f.eks. når tjeneren logger oss ut midt i en endring).
  useEffect(() => () => closeAllSheets({ keepDirty: true }), [route.path]);

  let content;
  if (status === 'loading' && access !== 'any') {
    content = loadError ? html`<${BootError} error=${loadError} />` : html`<${Splash} />`;
  } else if (redirect) {
    content = html`<${Splash} />`;
  } else {
    const View = route.route?.view ?? NotFoundView;
    // key: ny adresse = ny skjerm, med blanke ark (tilstand, feil, rulleposisjon).
    const view = html`
      <${ViewBoundary} key=${route.path}>
        <${View} params=${route.params} query=${route.query} path=${route.path} />
      <//>
    `;
    const bare = route.route?.layout === 'bare' || (!route.route && status !== 'ready');
    content = bare
      ? html`<main class="bare" id="innhold" data-route=${route.name ?? 'not-found'}>${view}</main>`
      : html`<${Shell} route=${route}>${view}<//>`;
  }

  return html`
    <div id="app-shell" class="app" data-route=${route.name ?? 'not-found'}>${content}</div>
    <div class="sr-only" role="status" aria-live="polite">${title}</div>
    <${CaptureHost} />
    <${OverlayHost} />
  `;
}
