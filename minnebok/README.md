# Minnebok

Minnebok samler det ungene sier, det de får til, og bildene dere tar. Når året er omme,
blir det til en fotobok.

- **Rask innlegging.** Sitat, milepæl eller bilde er noen få trykk unna, og alt lagres på
  telefonen først. Lagring virker derfor uten dekning, og minnet sendes når nettet er tilbake.
- **En profil per barn**, med alder, milepæler, sitater og bilder.
- **Fotobok:** appen foreslår en layout for året, du justerer den, og lagrer den som PDF.
- **Deling i familien:** legg til en e-postadresse og velg hva personen kan gjøre.
- **Innlogging med engangskode på e-post.** Ingen passord å huske.

**Alt ligger på tjeneren.** Minnene, bildene, bøkene og kontoene lagres på tjeneren, ikke på
telefonen. Derfor kan du og resten av familien logge inn og legge inn minner fra telefon,
nettbrett og PC, gjerne samtidig, og alle ser det samme. Legg appen på hjemskjermen («Legg
til på Hjem-skjerm» i Del-menyen i Safari, eller «Installer app» i menyen i Chrome), så
åpner den seg som en vanlig app. Telefonen tar bare vare på et minne til det er sendt.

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

## Legg den på nett med Fly.io

Minnebok trenger en tjener som går hele tiden og en disk som ikke forsvinner. GitHub Pages
holder ikke: der finnes ingen tjener og ingen database. [Fly.io](https://fly.io) kjører
tjeneren i Stockholm og gir den et varig volum, og alt oppsettet ligger klart i
`fly.toml`. Du trenger en konto hos Fly med betalingskort, en e-postadresse som kan sende
engangskodene, og en halvtime.

### 1. Installer flyctl og lag en konto

```sh
brew install flyctl                                         # macOS med Homebrew
curl -L https://fly.io/install.sh | sh                      # macOS og Linux ellers
pwsh -Command "iwr https://fly.io/install.ps1 -useb | iex"  # Windows

fly auth signup                                             # eller fly auth login
```

Nye kontoer starter på Fly sin gratisplan. Legger du inn et betalingskort, dekker Fly 5
dollar forbruk i måneden, og det holder vanligvis for Minnebok (se «Hva det koster»).

### 2. Lag appen

```sh
cd minnebok
fly launch --no-deploy --copy-config --name minnebok-familien --region arn --no-github-workflow
```

Bytt ut `minnebok-familien` med et eget navn med små bokstaver, tall og bindestrek. Navnet
blir adressen: `https://minnebok-familien.fly.dev`. Er det opptatt, sier Fly fra.

`fly launch` lager appen hos Fly og skriver navnet inn i `fly.toml`, men legger ikke ut noe
ennå. Spør den om du vil endre innstillingene, eller om du vil ha en database (Postgres,
Redis, Tigris), svarer du nei: alt Minnebok trenger, står allerede i `fly.toml`.

### 3. Lag volumet

```sh
fly volumes create minnebok_data --region arn --size 3 --snapshot-retention 14
```

Her ligger databasen og bildene. Fly advarer om at ett volum bare finnes på én maskin.
Svar ja: databasen kan bare brukes fra én maskin, og sikkerhetskopiene lenger ned tar seg
av resten.

3 GB rommer omtrent tusen bilder. `FAMILY_QUOTA_MB = "2500"` i `fly.toml` stopper nye bilder
før volumet er fullt, så det alltid er plass til databasen: da kan familien fortsatt logge
inn og skrive minner. Når appen er i gang, ser du slik hvor mye som er brukt:

```sh
fly ssh console -a minnebok-familien -C "df -h /data"
```

Trenger dere mer plass, gjør du volumet større med `fly volumes extend <volum-id> --size 5`
(det kan ikke gjøres mindre igjen), hever `FAMILY_QUOTA_MB` like mye i `fly.toml`, og legger ut
på nytt. På gratisplanen kan et volum være opptil 5 GB.

### 4. Eiere og e-post

Engangskoden kommer på e-post, så tjeneren må kunne sende e-post. Fly anbefaler å sende
gjennom en egen e-posttjeneste og ikke rett fra maskinene. Velg det som passer deg.

**Uten eget domene: Gmail.** Slå på totrinnsbekreftelse på Google-kontoen, og lag et
apppassord på [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords).
Det er 16 tegn; skriv dem uten mellomrom. Kodene kommer da fra Gmail-adressen din, og
Gmail sender rundt 500 e-poster i døgnet.

```sh
fly secrets set OWNER_EMAILS=deg@example.no \
  MAIL_PROVIDER=smtp SMTP_HOST=smtp.gmail.com SMTP_PORT=587 SMTP_SECURE=false \
  SMTP_USER=din_adresse@gmail.com SMTP_PASSWORD=apppassordetditt \
  MAIL_FROM="Minnebok <din_adresse@gmail.com>"
```

**Med eget domene: Resend eller en annen utsendingstjeneste.** Legg til domenet ditt hos
[Resend](https://resend.com), lag DNS-oppføringene de viser, og lag en API-nøkkel. Resend
krever et bekreftet domene for å sende til andre enn deg selv. Gratisplanen gir 100
e-poster i døgnet og 3 000 i måneden, godt nok for en familie.

```sh
fly secrets set OWNER_EMAILS=deg@example.no \
  MAIL_PROVIDER=resend RESEND_API_KEY=re_nøkkelendin \
  MAIL_FROM="Minnebok <minnebok@example.no>"
```

Brevo, Postmark, Mailgun og lignende virker med `MAIL_PROVIDER=smtp` og SMTP-opplysningene
de gir deg, som i Gmail-eksempelet.

`OWNER_EMAILS` er adressen som får logge inn først og lage minneboka. Flere adresser
skilles med komma. Hemmelighetene lagres kryptert hos Fly og havner aldri i repoet. På
Windows skriver du hele kommandoen på én linje, uten `\`.

### 5. Legg den ut

```sh
fly deploy --ha=false
fly status          # én maskin, i arn
fly volumes list    # ett volum, festet til den maskinen (ATTACHED VM)
```

Bildet bygges hos Fly, så du trenger ikke Docker selv. `--ha=false` gir én maskin og ikke
to, for databasen kan bare brukes fra én. Spør Fly om en egen IPv4-adresse (2 dollar i
måneden), svarer du nei: den delte adressen er gratis og holder.

Ser du to maskiner, ble `--ha=false` glemt. Kjør da `fly scale count 1` med en gang, før
noen har lagt inn noe, og slett volumet som står uten maskin i `fly volumes list` med
`fly volumes destroy <volum-id>`.

Ser du to volumer, men én maskin, bruker maskinen et annet volum enn `minnebok_data` fra
steg 3. Før noen har lagt inn noe, er det enklest å begynne på nytt: sjekk at `[mounts]` i
`fly.toml` sier `source = "minnebok_data"`, slett maskinen med
`fly machine destroy --force <maskin-id>` og det andre volumet med
`fly volumes destroy <volum-id>`, og kjør `fly deploy --ha=false` igjen.

### 6. Logg inn og inviter familien

Åpne `https://minnebok-familien.fly.dev` (med ditt appnavn) og logg inn med adressen fra
`OWNER_EMAILS`. Lag minneboka, og legg til resten av familien under «Familie». De får en
invitasjon på e-post og logger inn med den adressen, fra så mange enheter de vil.

Maskinen stopper når ingen har brukt appen på noen minutter, og starter igjen ved neste
besøk. Det første besøket etter en pause tar derfor noen sekunder ekstra. Det er prisen for
å betale bare for tiden den går, og for en familieapp er den lav: minner som legges inn
imens, venter i utboksen på telefonen til tjeneren svarer.

Tidslinja og bokhylla henter det nyeste selv: når appen hentes fram, og hvert minutt mens
den synes. Står appen åpen og synlig et sted hele dagen, for eksempel på en PC på
kjøkkenbenken, stopper maskinen derfor ikke. Skjulte faner og låste skjermer spør ikke.

### Hva det koster

Fly tar betalt i dollar for det du bruker. Med prisene i desember 2026, i Stockholm:

| Hva | Pris |
| --- | --- |
| Maskinen (shared-cpu-1x, 512 MB) | ca. 3,8 dollar i måneden hvis den går døgnet rundt. Den betales bare mens den går |
| Volumet på 3 GB | 0,45 dollar i måneden (0,15 per GB), også mens maskinen står |
| Øyeblikksbilder av volumet | gratis opp til 10 GB |
| Trafikk ut | 0,02 dollar per GB i Europa |

For en familie blir det typisk 1–2 dollar i måneden, og høyst rundt 4,5 dollar om maskinen
går hele tiden, altså noen titalls kroner. Det siste er det som gjelder hvis appen står åpen
på en skjerm døgnet rundt (se steg 6). Gratisplanen med betalingskort dekker 5 dollar i
måneden. Går du over, flyttes kontoen til vanlig betaling, og da betales hele måneden.
Prisene kan endre seg, så sjekk [Fly sin prisside](https://docs.fly.io/about/pricing/).
Under Billing på [fly.io/dashboard](https://fly.io/dashboard) ser du hva du har brukt.

Målt i Docker-bildet bruker tjeneren rundt 80 MB i ro. Med 256 MB tålte den tre store bilder
samtidig, men ikke seks. Derfor 512 MB.

### Oppdatere

Når du har hentet en ny utgave av koden:

```sh
cd minnebok
fly deploy --ha=false
```

Appen er borte i noen sekunder mens den nye starter. Telefonene venter og sender det som
ligger i utboksen, etterpå.

**Av seg selv med GitHub Actions.** Arbeidsflyten `.github/workflows/minnebok.yml` kjører
testene og prøver Docker-bildet ved hver endring i `minnebok/`. Når alt er grønt på
standardgreina, kan den også legge ut på Fly:

1. Legg den nye `minnebok/fly.toml` (med appnavnet ditt) inn i repoet.
2. Lag en nøkkel som bare kan legge ut denne appen, gyldig i ett år:
   `fly tokens create deploy -x 8760h`
3. På GitHub: Settings → Secrets and variables → Actions → New repository secret. Kall den
   `FLY_API_TOKEN` og lim inn hele nøkkelen, også `FlyV1 ` foran.

Uten nøkkelen hopper arbeidsflyten over utleggingen og sier fra, og testene kjører som før.
Pull requests og forker legges aldri ut. Under Actions kan du legge ut på nytt med «Run
workflow». Når nøkkelen går ut, feiler utleggingen; lag da en ny på samme måte.

### Sikkerhetskopi

Fly tar et øyeblikksbilde av volumet hver dag og tar vare på det i 14 dager (det valgte vi
da volumet ble laget; standard er 5, og du kan velge fra 1 til 60). Det dekker de fleste
uhell. Øyeblikksbildene ligger likevel hos Fly, så ta også en egen kopi en gang i måneden
eller så.

Kopiene hentes til en egen mappe utenfor repoet. Der ligger e-postadressene, navnene og
bildene til familien, og de skal aldri havne på GitHub. Kommandoene sier derfor hvilken app
det gjelder (`-a`); bytt ut `minnebok-familien` med ditt appnavn. Appen må være i gang, så
åpne den i nettleseren først.

```sh
mkdir -p ~/Minnebok-kopier
cd ~/Minnebok-kopier
fly machine list -a minnebok-familien                                     # maskin-ID
fly machine update <maskin-id> -a minnebok-familien --autostop=off --yes
fly ssh console -a minnebok-familien --user node -C "env DATA_DIR=/data node --disable-warning=ExperimentalWarning /app/server/backup.js"
fly ssh sftp get -a minnebok-familien /data/kopi.db minnebok-2026-12-02.db
fly ssh sftp get -a minnebok-familien --recursive /data/media minnebok-bilder-2026-12-02
fly machine update <maskin-id> -a minnebok-familien --autostop=stop --yes
```

Maskinen stopper av seg selv når ingen bruker appen, og `fly ssh` teller ikke som bruk.
Derfor slås automatisk stopp av mens kopien hentes, og på igjen til slutt (neste
`fly deploy` gjør det også). Midt imellom lager `backup.js` en fersk kopi av databasen
(`kopi.db`) mens appen går, og de to neste kommandoene henter databasen og bildene ned. Fly
skriver aldri over noe du har fra før, så bruk dagens dato i navnene. Ta gjerne en kopi av
mappa til en annen disk eller skylagring også.

Fila `secret` trenger du ikke ta med. Mangler den, lages en ny, og bare engangskoder som
alt er sendt, slutter å virke.

### Gjenopprette

**Fra Fly sitt øyeblikksbilde** får du alt tilbake slik det var da bildet ble tatt:

```sh
fly volumes list -a minnebok-familien                     # volum-ID (vol_…)
fly volumes snapshots list <volum-id>                     # velg et øyeblikksbilde (vs_…)
fly machine list -a minnebok-familien                     # maskin-ID
fly machine stop <maskin-id> -a minnebok-familien
fly machine clone <maskin-id> -a minnebok-familien --from-snapshot <vs-id>   # ny maskin med volum fra øyeblikksbildet
fly machine destroy --force <maskin-id> -a minnebok-familien                 # den gamle maskinen
fly volumes list -a minnebok-familien                     # det nye volumet står med den nye maskinen
fly volumes update <nytt-volum-id> --snapshot-retention 14
fly volumes show <nytt-volum-id>                          # skal vise 14 dager
```

Det nye volumet får bare 5 dagers øyeblikksbilder av seg selv, derfor `fly volumes update`.
Når alt ser riktig ut, sletter du det gamle volumet (det står uten maskin i
`fly volumes list`) med `fly volumes destroy <volum-id>`.

**Fra din egen kopi.** Legg databasekopien inn som `gjenopprett.db` og start appen på nytt.
Ved oppstart sjekker tjeneren kopien, flytter den nåværende databasen til side
(`minnebok-forrige-<tidspunkt>.db`) og tar kopien i bruk. Er kopien skadet eller fra en
nyere utgave, lar den alt være som før og sier fra i loggen.

```sh
cd ~/Minnebok-kopier
fly ssh sftp shell -a minnebok-familien --user node
» put minnebok-2026-12-02.db /data/gjenopprett.db
» (Ctrl+D)
fly apps restart minnebok-familien
```

Bildene trenger du bare å legge tilbake hvis volumet er borte. Det tar flere steg, så slå av
automatisk stopp først og på igjen etterpå, som i «Sikkerhetskopi»:

```sh
cd ~/Minnebok-kopier
tar -cf bilder.tar -C minnebok-bilder-2026-12-02 .
fly ssh sftp shell -a minnebok-familien --user node           # » put bilder.tar /data/bilder.tar
fly ssh console -a minnebok-familien --user node -C "mkdir -p /data/media"
fly ssh console -a minnebok-familien --user node -C "tar -xf /data/bilder.tar -C /data/media"
fly ssh console -a minnebok-familien --user node -C "rm /data/bilder.tar"
```

### Eget domene

Valgfritt. Har du et domene, kan appen ligge der i stedet:

```sh
fly certs add minnebok.example.no
# Lag DNS-oppføringene den viser (A og AAAA) der domenet ditt er registrert.
fly certs check minnebok.example.no
fly secrets set PUBLIC_URL=https://minnebok.example.no
```

Fly lager og fornyer sertifikatet selv, og de ti første er gratis. Når `PUBLIC_URL` er satt,
lenker e-postene dit. Adressen på fly.dev virker fortsatt, men innloggingen følger
adressen: logg inn på nytt på den nye, og legg den på hjemskjermen derfra.

### Logger

```sh
fly logs
```

Disse linjene ved oppstart viser at alt er i orden:

- `Kjører som node (uid 1000), ikke root`
- `Minnebok kjører på https://minnebok-familien.fly.dev …`
- `E-post: forbindelsen til smtp-tjeneren virker.` Den viser at Gmail eller en annen
  SMTP-tjeneste godtar oppsettet ditt.

Står det `E-postoppsettet virker ikke: …`, er noe galt med SMTP-hemmelighetene. Rett dem med
`fly secrets set`, så starter appen på nytt av seg selv. Med Resend prøves oppsettet først
når noen ber om en kode; går det galt, står det `Engangskoden til … kunne ikke sendes: …`.
Mens appen står stille, er maskinen stoppet og loggen tom. Åpne appen, så starter den.

## Alternativ: egen maskin med Docker

Har du en egen maskin eller en VPS med Docker, kan du kjøre det samme bildet der.
[Caddy](https://caddyserver.com) foran henter https-sertifikat selv.

1. Kopier `.env.example` til `minnebok/.env` og fyll inn (se «Oppsett»). Bak Caddy er
   `TRUST_PROXY=1` riktig.
2. Start:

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

3. Logg inn på `PUBLIC_URL` med en adresse fra `OWNER_EMAILS`, og inviter familien.

Beholderen starter som root bare for å gi `/data` til brukeren `node`, og kjører deretter
som `node`. Det virker både med et navngitt volum og med en mappe på maskinen
(`-v /srv/minnebok:/data`), uansett hvem mappa tilhørte. Tar du fra beholderen alle
rettigheter (`--cap-drop ALL`), kan den ikke bytte bruker selv. Start den da med
`--user node` og et navngitt volum.

**Sikkerhetskopi** til en fil utenfor repoet, og **gjenoppretting** fra den:

```sh
mkdir -p ~/Minnebok-kopier
docker exec -u node minnebok node --disable-warning=ExperimentalWarning server/backup.js
docker exec minnebok tar -cf - -C /data kopi.db media > ~/Minnebok-kopier/minnebok-$(date +%F).tar

docker exec -i -u node minnebok tar -xf - -C /data < ~/Minnebok-kopier/minnebok-2026-12-02.tar
docker exec -u node minnebok mv /data/kopi.db /data/gjenopprett.db
docker restart minnebok
```

Uten Docker: `npm run backup` lager `kopi.db` i `DATA_DIR`. Ta den og `media/` med i
sikkerhetskopien. Gjenopprett ved å legge kopien i `DATA_DIR` som `gjenopprett.db` og starte
tjeneren på nytt.

`backup.js` erstatter kopien fra forrige gang, så den kan kjøres hver natt. Går noe galt,
avslutter den med en feilkode og lar den forrige kopien stå. Kopier aldri bare
`minnebok.db` mens tjeneren skriver: den kopien kan bli ødelagt.

## Oppsett

Tjeneren leser oppsettet fra miljøvariabler: fra `.env` (`npm start` og `docker run
--env-file`), eller fra `fly.toml` og `fly secrets set` på Fly. Alle står i `.env.example`.

| Variabel | Hva |
| --- | --- |
| `PUBLIC_URL` | Adressen familien bruker, f.eks. `https://minnebok.example.no`. Må være https i produksjon. På Fly brukes `https://<appnavn>.fly.dev` når den mangler |
| `OWNER_EMAILS` | Adressene som får logge inn først og opprette minneboka. Kommaseparert |
| `SIGNUP_MODE` | `invite` (standard): bare eiere og de som er lagt til, får kode. `open`: alle |
| `MAIL_PROVIDER`, `MAIL_FROM` | Hvordan e-post sendes, og avsenderen (se under) |
| `DATA_DIR` | Mappa for database og bilder. Standard er `/data` i Docker-bildet og `./data` ellers |
| `TRUST_PROXY` | Hvor langt fra slutten av `X-Forwarded-For` klientens adresse står: `1` bak Caddy eller nginx, `2` på Fly (står i `fly.toml`) |
| `RUN_AS` | Brukeren tjeneren bytter til når den startes som root. Docker-bildet setter `node` |
| `FAMILY_QUOTA_MB` | Plass til bilder per minnebok, i MB (standard 20 000). Sett den lavere enn disken, så det er plass til databasen (`fly.toml` har 2500 for 3 GB) |

Tjeneren nekter å starte med ugyldig oppsett og sier hva som er galt. Den starter heller
ikke i produksjon uten `PUBLIC_URL` (eller Fly sitt appnavn), med `MAIL_PROVIDER=console`
eller med utviklingsmodus slått på.

Er det under 200 MB ledig på disken, tar tjeneren ikke imot flere bilder, og sier fra i
loggen. Den siste plassen går til databasen, så familien kan fortsatt logge inn og skrive
minner til disken er gjort større eller noe er ryddet bort.

### E-post

Engangskoden må fram, ellers kan ingen logge inn.

- `MAIL_PROVIDER=smtp` virker med de fleste e-posttjenester (Gmail med apppassord, din
  egen, eller en utsendingstjeneste som Mailgun, Postmark, Brevo eller Amazon SES). Bruk
  port 587 (`SMTP_SECURE=false`, oppgraderes med STARTTLS) eller 465 (`SMTP_SECURE=true`).
  Tjeneren nekter å sende passord eller e-post ukryptert.
- `MAIL_PROVIDER=resend` sender over https gjennom [Resend](https://resend.com). Bruk det
  hvis verten sperrer utgående SMTP, slik mange skytjenester gjør.
- Med eget domene: sett opp SPF, DKIM og DMARC for avsenderdomenet hos leverandøren.
  Ellers havner kodene i søppelposten.
- Ved oppstart prøver tjeneren SMTP-oppsettet. Gikk det bra, står det «E-post:
  forbindelsen til smtp-tjeneren virker.» i loggen.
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
    viser svaret også om en adresse har en konto som får bruke den avsatte delen.

SMTP-klienten og Resend-oppsettet er testet mot en lokal testtjener og et etterlignet API,
ikke mot en ekte leverandør. Sjekk loggen første gang.

### Hva som ligger i DATA_DIR

`minnebok.db` (databasen), `media/` (bildene) og `secret` (nøkkelen engangskodene signeres
med). `kopi.db` er sikkerhetskopien fra `backup.js`, og `gjenopprett.db` tas i bruk ved neste
oppstart (se «Gjenopprette»).

## Slik er den bygd

| Del | Mappe | Hva |
| --- | --- | --- |
| Tjener | `server/` | `node:http` og `node:sqlite`. Innlogging, familier, barn, minner, bilder og bøker (`routes/`), e-post (`mail/`), sikkerhet (`http/`), drift (`run-as.js`, `backup.js`, `restore.js`) |
| Felles moduler | `shared/` | Brukes av både tjener og nettleser: datoer og alder, e-postadresser, kontroll av data, og hele fotobokmotoren (`book/`: formater, maler, temaer, layoutforslag, redigering) |
| Nettside | `web/` | Preact med htm som én fil i `vendor/`, uten byggetrinn. Tjenestearbeider og utboks gjør at appen virker uten nett |
| Tester | `test/`, `e2e/` | Enhetstester og API-tester med Nodes testløper. Nettlesertester med Playwright |
| Drift | `Dockerfile`, `fly.toml` | Bildet, og oppsettet for Fly.io |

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
- Data ligger bare hos verten du velger. På Fly er det et kryptert volum i Stockholm.
  Utenom verten får bare e-postleverandøren noe, og den får bare adressen og koden eller
  invitasjonen.
- Loggen viser aldri hele e-postadresser, koder eller innloggingsnøkler.
- Sletter en eier minneboka, slettes alt, også bildefilene. Slettede minner kan angres i
  30 dager før de fjernes for godt.
- Et bilde som er lastet opp, men aldri kommet med i et minne (utboksen fikk ikke sendt
  minnet), slettes etter 30 dager. Et bilde som er tatt ut av et minne eller ikke lenger er
  profilbilde, slettes et døgn etter.

## Tester

```sh
npm test               # enhets- og API-tester (Node)
npm run test:e2e       # hele appen i Chromium: innlogging, familie, barn, minner, bøker, utskrift, flere enheter
```

Nettlesertestene trenger Playwright med Chromium
(`npm install --no-save playwright && npx playwright install chromium`). Sett
`MINNEBOK_SHOTS=<mappe>` for å ta vare på skjermbildene.

Arbeidsflyten i GitHub Actions kjører `npm test`, og bygger og starter Docker-bildet med et
volum som tilhører root.

## Tredjepart

Preact og htm (MIT og Apache-2.0, `web/vendor/`), ikoner fra Lucide (ISC), og skriftene
Fraunces, Figtree og Caveat (SIL Open Font License, `web/fonts/`).
