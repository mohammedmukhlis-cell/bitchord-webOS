import type { Bridge, DetectedExtension } from '@bitchord/shared/bridge';
import { queryClient } from '@/lib/queryClient';
import { extensionQueryKey } from './useExtension';
import { createWebOSBridge } from './webosBridge';
import { config } from '@/config';

/** The detected extension's bridge, for code outside React; null when it isn't installed. */
export function getBridge(): Bridge | null {
  if (config.webOS) return createWebOSBridge();
  return queryClient.getQueryData<DetectedExtension | null>(extensionQueryKey)?.bridge ?? null;
}
