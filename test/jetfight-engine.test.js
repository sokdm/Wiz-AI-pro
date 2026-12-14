const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const JetfightRoom = require('../models/JetfightRoom');
const JetfightInvitation = require('../models/JetfightInvitation');
const JetfightMatch = require('../models/JetfightMatch');
const JetfightPlayerProfile = require('../models/JetfightPlayerProfile');
const TriviaRoom = require('../models/TriviaRoom');
const jetfight = require('../services/jetfight-engine');
const trivia = require('../services/trivia-engine');
const rules = require('../services/jetfight-rules');

test('Jetfight reuses the established WhatsApp player identity hash', () => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'jetfight-test-secret-with-enough-length';
  try {
    assert.equal(
      jetfight.identityHash('23456:7@s.whatsapp.net'),
      trivia.identityHash('23456@s.whatsapp.net')
    );
    assert.equal(jetfight.normalizeIdentity('23456:7@s.whatsapp.net'), '23456@s.whatsapp.net');
  } finally {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

test('Jetfight codes are six characters and omit ambiguous symbols', () => {
  const code = jetfight.generateRoomCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
});

test('room capacity includes invited seats, permits a seat after leaving, and rejects kicked players', () => {
  const players = Array.from({ length: 12 }, (_, index) => ({
    playerId: `player-${index}`,
    kicked: false,
    leftAt: null
  }));
  const room = { maxPlayers: 12, players };

  assert.throws(() => rules.assertCanJoin(room, 'new-player'), /full/i);
  players[11].leftAt = new Date();
  assert.doesNotThrow(() => rules.assertCanJoin(room, 'new-player'));
  players[10].kicked = true;
  assert.throws(() => rules.assertCanJoin(room, 'player-10'), /removed/i);
});

test('only two or more joined, ready pilots can validate a lobby', () => {
  const room = {
    minPlayers: 2,
    players: [
      { playerId: 'host', joinedAt: new Date(), ready: true },
      { playerId: 'guest', joinedAt: new Date(), ready: false },
      { playerId: 'invite-only', joinedAt: null, ready: false }
    ]
  };
  assert.throws(() => rules.assertCanStart(room), /must be ready/i);
  room.players[1].ready = true;
  assert.doesNotThrow(() => rules.assertCanStart(room));
  room.players[1].leftAt = new Date();
  assert.throws(() => rules.assertCanStart(room), /at least 2/i);
});

test('match settings enforce duration, score, arena and reserved capacity limits', () => {
  const room = {
    arena: 'neon-hangar',
    maxPlayers: 12,
    matchSettings: { roundDurationSeconds: 120, scoreTarget: 5 },
    players: [{ kicked: false, leftAt: null }, { kicked: false, leftAt: null }]
  };
  assert.deepEqual(rules.validateMatchSettings(room, {
    roundDurationSeconds: 180,
    scoreTarget: 10,
    maxPlayers: 4
  }), {
    roundDurationSeconds: 180,
    scoreTarget: 10,
    maxPlayers: 4,
    arena: 'neon-hangar'
  });
  assert.throws(() => rules.validateMatchSettings(room, { roundDurationSeconds: 59 }), /duration/i);
  assert.throws(() => rules.validateMatchSettings(room, { scoreTarget: 21 }), /score target/i);
  assert.throws(() => rules.validateMatchSettings(room, { maxPlayers: 1 }), /capacity/i);
  assert.throws(() => rules.validateMatchSettings(room, { maxPlayers: 13 }), /capacity/i);
  assert.throws(() => rules.validateMatchSettings(room, { arena: 'unknown' }), /only currently available/i);
  const reservedRoom = { ...room, players: [...room.players, { kicked: false, leftAt: null }] };
  assert.throws(() => rules.validateMatchSettings(reservedRoom, { maxPlayers: 2 }), /reserved seats/i);
});

test('host authorization and session version invalidate removed or stale sessions', () => {
  const room = { hostPlayerId: 'host', players: [] };
  assert.doesNotThrow(() => rules.assertHost(room, 'host'));
  assert.throws(() => rules.assertHost(room, 'guest'), /host/i);

  const claims = { sessionVersion: 3 };
  assert.equal(rules.isSessionActive({ kicked: false, leftAt: null, sessionVersion: 3 }, claims), true);
  assert.equal(rules.isSessionActive({ kicked: true, leftAt: null, sessionVersion: 3 }, claims), false);
  assert.equal(rules.isSessionActive({ kicked: false, leftAt: new Date(), sessionVersion: 4 }, claims), false);
});

test('Jetfight room indexes isolate active rooms by group and expire old records', () => {
  assert.notEqual(JetfightRoom.collection.name, TriviaRoom.collection.name);
  const indexes = JetfightRoom.schema.indexes();
  assert.ok(indexes.some(([keys, options]) => keys.code === 1 && options.unique));
  assert.ok(indexes.some(([keys, options]) => keys.activeGroupJid === 1 && options.unique && options.sparse));
  assert.ok(indexes.some(([keys, options]) => keys.expiresAt === 1 && options.expireAfterSeconds === 0));
  const invitationExpiry = JetfightInvitation.schema.indexes()
    .some(([keys, options]) => keys.expiresAt === 1 && options.expireAfterSeconds === 0);
  assert.equal(invitationExpiry, true);

  const room = new JetfightRoom({
    code: 'ABC234',
    groupJid: 'group@g.us',
    botUserId: new mongoose.Types.ObjectId(),
    hostPlayerId: new mongoose.Types.ObjectId(),
    expiresAt: new Date(Date.now() + 60_000)
  });

  assert.equal(room.minPlayers, 2);
  assert.equal(room.maxPlayers, 12);
  assert.equal(room.arena, 'neon-hangar');
  assert.equal(room.matchSettings.mode, 'energy-tag');
  assert.equal(room.validateSync(), undefined);
  room.maxPlayers = 13;
  assert.ok(room.validateSync());
});

test('match history is uniquely keyed and profiles retain favorites and cosmetics', () => {
  assert.ok(JetfightMatch.schema.indexes().some(([keys, options]) =>
    keys.matchId === 1 && options.unique
  ));
  assert.ok(JetfightPlayerProfile.schema.indexes().some(([keys, options]) =>
    keys.playerId === 1 && options.unique
  ));
  const profile = new JetfightPlayerProfile({ playerId: new mongoose.Types.ObjectId() });
  assert.equal(profile.preferredCharacter, 'Nova');
  assert.equal(profile.equippedCosmetic, 'standard');
  assert.deepEqual(profile.unlockedCosmetics, ['standard']);
  profile.preferredCharacter = 'Pixel';
  profile.equippedCosmetic = 'solar-flare';
  assert.equal(profile.validateSync(), undefined);
});

test('cosmetics unlock at their documented lifetime XP thresholds', () => {
  assert.deepEqual(jetfight.getUnlockedCosmetics(0), ['standard']);
  assert.deepEqual(jetfight.getUnlockedCosmetics(250), ['standard', 'nebula-trail']);
  assert.deepEqual(jetfight.getUnlockedCosmetics(600), ['standard', 'nebula-trail', 'prism-visor']);
  assert.deepEqual(jetfight.getUnlockedCosmetics(1200), [
    'standard',
    'nebula-trail',
    'prism-visor',
    'solar-flare'
  ]);
});
