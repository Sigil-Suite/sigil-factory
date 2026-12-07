// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// The warm-ups run on Linux here (`platform`), whose folders are POSIX paths on any machine that runs the tests.
import { posix as path, win32 } from 'node:path';
import { NO_WARM_UP, type WarmUp } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { defaultJobSettings, type JobSettings } from '../db/job-settings.js';
import type { WarmUpEnd, WarmUpRow } from '../db/warm-ups.js';
import type { AuditEntry } from '../db/audit.js';
import { createLogger } from '../logger.js';
import type { CommandOptions, CommandResult } from '../stages/verify.js';
import { repoCachesPath } from '../workspace/folders.js';
import { warmUpKey } from './key.js';
import { WarmUps, type WarmUpFiles, type WarmUpsDependencies } from './warm-ups.js';

const WORK = '/work';
const TARGET = { project: 'Sandbox', repo: 'sandbox-api' };
const COMMIT = 'c0ffee0000000000000000000000000000000000';
const CARGO: WarmUp = { commands: ['cargo fetch --locked', 'cargo build --locked --tests'], keyFiles: ['Cargo.lock'], probe: 'rustc -V', paths: [{ path: 'cargo', mode: 'copy', to: 'home' }] };
const SERVICE = { dataDir: '/var/lib/sigil-factory', masterKeyFile: null, credentialsDirectory: null, workDir: WORK };
const CACHES = repoCachesPath(WORK, TARGET.project, TARGET.repo, path);
/** The key CARGO's cache has with this Cargo.lock and this probe output. */
const KEY = warmUpKey({ commands: CARGO.commands, keyFiles: [{ path: 'Cargo.lock', content: 'lock v1' }], probe: { command: 'rustc -V', output: '0\nrustc 1.83.0' } });

/** The folders there are, kept in memory. */
function memoryFiles(...existing: string[]): WarmUpFiles & { folders: Set<string>; sizes: Map<string, number> } {
  const folders = new Set(existing);
  const sizes = new Map<string, number>();
  // The names directly in a folder: of the folders there are, and of the folders they are in.
  const under = (folder: string) => [...new Set([...folders].filter((each) => each.startsWith(`${folder}/`)).map((each) => each.slice(folder.length + 1).split('/')[0]!))];
  return {
    folders,
    sizes,
    exists: async (folder) => folders.has(folder) || [...folders].some((each) => each.startsWith(`${folder}/`)),
    fresh: async (folder) => {
      folders.add(folder);
    },
    remove: async (folder) => {
      for (const each of [...folders]) {
        if (each === folder || each.startsWith(`${folder}/`)) {
          folders.delete(each);
        }
      }
    },
    // A folder moves with everything in it.
    move: async (from, to) => {
      for (const each of [...folders]) {
        if (each === from || each.startsWith(`${from}/`)) {
          folders.delete(each);
          folders.add(`${to}${each.slice(from.length)}`);
        }
      }
    },
    list: async (folder) => under(folder),
    size: async (folder) => sizes.get(folder) ?? 0,
  };
}

/** The warm-ups table, kept in memory. */
function memoryRepository() {
  const rows: WarmUpRow[] = [];
  const ends: { id: string; end: WarmUpEnd }[] = [];
  /** The caches recorded besides those the test's warm-ups fill. */
  const present: WarmUpRow[] = [];
  const row = (values: Partial<WarmUpRow>): WarmUpRow => ({ id: `w${rows.length + 1}`, ...TARGET, key: KEY, commit: COMMIT, branch: null, status: 'queued', queuedAt: 1, startedAt: null, finishedAt: null, error: null, outputTail: null, refusedHosts: null, sizeBytes: null, removedAt: null, ...values });
  return {
    rows,
    ends,
    present,
    row,
    presentCaches: async () => present,
    queue: async (target: { project: string; repo: string }, key: string, commit: string, branch: string | null = null) => {
      const same = rows.find((each) => each.key === key && (each.status === 'queued' || each.status === 'running'));
      if (same) {
        return { row: same, queued: false };
      }
      const added = row({ ...target, key, commit, branch });
      rows.push(added);
      return { row: added, queued: true };
    },
    claimNext: async () => {
      const next = rows.find((each) => each.status === 'queued');
      if (next) {
        next.status = 'running';
      }
      return next;
    },
    finish: async (id: string, end: WarmUpEnd) => {
      ends.push({ id, end });
      rows.find((each) => each.id === id)!.status = end.status;
    },
    cancelInterrupted: async () => rows.filter((each) => each.status === 'running').map((each) => Object.assign(each, { status: 'cancelled' })),
  };
}

type Ran = { command: string; options: CommandOptions };

function setUp(over: Partial<WarmUpsDependencies> & { warmUp?: WarmUp; results?: Record<string, Partial<CommandResult>>; existing?: string[] } = {}) {
  const files = memoryFiles(...(over.existing ?? []));
  const repository = memoryRepository();
  const ran: Ran[] = [];
  const audited: AuditEntry[] = [];
  const checkouts: string[] = [];
  const removed: string[] = [];
  let queuedCalls = 0;
  const settings: JobSettings = { ...defaultJobSettings(), warmUp: over.warmUp ?? CARGO, jobEnvironment: ['CARGO_HOME=$JOB_HOME/.cargo'] };
  const warmUps = new WarmUps({
    workDir: WORK,
    repository,
    workspaces: {
      fetchedHead: async () => COMMIT,
      fileInClone: async (_project, _repo, _commit, file) => (file === 'Cargo.lock' ? 'lock v1' : null),
      checkOut: async (_project, _repo, _commit, folder) => {
        checkouts.push(folder);
        files.folders.add(folder);
      },
      removeCheckout: async (_project, _repo, folder) => {
        removed.push(folder);
        files.folders.delete(folder);
      },
    },
    settingsFor: async () => settings,
    logger: createLogger('silent'),
    record: async (entry) => {
      audited.push(entry);
    },
    onQueued: () => {
      queuedCalls += 1;
    },
    platform: 'linux',
    serviceFolders: SERVICE,
    env: { PATH: '/usr/bin', SECRET_TOKEN: 'never' },
    files,
    run: async (command, options) => {
      ran.push({ command, options });
      return { exitCode: 0, output: command === 'rustc -V' ? 'rustc 1.83.0\n' : 'ok', timedOut: false, ...over.results?.[command] };
    },
    ...over,
  });
  return { warmUps, files, repository, ran, audited, checkouts, removed, settings, queued: () => queuedCalls };
}

describe('WarmUps', () => {
  describe('after a fetch', () => {
    it("queues a warm-up when no cache has the repo's key, once", async () => {
      const { warmUps, repository, ran, queued, files } = setUp();

      await warmUps.consider(TARGET, { baseBranch: 'main' });
      await warmUps.consider(TARGET, { baseBranch: 'main' });

      expect(repository.rows).toMatchObject([{ ...TARGET, key: KEY, commit: COMMIT, status: 'queued' }]);
      expect(queued()).toBe(1);
      // The probe ran in the sandbox, in a home folder of its own that is gone afterwards, with nothing of the service's.
      const probe = ran.find((each) => each.command === 'rustc -V')!;
      expect(probe.options.sandbox?.filesystem.allowWrite).toContain(probe.options.cwd);
      expect(probe.options.env.HOME).toBe(probe.options.cwd);
      expect(probe.options.env).not.toHaveProperty('SECRET_TOKEN');
      expect(probe.options.env).not.toHaveProperty('SIGIL_CACHE_DIR');
      expect(files.folders.has(probe.options.cwd)).toBe(false);
    });

    it('queues nothing when the cache for the key is there, or the repo has no warm-up', async () => {
      const warm = setUp({ existing: [path.join(CACHES, KEY)] });
      await warm.warmUps.consider(TARGET, { baseBranch: 'main' });
      expect(warm.repository.rows).toEqual([]);

      const none = setUp({ warmUp: NO_WARM_UP });
      await none.warmUps.consider(TARGET, { baseBranch: 'main' });
      expect(none.repository.rows).toEqual([]);
      expect(none.ran).toEqual([]);
    });

    it('keys a probe that fails by its exit code, and one that cannot run by why', async () => {
      const failing = setUp({ results: { 'rustc -V': { exitCode: 127, output: 'rustc: not found' } } });
      await failing.warmUps.consider(TARGET, { baseBranch: 'main' });
      expect(failing.repository.rows[0]!.key).toBe(warmUpKey({ commands: CARGO.commands, keyFiles: [{ path: 'Cargo.lock', content: 'lock v1' }], probe: { command: 'rustc -V', output: '127\nrustc: not found' } }));

      const refused = setUp({ platform: 'win32' });
      await refused.warmUps.consider(TARGET, { baseBranch: 'main' });
      expect(refused.ran).toEqual([]);
      expect(refused.repository.rows[0]!.key).not.toBe(KEY);
    });

    it('reads only the repo\'s warm-up when it has none, not the settings of a job', async () => {
      let settingsRead = 0;
      const { warmUps, repository, ran } = setUp({
        warmUpOf: async () => NO_WARM_UP,
        settingsFor: async () => {
          settingsRead += 1;
          return defaultJobSettings();
        },
      });
      await warmUps.consider(TARGET, { baseBranch: 'main' });
      expect(settingsRead).toBe(0);
      expect(repository.rows).toEqual([]);
      expect(ran).toEqual([]);

      const withOne = setUp({ warmUpOf: async () => CARGO });
      await withOne.warmUps.consider(TARGET, { baseBranch: 'main' });
      expect(withOne.repository.rows).toHaveLength(1);
    });

    it('never throws: what goes wrong is left for the next fetch', async () => {
      const { warmUps, repository } = setUp({ settingsFor: async () => Promise.reject(new Error('database is locked')) });
      await expect(warmUps.consider(TARGET, { baseBranch: 'main' })).resolves.toBeUndefined();
      expect(repository.rows).toEqual([]);
    });

    describe("of a job on a Feature branch (bug 708)", () => {
      const FEATURE = 'feature/418-f4';
      const FEATURE_COMMIT = 'feed000000000000000000000000000000000000';
      const PROBE = { command: 'rustc -V', output: '0\nrustc 1.83.0' };
      /** The clone, with the Feature branch's head and its Cargo.lock: `lock v2` once a story has added a dependency. */
      const clone = (featureLock: string | null, featureHead: string | null = FEATURE_COMMIT) => ({
        fetchedHead: async (_project: string, _repo: string, branch: string) => (branch === 'main' ? COMMIT : branch === FEATURE ? featureHead : null),
        fileInClone: async (_project: string, _repo: string, commit: string, file: string) => (file !== 'Cargo.lock' ? null : commit === COMMIT ? 'lock v1' : featureLock),
        checkOut: async () => undefined,
        removeCheckout: async () => undefined,
      });
      const featureKey = warmUpKey({ commands: CARGO.commands, keyFiles: [{ path: 'Cargo.lock', content: 'lock v2' }], probe: PROBE, branch: FEATURE });

      it("queues a warm-up of the branch, keyed by it, once a story has changed a key file, besides the default branch's", async () => {
        const { warmUps, repository, ran, queued } = setUp({ workspaces: clone('lock v2') });

        await warmUps.consider(TARGET, { baseBranch: 'main', featureBranch: FEATURE });
        await warmUps.consider(TARGET, { baseBranch: 'main', featureBranch: FEATURE });

        expect(repository.rows).toMatchObject([
          { key: KEY, commit: COMMIT, branch: null, status: 'queued' },
          { key: featureKey, commit: FEATURE_COMMIT, branch: FEATURE, status: 'queued' },
        ]);
        expect(queued()).toBe(2);
        // The probe ran once for both.
        expect(ran.filter((each) => each.command === 'rustc -V')).toHaveLength(2);
      });

      it("queues none while the branch's key files are the default branch's, or a cache the default branch had matches them", async () => {
        const same = setUp({ workspaces: clone('lock v1'), existing: [path.join(CACHES, KEY)] });
        await same.warmUps.consider(TARGET, { baseBranch: 'main', featureBranch: FEATURE });
        expect(same.repository.rows).toEqual([]);

        // The default branch moved on to lock v3 after the Feature branch was made: its cache of lock v2 is still there.
        const older = warmUpKey({ commands: CARGO.commands, keyFiles: [{ path: 'Cargo.lock', content: 'lock v2' }], probe: PROBE });
        const behind = setUp({ workspaces: clone('lock v2'), existing: [path.join(CACHES, KEY), path.join(CACHES, older)] });
        await behind.warmUps.consider(TARGET, { baseBranch: 'main', featureBranch: FEATURE });
        expect(behind.repository.rows).toEqual([]);
      });

      it("queues none when the branch's cache is there, the clone lacks the branch, or the job works from the default branch", async () => {
        const filled = setUp({ workspaces: clone('lock v2'), existing: [path.join(CACHES, KEY), path.join(CACHES, featureKey)] });
        await filled.warmUps.consider(TARGET, { baseBranch: 'main', featureBranch: FEATURE });
        expect(filled.repository.rows).toEqual([]);

        const missing = setUp({ workspaces: clone('lock v2', null), existing: [path.join(CACHES, KEY)] });
        await missing.warmUps.consider(TARGET, { baseBranch: 'main', featureBranch: FEATURE });
        expect(missing.repository.rows).toEqual([]);

        for (const featureBranch of [null, 'main']) {
          const plain = setUp({ workspaces: clone('lock v2'), existing: [path.join(CACHES, KEY)] });
          await plain.warmUps.consider(TARGET, { baseBranch: 'main', featureBranch });
          expect(plain.repository.rows).toEqual([]);
        }
      });

      it("fills the branch's cache from the branch's commit, and records the branch in the log and the audit", async () => {
        const checkedOut: string[] = [];
        const { warmUps, audited, files } = setUp({
          workspaces: { ...clone('lock v2'), checkOut: async (_project, _repo, commit) => void checkedOut.push(commit) },
          existing: [path.join(CACHES, KEY)],
        });
        await warmUps.consider(TARGET, { baseBranch: 'main', featureBranch: FEATURE });

        await (await warmUps.claim())!.run(new AbortController().signal);

        expect(checkedOut).toEqual([FEATURE_COMMIT]);
        expect(files.folders.has(path.join(CACHES, featureKey))).toBe(true);
        expect(audited[0]).toMatchObject({ action: 'factory.warm-up-start', detail: { key: featureKey, commit: FEATURE_COMMIT, branch: FEATURE } });
      });
    });

    it('does nothing for a branch the clone does not have', async () => {
      const { warmUps, repository } = setUp({
        workspaces: { fetchedHead: async () => null, fileInClone: async () => null, checkOut: async () => undefined, removeCheckout: async () => undefined },
      });
      await warmUps.consider(TARGET, { baseBranch: 'main' });
      expect(repository.rows).toEqual([]);
    });
  });

  describe('a warm-up the worker runs', () => {
    it("runs the commands in a checkout of the commit, writing only the cache's own folder, made fresh", async () => {
      const { warmUps, repository, ran, files, audited, checkouts, removed } = setUp();
      await warmUps.consider(TARGET, { baseBranch: 'main' });
      const claimed = (await warmUps.claim())!;
      ran.length = 0;

      await claimed.run(new AbortController().signal);

      const cache = path.join(CACHES, KEY);
      const checkout = path.join(WORK, 'workspaces', `warm-up-${claimed.id}`);
      const home = path.join(WORK, 'homes', `warm-up-${claimed.id}`);
      expect(ran.map((each) => each.command)).toEqual(CARGO.commands);
      for (const { options } of ran) {
        expect(options.cwd).toBe(checkout);
        expect(options.env.SIGIL_CACHE_DIR).toBe(cache);
        expect(options.env.HOME).toBe(home);
        expect(options.env.CARGO_HOME).toBe(`${home}/.cargo`);
        expect(options.env).not.toHaveProperty('SECRET_TOKEN');
        expect(options.sandbox?.filesystem.allowWrite).toEqual([checkout, home, cache]);
        expect(options.timeoutMs).toBe(defaultJobSettings().values.commandMinutes * 60_000);
      }
      expect(checkouts).toEqual([checkout]);
      expect(removed).toEqual([checkout]);
      expect([...files.folders]).toEqual([path.join(CACHES, KEY)]);
      expect(repository.ends).toEqual([{ id: claimed.id, end: { status: 'succeeded', sizeBytes: 0 } }]);
      expect(audited.map((entry) => [entry.actor, entry.action, entry.target])).toEqual([
        ['factory', 'factory.warm-up-start', 'Sandbox/sandbox-api'],
        ['factory', 'factory.warm-up-end', 'Sandbox/sandbox-api'],
      ]);
      expect(audited[1]!.detail).toMatchObject({ warmUp: claimed.id, key: KEY, status: 'succeeded' });
    });

    describe('with a build (story 653)', () => {
      const BUILT: WarmUp = { ...CARGO, commands: ['cargo fetch --locked'], build: ['cargo build --locked --tests'], outputs: ['target', 'web/dist'] };
      const BUILT_KEY = warmUpKey({ commands: BUILT.commands, keyFiles: [{ path: 'Cargo.lock', content: 'lock v1' }], probe: { command: 'rustc -V', output: '0\nrustc 1.83.0' }, build: { commands: BUILT.build!, outputs: BUILT.outputs! } });
      const checkout = path.join(WORK, 'workspaces', 'warm-up-w1');
      const made = [path.join(checkout, 'target', 'debug'), path.join(checkout, 'web', 'dist')];

      it('builds after the commands, as they ran, and keeps each output folder in the cache', async () => {
        const { warmUps, repository, ran, files } = setUp({ warmUp: BUILT, existing: made });
        await warmUps.consider(TARGET, { baseBranch: 'main' });
        expect(repository.rows[0]!.key).toBe(BUILT_KEY);
        const claimed = (await warmUps.claim())!;
        ran.length = 0;

        await claimed.run(new AbortController().signal);

        expect(ran.map((each) => each.command)).toEqual(['cargo fetch --locked', 'cargo build --locked --tests']);
        expect(ran[1]!.options).toEqual(ran[0]!.options);
        expect([...files.folders].sort()).toEqual([path.join(CACHES, BUILT_KEY), path.join(CACHES, BUILT_KEY, '.build-output', 'target', 'debug'), path.join(CACHES, BUILT_KEY, '.build-output', 'web', 'dist')]);
        expect(repository.ends.map((each) => each.end.status)).toEqual(['succeeded']);
      });

      it('fails when the build fails, saying so, and keeps nothing', async () => {
        const { warmUps, repository, files } = setUp({ warmUp: BUILT, existing: made, results: { 'cargo build --locked --tests': { exitCode: 101, output: 'error[E0425]' } } });
        await warmUps.consider(TARGET, { baseBranch: 'main' });
        await (await warmUps.claim())!.run(new AbortController().signal);

        expect(repository.ends.map((each) => each.end)).toEqual([{ status: 'failed', error: 'The build: `cargo build --locked --tests` exited with code 101.', outputTail: 'error[E0425]', refusedHosts: expect.any(Array) }]);
        expect([...files.folders].filter((each) => each.startsWith(CACHES))).toEqual([]);
      });

      it('fails when the build leaves an output folder out, and keeps nothing', async () => {
        const { warmUps, repository, files } = setUp({ warmUp: BUILT, existing: [made[0]!] });
        await warmUps.consider(TARGET, { baseBranch: 'main' });
        await (await warmUps.claim())!.run(new AbortController().signal);

        expect(repository.ends.map((each) => each.end)).toEqual([{ status: 'failed', error: 'The build left no web/dist in the checkout, which is one of its output folders to keep.' }]);
        expect([...files.folders].filter((each) => each.startsWith(CACHES))).toEqual([]);
      });

      it('is not run when the commands before it failed', async () => {
        const { warmUps, ran } = setUp({ warmUp: BUILT, existing: made, results: { 'cargo fetch --locked': { exitCode: 1 } } });
        await warmUps.consider(TARGET, { baseBranch: 'main' });
        await (await warmUps.claim())!.run(new AbortController().signal);

        expect(ran.map((each) => each.command)).not.toContain('cargo build --locked --tests');
      });
    });

    it('removes what a failed warm-up wrote, and keeps why it failed and the end of its output', async () => {
      const { warmUps, repository, files } = setUp({
        results: { 'cargo build --locked --tests': { exitCode: 101, output: 'error: failed to download from `https://index.crates.io`\nConnection refused by the sandbox: index.crates.io' } },
      });
      await warmUps.consider(TARGET, { baseBranch: 'main' });
      const claimed = (await warmUps.claim())!;

      await claimed.run(new AbortController().signal);

      expect([...files.folders]).toEqual([]);
      expect(repository.ends.map((each) => each.end)).toEqual([
        {
          status: 'failed',
          error: '`cargo build --locked --tests` exited with code 101. Passed before it: `cargo fetch --locked`.',
          outputTail: expect.stringContaining('failed to download'),
          refusedHosts: expect.any(Array),
        },
      ]);
    });

    it('says why it could not run when the sandbox could not start, or does not run on the platform', async () => {
      const broken = setUp({ results: { 'cargo fetch --locked': { exitCode: null, output: '', sandboxFailure: 'bwrap is not installed' } } });
      await broken.warmUps.consider(TARGET, { baseBranch: 'main' });
      await (await broken.warmUps.claim())!.run(new AbortController().signal);
      expect(broken.repository.ends[0]!.end).toEqual({ status: 'failed', error: 'The sandbox could not start: bwrap is not installed.' });

      const windows = setUp({ platform: 'win32' });
      windows.repository.rows.push(windows.repository.row({}));
      await (await windows.warmUps.claim())!.run(new AbortController().signal);
      expect(windows.repository.ends[0]!.end).toMatchObject({ status: 'failed', error: expect.stringMatching(/^The warm-up could not run: no sandbox runs on win32/) });
      expect(windows.ran).toEqual([]);
    });

    it('is cancelled when it is stopped, and leaves nothing', async () => {
      const controller = new AbortController();
      const { warmUps, repository, files } = setUp({
        run: async () => {
          controller.abort();
          return { exitCode: null, output: '', timedOut: false };
        },
      });
      repository.rows.push(repository.row({}));

      await (await warmUps.claim())!.run(controller.signal);

      expect(repository.ends[0]!.end).toMatchObject({ status: 'cancelled' });
      expect([...files.folders]).toEqual([]);
    });

    it('fills nothing when the cache is there by then, or the repo has no warm-up now', async () => {
      const there = setUp({ existing: [path.join(CACHES, KEY)] });
      there.repository.rows.push(there.repository.row({}));
      await (await there.warmUps.claim())!.run(new AbortController().signal);
      expect(there.repository.ends[0]!.end).toEqual({ status: 'succeeded' });
      expect(there.ran).toEqual([]);

      const gone = setUp({ warmUp: NO_WARM_UP });
      gone.repository.rows.push(gone.repository.row({}));
      await (await gone.warmUps.claim())!.run(new AbortController().signal);
      expect(gone.repository.ends[0]!.end).toEqual({ status: 'cancelled', error: 'the repo has no warm-up now' });
    });

    it('records a failure to check out as its error', async () => {
      const { warmUps, repository, files } = setUp({
        workspaces: {
          fetchedHead: async () => COMMIT,
          fileInClone: async () => null,
          checkOut: async () => Promise.reject(new Error('fatal: reference is not a tree')),
          removeCheckout: async () => undefined,
        },
      });
      repository.rows.push(repository.row({}));

      await (await warmUps.claim())!.run(new AbortController().signal);

      expect(repository.ends[0]!.end).toEqual({ status: 'failed', error: 'fatal: reference is not a tree' });
      expect([...files.folders]).toEqual([]);
    });

    it('keeps the size of the cache it filled, and tells the keeper', async () => {
      let filled = 0;
      const { warmUps, repository, files, audited } = setUp({
        onFilled: () => {
          filled += 1;
        },
      });
      await warmUps.consider(TARGET, { baseBranch: 'main' });
      const claimed = (await warmUps.claim())!;
      files.sizes.set(path.join(CACHES, KEY), 3 * 1024 ** 3);

      await claimed.run(new AbortController().signal);

      expect(repository.ends[0]!.end).toEqual({ status: 'succeeded', sizeBytes: 3 * 1024 ** 3 });
      expect(audited[1]!.detail).toMatchObject({ status: 'succeeded', sizeBytes: 3 * 1024 ** 3 });
      expect(filled).toBe(1);
    });

    it("fails a cache larger than a repo's may be, or one that would take every cache past theirs, and keeps neither", async () => {
      const GB = 1024 ** 3;
      const tooLarge = setUp();
      await tooLarge.warmUps.consider(TARGET, { baseBranch: 'main' });
      const first = (await tooLarge.warmUps.claim())!;
      tooLarge.files.sizes.set(path.join(CACHES, KEY), 4.5 * GB);
      await first.run(new AbortController().signal);
      expect(tooLarge.repository.ends[0]!.end).toEqual({ status: 'failed', error: "The cache reached 4.5 GB, more than the 4 GB a repo's warm cache may be (warm-cache-gb)." });
      expect([...tooLarge.files.folders]).toEqual([]);

      let filled = 0;
      const crowded = setUp({
        onFilled: () => {
          filled += 1;
        },
      });
      // Another repo's cache, which would be kept beside it; this repo's cache of another key is not counted, as the new one replaces it.
      crowded.repository.present.push(crowded.repository.row({ project: 'Other', repo: 'web', key: 'a'.repeat(64), status: 'succeeded', sizeBytes: 5 * GB }));
      crowded.repository.present.push(crowded.repository.row({ key: 'b'.repeat(64), status: 'succeeded', sizeBytes: 2 * GB }));
      await crowded.warmUps.consider(TARGET, { baseBranch: 'main' });
      const second = (await crowded.warmUps.claim())!;
      crowded.files.sizes.set(path.join(CACHES, KEY), 3.5 * GB);
      await second.run(new AbortController().signal);
      expect(crowded.repository.ends[0]!.end).toEqual({
        status: 'failed',
        error: 'The cache reached 3.5 GB, which would take the warm caches to 8.5 GB, more than the 8 GB they may use together (warm-caches-gb).',
      });
      expect(filled).toBe(0);
    });

    it('has none to give when none is queued', async () => {
      expect(await setUp().warmUps.claim()).toBeNull();
    });
  });

  describe('what is less usual', () => {
    const failingFiles = (files: WarmUpFiles): WarmUpFiles => ({ ...files, remove: async () => Promise.reject(new Error('EBUSY')) });

    it('keys a warm-up with no probe by its commands and key files alone', async () => {
      const { warmUps, repository, ran } = setUp({ warmUp: { ...CARGO, probe: null } });
      await warmUps.consider(TARGET, { baseBranch: 'main' });
      expect(ran).toEqual([]);
      expect(repository.rows[0]!.key).toBe(warmUpKey({ commands: CARGO.commands, keyFiles: [{ path: 'Cargo.lock', content: 'lock v1' }], probe: null }));
    });

    it('keys a probe the sandbox could not start by why, and one that was stopped as stopped', async () => {
      const keyOf = async (result: Partial<CommandResult>) => {
        const { warmUps, repository } = setUp({ results: { 'rustc -V': result } });
        await warmUps.consider(TARGET, { baseBranch: 'main' });
        return repository.rows[0]!.key;
      };
      const probed = (output: string) => warmUpKey({ commands: CARGO.commands, keyFiles: [{ path: 'Cargo.lock', content: 'lock v1' }], probe: { command: 'rustc -V', output } });
      expect(await keyOf({ exitCode: null, output: '', sandboxFailure: 'bwrap is not installed' })).toBe(probed('(not run: bwrap is not installed)'));
      expect(await keyOf({ exitCode: null, output: 'half', timedOut: true })).toBe(probed('stopped\nhalf'));
    });

    it('looks at a repo once at a time when two fetches come together', async () => {
      const { warmUps, repository } = setUp();
      await Promise.all([warmUps.consider(TARGET, { baseBranch: 'main' }), warmUps.consider(TARGET, { baseBranch: 'main' })]);
      expect(repository.rows).toHaveLength(1);
    });

    it('runs the commands unconfined, with no HOME of their own, where the factory allows that and no sandbox runs', async () => {
      const { warmUps, repository, ran } = setUp({ platform: 'win32', settingsFor: async () => ({ ...defaultJobSettings(), warmUp: CARGO, values: { ...defaultJobSettings().values, allowUnsandboxedAgents: true } }) });
      repository.rows.push(repository.row({}));
      await (await warmUps.claim())!.run(new AbortController().signal);
      expect(repository.ends[0]!.end).toEqual({ status: 'succeeded', sizeBytes: 0 });
      expect(ran.map((each) => [each.options.sandbox, each.options.env.HOME, each.options.env.SIGIL_CACHE_DIR])).toEqual(CARGO.commands.map(() => [undefined, undefined, win32.join(repoCachesPath(WORK, TARGET.project, TARGET.repo, win32), KEY)]));
    });

    it("refuses to run without the service's folders, or with a folder the sandbox cannot name", async () => {
      const unknown = setUp({ serviceFolders: undefined });
      unknown.repository.rows.push(unknown.repository.row({}));
      await (await unknown.warmUps.claim())!.run(new AbortController().signal);
      expect(unknown.repository.ends[0]!.end).toEqual({ status: 'failed', error: "The warm-up could not run: the factory was not told which of its folders to keep from the repo's commands." });

      const relative = setUp({ serviceFolders: { ...SERVICE, dataDir: 'data' } });
      relative.repository.rows.push(relative.repository.row({}));
      await (await relative.warmUps.claim())!.run(new AbortController().signal);
      expect(relative.repository.ends[0]!.end).toMatchObject({ status: 'failed', error: expect.stringMatching(/^The warm-up could not run: The data folder data is not an absolute path/) });
      expect(relative.ran).toEqual([]);
    });

    it('is cancelled when it is stopped while checking out', async () => {
      const controller = new AbortController();
      const { warmUps, repository } = setUp({
        workspaces: {
          fetchedHead: async () => COMMIT,
          fileInClone: async () => null,
          checkOut: async () => {
            controller.abort();
            throw new Error('git worktree was stopped because its job was cancelled');
          },
          removeCheckout: async () => undefined,
        },
      });
      repository.rows.push(repository.row({}));
      await (await warmUps.claim())!.run(controller.signal);
      expect(repository.ends[0]!.end).toEqual({ status: 'cancelled', error: 'git worktree was stopped because its job was cancelled' });
    });

    it("removes only a cache folder it made: one there before it, which a job may be reading, stays", async () => {
      const cache = path.join(CACHES, KEY);
      const gone = setUp({ warmUp: NO_WARM_UP, existing: [path.join(cache, 'theirs')] });
      gone.repository.rows.push(gone.repository.row({}));
      await (await gone.warmUps.claim())!.run(new AbortController().signal);

      expect(gone.repository.ends[0]!.end.status).toBe('cancelled');
      expect([...gone.files.folders]).toEqual([path.join(cache, 'theirs')]);
    });

    it('finishes all the same when a folder cannot be removed or the audit entry cannot be written', async () => {
      const files = memoryFiles();
      const { warmUps, repository } = setUp({
        files: failingFiles(files),
        workspaces: { fetchedHead: async () => COMMIT, fileInClone: async () => null, checkOut: async () => undefined, removeCheckout: async () => Promise.reject(new Error('EBUSY')) },
        record: async () => Promise.reject(new Error('database is locked')),
        results: { 'cargo fetch --locked': { exitCode: 1 } },
      });
      repository.rows.push(repository.row({}));
      await (await warmUps.claim())!.run(new AbortController().signal);
      expect(repository.ends[0]!.end).toMatchObject({ status: 'failed' });

      const left = setUp({ existing: [path.join(CACHES, '.filling-w9')] });
      const stuck = new WarmUps({ ...({} as WarmUpsDependencies), workDir: WORK, repository: left.repository, workspaces: {} as WarmUpsDependencies['workspaces'], settingsFor: async () => left.settings, logger: createLogger('silent'), files: failingFiles(left.files) });
      expect(await stuck.cleanUp()).toEqual([]);
      expect([...left.files.folders]).toEqual([path.join(CACHES, '.filling-w9')]);
    });
  });

  describe("once a repo's caches were removed", () => {
    it('looks again at the default branch its last fetch found, and not before any fetch', async () => {
      const { warmUps, repository } = setUp();
      expect(await warmUps.requeue(TARGET)).toBe(false);
      expect(repository.rows).toEqual([]);

      await warmUps.consider(TARGET, { baseBranch: 'trunk' });
      repository.rows.length = 0;

      expect(await warmUps.requeue(TARGET)).toBe(true);
      expect(repository.rows).toMatchObject([{ key: KEY, status: 'queued' }]);
    });
  });

  describe('at start-up', () => {
    it('cancels the warm-ups left running, and removes their folders and nothing else', async () => {
      const other = 'c'.repeat(64);
      const kept = [path.join(CACHES, other), path.join(WORK, 'workspaces', 'job-1'), path.join(WORK, 'homes', 'job-1')];
      // The cache it was filling, half full, and the folder an older version filled.
      const left = [path.join(CACHES, KEY, 'half'), path.join(CACHES, '.filling-w8'), path.join(WORK, 'workspaces', 'warm-up-w9'), path.join(WORK, 'homes', 'warm-up-w9')];
      const { warmUps, repository, files } = setUp({ existing: [...kept, ...left] });
      repository.present.push(repository.row({ id: 'w1', key: other, status: 'succeeded' }));
      repository.rows.push(repository.row({ id: 'w9', status: 'running' }));

      const cancelled = await warmUps.cleanUp();

      expect(cancelled.map((row) => row.id)).toEqual(['w9']);
      expect([...files.folders].sort()).toEqual([...kept].sort());
    });

    it('keeps the folder of a key a cache is recorded for, though a warm-up of it was left running', async () => {
      const cache = path.join(CACHES, KEY);
      const { warmUps, repository, files } = setUp({ existing: [cache] });
      repository.present.push(repository.row({ id: 'w1', status: 'succeeded' }));
      repository.rows.push(repository.row({ id: 'w9', status: 'running' }));

      await warmUps.cleanUp();

      expect([...files.folders]).toEqual([cache]);
    });
  });
});
