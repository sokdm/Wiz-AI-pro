const SnookerRoom = require('../models/SnookerRoom');
const engine = require('./snooker-engine');

const RATE_WINDOW_MS = 60 * 1000;
const rateWindows = new Map();
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, record] of rateWindows) if (record.resetAt <= now) rateWindows.delete(key);
}, 5 * RATE_WINDOW_MS);
if (cleanupTimer.unref) cleanupTimer.unref();

function requestRateLimit(limit) {
  return (req, res, next) => {
    const key = `${req.ip || req.socket.remoteAddress || 'unknown'}:${req.path}`;
    let record = rateWindows.get(key);
    if (!record || record.resetAt <= Date.now()) {
      record = { count: 0, resetAt: Date.now() + RATE_WINDOW_MS };
      rateWindows.set(key, record);
    }
    record.count++;
    if (record.count > limit) {
      res.set('Retry-After', String(Math.ceil((record.resetAt - Date.now()) / 1000)));
      return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
    }
    next();
  };
}

function requirePlayerAction(socket, action) {
  return engine.canRolePerform(socket.data.role, action);
}

function sameOriginRequest(req) {
  if (!req.headers.origin) return true;
  try {
    const requestOrigin = process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL ||
      `${req.protocol || 'http'}://${req.headers.host}`;
    return new URL(req.headers.origin).origin === new URL(requestOrigin).origin;
  } catch { return false; }
}

function cookieValue(req, name) {
  for (const cookie of String(req.headers.cookie || '').split(';')) {
    const separator = cookie.indexOf('=');
    if (separator >= 0 && cookie.slice(0, separator).trim() === name) {
      try { return decodeURIComponent(cookie.slice(separator + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

function asyncRoute(handler) {
  return (req, res) => Promise.resolve(handler(req, res)).catch(error => {
    const status = error.statusCode || (error.code || String(error.name).startsWith('Mongo') ? 500 : 400);
    if (status >= 500) {
      console.error(`[Snooker API] Request failed (${error.name || 'Error'}).`);
      return res.status(status).json({ error: 'The Snooker request could not be completed. Try again.' });
    }
    res.status(status).json({ error: error.message || 'The Snooker request was rejected.' });
  });
}

function requireSession(req, res, next) {
  if (!sameOriginRequest(req)) return res.status(403).json({ error: 'Cross-origin Snooker requests are not allowed.' });
  engine.verifySession(cookieValue(req, engine.SESSION_COOKIE)).then(session => {
    req.snookerSession = session;
    next();
  }).catch(error => {
    const status = error.statusCode || (error.name === 'TokenExpiredError' || error.name === 'JsonWebTokenError' ? 401 : 403);
    res.status(status).json({ error: status === 401 ? 'Your Snooker link expired. Request a fresh one in WhatsApp.' : error.message });
  });
}

function roomFromSession(req) {
  const code = String(req.params.code || '').toUpperCase();
  if (req.snookerSession.room.code !== code) {
    const error = new Error('This Snooker session is not valid for that room.');
    error.statusCode = 403;
    throw error;
  }
  return req.snookerSession.room;
}

function sendCookie(res, token) {
  res.cookie(engine.SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production' || process.env.RENDER_EXTERNAL_URL?.startsWith('https://') || process.env.PUBLIC_APP_URL?.startsWith('https://'),
    sameSite: 'lax', path: '/', maxAge: 12 * 60 * 60 * 1000
  });
}

async function respondWithRoom(res, room, session, extra = {}) {
  const sockets = namespace ? await namespace.in(String(room._id)).fetchSockets() : [];
  const spectatorCount = sockets.filter(socket => socket.data.role === 'spectator').length;
  res.json({ room: engine.getPublicState(room, session.playerId, session.role, spectatorCount), ...extra });
}

let namespace = null;

function initializeSnookerPlatform(app, io) {
  if (!io || typeof io.of !== 'function') throw new Error('WIZ SNOOKER must use the existing Socket.IO server.');
  namespace = io.of('/snooker');
  engine.setRealtimeNamespace(namespace);

  namespace.use(async (socket, next) => {
    try {
      if (!sameOriginRequest({ headers: socket.request.headers })) return next(new Error('Cross-origin Snooker connections are not allowed.'));
      const session = await engine.verifySession(cookieValue(socket.request, engine.SESSION_COOKIE));
      socket.data.roomId = String(session.room._id);
      socket.data.playerId = session.playerId;
      socket.data.role = session.role;
      next();
    } catch { next(new Error('A valid WhatsApp Snooker invitation is required.')); }
  });

  namespace.on('connection', async socket => {
    try {
      const room = await SnookerRoom.findById(socket.data.roomId).populate('players.playerId', 'displayName avatar');
      if (!room) return socket.disconnect(true);
      await socket.join(String(room._id));
      if (socket.data.role === 'spectator') {
        const connected = await namespace.in(String(room._id)).fetchSockets();
        if (connected.filter(entry => entry.data.role === 'spectator').length > 100) {
          socket.emit('snooker:unavailable', { error: 'This match has reached its spectator limit.' });
          return socket.disconnect(true);
        }
      }
      const sockets = await namespace.in(String(room._id)).fetchSockets();
      const count = sockets.filter(entry => entry.data.role === 'spectator').length;
      const state = engine.getPublicState(room, socket.data.playerId, socket.data.role, count);
      socket.emit('snooker:room:update', state);
      socket.emit('snooker:room:joined', {
        code: room.code, role: socket.data.role, playerCount: room.players.length,
        hostName: state.hostName
      });
      socket.to(String(room._id)).emit('snooker:spectators:update', { count });

      socket.on('snooker:player:ready', async (payload, ack) => {
        try {
          if (!requirePlayerAction(socket, 'ready')) throw Object.assign(new Error('Spectators cannot change player readiness.'), { statusCode: 403 });
          const updated = await engine.setReady(room, socket.data.playerId, payload?.ready);
          ack?.({ ok: true, room: engine.getPublicState(updated, socket.data.playerId, socket.data.role, count) });
        } catch (error) { ack?.({ ok: false, error: error.message }); }
      });

      socket.on('snooker:match:start', async (_payload, ack) => {
        try {
          if (!requirePlayerAction(socket, 'start')) throw Object.assign(new Error('Spectators cannot start a match.'), { statusCode: 403 });
          const currentRoom = await engine.getRoomByCode(room.code);
          const updated = await engine.startMatch(currentRoom, socket.data.playerId);
          ack?.({ ok: true });
        } catch (error) { ack?.({ ok: false, error: error.message }); }
      });

      socket.on('snooker:game:shot', async (payload, ack) => {
        try {
          const currentRoom = await engine.getRoomByCode(room.code);
          const result = await engine.takeShot(currentRoom, socket.data.playerId, socket.data.role, payload?.shot, payload?.actionId);
          ack?.({ ok: true, duplicate: Boolean(result.duplicate) });
        } catch (error) { ack?.({ ok: false, error: error.message }); }
      });

      socket.on('snooker:game:next-frame', async (_payload, ack) => {
        try {
          if (!requirePlayerAction(socket, 'next-frame')) throw Object.assign(new Error('Spectators cannot advance frames.'), { statusCode: 403 });
          const currentRoom = await engine.getRoomByCode(room.code);
          await engine.nextFrame(currentRoom, socket.data.playerId);
          ack?.({ ok: true });
        } catch (error) { ack?.({ ok: false, error: error.message }); }
      });

      socket.on('snooker:match:rematch', async (_payload, ack) => {
        try {
          if (!requirePlayerAction(socket, 'rematch')) throw Object.assign(new Error('Spectators cannot start a rematch.'), { statusCode: 403 });
          const currentRoom = await engine.getRoomByCode(room.code);
          await engine.rematch(currentRoom, socket.data.playerId);
          ack?.({ ok: true });
        } catch (error) { ack?.({ ok: false, error: error.message }); }
      });

      socket.on('snooker:chat:send', async (payload, ack) => {
        try { await engine.sendChat(socket, payload); ack?.({ ok: true }); }
        catch (error) { ack?.({ ok: false, error: error.message }); }
      });

      socket.on('disconnect', async () => {
        const remaining = await namespace.in(String(room._id)).fetchSockets();
        socket.to(String(room._id)).emit('snooker:spectators:update', {
          count: remaining.filter(entry => entry.data.role === 'spectator').length
        });
      });
    } catch (error) {
      console.error(`[Snooker] Socket setup failed (${error.name || 'Error'}).`);
      socket.disconnect(true);
    }
  });

  app.get('/api/snooker/invitation', requestRateLimit(60), async (req, res) => {
    if (!sameOriginRequest(req)) return res.redirect(303, '/snooker.html?invite=invalid');
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    const token = req.query.token;
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) {
      return res.redirect(303, '/snooker.html?invite=invalid');
    }
    // Keep old WhatsApp links working, but let the page exchange the token
    // explicitly so invitation handling and errors are visible to the user.
    return res.redirect(303, `/snooker.html?token=${encodeURIComponent(token)}`);
  });

  app.post('/api/snooker/session', requestRateLimit(60), asyncRoute(async (req, res) => {
    if (!sameOriginRequest(req)) return res.status(403).json({ error: 'Cross-origin Snooker requests are not allowed.' });
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    const exchanged = await engine.exchangeInvitation(req.body?.token);
    sendCookie(res, exchanged.sessionToken);
    return res.json({ room: engine.getPublicState(exchanged.room, exchanged.playerId, exchanged.role) });
  }));

  app.get('/api/snooker/public', requestRateLimit(60), asyncRoute(async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ rooms: await engine.publicRooms() });
  }));

  app.get('/api/snooker/rooms/:code', requestRateLimit(120), requireSession, asyncRoute(async (req, res) => {
    const access = req.snookerSession;
    roomFromSession(req);
    const room = await engine.getRoomByCode(req.params.code);
    if (!room) return res.status(404).json({ error: 'Snooker room not found.' });
    return respondWithRoom(res, room, access);
  }));

  app.get('/api/snooker/profile', requestRateLimit(60), requireSession, asyncRoute(async (req, res) => {
    return res.json({ profile: await engine.getProfile(req.snookerSession.playerId) });
  }));

  app.get('/api/snooker/history', requestRateLimit(60), requireSession, asyncRoute(async (req, res) => {
    return res.json({ history: await engine.getMatchHistory(req.snookerSession.playerId) });
  }));

  app.post('/api/snooker/profile/avatar', requestRateLimit(30), requireSession, asyncRoute(async (req, res) => {
    if (req.snookerSession.role !== 'player') return res.status(403).json({ error: 'Spectators cannot edit player profiles.' });
    return res.json({ profile: await engine.setAvatar(req.snookerSession.playerId, req.body?.avatar) });
  }));

  app.get('/api/snooker/leaderboard', requestRateLimit(60), requireSession, asyncRoute(async (req, res) => {
    const groupJid = req.query.scope === 'group' ? req.snookerSession.room.groupJid : null;
    return res.json({ leaderboard: await engine.getLeaderboard(groupJid) });
  }));

  app.post('/api/snooker/rooms/:code/ready', requestRateLimit(60), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    if (!engine.canRolePerform(req.snookerSession.role, 'ready')) return res.status(403).json({ error: 'Spectators cannot ready up.' });
    const updated = await engine.setReady(room, req.snookerSession.playerId, req.body?.ready);
    return respondWithRoom(res, updated, req.snookerSession);
  }));

  app.post('/api/snooker/rooms/:code/settings', requestRateLimit(30), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    if (!engine.canRolePerform(req.snookerSession.role, 'settings')) return res.status(403).json({ error: 'Spectators cannot change match settings.' });
    const updated = await engine.updateSettings(room, req.snookerSession.playerId, req.body || {});
    return respondWithRoom(res, updated, req.snookerSession);
  }));

  app.post('/api/snooker/rooms/:code/start', requestRateLimit(20), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    if (!engine.canRolePerform(req.snookerSession.role, 'start')) return res.status(403).json({ error: 'Spectators cannot start matches.' });
    const updated = await engine.startMatch(room, req.snookerSession.playerId);
    return respondWithRoom(res, updated, req.snookerSession);
  }));

  app.post('/api/snooker/rooms/:code/shot', requestRateLimit(90), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    const result = await engine.takeShot(room, req.snookerSession.playerId, req.snookerSession.role, req.body?.shot, req.body?.actionId);
    return respondWithRoom(res, result.room, req.snookerSession, { duplicate: Boolean(result.duplicate) });
  }));

  app.post('/api/snooker/rooms/:code/next-frame', requestRateLimit(20), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    if (!engine.canRolePerform(req.snookerSession.role, 'next-frame')) return res.status(403).json({ error: 'Spectators cannot advance frames.' });
    const updated = await engine.nextFrame(room, req.snookerSession.playerId);
    return respondWithRoom(res, updated, req.snookerSession);
  }));

  app.post('/api/snooker/rooms/:code/rematch', requestRateLimit(10), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    if (!engine.canRolePerform(req.snookerSession.role, 'rematch')) return res.status(403).json({ error: 'Spectators cannot start a rematch.' });
    const updated = await engine.rematch(room, req.snookerSession.playerId);
    return respondWithRoom(res, updated, req.snookerSession);
  }));

  app.post('/api/snooker/rooms/:code/leave', requestRateLimit(30), requireSession, asyncRoute(async (req, res) => {
    const room = roomFromSession(req);
    if (req.snookerSession.role === 'player' && room.status === 'playing') {
      return res.status(409).json({ error: 'You can reconnect to this active match. Finish the game before leaving the room.' });
    }
    if (req.snookerSession.role === 'player' && room.status === 'waiting') {
      const seat = room.players.findIndex(member => String(member.playerId._id || member.playerId) === req.snookerSession.playerId);
      if (seat === 0 && String(room.hostPlayerId) === req.snookerSession.playerId) {
        room.status = 'cancelled'; room.activeGroupJid = null;
      } else if (seat >= 0) room.players.splice(seat, 1);
      await room.save();
      engine.publishRoom(room._id);
    }
    res.clearCookie(engine.SESSION_COOKIE, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' || process.env.RENDER_EXTERNAL_URL?.startsWith('https://') || process.env.PUBLIC_APP_URL?.startsWith('https://'),
      sameSite: 'lax', path: '/'
    });
    return res.json({ left: true });
  }));

  return namespace;
}

module.exports = { initializeSnookerPlatform };
