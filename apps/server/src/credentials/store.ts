// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { asc, eq } from 'drizzle-orm';
import type { Db, DbExecutor } from '../db/client.js';
import { credentials, type CredentialDetails, type CredentialRow } from '../db/schema.js';
import { credentialDataKeyContext as dataKeyContext, credentialValueContext as valueContext } from './contexts.js';
import { generateKey, keyFingerprint, open, seal } from './crypto.js';

/**
 * Names of the credentials the factory uses. They are declared in the shared package, so that
 * the dashboard names them the same way; the store's users take them from here with the store.
 * The service principal's value is described in `service-principal.ts`.
 */
export { CREDENTIAL_NAMES } from '@sigil-factory/shared';

/** What may be shown about a credential. Never includes the value. */
export interface CredentialInfo {
  name: string;
  /** Last characters of the value, for masked display. Empty for short values. */
  hint: string;
  /** What else may be shown, for a credential made of several parts; null for one value. Never a secret. */
  details: CredentialDetails | null;
  expiresAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** False when the credential was sealed with a different master key and cannot be read. */
  readable: boolean;
}

export class CredentialUnreadableError extends Error {
  constructor(name: string) {
    super(`The credential "${name}" was stored with a different master key and must be entered again`);
    this.name = 'CredentialUnreadableError';
  }
}

const HINT_LENGTH = 4;
/** Values shorter than this get no hint, so a hint never reveals a large share of a secret. */
const MIN_LENGTH_FOR_HINT = 16;

/** The last characters of a secret, for masked display; empty for a short one. */
export const secretHint = (secret: string) => (secret.length >= MIN_LENGTH_FOR_HINT ? secret.slice(-HINT_LENGTH) : '');

/**
 * Stores secrets in the database with envelope encryption: every value has its own
 * random data key, and only that data key is encrypted with the master key. The master
 * key is held in memory and never written to the database.
 */
export class CredentialStore {
  private readonly masterKeyId: string;

  constructor(
    private readonly db: Db,
    private readonly masterKey: Buffer,
    private readonly now: () => number = Date.now,
  ) {
    this.masterKeyId = keyFingerprint(masterKey);
  }

  /**
   * Stores or replaces a credential. A replacement gets a fresh data key. A credential made
   * of several parts gives its own `hint` (the part of a secret that may be shown, which the
   * same rule as for one value has made) and `details`; a replacement without them clears them.
   */
  async set(name: string, value: string, options: { expiresAt?: number | null; hint?: string; details?: CredentialDetails | null } = {}): Promise<CredentialInfo> {
    if (value.length === 0) {
      throw new Error('A credential cannot be empty');
    }
    const dataKey = generateKey();
    try {
      const timestamp = this.now();
      const sealed = {
        sealedValue: seal(dataKey, Buffer.from(value, 'utf8'), valueContext(name)),
        sealedDataKey: seal(this.masterKey, dataKey, dataKeyContext(name)),
        masterKeyId: this.masterKeyId,
        hint: options.hint ?? secretHint(value),
        details: options.details ?? null,
        expiresAt: options.expiresAt ?? null,
        updatedAt: timestamp,
      };
      const [row] = await this.db
        .insert(credentials)
        .values({ name, ...sealed, createdAt: timestamp })
        .onConflictDoUpdate({ target: credentials.name, set: sealed })
        .returning();
      return this.describe(row!);
    } finally {
      dataKey.fill(0);
    }
  }

  /** The decrypted value, or null if no credential has that name. */
  async get(name: string): Promise<string | null> {
    const [row] = await this.db.select().from(credentials).where(eq(credentials.name, name));
    if (!row) {
      return null;
    }
    if (row.masterKeyId !== this.masterKeyId) {
      throw new CredentialUnreadableError(name);
    }
    const dataKey = open(this.masterKey, row.sealedDataKey, dataKeyContext(name));
    try {
      return open(dataKey, row.sealedValue, valueContext(name)).toString('utf8');
    } finally {
      dataKey.fill(0);
    }
  }

  async info(name: string): Promise<CredentialInfo | null> {
    const [row] = await this.db.select().from(credentials).where(eq(credentials.name, name));
    return row ? this.describe(row) : null;
  }

  async list(): Promise<CredentialInfo[]> {
    const rows = await this.db.select().from(credentials).orderBy(asc(credentials.name));
    return rows.map((row) => this.describe(row));
  }

  /** Returns false if there was nothing to delete. */
  async delete(name: string): Promise<boolean> {
    const deleted = await this.db.delete(credentials).where(eq(credentials.name, name)).returning({ name: credentials.name });
    return deleted.length > 0;
  }

  /**
   * Moves a credential to another name, inside `within` (a transaction the move is committed
   * with). A value is sealed to its name, so it is opened and sealed again under the new one,
   * with a fresh data key; its hint, details, expiry and creation time go with it. Returns false,
   * and changes nothing, when there is no credential of that name, or it was stored with another
   * master key and cannot be opened: it is left where it is, to be entered again.
   */
  async renameWithin(within: DbExecutor, from: string, to: string): Promise<boolean> {
    const [row] = await within.select().from(credentials).where(eq(credentials.name, from));
    if (!row || row.masterKeyId !== this.masterKeyId) {
      return false;
    }
    const oldKey = open(this.masterKey, row.sealedDataKey, dataKeyContext(from));
    const dataKey = generateKey();
    try {
      const value = open(oldKey, row.sealedValue, valueContext(from));
      try {
        await within.insert(credentials).values({
          ...row,
          name: to,
          sealedValue: seal(dataKey, value, valueContext(to)),
          sealedDataKey: seal(this.masterKey, dataKey, dataKeyContext(to)),
          updatedAt: this.now(),
        });
      } finally {
        value.fill(0);
      }
      await within.delete(credentials).where(eq(credentials.name, from));
      return true;
    } finally {
      oldKey.fill(0);
      dataKey.fill(0);
    }
  }

  private describe(row: CredentialRow): CredentialInfo {
    return {
      name: row.name,
      hint: row.hint,
      details: row.details ?? null,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      readable: row.masterKeyId === this.masterKeyId,
    };
  }
}
