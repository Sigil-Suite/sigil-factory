// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type JobStatus, type Stage, type WorkItemSummary } from '@sigil-factory/shared';
import { plural, STATUS_LABELS } from './format.js';

/**
 * What the Work items screen decides without asking anyone: which of its two views an
 * address means, which work items a set of filters keeps, and where each one sits on the
 * board. No I/O, so every rule here has a unit test.
 */

export type WorkItemsView = 'list' | 'board';

/** The key the chosen view is remembered under in the browser. */
export const VIEW_KEY = 'sf-work-items-view';

/**
 * The view an address asks for: `/work-items/board` or `/work-items/list`. Null for
 * `/work-items` alone and for anything else, where the remembered choice decides.
 */
export function viewFromRoute(route: string): WorkItemsView | null {
  const named = /^\/work-items\/(list|board)\/?$/.exec(route)?.[1];
  return named === 'list' || named === 'board' ? named : null;
}

/** The address of a view, to link to or to share. */
export const viewHref = (view: WorkItemsView) => `#/work-items/${view}`;

/** What was remembered, read back: anything but `board` is the list. */
export const rememberedView = (stored: string | null | undefined): WorkItemsView => (stored === 'board' ? 'board' : 'list');

/**
 * Whether a work item is waiting for a person: its latest job failed, or it succeeded and
 * its result is waiting to be read.
 */
export const needsPerson = (item: WorkItemSummary) => item.latest.status === 'failed' || item.latest.status === 'succeeded';

/** The latest job's status in words. A queued job that was postponed is waiting to retry, as on the Jobs screen. */
export const statusText = (latest: WorkItemSummary['latest']) => (latest.status === 'queued' && latest.notBefore ? 'Waiting to retry' : STATUS_LABELS[latest.status]);

export interface BoardFilter {
  /** A project's name, or empty for every project. */
  project: string;
  /** A repo's name, or empty for every repo. */
  repo: string;
  /** Only the work items that need a person. */
  needsPerson: boolean;
}

export const NO_FILTER: BoardFilter = { project: '', repo: '', needsPerson: false };

export function filterItems(items: WorkItemSummary[], filter: BoardFilter): WorkItemSummary[] {
  return items.filter((item) => (!filter.project || item.project === filter.project) && (!filter.repo || item.repo === filter.repo) && (!filter.needsPerson || needsPerson(item)));
}

const sorted = (names: Iterable<string>) => [...new Set(names)].sort((a, b) => a.localeCompare(b));

/** The projects to choose from: those the work items are in, by name. */
export const projectsOf = (items: WorkItemSummary[]) => sorted(items.map((item) => item.project));

/** The repos to choose from: those of the chosen project's work items, or of every work item when none is chosen. */
export const reposOf = (items: WorkItemSummary[], project: string) => sorted(items.filter((item) => !project || item.project === project).map((item) => item.repo));

/**
 * The repo filter after the project filter changes. A repo the newly chosen project has no
 * work item in would match nothing, so it is cleared.
 */
export const repoAfterProject = (items: WorkItemSummary[], project: string, repo: string) => (!project || reposOf(items, project).includes(repo) ? repo : '');

/**
 * The order of cards in a column, by the latest job's status: first what needs a person
 * (failed, then succeeded), then what the factory is working on (running, then queued),
 * and last what was cancelled, which waits for nobody.
 */
const STATUS_ORDER: Record<JobStatus, number> = { failed: 0, succeeded: 1, running: 2, queued: 3, cancelled: 4 };

/**
 * Compares two cards of one column: by status group, then most recently active first.
 * Two cards active at the same moment keep a fixed order (project, then number), so that
 * a refresh never swaps them.
 */
export function compareCards(a: WorkItemSummary, b: WorkItemSummary): number {
  return STATUS_ORDER[a.latest.status] - STATUS_ORDER[b.latest.status] || b.lastActivityAt - a.lastActivityAt || a.project.localeCompare(b.project) || a.workItemId - b.workItemId;
}

export interface BoardColumn {
  stage: Stage;
  items: WorkItemSummary[];
}

/** The board: one column for every stage, in stage order, each holding the work items whose latest job is for that stage. */
export function boardColumns(items: WorkItemSummary[]): BoardColumn[] {
  return STAGES.map((stage) => ({ stage, items: items.filter((item) => item.latest.stage === stage).sort(compareCards) }));
}

/**
 * What to say when the server holds more work items than it sent: the screen then shows
 * only the most recently active ones, and filtering cannot find the rest. Null when
 * everything was sent.
 */
export function limitNote(shown: number, total: number): string | null {
  return total > shown ? `Only the ${shown} most recently active of ${total.toLocaleString('en-US')} work items are shown.` : null;
}

/** `1 job` or `3 jobs`. */
export const jobsText = (jobs: number) => plural(jobs, 'job');
