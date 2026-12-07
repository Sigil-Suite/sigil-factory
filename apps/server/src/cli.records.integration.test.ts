// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from './cli.js';
import { generateKey } from './credentials/crypto.js';
import { CredentialStore } from './credentials/store.js';
import { openDatabase, type Db } from './db/client.js';
import { JobRepository } from './db/jobs.js';
import { auditLog } from './db/schema.js';
import { EXPORT_RECORD_USAGE } from './records/record.js';

const API_KEY = 'sk-ant-api-test-0123456789abcdef';
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

describe('admin command: export-record', () => {
  let root: string;
  let keyFile: string;
  let out: string[];
  let err: string[];

  const dataDir = () => path.join(root, 'data');
  const io = (withKey: boolean): CliIo => ({
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    readSecret: async () => '',
    env: { SIGIL_FACTORY_DATA_DIR: dataDir(), ...(withKey ? { SIGIL_FACTORY_MASTER_KEY_FILE: keyFile } : {}) },
    cwd: root,
  });
  const run = async (argv: string[], withKey = true) => {
    out = [];
    err = [];
    return runCli(argv, io(withKey));
  };
  const withDatabase = async <T>(task: (db: Db) => Promise<T>): Promise<T> => {
    const { db, close } = await openDatabase(path.join(dataDir(), 'factory.db'));
    try {
      return await task(db);
    } finally {
      close();
    }
  };
  /** A finished plan job for work item 42, whose transcript says `said`. */
  const planJob = (said = 'Here is the plan.') =>
    withDatabase(async (db) => {
      const jobs = new JobRepository(db);
      const job = await jobs.create({ project: 'Contoso Labs', workItemId: 42, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'ana@example.com', triggerTag: 'factory:plan', triggeredAt: 1 });
      await jobs.claimNext();
      await jobs.recordInstructions(job.id, { instructions: 'You are the plan stage.', task: 'Plan 42.' });
      await jobs.appendEvent(job.id, 'assistant', { content: [{ type: 'text', text: said }] });
      await jobs.finish(job.id, { status: 'succeeded' });
      return job.id;
    });
  const exports = () => withDatabase((db) => db.select().from(auditLog).where(eq(auditLog.action, 'export.record')));

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-cli-records-'));
    keyFile = path.join(root, 'master.key');
    fs.writeFileSync(keyFile, `${generateKey().toString('base64')}\n`, { mode: 0o600 });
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

  it('is in the help', async () => {
    expect(await run(['help'])).toBe(0);
    expect(out.join('\n')).toContain('export-record --project <project> --work-item <id> [--out <file>]');
    expect(out.join('\n')).toContain('export-record --project <project> --pull-request <id> --repo <repo> [--out <file>]');
  });

  it('writes the record to the file given, prints its hash, and records the export with it', async () => {
    const jobId = await planJob();
    const file = path.join(root, 'record.json');

    expect(await run(['export-record', '--project', 'Contoso Labs', '--work-item', '42', '--out', file])).toBe(0);

    const bytes = fs.readFileSync(file);
    const record = JSON.parse(bytes.toString('utf8')) as { jobs: { id: string }[]; exported: { by: string } };
    expect(record.jobs.map((job) => job.id)).toEqual([jobId]);
    expect(record.exported.by).toBe('admin-command');
    expect(out).toEqual([
      `Wrote the record of work item 42 in Contoso Labs to ${file}: 1 job, ${bytes.length.toLocaleString('en-US')} bytes.`,
      `SHA-256: ${sha256(bytes)}`,
      'The export is recorded in the audit log with this hash. Keep the hash with the file: it shows the file has not changed since.',
    ]);
    expect((await exports()).map((row) => [row.actor, row.target, row.detail?.sha256, row.detail?.bytes])).toEqual([['admin-command', 'Contoso Labs#42', sha256(bytes), bytes.length]]);
  });

  it('writes the file under its own name, which carries its hash, in the current folder when no file is given', async () => {
    await planJob();
    expect(await run(['export-record', '--project', 'Contoso Labs', '--work-item', '42'])).toBe(0);

    const [written] = fs.readdirSync(root).filter((name) => name.startsWith('sigil-factory-record-'));
    expect(written).toBe(`sigil-factory-record-contoso-labs-work-item-42-${sha256(fs.readFileSync(path.join(root, written!))).slice(0, 12)}.json`);
  });

  it('never replaces a file, and records no export it did not write', async () => {
    await planJob();
    const file = path.join(root, 'kept.json');
    fs.writeFileSync(file, 'an earlier export');

    expect(await run(['export-record', '--project', 'Contoso Labs', '--work-item', '42', '--out', file])).toBe(1);
    expect(err).toEqual([`${file} already exists and was left alone; nothing was exported. Give another file with --out.`]);
    expect(fs.readFileSync(file, 'utf8')).toBe('an earlier export');
    expect(await exports()).toEqual([]);
  });

  it('says why it cannot write the file where it was told to', async () => {
    await planJob();
    const file = path.join(root, 'no-such-folder', 'record.json');
    expect(await run(['export-record', '--project', 'Contoso Labs', '--work-item', '42', '--out', file])).toBe(1);
    expect(err).toEqual([`Could not write ${file} (ENOENT); nothing was exported.`]);
  });

  it('refuses what it cannot do: a wrong command, a work item with no jobs, a pull request it did not open', async () => {
    expect(await run(['export-record', '--work-item', '42'])).toBe(1);
    expect(err).toEqual([`Give the project. ${EXPORT_RECORD_USAGE}`]);

    expect(await run(['export-record', '--project', 'Contoso Labs', '--work-item', '42'])).toBe(1);
    expect(err).toEqual(['The factory has no jobs for work item 42 in Contoso Labs.']);

    expect(await run(['export-record', '--project', 'Contoso Labs', '--pull-request', '7', '--repo', 'Contoso Web'])).toBe(1);
    expect(err).toEqual(['The factory did not open pull request 7 of Contoso Web in Contoso Labs, so it keeps no record of it.']);
  });

  it('refuses a record that holds a stored credential’s value, and writes nothing', async () => {
    await withDatabase(async (db) => new CredentialStore(db, Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64')).set('claude-api-key', API_KEY));
    await planJob(`The key is ${API_KEY}`);

    expect(await run(['export-record', '--project', 'Contoso Labs', '--work-item', '42', '--out', path.join(root, 'leak.json')])).toBe(1);
    expect(err[0]).toMatch(/^The record was not exported: it contains the value of the stored credential "claude-api-key"\./);
    expect(err.join('\n')).not.toContain(API_KEY);
    expect(fs.existsSync(path.join(root, 'leak.json'))).toBe(false);

    // Without the master key the stored credential cannot be checked, so the export is refused too.
    expect(await run(['export-record', '--project', 'Contoso Labs', '--work-item', '42', '--out', path.join(root, 'unchecked.json')], false)).toBe(1);
    expect(err[0]).toMatch(/could not be read \(no master key is configured\)/);
  });

  it('needs no master key while no credential is stored', async () => {
    await planJob();
    expect(await run(['export-record', '--project', 'Contoso Labs', '--work-item', '42', '--out', path.join(root, 'r.json')], false)).toBe(0);
  });

  describe('what it reads from Azure DevOps', () => {
    const azureDevOpsOf = (file: string) => (JSON.parse(fs.readFileSync(file, 'utf8')) as { azureDevOps: unknown }).azureDevOps;

    it('says why it read nothing without a master key, or without an organization URL', async () => {
      await planJob();
      const noKey = path.join(root, 'no-key.json');
      const noOrganization = path.join(root, 'no-organization.json');

      expect(await run(['export-record', '--project', 'Contoso Labs', '--work-item', '42', '--out', noKey], false)).toBe(0);
      expect(await run(['export-record', '--project', 'Contoso Labs', '--work-item', '42', '--out', noOrganization])).toBe(0);

      expect(azureDevOpsOf(noKey)).toEqual({ read: false, why: 'Azure DevOps was not read: no master key is configured, so no Azure DevOps credential could be read' });
      expect(azureDevOpsOf(noOrganization)).toEqual({ read: false, why: 'Azure DevOps was not read: no organization URL is set' });
    });

    it("reads the work item's plans with the factory's own credential, in the project's plan type", async () => {
      await planJob();
      expect(await run(['set-organization', 'https://dev.azure.com/example'])).toBe(0);
      expect(await run(['add-repo', 'Contoso Labs', 'Contoso Web'])).toBe(0);
      expect(await run(['override', 'Contoso Labs', '-', 'plan-work-item-type', 'Implementation Plan'])).toBe(0);
      expect(await runCli(['set-credential', 'azure-devops-pat'], { ...io(true), readSecret: async () => 'test-pat-0123456789abcdef' })).toBe(0);
      const asked: string[] = [];
      const fetchImpl = (async (input: string | URL | Request) => {
        asked.push(String(input));
        // The work item has no children, so there are no plans to read the history of.
        return new Response(JSON.stringify({ id: 42, rev: 3, fields: {}, relations: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;
      const file = path.join(root, 'read.json');

      out = [];
      err = [];
      expect(await runCli(['export-record', '--project', 'Contoso Labs', '--work-item', '42', '--out', file], { ...io(true), fetch: fetchImpl }), err.join('\n')).toBe(0);

      expect(azureDevOpsOf(file)).toEqual({ read: true, at: expect.any(String), plans: [], pullRequests: [] });
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.every((url) => url.startsWith('https://dev.azure.com/example/Contoso%20Labs/_apis/wit/workitems/42?'))).toBe(true);
      expect(fs.readFileSync(file, 'utf8')).not.toContain('test-pat-0123456789abcdef');
    });
  });
});
