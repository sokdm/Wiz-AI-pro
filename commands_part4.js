const axios = require('axios');
const { openRouterChat, publicError } = require('./services/openrouter');
const { commands, registerCommand, reply } = require('./commands_part1');
const { buildCommandMenu, buildCommandHelp } = require('./services/command-menu');

// Helper function for AI responses (duplicate here to avoid circular dependency)
async function handleAIResponse(prompt, context = 'general') {
  try {
    let systemPrompt = 'You are a helpful assistant.';

    if (context === 'dm_conversation') {
      systemPrompt = `You are Wiz AI Pro, a friendly WhatsApp bot assistant. The owner is currently offline.
Respond in a casual, warm Nigerian Pidgin English style like "I dey, how your side?" or "Wetin dey happen?".
Be conversational, use emojis, and let them know the owner will reply soon. Keep responses short and friendly.`;
    }

    const result = await openRouterChat({
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt }
      ],
      task: 'text',
      maxTokens: 500
    });
    return result.text;
  } catch (err) {
    console.error('AI Error:', err.message);
    return 'AI service unavailable. Please try again later.';
  }
}

// 41. AI
registerCommand('ai', async (sock, msg, args, user) => {
  if (!commands.ask) return '❌ The AI assistant plugin is disabled. Run .plugins enable ai-assistant.';
  return commands.ask.handler(sock, msg, args, user);
}, { category: 'ai' });

// 42. GPT
registerCommand('gpt', async (sock, msg, args, user) => {
  return await commands['ai'].handler(sock, msg, args, user);
}, { category: 'ai' });

// 44. Translate
registerCommand('translate', async (sock, msg, args, user) => {
  if (args.length < 2) return '❌ Usage: .translate <lang> <text>\nExample: .translate es Hello world';

  const lang = args[0];
  const text = args.slice(1).join(' ');

  try {
    const { openRouterChat } = require('./services/openrouter');
    const result = await openRouterChat({
      task: 'text',
      messages: [
        { role: 'system', content: `Translate faithfully into ${lang}. Return only the translated text.` },
        { role: 'user', content: text }
      ],
      maxTokens: 1000
    });
    return `🌐 *Translation (${lang}):*\n\n${result.text}`;
  } catch (error) {
    return `❌ ${error.publicMessage || error.message || 'Translation failed.'}`;
  }
}, { category: 'ai' });

// 45. Summarize
registerCommand('summarize', async (sock, msg, args, user) => {
  const text = args.join(' ');
  if (!text && !msg.message.extendedTextMessage?.contextInfo?.quotedMessage) {
    return '❌ Provide text or reply to a message!';
  }

  let contentToSummarize = text;

  // If replying to a message, get that text
  if (!text && msg.message.extendedTextMessage?.contextInfo?.quotedMessage) {
    const quoted = msg.message.extendedTextMessage.contextInfo.quotedMessage;
    contentToSummarize = quoted.conversation ||
                         quoted.extendedTextMessage?.text ||
                         quoted.imageMessage?.caption ||
                         quoted.videoMessage?.caption || '';
  }

  if (!contentToSummarize) return '❌ No text found to summarize!';

  try {
    // Using AI to summarize
    const prompt = `Summarize this text in 3-5 bullet points:\n\n${contentToSummarize}`;
    const summary = await handleAIResponse(prompt, 'general');

    return `📝 *Summary:*\n\n${summary}`;
  } catch (err) {
    return '❌ Summarization failed: ' + err.message;
  }
}, { category: 'ai' });

// 46. Broadcast
registerCommand('broadcast', async (sock, msg, args, user) => {
  const message = args.join(' ');
  if (!message) return '❌ Provide message to broadcast!';

  try {
    // Get all chats
    const chats = await sock.groupFetchAllParticipating();
    const groups = Object.keys(chats);

    let sentCount = 0;

    // Send to all groups
    for (const groupId of groups) {
      try {
        await sock.sendMessage(groupId, {
          text: `📢 *BROADCAST*\n\n${message}\n\n_Sent by Wiz AI Pro_`
        });
        sentCount++;
        await new Promise(r => setTimeout(r, 1000)); // Delay to avoid rate limit
      } catch (e) {
        console.error(`Failed to send to ${groupId}:`, e.message);
      }
    }

    return `📢 Broadcast sent to ${sentCount} groups`;
  } catch (err) {
    return '❌ Broadcast failed: ' + err.message;
  }
}, { category: 'owner', ownerOnly: true });

// 47. Set PP - Set Profile Picture
registerCommand('setpp', async (sock, msg, args, user) => {
  const quoted = msg.message.extendedTextMessage?.contextInfo;
  if (!quoted) return '❌ Reply to an image!';

  try {
    const buffer = await downloadMediaMessage(
      {
        key: {
          remoteJid: msg.key.remoteJid,
          id: quoted.stanzaId,
          participant: quoted.participant
        },
        message: msg.message.extendedTextMessage.contextInfo.quotedMessage
      },
      'buffer',
      {},
      { logger: { info: () => {}, error: () => {}, debug: () => {}, warn: () => {}, trace: () => {}, fatal: () => {}, child: () => ({ info: () => {}, error: () => {}, debug: () => {}, warn: () => {}, trace: () => {}, fatal: () => {} }) } }
    );

    if (!buffer) return '❌ Failed to download image';

    await sock.updateProfilePicture(sock.user.id, buffer);
    return '🖼️ Profile picture updated!';
  } catch (err) {
    return '❌ Failed: ' + err.message;
  }
}, { category: 'owner' });

// 48. Block
registerCommand('block', async (sock, msg, args, user) => {
  const target = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0] ||
                 (args[0] ? args[0] + '@s.whatsapp.net' : null);
  if (!target) return '❌ Mention user or provide number!';

  await sock.updateBlockStatus(target, 'block');
  return '🚫 User blocked';
}, { category: 'owner' });

// 49. Unblock
registerCommand('unblock', async (sock, msg, args, user) => {
  const target = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0] ||
                 (args[0] ? args[0] + '@s.whatsapp.net' : null);
  if (!target) return '❌ Mention user or provide number!';

  await sock.updateBlockStatus(target, 'unblock');
  return '✅ User unblocked';
}, { category: 'owner' });

// 50. Stats
registerCommand('stats', async (sock, msg, args, user) => {
  return `📊 *Bot Stats*\nCommands: 100+\nUptime: ${Math.floor(process.uptime() / 3600)}h ${Math.floor((process.uptime() % 3600) / 60)}m\nMemory: ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB`;
}, { category: 'owner' });

// 51. Help - reflects commands registered by the active command modules and plugins.
registerCommand('help', async (sock, msg, args, user) => {
  return args.length ? buildCommandHelp(commands, args[0]) : buildCommandMenu(commands);
}, { category: 'utility' });

// 52. Menu - Alias for help
registerCommand('menu', async (sock, msg, args, user) => {
  return await commands['help'].handler(sock, msg, args, user);
}, { category: 'utility' });

module.exports = { commands };
