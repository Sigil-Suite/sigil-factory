// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seal } from './audit/chain.js';
import { checkpointFileName, exportFileName } from './audit/export-plan.js';
import { runCli, type CliIo } from './cli.js';
import { AuditLog } from './db/audit.js';
import { openDatabase, type Db } from './db/client.js';
import { auditLog } from './db/schema.js';

const DAY = 86_400_000;

describe('admin command: audit tamper evidence', () => {
  let root: string;
  let folder: string;
  let out: string[];
  let err: string[];

  const dataDir = () => path.join(root, 'data');
  const io = (): CliIo => ({ out: (line) => out.push(line), err: (line) => err.push(line), readSecret: async () => '', env: { SIGIL_FACTORY_DATA_DIR: dataDir() } });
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
  const record = (count: number, daysAgo = 0) =>
    withDatabase(async (db) => {
      const log = new AuditLog(db, () => Date.now() - daysAgo * DAY);
      for (let index = 0; index < count; index += 1) {
        await log.record({ actor: 'ana', action: 'queue.pause', detail: { index } });
      }
    });
  const actions = () => withDatabase(async (db) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).map((row) => row.action));

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-cli-audit-'));
    folder = path.join(root, 'export');
    fs.mkdirSync(folder);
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

  it('lists the audit commands in the help', async () => {
    expect(await run('help')).toBe(0);
    const help = out.join('\n');
    for (const command of ['verify-audit ', 'verify-audit --against <folder>', 'set-audit-export <folder|off>', 'export-audit ']) {
      expect(help, command).toContain(command);
    }
  });

  it('finds an untouched log intact, needs no master key, and says what that does not prove', async () => {
    await record(3);

    expect(await run('verify-audit')).toBe(0);
    expect(out[0]).toBe('All 3 entries check out.');
    expect(out[1]).toContain('It cannot show that the whole chain was not rewritten');
    expect(err).toEqual([]);
  });

  it('ends with exit code 1 and names the entry when the log was changed', async () => {
    await record(3);
    await withDatabase((db) => db.update(auditLog).set({ actor: 'mallory' }).where(eq(auditLog.id, 2)));

    expect(await run('verify-audit')).toBe(1);
    expect(out[0]).toBe('Entry 2 does not match its hash: it was changed after it was written.');
    expect(await actions()).toContain('audit.verify-failed');
  });

  it('refuses arguments it cannot make sense of, and changes nothing', async () => {
    expect(await run('verify-audit', folder)).toBe(1);
    expect(err).toEqual(['Usage: factory verify-audit [--against <folder>]']);
    expect(await run('set-audit-export')).toBe(1);
    expect(err).toEqual(['Usage: factory set-audit-export <folder|off>']);
    expect(await run('export-audit', 'now')).toBe(1);
    expect(err).toEqual(['Usage: factory export-audit']);
    expect(await actions()).toEqual([]);
  });

  it('exports nothing until a folder is set', async () => {
    await record(1);

    expect(await run('export-audit')).toBe(1);
    expect(err).toEqual(['No audit export folder is set. Set one first: factory set-audit-export <folder>']);
    expect(fs.readdirSync(folder)).toEqual([]);
  });

  it('refuses a folder that does not exist', async () => {
    expect(await run('set-audit-export', path.join(root, 'nowhere'))).toBe(1);
    expect(err[0]).toContain('is not a folder that exists');
    expect(await run('status')).toBe(0);
    expect(out.join('\n')).toContain('Audit export:     (off');
  });

  it('sets the folder, exports to it, checks against it, and switches it off again', async () => {
    await record(3);

    expect(await run('set-audit-export', folder)).toBe(0);
    expect(out[0]).toBe(`The audit log is exported to ${folder} once a day, and when you run: factory export-audit`);
    expect(out.join(' ')).toContain('The factory cannot tell where that folder is kept');
    expect(await run('status')).toBe(0);
    expect(out).toContain(`Audit export:     ${folder}`);

    expect(await run('export-audit')).toBe(0);
    expect(out).toEqual([`Exported 4 entries (1 to 4) to ${folder}, in 1 file.`]);
    expect(fs.readdirSync(folder).sort()).toEqual([checkpointFileName(1, 4), exportFileName(1, 4)]);
    expect(await run('export-audit')).toBe(0);
    expect(out).toEqual([`Nothing new to export to ${folder}.`]);

    expect(await run('verify-audit')).toBe(0);
    expect(out).toEqual([`All 5 entries check out. The database agrees with the 4 entries exported to ${folder}.`]);

    expect(await run('set-audit-export', 'off')).toBe(0);
    expect(out[0]).toContain('The audit log is no longer exported.');
    expect((await actions()).filter((action) => action.startsWith('audit.') || action === 'settings.audit-export')).toEqual(['settings.audit-export', 'audit.export', 'settings.audit-export']);
    const entries = await withDatabase((db) => db.select().from(auditLog).where(eq(auditLog.action, 'audit.export')));
    expect(entries[0]).toMatchObject({ actor: 'admin-command' });
  });

  it('catches a chain that was rewritten from end to end only when it is checked against the export', async () => {
    await record(3);
    await run('set-audit-export', folder);
    await run('export-audit');
    await run('set-audit-export', 'off');
    // Someone who can write to the database changes an entry and makes every hash fit again.
    await withDatabase(async (db) => {
      await db.update(auditLog).set({ actor: 'mallory' }).where(eq(auditLog.id, 2));
      let prev: string | null = null;
      for (const row of await db.select().from(auditLog).orderBy(asc(auditLog.id))) {
        const chain = seal(prev, row);
        await db.update(auditLog).set(chain).where(eq(auditLog.id, row.id));
        prev = chain.hash;
      }
    });

    expect(await run('verify-audit')).toBe(0);
    expect(out[0]).toBe('All 6 entries check out.');

    expect(await run('verify-audit', '--against', folder)).toBe(1);
    expect(out[0]).toBe(`Entry 2 is not what was exported in ${exportFileName(1, 4)}: the database was changed after the export.`);

    expect(await run('verify-audit', '--against', path.join(root, 'nowhere'))).toBe(1);
    expect(err[0]).toContain('cannot be read');
  });

  it('says in the retention commands which audit entries wait for the export, and removes them once they are exported', async () => {
    await record(3, 200);
    await run('set-retention', 'audit', '90');
    await run('set-audit-export', folder);

    expect(await run('retention')).toBe(0);
    expect(out).toContain('Note: 3 audit entries are past the period but have not been exported yet, so they are kept until the next export.');
    expect(await run('purge', '--check')).toBe(0);
    expect(out).toEqual(['Applying the retention policy now would remove nothing.', '3 audit entries are past the period but have not been exported yet, so they are kept until the next export.', 'Nothing was changed.']);
    expect(await run('purge')).toBe(0);
    expect(out[0]).toBe('Nothing was removed.');

    await run('export-audit');
    expect(await run('purge')).toBe(0);
    expect(out[0]).toBe('Removed: 3 audit entries.');
    expect(await run('verify-audit')).toBe(0);
    expect(out[0]).toContain('The log starts at entry 4; 3 earlier entries were removed under the retention policy on');
  });
});
