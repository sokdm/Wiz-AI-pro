const test = require('node:test');
const assert = require('node:assert/strict');
const { createAssistant, memoryEnabledFor } = require('../services/ai-assistant');
const aiAssistantPlugin = require('../plugins/ai-assistant');
const { chatIdFor } = aiAssistantPlugin;

function createConversationStore() {
  const records = new Map();
  const keyFor = ({ userId, chatId }) => `${userId}:${chatId}`;
  return {
    records,
    findOne(query) {
      return { lean: async () => records.get(keyFor(query)) || null };
    },
    async findOneAndUpdate(query, update) {
      const key = keyFor(query);
      const record = records.get(key) || { messages: [] };
      record.messages.push(...update.$push.messages.$each);
      record.messages = record.messages.slice(update.$push.messages.$slice);
      records.set(key, record);
      return record;
    },
    async deleteOne(query) {
      return { deletedCount: records.delete(keyFor(query)) ? 1 : 0 };
    }
  };
}

function createUsageStore() {
  const records = new Map();
  const keyFor = ({ userId, day }) => `${userId}:${day}`;
  return {
    records,
    async updateOne(query, update) {
      const key = keyFor(query);
      const record = records.get(key);
      if (!record && update.$setOnInsert) {
        records.set(key, {
          ...query,
          requestCount: 0,
          inputCharacters: 0,
          costUsd: 0
        });
      } else if (record && update.$inc) {
        for (const [field, amount] of Object.entries(update.$inc)) {
          record[field] = (record[field] || 0) + amount;
        }
      }
    },
    async findOneAndUpdate(query, update) {
      const record = records.get(keyFor(query));
      if (!record || record.requestCount >= query.requestCount.$lt) return null;
      for (const [field, amount] of Object.entries(update.$inc)) {
        record[field] = (record[field] || 0) + amount;
      }
      return record;
    }
  };
}

test('assistant does not read or save conversation history while memory is off', async () => {
  const store = createConversationStore();
  const usage = createUsageStore();
  let capturedMessages;
  const assistant = createAssistant({
    ConversationModel: store,
    UsageModel: usage,
    chat: async request => {
      capturedMessages = request.messages;
      return { text: 'A response' };
    }
  });

  test('group conversation threads are isolated by participant', () => {
    const first = chatIdFor({
      key: { remoteJid: 'group@g.us', participant: 'first@s.whatsapp.net' }
    });
    const second = chatIdFor({
      key: { remoteJid: 'group@g.us', participant: 'second@s.whatsapp.net' }
    });

    assert.notEqual(first, second);
    assert.throws(() => chatIdFor({ key: { remoteJid: 'group@g.us' } }));
  });
  const user = { _id: 'account-1', botSettings: { aiMemoryEnabled: false } };

  const answer = await assistant.reply({
    user,
    chatId: 'chat-1',
    prompt: 'Hello'
  });

  assert.equal(answer, 'A response');
  assert.equal(capturedMessages.length, 2);
  assert.equal(store.records.size, 0);
});

test('assistant retains bounded user and assistant turns when memory is enabled', async () => {
  const store = createConversationStore();
  const usage = createUsageStore();
  const requests = [];
  const assistant = createAssistant({
    ConversationModel: store,
    UsageModel: usage,
    chat: async request => {
      requests.push(request);
      return { text: `Answer ${requests.length}` };
    }
  });
  const user = { _id: 'account-1', botSettings: { aiMemoryEnabled: true } };

  for (let turn = 1; turn <= 8; turn += 1) {
    await assistant.reply({ user, chatId: 'chat-1', prompt: `Question ${turn}` });
  }

  assert.equal(requests[7].messages.length, 14);
  assert.deepEqual(requests[7].messages.slice(1, 3).map(message => message.content), [
    'Question 2',
    'Answer 2'
  ]);
  const savedMessages = store.records.get('account-1:chat-1').messages;
  assert.equal(savedMessages.length, 12);
  assert.equal(savedMessages[0].content, 'Question 3');
  assert.equal(savedMessages.at(-1).content, 'Answer 8');
});

test('memory opt-in is scoped to the current private or participant chat', async () => {
  const store = createConversationStore();
  const usage = createUsageStore();
  const assistant = createAssistant({
    ConversationModel: store,
    UsageModel: usage,
    chat: async () => ({ text: 'A response' })
  });
  const user = {
    _id: 'account-1',
    botSettings: { aiMemoryEnabled: false, aiMemoryChatSettings: [] },
    async save() {}
  };

  await assistant.setMemoryEnabled(user, true, 'private@s.whatsapp.net');
  assert.equal(memoryEnabledFor(user, 'private@s.whatsapp.net'), true);
  assert.equal(memoryEnabledFor(user, 'another-private@s.whatsapp.net'), false);

  await assistant.reply({
    user,
    chatId: 'private@s.whatsapp.net',
    prompt: 'Remember this'
  });
  await assistant.reply({
    user,
    chatId: 'another-private@s.whatsapp.net',
    prompt: 'Do not save this'
  });

  assert.equal(store.records.has('account-1:private@s.whatsapp.net'), true);
  assert.equal(store.records.has('account-1:another-private@s.whatsapp.net'), false);

  await assistant.setMemoryEnabled(user, false, 'private@s.whatsapp.net');
  assert.equal(memoryEnabledFor(user, 'private@s.whatsapp.net'), false);
});

test('memory controls are user-accessible and change only the invoking chat', async () => {
  const registered = {};
  aiAssistantPlugin.register({
    registerCommand(name, handler, options) {
      registered[name] = { handler, ...options };
    }
  });

  for (const name of ['memory', 'mymemory', 'clearchat']) {
    assert.equal(registered[name].ownerOnly, undefined);
  }
  assert.equal(registered.setpersonality.ownerOnly, true);

  const user = {
    _id: 'account-1',
    botSettings: { aiMemoryEnabled: false, aiMemoryChatSettings: [] },
    async save() {}
  };
  const response = await registered.memory.handler(
    null,
    { key: { remoteJid: 'person@s.whatsapp.net' } },
    ['on'],
    user
  );

  assert.match(response, /on for this chat/i);
  assert.deepEqual(user.botSettings.aiMemoryChatSettings, [
    { chatId: 'person@s.whatsapp.net', enabled: true }
  ]);
});

test('web research uses the OpenRouter search tool and persists successful turns', async () => {
  const store = createConversationStore();
  const usage = createUsageStore();
  let request;
  const assistant = createAssistant({
    ConversationModel: store,
    UsageModel: usage,
    responses: async input => {
      request = input;
      return { text: 'Finding with source: https://example.com' };
    }
  });
  const user = { _id: 'account-1', botSettings: { aiMemoryEnabled: true } };

  const answer = await assistant.webReply({
    user,
    chatId: 'chat-1',
    prompt: 'Recent topic',
    kind: 'research'
  });

  assert.match(request.input, /source URLs/);
  assert.equal(request.tool, 'web_search');
  assert.match(answer, /https:\/\/example\.com/);
  assert.equal(store.records.get('account-1:chat-1').messages.length, 2);
});

test('assistant enforces the daily request cap and records provider cost', async () => {
  const previousLimit = process.env.OPENROUTER_DAILY_AI_REQUEST_LIMIT;
  process.env.OPENROUTER_DAILY_AI_REQUEST_LIMIT = '1';
  try {
    const usage = createUsageStore();
    const assistant = createAssistant({
      ConversationModel: createConversationStore(),
      UsageModel: usage,
      chat: async () => ({ text: 'A response', usage: { cost: 0.02 } })
    });
    const user = { _id: 'account-1', botSettings: { aiMemoryEnabled: false } };

    await assistant.reply({ user, chatId: 'chat-1', prompt: 'First request' });
    await assert.rejects(
      assistant.reply({ user, chatId: 'chat-1', prompt: 'Second request' }),
      /daily AI request limit/
    );
    const record = [...usage.records.values()][0];
    assert.equal(record.requestCount, 1);
    assert.equal(record.costUsd, 0.02);
  } finally {
    if (previousLimit === undefined) delete process.env.OPENROUTER_DAILY_AI_REQUEST_LIMIT;
    else process.env.OPENROUTER_DAILY_AI_REQUEST_LIMIT = previousLimit;
  }
});
