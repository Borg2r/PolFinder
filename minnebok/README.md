# Minnebok

Minnebok samler det ungene sier, det de får til, og bildene dere tar. Når året er omme,
blir det til en fotobok.

- **Rask innlegging.** Sitat, milepæl eller bilde er noen få trykk unna, og alt lagres på
  telefonen først. Lagring virker derfor uten dekning, og minnet sendes når nettet er tilbake.
- **En profil per barn**, med alder, milepæler, sitater og bilder.
- **Fotobok:** appen foreslår en layout for året, du justerer den, og lagrer den som PDF.
- **Deling i familien:** legg til en e-postadresse og velg hva personen kan gjøre.
- **Innlogging med engangskode på e-post.** Ingen passord å huske.

Appen er en egen del av dette repoet og bruker ingenting fra PolFinder. Den har ingen
avhengigheter og ikke noe byggetrinn: en Node-tjener med innebygd SQLite, og en nettside
som lastes rett fra disk.

## Prøv den lokalt

Krever Node 22.13 eller nyere.

```sh
cd minnebok
npm run dev            # http://localhost:8787
```

I utviklingsmodus kan alle logge inn. Engangskoden står i terminalen og vises også i
nettleseren, så ingen e-post trenger å bli sendt. Data lagres i `minnebok/data/`.

## Slik er den bygd

| Del | Mappe | Hva |
| --- | --- | --- |
| Tjener | `server/` | `node:http` og `node:sqlite`. Innlogging, familier, barn, minner, bilder og bøker (`routes/`), e-post (`mail/`), sikkerhet (`http/`) |
| Felles moduler | `shared/` | Brukes av både tjener og nettleser: datoer og alder, e-postadresser, kontroll av data, og hele fotobokmotoren (`book/`: formater, maler, temaer, layoutforslag, redigering) |
| Nettside | `web/` | Preact med htm som én fil i `vendor/`, uten byggetrinn. Tjenestearbeider og utboks gjør at appen virker uten nett |
| Tester | `test/`, `e2e/` | Enhetstester og API-tester med Nodes testløper. Nettlesertester med Playwright |

**Bildene** gjøres om i nettleseren før opplasting, til tre størrelser (480 px, 1600 px og
opptil 4096 px). GPS-posisjon og andre metadata blir da borte. Tjeneren tar bare imot JPEG
og leverer bildene bare til familiens medlemmer.

**Fotoboka** legges ut med samme kode i editoren, i miniatyrene og på utskriften. Hver side
tegnes i én fast størrelse og skaleres, så teksten brytes likt på skjermen og i PDF-en.

| Format | Størrelse |
| --- | --- |
| Kvadratisk | 21 × 21 cm |
| Stor kvadratisk | 30 × 30 cm |
| A4 liggende | 29,7 × 21 cm |
| A4 stående | 21 × 29,7 cm |

Det finnes tre temaer: «Lys og luftig», «Varm og håndskrevet» og «Mørk galleri». Utskriften
kan ha 3 mm utfallende kant (bleed) for trykkerier som krever det.

PDF-en lages med nettleserens egen utskrift («Lagre som PDF»). Chrome og Edge gir riktig
sidestørrelse av seg selv. Safari og Firefox følger ikke alltid sidestørrelsen boka ber om.
Der må papirstørrelsen velges i utskriftsdialogen, eller boka skrives ut fra Chrome.
Sjekk kravene til trykkeriet før bestilling: mange vil ha et bestemt antall sider og 3 mm bleed.

## Roller

| Rolle | I appen | Kan |
| --- | --- | --- |
| `owner` | Eier | Alt: legge til og fjerne medlemmer, endre roller, gi nytt navn til og slette minneboka |
| `editor` | Kan bidra | Legge inn og endre minner, barn og bøker |
| `viewer` | Kan se | Se alt, men ikke endre noe. Passer for besteforeldre |

Den siste eieren kan ikke forlate minneboka eller miste eierrollen.

## Sette den i drift

Minnebok trenger en maskin eller tjeneste som kjører Node eller Docker og har **varig
disk**. GitHub Pages holder ikke: der finnes ingen tjener og ingen database.

1. **Oppsett.** Kopier `.env.example` til `.env` og fyll inn. Fila leses av `npm start` og av
   `docker run --env-file .env`. De viktigste variablene:

   | Variabel | Hva |
   | --- | --- |
   | `PUBLIC_URL` | Adressen familien bruker, f.eks. `https://minnebok.example.no`. Må være https i produksjon |
   | `OWNER_EMAILS` | Adressene som får logge inn først og opprette minneboka. Kommaseparert |
   | `SIGNUP_MODE` | `invite` (standard): bare eiere og de som er lagt til, får kode. `open`: alle |
   | `MAIL_PROVIDER`, `MAIL_FROM` | Hvordan e-post sendes, og avsenderen (se under) |
   | `DATA_DIR` | Mappa for database og bilder. Standard er `/data` i Docker-bildet og `./data` ellers |
   | `TRUST_PROXY` | Antall proxyer foran tjeneren, vanligvis `1` |

   Tjeneren nekter å starte med ugyldig oppsett og sier hva som er galt. Den starter heller
   ikke i produksjon uten `PUBLIC_URL`, med `MAIL_PROVIDER=console` eller med
   utviklingsmodus slått på.

2. **E-post.** Engangskoden må fram, ellers kan ingen logge inn.
   - `MAIL_PROVIDER=smtp` virker med de fleste e-posttjenester (din egen, eller en
     utsendingstjeneste som Mailgun, Postmark, Brevo eller Amazon SES). Bruk port 587
     (`SMTP_SECURE=false`, oppgraderes med STARTTLS) eller 465 (`SMTP_SECURE=true`). Tjeneren
     nekter å sende passord eller e-post ukryptert.
   - `MAIL_PROVIDER=resend` sender over https gjennom [Resend](https://resend.com). Bruk det
     hvis verten sperrer utgående SMTP, slik mange skytjenester gjør.
   - Sett opp SPF, DKIM og DMARC for avsenderdomenet hos leverandøren. Ellers havner
     kodene i søppelposten.
   - Ved oppstart prøver tjeneren e-postoppsettet. Gikk det bra, står det
     «E-post: forbindelsen til smtp-tjeneren virker.» i loggen.
   - `MAIL_DAILY_CAP` (standard 500) er en nødbrems for hvor mange e-poster som sendes i
     døgnet, engangskoder og invitasjoner sammen. En femtedel er holdt av til engangskoder
     for dem som allerede har konto (to per adresse i døgnet), så de kan logge inn selv om
     noen har brukt opp resten. Er hele kvoten brukt, får den som ber om kode beskjed om å
     prøve igjen senere.
     - Med `SIGNUP_MODE=invite` kan fremmede ikke røre det som er holdt av.
     - Med `SIGNUP_MODE=open` kan hvem som helst lage kontoer. Der får bare kontoer som er
       minst en uke gamle, bruke det som er holdt av, og det lages høyst ti nye kontoer i
       døgnet fra samme sted. Den som har laget mange kontoer fra mange steder dager i
       forveien, kan likevel bruke det opp. Da er det bare de som allerede er logget inn,
       som kommer inn i appen før døgnet er omme. Så lenge det meste av kvoten er brukt,
       viser svaret også om en adresse har en slik konto.

   SMTP-klienten og Resend-oppsettet er testet mot en lokal testtjener og et etterlignet
   API, ikke mot en ekte leverandør. Sjekk loggen første gang.

3. **Start bak https.** For eksempel med Docker og [Caddy](https://caddyserver.com), som
   henter sertifikat selv:

   ```sh
   docker build -t minnebok minnebok
   docker run -d --name minnebok --restart unless-stopped \
     -p 127.0.0.1:8787:8787 -v minnebok-data:/data --env-file minnebok/.env minnebok
   ```

   ```
   # Caddyfile
   minnebok.example.no {
     reverse_proxy 127.0.0.1:8787
   }
   ```

4. **Logg inn** på `PUBLIC_URL` med en adresse fra `OWNER_EMAILS`, lag minneboka, og legg
   til resten av familien under «Familie».

### Sikkerhetskopi

Alt ligger i `DATA_DIR`: `minnebok.db` (databasen), `media/` (bildene) og `secret`
(nøkkelen engangskodene signeres med). Databasen kan kopieres trygt mens tjeneren kjører:

```sh
docker exec minnebok node --disable-warning=ExperimentalWarning server/backup.js
# uten Docker: npm run backup
```

Kommandoen lager `kopi.db` i `DATA_DIR` og erstatter kopien fra forrige gang, så den kan
kjøres hver natt. Går noe galt, avslutter den med en feilkode og lar den forrige kopien
stå. Ta deretter med `kopi.db`, `media/` og `secret` i sikkerhetskopien. En kopi av bare
databasefila mens tjeneren skriver, kan bli ødelagt.

## Personvern

- Appen er privat. Med `SIGNUP_MODE=invite` får bare kjente adresser kode, og svaret er det
  samme for alle adresser. Innloggingen røper derfor ikke hvem som er med.
- Med `SIGNUP_MODE=open` kan hvem som helst lage en minnebok og invitere. Da blir ingen
  lagt til av andre: invitasjonen venter til personen selv sier ja («Bli med») – å logge
  inn er ikke nok – og den som inviterer, får samme svar som for en ukjent adresse.
- Bilder og minner vises bare til medlemmer av familien. Tjenestearbeideren lagrer aldri
  svar fra API-et på enheten, og utlogging ber nettleseren tømme mellomlageret. Det skjer
  også når appen oppdager at innloggingen alt er avsluttet (utløpt, eller «Logg ut alle
  enheter» fra en annen) – uten å røre kjeksen, så et sent svar aldri logger ut en ny
  innlogging i en annen fane. Minner som ikke er sendt ennå, blir liggende på enheten og
  sendes når den samme personen logger inn igjen. Logger en annen inn, sendes de ikke.
- Ingen data sendes til andre enn e-postleverandøren, og den får bare adressen og koden
  eller invitasjonen.
- Loggen viser aldri hele e-postadresser, koder eller innloggingsnøkler.
- Sletter en eier minneboka, slettes alt, også bildefilene. Slettede minner kan angres i
  30 dager før de fjernes for godt.
- Et bilde som er lastet opp, men aldri kommet med i et minne (utboksen fikk ikke sendt
  minnet), slettes etter 30 dager. Et bilde som er tatt ut av et minne eller ikke lenger er
  profilbilde, slettes et døgn etter.

## Tester

```sh
npm test               # enhets- og API-tester (Node)
npm run test:e2e       # hele appen i Chromium: innlogging, familie, barn, minner, bøker, utskrift
```

Nettlesertestene trenger Playwright med Chromium
(`npm install --no-save playwright && npx playwright install chromium`). Sett
`MINNEBOK_SHOTS=<mappe>` for å ta vare på skjermbildene.

## Tredjepart

Preact og htm (MIT og Apache-2.0, `web/vendor/`), ikoner fra Lucide (ISC), og skriftene
Fraunces, Figtree og Caveat (SIL Open Font License, `web/fonts/`).
