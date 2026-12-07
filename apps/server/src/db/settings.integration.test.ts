// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import { webhookUrlName } from '../notify/notifier.js';
import { FakeWorkItemGateway } from '../orchestrator/fakes.js';
import { Intake } from '../orchestrator/intake.js';
import { Poller } from '../orchestrator/poller.js';
import type { DbHandle } from './client.js';
import { JobRepository } from './jobs.js';
import { auditLog, credentials, factoryPullRequests, jobs, repos, settingOverrides, settings as settingsTable, slackChannels } from './schema.js';
import { SettingConflictError, SettingsRepository, UnknownSettingError } from './settings.js';
import { openTestDatabase } from './testing.js';

const PROJECT = 'Contoso Labs';

describe('SettingsRepository', () => {
  let handle: DbHandle;
  let settings: SettingsRepository;

  beforeEach(async () => {
    handle = await openTestDatabase();
    settings = new SettingsRepository(handle.db, () => 1_000);
  });

  afterEach(() => handle.close());

  describe('the Azure DevOps credential in use', () => {
    it('is the personal access token until someone chooses, and keeps the last choice', async () => {
      expect(await settings.getAdoCredentialChoice()).toBe('pat');

      await settings.setAdoCredentialChoice('service-principal');
      expect(await settings.getAdoCredentialChoice()).toBe('service-principal');
      await settings.setAdoCredentialChoice('pat');
      expect(await settings.getAdoCredentialChoice()).toBe('pat');
    });

    it('refuses anything else, and reads a damaged value as the personal access token', async () => {
      await expect(settings.setAdoCredentialChoice('auto' as never)).rejects.toThrow('Choose one of: pat, service-principal');
      await settings.setAdoCredentialChoice('service-principal');
      await handle.db.update(settingsTable).set({ value: 'something' }).where(eq(settingsTable.key, 'azure-devops-credential'));
      expect(await settings.getAdoCredentialChoice()).toBe('pat');
    });
  });

  describe('retention', () => {
    const FOREVER = { transcripts: null, jobs: null, webhooks: null, audit: null };

    it('keeps everything forever until a period is set, and again once it is cleared', async () => {
      expect(await settings.getRetentionPeriods()).toEqual(FOREVER);

      await settings.setRetentionPeriod('transcripts', 30);
      await settings.setRetentionPeriod('audit', 365);
      await settings.setRetentionPeriod('transcripts', 60);
      expect(await settings.getRetentionPeriods()).toEqual({ ...FOREVER, transcripts: 60, audit: 365 });

      await settings.setRetentionPeriod('transcripts', null);
      await settings.setRetentionPeriod('jobs', null);
      expect(await settings.getRetentionPeriods()).toEqual({ ...FOREVER, audit: 365 });
    });

    it('refuses to store a period below the minimum', async () => {
      await expect(settings.setRetentionPeriod('audit', 89)).rejects.toThrow('at least 90');
      await expect(settings.setRetentionPeriod('jobs', 0)).rejects.toThrow('at least 30');
      expect(await settings.getRetentionPeriods()).toEqual(FOREVER);
    });
  });

  describe('projects and repos', () => {
    it('starts new projects and repos switched off', async () => {
      await settings.addRepo(PROJECT, 'Contoso Web');

      expect(await settings.listProjects()).toEqual([
        { name: PROJECT, formerNames: [], enabled: false, overrides: {}, guidance: {}, repos: [{ name: 'Contoso Web', formerNames: [], missingSince: null, enabled: false, verifyCommands: [], setupCommands: [], holdoutCommands: [], holdoutFolder: null, jobEnvironment: [], warmUp: { commands: [], keyFiles: [], probe: null, paths: [] }, lastWarmUp: null, warmCaches: [], guidance: {}, overrides: {} }] },
      ]);
      expect(await settings.enabledProjects()).toEqual([]);
    });

    it('keeps existing settings when a project or repo is seen again', async () => {
      await settings.addRepo(PROJECT, 'Contoso Web');
      await settings.setProjectEnabled(PROJECT, true);
      await settings.setRepoEnabled(PROJECT, 'Contoso Web', true);

      await settings.addRepo(PROJECT, 'Contoso Web');
      await settings.addRepo(PROJECT, 'Acme Factory');

      expect(await settings.listProjects()).toEqual([
        {
          name: PROJECT,
          formerNames: [],
          enabled: true,
          overrides: {},
          guidance: {},
          repos: [
            { name: 'Acme Factory', formerNames: [], missingSince: null, enabled: false, verifyCommands: [], setupCommands: [], holdoutCommands: [], holdoutFolder: null, jobEnvironment: [], warmUp: { commands: [], keyFiles: [], probe: null, paths: [] }, lastWarmUp: null, warmCaches: [], guidance: {}, overrides: {} },
            { name: 'Contoso Web', formerNames: [], missingSince: null, enabled: true, verifyCommands: [], setupCommands: [], holdoutCommands: [], holdoutFolder: null, jobEnvironment: [], warmUp: { commands: [], keyFiles: [], probe: null, paths: [] }, lastWarmUp: null, warmCaches: [], guidance: {}, overrides: {} },
          ],
        },
      ]);
    });

    it('lists only enabled projects for the poller', async () => {
      await settings.addProject('Alpha');
      await settings.addProject('Beta');
      await settings.setProjectEnabled('Beta', true);

      expect(await settings.enabledProjects()).toEqual(['Beta']);
    });

    it('rejects changes to projects and repos it does not know', async () => {
      await settings.addProject(PROJECT);

      await expect(settings.setProjectEnabled('Nope', true)).rejects.toBeInstanceOf(UnknownSettingError);
      await expect(settings.setRepoEnabled(PROJECT, 'Nope', true)).rejects.toBeInstanceOf(UnknownSettingError);
    });
  });

  describe('removeMissingRepo', () => {
    const GONE = 'Contoso Labs';
    const job = (id: string, status: string) =>
      handle.db.insert(jobs).values({ id, project: PROJECT, workItemId: 7, repo: GONE, stage: 'implement', status, triggeredBy: 'ana', triggerTag: 'factory:implement', triggeredAt: 1, createdAt: 1 });
    const hook = (name: string) => handle.db.insert(credentials).values({ name, sealedValue: 'v', sealedDataKey: 'k', masterKeyId: 'm', createdAt: 1, updatedAt: 1 });

    beforeEach(async () => {
      await settings.addRepo(PROJECT, GONE);
      await settings.addRepo(PROJECT, 'Contoso Web');
      await settings.setOverrides({ project: PROJECT, repo: GONE }, { maxCostPerJobUsd: 2 });
      await settings.setOverrides({ project: PROJECT, repo: 'Contoso Web' }, { maxCostPerJobUsd: 3 });
      await handle.db.insert(slackChannels).values({ project: PROJECT, repo: GONE, channelId: 'C1', updatedAt: 1 });
      await hook(webhookUrlName('teams', { project: PROJECT, repo: GONE }));
      await hook(webhookUrlName('teams', { project: PROJECT }));
    });

    const missing = () => handle.db.update(repos).set({ missingSince: 500 }).where(eq(repos.name, GONE));

    it('removes a missing repo with what is set for it alone, and keeps its history and its neighbours', async () => {
      await missing();
      await job('job-1', 'succeeded');
      await handle.db.insert(factoryPullRequests).values({ project: PROJECT, repo: GONE, pullRequestId: 5, workItemId: 7, branch: 'factory/7', openedAt: 1 });

      await settings.transaction((changing) => changing.removeMissingRepo(PROJECT, GONE));

      expect((await settings.listProjects())[0]!.repos.map((each) => each.name)).toEqual(['Contoso Web']);
      expect(await handle.db.select({ repo: settingOverrides.repo }).from(settingOverrides).where(eq(settingOverrides.project, PROJECT))).toEqual([{ repo: 'Contoso Web' }]);
      expect(await handle.db.select().from(slackChannels)).toEqual([]);
      expect(await handle.db.select({ name: credentials.name }).from(credentials)).toEqual([{ name: webhookUrlName('teams', { project: PROJECT }) }]);
      expect(await handle.db.select({ id: jobs.id, repo: jobs.repo }).from(jobs)).toEqual([{ id: 'job-1', repo: GONE }]);
      expect(await handle.db.select({ repo: factoryPullRequests.repo }).from(factoryPullRequests)).toEqual([{ repo: GONE }]);
    });

    it('refuses a repo Azure DevOps still lists, changing nothing', async () => {
      await expect(settings.transaction((changing) => changing.removeMissingRepo(PROJECT, GONE))).rejects.toThrow(
        new SettingConflictError('The repo "Contoso Labs" in "Contoso Labs" is still in Azure DevOps, so it cannot be removed. Switch it off instead.'),
      );
      expect((await settings.listProjects())[0]!.repos.map((each) => each.name)).toEqual([GONE, 'Contoso Web']);
    });

    it('refuses while the repo has a queued or running job, and removes it once the job has finished', async () => {
      await missing();
      for (const status of ['queued', 'running']) {
        await handle.db.delete(jobs);
        await job('job-1', status);
        await expect(settings.transaction((changing) => changing.removeMissingRepo(PROJECT, GONE))).rejects.toBeInstanceOf(SettingConflictError);
      }
      expect(await handle.db.select().from(slackChannels)).toHaveLength(1);

      await handle.db.update(jobs).set({ status: 'cancelled' });
      await settings.transaction((changing) => changing.removeMissingRepo(PROJECT, GONE));
      expect((await settings.listProjects())[0]!.repos.map((each) => each.name)).toEqual(['Contoso Web']);
    });

    it('refuses a repo it does not know', async () => {
      await expect(settings.transaction((changing) => changing.removeMissingRepo(PROJECT, 'Nope'))).rejects.toBeInstanceOf(UnknownSettingError);
      await expect(settings.transaction((changing) => changing.removeMissingRepo('Elsewhere', GONE))).rejects.toBeInstanceOf(UnknownSettingError);
      expect(await handle.db.select().from(auditLog)).toEqual([]);
    });
  });

  describe('resolveRepo', () => {
    beforeEach(async () => {
      await settings.addRepo(PROJECT, 'Contoso Web');
      await settings.addRepo(PROJECT, 'Acme Factory');
      await settings.setProjectEnabled(PROJECT, true);
      await settings.setRepoEnabled(PROJECT, 'Contoso Web', true);
    });

    it('accepts an enabled repo, matched without regard to case, and returns its stored name', async () => {
      expect(await settings.resolveRepo(PROJECT, ' contoso web ')).toBe('Contoso Web');
    });

    it('refuses a repo that is switched off or unknown', async () => {
      expect(await settings.resolveRepo(PROJECT, 'Acme Factory')).toBeNull();
      expect(await settings.resolveRepo(PROJECT, 'Elsewhere')).toBeNull();
    });

    it('refuses everything in a project that is switched off or unknown', async () => {
      expect(await settings.resolveRepo('Unknown', 'Contoso Web')).toBeNull();
      await settings.setProjectEnabled(PROJECT, false);

      expect(await settings.resolveRepo(PROJECT, 'Contoso Web')).toBeNull();
      expect(await settings.enabledRepos(PROJECT)).toEqual([]);
    });

    it('stores, replaces and clears the verification commands of a repo', async () => {
      expect(await settings.getVerifyCommands(PROJECT, 'Contoso Web')).toEqual([]);

      await settings.setVerifyCommands(PROJECT, 'Contoso Web', [' npm ci ', '', 'npm test']);
      expect(await settings.getVerifyCommands(PROJECT, 'Contoso Web')).toEqual(['npm ci', 'npm test']);
      expect((await settings.listProjects())[0]!.repos.find((repo) => repo.name === 'Contoso Web')!.verifyCommands).toEqual(['npm ci', 'npm test']);

      await settings.setVerifyCommands(PROJECT, 'Contoso Web', []);
      expect(await settings.getVerifyCommands(PROJECT, 'Contoso Web')).toEqual([]);

      await expect(settings.setVerifyCommands(PROJECT, 'Nope', ['x'])).rejects.toBeInstanceOf(UnknownSettingError);

      expect(await settings.getSetupCommands(PROJECT, 'Contoso Web')).toEqual([]);
      await settings.setSetupCommands(PROJECT, 'Contoso Web', [' npm ci ', '']);
      expect(await settings.getSetupCommands(PROJECT, 'Contoso Web')).toEqual(['npm ci']);
      expect(await settings.getVerifyCommands(PROJECT, 'Contoso Web')).toEqual([]);
      expect((await settings.listProjects())[0]!.repos.find((repo) => repo.name === 'Contoso Web')!.setupCommands).toEqual(['npm ci']);
      await settings.setSetupCommands(PROJECT, 'Contoso Web', []);
      expect(await settings.getSetupCommands(PROJECT, 'Contoso Web')).toEqual([]);
      await expect(settings.setSetupCommands(PROJECT, 'Nope', ['x'])).rejects.toBeInstanceOf(UnknownSettingError);

      expect(await settings.getGuidance(PROJECT, 'Contoso Web')).toEqual({});
      await settings.setGuidance(PROJECT, 'Contoso Web', { all: ' Use pnpm. ', review: 'Be strict about tests.', plan: '   ', nonsense: 'dropped' } as never);
      expect(await settings.getGuidance(PROJECT, 'Contoso Web')).toEqual({ all: 'Use pnpm.', review: 'Be strict about tests.' });
      await expect(settings.setGuidance(PROJECT, 'Contoso Web', { all: 'x'.repeat(8_001) })).rejects.toThrow('at most 8000 characters');
      await settings.setGuidance(PROJECT, 'Contoso Web', {});
      expect(await settings.getGuidance(PROJECT, 'Contoso Web')).toEqual({});
      await expect(settings.setGuidance(PROJECT, 'Nope', { all: 'x' })).rejects.toBeInstanceOf(UnknownSettingError);
      expect(await settings.getVerifyCommands(PROJECT, 'Nope')).toEqual([]);
    });

    it("has no target branch among a repo's settings: a job's branch is its Feature run's", async () => {
      const [project] = await settings.listProjects();

      expect(project!.repos.find((repo) => repo.name === 'Contoso Web')).not.toHaveProperty('targetBranch');
      expect(await settings.jobSettings({ project: PROJECT, repo: 'Contoso Web' })).not.toHaveProperty('targetBranch');
    });

    it('keeps guidance for every repository and for a project, and gives a job all three levels', async () => {
      await settings.addRepo(PROJECT, 'Contoso Web');
      expect((await settings.jobSettings({ project: PROJECT, repo: 'Contoso Web' })).guidance).toEqual({ factory: {}, project: {}, repo: {} });

      await settings.setFactoryGuidance({ all: ' A story needs acceptance criteria. ', plan: '   ', nonsense: 'dropped' } as never);
      await settings.setProjectGuidance(PROJECT, { review: 'Be strict about tests.', refine: '' });
      await settings.setGuidance(PROJECT, 'Contoso Web', { all: 'Use pnpm.' });

      expect(await settings.getFactoryGuidance()).toEqual({ all: 'A story needs acceptance criteria.' });
      expect(await settings.getProjectGuidance(PROJECT)).toEqual({ review: 'Be strict about tests.' });
      expect((await settings.listProjects())[0]).toMatchObject({ name: PROJECT, guidance: { review: 'Be strict about tests.' } });
      expect((await settings.jobSettings({ project: PROJECT, repo: 'Contoso Web' })).guidance).toEqual({
        factory: { all: 'A story needs acceptance criteria.' },
        project: { review: 'Be strict about tests.' },
        repo: { all: 'Use pnpm.' },
      });
      // A repo or a project the factory does not know still gets what is written above it.
      expect((await settings.jobSettings({ project: 'Nowhere', repo: 'Nope' })).guidance).toEqual({ factory: { all: 'A story needs acceptance criteria.' }, project: {}, repo: {} });

      await expect(settings.setFactoryGuidance({ all: 'x'.repeat(8_001) })).rejects.toThrow('at most 8000 characters');
      await expect(settings.setProjectGuidance(PROJECT, { plan: 'x'.repeat(8_001) })).rejects.toThrow('at most 8000 characters');
      await expect(settings.setProjectGuidance('Nowhere', { all: 'x' })).rejects.toBeInstanceOf(UnknownSettingError);
      expect(await settings.getFactoryGuidance()).toEqual({ all: 'A story needs acceptance criteria.' });

      await settings.setFactoryGuidance({});
      await settings.setProjectGuidance(PROJECT, {});
      expect((await settings.jobSettings({ project: PROJECT, repo: 'Contoso Web' })).guidance).toEqual({ factory: {}, project: {}, repo: { all: 'Use pnpm.' } });
    });

    it("reads a job's settings the same inside a transaction, where its reads cannot be one batch, and sees the transaction's own change", async () => {
      await settings.addRepo(PROJECT, 'Contoso Web');
      await settings.setVerifyCommands(PROJECT, 'Contoso Web', ['npm test']);
      const scope = { project: PROJECT, repo: 'Contoso Web' };
      const outside = await settings.jobSettings(scope);

      const inside = await settings.transaction(async (changing) => {
        const before = await changing.jobSettings(scope);
        await changing.setOverrides(scope, { maxCostPerJobUsd: 2 });
        return { before, after: await changing.jobSettings(scope) };
      });

      expect(inside.before).toEqual(outside);
      expect(inside.after).toEqual({ ...outside, values: { ...outside.values, maxCostPerJobUsd: 2 } });
      expect(await settings.jobSettings(scope)).toEqual(inside.after);
    });

    it('lists the repos that are switched on', async () => {
      await settings.addRepo(PROJECT, 'Another');
      await settings.setRepoEnabled(PROJECT, 'Another', true);

      expect(await settings.enabledRepos(PROJECT)).toEqual(['Another', 'Contoso Web']);
    });
  });

  describe('allowlist', () => {
    it('starts empty, so nobody can trigger the factory', async () => {
      expect(await settings.isAllowedUser('owner@example.com')).toBe(false);
    });

    it('matches users without regard to case', async () => {
      await settings.allowUser(' Owner@Example.com ');
      await settings.allowUser('owner@example.com');

      expect(await settings.isAllowedUser('OWNER@example.com')).toBe(true);
      expect(await settings.listAllowedUsers()).toEqual(['owner@example.com']);
    });

    it('removes a user', async () => {
      await settings.allowUser('owner@example.com');

      expect(await settings.disallowUser('Owner@example.com')).toBe(true);
      expect(await settings.disallowUser('owner@example.com')).toBe(false);
      expect(await settings.isAllowedUser('owner@example.com')).toBe(false);
    });
  });

  describe('dashboard URL', () => {
    it('is unset at first, stored without a trailing slash, and can be cleared', async () => {
      expect(await settings.getDashboardUrl()).toBeNull();

      await settings.setDashboardUrl(' https://factory.example.com/ ');
      expect(await settings.getDashboardUrl()).toBe('https://factory.example.com');
      await settings.setDashboardUrl('http://localhost:8787');
      expect(await settings.getDashboardUrl()).toBe('http://localhost:8787');

      await settings.setDashboardUrl(null);
      expect(await settings.getDashboardUrl()).toBeNull();
    });

    it.each(['factory.example.com', 'ftp://factory.example.com', 'https://user:secret@factory.example.com', ''])('rejects %j', async (url) => {
      await expect(settings.setDashboardUrl(url)).rejects.toThrow('http or https URL');
    });
  });

  describe('organization URL', () => {
    it('is unset at first', async () => {
      expect(await settings.getOrganizationUrl()).toBeNull();
    });

    it('stores and replaces the URL without a trailing slash', async () => {
      await settings.setOrganizationUrl('https://dev.azure.com/first/');
      await settings.setOrganizationUrl('https://dev.azure.com/second');

      expect(await settings.getOrganizationUrl()).toBe('https://dev.azure.com/second');
    });

    it.each(['http://dev.azure.com/org', 'dev.azure.com/org', ''])('rejects %j', async (url) => {
      await expect(settings.setOrganizationUrl(url)).rejects.toThrow('https URL');
    });
  });

  describe('driving the poller and intake', () => {
    let jobs: JobRepository;
    let gateway: FakeWorkItemGateway;
    let poller: Poller;

    beforeEach(async () => {
      jobs = new JobRepository(handle.db);
      gateway = new FakeWorkItemGateway();
      const logger = createLogger('silent');
      const intake = new Intake(
        jobs,
        gateway,
        {
          isAllowedUser: (user) => settings.isAllowedUser(user),
          resolveRepo: (project, repo) => settings.resolveRepo(project, repo),
          enabledRepos: (project) => settings.enabledRepos(project),
          allowsFactoryAuto: async (scope) => (await settings.effective(scope)).allowFactoryAuto,
        },
        logger,
      );
      poller = new Poller(gateway, intake, { intervalMs: 60_000, enabledProjects: () => settings.enabledProjects() }, logger);

      await settings.addRepo(PROJECT, 'Contoso Web');
      await settings.addRepo(PROJECT, 'Acme Factory');
      await settings.allowUser('owner@example.com');
      gateway.add({ project: PROJECT, id: 1, title: 'Plan me', tags: ['factory:plan'] });
    });

    it('skips a project that is switched off', async () => {
      const result = await poller.pollOnce();

      expect(result).toMatchObject({ projects: 0, seen: 0 });
      expect(gateway.tagsOf(PROJECT, 1)).toEqual(['factory:plan']);
    });

    it('queues a job once the project and repo are switched on', async () => {
      await settings.setProjectEnabled(PROJECT, true);
      await settings.setRepoEnabled(PROJECT, 'Contoso Web', true);

      const result = await poller.pollOnce();

      expect(result).toMatchObject({ projects: 1, queued: 1 });
      expect((await jobs.list())[0]).toMatchObject({ repo: 'Contoso Web', triggeredBy: 'owner@example.com' });
    });

    it('refuses a job that targets a repo that is switched off, with a comment', async () => {
      await settings.setProjectEnabled(PROJECT, true);
      await settings.setRepoEnabled(PROJECT, 'Contoso Web', true);
      gateway.add({ project: PROJECT, id: 2, title: 'Other repo', tags: ['factory:plan'], description: 'Repo: Acme Factory' });

      const result = await poller.pollOnce();

      expect(result).toMatchObject({ queued: 1, refused: 1 });
      expect(gateway.tagsOf(PROJECT, 2)).toEqual([]);
      const comment = gateway.comments.find((entry) => entry.id === 2)?.markdown;
      expect(comment).toContain('names the repo "Acme Factory", which is not switched on');
      expect(comment).toContain('Repos switched on for this project: `Contoso Web`.');
    });

    it("refuses a trigger on an item tagged factory:auto where the repo's stored settings do not allow it, and queues it where they do", async () => {
      await settings.setProjectEnabled(PROJECT, true);
      await settings.setRepoEnabled(PROJECT, 'Contoso Web', true);
      await settings.addRepo(PROJECT, 'Sigil Docs');
      await settings.setRepoEnabled(PROJECT, 'Sigil Docs', true);
      await settings.setOverrides({ project: PROJECT, repo: 'Contoso Web' }, { allowFactoryAuto: false });
      gateway.add({ project: PROJECT, id: 2, title: 'Chained here', tags: ['factory:auto', 'factory:plan'], description: 'Repo: Contoso Web' });
      gateway.add({ project: PROJECT, id: 3, title: 'Chained there', tags: ['factory:auto', 'factory:plan'], description: 'Repo: Sigil Docs' });

      const result = await poller.pollOnce();

      expect(result).toMatchObject({ queued: 2, refused: 1 });
      expect(gateway.tagsOf(PROJECT, 2)).toEqual(['factory:auto']);
      expect(gateway.comments.find((entry) => entry.id === 2)?.markdown).toContain('the factory is set not to chain stages by itself for the repo "Contoso Web"');
      expect((await jobs.list()).map((job) => [job.workItemId, job.repo]).sort()).toEqual([
        [1, 'Contoso Web'],
        [3, 'Sigil Docs'],
      ]);
    });

    it('refuses a user who is not on the allowlist', async () => {
      await settings.setProjectEnabled(PROJECT, true);
      await settings.setRepoEnabled(PROJECT, 'Contoso Web', true);
      await settings.disallowUser('owner@example.com');

      expect(await poller.pollOnce()).toMatchObject({ queued: 0, refused: 1 });
    });
  });
});
