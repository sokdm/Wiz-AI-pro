const mongoose = require('mongoose');

const roomPlayerSchema = new mongoose.Schema({
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'SnookerPlayer', required: true },
  ready: { type: Boolean, default: false },
  joinedAt: { type: Date, default: null },
  sessionVersion: { type: Number, default: 0 },
  score: { type: Number, default: 0, min: 0 },
  framesWon: { type: Number, default: 0, min: 0 },
  currentBreak: { type: Number, default: 0, min: 0 },
  highestBreak: { type: Number, default: 0, min: 0 },
  breaks: { type: [Number], default: [] }
}, { _id: false });

const ballSchema = new mongoose.Schema({
  id: { type: String, required: true },
  color: { type: String, required: true },
  x: { type: Number, required: true }, y: { type: Number, required: true },
  vx: { type: Number, default: 0 }, vy: { type: Number, default: 0 },
  potted: { type: Boolean, default: false }
}, { _id: false });

const gamePlayerSchema = new mongoose.Schema({
  name: { type: String, default: 'Player' },
  currentBreak: { type: Number, default: 0, min: 0 },
  highestBreak: { type: Number, default: 0, min: 0 },
  framesWon: { type: Number, default: 0, min: 0 },
  breaks: { type: [Number], default: [] }
}, { _id: false });

const gameSchema = new mongoose.Schema({
  balls: { type: [ballSchema], default: [] },
  currentPlayer: { type: Number, default: 0, min: 0, max: 1 },
  on: { type: String, default: 'red' },
  redsRemaining: { type: Number, default: 15, min: 0, max: 15 },
  finalColorIndex: { type: Number, default: 0, min: 0, max: 6 },
  ballInHand: { type: Boolean, default: false },
  phase: { type: String, enum: ['waiting', 'rolling', 'ready', 'frame-over', 'match-over'], default: 'waiting' },
  firstContact: { type: String, default: null },
  shotNo: { type: Number, default: 0 },
  lastEvent: { type: String, default: '' },
  lastPotted: { type: [String], default: [] },
  players: { type: [gamePlayerSchema], default: [] },
  tiedBlack: { type: Boolean, default: false },
  bestOf: { type: Number, enum: [1, 3, 5, 7], default: 3 },
  frameNo: { type: Number, default: 1, min: 1 },
  frameScores: { type: [Number], default: [0, 0] },
  matchPoints: { type: [Number], default: [0, 0] },
  matchId: { type: String, default: null },
  startedAt: { type: Date, default: null },
  breakOffEndsAt: { type: Date, default: null },
  lastActionId: { type: String, default: null },
  lastShotAt: { type: Date, default: null },
  updatedAt: { type: Date, default: Date.now }
}, { _id: false });

const snookerRoomSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true, index: true },
  activeGroupJid: { type: String, unique: true, sparse: true },
  groupJid: { type: String, required: true, index: true },
  botUserId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  hostPlayerId: { type: mongoose.Schema.Types.ObjectId, ref: 'SnookerPlayer', required: true },
  players: { type: [roomPlayerSchema], default: [], validate: v => v.length <= 2 },
  visibility: { type: String, enum: ['public', 'private'], default: 'public' },
  bestOf: { type: Number, enum: [1, 3, 5, 7], default: 3 },
  spectatorChat: { type: Boolean, default: false },
  status: { type: String, enum: ['waiting', 'playing', 'completed', 'cancelled', 'expired'], default: 'waiting', index: true },
  game: { type: gameSchema, default: null },
  completedAt: { type: Date, default: null },
  expiresAt: { type: Date, required: true }
}, { timestamps: true });

snookerRoomSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
snookerRoomSchema.index({ visibility: 1, status: 1, createdAt: -1 });
module.exports = mongoose.models.SnookerRoom || mongoose.model('SnookerRoom', snookerRoomSchema);
