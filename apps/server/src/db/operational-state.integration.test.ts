// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { asc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditStore } from '../audit/store.js';
import { MIGRATIONS_FOLDER, openDatabase, type DbHandle } from './client.js';
import { OperationalState } from './operational-state.js';
import { operationalState, settings as settingsTable } from './schema.js';
import { SettingsRepository } from './settings.js';
import { openTestDatabase } from './testing.js';

describe('OperationalState', () => {
  let handle: DbHandle;
  let state: OperationalState;
  let settings: SettingsRepository;

  beforeEach(async () => {
    handle = await openTestDatabase();
    state = new OperationalState(handle.db, () => 1_000);
    settings = new SettingsRepository(handle.db, () => 1_000);
  });

  afterEach(() => handle.close());

  it('holds the queue, remembers the expiry notices and the last retention run, and keeps them out of the settings', async () => {
    expect(await state.isQueuePaused()).toBe(false);
    await state.setQueuePaused(true);
    expect(await state.isQueuePaused()).toBe(true);
    await state.setQueuePaused(false);
    expect(await state.isQueuePaused()).toBe(false);

    expect(await state.getExpiryNoticeDay('azure-devops-pat')).toBeNull();
    await state.setExpiryNoticeDay('azure-devops-pat', '2026-11-24');
    await state.setExpiryNoticeDay('azure-devops-pat', '2026-11-25');
    expect(await state.getExpiryNoticeDay('azure-devops-pat')).toBe('2026-11-25');
    expect(await state.getExpiryNoticeDay('claude-api-key')).toBeNull();

    expect(await state.getRetentionLastRun()).toBeNull();
    const run = { at: 5_000, removed: { transcripts: 1, jobs: 0, webhooks: 2, audit: 0, workspaces: 0 }, heldByHolds: 4 };
    await state.setRetentionLastRun(run);
    await state.setRetentionLastRun({ ...run, at: 6_000 });
    expect(await state.getRetentionLastRun()).toEqual({ ...run, at: 6_000 });

    // None of it is configuration: the settings table holds none of it, and reading the settings reads none of it.
    expect(await handle.db.select().from(settingsTable)).toEqual([]);
    expect((await handle.db.select({ key: operationalState.key }).from(operationalState).orderBy(asc(operationalState.key))).map((row) => row.key)).toEqual([
      'expiry-notice/azure-devops-pat',
      'queue-paused',
      'retention/last-run',
    ]);
    expect(await settings.getOverrides(null)).toEqual({ allowedUsers: [] });
  });

  it('keeps a drain until it is cleared, and reads it with the pause in one statement', async () => {
    const drain = { startedAt: 1_000, deadline: 1_801_000, by: 'admin-command', reason: 'Upgrade' };
    expect(await state.getDrain()).toBeNull();
    expect(await state.queueHold()).toEqual({ paused: false, drain: null });

    await state.setDrain(drain);
    await state.setQueuePaused(true);
    expect(await state.getDrain()).toEqual(drain);
    expect(await state.queueHold()).toEqual({ paused: true, drain });

    await state.clearDrain();
    await state.clearDrain();
    expect(await state.getDrain()).toBeNull();
    expect(await state.queueHold()).toEqual({ paused: true, drain: null });
    expect((await handle.db.select({ key: operationalState.key }).from(operationalState)).map((row) => row.key)).toEqual(['queue-paused']);
  });
});

describe('the upgrade that moves the operational state out of the settings', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-upgrade-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // On Windows the database file can stay locked briefly after close; the folder is in the OS temp directory.
    }
  });

  /** The migrations as they were before this one: the same folder without the journal's later entries. */
  function migrationsBefore(tag: string): string {
    const folder = path.join(dir, 'drizzle');
    fs.cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalFile = path.join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8')) as { entries: { tag: string }[] };
    const index = journal.entries.findIndex((entry) => entry.tag.startsWith(tag));
    expect(index).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, index);
    fs.writeFileSync(journalFile, JSON.stringify(journal));
    return folder;
  }

  it('moves every operational row to its own table with its value and time, leaves the configuration where it was, and reads the same', async () => {
    const file = path.join(dir, 'factory.db');
    const lastRun = JSON.stringify({ at: 1_700, removed: { transcripts: 3, jobs: 1, webhooks: 0, audit: 0, workspaces: 2 } });
    const exportState = JSON.stringify({ folder: '/var/audit', lastId: 41, lastExport: { at: 1_600, lastId: 41, entries: 41, files: 1 }, lastRunAt: 1_600, failure: null });
    const verification = JSON.stringify({ at: 1_650, ok: true, entries: 41, firstId: 1, lastId: 41, start: { kind: 'genesis' }, problem: null, against: null });
    // Every row as the version before stored it, all in `settings`, with the keys written out by hand.
    const operational: [string, string, number][] = [
      ['queue-paused', 'true', 100],
      ['retention/last-run', lastRun, 200],
      ['audit/export-state', exportState, 300],
      ['audit/verification', verification, 400],
      ['expiry-notice/azure-devops-pat', '2026-11-20', 500],
      ['expiry-notice/azure-devops-service-principal', '2026-11-21', 600],
    ];
    const configuration: [string, string, number][] = [
      ['organization-url', 'https://dev.azure.com/example', 10],
      ['audit/export-folder', '/var/audit', 20],
      ['plan-approval', 'false', 30],
      ['retention/transcripts', '60', 40],
      ['time-zone', 'Europe/Paris', 50],
    ];
    const old = createClient({ url: pathToFileURL(file).href });
    await migrate(drizzle(old), { migrationsFolder: migrationsBefore('0023_') });
    for (const [key, value, updatedAt] of [...operational, ...configuration]) {
      await old.execute({ sql: 'insert into settings (key, value, updated_at) values (?, ?, ?)', args: [key, value, updatedAt] });
    }
    old.close();

    const upgraded = await openDatabase(file);
    try {
      const byKey = (rows: { key: string; value: string; updatedAt: number }[]) => rows.map((row) => [row.key, row.value, row.updatedAt]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      expect(byKey(await upgraded.db.select().from(operationalState))).toEqual(byKey(operational.map(([key, value, updatedAt]) => ({ key, value, updatedAt }))));
      expect(byKey(await upgraded.db.select().from(settingsTable))).toEqual(byKey(configuration.map(([key, value, updatedAt]) => ({ key, value, updatedAt }))));

      // Every reader answers as it did before the move.
      const state = new OperationalState(upgraded.db);
      expect(await state.isQueuePaused()).toBe(true);
      // A run stored before retention holds existed kept nothing back.
      expect(await state.getRetentionLastRun()).toEqual({ at: 1_700, removed: { transcripts: 3, jobs: 1, webhooks: 0, audit: 0, workspaces: 2 }, heldByHolds: 0 });
      expect(await state.getExpiryNoticeDay('azure-devops-pat')).toBe('2026-11-20');
      expect(await state.getExpiryNoticeDay('azure-devops-service-principal')).toBe('2026-11-21');
      const audit = new AuditStore(upgraded.db);
      expect(await audit.exportFolder()).toBe('/var/audit');
      expect(await audit.exportState('/var/audit')).toEqual({ folder: '/var/audit', lastId: 41, lastExport: { at: 1_600, lastId: 41, entries: 41, files: 1 }, lastRunAt: 1_600, failure: null });
      expect(await audit.retentionBound()).toBe(41);
      expect(await audit.verification()).toMatchObject({ at: 1_650, ok: true, entries: 41, firstId: 1, lastId: 41, problem: null });
      const settings = new SettingsRepository(upgraded.db);
      expect(await settings.getOrganizationUrl()).toBe('https://dev.azure.com/example');
      expect((await settings.factoryValues()).planApproval).toBe(false);
      expect((await settings.getRetentionPeriods()).transcripts).toBe(60);
      expect(await settings.getTimeZone()).toBe('Europe/Paris');
    } finally {
      upgraded.close();
    }

    // Opening it again moves nothing twice.
    const reopened = await openDatabase(file);
    try {
      expect(await reopened.db.select().from(operationalState)).toHaveLength(operational.length);
      expect(await reopened.db.select().from(settingsTable)).toHaveLength(configuration.length);
    } finally {
      reopened.close();
    }
  });
});
