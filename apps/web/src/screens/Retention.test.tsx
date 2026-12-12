// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type RetentionApplied, type RetentionCounts, type RetentionPreview, type RetentionView } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { when } from '../format.js';
import { aboutText, deferred, fakeApi, refuse, renderAs, setupUser, type Answer, type FakeApi, type User } from '../testing.js';
import { Retention } from './Retention.js';

// The tests here use the controls, so they are an administrator unless a test says who else is looking.
const render = (ui: ReactElement) => renderAs('admin', ui);

const counts = (set: Partial<RetentionCounts> = {}): RetentionCounts => ({ transcripts: 0, jobs: 0, webhooks: 0, audit: 0, workspaces: 0, ...set });

/** Nothing set: every kind is kept forever and the policy has never been applied. */
const view = (over: Partial<RetentionView> = {}): RetentionView => ({
  periods: { transcripts: null, jobs: null, webhooks: null, audit: null },
  minimumDays: { transcripts: 7, jobs: 30, webhooks: 7, audit: 90 },
  notes: [],
  lastRun: null,
  ...over,
});
const preview = (set: Partial<RetentionCounts> = {}, auditHeldBack = 0, heldByHolds = 0): RetentionPreview => ({ wouldRemove: counts(set), auditHeldBack, heldByHolds });

const APPLIED_AT = 1_790_000_000_000;
/** Transcripts and the audit log have a period; the policy ran once and there is more to remove. */
const populated = view({
  periods: { transcripts: 30, jobs: null, webhooks: null, audit: 365 },
  lastRun: { at: APPLIED_AT, removed: counts({ transcripts: 4, audit: 1 }), heldByHolds: 0 },
});
const populatedPreview = preview({ transcripts: 12, audit: 0, workspaces: 2 });

const show = async (retention: RetentionView = view(), wouldRemove: RetentionPreview = preview(), routes: Record<string, Answer> = {}) => {
  const api = fakeApi({ 'GET /api/retention': retention, 'GET /api/retention/preview': wouldRemove, ...routes });
  const user = setupUser();
  render(<Retention />);
  const card = within(await screen.findByRole('region', { name: 'Retention' }));
  return { api, user, card };
};

const days = (what: string) => screen.getByLabelText(`Days to keep ${what}`) as HTMLInputElement;
/**
 * Replaces what a days box holds. The card puts the stored period back into the box whenever it loads again, which can
 * land between clearing and typing, so this tries again until the box holds exactly what was typed.
 */
const enterDays = (user: User, what: string, text: string) =>
  waitFor(async () => {
    await user.clear(days(what));
    if (text) {
      await user.type(days(what), text);
    }
    expect(days(what).value).toBe(text);
  });
const save = (what: string) => screen.getByRole('button', { name: `Save how long to keep ${what}` });
const applyNow = () => screen.getByRole('button', { name: 'Apply now' });
/** The form of one kind, found by its heading. */
const section = (title: string) => within(screen.getByRole('heading', { name: title }).closest('form')!);
const posts = (api: FakeApi) => api.calls.filter((call) => call.method === 'POST');

describe('Retention', () => {
  describe('loading', () => {
    it('shows nothing until the server has answered', async () => {
      const pending = deferred<RetentionView>();
      fakeApi({ 'GET /api/retention': () => pending.promise, 'GET /api/retention/preview': preview() });
      render(<Retention />);

      expect(screen.queryByRole('region', { name: 'Retention' })).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      pending.resolve(view());
      expect(await screen.findByRole('region', { name: 'Retention' })).toBeTruthy();
    });

    it('shows the reason when the server refuses the load', async () => {
      fakeApi({ 'GET /api/retention': refuse(500, 'The retention policy could not be read.'), 'GET /api/retention/preview': preview() });
      render(<Retention />);

      expect((await screen.findByRole('alert')).textContent).toBe('The retention policy could not be read.');
      expect(screen.queryByRole('region', { name: 'Retention' })).toBeNull();
    });

    it('shows the periods even when what would be removed cannot be worked out, and says so', async () => {
      await show(populated, preview(), { 'GET /api/retention/preview': refuse(500, 'The database is busy.') });

      expect(await screen.findByText('What applying it now would remove could not be worked out: The database is busy.')).toBeTruthy();
      expect(section('Transcripts').getByText('Kept for 30 days.')).toBeTruthy();
    });
  });

  describe('with nothing set', () => {
    it('says everything is kept forever, that removal is permanent, and to export first', async () => {
      const { api, card } = await show();

      // What the card is for is behind its Info button; that removal is permanent is for everyone to read first.
      expect(card.queryByText(/Everything is kept forever until you set a period/)).toBeNull();
      expect(await aboutText('Retention')).toContain('Everything is kept forever until you set a period.');
      expect(await aboutText('Retention')).toContain("The jobs and transcripts of the reference suite's run that holds the validated versions are never removed, while other runs' jobs follow the periods and every run's report is kept for good.");
      expect(card.getByText('Removal is permanent. If the records may be needed later, export them first: the Jobs and Audit screens each have an export.')).toBeTruthy();
      expect(card.getAllByText('Kept forever.')).toHaveLength(4);
      expect(card.queryByText(/would remove/)).toBeNull();
      for (const what of ['transcripts', 'job records', 'webhook deliveries', 'the audit log']) {
        expect(days(what).value).toBe('');
        expect(days(what).placeholder).toBe('Keep forever');
        expect(save(what)).toHaveProperty('disabled', true);
      }
      expect(card.getByText('Not applied yet.')).toBeTruthy();
      expect(card.queryByRole('list')).toBeNull();
      expect(api.unanswered).toEqual([]);
    });

    it('states the minimum for each kind while its box is being typed into, and not otherwise', async () => {
      const { user } = await show();

      expect(screen.queryByText(/^At least \d+ days\./)).toBeNull();
      for (const [what, title, hint] of [
        ['transcripts', 'Transcripts', 'At least 7 days. Leave it empty to keep them forever.'],
        ['job records', 'Job records', 'At least 30 days. Leave it empty to keep them forever.'],
        ['webhook deliveries', 'Webhook deliveries', 'At least 7 days. Leave it empty to keep them forever.'],
        ['the audit log', 'Audit log', 'At least 90 days. Leave it empty to keep it forever.'],
      ] as const) {
        await user.click(days(what));
        expect(section(title).getByText(hint)).toBeTruthy();
        expect(screen.getAllByText(/^At least \d+ days\./)).toHaveLength(1);
      }
      // Typed and not saved, it stays while the focus is elsewhere.
      await user.type(days('the audit log'), '400');
      await user.click(days('transcripts'));
      expect(section('Audit log').getByText('At least 90 days. Leave it empty to keep it forever.')).toBeTruthy();
      expect(section('Transcripts').getByText('At least 7 days. Leave it empty to keep them forever.')).toBeTruthy();
    });

    it('keeps what each kind of record is behind the Info button beside its heading', async () => {
      await show();

      const help = 'Every message and tool call of a job. The job itself stays, with its cost and outcome and the lines of its plan’s sources that it pinned or was given, and its page says that the transcript was removed.';
      expect(screen.queryByText(help)).toBeNull();
      expect(await aboutText('Transcripts')).toBe(help);
      expect(screen.getByRole('tooltip').textContent).toBe(help);
    });

    it('never says purge', async () => {
      await show(populated, populatedPreview);
      expect(screen.getByRole('region', { name: 'Retention' }).textContent).not.toMatch(/purge/i);
    });
  });

  describe('with periods set', () => {
    it('shows each period, what it would remove right now, and when the policy last ran and what that removed', async () => {
      const { card } = await show(populated, populatedPreview);

      expect(days('transcripts').value).toBe('30');
      expect(days('the audit log').value).toBe('365');
      expect(days('job records').value).toBe('');
      expect(await section('Transcripts').findByText('Kept for 30 days. Applying the policy now would remove 12 transcripts.')).toBeTruthy();
      expect(section('Audit log').getByText('Kept for 365 days. Applying the policy now would remove 0 audit entries.')).toBeTruthy();
      expect(section('Job records').getByText('Kept forever.')).toBeTruthy();
      expect(card.getByText(`Last applied ${when(APPLIED_AT)}: 4 transcripts, 1 audit entry removed.`)).toBeTruthy();
      expect(card.getByText('Applying it also removes 2 leftover workspaces: folders on the server left by jobs that have finished.')).toBeTruthy();
    });

    it('says a run that found nothing removed nothing', async () => {
      const { card } = await show(view({ lastRun: { at: APPLIED_AT, removed: counts(), heldByHolds: 0 } }));
      expect(card.getByText(`Last applied ${when(APPLIED_AT)}: nothing removed.`)).toBeTruthy();
    });

    it('says how many jobs the last run kept back because of retention holds', async () => {
      const { card } = await show(view({ lastRun: { at: APPLIED_AT, removed: counts({ jobs: 2 }), heldByHolds: 3 } }));
      expect(card.getByText(`Last applied ${when(APPLIED_AT)}: 2 job records removed. It kept back 3 jobs because of retention holds.`)).toBeTruthy();
    });

    it('says how many jobs a retention hold keeps from the policy now, and where it is switched off', async () => {
      const { card } = await show(view({ periods: { transcripts: 30, jobs: 60, webhooks: null, audit: null } }), preview({ jobs: 1 }, 0, 4));
      expect(
        card.getByRole('note').textContent,
      ).toBe('4 jobs are past the period but kept, with their transcript and instructions, because a retention hold is on for their repo. Switch the hold off in General settings, under Records, to let the policy remove them.');
    });

    it('says nothing of holds while none keeps a job', async () => {
      const { card } = await show(populated, populatedPreview);
      expect(card.queryByText(/retention hold/)).toBeNull();
    });

    it('lists what the server says about how the periods work together', async () => {
      const note = "A job's transcript is removed with its record, so transcripts are removed after 30 days too, not after 60 days.";
      await show(view({ periods: { transcripts: 60, jobs: 30, webhooks: null, audit: null }, notes: [note] }));

      expect(within(screen.getByRole('list', { name: 'How these periods work together' })).getByText(note)).toBeTruthy();
    });
  });

  describe('setting a period', () => {
    it('sends the kind and the days, shows the answer, and counts again what would be removed', async () => {
      const after = view({ periods: { transcripts: 30, jobs: null, webhooks: null, audit: null } });
      const { api, user } = await show(view(), preview(), { 'POST /api/retention': after });
      api.answer('GET /api/retention/preview', preview({ transcripts: 5 }));

      await enterDays(user, 'transcripts', '30');
      expect(save('transcripts')).toHaveProperty('disabled', false);
      await user.click(save('transcripts'));

      expect(await section('Transcripts').findByText('Kept for 30 days. Applying the policy now would remove 5 transcripts.')).toBeTruthy();
      expect(posts(api)).toEqual([{ method: 'POST', path: '/api/retention', body: { kind: 'transcripts', days: 30 } }]);
      expect(api.sent('GET /api/retention/preview')).toHaveLength(2);
      expect(save('transcripts')).toHaveProperty('disabled', true);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(api.unanswered).toEqual([]);
    });

    it('sends each kind under its own name', async () => {
      const { api, user } = await show(view(), preview(), { 'POST /api/retention': view() });

      for (const [what, value] of [['job records', '90'], ['webhook deliveries', '14'], ['the audit log', '400']] as const) {
        const sent = posts(api).length;
        await enterDays(user, what, value);
        await user.click(save(what));
        // The next kind is typed once this one's change has been answered and the card is no longer busy.
        await waitFor(() => expect(posts(api)).toHaveLength(sent + 1));
        await waitFor(() => expect(applyNow()).toHaveProperty('disabled', false));
      }

      expect(posts(api).map((call) => call.body)).toEqual([
        { kind: 'jobs', days: 90 },
        { kind: 'webhooks', days: 14 },
        { kind: 'audit', days: 400 },
      ]);
    });

    it('sends null for an emptied box, which keeps the kind forever', async () => {
      const { api, user } = await show(populated, populatedPreview, { 'POST /api/retention': view() });

      await enterDays(user, 'transcripts', '');
      await user.click(save('transcripts'));

      expect(await section('Transcripts').findByText('Kept forever.')).toBeTruthy();
      expect(posts(api)).toEqual([{ method: 'POST', path: '/api/retention', body: { kind: 'transcripts', days: null } }]);
    });

    it('refuses a period below the minimum without asking the server', async () => {
      const { api, user } = await show();

      await enterDays(user, 'the audit log', '30');
      await user.click(save('the audit log'));

      expect(screen.getByRole('alert').textContent).toBe('The period for the audit log is a whole number of days, at least 90, or forever. Nothing was changed.');
      expect(posts(api)).toEqual([]);
    });

    it('refuses what is not a whole number of days without asking the server', async () => {
      const { api, user } = await show();

      for (const typed of ['soon', '30.5', '-30']) {
        await enterDays(user, 'job records', typed);
        await user.click(save('job records'));
        expect(screen.getByRole('alert').textContent, typed).toBe('The period for job records is a whole number of days, at least 30, or forever. Nothing was changed.');
      }
      expect(posts(api)).toEqual([]);
    });

    it('shows the reason when the server refuses, and keeps the period as it was', async () => {
      const { user } = await show(populated, populatedPreview, { 'POST /api/retention': refuse(403, 'Only an administrator can do this.') });

      await enterDays(user, 'transcripts', '60');
      await user.click(save('transcripts'));

      expect((await screen.findByRole('alert')).textContent).toBe('Only an administrator can do this.');
      expect(section('Transcripts').getByText(/^Kept for 30 days\./)).toBeTruthy();
      // What was typed is still there to correct.
      expect(days('transcripts').value).toBe('60');
    });

    it('holds every control while a change is on its way', async () => {
      const pending = deferred<RetentionView>();
      const { user } = await show(view(), preview(), { 'POST /api/retention': () => pending.promise });

      await enterDays(user, 'transcripts', '30');
      await user.click(save('transcripts'));

      expect(save('transcripts')).toHaveProperty('disabled', true);
      expect(applyNow()).toHaveProperty('disabled', true);
      pending.resolve(view({ periods: { transcripts: 30, jobs: null, webhooks: null, audit: null } }));
      await waitFor(() => expect(applyNow()).toHaveProperty('disabled', false));
    });
  });

  describe('Apply now', () => {
    const applied: RetentionApplied = {
      removed: counts({ transcripts: 12, workspaces: 2 }),
      retention: { ...populated, lastRun: { at: APPLIED_AT + 60_000, removed: counts({ transcripts: 12, workspaces: 2 }), heldByHolds: 0 } },
    };

    it('applies the policy, says what was removed, and shows the new last run', async () => {
      const { api, user, card } = await show(populated, populatedPreview, { 'POST /api/retention/apply': applied });
      api.answer('GET /api/retention/preview', preview());

      await user.click(applyNow());

      expect((await screen.findByRole('status')).textContent).toBe('Removed: 12 transcripts, 2 leftover workspaces.');
      expect(posts(api)).toEqual([{ method: 'POST', path: '/api/retention/apply', body: {} }]);
      expect(card.getByText(`Last applied ${when(APPLIED_AT + 60_000)}: 12 transcripts, 2 leftover workspaces removed.`)).toBeTruthy();
      expect(await section('Transcripts').findByText('Kept for 30 days. Applying the policy now would remove 0 transcripts.')).toBeTruthy();
      expect(card.queryByText(/Applying it also removes/)).toBeNull();
      expect(api.unanswered).toEqual([]);
    });

    it('says how many audit entries wait for the export before they are removed', async () => {
      await show(populated, preview({ audit: 2 }, 40));

      expect(section('Audit log').getByText('Kept for 365 days. Applying the policy now would remove 2 audit entries. 40 audit entries are past the period but have not been exported yet, so they are kept until the next export.')).toBeTruthy();
      expect(await aboutText('Audit log')).toMatch(/While an audit export folder is set, entries are removed only once they have been exported\./);
      expect(section('Transcripts').queryByText(/have not been exported/)).toBeNull();
    });

    it('says so when nothing was past its period', async () => {
      const nothing: RetentionApplied = { removed: counts(), retention: view({ lastRun: { at: APPLIED_AT, removed: counts(), heldByHolds: 0 } }) };
      const { user } = await show(view(), preview(), { 'POST /api/retention/apply': nothing });

      await user.click(applyNow());

      expect((await screen.findByRole('status')).textContent).toBe('Nothing was past its period, so nothing was removed.');
    });

    it('says how many jobs the run kept back because of retention holds', async () => {
      const held: RetentionApplied = { removed: counts({ transcripts: 1 }), retention: view({ lastRun: { at: APPLIED_AT, removed: counts({ transcripts: 1 }), heldByHolds: 1 } }) };
      const { user } = await show(view(), preview(), { 'POST /api/retention/apply': held });

      await user.click(applyNow());

      expect((await screen.findByRole('status')).textContent).toBe('Removed: 1 transcript. It kept back 1 job because of retention holds.');
    });

    it('shows the reason when the server refuses, and claims nothing was removed', async () => {
      const { user, card } = await show(populated, populatedPreview, { 'POST /api/retention/apply': refuse(403, 'Only an administrator can do this.') });

      await user.click(applyNow());

      expect((await screen.findByRole('alert')).textContent).toBe('Only an administrator can do this.');
      expect(screen.queryByRole('status')).toBeNull();
      expect(card.getByText(`Last applied ${when(APPLIED_AT)}: 4 transcripts, 1 audit entry removed.`)).toBeTruthy();
      expect(applyNow()).toHaveProperty('disabled', false);
    });
  });

  describe('by role', () => {
    const showAs = async (role: 'viewer' | 'operator' | 'admin') => {
      const api = fakeApi({ 'GET /api/retention': populated, 'GET /api/retention/preview': populatedPreview });
      const user = setupUser();
      renderAs(role, <Retention />);
      await screen.findByRole('region', { name: 'Retention' });
      return { api, user };
    };
    const held = (element: HTMLElement) => [(element as HTMLButtonElement).disabled, element.title];

    it.each(['viewer', 'operator'] as const)('shows a %s the periods and what would go, with applying and saving disabled and why', async (role) => {
      const { api, user } = await showAs(role);

      expect(await section('Transcripts').findByText('Kept for 30 days. Applying the policy now would remove 12 transcripts.')).toBeTruthy();
      expect(held(applyNow())).toEqual([true, ROLE_REFUSALS.admin]);
      // The period can be read but not typed into, and its Save is held back by the role.
      expect(days('transcripts').value).toBe('30');
      expect(held(days('transcripts'))).toEqual([true, ROLE_REFUSALS.admin]);
      expect(held(save('transcripts'))).toEqual([true, ROLE_REFUSALS.admin]);
      await user.click(applyNow());
      await user.click(save('transcripts'));
      expect(posts(api)).toEqual([]);
    });

    it('holds nothing back from an administrator', async () => {
      const { user } = await showAs('admin');

      expect(held(applyNow())).toEqual([false, '']);
      expect(held(days('transcripts'))).toEqual([false, '']);
      await enterDays(user, 'transcripts', '60');
      expect(held(save('transcripts'))).toEqual([false, '']);
    });
  });
});
