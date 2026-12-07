// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { literalText, planRerun } from '../stages/feedback.js';
import { withNoteBeforeFooter } from '../stages/wording.js';
import type { FeaturePhaseJob, FeatureRunChild } from './feature-runs.js';
import { noticeOpening } from './notices.js';
import type { PlanItemChange, WorkItemContext } from './ports.js';

/**
 * What refine on a Feature decides and says, with no I/O: which stories it refines, what its
 * jobs came to, the one comment the Feature gets, and whether a story's proposal may be
 * written to the story when plan starts. `feature-refiner.ts` does the reading and the writing
 * around these.
 */

/** The stories a Feature run's refine gives a job each: stories still to be built. One that is Closed, Removed or Resolved is left alone, and so is a bug. */
export const refinedStories = (children: readonly FeatureRunChild[]): FeatureRunChild[] => children.filter((child) => child.kind === 'story' && child.open && child.resolved !== true);

/** A job of the phase, as its record has it. */
export interface RefineJob {
  id: string;
  workItemId: number;
  status: string;
  /** What the job said: for a story's, the comment posted on the story; for the Feature's, what goes into the Feature's comment. */
  resultComment: string | null;
  /** When the run had dealt with the job's end: its comment posted, its proposal kept. Null until then, though the job's status may already say it ended. */
  featureRunReportedAt: number | null;
}

/** What a Feature's refine came to, once every job of it has ended. */
export interface RefineSummary {
  /** The Feature's own job, which checked the breakdown; null when its record is gone. */
  feature: RefineJob | null;
  /** Where the run goes: to a person, or stopped when the Feature's own job did not succeed. */
  state: 'waiting' | 'stopped';
  /** How many stories were given a job. */
  stories: number;
  /** The stories with a proposal that waits to be written, by ID. */
  proposed: number[];
  /** The stories that were commented on with no text proposed, by ID. */
  commented: number[];
  /** The stories whose job failed or was cancelled, by ID. */
  failed: number[];
}

const ENDED = new Set(['succeeded', 'failed', 'cancelled']);

/**
 * What the phase's jobs came to, or null while one of them is still going. The phase's jobs
 * are those the run recorded once it had queued them all (`phaseJobs`): with none recorded,
 * the phase is still being started, and the answer is null. A job is over once it has ended
 * and the run has dealt with its end; one that has ended and is still being dealt with, its
 * comment on its way to its story, is not. With `abandoned`, which is how the stuck-tag repair
 * asks long after anything ran, a job that has ended is over either way: nothing will deal
 * with it any more. A job whose record is gone counts as one that failed. `proposals` are the
 * run's pending proposals: one counts when a job of this phase made it.
 */
export function summarizeRefine(input: {
  featureId: number;
  phaseJobs: readonly FeaturePhaseJob[];
  jobs: readonly RefineJob[];
  proposals: readonly { storyId: number; jobId: string }[];
  abandoned?: boolean;
}): RefineSummary | null {
  const { featureId, phaseJobs } = input;
  if (phaseJobs.length === 0) {
    return null;
  }
  const byId = new Map(input.jobs.map((job) => [job.id, job]));
  const jobs = phaseJobs.map((queued) => ({ queued, job: byId.get(queued.jobId) ?? null }));
  if (jobs.some(({ job }) => job !== null && !(ENDED.has(job.status) && (job.featureRunReportedAt !== null || input.abandoned === true)))) {
    return null;
  }
  const feature = jobs.find(({ queued }) => queued.workItemId === featureId)?.job ?? null;
  const stories = jobs.filter(({ queued }) => queued.workItemId !== featureId);
  const proposedBy = new Set(input.proposals.map((proposal) => proposal.jobId));
  const succeeded = stories.filter(({ job }) => job?.status === 'succeeded');
  const ids = (of: typeof stories) => of.map(({ queued }) => queued.workItemId).sort((a, b) => a - b);
  return {
    feature,
    state: feature?.status === 'succeeded' ? 'waiting' : 'stopped',
    stories: stories.length,
    proposed: ids(succeeded.filter(({ job }) => proposedBy.has(job!.id))),
    commented: ids(succeeded.filter(({ job }) => !proposedBy.has(job!.id) && job!.resultComment !== null)),
    failed: ids(stories.filter(({ job }) => job?.status !== 'succeeded')),
  };
}

/** How many work items a comment lists by number before it counts the rest. */
export const LISTED_IDS_CAP = 40;

const storiesWord = (count: number) => (count === 1 ? 'story' : 'stories');
/** Work items by number, as a comment lists them: the first `LISTED_IDS_CAP`, then how many more. */
export const listed = (ids: readonly number[]) => `${ids.slice(0, LISTED_IDS_CAP).map((id) => `#${id}`).join(', ')}${ids.length > LISTED_IDS_CAP ? ` and ${ids.length - LISTED_IDS_CAP} more` : ''}`;

/**
 * What the factory adds to the Feature's comment under the breakdown: how many stories have
 * proposed changes, with a link to a query that lists them, what writes the proposals to the
 * stories, and the stories that have a comment without proposed text or could not be refined.
 * It never says what is proposed for a story: that is on the story. `query` is the address of
 * the query (`workItemsQueryUrl`), with whether it lists exactly the stories with proposals.
 * With `auto`, the Feature carries `factory:auto`, and plan follows by itself (`feature-auto.ts`).
 */
export function refineCountNote(summary: Pick<RefineSummary, 'stories' | 'proposed' | 'commented' | 'failed'>, query: { url: string; exact: boolean }, triggerTag: string, auto = false): string {
  const { stories, proposed, commented, failed } = summary;
  if (stories === 0) {
    return '**Stories.** This Feature has no open story to refine.';
  }
  const lines: string[] = [];
  if (proposed.length === 0) {
    lines.push(`**None of the ${stories} ${storiesWord(stories)} ${stories === 1 ? 'has' : 'have'} proposed changes.**`);
  } else {
    const link = query.exact ? `[List them](${query.url}).` : `[List this Feature's stories](${query.url}): there are too many with proposals for a link that lists only them.`;
    lines.push(
      `**${proposed.length} of ${stories} ${storiesWord(stories)} ${proposed.length === 1 ? 'has' : 'have'} proposed changes.** ${link} Each proposal is a comment on its story.`,
      '',
      auto
        ? 'This Feature carries `factory:auto`, so plan follows by itself and first writes each proposal to its story, without waiting for anyone. A story that someone edits or comments on before then is left as it is.'
        : 'Adding `factory:plan` to this Feature first writes each proposal to its story. A story that someone edits or comments on before then is left as it is.',
    );
  }
  if (commented.length > 0) {
    lines.push('', `${commented.length} ${storiesWord(commented.length)} ${commented.length === 1 ? 'has' : 'have'} a comment with no proposed text: ${listed(commented)}.`);
  }
  if (failed.length > 0) {
    lines.push('', `${failed.length} ${storiesWord(failed.length)} could not be refined, because ${failed.length === 1 ? 'its job' : 'their jobs'} failed or ${failed.length === 1 ? 'was' : 'were'} cancelled: ${listed(failed)}. Re-add the \`${triggerTag}\` tag to this Feature to refine again.`);
  }
  return lines.join('\n');
}

/**
 * The one comment a Feature gets for its refine: what its own job found in the breakdown, or
 * the notice that the job did not finish, with the note about its stories (`refineCountNote`)
 * at the end of the body. `name` is what the deployment calls the factory.
 */
export function featureRefineComment(input: { name: string; feature: RefineJob | null; note: string; triggerTag: string }): string {
  const said =
    input.feature?.resultComment ??
    `${noticeOpening(input.name, 'failed')}**refine** stage: the job that checks how this Feature is broken down into stories left no result.\n\nRe-add the \`${input.triggerTag}\` tag to retry.`;
  return withNoteBeforeFooter(said, input.note);
}

/** Why a proposal was not written to its story. */
export type ProposalSkip = 'not-open' | 'edited' | 'commented';

/** How each reason reads in the Feature's comment, for one story and for several. */
export const PROPOSAL_SKIP_REASONS: Record<ProposalSkip, readonly [one: string, several: string]> = {
  'not-open': ['it is no longer an open story under this Feature', 'they are no longer open stories under this Feature'],
  edited: ['it was edited after its proposal', 'they were edited after their proposals'],
  commented: ['it was commented on after its proposal', 'they were commented on after their proposals'],
};

export type ProposalDecision = { apply: true } | { apply: false; reason: ProposalSkip };

/**
 * Whether a story's pending proposal may be written to the story now.
 *
 * - The story must still be one the run refines (`refinedStories`): `story` is it among the
 *   Feature's children as just read, or undefined when it is not among them.
 * - Nobody may have changed its text since the proposal: a change in its history after the
 *   revision the proposal was written against that touched the Description, the Title or the
 *   Acceptance Criteria is a person's, since the factory writes a story's text nowhere else.
 *   The revision is compared, never counted on: a comment makes a revision too.
 * - Nobody may have commented on it since the proposal's own comment. The factory's comments
 *   are told from people's by their marker, never by their author (`planRerun`); comments that
 *   could not all be read count as a person's.
 */
export function decideProposal(input: {
  proposal: { rev: number; jobId: string; proposedAt: number };
  story: FeatureRunChild | undefined;
  changes: readonly PlanItemChange[];
  comments: Pick<WorkItemContext, 'comments' | 'totalComments'>;
}): ProposalDecision {
  const { proposal, story } = input;
  if (story === undefined || refinedStories([story]).length === 0) {
    return { apply: false, reason: 'not-open' };
  }
  if (input.changes.some((change) => change.rev > proposal.rev && (change.edited || change.criteria === true))) {
    return { apply: false, reason: 'edited' };
  }
  // The proposal's comment is found as a rerun finds an earlier result; what people wrote after it is feedback.
  const since = planRerun({ stage: 'refine', previous: { jobId: proposal.jobId, finishedAt: proposal.proposedAt, result: 'proposal' }, comments: input.comments.comments, totalComments: input.comments.totalComments })!;
  if (since.feedback.length + since.olderLeftOut + since.unread > 0) {
    return { apply: false, reason: 'commented' };
  }
  return { apply: true };
}

/** What became of a run's pending proposals when plan started on its Feature. */
export interface ProposalsApplied {
  /** The stories whose proposal was written to them, by ID. */
  applied: number[];
  /** The stories left as they are, each with why. */
  skipped: { id: number; reason: ProposalSkip }[];
  /** The stories Azure DevOps refused the text for, each with what it answered. Their proposals still wait. */
  failed: { id: number; error: string }[];
}

/**
 * The comment on the Feature that says what became of its stories' proposals when plan
 * started: how many were written, and each story left as it is, with why. Null when there was
 * no proposal to write: nothing is said then.
 */
export function proposalsAppliedComment(name: string, result: ProposalsApplied): string | null {
  const { applied, skipped, failed } = result;
  if (applied.length + skipped.length + failed.length === 0) {
    return null;
  }
  const lines = [
    applied.length > 0
      ? `${literalText(name)} wrote the proposed Description and Acceptance Criteria to ${applied.length} ${storiesWord(applied.length)}: ${listed(applied)}.`
      : `${literalText(name)} wrote none of the proposed changes to the stories of this Feature.`,
  ];
  if (skipped.length > 0) {
    lines.push('', `${skipped.length} ${storiesWord(skipped.length)} with a proposal ${skipped.length === 1 ? 'was' : 'were'} left as ${skipped.length === 1 ? 'it is' : 'they are'}:`, '');
    for (const reason of Object.keys(PROPOSAL_SKIP_REASONS) as ProposalSkip[]) {
      const ids = skipped.filter((each) => each.reason === reason).map((each) => each.id);
      if (ids.length > 0) {
        lines.push(`- ${listed(ids)}: ${PROPOSAL_SKIP_REASONS[reason][ids.length === 1 ? 0 : 1]}.`);
      }
    }
    lines.push('', skipped.length === 1 ? 'Its proposal is still in the comment on it.' : 'Their proposals are still in the comments on them.');
  }
  if (failed.length > 0) {
    lines.push('', `Azure DevOps refused the proposed text of ${failed.length} ${storiesWord(failed.length)}, and ${failed.length === 1 ? 'its proposal still waits' : 'their proposals still wait'}:`, '', ...failed.slice(0, LISTED_IDS_CAP).map((each) => `- #${each.id}: ${each.error}`));
  }
  return lines.join('\n');
}
