import { describe, expect, it } from 'vitest';
import { shouldProxyEngineRequest, shouldSeekCombinedAudio } from './webosSabrProxy';

describe('webOS SABR proxy path', () => {
  it('does not rewrite Shaka URIs while the SABR adapter is attached', () => {
    expect(shouldProxyEngineRequest({ proxyMedia: false, webOS: true, sabrActive: true })).toBe(false);
    expect(shouldProxyEngineRequest({ proxyMedia: false, webOS: true, sabrActive: false })).toBe(true);
    expect(shouldProxyEngineRequest({ proxyMedia: true, webOS: true, sabrActive: false })).toBe(true);
  });
});

describe('combined playback handoff', () => {
  it('does not seek the next track to the previous video timestamp', () => {
    expect(shouldSeekCombinedAudio(false, true, false)).toBe(false);
    expect(shouldSeekCombinedAudio(true, true, true)).toBe(true);
  });
});
