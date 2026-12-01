// Et bilde fra minneboka. Plassen er satt av før bildet kommer (ingen hopp i siden),
// det hentes først når det nærmer seg skjermen, og det tones inn når det er klart.

import { api } from '../api.js';
import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { html, useEffect, useRef, useState } from '../lib/ui.js';
import { store } from '../store.js';

/**
 * @param {object} props
 * @param {{ id?: string, width?: number, height?: number, previewUrl?: string }} [props.media]
 *   `previewUrl` (blob:) brukes for bilder som ikke er lastet opp ennå.
 * @param {'thumb'|'medium'|'full'} [props.variant]
 * @param {string} [props.familyId] standard: den åpne familien
 * @param {string} [props.src] ferdig adresse – går foran `media`
 * @param {string} [props.alt] beskrivelse; tom for rene pyntebilder
 * @param {number} [props.ratio] bredde / høyde. Standard: bildets eget forhold
 * @param {'cover'|'contain'} [props.fit]
 * @param {boolean} [props.eager] hent med en gang (bilder øverst på siden)
 * @param {boolean} [props.framed] vis som en papirkopi: hvit kant og en liten skygge
 */
export function Photo({
  media,
  variant = 'medium',
  familyId,
  src,
  alt = '',
  ratio,
  fit = 'cover',
  eager = false,
  framed = false,
  class: className,
  children,
}) {
  const fid = familyId ?? store.get().familyId;
  const url = src ?? media?.previewUrl ?? (media?.id && fid ? api.mediaUrl(fid, media.id, variant) : null);
  const [state, setState] = useState(url ? 'loading' : 'error');
  const imgRef = useRef(null);
  const natural = media?.width && media?.height ? media.width / media.height : null;
  const aspect = ratio ?? natural ?? 4 / 3;

  useEffect(() => {
    setState(url ? 'loading' : 'error');
    // Ligger bildet alt i nettleserens lager, kan «load» ha skjedd før vi lyttet.
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) setState('loaded');
  }, [url]);

  return html`
    <span class=${cx('photo', framed && 'photo-framed', `is-${state}`, className)}>
      <span class="photo-box" style=${{ aspectRatio: String(aspect) }}>
        ${url &&
        state !== 'error' &&
        html`
          <img
            ref=${imgRef}
            class="photo-img"
            onLoad=${() => setState('loaded')}
            onError=${() => setState('error')}
            alt=${alt}
            loading=${eager ? 'eager' : 'lazy'}
            decoding="async"
            draggable=${false}
            style=${{ objectFit: fit }}
            src=${url}
          />
        `}
        ${state === 'error' &&
        html`<span class="photo-missing" role=${alt ? 'img' : undefined} aria-label=${alt || undefined}>
          <${Icon} name="image-off" size=${22} />
        </span>`}
      </span>
      ${children}
    </span>
  `;
}
