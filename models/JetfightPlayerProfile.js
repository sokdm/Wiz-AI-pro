const mongoose = require('mongoose');
const COSMETICS = ['standard', 'nebula-trail', 'prism-visor', 'solar-flare'];

const jetfightPlayerProfileSchema = new mongoose.Schema({
  playerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'TriviaPlayer',
    required: true,
    unique: true
  },
  preferredCharacter: {
    type: String,
    enum: ['Nova', 'Bolt', 'Aero', 'Pixel'],
    default: 'Nova'
  },
  unlockedCosmetics: { type: [{ type: String, enum: COSMETICS }], default: ['standard'] },
  equippedCosmetic: {
    type: String,
    enum: COSMETICS,
    default: 'standard'
  }
}, { timestamps: true });

module.exports = mongoose.models.JetfightPlayerProfile ||
  mongoose.model('JetfightPlayerProfile', jetfightPlayerProfileSchema);
