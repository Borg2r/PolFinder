// Temaene en bok kan ha. Her bor bare ID-er og navn: farger, skrifter og pynt er CSS
// (web/css/book.css, [data-theme="…"]), så et tema kan justeres uten å røre logikken –
// og uten at lagrede bøker endres.

function theme(id, name, description, note = '') {
  return Object.freeze({ id, name, description, note });
}

export const THEMES = Object.freeze([
  theme('lys', 'Lys og luftig', 'Hvitt papir, rolig serif og bilder helt uten ramme.'),
  theme('varm', 'Varm og håndskrevet', 'Kremfarget papir, håndskrift og bilder med hvit kant.'),
  // Mørke helsider koster blekk hjemme: temavelgeren viser merknaden.
  theme('natt', 'Mørk galleri', 'Mørke sider som lar bildene lyse.', 'Bruker mye blekk på hjemmeskriver'),
]);

export const THEME_IDS = Object.freeze(THEMES.map((t) => t.id));
export const THEME_BY_ID = Object.freeze(Object.fromEntries(THEMES.map((t) => [t.id, t])));
export const DEFAULT_THEME = 'lys';

/** Temaet med denne ID-en, eller null. */
export function themeOf(id) {
  return typeof id === 'string' && Object.hasOwn(THEME_BY_ID, id) ? THEME_BY_ID[id] : null;
}
