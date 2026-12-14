const test = require('node:test');
const assert = require('node:assert/strict');
const arena = require('../public/jetfight-map');
const game = require('../services/jetfight-simulation');

function createStartedMatch(options = {}) {
  const now = options.now || 1000;
  const match = game.createMatch({
    roomId: 'room-1',
    roomCode: 'ABC234',
    players: options.players || [
      { id: 'pilot-1', name: 'Nova', character: 'Nova' },
      { id: 'pilot-2', name: 'Bolt', character: 'Bolt' }
    ],
    durationSeconds: options.durationSeconds || 120,
    scoreTarget: options.scoreTarget || 5,
    now
  });
  game.simulateStep(match, 0, now + game.PHYSICS.countdownMs);
  return match;
}

test('shared Neon Hangar map supports 12 clear spawn positions', () => {
  assert.equal(arena.spawns.length, 12);
  assert.equal(arena.world.width, game.WORLD.width);
  assert.equal(arena.world.height, game.WORLD.height);
  for (let first = 0; first < arena.spawns.length; first++) {
    for (let second = first + 1; second < arena.spawns.length; second++) {
      assert.ok(Math.abs(arena.spawns[first].x - arena.spawns[second].x) >= game.PLAYER.width + 12);
    }
  }
});

test('match starts with an authoritative countdown and assigns unique pilots', () => {
  const match = game.createMatch({
    roomId: 'room-1',
    roomCode: 'ABC234',
    players: Array.from({ length: 12 }, (_, index) => ({ id: `pilot-${index}`, name: `Pilot ${index}` })),
    now: 1000
  });
  assert.equal(match.phase, 'countdown');
  assert.equal(match.players.length, 12);
  assert.equal(new Set(match.players.map(player => `${player.x}:${player.y}`)).size, 12);
  assert.equal(game.simulateStep(match, 0, 3999).length, 0);
  assert.equal(game.simulateStep(match, 0, 4000)[0].phase, 'playing');
  assert.throws(() => game.createMatch({ roomId: 'x', roomCode: 'ABC', players: [{ id: 'only-one' }] }), /two players/i);
});

test('server accepts only bounded boolean inputs and applies horizontal movement', () => {
  const match = createStartedMatch();
  const player = match.players[0];
  const startX = player.x;
  assert.equal(game.setInput(match, 'unknown', { right: true }), false);
  assert.equal(game.setInput(match, player.id, { right: true, x: 90000, y: -90000 }), true);
  for (let step = 0; step < 8; step++) {
    game.simulateStep(match, 0.05, 4010 + step * 50);
  }
  assert.ok(player.x > startX);
  assert.ok(player.x < game.WORLD.width);
  assert.equal(player.input.left, false);
});

test('jetpack consumes fuel, gravity resumes, and jump lands on platforms', () => {
  const match = createStartedMatch();
  const player = match.players[0];
  const startingFuel = player.fuel;
  const startingY = player.y;
  game.setInput(match, player.id, { thrust: true });
  for (let step = 0; step < 8; step++) {
    game.simulateStep(match, 0.05, 4010 + step * 50);
  }
  assert.ok(player.fuel < startingFuel);
  assert.ok(player.y < startingY);

  game.setInput(match, player.id, { thrust: false });
  const yAfterThrust = player.y;
  for (let step = 0; step < 8; step++) {
    game.simulateStep(match, 0.05, 4420 + step * 50);
  }
  assert.ok(player.y > yAfterThrust);

  player.x = 220;
  player.y = 640;
  player.vx = 0;
  player.vy = 520;
  player.grounded = false;
  game.simulateStep(match, 0.05, 4900);
  game.simulateStep(match, 0.05, 4950);
  assert.equal(player.grounded, true);
  assert.equal(player.y, 698 - game.PLAYER.halfHeight);

  game.setInput(match, player.id, { jump: true });
  game.simulateStep(match, 0.05, 5000);
  assert.ok(player.vy < 0);
});

test('boost has a cooldown and arena boundaries clamp movement', () => {
  const match = createStartedMatch();
  const player = match.players[0];
  game.setInput(match, player.id, { boost: true, right: true });
  game.simulateStep(match, 0.05, 4010);
  const cooldown = player.boostReadyAt;
  assert.ok(player.vx > game.PHYSICS.maxMoveSpeed);

  game.setInput(match, player.id, { boost: false });
  game.simulateStep(match, 0.05, 4060);
  game.setInput(match, player.id, { boost: true });
  game.simulateStep(match, 0.05, 4110);
  assert.equal(player.boostReadyAt, cooldown);

  player.x = game.PLAYER.halfWidth;
  player.vx = -game.PHYSICS.boostSpeed;
  game.setInput(match, player.id, { left: true });
  for (let step = 0; step < 10; step++) {
    game.simulateStep(match, 0.05, 4200 + step * 50);
  }
  assert.ok(player.x >= game.PLAYER.halfWidth);
});

test('respawn avoids occupied spawn space and clears held controls', () => {
  const match = createStartedMatch();
  const [respawning, blocker] = match.players;
  const occupiedSpawn = arena.spawns[0];
  blocker.x = occupiedSpawn.x;
  blocker.y = occupiedSpawn.y;
  respawning.respawnAt = 4999;
  respawning.input = { left: true, right: true, thrust: true, jump: true, tag: true, boost: true };
  match.nextSpawnIndex = 0;

  game.simulateStep(match, 0.016, 5000);

  assert.ok(
    Math.abs(respawning.x - blocker.x) >= game.PLAYER.width + 12 ||
    Math.abs(respawning.y - blocker.y) >= game.PLAYER.height + 12
  );
  assert.deepEqual(respawning.input, {
    left: false,
    right: false,
    thrust: false,
    jump: false,
    tag: false,
    boost: false
  });
  assert.ok(respawning.protectedUntil > 5000);
});

test('energy tags require range and facing, award points, and respawn with protection', () => {
  const match = createStartedMatch({ scoreTarget: 1 });
  const [attacker, target] = match.players;
  const now = 5000;
  attacker.x = 300;
  attacker.y = 600;
  attacker.facing = 1;
  target.x = 420;
  target.y = 610;
  attacker.tagReadyAt = now;
  target.protectedUntil = 0;

  const hit = game.tryTag(match, attacker, now);
  assert.equal(hit.type, 'tag-hit');
  assert.equal(attacker.score, 1);
  assert.ok(target.respawnAt > now);
  assert.equal(match.phase, 'completed');
  assert.equal(match.results[0].playerId, attacker.id);
  assert.equal(attacker.mode, 'victory');

  const protectedMatch = createStartedMatch();
  const [protectedAttacker, protectedTarget] = protectedMatch.players;
  protectedAttacker.x = 300;
  protectedAttacker.y = 600;
  protectedTarget.x = 420;
  protectedTarget.y = 600;
  protectedTarget.protectedUntil = 9000;
  const miss = game.tryTag(protectedMatch, protectedAttacker, 5000);
  assert.equal(miss.type, 'tag-missed');
  assert.equal(protectedAttacker.score, 0);
});

test('match timer produces persistent standings and stable ties', () => {
  const match = createStartedMatch({ durationSeconds: 60 });
  const [first, second] = match.players;
  first.score = 3;
  first.tags = 3;
  second.score = 3;
  second.tags = 3;
  match.endsAt = 9000;
  const events = game.simulateStep(match, 0, 9000);
  assert.equal(match.phase, 'completed');
  assert.equal(match.completionReason, 'time');
  assert.equal(match.results[0].place, 1);
  assert.equal(match.results[1].place, 1);
  assert.ok(events.some(event => event.type === 'phase' && event.phase === 'completed'));
  const snapshot = game.buildSnapshot(match, 9000);
  assert.equal(snapshot.results.length, 2);
});
