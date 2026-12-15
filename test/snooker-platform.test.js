const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('http');
const { initializeTriviaPlatform } = require('../services/trivia-platform');
const { initializeSnookerPlatform } = require('../services/snooker-platform');

test('WIZ SNOOKER reuses the existing Socket.IO server and protects its invitation API', async () => {
  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  const io = initializeTriviaPlatform(app, server);
  const namespace = initializeSnookerPlatform(app, io);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const oldPublic = process.env.PUBLIC_APP_URL;
  const oldRender = process.env.RENDER_EXTERNAL_URL;
  delete process.env.PUBLIC_APP_URL;
  delete process.env.RENDER_EXTERNAL_URL;

  try {
    assert.equal(namespace, io.of('/snooker'));
    assert.equal(namespace.name, '/snooker');
    assert.notEqual(namespace, io.of('/'));
    assert.equal((await fetch(`${baseUrl}/socket.io/socket.io.js`)).status, 200);

    const crossOrigin = await fetch(`${baseUrl}/api/snooker/rooms/ABC123`, {
      headers: { Origin: 'https://untrusted.example' }
    });
    assert.equal(crossOrigin.status, 403);

    const missingSession = await fetch(`${baseUrl}/api/snooker/rooms/ABC123`, {
      headers: { Origin: baseUrl }
    });
    assert.equal(missingSession.status, 401);

    const legacyToken = 'a'.repeat(64);
    const legacyInvite = await fetch(`${baseUrl}/api/snooker/invitation?token=${legacyToken}`, { redirect: 'manual' });
    assert.equal(legacyInvite.status, 303);
    assert.equal(legacyInvite.headers.get('location'), `/snooker.html?token=${legacyToken}`);

    const invalidInvite = await fetch(`${baseUrl}/api/snooker/session`, {
      method: 'POST',
      headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'bad-token' })
    });
    assert.equal(invalidInvite.status, 400);
    assert.match((await invalidInvite.json()).error, /invitation link is invalid/i);
  } finally {
    await new Promise(resolve => io.close(resolve));
    if (oldPublic === undefined) delete process.env.PUBLIC_APP_URL; else process.env.PUBLIC_APP_URL = oldPublic;
    if (oldRender === undefined) delete process.env.RENDER_EXTERNAL_URL; else process.env.RENDER_EXTERNAL_URL = oldRender;
  }
});
