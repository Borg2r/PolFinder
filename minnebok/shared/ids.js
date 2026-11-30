// ID-er lages både i nettleseren og på tjeneren. Minner, bilder og bøker får ID-en sin
// i nettleseren: da kan en lagring som ble avbrutt av dårlig dekning sendes på nytt
// uten at det blir to av samme minne.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function newId() {
  // randomUUID finnes bare på HTTPS og localhost. Reserven dekker testing over vanlig
  // HTTP på hjemmenettet, og bruker den samme tilfeldighetskilden.
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (n) => n.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
