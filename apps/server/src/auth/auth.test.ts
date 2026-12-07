// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { hashPassword, unmatchableHash, verifyPassword, WeakPasswordError } from './passwords.js';
import { TEST_PASSWORD_COST } from './testing.js';
import { generateTotpSecret, otpauthUrl, totpCode, totpStep, verifyTotp } from './totp.js';

const PASSWORD = 'correct horse battery';
// The RFC 6238 test secret, "12345678901234567890", in base32.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('passwords', () => {
  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hashPassword(PASSWORD);

    expect(hash.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(hash).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword('correct horse battery!', hash)).toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hashPassword(PASSWORD, TEST_PASSWORD_COST)).not.toBe(await hashPassword(PASSWORD, TEST_PASSWORD_COST));
  });

  it('hashes at a cost that is passed in, stored with the hash, which a check of the password then uses', async () => {
    const hash = await hashPassword(PASSWORD, TEST_PASSWORD_COST);

    expect(hash.startsWith('scrypt$16$1$1$')).toBe(true);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword('correct horse battery!', hash)).toBe(false);
  });

  it('gives a hash at the cost asked for that no password matches', async () => {
    expect(unmatchableHash().startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(unmatchableHash(TEST_PASSWORD_COST).startsWith('scrypt$16$1$1$')).toBe(true);
    expect(await verifyPassword(PASSWORD, unmatchableHash(TEST_PASSWORD_COST))).toBe(false);
    expect(await verifyPassword('', unmatchableHash(TEST_PASSWORD_COST))).toBe(false);
  });

  it('refuses a short password and never matches a malformed hash', async () => {
    await expect(hashPassword('too short')).rejects.toBeInstanceOf(WeakPasswordError);
    expect(await verifyPassword(PASSWORD, 'not-a-hash')).toBe(false);
    expect(await verifyPassword(PASSWORD, 'scrypt$x$y$z$AA==$AA==')).toBe(false);
  });
});

describe('authenticator codes', () => {
  it('matches the RFC 6238 test vectors', () => {
    expect(totpCode(RFC_SECRET, totpStep(59_000))).toBe('287082');
    expect(totpCode(RFC_SECRET, totpStep(1_111_111_109_000))).toBe('081804');
    expect(totpCode(RFC_SECRET, totpStep(1_234_567_890_000))).toBe('005924');
  });

  it('accepts the current code and its neighbours, and nothing else', () => {
    const now = 1_700_000_000_000;
    const step = totpStep(now);

    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), now)).toBe(step);
    expect(verifyTotp(RFC_SECRET, ` ${totpCode(RFC_SECRET, step - 1)} `, now)).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), now)).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 2), now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, '12345', now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, 'abcdef', now)).toBeNull();
  });

  it('refuses a secret that is not base32, and reads one in lower case, spaced or padded', () => {
    expect(() => totpCode('not base32: 0189', 1)).toThrow('The authenticator secret is not valid base32');
    expect(totpCode(` ${RFC_SECRET.toLowerCase()} ==`, totpStep(59_000))).toBe('287082');
  });

  it('does not accept a code at or before a step already used', () => {
    const now = 1_700_000_000_000;
    const step = totpStep(now);

    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), now, step)).toBeNull();
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), now, step)).toBe(step + 1);
  });

  it('generates secrets an authenticator app accepts', () => {
    const secret = generateTotpSecret();

    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(totpCode(secret, 1)).toMatch(/^\d{6}$/);
    expect(otpauthUrl('ana@example.com', secret)).toBe(
      `otpauth://totp/Sigil%20Factory%3Aana%40example.com?secret=${secret}&issuer=Sigil%20Factory&algorithm=SHA1&digits=6&period=30`,
    );
    // A deployment with a name of its own is listed under it; whatever the name holds stays inside its part of the address.
    expect(otpauthUrl('ana', secret, 'Acme & Co: Forge')).toBe(`otpauth://totp/Acme%20%26%20Co%3A%20Forge%3Aana?secret=${secret}&issuer=Acme%20%26%20Co%3A%20Forge&algorithm=SHA1&digits=6&period=30`);
  });
});
