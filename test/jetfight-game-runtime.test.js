const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const JetfightMatch = require('../models/JetfightMatch');
const JetfightRoom = require('../models/JetfightRoom');
const runtime = require('../services/jetfight-game-runtime');

test('match XP is deterministic and rewards placement and tags', () => {
  const topResult = { score: 3, place: 1 };
  const lowerResult = { score: 1, place: 2 };
  assert.equal(runtime.calculateXp(topResult, 2), 130);
  assert.equal(runtime.calculateXp(lowerResult, 2), 80);
});

test('a reconnect replaces the older control socket for the same player', () => {
  const roomId = new mongoose.Types.ObjectId();
  const playerId = new mongoose.Types.ObjectId();
  const createSocket = id => {
    const handlers = new Map();
    return {
      id,
      data: { roomId: String(roomId), playerId: String(playerId) },
      disconnected: false,
      on(name, handler) { handlers.set(name, handler); },
      disconnect() {
        this.disconnected = true;
        handlers.get('disconnect')?.();
      }
    };
  };
  const first = createSocket('first');
  const second = createSocket('second');

  runtime.attachSocket(first);
  runtime.attachSocket(second);

  assert.equal(first.disconnected, true);
  assert.equal(second.data.canControl, true);
  second.disconnect();
});

test('match history writes are idempotent by match ID', async () => {
  const originalUpdateOne = JetfightMatch.updateOne;
  const records = new Map();
  JetfightMatch.updateOne = async (filter, update, options) => {
    assert.equal(options.upsert, true);
    if (!records.has(filter.matchId)) records.set(filter.matchId, update.$setOnInsert);
    return { upsertedCount: records.size };
  };
  const record = {
    matchId: 'match-unique-1',
    players: [{ playerId: new mongoose.Types.ObjectId(), score: 2, tags: 2 }]
  };
  try {
    await runtime.storeMatchRecord(record);
    await runtime.storeMatchRecord(record);
    assert.equal(records.size, 1);
    assert.equal(records.get(record.matchId), record);
  } finally {
    JetfightMatch.updateOne = originalUpdateOne;
  }
});

test('authenticated socket input drives server-owned match snapshots', async () => {
  const originalUpdateOne = JetfightRoom.updateOne;
  const emitted = [];
  JetfightRoom.updateOne = async () => ({ modifiedCount: 1 });
  runtime.setNamespace({
    to(roomId) {
      return {
        emit(eventName, payload) {
          emitted.push({ roomId, eventName, payload });
        }
      };
    }
  });

  const roomId = new mongoose.Types.ObjectId();
  const players = [
    { playerId: new mongoose.Types.ObjectId(), displayName: 'Nova', character: 'Nova', joinedAt: new Date(), kicked: false, leftAt: null },
    { playerId: new mongoose.Types.ObjectId(), displayName: 'Bolt', character: 'Bolt', joinedAt: new Date(), kicked: false, leftAt: null }
  ];
  const room = {
    _id: roomId,
    code: 'ABC234',
    players,
    matchSettings: { roundDurationSeconds: 60, scoreTarget: 5 },
    async populate() { return this; }
  };
  const handlers = new Map();
  const socket = {
    id: 'test-socket',
    data: { roomId: String(roomId), playerId: String(players[0].playerId) },
    on(name, handler) { handlers.set(name, handler); }
  };

  try {
    await runtime.startMatch(room);
    runtime.attachSocket(socket);
    const handleInput = handlers.get('jetfight:game:input');
    assert.equal(typeof handleInput, 'function');

    await new Promise(resolve => setTimeout(resolve, 3150));
    handleInput({ right: true, x: 90000, y: -90000, score: 999 });
    await new Promise(resolve => setTimeout(resolve, 220));

    const snapshots = emitted
      .filter(event => event.eventName === 'jetfight:game:state')
      .map(event => event.payload);
    const live = snapshots[snapshots.length - 1];
    assert.equal(live.phase, 'playing');
    assert.ok(live.players[0].x > 110);
    assert.equal(live.players[0].score, 0);
    assert.ok(live.players[0].x < 400);
  } finally {
    runtime.cancelMatch(roomId, 'test-complete', false);
    handlers.get('disconnect')?.();
    JetfightRoom.updateOne = originalUpdateOne;
  }
});
