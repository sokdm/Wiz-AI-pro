const BALL_VALUES = Object.freeze({ red: 1, yellow: 2, green: 3, brown: 4, blue: 5, pink: 6, black: 7 });
const COLOR_ORDER = Object.freeze(['yellow', 'green', 'brown', 'blue', 'pink', 'black']);
const TABLE = Object.freeze({ width: 1000, height: 500, radius: 10, left: 35, right: 965, top: 35, bottom: 465 });
const POCKETS = Object.freeze([
  { x: 35, y: 35 }, { x: 500, y: 35 }, { x: 965, y: 35 },
  { x: 35, y: 465 }, { x: 500, y: 465 }, { x: 965, y: 465 }
]);
const DT = 1 / 120;
const MAX_TIME = 12;
const FRICTION = 170;
const RESTITUTION = 0.96;
const CUSHION_RESTITUTION = 0.88;
const PLAYER_ACTIONS = new Set(['ready', 'start', 'settings', 'shot', 'next-frame', 'rematch']);

function createRack() {
  const balls = [{ id: 'cue', color: 'white', x: 160, y: 250, vx: 0, vy: 0, potted: false }];
  const colors = [
    ['yellow', 200, 175], ['green', 200, 325], ['brown', 200, 250],
    ['blue', 500, 250], ['pink', 700, 250], ['black', 855, 250]
  ];
  for (const [color, x, y] of colors) balls.push({ id: color, color, x, y, vx: 0, vy: 0, potted: false });
  let index = 0;
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col <= row; col++) {
      balls.push({
        id: `red-${++index}`, color: 'red',
        x: 760 + row * 18,
        y: 250 + (col - row / 2) * 20.6,
        vx: 0, vy: 0, potted: false
      });
    }
  }
  return balls;
}

function cloneBalls(balls) {
  return balls.map(ball => ({ ...ball }));
}

function isNearPocket(x, y, margin = 25) {
  return POCKETS.some(pocket => Math.hypot(x - pocket.x, y - pocket.y) < margin);
}

function moving(balls) {
  return balls.some(ball => !ball.potted && Math.hypot(ball.vx, ball.vy) > 7);
}

function collideBalls(balls, onContact, onCollision) {
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    if (a.potted) continue;
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j];
      if (b.potted) continue;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      const distance = Math.hypot(dx, dy);
      const minDistance = TABLE.radius * 2;
      if (distance >= minDistance || distance === 0) continue;
      const nx = dx / distance;
      const ny = dy / distance;
      const overlap = minDistance - distance;
      onCollision(a, b);
      a.x -= nx * overlap / 2;
      a.y -= ny * overlap / 2;
      b.x += nx * overlap / 2;
      b.y += ny * overlap / 2;
      const relative = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (relative < 0) {
        const impulse = -(1 + RESTITUTION) * relative / 2;
        a.vx -= impulse * nx;
        a.vy -= impulse * ny;
        b.vx += impulse * nx;
        b.vy += impulse * ny;
      }
      if (a.id === 'cue') onContact(b);
      else if (b.id === 'cue') onContact(a);
    }
  }
}

function simulateShot(inputBalls, shot, firstContactRef) {
  const balls = cloneBalls(inputBalls);
  const cue = balls.find(ball => ball.id === 'cue' && !ball.potted);
  if (!cue) throw new Error('The cue ball is missing.');
  const angle = Number(shot.angle);
  const power = Number(shot.power);
  const spin = shot.spin || {};
  if (!Number.isFinite(angle) || !Number.isFinite(power) || power < 0.08 || power > 1) {
    throw new Error('Choose a valid shot angle and power.');
  }
  if (!Number.isFinite(Number(spin.x || 0)) || !Number.isFinite(Number(spin.y || 0)) ||
      Math.abs(Number(spin.x || 0)) > 1 || Math.abs(Number(spin.y || 0)) > 1) {
    throw new Error('Cue spin must be between -1 and 1.');
  }
  const speed = 360 + power * 940;
  cue.vx = Math.cos(angle) * speed;
  cue.vy = Math.sin(angle) * speed;
  // Side and follow/draw spin add a small, bounded cue-ball effect.
  cue.vy += Number(spin.x || 0) * speed * 0.08;
  cue.vx += Math.cos(angle) * Number(spin.y || 0) * speed * 0.06;

  const potted = [];
  const cushionContacts = new Set();
  const collisions = [];
  const snapshots = [];
  const cushionAfterContact = new Set();
  let elapsed = 0;
  const contact = ball => {
    if (!firstContactRef.value) firstContactRef.value = ball.id;
  };

  while (elapsed < MAX_TIME && moving(balls)) {
    for (const ball of balls) {
      if (ball.potted) continue;
      const speedNow = Math.hypot(ball.vx, ball.vy);
      if (speedNow > 0) {
        const nextSpeed = Math.max(0, speedNow - FRICTION * DT);
        const factor = nextSpeed / speedNow;
        ball.vx *= factor;
        ball.vy *= factor;
      }
      ball.x += ball.vx * DT;
      ball.y += ball.vy * DT;

      const pocket = POCKETS.find(entry => Math.hypot(ball.x - entry.x, ball.y - entry.y) < 24);
      if (pocket) {
        ball.potted = true;
        ball.vx = 0;
        ball.vy = 0;
        potted.push(ball.id);
        continue;
      }

      if (ball.x < TABLE.left + TABLE.radius && !isNearPocket(ball.x, ball.y)) {
        ball.x = TABLE.left + TABLE.radius;
        ball.vx = Math.abs(ball.vx) * CUSHION_RESTITUTION;
        cushionContacts.add(ball.id);
        if (firstContactRef.value) cushionAfterContact.add(ball.id);
      } else if (ball.x > TABLE.right - TABLE.radius && !isNearPocket(ball.x, ball.y)) {
        ball.x = TABLE.right - TABLE.radius;
        ball.vx = -Math.abs(ball.vx) * CUSHION_RESTITUTION;
        cushionContacts.add(ball.id);
        if (firstContactRef.value) cushionAfterContact.add(ball.id);
      }
      if (ball.y < TABLE.top + TABLE.radius && !isNearPocket(ball.x, ball.y)) {
        ball.y = TABLE.top + TABLE.radius;
        ball.vy = Math.abs(ball.vy) * CUSHION_RESTITUTION;
        cushionContacts.add(ball.id);
        if (firstContactRef.value) cushionAfterContact.add(ball.id);
      } else if (ball.y > TABLE.bottom - TABLE.radius && !isNearPocket(ball.x, ball.y)) {
        ball.y = TABLE.bottom - TABLE.radius;
        ball.vy = -Math.abs(ball.vy) * CUSHION_RESTITUTION;
        cushionContacts.add(ball.id);
        if (firstContactRef.value) cushionAfterContact.add(ball.id);
      }
    }
    collideBalls(balls, contact, (a, b) => {
      if (collisions.length < 40) collisions.push({ a: a.id, b: b.id });
    });
    elapsed += DT;
    if (Math.round(elapsed / DT) % 10 === 0) {
      snapshots.push(balls.map(ball => ({ id: ball.id, x: Math.round(ball.x * 10) / 10, y: Math.round(ball.y * 10) / 10, potted: ball.potted })));
    }
  }
  for (const ball of balls) {
    if (ball.potted) continue;
    ball.vx = 0;
    ball.vy = 0;
    ball.x = Math.max(TABLE.left + TABLE.radius, Math.min(TABLE.right - TABLE.radius, ball.x));
    ball.y = Math.max(TABLE.top + TABLE.radius, Math.min(TABLE.bottom - TABLE.radius, ball.y));
  }
  snapshots.push(balls.map(ball => ({ id: ball.id, x: ball.x, y: ball.y, potted: ball.potted })));
  return { balls, potted, cushionContacts: [...cushionContacts], cushionAfterContact: [...cushionAfterContact], collisions, elapsed, snapshots };
}

function respotColor(balls, color) {
  const spots = {
    yellow: [200, 175], green: [200, 325], brown: [200, 250],
    blue: [500, 250], pink: [700, 250], black: [855, 250]
  };
  const ball = balls.find(entry => entry.id === color);
  if (!ball || !spots[color]) return;
  [ball.x, ball.y] = spots[color];
  ball.vx = 0; ball.vy = 0; ball.potted = false;
}

function initialGameState(bestOf = 3) {
  return {
    balls: createRack(), currentPlayer: 0, on: 'red', redsRemaining: 15,
    finalColorIndex: 0, ballInHand: false, tiedBlack: false,
    phase: 'ready', firstContact: null, shotNo: 0, lastEvent: 'Frame ready',
    lastPotted: [], frameNo: 1, frameScores: [0, 0], matchPoints: [0, 0], bestOf,
    nominatedColor: null, startedAt: null, lastActionId: null,
    updatedAt: new Date()
  };
}

function activeOn(game) {
  if (game.tiedBlack) return 'black';
  return game.redsRemaining > 0 ? game.on : COLOR_ORDER[game.finalColorIndex] || 'black';
}

function validateCuePosition(position) {
  const x = Number(position?.x);
  const y = Number(position?.y);
  const dCenter = { x: 200, y: 250 };
  const baulkLineX = 200;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 45 || x > baulkLineX || y < 45 || y > 455 ||
      Math.hypot(x - dCenter.x, y - dCenter.y) > 72) {
    throw new Error('Place the cue ball inside the baulk D.');
  }
  return { x, y };
}

function applyShot(gameInput, shot) {
  const game = { ...gameInput, balls: cloneBalls(gameInput.balls), frameScores: [...gameInput.frameScores] };
  if (!['ready', 'waiting'].includes(game.phase)) throw new Error('Wait until all balls have stopped before shooting.');
  const shooter = game.currentPlayer;
  if (game.ballInHand) {
    const cue = game.balls.find(ball => ball.id === 'cue');
    const position = validateCuePosition(shot.cuePosition);
    if (game.balls.some(ball => !ball.potted && ball.id !== 'cue' && Math.hypot(ball.x - position.x, ball.y - position.y) < TABLE.radius * 2)) {
      throw new Error('The cue ball cannot overlap another ball.');
    }
    Object.assign(cue, position, { potted: false, vx: 0, vy: 0 });
    game.ballInHand = false;
  }

  const target = activeOn(game);
  const legalTarget = target === 'color' ? shot.nominatedColor : target;
  if (target === 'color' && !COLOR_ORDER.includes(legalTarget)) {
    throw new Error('Choose a colour to play after potting a red.');
  }
  game.nominatedColor = legalTarget;
  const firstContact = { value: null };
  const outcome = simulateShot(game.balls, shot, firstContact);
  game.balls = outcome.balls;
  game.firstContact = firstContact.value;
  game.lastPotted = outcome.potted;
  game.shotNo += 1;
  game.lastShotAt = new Date();
  const cuePotted = outcome.potted.includes('cue');
  const firstBall = game.balls.find(ball => ball.id === firstContact.value);
  const onValue = BALL_VALUES[legalTarget] || 4;
  const wrongFirst = !firstBall || (legalTarget === 'red' ? firstBall.color !== 'red' : firstBall.color !== legalTarget);
  let foul = wrongFirst || cuePotted;
  const legalPot = outcome.potted.some(id => {
    const ball = game.balls.find(entry => entry.id === id);
    return ball?.color === legalTarget;
  });
  if (firstContact.value && !legalPot && outcome.cushionAfterContact.length === 0) foul = true;
  let penalty = Math.max(4, onValue, wrongFirst ? BALL_VALUES[firstBall?.color] || 4 : 0);
  const pottedBalls = outcome.potted.map(id => game.balls.find(ball => ball.id === id)).filter(Boolean);
  const pottedWrong = pottedBalls.some(ball => ball.id !== 'cue' && ball.color !== legalTarget);
  if (pottedWrong) {
    foul = true;
    penalty = Math.max(penalty, ...pottedBalls.filter(ball => ball.id !== 'cue').map(ball => BALL_VALUES[ball.color] || 4));
  }

  const opponent = 1 - shooter;
  const events = [];
  if (foul) {
    // Reds potted on a foul stay down in snooker, so keep the rack count in
    // sync even though the shooter receives no points for them.
    const redsPottedOnFoul = pottedBalls.filter(ball => ball.color === 'red').length;
    if (redsPottedOnFoul > 0) {
      game.redsRemaining = Math.max(0, game.redsRemaining - redsPottedOnFoul);
      game.on = game.redsRemaining === 0 ? COLOR_ORDER[0] : 'red';
    }
    game.frameScores[opponent] += penalty;
    game.matchPoints[opponent] = (game.matchPoints[opponent] || 0) + penalty;
    game.lastEvent = `Foul — ${penalty} point${penalty === 1 ? '' : 's'} to ${game.players?.[opponent]?.name || 'opponent'}`;
    events.push({ type: 'foul', penalty, firstContact: firstContact.value, cuePotted });
    for (const ball of pottedBalls) if (COLOR_ORDER.includes(ball.color)) respotColor(game.balls, ball.color);
    if (cuePotted) {
      const cue = game.balls.find(ball => ball.id === 'cue');
      Object.assign(cue, { x: 200, y: 250, vx: 0, vy: 0, potted: false });
      game.ballInHand = true;
    }
    if (game.tiedBlack) return finishFrame(game, opponent, events.concat({ type: 'frame', winner: opponent }));
    bankBreak(game, shooter);
    game.currentPlayer = opponent;
  } else {
    const pottedOn = pottedBalls.filter(ball => ball.color === legalTarget && ball.id !== 'cue');
    const score = pottedOn.reduce((total, ball) => total + BALL_VALUES[ball.color], 0);
    if (score > 0) {
      game.frameScores[shooter] += score;
      game.matchPoints[shooter] = (game.matchPoints[shooter] || 0) + score;
      game.players[shooter].currentBreak += score;
      game.players[shooter].highestBreak = Math.max(game.players[shooter].highestBreak, game.players[shooter].currentBreak);
      events.push({ type: 'score', player: shooter, points: score, break: game.players[shooter].currentBreak, balls: pottedOn.map(ball => ball.id) });
    }

    if (target === 'red') {
      const reds = pottedBalls.filter(ball => ball.color === 'red').length;
      game.redsRemaining = Math.max(0, game.redsRemaining - reds);
      if (reds > 0) {
        game.on = 'color';
        for (const ball of pottedBalls.filter(entry => COLOR_ORDER.includes(entry.color))) respotColor(game.balls, ball.color);
      } else {
        bankBreak(game, shooter);
        game.currentPlayer = opponent;
        game.on = 'red';
      }
    } else if (game.redsRemaining > 0) {
      if (score > 0) {
        respotColor(game.balls, legalTarget);
        game.on = 'red';
      } else {
        bankBreak(game, shooter);
        game.currentPlayer = opponent;
        game.on = 'red';
      }
    } else if (score > 0) {
      if (game.tiedBlack) return finishFrame(game, shooter, events.concat({ type: 'frame', winner: shooter }));
      game.finalColorIndex += 1;
      if (game.finalColorIndex >= COLOR_ORDER.length) {
        const ownScore = game.frameScores[shooter];
        const otherScore = game.frameScores[opponent];
        if (ownScore === otherScore) {
          game.tiedBlack = true;
          respotColor(game.balls, 'black');
          game.finalColorIndex = COLOR_ORDER.length - 1;
          game.currentPlayer = opponent;
          bankBreak(game, shooter);
          events.push({ type: 'black-decider' });
        } else {
          return finishFrame(game, ownScore > otherScore ? shooter : opponent, events.concat({ type: 'frame', winner: ownScore > otherScore ? shooter : opponent }));
        }
      }
    } else {
      bankBreak(game, shooter);
      game.currentPlayer = opponent;
    }
    game.lastEvent = score ? `${score} point${score === 1 ? '' : 's'} — ${legalTarget}` : 'No points scored';
  }

  game.phase = 'ready';
  game.updatedAt = new Date();
  return { game, events, outcome: { potted: outcome.potted, cushionContacts: outcome.cushionContacts, collisions: outcome.collisions, elapsed: outcome.elapsed, snapshots: outcome.snapshots } };
}

function bankBreak(game, playerIndex) {
  const player = game.players?.[playerIndex];
  if (player?.currentBreak > 0) player.breaks.push(player.currentBreak);
  if (player) player.currentBreak = 0;
}

function finishFrame(game, winner, events) {
  bankBreak(game, winner);
  bankBreak(game, 1 - winner);
  game.players[winner].framesWon += 1;
  game.phase = game.players[winner].framesWon > game.bestOf / 2 ? 'match-over' : 'frame-over';
  game.lastEvent = `${game.players[winner].name} wins frame ${game.frameNo}`;
  game.currentPlayer = winner;
  game.updatedAt = new Date();
  events.push({ type: game.phase, winner, frameNo: game.frameNo });
  return { game, events, outcome: { potted: game.lastPotted || [], elapsed: 0 } };
}

function nextFrame(gameInput) {
  if (gameInput.phase !== 'frame-over') throw new Error('This frame is not ready for a restart.');
  const matchId = gameInput.matchId;
  const startedAt = gameInput.startedAt;
  const lastActionId = gameInput.lastActionId;
  const game = { ...gameInput, ...initialGameState(gameInput.bestOf) };
  game.frameNo = gameInput.frameNo + 1;
  game.frameScores = [0, 0];
  game.matchPoints = [...(gameInput.matchPoints || [0, 0])];
  game.currentPlayer = gameInput.currentPlayer;
  game.players = gameInput.players.map(player => ({ ...player, currentBreak: 0 }));
  game.matchId = matchId;
  game.startedAt = startedAt;
  game.lastActionId = lastActionId;
  game.phase = 'ready';
  game.lastEvent = `Frame ${game.frameNo} — break off`;
  return game;
}

function validateRoomCapacity(players) {
  return Array.isArray(players) && players.length <= 2;
}

function canRolePerform(role, action) {
  return role === 'player' && PLAYER_ACTIONS.has(action);
}

module.exports = {
  BALL_VALUES, COLOR_ORDER, TABLE, POCKETS,
  createRack, initialGameState, activeOn, simulateShot, applyShot,
  validateCuePosition, validateRoomCapacity, canRolePerform, nextFrame
};
