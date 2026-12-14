const ARENA = require('../public/jetfight-map');
const WORLD = ARENA.world;
const PLAYER = Object.freeze({ width: 34, height: 48, halfWidth: 17, halfHeight: 24 });
const PHYSICS = Object.freeze({
  gravity: 920,
  thrust: 1580,
  maxFallSpeed: 620,
  maxRiseSpeed: 530,
  moveAcceleration: 1450,
  maxMoveSpeed: 340,
  groundFriction: 8,
  airFriction: 1.7,
  jumpSpeed: 430,
  boostSpeed: 650,
  boostDurationMs: 260,
  boostCooldownMs: 4200,
  fuelMax: 100,
  fuelDrainPerSecond: 43,
  fuelRegenPerSecond: 8,
  stationRegenPerSecond: 48,
  tagRange: 168,
  tagVerticalRange: 104,
  tagCooldownMs: 1150,
  tagAnimationMs: 360,
  respawnDelayMs: 1450,
  respawnProtectionMs: 2200,
  countdownMs: 3000,
  snapshotRate: 12
});

const PLATFORMS = ARENA.platforms;
const RECHARGE_STATIONS = ARENA.rechargeStations;
const SPAWNS = ARENA.spawns;
const SPAWN_CANDIDATES = Object.freeze([
  ...SPAWNS,
  ...[250, 350, 450, 570, 650, 735].flatMap(y =>
    Array.from({ length: 28 }, (_, index) => ({ x: 65 + index * 84, y }))
  )
]);

const VALID_CHARACTERS = new Set(['Nova', 'Bolt', 'Aero', 'Pixel']);
const VALID_COSMETICS = new Set(['standard', 'nebula-trail', 'prism-visor', 'solar-flare']);

function createMatch({
  matchId = null,
  roomId,
  roomCode,
  players,
  durationSeconds = 120,
  scoreTarget = 5,
  now = Date.now()
}) {
  const activePlayers = (players || []).slice(0, 12);
  if (activePlayers.length < 2) throw new Error('At least two players are required to start a match.');

  const spawned = [];
  const matchPlayers = activePlayers.map((player, index) => {
    const spawn = selectSpawn(spawned, index);
    const state = {
      id: String(player.id),
      name: String(player.name || 'Pilot').slice(0, 24),
      character: VALID_CHARACTERS.has(player.character) ? player.character : 'Nova',
      cosmetic: VALID_COSMETICS.has(player.cosmetic) ? player.cosmetic : 'standard',
      score: Math.max(0, Number(player.score) || 0),
      tags: Math.max(0, Number(player.tags) || 0),
      active: true,
      x: spawn.x,
      y: spawn.y,
      vx: 0,
      vy: 0,
      fuel: PHYSICS.fuelMax,
      facing: index % 2 === 0 ? 1 : -1,
      grounded: true,
      connected: Boolean(player.connected),
      input: emptyInput(),
      jumpWasDown: false,
      tagWasDown: false,
      boostWasDown: false,
      tagReadyAt: now,
      boostReadyAt: now,
      boostUntil: 0,
      tagAnimationUntil: 0,
      landingUntil: 0,
      respawnAt: 0,
      protectedUntil: now,
      mode: 'idle'
    };
    spawned.push(state);
    return state;
  });

  return {
    matchId: matchId ? String(matchId) : null,
    roomId: String(roomId),
    roomCode,
    phase: 'countdown',
    players: matchPlayers,
    startedAt: null,
    countdownEndsAt: now + PHYSICS.countdownMs,
    endsAt: null,
    completedAt: null,
    completionReason: null,
    durationSeconds: Math.max(60, Math.min(300, Number(durationSeconds) || 120)),
    scoreTarget: Math.max(1, Math.min(20, Number(scoreTarget) || 5)),
    nextSpawnIndex: matchPlayers.length % SPAWNS.length
  };
}

function emptyInput() {
  return { left: false, right: false, thrust: false, jump: false, tag: false, boost: false };
}

function setInput(match, playerId, payload) {
  if (!match || match.phase !== 'playing' || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return false;
  }
  const player = match.players.find(entry => entry.id === String(playerId));
  if (!player || player.active === false) return false;
  player.input = {
    left: payload.left === true,
    right: payload.right === true,
    thrust: payload.thrust === true,
    jump: payload.jump === true,
    tag: payload.tag === true,
    boost: payload.boost === true
  };
  return true;
}

function selectSpawn(occupiedPlayers, startIndex = 0) {
  for (let offset = 0; offset < SPAWN_CANDIDATES.length; offset++) {
    const spawn = SPAWN_CANDIDATES[(startIndex + offset) % SPAWN_CANDIDATES.length];
    const clear = occupiedPlayers.every(player =>
      Math.abs(player.x - spawn.x) >= PLAYER.width + 12 ||
      Math.abs(player.y - spawn.y) >= PLAYER.height + 12
    );
    if (clear && !insidePlatform(spawn.x, spawn.y, PLAYER)) return spawn;
  }
  throw new Error('No safe Jetfight spawn point is available.');
}

function insidePlatform(x, y, size = PLAYER) {
  return PLATFORMS.some(platform =>
    x + size.halfWidth > platform.x &&
    x - size.halfWidth < platform.x + platform.width &&
    y + size.halfHeight > platform.y &&
    y - size.halfHeight < platform.y + platform.height
  );
}

function movePlayer(player, dt, now, match) {
  if (player.respawnAt > now) {
    player.mode = 'respawning';
    return;
  }
  if (player.respawnAt) {
    const spawn = selectSpawn(
      match.players.filter(other => other !== player && other.active !== false && other.respawnAt <= now),
      match.nextSpawnIndex
    );
    match.nextSpawnIndex = (match.nextSpawnIndex + 1) % SPAWNS.length;
    player.x = spawn.x;
    player.y = spawn.y;
    player.vx = 0;
    player.vy = 0;
    player.grounded = true;
    player.fuel = PHYSICS.fuelMax;
    player.protectedUntil = now + PHYSICS.respawnProtectionMs;
    player.respawnAt = 0;
    player.input = emptyInput();
    player.jumpWasDown = false;
    player.tagWasDown = false;
    player.boostWasDown = false;
    player.mode = 'respawning';
    player.landingUntil = now + 300;
    return;
  }

  const { input } = player;
  const horizontal = Number(input.right) - Number(input.left);
  if (horizontal) player.facing = horizontal;

  const boostPressed = input.boost && !player.boostWasDown;
  if (boostPressed && player.boostReadyAt <= now) {
    const direction = horizontal || player.facing || 1;
    player.vx = direction * PHYSICS.boostSpeed;
    if (!horizontal) player.vy = Math.min(player.vy, -230);
    player.boostReadyAt = now + PHYSICS.boostCooldownMs;
    player.boostUntil = now + PHYSICS.boostDurationMs;
  }
  player.boostWasDown = input.boost;

  const jumpPressed = input.jump && !player.jumpWasDown;
  if (jumpPressed && player.grounded) {
    player.vy = -PHYSICS.jumpSpeed;
    player.grounded = false;
  }
  player.jumpWasDown = input.jump;

  if (horizontal) {
    player.vx += horizontal * PHYSICS.moveAcceleration * dt;
  } else {
    const friction = player.grounded ? PHYSICS.groundFriction : PHYSICS.airFriction;
    player.vx *= Math.exp(-friction * dt);
  }
  player.vx = clamp(player.vx, -PHYSICS.maxMoveSpeed, PHYSICS.maxMoveSpeed);

  if (input.thrust && player.fuel > 0) {
    player.vy -= PHYSICS.thrust * dt;
    player.fuel = Math.max(0, player.fuel - PHYSICS.fuelDrainPerSecond * dt);
  } else {
    player.vy += PHYSICS.gravity * dt;
    player.fuel = Math.min(PHYSICS.fuelMax, player.fuel + PHYSICS.fuelRegenPerSecond * dt);
  }
  if (now < player.boostUntil) {
    player.vx = Math.sign(player.vx || player.facing) * Math.max(Math.abs(player.vx), PHYSICS.boostSpeed);
  }
  player.vx = clamp(player.vx, -PHYSICS.boostSpeed, PHYSICS.boostSpeed);
  player.vy = clamp(player.vy, -PHYSICS.maxRiseSpeed, PHYSICS.maxFallSpeed);

  const previousX = player.x;
  player.x += player.vx * dt;
  resolveHorizontal(player, previousX);

  const wasGrounded = player.grounded;
  const previousY = player.y;
  player.y += player.vy * dt;
  player.grounded = false;
  resolveVertical(player, previousY, wasGrounded, now);

  player.fuel = Math.min(PHYSICS.fuelMax, player.fuel + stationFuel(player) * dt);
  updateAnimationMode(player, input, now);
}

function resolveHorizontal(player, previousX) {
  player.x = clamp(player.x, PLAYER.halfWidth, WORLD.width - PLAYER.halfWidth);
  for (const platform of PLATFORMS) {
    const overlapsY = player.y + PLAYER.halfHeight > platform.y &&
      player.y - PLAYER.halfHeight < platform.y + platform.height;
    if (!overlapsY) continue;

    if (player.vx > 0 && previousX + PLAYER.halfWidth <= platform.x &&
        player.x + PLAYER.halfWidth > platform.x) {
      player.x = platform.x - PLAYER.halfWidth;
      player.vx = 0;
    } else if (player.vx < 0 && previousX - PLAYER.halfWidth >= platform.x + platform.width &&
        player.x - PLAYER.halfWidth < platform.x + platform.width) {
      player.x = platform.x + platform.width + PLAYER.halfWidth;
      player.vx = 0;
    }
  }
}

function resolveVertical(player, previousY, wasGrounded, now) {
  for (const platform of PLATFORMS) {
    const overlapsX = player.x + PLAYER.halfWidth > platform.x &&
      player.x - PLAYER.halfWidth < platform.x + platform.width;
    if (!overlapsX) continue;

    const previousBottom = previousY + PLAYER.halfHeight;
    const nextBottom = player.y + PLAYER.halfHeight;
    if (player.vy >= 0 && previousBottom <= platform.y && nextBottom >= platform.y) {
      player.y = platform.y - PLAYER.halfHeight;
      player.vy = 0;
      player.grounded = true;
      if (!wasGrounded) player.landingUntil = now + 190;
      return;
    }

    const platformBottom = platform.y + platform.height;
    const previousTop = previousY - PLAYER.halfHeight;
    const nextTop = player.y - PLAYER.halfHeight;
    if (player.vy < 0 && previousTop >= platformBottom && nextTop <= platformBottom) {
      player.y = platformBottom + PLAYER.halfHeight;
      player.vy = 0;
      return;
    }
  }

  if (player.y < PLAYER.halfHeight) {
    player.y = PLAYER.halfHeight;
    player.vy = Math.max(0, player.vy);
  }
  if (player.y > WORLD.height + PLAYER.height) {
    player.respawnAt = now + PHYSICS.respawnDelayMs;
    player.mode = 'respawning';
  }
}

function stationFuel(player) {
  return RECHARGE_STATIONS.some(station =>
    Math.hypot(player.x - station.x, player.y - station.y) <= station.radius
  )
    ? PHYSICS.stationRegenPerSecond
    : 0;
}

function updateAnimationMode(player, input, now) {
  if (player.respawnAt > now || now < player.landingUntil) player.mode = 'landing';
  else if (now < player.tagAnimationUntil) player.mode = 'tagging';
  else if (now < player.boostUntil || (input.thrust && player.fuel > 0 && player.vy < 0)) player.mode = 'flying';
  else if (!player.grounded) player.mode = 'falling';
  else player.mode = 'idle';
}

function tryTag(match, attacker, now) {
  if (attacker.tagReadyAt > now || attacker.protectedUntil > now || attacker.respawnAt > now) return null;
  let target = null;
  let nearest = Infinity;
  for (const player of match.players) {
    if (player === attacker || player.active === false || player.respawnAt > now || player.protectedUntil > now) continue;
    const dx = player.x - attacker.x;
    const dy = player.y - attacker.y;
    const distance = Math.hypot(dx, dy);
    if (dx * attacker.facing < -8 || distance > PHYSICS.tagRange || Math.abs(dy) > PHYSICS.tagVerticalRange) continue;
    if (lineBlocked(attacker, player)) continue;
    if (distance < nearest) {
      nearest = distance;
      target = player;
    }
  }
  attacker.tagReadyAt = now + PHYSICS.tagCooldownMs;
  attacker.tagAnimationUntil = now + PHYSICS.tagAnimationMs;
  if (!target) return { type: 'tag-missed', playerId: attacker.id };

  attacker.score += 1;
  attacker.tags += 1;
  target.respawnAt = now + PHYSICS.respawnDelayMs;
  target.vx = 0;
  target.vy = 0;
  target.input = emptyInput();
  target.mode = 'respawning';
  const event = {
    type: 'tag-hit',
    attackerId: attacker.id,
    attackerName: attacker.name,
    targetId: target.id,
    targetName: target.name,
    score: attacker.score,
    x: target.x,
    y: target.y
  };
  if (attacker.score >= match.scoreTarget) completeMatch(match, now, 'score');
  return event;
}

function lineBlocked(attacker, target) {
  const dx = target.x - attacker.x;
  const dy = target.y - attacker.y;
  for (let step = 1; step < 8; step++) {
    const ratio = step / 8;
    const x = attacker.x + dx * ratio;
    const y = attacker.y + dy * ratio;
    if (PLATFORMS.some(platform =>
      x > platform.x && x < platform.x + platform.width &&
      y > platform.y && y < platform.y + platform.height
    )) return true;
  }
  return false;
}

function simulateStep(match, deltaSeconds, now = Date.now()) {
  if (!match || match.phase === 'completed') return [];
  const dt = clamp(Number(deltaSeconds) || 0, 0, 0.05);
  const events = [];
  if (match.phase === 'countdown') {
    if (now >= match.countdownEndsAt) {
      match.phase = 'playing';
      match.startedAt = now;
      match.endsAt = now + match.durationSeconds * 1000;
      events.push({ type: 'phase', phase: 'playing', endsAt: match.endsAt });
    } else {
      return events;
    }
  }
  if (match.phase !== 'playing') return events;

  for (const player of match.players) {
    if (match.phase !== 'playing') break;
    if (player.active === false) continue;
    movePlayer(player, dt, now, match);
    if (player.input.tag && !player.tagWasDown && player.respawnAt <= now) {
      const event = tryTag(match, player, now);
      if (event) events.push(event);
    }
    player.tagWasDown = player.input.tag;
  }

  if (match.phase === 'playing' && now >= match.endsAt) {
    completeMatch(match, now, 'time');
    events.push({ type: 'phase', phase: 'completed', reason: 'time' });
  } else if (match.phase === 'completed') {
    events.push({ type: 'phase', phase: 'completed', reason: match.completionReason });
  }
  return events;
}

function completeMatch(match, now, reason) {
  if (match.phase === 'completed') return;
  match.phase = 'completed';
  match.completedAt = now;
  match.completionReason = reason;
  const sorted = match.players.filter(player => player.active !== false).sort((a, b) =>
    b.score - a.score || b.tags - a.tags || a.name.localeCompare(b.name)
  );
  let rank = 0;
  let previousScore = null;
  let previousTags = null;
  match.results = sorted.map((player, index) => {
    if (player.score !== previousScore || player.tags !== previousTags) rank = index + 1;
    previousScore = player.score;
    previousTags = player.tags;
    return {
      playerId: player.id,
      name: player.name,
      character: player.character,
      cosmetic: player.cosmetic,
      score: player.score,
      tags: player.tags,
      place: rank
    };
  });
  match.winnerId = match.results[0]?.playerId || null;
  for (const player of match.players) {
    if (player.id === match.winnerId) player.mode = 'victory';
  }
}

function buildSnapshot(match, now = Date.now()) {
  if (!match) return null;
  return {
    matchId: match.matchId,
    roomId: match.roomId,
    roomCode: match.roomCode,
    phase: match.phase,
    startedAt: match.startedAt,
    countdown: match.phase === 'countdown' ? Math.max(0, Math.ceil((match.countdownEndsAt - now) / 1000)) : 0,
    remainingMs: match.endsAt ? Math.max(0, match.endsAt - now) : match.durationSeconds * 1000,
    durationSeconds: match.durationSeconds,
    scoreTarget: match.scoreTarget,
    winnerId: match.winnerId || null,
    completionReason: match.completionReason,
    results: match.results || [],
    players: match.players.map(player => ({
      id: player.id,
      name: player.name,
      character: player.character,
      x: Math.round(player.x * 10) / 10,
      y: Math.round(player.y * 10) / 10,
      vx: Math.round(player.vx * 10) / 10,
      vy: Math.round(player.vy * 10) / 10,
      facing: player.facing,
      score: player.score,
      tags: player.tags,
      fuel: Math.round(player.fuel),
      fuelMax: PHYSICS.fuelMax,
      grounded: player.grounded,
      connected: player.connected,
      active: player.active !== false,
      mode: player.mode,
      protected: player.protectedUntil > now || player.respawnAt > now,
      respawnMs: Math.max(0, player.respawnAt - now),
      tagReadyMs: Math.max(0, player.tagReadyAt - now),
      boostReadyMs: Math.max(0, player.boostReadyAt - now),
      boosting: player.boostUntil > now
    }))
  };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

module.exports = {
  WORLD,
  PLAYER,
  PHYSICS,
  PLATFORMS,
  RECHARGE_STATIONS,
  SPAWNS,
  createMatch,
  setInput,
  simulateStep,
  tryTag,
  completeMatch,
  buildSnapshot,
  selectSpawn
};
