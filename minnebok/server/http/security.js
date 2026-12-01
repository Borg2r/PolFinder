// Det som verner alle ruter likt: sikkerhetshoder, kontroll av hvor en forespørsel
// kommer fra, og hvilken IP-adresse som telles ved misbruk.

import { isIP } from 'node:net';
import { HttpError } from './respond.js';

// Bare egne filer får kjøre eller lastes. Ingen skript eller stiler skrevet rett inn i
// HTML-en: klarer noen å lure tekst inn på siden, blir den aldri til kode.
// blob: og data: trengs for forhåndsvisning av bilder før de er lastet opp.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const PERMISSIONS = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()';

export function securityHeaders(config, isApi) {
  const headers = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': PERMISSIONS,
    // API-svar er data og skal aldri tolkes som en side.
    'content-security-policy': isApi ? "default-src 'none'; frame-ancestors 'none'" : CSP,
  };
  if (config.secure) headers['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
  return headers;
}

/**
 * Stopper forespørsler som en fremmed nettside prøver å sende med brukerens kjeks
 * (CSRF). Nettlesere merker alle slike forespørsler med hvor de kommer fra:
 * Sec-Fetch-Site (nyere) og Origin. Programmer som ikke er nettlesere sender ingen
 * av delene – de har heller ingen kjeks å misbruke – og slipper gjennom.
 */
export function checkOrigin(req, config) {
  const method = req.method ?? 'GET';
  if (method === 'GET' || method === 'HEAD') return;

  const site = req.headers['sec-fetch-site'];
  const origin = req.headers.origin;
  if (site !== undefined) {
    // «none» = brukeren selv (adressefelt, bokmerke). Alt annet enn egen side avvises.
    if (site === 'same-origin' || site === 'none') return;
    // Bak en proxy kan nettleserens og tjenerens syn på «samme side» avvike (http/https).
    // Da er Origin fasiten.
    if (origin !== undefined && origin === config.origin) return;
    throw new HttpError(403, 'cross_origin', 'Forespørselen kom fra en annen nettside og ble avvist.');
  }
  if (origin !== undefined && origin !== config.origin) {
    throw new HttpError(403, 'cross_origin', 'Forespørselen kom fra en annen nettside og ble avvist.');
  }
}

/**
 * IP-adressen misbruksgrensene telles på. X-Forwarded-For kan skrives av hvem som
 * helst, så den brukes bare når TRUST_PROXY sier hvor mange proxyer vi selv står bak –
 * og da den adressen vår ytterste proxy la til, ikke det klienten påstår.
 * En IPv6-adresse telles på sitt /64-nett (se ipv6Net64).
 */
export function clientIp(req, config) {
  const direct = normalizeIp(req.socket?.remoteAddress);
  if (!config.trustProxy) return direct;
  const forwarded = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const candidate = forwarded[forwarded.length - config.trustProxy];
  return candidate && isIP(candidate) ? normalizeIp(candidate) : direct;
}

function normalizeIp(address) {
  const value = String(address ?? '');
  // IPv4 pakket inn i IPv6 («::ffff:127.0.0.1») skal telles som samme adresse.
  if (value.startsWith('::ffff:') && isIP(value.slice(7)) === 4) return value.slice(7);
  if (isIP(value) === 6) return ipv6Net64(value);
  return value || 'ukjent';
}

/**
 * Det /64-nettet en IPv6-adresse hører til, f.eks. «2001:db8:1:2::/64». Én maskin får
 * gjerne et helt /64 og kan bytte adresse innenfor det så ofte den vil. Telt adresse for
 * adresse ville grensene per IP da ikke grense noe som helst.
 */
function ipv6Net64(address) {
  let value = address.split('%')[0].toLowerCase();
  // De siste 32 bitene kan være skrevet som IPv4 (f.eks. «64:ff9b::192.0.2.1»).
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    value = `${value.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = value.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(':')}::/64`;
}
