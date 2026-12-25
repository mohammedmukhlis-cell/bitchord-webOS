export const WEBOS_PROXY_KEY = 'bitchord_proxy_url';
export const WEBOS_TOKEN_KEY = 'bitchord_proxy_token';

function readStored(key: string): string {
  try {
    return globalThis.localStorage?.getItem(key)?.trim() || '';
  } catch {
    return '';
  }
}

export function getWebOSProxyUrl(): string {
  return readStored(WEBOS_PROXY_KEY) || (import.meta.env.VITE_PROXY_BASE_URL?.trim() ?? '');
}

export function getWebOSProxyToken(): string {
  return readStored(WEBOS_TOKEN_KEY);
}

export function setWebOSProxyConfig(proxyUrl: string, token: string): void {
  try {
    localStorage.setItem(WEBOS_PROXY_KEY, proxyUrl.trim());
    localStorage.setItem(WEBOS_TOKEN_KEY, token.trim());
  } catch {
    // file:// storage can throw; the in-memory session still uses the previous values.
  }
}

export function proxyAuthHeaders(): Record<string, string> {
  const token = getWebOSProxyToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function isCompanionProxyUrl(url: string): boolean {
  const base = getWebOSProxyUrl().replace(/\/+$/, '');
  return Boolean(base) && (url === base || url.startsWith(`${base}/`));
}

export function proxyUrl(upstream: string): string {
  const base = getWebOSProxyUrl();
  if (!base || !/^https?:\/\//i.test(upstream)) return upstream;
  if (isCompanionProxyUrl(upstream)) return upstream;
  try {
    const url = new URL(`${base.replace(/\/+$/, '')}/proxy`);
    url.searchParams.set('url', upstream);
    return url.toString();
  } catch {
    return upstream;
  }
}

export function proxyFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (isCompanionProxyUrl(input)) {
    const token = getWebOSProxyToken();
    if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(input, { ...init, headers });
}

export function authorizeProxyRequest(request: { uris: string[]; headers: Record<string, string> }): void {
  const token = getWebOSProxyToken();
  if (!token) return;
  if (request.uris.some((uri) => isCompanionProxyUrl(uri))) {
    request.headers.Authorization = `Bearer ${token}`;
  }
}
