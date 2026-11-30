import test from 'node:test';
import assert from 'node:assert/strict';
import { isEmail, maskEmail, normalizeEmail, parseEmail } from '../shared/email.js';
import { ValidationError } from '../shared/validate.js';

test('adresser normaliseres til små bokstaver uten luft', () => {
  assert.equal(normalizeEmail('  Kari.Hansen@Example.NO '), 'kari.hansen@example.no');
  assert.equal(normalizeEmail('ola+minnebok@example.no'), 'ola+minnebok@example.no');
  assert.equal(normalizeEmail("o'brien@example.co.uk"), "o'brien@example.co.uk");
  assert.equal(normalizeEmail('a@b.no'), 'a@b.no');
  assert.equal(normalizeEmail('kari@sub.domene.example.no'), 'kari@sub.domene.example.no');
});

test('punktum og plussmerker tolkes ikke: det er to ulike adresser', () => {
  assert.notEqual(normalizeEmail('kari.hansen@gmail.com'), normalizeEmail('karihansen@gmail.com'));
  assert.notEqual(normalizeEmail('kari+a@gmail.com'), normalizeEmail('kari@gmail.com'));
});

test('domener med æøå gjøres om til formen e-posttjenere bruker', () => {
  assert.equal(normalizeEmail('kari@blåbær.no'), 'kari@xn--blbr-roah.no');
});

test('ugyldige adresser avvises', () => {
  for (const input of [
    '', '   ', 'kari', 'kari@', '@example.no', 'kari@example', 'kari@@example.no', 'kari@ex ample.no',
    'kari hansen@example.no', 'Kari <kari@example.no>', 'kari@example.no, ola@example.no', 'kari@example.no;ola@example.no',
    '.kari@example.no', 'kari.@example.no', 'ka..ri@example.no', 'kari@-example.no', 'kari@example-.no',
    'kari@example..no', 'kari@.example.no', 'kari@example.no.', 'kari@127.0.0.1', 'kari@[127.0.0.1]', 'kari@example.n',
    '"kari"@example.no', 'kari(kommentar)@example.no', 'kåri@example.no', 'kari@example.no\r\nBcc: offer@example.com',
    'kari@example.no\nSubject: hei', 'kari\u0000@example.no', `${'a'.repeat(65)}@example.no`,
    `kari@${'a'.repeat(64)}.no`, `kari@${'a.'.repeat(130)}no`, null, undefined, 42, {}, ['kari@example.no'],
  ]) {
    assert.equal(isEmail(input), false, `skulle avvist: ${JSON.stringify(input)}`);
  }
});

test('normalizeEmail kaster ValidationError med feltnavn og en melding som kan vises', () => {
  assert.throws(() => normalizeEmail('tull'), (error) => error instanceof ValidationError && error.field === 'email');
  assert.throws(() => normalizeEmail('tull', 'invite.email'), (error) => error.field === 'invite.email');
  assert.equal(parseEmail('').message, 'Skriv inn e-postadressen din.');
  assert.equal(parseEmail('tull').message, 'E-postadressen ser ikke riktig ut.');
});

test('maskEmail viser nok til å kjenne igjen, ikke nok til å skrive til', () => {
  assert.equal(maskEmail('kari.hansen@example.no'), 'ka•••@example.no');
  assert.equal(maskEmail('k@example.no'), 'k•••@example.no');
  assert.equal(maskEmail('tull'), '•••');
  assert.equal(maskEmail(undefined), '•••');
});
