const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const TriviaAnswer = require('../models/TriviaAnswer');
const TriviaInvitation = require('../models/TriviaInvitation');
const TriviaPlayer = require('../models/TriviaPlayer');
const TriviaResult = require('../models/TriviaResult');
const TriviaRoom = require('../models/TriviaRoom');
const { fetchTriviaQuestions, CATEGORIES } = require('./trivia-provider');

const activeBotSockets = new Map();
const questionTimers = new Map();
const INVITATION_LIFETIME_MS = 10 * 60 * 1000;
const SESSION_LIFETIME_SECONDS = 12 * 60 * 60;
let realtimeServer = null;

function requireSecret() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
    throw new Error('JWT_SECRET must be configured with at least 16 characters for game access.');
  }
  return process.env.JWT_SECRET;
}

function normalizeIdentity(jid) {
  if (typeof jid !== 'string' || !jid.includes('@')) {
    throw new Error('Could not verify the WhatsApp participant identity.');
  }
  const [user, server] = jid.trim().split('@');
  return `${user.split(':')[0]}@${server}`.toLowerCase();
}

function identityHash(jid) {
  return crypto.createHmac('sha256', requireSecret())
    .update(`trivia-player:${normalizeIdentity(jid)}`)
    .digest('hex');
}

function cleanDisplayName(value) {
  const name = typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24)
    : '';
  return name || 'Player';
}

function calculatePoints(isCorrect, answeredAt, deadline, secondsPerQuestion) {
  if (!isCorrect) return 0;
  const remainingMs = Math.max(0, new Date(deadline).getTime() - new Date(answeredAt).getTime());
  return 1000 + Math.floor(400 * remainingMs / (secondsPerQuestion * 1000));
}

function baseUrl() {
  const configured = process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL;
  const value = configured || (process.env.NODE_ENV !== 'production'
    ? `http://localhost:${process.env.PORT || 8090}`
    : '');
  if (!value) {
    throw new Error('Set PUBLIC_APP_URL or RENDER_EXTERNAL_URL before creating a game.');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('PUBLIC_APP_URL must be a valid public HTTP(S) URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('PUBLIC_APP_URL must be a public HTTP(S) origin without a path or credentials.');
  }
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') {
    throw new Error('PUBLIC_APP_URL must use HTTPS in production.');
  }
  return url.origin;
}

function createRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 6 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
}

async function findActiveRoom(groupJid) {
  return TriviaRoom.findOne({ activeGroupJid: groupJid, status: { $in: ['waiting', 'preparing', 'in_progress', 'finishing'] } });
}

async function ensurePlayer(jid, displayName) {
  const hash = identityHash(jid);
  try {
    return await TriviaPlayer.findOneAndUpdate(
      { identityHash: hash },
      { $set: { displayName: cleanDisplayName(displayName), lastSeenAt: new Date() } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    return TriviaPlayer.findOneAndUpdate(
      { identityHash: hash },
      { $set: { displayName: cleanDisplayName(displayName), lastSeenAt: new Date() } },
      { new: true }
    );
  }
}

async function issueInvitation(room, playerId, role) {
  const applicationUrl = baseUrl();
  const rawToken = crypto.randomBytes(32).toString('hex');
  await TriviaInvitation.deleteMany({ roomId: room._id, playerId, role, usedAt: null });
  await TriviaInvitation.create({
    tokenHash: crypto.createHash('sha256').update(rawToken).digest('hex'),
    roomId: room._id,
    playerId,
    role,
    expiresAt: new Date(Date.now() + INVITATION_LIFETIME_MS)
  });
  return `${applicationUrl}/trivia.html?token=${rawToken}`;
}

async function createRoom({ groupJid, botUserId, hostJid, hostName }) {
  if (!groupJid || !groupJid.endsWith('@g.us')) throw new Error('Trivia Clash can only be started in a WhatsApp group.');
  requireSecret();
  const active = await findActiveRoom(groupJid);
  if (active) throw new Error(`This group already has an active game: ${active.code}.`);

  const host = await ensurePlayer(hostJid, hostName);
  let room;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      room = await TriviaRoom.create({
        code: createRoomCode(),
        activeGroupJid: groupJid,
        groupJid,
        botUserId,
        hostPlayerId: host._id,
        players: [{ playerId: host._id, ready: true }]
      });
      break;
    } catch (error) {
      if (error.code !== 11000 || attempt === 3) {
        if (error.code === 11000 && error.keyPattern?.activeGroupJid) {
          throw new Error('This group already has an active game.');
        }
        throw error;
      }
    }
  }

  try {
    const hostUrl = await issueInvitation(room, host._id, 'host');
    return { room, hostUrl };
  } catch (error) {
    await TriviaRoom.deleteOne({ _id: room._id });
    throw error;
  }
}

async function cancelRoom(roomId) {
  const room = await TriviaRoom.findOneAndUpdate(
    { _id: roomId, status: { $in: ['waiting', 'preparing'] } },
    { $set: { status: 'cancelled' }, $unset: { activeGroupJid: 1 } },
    { new: true }
  );
  if (room) await TriviaInvitation.deleteMany({ roomId });
  return Boolean(room);
}

async function createHostLink(roomCode, jid) {
  const room = await TriviaRoom.findOne({ code: String(roomCode).toUpperCase(), status: { $in: ['waiting', 'preparing', 'in_progress'] } });
  if (!room || String(room.hostPlayerId) !== String(await findPlayerId(jid))) {
    throw new Error('Only the current host can request a host dashboard link.');
  }
  return issueInvitation(room, room.hostPlayerId, 'host');
}

async function findPlayerId(jid) {
  const player = await TriviaPlayer.findOne({ identityHash: identityHash(jid) }).select('_id');
  return player?._id || null;
}

async function createPlayerLink(groupJid, roomCode, jid, displayName) {
  const room = await TriviaRoom.findOne({
    code: String(roomCode || '').toUpperCase(),
    groupJid,
    status: 'waiting'
  });
  if (!room) throw new Error('No waiting game with that code was found in this group.');
  const player = await ensurePlayer(jid, displayName);
  const existing = room.players.find(entry => String(entry.playerId) === String(player._id));
  if (existing?.kicked) throw new Error('You were removed from this game and cannot rejoin.');
  if (!existing) {
    const updated = await TriviaRoom.updateOne(
      { _id: room._id, status: 'waiting', 'players.playerId': { $ne: player._id } },
      { $push: { players: { playerId: player._id, ready: false } } }
    );
    if (!updated.modifiedCount) {
      const current = await TriviaRoom.findById(room._id);
      if (!current?.players.some(entry => String(entry.playerId) === String(player._id))) {
        throw new Error('The game started before you could join. Ask the host for another round.');
      }
    }
  }
  const refreshed = await TriviaRoom.findById(room._id);
  const membership = refreshed.players.find(entry => String(entry.playerId) === String(player._id));
  if (membership?.kicked) throw new Error('You were removed from this game and cannot rejoin.');
  const playerUrl = await issueInvitation(refreshed, player._id, 'player');
  return { room: refreshed, playerUrl };
}

async function exchangeInvitation(rawToken) {
  if (typeof rawToken !== 'string' || !/^[a-f0-9]{64}$/i.test(rawToken)) {
    throw new Error('This game link is invalid or has expired. Request a fresh link in WhatsApp.');
  }
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const invitation = await TriviaInvitation.findOneAndUpdate(
    { tokenHash, usedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: new Date() } },
    { new: true }
  );
  if (!invitation) throw new Error('This game link is invalid, expired, or already used. Request a fresh link in WhatsApp.');

  const room = await TriviaRoom.findById(invitation.roomId);
  if (!room || !['waiting', 'preparing', 'in_progress'].includes(room.status)) {
    throw new Error('This game is no longer available.');
  }
  const player = await TriviaPlayer.findById(invitation.playerId);
  if (!player) throw new Error('The verified player record could not be found.');
  const currentPlayer = room.players.find(entry => String(entry.playerId) === String(player._id));
  if (currentPlayer?.kicked) throw new Error('You were removed from this game and cannot rejoin.');
  if (invitation.role === 'host' && String(room.hostPlayerId) !== String(player._id)) {
    throw new Error('This host link has been revoked. Request a fresh link from the current host.');
  }
  if (invitation.role === 'player' && room.status !== 'waiting') {
    throw new Error('The game already started. Ask the host to open another round.');
  }
  let joined = false;
  if (!currentPlayer) {
    const updated = await TriviaRoom.updateOne(
      { _id: room._id, status: 'waiting', 'players.playerId': { $ne: player._id } },
      { $push: { players: { playerId: player._id, ready: false, joinedAt: new Date() } } }
    );
    if (!updated.modifiedCount) {
      throw new Error('The game changed before you joined. Request a new link in WhatsApp.');
    }
    joined = true;
  } else if (!currentPlayer.joinedAt) {
    const updated = await TriviaRoom.updateOne(
      {
        _id: room._id,
        ...(invitation.role === 'player' ? { status: 'waiting' } : {}),
        players: { $elemMatch: { playerId: player._id, kicked: false, joinedAt: null } }
      },
      { $set: { 'players.$[player].joinedAt': new Date() } },
      { arrayFilters: [{ 'player.playerId': player._id, 'player.kicked': false, 'player.joinedAt': null }] }
    );
    joined = Boolean(updated.modifiedCount);
  }
  const joinedRoom = await TriviaRoom.findById(room._id);
  const joinedMember = joinedRoom?.players.find(entry => String(entry.playerId) === String(player._id));
  if (!joinedMember || joinedMember.kicked || (invitation.role === 'player' && joinedRoom.status !== 'waiting')) {
    throw new Error('The game changed before you joined. Request a fresh link in WhatsApp.');
  }
  const sessionToken = jwt.sign({
    roomId: String(room._id),
    playerId: String(player._id)
  }, requireSecret(), {
    expiresIn: SESSION_LIFETIME_SECONDS,
    issuer: 'wiz-ai-pro-trivia',
    audience: 'wiz-ai-pro-trivia-client'
  });
  await publishRoom(room._id);
  return {
    sessionToken,
    room: joinedRoom,
    playerId: String(player._id),
    role: invitation.role,
    joined: invitation.role === 'player' && joined
  };
}

async function verifySession(token) {
  if (typeof token !== 'string') throw new Error('Game session required.');
  const claims = jwt.verify(token, requireSecret(), {
    issuer: 'wiz-ai-pro-trivia',
    audience: 'wiz-ai-pro-trivia-client'
  });
  const room = await TriviaRoom.findById(claims.roomId);
  if (!room || !['waiting', 'preparing', 'in_progress', 'finishing', 'completed'].includes(room.status)) {
    throw new Error('The game is no longer available.');
  }
  const member = room.players.find(entry => String(entry.playerId) === String(claims.playerId));
  if (!member || member.kicked) throw new Error('Your access to this game was removed.');
  return { room, playerId: String(claims.playerId), isHost: String(room.hostPlayerId) === String(claims.playerId) };
}

async function getRoomByCode(code) {
  return TriviaRoom.findOne({ code: String(code || '').toUpperCase() }).populate('players.playerId', 'displayName');
}

async function getPublicState(room, playerId) {
  const populated = room.players?.[0]?.playerId?.displayName
    ? room
    : await room.populate('players.playerId', 'displayName');
  let visibleTotals = new Map();
  let completedResults = [];
  if (populated.status === 'in_progress' || populated.status === 'finishing') {
    const closedAnswers = await TriviaAnswer.aggregate([
      { $match: { roomId: populated._id, questionIndex: { $lt: populated.currentQuestionIndex } } },
      {
        $group: {
          _id: '$playerId',
          score: { $sum: '$pointsAwarded' },
          correctAnswers: { $sum: { $cond: ['$isCorrect', 1, 0] } }
        }
      }
    ]);
    visibleTotals = new Map(closedAnswers.map(total => [String(total._id), total]));
  } else if (populated.status === 'completed') {
    completedResults = await TriviaResult.find({ roomId: populated._id })
      .sort({ rank: 1 })
      .select('playerId displayName score correctAnswers rank')
      .lean();
    visibleTotals = new Map(completedResults.map(result => [String(result.playerId), result]));
  }
  const players = populated.players
    .filter(entry => !entry.kicked && entry.joinedAt)
    .map(entry => ({
      id: String(entry.playerId._id || entry.playerId),
      name: entry.playerId.displayName || 'Player',
      ready: Boolean(entry.ready),
      score: visibleTotals.get(String(entry.playerId._id || entry.playerId))?.score || 0,
      correctAnswers: visibleTotals.get(String(entry.playerId._id || entry.playerId))?.correctAnswers || 0,
      isHost: String(populated.hostPlayerId) === String(entry.playerId._id || entry.playerId)
    }))
    .sort((a, b) => Number(b.isHost) - Number(a.isHost) || b.score - a.score || a.name.localeCompare(b.name));

  const state = {
    code: populated.code,
    status: populated.status,
    category: populated.settings.category,
    settings: populated.settings,
    source: 'Open Trivia Database',
    currentQuestionIndex: populated.currentQuestionIndex,
    totalQuestions: populated.questions.length,
    questionDeadline: populated.questionDeadline,
    players,
    isHost: Boolean(playerId) && String(populated.hostPlayerId) === String(playerId),
    playerId: playerId ? String(playerId) : null,
    startedAt: populated.startedAt,
    completedAt: populated.completedAt,
    lastRoundResult: null,
    question: null
  };

  if (populated.status === 'in_progress' && populated.questions[populated.currentQuestionIndex]) {
    const question = populated.questions[populated.currentQuestionIndex];
    state.question = {
      index: populated.currentQuestionIndex,
      text: question.question,
      options: question.options,
      deadline: populated.questionDeadline
    };
    state.answerSubmitted = playerId
      ? Boolean(await TriviaAnswer.exists({
        roomId: populated._id,
        playerId,
        questionIndex: populated.currentQuestionIndex
      }))
      : false;
  }
  if (populated.lastRoundResult) {
    const resultPlayers = new Map(populated.lastRoundResult.players.map(entry => [
      String(entry.playerId),
      entry
    ]));
    const resultQuestion = populated.questions[populated.lastRoundResult.questionIndex];
    state.lastRoundResult = {
      questionIndex: populated.lastRoundResult.questionIndex,
      correctAnswer: resultQuestion?.options[populated.lastRoundResult.correctIndex] || '',
      players: players.map(player => {
        const answer = resultPlayers.get(player.id);
        return {
          playerId: player.id,
          name: player.name,
          selectedIndex: answer?.selectedIndex ?? null,
          isCorrect: Boolean(answer?.isCorrect),
          pointsAwarded: answer?.pointsAwarded || 0
        };
      })
    };
  }
  if (populated.status === 'completed') {
    state.results = completedResults.map(result => ({
      playerId: String(result.playerId),
      name: result.displayName,
      score: result.score,
      correctAnswers: result.correctAnswers,
      rank: result.rank
    }));
  }
  return state;
}

function setRealtimeServer(io) {
  realtimeServer = io;
}

function registerBotSocket(userId, sock) {
  activeBotSockets.set(String(userId), sock);
  const retryTimer = setTimeout(() => {
    TriviaRoom.find({ botUserId: userId, status: 'completed', completionAnnouncementSent: false })
      .select('_id')
      .then(rooms => Promise.all(rooms.map(room => sendCompletionAnnouncement(room._id))))
      .catch(error => console.error(`[Trivia] Pending group announcement retry failed (${error.name || 'Error'}).`));
  }, 1000);
  if (typeof retryTimer.unref === 'function') retryTimer.unref();
}

function unregisterBotSocket(userId, sock) {
  if (activeBotSockets.get(String(userId)) === sock) activeBotSockets.delete(String(userId));
}

async function announceToGroup(room, text) {
  const sock = activeBotSockets.get(String(room.botUserId));
  if (!sock || typeof sock.sendMessage !== 'function') return false;
  try {
    const sent = await sock.sendMessage(room.groupJid, { text });
    return Boolean(sent?.key?.id);
  } catch (error) {
    console.error(`[Trivia ${room.code}] WhatsApp group announcement failed (${error.name || 'Error'}).`);
    return false;
  }
}

async function sendCompletionAnnouncement(roomId) {
  const lease = new Date(Date.now() + 5 * 60 * 1000);
  const room = await TriviaRoom.findOneAndUpdate(
    {
      _id: roomId,
      status: 'completed',
      completionAnnouncementSent: false,
      $or: [
        { completionAnnouncementLeaseUntil: null },
        { completionAnnouncementLeaseUntil: { $lt: new Date() } }
      ]
    },
    { $set: { completionAnnouncementLeaseUntil: lease } },
    { new: true }
  ).populate('players.playerId', 'displayName');
  if (!room) return false;

  const results = await TriviaResult.find({ roomId: room._id })
    .sort({ rank: 1 })
    .limit(10)
    .select('displayName score rank')
    .lean();
  const standings = results.map(result =>
    `${result.rank}. ${result.displayName} — ${result.score} pts`
  ).join('\n');
  const message = standings
    ? `🏁 *Trivia Clash ${room.code} finished!*\n\n${standings}`
    : `🏁 Trivia Clash ${room.code} has ended.`;
  const sent = await announceToGroup(room, message);
  if (sent) {
    await TriviaRoom.updateOne(
      { _id: room._id, completionAnnouncementSent: false, completionAnnouncementLeaseUntil: lease },
      {
        $set: { completionAnnouncementSent: true },
        $unset: { completionAnnouncementLeaseUntil: 1 }
      }
    );
  } else {
    await TriviaRoom.updateOne(
      { _id: room._id, completionAnnouncementLeaseUntil: lease },
      { $unset: { completionAnnouncementLeaseUntil: 1 } }
    );
  }
  return sent;
}

async function publishRoom(roomId) {
  if (!realtimeServer) return;
  try {
    const room = await TriviaRoom.findById(roomId).populate('players.playerId', 'displayName');
    if (!room) return;
    const sockets = await realtimeServer.in(String(room._id)).fetchSockets();
    const state = await getPublicState(room, null);
    const answeredPlayerIds = room.status === 'in_progress' && sockets.length
      ? await TriviaAnswer.distinct('playerId', {
        roomId: room._id,
        questionIndex: room.currentQuestionIndex,
        playerId: { $in: sockets.map(socket => socket.data.playerId) }
      })
      : [];
    const answered = new Set(answeredPlayerIds.map(String));
    for (const socket of sockets) {
      socket.emit('room:update', {
        ...state,
        playerId: socket.data.playerId,
        isHost: String(room.hostPlayerId) === String(socket.data.playerId),
        answerSubmitted: answered.has(String(socket.data.playerId))
      });
    }
  } catch (error) {
    console.error(`[Trivia] Realtime room update failed (${error.name || 'Error'}).`);
  }
}

async function createRoundResult(room, questionIndex) {
  const question = room.questions[questionIndex];
  const answers = await TriviaAnswer.find({ roomId: room._id, questionIndex }).lean();
  const byPlayer = new Map(answers.map(answer => [String(answer.playerId), answer]));
  return {
    questionIndex,
    correctIndex: question.correctIndex,
    players: room.players.filter(player => !player.kicked && player.joinedAt).map(player => {
      const answer = byPlayer.get(String(player.playerId));
      return {
        playerId: player.playerId,
        selectedIndex: answer?.selectedIndex ?? null,
        isCorrect: Boolean(answer?.isCorrect),
        pointsAwarded: answer?.pointsAwarded || 0
      };
    })
  };
}

async function finishRoom(roomId, roundResult = null) {
  const lease = new Date(Date.now() + 5 * 60 * 1000);
  let room = await TriviaRoom.findOneAndUpdate(
    { _id: roomId, status: 'in_progress' },
    {
      $set: {
        status: 'finishing',
        questionDeadline: null,
        finishingLeaseUntil: lease,
        ...(roundResult ? { lastRoundResult: roundResult } : {})
      }
    },
    { new: true }
  );
  if (!room) {
    room = await TriviaRoom.findOneAndUpdate(
      {
        _id: roomId,
        status: 'finishing',
        $or: [
          { finishingLeaseUntil: null },
          { finishingLeaseUntil: { $lt: new Date() } }
        ]
      },
      { $set: { finishingLeaseUntil: lease } },
      { new: true }
    );
    if (!room) return null;
  }
  clearTimeout(questionTimers.get(String(room._id)));
  questionTimers.delete(String(room._id));

  const [answerTotals, populatedRoom] = await Promise.all([
    TriviaAnswer.aggregate([
    { $match: { roomId: room._id } },
    {
      $group: {
        _id: '$playerId',
        score: { $sum: '$pointsAwarded' },
        correctAnswers: { $sum: { $cond: ['$isCorrect', 1, 0] } }
      }
    }
    ]),
    TriviaRoom.findById(room._id).populate('players.playerId', 'displayName')
  ]);
  const totals = new Map(answerTotals.map(total => [String(total._id), total]));
  const participants = room.players
    .filter(player => !player.kicked && player.joinedAt)
    .map(player => {
      const total = totals.get(String(player.playerId));
      return {
        playerId: player.playerId,
        score: total?.score || 0,
        correctAnswers: total?.correctAnswers || 0
      };
    })
    .sort((a, b) =>
      b.score - a.score ||
      b.correctAnswers - a.correctAnswers ||
      String(a.playerId).localeCompare(String(b.playerId))
    );
  const finishedAt = new Date();
  const namesByPlayer = new Map(populatedRoom.players.map(entry => [
    String(entry.playerId._id),
    entry.playerId.displayName || 'Player'
  ]));
  await TriviaResult.bulkWrite(participants.map((player, index) => ({
    updateOne: {
      filter: { roomId: room._id, playerId: player.playerId },
      update: {
        $set: {
          groupJid: room.groupJid,
          displayName: namesByPlayer.get(String(player.playerId)) || 'Player',
          score: player.score,
          correctAnswers: player.correctAnswers,
          rank: index + 1,
          finishedAt
        }
      },
      upsert: true
    }
  })), { ordered: true });

  const completed = await TriviaRoom.findOneAndUpdate(
    { _id: room._id, status: 'finishing', finishingLeaseUntil: lease },
    {
      $set: { status: 'completed', completedAt: finishedAt },
      $unset: { activeGroupJid: 1, finishingLeaseUntil: 1 }
    },
    { new: true }
  );
  if (!completed) return null;
  await publishRoom(completed._id);
  const announcementSent = await sendCompletionAnnouncement(completed._id);
  return { room: completed, announcementSent };
}

async function advanceQuestion(roomId, expectedIndex, expectedDeadline) {
  const room = await TriviaRoom.findOne({
    _id: roomId,
    status: 'in_progress',
    currentQuestionIndex: expectedIndex,
    questionDeadline: expectedDeadline
  });
  if (!room) return;
  const remainingMs = new Date(room.questionDeadline).getTime() - Date.now();
  if (remainingMs > 0) {
    scheduleQuestion(room);
    return;
  }
  const roundResult = await createRoundResult(room, expectedIndex);
  if (expectedIndex >= room.questions.length - 1) {
    await finishRoom(room._id, roundResult);
    return;
  }
  const nextDeadline = new Date(Date.now() + room.settings.secondsPerQuestion * 1000);
  const updated = await TriviaRoom.findOneAndUpdate(
    { _id: room._id, status: 'in_progress', currentQuestionIndex: expectedIndex, questionDeadline: expectedDeadline },
    {
      $set: {
        lastRoundResult: roundResult,
        currentQuestionIndex: expectedIndex + 1,
        questionDeadline: nextDeadline
      }
    },
    { new: true }
  );
  if (updated) {
    scheduleQuestion(updated);
    await publishRoom(updated._id);
  }
}

function scheduleQuestion(room) {
  clearTimeout(questionTimers.get(String(room._id)));
  const waitMs = Math.max(0, new Date(room.questionDeadline).getTime() - Date.now());
  const timer = setTimeout(() => {
    advanceQuestion(room._id, room.currentQuestionIndex, room.questionDeadline)
      .catch(error => console.error(`[Trivia ${room.code}] Question timer failed (${error.name || 'Error'}).`));
  }, waitMs);
  if (typeof timer.unref === 'function') timer.unref();
  questionTimers.set(String(room._id), timer);
}

async function startGame(room, playerId, requestedSettings) {
  if (String(room.hostPlayerId) !== String(playerId)) throw new Error('Only the host can start the game.');
  if (room.status !== 'waiting') throw new Error('This game is not waiting to start.');
  const settings = {
    category: requestedSettings.category || room.settings.category,
    difficulty: requestedSettings.difficulty || room.settings.difficulty,
    questionCount: Number(requestedSettings.questionCount || room.settings.questionCount),
    secondsPerQuestion: Number(requestedSettings.secondsPerQuestion || room.settings.secondsPerQuestion)
  };
  if (!Object.prototype.hasOwnProperty.call(CATEGORIES, settings.category)) throw new Error('Choose a supported trivia category.');
  if (!['easy', 'medium', 'hard'].includes(settings.difficulty)) throw new Error('Choose an easy, medium, or hard difficulty.');
  if (!Number.isInteger(settings.questionCount) || settings.questionCount < 5 || settings.questionCount > 15) {
    throw new Error('Choose between 5 and 15 questions.');
  }
  if (![10, 15, 20, 30, 45, 60].includes(settings.secondsPerQuestion)) {
    throw new Error('Choose a timer between 10 and 60 seconds.');
  }
  const players = room.players.filter(player => !player.kicked && player.joinedAt);
  if (players.length < 2) throw new Error('At least two players must join before starting.');
  if (players.some(player => !player.ready)) throw new Error('Every player must be ready before starting.');

  const reserved = await TriviaRoom.findOneAndUpdate(
    {
      _id: room._id,
      status: 'waiting',
      $expr: {
        $and: [
          {
            $gte: [
              {
                $size: {
                  $filter: {
                    input: '$players',
                    as: 'player',
                    cond: {
                      $and: [
                        { $eq: ['$$player.kicked', false] },
                        { $ne: ['$$player.joinedAt', null] },
                        { $eq: ['$$player.ready', true] }
                      ]
                    }
                  }
                }
              },
              2
            ]
          },
          {
            $eq: [
              {
                $size: {
                  $filter: {
                    input: '$players',
                    as: 'player',
                    cond: {
                      $and: [
                        { $eq: ['$$player.kicked', false] },
                        { $ne: ['$$player.joinedAt', null] }
                      ]
                    }
                  }
                }
              },
              {
                $size: {
                  $filter: {
                    input: '$players',
                    as: 'player',
                    cond: {
                      $and: [
                        { $eq: ['$$player.kicked', false] },
                        { $ne: ['$$player.joinedAt', null] },
                        { $eq: ['$$player.ready', true] }
                      ]
                    }
                  }
                }
              }
            ]
          }
        ]
      }
    },
    { $set: { status: 'preparing', settings } },
    { new: true }
  );
  if (!reserved) throw new Error('The game state changed before questions could be loaded.');
  await publishRoom(room._id);

  let questions;
  try {
    questions = await fetchTriviaQuestions(settings);
  } catch (error) {
    await TriviaRoom.updateOne(
      { _id: room._id, status: 'preparing' },
      { $set: { status: 'waiting' } }
    );
    await publishRoom(room._id);
    error.statusCode = 503;
    throw error;
  }
  const startedAt = new Date();
  const deadline = new Date(startedAt.getTime() + settings.secondsPerQuestion * 1000);
  const updated = await TriviaRoom.findOneAndUpdate(
    { _id: room._id, status: 'preparing' },
    {
      $set: {
        status: 'in_progress',
        settings,
        questions,
        currentQuestionIndex: 0,
        questionDeadline: deadline,
        startedAt,
        lastRoundResult: null
      }
    },
    { new: true }
  );
  if (!updated) throw new Error('The game state changed before it could start.');
  scheduleQuestion(updated);
  await publishRoom(updated._id);
  return updated;
}

async function setPlayerReady(room, playerId, ready) {
  if (room.status !== 'waiting') throw new Error('Readiness can only change before the game starts.');
  const updated = await TriviaRoom.findOneAndUpdate(
    { _id: room._id, status: 'waiting', players: { $elemMatch: { playerId, kicked: false } } },
    { $set: { 'players.$[player].ready': Boolean(ready) } },
    { new: true, arrayFilters: [{ 'player.playerId': playerId, 'player.kicked': false }] }
  );
  if (!updated) throw new Error('You are not an active player in this game.');
  await publishRoom(updated._id);
  return updated;
}

async function submitAnswer(room, playerId, selectedIndex) {
  if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex > 3) {
    throw new Error('Choose one of the four answer options.');
  }
  if (room.status !== 'in_progress' || !room.questionDeadline) throw new Error('There is no active question.');
  const answeredAt = new Date();
  if (answeredAt >= new Date(room.questionDeadline)) throw new Error('The answer timer has ended.');
  const member = room.players.find(entry => String(entry.playerId) === String(playerId));
  if (!member || member.kicked) throw new Error('You are not an active player in this game.');
  const question = room.questions[room.currentQuestionIndex];
  if (!question) throw new Error('The active question is unavailable.');
  const isCorrect = selectedIndex === question.correctIndex;
  const pointsAwarded = calculatePoints(
    isCorrect,
    answeredAt,
    room.questionDeadline,
    room.settings.secondsPerQuestion
  );
  let answer;
  try {
    answer = await TriviaAnswer.create({
      roomId: room._id,
      playerId,
      questionIndex: room.currentQuestionIndex,
      selectedIndex,
      isCorrect,
      pointsAwarded,
      answeredAt
    });
  } catch (error) {
    if (error.code === 11000) throw new Error('Your answer for this question has already been recorded.');
    throw error;
  }
  const result = await TriviaRoom.updateOne(
    {
      _id: room._id,
      status: 'in_progress',
      currentQuestionIndex: room.currentQuestionIndex,
      questionDeadline: { $gt: answeredAt },
      players: { $elemMatch: { playerId, kicked: false } }
    },
    { $inc: { answerRevision: 1 } }
  );
  if (!result.modifiedCount) {
    await TriviaAnswer.deleteOne({ _id: answer._id });
    throw new Error('The round changed before the answer could be accepted.');
  }
  await publishRoom(room._id);
  return { accepted: true };
}

async function kickPlayer(room, hostPlayerId, targetPlayerId) {
  if (String(room.hostPlayerId) !== String(hostPlayerId)) throw new Error('Only the host can remove a player.');
  if (room.status === 'completed' || room.status === 'cancelled') throw new Error('This game has already ended.');
  if (String(targetPlayerId) === String(room.hostPlayerId)) throw new Error('The host cannot remove themselves.');
  const updated = await TriviaRoom.findOneAndUpdate(
    {
      _id: room._id,
      status: { $in: ['waiting', 'in_progress'] },
      players: { $elemMatch: { playerId: targetPlayerId, kicked: false } }
    },
    { $set: { 'players.$[player].kicked': true, 'players.$[player].ready': false } },
    { new: true, arrayFilters: [{ 'player.playerId': targetPlayerId, 'player.kicked': false }] }
  );
  if (!updated) throw new Error('That player is not active in this game.');
  await publishRoom(updated._id);
  return updated;
}

async function transferHost(room, actorPlayerId, targetPlayerId, allowGroupAdmin = false) {
  if (room.status !== 'waiting') throw new Error('Host transfer is only available before a game starts.');
  if (!allowGroupAdmin && String(room.hostPlayerId) !== String(actorPlayerId)) {
    throw new Error('Only the current host or a WhatsApp group admin can transfer hosting.');
  }
  const target = room.players.find(entry =>
    String(entry.playerId) === String(targetPlayerId) && !entry.kicked && entry.joinedAt
  );
  if (!target) throw new Error('The new host must already be an active player.');
  const updated = await TriviaRoom.findOneAndUpdate(
    { _id: room._id, status: 'waiting' },
    { $set: { hostPlayerId: target.playerId } },
    { new: true }
  );
  if (!updated) throw new Error('The game changed before host transfer completed.');
  await publishRoom(updated._id);
  return updated;
}

async function getGroupLeaderboard(groupJid) {
  return TriviaResult.aggregate([
    { $match: { groupJid } },
    { $sort: { finishedAt: -1 } },
    {
      $group: {
        _id: '$playerId',
        name: { $first: '$displayName' },
        games: { $sum: 1 },
        score: { $sum: '$score' },
        correctAnswers: { $sum: '$correctAnswers' }
      }
    },
    { $sort: { score: -1, correctAnswers: -1, games: -1 } },
    { $limit: 10 },
    { $project: { _id: 0, name: 1, games: 1, score: 1, correctAnswers: 1 } }
  ]);
}

async function recoverActiveGames() {
  await TriviaRoom.updateMany({ status: 'preparing' }, { $set: { status: 'waiting' } });
  await TriviaRoom.updateMany({ status: 'finishing' }, { $set: { finishingLeaseUntil: null } });
  const activeRooms = await TriviaRoom.find({ status: 'in_progress' });
  for (const room of activeRooms) scheduleQuestion(room);
  const finishingRooms = await TriviaRoom.find({ status: 'finishing' }).select('_id code');
  for (const room of finishingRooms) {
    finishRoom(room._id).catch(error =>
      console.error(`[Trivia ${room.code}] Result recovery failed (${error.name || 'Error'}).`)
    );
  }
}

module.exports = {
  normalizeIdentity,
  identityHash,
  cleanDisplayName,
  calculatePoints,
  findActiveRoom,
  createRoom,
  cancelRoom,
  createHostLink,
  createPlayerLink,
  exchangeInvitation,
  verifySession,
  getRoomByCode,
  getPublicState,
  setRealtimeServer,
  registerBotSocket,
  unregisterBotSocket,
  announceToGroup,
  publishRoom,
  startGame,
  setPlayerReady,
  submitAnswer,
  kickPlayer,
  transferHost,
  finishRoom,
  getGroupLeaderboard,
  recoverActiveGames
};
