const path = require('path');
const { commands } = require('../commands_part1');
const { createAssistant } = require('../services/ai-assistant');
const { downloadQuotedMedia } = require('../services/media-ai');
const pdfParse = require('pdf-parse');

const assistant = createAssistant();

function chatIdFor(msg) {
  const chatId = msg.key?.remoteJid;
  if (typeof chatId !== 'string' || !chatId) {
    throw Object.assign(new Error('A valid WhatsApp chat is required.'), {
      publicMessage: 'A valid WhatsApp chat is required.'
    });
  }
  if (!chatId.endsWith('@g.us')) return chatId;
  const participant = msg.key.participant;
  if (typeof participant !== 'string' || !participant) {
    throw Object.assign(new Error('The group sender could not be identified.'), {
      publicMessage: 'The group sender could not be identified.'
    });
  }
  return `${chatId}:${participant}`;
}

function replyCommand(assistantMethod, task, instruction) {
  return async (sock, msg, args, user) => {
    const prompt = args.join(' ').trim();
    if (!prompt) return `❌ Usage: .${task} <prompt>`;
    try {
      const response = await assistant[assistantMethod]({
        user,
        chatId: chatIdFor(msg),
        prompt,
        task: task === 'code' || task === 'debug' ? 'code' : 'text',
        taskInstruction: instruction
      });
      return `🤖 *${task[0].toUpperCase()}${task.slice(1)}:*\n\n${response}`;
    } catch (error) {
      console.error(`[ai-assistant] ${task} failed (${error.name || 'Error'}).`);
      return `❌ ${error.publicMessage || 'AI assistant unavailable. Please try again.'}`;
    }
  };
}

async function analyzePdf(sock, msg, args, user) {
  const context = msg.message?.extendedTextMessage?.contextInfo;
  const quoted = context?.quotedMessage;
  const document = quoted?.documentMessage;
  const isPdf = document?.mimetype === 'application/pdf' ||
    (typeof document?.fileName === 'string' && path.extname(document.fileName).toLowerCase() === '.pdf');
  if (!isPdf) return '❌ Reply to a PDF document and use .pdf <instructions> or .readpdf.';
  if (Number(document.fileLength) > 15 * 1024 * 1024) return '❌ PDF exceeds the 15 MB limit.';

  try {
    const buffer = await downloadQuotedMedia(sock, msg);
    if (!buffer) return '❌ Could not download the quoted PDF.';
    if (buffer.length > 15 * 1024 * 1024) return '❌ PDF exceeds the 15 MB limit.';
    const parsed = await pdfParse(buffer, { max: 100 });
    const text = parsed.text?.trim();
    if (!text) return '❌ This PDF has no extractable text. Scanned-PDF OCR is not supported yet.';
    const truncated = text.length > 16000;
    const instructions = args.join(' ').trim() || 'Summarize the document, identify key points, and note any uncertainty.';
    const response = await assistant.reply({
      user,
      chatId: chatIdFor(msg),
      prompt: `${instructions}\n\nPDF text${truncated ? ' (first 16,000 characters)' : ''}:\n${text.slice(0, 16000)}`,
      task: 'text',
      taskInstruction: 'Answer only from the provided PDF text. Clearly say when the document does not contain requested information.'
    });
    return `📄 *PDF Analysis:*\n\n${response}${truncated ? '\n\n_Only the first 16,000 extracted characters were analyzed._' : ''}`;
  } catch (error) {
    console.error(`[ai-assistant] PDF analysis failed (${error.name || 'Error'}).`);
  return `❌ ${error.publicMessage || 'PDF analysis failed. Please try again.'}`;
  }
}

function register({ registerCommand }) {
  registerCommand('ask', replyCommand('reply', 'ask', ''), {
    category: 'ai',
    permissions: ['ai:openrouter']
  });
  registerCommand('code', replyCommand('reply', 'code', 'Provide correct, secure code and explain important decisions.'), {
    category: 'ai',
    permissions: ['ai:openrouter']
  });
  registerCommand('debug', replyCommand('reply', 'debug', 'Diagnose the supplied code, explain the root cause, and propose a correction.'), {
    category: 'ai',
    permissions: ['ai:openrouter']
  });
  registerCommand('explain', replyCommand('reply', 'explain', 'Explain clearly, adapting the depth to the topic.'), {
    category: 'ai',
    permissions: ['ai:openrouter']
  });
  registerCommand('rewrite', replyCommand('reply', 'rewrite', 'Rewrite while preserving the original meaning.'), {
    category: 'ai',
    permissions: ['ai:openrouter']
  });
  registerCommand('humanize', replyCommand('reply', 'humanize', 'Make the writing natural and readable without changing its meaning.'), {
    category: 'ai',
    permissions: ['ai:openrouter']
  });
  registerCommand('math', replyCommand('reply', 'math', 'Solve carefully and show the steps. Verify arithmetic when possible.'), {
    category: 'ai',
    permissions: ['ai:openrouter']
  });
  registerCommand('roleplay', replyCommand('reply', 'roleplay', 'For this response, roleplay the personality described in the user prompt. Keep the role fictional and clear.'), {
    category: 'ai',
    permissions: ['ai:openrouter']
  });
  registerCommand('factcheck', async (sock, msg, args, user) => {
    const claim = args.join(' ').trim();
    if (!claim) return '❌ Usage: .factcheck <claim>';
    try {
      const response = await assistant.webReply({
        user,
        chatId: chatIdFor(msg),
        prompt: claim,
        kind: 'factcheck'
      });
      return `🔎 *Fact check:*\n\n${response}`;
    } catch (error) {
      console.error(`[ai-assistant] factcheck failed (${error.name || 'Error'}).`);
      return `❌ ${error.publicMessage || 'Live fact-check unavailable.'}`;
    }
  }, { category: 'ai', permissions: ['ai:openrouter'] });
  registerCommand('research', async (sock, msg, args, user) => {
    const topic = args.join(' ').trim();
    if (!topic) return '❌ Usage: .research <topic>';
    try {
      const response = await assistant.webReply({
        user,
        chatId: chatIdFor(msg),
        prompt: topic,
        kind: 'research'
      });
      return `🌐 *Research:*\n\n${response}`;
    } catch (error) {
      console.error(`[ai-assistant] research failed (${error.name || 'Error'}).`);
      return `❌ ${error.publicMessage || 'Live research unavailable.'}`;
    }
  }, { category: 'ai', permissions: ['ai:openrouter'] });
  registerCommand('pdf', analyzePdf, {
    category: 'ai',
    permissions: ['ai:openrouter', 'media:download']
  });
  registerCommand('readpdf', async (sock, msg, args, user) => analyzePdf(sock, msg, args, user), {
    category: 'ai',
    permissions: ['ai:openrouter', 'media:download']
  });
  registerCommand('vision', async (sock, msg, args, user) =>
    commands.describe.handler(sock, msg, args, user), {
    category: 'ai',
    permissions: ['ai:openrouter', 'media:download']
  });
  registerCommand('analyze', async (sock, msg, args, user) =>
    commands.describe.handler(sock, msg, args, user), {
    category: 'ai',
    permissions: ['ai:openrouter', 'media:download']
  });
  registerCommand('memory', async (sock, msg, args, user) => {
    const setting = args[0]?.toLowerCase();
    if (!['on', 'off'].includes(setting)) return '❌ Usage: .memory on|off';
    try {
      await assistant.setMemoryEnabled(user, setting === 'on');
    } catch (error) {
      console.error(`[ai-assistant] memory setting failed (${error.name || 'Error'}).`);
      return '❌ Memory settings could not be updated.';
    }
    return setting === 'on'
      ? '🧠 Persistent AI memory is on for this bot account. Use .memory off to stop saving new conversations.'
      : '🧠 Persistent AI memory is off. Existing saved conversations remain until you use .clearchat.';
  }, { category: 'ai', ownerOnly: true });
  registerCommand('mymemory', async (sock, msg, args, user) => {
    if (msg.key.remoteJid.endsWith('@g.us')) return '❌ Use .mymemory in a private chat to protect your conversation history.';
    try {
      const conversation = await assistant.getMemory(user, chatIdFor(msg));
      const messages = conversation?.messages || [];
      if (!messages.length) return '🧠 No saved conversation history for this chat.';
      const formatted = messages.slice(-8).map(message =>
        `${message.role === 'user' ? 'You' : 'WIZ AI'}: ${message.content.slice(0, 700)}`
      ).join('\n\n');
      return `🧠 *Recent saved conversation:*\n\n${formatted}`;
    } catch (error) {
      console.error(`[ai-assistant] memory read failed (${error.name || 'Error'}).`);
      return '❌ Saved memory is unavailable right now.';
    }
  }, { category: 'ai', ownerOnly: true });
  registerCommand('clearchat', async (sock, msg, args, user) => {
    try {
      await assistant.clearMemory(user, chatIdFor(msg));
      return '🧹 Saved AI conversation history for this chat has been cleared.';
    } catch (error) {
      console.error(`[ai-assistant] memory clear failed (${error.name || 'Error'}).`);
      return '❌ Saved memory could not be cleared.';
    }
  }, { category: 'ai', ownerOnly: true });
  registerCommand('setpersonality', async (sock, msg, args, user) => {
    const personality = args.join(' ').trim();
    if (!personality) return '❌ Usage: .setpersonality <description>';
    if (personality.length > 500) return '❌ Personality descriptions are limited to 500 characters.';
    try {
      await assistant.setPersonality(user, personality);
      return '✅ Custom AI personality saved.';
    } catch (error) {
      console.error(`[ai-assistant] personality update failed (${error.name || 'Error'}).`);
      return '❌ Custom AI personality could not be saved.';
    }
  }, { category: 'ai', ownerOnly: true });
}

module.exports = {
  id: 'ai-assistant',
  name: 'Persistent AI Assistant',
  enabledByDefault: true,
  permissions: ['ai:openrouter', 'media:download'],
  defaultConfig: {},
  register,
  chatIdFor
};
