const mongoose = require('mongoose');

const triviaInvitationSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaRoom', required: true, index: true },
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
  role: { type: String, enum: ['host', 'player'], required: true },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date, default: null }
}, { timestamps: true });

triviaInvitationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.TriviaInvitation || mongoose.model('TriviaInvitation', triviaInvitationSchema);
