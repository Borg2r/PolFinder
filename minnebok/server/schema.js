// Databaseskjemaet som en liste av steg. ALDRI endre et steg som er tatt i bruk:
// legg til et nytt nederst (se migrate() i db.js).
//
// Konvensjoner:
//   - Tidsstempler er heltall (millisekunder siden 1970, UTC) og heter *_at.
//   - Datoen for et minne er tekst «ÅÅÅÅ-MM-DD»: en kalenderdato uten tidssone.
//   - ID-er er UUID-tekst. Minner, bilder og bøker får ID-en sin i nettleseren.
//   - Alt som tilhører en familie har family_id og forsvinner med familien.

export const MIGRATIONS = [
  /* 1: grunnskjema */ `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,            -- normalisert: små bokstaver, uten luft
    name          TEXT NOT NULL DEFAULT '',
    created_at    INTEGER NOT NULL,
    last_login_at INTEGER
  ) STRICT;

  -- Innloggede enheter. Bare en hash av kjeksen lagres: en kopi av databasen gir
  -- ikke tilgang til noens konto.
  CREATE TABLE sessions (
    token_hash   TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL,
    user_agent   TEXT NOT NULL DEFAULT ''
  ) STRICT;
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE INDEX sessions_expires ON sessions(expires_at);

  -- Engangskoder: høyst én gyldig kode per e-postadresse, lagret som HMAC.
  CREATE TABLE otp_codes (
    email      TEXT PRIMARY KEY,
    code_hash  TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  -- Hendelser som telles for å begrense misbruk (sendte e-poster, feil kode osv.).
  -- Inneholder aldri koder eller meldingstekst.
  CREATE TABLE rate_events (
    id         INTEGER PRIMARY KEY,
    kind       TEXT NOT NULL,                      -- f.eks. 'code_mail', 'invite_mail', 'verify_fail'
    subject    TEXT NOT NULL,                      -- hva det telles på: e-postadresse, IP eller '*'
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX rate_events_lookup ON rate_events(kind, subject, created_at);

  CREATE TABLE families (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  ) STRICT;

  -- Slettede familier der bildefilene ennå ikke er bekreftet borte fra disken. Radene
  -- forsvinner med familien i samme transaksjon; filene fjernes etterpå, og denne lista
  -- er det som gjør at det blir fullført også etter en feil eller en omstart.
  CREATE TABLE deleted_families (
    id         TEXT PRIMARY KEY,
    deleted_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE memberships (
    family_id  TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role       TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (family_id, user_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX memberships_user ON memberships(user_id);

  -- Invitasjon = en e-postadresse som får bli med. Når adressen logger inn med
  -- engangskode, blir invitasjonen til et medlemskap.
  CREATE TABLE invites (
    id         TEXT PRIMARY KEY,
    family_id  TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    email      TEXT NOT NULL,
    name       TEXT NOT NULL DEFAULT '',
    role       TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (family_id, email)
  ) STRICT;
  CREATE INDEX invites_email ON invites(email);

  CREATE TABLE children (
    id              TEXT PRIMARY KEY,
    family_id       TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    birthdate       TEXT,                          -- ÅÅÅÅ-MM-DD, kan mangle
    color           TEXT NOT NULL,                 -- nøkkel i barnepaletten
    avatar_media_id TEXT,                          -- bilde i media (uten entry_id)
    sort            INTEGER NOT NULL DEFAULT 0,
    archived_at     INTEGER,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX children_family ON children(family_id, sort);

  CREATE TABLE entries (
    id         TEXT PRIMARY KEY,
    family_id  TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    type       TEXT NOT NULL CHECK (type IN ('quote', 'milestone', 'photo')),
    date       TEXT NOT NULL,
    text       TEXT NOT NULL DEFAULT '',           -- sitatet, milepælen eller bildeteksten
    note       TEXT NOT NULL DEFAULT '',           -- sammenheng / utdyping
    favorite   INTEGER NOT NULL DEFAULT 0,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER                             -- «slettet» kan angres en stund
  ) STRICT;
  CREATE INDEX entries_family_date ON entries(family_id, date DESC, created_at DESC, id);

  CREATE TABLE entry_children (
    entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
    PRIMARY KEY (entry_id, child_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX entry_children_child ON entry_children(child_id);

  -- Et bilde finnes i tre størrelser på disk (thumb, medium, full). *_bytes er NULL
  -- til størrelsen er lastet opp. Et bilde hører til høyst ett minne.
  CREATE TABLE media (
    id           TEXT PRIMARY KEY,
    family_id    TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    entry_id     TEXT REFERENCES entries(id) ON DELETE SET NULL,
    position     INTEGER NOT NULL DEFAULT 0,       -- rekkefølge i minnet
    width        INTEGER,                          -- piksler i «full»
    height       INTEGER,
    taken_at     TEXT,                             -- lokal tid fra kameraet, «ÅÅÅÅ-MM-DDTHH:MM:SS»
    thumb_bytes  INTEGER,
    medium_bytes INTEGER,
    full_bytes   INTEGER,
    uploaded_at  INTEGER NOT NULL,                 -- siste opplasting av en størrelse
    created_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at   INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX media_entry ON media(entry_id, position);
  CREATE INDEX media_family ON media(family_id);

  -- En bok lagres som ett JSON-dokument (doc). version øker for hver lagring og
  -- brukes til å oppdage at to har redigert samtidig.
  CREATE TABLE books (
    id         TEXT PRIMARY KEY,
    family_id  TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    year       INTEGER NOT NULL,
    doc        TEXT NOT NULL,
    page_count INTEGER NOT NULL DEFAULT 0,
    cover_media_id TEXT,                           -- bildet på forsiden, til boklista
    version    INTEGER NOT NULL DEFAULT 1,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX books_family ON books(family_id, year DESC);
  `,

  /* 2: når et bilde sluttet å være i bruk */ `
  -- Satt når bildet ble tatt ut av et minne eller sluttet å være profilbilde. NULL betyr
  -- at det aldri har vært i bruk: en opplasting som venter på at minnet sendes (se
  -- ryddingen i routes/media.js – de to får ulik frist).
  ALTER TABLE media ADD COLUMN detached_at INTEGER;
  `,
];
