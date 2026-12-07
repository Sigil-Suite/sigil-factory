// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from './cli.js';
import { openDatabase, type Db } from './db/client.js';
import { JobRepository } from './db/jobs.js';
import { auditLog, webhookDeliveries } from './db/schema.js';
import { SettingsRepository } from './db/settings.js';

const DAY = 86_400_000;

describe('admin command: retention', () => {
  let root: string;
  let out: string[];
  let err: string[];

  const dataDir = () => path.join(root, 'data');
  const io = (): CliIo => ({
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    readSecret: async () => '',
    env: { SIGIL_FACTORY_DATA_DIR: dataDir() },
  });
  const run = async (...argv: string[]) => {
    out = [];
    err = [];
    return runCli(argv, io());
  };
  /** Reads or prepares the database the command uses, between two commands. */
  const withDatabase = async <T>(task: (db: Db) => Promise<T>): Promise<T> => {
    const { db, close } = await openDatabase(path.join(dataDir(), 'factory.db'));
    try {
      return await task(db);
    } finally {
      close();
    }
  };
  /** A job that finished `daysAgo` days ago, with a transcript, and a webhook delivery of the same age. */
  const oldRecords = (daysAgo: number) =>
    withDatabase(async (db) => {
      const then = new JobRepository(db, () => Date.now() - daysAgo * DAY);
      const job = await then.create({ project: 'Contoso Labs', workItemId: 42, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'owner@example.com', triggerTag: 'factory:plan', triggeredAt: 1 });
      await then.claimNext();
      await then.appendEvent(job.id, 'assistant', { text: 'one' });
      await then.finish(job.id, { status: 'succeeded' });
      await db.insert(webhookDeliveries).values({ eventType: 'workitem.updated', resource: '42', result: 'accepted', payload: null, receivedAt: Date.now() - daysAgo * DAY });
      return job.id;
    });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-cli-retention-'));
    out = [];
    err = [];
  });

  afterEach(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // On Windows the database file can stay locked briefly after close.
      // The folder is in the OS temp directory, so leaving it behind is harmless.
    }
  });

  it('lists the retention commands in the help', async () => {
    expect(await run('help')).toBe(0);
    const help = out.join('\n');
    for (const command of ['retention ', 'set-retention <kind> <days|forever>', 'purge ', 'purge --check']) {
      expect(help, command).toContain(command);
    }
  });

  it('keeps everything forever until a period is set, and needs no master key to say so', async () => {
    await oldRecords(4000);

    expect(await run('retention')).toBe(0);
    expect(out.slice(0, 4)).toEqual([
      'Transcripts:        kept forever (minimum 7 days)',
      'Job records:        kept forever (minimum 30 days)',
      'Webhook deliveries: kept forever (minimum 7 days)',
      'Audit log:          kept forever (minimum 90 days)',
    ]);
    expect(out).toContain('The policy has not been applied yet.');

    expect(await run('purge')).toBe(0);
    expect(out).toEqual(['Nothing to remove: no record is older than its retention period.']);
    expect(await run('retention', 'now')).toBe(1);
    expect(err).toEqual(['Usage: factory retention']);
  });

  it('sets a period, records the change, and puts it back to forever', async () => {
    expect(await run('set-retention', 'transcripts', '30')).toBe(0);
    expect(out).toEqual(['Transcripts older than 30 days are removed once a day, and when you run: factory purge']);
    expect(await withDatabase((db) => new SettingsRepository(db).getRetentionPeriods())).toEqual({ transcripts: 30, jobs: null, webhooks: null, audit: null });

    expect(await run('set-retention', 'transcripts', 'forever')).toBe(0);
    expect(out).toEqual(['Transcripts are kept forever.']);

    const entries = await withDatabase((db) => db.select().from(auditLog));
    expect(entries.map((entry) => [entry.actor, entry.action, entry.target, entry.detail])).toEqual([
      ['admin-command', 'settings.retention', 'transcripts', { from: 'forever', to: '30 days' }],
      ['admin-command', 'settings.retention', 'transcripts', { from: '30 days', to: 'forever' }],
    ]);
  });

  it('refuses a period below the minimum, an unknown kind and what is not a period, and changes nothing', async () => {
    expect(await run('set-retention', 'audit', '30')).toBe(1);
    expect(err).toEqual(['The period for the audit log is a whole number of days, at least 90, or forever. Nothing was changed.']);

    expect(await run('set-retention', 'jobs', '7')).toBe(1);
    expect(err).toEqual(['The period for job records is a whole number of days, at least 30, or forever. Nothing was changed.']);

    expect(await run('set-retention', 'logs', '90')).toBe(1);
    expect(err).toEqual(['There is no kind "logs". The kinds are: transcripts, jobs, webhooks, audit.']);

    expect(await run('set-retention', 'jobs', 'none')).toBe(1);
    expect(err).toEqual(['"none" is not a period. Give a whole number of days, or "forever". Nothing was changed.']);

    expect(await run('set-retention', 'jobs')).toBe(1);
    expect(err).toEqual(['Usage: factory set-retention <transcripts|jobs|webhooks|audit> <days|forever>']);

    expect(await withDatabase((db) => new SettingsRepository(db).getRetentionPeriods())).toEqual({ transcripts: null, jobs: null, webhooks: null, audit: null });
    expect(await withDatabase((db) => db.select().from(auditLog))).toEqual([]);
  });

  it('reports with purge --check, removes with purge, and says what it did', async () => {
    const jobId = await oldRecords(10);
    expect(await run('set-retention', 'transcripts', '7')).toBe(0);
    expect(await run('set-retention', 'webhooks', '7')).toBe(0);

    expect(await run('retention')).toBe(0);
    expect(out[0]).toBe('Transcripts:        kept for 7 days; 1 transcript would be removed now (minimum 7 days)');
    expect(out[2]).toBe('Webhook deliveries: kept for 7 days; 1 webhook delivery would be removed now (minimum 7 days)');

    expect(await run('purge', '--check')).toBe(0);
    expect(out).toEqual(['Applying the retention policy now would remove: 1 transcript, 1 webhook delivery.', 'Nothing was changed.']);
    expect(await withDatabase((db) => new JobRepository(db).listEvents(jobId))).toHaveLength(1);

    expect(await run('purge')).toBe(0);
    expect(out[0]).toBe('Removed: 1 transcript, 1 webhook delivery.');
    expect(out[1]).toContain('cannot be undone');
    expect(await withDatabase((db) => new JobRepository(db).listEvents(jobId))).toHaveLength(0);
    expect((await withDatabase((db) => new JobRepository(db).get(jobId)))?.transcriptRemovedAt).not.toBeNull();
    const applied = (await withDatabase((db) => db.select().from(auditLog))).filter((entry) => entry.action === 'retention.apply');
    expect(applied.map((entry) => [entry.actor, entry.detail])).toEqual([['admin-command', { transcripts: 1, jobs: 0, webhooks: 1, audit: 0, workspaces: 0 }]]);

    expect(await run('purge')).toBe(0);
    expect(out).toEqual(['Nothing to remove: no record is older than its retention period.']);
    expect(await run('retention')).toBe(0);
    expect(out.some((line) => line.startsWith('Last applied ') && line.endsWith(': nothing removed.'))).toBe(true);

    expect(await run('purge', '--now')).toBe(1);
    expect(err).toEqual(['Usage: factory purge [--check]']);
    expect(await run('purge', '--check', 'extra')).toBe(1);
  });

  it('removes the workspace a finished job left in the work folder, which is beside the data folder when none is set', async () => {
    const jobId = await oldRecords(2);
    const workspace = path.join(root, 'data-work', 'workspaces', jobId);
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, 'file.txt'), 'left behind');

    expect(await run('purge', '--check')).toBe(0);
    expect(out[0]).toBe('Applying the retention policy now would remove: 1 leftover workspace.');
    expect(fs.existsSync(workspace)).toBe(true);

    expect(await run('purge')).toBe(0);
    expect(out[0]).toBe('Removed: 1 leftover workspace.');
    expect(fs.existsSync(workspace)).toBe(false);
  });
});
