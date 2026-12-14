const crypto = require('crypto');

function requireSecret() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
    throw new Error('JWT_SECRET must be configured with at least 16 characters for game access.');
  }
  return process.env.JWT_SECRET;
}

function normalizeIdentity(jid) {
  if (typeof jid !== 'string' || !jid.includes('@')) {
    throw new Error('Could not verify the WhatsApp participant identity.');
  }
  const [user, server] = jid.trim().split('@');
  return `${user.split(':')[0]}@${server}`.toLowerCase();
}

function identityHash(jid) {
  return crypto.createHmac('sha256', requireSecret())
    // Keep Trivia's existing namespace so both games resolve to the same profile.
    .update(`trivia-player:${normalizeIdentity(jid)}`)
    .digest('hex');
}

function cleanDisplayName(value) {
  const name = typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24)
    : '';
  return name || 'Player';
}

module.exports = { normalizeIdentity, identityHash, cleanDisplayName };
