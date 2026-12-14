const { Server } = require('socket.io');
const TriviaRoom = require('../models/TriviaRoom');
const TriviaPlayer = require('../models/TriviaPlayer');
const TriviaResult = require('../models/TriviaResult');
const engine = require('./trivia-engine');

const SESSION_COOKIE = 'wiz_trivia_session';
const RATE_WINDOW_MS = 60 * 1000;
const rateWindows = new Map();
const rateWindowCleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, record] of rateWindows) {
    if (record.resetAt <= now) rateWindows.delete(key);
  }
}, 5 * RATE_WINDOW_MS);
if (typeof rateWindowCleanup.unref === 'function') rateWindowCleanup.unref();

function requestRateLimit(limit) {
  return (req, res, next) => {
    const now = Date.now();
    const routePath = req.route?.path || req.path.split('/').slice(0, 4).join('/');
    const key = `${req.ip || req.socket.remoteAddress || 'unknown'}:${routePath}`;
    let record = rateWindows.get(key);
    if (!record || record.resetAt <= now) {
      record = { count: 0, resetAt: now + RATE_WINDOW_MS };
      rateWindows.set(key, record);
    }
    record.count++;
    if (record.count > limit) {
      res.set('Retry-After', String(Math.ceil((record.resetAt - now) / 1000)));
      return res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
    }
    next();
  };
}

function cookieValue(req, name) {
  const cookies = String(req.headers.cookie || '').split(';');
  for (const cookie of cookies) {
    const separator = cookie.indexOf('=');
    if (separator < 0 || cookie.slice(0, separator).trim() !== name) continue;
    return decodeURIComponent(cookie.slice(separator + 1).trim());
  }
  return null;
}

function sameOriginRequest(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function asyncRoute(handler) {
  return (req, res) => {
    Promise.resolve(handler(req, res)).catch(error => {
      const infrastructureFailure = isInfrastructureFailure(error);
      const status = error.statusCode || (infrastructureFailure ? 500 : 400);
      if (status >= 500) {
        console.error(`[Trivia API] Request failed (${error.name || 'Error'}).`);
        return res.status(status).json({ error: 'The game request could not be completed. Please try again.' });
      }
      return res.status(status).json({ error: error.message || 'The game request was rejected.' });
    });
  };
}

function isInfrastructureFailure(error) {
  return Boolean(error.code) ||
    error.name === 'MongoError' ||
    error.name === 'MongoServerError' ||
    error.name === 'ValidationError' ||
    error.name === 'CastError' ||
    String(error.name || '').startsWith('Mongoose');
}

function requireGameSession(req, res, next) {
  if (!sameOriginRequest(req)) {
    return res.status(403).json({ error: 'Cross-origin game requests are not allowed.' });
  }
  engine.verifySession(cookieValue(req, SESSION_COOKIE))
    .then(session => {
      req.gameSession = session;
      next();
    })
    .catch(error => {
      if (isInfrastructureFailure(error)) {
        console.error(`[Trivia API] Session verification failed (${error.name || 'Error'}).`);
        return res.status(500).json({ error: 'Game access could not be verified. Please try again.' });
      }
      const status = error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError' ? 401 : 403;
      res.status(status).json({ error: status === 401 ? 'Your game link expired. Request a fresh link in WhatsApp.' : error.message });
    });
}

function roomFromSession(req) {
  const code = String(req.params.code || '').toUpperCase();
  if (req.gameSession.room.code !== code) {
    const error = new Error('This game session is not valid for that room.');
    error.statusCode = 403;
    throw error;
  }
  return req.gameSession.room;
}

function sendCookie(res, token) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production' ||
      process.env.RENDER_EXTERNAL_URL?.startsWith('https://') ||
      process.env.PUBLIC_APP_URL?.startsWith('https://'),
    sameSite: 'lax',
    path: '/',
    maxAge: 12 * 60 * 60 * 1000
  });
}

async function respondWithRoom(res, room, playerId, extra = {}) {
  const state = await engine.getPublicState(room, playerId);
  res.json({ room: state, ...extra });
}

function initializeTriviaPlatform(app, httpServer) {
  const io = new Server(httpServer, {
    serveClient: true,
    cors: { origin: false },
    pingInterval: 25000,
    pingTimeout: 20000
  });
  engine.setRealtimeServer(io);

  io.use(async (socket, next) => {
    try {
      const request = socket.request;
      if (!sameOriginRequest({ headers: request.headers })) {
        return next(new Error('Cross-origin game connections are not allowed.'));
      }
      const token = cookieValue({ headers: request.headers }, SESSION_COOKIE);
      const session = await engine.verifySession(token);
      socket.data.roomId = String(session.room._id);
      socket.data.playerId = session.playerId;
      next();
    } catch (error) {
      next(new Error('A valid WhatsApp game invitation is required.'));
    }
  });

  io.on('connection', async socket => {
    try {
      await socket.join(socket.data.roomId);
      const room = await TriviaRoom.findById(socket.data.roomId).populate('players.playerId', 'displayName');
      if (!room) {
        socket.disconnect(true);
        return;
      }
      socket.emit('room:update', await engine.getPublicState(room, socket.data.playerId));
    } catch (error) {
      console.error(`[Trivia] Socket connection setup failed (${error.name || 'Error'}).`);
      socket.disconnect(true);
    }
  });

  app.post('/api/games/session', requestRateLimit(60), asyncRoute(async (req, res) => {
    const exchanged = await engine.exchangeInvitation(req.body?.token);
    sendCookie(res, exchanged.sessionToken);
    let announcementSent = true;
    if (exchanged.role === 'player' && exchanged.joined) {
      const populated = await TriviaRoom.findById(exchanged.room._id).populate('players.playerId', 'displayName');
      const member = populated.players.find(entry => String(entry.playerId._id) === exchanged.playerId);
      announcementSent = await engine.announceToGroup(
        populated,
        `🎮 ${member?.playerId?.displayName || 'A player'} joined Trivia Clash ${populated.code}.`
      );
    }
    const room = await engine.getRoomByCode(exchanged.room.code);
    await respondWithRoom(res, room, exchanged.playerId, { announcementSent });
  }));

  app.get('/api/games/rooms/:code', requireGameSession, asyncRoute(async (req, res) => {
    roomFromSession(req);
    const room = await engine.getRoomByCode(req.params.code);
    if (!room) return res.status(404).json({ error: 'Game not found.' });
    await respondWithRoom(res, room, req.gameSession.playerId);
  }));

  app.post('/api/games/rooms/:code/ready', requireGameSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.setPlayerReady(room, req.gameSession.playerId, req.body?.ready);
    await respondWithRoom(res, updated, req.gameSession.playerId);
  }));

  app.post('/api/games/rooms/:code/start', requireGameSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.startGame(room, req.gameSession.playerId, req.body?.settings || {});
    const announcementSent = await engine.announceToGroup(
      updated,
      `🎮 Trivia Clash ${updated.code} has started! Join the live game: ${(process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL || '')}/trivia.html?room=${updated.code}`
    );
    await respondWithRoom(res, updated, req.gameSession.playerId, { announcementSent });
  }));

  app.post('/api/games/rooms/:code/answer', requireGameSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const result = await engine.submitAnswer(room, req.gameSession.playerId, req.body?.selectedIndex);
    const updated = await engine.getRoomByCode(room.code);
    await respondWithRoom(res, updated, req.gameSession.playerId, result);
  }));

  app.post('/api/games/rooms/:code/display-name', requireGameSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const player = await TriviaPlayer.findByIdAndUpdate(
      req.gameSession.playerId,
      { $set: { displayName: engine.cleanDisplayName(req.body?.displayName) } },
      { new: true }
    );
    if (!player) return res.status(404).json({ error: 'Player profile not found.' });
    const updated = await engine.getRoomByCode(room.code);
    await engine.publishRoom(updated._id);
    await respondWithRoom(res, updated, req.gameSession.playerId);
  }));

  app.post('/api/games/rooms/:code/kick', requireGameSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.kickPlayer(room, req.gameSession.playerId, req.body?.playerId);
    const sockets = await io.in(String(updated._id)).fetchSockets();
    for (const socket of sockets) {
      if (socket.data.playerId === String(req.body?.playerId)) {
        socket.emit('session:revoked');
        socket.disconnect(true);
      }
    }
    await respondWithRoom(res, updated, req.gameSession.playerId);
  }));

  app.post('/api/games/rooms/:code/transfer', requireGameSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.transferHost(room, req.gameSession.playerId, req.body?.playerId);
    await engine.announceToGroup(updated, `👑 Hosting for Trivia Clash ${updated.code} was transferred.`);
    await respondWithRoom(res, updated, req.gameSession.playerId);
  }));

  app.post('/api/games/rooms/:code/end', requireGameSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    if (String(room.hostPlayerId) !== String(req.gameSession.playerId)) {
      const error = new Error('Only the host can end the game.');
      error.statusCode = 403;
      throw error;
    }
    let ended;
    if (room.status === 'waiting' || room.status === 'preparing') {
      const cancelled = await engine.cancelRoom(room._id);
      if (!cancelled) throw new Error('The game started before it could be cancelled.');
      ended = await engine.getRoomByCode(room.code);
      const announcementSent = await engine.announceToGroup(room, `⏹️ Trivia Clash ${room.code} was cancelled by the host.`);
      await respondWithRoom(res, ended, req.gameSession.playerId, { announcementSent });
      return;
    }
    if (room.status !== 'in_progress') {
      if (room.status === 'completed') {
        const finalRoom = await engine.getRoomByCode(room.code);
        await respondWithRoom(res, finalRoom, req.gameSession.playerId, {
          announcementSent: Boolean(finalRoom.completionAnnouncementSent)
        });
        return;
      }
      const error = new Error('The game is already changing state. Refresh and try again.');
      error.statusCode = 409;
      throw error;
    }
    const finished = await engine.finishRoom(room._id);
    if (!finished) {
      const latest = await engine.getRoomByCode(room.code);
      if (latest?.status === 'completed') {
        await respondWithRoom(res, latest, req.gameSession.playerId, {
          announcementSent: Boolean(latest.completionAnnouncementSent)
        });
        return;
      }
      throw new Error('The game could not be ended in its current state.');
    }
    const finalRoom = await engine.getRoomByCode(room.code);
    await respondWithRoom(res, finalRoom, req.gameSession.playerId, {
      announcementSent: finished.announcementSent
    });
  }));

  app.get('/api/games/rooms/:code/leaderboard', requireGameSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const results = await TriviaResult.find({ roomId: room._id })
      .sort({ rank: 1 })
      .select('displayName score correctAnswers rank')
      .lean();
    res.json({
      results: results.map(({ displayName, score, correctAnswers, rank }) => ({
        displayName,
        score,
        correctAnswers,
        rank
      }))
    });
  }));

  const recover = () => {
    engine.recoverActiveGames().catch(error =>
      console.error(`[Trivia] Recovery failed (${error.name || 'Error'}).`)
    );
  };
  const mongoose = require('mongoose');
  if (mongoose.connection.readyState === 1) recover();
  else mongoose.connection.once('open', recover);
  return io;
}

module.exports = { initializeTriviaPlatform };
