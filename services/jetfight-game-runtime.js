const mongoose = require('mongoose');
const JetfightMatch = require('../models/JetfightMatch');
const JetfightRoom = require('../models/JetfightRoom');
const { announceToGroup } = require('./trivia-engine');
const simulation = require('./jetfight-simulation');

const TICK_MS = 1000 / 30;
const INPUT_INTERVAL_MS = 24;
const SNAPSHOT_INTERVAL_MS = 1000 / simulation.PHYSICS.snapshotRate;
const ANNOUNCEMENT_RETRY_INTERVAL_MS = 30 * 1000;
const ANNOUNCEMENT_LEASE_MS = 2 * 60 * 1000;
const matches = new Map();
const connections = new Map();
const controlOwners = new Map();
const socketById = new Map();
let namespace = null;
let recoveryScheduled = false;
let announcementRetryTimer = null;

function calculateXp(result, playerCount) {
  return 50 + Math.max(0, Number(result.score) || 0) * 20 +
    Math.max(0, playerCount - Number(result.place) + 1) * 10;
}

function completedResults(results) {
  const playerCount = results.length;
  return results.map(result => ({
    ...result,
    xpEarned: calculateXp(result, playerCount),
    isWinner: result.place === 1
  }));
}

function matchRecord(room, completedAt, startedAt, durationSeconds, completionReason, players) {
  return {
    matchId: room.match.matchId,
    roomId: room._id,
    roomCode: room.code,
    groupJid: room.groupJid,
    botUserId: room.botUserId,
    mode: room.matchSettings?.mode || 'energy-tag',
    arena: room.arena || 'neon-hangar',
    startedAt: startedAt || null,
    completedAt,
    durationSeconds,
    completionReason,
    players: completedResults(players)
  };
}

function playerKey(roomId, playerId) {
  return `${roomId}:${playerId}`;
}

function setNamespace(value) {
  namespace = value;
  if (!announcementRetryTimer) {
    announcementRetryTimer = setInterval(() => {
      retryPendingAnnouncements().catch(error => {
        console.error(`[Jetfight] Pending group announcement retry failed (${error.name || 'Error'}).`);
      });
    }, ANNOUNCEMENT_RETRY_INTERVAL_MS);
    if (typeof announcementRetryTimer.unref === 'function') announcementRetryTimer.unref();
  }
  const connection = JetfightRoom.db;
  if (!connection || recoveryScheduled) return;
  recoveryScheduled = true;
  const recover = () => {
    recoverInterruptedMatches().catch(error => {
      console.error(`[Jetfight] Interrupted match recovery failed (${error.name || 'Error'}).`);
    });
  };
  if (connection.readyState === 1) recover();
  else connection.once('open', recover);
}

async function recoverInterruptedMatches() {
  const rooms = await JetfightRoom.find({ status: { $in: ['countdown', 'playing'] } })
    .populate('players.playerId', 'displayName');
  for (const room of rooms) {
    const rawResults = room.players
      .filter(player => !player.kicked && !player.leftAt && player.joinedAt)
      .map(player => ({
        playerId: player.playerId._id || player.playerId,
        name: player.playerId.displayName || 'Pilot',
        character: player.character,
        score: Number(player.score) || 0,
        tags: Number(player.tags) || 0
      }))
      .sort((a, b) => b.score - a.score || b.tags - a.tags || a.name.localeCompare(b.name))
      .map((player, index, list) => ({
        ...player,
        place: index > 0 && player.score === list[index - 1].score && player.tags === list[index - 1].tags
          ? list[index - 1].place
          : index + 1
      }));
    const results = completedResults(rawResults);
    const completedAt = new Date();
    const startedAt = room.match?.startedAt || null;
    const durationSeconds = startedAt
      ? Math.max(0, Math.round((completedAt.getTime() - startedAt.getTime()) / 1000))
      : 0;
    const update = await JetfightRoom.updateOne(
      { _id: room._id, status: { $in: ['countdown', 'playing'] } },
      {
        $set: {
          status: 'completed',
          'match.completedAt': completedAt,
          'match.durationSeconds': durationSeconds,
          'match.completionReason': 'server-restart',
          'match.results': results
        },
        $unset: { activeGroupJid: 1 }
      }
    );
    if (!update.modifiedCount) continue;
    namespace?.to(String(room._id)).emit('jetfight:game:results', {
      phase: 'completed',
      roomCode: room.code,
      completionReason: 'server-restart',
      results
    });
    const completedRoom = await JetfightRoom.findById(room._id);
    if (completedRoom?.match?.matchId) {
      await storeMatchRecord(matchRecord(
        completedRoom,
        completedAt,
        startedAt,
        durationSeconds,
        'server-restart',
        results
      ));
    }
  }

  const completedRooms = await JetfightRoom.find({
    status: 'completed',
    'match.matchId': { $type: 'string' },
    'match.results.0': { $exists: true }
  }).limit(100);
  for (const room of completedRooms) {
    await storeMatchRecord(matchRecord(
      room,
      room.match.completedAt || room.updatedAt,
      room.match.startedAt,
      room.match.durationSeconds || 0,
      room.match.completionReason || 'server-restart',
      room.match.results
    ));
  }
  await retryPendingAnnouncements();
}

async function startMatch(room) {
  if (matches.has(String(room._id))) {
    throw new Error('A Jetfight match is already running for this room.');
  }
  const populated = await room.populate('players.playerId', 'displayName');
  const players = populated.players
    .filter(player => !player.kicked && !player.leftAt && player.joinedAt)
    .map(player => ({
      id: String(player.playerId._id || player.playerId),
      name: player.playerId.displayName || 'Pilot',
      character: player.character,
      cosmetic: player.cosmetic,
      score: 0,
      tags: 0,
      connected: Boolean(connections.get(playerKey(room._id, player.playerId._id || player.playerId))?.size)
    }));
  const match = simulation.createMatch({
    matchId: room.match?.matchId,
    roomId: room._id,
    roomCode: room.code,
    players,
    durationSeconds: room.matchSettings.roundDurationSeconds,
    scoreTarget: room.matchSettings.scoreTarget
  });
  const runtime = {
    match,
    timer: null,
    lastTickAt: Date.now(),
    lastSnapshotAt: 0,
    finishing: false
  };
  runtime.timer = setInterval(() => tickRoom(String(room._id)), TICK_MS);
  if (typeof runtime.timer.unref === 'function') runtime.timer.unref();
  matches.set(String(room._id), runtime);
  broadcastState(runtime);
  return match;
}

function attachSocket(socket) {
  const roomId = String(socket.data.roomId);
  const playerId = String(socket.data.playerId);
  const key = playerKey(roomId, playerId);
  let roomConnections = connections.get(key);
  if (!roomConnections) {
    roomConnections = new Set();
    connections.set(key, roomConnections);
  }

  const previousOwner = controlOwners.get(key);
  if (previousOwner && socketById.has(previousOwner)) {
    socketById.get(previousOwner).disconnect(true);
  }
  roomConnections.add(socket.id);
  controlOwners.set(key, socket.id);
  socketById.set(socket.id, socket);
  socket.data.canControl = true;
  socket.data.lastInputAt = 0;

  const runtime = matches.get(roomId);
  if (runtime) {
    const player = runtime.match.players.find(entry => entry.id === playerId);
    if (player) player.connected = true;
  }

  socket.on('jetfight:game:input', payload => {
    if (!socket.data.canControl) return;
    const now = Date.now();
    if (now - socket.data.lastInputAt < INPUT_INTERVAL_MS) return;
    socket.data.lastInputAt = now;
    const current = matches.get(roomId);
    if (current) simulation.setInput(current.match, playerId, payload);
  });

  socket.on('disconnect', () => {
    socketById.delete(socket.id);
    const currentConnections = connections.get(key);
    currentConnections?.delete(socket.id);
    if (controlOwners.get(key) === socket.id) {
      controlOwners.delete(key);
      const replacementId = currentConnections && Array.from(currentConnections).pop();
      if (replacementId && socketById.has(replacementId)) {
        controlOwners.set(key, replacementId);
        socketById.get(replacementId).data.canControl = true;
      }
    }
    if (!currentConnections?.size) {
      connections.delete(key);
      const current = matches.get(roomId);
      const player = current?.match.players.find(entry => entry.id === playerId);
      if (player) player.connected = false;
    }
  });
}

function sendInitialState(socket, room) {
  const runtime = matches.get(String(room._id));
  if (runtime) {
    socket.emit('jetfight:game:state', simulation.buildSnapshot(runtime.match));
    return true;
  }
  if (room.status === 'completed' && room.match?.results?.length) {
    socket.emit('jetfight:game:results', {
      phase: 'completed',
      roomCode: room.code,
      completionReason: room.match.completionReason,
      results: room.match.results
    });
    return true;
  }
  return false;
}

function markPlayerLeft(roomId, playerId) {
  const runtime = matches.get(String(roomId));
  if (!runtime) return;
  const player = runtime.match.players.find(entry => entry.id === String(playerId));
  if (!player) return;
  player.active = false;
  player.connected = false;
  player.input = { left: false, right: false, thrust: false, jump: false, tag: false, boost: false };
  player.mode = 'idle';
  const remaining = runtime.match.players.filter(entry => entry.active !== false);
  if (remaining.length <= 1 && runtime.match.phase !== 'completed') {
    simulation.completeMatch(runtime.match, Date.now(), 'last-pilot');
    finishRoom(String(roomId), runtime);
  } else {
    broadcastState(runtime);
  }
}

function cancelMatch(roomId, reason = 'cancelled', notify = true) {
  const key = String(roomId);
  const runtime = matches.get(key);
  if (!runtime) return;
  clearInterval(runtime.timer);
  matches.delete(key);
  if (notify) namespace?.to(key).emit('jetfight:game:cancelled', { reason });
}

function tickRoom(roomId) {
  const runtime = matches.get(roomId);
  if (!runtime || runtime.finishing) return;
  const now = Date.now();
  const deltaSeconds = Math.min(0.05, Math.max(0, (now - runtime.lastTickAt) / 1000));
  runtime.lastTickAt = now;
  const events = simulation.simulateStep(runtime.match, deltaSeconds, now);
  for (const event of events) {
    namespace?.to(roomId).emit('jetfight:game:event', event);
    if (event.type === 'tag-hit') persistTagScore(roomId, event.attackerId);
    if (event.type === 'phase' && event.phase === 'playing') persistMatchStarted(roomId, runtime.match);
  }
  if (now - runtime.lastSnapshotAt >= SNAPSHOT_INTERVAL_MS) {
    runtime.lastSnapshotAt = now;
    broadcastState(runtime);
  }
  if (runtime.match.phase === 'completed') finishRoom(roomId, runtime);
}

function broadcastState(runtime) {
  namespace?.to(runtime.match.roomId).emit(
    'jetfight:game:state',
    simulation.buildSnapshot(runtime.match)
  );
}

async function persistMatchStarted(roomId, match) {
  try {
    await JetfightRoom.updateOne(
      { _id: roomId, status: 'countdown' },
      {
        $set: {
          status: 'playing',
          'match.startedAt': new Date(match.startedAt),
          'match.endsAt': new Date(match.endsAt)
        }
      }
    );
  } catch (error) {
    console.error(`[Jetfight ${match.roomCode}] Match start persistence failed (${error.name || 'Error'}).`);
  }
}

async function persistTagScore(roomId, playerId) {
  try {
    const objectId = new mongoose.Types.ObjectId(playerId);
    await JetfightRoom.updateOne(
      { _id: roomId, status: 'playing' },
      {
        $inc: {
          'players.$[member].score': 1,
          'players.$[member].tags': 1
        }
      },
      { arrayFilters: [{ 'member.playerId': objectId }] }
    );
  } catch (error) {
    console.error(`[Jetfight ${roomId}] Tag score persistence failed (${error.name || 'Error'}).`);
  }
}

async function finishRoom(roomId, runtime) {
  if (runtime.finishing) return;
  runtime.finishing = true;
  clearInterval(runtime.timer);
  const match = runtime.match;
  const finalizedResults = completedResults(match.results || []);
  match.results = finalizedResults;
  const completedAt = new Date(match.completedAt || Date.now());
  const durationSeconds = match.startedAt
    ? Math.max(0, Math.round((completedAt.getTime() - match.startedAt) / 1000))
    : 0;
  const databaseResults = finalizedResults.map(result => ({
    ...result,
    playerId: new mongoose.Types.ObjectId(result.playerId)
  }));
  const finalPlayerScores = {};
  const scoreArrayFilters = [];
  databaseResults.forEach((result, index) => {
    const member = `member${index}`;
    finalPlayerScores[`players.$[${member}].score`] = result.score;
    finalPlayerScores[`players.$[${member}].tags`] = result.tags;
    scoreArrayFilters.push({ [`${member}.playerId`]: result.playerId });
  });
  try {
    const updated = await JetfightRoom.updateOne(
      { _id: roomId, status: { $in: ['countdown', 'playing'] } },
      {
        $set: {
          status: 'completed',
          'match.completedAt': completedAt,
          'match.durationSeconds': durationSeconds,
          'match.completionReason': match.completionReason,
          'match.results': databaseResults,
          ...finalPlayerScores
        },
        $unset: { activeGroupJid: 1 }
      },
      { arrayFilters: scoreArrayFilters }
    );
    matches.delete(roomId);
    if (!updated.modifiedCount) return;
    const room = await JetfightRoom.findById(roomId);
    if (room) {
      try {
        await storeMatchRecord(matchRecord(
          room,
          completedAt,
          match.startedAt ? new Date(match.startedAt) : null,
          durationSeconds,
          match.completionReason,
          databaseResults
        ));
      } catch (error) {
        console.error(`[Jetfight ${match.roomCode}] Match history write failed (${error.name || 'Error'}).`);
      }
    }
    const payload = {
      phase: 'completed',
      roomCode: match.roomCode,
      completionReason: match.completionReason,
      results: match.results
    };
    namespace?.to(roomId).emit('jetfight:game:results', payload);
    await retryAnnouncementForMatch(match.matchId);
  } catch (error) {
    matches.delete(roomId);
    console.error(`[Jetfight ${match.roomCode}] Match result persistence failed (${error.name || 'Error'}).`);
  }
}

async function storeMatchRecord(record) {
  if (!record.matchId || !record.players.length) return null;
  try {
    await JetfightMatch.updateOne(
      { matchId: record.matchId },
      { $setOnInsert: record },
      { upsert: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  return true;
}

async function retryPendingAnnouncements() {
  if (JetfightMatch.db.readyState !== 1) return;
  const completedRooms = await JetfightRoom.find({
    status: 'completed',
    'match.matchId': { $type: 'string' },
    'match.results.0': { $exists: true }
  }).sort({ updatedAt: -1 }).limit(20);
  for (const room of completedRooms) {
    await storeMatchRecord(matchRecord(
      room,
      room.match.completedAt || room.updatedAt,
      room.match.startedAt,
      room.match.durationSeconds || 0,
      room.match.completionReason || 'server-restart',
      room.match.results
    ));
  }
  const pending = await JetfightMatch.find({ announcementSent: false })
    .select('matchId')
    .limit(20)
    .lean();
  for (const match of pending) await retryAnnouncementForMatch(match.matchId);
}

async function retryAnnouncementForMatch(matchId) {
  if (!matchId) return false;
  const now = new Date();
  const lease = new Date(now.getTime() + ANNOUNCEMENT_LEASE_MS);
  const record = await JetfightMatch.findOneAndUpdate(
    {
      matchId,
      announcementSent: false,
      $or: [
        { announcementLeaseUntil: null },
        { announcementLeaseUntil: { $exists: false } },
        { announcementLeaseUntil: { $lt: now } }
      ]
    },
    { $set: { announcementLeaseUntil: lease } },
    { new: true }
  );
  if (!record) return false;
  const summary = record.players.slice(0, 3)
    .map(result => `${result.place}. ${result.name} — ${result.score} tags`)
    .join('\n');
  const sent = await announceToGroup(
    { botUserId: record.botUserId, groupJid: record.groupJid, code: record.roomCode },
    `🏆 *JETFIGHT ARENA — ${record.roomCode} Results*\n\n${summary || 'The match ended without a score.'}\n\nReason: ${String(record.completionReason).replace(/-/g, ' ')}`
  );
  await JetfightMatch.updateOne(
    { matchId, announcementSent: false, announcementLeaseUntil: lease },
    sent
      ? { $set: { announcementSent: true }, $unset: { announcementLeaseUntil: 1 } }
      : { $set: { announcementLeaseUntil: new Date(Date.now() + ANNOUNCEMENT_RETRY_INTERVAL_MS) } }
  );
  return sent;
}

module.exports = {
  setNamespace,
  startMatch,
  attachSocket,
  sendInitialState,
  markPlayerLeft,
  cancelMatch,
  recoverInterruptedMatches,
  calculateXp,
  retryPendingAnnouncements,
  storeMatchRecord
};
