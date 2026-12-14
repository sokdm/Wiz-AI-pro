const JetfightRoom = require('../models/JetfightRoom');
const engine = require('./jetfight-engine');
const gameRuntime = require('./jetfight-game-runtime');

const RATE_WINDOW_MS = 60 * 1000;
const rateWindows = new Map();
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, record] of rateWindows) {
    if (record.resetAt <= now) rateWindows.delete(key);
  }
}, 5 * RATE_WINDOW_MS);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

function requestRateLimit(limit) {
  return (req, res, next) => {
    const now = Date.now();
    const key = `${req.ip || req.socket.remoteAddress || 'unknown'}:${req.path}`;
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

function sameOriginRequest(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const forwardedProtocol = String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim();
    const requestOrigin = process.env.PUBLIC_APP_URL ||
      process.env.RENDER_EXTERNAL_URL ||
      `${req.protocol || forwardedProtocol || 'http'}://${req.headers.host}`;
    return new URL(origin).origin === new URL(requestOrigin).origin;
  } catch {
    return false;
  }
}

function cookieValue(req, name) {
  for (const cookie of String(req.headers.cookie || '').split(';')) {
    const separator = cookie.indexOf('=');
    if (separator >= 0 && cookie.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(cookie.slice(separator + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function isInfrastructureFailure(error) {
  return Boolean(error.code) ||
    String(error.name || '').startsWith('Mongo') ||
    error.name === 'ValidationError' ||
    error.name === 'CastError' ||
    String(error.name || '').startsWith('Mongoose');
}

function asyncRoute(handler) {
  return (req, res) => {
    Promise.resolve(handler(req, res)).catch(error => {
      const status = error.statusCode || 500;
      if (status >= 500) {
        console.error(`[Jetfight API] Request failed (${error.name || 'Error'}).`);
        return res.status(status).json({ error: 'The Jetfight request could not be completed. Please try again.' });
      }
      return res.status(status).json({ error: error.message || 'The Jetfight request was rejected.' });
    });
  };
}

function requireSession(req, res, next) {
  if (!sameOriginRequest(req)) {
    return res.status(403).json({ error: 'Cross-origin Jetfight requests are not allowed.' });
  }
  engine.verifySession(cookieValue(req, engine.SESSION_COOKIE))
    .then(session => {
      req.jetfightSession = session;
      next();
    })
    .catch(error => {
      if (isInfrastructureFailure(error)) {
        console.error(`[Jetfight API] Session verification failed (${error.name || 'Error'}).`);
        return res.status(500).json({ error: 'Jetfight access could not be verified. Please try again.' });
      }
      res.status(error.statusCode || 401).json({
        error: error.statusCode ? error.message : 'Your Jetfight link expired. Request a fresh link in WhatsApp.'
      });
    });
}

function roomFromSession(req) {
  const code = String(req.params.code || '').toUpperCase();
  if (req.jetfightSession.room.code !== code) {
    const error = new Error('This Jetfight session is not valid for that room.');
    error.statusCode = 403;
    throw error;
  }
  return req.jetfightSession.room;
}

function sendCookie(res, token) {
  res.cookie(engine.SESSION_COOKIE, token, {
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
  return res.json({ room: await engine.getPublicState(room, playerId), ...extra });
}

function initializeJetfightPlatform(app, io) {
  if (!io || typeof io.of !== 'function') {
    throw new Error('Jetfight must use the existing Socket.IO server.');
  }
  const namespace = io.of('/jetfight');
  engine.setRealtimeNamespace(namespace);
  gameRuntime.setNamespace(namespace);

  namespace.use(async (socket, next) => {
    try {
      const request = socket.request;
      if (!sameOriginRequest({ headers: request.headers })) {
        return next(new Error('Cross-origin Jetfight connections are not allowed.'));
      }
      const session = await engine.verifySession(cookieValue(request, engine.SESSION_COOKIE));
      socket.data.roomId = String(session.room._id);
      socket.data.playerId = session.playerId;
      next();
    } catch {
      next(new Error('A valid WhatsApp Jetfight invitation is required.'));
    }
  });

  namespace.on('connection', async socket => {
    try {
      await socket.join(socket.data.roomId);
      const room = await JetfightRoom.findById(socket.data.roomId).populate('players.playerId', 'displayName');
      const session = await engine.verifySession(cookieValue(socket.request, engine.SESSION_COOKIE));
      if (!room || String(session.room._id) !== socket.data.roomId ||
          session.playerId !== socket.data.playerId) {
        socket.disconnect(true);
        return;
      }
      socket.emit('jetfight:room:update', await engine.getPublicState(room, socket.data.playerId));
      gameRuntime.attachSocket(socket);
      if (!gameRuntime.sendInitialState(socket, room) &&
          ['countdown', 'playing'].includes(room.status)) {
        socket.emit('jetfight:game:unavailable', {
          error: 'The live match could not be restored. Refresh the lobby or ask the host to start a new room.'
        });
      }
    } catch (error) {
      console.error(`[Jetfight] Socket setup failed (${error.name || 'Error'}).`);
      socket.disconnect(true);
    }
  });

  app.get('/api/jetfight/invitation', requestRateLimit(30), async (req, res) => {
    if (!sameOriginRequest(req)) return res.redirect(303, '/jetfight.html?invite=invalid');
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    try {
      const exchanged = await engine.exchangeInvitation(req.query.token);
      sendCookie(res, exchanged.sessionToken);
      return res.redirect(303, `/jetfight.html?room=${encodeURIComponent(exchanged.room.code)}`);
    } catch (error) {
      if (error.statusCode && error.statusCode < 500) {
        return res.redirect(303, '/jetfight.html?invite=invalid');
      }
      console.error(`[Jetfight API] Invitation exchange failed (${error.name || 'Error'}).`);
      return res.redirect(303, '/jetfight.html?invite=unavailable');
    }
  });

  app.get('/api/jetfight/rooms/:code', requestRateLimit(120), requireSession, asyncRoute(async (req, res) => {
    const sessionRoom = roomFromSession(req);
    const room = await engine.getRoomByCode(sessionRoom.code);
    if (!room) return res.status(404).json({ error: 'Jetfight room not found.' });
    return respondWithRoom(res, room, req.jetfightSession.playerId);
  }));

  app.get('/api/jetfight/rooms/:code/profile', requestRateLimit(60), requireSession, asyncRoute(async (req, res) => {
    roomFromSession(req);
    return res.json({ profile: await engine.getPlayerProfile(req.jetfightSession.playerId) });
  }));

  app.get('/api/jetfight/rooms/:code/leaderboard', requestRateLimit(60), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    return res.json({ leaderboard: await engine.getGroupLeaderboard(room.groupJid) });
  }));

  app.post('/api/jetfight/rooms/:code/ready', requestRateLimit(60), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.setPlayerReady(room, req.jetfightSession.playerId, req.body?.ready);
    return respondWithRoom(res, updated, req.jetfightSession.playerId);
  }));

  app.post('/api/jetfight/rooms/:code/character', requestRateLimit(60), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.selectCharacter(room, req.jetfightSession.playerId, req.body?.character);
    return respondWithRoom(res, updated, req.jetfightSession.playerId);
  }));

  app.post('/api/jetfight/rooms/:code/cosmetic', requestRateLimit(60), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.selectCosmetic(room, req.jetfightSession.playerId, req.body?.cosmetic);
    return respondWithRoom(res, updated, req.jetfightSession.playerId);
  }));

  app.post('/api/jetfight/rooms/:code/settings', requestRateLimit(30), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.setMatchSettings(
      room,
      req.jetfightSession.playerId,
      req.body || {}
    );
    return respondWithRoom(res, updated, req.jetfightSession.playerId);
  }));

  app.post('/api/jetfight/rooms/:code/start', requestRateLimit(20), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.startMatch(room, req.jetfightSession.playerId);
    const announcementSent = await engine.announceToGroup(
      updated,
      `🚀 Jetfight Arena ${updated.code} is starting! The match begins in a three-second countdown.`
    );
    return respondWithRoom(res, updated, req.jetfightSession.playerId, {
      announcementSent,
      gameplayAvailable: true
    });
  }));

  app.post('/api/jetfight/rooms/:code/remove', requestRateLimit(30), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.removePlayer(
      room,
      req.jetfightSession.playerId,
      req.body?.playerId
    );
    return respondWithRoom(res, updated, req.jetfightSession.playerId);
  }));

  app.post('/api/jetfight/rooms/:code/replay', requestRateLimit(10), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const updated = await engine.replayMatch(room, req.jetfightSession.playerId);
    const announcementSent = await engine.announceToGroup(
      updated,
      `🚀 Jetfight Arena ${updated.code} is open for another round! The host can start the match when the pilots are ready.`
    );
    return respondWithRoom(res, updated, req.jetfightSession.playerId, { announcementSent });
  }));

  app.post('/api/jetfight/rooms/:code/leave', requestRateLimit(30), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const result = await engine.leaveRoom(room, req.jetfightSession.playerId);
    let announcementSent = true;
    if (result.roomCancelled) {
      announcementSent = await engine.announceToGroup(
        room,
        `⏹️ Jetfight Arena ${room.code} was cancelled by the host.`
      );
    }
    res.clearCookie(engine.SESSION_COOKIE, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' ||
        process.env.RENDER_EXTERNAL_URL?.startsWith('https://') ||
        process.env.PUBLIC_APP_URL?.startsWith('https://'),
      sameSite: 'lax',
      path: '/'
    });
    return res.json({ left: true, roomCancelled: result.roomCancelled, announcementSent });
  }));

  return namespace;
}

module.exports = { initializeJetfightPlatform };
