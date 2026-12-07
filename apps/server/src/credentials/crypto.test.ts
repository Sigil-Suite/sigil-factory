// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { DecryptionError, generateKey, keyFingerprint, open, seal } from './crypto.js';

describe('seal and open', () => {
  const key = generateKey();
  const secret = Buffer.from('a secret value', 'utf8');

  it('round-trips a value', () => {
    expect(open(key, seal(key, secret, 'ctx'), 'ctx').toString('utf8')).toBe('a secret value');
  });

  it('produces different output each time', () => {
    expect(seal(key, secret, 'ctx')).not.toBe(seal(key, secret, 'ctx'));
  });

  it('does not contain the plaintext', () => {
    expect(seal(key, secret, 'ctx')).not.toContain(secret.toString('base64'));
  });

  it('fails with the wrong key', () => {
    expect(() => open(generateKey(), seal(key, secret, 'ctx'), 'ctx')).toThrow(DecryptionError);
  });

  it('fails with a different context', () => {
    expect(() => open(key, seal(key, secret, 'ctx'), 'other')).toThrow(DecryptionError);
  });

  it('fails when the data was altered', () => {
    const [nonce, ciphertext, tag] = seal(key, secret, 'ctx').split('.') as [string, string, string];
    const flipped = Buffer.from(ciphertext, 'base64');
    flipped[0] = flipped[0]! ^ 1;

    expect(() => open(key, [nonce, flipped.toString('base64'), tag].join('.'), 'ctx')).toThrow(DecryptionError);
    expect(() => open(key, 'not-a-sealed-value', 'ctx')).toThrow(DecryptionError);
  });

  it('rejects keys of the wrong length', () => {
    expect(() => seal(Buffer.alloc(16), secret, 'ctx')).toThrow('32 bytes');
  });
});

describe('keyFingerprint', () => {
  it('is stable for a key and different between keys', () => {
    const key = generateKey();

    expect(keyFingerprint(key)).toBe(keyFingerprint(Buffer.from(key)));
    expect(keyFingerprint(key)).not.toBe(keyFingerprint(generateKey()));
    expect(keyFingerprint(key)).toMatch(/^[0-9a-f]{16}$/);
  });
});
