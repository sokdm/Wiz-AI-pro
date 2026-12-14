const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TAG_EMOJIS,
  chooseTagEmoji,
  buildMentionBatches,
  sendGroupTagall
} = require('../services/group-tagall');
const {
  commandSucceeded,
  getCommandReaction,
  reactToSuccessfulCommand
} = require('../services/command-reactions');
const { buildCommandMenu, buildCommandHelp } = require('../services/command-menu');

test('tag emoji changes between consecutive runs in the same group', () => {
  const groupJid = `test-${Date.now()}@g.us`;
  const selected = Array.from({ length: 6 }, () => chooseTagEmoji(groupJid, () => 0));

  assert.ok(TAG_EMOJIS.length >= 40);
  assert.equal(new Set(selected).size, selected.length);
});

test('mention batches de-duplicate members and respect mention and text limits', () => {
  const participants = [
    { id: '111@s.whatsapp.net' },
    { id: '222@s.whatsapp.net' },
    { id: '111@s.whatsapp.net' },
    { id: '333@s.whatsapp.net' }
  ];
  const batches = buildMentionBatches(participants, 'Hello group', '🔥', {
    maxMentions: 2,
    maxChars: 100
  });

  assert.equal(batches.length, 2);
  assert.deepEqual(batches.map(batch => batch.mentions.length), [2, 1]);
  assert.ok(batches.every(batch => batch.text.length <= 100));
  assert.deepEqual(batches.flatMap(batch => batch.mentions), [
    '111@s.whatsapp.net',
    '222@s.whatsapp.net',
    '333@s.whatsapp.net'
  ]);
});

test('tagall sends WhatsApp mention metadata for each unique member', async () => {
  const messages = [];
  const msg = { key: { remoteJid: `send-${Date.now()}@g.us`, id: 'tagall-1' } };
  const participants = [
    { id: '111@s.whatsapp.net' },
    { id: '222@s.whatsapp.net' },
    { id: '111@s.whatsapp.net' }
  ];
  const sock = {
    async sendMessage(jid, content, options) {
      messages.push({ jid, content, options });
    }
  };

  const result = await sendGroupTagall(sock, msg, participants, 'Hello');

  assert.equal(result.sent, 2);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].content.mentions, [
    '111@s.whatsapp.net',
    '222@s.whatsapp.net'
  ]);
  const mentionedLines = messages[0].content.text.split('\n').slice(2);
  const emojis = mentionedLines.map(line => line.split(' ')[0]);
  assert.ok(TAG_EMOJIS.includes(emojis[0]));
  assert.ok(emojis.every(emoji => emoji === emojis[0]));
  assert.equal(messages[0].options.quoted, msg);
});

test('command reactions reject failures, disabled preferences and duplicate messages', async () => {
  const reactions = [];
  const sock = {
    async sendMessage(jid, content) {
      reactions.push({ jid, content });
    }
  };
  const logger = { error() {} };
  const command = { category: 'utility' };
  const failedMsg = { key: { remoteJid: 'chat@s.whatsapp.net', id: 'failed-1' } };
  const disabledMsg = { key: { remoteJid: 'chat@s.whatsapp.net', id: 'disabled-1' } };
  const successfulMsg = { key: { remoteJid: 'chat@s.whatsapp.net', id: 'success-1' } };

  assert.equal(commandSucceeded('❌ Request failed.'), false);
  assert.equal(reactToSuccessfulCommand(sock, failedMsg, {}, 'ping', '❌ Failed.', command, logger), false);
  assert.equal(reactToSuccessfulCommand(
    sock,
    disabledMsg,
    { botSettings: { commandReactionsEnabled: false } },
    'ping',
    null,
    command,
    logger
  ), false);
  assert.equal(reactToSuccessfulCommand(sock, successfulMsg, {}, 'ping', null, command, logger), true);
  assert.equal(reactToSuccessfulCommand(sock, successfulMsg, {}, 'ping', null, command, logger), false);

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reactions.length, 1);
  assert.deepEqual(reactions[0].content.react, {
    text: '🏓',
    key: successfulMsg.key
  });
});

test('reaction transport failures are logged without escaping command dispatch', async () => {
  const logged = [];
  const sock = {
    async sendMessage() {
      throw new Error('transport unavailable');
    }
  };
  const msg = { key: { remoteJid: 'chat@s.whatsapp.net', id: 'transport-failure-1' } };
  const logger = { error(message) { logged.push(message); } };

  assert.equal(reactToSuccessfulCommand(sock, msg, {}, 'ping', null, { category: 'utility' }, logger), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(logged.length, 1);
  assert.match(logged[0], /Reaction failed/);
});

test('command reaction mapping covers explicit and category-based commands', () => {
  assert.equal(getCommandReaction('tagall', { category: 'group' }), '🔥');
  assert.equal(getCommandReaction('newGroupCommand', { category: 'group' }), '👥');
  assert.equal(getCommandReaction('newCommand', {}), '✨');
});

test('menu reflects active public commands and labels restricted commands', () => {
  const commands = {
    ping: { category: 'utility' },
    tagall: { category: 'group', adminOnly: true },
    secret: { category: 'owner', public: false },
    reset: { category: 'owner', ownerOnly: true }
  };
  const menu = buildCommandMenu(commands);

  assert.match(menu, /\.ping/);
  assert.match(menu, /\.tagall 🛡️/);
  assert.match(menu, /\.reset 🔐/);
  assert.doesNotMatch(menu, /\.secret/);
  assert.match(buildCommandHelp(commands, 'tagall'), /Group admins only/);
  assert.match(buildCommandHelp(commands, 'secret'), /not available/);
});

test('command reactions default to enabled for new user settings', () => {
  const User = require('../models/User');
  assert.equal(User.schema.path('botSettings.commandReactionsEnabled').defaultValue, true);
});
