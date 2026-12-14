const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeEntities, parseQuestion, fetchTriviaQuestions } = require('../services/trivia-provider');

function encodedQuestion(overrides = {}) {
  const encode = value => Buffer.from(value, 'utf8').toString('base64');
  return {
    question: encode('Which value is correct?'),
    correct_answer: encode('Correct'),
    incorrect_answers: ['One', 'Two', 'Three'].map(encode),
    ...overrides
  };
}

test('decodes provider text entities including numeric Unicode references', () => {
  assert.equal(decodeEntities('&quot;Hello&#039; &amp; &#x1F680;'), '"Hello\' & 🚀');
});

test('parses a real provider question and retains the correct option index', () => {
  const question = parseQuestion(encodedQuestion());
  assert.equal(question.question, 'Which value is correct?');
  assert.equal(question.options.length, 4);
  assert.equal(new Set(question.options).size, 4);
  assert.equal(question.options[question.correctIndex], 'Correct');
});

test('fetches the requested number of questions with bounded provider settings', async () => {
  let request;
  const client = {
    async get(url, options) {
      request = { url, options };
      return {
        data: {
          response_code: 0,
          results: Array.from({ length: 5 }, (_, index) =>
            encodedQuestion({
              question: Buffer.from(`Question ${index + 1}`).toString('base64')
            })
          )
        }
      };
    }
  };
  const questions = await fetchTriviaQuestions({
    category: 'Science',
    difficulty: 'easy',
    questionCount: 5
  }, client);

  assert.equal(questions.length, 5);
  assert.equal(request.url, 'https://opentdb.com/api.php');
  assert.equal(request.options.params.category, 17);
  assert.equal(request.options.params.amount, 5);
  assert.equal(request.options.params.difficulty, 'easy');
  assert.equal(request.options.timeout, 12000);
});

test('does not substitute questions when the provider has no matching results', async () => {
  const client = { async get() { return { data: { response_code: 1, results: [] } }; } };
  await assert.rejects(
    fetchTriviaQuestions({ category: 'Sports', difficulty: 'hard', questionCount: 10 }, client),
    /do not have enough questions/
  );
});

test('retries one transient trivia-provider network failure', async () => {
  let attempts = 0;
  const client = {
    async get() {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error('temporary network failure'), { code: 'ECONNRESET' });
      return {
        data: {
          response_code: 0,
          results: Array.from({ length: 5 }, (_, index) =>
            encodedQuestion({
              question: Buffer.from(`Question ${index + 1}`).toString('base64')
            })
          )
        }
      };
    }
  };
  const questions = await fetchTriviaQuestions({
    category: 'History',
    difficulty: 'medium',
    questionCount: 5
  }, client);
  assert.equal(attempts, 2);
  assert.equal(questions.length, 5);
});

test('rejects invalid counts before calling the external question source', async () => {
  let called = false;
  const client = { async get() { called = true; return { data: {} }; } };
  await assert.rejects(
    fetchTriviaQuestions({ category: 'Science', difficulty: 'easy', questionCount: 50 }, client),
    /Invalid trivia settings/
  );
  assert.equal(called, false);
});
