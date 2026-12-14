const test = require('node:test');
const assert = require('node:assert/strict');
const { identityHash, normalizeIdentity, cleanDisplayName, calculatePoints } = require('../services/trivia-engine');

test('player identity hashes normalize WhatsApp device suffixes without exposing the JID', () => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-with-sufficient-length';
  try {
    const first = identityHash('12345:8@s.whatsapp.net');
    assert.equal(normalizeIdentity('12345:8@s.whatsapp.net'), '12345@s.whatsapp.net');
    assert.equal(first, identityHash('12345@s.whatsapp.net'));
    assert.notEqual(first, identityHash('67890@s.whatsapp.net'));
    assert.doesNotMatch(first, /12345/);
  } finally {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

test('display names remove control characters and enforce the visible-name limit', () => {
  assert.equal(cleanDisplayName('  Wiz\u0000Player  '), 'WizPlayer');
  assert.equal(cleanDisplayName('x'.repeat(30)).length, 24);
  assert.equal(cleanDisplayName('\u0000'), 'Player');
});

test('server scoring awards speed bonus only for correct answers', () => {
  const deadline = new Date('2026-01-01T00:00:20.000Z');
  assert.equal(calculatePoints(true, new Date('2026-01-01T00:00:00.000Z'), deadline, 20), 1400);
  assert.equal(calculatePoints(true, new Date('2026-01-01T00:00:15.000Z'), deadline, 20), 1100);
  assert.equal(calculatePoints(true, deadline, deadline, 20), 1000);
  assert.equal(calculatePoints(false, new Date('2026-01-01T00:00:00.000Z'), deadline, 20), 0);
});
