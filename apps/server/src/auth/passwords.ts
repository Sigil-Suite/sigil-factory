// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/** scrypt's cost parameters. Stored with every hash, so they can be raised later without breaking old ones. */
export interface PasswordCost {
  N: number;
  r: number;
  p: number;
}

/**
 * The cost every password is hashed at. It is the default wherever a cost can be passed, and
 * nothing reads another from the environment or a request: only a test passes a lower one,
 * in code, to keep its sign-ins quick.
 */
export const PASSWORD_COST: Readonly<PasswordCost> = Object.freeze({ N: 16_384, r: 8, p: 1 });
const KEY_BYTES = 32;
const SALT_BYTES = 16;

export const MIN_PASSWORD_LENGTH = 12;

export class WeakPasswordError extends Error {
  constructor() {
    super(`A password must be at least ${MIN_PASSWORD_LENGTH} characters long`);
    this.name = 'WeakPasswordError';
  }
}

function derive(password: string, salt: Buffer, n: number, r: number, p: number, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, length, { N: n, r, p }, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

/** Hashes a password for storage, at `PASSWORD_COST` unless a test asks for less. Throws WeakPasswordError if it is too short. */
export async function hashPassword(password: string, cost: PasswordCost = PASSWORD_COST): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new WeakPasswordError();
  }
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, cost.N, cost.r, cost.p, KEY_BYTES);
  return ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64'), key.toString('base64')].join('$');
}

/**
 * A stored hash that no password matches, at `cost`: checking a password against it takes as
 * long as against a real one, so that the time a sign-in takes does not say who exists.
 */
export function unmatchableHash(cost: PasswordCost = PASSWORD_COST): string {
  return ['scrypt', cost.N, cost.r, cost.p, 'AAAAAAAAAAAAAAAAAAAAAA==', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='].join('$');
}

/** Checks a password against a stored hash, in constant time. A malformed hash never matches. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !n || !r || !p || !salt || !hash) {
    return false;
  }
  const expected = Buffer.from(hash, 'base64');
  try {
    const actual = await derive(password, Buffer.from(salt, 'base64'), Number(n), Number(r), Number(p), expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
