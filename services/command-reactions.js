const COMMAND_REACTIONS = Object.freeze({
  tagall: '🔥',
  everyone: '🔥',
  hidetag: '👀',
  kick: '🛡️',
  add: '➕',
  promote: '👑',
  demote: '⬇️',
  groupinfo: 'ℹ️',
  antilink: '🔒',
  warn: '⚠️',
  ban: '🚫',
  ai: '🧠',
  gpt: '🤖',
  imagine: '🎨',
  animate: '🎬',
  translate: '🌍',
  summarize: '📚',
  ocr: '🔍',
  tts: '🔊',
  balance: '💰',
  daily: '🎁',
  transfer: '💸',
  slot: '🎰',
  trivia: '🧩',
  tictactoe: '❌',
  rps: '🎮',
  joke: '😂',
  quote: '💬',
  ping: '🏓',
  uptime: '⏱️',
  weather: '🌤️',
  wether: '🌤️',
  crypto: '📈',
  sticker: '🖼️',
  ig: '📸',
  tiktok: '🎵',
  fb: '📘',
  x: '🐦',
  pinterest: '📌',
  play: '🎧',
  broadcast: '📢',
  menu: '📜',
  help: '❓',
  commandreactions: '⚙️'
});

const REACTION_TTL_MS = 15 * 60 * 1000;
const MAX_RECENT_REACTIONS = 5000;
const recentReactions = new Map();
const CATEGORY_REACTIONS = Object.freeze({
  group: '👥',
  moderation: '🛡️',
  ai: '🧠',
  media: '🎨',
  economy: '💰',
  games: '🎮',
  fun: '🎭',
  utility: '⚙️',
  owner: '👑',
  info: 'ℹ️'
});

function commandSucceeded(result) {
  if (typeof result !== 'string') return true;
  return !/(?:^|\n)\s*(?:❌|⛔|🚫|⚠️|error\b)|\b(?:failed|could not|unable to|unavailable|not found|unknown command|usage:)\b/i.test(result.trim());
}

function getCommandReaction(commandName, command = {}) {
  return COMMAND_REACTIONS[commandName] || CATEGORY_REACTIONS[command.category] || '✨';
}

function cleanupRecentReactions(now) {
  for (const [key, timestamp] of recentReactions) {
    if (now - timestamp > REACTION_TTL_MS) recentReactions.delete(key);
  }
  while (recentReactions.size > MAX_RECENT_REACTIONS) {
    recentReactions.delete(recentReactions.keys().next().value);
  }
}

function reactToSuccessfulCommand(sock, msg, user, commandName, result, command = {}, logger = console) {
  if (!command || typeof command !== 'object') return false;
  const emoji = getCommandReaction(commandName, command);
  const messageId = msg?.key?.id;
  const remoteJid = msg?.key?.remoteJid;
  if (!emoji || !messageId || !remoteJid || !commandSucceeded(result)) return false;
  if (user?.botSettings?.commandReactionsEnabled === false) return false;

  const now = Date.now();
  cleanupRecentReactions(now);
  const key = `${remoteJid}:${messageId}`;
  if (recentReactions.has(key)) return false;
  recentReactions.set(key, now);

  Promise.resolve()
    .then(() => sock.sendMessage(remoteJid, {
      react: { text: emoji, key: msg.key }
    }))
    .catch(error => {
      logger.error(`[command-reactions] Reaction failed (${error?.name || 'Error'}).`);
    });

  return true;
}

module.exports = {
  COMMAND_REACTIONS,
  commandSucceeded,
  getCommandReaction,
  reactToSuccessfulCommand
};
