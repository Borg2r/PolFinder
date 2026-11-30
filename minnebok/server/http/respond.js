// Svar og feil. En rutebehandler returnerer et svarobjekt laget her, eller kaster
// HttpError. Selve skrivingen til nettverket skjer ett sted (app.js), så ingen rute
// kan glemme sikkerhetshodene eller svare to ganger.

export class HttpError extends Error {
  /**
   * @param {number} status HTTP-status
   * @param {string} code   maskinlesbar kode (snake_case) som nettleseren kan reagere på
   * @param {string} message norsk melding som kan vises til brukeren
   * @param {object} [extra] ekstra felter i svaret (ved siden av `error`), og `headers`
   */
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    const { headers, ...rest } = extra;
    this.headers = headers ?? {};
    this.extra = rest;
  }
}

export const badRequest = (message = 'Forespørselen er ikke gyldig.', code = 'invalid', extra) =>
  new HttpError(400, code, message, extra);
export const unauthorized = (message = 'Du må logge inn.') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'Du har ikke tilgang til dette.', code = 'forbidden') =>
  new HttpError(403, code, message);
// Samme svar enten tingen ikke finnes eller tilhører en annen familie: da røper vi
// ikke hva som finnes.
export const notFound = (message = 'Fant ikke det du lette etter.') => new HttpError(404, 'not_found', message);
export const conflict = (message, code = 'conflict', extra) => new HttpError(409, code, message, extra);
export const tooLarge = (message = 'Innholdet er for stort.') => new HttpError(413, 'too_large', message);
export const tooMany = (message, retryAfterSeconds) =>
  new HttpError(429, 'rate_limited', message, {
    retryAfter: retryAfterSeconds,
    headers: { 'retry-after': String(Math.max(1, Math.ceil(retryAfterSeconds))) },
  });

/** JSON-svar. */
export function json(body, status = 200, headers = {}) {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
    body: Buffer.from(JSON.stringify(body)),
  };
}

/** Svar uten innhold (204). */
export function empty(headers = {}) {
  return { status: 204, headers: { 'cache-control': 'no-store', ...headers }, body: null };
}

/** Svar med ferdige bytes, f.eks. et bilde. */
export function bytes(body, type, headers = {}) {
  return { status: 200, headers: { 'content-type': type, ...headers }, body };
}

/** Svar som strømmer en fil fra disk. `size` må oppgis, så content-length blir riktig. */
export function file(path, { type, size, headers = {}, status = 200 }) {
  return { status, headers: { 'content-type': type, 'content-length': String(size), ...headers }, filePath: path };
}

export function errorBody(code, message, extra = {}) {
  return { error: { code, message }, ...extra };
}
