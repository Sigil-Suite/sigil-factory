// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from './client.js';
import { JobRepository } from './jobs.js';
import { OperationalState } from './operational-state.js';
import { jobEvents, jobs as jobsTable } from './schema.js';
import { openTestDatabase } from './testing.js';
import { WriteDeadlockError } from './write-queue.js';

/**
 * The database client keeps a pool of connections. Two statements at once, or anything
 * beside an open transaction, run on a connection other than the first, so a setting made
 * once on one connection is not enough. These tests look at every connection.
 */
describe('database connections', () => {
  let handle: DbHandle;
  let jobs: JobRepository;

  const pragma = async (db: Pick<DbHandle['db'], 'all'>, name: 'foreign_keys' | 'busy_timeout' | 'synchronous') => Number(Object.values((await db.all<Record<string, number>>(sql.raw(`PRAGMA ${name}`)))[0]!)[0]);
  const jobWithEvents = async () => {
    const job = await jobs.create({ project: 'Contoso Labs', workItemId: 42, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: 1 });
    await jobs.appendEvent(job.id, 'assistant', { text: 'one' });
    await jobs.appendEvent(job.id, 'assistant', { text: 'two' });
    return job;
  };
  /** How long a statement waits for another writer's lock before it fails: five seconds, in milliseconds. */
  const BUSY_WAIT = 5000;
  const eventsOf = async (jobId: string) => (await handle.db.select().from(jobEvents).where(eq(jobEvents.jobId, jobId))).length;

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
  });

  afterEach(() => handle.close());

  it('waits for another writer and enforces foreign keys on every pooled connection, not only the first', async () => {
    // Eight statements at once make the pool open more connections.
    expect(await Promise.all(Array.from({ length: 8 }, () => pragma(handle.db, 'busy_timeout')))).toEqual(Array(8).fill(BUSY_WAIT));
    expect(await Promise.all(Array.from({ length: 8 }, () => pragma(handle.db, 'foreign_keys')))).toEqual(Array(8).fill(1));
  });

  it('commits without waiting for the disk on every connection the pool can open, under WAL (bug 699)', async () => {
    // 1 is NORMAL; libsql opens a connection at 2, FULL. Each statement of many at once takes a connection of its own, up to
    // the pool's limit (20), so 40 at once reach every connection it has.
    expect(await Promise.all(Array.from({ length: 40 }, () => pragma(handle.db, 'synchronous')))).toEqual(Array(40).fill(1));
    expect(String(Object.values((await handle.db.all<Record<string, string>>(sql.raw('PRAGMA journal_mode')))[0]!)[0])).toBe('wal');
    await handle.db.transaction(async (tx) => {
      expect(await pragma(tx, 'synchronous')).toBe(1);
      expect(await pragma(handle.db, 'synchronous')).toBe(1);
    });
  });

  it('does the same inside a transaction and on the connection used beside it', async () => {
    await handle.db.transaction(async (tx) => {
      expect(await pragma(tx, 'busy_timeout')).toBe(BUSY_WAIT);
      expect(await pragma(tx, 'foreign_keys')).toBe(1);
      expect(await pragma(handle.db, 'busy_timeout')).toBe(BUSY_WAIT);
      expect(await pragma(handle.db, 'foreign_keys')).toBe(1);
    });
  });

  it('removes a job’s events with the job, outside a transaction', async () => {
    const job = await jobWithEvents();
    await handle.db.delete(jobsTable).where(eq(jobsTable.id, job.id));

    expect(await eventsOf(job.id)).toBe(0);
  });

  it('does so on whichever pooled connection the delete lands', async () => {
    const created = [];
    for (let index = 0; index < 6; index += 1) {
      created.push(await jobWithEvents());
    }
    await Promise.all(created.map((job) => handle.db.delete(jobsTable).where(eq(jobsTable.id, job.id))));

    expect(await handle.db.select().from(jobEvents)).toHaveLength(0);
  });

  it('does so inside a transaction too', async () => {
    const job = await jobWithEvents();
    await handle.db.transaction(async (tx) => {
      await tx.delete(jobsTable).where(eq(jobsTable.id, job.id));
    });

    expect(await eventsOf(job.id)).toBe(0);
  });

  it('refuses an event for a job that does not exist', async () => {
    await expect(jobs.appendEvent('no-such-job', 'assistant', {})).rejects.toThrow();
  });
});

/**
 * A transaction holds SQLite's write lock from its start to its end. Every other write the
 * process makes meanwhile used to wait for that lock inside SQLite, blocking the process, and
 * fail with SQLITE_BUSY after the busy timeout. Now it waits its turn without blocking.
 */
describe("the service's writes", () => {
  let handle: DbHandle;
  let jobs: JobRepository;

  /** A transaction that has written and stays open until `end` is called. */
  const openTransaction = async () => {
    let end!: () => void;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    let begun!: () => void;
    const started = new Promise<void>((resolve) => {
      begun = resolve;
    });
    const done = handle.db.transaction(async (tx) => {
      await new OperationalState(tx).setQueuePaused(true);
      begun();
      await ended;
    });
    await started;
    return { end, done };
  };
  /** Lets the event loop turn a few times, so that anything that could finish does. */
  const turns = async () => {
    for (let index = 0; index < 5; index += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const newJob = () => jobs.create({ project: 'Contoso Labs', workItemId: 42, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: 1 });

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
  });

  afterEach(() => handle.close());

  it('makes a write wait for a transaction in progress, then makes it, instead of failing', async () => {
    const transaction = await openTransaction();
    let written = false;
    const write = newJob().then((job) => {
      written = true;
      return job;
    });

    await turns();
    // Waiting, not blocking: the process is free, and the transaction can carry on and end.
    expect(written).toBe(false);
    transaction.end();
    await transaction.done;

    const job = await write;
    expect(await jobs.get(job.id)).toMatchObject({ id: job.id, status: 'queued' });
    expect(await new OperationalState(handle.db).isQueuePaused()).toBe(true);
  });

  it('lets reads through while a transaction is in progress', async () => {
    const job = await newJob();
    const transaction = await openTransaction();

    expect(await jobs.get(job.id)).toMatchObject({ id: job.id });
    // The transaction's own change is not seen outside it until it is committed.
    expect(await new OperationalState(handle.db).isQueuePaused()).toBe(false);

    transaction.end();
    await transaction.done;
  });

  it('makes writes wait one after another behind a transaction, and goes on after one that fails', async () => {
    const transaction = await openTransaction();
    const writes = Promise.all([newJob(), newJob(), newJob()]);
    const failing = handle.db.transaction(async (tx) => {
      await new OperationalState(tx).setQueuePaused(false);
      throw new Error('changed its mind');
    });

    transaction.end();
    await transaction.done;
    expect(await writes).toHaveLength(3);
    await expect(failing).rejects.toThrow('changed its mind');

    expect(await new OperationalState(handle.db).isQueuePaused()).toBe(true);
    expect(await newJob()).toMatchObject({ status: 'queued' });
    expect(await jobs.list()).toHaveLength(4);
  });

  it('refuses at once a write made inside a transaction on the database instead of on the transaction, which would wait for ever', async () => {
    // Drizzle reports a failed statement with what made it fail as its cause.
    await expect(
      handle.db.transaction(async () => {
        await newJob();
      }),
    ).rejects.toMatchObject({ cause: expect.any(WriteDeadlockError) });
    await expect(handle.db.transaction(() => handle.db.transaction(async () => undefined))).rejects.toBeInstanceOf(WriteDeadlockError);

    // Nothing is left holding the turn.
    expect(await newJob()).toMatchObject({ status: 'queued' });
  });

  it('lets work begun inside a transaction write once the transaction has ended', async () => {
    let later!: Promise<unknown>;
    await handle.db.transaction(async (tx) => {
      await new OperationalState(tx).setQueuePaused(true);
      // Started inside the transaction, written after it: the write is not the transaction's.
      later = new Promise((resolve) => setImmediate(resolve)).then(() => newJob());
    });

    expect(await later).toMatchObject({ status: 'queued' });
  });
});
