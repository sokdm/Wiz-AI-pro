const mongoose = require('mongoose');

const resultPlayerSchema = new mongoose.Schema({
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'SnookerPlayer', required: true },
  name: { type: String, required: true, maxlength: 24 },
  score: { type: Number, required: true, min: 0 },
  framesWon: { type: Number, required: true, min: 0 },
  highestBreak: { type: Number, required: true, min: 0 },
  breaks: { type: [Number], default: [] }
}, { _id: false });

const snookerMatchSchema = new mongoose.Schema({
  matchId: { type: String, required: true, unique: true },
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'SnookerRoom', required: true, index: true },
  roomCode: { type: String, required: true },
  groupJid: { type: String, required: true, index: true },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, required: true, index: true },
  winnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'SnookerPlayer', required: true },
  players: { type: [resultPlayerSchema], required: true, validate: v => v.length === 2 },
  frameCount: { type: Number, required: true, min: 1 },
  public: { type: Boolean, default: false }
}, { timestamps: true });

snookerMatchSchema.index({ 'players.playerId': 1, completedAt: -1 });
snookerMatchSchema.index({ groupJid: 1, completedAt: -1 });
module.exports = mongoose.models.SnookerMatch || mongoose.model('SnookerMatch', snookerMatchSchema);
