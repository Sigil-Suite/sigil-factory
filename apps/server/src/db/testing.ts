// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient, type Client, type Transaction } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { BUSY_TIMEOUT_MS, openDatabase, type Db, type DbHandle } from './client.js';
import * as schema from './schema.js';

/** Opens a migrated database in a fresh temporary folder; `close` also deletes the folder. `file` is the database file. */
export async function openTestDatabase(): Promise<DbHandle & { file: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-test-'));
  const file = path.join(dir, 'factory.db');
  const handle = await openDatabase(file);
  return {
    db: handle.db,
    file,
    close: () => {
      handle.close();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // On Windows the database file can stay locked briefly after close.
        // The folder is in the OS temp directory, so leaving it behind is harmless.
      }
    },
  };
}

const sqlOf = (statement: unknown) => (typeof statement === 'string' ? statement : (statement as { sql: string }).sql);

/** The client, or a transaction it opened, with the SQL of every statement it is given added to `statements`. */
function recording<T extends Client | Transaction>(target: T, statements: string[]): T {
  return new Proxy(target, {
    get(object, property) {
      const value: unknown = Reflect.get(object, property, object);
      if (typeof value !== 'function') {
        return value;
      }
      return (...args: unknown[]) => {
        if (property === 'execute') {
          statements.push(sqlOf(args[0]));
        } else if (property === 'batch') {
          statements.push(...(args[0] as unknown[]).map(sqlOf));
        }
        const result: unknown = Reflect.apply(value, object, args);
        return property === 'transaction' ? (result as Promise<Transaction>).then((transaction) => recording(transaction, statements)) : result;
      };
    },
  });
}

/**
 * A second handle on a test database, already migrated, that records the SQL of every
 * statement run through it, one by one whether it ran alone, in a batch or in a
 * transaction. For a test that counts what something reads: hand it `db`.
 */
export function recordingDatabase(file: string): { db: Db; statements: string[]; close(): void } {
  const statements: string[] = [];
  const client = createClient({ url: pathToFileURL(file).href, timeout: BUSY_TIMEOUT_MS });
  return { db: drizzle(recording(client, statements), { schema }), statements, close: () => client.close() };
}
