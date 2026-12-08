// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { literalText } from '../stages/feedback.js';
import type { StoryFinding } from './feature-implement.js';
import type { ChildKind, FeatureRunChild } from './feature-runs.js';
import { MAX_PULL_REQUEST_DESCRIPTION_CHARS, type PullRequestState, type WorkItemTypeState } from './ports.js';
import { TRIGGER_TAGS } from './tags.js';
import { categoryOf, isResolvedState, resolvedStateOf, STATE_CATEGORIES } from './work-item-states.js';

/**
 * The decisions of a Feature run once its stories are built, with no I/O: what the Feature's
 * pull request from the Feature branch into the default branch is called and says, which bugs
 * under the Feature are still undecided, which bug set to Active sends the run back to
 * implement, what a read of the pull request means for the run, whether the run's code may
 * complete a pull request, and what is said on the Feature. `feature-reviewer.ts` reads, asks
 * this module, and acts.
 *
 * The factory never completes the Feature's pull request: a person does.
 */

/** A child of the Feature with the category of its State, as its type gives it (null for a State the type does not list). */
export interface CategorisedChild {
  child: FeatureRunChild;
  category: string | null;
}

/** A story or bug the run merged into the Feature branch, as the pull request's description lists it. */
export interface BuiltItem {
  id: number;
  title: string;
  kind: ChildKind;
  /** Its own pull request into the Feature branch; null when none is on record. */
  pullRequestId: number | null;
}

/** A story the run parked (`run.parked`, still open), as the pull request's description names it: not merged into the Feature branch. */
export interface ParkedItem {
  id: number;
  title: string;
  /** The story it depends on, which got stuck; left out for one that got stuck itself. */
  dependsOn?: number;
}

/** A bug under the Feature that nobody has decided on: its State is still a proposed one (New). */
export interface UndecidedBug {
  id: number;
  title: string;
  state: string;
}

const same = (one: string | null, other: string) => one !== null && one.trim().toLowerCase() === other.trim().toLowerCase();

/** The bugs under the Feature still in a proposed State (New): listed at the top of the pull request and in the Feature's comment, and not built. */
export function undecidedBugs(children: readonly CategorisedChild[]): UndecidedBug[] {
  return children.filter(({ child, category }) => child.kind === 'bug' && child.open && same(category, STATE_CATEGORIES.proposed)).map(({ child }) => ({ id: child.id, title: child.title, state: child.state }));
}

/**
 * The bug that sends the run back to implement while its pull request is open: one under the
 * Feature that a person set to a State in progress (Active), that is open and not Resolved, and
 * that the run has not built (`built`, the IDs it merged). The lowest ID first; null for none.
 */
export function lateBug(children: readonly CategorisedChild[], built: readonly number[]): FeatureRunChild | null {
  return (
    children
      .filter(({ child, category }) => child.kind === 'bug' && child.open && child.resolved !== true && same(category, STATE_CATEGORIES.inProgress) && !built.includes(child.id))
      .map(({ child }) => child)
      .sort((a, b) => a.id - b.id)[0] ?? null
  );
}

/** What a read of the Feature's pull request means for the run: it is still open, a person completed it, or it was abandoned. */
export type FeaturePullRequestOutcome = 'open' | 'completed' | 'abandoned';

export const featurePullRequestOutcome = (state: Pick<PullRequestState, 'status'>): FeaturePullRequestOutcome => (state.status === 'active' ? 'open' : state.status);

/** The Feature's pull request is titled after the Feature. */
export const featurePullRequestTitle = (featureId: number, title: string): string => title.trim() || `Feature #${featureId}`;

/**
 * Who asked for a review of the whole Feature: implement, once every story is merged, or a person,
 * by adding `factory:review` to the Feature (or Retry of a run stopped in review).
 */
export type FeatureReviewAskedBy = 'implement' | 'person';

/**
 * Whether the review of the whole Feature is automatic: it never posts a whole review, and its
 * comment is headed as the factory's own. Only the one implement starts is. Either posts the findings
 * `reviewPostSeverity` lets through as threads, so that `factory:address` has threads to answer.
 */
export const featureReviewIsAutomatic = (askedBy: FeatureReviewAskedBy): boolean => askedBy === 'implement';

/** A list cut to fit `budget` characters, one line per item, ending with how many more there are and where to find them. */
function fitted(lines: readonly string[], budget: number, more: (count: number) => string): string[] {
  const kept: string[] = [];
  let used = 0;
  for (const [index, line] of lines.entries()) {
    const left = lines.length - index - 1;
    const after = left > 0 ? more(left).length + 1 : 0;
    if (used + line.length + 1 + after > budget) {
      return [...kept, more(lines.length - index)];
    }
    kept.push(line);
    used += line.length + 1;
  }
  return kept;
}

const kindWord = (kind: ChildKind) => (kind === 'bug' ? 'Bug' : 'Story');
const countOf = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The description of the Feature's pull request, in Markdown, within Azure DevOps' 4,000
 * characters: at the top, the stories the run parked and the bugs under the Feature still
 * undecided, neither of them merged; then every story and bug the run merged into the Feature
 * branch, each with its own pull request. A list too long to fit is cut, and says how many more
 * there are and that the Feature lists them all. `parked` is only ever non-empty when a person
 * asked for review with stories parked: implement opens the pull request only once none is.
 */
export function featurePullRequestDescription(input: { name: string; featureId: number; title: string; branch: string; built: readonly BuiltItem[]; undecided: readonly UndecidedBug[]; parked?: readonly ParkedItem[] }): string {
  const { featureId } = input;
  const more = (count: number) => `- … and ${count} more: see Feature #${featureId}.`;
  const head = [
    `Feature #${featureId} ${literalText(input.title)}, built by ${literalText(input.name)} on the Feature branch \`${input.branch}\`, one story at a time, each merged into it after its own review.`,
    '',
    `Completing this pull request is a person's: ${literalText(input.name)} never completes it. Once it is completed, the Feature, its stories and its fixed bugs are Closed.`,
  ].join('\n');
  const bugsLead = `**Bugs not decided yet** (${input.undecided.length}): still New, so not built. Set one to Active to have it fixed on the Feature branch before this pull request is completed.`;
  const builtLead =
    input.built.length === 0
      ? '**Built**: nothing is merged into the Feature branch yet.'
      : `**Built** (${countOf(input.built.filter((item) => item.kind === 'story').length, 'story', 'stories')}, ${countOf(input.built.filter((item) => item.kind === 'bug').length, 'bug', 'bugs')}), each merged into the Feature branch:`;
  const parked = input.parked ?? [];
  const parkedLead = `**Stories parked** (${parked.length}): stuck in the run, or depending on a story that is, so not merged into the Feature branch. Put \`${TRIGGER_TAGS.implement}\` back on the Feature to build them before this pull request is completed.`;
  const fixed = head.length + 2 + builtLead.length + 1 + (input.undecided.length > 0 ? bugsLead.length + 3 : 0) + (parked.length > 0 ? parkedLead.length + 3 : 0);
  const room = MAX_PULL_REQUEST_DESCRIPTION_CHARS - fixed;
  const parkedLines = parked.map((story) => `- Story #${story.id} ${literalText(story.title)}${story.dependsOn !== undefined ? ` (depends on #${story.dependsOn})` : ''}`);
  const bugLines = input.undecided.map((bug) => `- #${bug.id} ${literalText(bug.title)} (${literalText(bug.state)})`);
  // The parked stories and the undecided bugs may take a third of the room left between them, and the built items whatever they leave.
  const used = (lines: readonly string[]) => lines.reduce((total, line) => total + line.length + 1, 0);
  const third = Math.floor(room / 3);
  const stuck = parkedLines.length > 0 ? fitted(parkedLines, bugLines.length > 0 ? Math.floor(third / 2) : third, more) : [];
  const bugs = bugLines.length > 0 ? fitted(bugLines, third - used(stuck), more) : [];
  const builtLines = input.built.map((item) => `- ${kindWord(item.kind)} #${item.id} ${literalText(item.title)}${item.pullRequestId !== null ? ` (pull request ${item.pullRequestId})` : ''}`);
  const built = fitted(builtLines, room - used(stuck) - used(bugs), more);
  return [head, '', ...(stuck.length > 0 ? [parkedLead, ...stuck, ''] : []), ...(bugs.length > 0 ? [bugsLead, ...bugs, ''] : []), builtLead, ...built].join('\n');
}

/** What became of the Feature's State as its pull request opened: moved to a State, left (its type has no Resolved State), or a refused move. */
export type FeatureResolved = { state: string } | { left: string } | { failed: string };

const resolvedSentence = (resolved: FeatureResolved) =>
  'state' in resolved
    ? `This Feature is now **${literalText(resolved.state)}**.`
    : 'left' in resolved
      ? `This Feature keeps its State: its type, ${literalText(resolved.left)}, has no Resolved State.`
      : 'This Feature could not be set to Resolved; set it by hand.';

/**
 * Said on the Feature once its pull request into the default branch is open (or found open, and
 * its description written again): where it is, what became of the Feature's State, the bugs
 * still undecided, and that the review of the whole Feature follows. Completing it is a person's.
 */
export function pullRequestOpenedComment(
  name: string,
  opened: { pullRequestId: number; url: string; created: boolean; branch: string; defaultBranch: string; resolved: FeatureResolved; undecided: readonly UndecidedBug[] },
): string {
  const lead = opened.created
    ? `${literalText(name)} opened [pull request ${opened.pullRequestId}](${opened.url}) from the Feature branch \`${opened.branch}\` into \`${opened.defaultBranch}\`.`
    : `${literalText(name)} updated [pull request ${opened.pullRequestId}](${opened.url}) from the Feature branch \`${opened.branch}\` into \`${opened.defaultBranch}\`: its list of what is built is written again.`;
  const bugs =
    opened.undecided.length > 0
      ? [
          '',
          `${countOf(opened.undecided.length, 'bug under this Feature is', 'bugs under this Feature are')} still New, and not built. Set one to Active to have it fixed on the Feature branch before the pull request is completed:`,
          '',
          ...opened.undecided.map((bug) => `- #${bug.id} ${literalText(bug.title)}`),
        ]
      : [];
  return [
    lead,
    ...bugs,
    '',
    `${resolvedSentence(opened.resolved)} The review of the whole Feature follows, and is posted on the pull request. Completing the pull request is a person's: ${literalText(name)} never completes it.`,
  ].join('\n');
}

/** Said on the Feature when a bug set to Active after its pull request opened sends the run back to implement. */
export const lateBugComment = (name: string, bug: { id: number; title: string }, pullRequestId: number, state: string | null) =>
  [
    `Bug #${bug.id} ${literalText(bug.title)} was set to Active while pull request ${pullRequestId} is open: ${literalText(name)} fixes it on the Feature branch first, through the same steps as a story, and merges it there.`,
    '',
    `${state !== null ? `This Feature is **${literalText(state)}** again until then.` : 'This Feature keeps its State until then.'} Once the bug is merged, the pull request picks the change up, its description is written again, and the Feature is reviewed again.`,
  ].join('\n');

/** What became of one work item set to its Completed State once the pull request was completed. */
export interface ClosedItem {
  id: number;
  /**
   * The State it was set to, or why it was not: `failed` for a refused move; `left` for a type
   * with no Completed State; and, with `kept` its State, `after` for one a person moved after the
   * factory set it to its Resolved State (`after`), `type` for one whose type has no Resolved
   * State, and `notLeft` for one the factory did not leave in its Resolved State (`notLeft`).
   */
  outcome: { state: string } | { failed: string } | { left: string } | { kept: string; after: string } | { kept: string; type: string } | { kept: string; notLeft: string };
}

/** What completing the Feature's pull request does to one item (`closingMove`). */
export type ClosingMove = 'close' | 'closed' | 'kept' | 'no-resolved' | 'not-resolved';

/**
 * What completing the Feature's pull request does to the Feature, or to a story or bug the run
 * merged, by its State now (`state`, among its type's `states`) and the State the run recorded
 * setting it to (`recorded`, its Resolved State; null when the run did not): one still Resolved
 * (`isResolvedState`: its type's Resolved State, or any State of the Resolved category) is
 * closed (`close`); one Completed already stays so (`closed`). Any other
 * keeps its State: one the run set to Resolved was moved by a person since (`kept`), and is the
 * only one said to be; one whose type has no Resolved State was never moved (`no-resolved`); and
 * one the run did not leave Resolved (the move was refused, or a person set its State as it was
 * merged) is `not-resolved`. Nothing the run records tells whether an item of a type with no
 * Resolved State is still in the State it had when it was merged, so such an item is not closed.
 */
export function closingMove(item: { states: readonly WorkItemTypeState[]; state: string; recorded: string | null }): ClosingMove {
  if (isResolvedState(item.states, item.state)) {
    return 'close';
  }
  if (same(categoryOf(item.states, item.state), STATE_CATEGORIES.completed)) {
    return 'closed';
  }
  if (resolvedStateOf(item.states) === null) {
    return 'no-resolved';
  }
  return item.recorded === null ? 'not-resolved' : 'kept';
}

/** What became of the Feature branch once the pull request was completed. */
export type BranchAfter = 'deleted' | 'gone' | 'moved' | 'unknown';

const BRANCH_WORDS: Record<BranchAfter, (branch: string) => string> = {
  deleted: (branch) => `The Feature branch \`${branch}\` is deleted.`,
  gone: (branch) => `Azure DevOps deleted the Feature branch \`${branch}\`.`,
  moved: (branch) => `The Feature branch \`${branch}\` was left: it has commits the pull request did not merge.`,
  unknown: (branch) => `Whether the Feature branch \`${branch}\` is still there could not be read: delete it by hand if it is.`,
};

/** Why an item kept its State once the pull request was completed: each says only what the run knows. */
const keptSentence = (name: string, id: number, outcome: Extract<ClosedItem['outcome'], { kept: string }>) => {
  const lead = `#${id} keeps its State, ${literalText(outcome.kept)}`;
  return 'after' in outcome
    ? `${lead}, which was set after ${literalText(name)} set it to ${literalText(outcome.after)}.`
    : 'type' in outcome
      ? `${lead}: its type, ${literalText(outcome.type)}, has no Resolved State.`
      : `${lead}: ${literalText(name)} did not leave it ${literalText(outcome.notLeft)}, so it is not closed. Close it by hand if it is done.`;
};

/** Said on the Feature once a person completed its pull request: what was Closed, the branch, and that the run is finished. */
export function featureCompletedComment(name: string, done: { pullRequestId: number; by: string | null; items: readonly ClosedItem[]; branch: string; branchAfter: BranchAfter }): string {
  const closed = done.items.filter((item) => 'state' in item.outcome);
  const notClosed = done.items.filter((item): item is { id: number; outcome: Exclude<ClosedItem['outcome'], { state: string }> } => !('state' in item.outcome));
  return [
    `Pull request ${done.pullRequestId} was completed${done.by ? ` by ${literalText(done.by)}` : ''}: this Feature is merged into the default branch, and ${literalText(name)}'s run of it is finished.`,
    '',
    ...(closed.length > 0 ? [`Set to their Completed State: ${closed.map((item) => `#${item.id}`).join(', ')}.`] : []),
    ...notClosed.map((item) =>
      'failed' in item.outcome
        ? `#${item.id} could not be closed (${item.outcome.failed}); close it by hand.`
        : 'left' in item.outcome
          ? `#${item.id} keeps its State: its type, ${literalText(item.outcome.left)}, has no Completed State.`
          : keptSentence(name, item.id, item.outcome),
    ),
    BRANCH_WORDS[done.branchAfter](done.branch),
  ].join('\n');
}

/** Said on the Feature when its pull request was abandoned: the run stops, and how to carry on. */
export const featureAbandonedComment = (name: string, pullRequestId: number, by: string | null) =>
  [
    `Pull request ${pullRequestId} was abandoned${by ? ` by ${literalText(by)}` : ''}: ${literalText(name)} stopped this Feature's run. The Feature branch and what is merged into it are left as they are.`,
    '',
    `To carry on, reactivate the pull request, or add \`${TRIGGER_TAGS.review}\` to open a new one from the Feature branch.`,
  ].join('\n');

/** Why address, fix or release notes on a Feature start nothing before its pull request is open. */
export const noFeaturePullRequestError = (featureId: number, tag: string) =>
  `\`${tag}\` on a Feature works on its pull request from the Feature branch into the default branch, and Feature #${featureId} has none open yet. Add \`${TRIGGER_TAGS.review}\` to open it, or let implement open it once every story is merged.`;

/** Why review on a Feature starts nothing: its run has no Feature branch yet. */
export const noFeatureBranchError = (featureId: number) =>
  `Feature #${featureId} has no Feature branch yet: its pull request into the default branch is opened from that branch, which implement makes. Add \`${TRIGGER_TAGS.implement}\` first.`;

/**
 * Whether the run's code may complete a pull request, as a guard says before any completion: only
 * one into a Feature branch (`feature/…`) that is not the repo's default branch. A pull request
 * into the default branch is always a person's to complete. Null when it may; otherwise why not.
 * A default branch that could not be read refuses: the guard never guesses. Names are compared
 * without regard to case, as Azure Repos compares them.
 */
export function completionRefusal(target: { targetBranch: string; defaultBranch: string | null }): string | null {
  const { targetBranch, defaultBranch } = target;
  if (defaultBranch === null) {
    return `The factory completes a pull request only into a Feature branch, and the repo's default branch could not be read to tell \`${targetBranch}\` from it.`;
  }
  if (targetBranch.toLowerCase() === defaultBranch.toLowerCase()) {
    return `The factory never completes a pull request into the default branch \`${defaultBranch}\`: a person does.`;
  }
  if (!targetBranch.toLowerCase().startsWith('feature/')) {
    return `The factory completes a pull request only into a Feature branch, and \`${targetBranch}\` is not one.`;
  }
  return null;
}

/** The lower-severity findings of a story's review, as the review of the whole Feature is given them. */
export interface StoryFindings {
  id: number;
  title: string;
  kind: ChildKind;
  findings: readonly StoryFinding[];
}
