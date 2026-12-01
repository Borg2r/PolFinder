// Ren matching av adresser mot rutetabellen – uten nettleser, så det kan testes i Node.
// Et mønster er faste ledd og navngitte ledd: '/barn/:id' treffer '/barn/abc' og gir
// { id: 'abc' }.

/** Fjerner skråstrek til slutt og doble skråstreker: '/barn/' og '/barn' er samme side. */
export function normalizePath(path) {
  const parts = String(path ?? '').split('/').filter(Boolean);
  return `/${parts.join('/')}`;
}

/**
 * @returns {Record<string, string> | null} parametrene når stien treffer mønsteret
 */
export function matchPath(pattern, path) {
  const want = normalizePath(pattern).split('/').filter(Boolean);
  const have = normalizePath(path).split('/').filter(Boolean);
  if (want.length !== have.length) return null;
  const params = {};
  for (let i = 0; i < want.length; i += 1) {
    if (want[i].startsWith(':')) {
      try {
        params[want[i].slice(1)] = decodeURIComponent(have[i]);
      } catch {
        return null; // ødelagt %-koding: ingen side har en slik adresse
      }
    } else if (want[i] !== have[i]) {
      return null;
    }
  }
  return params;
}

/**
 * Første rute i tabellen som treffer. Faste ruter må stå før mønstre de ellers ville
 * blitt slukt av ('/boker/ny' før '/boker/:id').
 * @param {Array<{ path: string }>} routes
 * @returns {{ route: object, params: Record<string, string> } | null}
 */
export function matchRoute(routes, path) {
  for (const route of routes) {
    const params = matchPath(route.path, path);
    if (params) return { route, params };
  }
  return null;
}

/** '?ny=sitat&x=1' → { ny: 'sitat', x: '1' }. Gjentas en nøkkel, vinner den siste. */
export function parseQuery(search) {
  const query = {};
  for (const [key, value] of new URLSearchParams(search ?? '')) query[key] = value;
  return query;
}

/** Deler 'sti?spørring#anker' og rydder stien. */
export function splitUrl(url) {
  const text = String(url ?? '/');
  const hashAt = text.indexOf('#');
  const withoutHash = hashAt === -1 ? text : text.slice(0, hashAt);
  const queryAt = withoutHash.indexOf('?');
  const path = normalizePath(queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt));
  const search = queryAt === -1 ? '' : withoutHash.slice(queryAt);
  return { path, search: search === '?' ? '' : search };
}

/**
 * Alt en skjerm trenger å vite om adressen.
 * @returns {{ path: string, params: object, query: object, route: object | null, name: string | null }}
 */
export function resolveRoute(routes, url) {
  const { path, search } = splitUrl(url);
  const found = matchRoute(routes, path);
  return {
    path,
    params: found?.params ?? {},
    query: parseQuery(search),
    route: found?.route ?? null,
    name: found?.route?.name ?? null,
  };
}

/** Bygger en adresse: buildUrl('/', { ny: 'sitat' }) → '/?ny=sitat'. Tomme verdier utelates. */
export function buildUrl(path, query = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${normalizePath(path)}?${text}` : normalizePath(path);
}
