// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import path from 'node:path';
import { BUILD_OUTPUT_FOLDER, BYTES_PER_GB, cacheSizeText, type CachePath } from '@sigil-factory/shared';
import { repoCachesPath, WORK_FOLDERS } from '../workspace/folders.js';

/**
 * A repo's warm cache, with no I/O: its key, and the folders a warm-up works in. Only names are
 * worked out here; nothing is read or written.
 */

/** What a cache is keyed by: the warm-up's commands, each key file's content at the branch it is filled from, and what the probe said. */
export interface KeyInputs {
  commands: readonly string[];
  /** Each key file and its content, or null where the branch has no such file. */
  keyFiles: readonly KeyFile[];
  /** The probe and its output, or null for a warm-up with none. */
  probe: { command: string; output: string } | null;
  /** The build commands and their output folders (story 653), absent for a warm-up that does not build. */
  build?: { commands: readonly string[]; outputs: readonly string[] };
  /**
   * The Feature branch the cache is filled from (bug 708), absent for the default branch. A
   * Feature branch's cache is its run's alone: its key is never one a cache of the default branch has.
   */
  branch?: string;
}

/** The version of how a key is made: a change to it makes every cache a new one. */
const KEY_VERSION = 'sigil-warm-up/1';

/**
 * The key of a cache: a SHA-256 of everything it is keyed by, in hex. The same inputs give the
 * same key; a change to any command, any key file's content (or its being there), the probe's
 * output, the build, or the Feature branch gives another. The probe's output is taken without the
 * spaces around it. A warm-up that does not build has the key it had before builds were added, and
 * one of the default branch the key it had before Feature branches had caches.
 */
export function warmUpKey(inputs: KeyInputs): string {
  const parts = [
    KEY_VERSION,
    inputs.commands,
    inputs.keyFiles.map((file) => [file.path, file.content]),
    inputs.probe ? [inputs.probe.command, inputs.probe.output.trim()] : null,
    ...(inputs.build ? [['build', inputs.build.commands, inputs.build.outputs]] : []),
    ...(inputs.branch === undefined ? [] : [['branch', inputs.branch]]),
  ];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** A key file and its content, or null where there is no such file. */
export interface KeyFile {
  path: string;
  content: string | null;
}

/**
 * The key files whose content at the branch a job works from differs from their content at the
 * commit a cache was filled at (bug 701), in the order of `branch`. A job on a Feature branch that
 * added a dependency has a lock file the default branch's caches do not match: the cache lacks
 * what the branch needs, and a tool reading it offline fails. Line endings and the spaces around
 * the content are not counted: a file read from git comes trimmed, and one from a checkout may
 * have Windows line endings.
 */
export function differingKeyFiles(cache: readonly KeyFile[], branch: readonly KeyFile[]): string[] {
  const normal = (content: string | null | undefined) => (content === null || content === undefined ? null : content.replace(/\r\n/g, '\n').trim());
  const atCache = new Map(cache.map((file) => [file.path, normal(file.content)]));
  return branch.filter((file) => normal(file.content) !== (atCache.has(file.path) ? atCache.get(file.path) : null)).map((file) => file.path);
}

/** The files named in words, each in backticks: "`a`", "`a` and `b`", "`a`, `b` and `c`". */
export function filesInWords(files: readonly string[]): string {
  const named = files.map((file) => `\`${file}\``);
  return named.length <= 1 ? (named[0] ?? '') : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`;
}

/**
 * Why a job started cold because its branch's key files match no cache it may be given (bug 701), as
 * its record keeps it, its page shows it and its comment says it. It holds between a change to a key
 * file, on the default branch or on a Feature branch, and the warm-up it queues, and for a story
 * whose own change added a dependency: the caches are their branch's as it was when each was filled
 * (bug 703), the default branch's for every job and a Feature branch's for its run's (bug 708).
 */
export const keyFilesColdReason = (files: readonly string[]) =>
  `the branch it works from has a different ${filesInWords(files)} from every warm cache it may be given, which warm-ups fill from the default branch, and from a Feature branch for its run, as each was when the warm-up ran, so a cache could lack what the branch needs`;

/** The start of a key, as the dashboard and the logs show it. */
export const shortKey = (key: string) => key.slice(0, 12);

/** A warm cache's folder name: its key. A folder that is not one (a warm-up's temporary folder, or anything else) is not a cache. */
export const isCacheName = (name: string) => /^[0-9a-f]{64}$/.test(name);

/**
 * The prefix of the temporary folder a warm-up filled before story 653, renamed to the cache when
 * it succeeded. A warm-up now fills the cache's own folder, so that what it builds names the paths
 * jobs find it at; one of these left by a factory stopped during a warm-up is removed at start-up.
 */
export const FILLING_PREFIX = '.filling-';

/** The prefix of a cache folder being removed: renamed first, so that no job is given it while it goes. */
export const REMOVING_PREFIX = '.removing-';

/** A repo's cache as the factory has it recorded: the succeeded warm-up that filled it, and its folder. */
export interface StoredCache {
  id: string;
  project: string;
  repo: string;
  /** The Feature branch it was filled from (bug 708), or null for the default branch. */
  branch: string | null;
  key: string;
  folder: string;
  sizeBytes: number | null;
}

/**
 * How a Feature branch of a repo is named in the set of those whose caches are kept:
 * `project/repo/branch`, the branch in lower case, as Azure Repos takes branch names without
 * regard to case: the run records it as the factory named it, a warm-up as the remote spells it.
 */
export const branchName = (target: { project: string; repo: string }, branch: string) => `${target.project}/${target.repo}/${branch.toLowerCase()}`;

/**
 * Which caches go (story 654). Of each repo whose caches are kept (switched on, with a warm-up),
 * the newest cache of its default branch on disk stays, the one jobs are given, and so does the
 * newest of each of its Feature branches whose run has not finished (`keptBranches`, bug 708).
 * Every other cache folder on disk goes, a repo's older keys, the caches of a finished run, of
 * other repos and folders no warm-up recorded alike, unless a running job uses it (`inUse`): a
 * job that started before the key changed holds the cache it was given until it ends, so nothing
 * older need be kept for it. `stored` is newest first. `forget` is the recorded caches that are
 * gone or going: no job is given them again.
 */
export function cachesToRemove(input: { onDisk: readonly string[]; stored: readonly StoredCache[]; keptRepos: ReadonlySet<string>; keptBranches: ReadonlySet<string>; inUse: ReadonlySet<string> }): { remove: string[]; forget: string[] } {
  const onDisk = new Set(input.onDisk);
  const kept = new Set<string>();
  const lines = new Set<string>();
  for (const cache of input.stored) {
    const repo = `${cache.project}/${cache.repo}`;
    const line = cache.branch === null ? repo : branchName(cache, cache.branch);
    const live = input.keptRepos.has(repo) && (cache.branch === null || input.keptBranches.has(line));
    if (live && onDisk.has(cache.folder) && !lines.has(line)) {
      kept.add(cache.folder);
      lines.add(line);
    }
  }
  const remove = input.onDisk.filter((folder) => !kept.has(folder) && !input.inUse.has(folder));
  const going = new Set(remove);
  return { remove, forget: input.stored.filter((cache) => !onDisk.has(cache.folder) || going.has(cache.folder)).map((cache) => cache.id) };
}

/**
 * The bytes of the caches that will be kept besides a new one of a repo's branch: every recorded
 * cache of another repo or another branch. The branch's own older caches are not counted: the new
 * one replaces them, and each goes once no running job holds it. A size not measured counts as nothing.
 */
export function otherCachesBytes(
  stored: readonly Pick<StoredCache, 'project' | 'repo' | 'branch' | 'key' | 'sizeBytes'>[],
  target: { project: string; repo: string; branch: string | null; key: string },
): number {
  const own = (cache: Pick<StoredCache, 'project' | 'repo' | 'branch'>) => cache.project === target.project && cache.repo === target.repo && cache.branch === target.branch;
  const counted = new Set<string>();
  let total = 0;
  for (const cache of stored) {
    const name = `${cache.project}/${cache.repo}/${cache.key}`;
    if (!own(cache) && !counted.has(name)) {
      counted.add(name);
      total += cache.sizeBytes ?? 0;
    }
  }
  return total;
}

/** Why a cache of `bytes` may not be kept, or null when it may: past the repo's limit, or taking every cache past the factory's. */
export function cacheLimitProblem(bytes: number, limits: { repoGb: number; totalGb: number }, othersBytes: number): string | null {
  if (bytes > limits.repoGb * BYTES_PER_GB) {
    return `The cache reached ${cacheSizeText(bytes)}, more than the ${limits.repoGb} GB a repo's warm cache may be (warm-cache-gb).`;
  }
  if (othersBytes + bytes > limits.totalGb * BYTES_PER_GB) {
    return `The cache reached ${cacheSizeText(bytes)}, which would take the warm caches to ${cacheSizeText(othersBytes + bytes)}, more than the ${limits.totalGb} GB they may use together (warm-caches-gb).`;
  }
  return null;
}

/** The `status` line of the warm caches: how much of the disk they may use they use, over how many caches and repos. */
export function warmCachesStatus(stored: readonly Pick<StoredCache, 'project' | 'repo' | 'key' | 'sizeBytes'>[], limitGb: number): string {
  const caches = new Map(stored.map((cache) => [`${cache.project}/${cache.repo}/${cache.key}`, cache]));
  if (caches.size === 0) {
    return `none yet; they may use ${limitGb} GB together`;
  }
  const repos = new Set([...caches.values()].map((cache) => `${cache.project}/${cache.repo}`));
  const bytes = [...caches.values()].reduce((total, cache) => total + (cache.sizeBytes ?? 0), 0);
  const unmeasured = [...caches.values()].filter((cache) => cache.sizeBytes === null).length;
  const what = `${caches.size === 1 ? '1 cache' : `${caches.size} caches`} of ${repos.size === 1 ? '1 repo' : `${repos.size} repos`}`;
  return `${cacheSizeText(bytes)} of the ${limitGb} GB they may use, in ${what}${unmeasured > 0 ? ` (${unmeasured} not measured)` : ''}`;
}

/**
 * Where one warm-up works: its own checkout and home folder, as a job has, and the cache's own
 * folder, which it fills in place (story 653): a tool that records the absolute paths it read
 * from (cargo, of its registry) then finds them where jobs read the cache. No job is given the
 * cache before the warm-up is recorded as succeeded, and the folder is removed when it fails.
 */
export interface WarmUpFolders {
  /** The repo's caches, one folder per key. */
  caches: string;
  /** The cache this warm-up fills, its commands' `SIGIL_CACHE_DIR`. */
  cache: string;
  /** The clean checkout of the commit the commands run in, removed afterwards. */
  checkout: string;
  /** The commands' home folder, removed afterwards. */
  home: string;
}

export function warmUpFolders(workDir: string, target: { project: string; repo: string }, key: string, runId: string, paths: typeof path = path): WarmUpFolders {
  const caches = repoCachesPath(workDir, target.project, target.repo, paths);
  return {
    caches,
    cache: paths.join(caches, key),
    checkout: paths.join(workDir, WORK_FOLDERS.workspaces, `warm-up-${runId}`),
    home: paths.join(workDir, WORK_FOLDERS.homes, `warm-up-${runId}`),
  };
}

/** How much of a failed warm-up's output is kept for the repo to show: its end, where the error is. */
export const OUTPUT_TAIL_CHARS = 4_000;

/** The end of a warm-up's output, at most `OUTPUT_TAIL_CHARS`, from the start of a line where it is cut. */
export function outputTail(output: string): string {
  if (output.length <= OUTPUT_TAIL_CHARS) {
    return output;
  }
  const cut = output.slice(-OUTPUT_TAIL_CHARS);
  const line = cut.indexOf('\n');
  return line === -1 ? cut : cut.slice(line + 1);
}

/** A job's warm cache (story 652): the cache it was given, what it reads there, and what was copied into its own folders. */
export interface JobCache {
  /** The cache's key. */
  key: string;
  /** The cache's folder, the job's `$CACHE`. */
  folder: string;
  /** The paths it reads where they are, inside `folder`: readable and never writable where a sandbox runs. */
  reads: string[];
}

/** What a job is given of a cache: the folders it reads where they are, and those copied into its own home folder or workspace first. */
export interface JobCachePlan {
  reads: string[];
  copies: { from: string; to: string }[];
}

/** A relative path, with / between its folders, under a folder. */
const at = (root: string, relative: string, paths: typeof path = path) => paths.join(root, ...relative.split('/'));

/**
 * Where each of a warm-up's cache paths is, for a job: a `read` path in the cache's folder, a
 * `copy` path from there to the same path in the job's home folder or workspace. A job that
 * changes code is also given the build output (story 653): each output folder is copied from the
 * cache's `BUILD_OUTPUT_FOLDER` to the same path in the workspace. Only names: what is there is
 * for the caller to find out.
 */
export function jobCachePlan(cache: string, paths: readonly CachePath[], job: { home: string; workspace: string }, outputs: readonly string[] = []): JobCachePlan {
  return {
    reads: paths.filter((each) => each.mode === 'read').map((each) => at(cache, each.path)),
    copies: [
      ...paths.flatMap((each) => (each.mode === 'copy' ? [{ from: at(cache, each.path), to: at(each.to === 'home' ? job.home : job.workspace, each.path) }] : [])),
      ...outputs.map((output) => ({ from: at(path.join(cache, BUILD_OUTPUT_FOLDER), output), to: at(job.workspace, output) })),
    ],
  };
}

/** Where a warm-up's build output goes (story 653): each output folder of the checkout, moved into the cache it fills, under `BUILD_OUTPUT_FOLDER`. */
export function buildOutputMoves(checkout: string, cache: string, outputs: readonly string[], paths: typeof path = path): { output: string; from: string; to: string }[] {
  return outputs.map((output) => ({ output, from: at(checkout, output, paths), to: at(paths.join(cache, BUILD_OUTPUT_FOLDER), output, paths) }));
}
