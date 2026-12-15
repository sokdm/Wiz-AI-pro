const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../services/snooker-rules');

function gameWithShot({ targetColor = 'red', redsRemaining = 1, finalColorIndex = 0, bestOf = 3, scores = [0, 0], players = null } = {}) {
  const game = rules.initialGameState(bestOf);
  game.players = players || [
    { name: 'A', currentBreak: 0, highestBreak: 0, framesWon: 0, breaks: [] },
    { name: 'B', currentBreak: 0, highestBreak: 0, framesWon: 0, breaks: [] }
  ];
  game.balls = [
    { id: 'cue', color: 'white', x: 100, y: 50, vx: 0, vy: 0, potted: false },
    { id: targetColor === 'red' ? 'red-1' : targetColor, color: targetColor, x: 150, y: 50, vx: 0, vy: 0, potted: false },
    ...['red-2', 'yellow', 'green', 'brown', 'blue', 'pink', 'black']
      .filter(id => id !== (targetColor === 'red' ? 'red-1' : targetColor))
      .map(id => ({ id, color: id.startsWith('red') ? 'red' : id, x: 800, y: 430, vx: 0, vy: 0, potted: true }))
  ];
  game.redsRemaining = redsRemaining;
  game.on = targetColor === 'red' ? 'red' : redsRemaining ? 'color' : targetColor;
  game.finalColorIndex = finalColorIndex;
  game.frameScores = [...scores];
  game.matchPoints = [...scores];
  return game;
}

function shoot(game, options = {}) {
  return rules.applyShot(game, {
    angle: 0, power: 1, nominatedColor: game.on === 'color' ? 'yellow' : undefined,
    ...options
  });
}

test('sets up the regulation ball count, colours and points', () => {
  const balls = rules.createRack();
  assert.equal(balls.length, 22);
  assert.equal(balls.filter(ball => ball.color === 'red').length, 15);
  assert.deepEqual(rules.COLOR_ORDER, ['yellow', 'green', 'brown', 'blue', 'pink', 'black']);
  assert.deepEqual(rules.BALL_VALUES, { red: 1, yellow: 2, green: 3, brown: 4, blue: 5, pink: 6, black: 7 });
  const cue = balls.find(ball => ball.id === 'cue');
  assert.ok(cue.x <= 200 && Math.hypot(cue.x - 200, cue.y - 250) <= 72);
  assert.ok(balls.every(ball => ball.id === 'cue' || Math.hypot(ball.x - cue.x, ball.y - cue.y) >= rules.TABLE.radius * 2));
});

test('a potted red scores one, keeps the visit and makes a colour next', () => {
  const result = shoot(gameWithShot());
  assert.equal(result.game.frameScores[0], 1);
  assert.equal(result.game.matchPoints[0], 1);
  assert.equal(result.game.redsRemaining, 0);
  assert.equal(result.game.on, 'color');
  assert.equal(result.game.currentPlayer, 0);
});

test('a colour after a red scores its value, is respotted and returns the target to red', () => {
  const game = gameWithShot({ targetColor: 'yellow', redsRemaining: 2 });
  const result = shoot(game, { nominatedColor: 'yellow' });
  assert.equal(result.game.frameScores[0], 2);
  assert.equal(result.game.balls.find(ball => ball.id === 'yellow').potted, false);
  assert.equal(result.game.on, 'red');
  assert.equal(result.game.currentPlayer, 0);
});

test('final colours follow yellow through black and stay down when potted', () => {
  for (let index = 0; index < rules.COLOR_ORDER.length; index++) {
    const game = gameWithShot({ targetColor: rules.COLOR_ORDER[index], redsRemaining: 0, finalColorIndex: index });
    assert.equal(rules.activeOn(game), rules.COLOR_ORDER[index]);
    const result = shoot(game);
    if (index < rules.COLOR_ORDER.length - 1) {
      assert.equal(result.game.finalColorIndex, index + 1);
      assert.equal(result.game.balls.find(ball => ball.id === rules.COLOR_ORDER[index]).potted, true);
      assert.equal(result.game.currentPlayer, 0);
    } else {
      assert.equal(result.game.phase, 'frame-over');
      assert.equal(result.game.players[0].framesWon, 1);
    }
  }
});

test('a no-contact shot is a four point foul and passes the turn', () => {
  const game = gameWithShot();
  game.balls[0].x = 400;
  game.balls[0].y = 250;
  game.balls[1].x = 800;
  game.balls[1].y = 400;
  const result = shoot(game, { angle: Math.PI });
  assert.equal(result.game.frameScores[1], 4);
  assert.equal(result.game.currentPlayer, 1);
  assert.equal(result.events[0].type, 'foul');
});

test('a red potted during a foul stays down and is removed from the remaining count', () => {
  const game = gameWithShot({ redsRemaining: 2 });
  game.balls[0].x = 850;
  game.balls[0].y = 50;
  game.balls[1].x = 920;
  game.balls[1].y = 50;
  const yellow = game.balls.find(ball => ball.id === 'yellow');
  yellow.x = 880;
  yellow.y = 50;
  yellow.potted = false;

  const result = shoot(game);
  assert.ok(result.events.some(event => event.type === 'foul'));
  assert.equal(result.game.balls.find(ball => ball.id === 'red-1').potted, true);
  assert.equal(result.game.redsRemaining, 1);
  assert.equal(result.game.on, 'red');
});

test('cue ball in hand is restricted to the baulk D and overlapping placement is rejected', () => {
  assert.deepEqual(rules.validateCuePosition({ x: 170, y: 250 }), { x: 170, y: 250 });
  assert.throws(() => rules.validateCuePosition({ x: 260, y: 250 }), /baulk D/);
  const game = gameWithShot();
  game.ballInHand = true;
  game.balls[1].x = 160;
  game.balls[1].y = 250;
  assert.throws(() => shoot(game, { cuePosition: { x: 160, y: 250 } }), /overlap/);
});

test('the black tie-break respots black and the next legal black pot decides the frame', () => {
  const game = gameWithShot({ targetColor: 'black', redsRemaining: 0, finalColorIndex: 5, scores: [10, 17], bestOf: 1 });
  const tied = shoot(game);
  assert.equal(tied.game.tiedBlack, true);
  assert.equal(tied.game.balls.find(ball => ball.id === 'black').potted, false);
  assert.equal(tied.game.currentPlayer, 1);
  tied.game.balls.find(ball => ball.id === 'cue').x = 100;
  tied.game.balls.find(ball => ball.id === 'cue').y = 50;
  tied.game.balls.find(ball => ball.id === 'black').x = 150;
  tied.game.balls.find(ball => ball.id === 'black').y = 50;
  const winner = rules.applyShot(tied.game, { angle: 0, power: 1, nominatedColor: 'black' });
  assert.equal(winner.game.phase, 'match-over');
  assert.equal(winner.game.currentPlayer, 1);
});

test('match completion waits for the best-of majority', () => {
  const game = gameWithShot({ targetColor: 'black', redsRemaining: 0, finalColorIndex: 5, bestOf: 3 });
  const firstFrame = shoot(game);
  assert.equal(firstFrame.game.phase, 'frame-over');
  const next = rules.nextFrame(firstFrame.game);
  assert.equal(next.frameNo, 2);
  assert.equal(next.matchId, firstFrame.game.matchId);
  next.players[0].framesWon = 1;
  next.currentPlayer = 0;
  next.finalColorIndex = 5;
  next.redsRemaining = 0;
  next.balls = gameWithShot({ targetColor: 'black', redsRemaining: 0, finalColorIndex: 5 }).balls;
  const decisive = shoot(next);
  assert.equal(decisive.game.phase, 'match-over');
});

test('rooms are capped at two players and spectator roles cannot perform game actions', () => {
  assert.equal(rules.validateRoomCapacity([{}, {}]), true);
  assert.equal(rules.validateRoomCapacity([{}, {}, {}]), false);
  for (const action of ['ready', 'start', 'settings', 'shot', 'next-frame', 'rematch']) {
    assert.equal(rules.canRolePerform('spectator', action), false, `spectator must not ${action}`);
    assert.equal(rules.canRolePerform('player', action), true, `player may ${action}`);
  }
  assert.equal(rules.canRolePerform('spectator', 'chat'), false);
});

