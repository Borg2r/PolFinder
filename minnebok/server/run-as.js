// Docker-bildet starter tjeneren som root, og det første den gjør, er å gi fra seg root.
//
// Hvorfor ikke bare starte som en vanlig bruker? Datamappa er et volum som verten setter
// inn, og vertene gjør det ulikt: noen lar mappa tilhøre brukeren i bildet, andre (Fly.io i
// noen tilfeller, Render, Railway, en vanlig «docker run -v») lar den tilhøre root. En
// vanlig bruker kan ikke rette på det selv, og tjeneren ville ikke fått skrevet noe.
//
// Som root kan vi først gi mappa til den vanlige brukeren (RUN_AS) og så bytte til den,
// før databasen åpnes eller noe lytter på nettet. Startes tjeneren som en vanlig bruker
// (npm start, eller docker run --user), skjer ingenting av dette.

import { lchownSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigError, dataDirOf } from './config.js';

/**
 * Finner brukeren RUN_AS peker på: et navn fra /etc/passwd, eller tallene «uid» eller «uid:gid».
 * @returns {{ name: string, uid: number, gid: number }}
 */
export function lookupUser(wanted, passwd = '/etc/passwd') {
  const numeric = /^(\d+)(?::(\d+))?$/.exec(wanted);
  if (numeric) {
    const uid = Number(numeric[1]);
    return { name: wanted, uid, gid: Number(numeric[2] ?? numeric[1]) };
  }
  let lines = [];
  try {
    lines = readFileSync(passwd, 'utf8').split('\n');
  } catch {
    // Uten /etc/passwd finnes ingen brukernavn å slå opp. Meldingen under sier hva som kan gjøres.
  }
  for (const line of lines) {
    const [name, , uid, gid] = line.split(':');
    if (name === wanted && /^\d+$/.test(uid ?? '') && /^\d+$/.test(gid ?? '')) {
      return { name, uid: Number(uid), gid: Number(gid) };
    }
  }
  throw new ConfigError(`RUN_AS=${wanted}: fant ingen slik bruker. Bruk et brukernavn som finnes, eller tallene uid:gid.`);
}

/**
 * Gir datamappa til brukeren, uten å følge symbolske lenker. Returnerer hvor mange filer og
 * mapper som fikk ny eier.
 *
 * Mappa selv og det som ligger rett i den (databasen, hemmeligheten, kopi.db, media/) sjekkes
 * hver gang. Det er få ting, og det er her root-eide filer havner: et volum som er satt inn
 * som root, eller en fil noen har lagt dit som root (en sikkerhetskopi, en gjenoppretting).
 * En undermappe gås gjennom bare når den selv har feil eier. Bildene i media/ lages av
 * tjeneren og har allerede riktig eier, så tusenvis av bilder sjekkes ikke ved hver oppstart.
 */
export function claimDataDir(dir, { uid, gid }) {
  mkdirSync(dir, { recursive: true });
  // Selve DATA_DIR er valgt av den som driver tjeneren, og kan godt være en lenke til en
  // annen disk. Inni mappa følges ingen lenker.
  const root = realpathSync(dir);
  let changed = 0;

  function claim(path, stat) {
    if (stat.uid === uid && stat.gid === gid) return false;
    lchownSync(path, uid, gid);
    changed += 1;
    return true;
  }

  // Bare vanlige mapper og filer. En lenke blir stående som den er: å gi bort det den peker
  // på, kunne gitt brukeren en fil utenfor mappa. Av samme grunn hoppes en fil med flere
  // harde lenker over – den kan være en annen fil på maskinen under et nytt navn.
  function visit(path, deep) {
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      const wrong = claim(path, stat);
      if (deep || wrong) for (const name of readdirSync(path)) visit(join(path, name), wrong);
    } else if (stat.isFile() && stat.nlink === 1) {
      claim(path, stat);
    }
  }

  visit(root, true);
  return changed;
}

/**
 * Startet som root med RUN_AS satt: gir datamappa til den brukeren og bytter til den, for
 * godt. Ellers skjer ingenting; main.js sier fra hvis tjeneren likevel går som root. Må
 * kalles før databasen åpnes og før tjeneren lytter.
 *
 * @returns {{ name: string, uid: number, gid: number } | null} brukeren vi byttet til
 */
export function dropRoot(env, { log, proc = process } = {}) {
  if (typeof proc.getuid !== 'function' || proc.getuid() !== 0 || !env.RUN_AS) return null;
  const user = lookupUser(env.RUN_AS);
  if (user.uid === 0) throw new ConfigError('RUN_AS må være en vanlig bruker, ikke root.');

  const dataDir = dataDirOf(env);
  if (dataDir !== ':memory:') {
    try {
      const changed = claimDataDir(dataDir, user);
      if (changed > 0) {
        log.info(`Ga ${user.name} eierskap til ${changed === 1 ? 'én fil eller mappe' : `${changed} filer og mapper`} i ${dataDir}`);
      }
    } catch (error) {
      // Noen disker lar ikke engang root bytte eier (nettverksdisker, noen rootless-oppsett).
      // Kan brukeren likevel skrive der, går alt bra. Hvis ikke, sier kontrollen av
      // DATA_DIR fra med en forståelig melding etter byttet.
      log.warn(`Fikk ikke gitt ${user.name} eierskap til ${dataDir}: ${error.code ?? error.message}`);
    }
  }

  // Rekkefølgen betyr noe: grupper og gid må byttes mens vi ennå er root.
  try {
    proc.setgroups([user.gid]);
    proc.setgid(user.gid);
    proc.setuid(user.uid);
  } catch (error) {
    // Root uten rettigheten til å bytte bruker (docker run --cap-drop ALL, cap_drop i
    // compose) kan heller ikke skrive i en mappe som tilhører noen andre. Å kjøre videre
    // ville bare gitt en rå feil senere, så vi sier hva som må gjøres.
    if (error?.code !== 'EPERM') throw error;
    throw new ConfigError(
      `Fikk ikke byttet fra root til ${user.name}, for beholderen mangler rettighetene SETUID og SETGID ` +
        `(for eksempel med --cap-drop ALL). Start den med --user ${user.name}, eller gi tilbake rettighetene ` +
        'med --cap-add SETUID --cap-add SETGID --cap-add CHOWN.',
    );
  }
  if (proc.getuid() !== user.uid || proc.geteuid() !== user.uid || proc.getgid() !== user.gid) {
    throw new Error(`Byttet til ${user.name} lyktes ikke`);
  }
  return user;
}
