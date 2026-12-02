// Fletting av to versjoner av samme bok: min (det jeg har endret siden sist lagring) og
// deres (det som ligger på tjeneren nå, fordi noen andre lagret i mellomtiden).
//
// Hvorfor en treveisfletting og ikke avspilling av operasjoner: angre og gjenta flytter
// editoren mellom hele øyeblikksbilder, ikke langs en liste med operasjoner. Det eneste
// som alltid er sant, er tre dokumenter – grunnlaget (sist lagret), mitt og deres. Ut av
// grunnlaget og mitt regnes det jeg har endret, og det spilles inn i deres med de vanlige
// operasjonene fra ops.js. Da er resultatet alltid et gyldig dokument, og det som ikke lar
// seg spille inn (siden er slettet, plassen finnes ikke lenger), telles i stedet for å
// velte noe.
//
// Ren modul uten DOM: testes i Node (test/book-editor.test.js). Importene er relative,
// så de virker både i nettleseren (/shared/…) og i Node.

import { pageIndex } from '../../../../shared/book/model.js';
import { apply } from '../../../../shared/book/ops.js';
import { templateOf } from '../../../../shared/book/templates.js';

const SHOW_KEYS = ['date', 'age', 'caption'];
const OPTION_KEYS = ['length', 'dividers', 'childPages', 'bleed'];

const sameJson = (a, b) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Er to ting like (samme minne, bilde og egne valg)? Nøkkelrekkefølgen spiller ingen rolle. */
export function sameItem(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.entryId === b.entryId &&
    a.mediaId === b.mediaId &&
    a.text === b.text &&
    sameJson(a.crop, b.crop) &&
    SHOW_KEYS.every((key) => a.show?.[key] === b.show?.[key])
  );
}

/** Er to sider like i innhold? */
export function samePage(a, b) {
  if (a === b) return true;
  if (!a || !b || a.template !== b.template || a.items.length !== b.items.length) return false;
  return a.items.every((item, i) => sameItem(item, b.items[i]));
}

/**
 * Det som er endret i boka selv (tittel, format, tema, innstillinger) fra `from` til
 * `to`, som en lapp til setBook – eller null. Bare det som faktisk er endret, er med,
 * så en annens endring av noe annet blir stående.
 */
export function bookPatch(from, to) {
  const patch = {};
  if (to.title !== from.title) patch.title = to.title;
  if (to.format !== from.format) patch.format = to.format;
  if (to.theme !== from.theme) patch.theme = to.theme;
  const options = {};
  for (const key of OPTION_KEYS) if (to.options[key] !== from.options[key]) options[key] = to.options[key];
  const show = {};
  for (const key of SHOW_KEYS) if (to.options.show[key] !== from.options.show[key]) show[key] = to.options.show[key];
  if (Object.keys(show).length) options.show = show;
  if (Object.keys(options).length) patch.options = options;
  return Object.keys(patch).length ? patch : null;
}

/**
 * Operasjonene som gjør plassen `slot` på siden lik `target`, uansett hva som står der
 * nå (`current`). Samme minne og bilde: bare egne valg som er endret. Et annet: legg det
 * inn og sett egne valg etterpå (placeItem starter alltid uten).
 */
export function slotOps(pageId, slot, kind, current, target) {
  if (kind === 'label') return [{ type: 'setText', pageId, slot, text: target?.text ?? '' }];
  if (target === null || target === undefined) return current ? [{ type: 'clearSlot', pageId, slot }] : [];
  const ops = [];
  const same = current && current.entryId === target.entryId && current.mediaId === target.mediaId;
  if (!same) {
    const item = target.mediaId !== undefined ? { entryId: target.entryId, mediaId: target.mediaId } : { entryId: target.entryId };
    ops.push({ type: 'placeItem', pageId, slot, item });
  }
  const base = same ? current : {};
  if (kind === 'photo' && !sameJson(base.crop, target.crop)) ops.push({ type: 'setCrop', pageId, slot, crop: target.crop ?? null });
  if (base.text !== target.text) ops.push({ type: 'setText', pageId, slot, text: target.text ?? null });
  if (!SHOW_KEYS.every((key) => base.show?.[key] === target.show?.[key])) {
    const show = {};
    for (const key of SHOW_KEYS) show[key] = target.show?.[key] ?? null;
    ops.push({ type: 'setShow', pageId, slot, show });
  }
  return ops;
}

/** Lengste stigende delfølge (indeksene i `values` som er med). Brukes til å flytte færrest mulig sider. */
function longestIncreasing(values) {
  const n = values.length;
  const length = new Array(n).fill(1);
  const prev = new Array(n).fill(-1);
  let best = -1;
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < i; j += 1) {
      if (values[j] < values[i] && length[j] + 1 > length[i]) {
        length[i] = length[j] + 1;
        prev[i] = j;
      }
    }
    if (best < 0 || length[i] > length[best]) best = i;
  }
  const keep = new Set();
  for (let i = best; i >= 0; i = prev[i]) keep.add(i);
  return keep;
}

/**
 * Fletter mine endringer (fra `base` til `mine`) inn i `theirs`.
 *
 * Regler, i rekkefølge:
 *   1. Boka: det jeg har endret av tittel, format, tema og innstillinger.
 *   2. Et nytt forslag for hele boka (nytt frø) erstatter alle sidene – det må den som
 *      ringer, ha spurt om først (se session.js).
 *   3. Sider jeg har slettet, slettes. Sider jeg har flyttet, legges rett etter siden som
 *      sto foran dem hos meg. Nye sider legges inn på samme måte og fylles. Finnes en ny
 *      side alt hos dem, kom en lagring av min egen fram selv om svaret ble borte (`sent`).
 *      Da fylles den der den står – men bare der den fortsatt er slik jeg sendte den. Har
 *      noen endret den siden, blir det de gjorde stående. Hadde jeg endret det samme
 *      etter lagringen, telles min endring som tapt.
 *   4. Plasser jeg har endret, settes til min versjon. Har jeg byttet mal på en side, er
 *      min versjon av hele siden den som gjelder.
 * Alt annet – alt den andre har gjort – blir stående.
 *
 * @param {object[]} [sent] dokumenter jeg har sendt uten å få svar – de kan ha kommet fram
 * @returns {{ doc: object, lost: number, replaced: boolean }}
 *   lost = mine endringer som ikke fant noe å lande på (siden er slettet hos dem, malen
 *   har ikke den plassen …).
 */
export function merge3(base, mine, theirs, sent = []) {
  let doc = theirs;
  let lost = 0;
  const run = (op) => {
    const next = apply(doc, op);
    if (next === doc) return false;
    doc = next;
    return true;
  };
  const exists = (id) => pageIndex(doc, id) >= 0;

  if (base === mine) return { doc, lost, replaced: false };

  const patch = bookPatch(base, mine);
  if (patch) run({ type: 'setBook', patch });

  if (mine.options.seed !== base.options.seed) {
    run({ type: 'setPages', pages: mine.pages, seed: mine.options.seed });
    return { doc, lost, replaced: true };
  }

  const baseIds = new Set(base.pages.map((page) => page.id));
  const mineIds = new Set(mine.pages.map((page) => page.id));
  const last = mine.pages.length - 1;

  // Slettet hos meg.
  for (const page of base.pages) if (!mineIds.has(page.id)) run({ type: 'deletePage', pageId: page.id });

  // Flyttet hos meg: av sidene som finnes i begge, holdes den lengste rekken som står i
  // riktig innbyrdes rekkefølge i ro, og resten flyttes rett bak forgjengeren sin.
  const interior = mine.pages.slice(1, last).filter((page) => baseIds.has(page.id) && exists(page.id));
  const keep = longestIncreasing(interior.map((page) => pageIndex(doc, page.id)));
  const predecessor = (index, accept) => {
    for (let k = index - 1; k >= 0; k -= 1) if (accept(mine.pages[k])) return mine.pages[k].id;
    return doc.pages[0].id;
  };
  interior.forEach((page, k) => {
    if (keep.has(k)) return;
    const at = pageIndex(doc, page.id);
    const index = mine.pages.indexOf(page);
    const before = pageIndex(doc, predecessor(index, (p) => baseIds.has(p.id) && exists(p.id)));
    const toIndex = at < before ? before : before + 1;
    if (toIndex !== at) run({ type: 'movePage', pageId: page.id, toIndex });
  });

  // Nye hos meg (også kopier): inn rett etter forgjengeren, så fylles plassene.
  mine.pages.forEach((page, index) => {
    if (index === 0 || index === last || baseIds.has(page.id)) return;
    if (exists(page.id)) {
      // Ny for grunnlaget, men finnes alt hos dem: en lagring av min egen kom fram selv
      // om svaret ble borte (ID-ene lages tilfeldig, så ingen andre kan ha laget samme
      // side). Men andre kan ha endret siden etter at den kom fram. Bare det som fortsatt
      // står slik jeg sendte det, settes til min versjon.
      const here = doc.pages[pageIndex(doc, page.id)];
      if (samePage(here, page)) return;
      const versions = sent.map((sentDoc) => sentDoc.pages[pageIndex(sentDoc, page.id)]).filter(Boolean);
      // Siden er slik jeg sendte den: alt som er annerledes hos dem, er gjort etter at den kom fram.
      if (versions.length > 0 && versions.every((version) => samePage(version, page))) return;
      if (here.template !== page.template) {
        // Ny mal gir min versjon av hele siden – bare hvis ingen har rørt den siden.
        if (!versions.some((version) => samePage(version, here))) {
          lost += 1;
          return;
        }
        run({ type: 'setTemplate', pageId: page.id, template: page.template });
        if (!fillPage(page, null)) lost += 1;
        return;
      }
      const sentAs = (version, slot, item, kind) =>
        version.template === here.template &&
        (kind === 'label' ? (version.items[slot]?.text ?? null) === (item?.text ?? null) : sameItem(version.items[slot] ?? null, item ?? null));
      // Står plassen slik jeg sendte den, får den min versjon. Har jeg ikke endret den etter
      // lagringen som kom fram, er det som står der, en annens nyere endring – den blir
      // stående. Ellers har vi begge endret den: deres står, og min telles som tapt.
      const decide = (slot, current, target, kind) => {
        if (versions.some((version) => sentAs(version, slot, current, kind))) return 'write';
        if (versions.length > 0 && versions.every((version) => sentAs(version, slot, target, kind))) return 'keep';
        return 'lost';
      };
      if (!fillPage(page, null, decide)) lost += 1;
      return;
    }
    const after = predecessor(index, (p) => exists(p.id));
    if (!run({ type: 'addPage', pageId: page.id, afterPageId: after, template: page.template })) {
      lost += 1;
      return;
    }
    fillPage(page, null);
  });

  // Endret innhold på sider som fantes fra før.
  for (const page of mine.pages) {
    if (!baseIds.has(page.id)) continue;
    const old = base.pages[pageIndex(base, page.id)];
    if (old === page || samePage(old, page)) continue;
    if (!exists(page.id)) {
      lost += 1;
      continue;
    }
    if (page.template !== old.template) {
      run({ type: 'setTemplate', pageId: page.id, template: page.template });
      if (!fillPage(page, null)) lost += 1;
    } else if (!fillPage(page, old)) {
      lost += 1;
    }
  }
  return { doc, lost, replaced: false };

  /**
   * Setter sidens plasser til min versjon: alle (old = null) eller bare dem jeg har
   * endret siden grunnlaget. `decide(slot, current, target, kind)`: 'write' (sett min),
   * 'keep' (la deres stå) eller 'lost' (la deres stå, og si fra). false når noe ikke lot
   * seg sette, eller ble 'lost'.
   */
  function fillPage(page, old, decide = null) {
    const template = templateOf(page.template);
    let ok = true;
    page.items.forEach((target, slot) => {
      if (old && sameItem(old.items[slot], target)) return;
      const here = doc.pages[pageIndex(doc, page.id)];
      const hereTemplate = templateOf(here?.template);
      const kind = template.slots[slot].kind;
      if (!here || hereTemplate?.slots[slot]?.kind !== kind) {
        ok = false;
        return;
      }
      const current = here.items[slot];
      if (kind === 'label' ? current?.text === target?.text : sameItem(current, target)) return;
      const verdict = decide ? decide(slot, current, target, kind) : 'write';
      if (verdict === 'keep') return;
      if (verdict === 'lost') {
        ok = false;
        return;
      }
      for (const op of slotOps(page.id, slot, kind, current, target)) run(op);
      const now = doc.pages[pageIndex(doc, page.id)].items[slot];
      if (kind === 'label' ? now?.text !== target?.text : !sameItem(now, target)) ok = false;
    });
    return ok;
  }
}
