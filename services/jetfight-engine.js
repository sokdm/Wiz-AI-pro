const crypto = require('crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const JetfightInvitation = require('../models/JetfightInvitation');
const JetfightMatch = require('../models/JetfightMatch');
const JetfightPlayerProfile = require('../models/JetfightPlayerProfile');
const JetfightRoom = require('../models/JetfightRoom');
const TriviaPlayer = require('../models/TriviaPlayer');
const { cleanDisplayName, identityHash, normalizeIdentity } = require('./player-identity');
const {
  activeMembers,
  joinedMembers,
  assertCanJoin,
  assertHost,
  assertCanStart,
  validateMatchSettings,
  isSessionActive
} = require('./jetfight-rules');
const { announceToGroup } = require('./trivia-engine');
const gameRuntime = require('./jetfight-game-runtime');

const CHARACTERS = Object.freeze(['Nova', 'Bolt', 'Aero', 'Pixel']);
const COSMETIC_UNLOCKS = Object.freeze({
  standard: 0,
  'nebula-trail': 250,
  'prism-visor': 600,
  'solar-flare': 1200
});
const ACTIVE_STATUSES = ['waiting', 'match_ready', 'countdown', 'playing'];
const SESSION_STATUSES = [...ACTIVE_STATUSES, 'completed'];
const INVITATION_LIFETIME_MS = 10 * 60 * 1000;
const ROOM_LIFETIME_MS = 6 * 60 * 60 * 1000;
const SESSION_LIFETIME_SECONDS = 12 * 60 * 60;
const SESSION_COOKIE = 'wiz_jetfight_session';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const JOIN_ANNOUNCEMENT_INTERVAL_MS = 15 * 1000;
const joinAnnouncementAt = new Map();
let realtimeNamespace = null;

function requireSecret() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
    throw new Error('JWT_SECRET must be configured with at least 16 characters for game access.');
  }
  return process.env.JWT_SECRET;
}

function createError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function baseUrl() {
  const configured = process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL;
  const value = configured || (process.env.NODE_ENV !== 'production'
    ? `http://localhost:${process.env.PORT || 8090}`
    : '');
  if (!value) throw new Error('Set PUBLIC_APP_URL or RENDER_EXTERNAL_URL before creating a Jetfight room.');

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('PUBLIC_APP_URL must be a valid public HTTP(S) URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('PUBLIC_APP_URL must be an HTTP(S) origin without a path or credentials.');
  }
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') {
    throw new Error('PUBLIC_APP_URL must use HTTPS in production.');
  }
  return url.origin;
}

function generateRoomCode() {
  return Array.from({ length: 6 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
}

function activeSeatCountExpression() {
  return {
    $size: {
      $filter: {
        input: '$players',
        as: 'entry',
        cond: {
          $and: [
            { $ne: ['$$entry.kicked', true] },
            { $eq: [{ $ifNull: ['$$entry.leftAt', null] }, null] }
          ]
        }
      }
    }
  };
}

async function announcePlayerJoined(room, player) {
  const now = Date.now();
  const roomKey = String(room._id);
  const lastAnnouncementAt = joinAnnouncementAt.get(roomKey) || 0;
  if (now - lastAnnouncementAt < JOIN_ANNOUNCEMENT_INTERVAL_MS) return false;
  if (joinAnnouncementAt.size > 1000) {
    for (const [key, timestamp] of joinAnnouncementAt) {
      if (now - timestamp >= JOIN_ANNOUNCEMENT_INTERVAL_MS) joinAnnouncementAt.delete(key);
    }
  }
  joinAnnouncementAt.set(roomKey, now);
  const joinedCount = joinedMembers(room).length;
  return announceToGroup(
    room,
    `✅ ${cleanDisplayName(player.displayName)} joined Jetfight Arena ${room.code}. Players: ${joinedCount}/${room.maxPlayers}.`
  );
}

async function ensurePlayerProfile(playerId) {
  try {
    return await JetfightPlayerProfile.findOneAndUpdate(
      { playerId },
      { $setOnInsert: { playerId, preferredCharacter: 'Nova' } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    return JetfightPlayerProfile.findOne({ playerId });
  }
}

async function ensurePlayer(jid, displayName) {
  const hash = identityHash(jid);
  const update = {
    $set: { displayName: cleanDisplayName(displayName), lastSeenAt: new Date() }
  };
  try {
    return await TriviaPlayer.findOneAndUpdate(
      { identityHash: hash },
      update,
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    return TriviaPlayer.findOneAndUpdate({ identityHash: hash }, update, { new: true });
  }
}

async function expireStaleRooms(groupJid) {
  const now = new Date();
  const staleRooms = await JetfightRoom.find({
    groupJid,
    activeGroupJid: groupJid,
    status: { $in: ACTIVE_STATUSES },
    expiresAt: { $lte: now }
  }).select('_id');
  if (!staleRooms.length) return;

  const roomIds = staleRooms.map(room => room._id);
  await JetfightRoom.updateMany(
    { _id: { $in: roomIds }, status: { $in: ACTIVE_STATUSES } },
    { $set: { status: 'expired' }, $unset: { activeGroupJid: 1 } }
  );
  await JetfightInvitation.deleteMany({ roomId: { $in: roomIds } });
}

async function findActiveRoom(groupJid) {
  await expireStaleRooms(groupJid);
  return JetfightRoom.findOne({
    activeGroupJid: groupJid,
    status: { $in: ACTIVE_STATUSES },
    expiresAt: { $gt: new Date() }
  }).populate('players.playerId', 'displayName');
}

async function issueInvitation(room, playerId, role) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  await JetfightInvitation.deleteMany({ roomId: room._id, playerId, role, usedAt: null });
  await JetfightInvitation.create({
    tokenHash: crypto.createHash('sha256').update(rawToken).digest('hex'),
    roomId: room._id,
    playerId,
    role,
    expiresAt: new Date(Date.now() + INVITATION_LIFETIME_MS)
  });
  return `${baseUrl()}/api/jetfight/invitation?token=${rawToken}`;
}

async function createRoom({ groupJid, botUserId, hostJid, hostName }) {
  if (!groupJid || !groupJid.endsWith('@g.us')) {
    throw createError('Jetfight Arena can only be started in a WhatsApp group.');
  }
  requireSecret();
  await expireStaleRooms(groupJid);
  const active = await JetfightRoom.findOne({
    activeGroupJid: groupJid,
    status: { $in: ACTIVE_STATUSES },
    expiresAt: { $gt: new Date() }
  }).select('code');
  if (active) throw createError(`This group already has an active Jetfight room: ${active.code}.`, 409);

  const host = await ensurePlayer(hostJid, hostName);
  const hostProfile = await ensurePlayerProfile(host._id);
  const now = new Date();
  let room;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      room = await JetfightRoom.create({
        code: generateRoomCode(),
        activeGroupJid: groupJid,
        groupJid,
        botUserId,
        hostPlayerId: host._id,
        players: [{
          playerId: host._id,
          character: hostProfile.preferredCharacter,
          cosmetic: hostProfile.equippedCosmetic,
          ready: false,
          invitedAt: now,
          joinedAt: now
        }],
        expiresAt: new Date(now.getTime() + ROOM_LIFETIME_MS)
      });
      break;
    } catch (error) {
      if (error.code !== 11000) throw error;
      if (error.keyPattern?.activeGroupJid || String(error.message).includes('activeGroupJid')) {
        throw createError('This group already has an active Jetfight room.', 409);
      }
      if (attempt === 3) throw error;
    }
  }

  try {
    const hostUrl = await issueInvitation(room, host._id, 'host');
    return { room, hostUrl };
  } catch (error) {
    await JetfightRoom.updateOne(
      { _id: room._id },
      { $set: { status: 'cancelled', cancelledAt: new Date() }, $unset: { activeGroupJid: 1 } }
    );
    throw error;
  }
}

async function cancelRoom(roomId, hostPlayerId) {
  const room = await JetfightRoom.findOneAndUpdate(
    { _id: roomId, hostPlayerId, status: { $in: ACTIVE_STATUSES } },
    {
      $set: { status: 'cancelled', cancelledAt: new Date() },
      $unset: { activeGroupJid: 1 }
    },
    { new: true }
  );
  if (!room) throw createError('Only the current host can cancel an active Jetfight room.', 403);
  await JetfightInvitation.deleteMany({ roomId });
  gameRuntime.cancelMatch(room._id, 'room-cancelled');
  await publishRoom(room._id, 'jetfight:player:leave', { reason: 'room-cancelled' });
  await revokeRoomSockets(room._id);
  return room;
}

async function createPlayerLink(groupJid, roomCode, jid, displayName) {
  const room = await JetfightRoom.findOne({
    code: String(roomCode || '').toUpperCase(),
    groupJid,
    status: 'waiting',
    expiresAt: { $gt: new Date() }
  });
  if (!room) throw createError('No waiting Jetfight room with that code was found in this group.', 404);

  const player = await ensurePlayer(jid, displayName);
  const profile = await ensurePlayerProfile(player._id);
  let member = room.players.find(entry => String(entry.playerId) === String(player._id));
  assertCanJoin(room, player._id);

  if (member?.leftAt) {
    const rejoined = await JetfightRoom.updateOne(
      {
        _id: room._id,
        status: 'waiting',
        expiresAt: { $gt: new Date() },
        $expr: {
          $lt: [
            activeSeatCountExpression(),
            { $ifNull: ['$maxPlayers', 12] }
          ]
        },
        players: { $elemMatch: { playerId: player._id, kicked: false, leftAt: { $ne: null } } }
      },
      {
        $set: {
          'players.$[member].leftAt': null,
          'players.$[member].joinedAt': null,
          'players.$[member].ready': false
        },
        $inc: { 'players.$[member].sessionVersion': 1 }
      },
      { arrayFilters: [{ 'member.playerId': player._id, 'member.kicked': false }] }
    );
    if (!rejoined.modifiedCount) {
      const current = await JetfightRoom.findById(room._id);
      if (current && activeMembers(current).length >= (Number(current.maxPlayers) || 12)) {
        throw createError(`This Jetfight room is full (${current.maxPlayers} players maximum).`, 409);
      }
      throw createError('The room changed before you could rejoin.', 409);
    }
  } else if (!member) {
    const added = await JetfightRoom.updateOne(
      {
        _id: room._id,
        status: 'waiting',
        expiresAt: { $gt: new Date() },
        'players.playerId': { $ne: player._id },
        $expr: {
          $lt: [
            activeSeatCountExpression(),
            { $ifNull: ['$maxPlayers', 12] }
          ]
        }
      },
      {
        $push: {
          players: {
            playerId: player._id,
            character: profile.preferredCharacter,
            cosmetic: profile.equippedCosmetic,
            ready: false,
            invitedAt: new Date(),
            joinedAt: null,
            kicked: false,
            leftAt: null,
            sessionVersion: 0
          }
        }
      }
    );
    if (!added.modifiedCount) {
      const current = await JetfightRoom.findById(room._id);
      const currentMember = current?.players.find(entry => String(entry.playerId) === String(player._id));
      if (!currentMember) {
        const activeCount = current ? activeMembers(current).length : 0;
        const maxPlayers = Number(current?.maxPlayers) || 12;
        throw createError(activeCount >= maxPlayers
          ? `This Jetfight room is full (${maxPlayers} players maximum).`
          : 'The room changed before you could join.', 409);
      }
      if (currentMember.kicked) throw createError('You were removed from this Jetfight room and cannot rejoin.', 403);
    }
  }

  const refreshed = await JetfightRoom.findById(room._id);
  member = refreshed?.players.find(entry => String(entry.playerId) === String(player._id));
  if (!member || member.kicked || member.leftAt) {
    throw createError('The room membership could not be verified.', 403);
  }
  const playerUrl = await issueInvitation(refreshed, player._id, 'player');
  await publishRoom(refreshed._id, 'jetfight:player:join', { playerId: String(player._id) });
  return { room: refreshed, playerUrl };
}

async function createHostLink(roomCode, jid) {
  const playerId = await TriviaPlayer.findOne({ identityHash: identityHash(jid) }).select('_id');
  const room = await JetfightRoom.findOne({
    code: String(roomCode || '').toUpperCase(),
    status: { $in: ACTIVE_STATUSES },
    expiresAt: { $gt: new Date() }
  });
  if (!room || !playerId || String(room.hostPlayerId) !== String(playerId._id)) {
    throw createError('Only the current host can request a Jetfight host link.', 403);
  }
  return issueInvitation(room, room.hostPlayerId, 'host');
}

async function exchangeInvitation(rawToken) {
  if (typeof rawToken !== 'string' || !/^[a-f0-9]{64}$/i.test(rawToken)) {
    throw createError('This Jetfight link is invalid or expired. Request a fresh link in WhatsApp.', 401);
  }
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const invitation = await JetfightInvitation.findOneAndUpdate(
    { tokenHash, usedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: new Date() } },
    { new: true }
  );
  if (!invitation) throw createError('This Jetfight link is invalid, expired, or already used. Request a fresh link in WhatsApp.', 401);

  const room = await JetfightRoom.findById(invitation.roomId);
  if (!room || !ACTIVE_STATUSES.includes(room.status) || room.expiresAt <= new Date()) {
    throw createError('This Jetfight room is no longer available.', 410);
  }
  const player = await TriviaPlayer.findById(invitation.playerId);
  const member = room.players.find(entry => String(entry.playerId) === String(invitation.playerId));
  if (!player || !member || member.kicked || member.leftAt) {
    throw createError('Your access to this Jetfight room was removed.', 403);
  }
  if (invitation.role === 'host' && String(room.hostPlayerId) !== String(invitation.playerId)) {
    throw createError('This host link has been revoked. Request a fresh link in WhatsApp.', 403);
  }
  if (invitation.role === 'player' && room.status !== 'waiting') {
    throw createError('The match lobby has already closed.', 409);
  }

  let joined = false;
  if (!member.joinedAt) {
    const updated = await JetfightRoom.updateOne(
      {
        _id: room._id,
        status: invitation.role === 'player' ? 'waiting' : { $in: ACTIVE_STATUSES },
        players: {
          $elemMatch: {
            playerId: invitation.playerId,
            kicked: false,
            leftAt: null,
            joinedAt: null
          }
        }
      },
      { $set: { 'players.$[member].joinedAt': new Date() } },
      {
        arrayFilters: [{
          'member.playerId': invitation.playerId,
          'member.kicked': false,
          'member.leftAt': null,
          'member.joinedAt': null
        }]
      }
    );
    joined = Boolean(updated.modifiedCount);
  }

  const currentRoom = await JetfightRoom.findById(room._id);
  const currentMember = currentRoom?.players.find(entry => String(entry.playerId) === String(invitation.playerId));
  if (!currentRoom || !currentMember || currentMember.kicked || currentMember.leftAt ||
      !ACTIVE_STATUSES.includes(currentRoom.status)) {
    throw createError('The room changed before your link could be validated.', 403);
  }
  if (invitation.role === 'player' && currentRoom.status !== 'waiting') {
    throw createError('The match lobby has already closed.', 409);
  }

  const sessionToken = jwt.sign({
    roomId: String(currentRoom._id),
    playerId: String(invitation.playerId),
    sessionVersion: currentMember.sessionVersion
  }, requireSecret(), {
    expiresIn: SESSION_LIFETIME_SECONDS,
    issuer: 'wiz-ai-pro-jetfight',
    audience: 'wiz-ai-pro-jetfight-client'
  });
  await publishRoom(currentRoom._id, joined ? 'jetfight:player:join' : null, {
    playerId: String(invitation.playerId)
  });
  const announcementSent = joined
    ? await announcePlayerJoined(currentRoom, player)
    : false;
  return {
    sessionToken,
    room: currentRoom,
    playerId: String(invitation.playerId),
    role: invitation.role,
    joined,
    announcementSent
  };
}

async function verifySession(token) {
  if (typeof token !== 'string') throw createError('A Jetfight session is required.', 401);
  const claims = jwt.verify(token, requireSecret(), {
    issuer: 'wiz-ai-pro-jetfight',
    audience: 'wiz-ai-pro-jetfight-client'
  });
  const room = await JetfightRoom.findById(claims.roomId);
  if (!room || !SESSION_STATUSES.includes(room.status) || room.expiresAt <= new Date()) {
    throw createError('This Jetfight room is no longer available.', 410);
  }
  const member = room.players.find(entry => String(entry.playerId) === String(claims.playerId));
  if (!isSessionActive(member, claims)) {
    throw createError('Your access to this Jetfight room was removed.', 403);
  }
  return {
    room,
    playerId: String(claims.playerId),
    isHost: String(room.hostPlayerId) === String(claims.playerId)
  };
}

async function getRoomByCode(code) {
  return JetfightRoom.findOne({ code: String(code || '').toUpperCase() })
    .populate('players.playerId', 'displayName');
}

function achievementIds(stats) {
  const achievements = [];
  if (stats.matchesCompleted >= 1) achievements.push('first-flight');
  if (stats.successfulTags >= 10) achievements.push('tag-specialist');
  if (stats.wins >= 5) achievements.push('arena-champion');
  return achievements;
}

function getUnlockedCosmetics(totalXp) {
  return Object.entries(COSMETIC_UNLOCKS)
    .filter(([, threshold]) => totalXp >= threshold)
    .map(([cosmetic]) => cosmetic);
}

async function getPlayerProfile(playerId) {
  const objectId = new mongoose.Types.ObjectId(String(playerId));
  await ensurePlayerProfile(objectId);
  const [recordedStats] = await JetfightMatch.aggregate([
    { $unwind: '$players' },
    { $match: { 'players.playerId': objectId } },
    {
      $group: {
        _id: null,
        matchesPlayed: { $sum: 1 },
        matchesCompleted: { $sum: 1 },
        totalPoints: { $sum: '$players.score' },
        successfulTags: { $sum: '$players.tags' },
        wins: { $sum: { $cond: ['$players.isWinner', 1, 0] } },
        totalXp: { $sum: '$players.xpEarned' }
      }
    }
  ]);
  const stats = {
    matchesPlayed: recordedStats?.matchesPlayed || 0,
    matchesCompleted: recordedStats?.matchesCompleted || 0,
    totalPoints: recordedStats?.totalPoints || 0,
    successfulTags: recordedStats?.successfulTags || 0,
    wins: recordedStats?.wins || 0,
    totalXp: recordedStats?.totalXp || 0
  };
  const unlockedCosmetics = getUnlockedCosmetics(stats.totalXp);
  const updatedProfile = await JetfightPlayerProfile.findOneAndUpdate(
    { playerId: objectId },
    { $addToSet: { unlockedCosmetics: { $each: unlockedCosmetics } } },
    { new: true }
  );
  if (!updatedProfile) throw new Error('The Jetfight profile could not be loaded.');
  const recentMatches = await JetfightMatch.find({ 'players.playerId': objectId })
    .sort({ completedAt: -1 })
    .limit(10)
    .lean();

  return {
    preferredCharacter: updatedProfile.preferredCharacter,
    equippedCosmetic: updatedProfile.equippedCosmetic,
    unlockedCosmetics: updatedProfile.unlockedCosmetics,
    ...stats,
    achievements: achievementIds(stats),
    recentMatches: recentMatches.map(match => {
      const result = match.players.find(entry => String(entry.playerId) === String(objectId));
      return {
        roomCode: match.roomCode,
        arena: match.arena,
        completedAt: match.completedAt,
        durationSeconds: match.durationSeconds,
        completionReason: match.completionReason,
        place: result.place,
        score: result.score,
        tags: result.tags,
        xpEarned: result.xpEarned
      };
    })
  };
}

async function getGroupLeaderboard(groupJid) {
  return JetfightMatch.aggregate([
    { $match: { groupJid } },
    { $sort: { completedAt: -1 } },
    { $unwind: '$players' },
    {
      $group: {
        _id: '$players.playerId',
        name: { $first: '$players.name' },
        matchesPlayed: { $sum: 1 },
        wins: { $sum: { $cond: ['$players.isWinner', 1, 0] } },
        totalPoints: { $sum: '$players.score' },
        successfulTags: { $sum: '$players.tags' },
        totalXp: { $sum: '$players.xpEarned' }
      }
    },
    { $sort: { wins: -1, totalPoints: -1, totalXp: -1, name: 1 } },
    { $limit: 12 },
    {
      $project: {
        _id: 0,
        name: 1,
        matchesPlayed: 1,
        wins: 1,
        totalPoints: 1,
        successfulTags: 1,
        totalXp: 1
      }
    }
  ]);
}

async function getPublicState(room, playerId) {
  const populated = room.players?.[0]?.playerId?.displayName
    ? room
    : await room.populate('players.playerId', 'displayName');
  const players = activeMembers(populated).map(member => ({
    id: String(member.playerId._id || member.playerId),
    name: member.playerId.displayName || 'Player',
    character: member.character,
    cosmetic: member.cosmetic || 'standard',
    ready: Boolean(member.ready),
    joined: Boolean(member.joinedAt),
    score: Number(member.score) || 0,
    tags: Number(member.tags) || 0,
    isHost: String(populated.hostPlayerId) === String(member.playerId._id || member.playerId)
  }));
  return {
    id: String(populated._id),
    code: populated.code,
    status: populated.status,
    arena: populated.arena,
    arenaLabel: 'Neon Hangar',
    matchSettings: populated.matchSettings,
    match: populated.match ? {
      countdownEndsAt: populated.match.countdownEndsAt,
      matchId: populated.match.matchId,
      startedAt: populated.match.startedAt,
      endsAt: populated.match.endsAt,
      completedAt: populated.match.completedAt,
      durationSeconds: populated.match.durationSeconds,
      completionReason: populated.match.completionReason,
      results: (populated.match.results || []).map(result => ({
        playerId: String(result.playerId._id || result.playerId),
        name: result.name,
        character: result.character,
        score: result.score,
        tags: result.tags,
        place: result.place,
        xpEarned: result.xpEarned || 0,
        isWinner: Boolean(result.isWinner)
      }))
    } : null,
    minPlayers: populated.minPlayers,
    maxPlayers: populated.maxPlayers,
    playerCount: players.length,
    joinedCount: players.filter(player => player.joined).length,
    players,
    playerId: playerId ? String(playerId) : null,
    isHost: String(populated.hostPlayerId) === String(playerId),
    startedAt: populated.startedAt,
    expiresAt: populated.expiresAt
  };
}

function setRealtimeNamespace(namespace) {
  realtimeNamespace = namespace;
}

async function publishRoom(roomId, eventName = null, eventPayload = {}) {
  if (!realtimeNamespace) return;
  try {
    const room = await JetfightRoom.findById(roomId).populate('players.playerId', 'displayName');
    if (!room) return;
    const roomName = String(room._id);
    const sockets = await realtimeNamespace.in(roomName).fetchSockets();
    for (const socket of sockets) {
      socket.emit('jetfight:room:update', await getPublicState(room, socket.data.playerId));
    }
    if (eventName) realtimeNamespace.to(roomName).emit(eventName, eventPayload);
  } catch (error) {
    console.error(`[Jetfight] Realtime room update failed (${error.name || 'Error'}).`);
  }
}

async function revokePlayerSockets(roomId, playerId) {
  if (!realtimeNamespace) return;
  const sockets = await realtimeNamespace.in(String(roomId)).fetchSockets();
  for (const socket of sockets) {
    if (socket.data.playerId === String(playerId)) {
      socket.emit('jetfight:session:revoked');
      socket.disconnect(true);
    }
  }
}

async function revokeRoomSockets(roomId) {
  if (!realtimeNamespace) return;
  const sockets = await realtimeNamespace.in(String(roomId)).fetchSockets();
  for (const socket of sockets) {
    socket.emit('jetfight:session:revoked');
    socket.disconnect(true);
  }
}

async function setPlayerReady(room, playerId, ready) {
  if (typeof ready !== 'boolean') throw createError('Readiness must be true or false.');
  if (room.status !== 'waiting') throw createError('Readiness can only change while the lobby is open.', 409);
  const updated = await JetfightRoom.findOneAndUpdate(
    {
      _id: room._id,
      status: 'waiting',
      expiresAt: { $gt: new Date() },
      players: { $elemMatch: { playerId, kicked: false, leftAt: null, joinedAt: { $ne: null } } }
    },
    { $set: { 'players.$[member].ready': ready } },
    {
      new: true,
      arrayFilters: [{
        'member.playerId': playerId,
        'member.kicked': false,
        'member.leftAt': null,
        'member.joinedAt': { $ne: null }
      }]
    }
  );
  if (!updated) throw createError('You must join the room before marking ready.', 403);
  await publishRoom(updated._id, 'jetfight:player:ready', { playerId: String(playerId), ready });
  return updated;
}

async function selectCharacter(room, playerId, character) {
  if (!CHARACTERS.includes(character)) throw createError('Choose Nova, Bolt, Aero, or Pixel.');
  if (room.status !== 'waiting') throw createError('Characters can only change while the lobby is open.', 409);
  const updated = await JetfightRoom.findOneAndUpdate(
    {
      _id: room._id,
      status: 'waiting',
      players: { $elemMatch: { playerId, kicked: false, leftAt: null, joinedAt: { $ne: null } } }
    },
    { $set: { 'players.$[member].character': character } },
    {
      new: true,
      arrayFilters: [{
        'member.playerId': playerId,
        'member.kicked': false,
        'member.leftAt': null,
        'member.joinedAt': { $ne: null }
      }]
    }
  );
  if (!updated) throw createError('You must join the room before selecting a character.', 403);
  await JetfightPlayerProfile.updateOne(
    { playerId },
    { $set: { preferredCharacter: character } },
    { upsert: true, setDefaultsOnInsert: true }
  );
  await publishRoom(updated._id, 'jetfight:character:select', {
    playerId: String(playerId),
    character
  });
  return updated;
}

async function selectCosmetic(room, playerId, cosmetic) {
  if (!Object.prototype.hasOwnProperty.call(COSMETIC_UNLOCKS, cosmetic)) {
    throw createError('Choose a valid Jetfight cosmetic.');
  }
  if (room.status !== 'waiting') throw createError('Cosmetics can only change while the lobby is open.', 409);
  const profile = await JetfightPlayerProfile.findOne({ playerId });
  if (!profile || !profile.unlockedCosmetics.includes(cosmetic)) {
    throw createError('That cosmetic has not been unlocked yet.', 403);
  }
  const updated = await JetfightRoom.findOneAndUpdate(
    {
      _id: room._id,
      status: 'waiting',
      players: { $elemMatch: { playerId, kicked: false, leftAt: null, joinedAt: { $ne: null } } }
    },
    { $set: { 'players.$[member].cosmetic': cosmetic } },
    {
      new: true,
      arrayFilters: [{
        'member.playerId': playerId,
        'member.kicked': false,
        'member.leftAt': null,
        'member.joinedAt': { $ne: null }
      }]
    }
  );
  if (!updated) throw createError('You must join the room before selecting a cosmetic.', 403);
  await JetfightPlayerProfile.updateOne({ playerId }, { $set: { equippedCosmetic: cosmetic } });
  await publishRoom(updated._id, 'jetfight:cosmetic:select', {
    playerId: String(playerId),
    cosmetic
  });
  return updated;
}

async function setMatchSettings(room, hostPlayerId, requestedSettings) {
  assertHost(room, hostPlayerId);
  if (room.status !== 'waiting') {
    throw createError('Match settings can only change while the lobby is open.', 409);
  }
  const settings = validateMatchSettings(room, requestedSettings);
  const updated = await JetfightRoom.findOneAndUpdate(
    {
      _id: room._id,
      hostPlayerId,
      status: 'waiting',
      expiresAt: { $gt: new Date() },
      $expr: { $lte: [activeSeatCountExpression(), settings.maxPlayers] }
    },
    {
      $set: {
        maxPlayers: settings.maxPlayers,
        arena: settings.arena,
        'matchSettings.roundDurationSeconds': settings.roundDurationSeconds,
        'matchSettings.scoreTarget': settings.scoreTarget
      }
    },
    { new: true }
  );
  if (!updated) {
    const current = await JetfightRoom.findById(room._id);
    if (!current || String(current.hostPlayerId) !== String(hostPlayerId)) {
      throw createError('Only the current host can change Jetfight match settings.', 403);
    }
    if (current.status !== 'waiting') {
      throw createError('Match settings can only change while the lobby is open.', 409);
    }
    if (activeMembers(current).length > settings.maxPlayers) {
      throw createError('Maximum room capacity cannot be lower than the number of reserved seats.', 409);
    }
    throw createError('The room changed before settings could be saved.', 409);
  }
  await publishRoom(updated._id, 'jetfight:settings:update', {
    maxPlayers: settings.maxPlayers,
    arena: settings.arena,
    roundDurationSeconds: settings.roundDurationSeconds,
    scoreTarget: settings.scoreTarget
  });
  return updated;
}

async function removePlayer(room, hostPlayerId, targetPlayerId) {
  assertHost(room, hostPlayerId);
  if (!['waiting', 'match_ready', 'countdown', 'playing'].includes(room.status)) {
    throw createError('Players cannot be removed after the match has completed.', 409);
  }
  if (String(targetPlayerId) === String(room.hostPlayerId)) throw createError('The host cannot remove themselves.');

  const updated = await JetfightRoom.findOneAndUpdate(
    {
      _id: room._id,
      status: { $in: ['waiting', 'match_ready', 'countdown', 'playing'] },
      players: { $elemMatch: { playerId: targetPlayerId, kicked: false, leftAt: null } }
    },
    {
      $set: { 'players.$[member].kicked': true, 'players.$[member].ready': false },
      $inc: { 'players.$[member].sessionVersion': 1 }
    },
    {
      new: true,
      arrayFilters: [{ 'member.playerId': targetPlayerId, 'member.kicked': false }]
    }
  );
  if (!updated) throw createError('That player is not active in this room.', 404);
  await JetfightInvitation.deleteMany({ roomId: room._id, playerId: targetPlayerId });
  await revokePlayerSockets(room._id, targetPlayerId);
  gameRuntime.markPlayerLeft(updated._id, targetPlayerId);
  await publishRoom(updated._id, 'jetfight:player:remove', { playerId: String(targetPlayerId) });
  return updated;
}

async function leaveRoom(room, playerId) {
  if (String(room.hostPlayerId) === String(playerId)) {
    const cancelled = await JetfightRoom.findOneAndUpdate(
      { _id: room._id, hostPlayerId: playerId, status: { $in: ACTIVE_STATUSES } },
      {
        $set: { status: 'cancelled', cancelledAt: new Date() },
        $unset: { activeGroupJid: 1 }
      },
      { new: true }
    );
    if (!cancelled) throw createError('The room is no longer active.', 409);
    await JetfightInvitation.deleteMany({ roomId: room._id });
    gameRuntime.cancelMatch(room._id, 'host-left');
    await publishRoom(cancelled._id, 'jetfight:player:leave', { playerId: String(playerId), roomCancelled: true });
    await revokeRoomSockets(room._id);
    return { room: cancelled, roomCancelled: true };
  }

  const updated = await JetfightRoom.findOneAndUpdate(
    {
      _id: room._id,
      status: { $in: ACTIVE_STATUSES },
      players: { $elemMatch: { playerId, kicked: false, leftAt: null } }
    },
    {
      $set: { 'players.$[member].leftAt': new Date(), 'players.$[member].ready': false },
      $inc: { 'players.$[member].sessionVersion': 1 }
    },
    {
      new: true,
      arrayFilters: [{ 'member.playerId': playerId, 'member.kicked': false, 'member.leftAt': null }]
    }
  );
  if (!updated) throw createError('You are no longer an active player in this room.', 403);
  await JetfightInvitation.deleteMany({ roomId: room._id, playerId });
  await revokePlayerSockets(room._id, playerId);
  gameRuntime.markPlayerLeft(updated._id, playerId);
  await publishRoom(updated._id, 'jetfight:player:leave', { playerId: String(playerId) });
  return { room: updated, roomCancelled: false };
}

async function startMatch(room, hostPlayerId) {
  assertHost(room, hostPlayerId);
  const startableStatuses = ['waiting', 'match_ready'];
  if (!startableStatuses.includes(room.status)) {
    throw createError('This lobby has already been started or closed.', 409);
  }
  assertCanStart(room);

  const activeJoined = {
    $filter: {
      input: '$players',
      as: 'member',
      cond: {
        $and: [
          { $eq: ['$$member.kicked', false] },
          { $eq: [{ $ifNull: ['$$member.leftAt', null] }, null] },
          { $ne: [{ $ifNull: ['$$member.joinedAt', null] }, null] }
        ]
      }
    }
  };
  const readyJoined = {
    $filter: {
      input: '$players',
      as: 'member',
      cond: {
        $and: [
          { $eq: ['$$member.kicked', false] },
          { $eq: [{ $ifNull: ['$$member.leftAt', null] }, null] },
          { $ne: [{ $ifNull: ['$$member.joinedAt', null] }, null] },
          { $eq: ['$$member.ready', true] }
        ]
      }
    }
  };
  const startedAt = new Date();
  const matchId = crypto.randomBytes(16).toString('hex');
  const updated = await JetfightRoom.findOneAndUpdate(
    {
      _id: room._id,
      hostPlayerId,
      status: { $in: startableStatuses },
      expiresAt: { $gt: startedAt },
      $expr: {
        $and: [
          { $gte: [{ $size: activeJoined }, 2] },
          { $eq: [{ $size: activeJoined }, { $size: readyJoined }] }
        ]
      }
    },
    {
      $set: {
        status: 'countdown',
        startedAt,
        match: {
          matchId,
          countdownEndsAt: new Date(startedAt.getTime() + 3000),
          startedAt: null,
          endsAt: null,
          completedAt: null,
          durationSeconds: 0,
          completionReason: null,
          results: []
        },
        'players.$[member].score': 0,
        'players.$[member].tags': 0
      }
    },
    {
      new: true,
      arrayFilters: [{ 'member.kicked': false, 'member.leftAt': null, 'member.joinedAt': { $ne: null } }]
    }
  );
  if (!updated) {
    throw createError('At least two players must have joined, and every joined player must be ready.', 409);
  }
  try {
    await gameRuntime.startMatch(updated);
  } catch (error) {
    gameRuntime.cancelMatch(updated._id, 'match-start-failed', false);
    await JetfightRoom.updateOne(
      { _id: updated._id, status: 'countdown' },
      { $set: { status: 'waiting', startedAt: null, match: null } }
    );
    await publishRoom(updated._id);
    throw error;
  }
  await publishRoom(updated._id, 'jetfight:game:countdown', {
    status: 'countdown',
    countdownEndsAt: updated.match.countdownEndsAt
  });
  return updated;
}

async function replayMatch(room, hostPlayerId) {
  assertHost(room, hostPlayerId);
  if (room.status !== 'completed') {
    throw createError('Only a completed Jetfight room can be started again.', 409);
  }
  const now = new Date();
  let updated;
  try {
    updated = await JetfightRoom.findOneAndUpdate(
      {
        _id: room._id,
        hostPlayerId,
        status: 'completed',
        expiresAt: { $gt: now }
      },
      {
        $set: {
          status: 'waiting',
          activeGroupJid: room.groupJid,
          expiresAt: new Date(now.getTime() + ROOM_LIFETIME_MS),
          startedAt: null,
          match: null,
          'players.$[member].ready': false
        }
      },
      {
        new: true,
        arrayFilters: [{ 'member.kicked': false, 'member.leftAt': null }]
      }
    );
  } catch (error) {
    if (error.code === 11000) {
      throw createError('This group already has another active Jetfight room.', 409);
    }
    throw error;
  }
  if (!updated) throw createError('This Jetfight room expired or changed before it could be reopened.', 409);
  await publishRoom(updated._id, 'jetfight:room:replay', { roomCode: updated.code });
  return updated;
}

module.exports = {
  CHARACTERS,
  SESSION_COOKIE,
  normalizeIdentity,
  identityHash,
  generateRoomCode,
  findActiveRoom,
  createRoom,
  cancelRoom,
  createPlayerLink,
  createHostLink,
  exchangeInvitation,
  verifySession,
  getRoomByCode,
  getPublicState,
  getPlayerProfile,
  getGroupLeaderboard,
  getUnlockedCosmetics,
  setRealtimeNamespace,
  publishRoom,
  setPlayerReady,
  selectCharacter,
  selectCosmetic,
  setMatchSettings,
  removePlayer,
  leaveRoom,
  startMatch,
  replayMatch,
  ensurePlayerProfile,
  announceToGroup
};
