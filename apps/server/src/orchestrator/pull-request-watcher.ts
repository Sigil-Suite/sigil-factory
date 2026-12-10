// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobRepository } from '../db/jobs.js';
import type { PullRequestRecords } from '../db/pull-requests.js';
import type { FactoryPullRequestRow, FeatureRunRow } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { factoryNameFrom, type FactoryName } from './notices.js';
import { Periodic } from './periodic.js';
import { RevisionConflictError, type PullRequestGateway, type PullRequestState, type WorkItemGateway, type WorkItemSnapshot } from './ports.js';
import {
  automaticAddressJob,
  automaticAddressQueuedComment,
  automaticFixJob,
  conflictClearedComment,
  conflictFoundComment,
  decideWatch,
  dueForCheck,
  isGone,
  namesOf,
  newWaitingVotes,
  voteNotAllowedComment,
  voteWithoutThreadsComment,
  type WatchFacts,
} from './pull-request-watch.js';
import { CONFLICT_TAG, hasTag } from './tags.js';
import { isRunning, tagsOnClaim, tagsOnConflict, tagsOnConflictCleared, tagsOnPullRequestFinished } from './transitions.js';

export interface PullRequestWatcherOptions {
  /** How often to look at the pull requests the factory opened, in milliseconds. */
  intervalMs: number;
  /** Whether the factory is switched on for the repo. A pull request in a repo that is off is left alone. */
  isWatched(project: string, repo: string): boolean | Promise<boolean>;
  /** The automatic address setting in force for a repo. */
  autoAddress(scope: { project: string; repo: string }): boolean | Promise<boolean>;
  /** The automatic conflict fix setting in force for a repo. */
  autoFixConflicts(scope: { project: string; repo: string }): boolean | Promise<boolean>;
  /** Whether this person may start jobs for the repo: the rule intake applies to whoever added a tag. */
  isAllowedUser(user: string, scope: { project: string; repo: string }): boolean | Promise<boolean>;
  /** What the deployment calls the factory, read for each comment posted. Without it, Sigil Factory. */
  factoryName?: FactoryName;
  /**
   * Whether a Feature run's implement is building the story: it queues the story's jobs itself,
   * so its pull request is busy while it does. Left out, no story is.
   */
  inFeatureRun?(project: string, workItemId: number): boolean | Promise<boolean>;
  /**
   * A Feature run's pull request from its Feature branch into the default branch, which the run
   * deals with (`FeatureReviewer`): completed or abandoned, the run closes or stops (in place of
   * the final tag); a conflict found with automatic conflict fixing on is fixed in the run; and
   * while it is open, the run looks for a bug set to Active. A Waiting for author vote starts
   * nothing on it: with `factory:auto`, address and fix follow the review of the whole Feature
   * (`FeatureReviewer.afterJob`), and without it a person asks for them. Left out, no pull
   * request is a Feature's.
   */
  featurePullRequests?: FeaturePullRequests;
}

/** What the watcher asks of the Feature runs about their pull requests into the default branch. */
export interface FeaturePullRequests {
  /** The run whose pull request this is, or null for any other pull request. */
  pullRequestFor(pullRequest: { project: string; repo: string; pullRequestId: number }): Promise<FeatureRunRow | null>;
  /** The pull request was completed or abandoned. */
  closed(run: FeatureRunRow, state: PullRequestState): Promise<void>;
  /** Queues the fix of a conflict as a job of the run; throws when it cannot. Returns the job's ID. */
  queueConflictFix(run: FeatureRunRow): Promise<string>;
  /** The pull request is open and nothing else was decided: the run looks at the Feature's children. */
  look(run: FeatureRunRow): Promise<void>;
}

export interface WatchResult {
  /** Pull requests that were read from Azure DevOps. */
  seen: number;
  /** Work items given a final tag. */
  tagged: number;
  /** Jobs queued by the watcher: address jobs after a vote, and fix jobs for a conflict. */
  queued: number;
  /** Votes that started nothing and were said so on the work item. */
  noted: number;
  /** Records settled because the pull request or its work item no longer exists. */
  gone: number;
  /** Conflicts with the target branch found and said so of on the work item. */
  conflicts: number;
  /** Conflicts found gone, whose tag was taken off. */
  cleared: number;
  /** Merges Azure DevOps was asked to work out again, since the target branch had moved on (bug 754). */
  restarted: number;
  /** Pull requests that could not be processed; details are in the log. */
  errors: number;
  finishedAt: number;
}

type Outcome = 'skipped' | 'nothing' | 'tagged' | 'queued' | 'noted' | 'gone' | 'conflict' | 'conflict-queued' | 'cleared' | 'restarted';

/**
 * Looks at every pull request the factory opened that is not finished yet, on a timer of
 * its own beside the poll for tagged work items. A pull request that was completed or
 * abandoned gives its work item the final tag; a reviewer's "Waiting for author" vote
 * queues an address job when automatic address is on. One that Azure DevOps finds in
 * conflict with the branch it targets tags its work item `factory:conflict` and says so once,
 * and queues a fix when automatic conflict fixing is on; the tag goes when it merges again.
 * One that Azure DevOps says no longer
 * exists, or whose work item no longer exists, is settled and not read again; any other
 * failed read is counted and tried again, less often after a few. What to do is decided in
 * `pull-request-watch.ts`; this class reads what that decision asks for and acts on it. A
 * failure with one pull request never stops the others.
 */
export class PullRequestWatcher {
  private readonly polls = new Periodic(() => this.poll());
  private last: WatchResult | null = null;
  /** The heads of target branches read during the current poll, by project, repo and branch. */
  private readonly heads = new Map<string, Promise<string | null>>();

  constructor(
    private readonly records: Pick<PullRequestRecords, 'watched' | 'isLatestForWorkItem' | 'saveLook' | 'noteFailure' | 'forgetVotes'>,
    private readonly jobs: Pick<JobRepository, 'hasActiveJob' | 'create'>,
    private readonly workItems: Pick<WorkItemGateway, 'getWorkItem' | 'setTags' | 'addComment'>,
    private readonly pullRequests: Pick<PullRequestGateway, 'getState' | 'listOpenThreads' | 'listConflicts' | 'restartMerge' | 'branchHead'>,
    private readonly options: PullRequestWatcherOptions,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  /** The outcome of the most recent completed poll. */
  get lastResult(): WatchResult | null {
    return this.last;
  }

  start(): void {
    this.polls.start(this.options.intervalMs);
  }

  /** Stops polling and waits for a poll that is under way. */
  async stop(): Promise<void> {
    await this.polls.stop();
  }

  /** Runs one poll. If one is already running, returns that poll instead of starting another. */
  pollOnce(): Promise<WatchResult> {
    return this.polls.run();
  }

  private async poll(): Promise<WatchResult> {
    const result: WatchResult = { seen: 0, tagged: 0, queued: 0, noted: 0, gone: 0, conflicts: 0, cleared: 0, restarted: 0, errors: 0, finishedAt: 0 };
    // The heads of the target branches, read once a poll whichever of their pull requests asks.
    this.heads.clear();
    let records: FactoryPullRequestRow[] = [];
    try {
      records = await this.records.watched();
    } catch (error) {
      result.errors += 1;
      this.logger.error({ err: error }, "could not read the record of the factory's pull requests");
    }
    for (const record of records) {
      try {
        const outcome = await this.look(record);
        if (outcome !== 'skipped') {
          result.seen += 1;
        }
        if (outcome === 'tagged') {
          result.tagged += 1;
        } else if (outcome === 'queued') {
          result.queued += 1;
        } else if (outcome === 'noted') {
          result.noted += 1;
        } else if (outcome === 'gone') {
          result.gone += 1;
        } else if (outcome === 'conflict' || outcome === 'conflict-queued') {
          result.conflicts += 1;
          result.queued += outcome === 'conflict-queued' ? 1 : 0;
        } else if (outcome === 'restarted') {
          result.restarted += 1;
        } else if (outcome === 'cleared') {
          result.cleared += 1;
        }
      } catch (error) {
        result.errors += 1;
        this.logger.warn({ err: error, project: record.project, repo: record.repo, pullRequestId: record.pullRequestId, failures: record.failures + 1 }, 'could not look at the pull request');
        // Counted, so that a pull request that stays unreadable is read less often.
        await this.records.noteFailure(record).catch((failure: unknown) => this.logger.error({ err: failure }, 'could not record the failed read of the pull request'));
      }
    }
    result.finishedAt = this.now();
    this.last = result;
    this.logger.debug({ ...result }, 'pull request poll finished');
    return result;
  }

  /** Reads one recorded pull request, decides what that means, and does it. */
  private async look(record: FactoryPullRequestRow): Promise<Outcome> {
    const { project, repo, pullRequestId, workItemId } = record;
    const key = { project, repo, pullRequestId };
    const scope = { project, repo };
    const log = this.logger.child({ project, repo, pullRequestId, workItemId });

    if (!(await this.options.isWatched(project, repo))) {
      if (record.votes !== null) {
        await this.records.forgetVotes(key);
      }
      return 'skipped';
    }
    if (!dueForCheck(record, this.now())) {
      return 'skipped';
    }

    // A pull request Azure DevOps does not have is a fact for the decision; any other failed read fails the look.
    const state = await this.pullRequests.getState(key).catch((error: unknown) => {
      if (isGone(error)) {
        return null;
      }
      throw error;
    });
    const facts: WatchFacts = { previousVotes: record.votes, state, previousConflict: record.conflict };
    // The Feature's pull request into the default branch is its run's: see `featurePullRequests`.
    const featureRun = state && this.options.featurePullRequests ? await this.options.featurePullRequests.pullRequestFor(key) : null;
    // The work item as it was read to see whether it is busy; its revision guards the tag change.
    let workItem: WorkItemSnapshot | null = null;
    let decision = decideWatch(facts);
    while (decision.action === 'need') {
      switch (decision.fact) {
        case 'superseded':
          facts.superseded = !(await this.records.isLatestForWorkItem(record));
          break;
        case 'setting':
          // A vote on a Feature's pull request starts nothing: under factory:auto its review starts address (`FeatureReviewer.afterJob`); otherwise a person's tag does.
          facts.autoAddress = featureRun ? false : await this.options.autoAddress(scope);
          break;
        case 'allowed': {
          const allowed: Record<string, boolean> = {};
          for (const reviewer of newWaitingVotes(record.votes, state?.reviewers ?? [])) {
            allowed[reviewer.id] = reviewer.uniqueName.length > 0 && (await this.options.isAllowedUser(reviewer.uniqueName, scope));
          }
          facts.allowed = allowed;
          break;
        }
        case 'busy':
          if ((await this.jobs.hasActiveJob(project, workItemId)) || (await this.options.inFeatureRun?.(project, workItemId))) {
            facts.busy = true;
          } else {
            try {
              workItem = await this.workItems.getWorkItem(project, workItemId);
              facts.busy = isRunning(workItem.tags);
            } catch (error) {
              if (!isGone(error)) {
                throw error;
              }
              facts.gone = 'work-item';
            }
          }
          break;
        case 'threads':
          facts.openThreads = (await this.pullRequests.listOpenThreads(key)).length;
          break;
        case 'conflicts':
          // The files are said when they can be read; the conflict is said all the same when they cannot.
          facts.conflictFiles = await this.pullRequests.listConflicts(key).catch((error: unknown) => {
            log.warn({ err: error }, 'could not read the files the pull request conflicts in; the comment says so without them');
            return null;
          });
          break;
        case 'fix-setting':
          facts.autoFixConflicts = await this.options.autoFixConflicts(scope);
          break;
        case 'target-head': {
          // Read once a poll for every pull request into the branch; one that cannot be read restarts nothing.
          const branch = state!.targetBranch;
          const cacheKey = `${project}\n${repo}\n${branch}`;
          if (!this.heads.has(cacheKey)) {
            this.heads.set(
              cacheKey,
              this.pullRequests.branchHead({ project, repo, branch }).catch((error: unknown) => {
                log.warn({ err: error, targetBranch: branch }, 'could not read the head of the target branch; the merge is not worked out again on this poll');
                return null;
              }),
            );
          }
          facts.targetHead = await this.heads.get(cacheKey)!;
          break;
        }
      }
      decision = decideWatch(facts);
    }

    // What the record says of the status stays when the pull request itself could not be found.
    const status = state?.status ?? record.status;
    /** Stores the look without what was decided, so that the next poll decides it again. */
    const leaveForNextPoll = () => this.records.saveLook(key, { status, votes: record.votes, settled: false });

    switch (decision.action) {
      case 'gone':
        // Said once: the record is settled here, so no later poll comes back to it.
        await this.records.saveLook(key, { status, votes: record.votes, settled: true });
        log.info({ gone: decision.what }, decision.what === 'work-item' ? 'the work item of the pull request no longer exists in Azure DevOps; the pull request is no longer watched' : 'the pull request no longer exists in Azure DevOps; it is no longer watched');
        return 'gone';

      case 'nothing':
        await this.records.saveLook(key, { status, votes: decision.votes, settled: decision.settled });
        if (featureRun && state?.status === 'active') {
          await this.options.featurePullRequests!.look(featureRun).catch((error: unknown) => log.error({ err: error }, "could not look at the Feature's children while its pull request is open"));
        }
        return 'nothing';

      case 'tag': {
        if (featureRun) {
          // The run closes the Feature, its stories and its bugs, or stops, and gives the Feature its final tag.
          await this.options.featurePullRequests!.closed(featureRun, state!);
          await this.records.saveLook(key, { status, votes: decision.votes, settled: true, conflict: null });
          log.info({ status }, "the Feature's pull request into the default branch is finished; its run dealt with it");
          return 'tagged';
        }
        const item = known(workItem);
        try {
          await this.workItems.setTags(project, workItemId, item.rev, tagsOnPullRequestFinished(item.tags, decision.tag));
        } catch (error) {
          if (error instanceof RevisionConflictError) {
            // Someone edited the item between the read and the change; the next poll tries again.
            await leaveForNextPoll();
            return 'nothing';
          }
          throw error;
        }
        await this.records.saveLook(key, { status, votes: decision.votes, settled: true, conflict: null });
        log.info({ tag: decision.tag }, 'pull request finished; the work item has its final tag');
        return 'tagged';
      }

      case 'conflict': {
        const item = known(workItem);
        const tagged = tagsOnConflict(item.tags);
        let claimed: WorkItemSnapshot;
        try {
          claimed = await this.workItems.setTags(project, workItemId, item.rev, decision.queueFix ? tagsOnClaim(tagged, 'fix') : tagged);
        } catch (error) {
          if (error instanceof RevisionConflictError) {
            await leaveForNextPoll();
            return 'nothing';
          }
          throw error;
        }
        let jobId: string | null = null;
        if (decision.queueFix) {
          try {
            jobId = featureRun ? await this.options.featurePullRequests!.queueConflictFix(featureRun) : (await this.jobs.create(automaticFixJob(record, item, this.now()))).id;
          } catch (error) {
            // The item says `factory:fixing` and no job stands behind it: give it its tags back, and try again next time.
            await this.workItems.setTags(project, workItemId, claimed.rev, item.tags).catch((failure: unknown) => log.error({ err: failure }, 'could not release the work item after the fix job could not be queued'));
            await leaveForNextPoll();
            throw error;
          }
        }
        // Remembered before the comment, so that a comment that cannot be posted is not tried again on every poll.
        await this.records.saveLook(key, { status, votes: decision.votes, settled: false, conflict: decision.conflict });
        log.info({ jobId, files: decision.files, sourceCommit: decision.conflict.sourceCommit }, decision.queueFix ? 'the pull request conflicts with its target branch; a fix job is queued' : 'the pull request conflicts with its target branch; the work item is tagged');
        const name = await this.name(log);
        const comment = conflictFoundComment(name, { pullRequestId, targetBranch: state!.targetBranch, branch: record.branch, files: decision.files, queued: decision.queueFix });
        await this.workItems.addComment(project, workItemId, comment).catch((error: unknown) => log.error({ err: error }, 'could not post the comment about the conflict'));
        return decision.queueFix ? 'conflict-queued' : 'conflict';
      }

      case 'restart-merge':
        // Remembered as any look is: the next poll reads what Azure DevOps works out, and acts on it as on any merge status.
        await this.records.saveLook(key, { status, votes: decision.votes, settled: false });
        try {
          await this.pullRequests.restartMerge(key);
        } catch (error) {
          log.warn({ err: error }, 'could not ask Azure DevOps to work the merge out again; the next poll tries again');
          return 'nothing';
        }
        log.info({ targetBranch: state!.targetBranch, mergedWith: state!.targetCommit, targetHead: facts.targetHead }, 'the target branch has moved on since Azure DevOps last worked out the merge; it was asked to work it out again');
        if (featureRun) {
          await this.options.featurePullRequests!.look(featureRun).catch((error: unknown) => log.error({ err: error }, "could not look at the Feature's children while its pull request is open"));
        }
        return 'restarted';

      case 'conflict-cleared': {
        const item = known(workItem);
        // A fix that merged the target branch in has taken the tag off already, and said so in its own comment.
        const tagged = hasTag(item.tags, CONFLICT_TAG);
        if (tagged) {
          try {
            await this.workItems.setTags(project, workItemId, item.rev, tagsOnConflictCleared(item.tags));
          } catch (error) {
            if (error instanceof RevisionConflictError) {
              await leaveForNextPoll();
              return 'nothing';
            }
            throw error;
          }
        }
        await this.records.saveLook(key, { status, votes: decision.votes, settled: false, conflict: null });
        log.info({ tagged }, 'the pull request merges again; the conflict is forgotten');
        if (tagged) {
          await this.workItems.addComment(project, workItemId, conflictClearedComment(pullRequestId, state!.targetBranch)).catch((error: unknown) => log.error({ err: error }, 'could not post the comment about the conflict'));
        }
        return 'cleared';
      }

      case 'note': {
        // Remembered first, so that a comment that cannot be posted is not tried again on every poll.
        await this.records.saveLook(key, { status, votes: decision.votes, settled: false });
        log.warn({ reason: decision.reason, voters: namesOf(decision.voters) }, 'a Waiting for author vote did not start an address job');
        const name = await this.name(log);
        const comment = decision.reason === 'not-allowed' ? voteNotAllowedComment(name, decision.voters, pullRequestId) : voteWithoutThreadsComment(name, decision.voters, pullRequestId);
        await this.workItems.addComment(project, workItemId, comment).catch((error: unknown) => log.error({ err: error }, 'could not post the comment about the vote'));
        return 'noted';
      }

      case 'queue-address': {
        const item = known(workItem);
        let claimed: WorkItemSnapshot;
        try {
          claimed = await this.workItems.setTags(project, workItemId, item.rev, tagsOnClaim(item.tags, 'address'));
        } catch (error) {
          if (error instanceof RevisionConflictError) {
            await leaveForNextPoll();
            return 'nothing';
          }
          throw error;
        }
        let jobId: string;
        try {
          jobId = (await this.jobs.create(automaticAddressJob(record, item, decision.voters, this.now()))).id;
        } catch (error) {
          // The item says `factory:addressing` and no job stands behind it: give it its tags back, and try again next time.
          await this.workItems.setTags(project, workItemId, claimed.rev, item.tags).catch((failure: unknown) => log.error({ err: failure }, 'could not release the work item after the address job could not be queued'));
          await leaveForNextPoll();
          throw error;
        }
        await this.records.saveLook(key, { status, votes: decision.votes, settled: false });
        log.info({ jobId, voters: namesOf(decision.voters) }, 'address job queued after a Waiting for author vote');
        const name = await this.name(log);
        await this.workItems
          .addComment(project, workItemId, automaticAddressQueuedComment(name, decision.voters, pullRequestId))
          .catch((error: unknown) => log.error({ err: error }, 'could not post the comment about the address job'));
        return 'queued';
      }
    }
  }

  private name(log: Logger): Promise<string> {
    return factoryNameFrom(this.options.factoryName, (error) => log.warn({ err: error }, "could not read the factory's name; using the default"));
  }
}

/** The work item a decision acts on. It was read when the decision asked whether the item is busy. */
function known(workItem: WorkItemSnapshot | null): WorkItemSnapshot {
  if (!workItem) {
    throw new Error('The work item was not read before its tags were to change');
  }
  return workItem;
}
