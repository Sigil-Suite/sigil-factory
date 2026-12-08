// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { openTestDatabase } from '../db/testing.js';
import { WarmUpRepository } from '../db/warm-ups.js';
import { repoCachesPath } from '../workspace/folders.js';
import { runGit } from '../workspace/git.js';
import { WorkspaceManager } from '../workspace/workspaces.js';
import { JobCaches } from './job-caches.js';

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
const TARGET = { project: 'Contoso Labs', repo: 'Contoso Web' };
const KEY = 'e'.repeat(64);
const WARM_UP = {
  commands: ['fill'],
  keyFiles: ['package-lock.json'],
  probe: null,
  paths: [
    { path: 'npm', mode: 'read' as const },
    { path: 'cargo', mode: 'copy' as const, to: 'home' as const },
    { path: 'node_modules', mode: 'copy' as const, to: 'workspace' as const },
  ],
};

/** A job given its repo's cache with real folders, the real table and a real checkout. */
describe("a job's warm cache", () => {
  let root: string;
  let workDir: string;
  let handle: DbHandle;
  let workspaces: WorkspaceManager;
  let caches: JobCaches;
  let cache: string;
  let origin: string;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-job-cache-'));
    origin = path.join(root, 'origin');
    workDir = path.join(root, 'work');
    await runGit(['init', '--initial-branch', 'main', origin]);
    fs.writeFileSync(path.join(origin, 'package-lock.json'), '{}\n');
    await runGit(['add', '.'], { cwd: origin });
    await runGit([...IDENTITY, 'commit', '-m', 'Add package-lock.json'], { cwd: origin });
    handle = await openTestDatabase();
    const repository = new WarmUpRepository(handle.db);
    // The cache was filled from the default branch's commit, as a warm-up fills it.
    const commit = (await runGit(['rev-parse', 'HEAD'], { cwd: origin })).trim();
    const { row } = await repository.queue(TARGET, KEY, commit);
    await repository.claimNext();
    await repository.finish(row.id, { status: 'succeeded' });
    cache = path.join(repoCachesPath(workDir, TARGET.project, TARGET.repo), KEY);
    for (const [file, content] of [['npm/index.json', 'npm'], ['cargo/registry/crate.txt', 'crate'], ['node_modules/left-pad/index.js', 'pad']]) {
      fs.mkdirSync(path.dirname(path.join(cache, file!)), { recursive: true });
      fs.writeFileSync(path.join(cache, file!), content!);
    }
    workspaces = new WorkspaceManager({ workDir, remoteUrl: () => origin, authHeader: () => 'Authorization: Basic c2VjcmV0' });
    caches = new JobCaches({ workDir, repository, fileAt: (target, at, file) => workspaces.fileInClone(target.project, target.repo, at, file), excludeCopies: (target, paths) => workspaces.excludeCacheCopies(target.project, target.repo, paths) });
  });

  afterEach(() => {
    handle.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("is the newest filled cache: read paths named, copies the job's own, and the workspace's copy never committed", async () => {
    const workspace = await workspaces.prepare({ jobId: 'job-1', ...TARGET });

    const given = await caches.forJob(TARGET, WARM_UP, { id: 'job-1', home: workspace.home, workspace: workspace.path });

    expect(given.cache).toEqual({ key: KEY, folder: cache, reads: [path.join(cache, 'npm')] });
    expect(given.record).toMatchObject({ key: KEY, copyMs: expect.any(Number) });
    expect(fs.readFileSync(path.join(workspace.home, 'cargo', 'registry', 'crate.txt'), 'utf8')).toBe('crate');
    expect(fs.readFileSync(path.join(workspace.path, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('pad');

    // A change to a copy does not reach the cache.
    fs.writeFileSync(path.join(workspace.home, 'cargo', 'registry', 'crate.txt'), 'changed by the job');
    fs.rmSync(path.join(workspace.path, 'node_modules', 'left-pad'), { recursive: true });
    expect(fs.readFileSync(path.join(cache, 'cargo', 'registry', 'crate.txt'), 'utf8')).toBe('crate');
    expect(fs.existsSync(path.join(cache, 'node_modules', 'left-pad', 'index.js'))).toBe(true);

    // The copy in the workspace is ignored by git there: nothing of it would be committed.
    fs.mkdirSync(path.join(workspace.path, 'node_modules', 'again'), { recursive: true });
    fs.writeFileSync(path.join(workspace.path, 'node_modules', 'again', 'index.js'), 'x');
    expect(await runGit(['status', '--porcelain', '--untracked-files=all'], { cwd: workspace.path })).toBe('');
  });

  it("copies the build output into a workspace with its times, older than the job's own files, and never committed (story 653)", async () => {
    const built = path.join(cache, '.build-output', 'target', 'debug', 'app');
    fs.mkdirSync(path.dirname(built), { recursive: true });
    fs.writeFileSync(built, 'built');
    fs.utimesSync(built, 1_700_000_000, 1_700_000_000);
    const workspace = await workspaces.prepare({ jobId: 'job-3', ...TARGET });

    const given = await caches.forJob(TARGET, { ...WARM_UP, build: ['build'], outputs: ['target'] }, { id: 'job-3', home: workspace.home, workspace: workspace.path }, { buildOutput: true });

    const copied = path.join(workspace.path, 'target', 'debug', 'app');
    expect(given.record).toMatchObject({ key: KEY, buildOutput: ['target'] });
    expect(fs.readFileSync(copied, 'utf8')).toBe('built');
    expect(fs.statSync(copied).mtimeMs).toBe(1_700_000_000_000);
    expect(fs.statSync(copied).mtimeMs).toBeLessThan(fs.statSync(path.join(workspace.path, 'package-lock.json')).mtimeMs);
    expect(await runGit(['status', '--porcelain', '--untracked-files=all'], { cwd: workspace.path })).toBe('');
  });

  it('says whether the copies were clones, and leaves nothing of the probe behind (bug 735)', async () => {
    const workspace = await workspaces.prepare({ jobId: 'job-6', ...TARGET });

    const given = await caches.forJob(TARGET, WARM_UP, { id: 'job-6', home: workspace.home, workspace: workspace.path });

    // Which it is depends on the machine's file system (a temporary folder on NTFS or ext4 cannot clone; on btrfs it can).
    expect(given.record.cloned).toEqual(expect.any(Boolean));
    const probes = (folder: string) => fs.readdirSync(folder).filter((name) => name.startsWith('.clone-probe-'));
    expect(probes(repoCachesPath(workDir, TARGET.project, TARGET.repo))).toEqual([]);
    expect(probes(path.dirname(workspace.path))).toEqual([]);
  });

  // Windows makes no symbolic link without Developer Mode; on Linux this runs the copy through cp.
  it.skipIf(process.platform === 'win32')('copies a link in the build output as the link it is, not what it leads to', async () => {
    const output = path.join(cache, '.build-output', 'target', 'debug');
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'app-0123'), 'built');
    fs.symlinkSync('app-0123', path.join(output, 'app'));
    const workspace = await workspaces.prepare({ jobId: 'job-7', ...TARGET });

    await caches.forJob(TARGET, { ...WARM_UP, build: ['build'], outputs: ['target'] }, { id: 'job-7', home: workspace.home, workspace: workspace.path }, { buildOutput: true });

    const link = path.join(workspace.path, 'target', 'debug', 'app');
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(link)).toBe('app-0123');
    expect(fs.readFileSync(link, 'utf8')).toBe('built');
  });

  it("starts a job cold on a branch whose key files differ from the cache's commit, as a Feature branch after a story added a dependency (bug 701)", async () => {
    await runGit(['checkout', '-b', 'feature/1'], { cwd: origin });
    fs.writeFileSync(path.join(origin, 'package-lock.json'), '{ "packages": { "left-pad": {} } }\n');
    await runGit([...IDENTITY, 'commit', '-am', 'Add left-pad'], { cwd: origin });
    await runGit(['checkout', 'main'], { cwd: origin });
    const onFeature = await workspaces.prepare({ jobId: 'job-4', ...TARGET }, { targetBranch: 'feature/1' });

    const given = await caches.forJob(TARGET, WARM_UP, { id: 'job-4', home: onFeature.home, workspace: onFeature.path });

    expect(given.cache).toBeNull();
    expect(given.record).toMatchObject({ key: null, keyFiles: ['package-lock.json'] });
    expect(fs.existsSync(path.join(onFeature.path, 'node_modules'))).toBe(false);

    // A job on the default branch, whose key files are the cache's, is given it.
    const onMain = await workspaces.prepare({ jobId: 'job-5', ...TARGET });
    expect((await caches.forJob(TARGET, WARM_UP, { id: 'job-5', home: onMain.home, workspace: onMain.path })).cache?.key).toBe(KEY);
  });

  it('starts a job cold when the filled cache is gone', async () => {
    fs.rmSync(cache, { recursive: true });
    const workspace = await workspaces.prepare({ jobId: 'job-2', ...TARGET });

    expect(await caches.forJob(TARGET, WARM_UP, { id: 'job-1', home: workspace.home, workspace: workspace.path })).toEqual({ cache: null, record: { key: null, cold: 'no warm-up has filled a cache for the repo yet' } });
  });
});
