const mongoose = require('mongoose');

const snookerInvitationSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'SnookerRoom', required: true, index: true },
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'SnookerPlayer', required: true },
  role: { type: String, enum: ['player', 'spectator'], required: true },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date, default: null }
}, { timestamps: true });

snookerInvitationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
module.exports = mongoose.models.SnookerInvitation || mongoose.model('SnookerInvitation', snookerInvitationSchema);
