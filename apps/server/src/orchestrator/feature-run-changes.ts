// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { literalText } from '../stages/feedback.js';
import { PLAN_STATES } from '../stages/plan-items.js';
import type { ApprovedFeaturePlan } from './feature-plan.js';
import { repoKey, type FeatureRunChild } from './feature-runs.js';
import type { WorkItemTypeState } from './ports.js';
import { TRIGGER_TAGS } from './tags.js';
import { categoryOf, STATE_CATEGORIES } from './work-item-states.js';

/**
 * What a Feature run makes of the changes people make under the Feature while it builds, with no
 * I/O: which bugs it has triaged, which bug is built next, where a story added after the Plan was
 * approved goes, and whether the Plan still stands as approved. `feature-run-watch.ts` and the
 * loop of implement (`feature-implementer.ts`) read, ask this module, and act.
 *
 * A bug under a running Feature is triaged by itself, and stays New: a person decides whether it
 * is fixed in the run, by setting it to Active. The run then builds it next, after the story in
 * progress, as a story is built. The factory never sets a bug to Active.
 */

const same = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();

/** Where a child bug stands, by the category of its State: still proposed (New, in Agile), in progress (Active), or anything else. */
export type BugStanding = 'proposed' | 'in-progress' | 'other';

/** Where a bug stands: one that is Closed, Removed or Resolved is `other`, and so is one whose State its type does not list. */
export function bugStanding(bug: Pick<FeatureRunChild, 'state' | 'open' | 'resolved'>, states: readonly WorkItemTypeState[]): BugStanding {
  const category = bug.open && bug.resolved !== true ? categoryOf(states, bug.state) : null;
  return category !== null && same(category, STATE_CATEGORIES.proposed) ? 'proposed' : category !== null && same(category, STATE_CATEGORIES.inProgress) ? 'in-progress' : 'other';
}

/** The bugs among the children that stand so, by ID. `statesOf` gives a type's States, and none for a type whose States could not be read (Agile's are used). */
export function bugsThatAre(standing: BugStanding, children: readonly FeatureRunChild[], statesOf: (type: string) => readonly WorkItemTypeState[]): number[] {
  return children.filter((child) => child.kind === 'bug' && bugStanding(child, statesOf(child.type)) === standing).map((child) => child.id);
}

/**
 * Whether a child is a bug that names a repo other than the run's (its Repro Steps' `Repo:` line):
 * such a bug is left out of the run entirely, neither triaged nor built by it. A bug that names no
 * repo is the run's.
 */
export const namesOtherRepo = (child: Pick<FeatureRunChild, 'kind' | 'repo'>, runRepo: string): boolean => child.kind === 'bug' && child.repo !== null && repoKey(child.repo) !== repoKey(runRepo);

/** The children that are the run's: every one but the bugs that name another repo (`namesOtherRepo`). */
export const runsOwn = <T extends Pick<FeatureRunChild, 'kind' | 'repo'>>(children: readonly T[], runRepo: string): T[] => children.filter((child) => !namesOtherRepo(child, runRepo));

/** The open bugs that name another repo and have not been told so: `noted` is the IDs the run has dealt with (`triagedBugs`). */
export function otherRepoBugs(children: readonly FeatureRunChild[], runRepo: string, noted: readonly number[]): number[] {
  return children.filter((child) => child.open && namesOtherRepo(child, runRepo) && !noted.includes(child.id)).map((child) => child.id);
}

/** What a bug that names another repo is told, once: the run leaves it alone, and what to do. */
export const otherRepoBugComment = (name: string, bug: { id: number; repo: string }, run: { featureId: number; repo: string }) =>
  `${literalText(name)}: Bug #${bug.id} names the repo ${literalText(bug.repo)}, and the run of Feature #${run.featureId} builds in ${literalText(run.repo)}: the run leaves it alone. It is not triaged nor built by the run. Move it under a Feature of that repo, or tag it as any work item to have it worked on there. If it belongs to this Feature after all, change its \`Repo:\` line to ${literalText(run.repo)} and set it to Active: the run builds it then.`;

/** The bugs to triage: those still New that the run has not had triaged. */
export function bugsToTriage(children: readonly FeatureRunChild[], statesOf: (type: string) => readonly WorkItemTypeState[], triaged: readonly number[]): number[] {
  return bugsThatAre('proposed', children, statesOf).filter((id) => !triaged.includes(id));
}

/**
 * The stories added to the Feature since its Plan was approved, which the run has not noted yet:
 * open stories, not Resolved, that are neither in the approved Build order nor noted already, and
 * that the run has not merged. A Plan's Build order lists every open story when it is approved, so
 * a story missing from it was added, or opened again, since.
 */
export function addedStories(input: { order: readonly number[]; appended: readonly number[]; merged: readonly number[]; children: readonly FeatureRunChild[] }): number[] {
  const known = new Set([...input.order, ...input.appended, ...input.merged]);
  return input.children.filter((child) => child.kind === 'story' && child.open && child.resolved !== true && !known.has(child.id)).map((child) => child.id);
}

/** The order the run builds by: the approved Build order, then the stories added since, in the order the run found them. */
export function buildOrder(order: readonly number[], appended: readonly number[]): number[] {
  return [...order, ...appended.filter((id) => !order.includes(id))];
}

/**
 * Whether the Plan the run builds by still stands as approved: it is under the Feature, in the
 * Approved State, and the run has not found it taken back since it was approved. A Plan taken back
 * and approved again stands only once the factory has read it again (`FeatureRunIntake.startOnApproval`).
 * A Plan implement took as written, approved by nobody (`withoutApproval`, under `factory:auto` with
 * plan approval off), stands while it is under the Feature and not Superseded, whatever its State.
 */
export function planStands(plan: { state: string } | undefined, withdrawnAt: number | null, withoutApproval = false): boolean {
  return plan !== undefined && (withoutApproval ? !same(plan.state, PLAN_STATES.superseded) : same(plan.state, PLAN_STATES.approved)) && withdrawnAt === null;
}

/**
 * Whether the Plan the run builds by was edited since it was approved: its text now (`sha256Now`,
 * null when it could not be read) is not the text approved. Anyone who can edit the work item can
 * edit it, while only those allowed to start jobs may approve it, so an edited Plan is treated as
 * taken back: no job is given its text, and the run waits at the next story until it is approved
 * again as it is now. A Plan taken as written (`withoutApproval`) was approved by nobody, and is
 * not held to its text.
 */
export function planEdited(plan: Pick<ApprovedFeaturePlan, 'sha256' | 'withoutApproval'>, sha256Now: string | null): boolean {
  return plan.withoutApproval !== true && sha256Now !== null && sha256Now !== plan.sha256;
}

/** What the Feature is told of a story added after its Plan was approved: it goes to the end of the Build order, and how to put it elsewhere. */
export const storyAppendedComment = (name: string, story: { id: number; title: string }, after: number | null, plan: { id: number; type: string }) =>
  [
    `${literalText(name)} found story #${story.id} ${literalText(story.title)} under this Feature, added after its Plan was approved: it goes to the end of the Build order${after === null ? '' : `, after #${after}`}.`,
    '',
    `To build it elsewhere in the order, edit the Build order of ${literalText(plan.type)} #${plan.id} and approve it again: move it to ${PLAN_STATES.draft}, edit it, then move it back to ${PLAN_STATES.approved}. The run waits at the next story while it is not ${PLAN_STATES.approved}.`,
  ].join('\n');

/** What the Feature is told when the run waits, between stories, for its Plan to be approved again. */
export const planWaitComment = (name: string, plan: { id: number; type: string }, edited = false) =>
  [
    edited
      ? `${literalText(name)} started no further story: ${literalText(plan.type)} #${plan.id}, the Plan this Feature is built by, was edited after it was approved, and only the Plan as approved is built from. The stories merged so far stay in the Feature branch.`
      : `${literalText(name)} started no further story: ${literalText(plan.type)} #${plan.id}, the Plan this Feature is built by, is no longer ${PLAN_STATES.approved} as the run read it. The stories merged so far stay in the Feature branch.`,
    '',
    edited
      ? `Approve it again as it is now to carry on: move it to ${PLAN_STATES.draft}, then back to ${PLAN_STATES.approved}. The factory reads its Build order again and goes on from where the run stands: merged stories are not built again. Put \`${TRIGGER_TAGS.implement}\` back if you took it off meanwhile.`
      : `Move it to ${PLAN_STATES.approved} to carry on. The factory reads its Build order again and goes on from where the run stands: merged stories are not built again. Put \`${TRIGGER_TAGS.implement}\` back if you took it off meanwhile.`,
  ].join('\n');

/** What the Feature is told as a bug of the run is merged into the Feature branch. */
export const featureBugMergedComment = (name: string, merged: { id: number; title: string; pullRequestId: number; branch: string }) =>
  `${literalText(name)} merged bug #${merged.id} ${literalText(merged.title)} into \`${merged.branch}\` (pull request ${merged.pullRequestId}). The Build order carries on where it was.`;
