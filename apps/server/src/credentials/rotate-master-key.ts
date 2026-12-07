// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { AuditAction } from '@sigil-factory/shared';
import type { Db } from '../db/client.js';
import { appendAuditEntry } from '../audit/writer.js';
import { credentials, users } from '../db/schema.js';
import { generateKey } from './crypto.js';
import { loadMasterKey } from './master-key.js';
import { countItems, planRotation, surveyRotation, verifyRotation, type ItemNames, type RotationSurvey, type SealedRows } from './rotation.js';

/** The actor the admin command's own entries in the audit log are recorded under. */
export const ADMIN_COMMAND_ACTOR = 'admin-command';
export const ROTATE_ACTION = 'master-key.rotate' satisfies AuditAction;

/** A rotation that could not be done. The database is as it was and no new key file is left. */
export class RotationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RotationError';
  }
}

export type RotationResult =
  | { outcome: 'rotated'; oldKeyId: string; newKeyId: string; newKeyFile: string; rotated: ItemNames; unreadable: ItemNames }
  /** Something cannot be read with the current key; nothing was changed and no file was written. */
  | { outcome: 'refused'; unreadable: ItemNames };

type Reader = Pick<Db, 'select'>;

async function readSealedRows(db: Reader): Promise<SealedRows> {
  return {
    credentials: await db
      .select({ name: credentials.name, sealedValue: credentials.sealedValue, sealedDataKey: credentials.sealedDataKey, masterKeyId: credentials.masterKeyId })
      .from(credentials)
      .orderBy(credentials.name),
    users: await db.select({ username: users.username, sealedTotpSecret: users.sealedTotpSecret }).from(users).orderBy(users.username),
  };
}

/** What a rotation would do, without doing it. Changes nothing. */
export async function checkRotation(db: Db, currentKey: Buffer): Promise<RotationSurvey> {
  return surveyRotation(currentKey, await readSealedRows(db));
}

/**
 * Makes a new master key, writes it to `newKeyFile` and seals everything the current key
 * can read with it. All of it happens or none of it does:
 *
 * - The database is changed in one transaction, which holds the write lock from its first
 *   statement, so nothing else can write between the read and the commit.
 * - The new key file is written, and read back, before the first row is changed, so the
 *   database is never sealed with a key that is not on disk.
 * - Before the commit, the rows are read back and every one is checked against what the
 *   old key gave. If anything is wrong, or anything throws, the transaction is rolled back
 *   and the new key file is removed.
 */
export async function rotateMasterKey(options: {
  db: Db;
  currentKey: Buffer;
  newKeyFile: string;
  skipUnreadable?: boolean;
  now?: () => number;
}): Promise<RotationResult> {
  const { db, currentKey } = options;
  const target = path.resolve(options.newKeyFile);
  let wroteFile = false;

  try {
    return await db.transaction(async (tx): Promise<RotationResult> => {
      const before = await readSealedRows(tx);
      const { unreadable } = surveyRotation(currentKey, before);
      if (countItems(unreadable) > 0 && !options.skipUnreadable) {
        return { outcome: 'refused', unreadable };
      }

      const newKey = writeNewKeyFile(target);
      wroteFile = true;
      const plan = planRotation(currentKey, newKey, before, { skipUnreadable: options.skipUnreadable });
      // The survey above already refused; this only narrows the type.
      if (plan.outcome === 'refused') {
        throw new RotationError('Something became unreadable while the key was being rotated');
      }

      for (const row of plan.credentials) {
        await tx.update(credentials).set({ sealedDataKey: row.sealedDataKey, masterKeyId: row.masterKeyId }).where(eq(credentials.name, row.name));
      }
      for (const row of plan.users) {
        await tx.update(users).set({ sealedTotpSecret: row.sealedTotpSecret }).where(eq(users.username, row.username));
      }

      const problems = verifyRotation(currentKey, newKey, before, await readSealedRows(tx));
      if (problems.length > 0) {
        throw new RotationError(`The re-sealed data did not check out (${problems.join('; ')})`);
      }

      const rotated = { credentials: plan.credentials.map((row) => row.name), users: plan.users.map((row) => row.username) };
      // Inside this transaction, so the entry joins the hash chain and is committed or rolled back with the rotation.
      await appendAuditEntry(tx, {
        at: (options.now ?? Date.now)(),
        actor: ADMIN_COMMAND_ACTOR,
        action: ROTATE_ACTION,
        // Fingerprints and counts only: never key material.
        detail: {
          oldKeyFingerprint: plan.oldKeyId,
          newKeyFingerprint: plan.newKeyId,
          credentials: rotated.credentials.length,
          authenticatorSecrets: rotated.users.length,
          leftUnreadable: countItems(plan.unreadable),
        },
      });
      return { outcome: 'rotated', oldKeyId: plan.oldKeyId, newKeyId: plan.newKeyId, newKeyFile: target, rotated, unreadable: plan.unreadable };
    });
  } catch (error) {
    if (wroteFile) {
      fs.rmSync(target, { force: true });
    }
    throw error;
  }
}

/**
 * Writes a new key the way `generate-master-key` does (base64, never over an existing
 * file, readable by its owner only) and returns the key as read back from the file, so
 * what seals the database is what the service will load.
 */
function writeNewKeyFile(target: string): Buffer {
  const key = generateKey();
  try {
    fs.writeFileSync(target, `${key.toString('base64')}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new RotationError(
      code === 'EEXIST'
        ? `${target} already exists and was left alone; give the name of a file that does not exist yet`
        : `The new key file ${target} could not be written: ${(error as Error).message}`,
    );
  }
  let loaded: Buffer | null = null;
  try {
    loaded = loadMasterKey({ file: target });
  } catch {
    // Handled below: a file that does not read back is removed.
  }
  if (!loaded || !loaded.equals(key)) {
    fs.rmSync(target, { force: true });
    throw new RotationError(`The new key file ${target} did not read back as it was written`);
  }
  key.fill(0);
  return loaded;
}
