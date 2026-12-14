const axios = require('axios');
const fs = require('fs-extra');
const path = require('path');
const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const {
  openRouterChat,
  openRouterImage,
  openRouterVideo,
  openRouterSpeech,
  getCatalog,
  publicError
} = require('./openrouter');

const generationJobs = new Map();
const TEMP_DIR = path.join(__dirname, '..', 'temp');
fs.ensureDirSync(TEMP_DIR);

async function downloadQuotedMedia(sock, msg) {
  const context = msg.message?.extendedTextMessage?.contextInfo;
  const quoted = context?.quotedMessage;
  if (!quoted) return null;
  return downloadMediaMessage({
    key: { remoteJid: msg.key.remoteJid, id: context.stanzaId, participant: context.participant },
    message: quoted
  }, 'buffer', {}, { logger: console });
}

function imageBufferToDataUrl(buffer, mimeType = 'image/jpeg') {
  if (!buffer || buffer.length > 20 * 1024 * 1024) {
    throw new Error('Source image exceeds the 20 MB limit');
  }
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

function isProtectedContentRejection(error) {
  const providerError = error.response?.data?.error;
  const details = [
    error.message,
    error.publicMessage,
    error.response?.data?.message,
    typeof providerError === 'string' ? providerError : providerError?.message
  ];
  return details.some(detail =>
    typeof detail === 'string' && /protected[\s_-]+content/i.test(detail)
  );
}

async function sendOpenRouterImage(sock, msg, prompt, inputReferences) {
  await sock.sendMessage(msg.key.remoteJid, { text: '🎨 Generating with OpenRouter...' }, { quoted: msg });
  const result = await openRouterImage({ prompt, inputReferences });
  for (const output of result.outputs) {
    if (output.b64_json) {
      await sock.sendMessage(msg.key.remoteJid, {
        image: Buffer.from(output.b64_json, 'base64'),
        caption: `🎨 *WIZ AI PRO Image*\n${prompt}`
      }, { quoted: msg });
    } else if (output.url) {
      const downloaded = await axios.get(output.url, {
        responseType: 'arraybuffer',
        timeout: 180000,
        maxContentLength: 30 * 1024 * 1024
      });
      await sock.sendMessage(msg.key.remoteJid, {
        image: Buffer.from(downloaded.data),
        caption: `🎨 *WIZ AI PRO Image*\n${prompt}`
      }, { quoted: msg });
    }
  }
  if (!result.outputs.length) throw new Error('OpenRouter returned no image output');
  return null;
}

function registerMediaAICommands({ commands, registerCommand }) {
  registerCommand('imagine', async (sock, msg, args) => {
    const prompt = args.join(' ').trim();
    if (!prompt) return '❌ Usage: .imagine <prompt>';
    try {
      return await sendOpenRouterImage(sock, msg, prompt);
    } catch (error) {
      return `❌ ${error.publicMessage || error.message || 'OpenRouter image generation failed.'}`;
    }
  }, { category: 'ai' });

  registerCommand('animate', async (sock, msg, args) => {
    const prompt = args.join(' ').trim();
    if (!prompt) return '❌ Usage: .animate <prompt> or reply to an image with .animate <description>';
    await sock.sendMessage(msg.key.remoteJid, { text: '🎬 Starting OpenRouter video generation...' }, { quoted: msg });
    const jobId = `anim_${Date.now()}`;
    generationJobs.set(jobId, { status: 'processing', startedAt: Date.now() });
    try {
      const quotedBuffer = await downloadQuotedMedia(sock, msg);
      const frameImages = quotedBuffer ? [{
        type: 'image_url',
        image_url: { url: imageBufferToDataUrl(quotedBuffer) },
        frame_type: 'first_frame'
      }] : undefined;
      const result = await openRouterVideo({
        prompt,
        frameImages,
        duration: Number(process.env.OPENROUTER_VIDEO_DURATION || 5)
      });
      await sock.sendMessage(msg.key.remoteJid, {
        video: result.buffer,
        caption: `🎬 *OpenRouter Animation Complete*\n${prompt}`
      }, { quoted: msg });
      generationJobs.set(jobId, { status: 'completed', jobId: result.jobId, completedAt: Date.now(), usage: result.usage });
      return null;
    } catch (error) {
      const protectedContent = isProtectedContentRejection(error);
      generationJobs.set(jobId, {
        status: 'failed',
        error: protectedContent ? 'protected_content_moderation' : error.message,
        completedAt: Date.now()
      });
      if (protectedContent) {
        return '❌ The video provider blocked this request under its protected-content safeguards. I can’t override that restriction. Try an original concept without protected characters, brands, or clips.';
      }
      return `❌ ${error.publicMessage || error.message || 'OpenRouter video generation failed.'}`;
    }
  }, { category: 'media' });

  registerCommand('ocr', async (sock, msg, args) => {
    const buffer = await downloadQuotedMedia(sock, msg);
    if (!buffer) return '❌ Reply to an image and use .ocr';
    if (buffer.length > 20 * 1024 * 1024) return '❌ Image exceeds the 20 MB limit';
    try {
      await sock.sendMessage(msg.key.remoteJid, { text: '🔍 Reading image with OpenRouter vision...' }, { quoted: msg });
      const language = args.join(' ').trim();
      const result = await openRouterChat({
        task: 'vision',
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: `Extract all readable text exactly. Respond only with the text. ${language ? `Language hint: ${language}` : ''}` },
            { type: 'image_url', image_url: { url: imageBufferToDataUrl(buffer) } }
          ]
        }],
        maxTokens: 1500
      });
      if (!result.text || /^no text|cannot|unable/i.test(result.text)) return '❌ No readable text was found in the image.';
      return `📝 *OCR Result:*\n\n${result.text}`;
    } catch (error) {
      return `❌ ${error.publicMessage || error.message || 'OpenRouter OCR unavailable.'}`;
    }
  }, { category: 'ai' });

  registerCommand('describe', async (sock, msg, args = []) => {
    const buffer = await downloadQuotedMedia(sock, msg);
    if (!buffer) return '❌ Reply to an image and use .describe';
    try {
      const instruction = args.join(' ').trim() || 'Describe this image accurately and concisely.';
      const result = await openRouterChat({
        task: 'vision',
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: instruction },
            { type: 'image_url', image_url: { url: imageBufferToDataUrl(buffer) } }
          ]
        }],
        maxTokens: 500
      });
      return `🖼️ *Image description:*\n\n${result.text}`;
    } catch (error) {
      return `❌ ${error.publicMessage || error.message || 'OpenRouter image understanding is unavailable.'}`;
    }
  }, { category: 'ai' });

  registerCommand('caption', async (sock, msg) => commands.describe.handler(sock, msg, [], {}), { category: 'ai' });

  registerCommand('enhance', async (sock, msg, args) => {
    const buffer = await downloadQuotedMedia(sock, msg);
    if (!buffer) return '❌ Reply to an image and use .enhance';
    try {
      return await sendOpenRouterImage(
        sock,
        msg,
        args.join(' ').trim() || 'Enhance this image, improve clarity and details, preserve the subject',
        [{ type: 'image_url', image_url: { url: imageBufferToDataUrl(buffer) } }]
      );
    } catch (error) {
      return `❌ ${error.publicMessage || error.message || 'OpenRouter image enhancement unavailable.'}`;
    }
  }, { category: 'media' });

  registerCommand('upscale', async (sock, msg, args) => {
    const buffer = await downloadQuotedMedia(sock, msg);
    if (!buffer) return '❌ Reply to an image and use .upscale';
    try {
      return await sendOpenRouterImage(
        sock,
        msg,
        args.join(' ').trim() || 'Upscale this image, preserve details and increase resolution',
        [{ type: 'image_url', image_url: { url: imageBufferToDataUrl(buffer) } }]
      );
    } catch (error) {
      return `❌ ${error.publicMessage || error.message || 'OpenRouter image upscaling unavailable.'}`;
    }
  }, { category: 'media' });

  registerCommand('removebg', async (sock, msg, args) => {
    const buffer = await downloadQuotedMedia(sock, msg);
    if (!buffer) return '❌ Reply to an image and use .removebg';
    try {
      return await sendOpenRouterImage(
        sock,
        msg,
        'Remove the background completely and return only the main subject on a transparent background',
        [{ type: 'image_url', image_url: { url: imageBufferToDataUrl(buffer) } }]
      );
    } catch (error) {
      return `❌ ${error.publicMessage || error.message || 'OpenRouter background removal unavailable.'}`;
    }
  }, { category: 'media' });

  registerCommand('tts', async (sock, msg, args) => {
    const text = args.join(' ').trim();
    if (!text) return '❌ Usage: .tts <text>';
    if (text.length > 1000) return '❌ TTS text is limited to 1000 characters.';
    try {
      const result = await openRouterSpeech({ input: text, responseFormat: 'mp3' });
      const formats = {
        mp3: { mimetype: 'audio/mpeg', extension: 'mp3' },
        wav: { mimetype: 'audio/wav', extension: 'wav' },
        pcm: { mimetype: 'audio/pcm', extension: 'pcm' }
      };
      const output = formats[result.responseFormat] || formats.mp3;
      await sock.sendMessage(msg.key.remoteJid, {
        audio: result.buffer,
        mimetype: output.mimetype,
        fileName: `speech.${output.extension}`
      }, { quoted: msg });
      return null;
    } catch (error) {
      const message = error.publicMessage ||
        (error.response ? publicError(error) : error.message) ||
        'OpenRouter text-to-speech unavailable.';
      return `❌ ${message}`;
    }
  }, { category: 'utility' });
}

module.exports = { registerMediaAICommands, generationJobs, downloadQuotedMedia };
