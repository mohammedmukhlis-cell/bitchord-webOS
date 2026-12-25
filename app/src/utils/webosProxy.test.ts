import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getWebOSProxyUrl, proxyUrl, setWebOSProxyConfig } from './webosProxy';

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

describe('webOS proxy URLs', () => {
  beforeEach(() => vi.stubGlobal('localStorage', new MemoryStorage()));
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('routes YouTube media hosts through the configured proxy', () => {
    setWebOSProxyConfig('http://192.168.1.10:8787/', 'tv-token');
    const proxied = new URL(proxyUrl('https://rr.googlevideo.com/videoplayback?id=track'));

    expect(getWebOSProxyUrl()).toBe('http://192.168.1.10:8787/');
    expect(proxied.origin).toBe('http://192.168.1.10:8787');
    expect(proxied.pathname).toBe('/proxy');
    expect(proxied.searchParams.get('url')).toBe('https://rr.googlevideo.com/videoplayback?id=track');
    expect(proxied.searchParams.get('token')).toBeNull();
    expect(proxyUrl(proxied.toString())).toBe(proxied.toString());
  });

  it('adds Authorization when fetching a companion proxy URL', async () => {
    setWebOSProxyConfig('http://192.168.1.10:8787', 'tv-token');
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tv-token');
      return new Response('ok');
    });
    vi.stubGlobal('fetch', fetchMock);
    const { proxyFetch } = await import('./webosProxy');
    await proxyFetch('http://192.168.1.10:8787/proxy?url=https://example.test/a');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
