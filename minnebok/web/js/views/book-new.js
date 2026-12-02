// «Lag ny bok»: år, barn, format, stil, lengde og tittel – så lager Minnebok et forslag
// til hele boka og åpner den i editoren.
//
// Alt har et fornuftig standardvalg, så den som bare trykker «Lag boka» får en god bok.
// Forslaget regnes ut mens man velger (suggest er rask), og begynnelsen av boka vises med
// ekte sider: valgene får synlige følger med en gang, uten et ekstra steg.

import { FORMAT_IDS, formatOf } from '/shared/book/formats.js';
import { childOrder, newDoc } from '/shared/book/model.js';
import { apply } from '/shared/book/ops.js';
import { countUnits, defaultOptions, suggest } from '/shared/book/suggest.js';
import { THEMES } from '/shared/book/themes.js';
import { todayIso } from '/shared/dates.js';
import { newId } from '/shared/ids.js';
import { api, errorMessage } from '../api.js';
import { useBookData } from '../book/book-data.js';
import { CoverThumb, PageThumb, showcaseIndex, SpreadThumb, spreadsOf } from '../book/thumbs.js';
import { Button } from '../components/button.js';
import { ChildChips, Chip } from '../components/choice.js';
import { Banner, EmptyState, Skeleton } from '../components/feedback.js';
import { Field, TextInput } from '../components/form.js';
import { toast } from '../components/overlays.js';
import { Page } from '../components/page.js';
import { Icon } from '../icons.js';
import { cx } from '../lib/cx.js';
import { useIsDesktop, useUid } from '../lib/hooks.js';
import { html, useEffect, useMemo, useState } from '../lib/ui.js';
import { navigate } from '../router.js';
import { activeChildren, canEdit, refreshFamily, useStore } from '../store.js';

const LENGTHS = [
  { id: 'kort', name: 'Kort', hint: 'De beste øyeblikkene' },
  { id: 'middels', name: 'Middels', hint: 'Et godt utvalg' },
  { id: 'lang', name: 'Lang', hint: 'Nesten alt' },
];

/** Skillesider etter lengde: korte bøker uten, mellomlange per årstid, lange per måned. */
const DIVIDERS = { kort: 'none', middels: 'season', lang: 'month' };

/** Året veiviseren foreslår: i år – eller i fjor, når det er januar og året nettopp er over. */
export function defaultYear(today = todayIso()) {
  const year = Number(today.slice(0, 4));
  return today.slice(5, 7) === '01' ? year - 1 : year;
}

/** «Emma 2026», «Emma og Noah 2026», «Emma, Noah og Ola 2026» – eller bare «2026». */
export function defaultTitle(year, names) {
  if (names.length === 0 || names.length > 3) return String(year);
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} og ${names[names.length - 1]}`;
  const title = `${who} ${year}`;
  return title.length <= 80 ? title : String(year);
}

const countLabel = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Et valg i et rutenett av kort: en ekte radioknapp under, så tastatur og skjermleser virker. */
function Option({ name, value, checked, onChange, class: className, children }) {
  return html`
    <label class=${cx('bk-opt', checked && 'is-selected', className)}>
      <input type="radio" class="bk-opt-input" name=${name} value=${value} checked=${checked} onChange=${() => onChange(value)} />
      ${children}
      <span class="bk-opt-check" aria-hidden="true"><${Icon} name="check" size=${14} strokeWidth=${3} /></span>
    </label>
  `;
}

function Step({ n, title, hint, children }) {
  const id = useUid('bk-step');
  return html`
    <section class="bk-wiz-step" aria-labelledby=${id}>
      <h2 class="bk-wiz-title" id=${id}><span class="bk-wiz-n" aria-hidden="true">${n}</span>${title}</h2>
      ${hint && html`<p class="bk-wiz-hint">${hint}</p>`}
      ${children}
    </section>
  `;
}

export function BookNewView() {
  const familyId = useStore((state) => state.familyId);
  const family = useStore((state) => state.family);
  useStore((state) => state.role);
  const children = useStore(() => activeChildren());
  const editable = canEdit();
  const desktop = useIsDesktop();
  const group = useUid('bk-wiz');

  const [years, setYears] = useState(null);
  const [year, setYear] = useState(() => defaultYear());
  const [childIds, setChildIds] = useState([]);
  const [format, setFormat] = useState('sq21');
  const [theme, setTheme] = useState('lys');
  const [chosenLength, setChosenLength] = useState(null);
  const [title, setTitle] = useState(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);

  // Hvor mange minner hvert år har – til årsvalget.
  useEffect(() => {
    if (!familyId) return undefined;
    let alive = true;
    api
      .stats(familyId)
      .then((stats) => alive && setYears(stats.years ?? []))
      .catch(() => alive && setYears([]));
    return () => {
      alive = false;
    };
  }, [familyId]);

  const data = useBookData(editable ? familyId : null, year);
  const ctx = data.status === 'ready' ? data.ctx : null;

  // Barna kan være lagt til på en annen enhet siden appen ble åpnet.
  useEffect(() => {
    refreshFamily().catch(() => {});
  }, [familyId]);

  const yearOptions = useMemo(() => {
    const list = [...(years ?? [])];
    if (!list.some((row) => row.year === year)) list.push({ year, total: 0 });
    return list.sort((a, b) => b.year - a.year).slice(0, 8);
  }, [years, year]);

  // Barna som faktisk har minner i utvalget – til tittelen og forsiden.
  const kidsInScope = useMemo(() => {
    if (!ctx) return [];
    // Barna som ble hentet sammen med minnene, i familiens rekkefølge.
    const known = [...ctx.children.values()].filter((c) => !c.archived).sort(childOrder);
    const wanted = childIds.length ? known.filter((c) => childIds.includes(c.id)) : known;
    const tagged = new Set();
    for (const entry of ctx.entries.values()) {
      if (entry.date?.startsWith(`${year}-`)) for (const id of entry.childIds ?? []) tagged.add(id);
    }
    return wanted.filter((c) => tagged.has(c.id));
  }, [ctx, childIds, year]);

  const autoTitle = defaultTitle(year, kidsInScope.map((c) => c.name));
  const effectiveTitle = (title ?? autoTitle).trim() || autoTitle;

  // Forslaget for hver lengde (sidetall til valget), og selve forslaget for den valgte.
  const plans = useMemo(() => {
    if (!ctx) return null;
    try {
      const base = { title: String(year), year, childIds, format, theme: 'lys' };
      const units = countUnits(newDoc(base), ctx);
      const auto = defaultOptions(units).length;
      const byLength = {};
      for (const { id } of LENGTHS) {
        const doc = newDoc({ ...base, options: { length: id, dividers: DIVIDERS[id], childPages: true } });
        const result = suggest(doc, ctx);
        byLength[id] = { doc, ...result };
      }
      return { units, auto, byLength };
    } catch {
      return null;
    }
  }, [ctx, year, childIds.join(','), format]);

  const length = chosenLength ?? plans?.auto ?? 'middels';
  const plan = plans?.byLength[length] ?? null;

  // Forhåndsvisningen: forslaget med valgt tema og tittel. Bare forsiden byttes når
  // tittelen skrives, så de andre sidene slipper å tegnes på nytt for hvert tegn.
  const preview = useMemo(() => {
    if (!plan) return null;
    const doc = apply({ ...plan.doc, title: effectiveTitle, theme }, { type: 'setPages', pages: plan.pages, seed: plan.doc.options.seed });
    const cover = doc.pages[0];
    if (!cover || cover.template !== 'cover') return doc;
    const items = [cover.items[0], { text: effectiveTitle }, cover.items[2]];
    return { ...doc, pages: [{ ...cover, items }, ...doc.pages.slice(1)] };
  }, [plan, theme, effectiveTitle]);

  const empty = plans && plans.units === 0;

  const create = async () => {
    if (!preview || busy || empty) return;
    setBusy(true);
    setFailure(null);
    const id = newId();
    try {
      const doc = newDoc({
        title: effectiveTitle,
        year,
        childIds,
        format,
        theme,
        options: { length, dividers: DIVIDERS[length], childPages: true },
      });
      const { pages } = suggest(doc, ctx);
      const full = apply(doc, { type: 'setPages', pages, seed: doc.options.seed });
      await api.putBook(familyId, id, { doc: full, baseVersion: 0 });
      toast('Boka er laget. Nå kan du justere den.', { tone: 'ok' });
      // Veiviseren byttes ut med boka i historikken. «Tilbake» fra editoren skal til hylla,
      // ikke hit igjen, der det er lett å lage den samme boka en gang til.
      navigate(`/bok/${id}`, { replace: true });
    } catch (error) {
      setFailure(errorMessage(error));
      setBusy(false);
    }
  };

  if (!editable) {
    return html`
      <${Page} title="Ny bok">
        <${EmptyState}
          icon="book"
          title="Du kan se bøkene, men ikke lage nye"
          text="Be en som kan bidra i minneboka om å lage boka."
          action=${html`<${Button} href="/boker" icon="arrow-left">Til bøkene<//>`}
        />
      <//>
    `;
  }

  const showcase = preview ? showcaseIndex(preview) : 0;
  const themeWidth = desktop ? 150 : 100;
  const spreads = preview ? spreadsOf(preview.pages.length).slice(0, 3) : [];
  const previewWidth = desktop ? 196 : 132;

  const lengthLine = (id) => {
    const p = plans?.byLength[id];
    if (!p) return '…';
    return html`ca. <span class="bk-length-n">${p.stats.pages}</span> sider`;
  };

  const previewBlock = html`
    <section class="bk-preview" aria-labelledby=${`${group}-preview`}>
      <h2 class="bk-wiz-title" id=${`${group}-preview`}>Slik begynner boka</h2>
      ${!preview
        ? html`<div class="bk-preview-strip" aria-hidden="true">
            <${Skeleton} variant="block" width=${previewWidth} height=${previewWidth} />
            <${Skeleton} variant="block" width=${previewWidth * 2} height=${previewWidth} />
          </div>`
        : html`
            <div class="bk-preview-strip" data-preview tabindex="0" aria-label="Forhåndsvisning av de første sidene">
              ${spreads.map((indexes) => html`<${SpreadThumb} key=${indexes.join('-')} doc=${preview} indexes=${indexes} ctx=${ctx} width=${previewWidth} />`)}
            </div>
            <p class="bk-preview-sum">
              ${countLabel(preview.pages.length, 'side', 'sider')} med ${plan.stats.used} av ${plan.stats.units} bilder og tekster.
              Du kan bytte bilder, maler og tekst etterpå.
            </p>
          `}
      ${failure && html`<${Banner} tone="danger">${failure}<//>`}
      ${empty && html`<${Banner} tone="info">Det er ingen minner fra ${year}${childIds.length ? ' for dem du har valgt' : ''} ennå. Velg et annet år, eller legg inn noen minner først.<//>`}
      <${Button} variant="primary" size="lg" icon="magic" block busy=${busy} disabled=${!preview || empty} onClick=${create}>Lag boka<//>
    </section>
  `;

  return html`
    <${Page} title="Ny bok" kicker=${family?.name} lead="Velg hva boka skal handle om. Minnebok lager et forslag du kan justere." width="wide">
      <div class="bk-wiz">
        <div class="bk-wiz-form">
          <${Step} n="1" title="År">
            <div class="bk-years" role="radiogroup" aria-label="År">
              ${yearOptions.map(
                (row) => html`
                  <${Option} key=${row.year} name=${`${group}-year`} value=${row.year} checked=${row.year === year} onChange=${(value) => setYear(Number(value))} class="bk-year">
                    <span class="bk-year-n t-num">${row.year}</span>
                    <span class="bk-year-count">${row.total ? countLabel(row.total, 'minne', 'minner') : 'Ingen minner'}</span>
                  <//>
                `,
              )}
              ${years === null && html`<${Skeleton} variant="block" width=${120} height=${64} />`}
            </div>
          <//>

          ${children.length > 1 &&
          html`
            <${Step} n="2" title="Hvem handler den om?" hint="Velger du noen av barna, kommer bare minnene deres med.">
              <div class="bk-kids">
                <${Chip} selected=${childIds.length === 0} icon="users" onClick=${() => setChildIds([])}>Hele familien<//>
                <${ChildChips} value=${childIds} onChange=${setChildIds} label="Barn" />
              </div>
            <//>
          `}

          <${Step} n=${children.length > 1 ? '3' : '2'} title="Format">
            <div class="bk-formats" role="radiogroup" aria-label="Format">
              ${FORMAT_IDS.map((id) => {
                const fmt = formatOf(id);
                const [shape, ...rest] = fmt.name.split(' ');
                return html`
                  <${Option} key=${id} name=${`${group}-format`} value=${id} checked=${format === id} onChange=${setFormat} class="bk-format">
                    <${CoverThumb} doc=${preview ? { ...preview, format: id } : null} ctx=${ctx} size=${desktop ? 84 : 64} format=${id} />
                    <span class="bk-opt-text">
                      <span class="bk-opt-name">${shape === 'A4' ? `A4 ${rest.join(' ')}` : shape}</span>
                      <span class="bk-opt-hint t-num">${shape === 'A4' ? (id === 'a4l' ? '29,7 × 21 cm' : '21 × 29,7 cm') : rest.join(' ')}</span>
                    </span>
                  <//>
                `;
              })}
            </div>
          <//>

          <${Step} n=${children.length > 1 ? '4' : '3'} title="Stil">
            <div class="bk-themes" role="radiogroup" aria-label="Stil">
              ${THEMES.map(
                (item) => html`
                  <${Option} key=${item.id} name=${`${group}-theme`} value=${item.id} checked=${theme === item.id} onChange=${setTheme} class="bk-theme">
                    <span class="bk-theme-page">
                      ${preview
                        ? html`<${PageThumb} doc=${{ ...preview, theme: item.id, format: 'sq21' }} index=${showcase} ctx=${ctx} width=${themeWidth} />`
                        : html`<${Skeleton} variant="block" width=${themeWidth} height=${themeWidth} />`}
                    </span>
                    <span class="bk-opt-text">
                      <span class="bk-opt-name">${item.name}</span>
                      <span class="bk-opt-hint">${item.note || item.description}</span>
                    </span>
                  <//>
                `,
              )}
            </div>
          <//>

          <${Step} n=${children.length > 1 ? '5' : '4'} title="Lengde" hint="Stjernemerkede minner kommer alltid med.">
            <div class="bk-lengths" role="radiogroup" aria-label="Lengde">
              ${LENGTHS.map(
                (item) => html`
                  <${Option} key=${item.id} name=${`${group}-length`} value=${item.id} checked=${length === item.id} onChange=${setChosenLength} class="bk-length">
                    <span class="bk-opt-text">
                      <span class="bk-opt-name">${item.name}</span>
                      <span class="bk-length-pages t-num">${lengthLine(item.id)}</span>
                      <span class="bk-opt-hint">${item.hint}</span>
                    </span>
                  <//>
                `,
              )}
            </div>
          <//>

          <${Step} n=${children.length > 1 ? '6' : '5'} title="Tittel">
            <${Field} label="Tittel på forsiden" hint="Kan endres senere.">
              <${TextInput}
                name="book-title"
                maxlength="80"
                autocomplete="off"
                value=${title ?? autoTitle}
                onInput=${(event) => setTitle(event.currentTarget.value)}
              />
            <//>
          <//>
        </div>

        <div class="bk-wiz-aside">${previewBlock}</div>
      </div>
    <//>
  `;
}
