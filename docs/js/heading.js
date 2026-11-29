// Regner om nettleserens orienteringsdata til en kompasskurs for «opp på skjermen».
// Ren matematikk uten DOM, så den kan testes i Node.
//
// Konvensjon (W3C DeviceOrientation): R = Rz(alpha) · Rx(beta) · Ry(gamma) gir
// enhetens akser uttrykt i jordas ramme (x = øst, y = nord, z = opp).
// Enhetens akser: x mot høyre kant, y mot toppkanten, z ut av skjermen.

import { norm360 } from './geo.js';

const toRad = (deg) => (deg * Math.PI) / 180;
const toDeg = (rad) => (rad * 180) / Math.PI;

/**
 * Kompasskurs (grader med klokka fra nord) for retningen «opp på skjermen»,
 * ut fra absolutte alpha/beta/gamma.
 *
 * Tenk på skjermen som et kart du holder på skrå: vi legger det flatt med den
 * korteste mulige dreiningen og leser av hvor «opp» peker da. Ligger telefonen
 * flatt, er det retningen toppkanten peker. Holdes den oppreist, er det
 * retningen du ser i (baksiden av telefonen). Overgangen er glidende, og en pil
 * tegnet i en hvilken som helst vinkel på skjermen peker riktig vei i terrenget.
 * Retningen er bare ubestemt når skjermen vender rett ned.
 *
 * @param {number} alpha  rotasjon om z, 0–360, øker mot klokka sett ovenfra
 * @param {number} beta   rotasjon om x, −180–180
 * @param {number} gamma  rotasjon om y, −90–90
 * @param {number} screenAngle  hvor mye skjerminnholdet er rotert (0, 90, 180, 270)
 * @returns {number|null} kurs i grader, eller null når retningen er ubestemt
 */
export function headingFromAngles(alpha, beta, gamma, screenAngle = 0) {
  if (![alpha, beta, gamma].every(Number.isFinite)) return null;
  const a = toRad(alpha);
  const b = toRad(beta);
  const g = toRad(gamma);
  const ca = Math.cos(a), sa = Math.sin(a);
  const cb = Math.cos(b), sb = Math.sin(b);
  const cg = Math.cos(g), sg = Math.sin(g);

  // Enhetens x-, y- og z-akse i jordas ramme (kolonnene i R).
  const xE = ca * cg - sa * sb * sg, xN = sa * cg + ca * sb * sg, xU = -cb * sg;
  const yE = -sa * cb,               yN = ca * cb,                yU = sb;
  const zE = ca * sg + sa * sb * cg, zN = sa * sg - ca * sb * cg, zU = cb * cg;

  // «Opp på skjermen» i enhetens ramme når innholdet er rotert screenAngle grader.
  const t = toRad(Number.isFinite(screenAngle) ? screenAngle : 0);
  const st = Math.sin(t), ct = Math.cos(t);
  const upE = st * xE + ct * yE;
  const upN = st * xN + ct * yN;
  const upU = st * xU + ct * yU;

  // Korteste dreining som legger skjermen flatt (skjermnormalen z → rett opp),
  // anvendt på «opp»-vektoren. Resultatet er vannrett per konstruksjon.
  if (1 + zU < 1e-6) return null; // skjermen vender rett ned
  const k = upU / (1 + zU);
  const fE = upE - k * zE;
  const fN = upN - k * zN;
  if (Math.hypot(fE, fN) < 1e-9) return null;
  return norm360(toDeg(Math.atan2(fE, fN)));
}

/**
 * Henter en magnetisk kompasskurs for «opp på skjermen» ut av en
 * deviceorientation-/deviceorientationabsolute-hendelse.
 *
 * - iOS Safari gir `webkitCompassHeading` (med klokka fra magnetisk nord, målt
 *   for toppkanten av telefonen i stående format).
 * - Android/Chromium gir absolutte Euler-vinkler i `deviceorientationabsolute`.
 * - Relative hendelser (absolute !== true) har vilkårlig nullpunkt og forkastes.
 *
 * @returns {{heading:number, accuracy:number|null, source:'webkit'|'absolute'}|null}
 */
export function readHeading(event, screenAngle = 0) {
  if (!event) return null;
  const angle = Number.isFinite(screenAngle) ? screenAngle : 0;

  const webkit = event.webkitCompassHeading;
  if (typeof webkit === 'number' && Number.isFinite(webkit)) {
    const accuracy = event.webkitCompassAccuracy;
    // Negativ nøyaktighet betyr at iOS ikke har en gyldig kompassmåling (kursen er da 0).
    if (typeof accuracy === 'number' && accuracy < 0) return null;
    return {
      heading: norm360(webkit + angle),
      accuracy: typeof accuracy === 'number' && Number.isFinite(accuracy) ? accuracy : null,
      source: 'webkit',
    };
  }

  if (event.absolute === true && typeof event.alpha === 'number') {
    const heading = headingFromAngles(event.alpha, event.beta ?? 0, event.gamma ?? 0, angle);
    if (heading === null) return null;
    return { heading, accuracy: null, source: 'absolute' };
  }
  return null;
}
