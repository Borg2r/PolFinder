// Det man kan gjøre med et minne som alt er lagret: stjerne, slette og angre. Brukes av
// både tidslinja og skjermen for ett minne, så de oppfører seg likt – og begge går
// gjennom det felles lageret i lib/entries.js, så endringen synes overalt med en gang.

import { api, errorMessage } from '../api.js';
import { toast } from '../components/overlays.js';
import { entryCache } from '../lib/entries.js';

/**
 * Stjerne av eller på. Vises med en gang; sier tjeneren nei, settes den tilbake.
 * @returns {Promise<object|null>} minnet slik tjeneren har det, eller null ved feil
 */
export async function setFavorite(familyId, entry, favorite) {
  const before = entryCache.get(familyId, entry.id) ?? entry;
  entryCache.upsert(familyId, { ...before, favorite });
  try {
    // Bare stjernen sendes. Kortet kan være hentet for en stund siden, og resten av det
    // skal ikke skrive over det en annen har endret i mellomtiden. Svaret er minnet slik
    // det er nå – med de endringene.
    const result = await api.setFavorite(familyId, entry.id, favorite);
    entryCache.upsert(familyId, result.entry);
    return result.entry;
  } catch (error) {
    // Bare tilbake hvis ingen andre har endret stjernen i mellomtiden.
    if (entryCache.get(familyId, entry.id)?.favorite === favorite) entryCache.upsert(familyId, before);
    toast(errorMessage(error), { tone: 'danger' });
    return null;
  }
}

async function restore(familyId, id) {
  try {
    const result = await api.restoreEntry(familyId, id);
    entryCache.upsert(familyId, result.entry);
    toast('Minnet er tilbake', { tone: 'ok' });
  } catch (error) {
    toast(errorMessage(error), { tone: 'danger' });
  }
}

/**
 * Sletter et minne og tilbyr «Angre» en stund. Tjeneren gjemmer det i 30 dager før
 * det er borte for godt, så angringen er en ekte gjenoppretting, ikke en utsettelse.
 * Kaster videre feil fra tjeneren, så den som spurte kan si fra der brukeren er.
 */
export async function deleteWithUndo(familyId, entry) {
  await api.deleteEntry(familyId, entry.id);
  entryCache.remove(familyId, entry.id);
  toast('Minnet er slettet', { action: { label: 'Angre', onClick: () => restore(familyId, entry.id) } });
}
