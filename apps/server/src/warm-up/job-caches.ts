// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildOutputsOf, hasWarmUp, type WarmUp } from '@sigil-factory/shared';
import type { WarmUpRepository } from '../db/warm-ups.js';
import { repoCachesPath } from '../workspace/folders.js';
import type { CacheUse } from './cache-keeper.js';
import { differingKeyFiles, jobCachePlan, keyFilesColdReason, shortKey, type JobCache, type KeyFile } from './key.js';

/** What the job's record keeps of its cache: the key it was given, or null when it started cold, and what giving it took. */
export interface JobCacheRecord {
  key: string | null;
  /** Why it started cold, when it did. */
  cold?: string;
  /** The key files of the job's branch that matched no cache the repo has, when it started cold for that (bug 701). */
  keyFiles?: string[];
  /** How long the copies into the job's own folders took, in milliseconds. */
  copyMs?: number;
  /** The build output folders copied into the workspace (story 653), when the job was given any. */
  buildOutput?: string[];
  /** The cache paths the cache did not have, which the job was not given. */
  missing?: string[];
  /** False where no sandbox runs: the read paths were given as they are, and nothing kept them read-only. */
  readOnly?: false;
}

/** The files a job's cache is given with, replaceable in tests. */
export interface JobCacheFiles {
  exists(target: string): Promise<boolean>;
  /** A text file's content, or null where there is none. */
  read(target: string): Promise<string | null>;
  /** Copies a file or a folder and all in it, making the folders it goes into. */
  copy(from: string, to: string): Promise<void>;
}

export const jobCacheFiles: JobCacheFiles = {
  exists: (target) => fs.access(target).then(() => true, () => false),
  read: (target) => fs.readFile(target, 'utf8').then((content) => content, () => null),
  copy: async (from, to) => {
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.cp(from, to, { recursive: true, force: true, preserveTimestamps: true, verbatimSymlinks: true });
  },
};

export interface JobCachesDependencies {
  workDir: string;
  repository: Pick<WarmUpRepository, 'filledCaches'>;
  /**
   * A key file's content at a commit of the repo's clone, or null where it has none
   * (`WorkspaceManager.fileInClone`): what a cache was keyed by, at the commit its warm-up filled it from.
   */
  fileAt: (target: { project: string; repo: string }, commit: string, file: string) => Promise<string | null>;
  /** Keeps the paths copied into a job's workspace out of what is committed (`WorkspaceManager.excludeCacheCopies`). */
  excludeCopies?: (target: { project: string; repo: string }, paths: string[]) => Promise<void>;
  /** Where the caches running jobs use are held, so that none is removed under a job. Without it, none is held. */
  use?: Pick<CacheUse, 'alone' | 'hold' | 'release'>;
  /** Told when a job lets go of its cache, so that one no longer kept can go (`CacheKeeper.prune`). */
  onReleased?: () => void;
  files?: JobCacheFiles;
  now?: () => number;
}

/**
 * Gives a job its repo's warm cache (story 652), once its workspace is prepared and before the
 * agent or the setup commands start: the newest cache a warm-up filled whose folder is there and
 * whose key files match those of the branch the job works from (bug 701), of the default branch or
 * of the job's own Feature branch (bug 708). A cache filled from a Feature branch, once a story
 * of its run changed a key file, is given only to that run's jobs, which build that branch anyway.
 * A job whose branch changed a key file no cache it may be given has, as a story whose own change
 * added a dependency, starts cold. Its
 * `copy` paths are copied into the job's home folder or workspace, which are the job's own; its
 * `read` paths are named for the sandbox to open, read-only. A job whose repo has no warm-up, or
 * no cache yet, starts cold, as it always did.
 */
export class JobCaches {
  private readonly files: JobCacheFiles;
  private readonly now: () => number;

  constructor(private readonly deps: JobCachesDependencies) {
    this.files = deps.files ?? jobCacheFiles;
    this.now = deps.now ?? Date.now;
  }

  /**
   * Gives the job (`job.id`) its repo's cache, held for it until `release`. The cache is chosen
   * and held in one turn of `use`, so that one being removed is never chosen. `job.branches` are
   * the Feature branches whose caches the job may be given: the one it works from or is checked
   * out on, none for a job of the default branch. With `buildOutput`,
   * for a job that changes code, the warm-up's build output is copied into its workspace too
   * (story 653), with its times kept, so that its first build rebuilds only what is newer.
   */
  async forJob(
    target: { project: string; repo: string },
    warmUp: WarmUp,
    job: { id: string; home: string; workspace: string; branches?: readonly string[] },
    options: { buildOutput?: boolean } = {},
  ): Promise<{ cache: JobCache | null; record: JobCacheRecord }> {
    if (!hasWarmUp(warmUp)) {
      return { cache: null, record: { key: null, cold: 'the repo has no warm-up' } };
    }
    const caches = repoCachesPath(this.deps.workDir, target.project, target.repo);
    // Which filled caches match the job's branch is found first, outside the turn of `use`: it reads git.
    const branch = await this.keyFiles(warmUp.keyFiles, (file) => this.files.read(path.join(job.workspace, ...file.split('/'))));
    const filled: { key: string; differing: string[] }[] = [];
    const branches = new Set(job.branches ?? []);
    for (const each of await this.deps.repository.filledCaches(target)) {
      // Another Feature branch's cache holds what another run's stories built: never this job's (bug 708).
      if (each.branch !== null && !branches.has(each.branch)) {
        continue;
      }
      const atCache = await this.keyFiles(warmUp.keyFiles, (file) => this.deps.fileAt(target, each.commit, file));
      filled.push({ key: each.key, differing: differingKeyFiles(atCache, branch) });
    }
    let differing: string[] | undefined;
    const choose = async () => {
      for (const each of filled) {
        if (await this.files.exists(path.join(caches, each.key))) {
          if (each.differing.length > 0) {
            differing ??= each.differing;
            continue;
          }
          this.deps.use?.hold(job.id, path.join(caches, each.key));
          return each.key;
        }
      }
      return undefined;
    };
    const key = await (this.deps.use ? this.deps.use.alone(choose) : choose());
    if (key === undefined) {
      return {
        cache: null,
        record: differing ? { key: null, cold: keyFilesColdReason(differing), keyFiles: differing } : { key: null, cold: 'no warm-up has filled a cache for the repo yet' },
      };
    }
    const folder = path.join(caches, key);
    const outputs = options.buildOutput ? buildOutputsOf(warmUp) : [];
    const plan = jobCachePlan(folder, warmUp.paths, job, outputs);
    const missing: string[] = [];
    const reads: string[] = [];
    for (const read of plan.reads) {
      if (await this.files.exists(read)) {
        reads.push(read);
      } else {
        missing.push(path.relative(folder, read));
      }
    }
    const intoWorkspace = [...warmUp.paths.flatMap((each) => (each.mode === 'copy' && each.to === 'workspace' ? [each.path] : [])), ...outputs];
    if (intoWorkspace.length > 0) {
      await this.deps.excludeCopies?.(target, intoWorkspace);
    }
    const started = this.now();
    // The build output's copies come last in the plan, one for each output folder.
    const firstOutput = plan.copies.length - outputs.length;
    const builtOutput: string[] = [];
    for (const [index, copy] of plan.copies.entries()) {
      if (await this.files.exists(copy.from)) {
        await this.files.copy(copy.from, copy.to);
        if (index >= firstOutput) {
          builtOutput.push(outputs[index - firstOutput]!);
        }
      } else {
        missing.push(path.relative(folder, copy.from));
      }
    }
    const copyMs = this.now() - started;
    return { cache: { key, folder, reads }, record: { key, copyMs, ...(builtOutput.length > 0 ? { buildOutput: builtOutput } : {}), ...(missing.length > 0 ? { missing } : {}) } };
  }

  private async keyFiles(files: readonly string[], read: (file: string) => Promise<string | null>): Promise<KeyFile[]> {
    const found: KeyFile[] = [];
    for (const file of files) {
      found.push({ path: file, content: await read(file) });
    }
    return found;
  }

  /** Ends the job's use of its cache, once its stage has ended; a cache no longer kept may then go. */
  release(jobId: string): void {
    if (this.deps.use?.release(jobId)) {
      this.deps.onReleased?.();
    }
  }
}

/** One line for the service's log about a job's cache. */
export const jobCacheLog = (record: JobCacheRecord) => (record.key === null ? `the job starts cold: ${record.cold}` : `the job was given the repo's warm cache ${shortKey(record.key)}`);
