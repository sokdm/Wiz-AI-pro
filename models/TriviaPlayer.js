const mongoose = require('mongoose');

const triviaPlayerSchema = new mongoose.Schema({
  identityHash: { type: String, required: true, unique: true },
  displayName: { type: String, required: true, maxlength: 24 },
  lastSeenAt: { type: Date, default: Date.now }
}, { timestamps: true });

module.exports = mongoose.models.TriviaPlayer || mongoose.model('TriviaPlayer', triviaPlayerSchema);
