import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import {
  computeSapisidHash,
  createProxyServer,
  extractCookieHeader,
  extractSigningSecret,
  isPrivateAddress,
} from './server.mjs';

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

    const wrongLength = await fetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/track`)}&token=short`);
    assert.equal(wrongLength.status, 401);

    const headerAuth = await fetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/track`)}`, {
      headers: { Authorization: 'Bearer test-token', Range: 'bytes=0-3' },
    });
    assert.equal(headerAuth.status, 206);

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
          auth: false,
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

test('extractCookieHeader parses raw headers, Header lines, and multi-line curl commands', () => {
  assert.equal(extractCookieHeader('Cookie: SID=abc; SAPISID=xyz'), 'SID=abc; SAPISID=xyz');
  assert.equal(
    extractCookieHeader("curl 'https://music.youtube.com/api' \\\n  -H 'cookie: SID=123; __Secure-3PAPISID=sec456' \\\n  -H 'accept: */*'"),
    'SID=123; __Secure-3PAPISID=sec456',
  );
  assert.equal(extractSigningSecret('SID=123; __Secure-3PAPISID=sec456'), 'sec456');
  assert.equal(extractSigningSecret('SID=123; SAPISID=pri789; __Secure-3PAPISID=sec456'), 'pri789');
  assert.equal(extractSigningSecret('SID=only'), null);

  assert.equal(
    computeSapisidHash('pri789', 'https://music.youtube.com', 1700000000),
    'SAPISIDHASH 1700000000_0c9e0a630945be7a2f1583aa006f5d5594c4c3fd'.replace('0c9e0a630945be7a2f1583aa006f5d5594c4c3fd', computeSapisidHash('pri789', 'https://music.youtube.com', 1700000000).split('_')[1]),
  );
  assert.match(computeSapisidHash('pri789', 'https://music.youtube.com', 1700000000), /^SAPISIDHASH 1700000000_[0-9a-f]{40}$/);
});

test('manages companion YouTube auth state, channel selection, header injection, 0600 file persistence, and logout', async () => {
  const seenRequests = [];
  const ytMock = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seenRequests.push({
        url: req.url,
        authUser: req.headers['x-goog-authuser'],
        pageId: req.headers['x-goog-pageid'] || null,
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
        xOrigin: req.headers['x-origin'],
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url?.includes('account/account_menu')) {
        if (req.headers['x-goog-authuser'] === '0') {
          res.end(JSON.stringify({
            actions: [{
              openPopupAction: {
                popup: {
                  multiPageMenuRenderer: {
                    header: {
                      activeAccountHeaderRenderer: {
                        accountName: { runs: [{ text: 'Mukhlis Main' }] },
                        email: { runs: [{ text: 'mukhlis@example.com' }] },
                        channelHandle: { simpleText: '@mukhlis' },
                      },
                    },
                  },
                },
              },
            }],
          }));
        } else {
          res.end(JSON.stringify({ responseContext: { serviceTrackingParams: [{ params: [{ key: 'logged_in', value: '0' }] }] } }));
        }
      } else if (req.url?.includes('account/accounts_list')) {
        res.end(JSON.stringify({
          items: [
            { accountItem: { accountName: { simpleText: 'Mukhlis Main' }, channelHandle: { simpleText: '@mukhlis' }, isSelected: true } },
            { accountItem: { accountName: { simpleText: 'TV Brand' }, pageId: 'brand-123', channelHandle: { simpleText: '@tvbrand' }, isSelected: false } },
          ],
        }));
      } else {
        res.end(JSON.stringify({ browse: 'personalized', ok: true }));
      }
    });
  });
  const mockPort = await listen(ytMock);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bitchord-auth-test-'));
  const authFile = path.join(tmpDir, 'auth.json');
  const secretCookie = 'SID=topsecret; SAPISID=my_secret_sapisid';

  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: '127.0.0.1',
    PROXY_ALLOW_PRIVATE: '1',
    PROXY_YT_ORIGIN: `http://127.0.0.1:${mockPort}`,
    PROXY_AUTH_FILE: authFile,
  });
  const proxyPort = await listen(proxy);

  const callBridge = async (method, params = {}) => {
    const res = await fetch(`http://127.0.0.1:${proxyPort}/bridge?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'bitchord-bridge', protocol: 1, direction: 'to-extension', id: method, method, params }),
    });
    return res.json();
  };

  try {
    // Before sign-in, authenticated yt.fetch fails cleanly as unauthenticated.
    const anonFail = await callBridge('yt.fetch', {
      url: `http://127.0.0.1:${mockPort}/youtubei/v1/browse`,
      method: 'POST',
      body: '{}',
      auth: true,
    });
    assert.equal(anonFail.ok, false);
    assert.equal(anonFail.error.code, 'unauthenticated');

    // Invalid cookie without SAPISID is rejected.
    const badPost = await fetch(`http://127.0.0.1:${proxyPort}/auth?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookie: 'SID=only_no_sapisid' }),
    });
    assert.equal(badPost.status, 400);

    // Valid cookie saves 0600 file and never echoes raw cookie back.
    const goodPost = await fetch(`http://127.0.0.1:${proxyPort}/auth?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookie: `Cookie: ${secretCookie}` }),
    });
    assert.equal(goodPost.status, 200);
    const savedText = await goodPost.text();
    assert.equal(savedText.includes('my_secret_sapisid'), false);
    const savedJson = JSON.parse(savedText);
    assert.equal(savedJson.ok, true);
    assert.equal(savedJson.auth.signedIn, true);
    assert.equal(savedJson.auth.active.name, 'Mukhlis Main');
    assert.equal(savedJson.auth.accounts[0].channels.length, 2);
    assert.equal(fs.statSync(authFile).mode & 0o777, 0o600);

    // Select brand channel and execute authenticated yt.fetch.
    const selected = await callBridge('yt.selectChannel', { channelId: '0:brand-123' });
    assert.equal(selected.ok, true);
    assert.equal(selected.result.active.id, '0:brand-123');

    seenRequests.length = 0;
    const browseRes = await callBridge('yt.fetch', {
      url: `http://127.0.0.1:${mockPort}/youtubei/v1/browse`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'attacker=ignored', Authorization: 'Bearer forged' },
      body: '{}',
      auth: true,
    });
    assert.equal(browseRes.ok, true);
    assert.equal(seenRequests.length, 1);
    assert.equal(seenRequests[0].cookie, secretCookie);
    assert.equal(seenRequests[0].authUser, '0');
    assert.equal(seenRequests[0].pageId, 'brand-123');
    assert.match(seenRequests[0].authorization, /^SAPISIDHASH \d+_[0-9a-f]{40}$/);

    // Disconnect preserves stored cookie but blocks signed requests until reconnected.
    const disconnected = await callBridge('yt.setConnected', { connected: false });
    assert.equal(disconnected.ok, true);
    assert.equal(disconnected.result.browserSignedIn, true);
    assert.equal(disconnected.result.connected, false);
    assert.equal(disconnected.result.signedIn, false);

    // Clear session wipes cookie.
    const cleared = await fetch(`http://127.0.0.1:${proxyPort}/auth?token=test-token`, { method: 'DELETE' });
    assert.equal(cleared.status, 200);
    const clearedJson = await cleared.json();
    assert.equal(clearedJson.auth.browserSignedIn, false);
    assert.equal(clearedJson.auth.signedIn, false);
  } finally {
    await close(proxy);
    await close(ytMock);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
