const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('http');
const { initializeTriviaPlatform } = require('../services/trivia-platform');
const { initializeJetfightPlatform } = require('../services/jetfight-platform');

test('Jetfight uses the existing Socket.IO server and isolates its namespace and API', async () => {
  const app = express();
  const server = http.createServer(app);
  const io = initializeTriviaPlatform(app, server);
  const jetfightNamespace = initializeJetfightPlatform(app, io);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const previousPublicUrl = process.env.PUBLIC_APP_URL;
  const previousRenderUrl = process.env.RENDER_EXTERNAL_URL;
  delete process.env.PUBLIC_APP_URL;
  delete process.env.RENDER_EXTERNAL_URL;

  try {
    assert.equal(jetfightNamespace, io.of('/jetfight'));
    assert.notEqual(jetfightNamespace, io.of('/'));
    assert.equal(jetfightNamespace.name, '/jetfight');

    const clientScript = await fetch(`${baseUrl}/socket.io/socket.io.js`);
    assert.equal(clientScript.status, 200);

    const blocked = await fetch(`${baseUrl}/api/jetfight/rooms/ABC123`, {
      headers: { Origin: 'https://untrusted.example' }
    });
    assert.equal(blocked.status, 403);
    assert.match((await blocked.json()).error, /cross-origin/i);

    const requestUrl = new URL(baseUrl);
    const wrongScheme = await fetch(`${baseUrl}/api/jetfight/rooms/ABC123`, {
      headers: { Origin: `https://${requestUrl.host}` }
    });
    assert.equal(wrongScheme.status, 403);

    const sameOrigin = await fetch(`${baseUrl}/api/jetfight/rooms/ABC123`, {
      headers: { Origin: baseUrl }
    });
    assert.equal(sameOrigin.status, 401);
  } finally {
    await new Promise(resolve => io.close(resolve));
    if (previousPublicUrl === undefined) delete process.env.PUBLIC_APP_URL;
    else process.env.PUBLIC_APP_URL = previousPublicUrl;
    if (previousRenderUrl === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = previousRenderUrl;
  }
});
