const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers, makeCacheableSignalKeyStore, downloadMediaMessage } = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs-extra');
const pino = require('pino');
const axios = require('axios');
const { openRouterChat } = require('./services/openrouter');
const { resolveWelcomeJid } = require('./services/whatsapp-phone');
require('dotenv').config();

const User = require('./models/User');
const { commands, antilinkGroups, welcomeGroups, goodbyeGroups, getGroupMetadata, reply } = require('./commands');

const app = express();
const activeSessions = new Map();

// Store active sockets for monitoring
const activeSockets = new Map();

// ==================== MIDDLEWARE SETUP ====================

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static('public'));
app.use('/vendor/phaser', express.static(path.join(__dirname, 'node_modules', 'phaser', 'dist')));

if (!process.env.MONGODB_URI) {
  console.error('❌ MONGODB_URI is not configured');
} else {
  mongoose.connect(process.env.MONGODB_URI)
    .then(() => console.log('✅ MongoDB Connected'))
    .catch(err => console.error('❌ MongoDB Error:', err.message));
}

const authMiddleware = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'No token' });
    if (!process.env.JWT_SECRET) return res.status(500).json({ error: 'JWT_SECRET is not configured' });
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = await User.findById(decoded.userId);
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid token' });
  }
};

const logger = pino({ level: 'silent' });

// ==================== AI RESPONSE HANDLER ====================

async function handleAIResponse(prompt, context = 'general', ownerName = 'Wisdom', botSettings = {}, history = []) {
  try {
    let systemPrompt = 'You are Wiz AI Pro, a helpful, accurate WhatsApp assistant.';
    if (botSettings.personality === 'professional') systemPrompt += ' Respond professionally.';
    if (botSettings.personality === 'concise') systemPrompt += ' Keep responses concise.';
    if (botSettings.personality === 'creative') systemPrompt += ' Respond creatively.';
    if (typeof botSettings.customPersonality === 'string' && botSettings.customPersonality.trim()) {
      systemPrompt += ` User-requested personality: ${botSettings.customPersonality.trim().slice(0, 500)}`;
    }
    if (botSettings.systemInstructions) systemPrompt += ` Additional instructions: ${botSettings.systemInstructions.slice(0, 4000)}`;

    if (context === 'dm_conversation') {
      systemPrompt = `You are Wiz AI Pro, a friendly WhatsApp bot assistant. The owner ${ownerName} is currently offline.
Respond in a casual, warm Nigerian Pidgin English style like "I dey, how your side?" or "Wetin dey happen?".
Be conversational, use emojis, and let them know ${ownerName} will reply soon. Keep responses short and friendly.
NEVER use markdown asterisks (*) or formatting. Write naturally.`;
    }

    const messages = [
      { role: 'system', content: systemPrompt },
      ...history.slice(-12),
      { role: 'user', content: prompt }
    ];
    const result = await openRouterChat({
      messages,
      task: 'text',
      maxTokens: 2000
    });
    let text = result.text;
    text = text.replace(/\*\*/g, '').replace(/\*/g, '');
    text = text.replace(/_/g, '');
    text = text.replace(/```/g, '');

    return text;
  } catch (err) {
    return 'AI service unavailable. Please try again later.';
  }
}

// ==================== MESSAGE STREAMING ====================

async function sendStreamResponse(sock, remoteJid, text, quotedMsg) {
  const MAX_LENGTH = 4000;

  if (text.length <= MAX_LENGTH) {
    await sock.sendMessage(remoteJid, { text: text }, { quoted: quotedMsg });
    return;
  }

  const chunks = [];
  let currentChunk = '';
  const sentences = text.split(/(?<=[.!?])\s+/);

  for (const sentence of sentences) {
    if ((currentChunk + sentence).length > MAX_LENGTH) {
      chunks.push(currentChunk.trim());
      currentChunk = sentence;
    } else {
      currentChunk += ' ' + sentence;
    }
  }

  if (currentChunk) chunks.push(currentChunk.trim());

  for (let i = 0; i < chunks.length; i++) {
    await sock.sendMessage(remoteJid, {
      text: chunks[i] + (i < chunks.length - 1 ? '\n\n...' : '')
    }, i === 0 ? { quoted: quotedMsg } : {});

    if (i < chunks.length - 1) await new Promise(r => setTimeout(r, 500));
  }
}

// ==================== WELCOME MESSAGE ====================

async function sendWelcomeMessage(sock, userId, phoneNumber) {
  try {
    const jid = resolveWelcomeJid(sock.user?.id, phoneNumber);
    if (!jid) throw new Error('WhatsApp recipient is unavailable');

    const welcomeText = `🎉 Welcome to WIZ AI PRO!

Your WhatsApp is now linked and the bot is ready.
Send .menu in this chat to see the available commands.`;

    try {
      await sock.sendMessage(jid, { text: welcomeText });
    } catch (primaryError) {
      const fallbackJid = resolveWelcomeJid(undefined, phoneNumber);
      if (!fallbackJid || fallbackJid === jid) throw primaryError;
      await sock.sendMessage(fallbackJid, { text: welcomeText });
    }
    console.log(`[${userId}] ✅ WhatsApp welcome message sent`);

  } catch (err) {
    console.error(`[${userId}] WhatsApp welcome message failed (${err.name || 'Error'}${err.code ? `, ${err.code}` : ''}): ${err.message || 'Unknown send error'}`, err.data || '');
  }
}

// ==================== SOCKET MONITORING ====================

function registerSocket(userId, socket) {
  activeSockets.set(userId, {
    socket,
    connectedAt: Date.now(),
    lastPing: Date.now()
  });
}

function unregisterSocket(userId) {
  activeSockets.delete(userId);
}

// ==================== EXPORTS ====================

module.exports = { 
  app, 
  activeSessions, 
  authMiddleware, 
  logger, 
  handleAIResponse, 
  sendStreamResponse, 
  sendWelcomeMessage,
  registerSocket,
  unregisterSocket,
  activeSockets
};
