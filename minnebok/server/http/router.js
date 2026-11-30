// En liten ruter: metode + sti med «:parametre» → behandler.
//
// Hver rute MÅ si hvem som slipper til. Det er med vilje umulig å registrere en rute
// uten: tilgangskontrollen skal ikke kunne glemmes.
//
//   access: 'public'                    ingen innlogging (bare innloggingsrutene)
//   access: 'user'                      innlogget bruker
//   access: 'viewer'|'editor'|'owner'   innlogget, og medlem av familien i :fid med
//                                       minst denne rollen (ruta må ha :fid i stien)

export const ROLES = ['viewer', 'editor', 'owner'];
const ACCESS = ['public', 'user', ...ROLES];
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** Har `role` minst rettighetene til `needed`? */
export function roleAtLeast(role, needed) {
  return ROLES.indexOf(role) >= ROLES.indexOf(needed) && ROLES.includes(role);
}

function compile(pattern) {
  const names = [];
  const source = pattern
    .split('/')
    .map((part) => {
      if (part.startsWith(':')) {
        names.push(part.slice(1));
        return '([^/]+)';
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { regex: new RegExp(`^${source}$`), names };
}

export function createRouter() {
  const routes = [];

  function add(method, pattern, options, handler) {
    if (typeof handler !== 'function') throw new TypeError(`Ruta ${method} ${pattern} mangler behandler`);
    const access = options?.access;
    if (!ACCESS.includes(access)) throw new TypeError(`Ruta ${method} ${pattern} må oppgi access`);
    const scoped = pattern.split('/').includes(':fid');
    if (ROLES.includes(access) && !scoped) throw new TypeError(`Ruta ${method} ${pattern} krever rolle, men mangler :fid`);
    if (scoped && !ROLES.includes(access)) throw new TypeError(`Ruta ${method} ${pattern} gjelder en familie og må kreve en rolle`);
    if (routes.some((r) => r.method === method && r.pattern === pattern)) {
      throw new TypeError(`Ruta ${method} ${pattern} er registrert to ganger`);
    }
    routes.push({ method, pattern, access, options, handler, ...compile(pattern) });
  }

  /**
   * Finner ruta for en forespørsel.
   * @returns {{ route, params } | { allowed: string[] } | null}
   *   treff, eller metodene som finnes på stien (→ 405), eller null (→ 404)
   */
  function match(method, path) {
    const allowed = [];
    for (const route of routes) {
      const m = route.regex.exec(path);
      if (!m) continue;
      if (route.method !== method) {
        allowed.push(route.method);
        continue;
      }
      const params = {};
      try {
        route.names.forEach((name, i) => {
          params[name] = decodeURIComponent(m[i + 1]);
        });
      } catch {
        return null; // ugyldig %-koding i stien
      }
      return { route, params };
    }
    return allowed.length ? { allowed } : null;
  }

  const router = { match, routes };
  for (const method of METHODS) {
    router[method.toLowerCase()] = (pattern, options, handler) => add(method, pattern, options, handler);
  }
  return router;
}
