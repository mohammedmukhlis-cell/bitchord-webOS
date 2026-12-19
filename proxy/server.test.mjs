import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createProxyServer, isPrivateAddress } from './server.mjs';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  server.close();
  await once(server, 'close');
}

test('requires authentication or explicit unauthenticated LAN mode', () => {
  assert.throws(() => createProxyServer({}), /PROXY_BEARER_TOKEN/);
  assert.doesNotThrow(() => createProxyServer({ PROXY_ALLOW_UNAUTHENTICATED: '1' }));
});

test('blocks loopback, private, and link-local addresses', () => {
  assert.equal(isPrivateAddress('127.0.0.1'), true);
  assert.equal(isPrivateAddress('10.0.0.4'), true);
  assert.equal(isPrivateAddress('192.168.1.10'), true);
  assert.equal(isPrivateAddress('172.16.2.3'), true);
  assert.equal(isPrivateAddress('169.254.1.2'), true);
  assert.equal(isPrivateAddress('::1'), true);
  assert.equal(isPrivateAddress('fd00::1'), true);
  assert.equal(isPrivateAddress('8.8.8.8'), false);
});

test('streams GET Range and forwards POST with auth', async () => {
  const upstream = http.createServer((req, res) => {
    if (req.method === 'POST') {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ received: body }));
      });
    } else {
      res.writeHead(req.headers.range ? 206 : 200, {
        'content-type': 'audio/mpeg',
        'accept-ranges': 'bytes',
        'content-range': 'bytes 0-3/4',
      });
      res.end(req.headers.range ? 'data' : 'full');
    }
  });
  const upstreamPort = await listen(upstream);
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: '127.0.0.1',
    PROXY_ALLOW_PRIVATE: '1',
  });
  const proxyPort = await listen(proxy);

  try {
    const unauthorized = await fetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/track`)}`);
    assert.equal(unauthorized.status, 401);

    const range = await fetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/track`)}&token=test-token`, {
      headers: { Range: 'bytes=0-3' },
    });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), 'data');
    assert.equal(range.headers.get('accept-ranges'), 'bytes');

    const postedProxy = await fetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/youtubei`)}&token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: 'webos-test' }),
    });
    assert.equal(postedProxy.status, 200);
    assert.deepEqual(await postedProxy.json(), { received: JSON.stringify({ context: 'webos-test' }) });

    const posted = await fetch(`http://127.0.0.1:${proxyPort}/bridge?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'bitchord-bridge',
        protocol: 1,
        direction: 'to-extension',
        id: 'ping',
        method: 'ping',
        params: {},
      }),
    });
    assert.equal(posted.status, 200);
    const ping = await posted.json();
    assert.equal(ping.ok, true);
    assert.equal(ping.result.browser, 'chromium');
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('returns signed-out YouTube auth state and proxies lyrics requests', async () => {
  let observedEncoding;
  const upstream = http.createServer((req, res) => {
    observedEncoding = req.headers['accept-encoding'];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ lyrics: 'line one' }));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: '127.0.0.1',
    PROXY_ALLOW_PRIVATE: '1',
  });
  const proxyPort = await listen(proxy);

  const callBridge = async (method, params = {}) => {
    const response = await fetch(`http://127.0.0.1:${proxyPort}/bridge?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'bitchord-bridge',
        protocol: 1,
        direction: 'to-extension',
        id: method,
        method,
        params,
      }),
    });
    return response.json();
  };

  try {
    const auth = await callBridge('yt.authState');
    assert.equal(auth.ok, true);
    assert.deepEqual(auth.result, {
      browserSignedIn: false,
      connected: false,
      signedIn: false,
      accounts: [],
      active: null,
      problem: null,
    });

    const lyricsUrl = `http://127.0.0.1:${upstreamPort}/lyrics`;
    const lyrics = await callBridge('lyrics.fetch', { url: lyricsUrl });
    assert.equal(lyrics.ok, true);
    assert.equal(lyrics.result.status, 200);
    assert.deepEqual(JSON.parse(lyrics.result.body), { lyrics: 'line one' });
    assert.equal(observedEncoding, 'identity');

    const permissions = await callBridge('lyrics.permissions', { origins: [`http://127.0.0.1:${upstreamPort}`] });
    assert.equal(permissions.ok, true);
    assert.deepEqual(permissions.result.granted, [`http://127.0.0.1:${upstreamPort}`]);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('yt.fetch forces identity encoding and returns its UTF-8 response', async () => {
  let observedEncoding;
  const upstream = http.createServer((req, res) => {
    observedEncoding = req.headers['accept-encoding'];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ response: 'plain UTF-8 text' }));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: '127.0.0.1',
    PROXY_ALLOW_PRIVATE: '1',
  });
  const proxyPort = await listen(proxy);
  try {
    const response = await fetch(`http://127.0.0.1:${proxyPort}/bridge?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'bitchord-bridge',
        protocol: 1,
        direction: 'to-extension',
        id: 'yt-fetch',
        method: 'yt.fetch',
        params: {
          url: `http://127.0.0.1:${upstreamPort}/youtubei/v1/browse`,
          method: 'POST',
          headers: { 'Accept-Encoding': 'gzip, br', 'Content-Type': 'application/json' },
          body: '{}',
          auth: true,
        },
      }),
    });
    const bridgeResponse = await response.json();
    assert.equal(bridgeResponse.ok, true);
    assert.equal(observedEncoding, 'identity');
    assert.deepEqual(JSON.parse(bridgeResponse.result.body), { response: 'plain UTF-8 text' });
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('blocks private targets when private access is not explicitly enabled', async () => {
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: '127.0.0.1',
  });
  const proxyPort = await listen(proxy);
  try {
    const response = await fetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent('http://127.0.0.1:1234')}&token=test-token`);
    assert.equal(response.status, 403);
    const body = await response.json();
    assert.equal(body.error, 'private_address_blocked');
  } finally {
    await close(proxy);
  }
});
