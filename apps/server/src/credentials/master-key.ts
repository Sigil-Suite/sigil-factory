// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { KEY_BYTES } from './crypto.js';

/** File name of the master key inside systemd's credentials directory. */
export const SYSTEMD_CREDENTIAL_NAME = 'sigil-factory-master-key';

export class MasterKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MasterKeyError';
  }
}

export interface MasterKeyLocation {
  /** Explicit path of the key file (`SIGIL_FACTORY_MASTER_KEY_FILE`). Takes precedence. */
  file?: string;
  /** systemd's `$CREDENTIALS_DIRECTORY`, set when the unit uses `LoadCredentialEncrypted=`. */
  credentialsDirectory?: string;
}

/**
 * Reads the master key from a file outside the database: an explicit path, or the
 * credential systemd decrypted for this service. The key itself is never taken from an
 * environment variable. Returns null when no location is configured, in which case the
 * credential store stays locked.
 */
export function loadMasterKey(location: MasterKeyLocation): Buffer | null {
  const file =
    location.file ??
    (location.credentialsDirectory ? path.join(location.credentialsDirectory, SYSTEMD_CREDENTIAL_NAME) : undefined);
  if (!file) {
    return null;
  }

  let raw: Buffer;
  try {
    raw = fs.readFileSync(file);
  } catch (error) {
    if (!location.file && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      // systemd provides other credentials but not ours: same as not configured.
      return null;
    }
    throw new MasterKeyError(`The master key file ${file} could not be read: ${(error as Error).message}`);
  }
  return parseMasterKey(raw, file);
}

/** Accepts the key as 32 raw bytes or as base64 text (what `openssl rand -base64 32` writes). */
export function parseMasterKey(raw: Buffer, source = 'the master key'): Buffer {
  if (raw.length === KEY_BYTES) {
    return raw;
  }
  const text = raw.toString('utf8').trim();
  const decoded = Buffer.from(text, 'base64');
  if (decoded.length !== KEY_BYTES || decoded.toString('base64') !== text) {
    throw new MasterKeyError(`${source} must hold ${KEY_BYTES} bytes, raw or base64-encoded`);
  }
  return decoded;
}
