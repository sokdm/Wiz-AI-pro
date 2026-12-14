const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { openRouterSpeech, chooseSpeechModel } = require('../services/openrouter');
const { registerMediaAICommands } = require('../services/media-ai');

const speechModels = [
  {
    id: 'speech/voice-unknown',
    output_modalities: [{
      type: 'speech',
      supported_parameters: {
        voice: { type: 'unknown' },
        response_format: { type: 'enum', values: ['mp3'] }
      }
    }]
  },
  {
    id: 'speech/voice-enum',
    output_modalities: [{
      type: 'speech',
      supported_parameters: {
        voice: { type: 'enum', values: ['en_default'] },
        response_format: { type: 'enum', values: ['mp3', 'pcm'] }
      }
    }]
  }
];

test('TTS model selection prefers a voice-compatible model supporting MP3', () => {
  assert.equal(chooseSpeechModel(speechModels).id, 'speech/voice-enum');
});

test('TTS sends generated MP3 as an audio attachment, not an invalid MP3 voice note', async () => {
  const originalGet = axios.get;
  const originalPost = axios.post;
  const originalApiKey = process.env.OPENROUTER_API_KEY;
  const originalTtsModel = process.env.OPENROUTER_TTS_MODEL;
  const requests = [];
  const messages = [];

  process.env.OPENROUTER_API_KEY = 'test-key';
  delete process.env.OPENROUTER_TTS_MODEL;
  axios.get = async () => ({ data: { data: speechModels } });
  axios.post = async (url, payload, options) => {
    requests.push({ url, payload, options });
    return {
      data: Buffer.alloc(256, 1),
      headers: { 'x-generation-id': 'test-generation' }
    };
  };

  try {
    const registry = {};
    registerMediaAICommands({
      commands: registry,
      registerCommand(name, handler, options) {
        registry[name] = { handler, ...options };
      }
    });

    const msg = { key: { remoteJid: 'person@s.whatsapp.net', id: 'tts-1' } };
    const result = await registry.tts.handler({
      async sendMessage(jid, content, options) {
        messages.push({ jid, content, options });
      }
    }, msg, ['Hello', 'there']);

    assert.equal(result, null);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/audio/speech');
    assert.equal(requests[0].payload.model, 'speech/voice-enum');
    assert.equal(requests[0].payload.voice, 'en_default');
    assert.equal(requests[0].payload.input, 'Hello there');
    assert.equal(messages.length, 1);
    assert.equal(messages[0].content.mimetype, 'audio/mpeg');
    assert.equal(messages[0].content.fileName, 'speech.mp3');
    assert.equal(messages[0].content.ptt, undefined);
    assert.deepEqual(messages[0].content.audio, Buffer.alloc(256, 1));
  } finally {
    axios.get = originalGet;
    axios.post = originalPost;
    if (originalApiKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalApiKey;
    if (originalTtsModel === undefined) delete process.env.OPENROUTER_TTS_MODEL;
    else process.env.OPENROUTER_TTS_MODEL = originalTtsModel;
  }
});
