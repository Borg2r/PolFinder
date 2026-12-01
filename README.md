# PolFinder.no

Et kompass som peker mot nærmeste Vinmonopol. Øverst står navnet på polet, i midten
en pil som peker dit, og nederst en lenke til veibeskrivelse i Google Maps.

Appen er en ren statisk nettside (HTML, CSS og JavaScript uten byggetrinn eller
avhengigheter) og krever ingen innlogging. Posisjonen din brukes bare i nettleseren:
butikklista følger med appen, og siden gjør ingen oppslag mot andre tjenere.
Trykker du på lenka til Google Maps, er det Google som viser veien videre.

Uoffisiell tjeneste, ikke tilknyttet Vinmonopolet.

## Slik virker den

| Del | Fil | Hva den gjør |
| --- | --- | --- |
| Skjermbilde | `docs/index.html`, `docs/styles.css` | Navn, pil og lenke i ett skjermbilde, lyst og mørkt tema |
| Applogikk | `docs/js/app.js` | Knytter sammen posisjon, kompass og butikkliste |
| Geometri | `docs/js/geo.js` | Avstand, peiling og valg av nærmeste butikk |
| Kompass | `docs/js/heading.js`, `docs/js/compass.js` | Kompasskurs fra iOS (`webkitCompassHeading`) og Android (`deviceorientationabsolute`), uansett hvordan telefonen holdes |
| Misvisning | `docs/js/declination.js` | Telefonens kompass viser magnetisk nord. Tabellen (WMM2025) retter til geografisk nord: ca. 3° på Vestlandet, 17° i Varanger |
| Butikkliste | `docs/data/stores.json`, `docs/js/stores.js` | Alle Vinmonopol med navn og koordinater, hentet fra OpenStreetMap |
| Frakoblet bruk | `docs/sw.js`, `docs/manifest.webmanifest` | Kan legges på Hjem-skjermen og virker uten dekning |

Uten kompass (PC, eller når nettleseren ikke har fått tilgang) viser pila retningen med nord opp. På iPhone må
kompasset godkjennes med et trykk hver gang appen åpnes. Det er Safari som krever det.

## Publisering

Nettstedet ligger i `docs/` og er laget for GitHub Pages.

1. **Gjør repoet offentlig** (Settings → General → Change visibility), eller oppgrader
   kontoen til GitHub Pro. Pages er ikke tilgjengelig for private repoer på gratisplanen.
   Et offentlig repo viser også commit-historikken og loggene fra Actions.
2. **Velg standardgrein.** Vil du at den skal hete `main`, gi den nytt navn nå
   (Settings → General → Default branch). Tidsplanen og publiseringen følger standardgreina.
3. **Slå på Pages:** Settings → Pages → Source → **GitHub Actions**.
4. **Start første publisering:** Actions → «Butikkliste og publisering» → Run workflow.
   Deretter publiseres siden ved hver push til standardgreina og hver mandag, på
   `https://borg2r.github.io/PolFinder/`.
5. **Eget domene (polfinder.no):** legg først inn domenet under Settings → Pages → Custom domain,
   og sett deretter disse DNS-oppføringene hos domeneleverandøren:

   | Type | Navn | Verdi |
   | --- | --- | --- |
   | A | `@` | `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153` |
   | AAAA | `@` | `2606:50c0:8000::153`, `2606:50c0:8001::153`, `2606:50c0:8002::153`, `2606:50c0:8003::153` |
   | CNAME | `www` | `borg2r.github.io` |

   Kryss av for «Enforce HTTPS» når sertifikatet er utstedt. Appen virker bare over HTTPS,
   fordi nettlesere ellers ikke gir tilgang til posisjon og kompass.

Arbeidsflyten `.github/workflows/publish.yml` sjekker selv om Pages er slått på, og hopper
over publiseringen (uten å feile) så lenge det ikke er gjort.

## Butikklista

`scripts/update-stores.mjs` henter alle butikker i Norge som er merket som Vinmonopol i
OpenStreetMap, og skriver `docs/data/stores.json`. Skriptet slår sammen butikker som er
kartlagt to ganger, og avviser svar som ser ufullstendige ut (under 250 butikker, et
kraftig fall fra forrige liste, eller kartdata eldre enn en uke).

Arbeidsflyten kjører skriptet hver mandag og når den startes for hånd, og lagrer
endringer som en egen commit. Feiler hentingen, står det en advarsel på kjøringen under
Actions. GitHub slår av tidsplanen etter 60 dager uten aktivitet i repoet. Den kan slås
på igjen samme sted.

```sh
npm run update-stores
```

De offentlige Overpass-tjenerne krever at skript oppgir en beskrivende `User-Agent`, og de
er tidvis opptatt. Skriptet prøver derfor tre tjenere i to runder. Sett gjerne
`OVERPASS_USER_AGENT` til noe med en kontaktadresse. Mislykkes hentingen, beholdes forrige liste.

Kartdata © [OpenStreetMap](https://www.openstreetmap.org/copyright)-bidragsytere, lisensiert under
[ODbL](https://opendatacommons.org/licenses/odbl/1-0/). OpenStreetMap kan mangle en og annen
nyåpnet butikk. Mangler en butikk, eller står den feil? Rett det i OpenStreetMap, så følger
appen etter ved neste oppdatering.

## Utvikling

Krever bare Node 20 eller nyere. Ingen pakker å installere.

```sh
npm test     # enhetstester for geometri, kompass, misvisning og butikkdata
npm start    # serverer docs/ på http://localhost:8080
```

Posisjon og kompass virker på `localhost` og over HTTPS, ikke over vanlig HTTP. For å
prøve på en telefon må siden derfor publiseres (eller nås gjennom en HTTPS-tunnel).

`e2e/smoke.cjs` kjører hele appen i Chromium med simulert posisjon og kompass
(tillatelser, feilsituasjoner, liggende format, at ingenting sendes ut av siden).
Den trenger Playwright og er derfor ikke med i `npm test`:

```sh
npm install --no-save playwright && npx playwright install chromium
npm run test:e2e
```

Misvisningstabellen fornyes med `scripts/build-declination.mjs` (se toppen av fila).
WMM2025 gjelder ut 2029.

Skrifttypen Overpass er lisensiert under SIL Open Font License (`docs/fonts/OFL.txt`).

## Minnebok

Mappa `minnebok/` inneholder en egen, uavhengig app: en minnebok for familien med sitater,
milepæler og bilder av ungene, som blir til en fotobok. Se [`minnebok/README.md`](minnebok/README.md).
