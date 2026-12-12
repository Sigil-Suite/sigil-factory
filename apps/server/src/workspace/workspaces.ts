// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import path from 'node:path';
import { NAME_STATUS_ARGS, parseNameStatus, type FileChange } from './changes.js';
import { clonePath, legacyClonePath, safeName, WORK_FOLDERS } from './folders.js';
import { gitAuthorName } from './git-author.js';
import { gitEnvironment } from './git-environment.js';
import { GitError, runGit, type GitRunner } from './git.js';
import { excludeWithCacheCopies, excludeWithStandIns } from './stand-ins.js';
import { BranchInTheWayError, chooseBaseBranch, listedDefaultHead, MissingTargetBranchError, parseListedHeads, remoteBranchStep } from './target-branch.js';
import type { JobCache } from '../warm-up/key.js';

/**
 * Keeps the agent's sandbox's stand-ins out of `git status` in every worktree of the clone,
 * by the clone's `info/exclude`, which worktrees share (see `stand-ins.ts`). Written only
 * when a name is missing, so it is written once per clone.
 */
async function excludeStandIns(clone: string): Promise<void> {
  await updateExclude(clone, excludeWithStandIns);
}

/** Writes the clone's `info/exclude` as `update` makes it from what it holds, when that changes it. */
async function updateExclude(clone: string, update: (existing: string | null) => string | null): Promise<void> {
  const file = path.join(clone, 'info', 'exclude');
  const existing = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  });
  const updated = update(existing);
  if (updated !== null) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, updated);
  }
}

export interface Workspace {
  /** Folder holding the checked-out repo for one job. */
  path: string;
  /** The commit that is checked out. */
  commit: string;
  /**
   * The branch the checkout was taken from, and a pull request the job opens merges into: the
   * job's target branch when it has one, which is the Feature branch of its work item's Feature
   * run (`orchestrator/feature-branch.ts`), and the repo's default branch otherwise.
   */
  baseBranch: string;
  /**
   * The repo's default branch, as the remote's `HEAD` names it; null when it names none. It
   * differs from `baseBranch` only for a job with a target branch. The repo's warm cache and
   * build output are always this branch's. Missing from a workspace made without asking the
   * remote, as in tests.
   */
  defaultBranch?: string | null;
  /** The branch the job works on, when it asked for one; null for a read-only checkout. */
  branch: string | null;
  /** True when `branch` already existed on the remote and the job continues from it. */
  resumed: boolean;
  /** The repo's bare clone, of which the workspace is a worktree: git in the workspace reads it. */
  clone: string;
  /**
   * An empty folder of the job's own, outside the workspace, for the agent's `HOME` where its
   * sandbox runs: the tools the agent runs keep their caches there. Removed with the workspace.
   */
  home: string;
  /**
   * An empty folder of the job's own, outside the workspace, for the files fetched for it from
   * Azure DevOps (`stages/reference-fetch.ts`): the agent may read it and never change it, and it
   * is outside the checkout, so nothing in it is committed. Removed with the workspace.
   */
  reference: string;
  /**
   * An empty folder of the job's own, outside the workspace, for its copies of the plugins its
   * repo's settings turn on (`plugins/fetcher.ts`): the agent may read it and never change it.
   * Removed with the workspace.
   */
  plugins: string;
  /**
   * The repo's warm cache the job was given, which the stage runner sets once the workspace is
   * prepared (`JobCaches.forJob`, story 652); null or missing for a job that starts cold.
   */
  cache?: JobCache | null;
}

export interface PrepareOptions {
  /**
   * Work on this branch instead of a detached checkout. If the branch already exists on
   * the remote the workspace continues from it; otherwise it starts at the base branch.
   */
  branch?: string;
  /**
   * The job's target branch, which it works from in place of the default branch: the Feature
   * branch of its work item's Feature run. Null or missing to follow the default branch. One the
   * remote does not have throws `MissingTargetBranchError`, and nothing is fetched or checked out.
   */
  targetBranch?: string | null;
  /**
   * The Feature branch the job is checked out on (its `branch`) without working from it, as the
   * Feature's own jobs on its pull request into the default branch are
   * (`featurePullRequestBranch`). Nothing is checked out otherwise for it: `onFetched` names it,
   * as it names a target branch, so that the repo's warm-ups look at it (bug 708). Ignored for a
   * job with a target branch.
   */
  featureBranch?: string | null;
  /** The job's signal: when it aborts, the git command under way is killed and nothing more is started. */
  signal?: AbortSignal;
}

/** How long a git command that talks to Azure Repos (ls-remote, fetch, push) may run. A first fetch of a large repo is slow, so it is generous. */
export const NETWORK_TIMEOUT_MS = 10 * 60_000;

/**
 * Who the factory's commits are attributed to: the deployment's name, at an address that is
 * always the same. The push itself is made as whoever the credential in use belongs to: the
 * personal access token's owner, or the service principal's app. The name is one argument
 * to git, never part of a shell command, and `gitAuthorName` first takes out what git
 * would drop or refuse, so no name can break the commit or add a setting of its own.
 */
const commitIdentity = (name: string | undefined) => ['-c', `user.name=${gitAuthorName(name)}`, '-c', 'user.email=sigil-factory@noreply.invalid', '-c', 'commit.gpgsign=false'];

/**
 * What merging the branch a pull request targets into the workspace's branch came to:
 * - `up-to-date`: the branch already holds it, so nothing was merged;
 * - `clean`: git merged it with no conflict; the merge is staged and not committed;
 * - `conflicts`: git stopped on conflicts in `files`, which hold its markers in the working
 *   tree; the rest of the merge is staged, and nothing is committed.
 */
export type MergeResult = { outcome: 'up-to-date' } | { outcome: 'clean' } | { outcome: 'conflicts'; files: string[] };

/**
 * How the factory's merges are made, whatever git configuration the service's account has:
 * the plain two-sided conflict markers, and no resolution git remembers from an earlier merge.
 */
const MERGE_SETTINGS = ['-c', 'merge.conflictStyle=merge', '-c', 'rerere.enabled=false'];

export interface WorkspaceTarget {
  /** The job the workspace belongs to; also the name of its folder. */
  jobId: string;
  project: string;
  repo: string;
}

export interface WorkspaceManagerOptions {
  /** The service's work folder, outside its data folder. Clones go in `repos/`, job workspaces in `workspaces/`. */
  workDir: string;
  /** Where to fetch a repo from. Read on every fetch, so a changed organization URL applies at once. */
  remoteUrl(project: string, repo: string): string | Promise<string>;
  /**
   * The HTTP header that authenticates fetches, for example `Authorization: Basic ...` or
   * `Authorization: Bearer ...`. It is asked for again before each push and each fetch,
   * so an Entra token that ran out during a job has been renewed by the next one. It is
   * handed to git through the process environment for that command only; it is never
   * written to the clone's config, so the agent working in a workspace cannot read it or
   * push with it.
   */
  authHeader?(): Promise<string | null> | string | null;
  git?: GitRunner;
  /** The service's environment, of which only what git needs reaches it (`gitEnvironment`). The process's own without it. */
  env?: Record<string, string | undefined>;
  /** How long a command that talks to the remote may run; `NETWORK_TIMEOUT_MS` without it. */
  networkTimeoutMs?: number;
  /**
   * Told each time a fetch has brought the repo's clone up to date, a job's or `refresh`'s, with
   * the repo's default branch, for the repo's warm cache (`WarmUps.consider`), and with the
   * Feature branch of the job's run (`featureBranch`), whose run may have a cache of its own (bug
   * 708): the target branch a story's job works from, as the remote spells it, or the Feature
   * branch the Feature's own jobs on its pull request are checked out on
   * (`PrepareOptions.featureBranch`). Not told for a remote whose `HEAD` names no branch. It is not
   * waited for, and its failure is the listener's own to report.
   */
  onFetched?: (target: { project: string; repo: string }, fetched: { clone: string; defaultBranch: string; featureBranch: string | null }) => void;
}

/** The pattern `git ls-remote` is given to list every branch. */
const ALL_HEADS = 'refs/heads/*';

export class EmptyRepoError extends Error {
  constructor(project: string, repo: string) {
    super(`The repo "${repo}" in "${project}" has no default branch; it may be empty`);
    this.name = 'EmptyRepoError';
  }
}

/** Thrown by `seed` for a repo that already has a branch: only an empty repo is seeded. */
export class NotEmptyRepoError extends Error {
  constructor(project: string, repo: string) {
    super(`The repo "${repo}" in "${project}" is not empty, so nothing was pushed to it`);
    this.name = 'NotEmptyRepoError';
  }
}

/**
 * Keeps one bare clone per repo and gives every job its own worktree of it, so jobs on
 * the same repo share downloaded history but never share files.
 */
export class WorkspaceManager {
  private readonly git: GitRunner;
  /** What every git command is run with; see `gitEnvironment`. */
  private readonly env: Record<string, string>;
  /** Serialises git operations per clone; concurrent fetches into one clone would collide. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** Old clone folders already looked for, so that each is removed at most once. */
  private readonly legacyChecked = new Set<string>();

  constructor(private readonly options: WorkspaceManagerOptions) {
    this.git = options.git ?? runGit;
    this.env = gitEnvironment(options.env ?? process.env);
  }

  /** Fetches the repo and checks out the job's base branch (its target branch, or else the repo's default branch) into a fresh workspace for the job. */
  async prepare(target: WorkspaceTarget, options: PrepareOptions = {}): Promise<Workspace> {
    const clone = this.clonePath(target.project, target.repo);
    const workspace = this.workspacePath(target.jobId);
    const { signal } = options;
    const local = { env: this.localEnv(), signal };
    await this.removeLegacyClone(target, clone);
    return this.exclusive(clone, signal, async () => {
      const url = await this.options.remoteUrl(target.project, target.repo);
      const remote = { env: await this.remoteEnv(), signal, timeoutMs: this.networkTimeoutMs };

      await fs.mkdir(clone, { recursive: true });
      if (!(await exists(path.join(clone, 'HEAD')))) {
        await this.git(['init', '--bare', clone], local);
      }
      const targetBranch = options.targetBranch ?? null;
      // With a target branch every branch is listed, so that one whose name differs only in case is found, as Azure Repos would.
      const listed = await this.git(['ls-remote', '--symref', url, 'HEAD', ...(targetBranch === null ? [] : [ALL_HEADS])], { cwd: clone, ...remote });
      const chosen = chooseBaseBranch(parseListedHeads(listed, targetBranch), targetBranch);
      if ('missing' in chosen) {
        throw chosen.missing === 'target' ? new MissingTargetBranchError(target.project, target.repo, chosen.branch) : new EmptyRepoError(target.project, target.repo);
      }
      const { branch: baseBranch, defaultBranch } = chosen;
      await this.git(['fetch', '--prune', '--no-tags', url, '+refs/heads/*:refs/remotes/origin/*'], { cwd: clone, ...remote });
      await excludeStandIns(clone);
      if (defaultBranch !== null) {
        this.options.onFetched?.({ project: target.project, repo: target.repo }, { clone, defaultBranch, featureBranch: targetBranch === null ? (options.featureBranch ?? null) : baseBranch });
      }

      // A job that was requeued after a crash may have left its old workspace behind.
      await this.discard(clone, workspace);
      await fs.mkdir(path.dirname(workspace), { recursive: true });
      const branch = options.branch ?? null;
      const resumed =
        branch !== null &&
        (await this.git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`], { cwd: clone, ...local }).then(
          () => true,
          () => false,
        ));
      const start = `refs/remotes/origin/${resumed ? branch : baseBranch}`;
      // `-B` also resets a local branch of the same name left in the clone by an earlier job.
      const checkout = branch === null ? ['--detach', workspace, start] : ['-B', branch, workspace, start];
      await this.git(['worktree', 'add', ...checkout], { cwd: clone, ...local });
      const commit = await this.git(['rev-parse', 'HEAD'], { cwd: workspace, ...local });
      const { home, reference, plugins } = jobFolders(this.options.workDir, target.jobId);
      for (const folder of [home, reference, plugins]) {
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        await fs.mkdir(folder, { recursive: true });
      }
      return { path: workspace, commit, baseBranch, defaultBranch, branch, resumed, clone, home, reference, plugins };
    });
  }

  /**
   * Commits everything the job changed in its workspace, if anything, and returns the
   * workspace's head commit and how many commits it is ahead of `baseBranch`, the branch it started from.
   * Ignored files stay out, as the repo's own `.gitignore` says. `authorName` is what the
   * deployment calls the factory; without it the commit is by Sigil Factory. While a merge is
   * under way (`mergeTarget`) the commit is the merge's, with both parents, even when it
   * changes no file.
   */
  async commitAll(target: WorkspaceTarget, baseBranch: string, message: string, authorName?: string): Promise<{ commit: string; commitsAhead: number }> {
    const workspace = this.workspacePath(target.jobId);
    const env = this.localEnv();
    await this.git(['add', '--all'], { cwd: workspace, env });
    if ((await this.merging(workspace)) || (await this.git(['status', '--porcelain'], { cwd: workspace, env })).length > 0) {
      await this.git([...commitIdentity(authorName), 'commit', '--quiet', '-m', message], { cwd: workspace, env });
    }
    const commit = await this.git(['rev-parse', 'HEAD'], { cwd: workspace, env });
    const ahead = await this.git(['rev-list', '--count', `refs/remotes/origin/${baseBranch}..HEAD`], { cwd: workspace, env });
    return { commit, commitsAhead: Number(ahead) };
  }

  /**
   * The files the job's change touches: everything in the workspace, staged as `commitAll`
   * would stage it (ignored files stay out, new and deleted files are in), against `from`, a
   * commit or a ref. Renames are found, so a file moved out of a folder names that folder.
   * Nothing is committed.
   */
  async changedFiles(target: WorkspaceTarget, from: string): Promise<FileChange[]> {
    const workspace = this.workspacePath(target.jobId);
    const env = this.localEnv();
    await this.git(['add', '--all'], { cwd: workspace, env });
    return parseNameStatus(await this.git(['diff', '--cached', ...NAME_STATUS_ARGS, from, '--'], { cwd: workspace, env }));
  }

  /**
   * A file's text at a commit or ref, or as it is staged in the workspace when `at` is null.
   * Null when the file is not there.
   */
  async fileAt(target: WorkspaceTarget, at: string | null, file: string): Promise<string | null> {
    const workspace = this.workspacePath(target.jobId);
    // `:path` is the staged version; `--` is not taken by `git show`, so a path is never read as an option: it follows the colon.
    return this.git(['show', '--no-textconv', `${at ?? ''}:${file}`], { cwd: workspace, env: this.localEnv() }).then(
      (text) => text,
      () => null,
    );
  }

  /**
   * Merges the remote's `branch`, as last fetched, into the workspace's branch, as a merge
   * that is never fast-forwarded and is left uncommitted: `commitAll` makes the merge commit.
   * History is never rewritten here: nothing is rebased, reset or pushed. A merge that stops
   * for a reason other than conflicts, such as an untracked file it would overwrite, throws.
   */
  async mergeTarget(target: WorkspaceTarget, branch: string): Promise<MergeResult> {
    const workspace = this.workspacePath(target.jobId);
    const local = { cwd: workspace, env: this.localEnv() };
    const ref = `refs/remotes/origin/${branch}`;
    // Exit 0: the branch already holds it; exit 1: it does not; anything else is a failure.
    const holds = await this.git(['merge-base', '--is-ancestor', ref, 'HEAD'], local).then(
      () => true,
      (error: unknown) => {
        if (error instanceof GitError && error.exitCode === 1) {
          return false;
        }
        throw error;
      },
    );
    if (holds) {
      return { outcome: 'up-to-date' };
    }
    try {
      await this.git([...commitIdentity(undefined), ...MERGE_SETTINGS, 'merge', '--no-ff', '--no-commit', '--no-edit', ref], local);
      return { outcome: 'clean' };
    } catch (error) {
      const files = await this.unmergedPaths(target);
      if (files.length === 0) {
        throw error;
      }
      return { outcome: 'conflicts', files };
    }
  }

  /** Stages everything in the workspace, as `commitAll` would, and commits nothing: a merge's conflicts that were resolved are then staged as resolved. */
  async stageAll(target: WorkspaceTarget): Promise<void> {
    await this.git(['add', '--all'], { cwd: this.workspacePath(target.jobId), env: this.localEnv() });
  }

  /** The paths git still holds as unmerged in the workspace: those of a merge's conflicts that are not staged as resolved. */
  async unmergedPaths(target: WorkspaceTarget): Promise<string[]> {
    const workspace = this.workspacePath(target.jobId);
    const listed = await this.git(['diff', '--name-only', '-z', '--diff-filter=U'], { cwd: workspace, env: this.localEnv() });
    return [...new Set(listed.split('\0').filter((path) => path.length > 0))];
  }

  /**
   * The files changed in the workspace since what git last staged, with nothing staged here:
   * during a merge, the files the job touched beyond what the merge itself staged, its
   * conflicts included, and the files it added that the repo does not ignore.
   */
  async unstagedChanges(target: WorkspaceTarget): Promise<FileChange[]> {
    const workspace = this.workspacePath(target.jobId);
    const local = { cwd: workspace, env: this.localEnv() };
    const changed = parseNameStatus(await this.git(['diff', ...NAME_STATUS_ARGS, '--'], local));
    const added = (await this.git(['ls-files', '-z', '--others', '--exclude-standard'], local))
      .split('\0')
      .filter((path) => path.length > 0)
      .map((path): FileChange => ({ status: 'added', path }));
    // A conflicted file is listed once for each of its unmerged entries; each file is given once.
    const byPath = new Map<string, FileChange>();
    for (const change of [...changed, ...added]) {
      if (!byPath.has(change.path)) {
        byPath.set(change.path, change);
      }
    }
    return [...byPath.values()];
  }

  /** A file's text as it is in the workspace's working tree, or null when it is not there. */
  async workingText(target: WorkspaceTarget, file: string): Promise<string | null> {
    return fs.readFile(path.join(this.workspacePath(target.jobId), ...file.split('/')), 'utf8').catch(() => null);
  }

  /** The commit the workspace's head and the remote's `branch` last had in common: where a pull request's change starts. */
  async mergeBase(target: WorkspaceTarget, branch: string): Promise<string> {
    const workspace = this.workspacePath(target.jobId);
    return this.git(['merge-base', 'HEAD', `refs/remotes/origin/${branch}`], { cwd: workspace, env: this.localEnv() });
  }

  /**
   * Whether the workspace's head holds `commit`: it is the head or one of its ancestors. False
   * when it is not, and when the clone does not have the commit at all, as after a branch was
   * rewritten and the commit was never fetched (bug 739). Any other failure throws.
   */
  async holdsCommit(target: WorkspaceTarget, commit: string): Promise<boolean> {
    const workspace = this.workspacePath(target.jobId);
    const local = { cwd: workspace, env: this.localEnv() };
    // `cat-file -e` fails on a commit the clone lacks, where `--is-ancestor` would fail as on any other error.
    const known = await this.git(['cat-file', '-e', `${commit}^{commit}`], local).then(
      () => true,
      () => false,
    );
    if (!known) {
      return false;
    }
    // Exit 0: the head holds it; exit 1: it does not; anything else is a failure.
    return this.git(['merge-base', '--is-ancestor', commit, 'HEAD'], local).then(
      () => true,
      (error: unknown) => {
        if (error instanceof GitError && error.exitCode === 1) {
          return false;
        }
        throw error;
      },
    );
  }

  /**
   * Pushes the workspace's head to `branch` on the remote, using the credential for this
   * command only. `signal` is the job's: a cancel kills the push.
   */
  async push(target: WorkspaceTarget, branch: string, signal?: AbortSignal): Promise<void> {
    const workspace = this.workspacePath(target.jobId);
    const url = await this.options.remoteUrl(target.project, target.repo);
    await this.git(['push', '--quiet', url, `HEAD:refs/heads/${branch}`], { cwd: workspace, env: await this.remoteEnv(), signal, timeoutMs: this.networkTimeoutMs });
  }

  /**
   * Makes sure the remote has `branch`, a branch the factory makes itself: the Feature branch of
   * a Feature run, before the run's first job checks it out. A remote that has it is left as it
   * is. Otherwise the default branch is fetched and its head pushed as the new branch, with a
   * lease that takes the branch not to exist, so the push can never move a branch that appeared
   * meanwhile: it is refused, and the branch that is there is taken. A remote with no default
   * branch throws `EmptyRepoError`. Returns whether the branch was created, and from which
   * branch at which commit.
   */
  async ensureBranch(target: WorkspaceTarget, branch: string, signal?: AbortSignal): Promise<{ created: false } | { created: true; from: string; commit: string }> {
    const clone = this.clonePath(target.project, target.repo);
    const local = { env: this.localEnv(), signal };
    await this.removeLegacyClone(target, clone);
    return this.exclusive(clone, signal, async () => {
      const url = await this.options.remoteUrl(target.project, target.repo);
      const remote = { cwd: clone, env: await this.remoteEnv(), signal, timeoutMs: this.networkTimeoutMs };
      await fs.mkdir(clone, { recursive: true });
      if (!(await exists(path.join(clone, 'HEAD')))) {
        await this.git(['init', '--bare', clone], local);
      }
      const ref = `refs/heads/${branch}`;
      // Every branch is listed: the branch may be there spelt otherwise, or another may stand in its way.
      const list = async () => parseListedHeads(await this.git(['ls-remote', '--symref', url, 'HEAD', ALL_HEADS], remote), branch);
      const step = remoteBranchStep(await list());
      if ('missing' in step) {
        throw new EmptyRepoError(target.project, target.repo);
      }
      if ('blocked' in step) {
        throw new BranchInTheWayError(target.project, target.repo, branch, step.blocked);
      }
      if (!step.create) {
        return { created: false };
      }
      const from = `refs/remotes/origin/${step.from}`;
      await this.git(['fetch', '--no-tags', url, `+refs/heads/${step.from}:${from}`], remote);
      const commit = await this.git(['rev-parse', from], { cwd: clone, ...local });
      try {
        await this.git(['push', '--quiet', `--force-with-lease=${ref}:`, url, `${commit}:${ref}`], remote);
      } catch (error) {
        // Refused: another job, or a person, may have made the branch between the list and the push. Theirs is taken as it is.
        const after = await list();
        if (after.targetListed) {
          return { created: false };
        }
        if (after.inTheWay !== undefined) {
          throw new BranchInTheWayError(target.project, target.repo, branch, after.inTheWay);
        }
        throw error;
      }
      return { created: true, from: step.from, commit };
    });
  }

  /**
   * The repo's default branch and the commit `branch` is at, as the remote lists them now; null
   * for one it does not list. Nothing is fetched. The Feature run reads them to open its pull
   * request into the default branch, and to see whether its Feature branch is still there once
   * that pull request is completed.
   */
  async remoteHeads(project: string, repo: string, branch: string, signal?: AbortSignal): Promise<{ defaultBranch: string | null; head: string | null }> {
    const clone = this.clonePath(project, repo);
    await this.removeLegacyClone({ project, repo, jobId: '' }, clone);
    return this.exclusive(clone, signal, async () => {
      const url = await this.options.remoteUrl(project, repo);
      await fs.mkdir(clone, { recursive: true });
      if (!(await exists(path.join(clone, 'HEAD')))) {
        await this.git(['init', '--bare', clone], { env: this.localEnv(), signal });
      }
      const listed = await this.git(['ls-remote', '--symref', url, 'HEAD', ALL_HEADS], { cwd: clone, env: await this.remoteEnv(), signal, timeoutMs: this.networkTimeoutMs });
      const found = parseListedHeads(listed, branch);
      const ref = `refs/heads/${found.targetName ?? branch}`;
      const head = found.targetListed ? (listed.split(/\r?\n/).map((line) => line.split('\t')).find((parts) => parts[1] === ref)?.[0] ?? null) : null;
      return { defaultBranch: found.defaultBranch, head };
    });
  }

  /**
   * Deletes `branch` from the remote, only while it is still at `commit`: the push carries a
   * lease, so a branch someone moved since is refused and left as it is. True when it was
   * deleted. The Feature run deletes its Feature branch this way once its pull request into the
   * default branch is completed, when Azure DevOps did not delete it.
   */
  async deleteBranch(project: string, repo: string, branch: string, commit: string, signal?: AbortSignal): Promise<boolean> {
    const clone = this.clonePath(project, repo);
    await this.removeLegacyClone({ project, repo, jobId: '' }, clone);
    return this.exclusive(clone, signal, async () => {
      const url = await this.options.remoteUrl(project, repo);
      await fs.mkdir(clone, { recursive: true });
      if (!(await exists(path.join(clone, 'HEAD')))) {
        await this.git(['init', '--bare', clone], { env: this.localEnv(), signal });
      }
      const ref = `refs/heads/${branch}`;
      try {
        await this.git(['push', '--quiet', `--force-with-lease=${ref}:${commit}`, url, `:${ref}`], { cwd: clone, env: await this.remoteEnv(), signal, timeoutMs: this.networkTimeoutMs });
        return true;
      } catch {
        return false;
      }
    });
  }

  /**
   * Pushes `files` as the first commit of `branch` in an empty repo: how the reference suite
   * puts its fixture in the repo dedicated to it. A repo that has any branch is refused before
   * anything is written, and the push is a plain one, so it can never replace history: a
   * branch that appeared meanwhile makes it fail. The folder it is made in, under the
   * workspaces, is removed again whatever happens. Returns the commit.
   */
  async seed(target: WorkspaceTarget, branch: string, files: ReadonlyMap<string, string>, message: string, authorName?: string): Promise<string> {
    const workspace = this.workspacePath(target.jobId);
    const url = await this.options.remoteUrl(target.project, target.repo);
    const remote = { env: await this.remoteEnv(), timeoutMs: this.networkTimeoutMs };
    const local = { cwd: workspace, env: this.localEnv() };
    await fs.rm(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    await fs.mkdir(workspace, { recursive: true });
    try {
      if ((await this.git(['ls-remote', url], { cwd: workspace, ...remote })).trim().length > 0) {
        throw new NotEmptyRepoError(target.project, target.repo);
      }
      await this.git(['init', '--quiet', '--initial-branch', branch, workspace], local);
      for (const [file, text] of files) {
        const full = path.join(workspace, ...file.split('/'));
        await fs.mkdir(path.dirname(full), { recursive: true });
        // Line endings as git keeps them, whatever the checkout the files were read from had.
        await fs.writeFile(full, text.replace(/\r\n/g, '\n'), 'utf8');
      }
      await this.git(['add', '--all'], local);
      await this.git([...commitIdentity(authorName), 'commit', '--quiet', '-m', message], local);
      await this.git(['push', '--quiet', url, `HEAD:refs/heads/${branch}`], { cwd: workspace, ...remote });
      return await this.git(['rev-parse', 'HEAD'], local);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }

  /** Deletes a job's workspace, its home folder, its reference folder and its plugins folder. Safe to call when they do not exist. */
  async remove(target: WorkspaceTarget): Promise<void> {
    const clone = this.clonePath(target.project, target.repo);
    await this.exclusive(clone, undefined, () => this.discard(clone, this.workspacePath(target.jobId)));
    const { home, reference, plugins } = jobFolders(this.options.workDir, target.jobId);
    for (const folder of [home, reference, plugins]) {
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }

  /** The commit the clone last fetched of a branch, or null when it has none. Nothing is fetched. */
  async fetchedHead(project: string, repo: string, branch: string): Promise<string | null> {
    const clone = this.clonePath(project, repo);
    return this.exclusive(clone, undefined, () =>
      this.git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`], { cwd: clone, env: this.localEnv() }).then(
        (commit) => commit.trim() || null,
        () => null,
      ),
    );
  }

  /**
   * Brings the clone up to date outside any job when the remote's default branch has moved since
   * the clone last fetched it, and tells `onFetched` as a job's fetch does (bug 708): a warm-up of
   * a new key then runs before the next job needs it, not after. It asks the remote first, one
   * small request, and fetches only when the default branch's commit there is not the clone's. A
   * repo no job has fetched yet is left for its first job. Answers whether it fetched.
   */
  async refresh(project: string, repo: string, signal?: AbortSignal): Promise<boolean> {
    const clone = this.clonePath(project, repo);
    if (!(await exists(path.join(clone, 'HEAD')))) {
      return false;
    }
    return this.exclusive(clone, signal, async () => {
      const url = await this.options.remoteUrl(project, repo);
      const remote = { env: await this.remoteEnv(), signal, timeoutMs: this.networkTimeoutMs };
      const head = listedDefaultHead(await this.git(['ls-remote', '--symref', url, 'HEAD'], { cwd: clone, ...remote }));
      if (head === null) {
        return false;
      }
      const fetched = await this.git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${head.branch}^{commit}`], { cwd: clone, env: this.localEnv(), signal }).then(
        (commit) => commit.trim(),
        () => null,
      );
      if (fetched === head.commit) {
        return false;
      }
      await this.git(['fetch', '--prune', '--no-tags', url, '+refs/heads/*:refs/remotes/origin/*'], { cwd: clone, ...remote });
      await excludeStandIns(clone);
      this.options.onFetched?.({ project, repo }, { clone, defaultBranch: head.branch, featureBranch: null });
      return true;
    });
  }

  /** A file's content at a commit of the clone, or null where the commit has no such file. Nothing is fetched. */
  async fileInClone(project: string, repo: string, commit: string, file: string): Promise<string | null> {
    const clone = this.clonePath(project, repo);
    // `--` is not taken by `git show`, so a path is never read as an option: it follows the colon.
    return this.git(['show', '--no-textconv', `${commit}:${file}`], { cwd: clone, env: this.localEnv() }).then(
      (text) => text,
      () => null,
    );
  }

  /**
   * Checks a commit of the clone out, detached, into `folder`, for work outside any job (a
   * warm-up of the repo's cache), as `prepare` checks out a job's workspace. Nothing is fetched.
   */
  async checkOut(project: string, repo: string, commit: string, folder: string, signal?: AbortSignal): Promise<void> {
    const clone = this.clonePath(project, repo);
    await this.exclusive(clone, signal, async () => {
      await this.discard(clone, folder);
      await fs.mkdir(path.dirname(folder), { recursive: true });
      await this.git(['worktree', 'add', '--detach', folder, commit], { cwd: clone, env: this.localEnv(), signal });
    });
  }

  /**
   * Keeps the paths a job is given a copy of in its workspace, from the repo's warm cache, out of
   * what the factory commits, in the clone's `info/exclude`, which every worktree of it reads.
   */
  async excludeCacheCopies(project: string, repo: string, paths: readonly string[]): Promise<void> {
    if (paths.length === 0) {
      return;
    }
    const clone = this.clonePath(project, repo);
    await this.exclusive(clone, undefined, () => updateExclude(clone, (existing) => excludeWithCacheCopies(existing, paths)));
  }

  /** Removes a checkout `checkOut` made. Safe to call when it does not exist. */
  async removeCheckout(project: string, repo: string, folder: string): Promise<void> {
    const clone = this.clonePath(project, repo);
    await this.exclusive(clone, undefined, () => this.discard(clone, folder));
  }

  /** Whether a merge is under way in the workspace: git holds its other parent as `MERGE_HEAD`. */
  private merging(workspace: string): Promise<boolean> {
    return this.git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { cwd: workspace, env: this.localEnv() }).then(
      () => true,
      () => false,
    );
  }

  private get networkTimeoutMs(): number {
    return this.options.networkTimeoutMs ?? NETWORK_TIMEOUT_MS;
  }

  /**
   * Removes the clone an older version kept for the repo, before the folder name had its
   * hash, the first time the repo is checked out. Nothing uses it any more: its work is in
   * Azure Repos, and the repo is fetched again into its new folder.
   */
  private async removeLegacyClone(target: WorkspaceTarget, clone: string): Promise<void> {
    const legacy = legacyClonePath(this.options.workDir, target.project, target.repo);
    if (this.legacyChecked.has(legacy) || legacy === clone) {
      return;
    }
    this.legacyChecked.add(legacy);
    await fs.rm(legacy, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }

  private async discard(clone: string, workspace: string): Promise<void> {
    if (await exists(workspace)) {
      await this.git(['worktree', 'remove', '--force', workspace], { cwd: clone, env: this.localEnv() }).catch(() => undefined);
      await fs.rm(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
    if (await exists(path.join(clone, 'HEAD'))) {
      await this.git(['worktree', 'prune'], { cwd: clone, env: this.localEnv() });
    }
  }

  private clonePath(project: string, repo: string): string {
    return clonePath(this.options.workDir, project, repo);
  }

  private workspacePath(jobId: string): string {
    return jobFolders(this.options.workDir, jobId).workspace;
  }

  /** Environment for git commands that never talk to the remote. */
  private localEnv(): Record<string, string | undefined> {
    return { ...this.env };
  }

  /** Environment for git commands that talk to the remote, carrying the credential for that command only. */
  private async remoteEnv(): Promise<Record<string, string | undefined>> {
    const header = (await this.options.authHeader?.()) ?? null;
    if (!header) {
      return this.localEnv();
    }
    return { ...this.localEnv(), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: header };
  }

  /** Runs `task` once no other task holds the clone. A job cancelled while it waited does not start it. */
  private exclusive<T>(key: string, signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const guarded = () => {
      if (signal?.aborted) {
        return Promise.reject(new Error('The job was cancelled before the repo could be checked out.'));
      }
      return task();
    };
    const next = previous.then(guarded, guarded);
    const settled = next.catch(() => undefined);
    this.queues.set(key, settled);
    void settled.then(() => {
      if (this.queues.get(key) === settled) {
        this.queues.delete(key);
      }
    });
    return next;
  }
}

/** The folder under the work folder that holds one folder per job, named after the job. */
export const jobWorkspacesDir = (workDir: string) => path.join(workDir, WORK_FOLDERS.workspaces);

/** The folder under the work folder that holds each job's home folder, named after the job. */
export const jobHomesDir = (workDir: string) => path.join(workDir, WORK_FOLDERS.homes);

/** The folder under the work folder that holds each job's reference folder, named after the job. */
export const jobReferencesDir = (workDir: string) => path.join(workDir, WORK_FOLDERS.references);

/** The folder under the work folder that holds each job's plugins folder, named after the job. */
export const jobPluginsDir = (workDir: string) => path.join(workDir, WORK_FOLDERS.plugins);

/** A job's own folders under the work folder: its workspace, its home folder, its reference folder and its plugins folder. */
export const jobFolders = (workDir: string, jobId: string) => ({
  workspace: path.join(jobWorkspacesDir(workDir), safeName(jobId)),
  home: path.join(jobHomesDir(workDir), safeName(jobId)),
  reference: path.join(jobReferencesDir(workDir), safeName(jobId)),
  plugins: path.join(jobPluginsDir(workDir), safeName(jobId)),
});

/** The clone URL of a repo in Azure DevOps. */
export function adoRemoteUrl(organizationUrl: string, project: string, repo: string): string {
  return `${organizationUrl.replace(/\/+$/, '')}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}`;
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}
