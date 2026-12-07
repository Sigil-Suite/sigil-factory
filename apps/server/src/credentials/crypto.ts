// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/** AES-256-GCM with a random 96-bit nonce per message. */
const ALGORITHM = 'aes-256-gcm';
export const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export class DecryptionError extends Error {
  constructor() {
    super('The value could not be decrypted: wrong key, or the stored data was altered');
    this.name = 'DecryptionError';
  }
}

export function generateKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

/**
 * Encrypts `plaintext` and returns `nonce.ciphertext.tag`, each part base64.
 * `context` is authenticated but not encrypted: opening with a different context fails,
 * which stops a sealed value from being moved to another row.
 */
export function seal(key: Buffer, plaintext: Buffer, context: string): string {
  assertKey(key);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return [nonce, ciphertext, cipher.getAuthTag()].map((part) => part.toString('base64')).join('.');
}

/** Reverses `seal`. Throws DecryptionError on a wrong key, wrong context or altered data. */
export function open(key: Buffer, sealed: string, context: string): Buffer {
  assertKey(key);
  const parts = sealed.split('.').map((part) => Buffer.from(part, 'base64'));
  const [nonce, ciphertext, tag] = parts;
  if (parts.length !== 3 || !nonce || !ciphertext || !tag || nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) {
    throw new DecryptionError();
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, key, nonce);
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new DecryptionError();
  }
}

/** A short, stable fingerprint of a key, safe to store next to data it protects. */
export function keyFingerprint(key: Buffer): string {
  assertKey(key);
  return createHash('sha256').update('sigil-factory/key-id/').update(key).digest('hex').slice(0, 16);
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) {
    throw new Error(`Encryption keys must be ${KEY_BYTES} bytes`);
  }
}
