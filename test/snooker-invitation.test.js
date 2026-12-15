const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const SnookerInvitation = require('../models/SnookerInvitation');
const SnookerPlayer = require('../models/SnookerPlayer');
const SnookerRoom = require('../models/SnookerRoom');
const engine = require('../services/snooker-engine');

const originals = {
  invitationFindOne: SnookerInvitation.findOne,
  invitationFindOneAndUpdate: SnookerInvitation.findOneAndUpdate,
  playerFindById: SnookerPlayer.findById,
  roomFindById: SnookerRoom.findById
};
const originalSecret = process.env.JWT_SECRET;

function mockInvitation({ role = 'player', expiresAt = new Date(Date.now() + 60_000), usedAt = null } = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const playerId = 'player-123';
  const invitation = {
    _id: 'invite-123',
    roomId: 'room-123',
    playerId,
    role,
    expiresAt,
    usedAt
  };
  const member = { playerId, sessionVersion: 3, joinedAt: null };
  const room = {
    _id: 'room-123',
    code: 'ABC234',
    status: 'waiting',
    expiresAt: new Date(Date.now() + 60 * 60_000),
    players: role === 'player' ? [member] : [],
    populate: async () => room,
    save: async () => {}
  };
  SnookerInvitation.findOne = async query => {
    assert.equal(query.tokenHash, crypto.createHash('sha256').update(token).digest('hex'));
    return invitation;
  };
  SnookerInvitation.findOneAndUpdate = async (query, update) => {
    assert.equal(query._id, invitation._id);
    assert.equal(query.usedAt, null);
    invitation.usedAt = update.$set.usedAt;
    return invitation;
  };
  SnookerRoom.findById = async id => id === room._id ? room : null;
  SnookerPlayer.findById = async id => id === playerId ? { _id: playerId, displayName: 'Test Player' } : null;
  return { token, invitation, member, room, playerId };
}

test.afterEach(() => {
  SnookerInvitation.findOne = originals.invitationFindOne;
  SnookerInvitation.findOneAndUpdate = originals.invitationFindOneAndUpdate;
  SnookerPlayer.findById = originals.playerFindById;
  SnookerRoom.findById = originals.roomFindById;
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

test('invitation exchange establishes the session, confirms the seat and prevents replay', async () => {
  process.env.JWT_SECRET = 'test-secret-that-is-long-enough';
  const fixture = mockInvitation();
  const result = await engine.exchangeInvitation(fixture.token);
  const claims = jwt.verify(result.sessionToken, process.env.JWT_SECRET, {
    issuer: 'wiz-ai-pro-snooker', audience: 'wiz-ai-pro-snooker-client'
  });

  assert.equal(result.room.code, fixture.room.code);
  assert.equal(result.player._id, fixture.playerId);
  assert.equal(result.role, 'player');
  assert.equal(claims.roomId, fixture.room._id);
  assert.equal(claims.playerId, fixture.playerId);
  assert.ok(fixture.invitation.usedAt instanceof Date);
  assert.ok(fixture.member.joinedAt instanceof Date);

  await assert.rejects(engine.exchangeInvitation(fixture.token), { statusCode: 409 });
});

test('expired invitations are rejected before they are consumed', async () => {
  process.env.JWT_SECRET = 'test-secret-that-is-long-enough';
  const fixture = mockInvitation({ expiresAt: new Date(Date.now() - 1000) });
  let claimAttempted = false;
  SnookerInvitation.findOneAndUpdate = async () => { claimAttempted = true; return null; };

  await assert.rejects(engine.exchangeInvitation(fixture.token), { statusCode: 410 });
  assert.equal(claimAttempted, false);
  assert.equal(fixture.invitation.usedAt, null);
});

test('invalid invitation tokens are rejected before a database lookup', async () => {
  let lookupAttempted = false;
  SnookerInvitation.findOne = async () => { lookupAttempted = true; return null; };

  await assert.rejects(engine.exchangeInvitation('not-a-token'), { statusCode: 400 });
  assert.equal(lookupAttempted, false);
});
