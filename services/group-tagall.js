const TAG_EMOJIS = Object.freeze([
  '🧬', '🔥', '⚡', '🌟', '💎', '👑', '🚀', '🎯', '🌈', '🦋',
  '🐉', '🌸', '🍀', '💫', '🎭', '🎀', '🪐', '🌺', '🦅', '🐺',
  '🧿', '💜', '💙', '❤️', '🩵', '🖤', '🌙', '☀️', '🍁', '🌻',
  '🦄', '🐬', '🧸', '🎵', '🏆', '🔱', '🌊', '❄️', '🪽', '🪄',
  '🧡', '💚', '🩷', '🌿', '🌼', '🪷', '🦚', '🐝', '🪻', '✨'
]);

const MAX_MENTIONS_PER_MESSAGE = 100;
const MAX_MESSAGE_LENGTH = 3500;
const RECENT_EMOJI_HISTORY = 5;
const recentEmojisByGroup = new Map();

function chooseTagEmoji(groupJid, random = Math.random) {
  const recent = recentEmojisByGroup.get(groupJid) || [];
  const choices = TAG_EMOJIS.filter(emoji => !recent.includes(emoji));
  const available = choices.length ? choices : TAG_EMOJIS.filter(emoji => emoji !== recent[recent.length - 1]);
  const index = Math.min(available.length - 1, Math.max(0, Math.floor(random() * available.length)));
  const emoji = available[index];
  const updated = [...recent, emoji].slice(-RECENT_EMOJI_HISTORY);
  recentEmojisByGroup.set(groupJid, updated);

  if (recentEmojisByGroup.size > 2000) {
    recentEmojisByGroup.delete(recentEmojisByGroup.keys().next().value);
  }
  return emoji;
}

function participantJid(participant) {
  const jid = typeof participant === 'string' ? participant : participant?.id;
  return typeof jid === 'string' && jid.includes('@') ? jid : null;
}

function buildMentionBatches(participants, intro, emoji, limits = {}) {
  const maxMentions = limits.maxMentions || MAX_MENTIONS_PER_MESSAGE;
  const maxChars = limits.maxChars || MAX_MESSAGE_LENGTH;
  const uniqueJids = Array.from(new Set(participants.map(participantJid).filter(Boolean)));
  const header = String(intro || '📢 Attention everyone!').trim().slice(0, Math.max(0, maxChars - 80));
  const batches = [];
  let text = `${header}\n\n`;
  let mentions = [];

  for (const jid of uniqueJids) {
    const userId = jid.split('@')[0].split(':')[0];
    const line = `${emoji} @${userId}\n`;
    if (mentions.length && (mentions.length >= maxMentions || text.length + line.length > maxChars)) {
      batches.push({ text: text.trimEnd(), mentions });
      text = `${header}\n\n`;
      mentions = [];
    }

    text += line;
    mentions.push(jid);
  }

  if (mentions.length) batches.push({ text: text.trimEnd(), mentions });
  return batches;
}

async function sendGroupTagall(sock, msg, participants, intro) {
  const groupJid = msg.key.remoteJid;
  const uniqueJids = Array.from(new Set(participants.map(participantJid).filter(Boolean)));
  if (!uniqueJids.length) return { sent: 0, batches: 0 };

  const emoji = chooseTagEmoji(groupJid);
  const batches = buildMentionBatches(uniqueJids, intro, emoji);
  let sent = 0;

  for (let index = 0; index < batches.length; index += 1) {
    try {
      await sock.sendMessage(groupJid, {
        text: batches[index].text,
        mentions: batches[index].mentions
      }, { quoted: msg });
      sent += batches[index].mentions.length;
    } catch (error) {
      const progress = sent ? ` after mentioning ${sent} member(s)` : '';
      throw new Error(`Tagall stopped${progress}: ${error.message}`);
    }
  }

  return { sent, batches: batches.length, emoji };
}

module.exports = {
  TAG_EMOJIS,
  chooseTagEmoji,
  buildMentionBatches,
  sendGroupTagall
};
