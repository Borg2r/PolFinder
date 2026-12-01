// Det lille av opptaksarket som er ren logikk: ryddingen av teksten og forslagene til
// milepæler etter alder.

import assert from 'node:assert/strict';
import test from 'node:test';
import { MILESTONE_GROUPS, milestoneGroupFor } from '../web/js/capture/milestones.js';
import { cleanText, stripOuterQuotes } from '../web/js/capture/text.js';

test('teksten ryddes: felles linjeskift, ingen luft i endene, én linje når det trengs', () => {
  assert.equal(cleanText('  Hei\r\npå deg \r'), 'Hei\npå deg');
  assert.equal(cleanText('  Første   skritt\n i stua '), 'Første   skritt\n i stua');
  assert.equal(cleanText('  Første   skritt\n i stua ', true), 'Første skritt i stua');
  assert.equal(cleanText(null), '');
  assert.equal(cleanText(undefined, true), '');
});

test('anførselstegn rundt hele sitatet tas bort – kortet setter sine egne', () => {
  assert.equal(stripOuterQuotes('«Kan vi ha lørdag i morgen også?»'), 'Kan vi ha lørdag i morgen også?');
  assert.equal(stripOuterQuotes('"Jeg er ikke trøtt"'), 'Jeg er ikke trøtt');
  assert.equal(stripOuterQuotes('“ Pappa! ”'), 'Pappa!');
  assert.equal(stripOuterQuotes('„Hei“'), 'Hei');
});

test('anførselstegn som ikke omslutter alt, eller som står inni, blir stående', () => {
  assert.equal(stripOuterQuotes('Han sa «nei» og gikk'), 'Han sa «nei» og gikk');
  assert.equal(stripOuterQuotes('«Mamma sa «nei»»'), '«Mamma sa «nei»»');
  assert.equal(stripOuterQuotes('«Bare starten'), '«Bare starten');
  assert.equal(stripOuterQuotes(''), '');
});

test('forslagene følger alderen: baby, småbarn, barnehage, skole', () => {
  assert.equal(milestoneGroupFor(null), 'baby');
  assert.equal(milestoneGroupFor({ years: 0, months: 7, days: 3 }), 'baby');
  assert.equal(milestoneGroupFor({ years: 1, months: 0, days: 0 }), 'toddler');
  assert.equal(milestoneGroupFor({ years: 2, months: 11, days: 30 }), 'toddler');
  assert.equal(milestoneGroupFor({ years: 3, months: 0, days: 0 }), 'preschool');
  assert.equal(milestoneGroupFor({ years: 6, months: 0, days: 0 }), 'school');
  assert.equal(milestoneGroupFor({ years: 11, months: 4, days: 0 }), 'school');
});

test('hver aldersgruppe har egne, korte forslag uten dubletter', () => {
  assert.deepEqual(
    MILESTONE_GROUPS.map((group) => group.key),
    ['baby', 'toddler', 'preschool', 'school'],
  );
  for (const group of MILESTONE_GROUPS) {
    assert.ok(group.items.length >= 8, group.key);
    assert.equal(new Set(group.items).size, group.items.length, `dubletter i ${group.key}`);
    // Tjenerens grense for en milepæl er 200 tegn; et forslag skal få plass på en brikke.
    for (const item of group.items) assert.ok(item.length > 0 && item.length <= 40, item);
  }
});
