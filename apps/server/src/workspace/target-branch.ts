// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * A job's target branch, with no I/O: the branch it checks out, starts its own branch from and
 * opens its pull request into in place of the repo's default branch. The only one there is today
 * is a Feature branch: that of the Feature run the job's work item is built in
 * (`orchestrator/feature-branch.ts`), which the stage runner passes to
 * `WorkspaceManager.prepare`. A job with none follows the default branch. A target branch the
 * remote does not have fails the job (`chooseBaseBranch`): the factory never falls back to the
 * default branch on its own.
 */

/** `refs/heads/` as a branch's whole ref begins. */
const HEADS = 'refs/heads/';

/**
 * Why a name cannot be a branch, or null when it can: the rules of `git check-ref-format` that
 * a name made from a person's text can break. Git and Azure Repos refuse such a name. A Feature
 * branch's name is made to pass (`featureBranchName`), and its tests hold it to this.
 */
export function branchNameProblem(name: string): string | null {
  const said = `"${name}" is not a branch name`;
  if (name.length === 0) {
    return 'A branch has a name.';
  }
  // Control characters and spaces, and the characters git keeps for itself in a ref.
  const control = [...name].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);
  if (control || /[\s~^:?*[\\]/.test(name)) {
    return `${said}: a branch has no spaces and none of ~ ^ : ? * [ \\.`;
  }
  if (name.includes('..') || name.includes('@{') || name === '@') {
    return `${said}: a branch has no "..", no "@{" and is not "@".`;
  }
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.includes('//')) {
    return `${said}: a branch does not start with "-" or "/", end with "/" or ".", or have "//".`;
  }
  if (name.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'))) {
    return `${said}: no part of a branch starts with "." or ends with ".lock".`;
  }
  return null;
}

/**
 * What `git ls-remote --symref <url> HEAD [refs/heads/*]` said: the default branch, and whether
 * the target branch is there. Azure Repos takes branch names without regard to case, so the
 * target is found the same way, and named as the remote spells it: git's own commands match a
 * ref's name exactly.
 */
export interface ListedHeads {
  /** The branch the remote's `HEAD` points at, or null for a repo with none, such as an empty one. */
  defaultBranch: string | null;
  /** Whether the remote has the target branch asked for; false when none was. */
  targetListed: boolean;
  /** The target branch as the remote spells it, when it is listed: the exact name first, then one that differs only in case. */
  targetName?: string;
  /**
   * A branch whose name stands where the target branch's would go, so that the remote cannot
   * have both: `feature` for `feature/12-export`, or `feature/12-export/old` for
   * `feature/12-export`. Git keeps a branch as a file and a folder of branches as a folder of the
   * same name, so the target branch cannot be made while it is there.
   */
  inTheWay?: string;
}

/** The part of the names compared: Azure Repos takes branch names without regard to case. */
const folded = (name: string) => name.toLowerCase();

/** Reads `git ls-remote --symref` output: `ref: refs/heads/<branch>\tHEAD` for the default branch, and `<commit>\trefs/heads/<name>` for each branch listed. */
export function parseListedHeads(output: string, target: string | null): ListedHeads {
  const lines = output.split(/\r?\n/);
  const symref = lines.map((line) => /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line)).find((match) => match !== null);
  const defaultBranch = symref?.[1] ?? null;
  if (target === null) {
    return { defaultBranch, targetListed: false };
  }
  const heads = lines.map((line) => line.split('\t')[1] ?? '').filter((ref) => ref.startsWith(HEADS)).map((ref) => ref.slice(HEADS.length));
  const wanted = folded(target);
  const targetName = heads.find((name) => name === target) ?? heads.find((name) => folded(name) === wanted);
  if (targetName !== undefined) {
    return { defaultBranch, targetListed: true, targetName };
  }
  const inTheWay = heads.find((name) => wanted.startsWith(`${folded(name)}/`) || folded(name).startsWith(`${wanted}/`));
  return { defaultBranch, targetListed: false, ...(inTheWay === undefined ? {} : { inTheWay }) };
}

/**
 * The remote's default branch and its commit, from `git ls-remote --symref <url> HEAD`, whose
 * output is a line naming the branch HEAD points at and a line with HEAD's commit, each ending
 * in a tab and `HEAD`; null for a remote whose `HEAD` names no branch, as an empty repo's.
 */
export function listedDefaultHead(output: string): { branch: string; commit: string } | null {
  const lines = output.split(/\r?\n/);
  const branch = lines.map((line) => /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line)?.[1]).find((name) => name !== undefined);
  const commit = lines.map((line) => /^([0-9a-f]{40,64})\tHEAD$/.exec(line)?.[1]).find((sha) => sha !== undefined);
  return branch === undefined || commit === undefined ? null : { branch, commit };
}

/**
 * The branch a job works from: its target branch when it has one, which the remote must have,
 * and the repo's default branch otherwise. Never the default branch in place of a target branch
 * that is missing: that is `missing: 'target'`, which fails the job.
 */
export type BaseBranchChoice = { branch: string; defaultBranch: string | null } | { missing: 'default' } | { missing: 'target'; branch: string };

export function chooseBaseBranch(listed: ListedHeads, target: string | null): BaseBranchChoice {
  if (target !== null) {
    return listed.targetListed ? { branch: listed.targetName ?? target, defaultBranch: listed.defaultBranch } : { missing: 'target', branch: target };
  }
  return listed.defaultBranch === null ? { missing: 'default' } : { branch: listed.defaultBranch, defaultBranch: listed.defaultBranch };
}

/**
 * What to do so that the remote has a branch the factory makes itself, such as a Feature branch
 * before its run's first job: nothing when the remote lists it, and otherwise create it from the
 * default branch. A remote with no default branch has nothing to create it from, and one with a
 * branch in the way (`ListedHeads.inTheWay`) cannot be given it until a person renames or deletes
 * that branch.
 */
export type RemoteBranchStep = { create: false } | { create: true; from: string } | { missing: 'default' } | { blocked: string };

export function remoteBranchStep(listed: ListedHeads): RemoteBranchStep {
  if (listed.targetListed) {
    return { create: false };
  }
  if (listed.inTheWay !== undefined) {
    return { blocked: listed.inTheWay };
  }
  return listed.defaultBranch === null ? { missing: 'default' } : { create: true, from: listed.defaultBranch };
}

/** Thrown by `WorkspaceManager.ensureBranch` when another branch stands where the one to make would go: a person must rename or delete it, so no retry helps. */
export class BranchInTheWayError extends Error {
  constructor(
    project: string,
    repo: string,
    readonly branch: string,
    readonly inTheWay: string,
  ) {
    super(
      `the branch \`${branch}\` cannot be made in "${repo}" in "${project}", because the branch \`${inTheWay}\` is in the way: git cannot have a branch and a folder of branches of one name. Rename or delete \`${inTheWay}\`, then start the run again.`,
    );
    this.name = 'BranchInTheWayError';
  }
}

/** Thrown by `WorkspaceManager.prepare` for a target branch the remote does not have: the job fails, and never falls back to the default branch. */
export class MissingTargetBranchError extends Error {
  constructor(
    project: string,
    repo: string,
    readonly branch: string,
  ) {
    super(`the branch \`${branch}\` is not in the remote of "${repo}" in "${project}"; it may have been deleted. The factory does not fall back to the default branch on its own.`);
    this.name = 'MissingTargetBranchError';
  }
}

/** Whether a job worked from a target branch in place of the repo's default branch: false where they are the same, or the default branch is not known. */
export const worksFromTargetBranch = (baseBranch: string, defaultBranch: string | null | undefined): defaultBranch is string =>
  defaultBranch !== null && defaultBranch !== undefined && defaultBranch !== baseBranch;

/**
 * The Feature branches whose warm caches a job may be given (bug 708), from its workspace: the
 * target branch it works from, as a story or a bug of a Feature run does, and the branch it is
 * checked out on when that is not the default branch, as a job on the Feature's pull request is.
 * None for a job of the default branch, or where the default branch is not known. A branch named
 * here that no warm-up filled a cache from has none, so naming a story's own branch gives nothing.
 */
export function cacheBranches(workspace: { baseBranch: string; defaultBranch?: string | null; branch: string | null }): string[] {
  if (workspace.defaultBranch === null || workspace.defaultBranch === undefined) {
    return [];
  }
  const branches = [workspace.baseBranch, ...(workspace.branch === null ? [] : [workspace.branch])].filter((branch) => branch !== workspace.defaultBranch);
  return [...new Set(branches)];
}

/**
 * The Feature branch the Feature's own jobs on its pull request into the default branch work on
 * (review, address, fix and release notes): their pull request's source, which they check out
 * while their target is the default branch. Null for every other job, a story's and a bug's of
 * the run (whose Feature branch is their target branch) and the run's catch-up among them. The
 * stage runner checks such a job out on it, and its fetch names it to the repo's warm-ups
 * (`PrepareOptions.featureBranch`), so that a Feature branch whose key files the last story
 * changed is warmed for the jobs on its pull request (bug 708).
 */
export function featurePullRequestBranch(part: { role: string; pullRequest?: { branch: string } } | null | undefined): string | null {
  return part?.role === 'pull-request' && part.pullRequest ? part.pullRequest.branch : null;
}
