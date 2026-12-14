const axios = require('axios');
const { openRouterChat, openRouterSpeech, openRouterImage, openRouterResponses } = require('./services/openrouter');
const fs = require('fs-extra');
const path = require('path');
const { commands, registerCommand, getGroupMetadata } = require('./commands_part1');
const { getUser, saveEconomy } = require('./commands_part6');
const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const ffmpeg = require('fluent-ffmpeg');
const { pipeline } = require('stream/promises');
const FormData = require('form-data');

const TEMP_DIR = path.join(__dirname, 'temp');
fs.ensureDirSync(TEMP_DIR);

// Store filter words and kick settings per group
const groupFilters = new Map();
const filterKickSettings = new Map(); // true = kick, false = just delete

const PIDGIN_RESPONSES = {
  greetings: ['How far!', 'I dey!', 'Wetin dey happen!', 'How your side?', 'I dey hail o!'],
  how_are_you: ['I dey fine, thank God!', 'Body dey inside cloth!', 'We dey manage am!', 'I dey kampe!'],
  whats_up: ['Nothing much, just dey look!', 'Just dey here dey wait!', 'God dey provide!'],
  thanks: ['No wahala!', 'You do well!', 'Na we we!', 'God bless!'],
  bye: ['Deey go!', 'Later!', 'Make we see!', 'Bye bye!'],
  confused: ['I no understand wetin you talk o!', 'Abeg explain well well!', 'How you mean?']
};

function getRandomResponse(category) {
  const responses = PIDGIN_RESPONSES[category] || PIDGIN_RESPONSES.confused;
  return responses[Math.floor(Math.random() * responses.length)];
}

function detectIntent(text) {
  const lower = text.toLowerCase();
  if (/how far|how you dey|how e dey|sup|what's up/.test(lower)) return 'how_are_you';
  if (/good morning|good afternoon|good evening|hello|hi /.test(lower)) return 'greetings';
  if (/thank|thanks|tank you/.test(lower)) return 'thanks';
  if (/bye|good night|see you|later/.test(lower)) return 'bye';
  if (/wetin dey|what's happening|what dey happen/.test(lower)) return 'whats_up';
  return null;
}

// Check if message contains filter words and handle kick
async function checkFilterAndKick(sock, msg, groupId, text, sender) {
  const filters = groupFilters.get(groupId) || [];
  const shouldKick = filterKickSettings.get(groupId) || false;
  
  const lowerText = text.toLowerCase();
  const hasFilterWord = filters.some(word => lowerText.includes(word.toLowerCase()));
  
  if (!hasFilterWord) return false;
  
  try {
    // Get group metadata to check if sender is admin
    const groupMeta = await getGroupMetadata(sock, groupId);
    const participant = groupMeta?.participants.find(p => p.id === sender);
    const isAdmin = participant && (participant.admin === 'admin' || participant.admin === 'superadmin');
    
    // Don't punish admins
    if (isAdmin) {
      console.log(`Filter word detected from admin ${sender}, ignoring`);
      return false;
    }
    
    // Delete the message
    await sock.sendMessage(groupId, { delete: msg.key });
    
    if (shouldKick) {
      // Remove participant from group
      await sock.groupParticipantsUpdate(groupId, [sender], 'remove');
      await sock.sendMessage(groupId, {
        text: `🚫 @${sender.split('@')[0]} used banned words and was kicked!`,
        mentions: [sender]
      });
    } else {
      // Just warn
      await sock.sendMessage(groupId, {
        text: `⚠️ @${sender.split('@')[0]} watch your language! Filtered word detected.`,
        mentions: [sender]
      });
    }
    return true;
  } catch (err) {
    console.error('Filter check error:', err);
    return false;
  }
}

registerCommand('filter', async (sock, msg, args, user) => {
  const groupId = msg.key.remoteJid;
  if (!groupId.endsWith('@g.us')) return '❌ This command only works in groups!';
  
  const action = args[0]?.toLowerCase();
  const word = args[1]?.toLowerCase();
  
  if (!action) {
    const currentFilters = groupFilters.get(groupId) || [];
    const kickMode = filterKickSettings.get(groupId) ? 'ON (Kick)' : 'OFF (Warn only)';
    return `🛡️ *Word Filter Settings*\n\nStatus: ${currentFilters.length > 0 ? 'Active' : 'Inactive'}\nKick Mode: ${kickMode}\nFiltered words: ${currentFilters.length > 0 ? currentFilters.join(', ') : 'None'}\n\nUsage:\n.filter add <word> - Add word to filter\n.filter remove <word> - Remove word\n.filter list - Show all words\n.filter kick on/off - Auto-kick on filter word\n.filter clear - Remove all filters`;
  }
  
  if (action === 'add' && word) {
    if (!groupFilters.has(groupId)) groupFilters.set(groupId, []);
    const filters = groupFilters.get(groupId);
    if (!filters.includes(word)) {
      filters.push(word);
      return `✅ Added "${word}" to filter list.`;
    }
    return `⚠️ "${word}" is already filtered.`;
  }
  
  if (action === 'remove' && word) {
    const filters = groupFilters.get(groupId) || [];
    const idx = filters.indexOf(word);
    if (idx > -1) {
      filters.splice(idx, 1);
      return `✅ Removed "${word}" from filter list.`;
    }
    return `⚠️ "${word}" not found in filter list.`;
  }
  
  if (action === 'list') {
    const filters = groupFilters.get(groupId) || [];
    return `🛡️ *Filtered Words:*\n${filters.length > 0 ? filters.map((w, i) => `${i+1}. ${w}`).join('\n') : 'None'}`;
  }
  
  if (action === 'clear') {
    groupFilters.delete(groupId);
    return `✅ Cleared all filtered words.`;
  }
  
  if (action === 'kick') {
    const setting = args[1]?.toLowerCase();
    if (setting === 'on') {
      filterKickSettings.set(groupId, true);
      return `🚫 Auto-kick enabled! Members using filtered words will be removed.`;
    }
    if (setting === 'off') {
      filterKickSettings.set(groupId, false);
      return `⚠️ Auto-kick disabled. Filtered messages will be deleted with warning.`;
    }
    return `❌ Usage: .filter kick on/off`;
  }
  
  return '❌ Unknown action. Use: add, remove, list, clear, kick';
}, { category: 'group', adminOnly: true });

registerCommand('chatbot', async (sock, msg, args, user) => {
  const groupId = msg.key.remoteJid;
  const action = args[0]?.toLowerCase();

  if (!global.chatbotGroups) global.chatbotGroups = new Set();
  if (!global.chatbotCooldown) global.chatbotCooldown = new Map();

  if (action === 'on') {
    global.chatbotGroups.add(groupId);
    return '🤖 Chatbot don start for this group! I go dey reply for Nigerian Pidgin.';
  }
  if (action === 'off') {
    global.chatbotGroups.delete(groupId);
    return '🔇 Chatbot don stop!';
  }

  return 'Usage: .chatbot on/off';
}, { category: 'ai', adminOnly: true });

registerCommand('ocr', async (sock, msg, args, user) => {
  return '❌ OpenRouter OCR is available through the current .ocr command handler.';
}, { category: 'utility' });

registerCommand('imagine', async (sock, msg, args, user) => {
  const prompt = args.join(' ');
  if (!prompt) return '❌ Usage: .imagine <description>';
  try {
    await sock.sendMessage(msg.key.remoteJid, { text: '🎨 Generating with OpenRouter...' }, { quoted: msg });
    const result = await openRouterImage({ prompt });
    for (const output of result.outputs) {
      if (output.b64_json) {
        await sock.sendMessage(msg.key.remoteJid, { image: Buffer.from(output.b64_json, 'base64'), caption: `🎨 *Generated Image*\n\n${prompt}` }, { quoted: msg });
      } else if (output.url) {
        const downloaded = await axios.get(output.url, { responseType: 'arraybuffer', timeout: 180000, maxContentLength: 30 * 1024 * 1024 });
        await sock.sendMessage(msg.key.remoteJid, { image: Buffer.from(downloaded.data), caption: `🎨 *Generated Image*\n\n${prompt}` }, { quoted: msg });
      }
    }
    return null;
  } catch (error) {
    return `❌ ${error.publicMessage || error.message || 'OpenRouter image generation failed.'}`;
  }
}, { category: 'ai' });

registerCommand('imaginefast', async (sock, msg, args, user) => {
  const prompt = args.join(' ');
  if (!prompt) return '❌ Usage: .imaginefast <description>';
  return await commands.imagine.handler(sock, msg, args, user);
}, { category: 'ai' });

registerCommand('imagineanime', async (sock, msg, args, user) => {
  const prompt = args.join(' ');
  if (!prompt) return '❌ Usage: .imagineanime <description>';
  return await commands.imagine.handler(sock, msg, ['anime style,', prompt], user);
}, { category: 'ai' });

registerCommand('imaginereal', async (sock, msg, args, user) => {
  const prompt = args.join(' ');
  if (!prompt) return '❌ Usage: .imaginereal <description>';
  return await commands.imagine.handler(sock, msg, ['photorealistic,', prompt], user);
}, { category: 'ai' });

registerCommand('playvn', async (sock, msg, args, user) => {
  const query = args.join(' ');
  if (!query) return '❌ Usage: .playvn <song name>\nExample: .playvn Burna Boy Last Last';

  try {
    await sock.sendMessage(msg.key.remoteJid, {
      text: '🔍 Searching for "' + query + '"...\n\n⏳ This may take 30-60 seconds'
    }, { quoted: msg });

    // Try Deezer API first
    let track = null;
    try {
      const deezerRes = await axios.get('https://api.deezer.com/search?q=' + encodeURIComponent(query) + '&limit=1', { timeout: 10000 });
      if (deezerRes.data && deezerRes.data.data && deezerRes.data.data.length > 0) {
        track = deezerRes.data.data[0];
      }
    } catch (e) {
      console.log('Deezer failed, trying iTunes');
    }

    // Fallback to iTunes
    if (!track) {
      try {
        const itunesRes = await axios.get('https://itunes.apple.com/search?term=' + encodeURIComponent(query) + '&limit=1&media=music', { timeout: 10000 });
        if (itunesRes.data && itunesRes.data.results && itunesRes.data.results.length > 0) {
          const t = itunesRes.data.results[0];
          track = {
            title: t.trackName,
            artist: { name: t.artistName },
            preview: t.previewUrl
          };
        }
      } catch (e) {
        console.log('iTunes also failed');
      }
    }

    if (!track) {
      return '❌ Could not find "' + query + '"\n\n🔍 Try:\n• YouTube: https://www.youtube.com/results?search_query=' + encodeURIComponent(query) + '\n• Spotify: https://open.spotify.com/search/' + encodeURIComponent(query);
    }

    if (!track.preview) {
      return '❌ No preview available for: ' + track.title + '\n\nTry a different song or use .spotify to find links.';
    }

    await sock.sendMessage(msg.key.remoteJid, {
      text: '🎵 Found: ' + track.title + ' by ' + track.artist.name + '\nDownloading 30s preview...'
    }, { quoted: msg });

    const audioRes = await axios.get(track.preview, {
      responseType: 'arraybuffer',
      timeout: 30000
    });
const tempMp3 = path.join(TEMP_DIR, Date.now() + '_preview.mp3');
    const tempOgg = path.join(TEMP_DIR, Date.now() + '_preview.ogg');

    await fs.writeFile(tempMp3, audioRes.data);

    await new Promise((resolve, reject) => {
      ffmpeg(tempMp3)
        .toFormat('opus')
        .audioBitrate(64)
        .on('end', resolve)
        .on('error', reject)
        .save(tempOgg);
    });

    const audioBuffer = await fs.readFile(tempOgg);
    await sock.sendMessage(msg.key.remoteJid, {
      audio: audioBuffer,
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true,
      fileName: track.title + '.ogg'
    }, { quoted: msg });

    await fs.remove(tempMp3);
    await fs.remove(tempOgg);

    return null;

  } catch (err) {
    console.error('PlayVN error:', err);
    return '❌ Failed: ' + err.message + '\n\nTry:\n• Check spelling\n• Try: .playvn "artist name song name"\n• Or use .spotify to find links';
  }
}, { category: 'media' });

registerCommand('dlvn', async (sock, msg, args, user) => {
  const url = args[0];
  if (!url || !url.startsWith('http')) return '❌ Usage: .dlvn <direct mp3 url>\n\nThis downloads audio from a direct link and sends as voice note.';

  try {
    await sock.sendMessage(msg.key.remoteJid, { text: '🔊 Downloading audio...' }, { quoted: msg });

    const res = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 60000,
      maxContentLength: 50 * 1024 * 1024
    });

    const tempMp3 = path.join(TEMP_DIR, Date.now() + '.mp3');
    const tempOgg = path.join(TEMP_DIR, Date.now() + '.ogg');

    await fs.writeFile(tempMp3, res.data);

    await new Promise((resolve, reject) => {
      ffmpeg(tempMp3).toFormat('opus').audioBitrate(64).on('end', resolve).on('error', reject).save(tempOgg);
    });

    const audioBuffer = await fs.readFile(tempOgg);

    await sock.sendMessage(msg.key.remoteJid, {
      audio: audioBuffer,
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true
    }, { quoted: msg });

    await fs.remove(tempMp3);
    await fs.remove(tempOgg);

    return null;

  } catch (err) {
    return '❌ Download failed: ' + err.message;
  }
}, { category: 'media' });

registerCommand('spotify', async (sock, msg, args, user) => {
  const query = args.join(' ');
  if (!query) return '❌ Usage: .spotify <song/artist name>\nExample: .spotify Burna Boy Last Last';

  try {
    const webUrl = 'https://open.spotify.com/search/' + encodeURIComponent(query);

    const itunesRes = await axios.get(
      'https://itunes.apple.com/search?term=' + encodeURIComponent(query) + '&limit=5&media=music',
      { timeout: 10000 }
    );

    let text = '🎵 *Spotify Search*\n\nQuery: "' + query + '"\n\n🔗 ' + webUrl + '\n\n';

    if (itunesRes.data && itunesRes.data.results && itunesRes.data.results.length > 0) {
      text = text + '*Top Results:*\n\n';
      itunesRes.data.results.slice(0, 3).forEach((track, i) => {
        text = text + (i+1) + '. *' + track.trackName + '*\n   Artist: ' + track.artistName + '\n   Preview: ' + (track.previewUrl ? 'Available (30s)' : 'Not available') + '\n\n';
      });
    }
    text = text + '\n💡 *To download:*\n1. Open Spotify/YouTube link\n2. Copy song URL\n3. Use .dlvn <url> if direct link available\n\nOr try: .playvn "' + query + '" for 30s preview';
    await sock.sendMessage(msg.key.remoteJid, { text }, { quoted: msg });
    return null;

  } catch (err) {
    return '🎵 *Spotify Search*\n\nhttps://open.spotify.com/search/' + encodeURIComponent(query) + '\n\nTry .playvn "' + query + '" for audio preview!';
  }
}, { category: 'media' });

// FIXED: .toaudio command - better audio format for WhatsApp voice notes
registerCommand('toaudio', async (sock, msg, args, user) => {
  const quoted = msg.message?.extendedTextMessage?.contextInfo;
  if (!quoted) return '❌ Reply to a video with .toaudio';

  const qMsg = msg.message.extendedTextMessage.contextInfo.quotedMessage;
  const isVideo = qMsg.videoMessage || qMsg.documentMessage?.mimetype?.startsWith('video');
  if (!isVideo) return '❌ Not a video!';

  const tempFiles = [];

  try {
    await sock.sendMessage(msg.key.remoteJid, { text: '🔊 Converting to voice note...' }, { quoted: msg });

    const buffer = await downloadMediaMessage(
      {
        key: { remoteJid: msg.key.remoteJid, id: quoted.stanzaId, participant: quoted.participant },
        message: qMsg
      },
      'buffer',
      {},
      { logger: { info: () => {}, error: () => {}, debug: () => {}, warn: () => {}, trace: () => {}, fatal: () => {}, child: () => ({}) } }
    );

    if (!buffer || buffer.length > 50 * 1024 * 1024) return '❌ Too large (max 50MB)';

    const tempVideo = path.join(TEMP_DIR, Date.now() + '_video.mp4');
    const tempAudio = path.join(TEMP_DIR, Date.now() + '_audio.ogg');
    tempFiles.push(tempVideo, tempAudio);

    await fs.writeFile(tempVideo, buffer);

    // FIXED: Better ffmpeg settings for WhatsApp voice notes
    await new Promise((resolve, reject) => {
      ffmpeg(tempVideo)
        .noVideo()
        .audioCodec('libopus')
        .audioBitrate(128) // Increased bitrate for better quality
        .audioFrequency(48000) // WhatsApp standard frequency
        .audioChannels(1) // Mono for voice notes
        .format('ogg')
        .on('end', resolve)
        .on('error', reject)
        .save(tempAudio);
    });

    const audioBuffer = await fs.readFile(tempAudio);
    
    // FIXED: Send with proper voice note settings
    await sock.sendMessage(msg.key.remoteJid, {
      audio: audioBuffer,
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true, // Voice note format
      fileName: 'voice_note.ogg'
    }, { quoted: msg });

    for (const f of tempFiles) try { await fs.remove(f); } catch {}
    return null;

  } catch (err) {
    for (const f of tempFiles) try { await fs.remove(f); } catch {}
    console.error('Toaudio error:', err);
    return '❌ Failed: ' + err.message;
  }
}, { category: 'media' });

registerCommand('tomp3', async (sock, msg, args, user) => {
  const quoted = msg.message?.extendedTextMessage?.contextInfo;
  if (!quoted) return '❌ Reply to a video with .tomp3';

  const qMsg = msg.message.extendedTextMessage.contextInfo.quotedMessage;
  const isVideo = qMsg.videoMessage || qMsg.documentMessage?.mimetype?.startsWith('video');
  if (!isVideo) return '❌ Not a video!';

  const tempFiles = [];
  try {
    const buffer = await downloadMediaMessage(
      {
        key: { remoteJid: msg.key.remoteJid, id: quoted.stanzaId, participant: quoted.participant },
        message: qMsg
      },
      'buffer',
      {},
      { logger: { info: () => {}, error: () => {}, debug: () => {}, warn: () => {}, trace: () => {}, fatal: () => {}, child: () => ({}) } }
    );

    const tempVideo = path.join(TEMP_DIR, Date.now() + '_video.mp4');
    const tempMp3 = path.join(TEMP_DIR, Date.now() + '_audio.mp3');
    tempFiles.push(tempVideo, tempMp3);

    await fs.writeFile(tempVideo, buffer);

    await new Promise((resolve, reject) => {
      ffmpeg(tempVideo).noVideo().audioCodec('libmp3lame').audioBitrate(128).format('mp3').on('end', resolve).on('error', reject).save(tempMp3);
    });

    const audioBuffer = await fs.readFile(tempMp3);
    await sock.sendMessage(msg.key.remoteJid, {
      document: audioBuffer,
      mimetype: 'audio/mpeg',
      fileName: 'audio.mp3'
    }, { quoted: msg });

    for (const f of tempFiles) try { await fs.remove(f); } catch {}
    return null;

  } catch (err) {
    for (const f of tempFiles) try { await fs.remove(f); } catch {}
    return '❌ Failed: ' + err.message;
  }
}, { category: 'media' });

registerCommand('tts', async (sock, msg, args, user) => {
  const text = args.join(' ').trim();
  if (!text) return '❌ Usage: .tts <text>';
  try {
    const result = await openRouterSpeech({ input: text, responseFormat: 'mp3' });
    await sock.sendMessage(msg.key.remoteJid, {
      audio: result.buffer,
      mimetype: 'audio/mpeg',
      ptt: true
    }, { quoted: msg });
    return null;
  } catch (error) {
    return `❌ ${error.publicMessage || error.message || 'OpenRouter TTS unavailable.'}`;
  }
}, { category: 'utility' });

registerCommand('remind', async (sock, msg, args, user) => {
  const timeStr = args[0];
  const text = args.slice(1).join(' ');
  if (!timeStr || !text) return '❌ Usage: .remind 30m Check oven\n\nTime: 30s, 5m, 2h, 1d';

  const match = timeStr.match(/^(\d+)([smhd])$/);
  if (!match) return '❌ Use: 30s, 5m, 2h, or 1d';

  const ms = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[match[2]] * parseInt(match[1]);
  const userId = msg.key.participant || msg.key.remoteJid;

  setTimeout(async () => {
    await sock.sendMessage(userId, { text: '⏰ *REMINDER*\n\n' + text });
  }, ms);

  return '⏰ Reminder set for ' + timeStr + '!';
}, { category: 'utility' });

const weatherCommand = async (sock, msg, args, user) => {
  const city = args.join(' ');
  if (!city) return '❌ Usage: .weather <city>';
  try {
    const result = await openRouterResponses({
      input: `Use live web information to report current weather for ${city}. Include location, conditions, temperature with units, humidity, wind, and source links if available. Do not guess or fabricate.`,
      tool: 'web_search'
    });
    return `🌤️ *Weather — ${city}*\n\n${result.text}`;
  } catch (error) {
    return `❌ ${error.publicMessage || error.message || 'Live weather unavailable.'}`;
  }
};

registerCommand('weather', weatherCommand, { category: 'utility' });
registerCommand('wether', weatherCommand, { category: 'utility' });

registerCommand('calc', async (sock, msg, args, user) => {
  const expr = args.join(' ');
  if (!expr) return '❌ Usage: .calc 2+2*5';

  try {
    const clean = expr.replace(/[^0-9+\-*/.() ]/g, '');
    if (!clean) return '❌ Invalid characters';
    const result = Function('"use strict";return (' + clean + ')')();
    return '🧮 ' + clean + ' = ' + result;
  } catch {
    return '❌ Invalid expression';
  }
}, { category: 'utility' });

registerCommand('qr', async (sock, msg, args, user) => {
  const text = args.join(' ');
  if (!text) return '❌ Provide text';

  try {
    const res = await axios.get('https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=' + encodeURIComponent(text), {
      responseType: 'arraybuffer',
      timeout: 15000
    });
    await sock.sendMessage(msg.key.remoteJid, {
      image: Buffer.from(res.data),
      caption: '📱 QR Code'
    }, { quoted: msg });
    return null;
  } catch (err) {
    return '❌ QR generation failed';
  }
}, { category: 'utility' });

registerCommand('marry', async (sock, msg, args, user) => {
  const target = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
  if (!target) return '❌ Mention your soulmate!';
  if (target === msg.key.participant) return '❌ You cannot marry yourself!';

  return '💍 @' + msg.key.participant.split('@')[0] + ' wants to marry @' + target.split('@')[0] + '!\n\n_' + target.split('@')[0] + ' must reply with .acceptmarry to accept!_';
}, { category: 'fun' });

registerCommand('acceptmarry', async (sock, msg, args, user) => {
  return '💕 *Congratulations!* You are now married! 🎉';
}, { category: 'fun' });

registerCommand('divorce', async (sock, msg, args, user) => {
  return '💔 *Divorced!* You are now single again. 😅';
}, { category: 'fun' });

// Export filter checking function for use in message handler
module.exports = {
  commands,
  PIDGIN_RESPONSES,
  detectIntent,
  getRandomResponse,
  checkFilterAndKick,
  groupFilters,
  filterKickSettings
};
