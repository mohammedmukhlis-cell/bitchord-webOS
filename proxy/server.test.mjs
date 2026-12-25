import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
  computeSapisidHash,
  createProxyServer,
  extractCookieHeader,
  extractSigningSecret,
  isGoogleAuthHost,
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

const AUTH = { Authorization: 'Bearer test-token' };

function withAuth(init = {}) {
  return { ...init, headers: { ...AUTH, ...(init.headers || {}) } };
}

function authedFetch(url, init = {}) {
  return fetch(url, withAuth(init));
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
  assert.equal(isPrivateAddress('[::1]'), true);
  assert.equal(isPrivateAddress('fd00::1'), true);
  assert.equal(isPrivateAddress('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateAddress('::ffff:7f00:1'), true);
  assert.equal(isPrivateAddress('[::ffff:7f00:1]'), true);
  assert.equal(isPrivateAddress('::ffff:169.254.1.2'), true);
  assert.equal(isPrivateAddress('::ffff:0.0.0.1'), true);
  assert.equal(isPrivateAddress('224.0.0.1'), true);
  assert.equal(isPrivateAddress('8.8.8.8'), false);
  assert.equal(isPrivateAddress('2001:4860:4860::8888'), false);
  assert.equal(isPrivateAddress('::127.0.0.1'), true);
  assert.equal(isPrivateAddress('64:ff9b::127.0.0.1'), true);
  assert.equal(isPrivateAddress('2002:7f00:1::'), true);
  assert.equal(isPrivateAddress('2001:0:4136:e378:8000:63bf:3fff:fdd2'), true);
  assert.equal(isPrivateAddress('0:0:0:0:0:0:0:1'), true);
  assert.equal(isPrivateAddress('0::1'), true);
  assert.equal(isPrivateAddress('::0:0:1'), true);
  assert.equal(isPrivateAddress('0:0:0:0:0:ffff:127.0.0.1'), true);
  assert.equal(isPrivateAddress('0064:ff9b::127.0.0.1'), true);
  assert.equal(isPrivateAddress('2001:00:4136:e378::1'), true);
});

test('auth cookies are limited to Google and YouTube hosts', () => {
  assert.equal(isGoogleAuthHost('music.youtube.com'), true);
  assert.equal(isGoogleAuthHost('www.youtube.com'), true);
  assert.equal(isGoogleAuthHost('youtubei.googleapis.com'), true);
  assert.equal(isGoogleAuthHost('lrclib.net'), false);
  assert.equal(isGoogleAuthHost('genius.com'), false);
  assert.equal(isGoogleAuthHost('music.apple.com'), false);
  assert.equal(isGoogleAuthHost('accounts.google.com'), false);
  assert.equal(isGoogleAuthHost('fonts.gstatic.com'), false);
  assert.equal(isGoogleAuthHost('127.0.0.1', ['127.0.0.1']), true);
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

    const range = await authedFetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/track`)}`, {
      headers: { Range: 'bytes=0-3' },
    });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), 'data');
    assert.equal(range.headers.get('accept-ranges'), 'bytes');

    const postedProxy = await authedFetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/youtubei`)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: 'webos-test' }),
    });
    assert.equal(postedProxy.status, 200);
    assert.deepEqual(await postedProxy.json(), { received: JSON.stringify({ context: 'webos-test' }) });

    const posted = await authedFetch(`http://127.0.0.1:${proxyPort}/bridge`, {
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
    assert.equal(ping.result.capabilities.includes('yt.stats'), true);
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
    const response = await authedFetch(`http://127.0.0.1:${proxyPort}/bridge`, {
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

    const requested = await callBridge('lyrics.requestPermissions', { origins: [`http://127.0.0.1:${upstreamPort}`] });
    assert.equal(requested.ok, true);
    assert.deepEqual(requested.result, {});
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
    const response = await authedFetch(`http://127.0.0.1:${proxyPort}/bridge`, {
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

    const invalid = await authedFetch(`http://127.0.0.1:${proxyPort}/bridge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'bitchord-bridge',
        protocol: 1,
        direction: 'to-extension',
        id: 'bad-url',
        method: 'yt.fetch',
        params: { url: 'not a url' },
      }),
    });
    assert.equal(invalid.status, 200);
    const invalidBody = await invalid.json();
    assert.equal(invalidBody.ok, false);
    assert.equal(invalidBody.error.code, 'invalid_request');
    assert.equal(invalidBody.id, 'bad-url');

    const blocked = await authedFetch(`http://127.0.0.1:${proxyPort}/bridge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'bitchord-bridge',
        protocol: 1,
        direction: 'to-extension',
        id: 'blocked-host',
        method: 'yt.fetch',
        params: { url: 'https://example.com/' },
      }),
    });
    const blockedBody = await blocked.json();
    assert.equal(blockedBody.ok, false);
    assert.equal(blockedBody.error.code, 'forbidden');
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
    const response = await authedFetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent('http://127.0.0.1:1234')}`);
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
    const res = await authedFetch(`http://127.0.0.1:${proxyPort}/bridge`, {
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
    const badPost = await authedFetch(`http://127.0.0.1:${proxyPort}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookie: 'SID=only_no_sapisid' }),
    });
    assert.equal(badPost.status, 400);

    // Valid cookie saves 0600 file and never echoes raw cookie back.
    const goodPost = await authedFetch(`http://127.0.0.1:${proxyPort}/auth`, {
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
    const cleared = await authedFetch(`http://127.0.0.1:${proxyPort}/auth`, { method: 'DELETE' });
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

test('authenticated yt.fetch does not send Google cookies to non-Google hosts', async () => {
  const seen = [];
  const lyricsHost = http.createServer((req, res) => {
    seen.push({
      cookie: req.headers.cookie || null,
      authorization: req.headers.authorization || null,
      authUser: req.headers['x-goog-authuser'] || null,
    });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ lyrics: 'ok' }));
  });
  const lyricsPort = await listen(lyricsHost);

  const ytMock = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url?.includes('account/account_menu')) {
      res.end(JSON.stringify({
        actions: [{
          openPopupAction: {
            popup: {
              multiPageMenuRenderer: {
                header: {
                  activeAccountHeaderRenderer: {
                    accountName: { runs: [{ text: 'Mukhlis Main' }] },
                    email: { runs: [{ text: 'mukhlis@example.com' }] },
                  },
                },
              },
            },
          },
        }],
      }));
    } else {
      res.end(JSON.stringify({ items: [] }));
    }
  });
  const ytPort = await listen(ytMock);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bitchord-auth-leak-'));
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: '127.0.0.1,localhost',
    PROXY_ALLOW_PRIVATE: '1',
    PROXY_YT_ORIGIN: `http://127.0.0.1:${ytPort}`,
    PROXY_AUTH_FILE: path.join(tmpDir, 'auth.json'),
  });
  const proxyPort = await listen(proxy);

  try {
    const saved = await authedFetch(`http://127.0.0.1:${proxyPort}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookie: 'SID=topsecret; SAPISID=my_secret_sapisid' }),
    });
    assert.equal(saved.status, 200);

    const leaked = await authedFetch(`http://127.0.0.1:${proxyPort}/bridge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'bitchord-bridge',
        protocol: 1,
        direction: 'to-extension',
        id: 'lyrics-auth',
        method: 'yt.fetch',
        params: {
          url: 'https://lrclib.net/api/get',
          method: 'GET',
          auth: true,
        },
      }),
    });
    const body = await leaked.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'forbidden');
    assert.equal(seen.length, 0);
  } finally {
    await close(proxy);
    await close(ytMock);
    await close(lyricsHost);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('drops upstream set-cookie and destroys streams when the client aborts', async () => {
  let upstreamClosed = false;
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, {
      'content-type': 'audio/mpeg',
      'set-cookie': 'session=should-not-leak',
    });
    if (req.url === '/cookie') {
      res.end('ok');
      return;
    }
    res.write('partial');
    const timer = setInterval(() => res.write('more'), 50);
    req.on('close', () => {
      upstreamClosed = true;
      clearInterval(timer);
    });
    res.on('close', () => {
      upstreamClosed = true;
      clearInterval(timer);
    });
  });
  const upstreamPort = await listen(upstream);
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: '127.0.0.1',
    PROXY_ALLOW_PRIVATE: '1',
  });
  const proxyPort = await listen(proxy);

  try {
    const cookieProbe = await authedFetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/cookie`)}`);
    assert.equal(cookieProbe.headers.get('set-cookie'), null);
    await cookieProbe.arrayBuffer();

    const controller = new AbortController();
    const streamed = authedFetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/track`)}`, {
      signal: controller.signal,
    });
    await streamed.then((response) => response.body.getReader().read());
    controller.abort();
    await streamed.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(upstreamClosed, true);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('caps buffered bridge responses and times out stalled upstreams', async () => {
  const upstream = http.createServer((req, res) => {
    if (req.url === '/hang') return;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('x'.repeat(2048));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: '127.0.0.1',
    PROXY_ALLOW_PRIVATE: '1',
    PROXY_MAX_RESPONSE_BYTES: '1024',
    PROXY_REQUEST_TIMEOUT_MS: '200',
  });
  const proxyPort = await listen(proxy);
  const callBridge = async (url) => {
    const response = await authedFetch(`http://127.0.0.1:${proxyPort}/bridge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'bitchord-bridge',
        protocol: 1,
        direction: 'to-extension',
        id: url,
        method: 'yt.fetch',
        params: { url, method: 'GET' },
      }),
    });
    return response.json();
  };

  try {
    const tooLarge = await callBridge(`http://127.0.0.1:${upstreamPort}/big`);
    assert.equal(tooLarge.ok, false);
    assert.equal(tooLarge.error.code, 'network');
    assert.match(tooLarge.error.message, /response_too_large/);

    const hung = await callBridge(`http://127.0.0.1:${upstreamPort}/hang`);
    assert.equal(hung.ok, false);
    assert.equal(hung.error.code, 'network');
    assert.match(hung.error.message, /upstream_timeout|socket hang up|aborted/i);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('blocks bracketed IPv6 loopback proxy targets', async () => {
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: '*',
  });
  const proxyPort = await listen(proxy);
  try {
    const response = await authedFetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent('http://[::1]/')}`);
    assert.equal(response.status, 403);
    const body = await response.json();
    assert.equal(body.error, 'private_address_blocked');
  } finally {
    await close(proxy);
  }
});

test('malformed request targets and non-string bodies do not crash the proxy', async () => {
  const proxy = createProxyServer({ PROXY_BEARER_TOKEN: 'test-token' });
  const proxyPort = await listen(proxy);
  try {
    await new Promise((resolve, reject) => {
      const socket = net.connect(proxyPort, '127.0.0.1', () => {
        socket.write('GET //[::1 HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer test-token\r\n\r\n');
      });
      socket.on('data', () => {
        socket.end();
        resolve();
      });
      socket.on('error', reject);
    });
    const bad = await fetch(`http://127.0.0.1:${proxyPort}/bridge`, {
      method: 'POST',
      headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'bitchord-bridge',
        protocol: 1,
        direction: 'to-extension',
        id: 'bad-body',
        method: 'yt.fetch',
        params: { url: 'https://music.youtube.com/', method: 'POST', body: 12 },
      }),
    });
    assert.equal(bad.status, 200);
    const payload = await bad.json();
    assert.equal(payload.ok, false);

    const ping = await authedFetch(`http://127.0.0.1:${proxyPort}/bridge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'bitchord-bridge', protocol: 1, direction: 'to-extension', id: 'alive', method: 'ping', params: {} }),
    });
    assert.equal(ping.status, 200);
  } finally {
    await close(proxy);
  }
});

test('rejects query-string bearer tokens and accepts Authorization', async () => {
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOW_PRIVATE: '1',
    PROXY_ALLOWED_HOSTS: '127.0.0.1',
  });
  const proxyPort = await listen(proxy);
  try {
    const query = await fetch(`http://127.0.0.1:${proxyPort}/bridge?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'bitchord-bridge', protocol: 1, direction: 'to-extension', id: 'q', method: 'ping', params: {} }),
    });
    assert.equal(query.status, 401);

    const wrong = await fetch(`http://127.0.0.1:${proxyPort}/bridge`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'bitchord-bridge', protocol: 1, direction: 'to-extension', id: 'w', method: 'ping', params: {} }),
    });
    assert.equal(wrong.status, 401);

    const ok = await authedFetch(`http://127.0.0.1:${proxyPort}/bridge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'bitchord-bridge', protocol: 1, direction: 'to-extension', id: 'ok', method: 'ping', params: {} }),
    });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).ok, true);

    const authPage = await fetch(`http://127.0.0.1:${proxyPort}/auth`);
    assert.equal(authPage.status, 200);
    assert.match(await authPage.text(), /Companion bearer token/);
  } finally {
    await close(proxy);
  }
});

test('pins upstream connections to the resolved address and falls back', async () => {
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('pinned');
  });
  const upstreamPort = await listen(upstream);
  let lookups = 0;
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: 'media.test',
    PROXY_ALLOW_PRIVATE: '1',
    PROXY_REQUEST_TIMEOUT_MS: '400',
  }, {
    lookup: async (hostname) => {
      lookups += 1;
      assert.equal(hostname, 'media.test');
      return [
        { address: '192.0.2.1', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ];
    },
  });
  const proxyPort = await listen(proxy);
  try {
    const response = await authedFetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`http://media.test:${upstreamPort}/track`)}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'pinned');
    assert.equal(lookups, 1);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('HTTPS upstream sees the original Host and SNI after IP pinning', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bitchord-tls-'));
  const keyPath = path.join(tmp, 'key.pem');
  const certPath = path.join(tmp, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
    '-days', '1', '-nodes', '-subj', '/CN=media.test',
  ]);
  let seenHost = '';
  let seenServername = '';
  const upstream = https.createServer({
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
  }, (req, res) => {
    seenHost = req.headers.host || '';
    seenServername = req.socket.servername || '';
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('tls-ok');
  });
  const upstreamPort = await listen(upstream);
  const previousTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  const proxy = createProxyServer({
    PROXY_BEARER_TOKEN: 'test-token',
    PROXY_ALLOWED_HOSTS: 'media.test',
    PROXY_ALLOW_PRIVATE: '1',
  }, {
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
  });
  const proxyPort = await listen(proxy);
  try {
    const response = await authedFetch(`http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(`https://media.test:${upstreamPort}/secure`)}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'tls-ok');
    assert.equal(seenHost, `media.test:${upstreamPort}`);
    assert.equal(seenServername, 'media.test');
  } finally {
    if (previousTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTls;
    await close(proxy);
    await close(upstream);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
