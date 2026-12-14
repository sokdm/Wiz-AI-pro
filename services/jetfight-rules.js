function ruleError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function activeMembers(room) {
  return (room.players || []).filter(player => !player.kicked && !player.leftAt);
}

function joinedMembers(room) {
  return activeMembers(room).filter(player => player.joinedAt);
}

function assertCanJoin(room, playerId) {
  const existing = (room.players || []).find(player => String(player.playerId) === String(playerId));
  if (existing?.kicked) throw ruleError('You were removed from this Jetfight room and cannot rejoin.', 403);
  if (existing && !existing.leftAt) return;
  const maxPlayers = Math.min(12, Number(room.maxPlayers) || 12);
  if (activeMembers(room).length >= maxPlayers) {
    throw ruleError(`This Jetfight room is full (${maxPlayers} players maximum).`, 409);
  }
}

function assertHost(room, playerId) {
  if (String(room.hostPlayerId) !== String(playerId)) {
    throw ruleError('Only the current host can perform this action.', 403);
  }
}

function assertCanStart(room) {
  const joined = joinedMembers(room);
  const minPlayers = Math.max(2, Number(room.minPlayers) || 2);
  const maxPlayers = Math.min(12, Number(room.maxPlayers) || 12);
  if (joined.length < minPlayers || joined.length > maxPlayers || joined.some(player => !player.ready)) {
    throw ruleError(`At least ${minPlayers} joined players must be ready before starting.`, 409);
  }
}

function validateMatchSettings(room, settings = {}) {
  const roundDurationSeconds = settings.roundDurationSeconds ?? room.matchSettings?.roundDurationSeconds ?? 120;
  const scoreTarget = settings.scoreTarget ?? room.matchSettings?.scoreTarget ?? 5;
  const maxPlayers = settings.maxPlayers ?? room.maxPlayers ?? 12;
  const arena = settings.arena ?? room.arena ?? 'neon-hangar';

  if (!Number.isInteger(roundDurationSeconds) || roundDurationSeconds < 60 || roundDurationSeconds > 300) {
    throw ruleError('Match duration must be a whole number between 60 and 300 seconds.');
  }
  if (!Number.isInteger(scoreTarget) || scoreTarget < 1 || scoreTarget > 20) {
    throw ruleError('The score target must be a whole number between 1 and 20.');
  }
  if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 12) {
    throw ruleError('Maximum room capacity must be between 2 and 12 players.');
  }
  if (maxPlayers < activeMembers(room).length) {
    throw ruleError('Maximum room capacity cannot be lower than the number of reserved seats.', 409);
  }
  if (arena !== 'neon-hangar') {
    throw ruleError('Neon Hangar is the only currently available arena.');
  }
  return { roundDurationSeconds, scoreTarget, maxPlayers, arena };
}

function isSessionActive(member, claims) {
  return Boolean(member) &&
    !member.kicked &&
    !member.leftAt &&
    Number(member.sessionVersion || 0) === Number(claims.sessionVersion || 0);
}

module.exports = {
  activeMembers,
  joinedMembers,
  assertCanJoin,
  assertHost,
  assertCanStart,
  validateMatchSettings,
  isSessionActive
};
