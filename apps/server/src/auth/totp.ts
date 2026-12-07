// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Time-based one-time passwords as authenticator apps implement them: RFC 6238, SHA-1, 6 digits, 30 seconds. */
const STEP_SECONDS = 30;
const DIGITS = 6;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** A new secret, in the base32 form authenticator apps accept. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export const totpStep = (timestampMs: number) => Math.floor(timestampMs / 1000 / STEP_SECONDS);

/** The code for one time step. */
export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * Checks a code against the current time step and one step either side, to allow for
 * clock drift. Returns the step it matched, or null. Steps at or before `afterStep` are
 * not accepted, so a code cannot be replayed.
 */
export function verifyTotp(secret: string, code: string, nowMs: number, afterStep = 0): number | null {
  const candidate = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(candidate)) {
    return null;
  }
  const current = totpStep(nowMs);
  for (const step of [current, current - 1, current + 1]) {
    if (step > afterStep && timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(candidate))) {
      return step;
    }
  }
  return null;
}

/** The address an authenticator app reads from a QR code, or accepts typed in. */
export function otpauthUrl(username: string, secret: string, issuer = 'Sigil Factory'): string {
  const label = encodeURIComponent(`${issuer}:${username}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

function base32Encode(bytes: Buffer): string {
  let bits = '';
  for (const byte of bytes) {
    bits += byte.toString(2).padStart(8, '0');
  }
  let out = '';
  for (let index = 0; index < bits.length; index += 5) {
    out += ALPHABET[Number.parseInt(bits.slice(index, index + 5).padEnd(5, '0'), 2)];
  }
  return out;
}

function base32Decode(text: string): Buffer {
  let bits = '';
  for (const char of text.toUpperCase().replace(/[=\s]/g, '')) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) {
      throw new Error('The authenticator secret is not valid base32');
    }
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return Buffer.from(bytes);
}
