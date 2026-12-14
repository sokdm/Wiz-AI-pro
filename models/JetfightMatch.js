const mongoose = require('mongoose');

const playerResultSchema = new mongoose.Schema({
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
  name: { type: String, required: true, maxlength: 24 },
  character: { type: String, enum: ['Nova', 'Bolt', 'Aero', 'Pixel'], required: true },
  score: { type: Number, required: true, min: 0 },
  tags: { type: Number, required: true, min: 0 },
  place: { type: Number, required: true, min: 1 },
  xpEarned: { type: Number, required: true, min: 0 },
  isWinner: { type: Boolean, default: false }
}, { _id: false });

const jetfightMatchSchema = new mongoose.Schema({
  matchId: { type: String, required: true, unique: true },
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'JetfightRoom', required: true, index: true },
  roomCode: { type: String, required: true },
  groupJid: { type: String, required: true },
  botUserId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  mode: { type: String, enum: ['energy-tag'], required: true },
  arena: { type: String, enum: ['neon-hangar'], required: true },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, required: true, index: true },
  durationSeconds: { type: Number, required: true, min: 0 },
  completionReason: {
    type: String,
    enum: ['score', 'time', 'last-pilot', 'server-restart'],
    required: true
  },
  players: { type: [playerResultSchema], default: [] },
  announcementSent: { type: Boolean, default: false },
  announcementLeaseUntil: { type: Date, default: null }
}, { timestamps: true });

jetfightMatchSchema.index({ groupJid: 1, completedAt: -1 });
jetfightMatchSchema.index({ 'players.playerId': 1, completedAt: -1 });
jetfightMatchSchema.index({ botUserId: 1, announcementSent: 1, announcementLeaseUntil: 1 });

module.exports = mongoose.models.JetfightMatch ||
  mongoose.model('JetfightMatch', jetfightMatchSchema);
