// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { JOB_STATUSES, STAGES, type JobStatus, type Stage, type WorkItemSummary } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { boardColumns, compareCards, filterItems, jobsText, limitNote, needsPerson, NO_FILTER, projectsOf, rememberedView, repoAfterProject, reposOf, statusText, viewFromRoute, viewHref } from './board.js';

const T0 = Date.UTC(2026, 10, 24, 12);

const item = (workItemId: number, stage: Stage, status: JobStatus, over: Partial<WorkItemSummary> = {}): WorkItemSummary => ({
  project: 'Contoso Web',
  workItemId,
  title: `Item ${workItemId}`,
  type: 'User Story',
  repo: 'sandbox-api',
  latest: { id: `job-${workItemId}`, stage, status, automatic: false, notBefore: null },
  jobs: 1,
  costUsd: 0.5,
  lastActivityAt: T0,
  referenceRunId: null,
  ...over,
});

const ids = (items: WorkItemSummary[]) => items.map((entry) => entry.workItemId);
/** The board's column for one stage. */
const columnOf = (items: WorkItemSummary[], stage: Stage) => boardColumns(items).find((column) => column.stage === stage)!;

describe('the view an address asks for', () => {
  it('reads the board and the list from the address', () => {
    expect(viewFromRoute('/work-items/board')).toBe('board');
    expect(viewFromRoute('/work-items/list')).toBe('list');
    expect(viewFromRoute('/work-items/board/')).toBe('board');
  });

  it('leaves the choice open for the screen on its own and for any other address', () => {
    for (const route of ['/work-items', '/work-items/', '/', '/work-items/boards', '/work-items/board/12', '/work-items/Contoso%20Web/101', '/jobs/board']) {
      expect(viewFromRoute(route)).toBeNull();
    }
  });

  it('gives each view an address that reads back as that view', () => {
    expect(viewHref('board')).toBe('#/work-items/board');
    expect(viewHref('list')).toBe('#/work-items/list');
    expect(viewFromRoute(viewHref('board').slice(1))).toBe('board');
    expect(viewFromRoute(viewHref('list').slice(1))).toBe('list');
  });

  it('remembers the board, and takes anything else for the list', () => {
    expect(rememberedView('board')).toBe('board');
    expect(rememberedView('list')).toBe('list');
    expect(rememberedView(null)).toBe('list');
    expect(rememberedView(undefined)).toBe('list');
    expect(rememberedView('kanban')).toBe('list');
  });
});

describe('what a card says', () => {
  it('needs a person when its latest job failed or succeeded, and not otherwise', () => {
    expect(JOB_STATUSES.filter((status) => needsPerson(item(1, 'plan', status)))).toEqual(['succeeded', 'failed']);
  });

  it('words each status as the other screens do, and a postponed job as waiting to retry', () => {
    const words = (status: JobStatus, notBefore: number | null = null) => statusText({ id: 'a', stage: 'plan', status, automatic: false, notBefore });

    expect(JOB_STATUSES.map((status) => words(status))).toEqual(['Queued', 'Running', 'Succeeded', 'Failed', 'Cancelled']);
    expect(words('queued', T0)).toBe('Waiting to retry');
    // Only a queued job waits to retry: one that has started keeps its own word.
    expect(words('running', T0)).toBe('Running');
  });

  it('counts one job as a job', () => {
    expect([0, 1, 2].map(jobsText)).toEqual(['0 jobs', '1 job', '2 jobs']);
  });
});

describe('filtering', () => {
  const items = [
    item(1, 'plan', 'succeeded'),
    item(2, 'implement', 'running', { repo: 'sandbox-web' }),
    item(3, 'fix', 'failed', { project: 'Acme Project', repo: 'web' }),
    item(4, 'review', 'queued', { project: 'Acme Project', repo: 'sandbox-api' }),
    item(5, 'refine', 'cancelled'),
  ];

  it('keeps everything when nothing is chosen', () => {
    expect(filterItems(items, NO_FILTER)).toEqual(items);
  });

  it('keeps the work items of a project, of a repo, or of both', () => {
    expect(ids(filterItems(items, { ...NO_FILTER, project: 'Acme Project' }))).toEqual([3, 4]);
    expect(ids(filterItems(items, { ...NO_FILTER, repo: 'sandbox-api' }))).toEqual([1, 4, 5]);
    expect(ids(filterItems(items, { ...NO_FILTER, project: 'Acme Project', repo: 'sandbox-api' }))).toEqual([4]);
    expect(filterItems(items, { ...NO_FILTER, project: 'Contoso Web', repo: 'web' })).toEqual([]);
  });

  it('keeps only what needs a person when asked, together with the other filters', () => {
    expect(ids(filterItems(items, { ...NO_FILTER, needsPerson: true }))).toEqual([1, 3]);
    expect(ids(filterItems(items, { project: 'Contoso Web', repo: '', needsPerson: true }))).toEqual([1]);
  });

  it('offers each project once, by name', () => {
    expect(projectsOf(items)).toEqual(['Acme Project', 'Contoso Web']);
    expect(projectsOf([])).toEqual([]);
  });

  it('offers every repo once, or only those of the chosen project', () => {
    expect(reposOf(items, '')).toEqual(['sandbox-api', 'sandbox-web', 'web']);
    expect(reposOf(items, 'Contoso Web')).toEqual(['sandbox-api', 'sandbox-web']);
    expect(reposOf(items, 'Acme Project')).toEqual(['sandbox-api', 'web']);
    expect(reposOf(items, 'No Such Project')).toEqual([]);
  });

  it('clears the repo when the newly chosen project has no work item in it, and keeps it otherwise', () => {
    expect(repoAfterProject(items, 'Contoso Web', 'web')).toBe('');
    expect(repoAfterProject(items, 'Acme Project', 'web')).toBe('web');
    expect(repoAfterProject(items, 'Acme Project', 'sandbox-api')).toBe('sandbox-api');
    // Back to every project: whatever repo was chosen still stands.
    expect(repoAfterProject(items, '', 'web')).toBe('web');
    expect(repoAfterProject(items, 'Contoso Web', '')).toBe('');
  });
});

describe('the board', () => {
  it('has a column for every stage, in stage order, even with no work items', () => {
    expect(boardColumns([])).toEqual(STAGES.map((stage) => ({ stage, items: [] })));
  });

  it('puts each work item in the column of its latest job', () => {
    const columns = boardColumns([item(1, 'plan', 'succeeded'), item(2, 'address', 'running'), item(3, 'plan', 'running'), item(4, 'refine', 'queued'), item(5, 'release-notes', 'succeeded'), item(6, 'test', 'failed')]);

    expect(columns.map((column) => [column.stage, ids(column.items)])).toEqual([
      ['triage', []],
      ['refine', [4]],
      ['plan', [1, 3]],
      ['implement', []],
      ['review', []],
      ['fix', []],
      ['address', [2]],
      ['test', [6]],
      ['release-notes', [5]],
    ]);
  });

  it('orders a column: failed, succeeded, running, queued, cancelled, whatever order they arrive in', () => {
    const arriving = [item(1, 'plan', 'cancelled'), item(2, 'plan', 'queued'), item(3, 'plan', 'running'), item(4, 'plan', 'succeeded'), item(5, 'plan', 'failed')];

    expect(ids(columnOf(arriving, 'plan').items)).toEqual([5, 4, 3, 2, 1]);
    expect(ids(columnOf([...arriving].reverse(), 'plan').items)).toEqual([5, 4, 3, 2, 1]);
  });

  it('puts the most recently active first within a status, and never ahead of a status that comes before', () => {
    const column = columnOf([
      item(1, 'implement', 'running', { lastActivityAt: T0 + 3_000 }),
      item(2, 'implement', 'failed', { lastActivityAt: T0 }),
      item(3, 'implement', 'failed', { lastActivityAt: T0 + 1_000 }),
      item(4, 'implement', 'running', { lastActivityAt: T0 + 4_000 }),
      item(5, 'implement', 'succeeded', { lastActivityAt: T0 + 9_000 }),
    ], 'implement');

    expect(ids(column.items)).toEqual([3, 2, 5, 4, 1]);
  });

  it('keeps a queued job that waits to retry with the other queued jobs', () => {
    const waiting = item(1, 'plan', 'queued', { lastActivityAt: T0 + 1_000, latest: { id: 'a', stage: 'plan', status: 'queued', automatic: false, notBefore: T0 + 60_000 } });

    expect(ids(columnOf([item(2, 'plan', 'queued'), waiting, item(3, 'plan', 'running')], 'plan').items)).toEqual([3, 1, 2]);
  });

  it('gives two cards active at the same moment a fixed order, by project and then number', () => {
    const tied = [item(9, 'plan', 'failed'), item(3, 'plan', 'failed'), item(9, 'plan', 'failed', { project: 'Acme Project' })];
    const order = (items: WorkItemSummary[]) => columnOf(items, 'plan').items.map((entry) => `${entry.project}/${entry.workItemId}`);

    expect(order(tied)).toEqual(['Acme Project/9', 'Contoso Web/3', 'Contoso Web/9']);
    expect(order([...tied].reverse())).toEqual(order(tied));
    expect(compareCards(tied[0]!, tied[0]!)).toBe(0);
  });

  it('does not reorder the list it was given', () => {
    const given = [item(1, 'plan', 'queued'), item(2, 'plan', 'failed')];
    boardColumns(given);

    expect(ids(given)).toEqual([1, 2]);
  });
});

describe('the limit', () => {
  it('says nothing when every work item was sent', () => {
    expect(limitNote(0, 0)).toBeNull();
    expect(limitNote(100, 100)).toBeNull();
    // Fewer on record than shown cannot happen for long; it is not worth a message.
    expect(limitNote(3, 2)).toBeNull();
  });

  it('says how many are shown of how many when the server holds more', () => {
    expect(limitNote(100, 101)).toBe('Only the 100 most recently active of 101 work items are shown.');
    expect(limitNote(100, 1234)).toBe('Only the 100 most recently active of 1,234 work items are shown.');
  });
});
