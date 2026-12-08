// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient, type Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { sql } from 'drizzle-orm';
import { sealUnchainedEntries } from '../audit/writer.js';
import * as schema from './schema.js';
import { serialiseWrites, WriteQueue, type WriteScope } from './write-queue.js';

export type Db = LibSQLDatabase<typeof schema>;
/** A transaction open on the database: what `db.transaction` hands its callback. */
export type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];
/** The database, or a transaction open on it: what a repository runs its statements on. */
export type DbExecutor = Db | DbTransaction;

export interface DbHandle {
  db: Db;
  close(): void;
}

/** Folder holding the generated SQL migrations: `apps/server/drizzle`, next to `src` and `dist`. */
export const MIGRATIONS_FOLDER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle');

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

/**
 * Writes a complete, consistent copy of the database to `file`. It is safe while the
 * service is running: SQLite takes the copy inside one read, so it never holds half of a
 * change. An existing file is never overwritten.
 */
export async function backupDatabase(db: Db, file: string): Promise<{ file: string; bytes: number }> {
  const target = path.resolve(file);
  if (fs.existsSync(target)) {
    throw new BackupError(`${target} already exists; choose a new file name, since a backup never overwrites a file`);
  }
  if (!fs.existsSync(path.dirname(target))) {
    throw new BackupError(`The folder ${path.dirname(target)} does not exist`);
  }
  await db.run(sql`VACUUM INTO ${target}`);
  // The copy holds the encrypted credentials, so only its owner may read it.
  fs.chmodSync(target, 0o600);
  return { file: target, bytes: fs.statSync(target).size };
}

/**
 * How long a statement waits for another process's write lock before it fails, on every
 * connection. Writes in this process do not wait on SQLite at all: they take turns first
 * (`db/write-queue.ts`).
 */
export const BUSY_TIMEOUT_MS = 5000;

/** The most connections the client's pool opens to the file (libsql's own default, given so that each can be set up). */
export const POOL_CONNECTIONS = 20;

/**
 * SQLite's `synchronous` on every connection: NORMAL, under WAL. A commit then writes the
 * WAL without waiting for the disk to confirm it (`fsync`); the WAL is synced at each
 * checkpoint. With FULL, libsql's default, every commit waited for the disk on the event
 * loop, behind whatever a job's build had queued, and the service stopped answering (bug
 * 699). The database stays consistent either way; what NORMAL gives up is the last commits
 * before a power cut or a crash of the machine itself, not of the service (docs/internals.md).
 */
export const SYNCHRONOUS = 'NORMAL';

/** Opens (creating if needed) the SQLite database file and applies pending migrations. */
export async function openDatabase(databasePath: string): Promise<DbHandle> {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  // The client keeps a pool of connections: two statements at once, or anything beside an
  // open transaction, run on a second connection. A PRAGMA set with `execute` reaches only
  // the connection that ran it, so the busy timeout is given here, where every connection
  // gets it. Without it a pooled connection fails at once when another process (the admin
  // command, say) holds the write lock, instead of waiting.
  const client = createClient({ url: pathToFileURL(databasePath).href, timeout: BUSY_TIMEOUT_MS, concurrency: POOL_CONNECTIONS });
  // Kept in the file itself, so one statement is enough.
  await client.execute('PRAGMA journal_mode = WAL');
  // `synchronous` is not kept in the file, and no client option sets it, so it is set on every
  // connection the pool will have: statements started together each borrow a connection of
  // their own, opening one where none is idle, and the pool keeps them all for later use.
  await Promise.all(Array.from({ length: POOL_CONNECTIONS }, () => client.execute(`PRAGMA synchronous = ${SYNCHRONOUS}`)));
  // libsql switches foreign keys on for every connection it opens; this says so for the
  // first one in case that default ever changes. `client.integration.test.ts` checks them all.
  await client.execute('PRAGMA foreign_keys = ON');

  const db = serialisedDatabase(client);
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  // Audit entries from before the hash chain join it here, once, before anything can write a new one.
  await sealUnchainedEntries(db);

  return { db, close: () => client.close() };
}

/**
 * The database on `client`, with its writes taking turns (`db/write-queue.ts`): a
 * transaction holds the turn from its `BEGIN IMMEDIATE` to its end, and a plain write waits
 * for it instead of failing with `SQLITE_BUSY` after the busy timeout. Reads do not wait.
 *
 * A transaction is still held as briefly as it can be: an `await` inside it of anything but
 * its own statements makes every other write in the process wait that long. A write made
 * inside a transaction's callback on the database instead of on the transaction would wait
 * for the transaction, which waits for it: it fails at once with `WriteDeadlockError`.
 */
function serialisedDatabase(client: Client): Db {
  const queue = new WriteQueue();
  // The transaction a write is made from, if any, so that a write that would wait for its own transaction can be told.
  const scopes = new AsyncLocalStorage<WriteScope>();
  const within = () => scopes.getStore() ?? null;
  const db = drizzle(serialiseWrites(client, queue, within), { schema });
  const transaction = db.transaction.bind(db);
  db.transaction = ((work, config) => queue.run(within(), (scope) => scopes.run(scope, () => transaction(work, config)))) as Db['transaction'];
  return db;
}
