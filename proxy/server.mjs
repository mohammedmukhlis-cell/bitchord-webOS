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

function forwardRequest(req, res, target, options) {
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
            capabilities: ['yt', 'addon', 'lyrics'],
          },
        });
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
        const signed = params.auth === true;
        const innerTube = /youtubei\/v1\//.test(target.pathname);
        if (signed && !innerTube) {
          json(res, 200, {
            channel: 'bitchord-bridge',
            protocol: 1,
            direction: 'to-page',
            id: request.id,
            ok: false,
            error: { code: 'unauthenticated', message: 'Signed YouTube accounts are unavailable without the browser extension.' },
          });
          return;
        }
        const proxyReq = {
          method: params.method === 'POST' ? 'POST' : 'GET',
          headers: {
            ...params.headers,
            origin: 'https://music.youtube.com',
            referer: 'https://music.youtube.com/',
          },
        };
        delete proxyReq.headers.authorization;
        delete proxyReq.headers.cookie;
        delete proxyReq.headers['x-goog-authuser'];
        delete proxyReq.headers['x-goog-pageid'];
        const body = params.bodyEncoding === 'base64'
          ? Buffer.from(params.body || '', 'base64')
          : (params.body ?? '');
        const transport = target.protocol === 'https:' ? https : http;
        const upstream = transport.request(target, {
          method: proxyReq.method,
          headers: proxyReq.headers,
        }, (upstreamRes) => {
          const chunks = [];
          upstreamRes.on('data', (chunk) => chunks.push(chunk));
          upstreamRes.on('end', () => {
            const bytes = Buffer.concat(chunks);
            const contentType = upstreamRes.headers['content-type'] || '';
            const textual = /json|text|javascript|xml/.test(contentType);
            json(res, 200, {
              channel: 'bitchord-bridge',
              protocol: 1,
              direction: 'to-page',
              id: request.id,
              ok: true,
              result: {
                status: upstreamRes.statusCode || 502,
                headers: Object.fromEntries(Object.entries(upstreamRes.headers).map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : String(value ?? '')])),
                body: textual ? bytes.toString('utf8') : bytes.toString('base64'),
                bodyEncoding: textual ? 'text' : 'base64',
                url: target.toString(),
              },
            });
          });
        });
        upstream.on('error', (error) => {
          json(res, 200, {
            channel: 'bitchord-bridge',
            protocol: 1,
            direction: 'to-page',
            id: request.id,
            ok: false,
            error: { code: 'network', message: error.message },
          });
        });
        if (body) upstream.write(body);
        upstream.end();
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
      if (req.method === 'POST') {
        forwardRequest(req, res, target, options);
      } else {
        forwardRequest(req, res, target, options);
      }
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
