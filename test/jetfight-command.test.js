const test = require('node:test');
const assert = require('node:assert/strict');
const { registerTriviaCommand } = require('../services/trivia-command');

function registerGame() {
  const commands = {};
  registerTriviaCommand({
    registerCommand(name, handler, options) {
      commands[name] = { handler, ...options };
    },
    getGroupMetadata: async () => null,
    isAdmin: async () => false
  });
  return commands.game.handler;
}

test('namespaced Jetfight help is available without changing Trivia command syntax', async () => {
  const game = registerGame();
  const context = { key: { remoteJid: 'user@s.whatsapp.net' } };
  const help = await game({}, context, ['jetfight', 'help'], {});
  assert.match(help, /\.game jetfight join ROOM_CODE/);
  assert.match(help, /12 players/);

  const triviaHelp = await game({}, context, ['help'], {});
  assert.match(triviaHelp, /\.game join CODE/);
  assert.match(triviaHelp, /\.game jetfight help/);
  assert.match(triviaHelp, /\.game snooker help/);

  const snookerHelp = await game({}, context, ['snooker', 'help'], {});
  assert.match(snookerHelp, /\.game snooker join CODE/);
  assert.match(snookerHelp, /\.game snooker watch CODE/);
  assert.match(snookerHelp, /\.game snooker stop/);
});

test('Jetfight room actions still require a WhatsApp group', async () => {
  const game = registerGame();
  const result = await game(
    {},
    { key: { remoteJid: 'user@s.whatsapp.net' } },
    ['jetfight', 'status'],
    {}
  );
  assert.match(result, /WhatsApp group/i);
});
