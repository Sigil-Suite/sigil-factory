// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type DrainState, type HealthView, type JobView, type Overview, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { capacityView, CLAUDE_MODELS_ROUTES, deferred, fakeApi, jobView, NOT_CHECKED, refuse, renderAs, setupUser, VALIDATION_ROUTES, type FakeApi } from '../testing.js';
import { DrainBanner } from './Drain.js';
import { Queue } from './Queue.js';

const NOW = Date.parse('2026-11-26T09:50:00Z');
const MINUTE = 60_000;
const DRAIN: DrainState = { startedAt: Date.parse('2026-11-26T09:42:00Z'), deadline: Date.parse('2026-11-26T10:12:00Z'), by: 'ana', reason: 'Upgrading to 1.4' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

const overview = (over: Partial<Overview> = {}): Overview => ({
  running: 2,
  waiting: 0,
  queued: 3,
  succeededToday: 0,
  failedToday: 0,
  spendTodayUsd: 0,
  referenceSuiteSpendTodayUsd: 0,
  concurrency: 2,
  paused: false,
  drain: DRAIN,
  factory: { running: true, reason: null },
  lastPollAt: null,
  timeZone: 'America/New_York',
  timeZoneSet: true,
  ...over,
});

const running = (id: string): JobView => jobView({ id, status: 'running', stage: 'implement', startedAt: NOW - 8 * MINUTE });
const queued = (id: string): JobView => jobView({ id, status: 'queued', stage: 'plan', createdAt: NOW - 5 * MINUTE });

const health = (over: Partial<HealthView> = {}): HealthView => ({
  factory: { running: true, reason: null },
  workers: { busy: 2, concurrency: 2 },
  capacity: capacityView(),
  paused: false,
  drain: null,
  poller: { lastPollAt: NOW, intervalMs: 30_000, lastErrors: 0 },
  discovery: { lastRefreshAt: NOW, projects: 1, repos: 1, errors: 0 },
  webhooks: { configured: false, lastReceivedAt: null, receivedLastDay: 0 },
  credentialStore: 'unlocked',
  credentials: [],
  limits: { maxCostPerJobUsd: null, dailyCostCapUsd: null },
  spendTodayUsd: 0,
  timeZone: 'UTC',
  queue: [running('11111111-aaaa'), running('22222222-bbbb'), queued('33333333-cccc')],
  problems: [],
  audit: NOT_CHECKED,
  planTypes: { checkedAt: NOW, projects: [] },
  slack: { state: 'not-set-up', missing: [], since: null, lastError: null },
  ...over,
});

describe('the drain banner', () => {
  it('says nothing while the overview loads, or while there is no drain', async () => {
    const pending = deferred<Overview>();
    fakeApi({ 'GET /api/overview': () => pending.promise });
    // The banner draws nothing both before and after an answer with no drain, so whether the answer has reached it is told by its renders.
    const renders: string[] = [];
    const { container } = renderAs(
      'viewer',
      <Profiler id="DrainBanner" onRender={(_id, phase) => void renders.push(phase)}>
        <DrainBanner />
      </Profiler>,
    );
    expect(container.textContent).toBe('');

    pending.resolve(overview({ drain: null }));
    await waitFor(() => expect(renders).toContain('update'));
    expect(container.textContent).toBe('');
  });

  it('says how many jobs are finishing before a stop, with the deadline in the factory’s time zone, and who started it and why behind Info', async () => {
    fakeApi({ 'GET /api/overview': overview() });
    renderAs('viewer', <DrainBanner />);
    const user = setupUser();

    const banner = await screen.findByRole('status', { name: 'Drain' });
    expect(within(banner).getByText('Draining: 2 jobs finishing before a stop (deadline 05:12)')).toBeTruthy();
    await user.click(within(banner).getByRole('button', { name: 'About: The drain' }));
    expect(screen.getByRole('tooltip').textContent).toContain('Started by ana at 04:42. The reason given: "Upgrading to 1.4".');
    expect(screen.getByRole('tooltip').textContent).toContain("Times are in America/New_York, the factory's time zone.");
  });

  it('says when nothing is left running', async () => {
    fakeApi({ 'GET /api/overview': overview({ running: 0, timeZone: 'UTC' }) });
    renderAs('admin', <DrainBanner />);

    expect((await screen.findByRole('status', { name: 'Drain' })).textContent).toContain('Drained: no job is running, and none starts before a stop (deadline 10:12)');
  });
});

describe('the drain on the Queue and health screen', () => {
  const show = async (role: UserRole, view: HealthView, routes: Record<string, unknown> = {}) => {
    const api = fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': view, ...routes });
    renderAs(role, <Queue />);
    await screen.findByRole('region', { name: 'Health' });
    return api;
  };
  const queueCard = () => within(screen.getByRole('region', { name: 'Queue' }));
  const startForm = () => within(screen.getByRole('form', { name: 'Drain before a stop' }));
  const held = () =>
    queueCard()
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell').at(-1)!.textContent);

  it('is not loaded before the health is', async () => {
    const pending = deferred<HealthView>();
    fakeApi({ ...VALIDATION_ROUTES, ...CLAUDE_MODELS_ROUTES, 'GET /api/health': () => pending.promise });
    renderAs('admin', <Queue />);

    expect(screen.getByText('Loading.')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Drain before a stop' })).toBeNull();
    pending.resolve(health());
    expect(await screen.findByRole('form', { name: 'Drain before a stop' })).toBeTruthy();
  });

  it('offers an administrator a drain, with a deadline of 30 minutes and a reason, beside the pause', async () => {
    await show('admin', health());

    expect(queueCard().getByRole('button', { name: 'Pause new jobs' })).toBeTruthy();
    expect((startForm().getByLabelText('Deadline in minutes') as HTMLInputElement).value).toBe('30');
    expect((startForm().getByLabelText('Reason for the drain') as HTMLInputElement).value).toBe('');
    expect(startForm().getByRole('button', { name: 'Drain before a stop' })).toHaveProperty('disabled', false);
    expect(startForm().getByRole('button', { name: 'About: Draining before a stop' })).toBeTruthy();
    // Nothing is held while there is no drain.
    expect(held()).toEqual(['Running 8m 00s', 'Running 8m 00s', expect.not.stringContaining('Held for the drain')]);
  });

  it('starts a drain, then says what it waits for and that queued jobs are held for it', async () => {
    const api: FakeApi = await show('admin', health(), {
      'POST /api/drain': () => {
        api.answer('GET /api/health', health({ drain: DRAIN }));
        return { drain: DRAIN };
      },
    });
    const user = setupUser();
    const minutes = startForm().getByLabelText('Deadline in minutes');
    await user.clear(minutes);
    await user.type(minutes, '45');
    await user.type(startForm().getByLabelText('Reason for the drain'), '  Upgrading to 1.4 ');

    await user.click(startForm().getByRole('button', { name: 'Drain before a stop' }));

    const drain = within(await screen.findByRole('group', { name: 'Drain before a stop' }));
    expect(api.sent('POST /api/drain')).toEqual([{ method: 'POST', path: '/api/drain', body: { deadlineMinutes: 45, reason: 'Upgrading to 1.4' } }]);
    expect(drain.getByText('Draining: 2 jobs finishing before a stop (deadline 10:12). Queued jobs are held for the drain.')).toBeTruthy();
    expect(drain.getByRole('button', { name: 'Call off the drain' })).toHaveProperty('disabled', false);
    expect(held()).toEqual(['Running 8m 00s', 'Running 8m 00s', expect.stringMatching(/^Held for the drain, queued /)]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('sends no reason when none is given', async () => {
    const api = await show('admin', health(), { 'POST /api/drain': { drain: DRAIN } });
    const user = setupUser();

    await user.click(startForm().getByRole('button', { name: 'Drain before a stop' }));

    await waitFor(() => expect(api.sent('POST /api/drain')).toEqual([{ method: 'POST', path: '/api/drain', body: { deadlineMinutes: 30 } }]));
  });

  it('says what is wrong with a deadline it would not send', async () => {
    const api = await show('admin', health());
    const user = setupUser();
    const minutes = startForm().getByLabelText('Deadline in minutes');
    await user.clear(minutes);
    await user.type(minutes, '500');

    await user.click(startForm().getByRole('button', { name: 'Drain before a stop' }));

    expect(startForm().getByRole('alert').textContent).toBe('The deadline is a whole number of minutes from 1 to 240.');
    expect(api.sent('POST /api/drain')).toEqual([]);
  });

  it('shows the reason when the server refuses a drain, and leaves the queue as it was', async () => {
    const api = await show('admin', health(), { 'POST /api/drain': refuse(400, 'The reason is at most 200 characters.') });
    const user = setupUser();

    await user.click(startForm().getByRole('button', { name: 'Drain before a stop' }));

    expect((await startForm().findByRole('alert')).textContent).toBe('The reason is at most 200 characters.');
    await waitFor(() => expect(startForm().getByRole('button', { name: 'Drain before a stop' })).toHaveProperty('disabled', false));
    expect(screen.queryByRole('group', { name: 'Drain before a stop' })).toBeNull();
    expect(api.sent('GET /api/health')).toHaveLength(1);
  });

  it('cannot be started twice while the server has not answered', async () => {
    const pending = deferred<{ drain: DrainState }>();
    const api = await show('admin', health(), { 'POST /api/drain': () => pending.promise });
    const user = setupUser();

    await user.click(startForm().getByRole('button', { name: 'Drain before a stop' }));
    expect(startForm().getByRole('button', { name: 'Drain before a stop' })).toHaveProperty('disabled', true);

    pending.resolve({ drain: DRAIN });
    await waitFor(() => expect(startForm().getByRole('button', { name: 'Drain before a stop' })).toHaveProperty('disabled', false));
    expect(api.sent('POST /api/drain')).toHaveLength(1);
  });

  it('calls a drain off, after which the drain can be started again', async () => {
    const api: FakeApi = await show('admin', health({ drain: DRAIN }), {
      'POST /api/drain/cancel': () => {
        api.answer('GET /api/health', health());
        return { drain: null };
      },
    });
    const user = setupUser();

    await user.click(screen.getByRole('button', { name: 'Call off the drain' }));

    expect(await screen.findByRole('form', { name: 'Drain before a stop' })).toBeTruthy();
    expect(api.sent('POST /api/drain/cancel')).toEqual([{ method: 'POST', path: '/api/drain/cancel', body: {} }]);
    expect(screen.queryByRole('group', { name: 'Drain before a stop' })).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('shows the reason when the server refuses to call it off', async () => {
    await show('admin', health({ drain: DRAIN }), { 'POST /api/drain/cancel': refuse(409, 'No drain is in force.') });
    const user = setupUser();

    await user.click(screen.getByRole('button', { name: 'Call off the drain' }));

    const drain = within(screen.getByRole('group', { name: 'Drain before a stop' }));
    expect((await drain.findByRole('alert')).textContent).toBe('No drain is in force.');
  });

  it.each(['viewer', 'operator'] as const)('shows an %s the drain button held back, with why, and no boxes', async (role) => {
    const api = await show(role, health());
    const user = setupUser();

    const start = startForm().getByRole('button', { name: 'Drain before a stop' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.title).toBe(ROLE_REFUSALS.admin);
    expect(startForm().queryByLabelText('Deadline in minutes')).toBeNull();
    expect(startForm().queryByLabelText('Reason for the drain')).toBeNull();
    await user.click(start);
    expect(api.sent('POST /api/drain')).toEqual([]);
  });

  it.each(['viewer', 'operator'] as const)('shows an %s a drain in force, with calling it off held back, with why', async (role) => {
    await show(role, health({ drain: DRAIN }));

    const drain = within(screen.getByRole('group', { name: 'Drain before a stop' }));
    expect(drain.getByText(/^Draining: 2 jobs finishing before a stop/)).toBeTruthy();
    const callOff = drain.getByRole('button', { name: 'Call off the drain' }) as HTMLButtonElement;
    expect(callOff.disabled).toBe(true);
    expect(callOff.title).toBe(ROLE_REFUSALS.admin);
    expect(held().at(-1)).toMatch(/^Held for the drain, queued /);
  });
});
