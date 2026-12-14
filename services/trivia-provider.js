const axios = require('axios');
const crypto = require('crypto');

const CATEGORIES = Object.freeze({
  'General Knowledge': 9,
  'Entertainment': 11,
  'Science': 17,
  'Technology': 18,
  'Sports': 21,
  'Geography': 22,
  'History': 23,
  'Mathematics': 19
});

function decodeBase64(value) {
  return Buffer.from(value, 'base64').toString('utf8');
}

function decodeEntities(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|#039);/gi, (entity, code) => {
    const key = code.toLowerCase();
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#039': "'" };
    if (Object.prototype.hasOwnProperty.call(named, key)) return named[key];
    const numeric = key.startsWith('#x')
      ? parseInt(key.slice(2), 16)
      : parseInt(key.slice(1), 10);
    if (!Number.isInteger(numeric) || numeric < 0 || numeric > 0x10ffff) return entity;
    try {
      return String.fromCodePoint(numeric);
    } catch {
      return entity;
    }
  });
}

function parseQuestion(encoded) {
  if (!encoded || typeof encoded.question !== 'string' || typeof encoded.correct_answer !== 'string') {
    throw new Error('Trivia provider returned an invalid question.');
  }
  const question = decodeEntities(decodeBase64(encoded.question)).trim();
  const correct = decodeEntities(decodeBase64(encoded.correct_answer)).trim();
  const incorrect = Array.isArray(encoded.incorrect_answers)
    ? encoded.incorrect_answers.map(answer => decodeEntities(decodeBase64(answer)).trim())
    : [];
  const options = [...incorrect, correct];
  if (!question || !correct || options.length !== 4 || options.some(option => !option)) {
    throw new Error('Trivia provider returned an incomplete question.');
  }
  for (let index = options.length - 1; index > 0; index--) {
    const swapIndex = crypto.randomInt(index + 1);
    [options[index], options[swapIndex]] = [options[swapIndex], options[index]];
  }
  if (new Set(options).size !== 4) {
    throw new Error('Trivia provider returned duplicate answer choices.');
  }
  return { question, options, correctIndex: options.indexOf(correct) };
}

async function fetchTriviaQuestions(settings, client = axios) {
  const categoryId = CATEGORIES[settings.category];
  const amount = Number(settings.questionCount);
  const difficulty = settings.difficulty;
  if (!categoryId || !Number.isInteger(amount) || amount < 5 || amount > 15 ||
      !['easy', 'medium', 'hard'].includes(difficulty)) {
    throw new Error('Invalid trivia settings.');
  }

  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await client.get('https://opentdb.com/api.php', {
        params: { amount, category: categoryId, difficulty, type: 'multiple', encode: 'base64' },
        timeout: 12000
      });
    } catch (error) {
      const status = error.response?.status;
      const retryable = ['ECONNABORTED', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED'].includes(error.code) ||
        status === 429 || status >= 500;
      if (attempt === 0 && retryable) {
        await new Promise(resolve => setTimeout(resolve, 300));
        continue;
      }
      const reason = error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT'
        ? 'timed out'
        : 'is unavailable';
      throw new Error(`Open Trivia Database ${reason}. Please try again later.`);
    }

    if (response.data?.response_code !== 5 || attempt > 0) break;
    await new Promise(resolve => setTimeout(resolve, 300));
  }

  if (response.data?.response_code !== 0 || !Array.isArray(response.data.results)) {
    const providerErrors = {
      1: 'The selected category and difficulty do not have enough questions.',
      2: 'The trivia provider rejected the selected settings.',
      5: 'The trivia provider is rate limiting requests. Please wait a moment.'
    };
    throw new Error(providerErrors[response.data?.response_code] || 'The trivia provider returned no questions.');
  }

  const questions = response.data.results.map(parseQuestion);
  if (questions.length !== amount) {
    throw new Error('The trivia provider returned fewer questions than requested.');
  }
  return questions;
}

module.exports = { CATEGORIES, decodeEntities, parseQuestion, fetchTriviaQuestions };
