export const WEBOS_PROXY_KEY = 'bitchord_proxy_url';
export const WEBOS_TOKEN_KEY = 'bitchord_proxy_token';

export function getWebOSProxyUrl(): string {
  const stored = localStorage.getItem(WEBOS_PROXY_KEY)?.trim();
  return stored || (import.meta.env.VITE_PROXY_BASE_URL?.trim() ?? '');
}

export function getWebOSProxyToken(): string {
  return localStorage.getItem(WEBOS_TOKEN_KEY)?.trim() || '';
}

export function setWebOSProxyConfig(proxyUrl: string, token: string): void {
  localStorage.setItem(WEBOS_PROXY_KEY, proxyUrl.trim());
  localStorage.setItem(WEBOS_TOKEN_KEY, token.trim());
}

export function proxyUrl(upstream: string): string {
  const base = getWebOSProxyUrl();
  if (!base || !/^https?:\/\//i.test(upstream)) return upstream;
  try {
    const url = new URL(`${base.replace(/\/+$/, '')}/proxy`);
    url.searchParams.set('url', upstream);
    const token = getWebOSProxyToken();
    if (token) url.searchParams.set('token', token);
    return url.toString();
  } catch {
    return upstream;
  }
}
