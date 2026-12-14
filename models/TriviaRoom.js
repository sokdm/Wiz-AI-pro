const mongoose = require('mongoose');

const roomPlayerSchema = new mongoose.Schema({
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
  ready: { type: Boolean, default: false },
  joinedAt: { type: Date, default: null },
  kicked: { type: Boolean, default: false },
  score: { type: Number, default: 0 },
  correctAnswers: { type: Number, default: 0 }
}, { _id: false });

const questionSchema = new mongoose.Schema({
  question: { type: String, required: true },
  options: { type: [String], required: true },
  correctIndex: { type: Number, required: true, min: 0, max: 3 }
}, { _id: false });

const roundResultSchema = new mongoose.Schema({
  questionIndex: { type: Number, required: true },
  correctIndex: { type: Number, required: true },
  players: [{
    playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
    selectedIndex: { type: Number, default: null },
    isCorrect: { type: Boolean, default: false },
    pointsAwarded: { type: Number, default: 0 }
  }]
}, { _id: false });

const triviaRoomSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true },
  activeGroupJid: { type: String, unique: true, sparse: true },
  groupJid: { type: String, required: true, index: true },
  botUserId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  hostPlayerId: { type: mongoose.Schema.Types.ObjectId, ref: 'TriviaPlayer', required: true },
  players: { type: [roomPlayerSchema], default: [] },
  status: {
    type: String,
    enum: ['waiting', 'preparing', 'in_progress', 'finishing', 'completed', 'cancelled'],
    default: 'waiting',
    index: true
  },
  settings: {
    category: { type: String, default: 'General Knowledge' },
    difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
    questionCount: { type: Number, min: 5, max: 15, default: 10 },
    secondsPerQuestion: { type: Number, min: 10, max: 60, default: 20 }
  },
  questions: { type: [questionSchema], default: [] },
  currentQuestionIndex: { type: Number, default: -1 },
  questionDeadline: { type: Date, default: null },
  answerRevision: { type: Number, default: 0 },
  finishingLeaseUntil: { type: Date, default: null },
  lastRoundResult: { type: roundResultSchema, default: null },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  completionAnnouncementSent: { type: Boolean, default: false },
  completionAnnouncementLeaseUntil: { type: Date, default: null }
}, { timestamps: true });

module.exports = mongoose.models.TriviaRoom || mongoose.model('TriviaRoom', triviaRoomSchema);
