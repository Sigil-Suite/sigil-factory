// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunRow } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { literalText } from '../stages/feedback.js';
import { childKind, featureTags, repoKey, type FeaturePhase, type FeatureRunState } from './feature-runs.js';
import { stageFailedComment } from './notices.js';
import type { WorkItemGateway } from './ports.js';
import { TRIGGER_TAGS } from './tags.js';

/**
 * A Feature run's branch (FR-05): the branch the run's stories and bugs are built on, in place
 * of the repo's default branch, so that the whole Feature goes into the default branch as one
 * pull request. Here are its name, which jobs work from it, what the factory says of it, and
 * what happens when the remote has lost it. Nothing here imports the database or git:
 * `FeatureBranches` reads and writes through what it is handed.
 *
 * A job works from the Feature branch when its work item is a story or a bug whose parent
 * Feature has a run in implement or a later phase, in the job's repo. It checks the branch out,
 * starts its own branch (`factory/wi-{id}`) from it and opens its pull request into it
 * (`workspace/target-branch.ts`, `WorkspaceManager.prepare`). Every other job follows the
 * default branch, and so do the warm cache and the build output of every job.
 */

/** The phases in which a run has a Feature branch: implement, where its stories are built on it, and every phase after. */
export const FEATURE_BRANCH_PHASES: readonly FeaturePhase[] = ['implement', 'review', 'address', 'fix', 'release-notes'];

/** Whether a run in this phase has a Feature branch. Refine and plan come before there is anything to build on. */
export const hasFeatureBranch = (phase: FeaturePhase): boolean => FEATURE_BRANCH_PHASES.includes(phase);

/** How many characters of the Feature's title a Feature branch's name takes: short enough for a ref on any file system, long enough to tell Features apart. */
export const FEATURE_BRANCH_TITLE_CHARS = 50;

/** What a title loses on its way into a branch's name without leaving a hyphen: the characters git keeps for itself in a ref, and apostrophes. */
const DROPPED = '~^:?*[\\\'\u2018\u2019';
const isControl = (char: string) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f;

/**
 * The name of a Feature's branch, from its ID and its title alone: `feature/{id}-{title}`, the
 * title in lower case with a hyphen between its words, cut to `FEATURE_BRANCH_TITLE_CHARS` at
 * the end of a word where it has one. Letters and digits of any script are kept. What git
 * refuses in a branch (`~ ^ : ? * [ \` and control characters) and apostrophes are dropped, and
 * everything else between words, spaces, punctuation, `/` and `.` among it, is one hyphen. A
 * title with no letter or digit gives `feature/{id}`. The result is always a name git takes
 * (`branchNameProblem` in `workspace/target-branch.ts`).
 */
export function featureBranchName(id: number, title: string): string {
  const kept = [...title.normalize('NFKC').toLowerCase()].filter((char) => !isControl(char) && !DROPPED.includes(char)).join('');
  const words = [...kept.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-/, '').replace(/-$/, '')];
  const cut = words.slice(0, FEATURE_BRANCH_TITLE_CHARS).join('');
  // A cut inside a word goes back to the end of the word before it, when there is one.
  const inWord = words.length > FEATURE_BRANCH_TITLE_CHARS && words[FEATURE_BRANCH_TITLE_CHARS] !== '-' && cut.includes('-');
  const slug = (inWord ? cut.slice(0, cut.lastIndexOf('-')) : cut).replace(/-$/, '');
  return slug.length > 0 ? `feature/${id}-${slug}` : `feature/${id}`;
}

/** The Feature branch a job works from, with what the factory says and records of it. */
export interface JobFeatureBranch {
  /** The Feature's run. */
  runId: string;
  project: string;
  featureId: number;
  featureTitle: string;
  /** The phase the run is in, and where it stands. */
  phase: FeaturePhase;
  state: FeatureRunState;
  /** The branch's name, without `refs/heads/`. */
  branch: string;
  /**
   * True once the factory has created the branch or found it on the remote. Until then a remote
   * without it is given it, from the default branch; after that a remote without it has lost it,
   * and the run stops.
   */
  seen: boolean;
  /** False when the run's record has no branch yet: `branch` was worked out now, and is to be stored. */
  stored: boolean;
}

/** What of a run says which branch its jobs work from. */
export type RunBranch = Pick<FeatureRunRow, 'id' | 'project' | 'featureId' | 'featureTitle' | 'repo' | 'phase' | 'state' | 'branch' | 'branchSeenAt'>;

/**
 * The Feature branch a job works from, or null for the default branch. `run` is the run of the
 * work item's parent, when the parent is a Feature with one. The job works from its branch when
 * the run is in implement or a later phase and not finished (a finished run's branch has been
 * merged, and usually deleted), the work item is one of the run's own, a story or a bug, and the
 * job's repo is the run's one repo. A run stopped on a failure still owns its branch: a job
 * started by hand meanwhile must not go into the default branch.
 */
export function jobFeatureBranch(run: RunBranch | undefined, job: { repo: string; workItemType: string }): JobFeatureBranch | null {
  if (run === undefined || !hasFeatureBranch(run.phase) || run.state === 'finished') {
    return null;
  }
  if (childKind(job.workItemType) === null || repoKey(job.repo) !== repoKey(run.repo)) {
    return null;
  }
  return {
    runId: run.id,
    project: run.project,
    featureId: run.featureId,
    featureTitle: run.featureTitle,
    phase: run.phase,
    state: run.state,
    branch: run.branch ?? featureBranchName(run.featureId, run.featureTitle),
    seen: run.branchSeenAt !== null,
    stored: run.branch !== null,
  };
}

/** What the job's comment on the work item says of the Feature branch, at the end of its body. `#{id}` is shown as a link to the Feature. */
export const featureBranchNote = (branch: string, featureId: number, defaultBranch: string) =>
  `This job worked from the branch \`${branch}\`, the Feature branch of Feature #${featureId}, in place of the default branch \`${defaultBranch}\`.`;

/**
 * Why a job fails when the remote has lost its Feature branch, naming the Feature and the
 * branch, and how the run is carried on. The factory never falls back to the default branch:
 * the stories merged so far are on the Feature branch, and the default branch has none of them.
 */
export function missingFeatureBranchMessage(feature: Pick<JobFeatureBranch, 'featureId' | 'featureTitle' | 'branch' | 'phase'>): string {
  return [
    `the Feature branch \`${feature.branch}\` of Feature #${feature.featureId} (${literalText(feature.featureTitle)}) is not in the remote any more; it may have been deleted.`,
    "The Feature's run is stopped: the factory does not fall back to the default branch, and does not make the branch again, because the stories merged into it would be missing.",
    `Restore the branch in Azure Repos, or push a branch of that name, then add the \`${TRIGGER_TAGS[feature.phase]}\` tag to the Feature again.`,
  ].join(' ');
}

/**
 * Why a job fails when the Feature branch cannot be made because another branch stands where it
 * would go (`BranchInTheWayError`): git cannot have `feature` and `feature/12-export` at once. No
 * retry mends it: a person renames or deletes the branch in the way.
 */
export function blockedFeatureBranchMessage(feature: Pick<JobFeatureBranch, 'featureId' | 'featureTitle' | 'branch' | 'phase'>, inTheWay: string): string {
  return [
    `the Feature branch \`${feature.branch}\` of Feature #${feature.featureId} (${literalText(feature.featureTitle)}) cannot be made, because the branch \`${inTheWay}\` is in the way: git cannot have a branch and a folder of branches of one name.`,
    "The Feature's run is stopped.",
    `Rename or delete \`${inTheWay}\` in Azure Repos, then add the \`${TRIGGER_TAGS[feature.phase]}\` tag to the Feature again.`,
  ].join(' ');
}

/** What the Feature is told when its run stops because its branch cannot be made: the job that found it so, then the same account. */
export const featureBranchBlockedComment = (name: string, feature: Pick<JobFeatureBranch, 'featureId' | 'featureTitle' | 'branch' | 'phase'>, inTheWay: string, job: { workItemId: number; stage: string }) =>
  stageFailedComment(
    name,
    feature.phase,
    `The ${job.stage} job on #${job.workItemId} could not start: ${blockedFeatureBranchMessage(feature, inTheWay)}`,
    TRIGGER_TAGS[feature.phase],
  );

/** What the Feature is told when its run stops for want of its branch: the job that found it missing, then the same account. */
export const featureBranchMissingComment = (name: string, feature: Pick<JobFeatureBranch, 'featureId' | 'featureTitle' | 'branch' | 'phase'>, job: { workItemId: number; stage: string }) =>
  stageFailedComment(
    name,
    feature.phase,
    `The ${job.stage} job on #${job.workItemId} could not start: ${missingFeatureBranchMessage(feature)}`,
    TRIGGER_TAGS[feature.phase],
  );

/** The record of the Feature runs, as `FeatureBranches` reads and writes it (`db/feature-runs.ts`). */
export interface FeatureBranchStore {
  find(project: string, featureId: number): Promise<RunBranch | undefined>;
  /** Stores the branch's name for a run that has none, and gives back the name the run has: its own when another job stored one first. */
  ensureBranch(id: string, branch: string): Promise<string>;
  /** Records that the remote has the branch, the first time only. */
  markBranchSeen(id: string): Promise<void>;
  setState(id: string, state: FeatureRunState): Promise<void>;
}

/**
 * Finds the Feature branch of a job and keeps the run's record of it. The stage runner asks
 * once for each job, with the parent the work item's context already carries, so that no call
 * to Azure DevOps is made for it.
 */
export class FeatureBranches {
  constructor(
    private readonly runs: FeatureBranchStore,
    private readonly gateway: Pick<WorkItemGateway, 'getWorkItem' | 'setTags' | 'addComment'>,
    private readonly logger: Logger,
    /** Tells the Feature's owner that the run stopped, and why (`Notifier.notifyFeatureRun`). Its failure is logged. */
    private readonly notifyStopped?: (stopped: { project: string; featureId: number; phase: FeaturePhase; reason: string }) => Promise<void>,
  ) {}

  /**
   * The Feature branch the job works from, or null when it follows the default branch.
   * `parentId` is the work item's parent, whatever its type: only a Feature has a run. A branch
   * that was worked out now is stored with the run first, so that every job of the run is given
   * the same name whatever becomes of the Feature's title.
   */
  async forJob(job: { project: string; repo: string }, workItem: { type: string }, parentId: number | null): Promise<JobFeatureBranch | null> {
    if (parentId === null) {
      return null;
    }
    const found = jobFeatureBranch(await this.runs.find(job.project, parentId), { repo: job.repo, workItemType: workItem.type });
    if (found === null || found.stored) {
      return found;
    }
    return { ...found, branch: await this.runs.ensureBranch(found.runId, found.branch), stored: true };
  }

  /** The remote has the branch: the factory created it, or found it there. From now on a remote without it has lost it. */
  async seen(feature: JobFeatureBranch): Promise<void> {
    if (!feature.seen) {
      await this.runs.markBranchSeen(feature.runId);
    }
  }

  /**
   * The remote has lost the branch: the run is stopped, and the Feature tagged and told, as when
   * a phase could not be started. A run that is stopped already is left as it is, so that each
   * job that fails for the same reason does not comment again. Nothing here throws: the job
   * fails with the same account whatever becomes of the Feature's tags.
   */
  async missing(feature: JobFeatureBranch, job: { workItemId: number; stage: string }, name: string): Promise<void> {
    await this.stop(feature, featureBranchMissingComment(name, feature, job), `its Feature branch ${feature.branch} is not in the repo any more`, {
      log: "the Feature branch is not in the remote any more; the Feature's run is stopped",
      jobWorkItemId: job.workItemId,
    });
  }

  /** The branch cannot be made, because `inTheWay` stands where it would go: the run is stopped once, as for a branch that is missing. */
  async blocked(feature: JobFeatureBranch, inTheWay: string, job: { workItemId: number; stage: string }, name: string): Promise<void> {
    await this.stop(feature, featureBranchBlockedComment(name, feature, inTheWay, job), `its Feature branch ${feature.branch} cannot be made, because the branch ${inTheWay} is in the way`, {
      log: "the Feature branch cannot be made, because another branch is in the way; the Feature's run is stopped",
      jobWorkItemId: job.workItemId,
    });
  }

  private async stop(feature: JobFeatureBranch, comment: string, reason: string, said: { log: string; jobWorkItemId: number }): Promise<void> {
    if (feature.state === 'stopped') {
      return;
    }
    const { project, featureId: id } = feature;
    this.logger.error({ runId: feature.runId, workItemId: id, branch: feature.branch, jobWorkItemId: said.jobWorkItemId }, said.log);
    try {
      await this.runs.setState(feature.runId, 'stopped');
      const current = await this.gateway.getWorkItem(project, id);
      await this.gateway.setTags(project, id, current.rev, featureTags(current.tags, feature.phase, 'stopped'));
      await this.gateway.addComment(project, id, comment);
    } catch (error) {
      this.logger.error({ err: error, runId: feature.runId, workItemId: id }, 'could not mark the Feature run as stopped for want of its branch');
    }
    await this.notifyStopped?.({ project, featureId: id, phase: feature.phase, reason }).catch((error: unknown) =>
      this.logger.warn({ err: error, workItemId: id }, 'could not notify the owner of the Feature that its run stopped'),
    );
  }
}
