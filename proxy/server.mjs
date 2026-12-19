import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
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

function json(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
  });
  res.end(JSON.stringify(body));
}

function readJson(req, limit = 10 * 1024 * 1024) {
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
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error('invalid_json'));
      }
    });
  });
}

function auth(req, requestUrl, bearerToken) {
  if (!bearerToken) return true;
  const provided = requestUrl.searchParams.get('token') ||
    req.headers.authorization?.replace(/^Bearer\s+/i, '') ||
    '';
  return provided === bearerToken;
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

  return http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'Authorization, Content-Type, Range, Accept, X-Goog-AuthUser, X-Goog-PageId',
      });
      res.end();
      return;
    }
    if (!['GET', 'POST'].includes(req.method || '')) {
      json(res, 405, { error: 'method_not_allowed' });
      return;
    }

    const requestUrl = new URL(req.url || '/', 'http://localhost');
    if (!auth(req, requestUrl, bearerToken)) {
      json(res, 401, { error: 'unauthorized' });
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
        json(res, 200, {
          channel: 'bitchord-bridge',
          protocol: 1,
          direction: 'to-page',
          id: request.id,
          ok: true,
          result: {
            version: 'webos-proxy',
            protocol: 1,
            browser: 'chromium',
            capabilities: ['yt', 'yt.auth', 'lyrics'],
          },
        });
        return;
      }

      if (request.method === 'yt.authState') {
        json(res, 200, bridgeSuccess(request.id, {
          browserSignedIn: false,
          connected: false,
          signedIn: false,
          accounts: [],
          active: null,
          problem: null,
        }));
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
          if (!['authorization', 'cookie', 'x-goog-authuser', 'x-goog-pageid', 'accept-encoding', 'origin', 'referer'].includes(name.toLowerCase())) {
            proxyHeaders[name] = value;
          }
        }
        proxyHeaders['accept-encoding'] = 'identity';
        proxyHeaders.origin = 'https://music.youtube.com';
        proxyHeaders.referer = 'https://music.youtube.com/';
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
