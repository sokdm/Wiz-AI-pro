const mongoose = require('mongoose');

const snookerPlayerSchema = new mongoose.Schema({
  identityHash: { type: String, required: true, unique: true },
  displayName: { type: String, required: true, maxlength: 24, default: 'Player' },
  avatar: { type: String, enum: ['cue-01', 'cue-02', 'cue-03', 'cue-04', 'cue-05', 'cue-06'], default: 'cue-01' },
  matchesPlayed: { type: Number, default: 0, min: 0 },
  matchesWon: { type: Number, default: 0, min: 0 },
  matchesLost: { type: Number, default: 0, min: 0 },
  framesWon: { type: Number, default: 0, min: 0 },
  highestBreak: { type: Number, default: 0, min: 0 },
  totalBreak: { type: Number, default: 0, min: 0 },
  breakCount: { type: Number, default: 0, min: 0 },
  pointsScored: { type: Number, default: 0, min: 0 },
  lastSeenAt: { type: Date, default: Date.now }
}, { timestamps: true });

module.exports = mongoose.models.SnookerPlayer || mongoose.model('SnookerPlayer', snookerPlayerSchema);
