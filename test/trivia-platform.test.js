const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('http');
const { initializeTriviaPlatform } = require('../services/trivia-platform');

test('serves the Socket.IO client and blocks cross-origin game API requests', async () => {
  const app = express();
  const server = http.createServer(app);
  const io = initializeTriviaPlatform(app, server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const clientScript = await fetch(`${baseUrl}/socket.io/socket.io.js`);
    assert.equal(clientScript.status, 200);
    assert.match(await clientScript.text(), /Socket\.IO/);

    const blocked = await fetch(`${baseUrl}/api/games/rooms/ABC123`, {
      headers: { Origin: 'https://untrusted.example' }
    });
    assert.equal(blocked.status, 403);
    assert.match((await blocked.json()).error, /cross-origin/i);
  } finally {
    await new Promise(resolve => io.close(resolve));
  }
});
