// Et rundt «ansikt» for et barn eller en bruker: bildet hvis det finnes, ellers
// forbokstaven. Barn får sin egen farge; voksne er nøytrale, så barna er de som lyser.

import { api } from '../api.js';
import { cx } from '../lib/cx.js';
import { html, useState } from '../lib/ui.js';
import { store } from '../store.js';

/** Første bokstav i et navn, som stor bokstav («é» og «å» er hele bokstaver). */
export function initialOf(name) {
  const first = Array.from(String(name ?? '').trim())[0];
  return first ? first.toLocaleUpperCase('nb') : '?';
}

/**
 * @param {object} props
 * @param {{ name: string, color?: string, avatarMediaId?: string|null, avatarUrl?: string }} [props.child]
 *   `avatarUrl` (f.eks. en blob:-adresse) går foran og brukes til forhåndsvisning.
 * @param {{ name: string, email?: string }} [props.user]
 * @param {number} [props.size] bredde og høyde i px
 * @param {string} [props.familyId] standard: den åpne familien
 * @param {boolean} [props.ring] en ring i barnets farge rundt (rundt bilder, eller som markering)
 */
export function Avatar({ child, user, size = 40, familyId, ring = false, class: className }) {
  const [failedUrl, setFailedUrl] = useState(null);
  const name = child?.name ?? user?.name ?? user?.email ?? '';
  const fid = familyId ?? store.get().familyId;
  const url = child?.avatarUrl ?? (child?.avatarMediaId && fid ? api.mediaUrl(fid, child.avatarMediaId, 'thumb') : null);
  const showImage = url && url !== failedUrl;

  return html`
    <span
      class=${cx('avatar', child ? 'avatar-child' : 'avatar-user', (ring || showImage) && child && 'avatar-ring', className)}
      data-child-color=${child ? (child.color ?? 'c1') : undefined}
      style=${{ '--size': `${size}px` }}
      aria-hidden="true"
    >
      ${showImage
        ? html`<img class="avatar-img" src=${url} alt="" width=${size} height=${size} decoding="async" onError=${() => setFailedUrl(url)} />`
        : html`<span class="avatar-initial">${initialOf(name)}</span>`}
    </span>
  `;
}

/** Bare prikken: barnets farge som en liten sirkel, der et ansikt blir for mye. */
export function ChildDot({ child, size = 10, class: className }) {
  return html`<span
    class=${cx('child-dot', className)}
    data-child-color=${child?.color ?? 'c1'}
    style=${{ '--size': `${size}px` }}
    aria-hidden="true"
  />`;
}
