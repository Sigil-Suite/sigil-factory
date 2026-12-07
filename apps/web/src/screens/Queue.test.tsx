// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type CredentialView, type HealthView, type JobView } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { capacityView, CLAUDE_MODELS_ROUTES, deferred, fakeApi, jobView, NOT_CHECKED, refuse, renderAs, setupUser, VALIDATION_ROUTES, type FakeApi } from '../testing.js';
import { Queue } from './Queue.js';

// The tests here use the controls, so they are an administrator unless a test says who else is looking.
const render = (ui: ReactElement) => renderAs('admin', ui);

/** Noon in the viewer's own time zone. Only the clock is faked, so timers still run. */
const NOW = new Date(2026, 10, 24, 12, 0, 0).getTime();
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

const job = (over: Partial<JobView> = {}): JobView => jobView({ stage: 'implement', triggerTag: 'factory:implement', createdAt: NOW - 10 * MINUTE, ...over });

const credential = (over: Partial<CredentialView> = {}): CredentialView => ({ name: 'azure-devops-pat', stored: true, hint: 'abcd', readable: true, updatedAt: NOW - 2 * 60 * MINUTE, expiresAt: null, ...over });

const health = (over: Partial<HealthView> = {}): HealthView => ({
  factory: { running: true, reason: null },
  workers: { busy: 1, concurrency: 2 },
  capacity: capacityView(),
  paused: false,
  drain: null,
  poller: { lastPollAt: NOW - 10 * SECOND, intervalMs: 30_000, lastErrors: 0 },
  discovery: { lastRefreshAt: NOW - 5 * MINUTE, projects: 2, repos: 5, errors: 0 },
  webhooks: { configured: false, lastReceivedAt: null, receivedLastDay: 0 },
  credentialStore: 'unlocked',
  credentials: [credential(), credential({ name: 'claude-subscription-token', hint: 'wxyz' }), credential({ name: 'claude-api-key', stored: false, hint: '', readable: false, updatedAt: null })],
  limits: { maxCostPerJobUsd: null, dailyCostCapUsd: null },
  spendTodayUsd: 3.5,
  timeZone: 'UTC',
  queue: [],
  problems: [],
  audit: NOT_CHECKED,
  planTypes: { checkedAt: NOW - 2 * MINUTE, projects: [{ project: 'Contoso Labs', type: 'Plan', found: 'type', error: null }] },
  slack: { state: 'not-set-up', missing: ['the Slack app-level token', 'a Slack app channel'], since: null, lastError: null },
  ...over,
});

/** The text of one card in the row of health cards, found by its name: its label, value and note run together. */
const card = (label: string) => within(screen.getByRole('region', { name: 'Health' })).getByRole('group', { name: label }).textContent;
/** One of the cards below them, found by its name. */
const cardOf = (name: string) => within(screen.getByRole('region', { name }));
const rowsOf = (heading: string) =>
  within(cardOf(heading).getByRole('table'))
    .getAllByRole('row')
    .map((row) => within(row).getAllByRole(row.querySelector('th') ? 'columnheader' : 'cell').map((cell) => cell.textContent));

const show = async (view: HealthView, routes: Record<string, unknown> = {}) => {
  const api = fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': view, ...routes });
  render(<Queue />);
  await screen.findByRole('region', { name: 'Health' });
  return api;
};

describe('Queue and health', () => {
  it('says it is loading until the health arrives', async () => {
    const pending = deferred<HealthView>();
    const api = fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': () => pending.promise });
    render(<Queue />);

    expect(screen.getByRole('heading', { name: 'Queue and health' })).toBeTruthy();
    expect(screen.getByText('Loading.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();

    pending.resolve(health());
    expect(await screen.findByRole('region', { name: 'Health' })).toBeTruthy();
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('shows the reason instead of loading when the server refuses the health', async () => {
    fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': refuse(500, 'The health could not be read.') });
    render(<Queue />);

    expect((await screen.findByRole('alert')).textContent).toBe('The health could not be read.');
    expect(screen.queryByText('Loading.')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows a running factory: its workers, the poller, what it found, webhooks, the store and the spend', async () => {
    await show(health());

    expect(card('Factory')).toBe('FactoryRunning1 of 2 worker slots busy');
    expect(card('Azure DevOps poller')).toBe('Azure DevOps pollerCheckingLast pass 10 s ago, every 30 s');
    expect(card('Projects and repos')).toBe('Projects and repos2 projects, 5 reposRefreshed 5 min ago');
    expect(card('Webhooks')).toBe('WebhooksNot set upOptional. The poller finds tags within 30 seconds without them');
    expect(card('Credential store')).toBe('Credential storeUnlocked2 credentials stored');
    expect(card('Spend today')).toBe('Spend today$3.50No daily cap set');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says the factory is not running and why, and that the poller has stopped', async () => {
    await show(health({ factory: { running: false, reason: 'No Azure DevOps token is stored.' }, poller: { lastPollAt: null, intervalMs: 30_000, lastErrors: 0 } }));

    expect(card('Factory')).toBe('FactoryNot runningNo Azure DevOps token is stored.');
    expect(card('Azure DevOps poller')).toBe('Azure DevOps pollerStoppedLast pass never, every 30 s');
  });

  it('says how many errors the last pass of the poller had, and how many the refresh had', async () => {
    await show(health({ poller: { lastPollAt: NOW - 10 * SECOND, intervalMs: 30_000, lastErrors: 2 }, discovery: { lastRefreshAt: NOW - 3 * 60 * MINUTE, projects: 1, repos: 4, errors: 1 } }));

    expect(card('Azure DevOps poller')).toBe('Azure DevOps poller2 errors last passLast pass 10 s ago, every 30 s');
    expect(card('Projects and repos')).toBe('Projects and repos1 project, 4 reposRefreshed 3 h ago, 1 error');
  });

  it('writes one of anything in the singular', async () => {
    await show(health({ poller: { lastPollAt: NOW - 10 * SECOND, intervalMs: 30_000, lastErrors: 1 }, discovery: { lastRefreshAt: NOW - 5 * MINUTE, projects: 2, repos: 1, errors: 2 }, credentials: [credential()] }));

    expect(card('Azure DevOps poller')).toBe('Azure DevOps poller1 error last passLast pass 10 s ago, every 30 s');
    expect(card('Projects and repos')).toBe('Projects and repos2 projects, 1 repoRefreshed 5 min ago, 2 errors');
    expect(card('Credential store')).toBe('Credential storeUnlocked1 credential stored');
  });

  it('says where each enabled project writes its plans: into a Plan, a Task, nowhere, or that it could not be read', async () => {
    await show(
      health({
        planTypes: {
          checkedAt: NOW - 2 * MINUTE,
          projects: [
            { project: 'Contoso Labs', type: 'Plan', found: 'type', error: null },
            { project: 'Legacy', type: 'Plan', found: 'task', error: null },
            { project: 'Locked', type: 'Plan', found: 'refused', error: null },
            { project: 'Elsewhere', type: 'Implementation Plan', found: 'unknown', error: 'Azure DevOps answered 401' },
          ],
        },
      }),
    );

    const plans = cardOf('Plans as work items');
    expect(rowsOf('Plans as work items')).toEqual([
      ['Project', 'Plans go', 'Why'],
      ['Contoso Labs', 'In a Plan', 'Approved by moving the Plan to Approved; implement then starts by itself.'],
      ['Legacy', 'In a Task', 'The process has no work item type Plan, so plans go into a child Task, approved by adding factory:implement.'],
      ['Locked', 'Refused', 'The process has no work item type Plan, and the fallback to a Task is off: plan jobs here are refused.'],
      ['Elsewhere', 'Not known', 'Its work item types could not be read: Azure DevOps answered 401.'],
    ]);
    expect(plans.getByText(/^Checked 2 min ago\. The type is set under Plans and pull requests/)).toBeTruthy();
  });

  it('says the plan types are not checked yet before the factory has run, and that no project is on once it has', async () => {
    await show(health({ planTypes: { checkedAt: null, projects: [] } }));
    expect(cardOf('Plans as work items').getByText('Not checked yet: the factory checks each enabled project when it starts.')).toBeTruthy();
  });

  it('says no project is switched on when the check found none', async () => {
    await show(health({ planTypes: { checkedAt: NOW - MINUTE, projects: [] } }));
    expect(cardOf('Plans as work items').getByText('No project is switched on.')).toBeTruthy();
  });

  it('shows the plan types the same to a viewer, with nothing to change', async () => {
    fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': health() });
    renderAs('viewer', <Queue />);
    const plans = within(await screen.findByRole('region', { name: 'Plans as work items' }));
    expect(plans.getByText('In a Plan')).toBeTruthy();
    expect(plans.queryByRole('button')).toBeNull();
  });

  it('counts one worker slot as one worker slot', async () => {
    await show(health({ workers: { busy: 1, concurrency: 1 } }));

    expect(card('Factory')).toBe('FactoryRunning1 of 1 worker slot busy');
  });

  it('says the poller is late when it has missed more than four passes', async () => {
    await show(health({ poller: { lastPollAt: NOW - 121 * SECOND, intervalMs: 30_000, lastErrors: 0 } }));

    expect(card('Azure DevOps poller')).toBe('Azure DevOps pollerLateLast pass 2 min ago, every 30 s');
  });

  it('shows how many webhooks arrived in the last day when they are set up', async () => {
    await show(health({ webhooks: { configured: true, lastReceivedAt: NOW - 3 * MINUTE, receivedLastDay: 12 } }));

    expect(card('Webhooks')).toBe('WebhooksOn12 in the last day, last 3 min ago');
  });

  it('says when the credential store is locked', async () => {
    await show(health({ credentialStore: 'locked', credentials: [credential({ stored: false, hint: '', readable: false, updatedAt: null })] }));

    expect(card('Credential store')).toBe('Credential storeLocked0 credentials stored');
  });

  it('shows the spend against the daily cap when one is set', async () => {
    await show(health({ limits: { maxCostPerJobUsd: null, dailyCostCapUsd: 10 } }));

    expect(card('Spend today')).toBe('Spend today$3.50 of $10.00Estimated at API rates');
  });

  it('says new jobs wait until tomorrow once the daily cap is reached', async () => {
    await show(health({ limits: { maxCostPerJobUsd: null, dailyCostCapUsd: 10 }, spendTodayUsd: 10 }));

    expect(card('Spend today')).toBe('Spend today$10.00 of $10.00Daily cap reached: new jobs wait until tomorrow (UTC)');
  });

  it("names the factory's time zone as the one today's spend is counted in, for someone whose own zone is another", async () => {
    fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': health({ limits: { maxCostPerJobUsd: null, dailyCostCapUsd: 10 }, spendTodayUsd: 10, timeZone: 'Asia/Kolkata' }) });
    renderAs('viewer', <Queue />, { timeZone: 'America/New_York' });
    await screen.findByRole('region', { name: 'Health' });

    expect(card('Spend today')).toBe("Spend today$10.00 of $10.00Daily cap reached: new jobs wait until tomorrow (Asia/Kolkata)Days in Asia/Kolkata, the factory's time zone.");
  });

  it('says nothing of the zone to someone in it', async () => {
    fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': health({ timeZone: 'Asia/Kolkata' }) });
    renderAs('viewer', <Queue />, { timeZone: 'Asia/Kolkata' });
    await screen.findByRole('region', { name: 'Health' });

    expect(card('Spend today')).toBe('Spend today$3.50No daily cap set');
  });

  it('lists each credential: whether it is stored, how its value ends and when it was stored', async () => {
    await show(health({ credentials: [credential(), credential({ name: 'claude-subscription-token', hint: 'wxyz', readable: false }), credential({ name: 'claude-api-key', stored: false, hint: '', readable: false, updatedAt: null }), credential({ name: 'something-new', hint: '' })] }));

    expect(rowsOf('Credentials')).toEqual([
      ['Credential', 'State', 'Ends in', 'Stored', 'Expires'],
      ['Azure DevOps token', 'Stored', '…abcd', 'Today 10:00', '– '],
      ['Claude subscription token', 'Cannot be read', '…wxyz', 'Today 10:00', '– '],
      ['Claude API key', 'Not stored', '–', '–', '– '],
      ['something-new', 'Stored', '–', 'Today 10:00', '– '],
    ]);
    expect(cardOf('Credentials').getByRole('link', { name: 'Credentials' }).getAttribute('href')).toBe('#/credentials');
  });

  it('warns about a credential that expires within two weeks or has expired, and not one that is far off', async () => {
    const day = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
    const soon = NOW + 5 * DAY;
    const tomorrow = NOW + DAY - MINUTE;
    const past = NOW - DAY;
    const far = NOW + 60 * DAY;
    await show(
      health({
        credentials: [credential({ expiresAt: soon }), credential({ name: 'claude-subscription-token', expiresAt: past }), credential({ name: 'claude-api-key', expiresAt: far }), credential({ name: 'another-token', expiresAt: tomorrow })],
      }),
    );

    expect(rowsOf('Credentials').slice(1).map((cells) => [cells[0], cells[4]])).toEqual([
      ['Azure DevOps token', `${day(soon)} Expires in 5 days`],
      ['Claude subscription token', `${day(past)} Expired`],
      ['Claude API key', `${day(far)} `],
      ['another-token', `${day(tomorrow)} Expires within a day`],
    ]);
  });

  it('says the audit log has not been checked yet on a new installation', async () => {
    await show(health());

    expect(card('Audit log')).toBe('Audit logNot checked yetChecked a minute after the service starts, then once a day');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says the audit log is intact, how many entries were checked and when, and whether it is exported', async () => {
    const verification = { at: NOW - 3 * MINUTE, ok: true, entries: 1200, firstId: 1, lastId: 1200, start: { kind: 'origin' as const, firstId: 1 }, problem: null, against: null };
    const view = await show(health({ audit: { verification, export: NOT_CHECKED.export } }));
    expect(card('Audit log')).toBe('Audit logIntact1,200 entries checked 3 min ago, not exported');
    expect(view.unanswered).toEqual([]);
  });

  it('says where the audit log is exported', async () => {
    const verification = { at: NOW - 3 * MINUTE, ok: true, entries: 1, firstId: 1, lastId: 1, start: { kind: 'origin' as const, firstId: 1 }, problem: null, against: { folder: '/mnt/audit', files: 1, entries: 1 } };
    await show(health({ audit: { verification, export: { folder: '/mnt/audit', lastExport: { at: NOW - 3 * MINUTE, lastId: 1, entries: 1, files: 1 }, lastRunAt: NOW - 3 * MINUTE, failure: null } } }));

    expect(card('Audit log')).toBe('Audit logIntact1 entry checked 3 min ago, exported to /mnt/audit');
  });

  it('makes a failed check of the audit log hard to miss: an alert at the top, and the card says at which entry', async () => {
    const verification = { at: NOW - 3 * MINUTE, ok: false, entries: 11, firstId: 1, lastId: 11, start: null, problem: { kind: 'edited' as const, id: 12 }, against: null };
    await show(health({ audit: { verification, export: NOT_CHECKED.export } }));

    expect(card('Audit log')).toBe('Audit logCheck failedEntry 12 does not match its hash: it was changed after it was written.');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('The audit log failed its check. Entry 12 does not match its hash: it was changed after it was written. See the Audit screen.');
    expect(within(alert).getByRole('link', { name: 'Audit' }).getAttribute('href')).toBe('#/audit');
  });

  it('says so when the export of the audit log is failing, with the reason', async () => {
    const verification = { at: NOW - 3 * MINUTE, ok: true, entries: 5, firstId: 1, lastId: 5, start: { kind: 'origin' as const, firstId: 1 }, problem: null, against: null };
    await show(health({ audit: { verification, export: { folder: '/mnt/audit', lastExport: null, lastRunAt: null, failure: { at: NOW - MINUTE, message: 'The export folder /mnt/audit cannot be read.' } } } }));

    expect(card('Audit log')).toBe('Audit logExport failingThe export folder /mnt/audit cannot be read.');
  });

  describe('the Slack buttons', () => {
    const slackCard = () => within(within(screen.getByRole('region', { name: 'Health' })).getByRole('group', { name: 'Slack buttons' }));

    it('says what is missing while it is not set up, with what it is behind its Info button', async () => {
      await show(health());
      const user = setupUser();

      expect(card('Slack buttons')).toBe('Slack buttonsNot set upOptional. Needs the Slack app-level token and a Slack app channeli');
      expect(screen.queryByText(/Socket Mode/)).toBeNull();
      await user.click(slackCard().getByRole('button', { name: 'About: Slack buttons' }));
      expect(screen.getByRole('tooltip').textContent).toContain('Socket Mode, so it needs no public address');
    });

    it('names each missing part, one or three, and the Slack app when nothing is named', async () => {
      await show(health({ slack: { state: 'not-set-up', missing: ['the Slack bot token'], since: null, lastError: null } }));
      expect(slackCard().getByText('Optional. Needs the Slack bot token')).toBeTruthy();
    });

    it('names three missing parts in a list', async () => {
      await show(health({ slack: { state: 'not-set-up', missing: ['the Slack app-level token', 'the Slack bot token', 'a Slack app channel'], since: null, lastError: null } }));
      expect(slackCard().getByText('Optional. Needs the Slack app-level token, the Slack bot token and a Slack app channel')).toBeTruthy();
    });

    it('says only that it needs the Slack app when nothing is named', async () => {
      await show(health({ slack: { state: 'not-set-up', missing: [], since: null, lastError: null } }));
      expect(slackCard().getByText('Optional. Needs the Slack app')).toBeTruthy();
    });

    it('says it is connecting, then connected, and since when', async () => {
      await show(health({ slack: { state: 'connecting', missing: [], since: NOW - 5 * SECOND, lastError: null } }));
      expect(slackCard().getByText('Connecting')).toBeTruthy();
      expect(slackCard().getByText('Since 5 s ago')).toBeTruthy();
    });

    it('says it is connected, and since when', async () => {
      await show(health({ slack: { state: 'connected', missing: [], since: NOW - 3 * MINUTE, lastError: null } }));
      expect(slackCard().getByText('Connected')).toBeTruthy();
      expect(slackCard().getByText('Since 3 min ago')).toBeTruthy();
    });

    it('shows the last error while it reconnects, and leaves it out when there is none', async () => {
      await show(health({ slack: { state: 'reconnecting', missing: [], since: NOW - MINUTE, lastError: 'the connection closed (1006)' } }));
      expect(slackCard().getByText('Reconnecting')).toBeTruthy();
      expect(slackCard().getByText('Since 1 min ago: the connection closed (1006)')).toBeTruthy();
    });

    it('says since when it reconnects without an error', async () => {
      await show(health({ slack: { state: 'reconnecting', missing: [], since: NOW - MINUTE, lastError: null } }));
      expect(slackCard().getByText('Since 1 min ago')).toBeTruthy();
    });

    it('shows a viewer the same, with nothing to change', async () => {
      fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': health({ slack: { state: 'connected', missing: [], since: NOW - MINUTE, lastError: null } }) });
      renderAs('viewer', <Queue />);
      await screen.findByRole('region', { name: 'Health' });
      expect(slackCard().getByText('Connected')).toBeTruthy();
      expect(slackCard().getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['About: Slack buttons']);
    });
  });

  it('says so when nothing is running or waiting and no job has failed', async () => {
    await show(health());

    expect(cardOf('Queue').getByText('Nothing is running or waiting.')).toBeTruthy();
    expect(cardOf('Recent problems').getByText('No failed jobs.')).toBeTruthy();
    expect(cardOf('Queue').queryByRole('table')).toBeNull();
    expect(cardOf('Recent problems').queryByRole('table')).toBeNull();
  });

  it('lists the jobs that are running or waiting, with how long each has run or waited', async () => {
    await show(
      health({
        queue: [
          job({ id: '11111111-aaaa', status: 'running', startedAt: NOW - 2 * MINUTE }),
          job({ id: '22222222-bbbb', workItemId: 102, workItemTitle: null, stage: 'plan', notBefore: NOW + 60 * MINUTE }),
          job({ id: '33333333-cccc', workItemId: 103, workItemTitle: 'Fix sign-in', project: 'Other Project', repo: 'web', stage: 'fix' }),
        ],
      }),
    );

    expect(rowsOf('Queue')).toEqual([
      ['Job', 'Work item', 'Stage', 'Status', 'Waiting since'],
      ['job-11111111', 'User Story #101 Add exportContoso Web / sandbox-api', 'Implement', 'Running', 'Running 2m 00s'],
      ['job-22222222', 'User Story #102 Contoso Web / sandbox-api', 'Plan', 'Queued', 'Retries Today 13:00'],
      ['job-33333333', 'User Story #103 Fix sign-inOther Project / web', 'Fix build', 'Queued', 'Today 11:50'],
    ]);
    expect(cardOf('Queue').getByRole('link', { name: 'job-11111111' }).getAttribute('href')).toBe('#/jobs/11111111-aaaa');
    expect(cardOf('Queue').queryByText('Nothing is running or waiting.')).toBeNull();
  });

  it('says a review waiting for its pipeline run is waiting, for how long, and that it takes no worker slot', async () => {
    await show(
      health({
        queue: [
          job({ id: '11111111-aaaa', stage: 'review', status: 'running', startedAt: NOW - 12 * MINUTE, waiting: { for: 'pipeline', since: NOW - 7 * MINUTE, until: NOW + 33 * MINUTE, run: '20261206.3' } }),
          job({ id: '22222222-bbbb', workItemId: 102, stage: 'review', status: 'running', startedAt: NOW - 2 * MINUTE }),
        ],
      }),
    );

    expect(rowsOf('Queue').slice(1)).toEqual([
      ['job-11111111', 'User Story #101 Add exportContoso Web / sandbox-api', 'Review', 'Waiting for the pipeline run', 'Waiting 7m 00s, with no worker slot'],
      ['job-22222222', 'User Story #102 Add exportContoso Web / sandbox-api', 'Review', 'Running', 'Running 2m 00s'],
    ]);
  });

  it('lists the jobs that failed lately with the first line of what went wrong', async () => {
    await show(health({ problems: [job({ id: '44444444-dddd', status: 'failed', stage: 'review', error: 'The build failed.\nnpm ERR! exit 1' }), job({ id: '55555555-eeee', status: 'failed', error: null })] }));

    expect(rowsOf('Recent problems')).toEqual([
      ['Job', 'Work item', 'Stage', 'Status', 'What happened'],
      ['job-44444444', 'User Story #101 Add exportContoso Web / sandbox-api', 'Review', 'Failed', 'The build failed.'],
      ['job-55555555', 'User Story #101 Add exportContoso Web / sandbox-api', 'Implement', 'Failed', '–'],
    ]);
    expect(cardOf('Recent problems').getByRole('link', { name: 'job-44444444' }).getAttribute('href')).toBe('#/jobs/44444444-dddd');
  });

  it('pauses new jobs, then says the queue is paused and offers to resume it', async () => {
    const api: FakeApi = await show(health(), {
      'POST /api/queue/pause': () => {
        api.answer('GET /api/health', health({ paused: true }));
        return { paused: true };
      },
    });
    const user = setupUser();
    expect(screen.queryByText(/^Paused:/)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Pause new jobs' }));

    expect(await screen.findByRole('button', { name: 'Resume the queue' })).toHaveProperty('disabled', false);
    expect(screen.getByText('Paused: tagged work items are still queued, but no new job starts. Running jobs carry on.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pause new jobs' })).toBeNull();
    expect(api.sent('POST /api/queue/pause')).toEqual([{ method: 'POST', path: '/api/queue/pause', body: { paused: true } }]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('resumes a paused queue', async () => {
    const api: FakeApi = await show(health({ paused: true }), {
      'POST /api/queue/pause': () => {
        api.answer('GET /api/health', health({ paused: false }));
        return { paused: false };
      },
    });
    const user = setupUser();

    await user.click(screen.getByRole('button', { name: 'Resume the queue' }));

    expect(await screen.findByRole('button', { name: 'Pause new jobs' })).toBeTruthy();
    expect(screen.queryByText(/^Paused:/)).toBeNull();
    expect(api.sent('POST /api/queue/pause')).toEqual([{ method: 'POST', path: '/api/queue/pause', body: { paused: false } }]);
    expect(api.unanswered).toEqual([]);
  });

  it('cannot be pressed twice while the server has not answered', async () => {
    const pending = deferred<{ paused: boolean }>();
    const api = await show(health(), { 'POST /api/queue/pause': () => pending.promise });
    const user = setupUser();

    await user.click(screen.getByRole('button', { name: 'Pause new jobs' }));
    expect(screen.getByRole('button', { name: 'Pause new jobs' })).toHaveProperty('disabled', true);

    pending.resolve({ paused: true });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pause new jobs' })).toHaveProperty('disabled', false));
    expect(api.sent('POST /api/queue/pause')).toHaveLength(1);
  });

  it('shows the reason when the server refuses to pause, and leaves the queue as it was', async () => {
    const api = await show(health(), { 'POST /api/queue/pause': refuse(403, 'Only an operator can pause the queue.') });
    const user = setupUser();

    await user.click(screen.getByRole('button', { name: 'Pause new jobs' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Only an operator can pause the queue.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pause new jobs' })).toHaveProperty('disabled', false));
    expect(screen.queryByText(/^Paused:/)).toBeNull();
    expect(api.sent('GET /api/health')).toHaveLength(1);
  });

  describe('by role', () => {
    const showAs = async (role: 'viewer' | 'operator' | 'admin', view: HealthView) => {
      const api = fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': view });
      renderAs(role, <Queue />);
      await screen.findByRole('region', { name: 'Health' });
      return api;
    };

    it('shows a viewer the pause button disabled, with why, and everything else as anyone sees it', async () => {
      const api = await showAs('viewer', health());
      const user = setupUser();

      const pause = screen.getByRole('button', { name: 'Pause new jobs' }) as HTMLButtonElement;
      expect(pause.disabled).toBe(true);
      expect(pause.title).toBe(ROLE_REFUSALS.operator);
      await user.click(pause);
      expect(api.sent('POST /api/queue/pause')).toEqual([]);
      expect(card('Factory')).toBe('FactoryRunning1 of 2 worker slots busy');
    });

    it('shows a viewer a paused queue with resuming disabled, with why', async () => {
      await showAs('viewer', health({ paused: true }));

      const resume = screen.getByRole('button', { name: 'Resume the queue' }) as HTMLButtonElement;
      expect(resume.disabled).toBe(true);
      expect(resume.title).toBe(ROLE_REFUSALS.operator);
    });

    it.each(['operator', 'admin'] as const)('lets an %s pause the queue', async (role) => {
      const api = await showAs(role, health());
      api.answer('POST /api/queue/pause', { paused: true });
      const user = setupUser();

      const pause = screen.getByRole('button', { name: 'Pause new jobs' }) as HTMLButtonElement;
      expect(pause.disabled).toBe(false);
      expect(pause.title).toBe('');
      await user.click(pause);
      await waitFor(() => expect(api.sent('POST /api/queue/pause')).toHaveLength(1));
    });
  });
});

describe("Queue and health: the reference suite's jobs", () => {
  it('labels a job of the suite in the queue, linking to its run', async () => {
    await show(health({ queue: [job({ id: 'cccccccc-1', referenceRunId: 'gywjx' }), job({ id: 'dddddddd-1' })] }));

    const queue = cardOf('Queue');
    expect(queue.getByRole('link', { name: 'Reference suite, run gywjx' }).getAttribute('href')).toBe('#/validation/gywjx');
    expect(queue.getAllByRole('link', { name: /Reference suite/ })).toHaveLength(1);
  });
});

describe('Queue and health: what the machine is good for', () => {
  const WARNING = 'Jobs at once is more than this machine is recommended for';
  const capacityCard = () => within(within(screen.getByRole('region', { name: 'Health' })).getByRole('group', { name: 'Capacity' }));
  const showAs = async (role: 'viewer' | 'operator' | 'admin', view: HealthView) => {
    const api = fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': view });
    renderAs(role, <Queue />);
    await screen.findByRole('region', { name: 'Health' });
    return api;
  };

  it('says how many jobs at once the machine is recommended for, with what it has, and the figures behind its Info button', async () => {
    await show(health());
    const user = setupUser();

    expect(capacityCard().getByText('Up to 14 jobs at once')).toBeTruthy();
    expect(capacityCard().getByText('8 CPUs and 16 GB available to the factory')).toBeTruthy();
    expect(capacityCard().queryByRole('note', { name: WARNING })).toBeNull();
    expect(screen.queryByText(/Each job is taken to need/)).toBeNull();
    await user.click(capacityCard().getByRole('button', { name: 'About: Capacity' }));
    expect(screen.getByRole('tooltip').textContent).toContain('Each job is taken to need 0.5 CPU and 1 GB');
  });

  it('warns when Jobs at once, as the worker reads it, is above the recommendation', async () => {
    await show(health({ workers: { busy: 2, concurrency: 16 } }));

    expect(capacityCard().getByRole('note', { name: WARNING }).textContent).toBe(
      'Jobs at once is 16, above the 14 recommended for this machine (8 CPUs and 16 GB available to the factory). Jobs may run slowly, or fail for lack of memory.',
    );
  });

  it('warns when the machine is too small even for one job', async () => {
    await show(health({ workers: { busy: 0, concurrency: 1 }, capacity: capacityView({ cpus: 1, hostCpus: 1, memoryMb: 1024, hostMemoryMb: 1024, recommended: 1, tooSmall: true }) }));

    expect(capacityCard().getByText('Up to 1 job at once')).toBeTruthy();
    expect(capacityCard().getByRole('note', { name: WARNING }).textContent).toMatch(/^This machine has too little for even one job by starting assumptions: 1 CPU and 1 GB available to the factory\./);
  });

  it('leads an administrator to the setting from the warning', async () => {
    await showAs('admin', health({ workers: { busy: 2, concurrency: 16 } }));

    expect(capacityCard().getByRole('link', { name: 'Change Jobs at once' }).getAttribute('href')).toBe('#/settings/factory/capacity/jobsAtOnce');
    expect(capacityCard().queryByText(/An administrator can change/)).toBeNull();
  });

  it.each(['viewer', 'operator'] as const)('shows the %s the warning, and that an administrator can change it, with no link to a change it cannot make', async (role) => {
    const api = await showAs(role, health({ workers: { busy: 2, concurrency: 16 } }));

    expect(capacityCard().getByRole('note', { name: WARNING })).toBeTruthy();
    expect(capacityCard().getByText('An administrator can change Jobs at once in General settings.')).toBeTruthy();
    expect(capacityCard().queryByRole('link')).toBeNull();
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });
});
