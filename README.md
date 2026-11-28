# PolFinder.no

Et kompass som peker mot nærmeste Vinmonopol. Øverst står navnet på polet, i midten
en pil som peker dit, og nederst en lenke til veibeskrivelse i Google Maps.

Appen er en ren statisk nettside (HTML, CSS og JavaScript uten byggetrinn eller
avhengigheter) og krever ingen innlogging. Posisjonen din behandles bare i nettleseren
og sendes ikke noe sted.

Uoffisiell tjeneste, ikke tilknyttet AS Vinmonopolet.

## Slik virker den

| Del | Fil | Hva den gjør |
| --- | --- | --- |
| Skjermbilde | `docs/index.html`, `docs/styles.css` | Navn, pil og lenke i ett skjermbilde, lyst og mørkt tema |
| Applogikk | `docs/js/app.js` | Knytter sammen posisjon, kompass og butikkliste |
| Geometri | `docs/js/geo.js` | Avstand, peiling og valg av nærmeste butikk |
| Kompass | `docs/js/heading.js`, `docs/js/compass.js` | Kompasskurs fra iOS (`webkitCompassHeading`) og Android (`deviceorientationabsolute`), med korreksjon for skjermrotasjon |
| Misvisning | `docs/js/declination.js` | Telefonens kompass viser magnetisk nord. Tabellen (WMM2025) retter til geografisk nord: ca. 3° på Vestlandet, 17° i Varanger |
| Butikkliste | `docs/data/stores.json`, `docs/js/osm.js`, `docs/js/stores.js` | Alle Vinmonopol fra OpenStreetMap. Er fila tom, slår appen opp butikkene rundt deg direkte |
| Frakoblet bruk | `docs/sw.js`, `docs/manifest.webmanifest` | Kan legges på Hjem-skjermen og virker uten dekning |

Uten kompass (PC, eller avslått tilgang) viser pila retningen med nord opp.

## Publisering

Nettstedet ligger i `docs/` og er laget for GitHub Pages.

1. **Repoet må være offentlig** (Settings → General → Change visibility), eller kontoen
   må ha GitHub Pro. GitHub Pages er ikke tilgjengelig for private repoer på gratisplanen.
2. **Slå på Pages:** Settings → Pages → Source → **GitHub Actions**.
   Arbeidsflyten `.github/workflows/publish.yml` publiserer da ved hver push til
   standardgreina, og siden blir liggende på `https://borg2r.github.io/PolFinder/`.
   (Alternativt: «Deploy from a branch» med mappa `/docs`. Da trengs ikke arbeidsflyten for publisering.)
3. **Eget domene (polfinder.no):** legg inn domenet under Settings → Pages → Custom domain, og sett
   disse DNS-pekerne hos domeneleverandøren:

   | Type | Navn | Verdi |
   | --- | --- | --- |
   | A | `@` | `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153` |
   | AAAA | `@` | `2606:50c0:8000::153`, `2606:50c0:8001::153`, `2606:50c0:8002::153`, `2606:50c0:8003::153` |
   | CNAME | `www` | `borg2r.github.io` |

   Kryss av for «Enforce HTTPS» når sertifikatet er utstedt. Appen virker bare over HTTPS,
   fordi nettlesere ellers ikke gir tilgang til posisjon og kompass.

## Butikklisten

`scripts/update-stores.mjs` henter alle butikker i Norge som er merket som Vinmonopol i
OpenStreetMap, og skriver `docs/data/stores.json`. Skriptet avviser svar som ser
ufullstendige ut (under 250 butikker, eller et kraftig fall fra forrige liste).

Arbeidsflyten kjører skriptet hver mandag og ved hver push til standardgreina, og lagrer
endringer som en egen commit. GitHub slår av tidsplanen etter 60 dager uten aktivitet i
repoet. Den kan slås på igjen under Actions.

```sh
npm run update-stores
```

De offentlige Overpass-tjenerne krever at skript oppgir en beskrivende `User-Agent`, og de
er tidvis opptatt. Skriptet prøver derfor tre tjenere i flere runder. Sett gjerne
`OVERPASS_USER_AGENT` til noe med en kontaktadresse. Mislykkes hentingen, beholdes forrige liste.

Kartdata © [OpenStreetMap](https://www.openstreetmap.org/copyright)-bidragsytere, lisensiert under ODbL.
Mangler en butikk, eller står den feil? Rett det i OpenStreetMap, så følger appen etter.

## Utvikling

Krever bare Node 20 eller nyere. Ingen pakker å installere.

```sh
npm test     # enhetstester for geometri, kompass, misvisning og butikkdata
npm start    # serverer docs/ på http://localhost:8080
```

Posisjon og kompass virker på `localhost` og over HTTPS, ikke over vanlig HTTP. For å
prøve på en telefon må siden derfor publiseres (eller nås gjennom en HTTPS-tunnel).

Misvisningstabellen fornyes med `scripts/build-declination.mjs` (se toppen av fila).
WMM2025 gjelder ut 2029.

Skrifttypen Overpass er lisensiert under SIL Open Font License (`docs/fonts/OFL.txt`).
