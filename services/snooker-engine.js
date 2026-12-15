const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const SnookerInvitation = require('../models/SnookerInvitation');
const SnookerMatch = require('../models/SnookerMatch');
const SnookerPlayer = require('../models/SnookerPlayer');
const SnookerRoom = require('../models/SnookerRoom');
const { normalizeIdentity, identityHash, cleanDisplayName } = require('./player-identity');
const rules = require('./snooker-rules');
const { announceToGroup } = require('./trivia-engine');

const SESSION_COOKIE = 'wiz_snooker_session';
const ROOM_LIFETIME_MS = 6 * 60 * 60 * 1000;
const INVITATION_LIFETIME_MS = 10 * 60 * 1000;
const SESSION_LIFETIME_SECONDS = 12 * 60 * 60;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CHAT_EMOJIS = new Set(['👏', '🎱', '🔥', '😮', '💚', '🎉']);
let realtimeNamespace = null;
const roomLocks = new Set();
const lastChatAt = new Map();

function createError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function requireSecret() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
    throw new Error('JWT_SECRET must be configured with at least 16 characters for game access.');
  }
  return process.env.JWT_SECRET;
}

function baseUrl() {
  const configured = process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL;
  if (configured) return configured.replace(/\/+$/, '');
  if (process.env.NODE_ENV !== 'production') return `http://localhost:${process.env.PORT || 8090}`;
  throw new Error('Set PUBLIC_APP_URL or RENDER_EXTERNAL_URL before creating a Snooker room.');
}

function generateRoomCode() {
  return Array.from({ length: 6 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
}

async function ensurePlayer(jid, name) {
  const hash = identityHash(jid);
  try {
    return await SnookerPlayer.findOneAndUpdate(
      { identityHash: hash },
      { $set: { displayName: cleanDisplayName(name), lastSeenAt: new Date() } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    return SnookerPlayer.findOneAndUpdate({ identityHash: hash }, {
      $set: { displayName: cleanDisplayName(name), lastSeenAt: new Date() }
    }, { new: true });
  }
}

async function issueInvitation(room, playerId, role) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  await SnookerInvitation.deleteMany({ roomId: room._id, playerId, role, usedAt: null });
  await SnookerInvitation.create({
    tokenHash: crypto.createHash('sha256').update(rawToken).digest('hex'),
    roomId: room._id,
    playerId,
    role,
    expiresAt: new Date(Date.now() + INVITATION_LIFETIME_MS)
  });
  return `${baseUrl()}/snooker.html?token=${rawToken}`;
}

async function getRoomByCode(code) {
  if (typeof code !== 'string' || !/^[A-HJ-NP-Z2-9]{6}$/i.test(code)) return null;
  return SnookerRoom.findOne({ code: code.toUpperCase(), expiresAt: { $gt: new Date() } })
    .populate('players.playerId', 'displayName avatar');
}

async function findActiveRoom(groupJid) {
  return SnookerRoom.findOne({
    activeGroupJid: groupJid,
    status: { $in: ['waiting', 'playing'] },
    expiresAt: { $gt: new Date() }
  }).populate('players.playerId', 'displayName avatar');
}

async function leaveRoom(room, jid) {
  const player = await SnookerPlayer.findOne({ identityHash: identityHash(jid) }).select('_id');
  if (!player) return { left: false, reason: 'not-player' };
  const seat = room.players.findIndex(entry => String(entry.playerId._id || entry.playerId) === String(player._id));
  if (seat < 0) return { left: false, reason: 'not-player' };
  if (room.status === 'playing') throw createError('A player cannot abandon a live frame. Reconnect through the private link to continue.', 409);
  if (String(room.hostPlayerId) === String(player._id)) {
    room.status = 'cancelled';
    room.set('activeGroupJid', undefined);
  } else {
    room.players.splice(seat, 1);
  }
  await room.save();
  publishRoom(room._id);
  return { left: true, cancelled: room.status === 'cancelled' };
}

async function stopRoom(room, jid, isGroupAdmin = false) {
  if (!room || !['waiting', 'playing'].includes(room.status)) {
    throw createError('There is no running WIZ SNOOKER game to stop.', 409);
  }
  const player = await SnookerPlayer.findOne({ identityHash: identityHash(jid) }).select('_id');
  const isHost = player && String(room.hostPlayerId._id || room.hostPlayerId) === String(player._id);
  if (!isGroupAdmin && !isHost) throw createError('Only the room host or a WhatsApp group admin can stop this game.', 403);

  room.status = 'cancelled';
  room.completedAt = new Date();
  room.set('activeGroupJid', undefined);
  for (const member of room.players) member.sessionVersion = (member.sessionVersion || 0) + 1;
  await room.save();
  await SnookerInvitation.deleteMany({ roomId: room._id, usedAt: null });
  publishRoom(room._id, 'snooker:room:stopped', { by: cleanDisplayName(isGroupAdmin ? 'a group admin' : player.displayName) });
  return room;
}

async function createRoom({ groupJid, botUserId, hostJid, hostName, visibility = 'public', bestOf = 3 }) {
  if (!groupJid?.endsWith('@g.us')) throw new Error('WIZ SNOOKER rooms must be created from a WhatsApp group.');
  if (!['public', 'private'].includes(visibility)) throw new Error('Choose a public or private room.');
  if (![1, 3, 5, 7].includes(Number(bestOf))) throw new Error('Choose a best-of match from 1, 3, 5 or 7 frames.');
  requireSecret();
  if (await findActiveRoom(groupJid)) throw createError('This group already has an active WIZ SNOOKER match.', 409);
  const host = await ensurePlayer(hostJid, hostName);
  let room;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      room = await SnookerRoom.create({
        code: generateRoomCode(), activeGroupJid: groupJid, groupJid, botUserId,
        hostPlayerId: host._id, visibility, bestOf: Number(bestOf),
        players: [{ playerId: host._id, ready: false, joinedAt: new Date() }],
        expiresAt: new Date(Date.now() + ROOM_LIFETIME_MS)
      });
      break;
    } catch (error) {
      if (error.code !== 11000 || attempt === 3) {
        if (error.code === 11000 && error.keyPattern?.activeGroupJid) throw createError('This group already has an active WIZ SNOOKER match.', 409);
        throw error;
      }
    }
  }
  try {
    const hostUrl = await issueInvitation(room, host._id, 'player');
    return { room, hostUrl };
  } catch (error) {
    await SnookerRoom.deleteOne({ _id: room._id });
    throw error;
  }
}

async function createPlayerLink(groupJid, code, jid, displayName) {
  const room = await SnookerRoom.findOne({
    code: String(code || '').toUpperCase(), groupJid, status: 'waiting', expiresAt: { $gt: new Date() }
  });
  if (!room) throw new Error('No waiting WIZ SNOOKER room with that code was found in this group.');
  const player = await ensurePlayer(jid, displayName);
  if (room.players.some(member => String(member.playerId) === String(player._id))) {
    return { room, playerUrl: await issueInvitation(room, player._id, 'player') };
  }
  const update = await SnookerRoom.updateOne({
    _id: room._id, status: 'waiting', 'players.playerId': { $ne: player._id },
    $expr: { $lt: [{ $size: '$players' }, 2] }
  }, { $push: { players: { playerId: player._id, ready: false, joinedAt: new Date() } } });
  if (!update.modifiedCount) {
    const latest = await SnookerRoom.findById(room._id);
    if (latest?.players.some(member => String(member.playerId) === String(player._id))) {
      return { room: latest, playerUrl: await issueInvitation(latest, player._id, 'player') };
    }
    throw createError('This WIZ SNOOKER room already has two players.', 409);
  }
  const refreshed = await SnookerRoom.findById(room._id);
  publishRoom(refreshed._id);
  return { room: refreshed, playerUrl: await issueInvitation(refreshed, player._id, 'player') };
}

async function createSpectatorLink(groupJid, code, jid, displayName) {
  const room = await SnookerRoom.findOne({
    code: String(code || '').toUpperCase(), groupJid, visibility: 'public',
    status: { $in: ['waiting', 'playing', 'completed'] }, expiresAt: { $gt: new Date() }
  });
  if (!room) throw new Error('No public WIZ SNOOKER room with that code was found in this group.');
  const player = await ensurePlayer(jid, displayName);
  const url = await issueInvitation(room, player._id, 'spectator');
  return { room, spectatorUrl: url };
}

async function createHostLink(code, jid) {
  const player = await SnookerPlayer.findOne({ identityHash: identityHash(jid) }).select('_id');
  const room = await SnookerRoom.findOne({ code: String(code || '').toUpperCase(), status: { $in: ['waiting', 'playing', 'completed'] } });
  if (!room || !player || String(room.hostPlayerId) !== String(player._id)) {
    throw createError('Only the current host can request a host link.', 403);
  }
  return issueInvitation(room, player._id, 'player');
}

async function exchangeInvitation(rawToken) {
  if (typeof rawToken !== 'string' || !/^[a-f0-9]{64}$/i.test(rawToken)) throw createError('This invitation link is invalid.', 400);
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const invitation = await SnookerInvitation.findOne({ tokenHash });
  if (!invitation) throw createError('This invitation link is invalid.', 404);
  if (invitation.usedAt) throw createError('This invitation link has already been used. Request a fresh link in WhatsApp.', 409);
  if (invitation.expiresAt <= new Date()) throw createError('This invitation link has expired. Request a fresh link in WhatsApp.', 410);
  const room = await SnookerRoom.findById(invitation.roomId);
  if (!room || room.expiresAt <= new Date() || !['waiting', 'playing', 'completed'].includes(room.status)) {
    throw createError('This Snooker room is unavailable.', 410);
  }
  await room.populate('players.playerId', 'displayName avatar');
  const player = await SnookerPlayer.findById(invitation.playerId);
  if (!player) throw createError('Your Snooker profile could not be verified.', 403);
  let member = null;
  if (invitation.role === 'player') {
    member = room.players.find(entry => String(entry.playerId) === String(player._id));
    if (!member) throw createError('Your seat in this match could not be verified.', 403);
  }
  const sessionToken = jwt.sign({
    roomId: String(room._id), playerId: String(player._id), role: invitation.role,
    sessionVersion: member?.sessionVersion || 0
  }, requireSecret(), {
    expiresIn: SESSION_LIFETIME_SECONDS,
    issuer: 'wiz-ai-pro-snooker', audience: 'wiz-ai-pro-snooker-client'
  });
  const claimedAt = new Date();
  if (member) {
    member.joinedAt ||= claimedAt;
    await room.save();
  }
  const claimed = await SnookerInvitation.findOneAndUpdate(
    { _id: invitation._id, usedAt: null, expiresAt: { $gt: claimedAt } },
    { $set: { usedAt: claimedAt } }, { new: true }
  );
  if (!claimed) throw createError('This invitation link has expired or was already used. Request a fresh link in WhatsApp.', 409);
  if (member) publishRoom(room._id);
  return { room, player, role: invitation.role, sessionToken };
}

async function verifySession(token) {
  if (typeof token !== 'string') throw createError('A valid WIZ SNOOKER link is required.', 401);
  const payload = jwt.verify(token, requireSecret(), {
    issuer: 'wiz-ai-pro-snooker', audience: 'wiz-ai-pro-snooker-client'
  });
  const room = await SnookerRoom.findById(payload.roomId).populate('players.playerId', 'displayName avatar');
  if (!room || room.expiresAt <= new Date()) throw createError('This Snooker room has expired.', 410);
  if (!['waiting', 'playing', 'completed'].includes(room.status)) throw createError('This Snooker game was stopped or is no longer available.', 410);
  const player = await SnookerPlayer.findById(payload.playerId).select('displayName avatar');
  if (!player) throw createError('Your Snooker profile could not be verified.', 403);
  if (payload.role === 'player') {
    const member = room.players.find(entry => String(entry.playerId._id || entry.playerId) === String(payload.playerId));
    if (!member || member.sessionVersion !== payload.sessionVersion) throw createError('Your player access to this room has been revoked.', 403);
  } else if (payload.role !== 'spectator') {
    throw createError('This Snooker role is invalid.', 403);
  }
  return { room, player, playerId: String(payload.playerId), role: payload.role };
}

function safeGame(game) {
  if (!game) return null;
  return {
    balls: game.balls.map(({ id, color, x, y, potted }) => ({ id, color, x, y, potted })),
    currentPlayer: game.currentPlayer,
    on: rules.activeOn(game),
    redsRemaining: game.redsRemaining,
    finalColorIndex: game.finalColorIndex,
    ballInHand: game.ballInHand,
    tiedBlack: game.tiedBlack,
    phase: game.phase,
    shotNo: game.shotNo,
    lastEvent: game.lastEvent,
    lastPotted: game.lastPotted,
    frameNo: game.frameNo,
    frameScores: [...game.frameScores],
    matchPoints: [...(game.matchPoints || game.frameScores)],
    bestOf: game.bestOf,
    updatedAt: game.updatedAt,
    breakOffEndsAt: game.breakOffEndsAt
  };
}

function getPublicState(room, identity = null, role = 'spectator', spectatorCount = 0) {
  const players = room.players.map((member, index) => {
    const player = member.playerId || {};
    const playerId = String(player._id || player);
    const gamePlayer = room.game?.players?.[index];
    return {
      seat: index,
      name: player.displayName || gamePlayer?.name || 'Player',
      avatar: player.avatar || 'cue-01',
      ready: Boolean(member.ready),
      isYou: identity === playerId,
      score: room.game?.frameScores?.[index] ?? 0,
      framesWon: room.game?.players?.[index]?.framesWon ?? member.framesWon ?? 0,
      currentBreak: room.game?.players?.[index]?.currentBreak ?? 0,
      highestBreak: room.game?.players?.[index]?.highestBreak ?? member.highestBreak ?? 0,
      breaks: [...(room.game?.players?.[index]?.breaks || member.breaks || [])]
    };
  });
  const hostIndex = room.players.findIndex(member => String(member.playerId?._id || member.playerId) === String(room.hostPlayerId?._id || room.hostPlayerId));
  return {
    code: room.code, status: room.status, visibility: room.visibility,
    bestOf: room.bestOf, spectatorChat: room.spectatorChat,
    hostName: hostIndex >= 0 ? players[hostIndex].name : 'Host',
    players, role, spectatorCount,
    isHost: role === 'player' && players.some((player, index) => player.isYou && String(room.players[index].playerId._id || room.players[index].playerId) === String(room.hostPlayerId)),
    game: safeGame(room.game),
    createdAt: room.createdAt,
    completedAt: room.completedAt
  };
}

async function publicRooms() {
  const rooms = await SnookerRoom.find({ visibility: 'public', status: { $in: ['waiting', 'playing'] }, expiresAt: { $gt: new Date() } })
    .sort({ status: -1, updatedAt: -1 }).limit(40).populate('players.playerId', 'displayName avatar').lean();
  return rooms.map(room => ({
    code: room.code, status: room.status, players: room.players.map((member, seat) => ({
      name: member.playerId?.displayName || 'Player', avatar: member.playerId?.avatar || 'cue-01',
      ready: Boolean(member.ready), score: room.game?.frameScores?.[seat] || 0,
      framesWon: room.game?.players?.[seat]?.framesWon || member.framesWon || 0
    })),
    currentPlayer: room.game?.currentPlayer ?? null, frameNo: room.game?.frameNo || null,
    updatedAt: room.updatedAt
  }));
}

function setRealtimeNamespace(namespace) { realtimeNamespace = namespace; }

function publishRoom(roomId, eventName = 'snooker:room:update', payload = null) {
  if (!realtimeNamespace) return;
  SnookerRoom.findById(roomId).populate('players.playerId', 'displayName avatar').then(async room => {
    if (!room) return;
    const sockets = await realtimeNamespace.in(String(roomId)).fetchSockets();
    const spectators = sockets.filter(socket => socket.data.role === 'spectator').length;
    for (const socket of sockets) {
      if (eventName !== 'snooker:room:update' && payload) socket.emit(eventName, payload);
      const state = getPublicState(room, socket.data.playerId, socket.data.role, spectators);
      socket.emit('snooker:room:update', state);
    }
  }).catch(error => console.error(`[Snooker ${roomId}] Room broadcast failed (${error.name || 'Error'}).`));
}

async function setReady(room, playerId, ready) {
  if (typeof ready !== 'boolean') throw new Error('Readiness must be true or false.');
  if (room.status !== 'waiting') throw createError('This lobby is no longer accepting readiness changes.', 409);
  const member = room.players.find(entry => String(entry.playerId._id || entry.playerId) === String(playerId));
  if (!member) throw createError('Only one of the two players can ready up.', 403);
  member.ready = ready;
  member.joinedAt ||= new Date();
  await room.save();
  await publishRoom(room._id);
  return room;
}

async function updateSettings(room, playerId, settings) {
  if (!room.players.some(entry => String(entry.playerId._id || entry.playerId) === String(playerId))) throw createError('Only a seated player can change match settings.', 403);
  if (room.status !== 'waiting') throw createError('Settings are locked after the match starts.', 409);
  if (settings.bestOf !== undefined) {
    const bestOf = Number(settings.bestOf);
    if (![1, 3, 5, 7].includes(bestOf)) throw new Error('Best-of must be 1, 3, 5 or 7 frames.');
    room.bestOf = bestOf;
  }
  if (settings.visibility !== undefined) {
    if (!['public', 'private'].includes(settings.visibility)) throw new Error('Choose public or private.');
    room.visibility = settings.visibility;
  }
  if (settings.spectatorChat !== undefined) {
    if (typeof settings.spectatorChat !== 'boolean') throw new Error('Spectator chat must be enabled or disabled.');
    room.spectatorChat = settings.spectatorChat;
  }
  await room.save();
  await publishRoom(room._id);
  return room;
}

async function startMatch(room, playerId) {
  if (!room.players.some(entry => String(entry.playerId._id || entry.playerId) === String(playerId))) throw createError('Only a seated player can start the match.', 403);
  if (room.status !== 'waiting' || room.players.length !== 2 || room.players.some(member => !member.ready || !member.joinedAt)) {
    throw createError('Both players must join and ready up before the match starts.', 409);
  }
  const game = rules.initialGameState(room.bestOf);
  game.phase = 'ready';
  game.matchId = crypto.randomUUID();
  game.startedAt = new Date();
  game.breakOffEndsAt = new Date(Date.now() + 3000);
  game.players = room.players.map(member => ({
    name: member.playerId.displayName || 'Player', currentBreak: 0,
    highestBreak: 0, framesWon: 0, breaks: []
  }));
  room.status = 'playing';
  room.activeGroupJid = room.groupJid;
  room.game = game;
  await room.save();
  publishRoom(room._id, 'snooker:match:start', { countdownMs: 3000 });
  return room;
}

async function takeShot(room, playerId, role, shot, actionId) {
  if (role !== 'player') throw createError('Spectators cannot take shots.', 403);
  const roomKey = String(room._id);
  if (roomLocks.has(roomKey)) throw createError('A shot is already being processed. Wait for the balls to stop.', 409);
  roomLocks.add(roomKey);
  try {
    const current = await SnookerRoom.findById(room._id).populate('players.playerId', 'displayName avatar');
    if (current?.game?.lastActionId && current.game.lastActionId === actionId) return { room: current, duplicate: true };
    if (!current || current.status !== 'playing' || !current.game) throw createError('This match is not accepting shots.', 409);
    const breakOffDelay = new Date(current.game.breakOffEndsAt || 0).getTime() - Date.now();
    if (breakOffDelay > 0) throw createError('The break-off countdown is still running.', 409);
    const seat = current.players.findIndex(member => String(member.playerId._id || member.playerId) === String(playerId));
    if (seat < 0) throw createError('Your seat is not part of this match.', 403);
    if (current.game.phase !== 'ready' || current.game.currentPlayer !== seat) throw createError('It is not your turn.', 409);
    if (typeof actionId !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(actionId)) throw new Error('The shot action id is invalid.');

    const game = current.game.toObject ? current.game.toObject() : { ...current.game };
    game.players = current.players.map((member, index) => ({
      name: member.playerId.displayName || 'Player',
      currentBreak: game.players?.[index]?.currentBreak || 0,
      highestBreak: game.players?.[index]?.highestBreak || 0,
      framesWon: game.players?.[index]?.framesWon || member.framesWon || 0,
      breaks: [...(game.players?.[index]?.breaks || member.breaks || [])]
    }));
    const expectedShot = game.shotNo;
    const result = rules.applyShot(game, shot);
    result.game.lastActionId = actionId;
    const roomPlayers = current.players.map((member, index) => ({
      ...member.toObject(),
      score: result.game.frameScores[index] || 0,
      framesWon: result.game.players[index].framesWon,
      currentBreak: result.game.players[index].currentBreak,
      highestBreak: result.game.players[index].highestBreak,
      breaks: result.game.players[index].breaks
    }));
    const nextStatus = result.game.phase === 'match-over' ? 'completed' : 'playing';
    const updated = await SnookerRoom.findOneAndUpdate(
      { _id: room._id, status: 'playing', 'game.shotNo': expectedShot, 'game.currentPlayer': seat, 'game.phase': 'ready' },
      { $set: { game: result.game, players: roomPlayers, status: nextStatus,
        completedAt: nextStatus === 'completed' ? new Date() : null },
        ...(nextStatus === 'completed' ? { $unset: { activeGroupJid: 1 } } : {}) },
      { new: true }
    ).populate('players.playerId', 'displayName avatar');
    if (!updated) throw createError('The match changed while the shot was being processed. Refresh and try again.', 409);
    if (nextStatus === 'completed') await saveMatchResult(updated);
    publishRoom(updated._id, 'snooker:shot:result', {
      shotNo: result.game.shotNo,
      trajectory: result.outcome.snapshots,
      events: result.events,
      potted: result.outcome.potted,
      cushionContacts: result.outcome.cushionContacts,
      collisions: result.outcome.collisions,
      elapsed: result.outcome.elapsed
    });
    return { room: updated, result };
  } finally {
    roomLocks.delete(roomKey);
  }
}

async function saveMatchResult(room) {
  if (room.game.phase !== 'match-over') return;
  const winner = room.players[room.game.currentPlayer];
  await SnookerMatch.updateOne({ matchId: room.game.matchId }, { $setOnInsert: {
    matchId: room.game.matchId, roomId: room._id, roomCode: room.code, groupJid: room.groupJid,
    startedAt: room.game.startedAt || room.createdAt, completedAt: room.completedAt || new Date(),
    winnerId: winner.playerId._id || winner.playerId, frameCount: room.game.frameNo,
    public: room.visibility === 'public',
    players: room.players.map((member, index) => ({
      playerId: member.playerId._id || member.playerId,
      name: member.playerId.displayName || 'Player',
      score: room.game.matchPoints[index] || 0,
      framesWon: room.game.players[index]?.framesWon || 0,
      highestBreak: room.game.players[index]?.highestBreak || 0,
      breaks: room.game.players[index]?.breaks || []
    }))
  } }, { upsert: true });
  announceToGroup(room, `🎱 WIZ SNOOKER ${room.code} is complete! ${winner.playerId.displayName || 'The winner'} won ${room.game.players[winner === room.players[0] ? 0 : 1]?.framesWon || 1} frame(s).`).catch(() => {});
}

async function nextFrame(room, playerId) {
  if (room.status !== 'playing' || room.game?.phase !== 'frame-over') throw createError('The frame is not ready to continue.', 409);
  if (!room.players.some(member => String(member.playerId._id || member.playerId) === String(playerId))) throw createError('Only players can continue the match.', 403);
  room.game = rules.nextFrame({ ...room.game.toObject(), players: room.game.players, bestOf: room.bestOf });
  room.game.players = room.game.players.map((player, index) => ({
    ...player.toObject?.() || player,
    name: room.players[index].playerId.displayName || player.name,
    currentBreak: 0
  }));
  room.game.matchId = room.game.matchId;
  room.game.startedAt = room.game.startedAt;
  await room.save();
  publishRoom(room._id, 'snooker:frame:start', { frameNo: room.game.frameNo });
  return room;
}

async function rematch(room, playerId) {
  if (!room.players.some(entry => String(entry.playerId._id || entry.playerId) === String(playerId))) throw createError('Only a seated player can open a rematch.', 403);
  if (room.status !== 'completed') throw createError('The match has not finished.', 409);
  room.status = 'waiting';
  room.activeGroupJid = room.groupJid;
  room.completedAt = null;
  room.expiresAt = new Date(Date.now() + ROOM_LIFETIME_MS);
  room.game = null;
  for (const member of room.players) member.ready = false;
  await room.save();
  publishRoom(room._id);
  return room;
}

async function getProfile(playerId) {
  const player = await SnookerPlayer.findById(playerId).lean();
  if (!player) throw createError('Snooker profile not found.', 404);
  const matches = await SnookerMatch.find({ 'players.playerId': playerId }).sort({ completedAt: -1 }).limit(20).lean();
  const allMatches = await SnookerMatch.find({ 'players.playerId': playerId }).select('winnerId players').lean();
  const totals = { matchesPlayed: allMatches.length, matchesWon: 0, framesWon: 0, highestBreak: 0, totalBreak: 0, breakCount: 0, pointsScored: 0 };
  for (const match of allMatches) {
    if (String(match.winnerId) === String(playerId)) totals.matchesWon++;
    const row = match.players.find(entry => String(entry.playerId) === String(playerId));
    if (!row) continue;
    totals.framesWon += row.framesWon || 0;
    totals.highestBreak = Math.max(totals.highestBreak, row.highestBreak || 0);
    totals.pointsScored += row.score || 0;
    for (const value of row.breaks || []) { totals.totalBreak += value; totals.breakCount++; }
  }
  totals.matchesLost = totals.matchesPlayed - totals.matchesWon;
  totals.winPercentage = totals.matchesPlayed ? Math.round(totals.matchesWon / totals.matchesPlayed * 100) : 0;
  totals.averageBreak = totals.breakCount ? Math.round(totals.totalBreak / totals.breakCount * 10) / 10 : 0;
  return {
    displayName: player.displayName, avatar: player.avatar, ...totals,
    history: matches.map(match => ({
      code: match.roomCode, completedAt: match.completedAt,
      winner: String(match.winnerId) === String(playerId),
      players: match.players.map(entry => ({ name: entry.name, score: entry.score, framesWon: entry.framesWon, highestBreak: entry.highestBreak }))
    }))
  };
}

async function setAvatar(playerId, avatar) {
  if (!['cue-01', 'cue-02', 'cue-03', 'cue-04', 'cue-05', 'cue-06'].includes(avatar)) {
    throw new Error('Choose one of the available cue-ball avatars.');
  }
  const player = await SnookerPlayer.findByIdAndUpdate(playerId, { $set: { avatar } }, { new: true }).select('displayName avatar');
  if (!player) throw createError('Snooker profile not found.', 404);
  return { displayName: player.displayName, avatar: player.avatar };
}

async function getLeaderboard(groupJid = null) {
  const query = groupJid ? { groupJid } : {};
  const matches = await SnookerMatch.find(query).sort({ completedAt: -1 }).limit(500).lean();
  const totals = new Map();
  for (const match of matches) {
    for (const row of match.players) {
      const id = String(row.playerId);
      const item = totals.get(id) || { playerId: id, name: row.name, matches: 0, wins: 0, frames: 0, highestBreak: 0, points: 0 };
      item.matches++;
      if (String(match.winnerId) === id) item.wins++;
      item.frames += row.framesWon || 0;
      item.highestBreak = Math.max(item.highestBreak, row.highestBreak || 0);
      item.points += row.score || 0;
      totals.set(id, item);
    }
  }
  return [...totals.values()].sort((a, b) => b.wins - a.wins || b.highestBreak - a.highestBreak || b.points - a.points).slice(0, 25);
}

async function getMatchHistory(playerId) {
  const matches = await SnookerMatch.find({ 'players.playerId': playerId }).sort({ completedAt: -1 }).limit(50).lean();
  return matches.map(match => ({
    code: match.roomCode, completedAt: match.completedAt,
    winner: String(match.winnerId) === String(playerId),
    players: match.players.map(({ name, score, framesWon, highestBreak }) => ({ name, score, framesWon, highestBreak }))
  }));
}

function authorizeSocket(socket, room) {
  if (!room || String(room._id) !== String(socket.data.roomId)) throw createError('This socket is not authorized for that room.', 403);
  if (socket.data.role !== 'player' && socket.data.role !== 'spectator') throw createError('This Snooker role is invalid.', 403);
}

async function sendChat(socket, payload) {
  const room = await SnookerRoom.findById(socket.data.roomId).select('spectatorChat status');
  if (!room || !['waiting', 'playing'].includes(room.status)) return;
  if (socket.data.role === 'spectator' && !room.spectatorChat) throw createError('Spectator chat is disabled.', 403);
  const key = `${socket.data.roomId}:${socket.data.playerId}`;
  if ((lastChatAt.get(key) || 0) > Date.now() - 2000) throw createError('Please wait before sending another message.', 429);
  lastChatAt.set(key, Date.now());
  if (payload?.type === 'reaction') {
    if (!CHAT_EMOJIS.has(payload.value)) throw new Error('That reaction is not available.');
    realtimeNamespace.to(socket.data.roomId).emit('snooker:chat:event', { type: 'reaction', value: payload.value, role: socket.data.role });
    return;
  }
  const message = typeof payload?.message === 'string'
    ? payload.message.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 140)
    : '';
  if (!message) throw new Error('Write a short chat message.');
  const player = await SnookerPlayer.findById(socket.data.playerId).select('displayName avatar');
  realtimeNamespace.to(socket.data.roomId).emit('snooker:chat:event', {
    type: 'message', message, name: player?.displayName || 'Player', avatar: player?.avatar || 'cue-01', role: socket.data.role, at: Date.now()
  });
}

module.exports = {
  SESSION_COOKIE, normalizeIdentity, generateRoomCode, findActiveRoom, createRoom,
  createPlayerLink, createSpectatorLink, createHostLink, exchangeInvitation, verifySession,
  getRoomByCode, getPublicState, publicRooms, setRealtimeNamespace, publishRoom, leaveRoom, stopRoom,
  setReady, updateSettings, startMatch, takeShot, nextFrame, rematch,
  getProfile, setAvatar, getLeaderboard, getMatchHistory, authorizeSocket, sendChat, announceToGroup
};
