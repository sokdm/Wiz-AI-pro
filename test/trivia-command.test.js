const test = require('node:test');
const assert = require('node:assert/strict');
const { registerTriviaCommand } = require('../services/trivia-command');

test('registers .game through the shared command interface and exposes usable help', async () => {
  const commands = {};
  registerTriviaCommand({
    registerCommand(name, handler, options) {
      commands[name] = { handler, ...options };
    },
    getGroupMetadata: async () => null,
    isAdmin: async () => false
  });

  assert.equal(commands.game.category, 'games');
  const help = await commands.game.handler({}, { key: { remoteJid: '123@s.whatsapp.net' } }, ['help'], {});
  assert.match(help, /\.game trivia/);
  assert.match(help, /\.game join CODE/);
});

test('rejects game creation from a private chat', async () => {
  const commands = {};
  registerTriviaCommand({
    registerCommand(name, handler) { commands[name] = handler; },
    getGroupMetadata: async () => null,
    isAdmin: async () => false
  });
  const result = await commands.game({}, { key: { remoteJid: '123@s.whatsapp.net' } }, ['trivia'], {});
  assert.match(result, /run this game command in the WhatsApp group/i);
});
