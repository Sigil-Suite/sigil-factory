// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { builtInDefaults } from '@sigil-factory/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import { createLogger } from '../logger.js';
import { Notifier, webhookUrlName } from '../notify/notifier.js';
import { ReferenceRuns } from '../reference/store.js';
import type { DbHandle } from './client.js';
import { JobRepository, type NewJob } from './jobs.js';
import { allowedUsers as allowedUsersTable, settingOverrides, settings as settingsTable } from './schema.js';
import { OperationalState } from './operational-state.js';
import { SettingsRepository, UnknownSettingError } from './settings.js';
import { SlackStore } from './slack.js';
import { openTestDatabase } from './testing.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const OTHER_REPO = 'Sigil Factory';
const OTHER_PROJECT = 'Elsewhere';

describe('settings for a project or a repo', () => {
  let handle: DbHandle;
  let settings: SettingsRepository;
  let jobs: JobRepository;
  let now: number;

  const job = (overrides: Partial<NewJob> = {}): NewJob => ({
    project: PROJECT,
    workItemId: 1,
    workItemTitle: 'Add export',
    repo: REPO,
    stage: 'implement',
    triggeredBy: 'owner@example.com',
    triggerTag: 'factory:implement',
    triggeredAt: now,
    ...overrides,
  });

  beforeEach(async () => {
    handle = await openTestDatabase();
    now = Date.UTC(2026, 10, 24, 12);
    settings = new SettingsRepository(handle.db, () => now);
    jobs = new JobRepository(handle.db, () => now);
    await settings.addRepo(PROJECT, REPO);
    await settings.addRepo(PROJECT, OTHER_REPO);
    await settings.addRepo(OTHER_PROJECT, 'Thing');
  });

  afterEach(() => handle.close());

  it('inherits everything from the factory until something is set', async () => {
    await settings.setOverrides(null, { prReviewer: 'required', maxCostPerJobUsd: 5 });

    expect(await settings.getOverrides({ project: PROJECT, repo: REPO })).toEqual({});
    expect(await settings.effective({ project: PROJECT, repo: REPO })).toEqual(await settings.factoryValues());
    expect((await settings.effective({ project: PROJECT, repo: REPO })).prReviewer).toBe('required');
  });

  it('uses the repo before the project, and the project before the factory', async () => {
    await settings.setOverrides(null, { prReviewer: 'optional' });
    await settings.setOverrides({ project: PROJECT }, { prReviewer: 'required', planTasks: true, models: { review: 'claude-sonnet-5-5' } });
    await settings.setOverrides({ project: PROJECT, repo: REPO }, { prReviewer: 'off', models: { review: null } });

    const repo = await settings.effective({ project: PROJECT, repo: REPO });
    expect(repo).toMatchObject({ prReviewer: 'off', planTasks: true });
    // Null puts the stage back on the default model, whatever the project chose.
    expect(repo.models.review).toBeNull();
    expect(await settings.effective({ project: PROJECT, repo: OTHER_REPO })).toMatchObject({ prReviewer: 'required', planTasks: true, models: { review: 'claude-sonnet-5-5' } });
    expect(await settings.effective({ project: OTHER_PROJECT, repo: 'Thing' })).toMatchObject({ prReviewer: 'optional', planTasks: false });
  });

  it('keeps automatic review off until it is switched on, for the factory, a project or a repo', async () => {
    expect((await settings.factoryValues()).autoReview).toBe(false);
    expect((await settings.effective({ project: PROJECT, repo: REPO })).autoReview).toBe(false);

    await settings.setOverrides({ project: PROJECT }, { autoReview: true });
    await settings.setOverrides({ project: PROJECT, repo: OTHER_REPO }, { autoReview: false });

    expect(await settings.getOverrides({ project: PROJECT })).toEqual({ autoReview: true });
    expect((await settings.effective({ project: PROJECT, repo: REPO })).autoReview).toBe(true);
    expect((await settings.effective({ project: PROJECT, repo: OTHER_REPO })).autoReview).toBe(false);
    expect((await settings.effective({ project: OTHER_PROJECT, repo: 'Thing' })).autoReview).toBe(false);

    await settings.setOverrides(null, { autoReview: true });
    await settings.setOverrides({ project: PROJECT }, { autoReview: 'inherit' });

    expect((await settings.factoryValues()).autoReview).toBe(true);
    expect((await settings.effective({ project: OTHER_PROJECT, repo: 'Thing' })).autoReview).toBe(true);
    expect((await settings.effective({ project: PROJECT, repo: REPO })).autoReview).toBe(true);
    // The repo's own "off" still wins over the factory's "on".
    expect((await settings.effective({ project: PROJECT, repo: OTHER_REPO })).autoReview).toBe(false);
  });

  it('keeps automatic address off until it is switched on, for the factory, a project or a repo', async () => {
    expect((await settings.factoryValues()).autoAddress).toBe(false);
    expect((await settings.effective({ project: PROJECT, repo: REPO })).autoAddress).toBe(false);

    await settings.setOverrides({ project: PROJECT }, { autoAddress: true });
    await settings.setOverrides({ project: PROJECT, repo: OTHER_REPO }, { autoAddress: false });

    expect(await settings.getOverrides({ project: PROJECT })).toEqual({ autoAddress: true });
    expect(await settings.getOverrides({ project: PROJECT, repo: OTHER_REPO })).toEqual({ autoAddress: false });
    expect((await settings.effective({ project: PROJECT, repo: REPO })).autoAddress).toBe(true);
    expect((await settings.effective({ project: PROJECT, repo: OTHER_REPO })).autoAddress).toBe(false);
    expect((await settings.effective({ project: OTHER_PROJECT, repo: 'Thing' })).autoAddress).toBe(false);
    // It is a setting of its own: automatic review is untouched.
    expect((await settings.effective({ project: PROJECT, repo: REPO })).autoReview).toBe(false);

    await settings.setOverrides(null, { autoAddress: true });
    await settings.setOverrides({ project: PROJECT }, { autoAddress: 'inherit' });

    expect(await settings.factoryValues()).toMatchObject({ autoAddress: true, autoReview: false });
    expect(await settings.getOverrides({ project: PROJECT })).toEqual({});
    expect((await settings.effective({ project: OTHER_PROJECT, repo: 'Thing' })).autoAddress).toBe(true);
    // The repo's own "off" still wins over the factory's "on".
    expect((await settings.effective({ project: PROJECT, repo: OTHER_REPO })).autoAddress).toBe(false);
    await settings.setOverrides(null, { autoAddress: false });
    expect((await settings.effective({ project: PROJECT, repo: REPO })).autoAddress).toBe(false);
  });

  it('opens draft pull requests until told otherwise, for the factory, a project or a repo', async () => {
    expect((await settings.factoryValues()).prOpenAs).toBe('draft');
    expect((await settings.effective({ project: PROJECT, repo: REPO })).prOpenAs).toBe('draft');

    await settings.setOverrides({ project: PROJECT }, { prOpenAs: 'ready' });
    await settings.setOverrides({ project: PROJECT, repo: OTHER_REPO }, { prOpenAs: 'draft' });

    expect(await settings.getOverrides({ project: PROJECT })).toEqual({ prOpenAs: 'ready' });
    expect(await settings.getOverrides({ project: PROJECT, repo: OTHER_REPO })).toEqual({ prOpenAs: 'draft' });
    expect((await settings.effective({ project: PROJECT, repo: REPO })).prOpenAs).toBe('ready');
    expect((await settings.effective({ project: PROJECT, repo: OTHER_REPO })).prOpenAs).toBe('draft');
    expect((await settings.effective({ project: OTHER_PROJECT, repo: 'Thing' })).prOpenAs).toBe('draft');
    // It is a setting of its own: the reviewer setting is untouched.
    expect((await settings.effective({ project: PROJECT, repo: REPO })).prReviewer).toBe('optional');

    await settings.setOverrides(null, { prOpenAs: 'ready' });
    await settings.setOverrides({ project: PROJECT }, { prOpenAs: 'inherit' });

    expect((await settings.factoryValues()).prOpenAs).toBe('ready');
    expect(await settings.getOverrides({ project: PROJECT })).toEqual({});
    expect((await settings.effective({ project: OTHER_PROJECT, repo: 'Thing' })).prOpenAs).toBe('ready');
    // The repo's own "draft" still wins over the factory's "ready".
    expect((await settings.effective({ project: PROJECT, repo: OTHER_REPO })).prOpenAs).toBe('draft');
    await settings.setOverrides(null, { prOpenAs: 'draft' });
    expect((await settings.effective({ project: PROJECT, repo: REPO })).prOpenAs).toBe('draft');
  });

  it('goes back to the level above when an override is removed, and leaves the others', async () => {
    await settings.setOverrides({ project: PROJECT }, { planApproval: false, maxCostPerJobUsd: 2, notifyEvents: { 'job-failed': false } });
    await settings.setOverrides({ project: PROJECT }, { planApproval: 'inherit', notifyEvents: { 'job-failed': 'inherit' } });

    expect(await settings.getOverrides({ project: PROJECT })).toEqual({ maxCostPerJobUsd: 2 });
    expect((await settings.listProjects()).find((project) => project.name === PROJECT)!.overrides).toEqual({ maxCostPerJobUsd: 2 });
  });

  it('lets a level switch a spending limit off', async () => {
    await settings.setOverrides(null, { maxCostPerJobUsd: 5 });
    await settings.setOverrides({ project: PROJECT, repo: REPO }, { maxCostPerJobUsd: null });

    expect((await settings.effective({ project: PROJECT, repo: REPO })).maxCostPerJobUsd).toBeNull();
    expect((await settings.effective({ project: PROJECT, repo: OTHER_REPO })).maxCostPerJobUsd).toBe(5);
  });

  it('refuses a project or repo it does not know', async () => {
    await expect(settings.setOverrides({ project: 'Nowhere' }, { planTasks: true })).rejects.toBeInstanceOf(UnknownSettingError);
    await expect(settings.setOverrides({ project: PROJECT, repo: 'Nothing' }, { planTasks: true })).rejects.toBeInstanceOf(UnknownSettingError);
  });

  describe('who may start jobs', () => {
    beforeEach(async () => {
      await settings.allowUser('owner@example.com');
    });

    it('replaces the list for a repo that has its own', async () => {
      await settings.setOverrides({ project: PROJECT, repo: REPO }, { allowAnyone: false, allowedUsers: ['Guest@Example.com'] });

      expect(await settings.isAllowedUserFor('guest@example.com', { project: PROJECT, repo: REPO })).toBe(true);
      expect(await settings.isAllowedUserFor('owner@example.com', { project: PROJECT, repo: REPO })).toBe(false);
      expect(await settings.isAllowedUserFor('owner@example.com', { project: PROJECT, repo: OTHER_REPO })).toBe(true);
      expect(await settings.isAllowedUserFor('guest@example.com', { project: PROJECT, repo: null })).toBe(false);
    });

    it('opens one project to anyone, and closes one repo in it again', async () => {
      await settings.setOverrides({ project: PROJECT }, { allowAnyone: true });
      await settings.setOverrides({ project: PROJECT, repo: REPO }, { allowAnyone: false });

      expect(await settings.isAllowedUserFor('stranger@example.com', { project: PROJECT, repo: OTHER_REPO })).toBe(true);
      expect(await settings.isAllowedUserFor('stranger@example.com', { project: PROJECT, repo: REPO })).toBe(false);
      expect(await settings.isAllowedUserFor('owner@example.com', { project: PROJECT, repo: REPO })).toBe(true);
      expect(await settings.isAllowedUserFor('stranger@example.com', { project: OTHER_PROJECT, repo: 'Thing' })).toBe(false);
    });
  });

  describe('the daily spending cap', () => {
    const spend = async (usd: number, overrides: Partial<NewJob> = {}) => {
      const created = await jobs.create(job(overrides));
      await jobs.claimNext((candidate) => candidate.id === created.id);
      await jobs.finish(created.id, { status: 'succeeded', costUsd: usd });
    };

    it('comes from the nearest level that sets one, and counts that level\'s jobs', async () => {
      await settings.setOverrides(null, { dailyCostCapUsd: 50 });
      expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).dailyCap).toEqual({ usd: 50, scope: null });

      await settings.setOverrides({ project: PROJECT }, { dailyCostCapUsd: 10 });
      expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).dailyCap).toEqual({ usd: 10, scope: { project: PROJECT } });

      await settings.setOverrides({ project: PROJECT, repo: REPO }, { dailyCostCapUsd: 3 });
      expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).dailyCap).toEqual({ usd: 3, scope: { project: PROJECT, repo: REPO } });
      expect((await settings.jobSettings({ project: PROJECT, repo: OTHER_REPO })).dailyCap).toEqual({ usd: 10, scope: { project: PROJECT } });

      await settings.setOverrides({ project: PROJECT, repo: REPO }, { dailyCostCapUsd: null });
      expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).dailyCap).toBeNull();
      expect((await settings.jobSettings({ project: OTHER_PROJECT, repo: 'Thing' })).dailyCap).toEqual({ usd: 50, scope: null });
    });

    it('adds up spending for the factory, a project or a repo', async () => {
      await spend(2);
      await spend(3, { repo: OTHER_REPO, workItemId: 2 });
      await spend(7, { project: OTHER_PROJECT, repo: 'Thing', workItemId: 3 });

      expect(await jobs.costSince(0)).toBe(12);
      expect(await jobs.costSince(0, { project: PROJECT })).toBe(5);
      expect(await jobs.costSince(0, { project: PROJECT, repo: REPO })).toBe(2);
    });

    it("counts the reference suite's spending against the cap like any other, at every level: it is real money", async () => {
      await spend(2);
      // A work item the suite created, recorded as its run's before its first job, as the suite does.
      await new ReferenceRuns(handle.db).addItem({ runId: 'gywjx', project: PROJECT, repo: REPO, workItemId: 2, at: 0 });
      await spend(3, { workItemId: 2 });

      expect((await jobs.listForWorkItem(PROJECT, 2))[0]?.referenceRunId).toBe('gywjx');
      expect(await jobs.costSince(0)).toBe(5);
      expect(await jobs.costSince(0, { project: PROJECT })).toBe(5);
      expect(await jobs.costSince(0, { project: PROJECT, repo: REPO })).toBe(5);
    });

    it('passes over a queued job that may not start and takes the next one', async () => {
      const held = await jobs.create(job());
      const free = await jobs.create(job({ repo: OTHER_REPO, workItemId: 2 }));

      const claimed = await jobs.claimNext((candidate) => candidate.repo !== REPO);

      expect(claimed?.id).toBe(free.id);
      expect((await jobs.get(held.id))?.status).toBe('queued');
      expect(await jobs.claimNext(() => false)).toBeUndefined();
      expect((await jobs.claimNext(() => true))?.id).toBe(held.id);
    });
  });

  describe('notifications', () => {
    const FACTORY_URL = 'https://hooks.slack.com/services/T000/B000/factory';
    const PROJECT_URL = 'https://hooks.slack.com/services/T000/B000/project';
    const REPO_URL = 'https://hooks.slack.com/services/T000/B000/repo';
    let store: CredentialStore;
    let sent: string[];
    let notifier: Notifier;

    const finished = async (overrides: Partial<NewJob> = {}) => {
      const created = await jobs.create(job(overrides));
      await jobs.claimNext((candidate) => candidate.id === created.id);
      return jobs.finish(created.id, { status: 'failed', error: 'The build failed.' });
    };

    beforeEach(async () => {
      store = new CredentialStore(handle.db, generateKey());
      sent = [];
      const fetchImpl = (async (input: string | URL | Request) => {
        sent.push(String(input));
        return new Response('ok');
      }) as typeof fetch;
      notifier = new Notifier({ credentials: store, settings, state: new OperationalState(handle.db), slack: new SlackStore(handle.db), logger: createLogger('silent'), fetch: fetchImpl });
      await store.set(webhookUrlName('slack'), FACTORY_URL);
    });

    it('posts to the channel of the nearest level that has one', async () => {
      await store.set(webhookUrlName('slack', { project: PROJECT }), PROJECT_URL);
      await store.set(webhookUrlName('slack', { project: PROJECT, repo: REPO }), REPO_URL);

      await notifier.notifyJob(await finished());
      await notifier.notifyJob(await finished({ repo: OTHER_REPO, workItemId: 2 }));
      await notifier.notifyJob(await finished({ project: OTHER_PROJECT, repo: 'Thing', workItemId: 3 }));

      expect(sent).toEqual([REPO_URL, PROJECT_URL, FACTORY_URL]);
    });

    it('sends only the events the job\'s level has switched on', async () => {
      await settings.setOverrides({ project: PROJECT }, { notifyEvents: { 'job-failed': false } });
      await settings.setOverrides({ project: PROJECT, repo: OTHER_REPO }, { notifyEvents: { 'job-failed': true } });

      await notifier.notifyJob(await finished());
      expect(sent).toEqual([]);
      await notifier.notifyJob(await finished({ repo: OTHER_REPO, workItemId: 2 }));
      expect(sent).toEqual([FACTORY_URL]);
    });

    it('tests only the level\'s own channel', async () => {
      await expect(notifier.sendTest('slack', { project: PROJECT })).rejects.toThrow('No webhook address');
      await store.set(webhookUrlName('slack', { project: PROJECT }), PROJECT_URL);
      await notifier.sendTest('slack', { project: PROJECT });
      expect(sent).toEqual([PROJECT_URL]);
    });
  });

  describe('an upgrade from the per-setting factory code', () => {
    /** Writes rows exactly as the code before one mechanism stored them: the factory's in `settings` and `allowed_users`, a project's and a repo's in `setting_overrides`. */
    const seed = async (factoryRows: Record<string, string>, people: string[], levels: { project: string; repo: string; rows: Record<string, string> }[]) => {
      for (const [key, value] of Object.entries(factoryRows)) {
        await handle.db.insert(settingsTable).values({ key, value, updatedAt: now });
      }
      for (const user of people) {
        await handle.db.insert(allowedUsersTable).values({ user, addedAt: now });
      }
      for (const level of levels) {
        for (const [key, value] of Object.entries(level.rows)) {
          await handle.db.insert(settingOverrides).values({ project: level.project, repo: level.repo, key, value, updatedAt: now });
        }
      }
    };

    it('reads every stored value at every level the way the old getters did, and gets the same values in force', async () => {
      await seed(
        {
          // The factory, as setAnyoneAllowed, setLimit, setPlanApprovalRequired, setPrReviewerMode, setStageModel and the rest wrote it.
          'allow-anyone': 'false',
          'max-cost-per-job-usd': '5',
          'plan-approval': 'false',
          'plan-tasks': 'true',
          'auto-review': 'true',
          'auto-address': 'false',
          'pr-reviewer': 'required',
          'pr-open-as': 'ready',
          'model/review': 'claude-sonnet-5-5',
          'notify/job-cancelled': 'true',
          'notify/job-failed': 'false',
          // Settings that are not scoped stay where they are and are not read as one.
          'organization-url': 'https://dev.azure.com/example',
        },
        ['owner@example.com', 'second@example.com'],
        [
          { project: PROJECT, repo: '', rows: { 'daily-cost-cap-usd': '10', 'max-cost-per-job-usd': 'none', 'plan-approval': 'true', 'model/plan': 'claude-haiku-5-5', 'notify/job-failed': 'true' } },
          { project: PROJECT, repo: REPO, rows: { 'allow-anyone': 'false', 'allowed-users': '["guest@example.com"]', 'pr-open-as': 'draft', 'model/review': 'none', 'auto-review': 'false' } },
        ],
      );

      const factory = {
        // A setting added since this upgrade was written is at its built-in default.
        ...builtInDefaults(),
        allowAnyone: false,
        allowedUsers: ['owner@example.com', 'second@example.com'],
        maxCostPerJobUsd: 5,
        dailyCostCapUsd: null,
        planApproval: false,
        planTasks: true,
        autoReview: true,
        autoAddress: false,
        prReviewer: 'required',
        prOpenAs: 'ready',
        // A stage added since, such as triage, has no model chosen.
        models: { triage: null, refine: null, plan: null, implement: null, review: 'claude-sonnet-5-5', fix: null, address: null, test: null, 'release-notes': null },
        notifyEvents: { 'job-failed': false, 'job-needs-review': true, 'job-cancelled': true, 'credential-expiring': true },
      };
      const project = { ...factory, dailyCostCapUsd: 10, maxCostPerJobUsd: null, planApproval: true, models: { ...factory.models, plan: 'claude-haiku-5-5' }, notifyEvents: { ...factory.notifyEvents, 'job-failed': true } };
      const repo = { ...project, allowedUsers: ['guest@example.com'], prOpenAs: 'draft', autoReview: false, models: { ...project.models, review: null } };

      expect(await settings.factoryValues()).toEqual(factory);
      expect(await settings.effective(null)).toEqual(factory);
      expect(await settings.effective({ project: PROJECT })).toEqual(project);
      expect(await settings.effective({ project: PROJECT, repo: REPO })).toEqual(repo);
      // A repo and a project that set nothing are what the level above has in force.
      expect(await settings.effective({ project: PROJECT, repo: OTHER_REPO })).toEqual(project);
      expect(await settings.effective({ project: OTHER_PROJECT, repo: 'Thing' })).toEqual(factory);
      // What each level sets is read from its own rows, unchanged.
      expect(await settings.getOverrides({ project: PROJECT })).toEqual({ dailyCostCapUsd: 10, maxCostPerJobUsd: null, planApproval: true, models: { plan: 'claude-haiku-5-5' }, notifyEvents: { 'job-failed': true } });
      expect(await settings.getOverrides({ project: PROJECT, repo: REPO })).toEqual({ allowAnyone: false, allowedUsers: ['guest@example.com'], prOpenAs: 'draft', models: { review: null }, autoReview: false });
      // The rules that use them read them the same way, and a job's own read of its settings gives what is in force.
      expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).values).toEqual(repo);
      expect((await settings.jobSettings({ project: PROJECT, repo: OTHER_REPO })).values).toEqual(project);
      expect((await settings.jobSettings({ project: PROJECT, repo: REPO })).dailyCap).toEqual({ usd: 10, scope: { project: PROJECT } });
      expect((await settings.jobSettings({ project: OTHER_PROJECT, repo: 'Thing' })).dailyCap).toBeNull();
      expect(await settings.isAllowedUser('second@example.com')).toBe(true);
      expect(await settings.isAllowedUserFor('owner@example.com', { project: PROJECT, repo: REPO })).toBe(false);
      expect(await settings.isAllowedUserFor('guest@example.com', { project: PROJECT, repo: REPO })).toBe(true);
      expect(await settings.getOrganizationUrl()).toBe('https://dev.azure.com/example');
    });

    it('reads the built-in default where the factory has nothing stored, or something it cannot read, as the old getters did', async () => {
      expect(await settings.factoryValues()).toEqual(builtInDefaults());
      expect(builtInDefaults()).toMatchObject({ allowAnyone: false, planApproval: true, planTasks: false, autoReview: false, autoAddress: false, prReviewer: 'optional', prOpenAs: 'draft', maxCostPerJobUsd: null, dailyCostCapUsd: null });

      // Plan approval was on for anything but "false"; a switch was on only for "true"; a limit was a number above zero; a model a model ID.
      await seed({ 'plan-approval': 'yes', 'plan-tasks': 'yes', 'allow-anyone': '1', 'max-cost-per-job-usd': '0', 'daily-cost-cap-usd': '-3', 'pr-reviewer': 'always', 'pr-open-as': 'Draft', 'model/plan': 'not a model', 'notify/job-cancelled': 'on' }, [], []);

      expect(await settings.factoryValues()).toEqual(builtInDefaults());
    });

    it('writes a change to the whole factory to the same rows the per-setting code wrote', async () => {
      const rows = async () => Object.fromEntries((await handle.db.select().from(settingsTable)).map((row) => [row.key, row.value]));

      await settings.setOverrides(null, {
        allowAnyone: true,
        allowedUsers: ['Owner@Example.com'],
        maxCostPerJobUsd: 5,
        dailyCostCapUsd: 40.5,
        planApproval: false,
        planTasks: true,
        autoReview: false,
        autoAddress: true,
        prReviewer: 'off',
        prOpenAs: 'ready',
        models: { review: 'claude-sonnet-5-5' },
        notifyEvents: { 'job-cancelled': true },
      });

      expect(await rows()).toEqual({
        'allow-anyone': 'true',
        'max-cost-per-job-usd': '5',
        'daily-cost-cap-usd': '40.5',
        'plan-approval': 'false',
        'plan-tasks': 'true',
        'auto-review': 'false',
        'auto-address': 'true',
        'pr-reviewer': 'off',
        'pr-open-as': 'ready',
        'model/review': 'claude-sonnet-5-5',
        'notify/job-cancelled': 'true',
      });
      expect((await handle.db.select().from(allowedUsersTable)).map((row) => row.user)).toEqual(['owner@example.com']);
      // Nothing is written to the table of a project's and a repo's overrides.
      expect(await handle.db.select().from(settingOverrides)).toEqual([]);

      // No limit and the default model are no row, as setLimit(null) and setStageModel(null) left them.
      await settings.setOverrides(null, { maxCostPerJobUsd: null, models: { review: null }, allowedUsers: [] });
      expect(Object.keys(await rows())).not.toContain('max-cost-per-job-usd');
      expect(Object.keys(await rows())).not.toContain('model/review');
      expect(await handle.db.select().from(allowedUsersTable)).toEqual([]);
    });

    it('keeps when each person was added when the list is changed around them', async () => {
      await seed({}, ['owner@example.com'], []);
      now += 1000;

      await settings.setOverrides(null, { allowedUsers: ['owner@example.com', 'new@example.com'] });

      expect(await handle.db.select().from(allowedUsersTable).orderBy(allowedUsersTable.user)).toEqual([
        { user: 'new@example.com', addedAt: now },
        { user: 'owner@example.com', addedAt: now - 1000 },
      ]);
    });
  });
});
