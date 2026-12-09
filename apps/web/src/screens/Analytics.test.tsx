// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AnalyticsView } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred, fakeApi, refuse, renderAs, setupUser } from '../testing.js';
import { Analytics } from './Analytics.js';

// Nothing on the screen sends a change, so the tests look as a viewer, in UTC unless a test says otherwise.
const render = (ui: ReactElement, timeZone = 'UTC') => renderAs('viewer', ui, { timeZone });

afterEach(() => {
  vi.useRealTimers();
});

const empty: AnalyticsView = {
  days: 14,
  timeZone: 'UTC',
  totals: { jobs: 0, succeeded: 0, failed: 0, cancelled: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  referenceSuite: { jobs: 0, costUsd: 0 },
  byDay: [
    { day: '2026-11-11', jobs: 0, costUsd: 0, referenceSuiteCostUsd: 0 },
    { day: '2026-11-24', jobs: 0, costUsd: 0, referenceSuiteCostUsd: 0 },
  ],
  byStage: [],
  byProject: [],
  byModel: [],
  quality: { workItems: 0, implemented: 0, reworked: 0, reworkRate: null, fixJobs: 0, addressJobs: 0, codeJobs: 0, codeJobsSucceeded: 0, pullRequests: 0, costPerPullRequestUsd: null, jobsPerWorkItem: null },
};

const full: AnalyticsView = {
  days: 14,
  timeZone: 'UTC',
  totals: { jobs: 1234, succeeded: 30, failed: 10, cancelled: 4, costUsd: 61.7, inputTokens: 2_500_000, outputTokens: 45_678, cacheReadTokens: 1_900_000, cacheWriteTokens: 12_000 },
  referenceSuite: { jobs: 0, costUsd: 0 },
  byDay: [
    { day: '2026-11-11', jobs: 2, costUsd: 3, referenceSuiteCostUsd: 0 },
    { day: '2026-11-12', jobs: 4, costUsd: 12.5, referenceSuiteCostUsd: 0 },
    { day: '2026-11-24', jobs: 0, costUsd: 0, referenceSuiteCostUsd: 0 },
  ],
  byStage: [
    { stage: 'implement', jobs: 10, succeeded: 8, failed: 2, costUsd: 20, averageTurns: 12.46 },
    { stage: 'fix', jobs: 3, succeeded: 3, failed: 0, costUsd: 5, averageTurns: 6 },
    { stage: 'retired-stage', jobs: 1, succeeded: 0, failed: 1, costUsd: 0.1, averageTurns: 2 },
  ],
  byProject: [{ project: 'Contoso Web', jobs: 14, costUsd: 25.1 }],
  byModel: [{ model: 'claude-opus-5-5', jobs: 9, costUsd: 22.4 }],
  quality: { workItems: 8, implemented: 4, reworked: 1, reworkRate: 0.25, fixJobs: 3, addressJobs: 2, codeJobs: 12, codeJobsSucceeded: 9, pullRequests: 5, costPerPullRequestUsd: 4.2, jobsPerWorkItem: 2.5 },
};

/** The text of one figure in the row of totals, found by its name: its label, value and note run together. */
const total = (label: string) => within(screen.getByRole('region', { name: 'Totals' })).getByRole('group', { name: label }).textContent;
/** One of the cards below them, found by its name. */
const cardOf = (name: string) => screen.getByRole('region', { name });
/** The terms of a card's list paired with their values. */
const facts = (heading: string) => {
  const card = within(cardOf(heading));
  const terms = card.getAllByRole('term').map((term) => term.textContent);
  const values = card.getAllByRole('definition').map((value) => value.textContent);
  return Object.fromEntries(terms.map((term, index) => [term, values[index]]));
};

describe('Analytics', () => {
  it('says it is loading until the figures arrive, and asks for 14 days first', async () => {
    const pending = deferred<AnalyticsView>();
    const api = fakeApi({ 'GET /api/analytics': () => pending.promise });
    render(<Analytics />);

    expect(screen.getByRole('heading', { name: 'Analytics' })).toBeTruthy();
    expect(screen.getByText('Loading.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Totals' })).toBeNull();

    pending.resolve(full);
    expect(await screen.findByRole('region', { name: 'Totals' })).toBeTruthy();
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(api.calls).toEqual([{ method: 'GET', path: '/api/analytics?days=14', body: undefined }]);
    expect(api.unanswered).toEqual([]);
  });

  it('shows the reason instead of loading when the server refuses the figures', async () => {
    fakeApi({ 'GET /api/analytics': refuse(500, 'The figures could not be worked out.') });
    render(<Analytics />);

    expect((await screen.findByRole('alert')).textContent).toBe('The figures could not be worked out.');
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Totals' })).toBeNull();
  });

  it('shows dashes and says there was nothing in a period with no jobs', async () => {
    fakeApi({ 'GET /api/analytics': empty });
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    expect(total('Jobs')).toBe('Jobs0in the last 14 days');
    expect(total('Success rate')).toBe('Success rate–0 succeeded, 0 failed');
    expect(total('Estimated spend')).toBe('Estimated spend$0.00at API rates');
    expect(total('Average per job')).toBe('Average per job–estimated');
    expect(screen.getByText('No spend in this period.')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    for (const heading of ['By stage', 'By model', 'By project']) {
      expect(within(cardOf(heading)).getByText('No jobs in this period.')).toBeTruthy();
    }
    expect(facts('Quality')).toEqual({
      'Work items worked on': '0',
      'Rework rate': '–',
      'Code jobs that passed': '–',
      'Build fixes': '0',
      'Review rounds addressed': '0',
      'Cost per pull request': '–',
      'Jobs per work item': '–',
    });
  });

  it('shows the totals for the period', async () => {
    fakeApi({ 'GET /api/analytics': full });
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    expect(total('Jobs')).toBe('Jobs1,234in the last 14 days');
    expect(total('Success rate')).toBe('Success rate75%30 succeeded, 10 failed');
    expect(total('Estimated spend')).toBe('Estimated spend$61.70at API rates');
    expect(total('Average per job')).toBe('Average per job$0.05estimated');
    expect(total('Output tokens')).toBe('Output tokens45,6782.5M input');
  });

  it('draws the spend per day with its highest day named, and offers the same days as a table', async () => {
    fakeApi({ 'GET /api/analytics': full });
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    const card = within(cardOf('Estimated spend per day'));
    expect(card.getByRole('img', { name: 'Estimated spend per day, highest $12.50' })).toBeTruthy();
    expect(card.queryByText('No spend in this period.')).toBeNull();
    expect(card.getByText('Show as a table')).toBeTruthy();
    const rows = within(card.getByRole('table')).getAllByRole('row');
    expect(within(rows[0]!).getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Day', 'Jobs', 'Est. cost']);
    expect(rows.slice(1).map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent))).toEqual([
      ['11 Nov', '2', '$3.00'],
      ['12 Nov', '4', '$12.50'],
      ['24 Nov', '0', '$0.00'],
    ]);
    // The first and last day are also written under the chart.
    expect(card.getAllByText('11 Nov')).toHaveLength(2);
    expect(card.getAllByText('24 Nov')).toHaveLength(2);
  });

  it('breaks the spend down by stage, model and project', async () => {
    fakeApi({ 'GET /api/analytics': full });
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    const stages = within(cardOf('By stage'));
    expect(stages.getByText('Implement').parentElement!.textContent).toBe('Implement$20.00');
    expect(stages.getByText('10 jobs, 8 succeeded, 2 failed, 12.5 turns on average')).toBeTruthy();
    expect(stages.getByText('Fix build').parentElement!.textContent).toBe('Fix build$5.00');
    expect(stages.getByText('3 jobs, 3 succeeded, 0 failed, 6.0 turns on average')).toBeTruthy();
    // A stage the dashboard has no name for is shown as the server named it.
    expect(stages.getByText('retired-stage').parentElement!.textContent).toBe('retired-stage$0.10');
    expect(stages.queryByText('No jobs in this period.')).toBeNull();

    expect(within(cardOf('By model')).getByText('claude-opus-5-5').parentElement!.parentElement!.textContent).toBe('claude-opus-5-5$22.409 jobs');
    expect(within(cardOf('By project')).getByText('Contoso Web').parentElement!.parentElement!.textContent).toBe('Contoso Web$25.1014 jobs');
  });

  it('shows the quality figures, each rate with the counts behind it', async () => {
    fakeApi({ 'GET /api/analytics': full });
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    expect(facts('Quality')).toEqual({
      'Work items worked on': '8',
      'Rework rate': '25% (1 of 4)',
      'Code jobs that passed': '75% (9 of 12)',
      'Build fixes': '3',
      'Review rounds addressed': '2',
      'Cost per pull request': '$4.20 (5)',
      'Jobs per work item': '2.5',
    });
    expect(within(cardOf('Quality')).getByText(/Whether a pull request was merged is not known here\./)).toBeTruthy();
  });

  it('shows the tokens used and how the jobs ended, counting the ones still to finish', async () => {
    fakeApi({ 'GET /api/analytics': full });
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    expect(facts('Tokens')).toEqual({ Input: '2.5M', Output: '45,678', 'Cache read': '1.9M', 'Cache write': '12,000' });
    // Written like the totals above them, with a comma in a thousand.
    expect(facts('Outcomes')).toEqual({ Succeeded: '30', Failed: '10', Cancelled: '4', 'Still queued or running': '1,190' });
  });

  it('writes one job in the singular wherever jobs are counted', async () => {
    const one: AnalyticsView = {
      ...full,
      byDay: [{ day: '2026-11-11', jobs: 1, costUsd: 3, referenceSuiteCostUsd: 0 }],
      byStage: [{ stage: 'plan', jobs: 1, succeeded: 1, failed: 0, costUsd: 3, averageTurns: 4 }],
      byProject: [{ project: 'Contoso Web', jobs: 1, costUsd: 3 }],
      byModel: [{ model: 'claude-opus-5-5', jobs: 1, costUsd: 3 }],
    };
    fakeApi({ 'GET /api/analytics': one });
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    expect(within(cardOf('By stage')).getByText('1 job, 1 succeeded, 0 failed, 4.0 turns on average')).toBeTruthy();
    expect(within(cardOf('By model')).getByText('1 job')).toBeTruthy();
    expect(within(cardOf('By project')).getByText('1 job')).toBeTruthy();
    expect(within(cardOf('Estimated spend per day')).getByTitle('11 Nov: $3.00, 1 job')).toBeTruthy();
    expect(document.body.textContent).not.toContain('1 jobs');
  });

  it('says the figures on screen are those of the old period until the new ones arrive', async () => {
    const thirty = deferred<AnalyticsView>();
    fakeApi({ 'GET /api/analytics': (call: { path: string }) => (call.path.endsWith('days=30') ? thirty.promise : full) });
    const user = setupUser();
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });
    const report = screen.getByRole('region', { name: 'Totals' }).parentElement!;
    expect(screen.queryByRole('status')).toBeNull();
    expect(report.getAttribute('aria-busy')).toBe('false');

    await user.click(screen.getByRole('button', { name: '30 days' }));

    // The figures of the last 14 days are still there, marked as on their way out.
    expect(screen.getByRole('status').textContent).toBe('Loading the last 30 days. The figures below are still those of the last 14 days.');
    expect(report.getAttribute('aria-busy')).toBe('true');
    expect(total('Jobs')).toBe('Jobs1,234in the last 14 days');

    thirty.resolve({ ...full, days: 30, totals: { ...full.totals, jobs: 2000 } });
    await waitFor(() => expect(total('Jobs')).toBe('Jobs2,000in the last 30 days'));
    expect(screen.queryByRole('status')).toBeNull();
    expect(report.getAttribute('aria-busy')).toBe('false');
  });

  it('shows the reason, not that it is loading, when the figures for a newly chosen period are refused', async () => {
    fakeApi({ 'GET /api/analytics': (call: { path: string }) => (call.path.endsWith('days=7') ? refuse(500, 'The figures could not be read.') : full) });
    const user = setupUser();
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    await user.click(screen.getByRole('button', { name: '7 days' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The figures could not be read.');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers 7, 14 and 30 days, and asks the server again for the period chosen', async () => {
    const api = fakeApi({ 'GET /api/analytics': (call: { path: string }) => ({ ...full, days: Number(call.path.split('days=')[1]) }) satisfies AnalyticsView });
    const user = setupUser();
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    const period = within(screen.getByRole('group', { name: 'Period' }));
    expect(period.getAllByRole('button').map((button) => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([
      ['7 days', 'false'],
      ['14 days', 'true'],
      ['30 days', 'false'],
    ]);

    await user.click(period.getByRole('button', { name: '30 days' }));

    await waitFor(() => expect(total('Jobs')).toBe('Jobs1,234in the last 30 days'));
    expect(period.getByRole('button', { name: '30 days' }).getAttribute('aria-pressed')).toBe('true');
    expect(period.getByRole('button', { name: '14 days' }).getAttribute('aria-pressed')).toBe('false');

    await user.click(period.getByRole('button', { name: '7 days' }));

    await waitFor(() => expect(total('Jobs')).toBe('Jobs1,234in the last 7 days'));
    expect(api.calls.map((call) => call.path)).toEqual(['/api/analytics?days=14', '/api/analytics?days=30', '/api/analytics?days=7']);
    expect(api.unanswered).toEqual([]);
  });

  it('exports the jobs of the period chosen as CSV, from its first day in UTC', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'));
    fakeApi({ 'GET /api/analytics': full });
    const user = setupUser();
    render(<Analytics />);

    const link = screen.getByRole('link', { name: 'Export these jobs as CSV' });
    expect(link.getAttribute('href')).toBe('/api/jobs/export?format=csv&from=2026-11-11');
    expect(link.hasAttribute('download')).toBe(true);

    await user.click(screen.getByRole('button', { name: '7 days' }));
    expect(screen.getByRole('link', { name: 'Export these jobs as CSV' }).getAttribute('href')).toBe('/api/jobs/export?format=csv&from=2026-11-18');

    await user.click(screen.getByRole('button', { name: '30 days' }));
    expect(screen.getByRole('link', { name: 'Export these jobs as CSV' }).getAttribute('href')).toBe('/api/jobs/export?format=csv&from=2026-10-26');
  });

  describe("the factory's time zone", () => {
    const intro = () => screen.getByText(/^What the factory ran/).textContent;

    it('says the days are counted in UTC while that is the zone, as it is until one is set', async () => {
      fakeApi({ 'GET /api/analytics': empty });
      render(<Analytics />);

      await waitFor(() => expect(intro()).toBe("What the factory ran and what it would have cost at API rates. Days are counted in UTC, the factory's time zone."));
    });

    it("names the factory's zone, and the viewer's when it is another", async () => {
      fakeApi({ 'GET /api/analytics': { ...empty, timeZone: 'Asia/Kolkata' } });
      render(<Analytics />, 'America/New_York');

      await waitFor(() => expect(intro()).toBe("What the factory ran and what it would have cost at API rates. Days are counted in Asia/Kolkata, the factory's time zone, not in yours (America/New_York)."));
    });

    it("exports from the first day shown, a day of the factory's time zone", async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // Noon in UTC on 24 November is already the 25th at Kiritimati, 14 hours ahead.
      vi.setSystemTime(new Date('2026-11-24T12:00:00Z'));
      fakeApi({ 'GET /api/analytics': { ...empty, timeZone: 'Pacific/Kiritimati' } });
      render(<Analytics />);

      await waitFor(() => expect(intro()).toContain('Pacific/Kiritimati'));
      expect(screen.getByRole('link', { name: 'Export these jobs as CSV' }).getAttribute('href')).toBe('/api/jobs/export?format=csv&from=2026-11-12');
    });
  });
});

describe("Analytics: the reference suite's spend", () => {
  const withSuite: AnalyticsView = {
    ...full,
    referenceSuite: { jobs: 6, costUsd: 10.5 },
    byDay: [
      // The suite's spend on top of real work's makes 11 Nov the highest bar, though real work spent more on 12 Nov.
      { day: '2026-11-11', jobs: 2, costUsd: 3, referenceSuiteCostUsd: 10.5 },
      { day: '2026-11-12', jobs: 4, costUsd: 12.5, referenceSuiteCostUsd: 0 },
    ],
  };

  it('shows it apart from real work: a line under the spend, its own series in the chart and its own column', async () => {
    fakeApi({ 'GET /api/analytics': withSuite });
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    expect(total('Estimated spend')).toBe('Estimated spend$61.70at API ratesReference suite: $10.50, 6 jobs');
    const card = within(cardOf('Estimated spend per day'));
    expect(card.getByRole('img', { name: "Estimated spend per day, highest $13.50, the reference suite's apart from real work's" })).toBeTruthy();
    expect(within(card.getByRole('list', { name: 'Series' })).getAllByRole('listitem').map((item) => item.textContent?.trim())).toEqual(['Real work', 'Reference suite']);
    const rows = within(card.getByRole('table')).getAllByRole('row');
    expect(within(rows[0]!).getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Day', 'Jobs', 'Est. cost', 'Reference suite']);
    expect(within(rows[1]!).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['11 Nov', '2', '$3.00', '$10.50']);
  });

  it('says nothing of it in a period it did not run in', async () => {
    fakeApi({ 'GET /api/analytics': full });
    render(<Analytics />);
    await screen.findByRole('region', { name: 'Totals' });

    expect(total('Estimated spend')).toBe('Estimated spend$61.70at API rates');
    expect(screen.queryByRole('list', { name: 'Series' })).toBeNull();
  });
});
