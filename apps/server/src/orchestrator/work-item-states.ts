// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { literalText } from '../stages/feedback.js';
import type { WorkItemGateway, WorkItemStateGateway, WorkItemTypeState } from './ports.js';

/**
 * Which State the factory moves a work item to, and what it says when Azure DevOps refuses the
 * move. Nothing here names a State of one process: a State is judged by the category its type
 * gives it, as a related work item's is (`ado/related-items.ts`), so a Product Backlog Item is
 * moved to Committed and an Issue to Doing where a User Story is moved to Active. Agile's names
 * are used only where a type's States cannot be learnt.
 *
 * `moveWorkItem` and `markStarted` call Azure DevOps only through the gateway they are handed.
 * Neither throws: a State is a courtesy to the people reading the board, and never a reason to
 * lose the work.
 */

/** The categories a process sorts its States into, as `GET wit/workitemtypes/{type}` names them. */
export const STATE_CATEGORIES = { proposed: 'Proposed', inProgress: 'InProgress', resolved: 'Resolved', completed: 'Completed', removed: 'Removed' } as const;
export type StateCategory = (typeof STATE_CATEGORIES)[keyof typeof STATE_CATEGORIES];

/**
 * The States of a User Story of the Agile process, which a type whose own cannot be learnt is
 * taken to have. Its Resolved is in the InProgress category, as Azure DevOps gives it (read on
 * 5 Dec 2026): in the Agile process only a Bug's Resolved is in the Resolved category.
 */
export const AGILE_STATES: readonly WorkItemTypeState[] = [
  { name: 'New', category: STATE_CATEGORIES.proposed },
  { name: 'Active', category: STATE_CATEGORIES.inProgress },
  { name: 'Resolved', category: STATE_CATEGORIES.inProgress },
  { name: 'Closed', category: STATE_CATEGORIES.completed },
  { name: 'Removed', category: STATE_CATEGORIES.removed },
];

const same = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();

/** The States to judge by: the type's own, or Agile's when none are known. */
const known = (states: readonly WorkItemTypeState[]) => (states.length > 0 ? states : AGILE_STATES);

/** The category of a State among a type's States, without regard to case; null for a State the type does not have. */
export function categoryOf(states: readonly WorkItemTypeState[], state: string): string | null {
  return known(states).find((each) => same(each.name, state))?.category ?? null;
}

/** The first of a type's States in the category, by the name its process writes it with; null when it has none there. */
export function firstStateIn(states: readonly WorkItemTypeState[], category: StateCategory): string | null {
  return known(states).find((each) => same(each.category, category))?.name ?? null;
}

/** The name a State is given where a type has no State in the Resolved category, and the categories such a State may not be in. */
const RESOLVED_NAME = 'Resolved';
const NOT_RESOLVED: readonly StateCategory[] = [STATE_CATEGORIES.proposed, STATE_CATEGORIES.completed, STATE_CATEGORIES.removed];

/**
 * A type's Resolved State, the one rule for it: the first State of the Resolved category; for a
 * type with none there, the State named Resolved (without regard to case) when it is not in the
 * Proposed, Completed or Removed category. In the Agile process a User Story's and a Feature's
 * Resolved is in the InProgress category, and only a Bug's is in Resolved, so the name is needed.
 * Null for a type with neither (a Scrum Product Backlog Item, an Agile Task).
 */
export function resolvedStateOf(states: readonly WorkItemTypeState[]): string | null {
  const all = known(states);
  const named = all.find((each) => same(each.name, RESOLVED_NAME));
  return firstStateIn(all, STATE_CATEGORIES.resolved) ?? (named !== undefined && !NOT_RESOLVED.some((category) => same(named.category, category)) ? named.name : null);
}

/**
 * Whether a work item in this State is Resolved now: its State is its type's Resolved State
 * (`resolvedStateOf`), or any State of the Resolved category. A type with two States there
 * (Fixed, then Verified) is moved to the first, and an item in either is Resolved.
 */
export function isResolvedState(states: readonly WorkItemTypeState[], state: string): boolean {
  const resolved = resolvedStateOf(states);
  const category = categoryOf(states, state);
  return (resolved !== null && same(resolved, state)) || (category !== null && same(category, STATE_CATEGORIES.resolved));
}

/** The State in progress a work item is set to when work on it starts, or starts again: the type's first in progress that is not its Resolved State. */
export function activeStateOf(states: readonly WorkItemTypeState[]): string | null {
  const resolved = resolvedStateOf(states);
  return known(states).find((each) => same(each.category, STATE_CATEGORIES.inProgress) && (resolved === null || !same(each.name, resolved)))?.name ?? null;
}

/** Where the factory moves a work item: back in progress, to its Resolved State, or to its Completed State. */
export type StateGoal = 'active' | 'resolved' | 'closed';

/** The State the factory moves an item of a type to for a goal, or null when the type has none: `activeStateOf`, `resolvedStateOf`, or the first of the Completed category. */
export function goalStateOf(states: readonly WorkItemTypeState[], goal: StateGoal): string | null {
  return goal === 'resolved' ? resolvedStateOf(states) : goal === 'active' ? activeStateOf(states) : firstStateIn(states, STATE_CATEGORIES.completed);
}

/**
 * What moving a work item toward a goal takes, by its type's States: the State to move it to,
 * or that it is there already (in the State it is in), or that its type has no such State.
 * In progress is any State in progress but the Resolved State; Resolved is the Resolved State
 * alone; Closed is any State of the Completed category, and the first of them to move to.
 */
export function stateToward(states: readonly WorkItemTypeState[], current: string, goal: StateGoal): { to: string } | { already: string } | { none: true } {
  const category = categoryOf(states, current);
  const target = goalStateOf(states, goal);
  if (target === null) {
    return { none: true };
  }
  const there =
    goal === 'resolved'
      ? isResolvedState(states, current)
      : goal === 'active'
        ? category !== null && same(category, STATE_CATEGORIES.inProgress) && !isResolvedState(states, current)
        : category !== null && same(category, STATE_CATEGORIES.completed);
  return there ? { already: current } : { to: target };
}

/**
 * The State a work item moves to when work starts on it, or null to leave it as it is: one
 * that is still proposed (New, in Agile) goes to its type's first State in progress (Active).
 * One in any other State is left alone, whoever put it there, and so is one whose State its
 * type does not list, and one whose type has no State in progress.
 */
export function stateOnStart(current: string, states: readonly WorkItemTypeState[]): string | null {
  const category = categoryOf(states, current);
  return category !== null && same(category, STATE_CATEGORIES.proposed) ? activeStateOf(states) : null;
}

/** The comment that says a work item could not be moved to a State, with what Azure DevOps answered. */
export const stateNotSetComment = (name: string, state: string, reason: string) =>
  `${literalText(name)} could not move this work item to **${literalText(state)}**, and went on with its work without that.\n\n${reason}\n\nIf the work item should be ${literalText(state)}, set its State by hand.`;

/** How a move ended: the State and revision it left the work item at, or why it was not made. */
export type MoveOutcome = { moved: true; state: string; rev: number } | { moved: false; error: string };

/** What a move needs: the change of State, and the work item's comments for a refusal. */
export type StateMover = Pick<WorkItemStateGateway, 'setWorkItemState'> & Pick<WorkItemGateway, 'addComment'>;

/**
 * Moves a work item to a State. A move that Azure DevOps refuses (a State its type does not
 * have, a rule of its process, a permission), or that fails any other way, is said in a comment
 * on the work item and logged, and the outcome says why: nothing is thrown, so the caller's
 * work goes on. `name` is what the deployment calls the factory.
 */
export async function moveWorkItem(mover: StateMover, move: { project: string; id: number; state: string; name: string }, log: Logger): Promise<MoveOutcome> {
  const { project, id, state } = move;
  try {
    const moved = await mover.setWorkItemState(project, id, state);
    log.info({ workItemId: id, state: moved.state, rev: moved.rev }, 'moved the work item to the State');
    return { moved: true, state: moved.state, rev: moved.rev };
  } catch (error) {
    const reason = messageOf(error);
    log.warn({ err: error, workItemId: id, state }, 'the work item could not be moved to the State; the work goes on without it');
    await mover.addComment(project, id, stateNotSetComment(move.name, state, reason)).catch((failure: unknown) => log.warn({ err: failure, workItemId: id }, 'could not post the comment saying the State was not set'));
    return { moved: false, error: reason };
  }
}

/**
 * Marks a work item as started, when work begins on it: reads its type's States and moves it
 * as `stateOnStart` says, once, since an item it has moved is no longer proposed. Returns null
 * for a work item left as it is. A type whose States cannot be read is judged by Agile's, and
 * a move Azure DevOps then refuses is commented as any other (`moveWorkItem`).
 */
export async function markStarted(
  mover: StateMover & Pick<WorkItemStateGateway, 'typeStates'>,
  item: { project: string; id: number; type: string; state: string },
  name: string,
  log: Logger,
): Promise<MoveOutcome | null> {
  let states: WorkItemTypeState[] = [];
  try {
    states = await mover.typeStates(item.project, item.type);
  } catch (error) {
    log.warn({ err: error, workItemId: item.id, type: item.type }, "the work item type's States could not be read; it is judged by the Agile process's");
  }
  const state = stateOnStart(item.state, states);
  return state === null ? null : moveWorkItem(mover, { project: item.project, id: item.id, state, name }, log);
}
