// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobStatus, Stage, WorkItemSummary } from '@sigil-factory/shared';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { setupUser } from '../testing.js';
import { Board } from './Board.js';

const MINUTE = 60_000;
/** Active this many minutes ago, so a card reads `Active 3 min ago` whenever the test runs. */
const minutesAgo = (minutes: number) => Date.now() - minutes * MINUTE;

const item = (workItemId: number, stage: Stage, status: JobStatus, over: Partial<WorkItemSummary> = {}): WorkItemSummary => ({
  project: 'Contoso Web',
  workItemId,
  title: `Item ${workItemId}`,
  type: 'User Story',
  repo: 'sandbox-api',
  latest: { id: `job-${workItemId}`, stage, status, automatic: false, notBefore: null },
  jobs: 1,
  costUsd: 0.5,
  lastActivityAt: minutesAgo(10),
  referenceRunId: null,
  ...over,
});

const items: WorkItemSummary[] = [
  item(101, 'implement', 'running', { title: 'Add export', jobs: 3, costUsd: 1.75, lastActivityAt: minutesAgo(3) }),
  item(102, 'implement', 'failed', { repo: 'sandbox-web', lastActivityAt: minutesAgo(50) }),
  item(103, 'implement', 'succeeded', { lastActivityAt: minutesAgo(5) }),
  item(104, 'plan', 'queued'),
  // A work item whose jobs are from before types were kept, and which has no title either.
  item(7, 'fix', 'failed', { project: 'Acme Project', repo: 'web', title: null, type: null }),
  item(8, 'review', 'succeeded', { project: 'Acme Project', repo: 'sandbox-api', type: 'Bug' }),
];

const column = (name: string) => screen.getByRole('region', { name });
/** The work items of a column, top to bottom, by the name of each card's link. */
const cards = (name: string) => within(column(name)).queryAllByRole('listitem').map((card) => within(card).getByRole('link').textContent);
const options = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((option) => option.textContent);

describe('Board', () => {
  it('has a column for every stage, in order, each headed with its name and how many cards it holds', () => {
    render(<Board items={items} />);

    expect(screen.getAllByRole('region').map((region) => within(region).getByRole('heading', { level: 2 }).textContent)).toEqual(['Triage0', 'Refine0', 'Plan1', 'Implement3', 'Review1', 'Fix build1', 'Address review0', 'Add tests0', 'Release notes0']);
  });

  it('says so in a column that holds nothing, and keeps the column', () => {
    render(<Board items={items} />);

    for (const name of ['Triage', 'Refine', 'Address review', 'Add tests', 'Release notes']) {
      expect(within(column(name)).getByText('No work items')).toBeTruthy();
      expect(within(column(name)).queryByRole('list')).toBeNull();
    }
    expect(within(column('Plan')).queryByText('No work items')).toBeNull();
  });

  it('keeps all nine columns when there are no work items at all', () => {
    render(<Board items={[]} />);

    expect(screen.getAllByRole('region')).toHaveLength(9);
    expect(screen.getAllByText('No work items')).toHaveLength(9);
    expect(screen.queryAllByRole('listitem')).toEqual([]);
  });

  it('puts each work item in the column of its latest job, what needs a person first', () => {
    render(<Board items={items} />);

    expect(cards('Refine')).toEqual([]);
    expect(cards('Plan')).toEqual(['User Story #104 Item 104']);
    // Failed, then succeeded, then running, although the running one was active last.
    expect(cards('Implement')).toEqual(['User Story #102 Item 102', 'User Story #103 Item 103', 'User Story #101 Add export']);
    expect(cards('Review')).toEqual(['Bug #8 Item 8']);
    expect(cards('Fix build')).toEqual(['Work item #7 ']);
  });

  it('shows on a card the work item, where it lives, its status, its jobs, their cost and when it was last active', () => {
    render(<Board items={items} />);

    const running = screen.getByRole('link', { name: 'User Story #101 Add export' }).closest('li')!;
    expect(running.textContent).toBe('User Story #101 Add exportContoso Web / sandbox-apiRunning3 jobs, $1.75 estimatedActive 3 min ago');

    const failed = screen.getByRole('link', { name: 'Work item #7' }).closest('li')!;
    expect(failed.textContent).toBe('Work item #7 Acme Project / webFailed1 job, $0.50 estimatedActive 10 min ago');
  });

  it('links a card to the page of its work item, with the project name made safe for an address', () => {
    render(<Board items={items} />);

    expect(screen.getByRole('link', { name: 'User Story #101 Add export' }).getAttribute('href')).toBe('#/work-items/Contoso%20Web/101');
    expect(screen.getByRole('link', { name: 'Work item #7' }).getAttribute('href')).toBe('#/work-items/Acme%20Project/7');
    // The link is the only thing on a card to stop at with the keyboard.
    expect(within(column('Implement')).queryAllByRole('button')).toEqual([]);
  });

  it('words every status, a postponed job as waiting to retry, and marks an automatic review', () => {
    render(
      <Board
        items={[
          item(1, 'refine', 'queued'),
          item(2, 'plan', 'queued', { latest: { id: 'b', stage: 'plan', status: 'queued', automatic: false, notBefore: Date.now() + MINUTE } }),
          item(3, 'implement', 'cancelled'),
          item(4, 'review', 'succeeded', { latest: { id: 'd', stage: 'review', status: 'succeeded', automatic: true, notBefore: null } }),
        ]}
      />,
    );

    const card = (name: string) => screen.getByRole('link', { name }).closest('li')!;
    expect(within(card('User Story #1 Item 1')).getByText('Queued')).toBeTruthy();
    expect(within(card('User Story #2 Item 2')).getByText('Waiting to retry')).toBeTruthy();
    expect(within(card('User Story #3 Item 3')).getByText('Cancelled')).toBeTruthy();
    expect(card('User Story #4 Item 4').textContent).toContain('SucceededAutomatic');
    expect(within(card('User Story #1 Item 1')).queryByText('Automatic')).toBeNull();
  });

  it('counts one work item as one work item', () => {
    render(<Board items={[item(101, 'plan', 'succeeded')]} />);

    expect(screen.getByText('1 work item')).toBeTruthy();
    expect(document.body.textContent).not.toContain('1 work items');
  });

  it('offers the projects and repos the work items are in, and counts what is shown', () => {
    render(<Board items={items} />);

    expect(options('Project')).toEqual(['All projects', 'Acme Project', 'Contoso Web']);
    expect(options('Repo')).toEqual(['All repos', 'sandbox-api', 'sandbox-web', 'web']);
    expect(screen.getByRole('switch', { name: 'Needs a person' })).toHaveProperty('checked', false);
    expect(screen.getByText('6 work items')).toBeTruthy();
  });

  it('shows only the work items of the chosen project, and only its repos to choose from', async () => {
    const user = setupUser();
    render(<Board items={items} />);

    await user.selectOptions(screen.getByLabelText('Project'), 'Acme Project');

    expect(options('Repo')).toEqual(['All repos in the project', 'sandbox-api', 'web']);
    expect(cards('Implement')).toEqual([]);
    expect(cards('Plan')).toEqual([]);
    expect(cards('Review')).toEqual(['Bug #8 Item 8']);
    expect(cards('Fix build')).toEqual(['Work item #7 ']);
    expect(screen.getAllByRole('region')).toHaveLength(9);
    expect(screen.getByText('2 of 6 work items')).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('Project'), 'All projects');
    expect(cards('Implement')).toHaveLength(3);
    expect(screen.getByText('6 work items')).toBeTruthy();
  });

  it('shows only the work items of the chosen repo', async () => {
    const user = setupUser();
    render(<Board items={items} />);

    await user.selectOptions(screen.getByLabelText('Repo'), 'sandbox-api');

    expect(cards('Plan')).toEqual(['User Story #104 Item 104']);
    expect(cards('Implement')).toEqual(['User Story #103 Item 103', 'User Story #101 Add export']);
    expect(cards('Review')).toEqual(['Bug #8 Item 8']);
    expect(cards('Fix build')).toEqual([]);
    expect(screen.getByText('4 of 6 work items')).toBeTruthy();
  });

  it('clears the repo when the newly chosen project does not have it, and keeps it when it does', async () => {
    const user = setupUser();
    render(<Board items={items} />);

    await user.selectOptions(screen.getByLabelText('Repo'), 'sandbox-api');
    await user.selectOptions(screen.getByLabelText('Project'), 'Acme Project');
    expect(screen.getByLabelText('Repo')).toHaveProperty('value', 'sandbox-api');
    expect(screen.getByText('1 of 6 work items')).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('Repo'), 'web');
    await user.selectOptions(screen.getByLabelText('Project'), 'Contoso Web');
    expect(screen.getByLabelText('Repo')).toHaveProperty('value', '');
    expect(cards('Implement')).toHaveLength(3);
    expect(screen.getByText('4 of 6 work items')).toBeTruthy();
  });

  it('shows only what needs a person when asked: failed, or succeeded and waiting to be read', async () => {
    const user = setupUser();
    render(<Board items={items} />);

    await user.click(screen.getByRole('switch', { name: 'Needs a person' }));

    expect(screen.getByRole('switch', { name: 'Needs a person' })).toHaveProperty('checked', true);
    expect(cards('Plan')).toEqual([]);
    expect(cards('Implement')).toEqual(['User Story #102 Item 102', 'User Story #103 Item 103']);
    expect(cards('Review')).toEqual(['Bug #8 Item 8']);
    expect(cards('Fix build')).toEqual(['Work item #7 ']);
    expect(screen.getByText('4 of 6 work items')).toBeTruthy();

    await user.click(screen.getByRole('switch', { name: 'Needs a person' }));
    expect(cards('Plan')).toEqual(['User Story #104 Item 104']);
  });

  it('keeps the filters and the order of cards when the work items are loaded again', async () => {
    const user = setupUser();
    const { rerender } = render(<Board items={items} />);
    await user.selectOptions(screen.getByLabelText('Project'), 'Contoso Web');

    // The same work items in another order, as a refresh may send them, with one now finished.
    rerender(<Board items={[...items].reverse().map((entry) => (entry.workItemId === 104 ? item(104, 'plan', 'succeeded') : entry))} />);

    expect(screen.getByLabelText('Project')).toHaveProperty('value', 'Contoso Web');
    expect(cards('Implement')).toEqual(['User Story #102 Item 102', 'User Story #103 Item 103', 'User Story #101 Add export']);
    expect(within(column('Plan')).getByText('Succeeded')).toBeTruthy();
    expect(cards('Fix build')).toEqual([]);
  });
});

describe("Board: the reference suite's work items", () => {
  it('labels a card of the suite, linking to its run, and only that one', () => {
    render(<Board items={[item(201, 'plan', 'succeeded', { referenceRunId: 'gywjx' }), item(202, 'plan', 'succeeded')]} />);

    // Each card is found by its own work item link, not by its place: the order follows each card's last activity.
    const card = (name: string) => within(column('Plan')).getByRole('link', { name }).closest('li')!;
    expect(within(card('User Story #201 Item 201')).getByRole('link', { name: 'Reference suite, run gywjx' }).getAttribute('href')).toBe('#/validation/gywjx');
    expect(within(card('User Story #202 Item 202')).queryByRole('link', { name: /Reference suite/ })).toBeNull();
  });
});
