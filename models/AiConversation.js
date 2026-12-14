const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema({
  role: { type: String, enum: ['user', 'assistant'], required: true },
  content: { type: String, required: true, maxlength: 12000 },
  createdAt: { type: Date, default: Date.now }
}, { _id: false });

const aiConversationSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  chatId: { type: String, required: true, maxlength: 160 },
  messages: { type: [messageSchema], default: [] }
}, { timestamps: true });

aiConversationSchema.index({ userId: 1, chatId: 1 }, { unique: true });

module.exports = mongoose.model('AiConversation', aiConversationSchema);
