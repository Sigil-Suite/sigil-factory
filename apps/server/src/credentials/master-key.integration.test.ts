// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateKey } from './crypto.js';
import { loadMasterKey, MasterKeyError, SYSTEMD_CREDENTIAL_NAME } from './master-key.js';

describe('loadMasterKey', () => {
  let dir: string;
  const key = generateKey();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-key-'));
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const write = (name: string, content: string | Buffer) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
  };

  it('returns null when no location is configured', () => {
    expect(loadMasterKey({})).toBeNull();
  });

  it('reads a base64 key file, ignoring the trailing newline', () => {
    const file = write('key', `${key.toString('base64')}\n`);

    expect(loadMasterKey({ file })?.equals(key)).toBe(true);
  });

  it('reads a raw 32-byte key file', () => {
    const file = write('key', key);

    expect(loadMasterKey({ file })?.equals(key)).toBe(true);
  });

  it('reads the key systemd provides', () => {
    write(SYSTEMD_CREDENTIAL_NAME, key.toString('base64'));

    expect(loadMasterKey({ credentialsDirectory: dir })?.equals(key)).toBe(true);
  });

  it('prefers the explicit file over the systemd credential', () => {
    const other = generateKey();
    write(SYSTEMD_CREDENTIAL_NAME, other.toString('base64'));
    const file = write('key', key.toString('base64'));

    expect(loadMasterKey({ file, credentialsDirectory: dir })?.equals(key)).toBe(true);
  });

  it('returns null when systemd provides no key for this service', () => {
    expect(loadMasterKey({ credentialsDirectory: dir })).toBeNull();
  });

  it('fails when an explicitly configured file is missing', () => {
    expect(() => loadMasterKey({ file: path.join(dir, 'missing') })).toThrow(MasterKeyError);
  });

  it.each([
    ['too short', Buffer.alloc(16).toString('base64')],
    ['not base64', 'this is not a key at all, just some words'],
    ['empty', ''],
  ])('rejects a key file that is %s', (_name, content) => {
    const file = write('key', content);

    expect(() => loadMasterKey({ file })).toThrow(MasterKeyError);
  });
});
