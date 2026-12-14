const mongoose = require('mongoose');

const triviaResultSchema = new mongoose.Schema({
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaRoom', required: true },
  groupJid: { type: String, required: true, index: true },
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
  displayName: { type: String, required: true, maxlength: 24 },
  score: { type: Number, required: true, min: 0 },
  correctAnswers: { type: Number, required: true, min: 0 },
  rank: { type: Number, required: true, min: 1 },
  finishedAt: { type: Date, required: true, index: true }
}, { timestamps: true });

triviaResultSchema.index({ roomId: 1, playerId: 1 }, { unique: true });

module.exports = mongoose.models.TriviaResult || mongoose.model('TriviaResult', triviaResultSchema);
