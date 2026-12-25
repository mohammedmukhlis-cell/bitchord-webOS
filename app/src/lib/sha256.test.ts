import { describe, expect, it } from 'vitest';
import { sha256Fallback, sha256Hex } from './sha256';

describe('sha256Hex', () => {
  it('matches the SHA-256 test vector for abc', async () => {
    await expect(sha256Hex('abc')).resolves.toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('matches the fallback digest when Web Crypto is unavailable', async () => {
    const encoded = new TextEncoder();
    expect(sha256Fallback(encoded.encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Fallback(encoded.encode(''))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});
