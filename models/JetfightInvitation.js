const mongoose = require('mongoose');

const jetfightInvitationSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'JetfightRoom', required: true, index: true },
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
  role: { type: String, enum: ['host', 'player'], required: true },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date, default: null }
}, { timestamps: true });

jetfightInvitationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.JetfightInvitation ||
  mongoose.model('JetfightInvitation', jetfightInvitationSchema);
