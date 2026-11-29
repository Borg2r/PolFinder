// PolFinder.no – peker mot nærmeste Vinmonopol.
// Denne fila knytter sammen posisjon, kompass, butikkliste og skjermbildet.
// Posisjonen brukes bare her i nettleseren og sendes ikke noe sted.

import { angleDiff, bearingDeg, compassWord, formatDistance, norm360, pickTarget } from './geo.js';
import { declination } from './declination.js';
import { requestCompassPermission, watchCompass } from './compass.js';
import { loadStores } from './stores.js';

const el = {
  app: document.getElementById('app'),
  title: document.getElementById('title'),
  meta: document.getElementById('meta'),
  hint: document.getElementById('hint'),
  arrow: document.getElementById('arrow'),
  start: document.getElementById('start'),
  directions: document.getElementById('directions'),
  announcer: document.getElementById('announcer'),
};

const COMPASS_WAIT_MS = 4000;        // så lenge venter vi på første kompassmåling
const LOCATE_WAIT_MS = 20_000;       // så lenge venter vi på første posisjon før vi sier fra
const CALIBRATION_TIP_MS = 8000;     // hvor lenge kalibreringstipset vises ved oppstart
const ANNOUNCE_GAP_MS = 5000;        // minste opphold mellom meldinger til skjermleser
const SMOOTHING_S = 0.12;            // tidskonstant for pilas bevegelse
const COARSE_ACCURACY_M = 1000;      // dårligere enn dette regnes som «omtrentlig posisjon»

const GEO_OPTIONS = { enableHighAccuracy: true, maximumAge: 5000, timeout: 30_000 };

const state = {
  view: 'start',
  stores: null,                      // butikklista når den er lastet
  storesLoading: null,
  position: null,                    // { lat, lon, accuracy } – nullstilles ved hvert nytt forsøk
  declination: 0,
  target: null,                      // { store, distance }
  bearing: 0,
  compass: 'off',                    // off | waiting | on | denied | missing
  magneticHeading: null,             // magnetisk kurs for «opp på skjermen», rett fra kompasset
  poorCompass: false,                // iOS melder stor usikkerhet
  calibrationTipUntil: 0,
  reloadOnRetry: false,              // «Prøv igjen» må laste siden på nytt
  arrowShown: 0,
  drawnArrow: null,
  watchId: null,
  locateTimer: null,
  stopCompass: null,
  compassTimer: null,
  frame: null,
  lastFrame: 0,
  announced: '',
  announcedAt: 0,
  announceTimer: null,
};

// ---------- Skjermbilde ----------

function setView(view) {
  state.view = view;
  el.app.dataset.view = view;
  const tracking = view === 'tracking';
  const hideStart = tracking || view === 'locating';
  // Knappen som har fokus forsvinner: flytt fokus til overskriften, så tastatur
  // og skjermleser fortsetter derfra i stedet for fra toppen av siden.
  if (hideStart && document.activeElement === el.start) el.title.focus({ preventScroll: true });
  el.start.hidden = hideStart;
  el.directions.hidden = !tracking;
  if (tracking) {
    startRendering();
  } else {
    stopRendering();
    delete el.app.dataset.arrived;
    setHint('');
  }
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function setHint(text) {
  setText(el.hint, text);
  el.hint.hidden = !text;
}

function showMessage(view, title, meta) {
  setText(el.title, title);
  setText(el.meta, meta);
  setText(el.start, 'Prøv igjen');
  setView(view);
}

function showError(title, meta) {
  showMessage('error', title, meta);
  announce(`${title}. ${meta}`, { now: true });
}

// ---------- Butikkliste ----------

/** Laster butikklista én gang. Mislykkes det, prøves det på nytt ved neste kall. */
function loadStoresOnce() {
  state.storesLoading ??= loadStores().then(
    (stores) => (state.stores = stores),
    (error) => {
      state.storesLoading = null;
      throw error;
    },
  );
  return state.storesLoading;
}

// ---------- Oppstart ----------

/**
 * Starter kompass og posisjon. Kalles fra startknappen: iOS viser bare
 * kompass-spørsmålet når forespørselen kommer som direkte følge av et trykk,
 * så ingenting asynkront får skje før requestCompassPermission().
 */
async function begin() {
  if (state.reloadOnRetry) {
    location.reload();
    return;
  }
  if (!window.isSecureContext || !('geolocation' in navigator)) {
    showError('Mangler posisjon', 'Nettleseren gir ikke tilgang til posisjon her. Åpne PolFinder.no over HTTPS i en nyere nettleser.');
    return;
  }
  // Hvert forsøk starter med blanke ark, så vakthunden og feilmeldingene gjelder dette forsøket.
  state.position = null;
  state.target = null;
  showMessage('locating', 'Finner posisjonen din …', 'Det kan ta noen sekunder.');

  const permission = await requestCompassPermission();
  startCompass(permission);
  startGeolocation();
  loadStoresOnce().catch(() => {}); // meldes fra om når posisjonen er klar
}

/**
 * Lytter alltid etter kompasskurs, uansett hva tillatelsen svarte. Kommer det
 * ingen målinger, forklarer vi hvorfor og viser retningen med nord opp – og
 * bytter tilbake til kompass så snart en måling dukker opp.
 */
function startCompass(permission) {
  state.stopCompass?.();
  clearTimeout(state.compassTimer);
  state.magneticHeading = null;
  state.poorCompass = false;
  state.compass = permission === 'denied' ? 'denied' : 'waiting';
  state.stopCompass = watchCompass(onCompass);
  state.compassTimer = setTimeout(() => {
    if (state.compass === 'waiting') {
      state.compass = 'missing';
      updateHint();
    }
  }, COMPASS_WAIT_MS);
}

function onCompass(reading) {
  state.magneticHeading = reading.heading;

  let changed = false;
  if (reading.accuracy !== null) {
    // Litt treghet rundt grensa, så hintet ikke blinker av og på.
    const poor = state.poorCompass ? reading.accuracy > 25 : reading.accuracy > 35;
    changed = poor !== state.poorCompass;
    state.poorCompass = poor;
  }
  if (state.compass !== 'on') {
    state.compass = 'on';
    changed = true;
    if (reading.accuracy === null) {
      // Android oppgir ikke hvor sikkert kompasset er: vis et kort tips i stedet.
      state.calibrationTipUntil = Date.now() + CALIBRATION_TIP_MS;
      setTimeout(updateHint, CALIBRATION_TIP_MS + 50);
    }
  }
  if (changed) updateHint();
}

function startGeolocation() {
  stopGeolocation();
  state.watchId = navigator.geolocation.watchPosition(onPosition, onPositionError, GEO_OPTIONS);
  armLocateWatchdog();
}

/**
 * Sier fra hvis posisjonen lar vente på seg. Enkelte nettlesere (bl.a. iOS-apper
 * på Hjem-skjermen) kan la være å svare i det hele tatt. Står nettleserens
 * spørsmål om tilgang fortsatt ubesvart når tida er ute, venter vi én runde til,
 * så brukeren ikke får en feilmelding bak spørsmålet.
 */
function armLocateWatchdog(extended = false) {
  clearTimeout(state.locateTimer);
  state.locateTimer = setTimeout(async () => {
    const timer = state.locateTimer;
    let asking = false;
    if (!extended) {
      try {
        asking = (await navigator.permissions.query({ name: 'geolocation' })).state === 'prompt';
      } catch {
        // Permissions API mangler: gå rett til meldingen.
      }
      if (state.locateTimer !== timer) return; // et nytt forsøk har tatt over
    }
    if (asking) {
      armLocateWatchdog(true);
      return;
    }
    if (!state.position && state.view === 'locating') {
      showError('Finner ikke posisjonen', 'Sjekk at posisjonstjenester er slått på, og prøv igjen – gjerne under åpen himmel.');
    }
  }, LOCATE_WAIT_MS);
}

function stopGeolocation() {
  clearTimeout(state.locateTimer);
  if (state.watchId !== null) navigator.geolocation.clearWatch(state.watchId);
  state.watchId = null;
}

function onPositionError(error) {
  if (error.code === error.PERMISSION_DENIED) {
    stopGeolocation();
    state.position = null;
    state.target = null;
    // Safari husker et avslag så lenge siden er åpen, så et nytt forsøk må laste siden på nytt.
    state.reloadOnRetry = true;
    showError(
      'Ingen tilgang til posisjon',
      'PolFinder trenger posisjonen din for å peke mot nærmeste pol. Tillat posisjon for nettleseren og for dette nettstedet i innstillingene, og prøv igjen. Åpnet du lenka inne i en annen app? Åpne PolFinder.no i Safari eller Chrome i stedet.',
    );
    return;
  }
  // Midlertidig bortfall: behold forrige posisjon om vi har en, ellers si fra.
  // Overvåkingen fortsetter, så appen henter seg inn av seg selv når signalet er tilbake.
  if (!state.position) {
    showError('Finner ikke posisjonen', 'Sjekk at posisjonstjenester er slått på, og prøv igjen – gjerne under åpen himmel.');
  }
}

// ---------- Posisjon og mål ----------

async function onPosition({ coords }) {
  clearTimeout(state.locateTimer);
  state.position = { lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy };
  state.declination = declination(coords.latitude, coords.longitude);

  if (!state.stores) {
    if (state.view === 'locating') setText(el.meta, 'Henter butikklista …');
    try {
      await loadStoresOnce();
    } catch {
      // Uten butikkliste er det ingenting å peke på. Stopp posisjonen til brukeren prøver igjen.
      stopGeolocation();
      showError('Fikk ikke hentet butikklista', 'Sjekk nettforbindelsen og prøv igjen.');
      return;
    }
  }
  if (!state.position || state.watchId === null) return; // stoppet mens vi ventet
  updateTarget();
}

function directionsUrl(store) {
  const params = new URLSearchParams({ api: '1', destination: `${store.lat},${store.lon}` });
  return `https://www.google.com/maps/dir/?${params}`;
}

function updateTarget() {
  const { lat, lon, accuracy } = state.position;
  const target = pickTarget(state.stores, lat, lon, state.target?.store);
  if (!target) return;
  state.target = target;
  state.bearing = bearingDeg(lat, lon, target.store.lat, target.store.lon);

  const { store, distance } = target;
  // Framme når vi står ved butikken – men en unøyaktig posisjon får ikke avgjøre det alene.
  const arrived = distance <= Math.max(20, Math.min(accuracy || 0, 40));
  const place = store.addr || store.city || '';

  setText(el.title, store.name);
  setText(el.meta, arrived ? 'Du er framme.' : place ? `${formatDistance(distance)} · ${place}` : formatDistance(distance));
  el.directions.href = directionsUrl(store);
  el.app.dataset.arrived = String(arrived);

  const first = state.view !== 'tracking';
  if (first) {
    // Første mål: sett pila rett på plass i stedet for å la den sveipe inn fra null.
    const heading = currentHeading() ?? 0;
    state.arrowShown = state.bearing - heading;
    setView('tracking');
  }
  updateHint();
  updateAnnouncement(first);
}

// ---------- Kurs og tegning ----------

/**
 * Geografisk kurs for «opp på skjermen», eller null når kompasset ikke gir noe.
 * Misvisningen legges til her og ikke når målingen kommer inn: en telefon som
 * ligger stille sender ingen nye målinger, og den første kan komme før posisjonen.
 */
function currentHeading() {
  if (state.compass !== 'on' || state.magneticHeading === null) return null;
  return norm360(state.magneticHeading + state.declination);
}

function updateHint() {
  if (state.view !== 'tracking') return;
  const accuracy = state.position?.accuracy ?? 0;
  let text = '';
  if (accuracy > COARSE_ACCURACY_M) {
    text = `Posisjonen er omtrentlig (± ${Math.round(accuracy / 1000)} km). Slå på nøyaktig posisjon for riktig retning.`;
  } else if (state.compass === 'denied') {
    text = 'PolFinder har ikke fått tilgang til kompasset, så pila viser retningen med nord opp. Lukk nettleseren helt og åpne siden på nytt for å bli spurt igjen.';
  } else if (state.compass === 'missing') {
    text = 'Får ikke kontakt med kompasset, så pila viser retningen med nord opp.';
  } else if (state.compass === 'on' && state.poorCompass) {
    text = 'Kompasset er unøyaktig. Beveg telefonen i et åttetall, unna metall og magneter.';
  } else if (state.compass === 'on' && Date.now() < state.calibrationTipUntil) {
    text = 'Peker pila feil? Beveg telefonen i et åttetall.';
  }
  setHint(text);
}

function startRendering() {
  if (state.frame !== null) return;
  state.lastFrame = performance.now();
  state.frame = requestAnimationFrame(render);
}

function stopRendering() {
  if (state.frame !== null) cancelAnimationFrame(state.frame);
  state.frame = null;
}

function render(now) {
  const dt = Math.min(0.25, Math.max(0, (now - state.lastFrame) / 1000));
  state.lastFrame = now;

  // Vinkelen holdes «uavviklet» (kan passere 360), og hvert steg tar korteste vei.
  // Dermed snurrer aldri pila en hel runde når kursen passerer nord.
  const heading = currentHeading() ?? 0;
  const blend = 1 - Math.exp(-dt / SMOOTHING_S);
  state.arrowShown += angleDiff(state.arrowShown, state.bearing - heading) * blend;

  const arrow = state.arrowShown.toFixed(1);
  if (arrow !== state.drawnArrow) {
    el.arrow.setAttribute('transform', `rotate(${arrow})`);
    state.drawnArrow = arrow;
  }
  state.frame = requestAnimationFrame(render);
}

// ---------- Skjermleser ----------

function relativeWord(angle) {
  const a = angleDiff(0, angle);
  const side = a < 0 ? 'venstre' : 'høyre';
  const abs = Math.abs(a);
  if (abs <= 20) return 'rett fram';
  if (abs <= 65) return `litt til ${side}`;
  if (abs <= 115) return `til ${side}`;
  if (abs <= 160) return `bak deg til ${side}`;
  return 'rett bak deg';
}

/**
 * Sier fra til skjermlesere. Vanlige oppdateringer kommer høyst hvert femte
 * sekund – den siste som måtte vente, blir lest når oppholdet er over.
 * Med `now` leses meldingen straks, også om den er lik den forrige (feilmeldinger).
 */
function announce(text, { now = false } = {}) {
  clearTimeout(state.announceTimer);
  const wait = now ? 0 : state.announcedAt + ANNOUNCE_GAP_MS - Date.now();
  if (wait > 0) {
    state.announceTimer = setTimeout(() => announce(text), wait);
    return;
  }
  if (text === state.announced && !now) return;
  const repeated = text === state.announced;
  state.announced = text;
  state.announcedAt = Date.now();
  if (repeated) {
    // Samme tekst på nytt leses bare opp hvis feltet først tømmes.
    el.announcer.textContent = '';
    state.announceTimer = setTimeout(() => {
      el.announcer.textContent = text;
    }, 100);
  } else {
    el.announcer.textContent = text;
  }
}

function updateAnnouncement(now = false) {
  if (!state.target) return;
  const { store, distance } = state.target;
  if (el.app.dataset.arrived === 'true') {
    announce(`${store.name}. Du er framme.`, { now });
    return;
  }
  const heading = currentHeading();
  const direction =
    heading === null ? `retning ${compassWord(state.bearing)}` : relativeWord(state.bearing - heading);
  announce(`${store.name}, ${formatDistance(distance)}, ${direction}.`, { now });
}

// ---------- Hendelser ----------

el.start.addEventListener('click', begin);

// Sensorer og posisjon fryses mens siden ligger i bakgrunnen, og posisjons-
// overvåkingen kan bli hengende etterpå. Start den på nytt når brukeren er tilbake.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || state.watchId === null) return;
  if (!state.position) {
    startGeolocation(); // fortsatt på leting: start klokka på nytt også
    return;
  }
  navigator.geolocation.clearWatch(state.watchId);
  state.watchId = navigator.geolocation.watchPosition(onPosition, onPositionError, GEO_OPTIONS);
});

// Hent butikklista mens brukeren ser på startskjermen.
loadStoresOnce().catch(() => {});

// Er både posisjon og kompass allerede tillatt, går vi rett til pila uten startknapp.
// (På iOS må kompasset godkjennes med et trykk, så der blir knappen stående.)
(async () => {
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' });
    if (status.state !== 'granted') return;
    if ((await requestCompassPermission()) !== 'granted') return;
    if (state.view === 'start') begin();
  } catch {
    // Permissions API mangler: behold startknappen.
  }
})();

if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(new URL('../sw.js', import.meta.url)).catch(() => {});
  });
}
