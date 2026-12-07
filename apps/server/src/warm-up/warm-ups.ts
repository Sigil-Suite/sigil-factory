// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildCommandsOf, buildOutputsOf, buildsOutput, cacheSizeText, hasWarmUp, type SettingsScope, type WarmUp } from '@sigil-factory/shared';
import { commandEnvironment } from '../agent/environment.js';
import { commandsPlan, warmUpSandboxConfig, type CommandSandboxConfig, type ServiceFolders } from '../agent/sandbox.js';
import type { AuditEntry } from '../db/audit.js';
import type { JobSettings } from '../db/job-settings.js';
import type { WarmUpEnd, WarmUpRepository, WarmUpRow } from '../db/warm-ups.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { describeFailure, runVerification, type CommandRunner, type VerificationResult } from '../stages/verify.js';
import { clonePath, pathsFor, repoCachesPath, WORK_FOLDERS } from '../workspace/folders.js';
import { FACTORY_ACTOR } from '../orchestrator/audited.js';
import { runCommand } from '../workspace/sandboxed-shell.js';
import type { WorkspaceManager } from '../workspace/workspaces.js';
import { buildOutputMoves, cacheLimitProblem, differingKeyFiles, FILLING_PREFIX, otherCachesBytes, outputTail, shortKey, warmUpFolders, warmUpKey, type KeyFile } from './key.js';

/** How long a probe may run: it says which toolchain is there, nothing more. */
export const PROBE_TIMEOUT_MS = 60_000;

/** A warm-up the worker has taken, to run in the room Jobs at once leaves. */
export interface ClaimedWarmUp {
  id: string;
  run(signal: AbortSignal): Promise<void>;
}

/** The files a warm-up works with, replaceable in tests. */
export interface WarmUpFiles {
  exists(folder: string): Promise<boolean>;
  /** Makes a folder anew: removed first if it is there. */
  fresh(folder: string): Promise<void>;
  remove(folder: string): Promise<void>;
  /** Moves a folder, times and all, making the folders it goes into: renamed, or copied and removed where it cannot be (another file system). */
  move(from: string, to: string): Promise<void>;
  list(folder: string): Promise<string[]>;
  /** The bytes of every file in a folder and the folders in it, links counted as links. */
  size(folder: string): Promise<number>;
}

export const warmUpFiles: WarmUpFiles = {
  exists: (folder) => fs.access(folder).then(() => true, () => false),
  fresh: async (folder) => {
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    await fs.mkdir(folder, { recursive: true });
  },
  remove: (folder) => fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
  move: async (from, to) => {
    await fs.mkdir(path.dirname(to), { recursive: true });
    try {
      await fs.rename(from, to);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
        throw error;
      }
      await fs.cp(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
      await fs.rm(from, { recursive: true, force: true });
    }
  },
  list: (folder) => fs.readdir(folder).catch(() => []),
  size: async (folder) => {
    let total = 0;
    for (const entry of await fs.readdir(folder, { recursive: true, withFileTypes: true })) {
      if (!entry.isDirectory()) {
        total += (await fs.lstat(path.join(entry.parentPath, entry.name))).size;
      }
    }
    return total;
  },
};

export interface WarmUpsDependencies {
  workDir: string;
  repository: Pick<WarmUpRepository, 'queue' | 'claimNext' | 'finish' | 'cancelInterrupted' | 'presentCaches'>;
  workspaces: Pick<WorkspaceManager, 'fetchedHead' | 'fileInClone' | 'checkOut' | 'removeCheckout'>;
  /** What the repo's warm-up runs with: its warm-up, its hosts, its environment, its time limit. */
  settingsFor(scope: SettingsScope): Promise<JobSettings>;
  /**
   * The repo's warm-up alone, read after every fetch before anything else: most repos have none,
   * and their jobs' fetches then cost one small read, not the settings' whole batch. Without it,
   * `settingsFor` is read.
   */
  warmUpOf?: (target: { project: string; repo: string }) => Promise<WarmUp>;
  logger: Logger;
  /** Writes an audit entry; its failure is logged. Without it, nothing is audited. */
  record?: (entry: AuditEntry) => Promise<void>;
  /** Told when a warm-up is queued, so that the worker looks for room at once. */
  onQueued?: () => void;
  /** Told when a warm-up has filled a cache, so that the repo's older ones can go (`CacheKeeper.prune`). */
  onFilled?: () => void;
  /** The platform the commands run on, the factory's own by default. The folders a warm-up works in are named with its path functions (`pathsFor`). */
  platform?: NodeJS.Platform;
  /** The service's folders, which the commands' sandbox keeps from them; without them a sandboxed warm-up cannot run. */
  serviceFolders?: ServiceFolders;
  /** The service's environment, of which only the allowlist reaches the commands (`commandEnvironment`). */
  env?: Record<string, string | undefined>;
  run?: CommandRunner;
  files?: WarmUpFiles;
}

/**
 * Fills and refreshes each repo's warm cache, outside any job (story 651). After a fetch
 * (`consider`), a job's or the factory's own look at the repo (bug 708), the repo's key is worked
 * out from its default branch as fetched; when no cache has it, a warm-up is queued. After the
 * fetch of a job that works from a Feature branch, or of one of the Feature's own jobs on its pull
 * request, which is checked out on it, that branch is looked at too: when a story of its run has
 * changed a key file, a warm-up of the branch is queued, whose cache only that run's jobs are
 * given (bug 708). The worker runs one when it has room and no job to start (`claim`): its
 * commands run in a clean checkout of that commit, in the sandbox, writing only a fresh folder in
 * the repo's caches, which becomes the cache only when they all succeed. A job never waits for
 * one.
 */
export class WarmUps {
  private readonly files: WarmUpFiles;
  private readonly run: CommandRunner;
  private readonly platform: NodeJS.Platform;
  /** The path functions of `platform`: its folders are named as its sandbox and its shell read them. */
  private readonly paths: typeof path;
  /** One look at a repo at a time: two fetches close together would both queue. */
  private readonly looking = new Map<string, Promise<void>>();
  /** Each repo's default branch, as its last fetch found it, for a look without a fetch (`requeue`). */
  private readonly branches = new Map<string, string>();

  constructor(private readonly deps: WarmUpsDependencies) {
    this.files = deps.files ?? warmUpFiles;
    this.run = deps.run ?? runCommand;
    this.platform = deps.platform ?? process.platform;
    this.paths = pathsFor(this.platform);
  }

  /**
   * Works out the repo's key at its default branch (`baseBranch`) as just fetched, and queues a
   * warm-up when no cache has it and none is queued or running for it. With `featureBranch`, the
   * Feature branch a job works from or the Feature's pull request is from, that branch is looked
   * at after it, and a warm-up of it is queued when its key files differ from the default
   * branch's and no cache of it has its key.
   * Never throws: what goes wrong is logged, and the next fetch looks again.
   */
  consider(target: { project: string; repo: string }, fetched: { baseBranch: string; featureBranch?: string | null }): Promise<void> {
    const name = `${target.project}/${target.repo}`;
    this.branches.set(name, fetched.baseBranch);
    const featureBranch = fetched.featureBranch && fetched.featureBranch !== fetched.baseBranch ? fetched.featureBranch : null;
    const previous = this.looking.get(name) ?? Promise.resolve();
    const next = previous
      .then(() => this.look(target, fetched.baseBranch, featureBranch))
      .catch((error: unknown) => this.deps.logger.warn({ err: error, project: target.project, repo: target.repo }, "could not work out the repo's warm cache; the next fetch looks again"));
    this.looking.set(name, next);
    void next.then(() => {
      if (this.looking.get(name) === next) {
        this.looking.delete(name);
      }
    });
    return next;
  }

  /**
   * Looks at the repo again without a fetch, at its default branch as last fetched, once its
   * caches were removed: a warm-up is queued if its key has none. False when no job has fetched
   * the repo since the factory started: its next job's fetch looks.
   */
  async requeue(target: { project: string; repo: string }): Promise<boolean> {
    const baseBranch = this.branches.get(`${target.project}/${target.repo}`);
    if (baseBranch === undefined) {
      return false;
    }
    await this.consider(target, { baseBranch });
    return true;
  }

  /** Takes the oldest queued warm-up, for the worker to run; none when none is queued. */
  async claim(): Promise<ClaimedWarmUp | null> {
    const row = await this.deps.repository.claimNext();
    return row ? { id: row.id, run: (signal) => this.fill(row, signal) } : null;
  }

  /**
   * At start-up, before the worker takes any: records the warm-ups a previous run left running
   * as cancelled, and removes every folder a warm-up works in that is still there, its
   * unfinished cache folders among them: the folder of each warm-up it cancels, unless a cache of
   * that key is recorded, and any `.filling-*` folder an older version left. Returns the warm-ups
   * it cancelled.
   */
  async cleanUp(): Promise<WarmUpRow[]> {
    const cancelled = await this.deps.repository.cancelInterrupted();
    const { workDir } = this.deps;
    const stale: string[] = [];
    if (cancelled.length > 0) {
      const recorded = new Set((await this.deps.repository.presentCaches()).map((row) => `${row.project}/${row.repo}/${row.key}`));
      for (const row of cancelled.filter((each) => !recorded.has(`${each.project}/${each.repo}/${each.key}`))) {
        stale.push(warmUpFolders(workDir, row, row.key, row.id, this.paths).cache);
      }
    }
    for (const kind of [WORK_FOLDERS.workspaces, WORK_FOLDERS.homes]) {
      const folder = this.paths.join(workDir, kind);
      stale.push(...(await this.files.list(folder)).filter((name) => name.startsWith('warm-up-')).map((name) => this.paths.join(folder, name)));
    }
    const caches = this.paths.join(workDir, WORK_FOLDERS.caches);
    for (const project of await this.files.list(caches)) {
      for (const repo of await this.files.list(this.paths.join(caches, project))) {
        const folder = this.paths.join(caches, project, repo);
        stale.push(...(await this.files.list(folder)).filter((name) => name.startsWith(FILLING_PREFIX)).map((name) => this.paths.join(folder, name)));
      }
    }
    for (const folder of stale) {
      await this.files.remove(folder).catch((error: unknown) => this.deps.logger.warn({ err: error, folder }, "could not remove a folder an interrupted warm-up left; remove it by hand"));
    }
    if (cancelled.length > 0 || stale.length > 0) {
      this.deps.logger.info({ cancelled: cancelled.map((row) => row.id), removed: stale }, 'cancelled the warm-ups the factory stopped during, and removed what they left');
    }
    return cancelled;
  }

  private async look(target: { project: string; repo: string }, baseBranch: string, featureBranch: string | null): Promise<void> {
    if (this.deps.warmUpOf && !hasWarmUp(await this.deps.warmUpOf(target))) {
      return;
    }
    const settings = await this.deps.settingsFor(target);
    const { warmUp } = settings;
    if (!hasWarmUp(warmUp)) {
      return;
    }
    const atDefault = await this.headOf(target, baseBranch, warmUp.keyFiles);
    if (!atDefault) {
      return;
    }
    // The probe runs once for both branches: it says which toolchain the factory has, not what a branch holds.
    const probe = warmUp.probe === null ? null : { command: warmUp.probe, output: await this.probe(target, warmUp.probe, settings) };
    const keyOf = (keyFiles: KeyFile[], branch?: string) =>
      warmUpKey({ commands: warmUp.commands, keyFiles, probe, ...(buildsOutput(warmUp) ? { build: { commands: buildCommandsOf(warmUp), outputs: buildOutputsOf(warmUp) } } : {}), ...(branch === undefined ? {} : { branch }) });
    await this.queueUnlessFilled(target, keyOf(atDefault.keyFiles), atDefault.commit, null);
    if (featureBranch === null) {
      return;
    }
    const atFeature = await this.headOf(target, featureBranch, warmUp.keyFiles);
    // A Feature branch whose key files are the default branch's is given the default branch's cache: it needs none of its own.
    if (!atFeature || differingKeyFiles(atDefault.keyFiles, atFeature.keyFiles).length === 0) {
      return;
    }
    // Nor one whose key files are those of a cache the default branch had before, as when the default branch moved on after the Feature branch was made.
    if (await this.files.exists(this.paths.join(repoCachesPath(this.deps.workDir, target.project, target.repo, this.paths), keyOf(atFeature.keyFiles)))) {
      return;
    }
    await this.queueUnlessFilled(target, keyOf(atFeature.keyFiles, featureBranch), atFeature.commit, featureBranch);
  }

  /** A branch's head commit as last fetched, with its key files there; null when the clone does not have the branch. */
  private async headOf(target: { project: string; repo: string }, branch: string, files: readonly string[]): Promise<{ commit: string; keyFiles: KeyFile[] } | null> {
    const commit = await this.deps.workspaces.fetchedHead(target.project, target.repo, branch);
    if (!commit) {
      return null;
    }
    const keyFiles: KeyFile[] = [];
    for (const file of files) {
      keyFiles.push({ path: file, content: await this.deps.workspaces.fileInClone(target.project, target.repo, commit, file) });
    }
    return { commit, keyFiles };
  }

  /** Queues a warm-up of `key` from `commit` of `branch` (null for the default branch), unless its cache is there or one is queued or running. */
  private async queueUnlessFilled(target: { project: string; repo: string }, key: string, commit: string, branch: string | null): Promise<void> {
    const log = this.deps.logger.child({ project: target.project, repo: target.repo, key: shortKey(key), ...(branch === null ? {} : { branch }) });
    const whose = branch === null ? "the repo's" : "the Feature branch's";
    if (await this.files.exists(this.paths.join(repoCachesPath(this.deps.workDir, target.project, target.repo, this.paths), key))) {
      log.debug(`${whose} warm cache for its key is there`);
      return;
    }
    const { row, queued } = await this.deps.repository.queue(target, key, commit, branch);
    if (queued) {
      log.info({ warmUp: row.id, commit }, `queued a warm-up of ${whose} cache: no cache has its key`);
      this.deps.onQueued?.();
    }
  }

  /**
   * What the probe says, in the sandbox, in a home folder of its own: its output, after its exit
   * code, so that a probe that fails keys a cache of its own too. A probe that cannot run keys
   * by why.
   */
  private async probe(target: { project: string; repo: string }, command: string, settings: JobSettings): Promise<string> {
    const home = this.paths.join(this.deps.workDir, WORK_FOLDERS.homes, `warm-up-probe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
    await this.files.fresh(home);
    try {
      const prepared = this.prepare(settings, { workspace: home, clone: home, home }, null);
      if ('refused' in prepared) {
        return `(not run: ${prepared.refused})`;
      }
      const result = await this.run(command, { cwd: home, env: prepared.env, timeoutMs: PROBE_TIMEOUT_MS, ...(prepared.sandbox ? { sandbox: prepared.sandbox } : {}) });
      return result.sandboxFailure ? `(not run: ${result.sandboxFailure})` : `${result.exitCode ?? 'stopped'}\n${result.output}`;
    } finally {
      await this.files.remove(home).catch(() => undefined);
    }
  }

  /** The environment and the sandbox the warm-up's commands run with, or why they may not run here. `cache` is the folder they fill, none for the probe. */
  private prepare(settings: JobSettings, job: { workspace: string; clone: string; home: string }, cache: string | null): { env: Record<string, string>; sandbox: CommandSandboxConfig | null } | { refused: string } {
    const plan = commandsPlan(this.platform, settings.values.allowUnsandboxedAgents);
    if (plan === 'refused') {
      return { refused: `no sandbox runs on ${this.platform}, and the factory is not set to run commands without one (allow-unsandboxed-agents)` };
    }
    const variables = { lines: settings.jobEnvironment, places: { JOB_HOME: job.home, WORKSPACE: job.workspace } };
    const inherited = this.deps.env ?? process.env;
    if (plan === 'unsandboxed') {
      return { env: { ...commandEnvironment(inherited, { job: variables }), ...(cache ? { SIGIL_CACHE_DIR: cache } : {}) }, sandbox: null };
    }
    if (!this.deps.serviceFolders) {
      return { refused: "the factory was not told which of its folders to keep from the repo's commands" };
    }
    try {
      const confine = { platform: this.platform, service: this.deps.serviceFolders, job, allowedHosts: settings.values.allowedHosts, protectedPaths: [], holdoutFolders: settings.holdoutFolders };
      const sandbox = warmUpSandboxConfig(confine, cache ?? job.home);
      return { env: { ...commandEnvironment(inherited, { home: job.home, job: variables }), ...(cache ? { SIGIL_CACHE_DIR: cache } : {}) }, sandbox };
    } catch (error) {
      return { refused: messageOf(error) };
    }
  }

  /** Runs one warm-up to its end, which it records, and leaves nothing but the cache it filled, if it succeeded. */
  private async fill(row: WarmUpRow, signal: AbortSignal): Promise<void> {
    const target = { project: row.project, repo: row.repo };
    const folders = warmUpFolders(this.deps.workDir, target, row.key, row.id, this.paths);
    const log = this.deps.logger.child({ warmUp: row.id, project: row.project, repo: row.repo, key: shortKey(row.key), ...(row.branch === null ? {} : { branch: row.branch }) });
    const startedAt = Date.now();
    log.info({ commit: row.commit }, "warm-up of the repo's cache started");
    await this.audit('factory.warm-up-start', row, { key: row.key, commit: row.commit, ...(row.branch === null ? {} : { branch: row.branch }) });
    let end: WarmUpEnd;
    // Whether this warm-up made the cache's folder: only then is it its own to remove when it fails.
    const made = { cache: false };
    try {
      end = await this.attempt(row, folders, signal, made);
    } catch (error) {
      end = { status: signal.aborted ? 'cancelled' : 'failed', error: messageOf(error) };
    } finally {
      await this.deps.workspaces.removeCheckout(row.project, row.repo, folders.checkout).catch((error: unknown) => log.warn({ err: error }, "could not remove the warm-up's checkout"));
      await this.files.remove(folders.home).catch(() => undefined);
    }
    if (end.status !== 'succeeded' && made.cache) {
      await this.files.remove(folders.cache).catch((error: unknown) => log.warn({ err: error, folder: folders.cache }, "could not remove a failed warm-up's folder; remove it by hand"));
    }
    await this.deps.repository.finish(row.id, end);
    const outcome = { status: end.status, durationMs: Date.now() - startedAt, ...(end.status === 'succeeded' ? (end.sizeBytes === undefined ? {} : { sizeBytes: end.sizeBytes }) : { error: end.error }) };
    log[end.status === 'succeeded' ? 'info' : 'warn'](outcome, `warm-up of the repo's cache ${end.status}`);
    await this.audit('factory.warm-up-end', row, { key: row.key, ...outcome });
    if (end.status === 'succeeded') {
      this.deps.onFilled?.();
    }
  }

  private async attempt(row: WarmUpRow, folders: ReturnType<typeof warmUpFolders>, signal: AbortSignal, made: { cache: boolean }): Promise<WarmUpEnd> {
    const settings = await this.deps.settingsFor({ project: row.project, repo: row.repo });
    if (!hasWarmUp(settings.warmUp)) {
      return { status: 'cancelled', error: 'the repo has no warm-up now' };
    }
    if (await this.files.exists(folders.cache)) {
      return { status: 'succeeded' };
    }
    // The cache's own folder, not one renamed to it afterwards: what the commands write may name its paths (story 653).
    await this.files.fresh(folders.cache);
    made.cache = true;
    await this.files.fresh(folders.home);
    await this.deps.workspaces.checkOut(row.project, row.repo, row.commit, folders.checkout, signal);
    const clone = clonePath(this.deps.workDir, row.project, row.repo, this.paths);
    const prepared = this.prepare(settings, { workspace: folders.checkout, clone, home: folders.home }, folders.cache);
    if ('refused' in prepared) {
      return { status: 'failed', error: `The warm-up could not run: ${prepared.refused}.` };
    }
    const runAll = (commands: string[]) =>
      runVerification(commands, {
        cwd: folders.checkout,
        env: prepared.env,
        timeoutMs: settings.values.commandMinutes * 60_000,
        signal,
        run: this.run,
        ...(prepared.sandbox ? { sandbox: prepared.sandbox } : {}),
      });
    const stopped = commandsStopped(await runAll(settings.warmUp.commands), signal);
    if (stopped) {
      return stopped;
    }
    // The build (story 653) runs after the commands, in the same checkout, and leaves its output there for the cache.
    if (buildsOutput(settings.warmUp)) {
      const built = commandsStopped(await runAll(buildCommandsOf(settings.warmUp)), signal, 'The build: ');
      if (built) {
        return built;
      }
      for (const move of buildOutputMoves(folders.checkout, folders.cache, buildOutputsOf(settings.warmUp), this.paths)) {
        if (!(await this.files.exists(move.from))) {
          return { status: 'failed', error: `The build left no ${move.output} in the checkout, which is one of its output folders to keep.` };
        }
        await this.files.move(move.from, move.to);
      }
    }
    // Too large a cache is not kept: it would crowd out the others, or fill the disk.
    const sizeBytes = await this.files.size(folders.cache);
    const limits = { repoGb: settings.values.warmCacheGb, totalGb: settings.values.warmCachesGb };
    const tooLarge = cacheLimitProblem(sizeBytes, limits, otherCachesBytes(await this.deps.repository.presentCaches(), row));
    if (tooLarge) {
      return { status: 'failed', error: tooLarge };
    }
    this.deps.logger.debug({ warmUp: row.id, size: cacheSizeText(sizeBytes) }, "the warm-up's cache is within the limits");
    return { status: 'succeeded', sizeBytes };
  }

  private async audit(action: 'factory.warm-up-start' | 'factory.warm-up-end', row: WarmUpRow, detail: Record<string, unknown>): Promise<void> {
    await this.deps
      .record?.({ actor: FACTORY_ACTOR, action, target: `${row.project}/${row.repo}`, detail: { warmUp: row.id, ...detail } })
      .catch((error: unknown) => this.deps.logger.warn({ err: error, action }, 'could not write the audit entry'));
  }
}

/** How a warm-up ends when its commands did not all succeed, or null when they did. `prefix` names which commands, where it is not the warm-up's own. */
function commandsStopped(result: VerificationResult, signal: AbortSignal, prefix = ''): WarmUpEnd | null {
  if (signal.aborted) {
    return { status: 'cancelled', error: 'the warm-up was stopped: the factory is stopping' };
  }
  if (result.sandboxFailure) {
    return { status: 'failed', error: `The sandbox could not start: ${result.sandboxFailure}.` };
  }
  if (!result.passed) {
    const failed = result.steps.at(-1)!;
    return { status: 'failed', error: `${prefix}${describeFailure(result).split('\n')[0]!}`, outputTail: outputTail(failed.outputTail), refusedHosts: failed.refusedHosts };
  }
  return null;
}
