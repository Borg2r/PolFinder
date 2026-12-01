// Leverandøren «smtp»: en liten SMTP-klient på node:net og node:tls. Den kan akkurat det
// Minneboka trenger – én e-post til én mottaker per forbindelse, med kryptering og
// innlogging – så en vanlig postkasse hos hvem som helst kan brukes som avsender.
//
// Tre ting er viktigere enn alt annet her:
//   1. Passord og e-post går aldri i klartekst over nettet. Uten kryptering stopper vi
//      (unntaket er en tjener på samme maskin).
//   2. Ingenting utenfra kan bli til en SMTP-kommando eller et ekstra hodefelt: hver
//      kommando og hvert hodefelt går gjennom ett nåløye som nekter linjeskift og
//      kontrolltegn, og innholdet pakkes så sluttmerket ikke kan forfalskes.
//   3. Ingenting hemmelig havner i feilmeldinger, og vi venter aldri evig på et svar.

import { randomBytes } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { ConfigError } from '../config.js';
import { maskEmail, parseEmail } from '../../shared/email.js';
import { checkMessage, hasControlChars, MailError, parseSender, safeText } from './index.js';

const CRLF = '\r\n';
/** Lengste ventetid på forbindelsen og på hvert svar. En innlogging skal ikke henge på en treg posttjener. */
export const SMTP_TIMEOUT_MS = 15_000;
// E-posten er levert når vi sier ha det. Svaret på det venter vi ikke lenge på.
const QUIT_TIMEOUT_MS = 2000;
// RFC 5321: en kommandolinje er høyst 512 tegn med linjeskift, en tekstlinje høyst 1000.
const MAX_COMMAND = 510;
const MAX_TEXT_LINE = 998;
// RFC 4954: svarene i en innlogging kan være lengre enn vanlige kommandoer.
const MAX_AUTH_LINE = 12_286;
// Vern mot en tjener som sender søppel i det uendelige.
const MAX_REPLY_LINE = 2048;
const MAX_REPLY_LINES = 64;
// Høyst så mange UTF-8-byte per kodet ord: «=?UTF-8?B?» + 52 tegn + «?=» = 64 tegn, som
// holder linja under 76 også etter «Subject: ».
const WORD_BYTES = 39;
const LINE_WIDTH = 76;

// Tjenere på samme maskin: trafikken forlater aldri maskinen, så kryptering er ikke et krav.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

const NETWORK_ERRORS = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE',
  'ECONNABORTED', 'EADDRNOTAVAIL', 'ENETDOWN',
]);

const seconds = (ms) => Math.round(ms / 100) / 10;
const permanent = (message) => new MailError(message, { temporary: false });
const temporary = (message) => new MailError(message, { temporary: true });

// ---------- Meldingen (RFC 5322 + MIME) ----------
//
// Resultatet er alltid 7-bits ASCII med CRLF og korte linjer: hodefelt med æøå blir
// kodede ord (RFC 2047), og innholdet base64. Da trengs verken 8BITMIME eller SMTPUTF8,
// og meldingen går uendret gjennom enhver tjener.

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Dato slik e-post krever den: alltid UTC, alltid engelsk, uansett maskinens språk. */
export function formatDate(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  return (
    `${DAYS[d.getUTCDay()]}, ${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ` +
    `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000`
  );
}

/** Tekst → kodede ord (RFC 2047, base64), delt mellom hele tegn. */
function encodedWords(text) {
  const words = [];
  let chunk = '';
  let bytes = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > WORD_BYTES) {
      words.push(chunk);
      chunk = '';
      bytes = 0;
    }
    chunk += char;
    bytes += size;
  }
  if (chunk) words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word, 'utf8').toString('base64')}?=`);
}

/** Setter ord sammen til linjer på høyst 76 tegn. Fortsettelseslinjer begynner med mellomrom. */
function fold(name, words) {
  const first = `${name}:`;
  const lines = [];
  let line = first;
  for (const word of words) {
    if (line !== first && line.length + 1 + word.length > LINE_WIDTH) {
      lines.push(line);
      line = ` ${word}`;
    } else {
      line += ` ${word}`;
    }
  }
  lines.push(line);
  return lines.join(CRLF);
}

const isPrintableAscii = (value) => /^[\x20-\x7e]*$/.test(value);

/** Et hodefelt med fri tekst (emnet). */
function textHeader(name, value) {
  // Ren ASCII med enkle mellomrom kan stå som den er. «=?» kodes alltid, så tekst som
  // ligner et kodet ord vises slik den ble skrevet og ikke tolkes av e-postprogrammet.
  if (/^[\x21-\x7e]+( [\x21-\x7e]+)*$/.test(value) && !value.includes('=?')) {
    const folded = fold(name, value.split(' '));
    // Et langt ord uten mellomrom kan ikke brytes pent. Da kodes heller hele teksten.
    if (folded.split(CRLF).every((line) => line.length <= LINE_WIDTH)) return folded;
  }
  return fold(name, encodedWords(value));
}

/** «Navn <adresse>» til From-feltet. */
function senderHeader({ name, address }) {
  if (!name) return `From: ${address}`;
  // Et kort ASCII-navn står i anførselstegn (da kan komma og punktum ikke misforstås).
  // Alt annet kodes, så navnet aldri kan tolkes som en adresse til.
  const quotable = isPrintableAscii(name) && !name.includes('=?') && name.length <= 60;
  const phrase = quotable ? [`"${name.replace(/["\\]/g, '\\$&')}"`] : encodedWords(name);
  return fold('From', [...phrase, `<${address}>`]);
}

/** Innholdet som base64 i linjer på 76 tegn. Linjeskift i teksten blir CRLF, slik MIME krever. */
function base64Body(content) {
  const canonical = content.replace(/\r\n|\r|\n/g, CRLF);
  return (Buffer.from(canonical, 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join(CRLF);
}

// Nåløyet for hodefelt: hver linje er synlig ASCII, og en fortsettelseslinje begynner med
// ett mellomrom fulgt av et synlig tegn. Et linjeskift som ikke er vår egen bryting,
// slipper aldri gjennom – og dermed heller ikke et ekstra hodefelt.
function assertHeader(field) {
  const [first, ...rest] = field.split(CRLF);
  const ok = /^[A-Za-z][A-Za-z-]*: ?[\x20-\x7e]*$/.test(first) && rest.every((line) => /^ [\x21-\x7e][\x20-\x7e]*$/.test(line));
  if (!ok || field.split(CRLF).some((line) => line.length > MAX_TEXT_LINE)) {
    throw permanent('E-posten ble ikke sendt: et hodefelt inneholder linjeskift, kontrolltegn eller er for langt.');
  }
  return field;
}

/**
 * Bygger hele e-posten som tekst, klar for DATA.
 * @param {object} mail
 * @param {{ name: string, address: string }} mail.sender fra parseSender()
 * @param {string} mail.to normalisert mottakeradresse
 * @param {string} mail.subject
 * @param {string} mail.text
 * @param {string} [mail.html]
 * @param {number} mail.date ms siden 1970
 * @param {string} mail.messageId uten klammer
 * @returns {string} hodefelt og innhold, 7-bits ASCII med CRLF
 */
export function buildMessage({ sender, to, subject, text, html, date, messageId }) {
  // Kontrolleres her også, selv om leverandøren allerede har gjort det: det som settes
  // inn i hodefeltene skal være trygt uansett hvem som bygger meldingen.
  const isAddress = (value) => {
    const parsed = parseEmail(value);
    return parsed.ok && parsed.email === value;
  };
  if (!isAddress(sender?.address) || !isAddress(to)) {
    throw permanent('E-posten ble ikke sendt: avsender og mottaker må være rene e-postadresser.');
  }
  if (typeof subject !== 'string' || hasControlChars(subject) || hasControlChars(sender.name ?? '')) {
    throw permanent('E-posten ble ikke sendt: emnet eller avsendernavnet inneholder linjeskift eller kontrolltegn.');
  }
  if (!/^[A-Za-z0-9._+-]{1,100}@[a-z0-9.-]{1,253}$/.test(messageId)) throw permanent('E-posten ble ikke sendt: Message-ID har ugyldig form.');
  const headers = [
    `Date: ${formatDate(date)}`,
    senderHeader(sender),
    `To: ${to}`,
    textHeader('Subject', subject),
    `Message-ID: <${messageId}>`,
    'MIME-Version: 1.0',
    // Sier fra til fraværsmeldinger og andre automater at de ikke skal svare (RFC 3834).
    'Auto-Submitted: auto-generated',
  ];
  const part = (type, content) =>
    [`Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', base64Body(content)].join(CRLF);

  let rest;
  if (html === undefined) {
    const [contentType, encoding, ...body] = part('text/plain', text).split(CRLF);
    headers.push(contentType, encoding);
    rest = body;
  } else {
    // «=_» finnes ikke i base64, så skillet kan aldri dukke opp i innholdet.
    const boundary = `=_minnebok_${randomBytes(12).toString('hex')}`;
    headers.push(`Content-Type: multipart/alternative;${CRLF} boundary="${boundary}"`);
    // Sist = foretrukket (RFC 2046 5.1.4): programmer som kan vise HTML, velger den.
    rest = ['', `--${boundary}`, part('text/plain', text), `--${boundary}`, part('text/html', html), `--${boundary}--`];
  }
  return [...headers.map(assertHeader), ...rest].join(CRLF) + CRLF;
}

/**
 * Gjør meldingen klar for DATA: bare CRLF som linjeskift, punktum først på en linje
 * dobles, og sluttmerket legges til. Etter dette finnes «CRLF . CRLF» bare helt til
 * slutt, uansett hva innholdet var – og det finnes ingen enslige CR eller LF som en
 * slepphendt tjener kunne tolket som linjeskift («SMTP smuggling»).
 * @param {string} message hele meldingen, 7-bits ASCII
 * @returns {Buffer}
 */
export function encodeData(message) {
  if (typeof message !== 'string' || /[^\x01-\x7f]/.test(message)) {
    throw permanent('E-posten ble ikke sendt: meldingen må være ren 7-bits ASCII.');
  }
  const lines = message.split(/\r\n|\r|\n/);
  // Meldingen slutter med nøyaktig ett linjeskift før sluttmerket.
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  if (lines.some((line) => line.length > MAX_TEXT_LINE)) {
    throw permanent(`E-posten ble ikke sendt: meldingen har en linje på over ${MAX_TEXT_LINE} tegn.`);
  }
  const stuffed = lines.map((line) => (line.startsWith('.') ? `.${line}` : line));
  return Buffer.from(`${stuffed.join(CRLF)}${CRLF}.${CRLF}`, 'latin1');
}

// ---------- Forbindelsen ----------

/** Tolker funksjonslista fra EHLO: «AUTH PLAIN LOGIN» → Map { 'AUTH' → ['PLAIN', 'LOGIN'] }. */
export function parseCapabilities(lines) {
  const capabilities = new Map();
  // Første linje er tjenerens navn og hilsen, ikke en funksjon.
  for (const line of lines.slice(1)) {
    let [keyword, ...params] = line.trim().split(/\s+/);
    if (!keyword) continue;
    keyword = keyword.toUpperCase();
    // Eldre tjenere skriver «AUTH=PLAIN LOGIN».
    if (keyword.startsWith('AUTH=')) {
      params = [keyword.slice(5), ...params];
      keyword = 'AUTH';
    }
    const previous = capabilities.get(keyword) ?? [];
    capabilities.set(keyword, [...previous, ...params.map((param) => param.toUpperCase())].filter(Boolean));
  }
  return capabilities;
}

function socketError(error) {
  const code = String(error?.code ?? '');
  if (NETWORK_ERRORS.has(code)) return temporary(`SMTP: fikk ikke kontakt med tjeneren (${code}).`);
  // Resten er sertifikat- og TLS-feil. De går ikke over av seg selv, og vi sender ikke uten.
  const hint =
    code === 'ERR_SSL_WRONG_VERSION_NUMBER'
      ? ' Tjeneren snakker ikke TLS på denne porten: bruk SMTP_SECURE=false med port 587, eller true med port 465.'
      : '';
  return permanent(`SMTP: forbindelsen kunne ikke krypteres trygt (${safeText(code || error?.message, [], 120)}).${hint}`);
}

/** Leser tjenerens svar linje for linje, setter flerlinjede svar sammen, og passer tida. */
class Channel {
  #socket = null;
  #pending = Buffer.alloc(0);
  #partial = [];
  #replies = [];
  #waiter = null;
  #failure = null;
  /** Er forbindelsen kryptert? */
  secure = false;

  #onData = (chunk) => {
    this.#pending = this.#pending.length ? Buffer.concat([this.#pending, chunk]) : chunk;
    while (!this.#failure) {
      const end = this.#pending.indexOf(0x0a);
      if (end === -1 ? this.#pending.length > MAX_REPLY_LINE : end > MAX_REPLY_LINE) {
        return void this.fail(this.#notSmtp('svarlinja er for lang'));
      }
      if (end === -1) return;
      const line = this.#pending.subarray(0, end).toString('utf8').replace(/\r$/, '');
      this.#pending = this.#pending.subarray(end + 1);
      const match = /^([2-5]\d\d)(?:([ -])(.*))?$/s.exec(line);
      if (!match) return void this.fail(this.#notSmtp('svaret er ikke SMTP'));
      const code = Number(match[1]);
      if (this.#partial.length && this.#partial[0].code !== code) return void this.fail(this.#notSmtp('svaret blander flere koder'));
      this.#partial.push({ code, text: match[3] ?? '' });
      if (match[2] === '-') {
        if (this.#partial.length >= MAX_REPLY_LINES) return void this.fail(this.#notSmtp('svaret har for mange linjer'));
        continue;
      }
      const reply = { code, lines: this.#partial.map((part) => part.text) };
      this.#partial = [];
      const waiter = this.#waiter;
      if (waiter) {
        this.#waiter = null;
        clearTimeout(waiter.timer);
        waiter.resolve(reply);
      } else {
        this.#replies.push(reply);
      }
    }
  };

  #onError = (error) => this.fail(socketError(error));

  #onClose = () => this.fail(temporary('SMTP: tjeneren brøt forbindelsen.'));

  #notSmtp(what) {
    return permanent(`SMTP: ${what}. Er SMTP_HOST og SMTP_PORT riktige?`);
  }

  attach(socket, secure) {
    this.#socket = socket;
    this.secure = secure;
    socket.on('data', this.#onData);
    socket.on('error', this.#onError);
    socket.on('close', this.#onClose);
  }

  /** Slipper taket i forbindelsen (før den pakkes inn i TLS) og gir den tilbake. */
  detach() {
    const socket = this.#socket;
    socket.off('data', this.#onData);
    socket.off('error', this.#onError);
    socket.off('close', this.#onClose);
    this.#socket = null;
    return socket;
  }

  /** Har tjeneren sendt noe vi ikke har bedt om? */
  get unread() {
    return this.#pending.length > 0 || this.#partial.length > 0 || this.#replies.length > 0;
  }

  /** Gjør forbindelsen ubrukelig: den som venter får feilen, og alle senere kall også. */
  fail(error) {
    this.#failure ??= error;
    const waiter = this.#waiter;
    this.#waiter = null;
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.reject(this.#failure);
    }
    this.close();
  }

  /** Neste hele svar: { code, lines }. */
  read(timeoutMs) {
    if (this.#replies.length) return Promise.resolve(this.#replies.shift());
    if (this.#failure) return Promise.reject(this.#failure);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(temporary(`SMTP: tjeneren svarte ikke innen ${seconds(timeoutMs)} s.`)), timeoutMs);
      this.#waiter = { resolve, reject, timer };
    });
  }

  write(data) {
    if (this.#failure) throw this.#failure;
    this.#socket.write(data);
  }

  /** Stenger forbindelsen. Med `farewell` sendes den først, uten å vente på svar. */
  close(farewell) {
    const socket = this.#socket;
    if (!socket || socket.destroyed) return;
    socket.off('close', this.#onClose);
    // En feil som kommer etter at vi har gitt opp, skal ikke velte prosessen.
    socket.on('error', () => {});
    if (!farewell) return void socket.destroy();
    socket.end(farewell, () => socket.destroy());
    // Skulle skrivingen aldri bli ferdig, ryddes det likevel.
    setTimeout(() => socket.destroy(), 1000).unref();
  }
}

function connect(options, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(options);
    const giveUp = (error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    const onError = (error) => giveUp(socketError(error));
    const timer = setTimeout(() => {
      giveUp(temporary(`SMTP: fikk ikke kontakt med tjeneren innen ${seconds(timeoutMs)} s. Sperrer verten utgående SMTP?`));
    }, timeoutMs);
    // En feil uten lytter velter hele prosessen. Denne står derfor alltid på.
    socket.on('error', () => {});
    socket.once('error', onError);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.off('error', onError);
      socket.setNoDelay(true);
      resolve(socket);
    });
  });
}

/** Pakker forbindelsen inn i TLS, og kontrollerer sertifikatet mot navnet vi koblet til. */
function encrypt(socket, host, tlsOptions, timeoutMs) {
  return new Promise((resolve, reject) => {
    let secure;
    try {
      secure = tls.connect({
        ...tlsOptions,
        socket,
        // Navnet sertifikatet kontrolleres mot. En IP-adresse kan ikke sendes som tjenernavn (SNI).
        host,
        servername: net.isIP(host) ? undefined : host,
        minVersion: 'TLSv1.2',
        // Står sist og kan ikke overstyres: et sertifikat vi ikke kan kontrollere – eller som
        // er utstedt til en annen – er ingen kryptering å stole på.
        rejectUnauthorized: true,
        checkServerIdentity: tls.checkServerIdentity,
      });
    } catch (error) {
      socket.destroy();
      reject(socketError(error));
      return;
    }
    const giveUp = (error) => {
      clearTimeout(timer);
      secure.off('close', onClose);
      secure.destroy();
      socket.destroy();
      reject(error);
    };
    const onError = (error) => giveUp(socketError(error));
    const onClose = () => giveUp(temporary('SMTP: tjeneren brøt forbindelsen mens krypteringen ble satt opp.'));
    const timer = setTimeout(() => giveUp(temporary(`SMTP: krypteringen ble ikke satt opp innen ${seconds(timeoutMs)} s.`)), timeoutMs);
    secure.on('error', () => {});
    secure.once('error', onError);
    secure.once('close', onClose);
    secure.once('secureConnect', () => {
      clearTimeout(timer);
      secure.off('error', onError);
      secure.off('close', onClose);
      resolve(secure);
    });
  });
}

/**
 * En hel samtale: kobler til, krypterer, hilser, logger inn, lar `work` gjøre sitt, og
 * sier ha det. Kaster MailError uansett hva som går galt.
 * @param {object} settings fra createSmtpProvider()
 * @param {(session: { command: Function, deliver: Function }) => Promise<any>} work
 * @param {(text: string) => string} scrub fjerner hemmeligheter og adresser fra tjenerens svar
 */
async function converse(settings, work, scrub) {
  const { host, port, secure, user, password, clientName, timeoutMs, tlsOptions, lookup } = settings;
  const local = LOCAL_HOSTS.has(host);
  const channel = new Channel();
  // Sant når tjeneren har svart og venter på neste kommando: da kan vi si pent ha det
  // også når vi gir opp.
  let idle = false;
  // Et tak for hele samtalen, så en tjener som svarer akkurat tidsnok hver gang ikke kan
  // holde oss i minutter.
  const deadline = setTimeout(() => {
    channel.fail(temporary(`SMTP: samtalen tok mer enn ${seconds(timeoutMs * 4)} s og ble avbrutt.`));
  }, timeoutMs * 4);

  const refusal = (what, reply) =>
    new MailError(`SMTP: ${what} (${scrub(`${reply.code} ${reply.lines.join(' ')}`)}).`, {
      temporary: reply.code >= 400 && reply.code <= 499,
    });

  /** Venter på et svar. `expected` er første siffer; alt annet blir en feil. */
  async function expect(expected, what, wait = timeoutMs) {
    const reply = await channel.read(wait);
    idle = true;
    if (Math.floor(reply.code / 100) !== expected) throw refusal(what, reply);
    return reply;
  }

  /** Nåløyet alle kommandoer går gjennom: synlig ASCII på én linje, og ingenting annet. */
  function send(line, max = MAX_COMMAND) {
    if (typeof line !== 'string' || /[^\x20-\x7e]/.test(line) || line.length > max) {
      throw permanent('SMTP: nekter å sende en kommando med linjeskift, kontrolltegn eller ugyldig lengde.');
    }
    // Vi sender én kommando og venter på ett svar. Har tjeneren sagt noe i mellomtiden,
    // henger ikke svarene lenger sammen med spørsmålene, og vi stoler ikke på resten.
    if (channel.unread) {
      idle = false;
      throw temporary('SMTP: tjeneren sendte noe vi ikke ba om, og samtalen ble avbrutt.');
    }
    idle = false;
    channel.write(`${line}${CRLF}`);
  }

  async function command(line, expected, what, max) {
    send(line, max);
    return expect(expected, what);
  }

  async function hello() {
    const reply = await command(`EHLO ${clientName}`, 2, 'tjeneren avviste EHLO');
    return parseCapabilities(reply.lines);
  }

  // Siste skanse foran alt som er hemmelig eller privat: uansett hvordan vi kom hit, går
  // verken passord eller e-post ut på en ukryptert linje til en annen maskin.
  function assertPrivate(what) {
    if (!channel.secure && !local) throw permanent(`SMTP: nekter å ${what} uten kryptering.`);
  }

  async function authenticate(capabilities) {
    if (!user) return;
    assertPrivate('logge inn');
    const offered = capabilities.get('AUTH') ?? [];
    const b64 = (value) => Buffer.from(value, 'utf8').toString('base64');
    const denied = 'innloggingen ble avvist – kontroller SMTP_USER og SMTP_PASSWORD';
    if (offered.includes('PLAIN')) {
      const token = b64(`\0${user}\0${password}`);
      if (`AUTH PLAIN ${token}`.length <= MAX_COMMAND) {
        await command(`AUTH PLAIN ${token}`, 2, denied);
      } else {
        // For langt for én kommandolinje (RFC 4954 4): be om lov først, send så svaret alene.
        await command('AUTH PLAIN', 3, denied);
        await command(token, 2, denied, MAX_AUTH_LINE);
      }
    } else if (offered.includes('LOGIN')) {
      await command('AUTH LOGIN', 3, denied);
      await command(b64(user), 3, denied, MAX_AUTH_LINE);
      await command(b64(password), 2, denied, MAX_AUTH_LINE);
    } else {
      const list = offered.length ? safeText(offered.join(', '), [], 100) : 'ingen';
      throw permanent(`SMTP: tjeneren tilbyr ingen innlogging vi støtter (PLAIN eller LOGIN). Den tilbyr: ${list}.`);
    }
  }

  /** Sender innholdet etter DATA og venter på kvitteringen. */
  async function deliver(payload) {
    assertPrivate('sende e-post');
    idle = false;
    channel.write(payload);
    return expect(2, 'tjeneren avviste innholdet');
  }

  try {
    let socket = await connect({ host, port, ...(lookup ? { lookup } : {}) }, timeoutMs);
    if (secure) socket = await encrypt(socket, host, tlsOptions, timeoutMs);
    channel.attach(socket, secure);
    await expect(2, 'tjeneren tok ikke imot forbindelsen');
    let capabilities = await hello();

    if (!channel.secure) {
      if (capabilities.has('STARTTLS')) {
        await command('STARTTLS', 2, 'tjeneren ville ikke starte kryptering');
        // Tjeneren venter nå på et TLS-håndtrykk, ikke på en kommando.
        idle = false;
        // Det som kom ukryptert etter svaret, kan være plantet av noen underveis på linja.
        // Det tas ikke med inn i den krypterte samtalen.
        if (channel.unread) throw permanent('SMTP: tjeneren sendte data i klartekst etter STARTTLS, og samtalen ble avbrutt.');
        channel.attach(await encrypt(channel.detach(), host, tlsOptions, timeoutMs), true);
        // Det tjeneren sa før krypteringen, kan ha vært endret underveis: spør på nytt.
        capabilities = await hello();
      } else if (!local) {
        throw permanent(
          'SMTP: tjeneren tilbyr ikke kryptering (STARTTLS), og vi sender verken passord eller e-post i klartekst. ' +
            'Bruk en port med STARTTLS (vanligvis 587), eller SMTP_SECURE=true med port 465.',
        );
      }
    }
    await authenticate(capabilities);
    assertPrivate('sende e-post');
    const result = await work({ command, deliver });

    // E-posten er levert, så feil i avskjeden betyr ingenting.
    try {
      send('QUIT');
      await channel.read(Math.min(timeoutMs, QUIT_TIMEOUT_MS));
    } catch {
      // med vilje
    }
    channel.close();
    return result;
  } catch (error) {
    channel.close(idle ? `QUIT${CRLF}` : undefined);
    if (error instanceof MailError) throw error;
    throw permanent(`SMTP: uventet feil (${scrub(error?.message ?? error)}).`);
  } finally {
    clearTimeout(deadline);
  }
}

/** Bytter ut alt hemmelig (og mottakeradressen) i tekst fra tjeneren før den havner i en feilmelding. */
function scrubber({ user, password }, addresses = []) {
  const b64 = (value) => Buffer.from(value, 'utf8').toString('base64');
  const secrets = password ? [b64(`\0${user}\0${password}`), b64(password), b64(user), password, user] : [];
  const replacements = [...secrets.map((secret) => [secret, '***']), ...addresses.map((address) => [address, maskEmail(address)])];
  return (text) => safeText(text, replacements);
}

/**
 * Sender én ferdig bygget melding.
 * @param {object} settings fra createSmtpProvider()
 * @param {{ from: string, to: string, data: string }} envelope konvoluttadresser
 *   (normaliserte) og hele meldingen fra buildMessage()
 * @returns {Promise<{ response: string }>} tjenerens kvittering, f.eks. «250 2.0.0 Ok: queued as 4F2A»
 */
export async function smtpSend(settings, { from, to, data }) {
  // Kontrolleres her også, selv om den som kaller har gjort det: adressene settes rett
  // inn i kommandoer, og denne funksjonen skal være trygg uansett hvem som bruker den.
  for (const address of [from, to]) {
    const parsed = parseEmail(address);
    if (!parsed.ok || parsed.email !== address) throw permanent('E-posten ble ikke sendt: avsender og mottaker må være rene e-postadresser.');
  }
  const payload = encodeData(data);
  const scrub = scrubber(settings, [to]);
  return converse(
    settings,
    async ({ command, deliver }) => {
      await command(`MAIL FROM:<${from}>`, 2, 'tjeneren avviste avsenderadressen');
      await command(`RCPT TO:<${to}>`, 2, 'tjeneren avviste mottakeren');
      await command('DATA', 3, 'tjeneren ville ikke ta imot e-posten');
      const reply = await deliver(payload);
      return { response: scrub(`${reply.code} ${reply.lines.join(' ')}`) };
    },
    scrub,
  );
}

/** Navnet vi hilser med i EHLO: nettstedets vertsnavn når det er et ordentlig domenenavn. */
export function clientNameFor(hostname) {
  const name = String(hostname ?? '').toLowerCase();
  if (net.isIPv4(name)) return `[${name}]`;
  const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
  return new RegExp(`^(?=.{1,253}$)${label}(?:\\.${label})+$`).test(name) ? name : '[127.0.0.1]';
}

/**
 * @param {{ config: object, clock?: () => number }} services
 * @param {{ tls?: object, lookup?: Function, timeoutMs?: number }} [overrides] for tester:
 *   ekstra TLS-valg (f.eks. { ca }), egen navneoppslagsfunksjon, og kortere ventetid
 */
export function createSmtpProvider({ config, clock = Date.now }, overrides = {}) {
  const { host, port, secure, user, password } = config.mail.smtp;
  if (!host) {
    throw new ConfigError('SMTP_HOST mangler. Med MAIL_PROVIDER=smtp må du oppgi e-posttjeneren, f.eks. SMTP_HOST=smtp.example.no.');
  }
  if (!/^[A-Za-z0-9.:_-]+$/.test(host)) {
    throw new ConfigError(`SMTP_HOST er ikke et gyldig vertsnavn (fikk «${safeText(host, [], 80)}»).`);
  }
  if (Boolean(user) !== Boolean(password)) {
    throw new ConfigError('SMTP_USER og SMTP_PASSWORD må oppgis sammen (eller begge utelates for en tjener uten innlogging).');
  }
  if (/[\u0000-\u001f\u007f]/.test(user + password)) {
    throw new ConfigError('SMTP_USER eller SMTP_PASSWORD inneholder linjeskift eller andre kontrolltegn.');
  }
  const sender = parseSender(config.mail.from);
  // Message-ID skal ende på et vertsnavn. Er nettstedets navn noe annet (f.eks. en
  // IPv6-adresse), brukes et nøytralt navn i stedet.
  const idDomain = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(config.hostname) ? config.hostname : 'localhost';
  const settings = {
    host: host.toLowerCase(),
    port,
    secure,
    user,
    password,
    clientName: clientNameFor(config.hostname),
    timeoutMs: overrides.timeoutMs ?? SMTP_TIMEOUT_MS,
    tlsOptions: overrides.tls ?? {},
    lookup: overrides.lookup,
  };

  return {
    name: 'smtp',
    async send(message) {
      const { to, subject, text, html } = checkMessage(message);
      const date = clock();
      const messageId = `${date.toString(36)}.${randomBytes(12).toString('hex')}@${idDomain}`;
      const data = buildMessage({ sender, to, subject, text, html, date, messageId });
      await smtpSend(settings, { from: sender.address, to, data });
      return { providerId: `<${messageId}>` };
    },
    /** Prøver oppsettet uten å sende noe: kobler til, krypterer, logger inn og går igjen. */
    async verify() {
      await converse(settings, async () => {}, scrubber(settings));
    },
  };
}
