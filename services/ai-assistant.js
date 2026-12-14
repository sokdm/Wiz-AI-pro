const AiConversation = require('../models/AiConversation');
const AiUsage = require('../models/AiUsage');
const { openRouterChat, openRouterResponses } = require('./openrouter');

const MAX_PROMPT_CHARS = 20000;
const MAX_STORED_CHARS = 12000;
const MAX_HISTORY_MESSAGES = 12;

function getSystemPrompt(user, taskInstruction = '') {
  const settings = user?.botSettings || {};
  const personality = typeof settings.customPersonality === 'string'
    ? settings.customPersonality.trim().slice(0, 500)
    : '';
  const instructions = typeof settings.systemInstructions === 'string'
    ? settings.systemInstructions.trim().slice(0, 4000)
    : '';
  const parts = [
    'You are WIZ AI PRO, a helpful and accurate WhatsApp assistant. Be clear about uncertainty and do not invent facts.',
    settings.personality === 'professional' ? 'Use a professional tone.' : '',
    settings.personality === 'concise' ? 'Keep answers concise.' : '',
    settings.personality === 'creative' ? 'Use a creative tone.' : '',
    personality ? `The user-requested personality is: ${personality}` : '',
    instructions ? `Additional user instructions: ${instructions}` : '',
    taskInstruction
  ].filter(Boolean);

  return parts.join('\n');
}

function validateInput(prompt, chatId, user) {
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw Object.assign(new Error('Provide a question or instruction.'), {
      publicMessage: 'Provide a question or instruction.'
    });
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw Object.assign(new Error('Input exceeds the assistant limit.'), {
      publicMessage: `Input is too long. Limit: ${MAX_PROMPT_CHARS} characters.`
    });
  }
  if (typeof chatId !== 'string' || !chatId.trim() || chatId.length > 160) {
    throw Object.assign(new Error('A valid WhatsApp chat is required.'), {
      publicMessage: 'A valid WhatsApp chat is required.'
    });
  }
  if (!user?._id) {
    throw Object.assign(new Error('The bot account could not be identified.'), {
      publicMessage: 'The bot account could not be identified.'
    });
  }
}

function getConversation(ConversationModel, userId, chatId) {
  return ConversationModel.findOne({ userId, chatId }).lean();
}

function historyMessages(conversation) {
  return (conversation?.messages || [])
    .slice(-MAX_HISTORY_MESSAGES)
    .filter(message =>
      (message.role === 'user' || message.role === 'assistant') &&
      typeof message.content === 'string'
    )
    .map(message => ({
      role: message.role,
      content: message.content.slice(-4000)
    }));
}

function memoryEnabledFor(user, chatId) {
  const settings = user?.botSettings || {};
  const chatSetting = (settings.aiMemoryChatSettings || []).find(item => item.chatId === chatId);
  return chatSetting ? chatSetting.enabled === true : settings.aiMemoryEnabled === true;
}

function createAssistant({
  ConversationModel = AiConversation,
  UsageModel = AiUsage,
  chat = openRouterChat,
  responses = openRouterResponses
} = {}) {
  async function reserveUsage(user, prompt) {
    const limit = Number(process.env.OPENROUTER_DAILY_AI_REQUEST_LIMIT || 30);
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw Object.assign(new Error('Invalid AI request limit configuration.'), {
        publicMessage: 'AI request limits are misconfigured. Contact the bot owner.'
      });
    }
    const day = new Date().toISOString().slice(0, 10);
    try {
      await UsageModel.updateOne(
        { userId: user._id, day },
        { $setOnInsert: { requestCount: 0, inputCharacters: 0, costUsd: 0 } },
        { upsert: true, setDefaultsOnInsert: true }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
    const usage = await UsageModel.findOneAndUpdate(
      { userId: user._id, day, requestCount: { $lt: limit } },
      { $inc: { requestCount: 1, inputCharacters: prompt.length } },
      { new: true }
    );
    if (!usage) {
      const error = new Error('The daily AI request limit has been reached.');
      error.publicMessage = `Daily AI request limit reached (${limit}). Try again tomorrow.`;
      throw error;
    }
    return day;
  }

  async function recordCost(user, day, usage) {
    const cost = Number(usage?.cost || 0);
    if (Number.isFinite(cost) && cost > 0) {
      await UsageModel.updateOne(
        { userId: user._id, day },
        { $inc: { costUsd: cost } }
      );
    }
  }

  async function saveTurn(user, chatId, prompt, answer) {
    await ConversationModel.findOneAndUpdate(
      { userId: user._id, chatId },
      {
        $push: {
          messages: {
            $each: [
              { role: 'user', content: prompt.slice(0, MAX_STORED_CHARS) },
              { role: 'assistant', content: answer.slice(0, MAX_STORED_CHARS) }
            ],
            $slice: -MAX_HISTORY_MESSAGES
          }
        }
      },
      { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
    );
  }

  async function reply({ user, chatId, prompt, task = 'text', taskInstruction = '' }) {
    validateInput(prompt, chatId, user);
    const useMemory = memoryEnabledFor(user, chatId);
    const conversation = useMemory
      ? await getConversation(ConversationModel, user._id, chatId)
      : null;
    const day = await reserveUsage(user, prompt);
    const result = await chat({
      messages: [
        { role: 'system', content: getSystemPrompt(user, taskInstruction) },
        ...(useMemory ? historyMessages(conversation) : []),
        { role: 'user', content: prompt.trim() }
      ],
      task,
      maxTokens: 1800
    });
    const answer = typeof result?.text === 'string' ? result.text.trim() : '';
    if (!answer) {
      throw Object.assign(new Error('The AI provider returned an empty response.'), {
        publicMessage: 'The AI provider returned no response. Please try again.'
      });
    }
    await recordCost(user, day, result.usage);
    if (useMemory) await saveTurn(user, chatId, prompt.trim(), answer);
    return answer;
  }

  async function webReply({ user, chatId, prompt, kind = 'research' }) {
    validateInput(prompt, chatId, user);
    const useMemory = memoryEnabledFor(user, chatId);
    const conversation = useMemory
      ? await getConversation(ConversationModel, user._id, chatId)
      : null;
    const day = await reserveUsage(user, prompt);
    const priorContext = historyMessages(conversation)
      .map(message => `${message.role}: ${message.content}`)
      .join('\n');
    const taskInstruction = kind === 'factcheck'
      ? 'Fact-check the claim using current web sources. Distinguish verified facts from uncertainty, and include source URLs.'
      : 'Research the topic using current web sources. Summarize findings and include source URLs.';
    const result = await responses({
      input: [
        getSystemPrompt(user, taskInstruction),
        priorContext ? `Recent conversation:\n${priorContext}` : '',
        `Request: ${prompt.trim()}`
      ].filter(Boolean).join('\n\n'),
      tool: 'web_search'
    });
    const answer = typeof result?.text === 'string' ? result.text.trim() : '';
    if (!answer) {
      throw Object.assign(new Error('The web research provider returned an empty response.'), {
        publicMessage: 'The web research provider returned no response. Please try again.'
      });
    }
    await recordCost(user, day, result.usage);
    if (useMemory) await saveTurn(user, chatId, prompt.trim(), answer);
    return answer;
  }

  async function getMemory(user, chatId) {
    if (!user?._id) {
      throw Object.assign(new Error('The bot account could not be identified.'), {
        publicMessage: 'The bot account could not be identified.'
      });
    }
    return getConversation(ConversationModel, user._id, chatId);
  }

  async function clearMemory(user, chatId) {
    if (!user?._id) {
      throw Object.assign(new Error('The bot account could not be identified.'), {
        publicMessage: 'The bot account could not be identified.'
      });
    }
    await ConversationModel.deleteOne({ userId: user._id, chatId });
  }

  async function setMemoryEnabled(user, enabled, chatId) {
    if (!user || typeof user.save !== 'function') {
      throw new Error('The bot account settings could not be updated.');
    }
    if (typeof enabled !== 'boolean') throw new Error('Memory setting must be on or off.');
    if (!user.botSettings) user.botSettings = {};
    if (chatId === undefined) {
      user.botSettings.aiMemoryEnabled = enabled;
    } else {
      if (typeof chatId !== 'string' || !chatId.trim() || chatId.length > 160) {
        throw new Error('A valid WhatsApp chat is required.');
      }
      if (!Array.isArray(user.botSettings.aiMemoryChatSettings)) {
        user.botSettings.aiMemoryChatSettings = [];
      }
      const existing = user.botSettings.aiMemoryChatSettings.find(item => item.chatId === chatId);
      if (existing) existing.enabled = enabled;
      else user.botSettings.aiMemoryChatSettings.push({ chatId, enabled });
    }
    await user.save();
  }

  async function setPersonality(user, personality) {
    if (typeof personality !== 'string' || !personality.trim() || personality.length > 500) {
      throw new Error('Personality must be between 1 and 500 characters.');
    }
    if (!user || typeof user.save !== 'function') {
      throw new Error('The bot account settings could not be updated.');
    }
    if (!user.botSettings) user.botSettings = {};
    user.botSettings.customPersonality = personality.trim();
    await user.save();
  }

  return { reply, webReply, getMemory, clearMemory, setMemoryEnabled, setPersonality };
}

module.exports = {
  createAssistant,
  getSystemPrompt,
  historyMessages,
  MAX_PROMPT_CHARS,
  MAX_HISTORY_MESSAGES,
  memoryEnabledFor
};
