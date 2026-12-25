import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_ALLOWED_HOSTS = [
  'youtube.com',
  'music.youtube.com',
  'googlevideo.com',
  'googleusercontent.com',
  'googleapis.com',
  'ggpht.com',
  'ytimg.com',
  'youtu.be',
  'lrclib.net',
  'lrclib.org',
  'kugou.com',
  'genius.com',
  'apple.com',
  'boidu.dev',
];

const SIGNING_COOKIES = ['SAPISID', '__Secure-3PAPISID', '__Secure-1PAPISID'];
const WEB_REMIX_VERSION = '1.20251006.03.00';
const MAX_LOGINS = 5;
const ACCOUNTS_TTL_MS = 10 * 60_000;
const SIGNED_OUT_STATE = {
  browserSignedIn: false,
  connected: true,
  signedIn: false,
  accounts: [],
  active: null,
  problem: null,
};

export function isPrivateAddress(address) {
  if (!net.isIP(address)) return true;
  if (net.isIP(address) === 6) {
    const lower = address.toLowerCase().split('%')[0];
    return lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe8') ||
      lower.startsWith('fe9') ||
      lower.startsWith('fea') ||
      lower.startsWith('feb') ||
      lower.startsWith('ff') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:192.168.') ||
      /^::ffff:(172\.(1[6-9]|2\d|3[01])\.)/.test(lower);
  }
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet))) return true;
  return octets[0] === 10 ||
    octets[0] === 127 ||
    octets[0] === 0 ||
    (octets[0] === 169 && octets[1] === 254) ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168) ||
    octets[0] >= 224;
}

export function hostAllowed(hostname, allowedHosts) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return allowedHosts.some((allowed) => {
    if (allowed === '*') return true;
    return host === allowed || host.endsWith(`.${allowed}`);
  });
}

/** Extracts a single-line Cookie header value from raw cookies, a header line, or a pasted cURL command. */
export function extractCookieHeader(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/\\\r?\n/g, ' ').trim();
  if (!text) return '';

  const flagPatterns = [
    /(?:^|\s)(?:-H|--header)\s+(['"])\s*cookie\s*:\s*([\s\S]*?)\1/i,
    /(?:^|\s)(?:-b|--cookie)\s+(['"])([\s\S]*?)\1/,
  ];
  for (const pattern of flagPatterns) {
    const match = pattern.exec(text);
    if (match?.[2]) {
      text = match[2].trim();
      break;
    }
  }

  if (/^cookie\s*:/i.test(text)) {
    text = text.replace(/^cookie\s*:\s*/i, '').trim();
  }
  if (/[\r\n\0]/.test(text)) return '';
  return text;
}

export function extractSigningSecret(cookieHeader) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return null;
  const cookies = new Map();
  for (const part of cookieHeader.split(';')) {
    const sep = part.indexOf('=');
    if (sep <= 0) continue;
    const name = part.slice(0, sep).trim();
    const value = part.slice(sep + 1).trim();
    if (name && value && !cookies.has(name)) cookies.set(name, value);
  }
  for (const name of SIGNING_COOKIES) {
    const secret = cookies.get(name);
    if (secret) return secret;
  }
  return null;
}

export function computeSapisidHash(secret, origin = 'https://music.youtube.com', nowSec = Math.floor(Date.now() / 1000)) {
  const digest = crypto.createHash('sha1').update(`${nowSec} ${secret} ${origin}`).digest('hex');
  return `SAPISIDHASH ${nowSec}_${digest}`;
}

function json(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
  });
  res.end(JSON.stringify(body));
}

function htmlResponse(res, status, body) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readTextBody(req, limit = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > limit) {
        reject(new Error('request_too_large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

async function readJson(req, limit = 10 * 1024 * 1024) {
  const body = await readTextBody(req, limit);
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    throw new Error('invalid_json');
  }
}

function tokensEqual(provided, expected) {
  const left = Buffer.from(String(provided));
  const right = Buffer.from(String(expected));
  if (left.length !== right.length) {
    crypto.timingSafeEqual(right, right);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function auth(req, requestUrl, bearerToken) {
  if (!bearerToken) return true;
  const provided = requestUrl.searchParams.get('token') ||
    req.headers.authorization?.replace(/^Bearer\s+/i, '') ||
    '';
  return tokensEqual(provided, bearerToken);
}

async function validateTarget(target, options) {
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return 'invalid_protocol';
  const hostname = target.hostname.toLowerCase();
  if (!hostAllowed(hostname, options.allowedHosts)) return 'host_not_allowed';

  if (net.isIP(hostname)) {
    if (!options.allowPrivate && isPrivateAddress(hostname)) return 'private_address_blocked';
  } else {
    let addresses;
    try {
      addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch {
      return 'dns_error';
    }
    if (!options.allowPrivate && addresses.some((address) => isPrivateAddress(address.address))) {
      return 'private_address_blocked';
    }
  }
  return null;
}

function forwardHeaders(req) {
  const headers = {};
  for (const name of [
    'range', 'user-agent', 'accept', 'accept-language', 'content-type',
    'origin', 'referer', 'x-goog-authuser', 'x-goog-pageid',
  ]) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  return headers;
}

function forwardRequest(req, res, target) {
  const transport = target.protocol === 'https:' ? https : http;
  const headers = forwardHeaders(req);
  const method = req.method === 'POST' ? 'POST' : 'GET';
  const upstream = transport.request(target, { method, headers }, (upstreamRes) => {
    const responseHeaders = {
      'access-control-allow-origin': '*',
      'access-control-expose-headers': '*',
      'content-type': upstreamRes.headers['content-type'] || 'application/octet-stream',
    };
    for (const name of ['accept-ranges', 'content-length', 'content-range', 'etag', 'last-modified', 'cache-control', 'set-cookie']) {
      if (upstreamRes.headers[name]) responseHeaders[name] = upstreamRes.headers[name];
    }
    res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
    upstreamRes.pipe(res);
  });
  upstream.on('error', (error) => {
    if (!res.headersSent) json(res, 502, { error: 'upstream_error', message: error.message });
    else res.destroy();
  });
  req.on('aborted', () => upstream.destroy());
  if (method === 'POST') req.pipe(upstream);
  else upstream.end();
}

function bridgeSuccess(id, result) {
  return {
    channel: 'bitchord-bridge',
    protocol: 1,
    direction: 'to-page',
    id,
    ok: true,
    result,
  };
}

function bridgeFailure(id, code, message) {
  return {
    channel: 'bitchord-bridge',
    protocol: 1,
    direction: 'to-page',
    id,
    ok: false,
    error: { code, message },
  };
}

function upstreamExchange(target, method, headers, body) {
  return new Promise((resolve, reject) => {
    const transport = target.protocol === 'https:' ? https : http;
    const request = transport.request(target, { method, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode || 502,
        headers: Object.fromEntries(
          Object.entries(response.headers).map(([key, value]) => [
            key,
            Array.isArray(value) ? value.join(', ') : String(value ?? ''),
          ]),
        ),
        body: Buffer.concat(chunks),
      }));
    });
    request.on('error', reject);
    if (body && body.length) request.write(body);
    request.end();
  });
}

// ---- Persistent YouTube Music Session & Account Reader ------------------------

function loadStoredSession(authFile) {
  const empty = { cookie: '', connected: true, selectedChannelId: null };
  if (!authFile || authFile === 'memory') return empty;
  try {
    const parsed = JSON.parse(fs.readFileSync(authFile, 'utf8'));
    return {
      cookie: typeof parsed.cookie === 'string' ? extractCookieHeader(parsed.cookie) : '',
      connected: typeof parsed.connected === 'boolean' ? parsed.connected : true,
      selectedChannelId: typeof parsed.selectedChannelId === 'string' ? parsed.selectedChannelId : null,
    };
  } catch {
    return empty;
  }
}

function saveStoredSession(authFile, session) {
  if (!authFile || authFile === 'memory') return;
  const dir = path.dirname(authFile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempFile = path.join(dir, `.bitchord-auth.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tempFile, JSON.stringify({
    cookie: session.cookie,
    connected: session.connected,
    selectedChannelId: session.selectedChannelId,
  }), { mode: 0o600 });
  fs.chmodSync(tempFile, 0o600);
  fs.renameSync(tempFile, authFile);
}

function collectRenderers(root, key, out = []) {
  if (Array.isArray(root)) {
    for (const item of root) collectRenderers(item, key, out);
  } else if (root && typeof root === 'object') {
    for (const [k, v] of Object.entries(root)) {
      if (k === key && v && typeof v === 'object' && !Array.isArray(v)) out.push(v);
      else collectRenderers(v, key, out);
    }
  }
  return out;
}

function findString(root, key) {
  if (Array.isArray(root)) {
    for (const item of root) {
      const found = findString(item, key);
      if (found) return found;
    }
  } else if (root && typeof root === 'object') {
    for (const [k, v] of Object.entries(root)) {
      if (k === key && typeof v === 'string' && v) return v;
      const found = findString(v, key);
      if (found) return found;
    }
  }
  return null;
}

function textOf(node) {
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node.runs)) return node.runs.map((r) => r?.text ?? '').join('');
  return typeof node.simpleText === 'string' ? node.simpleText : '';
}

function photoOf(item) {
  const thumbnails = item?.accountPhoto?.thumbnails;
  if (!Array.isArray(thumbnails) || !thumbnails.length) return null;
  return thumbnails[thumbnails.length - 1]?.url ?? null;
}

function channelIdFor(authUser, pageId) {
  return `${authUser}:${pageId ?? 'own'}`;
}

function parseChannels(root, authUser) {
  const channels = [];
  for (const item of collectRenderers(root, 'accountItem')) {
    const name = textOf(item.accountName);
    if (!name) continue;
    const pageId = findString(item, 'pageId');
    const handle = textOf(item.channelHandle) || textOf(item.accountByline) || null;
    const id = channelIdFor(authUser, pageId);
    if (channels.some((c) => c.id === id)) continue;
    channels.push({
      id,
      name,
      handle,
      avatarUrl: photoOf(item),
      brand: pageId !== null,
      authUser,
      pageId,
      selectedOnWeb: item.isSelected === true,
    });
  }
  return channels;
}

function describeEmpty(endpoint, body) {
  const services = body?.responseContext?.serviceTrackingParams;
  if (Array.isArray(services)) {
    for (const service of services) {
      const loggedIn = service?.params?.find?.((param) => param?.key === 'logged_in')?.value;
      if (loggedIn === '0') {
        return `${endpoint}: YouTube answered as if signed out (the session wasn't accepted)`;
      }
    }
  }
  const keys = body && typeof body === 'object' ? Object.keys(body).join(', ') : typeof body;
  return `${endpoint}: no account in the answer (${keys})`;
}

function createAuthManager(env) {
  const ytOrigin = (env.PROXY_YT_ORIGIN?.trim() || 'https://music.youtube.com').replace(/\/+$/, '');
  const authFile = env.PROXY_AUTH_FILE?.trim() || path.join(process.cwd(), '.bitchord-auth.json');
  const session = loadStoredSession(authFile);
  let accountCache = null;
  let readingPromise = null;
  let lastProblem = null;

  function invalidate() {
    accountCache = null;
  }

  function persist() {
    saveStoredSession(authFile, session);
  }

  async function signedApi(endpoint, authUser, cookie, secret) {
    const target = new URL(`${ytOrigin}/youtubei/v1/${endpoint}?prettyPrint=false`);
    const response = await upstreamExchange(
      target,
      'POST',
      {
        'content-type': 'application/json',
        'accept-encoding': 'identity',
        cookie,
        authorization: computeSapisidHash(secret, target.origin),
        'x-goog-authuser': authUser,
        'x-origin': target.origin,
        origin: target.origin,
        referer: `${target.origin}/`,
        'x-youtube-client-name': '67',
        'x-youtube-client-version': WEB_REMIX_VERSION,
      },
      JSON.stringify({
        context: {
          client: { clientName: 'WEB_REMIX', clientVersion: WEB_REMIX_VERSION, hl: 'en', gl: 'US' },
          user: {},
        },
      }),
    );
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`HTTP ${response.status}`);
    }
    return JSON.parse(response.body.toString('utf8'));
  }

  async function readLogin(authUser, cookie, secret) {
    let header;
    try {
      const menu = await signedApi('account/account_menu', authUser, cookie, secret);
      header = collectRenderers(menu, 'activeAccountHeaderRenderer')[0];
      if (!header) return { account: null, why: describeEmpty('account_menu', menu) };
    } catch (error) {
      return { account: null, why: `account_menu: ${error instanceof Error ? error.message : String(error)}` };
    }

    const name = textOf(header.accountName) || 'YouTube Music';
    const email = textOf(header.email) || null;
    const handle = textOf(header.channelHandle) || null;
    const avatarUrl = photoOf(header);
    let channels = [];
    try {
      channels = parseChannels(await signedApi('account/accounts_list', authUser, cookie, secret), authUser);
    } catch {
      // Account switcher is optional; fall back to this login's primary channel.
    }
    if (!channels.length) {
      channels = [{
        id: channelIdFor(authUser, null),
        name,
        handle: handle ?? email,
        avatarUrl,
        brand: false,
        authUser,
        pageId: null,
        selectedOnWeb: true,
      }];
    }
    return { account: { authUser, name, email, avatarUrl, channels }, why: null };
  }

  async function readAccountsNow(cookie, secret) {
    lastProblem = null;
    const results = await Promise.all(
      Array.from({ length: MAX_LOGINS }, (_, i) => readLogin(String(i), cookie, secret)),
    );
    const list = [];
    const seen = new Set();
    for (const { account } of results) {
      if (!account) continue;
      const key = account.email ?? `${account.name}|${account.channels.map((c) => c.id.split(':')[1]).join(',')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(account);
    }
    if (!list.length) {
      lastProblem = results[0]?.why ?? 'no signed-in Google account found';
    }
    return { list, at: Date.now() };
  }

  async function getAccounts(refresh) {
    const secret = extractSigningSecret(session.cookie);
    if (!secret) return { list: [], at: Date.now() };
    if (!refresh && accountCache && Date.now() - accountCache.at < ACCOUNTS_TTL_MS) {
      return accountCache;
    }
    if (!readingPromise) {
      const cookieSnapshot = session.cookie;
      readingPromise = readAccountsNow(cookieSnapshot, secret)
        .then((result) => {
          if (session.cookie === cookieSnapshot) accountCache = result;
          return result;
        })
        .finally(() => {
          readingPromise = null;
        });
    }
    return readingPromise;
  }

  function chooseChannel(list, selectedId) {
    const all = list.flatMap((account) => account.channels);
    const primary = list[0];
    return (
      all.find((c) => c.id === selectedId) ??
      primary?.channels.find((c) => c.selectedOnWeb) ??
      primary?.channels[0] ??
      null
    );
  }

  function publicChannel(channel) {
    return {
      id: channel.id,
      name: channel.name,
      handle: channel.handle,
      avatarUrl: channel.avatarUrl,
      brand: channel.brand,
    };
  }

  async function getAuthState(refresh = false) {
    const secret = extractSigningSecret(session.cookie);
    const browserSignedIn = secret !== null;
    if (!browserSignedIn || !session.connected) {
      return {
        browserSignedIn,
        connected: browserSignedIn ? session.connected : false,
        signedIn: false,
        accounts: [],
        active: null,
        problem: null,
      };
    }
    const { list } = await getAccounts(refresh);
    const active = chooseChannel(list, session.selectedChannelId);
    return {
      browserSignedIn,
      connected: true,
      signedIn: active !== null,
      accounts: list.map((account) => ({ ...account, channels: account.channels.map(publicChannel) })),
      active: active ? { ...publicChannel(active), authUser: active.authUser } : null,
      problem: active ? null : lastProblem,
    };
  }

  async function setConnected(connected) {
    session.connected = Boolean(connected);
    persist();
    return getAuthState(Boolean(connected));
  }

  async function selectChannel(channelId) {
    const { list } = await getAccounts(false);
    if (!list.some((account) => account.channels.some((channel) => channel.id === channelId))) {
      throw new Error(`No channel ${channelId} in this session`);
    }
    session.selectedChannelId = channelId;
    persist();
    return getAuthState(false);
  }

  async function activeRequestAuth() {
    const secret = extractSigningSecret(session.cookie);
    if (!secret || !session.connected) return null;
    const { list } = await getAccounts(false);
    const active = chooseChannel(list, session.selectedChannelId);
    return {
      cookie: session.cookie,
      secret,
      authUser: active?.authUser ?? '0',
      pageId: active?.pageId ?? null,
    };
  }

  async function setCookie(rawCookie) {
    const cookie = extractCookieHeader(rawCookie);
    const secret = extractSigningSecret(cookie);
    if (!cookie || !secret) {
      throw new Error('Cookie header must include SAPISID or __Secure-3PAPISID from music.youtube.com');
    }
    session.cookie = cookie;
    session.connected = true;
    session.selectedChannelId = null;
    invalidate();
    persist();
    return getAuthState(true);
  }

  function clearSession() {
    session.cookie = '';
    session.connected = false;
    session.selectedChannelId = null;
    invalidate();
    persist();
  }

  return {
    getAuthState,
    setConnected,
    selectChannel,
    activeRequestAuth,
    setCookie,
    clearSession,
  };
}

function renderAuthPage() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>BitChord webOS · YouTube Music Sign-In</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #141414; color: #f4f4f4; }
    main { max-width: 620px; margin: 32px auto; padding: 0 18px 40px; }
    h1 { font-size: 24px; margin: 0 0 8px; }
    p, li { color: #b8b8b8; line-height: 1.5; font-size: 14px; }
    .card { background: #1f1f1f; border: 1px solid #303030; border-radius: 14px; padding: 18px; margin-top: 16px; }
    .status { font-weight: 600; color: #fff; }
    textarea { width: 100%; min-height: 110px; box-sizing: border-box; margin-top: 10px; border-radius: 10px;
      border: 1px solid #3b3b3b; background: #121212; color: #f4f4f4; padding: 10px; font-family: monospace; font-size: 12px; }
    .row { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
    button { border: 0; border-radius: 999px; padding: 10px 18px; font-weight: 600; cursor: pointer; font-size: 14px; }
    .primary { background: #fff; color: #111; }
    .danger { background: #332022; color: #ff7b89; }
    .msg { margin-top: 12px; font-size: 13px; color: #8be28b; min-height: 18px; }
    .msg.err { color: #ff7b89; }
    ol { padding-left: 20px; margin: 10px 0 0; }
    code { background: #2a2a2a; padding: 1px 5px; border-radius: 4px; }
  </style>
</head>
<body>
  <main>
    <h1>BitChord webOS · YouTube Music Sign-In</h1>
    <p>Sign in your LG TV through this companion proxy using your own YouTube Music browser session. Cookies are stored only on this proxy with private file permissions (0600) and are never sent back to any webpage.</p>

    <section class="card">
      <div>Status: <span id="status" class="status">Checking…</span></div>
      <div id="detail" style="margin-top:6px;font-size:13px;color:#b8b8b8;"></div>
    </section>

    <section class="card">
      <strong>How to get your YouTube Music cookie</strong>
      <ol>
        <li>Open <code>https://music.youtube.com</code> in Chrome/Edge on your PC or phone and sign in to Google.</li>
        <li>Open Developer Tools (F12) &rarr; Network tab, click any request to <code>music.youtube.com</code>, and copy the <code>Cookie:</code> header value (or right-click &rarr; <strong>Copy as cURL</strong>).</li>
        <li>Paste it below and press <strong>Save Sign-In</strong>.</li>
      </ol>
      <form id="cookie-form">
        <textarea id="cookie-input" placeholder="Paste Cookie header or Copy as cURL here (must contain SAPISID)..."></textarea>
        <div class="row">
          <button type="submit" class="primary">Save Sign-In</button>
          <button type="button" id="clear-btn" class="danger">Clear / Sign Out</button>
        </div>
        <div id="msg" class="msg"></div>
      </form>
    </section>
  </main>
  <script>
    const token = new URLSearchParams(location.search).get('token') || '';
    const authUrl = (p) => token ? p + '?token=' + encodeURIComponent(token) : p;
    const statusEl = document.getElementById('status');
    const detailEl = document.getElementById('detail');
    const msgEl = document.getElementById('msg');
    const inputEl = document.getElementById('cookie-input');

    function showStatus(auth) {
      if (!auth || !auth.browserSignedIn) {
        statusEl.textContent = 'Not signed in';
        detailEl.textContent = 'No YouTube Music session stored yet.';
      } else if (!auth.connected) {
        statusEl.textContent = 'Disconnected';
        detailEl.textContent = 'Cookie is saved, but BitChord is currently disconnected.';
      } else if (auth.signedIn && auth.active) {
        statusEl.textContent = 'Signed in as ' + auth.active.name;
        detailEl.textContent = auth.active.handle ? 'Channel: ' + auth.active.handle : 'TV BitChord will now load your YouTube Music account.';
      } else {
        statusEl.textContent = 'Cookie saved (account check failed)';
        detailEl.textContent = auth.problem || 'YouTube did not recognize this session.';
      }
    }

    async function refreshStatus() {
      try {
        const res = await fetch(authUrl('/auth/status'), { cache: 'no-store' });
        const data = await res.json();
        showStatus(data.auth || { browserSignedIn: false, connected: false, signedIn: false });
      } catch (e) {
        statusEl.textContent = 'Unable to reach proxy';
        detailEl.textContent = String(e);
      }
    }

    document.getElementById('cookie-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      msgEl.className = 'msg';
      msgEl.textContent = 'Saving session…';
      try {
        const res = await fetch(authUrl('/auth'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cookie: inputEl.value }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error || ('HTTP ' + res.status));
        inputEl.value = '';
        showStatus(data.auth);
        msgEl.textContent = 'Saved! Open BitChord on your TV and press Check Sign-In Status (or reopen the app).';
      } catch (err) {
        msgEl.className = 'msg err';
        msgEl.textContent = String(err.message || err);
      }
    });

    document.getElementById('clear-btn').addEventListener('click', async () => {
      msgEl.className = 'msg';
      msgEl.textContent = 'Signing out…';
      try {
        const res = await fetch(authUrl('/auth'), { method: 'DELETE' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        showStatus({ browserSignedIn: false, connected: false, signedIn: false });
        msgEl.textContent = 'Cleared saved session.';
      } catch (err) {
        msgEl.className = 'msg err';
        msgEl.textContent = String(err.message || err);
      }
    });

    refreshStatus();
  </script>
</body>
</html>`;
}

export function createProxyServer(env = process.env) {
  const bearerToken = env.PROXY_BEARER_TOKEN?.trim() || '';
  const allowUnauthenticated = env.PROXY_ALLOW_UNAUTHENTICATED === '1';
  if (!bearerToken && !allowUnauthenticated) {
    throw new Error('PROXY_BEARER_TOKEN is required (or set PROXY_ALLOW_UNAUTHENTICATED=1 explicitly)');
  }
  const allowedHosts = (env.PROXY_ALLOWED_HOSTS?.trim()
    ? env.PROXY_ALLOWED_HOSTS.split(',')
    : DEFAULT_ALLOWED_HOSTS)
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  const allowPrivate = env.PROXY_ALLOW_PRIVATE === '1';
  const options = { allowedHosts, allowPrivate };
  const authManager = createAuthManager(env);

  return http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
        'access-control-allow-headers': 'Authorization, Content-Type, Range, Accept, X-Goog-AuthUser, X-Goog-PageId',
      });
      res.end();
      return;
    }
    if (!['GET', 'POST', 'DELETE'].includes(req.method || '')) {
      json(res, 405, { error: 'method_not_allowed' });
      return;
    }

    const requestUrl = new URL(req.url || '/', 'http://localhost');
    if (!auth(req, requestUrl, bearerToken)) {
      json(res, 401, { error: 'unauthorized' });
      return;
    }

    if (requestUrl.pathname === '/auth/status') {
      if (req.method !== 'GET') {
        json(res, 405, { error: 'method_not_allowed' });
        return;
      }
      const refresh = requestUrl.searchParams.get('refresh') === '1';
      const state = await authManager.getAuthState(refresh).catch(() => SIGNED_OUT_STATE);
      json(res, 200, { ok: true, auth: state });
      return;
    }

    if (requestUrl.pathname === '/auth/clear') {
      if (req.method !== 'POST') {
        json(res, 405, { error: 'method_not_allowed' });
        return;
      }
      authManager.clearSession();
      json(res, 200, { ok: true, auth: await authManager.getAuthState(false) });
      return;
    }

    if (requestUrl.pathname === '/auth') {
      if (req.method === 'GET') {
        htmlResponse(res, 200, renderAuthPage());
        return;
      }
      if (req.method === 'DELETE') {
        authManager.clearSession();
        json(res, 200, { ok: true, auth: await authManager.getAuthState(false) });
        return;
      }
      if (req.method === 'POST') {
        let rawCookie = '';
        try {
          const contentType = String(req.headers['content-type'] || '');
          if (contentType.includes('application/x-www-form-urlencoded')) {
            const rawBody = await readTextBody(req, 512 * 1024);
            rawCookie = new URLSearchParams(rawBody).get('cookie') || '';
          } else {
            const payload = await readJson(req, 512 * 1024);
            rawCookie = typeof payload.cookie === 'string' ? payload.cookie : '';
          }
        } catch (error) {
          json(res, 400, { error: error.message });
          return;
        }
        try {
          const state = await authManager.setCookie(rawCookie);
          json(res, 200, { ok: true, auth: state });
        } catch (error) {
          json(res, 400, { error: 'invalid_cookie', message: error.message });
        }
        return;
      }
      json(res, 405, { error: 'method_not_allowed' });
      return;
    }

    if (requestUrl.pathname === '/bridge') {
      if (req.method !== 'POST') {
        json(res, 405, { error: 'method_not_allowed' });
        return;
      }
      let request;
      try {
        request = await readJson(req);
      } catch (error) {
        json(res, 400, { error: error.message });
        return;
      }
      if (!request || request.channel !== 'bitchord-bridge' || request.direction !== 'to-extension') {
        json(res, 400, { error: 'invalid_bridge_request' });
        return;
      }

      if (request.method === 'ping') {
        json(res, 200, bridgeSuccess(request.id, {
          version: 'webos-proxy',
          protocol: 1,
          browser: 'chromium',
          capabilities: ['yt', 'yt.auth', 'lyrics'],
        }));
        return;
      }

      if (request.method === 'yt.authState') {
        try {
          const state = await authManager.getAuthState(request.params?.refresh === true);
          json(res, 200, bridgeSuccess(request.id, state));
        } catch (error) {
          json(res, 200, bridgeFailure(request.id, 'network', error.message));
        }
        return;
      }

      if (request.method === 'yt.setConnected') {
        try {
          const state = await authManager.setConnected(request.params?.connected === true);
          json(res, 200, bridgeSuccess(request.id, state));
        } catch (error) {
          json(res, 200, bridgeFailure(request.id, 'network', error.message));
        }
        return;
      }

      if (request.method === 'yt.selectChannel') {
        const channelId = typeof request.params?.channelId === 'string' ? request.params.channelId : '';
        if (!channelId) {
          json(res, 200, bridgeFailure(request.id, 'invalid_request', 'Missing channelId'));
          return;
        }
        try {
          const state = await authManager.selectChannel(channelId);
          json(res, 200, bridgeSuccess(request.id, state));
        } catch (error) {
          json(res, 200, bridgeFailure(request.id, 'invalid_request', error.message));
        }
        return;
      }

      if (request.method === 'lyrics.permissions') {
        const origins = Array.isArray(request.params?.origins) ? request.params.origins : [];
        const granted = [];
        for (const origin of origins) {
          try {
            const target = new URL(origin);
            if (target.origin !== origin) continue;
            if (!(await validateTarget(target, options))) granted.push(origin);
          } catch {
            // Invalid origins are simply not granted.
          }
        }
        json(res, 200, bridgeSuccess(request.id, { granted }));
        return;
      }

      if (request.method === 'lyrics.fetch') {
        const params = request.params || {};
        let target;
        try {
          target = new URL(params.url || '');
        } catch {
          json(res, 200, bridgeFailure(request.id, 'forbidden', 'Invalid lyrics URL'));
          return;
        }
        const targetError = await validateTarget(target, options);
        if (targetError) {
          json(res, 200, bridgeFailure(request.id, 'forbidden', `Lyrics host is not allowed: ${targetError}`));
          return;
        }
        const headers = {};
        for (const [name, value] of Object.entries(params.headers || {})) {
          if (!['authorization', 'cookie', 'host', 'accept-encoding'].includes(name.toLowerCase())) {
            headers[name] = value;
          }
        }
        headers['accept-encoding'] = 'identity';
        try {
          const response = await upstreamExchange(target, 'GET', headers);
          const contentType = response.headers['content-type'] || '';
          const textual = /json|text|javascript|xml/.test(contentType);
          json(res, 200, bridgeSuccess(request.id, {
            status: response.status,
            headers: response.headers,
            body: textual ? response.body.toString('utf8') : response.body.toString('base64'),
            bodyEncoding: textual ? 'text' : 'base64',
            url: target.toString(),
          }));
        } catch (error) {
          json(res, 200, bridgeFailure(request.id, 'network', error.message));
        }
        return;
      }

      if (request.method === 'yt.fetch') {
        const params = request.params || {};
        let target;
        try {
          target = new URL(params.url || '');
        } catch {
          json(res, 400, { error: 'invalid_url' });
          return;
        }
        const targetError = await validateTarget(target, options);
        if (targetError) {
          json(res, 403, { error: targetError });
          return;
        }
        const proxyHeaders = {};
        for (const [name, value] of Object.entries(params.headers || {})) {
          if (!['authorization', 'cookie', 'x-goog-authuser', 'x-goog-pageid', 'x-origin', 'accept-encoding', 'origin', 'referer'].includes(name.toLowerCase())) {
            proxyHeaders[name] = value;
          }
        }
        proxyHeaders['accept-encoding'] = 'identity';
        proxyHeaders.origin = target.origin;
        proxyHeaders.referer = `${target.origin}/`;
        if (params.auth === true) {
          const activeAuth = await authManager.activeRequestAuth();
          if (!activeAuth) {
            json(res, 200, bridgeFailure(request.id, 'unauthenticated', 'Not signed in to YouTube Music on companion proxy'));
            return;
          }
          proxyHeaders.cookie = activeAuth.cookie;
          proxyHeaders.authorization = computeSapisidHash(activeAuth.secret, target.origin);
          proxyHeaders['x-goog-authuser'] = activeAuth.authUser;
          proxyHeaders['x-origin'] = target.origin;
          if (activeAuth.pageId) proxyHeaders['x-goog-pageid'] = activeAuth.pageId;
        }
        const body = params.bodyEncoding === 'base64'
          ? Buffer.from(params.body || '', 'base64')
          : (params.body ?? '');
        try {
          const response = await upstreamExchange(
            target,
            params.method === 'POST' ? 'POST' : 'GET',
            proxyHeaders,
            body,
          );
          const contentType = response.headers['content-type'] || '';
          const textual = /json|text|javascript|xml/.test(contentType);
          json(res, 200, bridgeSuccess(request.id, {
            ...response,
            body: textual ? response.body.toString('utf8') : response.body.toString('base64'),
            bodyEncoding: textual ? 'text' : 'base64',
            url: target.toString(),
          }));
        } catch (error) {
          json(res, 200, bridgeFailure(request.id, 'network', error.message));
        }
        return;
      }

      json(res, 200, {
        channel: 'bitchord-bridge',
        protocol: 1,
        direction: 'to-page',
        id: request.id,
        ok: false,
        error: { code: 'unsupported', message: `Method ${request.method} is unsupported on webOS` },
      });
      return;
    }

    if (requestUrl.pathname !== '/proxy') {
      json(res, 404, { error: 'not_found' });
      return;
    }

    const targetParam = requestUrl.searchParams.get('url');
    let target;
    try {
      target = new URL(targetParam || '');
    } catch {
      json(res, 400, { error: 'invalid_url' });
      return;
    }
    validateTarget(target, options).then((targetError) => {
      if (targetError) {
        json(res, 403, { error: targetError });
        return;
      }
      forwardRequest(req, res, target);
    }).catch(() => json(res, 500, { error: 'validation_failed' }));
  });
}

export function startProxy(env = process.env) {
  const port = Number(env.PORT || 8787);
  const server = createProxyServer(env);
  server.listen(port, '0.0.0.0', () => console.log(`BitChord webOS proxy listening on port ${port}`));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startProxy();
