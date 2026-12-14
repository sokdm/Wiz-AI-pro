const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const axios = require('axios');
const fs = require('fs-extra');
const path = require('path');
const { commands, registerCommand, reply } = require('./commands_part1');

// 21. Ping
registerCommand('ping', async (sock, msg, args, user) => {
  const start = Date.now();
  const tempMsg = await sock.sendMessage(msg.key.remoteJid, { text: 'Testing...' });
  const end = Date.now();
  await sock.sendMessage(msg.key.remoteJid, { delete: tempMsg.key });
  return `🏓 Pong! ${end - start}ms`;
}, { category: 'utility' });

// 22. Uptime
registerCommand('uptime', async (sock, msg, args, user) => {
  const uptime = process.uptime();
  const hours = Math.floor(uptime / 3600);
  const minutes = Math.floor((uptime % 3600) / 60);
  const seconds = Math.floor(uptime % 60);
  return `⏱️ Uptime: ${hours}h ${minutes}m ${seconds}s`;
}, { category: 'utility' });

// 23. Server Info
registerCommand('serverinfo', async (sock, msg, args, user) => {
  const os = require('os');
  let text = `🖥️ *Server Info*\n\n`;
  text += `*Platform:* ${os.platform()}\n`;
  text += `*Arch:* ${os.arch()}\n`;
  text += `*CPU:* ${os.cpus()[0].model}\n`;
  text += `*RAM:* ${(os.totalmem() / 1024 / 1024 / 1024).toFixed(2)} GB\n`;
  text += `*Free RAM:* ${(os.freemem() / 1024 / 1024 / 1024).toFixed(2)} GB\n`;
  text += `*Node:* ${process.version}`;
  return text;
}, { category: 'utility' });

module.exports = { registerCommand };
