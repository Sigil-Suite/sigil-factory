// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { asc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../db/audit.js';
import { openDatabase, type Db, type DbHandle } from '../db/client.js';
import { auditLog } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { RetentionRunner } from '../retention/runner.js';
import { seal, verifyChain } from './chain.js';
import { checkpointFileName, exportFileName, parseCheckpoint, parseExportLine } from './export-plan.js';
import { AuditExportError, AuditIntegrity, type AuditIntegrityOptions } from './integrity.js';
import { AuditStore } from './store.js';
import { appendAuditEntry, sealUnchainedEntries } from './writer.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 24, 12);

describe('tamper evidence for the audit log', () => {
  let root: string;
  let folder: string;
  let handle: DbHandle;
  let db: Db;
  let clock: number;
  let audit: AuditLog;
  let errors: string[];

  const now = () => clock;
  const databaseFile = () => path.join(root, 'data', 'factory.db');
  const logger = { info: () => undefined, error: (_fields: unknown, message?: string) => void errors.push(message ?? '') };
  const integrity = (options: Partial<AuditIntegrityOptions> = {}) => new AuditIntegrity({ db, now, logger, ...options });
  const rows = () => db.select().from(auditLog).orderBy(asc(auditLog.id));
  const actions = async () => (await rows()).map((row) => row.action);
  // Written through the chain itself, which takes any action name: these tests tell entries apart by theirs.
  const entry = (action: string, daysAgo = 0) => {
    clock = NOW - daysAgo * DAY;
    return appendAuditEntry(db, { at: clock, actor: 'ana', action, target: 'Contoso Web', detail: { note: action } }).finally(() => {
      clock = NOW;
    });
  };
  const entries = async (count: number, daysAgo = 0) => {
    for (let index = 0; index < count; index += 1) {
      await entry(`action-${index + 1}`, daysAgo);
    }
  };
  const exported = () => fs.readdirSync(folder).sort();
  const exportedIds = (file: string) =>
    fs
      .readFileSync(path.join(folder, file), 'utf8')
      .trimEnd()
      .split('\n')
      .map((line) => parseExportLine(line)!.id);
  /** Rewrites every hash from the first entry on, as someone who can write to the database could. */
  const rewriteChain = async () => {
    let prev: string | null = null;
    for (const row of await rows()) {
      const chain = seal(prev, row);
      await db.update(auditLog).set(chain).where(eq(auditLog.id, row.id));
      prev = chain.hash;
    }
  };

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-audit-'));
    folder = path.join(root, 'export');
    fs.mkdirSync(folder);
    handle = await openDatabase(databaseFile());
    db = handle.db;
    clock = NOW;
    audit = new AuditLog(db, now);
    errors = [];
  });

  afterEach(() => {
    handle.close();
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // On Windows the database file can stay locked briefly after close.
      // The folder is in the OS temp directory, so leaving it behind is harmless.
    }
  });

  describe('writing', () => {
    it('chains every entry to the one before it, from the first', async () => {
      await entries(3);
      const stored = await rows();

      expect(stored.map((row) => row.id)).toEqual([1, 2, 3]);
      expect(stored[0]).toMatchObject({ chainVersion: 1, prevHash: '0'.repeat(64) });
      expect(stored[1]!.prevHash).toBe(stored[0]!.hash);
      expect(stored[2]!.prevHash).toBe(stored[1]!.hash);
      expect(verifyChain(stored)).toMatchObject({ ok: true, entries: 3 });
    });

    it('hashes a detail as it is stored, whatever it was handed', async () => {
      await audit.record({ actor: 'ana', action: 'settings.change', detail: { when: new Date(NOW), missing: undefined, list: [undefined, 1], nested: { b: 2, a: 1 } } });

      const [stored] = await rows();
      expect(stored!.detail).toEqual({ when: new Date(NOW).toISOString(), list: [null, 1], nested: { b: 2, a: 1 } });
      expect(verifyChain([stored!]).ok).toBe(true);
    });

    it('never forks the chain when many writers write at once, through two connections to the same database', async () => {
      // A second connection to the same file, as the admin command has beside the service.
      const other = await openDatabase(databaseFile());
      try {
        const second = new AuditLog(other.db, now);
        await Promise.all(Array.from({ length: 60 }, (_, index) => (index % 3 === 0 ? second : audit).record({ actor: `writer-${index}`, action: 'sign-in', detail: { index } })));
      } finally {
        other.close();
      }

      const stored = await rows();
      expect(stored).toHaveLength(60);
      expect(stored.map((row) => row.id)).toEqual(Array.from({ length: 60 }, (_, index) => index + 1));
      expect(new Set(stored.map((row) => row.prevHash)).size).toBe(60);
      expect(new Set(stored.map((row) => row.actor)).size).toBe(60);
      expect(await integrity().verify()).toMatchObject({ ok: true, entries: 60 });
    });

    it('takes the place another writer left when it loses the race for one', async () => {
      await entries(1);
      const other = await openDatabase(databaseFile());
      try {
        // Both read the same end of the log before either writes: without the queue that one process keeps, they race.
        await Promise.all([appendAuditEntry(other.db, { at: NOW, actor: 'command', action: 'raced' }), appendAuditEntry(db, { at: NOW, actor: 'service', action: 'raced' })]);
      } finally {
        other.close();
      }

      expect((await rows()).map((row) => row.id)).toEqual([1, 2, 3]);
      expect((await integrity().verify()).ok).toBe(true);
    });

    it('joins the chain inside a caller\'s transaction, and goes with it when it is rolled back', async () => {
      await entries(1);
      await db.transaction(async (tx) => {
        await appendAuditEntry(tx, { at: NOW, actor: 'admin-command', action: 'committed' });
      });
      await expect(
        db.transaction(async (tx) => {
          await appendAuditEntry(tx, { at: NOW, actor: 'admin-command', action: 'rolled-back' });
          throw new Error('the rest of the work failed');
        }),
      ).rejects.toThrow('the rest of the work failed');
      await entry('after');

      expect(await actions()).toEqual(['action-1', 'committed', 'after']);
      expect((await rows()).map((row) => row.id)).toEqual([1, 2, 3]);
      expect((await integrity().verify()).ok).toBe(true);
    });

    it('does not use an ID again after the log was emptied', async () => {
      await entries(2);
      await db.delete(auditLog);
      await entry('later');

      expect((await rows()).map((row) => row.id)).toEqual([3]);
    });
  });

  describe('entries from before the chain', () => {
    /** Rows as an earlier version wrote them: no hash. */
    const legacy = async (count: number) => {
      for (let index = 0; index < count; index += 1) {
        await db.insert(auditLog).values({ at: NOW - (count - index) * DAY, actor: 'ana', action: `old-${index + 1}`, target: null, detail: index % 2 === 0 ? { index } : null });
      }
    };

    it('seals them once, in order, and records that the chain starts there and how many were sealed after the fact', async () => {
      await legacy(5);

      expect(await sealUnchainedEntries(db, { now })).toBe(5);

      const stored = await rows();
      expect(stored.map((row) => row.action)).toEqual(['old-1', 'old-2', 'old-3', 'old-4', 'old-5', 'audit.chain-start']);
      expect(stored.at(-1)).toMatchObject({ at: NOW, actor: 'factory', detail: { sealed: 5, firstId: 1, lastId: 5 } });
      expect(await integrity().verify()).toMatchObject({ ok: true, entries: 6, start: { kind: 'origin', firstId: 1 } });
    });

    it('does nothing the second time, and nothing on a log that never had such entries', async () => {
      await legacy(3);
      await sealUnchainedEntries(db, { now });
      const before = await rows();

      expect(await sealUnchainedEntries(db, { now })).toBeNull();
      expect(await rows()).toEqual(before);

      await db.delete(auditLog);
      await entry('new');
      expect(await sealUnchainedEntries(db, { now })).toBeNull();
      expect(await actions()).toEqual(['new']);
    });

    it('carries on where a run that was stopped left off, and still writes one record for all of them', async () => {
      await legacy(7);
      // The second batch of two fails, as if the process had been stopped there.
      await db.run(sql`create trigger stop_sealing before update on audit_log when new.id = 4 begin select raise(abort, 'stopped'); end`);
      await expect(sealUnchainedEntries(db, { now, batchSize: 2 })).rejects.toThrow();

      const half = await rows();
      expect(half.map((row) => row.hash !== null)).toEqual([true, true, false, false, false, false, false]);
      // Until they are all sealed nothing new is written after them.
      await expect(entry('too-soon')).rejects.toThrow('have not been sealed yet');

      await db.run(sql`drop trigger stop_sealing`);
      expect(await sealUnchainedEntries(db, { now, batchSize: 2 })).toBe(7);

      const stored = await rows();
      expect(stored.slice(0, 2).map((row) => row.hash)).toEqual(half.slice(0, 2).map((row) => row.hash));
      expect(stored.filter((row) => row.action === 'audit.chain-start')).toHaveLength(1);
      expect(stored.at(-1)!.detail).toEqual({ sealed: 7, firstId: 1, lastId: 7 });
      expect(await integrity().verify()).toMatchObject({ ok: true, entries: 8 });
    });

    it('seals them when the database is opened, and only the first to open it does', async () => {
      await legacy(4);
      handle.close();

      // The service starts, then the admin command does.
      const service = await openDatabase(databaseFile());
      const command = await openDatabase(databaseFile());
      try {
        const stored = await command.db.select().from(auditLog).orderBy(asc(auditLog.id));
        expect(stored.map((row) => row.action)).toEqual(['old-1', 'old-2', 'old-3', 'old-4', 'audit.chain-start']);
        expect(verifyChain(stored).ok).toBe(true);
        // And a new entry follows on.
        await new AuditLog(service.db, now).record({ actor: 'ana', action: 'sign-in' });
        expect(verifyChain(await service.db.select().from(auditLog).orderBy(asc(auditLog.id)))).toMatchObject({ ok: true, entries: 6 });
      } finally {
        command.close();
        handle = service;
        db = service.db;
      }
    });

    it('starts the chain at the oldest entry left when earlier ones were removed before the chain existed', async () => {
      await legacy(4);
      await db.delete(auditLog).where(sql`${auditLog.id} <= 2`);

      expect(await sealUnchainedEntries(db, { now })).toBe(2);
      expect(await integrity().verify()).toMatchObject({ ok: true, entries: 3, firstId: 3, start: { kind: 'origin', firstId: 3 } });
    });
  });

  describe('verifying', () => {
    it('finds an empty log and an untouched one intact, reading it in pages, and stores the result', async () => {
      expect(await integrity().verify()).toEqual({ at: NOW, ok: true, entries: 0, firstId: null, lastId: null, start: null, problem: null, against: null });

      await entries(25);
      let pauses = 0;
      const result = await integrity({ pageSize: 4, pause: async () => void (pauses += 1) }).verify();

      expect(result).toEqual({ at: NOW, ok: true, entries: 25, firstId: 1, lastId: 25, start: { kind: 'origin', firstId: 1 }, problem: null, against: null });
      expect(pauses).toBeGreaterThanOrEqual(6);
      expect((await integrity().status()).verification).toEqual(result);
      expect(errors).toEqual([]);
    });

    it('finds an edited field, at the entry that was edited', async () => {
      await entries(5);
      await db.update(auditLog).set({ actor: 'mallory' }).where(eq(auditLog.id, 3));

      expect(await integrity({ pageSize: 2 }).verify()).toMatchObject({ ok: false, problem: { kind: 'edited', id: 3 }, start: null });
    });

    it('finds an edited detail', async () => {
      await entries(3);
      await db.update(auditLog).set({ detail: { note: 'something else' } }).where(eq(auditLog.id, 2));

      expect((await integrity().verify()).problem).toEqual({ kind: 'edited', id: 2 });
    });

    it('finds a row deleted from the middle', async () => {
      await entries(5);
      await db.delete(auditLog).where(eq(auditLog.id, 3));

      expect((await integrity({ pageSize: 2 }).verify()).problem).toEqual({ kind: 'gap', id: 4, previousId: 2 });
    });

    it('finds an inserted row', async () => {
      await entries(3);
      await db.insert(auditLog).values({ at: NOW, actor: 'mallory', action: 'sign-in', target: null, detail: null });

      expect((await integrity().verify()).problem).toEqual({ kind: 'unsealed', id: 4 });

      // One made to look sealed still does not follow the entry before it.
      await db.update(auditLog).set({ chainVersion: 1, prevHash: 'a'.repeat(64), hash: 'b'.repeat(64) }).where(eq(auditLog.id, 4));
      expect((await integrity().verify()).problem).toEqual({ kind: 'edited', id: 4 });
    });

    it('finds reordered rows', async () => {
      await entries(4);
      const [, second, third] = await rows();
      const content = (row: typeof second) => ({ at: row!.at, actor: row!.actor, action: row!.action, target: row!.target, detail: row!.detail, chainVersion: row!.chainVersion, prevHash: row!.prevHash, hash: row!.hash });
      await db.update(auditLog).set(content(third)).where(eq(auditLog.id, 2));
      await db.update(auditLog).set(content(second)).where(eq(auditLog.id, 3));

      expect((await integrity().verify()).problem).toEqual({ kind: 'edited', id: 2 });
    });

    it('logs a failure as an error and records it in the audit log once, however often it is found', async () => {
      await entries(3);
      await db.update(auditLog).set({ actor: 'mallory' }).where(eq(auditLog.id, 2));

      await integrity().verify();
      await integrity().verify();

      expect(errors).toEqual(Array(2).fill('the audit log failed its check: Entry 2 does not match its hash: it was changed after it was written.'));
      const recorded = (await rows()).filter((row) => row.action === 'audit.verify-failed');
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({ actor: 'factory', detail: { problem: 'edited', entry: 2, message: 'Entry 2 does not match its hash: it was changed after it was written.' } });

      // A different problem is news again.
      await db.update(auditLog).set({ actor: 'mallory' }).where(eq(auditLog.id, 1));
      await integrity().verify();
      expect((await rows()).filter((row) => row.action === 'audit.verify-failed')).toHaveLength(2);
    });

    it('shares one check between callers that ask at the same time', async () => {
      await entries(3);
      const checker = integrity();
      const [first, second] = await Promise.all([checker.verify(), checker.verify()]);
      expect(second).toBe(first);
    });

    it('does not see a chain that was rewritten from end to end, without an export to compare with', async () => {
      await entries(4);
      await db.update(auditLog).set({ actor: 'mallory' }).where(eq(auditLog.id, 2));
      await rewriteChain();

      expect(await integrity().verify()).toMatchObject({ ok: true, entries: 4 });
    });
  });

  describe('after the retention policy removed entries', () => {
    const retention = (batchSize = 500) => new RetentionRunner({ db, now, batchSize });

    beforeEach(() => new SettingsRepository(db, now).setRetentionPeriod('audit', 90));

    it('accepts the log, and says where it starts, how many entries went and when', async () => {
      await entries(4, 200);
      await entries(2);

      expect((await retention().apply('factory')).audit).toBe(4);

      const stored = await rows();
      expect(stored.map((row) => row.id)).toEqual([5, 6, 7, 8]);
      expect(stored[2]).toMatchObject({ action: 'retention.audit', detail: { entries: 4, firstId: 1, lastId: 4, lastHash: stored[0]!.prevHash } });
      expect(await integrity().verify()).toEqual({
        at: NOW,
        ok: true,
        entries: 4,
        firstId: 5,
        lastId: 8,
        start: { kind: 'pruned', firstId: 5, removed: 4, removedAt: NOW, interrupted: false },
        problem: null,
        against: null,
      });
    });

    it('accepts the log after several runs', async () => {
      await entries(3, 200);
      await entries(1);
      await retention().apply('factory');
      clock = NOW + 100 * DAY;
      await retention().apply('factory');
      const result = await integrity().verify();
      clock = NOW;

      // The second run removed the first run's own records too.
      expect(result).toMatchObject({ ok: true, start: { kind: 'pruned', interrupted: false } });
      expect((await rows()).every((row) => row.id > 6)).toBe(true);
    });

    it('accepts a removal that was stopped part way, and the log once the next run has finished it', async () => {
      await entries(6, 200);
      await entries(1);
      // The run records that it removes entries 1 to 6, removes two, and is stopped.
      await db.run(sql`create trigger stop_removing before delete on audit_log when old.id > 2 begin select raise(abort, 'stopped'); end`);
      await expect(retention(2).apply('factory')).rejects.toThrow();

      expect((await rows()).map((row) => row.id)).toEqual([3, 4, 5, 6, 7, 8]);
      expect(await integrity().verify()).toMatchObject({ ok: true, entries: 6, start: { kind: 'pruned', firstId: 3, removed: 2, interrupted: true } });

      await db.run(sql`drop trigger stop_removing`);
      expect((await retention(2).apply('factory')).audit).toBe(4);

      const stored = await rows();
      expect(stored.map((row) => row.action)).toEqual(['action-1', 'retention.audit', 'retention.audit', 'retention.apply']);
      expect(stored[2]!.detail).toMatchObject({ entries: 4, firstId: 3, lastId: 6 });
      expect(await integrity().verify()).toMatchObject({ ok: true, start: { kind: 'pruned', firstId: 7, removed: 4, interrupted: false } });
    });

    it('refuses entries missing from the start that no removal record accounts for', async () => {
      await entries(5);
      await db.delete(auditLog).where(sql`${auditLog.id} <= 2`);

      expect((await integrity().verify()).problem).toEqual({ kind: 'missing-start', id: 3 });
    });

    it('refuses more missing from the start than the policy removed', async () => {
      await entries(3, 200);
      await entries(3);
      await retention().apply('factory');
      await db.delete(auditLog).where(eq(auditLog.id, 4));

      expect((await integrity().verify()).problem).toEqual({ kind: 'missing-start', id: 5 });
    });
  });

  describe('exporting', () => {
    beforeEach(async () => {
      await integrity().setExportFolder(folder, 'admin-command');
    });

    it('exports nothing until a folder is set, and records the folder being set and unset', async () => {
      await integrity().setExportFolder(null, 'admin-command');
      await entries(2);

      expect(await integrity().export('factory')).toBeNull();
      expect(exported()).toEqual([]);
      expect((await integrity().status()).export).toEqual({ folder: null, lastExport: null, lastRunAt: null, failure: null });
      expect((await rows()).filter((row) => row.action === 'settings.audit-export').map((row) => [row.actor, row.detail])).toEqual([
        ['admin-command', { from: 'off', to: folder }],
        ['admin-command', { from: folder, to: 'off' }],
      ]);
    });

    it('refuses a folder that does not exist, and changes nothing', async () => {
      await expect(integrity().setExportFolder(path.join(root, 'nowhere'), 'admin-command')).rejects.toThrow(AuditExportError);
      const file = path.join(root, 'a-file');
      fs.writeFileSync(file, 'x');
      await expect(integrity().setExportFolder(file, 'admin-command')).rejects.toThrow('is not a folder that exists');
      expect((await integrity().status()).export.folder).toBe(folder);
    });

    it('writes the new entries as JSON Lines with their hashes, and a checkpoint that says what the file holds', async () => {
      await entries(3);

      expect(await integrity().export('factory')).toEqual({ folder, outcome: { files: 1, entries: 4, firstId: 1, lastId: 4 } });

      expect(exported()).toEqual([checkpointFileName(1, 4), exportFileName(1, 4)]);
      const stored = await rows();
      const lines = fs.readFileSync(path.join(folder, exportFileName(1, 4)), 'utf8').trimEnd().split('\n');
      expect(lines.map((line) => parseExportLine(line))).toEqual(stored.slice(0, 4));
      expect(parseCheckpoint(fs.readFileSync(path.join(folder, checkpointFileName(1, 4)), 'utf8'))).toMatchObject({ file: exportFileName(1, 4), firstId: 1, lastId: 4, lastHash: stored[3]!.hash, entries: 4, exportedAt: new Date(NOW).toISOString() });
      // The export is recorded, by who ran it, and shown.
      expect(stored[4]).toMatchObject({ actor: 'factory', action: 'audit.export', detail: { folder, files: 1, entries: 4, firstId: 1, lastId: 4 } });
      expect((await integrity().status()).export).toEqual({ folder, lastExport: { at: NOW, lastId: 4, entries: 4, files: 1 }, lastRunAt: NOW, failure: null });
    });

    it('writes nothing when nothing is new, and is not set off again by the record of its own export', async () => {
      await entries(2);
      await integrity().export('factory');
      const files = exported();
      const logged = await actions();

      for (let run = 0; run < 3; run += 1) {
        clock = NOW + (run + 1) * DAY;
        expect(await integrity().export('factory')).toEqual({ folder, outcome: { files: 0, entries: 0, firstId: null, lastId: null } });
      }

      expect(exported()).toEqual(files);
      expect(await actions()).toEqual(logged);
      expect(logged.filter((action) => action === 'audit.export')).toHaveLength(1);
      expect((await integrity().status()).export).toMatchObject({ lastExport: { at: NOW, lastId: 3 }, lastRunAt: NOW + 3 * DAY, failure: null });
      clock = NOW;
    });

    it('exports only what is new the next time, the record of the last export with it', async () => {
      await entries(2);
      await integrity().export('factory');
      await entry('later');

      expect((await integrity().export('factory'))?.outcome).toEqual({ files: 1, entries: 2, firstId: 4, lastId: 5 });
      expect(exported()).toEqual([checkpointFileName(1, 3), exportFileName(1, 3), checkpointFileName(4, 5), exportFileName(4, 5)]);
      expect(exportedIds(exportFileName(4, 5))).toEqual([4, 5]);
    });

    it('splits a long run of new entries over several files', async () => {
      await entries(6);

      expect((await integrity({ fileEntries: 3 }).export('factory'))?.outcome).toEqual({ files: 3, entries: 7, firstId: 1, lastId: 7 });
      expect(exported().filter((name) => name.endsWith('.jsonl'))).toEqual([exportFileName(1, 3), exportFileName(4, 6), exportFileName(7, 7)]);
    });

    it('never overwrites a file: one of the same name with other content is reported and left as it is', async () => {
      await entries(2);
      const squatter = path.join(folder, exportFileName(1, 3));
      fs.writeFileSync(squatter, 'something else\n');

      await expect(integrity().export('factory')).rejects.toThrow(`${squatter} already exists and is not what this export would write. It was left as it is.`);

      expect(fs.readFileSync(squatter, 'utf8')).toBe('something else\n');
      expect(exported()).toEqual([exportFileName(1, 3)]);
      expect((await integrity().status()).export).toMatchObject({ lastExport: null, failure: { at: NOW, message: expect.stringContaining('already exists') } });
      expect(errors.at(-1)).toContain('the audit log could not be exported');
      expect(await actions()).not.toContain('audit.export');
    });

    it('leaves files already exported exactly as they were when it exports again', async () => {
      await entries(2);
      await integrity().export('factory');
      const before = exported().map((name) => [name, fs.readFileSync(path.join(folder, name), 'utf8'), fs.statSync(path.join(folder, name)).mtimeMs]);
      await entries(2);
      await integrity().export('factory');

      for (const [name, content, modified] of before) {
        expect(fs.readFileSync(path.join(folder, name as string), 'utf8')).toBe(content);
        expect(fs.statSync(path.join(folder, name as string)).mtimeMs).toBe(modified);
      }
    });

    it('finishes an export that was stopped between the entries and their checkpoint', async () => {
      await entries(2);
      await integrity().export('factory');
      const checkpoint = path.join(folder, checkpointFileName(1, 3));
      fs.rmSync(checkpoint);
      await db.delete(auditLog).where(eq(auditLog.action, 'audit.export'));

      expect((await integrity().export('factory'))?.outcome).toEqual({ files: 1, entries: 3, firstId: 1, lastId: 3 });
      expect(fs.existsSync(checkpoint)).toBe(true);
    });

    it('reports a folder that has gone, without breaking anything else: entries are still written', async () => {
      await entries(2);
      fs.rmSync(folder, { recursive: true });

      await expect(integrity().export('factory')).rejects.toThrow(`The export folder ${folder} cannot be read`);
      await integrity().runScheduled();

      expect((await integrity().status()).export.failure).toMatchObject({ at: NOW, message: expect.stringContaining('cannot be read') });
      // The check of the chain still ran and passed; the audit log still takes entries.
      expect((await integrity().status()).verification).toMatchObject({ ok: true, against: null });
      await entry('still-recorded');
      expect((await actions()).at(-1)).toBe('still-recorded');

      // Once the folder is back the failure clears.
      fs.mkdirSync(folder);
      await integrity().runScheduled();
      expect((await integrity().status()).export).toMatchObject({ failure: null, lastExport: { lastId: 4 } });
    });

    it('starts again from the oldest entry when the folder is changed', async () => {
      await entries(2);
      await integrity().export('factory');
      const other = path.join(root, 'other');
      fs.mkdirSync(other);
      await integrity().setExportFolder(other, 'admin-command');

      expect((await integrity().status()).export).toEqual({ folder: other, lastExport: null, lastRunAt: null, failure: null });
      expect((await integrity().export('factory'))?.outcome).toMatchObject({ files: 1, firstId: 1, lastId: 5 });
      expect(fs.readdirSync(other).sort()).toEqual([checkpointFileName(1, 5), exportFileName(1, 5)]);
    });

    it('does not export a database that no longer carries on from what was exported', async () => {
      await entries(3);
      await integrity().export('factory');
      await db.update(auditLog).set({ actor: 'mallory' }).where(eq(auditLog.id, 2));
      await rewriteChain();
      await entry('later');

      await expect(integrity().export('factory')).rejects.toThrow('Entry 5 does not follow entry 4 as it was exported: the database was changed after the last export. Nothing more was exported.');
      expect(exported()).toEqual([checkpointFileName(1, 4), exportFileName(1, 4)]);
    });
  });

  describe('verifying against the export', () => {
    beforeEach(async () => {
      await integrity().setExportFolder(folder, 'admin-command');
      await entries(4);
      await integrity().export('factory');
    });

    it('agrees with an untouched database, and says what it compared', async () => {
      expect(await integrity().verify()).toMatchObject({ ok: true, entries: 6, against: { folder, files: 1, entries: 5 } });
    });

    it('checks against a copy of the export in a folder that is named', async () => {
      const copy = path.join(root, 'copy');
      fs.cpSync(folder, copy, { recursive: true });

      expect(await integrity().verifyAgainst(copy)).toMatchObject({ ok: true, against: { folder: copy, files: 1, entries: 5 } });
      await expect(integrity().verifyAgainst(path.join(root, 'nowhere'))).rejects.toThrow(AuditExportError);
    });

    it('catches a chain rewritten from end to end, which the chain alone does not show', async () => {
      await db.update(auditLog).set({ actor: 'mallory' }).where(eq(auditLog.id, 3));
      await rewriteChain();
      await integrity().setExportFolder(null, 'admin-command');
      await rewriteChain();

      // Without the export the rewritten chain checks out.
      expect((await integrity().verify()).ok).toBe(true);
      // Against it, the first entry that differs is named.
      expect(await integrity().verifyAgainst(folder)).toMatchObject({ ok: false, problem: { kind: 'export-mismatch', id: 3, file: exportFileName(1, 5) }, against: { folder } });
    });

    it('catches the newest entries being cut off, which the chain alone does not show', async () => {
      await db.delete(auditLog).where(sql`${auditLog.id} >= 5`);

      expect(await integrity().verify()).toMatchObject({ ok: false, problem: { kind: 'export-missing', id: 5, file: exportFileName(1, 5) } });
      await integrity().setExportFolder(null, 'admin-command');
      expect((await integrity().verify()).ok).toBe(true);
    });

    it('catches an export file that was changed', async () => {
      const file = path.join(folder, exportFileName(1, 5));
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"ana"', '"bob"'));

      expect((await integrity().verify()).problem).toMatchObject({ kind: 'export-damaged', file: exportFileName(1, 5) });
    });

    it('catches a checkpoint that cannot be read, and does not export past it', async () => {
      fs.writeFileSync(path.join(folder, checkpointFileName(1, 5)), 'not a checkpoint');

      expect((await integrity().verify()).problem).toEqual({ kind: 'export-damaged', file: checkpointFileName(1, 5), reason: 'it cannot be read as a checkpoint' });
      await expect(integrity().export('factory')).rejects.toThrow('cannot be read as a checkpoint');
    });

    it('still compares the last entry of a file that was moved away, by its checkpoint', async () => {
      fs.rmSync(path.join(folder, exportFileName(1, 5)));
      expect(await integrity().verify()).toMatchObject({ ok: true, against: { files: 0, entries: 0 } });

      await db.update(auditLog).set({ actor: 'mallory' }).where(eq(auditLog.id, 5));
      await rewriteChain();
      expect((await integrity().verify()).problem).toEqual({ kind: 'export-mismatch', id: 5, file: exportFileName(1, 5) });
    });

    it('accepts exported entries the retention policy has since removed', async () => {
      await new SettingsRepository(db, now).setRetentionPeriod('audit', 90);
      clock = NOW + 100 * DAY;
      await audit.record({ actor: 'ana', action: 'sign-in' });
      await integrity().export('factory');
      expect((await new RetentionRunner({ db, now }).apply('factory')).audit).toBe(6);

      const result = await integrity().verify();
      clock = NOW;
      expect(result).toMatchObject({ ok: true, firstId: 7, start: { kind: 'pruned', firstId: 7, removed: 6 }, against: { folder, files: 2, entries: 7 } });
    });

    it('checks first, then exports, on the daily run, and carries on exporting what follows on from the export', async () => {
      await entry('later');
      await integrity().runScheduled();

      expect((await integrity().status()).verification).toMatchObject({ ok: true, against: { files: 1, entries: 5 } });
      expect(exported()).toContain(exportFileName(6, 7));
      expect(errors).toEqual([]);
    });
  });

  describe('holding retention back', () => {
    const store = () => new AuditStore(db, now);
    const retention = () => new RetentionRunner({ db, now });

    beforeEach(() => new SettingsRepository(db, now).setRetentionPeriod('audit', 90));

    it('removes as before while no export folder is set', async () => {
      await entries(3, 200);
      await entry('new');

      expect(await store().retentionBound()).toBeNull();
      expect(await retention().auditHeldBack()).toBe(0);
      expect((await retention().preview()).audit).toBe(3);
      expect((await retention().apply('factory')).audit).toBe(3);
    });

    it('removes no audit entry that has not been exported, and says how many are waiting', async () => {
      await entries(3, 200);
      await integrity().setExportFolder(folder, 'admin-command');

      expect(await store().retentionBound()).toBe(0);
      expect((await retention().preview()).audit).toBe(0);
      expect(await retention().auditHeldBack()).toBe(3);
      expect((await retention().apply('factory')).audit).toBe(0);
      expect((await rows()).map((row) => row.id)).toEqual([1, 2, 3, 4]);
    });

    it('removes up to the last exported entry at most', async () => {
      clock = NOW - 200 * DAY;
      await entries(3, 200);
      clock = NOW - 200 * DAY;
      await integrity().setExportFolder(folder, 'admin-command');
      await integrity().export('factory');
      // Written after the export: old enough to go, but not exported yet.
      await entries(2, 150);
      await entry('new');

      expect(await store().retentionBound()).toBe(4);
      expect((await retention().preview()).audit).toBe(4);
      expect(await retention().auditHeldBack()).toBe(3);
      expect((await retention().apply('factory')).audit).toBe(4);
      expect((await rows())[0]!.id).toBe(5);
      expect(await integrity().verify()).toMatchObject({ ok: true, start: { kind: 'pruned', firstId: 5, removed: 4 } });

      // Once they are exported they go too.
      await integrity().export('factory');
      expect(await retention().auditHeldBack()).toBe(0);
      expect((await retention().apply('factory')).audit).toBe(3);
      expect((await integrity().verify()).ok).toBe(true);
    });

    it('holds nothing back when no period is set for the audit log', async () => {
      await new SettingsRepository(db, now).setRetentionPeriod('audit', null);
      await entries(2, 200);
      await integrity().setExportFolder(folder, 'admin-command');

      expect(await retention().auditHeldBack()).toBe(0);
    });
  });
});
