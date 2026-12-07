// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { defaultJobSettings, type JobSettings } from '../db/job-settings.js';
import { openTestDatabase } from '../db/testing.js';
import { WarmUpRepository } from '../db/warm-ups.js';
import { createLogger } from '../logger.js';
import type { CommandOptions } from '../stages/verify.js';
import { repoCachesPath } from '../workspace/folders.js';
import { runGit } from '../workspace/git.js';
import { WorkspaceManager } from '../workspace/workspaces.js';
import { WarmUps } from './warm-ups.js';

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
const TARGET = { project: 'Contoso Labs', repo: 'Contoso Web' };
/** When the stand-in build's output was made, in seconds. */
const BUILT_AT = 1_700_000_000;
const WARM_UP = { commands: ['fill the cache'], keyFiles: ['Cargo.lock'], probe: null, paths: [{ path: 'cargo', mode: 'copy' as const, to: 'home' as const }] };

/**
 * A warm-up from a job's fetch to its cache, with a real clone, real folders and the real table:
 * only the commands are stand-ins, which write into `SIGIL_CACHE_DIR` as a real one would. They
 * run unconfined here, so that the test runs the same on every platform; the sandbox around them
 * is tested in workspace/sandboxed-shell.integration.test.ts.
 */
describe('a warm-up, from a fetch to its cache', () => {
  let root: string;
  let workDir: string;
  let handle: DbHandle;
  let warmUps: WarmUps;
  let workspaces: WorkspaceManager;
  let ran: CommandOptions[];
  let fail: boolean;
  let settings: JobSettings;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-warm-'));
    const origin = path.join(root, 'origin');
    workDir = path.join(root, 'work');
    await runGit(['init', '--initial-branch', 'main', origin]);
    // One line with no line end: where git has core.autocrlf, as Git for Windows sets it, a checkout would end it with CRLF (bug 706).
    fs.writeFileSync(path.join(origin, 'Cargo.lock'), 'version = 3');
    await runGit(['add', '.'], { cwd: origin });
    await runGit([...IDENTITY, 'commit', '-m', 'Add Cargo.lock'], { cwd: origin });
    handle = await openTestDatabase();
    ran = [];
    fail = false;
    settings = { ...defaultJobSettings(), warmUp: WARM_UP, values: { ...defaultJobSettings().values, allowUnsandboxedAgents: true } };
    workspaces = new WorkspaceManager({ workDir, remoteUrl: () => origin, authHeader: () => 'Authorization: Basic c2VjcmV0', onFetched: (target, fetched) => void warmUps.consider(target, { baseBranch: fetched.defaultBranch }) });
    warmUps = new WarmUps({
      workDir,
      repository: new WarmUpRepository(handle.db),
      workspaces,
      settingsFor: async () => settings,
      logger: createLogger('silent'),
      // No sandbox runs on it: the commands run unconfined, as allowed. Its folders are named with this machine's own paths (bug 706), so a Linux or macOS machine is told FreeBSD, which has no sandbox either.
      platform: process.platform === 'win32' ? 'win32' : 'freebsd',
      run: async (command, options) => {
        ran.push(options);
        // A build leaves its output in the checkout, older than anything checked out after it.
        if (command === 'build it') {
          fs.mkdirSync(path.join(options.cwd, 'target', 'debug'), { recursive: true });
          fs.writeFileSync(path.join(options.cwd, 'target', 'debug', 'app'), 'built');
          fs.utimesSync(path.join(options.cwd, 'target', 'debug', 'app'), BUILT_AT, BUILT_AT);
          return { exitCode: 0, output: '', timedOut: false };
        }
        // The checkout is there, at the commit, while the commands run.
        expect(fs.readFileSync(path.join(options.cwd, 'Cargo.lock'), 'utf8')).toBe('version = 3');
        fs.mkdirSync(path.join(options.env.SIGIL_CACHE_DIR!, 'cargo'), { recursive: true });
        fs.writeFileSync(path.join(options.env.SIGIL_CACHE_DIR!, 'cargo', 'crate.txt'), 'filled');
        return { exitCode: fail ? 1 : 0, output: fail ? 'error: no network' : '', timedOut: false };
      },
    });
  });

  afterEach(() => {
    handle.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /** A job's fetch, and the look at the repo's warm cache that follows it. */
  const fetch = async () => {
    await workspaces.prepare({ jobId: `job-${Date.now()}`, ...TARGET });
    await warmUps.consider(TARGET, { baseBranch: 'main' });
  };

  it('fills the cache for the key, removes everything else it used, and is not queued again for the same key', async () => {
    await fetch();
    const claimed = (await warmUps.claim())!;
    await claimed.run(new AbortController().signal);

    const caches = repoCachesPath(workDir, TARGET.project, TARGET.repo);
    const [cache, ...others] = fs.readdirSync(caches);
    expect(others).toEqual([]);
    expect(cache).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.readFileSync(path.join(caches, cache!, 'cargo', 'crate.txt'), 'utf8')).toBe('filled');
    expect(fs.existsSync(ran[0]!.cwd)).toBe(false);
    expect(fs.readdirSync(path.join(workDir, 'homes')).filter((name) => name.startsWith('warm-up-'))).toEqual([]);
    // Its size is what its commands wrote: "filled".
    expect((await new WarmUpRepository(handle.db).latest()).get('Contoso Labs/Contoso Web')).toMatchObject({ status: 'succeeded', key: cache, sizeBytes: 6 });

    await fetch();
    expect(await warmUps.claim()).toBeNull();
  });

  it("keeps the build's output in the cache with its times, out of the checkout it was built in (story 653)", async () => {
    settings = { ...settings, warmUp: { ...WARM_UP, build: ['build it'], outputs: ['target'] } };
    await fetch();
    await (await warmUps.claim())!.run(new AbortController().signal);

    const caches = repoCachesPath(workDir, TARGET.project, TARGET.repo);
    const [cache] = fs.readdirSync(caches);
    const app = path.join(caches, cache!, '.build-output', 'target', 'debug', 'app');
    expect(fs.readFileSync(app, 'utf8')).toBe('built');
    expect(fs.statSync(app).mtimeMs).toBe(BUILT_AT * 1000);
    expect(fs.existsSync(ran[0]!.cwd)).toBe(false);
    // The build's output counts toward the cache's size: "filled" and "built".
    expect((await new WarmUpRepository(handle.db).latest()).get('Contoso Labs/Contoso Web')).toMatchObject({ status: 'succeeded', sizeBytes: 11 });
  });

  it('leaves no cache when a command fails, and queues it again at the next fetch', async () => {
    fail = true;
    await fetch();
    await (await warmUps.claim())!.run(new AbortController().signal);

    expect(fs.readdirSync(repoCachesPath(workDir, TARGET.project, TARGET.repo))).toEqual([]);
    expect((await new WarmUpRepository(handle.db).latest()).get('Contoso Labs/Contoso Web')).toMatchObject({ status: 'failed', outputTail: 'error: no network' });

    await fetch();
    expect(await warmUps.claim()).not.toBeNull();
  });

  it('cleans up after a warm-up the factory stopped during', async () => {
    await fetch();
    const claimed = (await warmUps.claim())!;
    const { key } = (await new WarmUpRepository(handle.db).latest()).get('Contoso Labs/Contoso Web')!;
    // The cache's folder it was filling, and the folder an older version filled instead.
    const cache = path.join(repoCachesPath(workDir, TARGET.project, TARGET.repo), key, 'cargo');
    const filling = path.join(repoCachesPath(workDir, TARGET.project, TARGET.repo), '.filling-w0');
    const home = path.join(workDir, 'homes', `warm-up-${claimed.id}`);
    for (const folder of [cache, filling, home]) {
      fs.mkdirSync(folder, { recursive: true });
    }

    expect((await warmUps.cleanUp()).map((row) => row.id)).toEqual([claimed.id]);
    expect(fs.readdirSync(repoCachesPath(workDir, TARGET.project, TARGET.repo))).toEqual([]);
    expect(fs.existsSync(home)).toBe(false);
  });
});
