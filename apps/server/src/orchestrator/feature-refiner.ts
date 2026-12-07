// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { workItemsQueryUrl } from '../ado/addresses.js';
import type { FeatureProposalRepository } from '../db/feature-proposals.js';
import type { FeatureRunRepository } from '../db/feature-runs.js';
import type { JobRepository } from '../db/jobs.js';
import type { FeatureProposalRow, FeatureRunRow, JobRow } from '../db/schema.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { MAX_SCANNED_COMMENTS } from '../stages/feedback.js';
import type { FeaturePhaseHandler, FeaturePhaseStart } from './feature-phases.js';
import { decideProposal, featureRefineComment, PROPOSAL_SKIP_REASONS, proposalsAppliedComment, refineCountNote, refinedStories, summarizeRefine, type ProposalSkip, type ProposalsApplied } from './feature-refine.js';
import { commentBody, featureTagsAfter, type RefineChanged } from './feature-auto.js';
import type { FeaturePhaseJob, FeatureRunChild } from './feature-runs.js';
import { factoryNameFrom, type FactoryName } from './notices.js';
import { AUTO_TAG, hasTag } from './tags.js';
import {
  RevisionConflictError,
  type ChildWorkItemSource,
  type FeatureJobEnd,
  type FeatureRunJobs,
  type FeatureRunPart,
  type FeatureStory,
  type FinishedAfter,
  type PlanItemGateway,
  type StoryTextGateway,
  type WorkItemContextSource,
  type WorkItemGateway,
} from './ports.js';

export interface FeatureRefinerDependencies {
  /** The Feature and its stories in Azure DevOps: their tags and comments, the stories' text and history. */
  workItems: Pick<WorkItemGateway, 'getWorkItem' | 'setTags' | 'addComment'> & ChildWorkItemSource & Pick<PlanItemGateway, 'changes'> & Pick<WorkItemContextSource, 'listComments'> & StoryTextGateway;
  jobs: Pick<JobRepository, 'create' | 'get' | 'finish' | 'forFeatureRun' | 'hasActiveFeatureRunJob' | 'markReportedToFeatureRun' | 'recordResultComment'>;
  runs: Pick<FeatureRunRepository, 'get' | 'find' | 'setPhaseJobs' | 'endPhase'>;
  proposals: Pick<FeatureProposalRepository, 'propose' | 'withdraw' | 'pending' | 'decide' | 'forRun'>;
  /** The organization's address, which the link to the query of the stories with proposals starts from. */
  organizationUrl: string;
  /** What the deployment calls the factory, read for each comment. Without it, Sigil Factory. */
  factoryName?: FactoryName;
  /**
   * Told that the Feature's refine has ended, with the Feature's own job, as the worker tells
   * of any finished job (`WorkerOptions.onFinished`): the Feature's owner is notified of a
   * result to look at. Its failure is logged.
   */
  notify?: (job: JobRow | undefined, after: FinishedAfter) => void | Promise<void>;
  logger: Logger;
  now?: () => number;
}

const TAG_UPDATE_ATTEMPTS = 3;
const WRITE_ATTEMPTS = 3;

/**
 * Refine on a Feature (`factory:refine`): one refine job for the Feature, which checks how it
 * is broken down into stories, and one for each story still to be built, which refines that
 * story as the refine stage does and is told what else the Feature holds. What to decide and
 * say is in `feature-refine.ts`; this class does the reading and the writing around it.
 *
 * - `start` is the phase's handler (`feature-phases.ts`): it queues the jobs, each marked with
 *   the run (`jobs.feature_run_id`), and records them on the run once all are queued.
 * - `partOf` tells the stage runner what a job of the run is given beyond its work item.
 * - `jobEnded` is told by the worker how each job ended, in place of the comment and the tags
 *   a job outside a run gets. A story's result is posted on the story, and what it proposes is
 *   kept (`feature_proposals`); a story that needs nothing gets no comment, and a story's tags
 *   are never touched. The Feature's own result is kept until the phase ends.
 * - The phase ends when its last job has (`settle`): the run moves on in one statement, so it
 *   ends once, and then the Feature gets its one comment, its tags, and its owner the notice.
 * - `standsBehind` answers the stuck-tag repair, which knows a Feature's running tag only by
 *   the Feature's own job: the run stands behind the tag while any of its jobs is going.
 * - `applyProposals` writes the pending proposals to their stories when plan starts on the
 *   Feature, leaving alone each story a person edited or commented on since.
 */
export class FeatureRefiner implements FeatureRunJobs {
  private readonly now: () => number;

  constructor(private readonly deps: FeatureRefinerDependencies) {
    this.now = deps.now ?? Date.now;
  }

  /** The phase's handler, to plug in (`featurePhaseHandlers`). */
  readonly handler: FeaturePhaseHandler = (start) => this.start(start);

  /**
   * Queues the phase's jobs: the Feature's own first, then one for each story still to be
   * built, in the run's repo and in the name of whoever asked. The run records them once all
   * are queued, and only then can the phase end. When one cannot be queued, those that were
   * are cancelled while they still wait, and the error goes to intake, which stops the run.
   */
  async start(start: FeaturePhaseStart): Promise<void> {
    const { run } = start;
    const common = { project: run.project, repo: run.repo, stage: 'refine' as const, triggeredBy: start.startedBy, triggerTag: start.triggerTag, triggeredAt: this.now(), featureRunId: run.id };
    const queued: FeaturePhaseJob[] = [];
    try {
      const own = await this.deps.jobs.create({ ...common, workItemId: run.featureId, workItemTitle: start.feature.title, workItemType: start.feature.type });
      queued.push({ workItemId: run.featureId, jobId: own.id });
      for (const story of refinedStories(start.children)) {
        const job = await this.deps.jobs.create({ ...common, workItemId: story.id, workItemTitle: story.title, workItemType: story.type });
        queued.push({ workItemId: story.id, jobId: job.id });
      }
      await this.deps.runs.setPhaseJobs(run.id, queued);
    } catch (error) {
      for (const { jobId } of queued) {
        await this.cancelQueued(jobId).catch((cancelError: unknown) => this.deps.logger.error({ err: cancelError, jobId, runId: run.id }, 'could not cancel a job of a refine that could not be started'));
      }
      throw error;
    }
    this.deps.logger.info({ runId: run.id, workItemId: run.featureId, jobs: queued.length }, "the Feature's refine is queued");
    // A job that ended while the others were being queued found no list to end the phase by.
    await this.settle(run.id);
  }

  private async cancelQueued(jobId: string): Promise<void> {
    if ((await this.deps.jobs.get(jobId))?.status === 'queued') {
      await this.deps.jobs.finish(jobId, { status: 'cancelled', error: "The Feature's refine could not be started." });
    }
  }

  /**
   * What a job of a run is given beyond its work item, or null for a job whose run is not on
   * record. The Feature's own job gets every child the run knows, the stories still to be
   * built with their text as it is now; a story's job gets the other children's titles.
   */
  async partOf(job: Pick<JobRow, 'featureRunId' | 'workItemId'>): Promise<FeatureRunPart | null> {
    const run = job.featureRunId === null ? undefined : await this.deps.runs.get(job.featureRunId);
    if (!run) {
      return null;
    }
    const titled = (child: FeatureRunChild): FeatureStory => ({ id: child.id, type: child.type, state: child.state, title: child.title });
    if (job.workItemId !== run.featureId) {
      return { role: 'story', featureId: run.featureId, stories: run.children.filter((child) => child.id !== job.workItemId).map(titled) };
    }
    const family = await this.deps.workItems.withChildren(run.project, run.featureId);
    const read = new Map(family.children.map((child) => [child.id, child]));
    const refined = new Set(refinedStories(run.children).map((child) => child.id));
    return {
      role: 'feature',
      featureId: run.featureId,
      stories: run.children.map((child) => (refined.has(child.id) ? { ...titled(child), description: read.get(child.id)?.description ?? '', acceptanceCriteria: read.get(child.id)?.acceptanceCriteria ?? '' } : titled(child))),
    };
  }

  /** Nothing here throws: the job's own record is already stored, and what could not be said is logged. */
  async jobEnded(job: JobRow, end: FeatureJobEnd): Promise<void> {
    const log = this.deps.logger.child({ jobId: job.id, runId: job.featureRunId, workItemId: job.workItemId });
    try {
      const run = job.featureRunId === null ? undefined : await this.deps.runs.get(job.featureRunId);
      if (!run) {
        log.error("a job of a Feature run ended, and the run is not on record; nothing is said on its work item");
        return;
      }
      try {
        if (job.workItemId === run.featureId) {
          // The Feature gets one comment, when the phase ends: until then what its own job says is kept with the job.
          if (end.comment !== null) {
            await this.deps.jobs.recordResultComment(job.id, end.comment);
          }
        } else if (end.status === 'succeeded') {
          await this.storyRefined(run, job, end, log);
        }
        // A story whose job failed or was cancelled is not commented on: the Feature's comment names it.
      } catch (error) {
        log.error({ err: error }, "could not keep what a Feature run's job came to; the phase ends without it");
      }
      // Only now is the job over for the run: its status said so before its comment was posted.
      await this.deps.jobs.markReportedToFeatureRun(job.id);
      await this.settle(run.id);
    } catch (error) {
      log.error({ err: error }, "could not deal with the end of a Feature run's job");
    }
  }

  /** A story's result: its comment on the story, if it has one, and its proposal kept, in place of any the run had for it. */
  private async storyRefined(run: FeatureRunRow, job: JobRow, end: Extract<FeatureJobEnd, { status: 'succeeded' }>, log: Logger): Promise<void> {
    let posted = false;
    if (end.comment !== null) {
      try {
        await this.deps.workItems.addComment(job.project, job.workItemId, end.comment);
        posted = true;
        await this.deps.jobs.recordResultComment(job.id, end.comment).catch((error: unknown) => log.warn({ err: error }, 'could not store the posted comment with the job'));
      } catch (error) {
        log.error({ err: error }, "could not post the story's refinement; its proposal is not kept");
      }
    }
    // A proposal nobody could read on the story is not one to write to it.
    if (end.proposal !== null && posted) {
      await this.deps.proposals.propose({ runId: run.id, project: job.project, storyId: job.workItemId, jobId: job.id, description: end.proposal.description, acceptanceCriteria: end.proposal.acceptanceCriteria, rev: end.proposal.rev });
    } else {
      await this.deps.proposals.withdraw(run.id, job.workItemId);
    }
  }

  /**
   * Ends the run's refine if every job of it is over and nothing ended it before: true when
   * this call did. A job is over once the run has dealt with its end (`jobEnded`); with
   * `abandoned`, once it has ended at all, which is for a phase nothing is at work on any more.
   * The run moves on first, in one statement (`endPhase`), so that two jobs ending at once end
   * the phase once. Then the Feature gets its comment and its tags, and the owner the notice;
   * a failure of any of those is logged, and the phase stays ended.
   */
  async settle(runId: string, abandoned = false): Promise<boolean> {
    const run = await this.deps.runs.get(runId);
    if (!run || run.state !== 'running' || run.phase !== 'refine') {
      return false;
    }
    const jobs = await this.deps.jobs.forFeatureRun(run.id);
    const summary = summarizeRefine({ featureId: run.featureId, phaseJobs: run.phaseJobs, jobs, proposals: await this.deps.proposals.pending(run.id), abandoned });
    if (!summary || !(await this.deps.runs.endPhase(run.id, 'refine', summary.state))) {
      return false;
    }
    const log = this.deps.logger.child({ runId: run.id, workItemId: run.featureId });
    log.info({ state: summary.state, stories: summary.stories, proposed: summary.proposed.length, commented: summary.commented.length, failed: summary.failed.length }, "the Feature's refine ended");
    const own = jobs.find((job) => job.id === summary.feature?.id);
    const triggerTag = own?.triggerTag ?? 'factory:refine';
    // With factory:auto, a refine that waits for a person is followed by plan (`featureTagsAfter`): the comment and the notice say so.
    const chains = summary.state === 'waiting' && (await this.carriesAuto(run, log));
    try {
      const name = await factoryNameFrom(this.deps.factoryName, (error) => log.warn({ err: error }, "could not read the factory's name; using the default"));
      const note = refineCountNote(summary, workItemsQueryUrl(this.deps.organizationUrl, run.project, summary.proposed, run.featureId), triggerTag, chains);
      const comment = featureRefineComment({ name, feature: summary.feature, note, triggerTag });
      await this.deps.workItems.addComment(run.project, run.featureId, comment);
      if (own) {
        await this.deps.jobs.recordResultComment(own.id, comment).catch((error: unknown) => log.warn({ err: error }, 'could not store the posted comment with the job'));
      }
    } catch (error) {
      log.error({ err: error }, "could not post the comment of the Feature's refine");
    }
    await this.moveTags(run, summary.state, log);
    if (own && this.deps.notify) {
      await Promise.resolve(this.deps.jobs.get(own.id))
        .then((finished) => this.deps.notify!(finished, { awaitingPerson: summary.state === 'waiting' && !chains, plan: null, chained: chains }))
        .catch((error: unknown) => log.warn({ err: error }, "the notice of the Feature's refine failed"));
    }
    return true;
  }

  /** Whether the Feature carries `factory:auto` now. One that cannot be read is taken not to, and the refine waits for a person. */
  private async carriesAuto(run: FeatureRunRow, log: Logger): Promise<boolean> {
    try {
      return hasTag((await this.deps.workItems.getWorkItem(run.project, run.featureId)).tags, AUTO_TAG);
    } catch (error) {
      log.warn({ err: error }, 'could not read the Feature for its factory:auto tag');
      return false;
    }
  }

  /**
   * Moves the Feature's tags to where its run stands, trying again when someone edited the Feature
   * in between. A refine that waits for a person, on a Feature tagged `factory:auto`, is followed
   * by plan's tag in place of `factory:awaiting-review` (`featureTagsAfter`). A failure is logged.
   */
  private async moveTags(run: FeatureRunRow, state: 'waiting' | 'stopped', log: Logger): Promise<void> {
    for (let attempt = 1; attempt <= TAG_UPDATE_ATTEMPTS; attempt += 1) {
      try {
        const current = await this.deps.workItems.getWorkItem(run.project, run.featureId);
        // Plan approval does not bear on what follows refine.
        await this.deps.workItems.setTags(run.project, run.featureId, current.rev, featureTagsAfter(current.tags, 'refine', state, { planApproval: true }));
        return;
      } catch (error) {
        if (error instanceof RevisionConflictError && attempt < TAG_UPDATE_ATTEMPTS) {
          continue;
        }
        log.error({ err: error }, "could not update the Feature's tags; the stuck-tag repair clears the running tag");
        return;
      }
    }
  }

  /**
   * Whether the run of a Feature stands behind the running tag the Feature carries: asked by
   * the stuck-tag repair before it clears one, since a Feature's own job may have ended long
   * before its stories' have. True while a job of the run is queued or running. When every
   * job has ended and nothing ended the phase, as after a crash between the two, the phase is
   * ended here, which moves the tags itself. A run that queued no job, because its start
   * crashed, is stopped, and the tag is the repair's to clear.
   */
  async standsBehind(project: string, workItemId: number): Promise<boolean> {
    const run = await this.deps.runs.find(project, workItemId);
    if (!run || run.state !== 'running' || run.phase !== 'refine') {
      return false;
    }
    if (await this.deps.jobs.hasActiveFeatureRunJob(run.id)) {
      return true;
    }
    if (run.phaseJobs.length === 0) {
      await this.deps.runs.endPhase(run.id, 'refine', 'stopped');
      return false;
    }
    await this.settle(run.id, true);
    return true;
  }

  /**
   * What the run's refine changed of the Feature's stories, for the Plan written after it under
   * `factory:auto` (`refineChangedSection`): the stories whose proposal was written to them, the
   * ones left as they were, and what the Feature's last refine job that succeeded said of the
   * breakdown. Null for a run whose Feature was never refined in it.
   */
  async whatChanged(run: Pick<FeatureRunRow, 'id' | 'project' | 'featureId'>): Promise<RefineChanged | null> {
    const own = (await this.deps.jobs.forFeatureRun(run.id)).filter((job) => job.stage === 'refine' && job.workItemId === run.featureId && job.status === 'succeeded').at(-1);
    if (!own) {
      return null;
    }
    const proposals = await this.deps.proposals.forRun(run.id);
    const applied = proposals.filter((proposal) => proposal.status === 'applied').map((proposal) => proposal.storyId).sort((a, b) => a - b);
    const skipped = proposals
      .filter((proposal) => proposal.status === 'skipped' && isProposalSkip(proposal.reason))
      .map((proposal) => ({ id: proposal.storyId, reason: proposal.reason as ProposalSkip }))
      .sort((a, b) => a.id - b.id);
    return {
      findings: commentBody(own.resultComment),
      applied,
      skipped,
      query: applied.length > 0 ? workItemsQueryUrl(this.deps.organizationUrl, run.project, applied, run.featureId) : null,
    };
  }

  /**
   * Writes the run's pending proposals to their stories, which starting plan on the Feature
   * does first, and says on the Feature what became of them (`proposalsAppliedComment`); with
   * no pending proposal nothing is said. `children` are the Feature's children as just read.
   * A story that is no longer one to build, or that a person edited or commented on after its
   * proposal, is left alone (`decideProposal`), and so is one that keeps changing while it is
   * written to. A story whose text Azure DevOps refuses keeps its proposal pending. Nothing
   * here throws for one story's sake.
   */
  async applyProposals(run: Pick<FeatureRunRow, 'id' | 'project' | 'featureId'>, children: readonly FeatureRunChild[]): Promise<ProposalsApplied> {
    const result: ProposalsApplied = { applied: [], skipped: [], failed: [] };
    const log = this.deps.logger.child({ runId: run.id, workItemId: run.featureId });
    for (const proposal of await this.deps.proposals.pending(run.id)) {
      try {
        const outcome = await this.apply(proposal, children.find((child) => child.id === proposal.storyId));
        if (outcome === 'applied') {
          result.applied.push(proposal.storyId);
        } else {
          result.skipped.push({ id: proposal.storyId, reason: outcome });
        }
      } catch (error) {
        log.error({ err: error, storyId: proposal.storyId }, "could not write a story's proposal to it; the proposal still waits");
        result.failed.push({ id: proposal.storyId, error: messageOf(error) });
      }
    }
    if (result.applied.length + result.skipped.length + result.failed.length > 0) {
      log.info({ applied: result.applied.length, skipped: result.skipped.length, failed: result.failed.length }, "the proposals of the Feature's refine were dealt with");
    }
    const name = await factoryNameFrom(this.deps.factoryName, (error) => log.warn({ err: error }, "could not read the factory's name; using the default"));
    const comment = proposalsAppliedComment(name, result);
    if (comment !== null) {
      await this.deps.workItems.addComment(run.project, run.featureId, comment).catch((error: unknown) => log.error({ err: error }, 'could not post the comment about the proposals'));
    }
    return result;
  }

  /**
   * One proposal: decided on the story as it is now, and written only to the revision that
   * was read, so that an edit made meanwhile is never written over. A conflict is read again
   * and decided again; a story that conflicts every time is taken to be under edit.
   */
  private async apply(proposal: FeatureProposalRow, story: FeatureRunChild | undefined): Promise<'applied' | ProposalSkip> {
    const { project, storyId } = proposal;
    const skip = async (reason: ProposalSkip) => {
      await this.deps.proposals.decide(proposal.id, { status: 'skipped', reason });
      return reason;
    };
    if (story === undefined || refinedStories([story]).length === 0) {
      return skip('not-open');
    }
    for (let attempt = 1; ; attempt += 1) {
      // The revision first: whatever is changed after it makes the write fail.
      const current = await this.deps.workItems.getWorkItem(project, storyId);
      const decision = decideProposal({ proposal, story, changes: await this.deps.workItems.changes(project, storyId), comments: await this.deps.workItems.listComments(project, storyId, MAX_SCANNED_COMMENTS) });
      if (!decision.apply) {
        return skip(decision.reason);
      }
      try {
        const written = await this.deps.workItems.setStoryText(project, storyId, current.rev, { description: proposal.description, acceptanceCriteria: proposal.acceptanceCriteria });
        await this.deps.proposals.decide(proposal.id, { status: 'applied', appliedRev: written.rev });
        return 'applied';
      } catch (error) {
        if (!(error instanceof RevisionConflictError)) {
          throw error;
        }
        if (attempt >= WRITE_ATTEMPTS) {
          return skip('edited');
        }
      }
    }
  }
}

/** Whether a proposal's recorded reason is one a comment can name. */
const isProposalSkip = (reason: string | null): boolean => reason !== null && Object.hasOwn(PROPOSAL_SKIP_REASONS, reason);
