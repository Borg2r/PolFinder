// Kobler nettleserens orienteringshendelser til kompassmatten i heading.js.

import { readHeading } from './heading.js';

/**
 * Har nettleseren en egen tillatelse for bevegelsessensorene?
 * Gjelder iOS Safari (krever trykk og spør brukeren) og nyere Chromium.
 */
function compassHasPermissionApi() {
  return (
    typeof DeviceOrientationEvent !== 'undefined' &&
    typeof DeviceOrientationEvent.requestPermission === 'function'
  );
}

/**
 * Ber om tilgang til kompasset. På iOS vises spørsmålet bare når kallet kommer
 * direkte fra et trykk; uten trykk svarer nettleseren bare «granted» hvis
 * tilgangen allerede er gitt.
 *
 * @returns {Promise<'granted'|'denied'|'unknown'>} «unknown» betyr at vi ikke
 *   fikk noe klart svar (kalt uten trykk, eller nettleseren kunne ikke spørre).
 */
export async function requestCompassPermission() {
  if (!compassHasPermissionApi()) return 'granted';
  try {
    const answer = await DeviceOrientationEvent.requestPermission();
    if (answer === 'granted' || answer === 'denied') return answer;
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Hvor mange grader skjerminnholdet er rotert i forhold til enhetens naturlige
 * stilling (0, 90, 180, 270 – der 90 betyr at toppkanten peker mot venstre).
 *
 * `window.orientation` foretrekkes når den finnes: iOS 16.4–16.x rapporterte
 * `screen.orientation.angle` speilvendt i liggende format, mens den gamle
 * egenskapen alltid har vært riktig. På Android er de to like.
 */
export function screenAngle() {
  const legacy = globalThis.orientation; // 0, 90, −90, 180
  if (typeof legacy === 'number' && Number.isFinite(legacy)) return (legacy + 360) % 360;
  const angle = globalThis.screen?.orientation?.angle;
  return typeof angle === 'number' && Number.isFinite(angle) ? angle : 0;
}

/**
 * Lytter etter kompasskurs. `onReading` får { heading, accuracy, source } der
 * heading er magnetisk kurs for «opp på skjermen».
 * @returns {() => void} funksjon som stopper lyttingen
 */
export function watchCompass(onReading) {
  const handle = (event) => {
    const reading = readHeading(event, screenAngle());
    if (reading) onReading(reading);
  };
  // Android-nettlesere (Chrome, Samsung, Firefox) sender absolutte vinkler i
  // «deviceorientationabsolute». iOS gir webkitCompassHeading i den vanlige
  // hendelsen. Relative hendelser siles bort i readHeading.
  const types = ['deviceorientation'];
  if ('ondeviceorientationabsolute' in window) types.push('deviceorientationabsolute');
  for (const type of types) window.addEventListener(type, handle);
  return () => {
    for (const type of types) window.removeEventListener(type, handle);
  };
}
