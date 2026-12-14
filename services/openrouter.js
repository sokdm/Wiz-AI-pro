const axios = require('axios');

const FALLBACK_MODELS = (process.env.OPENROUTER_FALLBACK_MODELS || '')
  .split(',')
  .map(model => model.trim())
  .filter(Boolean);

const catalogCache = new Map();
const generationCounters = new Map();

function apiOrigin() {
  const origin = process.env.OPENROUTER_API_ORIGIN || 'https://openrouter.ai';
  if (!['https://openrouter.ai', 'https://eu.openrouter.ai', 'https://us.openrouter.ai'].includes(origin)) {
    throw new Error('Invalid OPENROUTER_API_ORIGIN');
  }
  return origin.replace(/\/$/, '');
}

function apiHeaders(extra = {}) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    const error = new Error('OPENROUTER_API_KEY is not configured');
    error.publicMessage = 'AI is not configured. Add OPENROUTER_API_KEY to the environment.';
    throw error;
  }
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': process.env.OPENROUTER_SITE_URL || '',
    'X-Title': process.env.OPENROUTER_APP_NAME || 'WIZ AI PRO',
    ...extra
  };
}

async function getCatalog(path, cacheKey = path) {
  const cached = catalogCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.data;
  const response = await axios.get(`${apiOrigin()}${path}`, {
    headers: apiHeaders(),
    timeout: Number(process.env.OPENROUTER_CATALOG_TIMEOUT_MS || 30000)
  });
  const data = response.data?.data || response.data || [];
  catalogCache.set(cacheKey, { at: Date.now(), data });
  return data;
}

function modality(model, field, modalityName) {
  const values = model?.[field] || model?.architecture?.[field] || [];
  return values.some(value =>
    typeof value === 'string'
      ? value === modalityName
      : value?.type === modalityName
  );
}

function speechParameters(model) {
  const speechOutput = model?.output_modalities?.find(item =>
    (typeof item === 'string' ? item : item?.type) === 'speech'
  );
  return speechOutput?.supported_parameters || {};
}

function chooseSpeechModel(models, responseFormat = 'mp3') {
  const speechModels = models.filter(model => modality(model, 'output_modalities', 'speech'));
  const supportsFormat = model => {
    const formats = speechParameters(model).response_format?.values;
    return !Array.isArray(formats) || formats.includes(responseFormat);
  };
  const hasListedVoice = model => {
    const voice = speechParameters(model).voice;
    return voice?.type === 'enum' && Array.isArray(voice.values) && voice.values.length > 0;
  };

  return speechModels.find(model => supportsFormat(model) && hasListedVoice(model)) ||
    speechModels.find(supportsFormat) ||
    speechModels[0];
}

async function listGeneralModels(outputModality) {
  const suffix = outputModality ? `?output_modalities=${encodeURIComponent(outputModality)}` : '';
  return getCatalog(`/api/v1/models${suffix}`, `general:${outputModality || 'text'}`);
}

async function selectModel(task) {
  if (task === 'text' && process.env.OPENROUTER_MODEL) return process.env.OPENROUTER_MODEL;
  if (task === 'vision' && process.env.OPENROUTER_VISION_MODEL) return process.env.OPENROUTER_VISION_MODEL;
  if (task === 'code' && process.env.OPENROUTER_CODE_MODEL) return process.env.OPENROUTER_CODE_MODEL;
  if (task === 'image' && process.env.OPENROUTER_IMAGE_MODEL) return process.env.OPENROUTER_IMAGE_MODEL;
  if (task === 'video' && process.env.OPENROUTER_VIDEO_MODEL) return process.env.OPENROUTER_VIDEO_MODEL;
  if (task === 'tts' && process.env.OPENROUTER_TTS_MODEL) return process.env.OPENROUTER_TTS_MODEL;

  if (task === 'image') {
    const models = await getCatalog('/api/v1/images/models', 'images');
    return models.find(model => modality(model, 'output_modalities', 'image'))?.id;
  }
  if (task === 'video') {
    const models = await getCatalog('/api/v1/videos/models', 'videos');
    return models.find(model =>
      modality(model, 'output_modalities', 'video') ||
      modality(model, 'output_modalities', 'video')
    )?.id;
  }
  if (task === 'tts') {
    const models = await getCatalog('/api/v1/audio/speech/models', 'tts');
    return chooseSpeechModel(models)?.id;
  }
  if (task === 'vision') {
    const models = await listGeneralModels();
    return models.find(model =>
      modality(model, 'input_modalities', 'image') &&
      modality(model, 'output_modalities', 'text')
    )?.id;
  }
  if (task === 'code') {
    const models = await listGeneralModels();
    return process.env.OPENROUTER_CODE_MODEL ||
      models[0]?.id ||
      process.env.OPENROUTER_MODEL ||
      'openrouter/auto';
  }
  const models = await listGeneralModels();
  return models.find(model => modality(model, 'output_modalities', 'text'))?.id ||
    process.env.OPENROUTER_MODEL || 'openrouter/auto';
}

function chooseModel(task = 'text') {
  return process.env[task === 'vision' ? 'OPENROUTER_VISION_MODEL' :
    task === 'code' ? 'OPENROUTER_CODE_MODEL' :
      'OPENROUTER_MODEL'] || 'openrouter/auto';
}

function isRetryableError(error) {
  const status = error.response?.status;
  return status === 429 || status === 408 || status === 502 || status === 503 || status === 504 ||
    error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT';
}

function publicError(error) {
  const status = error.response?.status;
  let responseData = error.response?.data;
  if (Buffer.isBuffer(responseData) || responseData instanceof Uint8Array) {
    try {
      responseData = JSON.parse(Buffer.from(responseData).toString('utf8'));
    } catch {
      responseData = null;
    }
  } else if (typeof responseData === 'string') {
    try {
      responseData = JSON.parse(responseData);
    } catch {
      responseData = null;
    }
  }
  const providerMessage = responseData?.error?.message ||
    (typeof responseData?.error === 'string' ? responseData.error : undefined);
  if (status === 401) return 'AI provider authentication failed. Check OPENROUTER_API_KEY.';
  if (status === 402) return 'The AI provider has insufficient credits.';
  if (status === 429) return 'The AI provider is temporarily rate-limited. Please try again.';
  if (status === 404) return 'The configured AI model is unavailable.';
  if (status === 400 && providerMessage) return `OpenRouter rejected the request: ${providerMessage}`;
  if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') return 'The AI provider timed out.';
  if (providerMessage) return `AI provider error: ${providerMessage}`;
  return 'AI service is temporarily unavailable.';
}

async function openRouterChat({
  messages,
  task = 'text',
  model,
  maxTokens = 1000,
  temperature = 0.7,
  timeout = Number(process.env.OPENROUTER_TIMEOUT_MS || 60000),
  web = false,
  fetchUrl
}) {
  const models = [...new Set([
    model || await selectModel(task),
    ...FALLBACK_MODELS
  ].filter(Boolean))];

  for (const candidate of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const payload = {
          model: candidate,
          messages,
          max_tokens: maxTokens,
          temperature
        };
        if (web || fetchUrl) {
          payload.plugins = [{ id: 'web', mode: 'turbo', max_results: 5 }];
        }
        const response = await axios.post(
          `${apiOrigin()}/api/v1/chat/completions`,
          payload,
          { timeout, headers: apiHeaders() }
        );

        const text = response.data?.choices?.[0]?.message?.content;
        if (typeof text !== 'string' || !text.trim()) {
          throw new Error('OpenRouter returned an empty or malformed response');
        }
        return { text: text.trim(), model: candidate, usage: response.data?.usage };
      } catch (error) {
        if (attempt < 2 && isRetryableError(error)) {
          await new Promise(resolve => setTimeout(resolve, 500 * attempt));
          continue;
        }
        if (candidate !== models[models.length - 1]) break;
        console.error(`[OpenRouter] model=${candidate} status=${error.response?.status || 'none'} error=${error.code || 'provider_error'}`);
        error.publicMessage = publicError(error);
        throw error;
      }
    }
  }
  const error = new Error('No OpenRouter model could complete the request');
  error.publicMessage = 'AI service is temporarily unavailable.';
  throw error;
}

async function openRouterResponses({ input, tool = 'web_search', model, timeout = 60000 }) {
  const tools = [{ type: tool === 'web_fetch'
    ? 'openrouter:web_fetch'
    : 'openrouter:web_search' }];
  const response = await axios.post(
    `${apiOrigin()}/api/v1/responses`,
    {
      model: model || await selectModel('text'),
      input,
      tools
    },
    { timeout, headers: apiHeaders() }
  );
  const message = [...(response.data?.output || [])].reverse().find(item => item.type === 'message');
  const text = message?.content?.find(part => part.type === 'output_text')?.text;
  if (!text) throw new Error('OpenRouter returned no live web response');
  return { text, usage: response.data?.usage };
}

function checkGenerationLimit(kind) {
  const limit = Number(process.env.OPENROUTER_DAILY_GENERATION_LIMIT || 20);
  const now = new Date();
  const key = `${kind}:${now.toISOString().slice(0, 10)}`;
  const count = generationCounters.get(key) || 0;
  if (count >= limit) {
    const error = new Error('Daily OpenRouter generation limit reached');
    error.publicMessage = `Daily generation limit reached (${limit}). Try again tomorrow or increase OPENROUTER_DAILY_GENERATION_LIMIT.`;
    throw error;
  }
  const costKey = `${kind}-cost:${now.toISOString().slice(0, 10)}`;
  const spent = generationCounters.get(costKey) || 0;
  const maxCost = Number(process.env.OPENROUTER_MAX_DAILY_GENERATION_COST_USD || 0);
  if (maxCost && spent >= maxCost) {
    const error = new Error('OpenRouter daily generation cost limit reached');
    error.publicMessage = `Daily generation cost limit reached ($${maxCost}).`;
    throw error;
  }
  generationCounters.set(key, count + 1);
}

function recordGenerationCost(kind, usage) {
  const cost = Number(usage?.cost || 0);
  if (!cost) return;
  const maxCost = Number(process.env.OPENROUTER_MAX_DAILY_GENERATION_COST_USD || 0);
  if (!maxCost) return;
  const now = new Date();
  const key = `${kind}-cost:${now.toISOString().slice(0, 10)}`;
  const spent = (generationCounters.get(key) || 0) + cost;
  if (spent > maxCost) {
    const error = new Error('OpenRouter daily generation cost limit reached');
    error.publicMessage = `Daily generation cost limit reached ($${maxCost}).`;
    throw error;
  }
  generationCounters.set(key, spent);
}

async function openRouterImage({ prompt, inputReferences, model, aspectRatio, resolution, timeout = 180000 }) {
  checkGenerationLimit('image');
  let chosenModel = model || await selectModel('image');
  if (inputReferences?.length) {
    const models = await getCatalog('/api/v1/images/models', 'images');
    const editable = models.find(item =>
      (item.input_modalities || item.architecture?.input_modalities || [])
        .some(value => typeof value === 'string' ? value === 'image' : value?.type === 'image')
    );
    if (editable) chosenModel = editable.id;
  }
  if (!chosenModel) throw new Error('No OpenRouter image-generation model is currently available');
  const payload = { model: chosenModel, prompt, response_format: 'url' };
  if (inputReferences?.length) payload.input_references = inputReferences;
  if (aspectRatio) payload.aspect_ratio = aspectRatio;
  if (resolution) payload.resolution = resolution;

  const response = await axios.post(`${apiOrigin()}/api/v1/images`, payload, {
    timeout,
    headers: apiHeaders(),
    maxContentLength: 30 * 1024 * 1024
  });
  const outputs = response.data?.data || [];
  if (!outputs.length) throw new Error('OpenRouter returned no generated image');
  recordGenerationCost('image', response.data?.usage);
  return { outputs, usage: response.data?.usage, model: chosenModel };
}

async function openRouterVideo({ prompt, frameImages, inputReferences, model, duration, resolution, aspectRatio, timeout = 300000 }) {
  checkGenerationLimit('video');
  let chosenModel = model || await selectModel('video');
  if (frameImages?.length) {
    const models = await getCatalog('/api/v1/videos/models', 'videos');
    const imageToVideo = models.find(item =>
      (item.input_modalities || item.required_input_modalities || [])
        .some(value => typeof value === 'string'
          ? value === 'image'
          : value?.type === 'image')
    );
    if (imageToVideo) chosenModel = imageToVideo.id;
  }
  if (!chosenModel) throw new Error('No OpenRouter video-generation model is currently available');
  const payload = { model: chosenModel, prompt };
  if (frameImages?.length) payload.frame_images = frameImages;
  if (inputReferences?.length) payload.input_references = inputReferences;
  if (duration) payload.duration = duration;
  if (resolution) payload.resolution = resolution;
  if (aspectRatio) payload.aspect_ratio = aspectRatio;

  const submitted = await axios.post(`${apiOrigin()}/api/v1/videos`, payload, {
    timeout: 30000,
    headers: apiHeaders()
  });
  if (!submitted.data?.id || !submitted.data?.polling_url) {
    throw new Error('OpenRouter did not create a valid video job');
  }
  const pollingUrl = submitted.data.polling_url;
  if (!pollingUrl.startsWith(`${apiOrigin()}/api/v1/videos/`)) {
    throw new Error('OpenRouter returned an invalid video polling URL');
  }

  const started = Date.now();
  let status = submitted.data;
  while (['pending', 'in_progress', 'processing', 'queued'].includes(status.status)) {
    if (Date.now() - started > timeout) throw new Error('Video generation timed out');
    await new Promise(resolve => setTimeout(resolve, 15000));
    const poll = await axios.get(pollingUrl, {
      timeout: 30000,
      headers: apiHeaders()
    });
    status = poll.data;
  }
  if (['failed', 'cancelled', 'expired'].includes(status.status)) {
    throw new Error(status.error || `Video generation ${status.status}`);
  }
  if (status.status !== 'completed') throw new Error('Video generation returned an unknown status');
  const contentUrl = status.unsigned_urls?.[0];
  if (!contentUrl || !contentUrl.startsWith(`${apiOrigin()}/api/v1/videos/`)) {
    throw new Error('OpenRouter returned no valid video output');
  }
  const download = await axios.get(contentUrl, {
    timeout: 180000,
    responseType: 'arraybuffer',
    headers: apiHeaders(),
    maxContentLength: 100 * 1024 * 1024
  });
  recordGenerationCost('video', status.usage);
  return { buffer: Buffer.from(download.data), usage: status.usage, model: chosenModel, jobId: status.id };
}

async function openRouterSpeech({ input, model, voice, responseFormat = 'mp3', instructions, timeout = 120000 }) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('TTS input must be non-empty text');
  let chosenModel = model || process.env.OPENROUTER_TTS_MODEL;
  const models = await getCatalog('/api/v1/audio/speech/models', 'tts');
  const modelInfo = chosenModel
    ? models.find(item => item.id === chosenModel)
    : chooseSpeechModel(models, responseFormat);
  chosenModel = chosenModel || modelInfo?.id;
  if (!chosenModel) throw new Error('No OpenRouter text-to-speech model is currently available');

  const parameters = speechParameters(modelInfo);
  const supportedFormats = parameters.response_format?.values;
  if (Array.isArray(supportedFormats) && !supportedFormats.includes(responseFormat)) {
    throw new Error(`TTS model ${chosenModel} does not support ${responseFormat} output`);
  }
  const voices = parameters.voice?.type === 'enum' ? parameters.voice.values : null;
  if (!voice && voices?.length) voice = voices[0];
  if (voice && voices?.length && !voices.includes(voice)) {
    throw new Error(`Voice is not supported by TTS model ${chosenModel}`);
  }

  const payload = { model: chosenModel, input, response_format: responseFormat };
  if (voice) payload.voice = voice;
  if (instructions) payload.instructions = instructions;
  checkGenerationLimit('speech');
  let response;
  try {
    response = await axios.post(`${apiOrigin()}/api/v1/audio/speech`, payload, {
      timeout,
      headers: apiHeaders(),
      responseType: 'arraybuffer',
      maxContentLength: 32 * 1024 * 1024
    });
  } catch (error) {
    if (!error.publicMessage) error.publicMessage = publicError(error);
    throw error;
  }
  if (!response.data || response.data.length < 100) throw new Error('OpenRouter returned empty audio');
  return {
    buffer: Buffer.from(response.data),
    generationId: response.headers['x-generation-id'],
    model: chosenModel,
    responseFormat
  };
}

module.exports = {
  openRouterChat,
  openRouterResponses,
  openRouterImage,
  openRouterVideo,
  openRouterSpeech,
  getCatalog,
  selectModel,
  chooseSpeechModel,
  chooseModel,
  publicError
};
