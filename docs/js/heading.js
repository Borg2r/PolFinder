// Regner om nettleserens orienteringsdata til en kompasskurs for «opp på skjermen».
// Ren matematikk uten DOM, så den kan testes i Node.
//
// Konvensjon (W3C DeviceOrientation): R = Rz(alpha) · Rx(beta) · Ry(gamma) gir
// enhetens akser uttrykt i jordas ramme (x = øst, y = nord, z = opp).
// Enhetens akser: x mot høyre kant, y mot toppkanten, z ut av skjermen.

import { norm360 } from './geo.js';

const toRad = (deg) => (deg * Math.PI) / 180;
const toDeg = (rad) => (rad * 180) / Math.PI;

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Kompasskurs (grader med klokka fra nord) for retningen «opp på skjermen»,
 * ut fra absolutte alpha/beta/gamma.
 *
 * Ligger telefonen noenlunde flatt, er dette retningen skjermens overkant peker.
 * Holdes den oppreist (som når man ser gjennom kameraet), peker overkanten rett
 * opp og har ingen kurs – da brukes retningen baksiden av telefonen vender i
 * stedet. Mellom ca. 55° og 76° helning glir vi mykt fra den ene til den andre.
 *
 * @param {number} alpha  rotasjon om z, 0–360, øker mot klokka sett ovenfra
 * @param {number} beta   rotasjon om x, −180–180
 * @param {number} gamma  rotasjon om y, −90–90
 * @param {number} screenAngle  screen.orientation.angle (0, 90, 180, 270)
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
  const zE = ca * sg + sa * sb * cg, zN = sa * sg - ca * sb * cg;

  // «Opp på skjermen» i enhetens ramme når innholdet er rotert screenAngle grader.
  const t = toRad(Number.isFinite(screenAngle) ? screenAngle : 0);
  const st = Math.sin(t), ct = Math.cos(t);
  const upE = st * xE + ct * yE;
  const upN = st * xN + ct * yN;
  const upU = st * xU + ct * yU;

  const upLen = Math.hypot(upE, upN);   // horisontal del av skjermens «opp»
  const backLen = Math.hypot(zE, zN);   // horisontal del av baksidens retning (−z)

  let mix = smoothstep(0.82, 0.97, Math.abs(upU));
  if (upLen < 1e-6) mix = 1;
  if (backLen < 1e-6) mix = 0;
  if (upLen < 1e-6 && backLen < 1e-6) return null;

  // Baksiden (−z) vender «framover» når overkanten peker opp, og «bakover»
  // når overkanten peker ned – derav fortegnet.
  const sign = upU >= 0 ? 1 : -1;
  const fE = (mix < 1 ? (1 - mix) * (upE / upLen) : 0) + (mix > 0 ? mix * sign * (-zE / backLen) : 0);
  const fN = (mix < 1 ? (1 - mix) * (upN / upLen) : 0) + (mix > 0 ? mix * sign * (-zN / backLen) : 0);
  if (Math.hypot(fE, fN) < 1e-6) return null;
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
    // Negativ nøyaktighet betyr at iOS ikke har en gyldig kompassmåling.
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
