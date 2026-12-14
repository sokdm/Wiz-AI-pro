const mongoose = require('mongoose');

const triviaAnswerSchema = new mongoose.Schema({
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaRoom', required: true },
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
  questionIndex: { type: Number, required: true },
  selectedIndex: { type: Number, required: true, min: 0, max: 3 },
  isCorrect: { type: Boolean, required: true },
  pointsAwarded: { type: Number, default: 0 },
  answeredAt: { type: Date, required: true }
}, { timestamps: true });

triviaAnswerSchema.index({ roomId: 1, playerId: 1, questionIndex: 1 }, { unique: true });

module.exports = mongoose.models.TriviaAnswer || mongoose.model('TriviaAnswer', triviaAnswerSchema);
