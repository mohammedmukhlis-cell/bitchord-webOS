// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebOSBridge } from './webosBridge';
import { setWebOSProxyConfig } from '@/utils/webosProxy';

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

describe('webOS bridge auth', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryStorage());
    setWebOSProxyConfig('http://192.168.1.10:8787', 'tv-token');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends the bearer token as Authorization and never puts it on the URL', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toBe('http://192.168.1.10:8787/bridge');
      expect(url).not.toContain('token=');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tv-token');
      return new Response(JSON.stringify({
        channel: 'bitchord-bridge',
        protocol: 1,
        direction: 'to-page',
        id: JSON.parse(String(init?.body)).id,
        ok: true,
        result: { name: 'BitChord', version: 'webos-proxy', protocol: 1, browser: 'chromium', capabilities: ['yt'] },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const bridge = createWebOSBridge();
    await expect(bridge?.call('ping', {})).resolves.toMatchObject({ browser: 'chromium' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
