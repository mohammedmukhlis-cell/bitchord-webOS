import {
  BRIDGE_CHANNEL,
  BRIDGE_PROTOCOL,
  type Bridge,
  type BridgeMethod,
  type BridgeResponse,
  type DetectedExtension,
  type ParamsOf,
  type ResultOf,
} from '@bitchord/shared/bridge';
import { getWebOSProxyUrl, getWebOSProxyToken } from '@/utils/webosProxy';

let nextId = 0;

export function createWebOSBridge(): Bridge | null {
  const proxy = getWebOSProxyUrl();
  if (!proxy) return null;
  return {
    transport: 'relay',
    async call<M extends BridgeMethod>(
      method: M,
      params: ParamsOf<M>,
      options?: { timeoutMs?: number; signal?: AbortSignal },
    ): Promise<ResultOf<M>> {
      const id = `${Date.now().toString(36)}-${nextId++}`;
      const request = {
        channel: BRIDGE_CHANNEL,
        protocol: BRIDGE_PROTOCOL,
        direction: 'to-extension',
        id,
        method,
        params,
      };
      const url = new URL(`${proxy.replace(/\/+$/, '')}/bridge`);
      const token = getWebOSProxyToken();
      const controller = new AbortController();
      const abort = () => controller.abort();
      options?.signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? 30_000);
      try {
        const response = await fetch(url.toString(), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(request),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`webOS bridge HTTP ${response.status}`);
        const data = await response.json() as BridgeResponse<M>;
        if (!data || data.id !== id) throw new Error('Malformed webOS bridge response');
        if (data.ok) return data.result;
        throw Object.assign(new Error(data.error.message), { code: data.error.code });
      } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', abort);
      }
    },
    subscribe() {
      return () => {};
    },
  };
}

export async function detectWebOSExtension(): Promise<DetectedExtension | null> {
  const bridge = createWebOSBridge();
  if (!bridge) return null;
  try {
    const info = await bridge.call('ping', {}, { timeoutMs: 5000 });
    return { bridge, info };
  } catch {
    return null;
  }
}
