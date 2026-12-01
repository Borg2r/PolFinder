// Forslag til milepæler, så de vanligste er ett trykk unna. Delt inn etter alder,
// fordi «Første smil» og «Første skoledag» sjelden er aktuelle samtidig. Rekkefølgen
// innen hver gruppe følger omtrent når det pleier å skje.

export const MILESTONE_GROUPS = [
  {
    key: 'baby',
    label: 'Baby',
    range: '0–1 år',
    items: [
      'Første smil',
      'Lo høyt',
      'Sov hele natta',
      'Rullet rundt',
      'Første tann',
      'Smakte grøt',
      'Satt selv',
      'Krabbet',
      'Reiste seg opp',
      'Vinket ha det',
      'Første ord',
      'Første skritt',
      'Første jul',
      'Første bursdag',
    ],
  },
  {
    key: 'toddler',
    label: 'Småbarn',
    range: '1–3 år',
    items: [
      'Første skritt',
      'Første ord',
      'Første barnehagedag',
      'Spiste selv med skje',
      'Sa navnet sitt',
      'Første setning',
      'Første hårklipp',
      'Sluttet med smokk',
      'Sov i egen seng',
      'Sluttet med bleie',
      'Hoppet med begge beina',
      'Kledde på seg selv',
      'Telte til ti',
      'Første tegning',
    ],
  },
  {
    key: 'preschool',
    label: 'Barnehage',
    range: '3–6 år',
    items: [
      'Tørr om natta',
      'Skrev navnet sitt',
      'Syklet uten støttehjul',
      'Gikk på ski',
      'Gikk på skøyter',
      'Første tannlegebesøk',
      'Første kinotur',
      'Første overnatting borte',
      'Knyttet skoene selv',
      'Kunne alfabetet',
      'Mistet første tann',
      'Lærte å svømme',
      'Første fjelltopp',
      'Siste dag i barnehagen',
    ],
  },
  {
    key: 'school',
    label: 'Skolebarn',
    range: '6 år og oppover',
    items: [
      'Første skoledag',
      'Mistet første tann',
      'Lærte å lese',
      'Leste en hel bok',
      'Lærte å svømme',
      'Lærte klokka',
      'Gikk til skolen alene',
      'Første fotballkamp',
      'Første mål',
      'Første skoleavslutning',
      'Kunne gangetabellen',
      'Første konsert',
      'Første overnattingstur',
      'Fikk egen nøkkel',
    ],
  },
];

/**
 * Hvilken gruppe passer for et barn på en gitt alder?
 * @param {{ years: number } | null} age fra ageAt(); null når fødselsdatoen mangler
 * @returns {'baby'|'toddler'|'preschool'|'school'}
 */
export function milestoneGroupFor(age) {
  if (!age) return 'baby';
  if (age.years < 1) return 'baby';
  if (age.years < 3) return 'toddler';
  if (age.years < 6) return 'preschool';
  return 'school';
}
