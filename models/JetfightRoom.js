const mongoose = require('mongoose');

const jetfightPlayerSchema = new mongoose.Schema({
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
  character: { type: String, enum: ['Nova', 'Bolt', 'Aero', 'Pixel'], default: 'Nova' },
  cosmetic: { type: String, enum: ['standard', 'nebula-trail', 'prism-visor', 'solar-flare'], default: 'standard' },
  ready: { type: Boolean, default: false },
  invitedAt: { type: Date, default: Date.now },
  joinedAt: { type: Date, default: null },
  kicked: { type: Boolean, default: false },
  leftAt: { type: Date, default: null },
  sessionVersion: { type: Number, default: 0 },
  score: { type: Number, default: 0, min: 0 },
  tags: { type: Number, default: 0, min: 0 }
}, { _id: false });

const matchResultSchema = new mongoose.Schema({
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
  name: { type: String, required: true },
  character: { type: String, enum: ['Nova', 'Bolt', 'Aero', 'Pixel'], required: true },
  score: { type: Number, required: true, min: 0 },
  tags: { type: Number, required: true, min: 0 },
  place: { type: Number, required: true, min: 1 },
  xpEarned: { type: Number, default: 0, min: 0 },
  isWinner: { type: Boolean, default: false }
}, { _id: false });

const matchSchema = new mongoose.Schema({
  matchId: { type: String, default: null },
  countdownEndsAt: { type: Date, default: null },
  startedAt: { type: Date, default: null },
  endsAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  durationSeconds: { type: Number, default: 0, min: 0 },
  completionReason: {
    type: String,
    enum: ['score', 'time', 'last-pilot', 'server-restart'],
    default: null
  },
  results: { type: [matchResultSchema], default: [] }
}, { _id: false });

const jetfightRoomSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true },
  activeGroupJid: { type: String, unique: true, sparse: true },
  groupJid: { type: String, required: true, index: true },
  botUserId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  hostPlayerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
  players: { type: [jetfightPlayerSchema], default: [] },
  minPlayers: { type: Number, default: 2, min: 2, max: 2 },
  maxPlayers: { type: Number, default: 12, min: 2, max: 12 },
  status: {
    type: String,
    enum: ['waiting', 'match_ready', 'countdown', 'playing', 'completed', 'cancelled', 'expired'],
    default: 'waiting',
    index: true
  },
  arena: { type: String, enum: ['neon-hangar'], default: 'neon-hangar' },
  matchSettings: {
    mode: { type: String, enum: ['energy-tag'], default: 'energy-tag' },
    roundDurationSeconds: { type: Number, default: 120, min: 60, max: 300 },
    scoreTarget: { type: Number, default: 5, min: 1, max: 20 }
  },
  expiresAt: { type: Date, required: true },
  startedAt: { type: Date, default: null },
  cancelledAt: { type: Date, default: null },
  match: { type: matchSchema, default: null }
}, { timestamps: true });

jetfightRoomSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.JetfightRoom || mongoose.model('JetfightRoom', jetfightRoomSchema);
