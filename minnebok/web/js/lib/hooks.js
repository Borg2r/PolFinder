// Kroker flere komponenter trenger. Den innkjøpte Preact-utgaven er for gammel til å
// ha useId, så vi lager ID-ene selv.

import { useEffect, useRef, useState } from './ui.js';

let counter = 0;

/** En ID som er stabil gjennom komponentens liv: kobler ledetekst og felt, tittel og dialog. */
export function useUid(prefix = 'id') {
  const ref = useRef(null);
  if (ref.current === null) {
    counter += 1;
    ref.current = `${prefix}-${counter}`;
  }
  return ref.current;
}

/** Sann når media-spørringen treffer, og oppdateres når vinduet endres. */
export function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => (typeof matchMedia === 'function' ? matchMedia(query).matches : false));
  useEffect(() => {
    const list = matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** Grensen mellom mobil- og skrivebordsoppsett. Samme tall som i shell.css. */
export const DESKTOP_QUERY = '(min-width: 900px)';

export function useIsDesktop() {
  return useMediaQuery(DESKTOP_QUERY);
}

/** Lukker noe når det trykkes utenfor `ref`, eller på Escape. */
export function useDismiss(ref, onDismiss, active = true) {
  const handler = useRef(onDismiss);
  handler.current = onDismiss;
  useEffect(() => {
    if (!active) return undefined;
    const onPointer = (event) => {
      if (ref.current && !ref.current.contains(event.target)) handler.current('outside');
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        handler.current('escape');
      }
    };
    // «pointerdown» i innfangingsfasen: da lukkes menyen også når det som trykkes
    // stopper hendelsen selv.
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [active, ref]);
}
