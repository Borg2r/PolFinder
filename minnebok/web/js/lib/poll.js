// Holder en liste fersk mens den står fremme på skjermen. En PC på kjøkkenbenken som
// alltid viser tidslinja, får aldri beskjed om at fanen er hentet fram igjen – og ville
// da aldri vist det noen la inn fra telefonen, før noen trykket seg inn i appen.
//
// Derfor spør den tjeneren igjen med jevne mellomrom: bare mens siden synes og vi har
// nett, aldri to ganger samtidig, og ikke oftere enn nødvendig. Har lista nettopp blitt
// hentet av en annen grunn (fanen ble hentet fram, brukeren byttet skjerm), telles det
// fra da. Ingen push fra tjeneren: én liten forespørsel i minuttet er nok for en familie.

import { useEffect, useRef } from './ui.js';

/** Hvor ofte en liste som står fremme, spør om det er kommet noe nytt. */
export const POLL_MS = 60_000;

const realTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id),
};

/**
 * Selve tidsplanen, uten DOM. Den som bruker den, kaller `wake()` når noe som angår
 * planen har endret seg (siden ble synlig, nettet kom tilbake, lista ble hentet).
 * @param {object} options
 * @param {() => unknown} options.run henter på nytt. Et løfte ventes på før neste runde planlegges
 * @param {() => boolean} options.active sann når det er verdt å spørre (siden synes, vi har nett)
 * @param {() => number} [options.freshAt] når lista sist ble hentet, av hvem som helst (0: aldri)
 * @param {number} [options.every] ms mellom hver gang
 * @param {() => number} [options.now]
 * @param {{ set: (fn: Function, ms: number) => unknown, clear: (id: unknown) => void }} [options.timers]
 * @returns {{ wake(): void, stop(): void }}
 */
export function createPoller({ run, active, freshAt = () => 0, every = POLL_MS, now = Date.now, timers = realTimers }) {
  let timer = null;
  let running = false;
  let stopped = false;
  // Lista er nettopp hentet av den som lager oss. Et forsøk som feilet, teller også: ellers
  // ville et nett som svikter, gitt nye forsøk i ett kjør. Det telles fra forsøket er
  // ferdig, så et tregt svar ikke blir fulgt av et nytt med en gang.
  let triedAt = now();

  // Et tidspunkt «i framtida» betyr at klokka på enheten er stilt tilbake siden (for hånd,
  // eller av nettet). Det regnes som ukjent: ellers ville hentingen stått stille til klokka
  // tok det igjen.
  const seen = (time) => (time <= now() ? time : -Infinity);
  const last = () => Math.max(seen(Number(freshAt()) || 0), seen(triedAt));

  function cancel() {
    if (timer !== null) timers.clear(timer);
    timer = null;
  }

  function schedule() {
    cancel();
    // Mens den står på pause, venter vi på neste wake() i stedet for å telle ned.
    if (stopped || running || !active()) return;
    timer = timers.set(tick, Math.max(0, last() + every - now()));
  }

  async function tick() {
    timer = null;
    if (stopped || running || !active()) return;
    // Noen andre hentet lista mens vi ventet: tell fra da.
    if (now() - last() < every) {
      schedule();
      return;
    }
    running = true;
    try {
      await run();
    } catch {
      // Neste runde prøver igjen. Det som står på skjermen, er godt nok så lenge.
    } finally {
      running = false;
      triedAt = now();
    }
    schedule();
  }

  return {
    wake: schedule,
    stop() {
      stopped = true;
      cancel();
    },
  };
}

/**
 * Henter på nytt hvert minutt så lenge komponenten står på skjermen, siden synes og vi
 * har nett. `run` og `freshAt` kan byttes fra tegning til tegning; den siste brukes.
 * @param {() => unknown} run
 * @param {{ online: boolean, freshAt?: () => number, every?: number }} options
 */
export function usePolling(run, { online, freshAt, every = POLL_MS }) {
  const latest = useRef({ run, online, freshAt });
  latest.current = { run, online, freshAt };
  const poller = useRef(null);

  useEffect(() => {
    const current = createPoller({
      every,
      run: () => latest.current.run(),
      active: () => latest.current.online && document.visibilityState === 'visible',
      freshAt: () => latest.current.freshAt?.() ?? 0,
    });
    poller.current = current;
    const wake = () => current.wake();
    document.addEventListener('visibilitychange', wake);
    current.wake();
    return () => {
      current.stop();
      document.removeEventListener('visibilitychange', wake);
    };
  }, [every]);

  // Nettet er tilbake: begynn å telle igjen.
  useEffect(() => poller.current?.wake(), [online]);
}
