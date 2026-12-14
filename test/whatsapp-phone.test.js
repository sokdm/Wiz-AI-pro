const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeWhatsAppPhoneNumber,
  resolveWelcomeJid
} = require('../services/whatsapp-phone');

test('phone normalization used for pairing also handles local Nigerian numbers', () => {
  assert.equal(normalizeWhatsAppPhoneNumber('0916 136 2673'), '2349161362673');
  assert.equal(normalizeWhatsAppPhoneNumber('+234 916 136 2673'), '2349161362673');
});

test('welcome message prefers the connected WhatsApp identity and strips device suffix', () => {
  assert.equal(
    resolveWelcomeJid('2349161362673:12@s.whatsapp.net', '09161362673'),
    '2349161362673@s.whatsapp.net'
  );
});

test('welcome message fallback uses the same canonical phone as pairing', () => {
  assert.equal(
    resolveWelcomeJid(undefined, '09161362673'),
    '2349161362673@s.whatsapp.net'
  );
  assert.equal(resolveWelcomeJid(undefined, ''), null);
});
