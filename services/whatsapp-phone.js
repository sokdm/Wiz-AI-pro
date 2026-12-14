const { jidNormalizedUser } = require('@whiskeysockets/baileys');

function normalizeWhatsAppPhoneNumber(phoneNumber) {
  let digits = String(phoneNumber || '').replace(/\D/g, '');
  if (digits.startsWith('0')) digits = digits.slice(1);
  if (!digits.startsWith('234') && digits.length === 10) digits = `234${digits}`;
  return digits;
}

function resolveWelcomeJid(connectedUserJid, phoneNumber) {
  if (typeof connectedUserJid === 'string' && connectedUserJid.includes('@')) {
    const normalizedJid = jidNormalizedUser(connectedUserJid);
    if (normalizedJid.includes('@')) return normalizedJid;
  }

  const phone = normalizeWhatsAppPhoneNumber(phoneNumber);
  return phone.length >= 10 ? `${phone}@s.whatsapp.net` : null;
}

module.exports = {
  normalizeWhatsAppPhoneNumber,
  resolveWelcomeJid
};
