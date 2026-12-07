// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { asc, desc, gt, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { auditLog, type AuditRow } from '../db/schema.js';
import { CHAIN_STARTED_ACTION, entryHash, GENESIS_HASH, seal, CHAIN_VERSION } from './chain.js';

/**
 * The one way an entry reaches the audit log. Everything that writes to the log calls
 * `appendAuditEntry`, so that every entry joins the hash chain.
 */

/** The database, or a transaction a caller has open on it. */
export type AuditExecutor = Pick<Db, 'select' | 'run' | 'all' | 'update'>;

export interface NewAuditEntry {
  at: number;
  actor: string;
  /**
   * Any name: the chain takes what it is given. Everything the service records comes
   * through `AuditLog.record`, whose entry is typed with `AuditAction`, or names a constant
   * typed with it (`audit/chain.ts`, `credentials/rotate-master-key.ts`).
   */
  action: string;
  target?: string | null;
  /** Anything else worth keeping. Never a secret. */
  detail?: Record<string, unknown> | null;
}

/** The actor the factory's own entries are recorded under. */
export const FACTORY_ACTOR = 'factory';

/** How many times an append is tried again when another writer got in first. */
const MAX_ATTEMPTS = 50;

/** Appends in one process queue up here, one queue per database, so they do not race each other for the same place. */
const queues = new WeakMap<object, Promise<unknown>>();

function queued<T>(key: object, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(task, task);
  queues.set(
    key,
    run.catch(() => undefined),
  );
  return run;
}

/** The newest entry, and the ID the next one takes. An empty log continues the table's own count, so an ID is never used twice. */
async function head(db: AuditExecutor): Promise<{ nextId: number; prevHash: string | null; sealed: boolean }> {
  const [last] = await db.select({ id: auditLog.id, hash: auditLog.hash }).from(auditLog).orderBy(desc(auditLog.id)).limit(1);
  if (last) {
    return { nextId: last.id + 1, prevHash: last.hash, sealed: last.hash !== null };
  }
  const [counter] = await db.all<{ seq: number }>(sql`select seq from sqlite_sequence where name = 'audit_log'`);
  return { nextId: Number(counter?.seq ?? 0) + 1, prevHash: null, sealed: true };
}

/**
 * Adds an entry to the end of the audit log, chained to the entry before it.
 *
 * Reading the last hash and writing the new entry cannot be split by another writer: the
 * entry goes in with a single statement that inserts it only if the log still ends where
 * it was read. SQLite runs one statement as a whole, so of two writers, in this process
 * or another, one wins and the other reads the new end and tries again. No transaction is
 * held open across an await, which on this database's pooled connections would make other
 * writers in the same process wait on it.
 *
 * Given a caller's transaction instead of the database, the same code runs inside it. The
 * transaction already holds the write lock, so the first try always succeeds, and the
 * entry is committed or rolled back with everything else the caller did.
 */
export function appendAuditEntry(db: AuditExecutor, entry: NewAuditEntry): Promise<AuditRow> {
  return queued(db, async () => {
    // What is stored is JSON text, so what is hashed is what that text reads back as.
    const detail = entry.detail === undefined || entry.detail === null ? null : (JSON.parse(JSON.stringify(entry.detail)) as Record<string, unknown>);
    const target = entry.target ?? null;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const { nextId, prevHash, sealed } = await head(db);
      if (!sealed) {
        throw new Error('The audit log holds entries from before the hash chain that have not been sealed yet. They are sealed when the database is opened; restart the service.');
      }
      const fields = { id: nextId, at: entry.at, actor: entry.actor, action: entry.action, target, detail };
      const chain = seal(prevHash, fields);
      const written = await db.run(sql`
        insert into audit_log (id, at, actor, action, target, detail, chain_version, prev_hash, hash)
        select ${nextId}, ${entry.at}, ${entry.actor}, ${entry.action}, ${target}, ${detail === null ? null : JSON.stringify(detail)}, ${chain.chainVersion}, ${chain.prevHash}, ${chain.hash}
        where not exists (select 1 from audit_log where id >= ${nextId})
      `);
      if (written.rowsAffected === 1) {
        return { ...fields, ...chain };
      }
      // Another writer took this place. Let it finish, then read the end again.
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error('The audit log was too busy to take an entry');
  });
}

/**
 * Brings entries written before the hash chain existed into it, once. Called when the
 * database is opened, so both the service and the admin command do it before anything
 * else can write.
 *
 * The entries are sealed in ID order, a batch per transaction. A run that is stopped
 * leaves the batches it finished, and the next one carries on from there. Two processes
 * starting together cannot both do it: each batch holds the write lock, and the second
 * process finds the work done. The transaction that seals the last batch also writes one
 * entry saying the chain starts here and how many earlier entries were sealed after the
 * fact, so that nobody takes those for having been protected when they were written.
 *
 * Returns how many entries the marker records, or null when there was nothing to seal.
 */
export async function sealUnchainedEntries(db: Db, options: { batchSize?: number; now?: () => number } = {}): Promise<number | null> {
  const batchSize = Math.max(1, options.batchSize ?? 1000);
  // The usual case, looked at without taking the write lock: every open of the database comes through here.
  if ((await head(db)).sealed) {
    return null;
  }
  let cursor = 0;
  for (;;) {
    const step = await db.transaction(async (tx): Promise<{ done: true; sealed: number | null } | { done: false; cursor: number }> => {
      const newest = await head(tx);
      if (newest.sealed) {
        return { done: true, sealed: null };
      }
      const batch = await tx
        .select()
        .from(auditLog)
        .where(sql`${auditLog.id} > ${cursor} and ${auditLog.hash} is null`)
        .orderBy(asc(auditLog.id))
        .limit(batchSize);
      const [before] = batch[0] ? await tx.select({ hash: auditLog.hash }).from(auditLog).where(lt(auditLog.id, batch[0].id)).orderBy(desc(auditLog.id)).limit(1) : [];
      let prevHash = before?.hash ?? GENESIS_HASH;
      for (const row of batch) {
        const hash = entryHash(prevHash, row);
        await tx
          .update(auditLog)
          .set({ chainVersion: CHAIN_VERSION, prevHash, hash })
          .where(sql`${auditLog.id} = ${row.id} and ${auditLog.hash} is null`);
        prevHash = hash;
      }
      const lastSealed = batch.at(-1)!.id;
      const [more] = await tx.select({ id: auditLog.id }).from(auditLog).where(sql`${gt(auditLog.id, lastSealed)} and ${isNull(auditLog.hash)}`).limit(1);
      if (more) {
        return { done: false, cursor: lastSealed };
      }
      const [all] = await tx.select({ entries: sql<number>`count(*)`, firstId: sql<number>`min(${auditLog.id})` }).from(auditLog);
      const sealed = Number(all!.entries);
      await appendAuditEntry(tx, {
        at: (options.now ?? Date.now)(),
        actor: FACTORY_ACTOR,
        action: CHAIN_STARTED_ACTION,
        detail: { sealed, firstId: Number(all!.firstId), lastId: lastSealed },
      });
      return { done: true, sealed };
    });
    if (step.done) {
      return step.sealed;
    }
    cursor = step.cursor;
  }
}
