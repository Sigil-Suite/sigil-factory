// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { DirectoryRecords } from '../db/renames.js';
import { auditLog, factoryPullRequests, factoryPushes, featureProposals, featureRuns, jobs, projects, slackChannels } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { webhookUrlName } from '../notify/notifier.js';
import { Discovery, type DirectorySource } from './discovery.js';

type Listed = { id: string; name: string; repos: { id: string; name: string; disabled: boolean }[] };

const repoView = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  formerNames: [],
  missingSince: null,
  enabled: false,
  verifyCommands: [],
  setupCommands: [],
  holdoutCommands: [],
  holdoutFolder: null,
  jobEnvironment: [],
  warmUp: { commands: [], keyFiles: [], probe: null, paths: [] },
  lastWarmUp: null,
  warmCaches: [],
  guidance: {},
  overrides: {},
  ...over,
});

describe('Discovery', () => {
  let handle: DbHandle;
  let settings: SettingsRepository;
  let store: CredentialStore;
  let records: DirectoryRecords;
  let directory: Listed[];
  let failing: Set<string>;
  const logger = createLogger('silent');

  const source: DirectorySource = {
    listProjects: async () => directory.map(({ id, name }) => ({ id, name })),
    listRepos: async (project) => {
      if (failing.has(project)) {
        throw new Error('unavailable');
      }
      return directory.find((each) => each.name === project)?.repos ?? [];
    },
  };
  const discovery = (now?: () => number) => new Discovery(source, records, logger, now);
  const project = (name: string) => directory.find((each) => each.name === name)!;
  const insertJob = (id: string, status: string, repo = 'Acme Factory') =>
    handle.db.insert(jobs).values({ id, project: 'Contoso Labs', workItemId: 7, repo, stage: 'implement', status, triggeredBy: 'ana', triggerTag: 'factory:implement', triggeredAt: 1, createdAt: 1 });

  beforeEach(async () => {
    handle = await openTestDatabase();
    settings = new SettingsRepository(handle.db);
    store = new CredentialStore(handle.db, generateKey());
    records = new DirectoryRecords(handle.db, store, () => 9_000);
    failing = new Set();
    directory = [
      {
        id: 'p-rt',
        name: 'Contoso Labs',
        repos: [
          { id: 'r-factory', name: 'Acme Factory', disabled: false },
          { id: 'r-old', name: 'Old Repo', disabled: true },
        ],
      },
      { id: 'p-sandbox', name: 'Acme Sandbox', repos: [] },
    ];
  });

  afterEach(() => handle.close());

  it('records every project and usable repo, switched off, with their IDs', async () => {
    const result = await discovery(() => 7_000).refresh();

    expect(result).toEqual({ projects: 2, repos: 1, errors: 0, renamed: 0, missing: 0, notes: [], finishedAt: 7_000 });
    expect(await settings.listProjects()).toEqual([
      { name: 'Acme Sandbox', formerNames: [], enabled: false, overrides: {}, guidance: {}, repos: [] },
      { name: 'Contoso Labs', formerNames: [], enabled: false, overrides: {}, guidance: {}, repos: [repoView('Acme Factory')] },
    ]);
    expect(await records.known()).toEqual(
      expect.arrayContaining([
        { name: 'Contoso Labs', adoId: 'p-rt', repos: [{ name: 'Acme Factory', adoId: 'r-factory' }] },
        { name: 'Acme Sandbox', adoId: 'p-sandbox', repos: [] },
      ]),
    );
  });

  it('adds new repos on a later refresh without touching existing settings', async () => {
    const discover = discovery();
    await discover.refresh();
    await settings.setProjectEnabled('Contoso Labs', true);
    await settings.setRepoEnabled('Contoso Labs', 'Acme Factory', true);
    project('Contoso Labs').repos.push({ id: 'r-sandbox', name: 'Contoso Web', disabled: false });

    await discover.refresh();

    expect((await settings.listProjects())[1]).toEqual({
      name: 'Contoso Labs',
      formerNames: [],
      enabled: true,
      overrides: {},
      guidance: {},
      repos: [repoView('Acme Factory', { enabled: true }), repoView('Contoso Web')],
    });
  });

  it('gives the projects and repos it knew only by name their IDs', async () => {
    await settings.addRepo('Contoso Labs', 'Acme Factory');
    await settings.setProjectEnabled('Contoso Labs', true);

    await discovery().refresh();

    expect((await records.known()).find((each) => each.name === 'Contoso Labs')).toEqual({ name: 'Contoso Labs', adoId: 'p-rt', repos: [{ name: 'Acme Factory', adoId: 'r-factory' }] });
    expect((await settings.listProjects()).find((each) => each.name === 'Contoso Labs')!.enabled).toBe(true);
  });

  it('keeps a project that has disappeared from Azure DevOps', async () => {
    const discover = discovery();
    await discover.refresh();
    directory = directory.filter((each) => each.name !== 'Acme Sandbox');

    await discover.refresh();

    expect((await settings.listProjects()).map((each) => each.name)).toEqual(['Acme Sandbox', 'Contoso Labs']);
  });

  describe('a repo Azure DevOps no longer lists', () => {
    beforeEach(async () => {
      // The default repo Azure DevOps made with the project, known to the factory by name only, then deleted there.
      await settings.addRepo('Contoso Labs', 'Contoso Labs');
    });

    it('is marked missing from the first refresh that does not find it, and kept with its settings', async () => {
      const result = await discovery().refresh();

      expect(result).toMatchObject({ repos: 1, missing: 1 });
      expect((await settings.listProjects())[1]!.repos).toEqual([repoView('Acme Factory'), repoView('Contoso Labs', { missingSince: 9_000 })]);
    });

    it('keeps the time it was first found missing', async () => {
      await discovery().refresh();
      const later = new DirectoryRecords(handle.db, store, () => 20_000);

      await new Discovery(source, later, logger).refresh();

      expect((await settings.listProjects())[1]!.repos.find((each) => each.name === 'Contoso Labs')!.missingSince).toBe(9_000);
    });

    it('is no longer missing once Azure DevOps lists it again, by its name', async () => {
      await discovery().refresh();
      project('Contoso Labs').repos.push({ id: 'r-rt', name: 'contoso labs', disabled: false });

      const result = await discovery().refresh();

      expect(result.missing).toBe(0);
      expect((await settings.listProjects())[1]!.repos.find((each) => each.name === 'Contoso Labs')).toMatchObject({ missingSince: null });
      expect((await records.known()).find((each) => each.name === 'Contoso Labs')!.repos).toEqual(expect.arrayContaining([{ name: 'Contoso Labs', adoId: 'r-rt' }]));
    });

    it('is not marked while the project’s repos cannot be listed', async () => {
      failing.add('Contoso Labs');

      expect(await discovery().refresh()).toMatchObject({ missing: 0, errors: 1 });
      expect((await settings.listProjects())[1]!.repos.find((each) => each.name === 'Contoso Labs')!.missingSince).toBeNull();
    });

    it('does not count a repo that Azure DevOps lists as disabled', async () => {
      await settings.addRepo('Contoso Labs', 'Old Repo');

      expect(await discovery().refresh()).toMatchObject({ missing: 1 });
      expect((await settings.listProjects())[1]!.repos.find((each) => each.name === 'Old Repo')!.missingSince).toBeNull();
    });
  });

  it('carries on when the repos of one project cannot be listed', async () => {
    failing.add('Contoso Labs');

    const result = await discovery().refresh();

    expect(result).toMatchObject({ projects: 2, repos: 0, errors: 1 });
  });

  it('reports a failure to list projects and remembers the result', async () => {
    const discover = new Discovery({ ...source, listProjects: () => Promise.reject(new Error('down')) }, records, logger);
    expect(discover.lastResult).toBeNull();

    discover.start(60_000);
    await discover.stop();

    expect(discover.lastResult).toMatchObject({ projects: 0, errors: 1 });
  });

  describe('a project renamed in Azure DevOps', () => {
    beforeEach(async () => {
      await discovery().refresh();
      await settings.setProjectEnabled('Contoso Labs', true);
      await settings.setRepoEnabled('Contoso Labs', 'Acme Factory', true);
      await settings.setVerifyCommands('Contoso Labs', 'Acme Factory', ['npm test']);
      await settings.setOverrides({ project: 'Contoso Labs' }, { maxCostPerJobUsd: 3 });
      await insertJob('job-1', 'succeeded');
      await handle.db.insert(factoryPullRequests).values({ project: 'Contoso Labs', repo: 'Acme Factory', pullRequestId: 5, workItemId: 7, branch: 'factory/7', openedAt: 1 });
      await handle.db.insert(factoryPushes).values({ project: 'Contoso Labs', repo: 'Acme Factory', branch: 'factory/7', jobId: 'job-1', firstPushedAt: 1, lastPushedAt: 1 });
      await handle.db.insert(slackChannels).values({ project: 'Contoso Labs', repo: 'Acme Factory', channelId: 'C1', updatedAt: 1 });
      await handle.db.insert(featureRuns).values({ id: 'run-1', project: 'Contoso Labs', featureId: 70, featureTitle: 'Feature runs', repo: 'Acme Factory', phase: 'refine', state: 'waiting', startedBy: 'ana', phaseStartedBy: 'ana', phaseStartedAt: 1, children: [], childrenReadAt: 1, createdAt: 1, updatedAt: 1 });
      await handle.db.insert(featureProposals).values({ id: 'proposal-1', runId: 'run-1', project: 'Contoso Labs', storyId: 71, jobId: 'job-1', description: 'New text', acceptanceCriteria: null, rev: 3, proposedAt: 1, status: 'pending' });
      await store.set(webhookUrlName('teams', { project: 'Contoso Labs', repo: 'Acme Factory' }), 'https://example.test/hook');
      project('Contoso Labs').name = 'Contoso Research';
    });

    it('is renamed with its settings, its repos and everything kept under its name', async () => {
      const result = await discovery().refresh();

      expect(result).toMatchObject({ projects: 2, repos: 1, renamed: 1, notes: [] });
      const renamed = (await settings.listProjects()).find((each) => each.name === 'Contoso Research')!;
      expect(renamed).toEqual({
        name: 'Contoso Research',
        formerNames: ['Contoso Labs'],
        enabled: true,
        overrides: { maxCostPerJobUsd: 3 },
        guidance: {},
        repos: [repoView('Acme Factory', { enabled: true, verifyCommands: ['npm test'] })],
      });
      expect((await settings.listProjects()).map((each) => each.name)).toEqual(['Acme Sandbox', 'Contoso Research']);
      expect(await handle.db.select({ project: jobs.project }).from(jobs)).toEqual([{ project: 'Contoso Research' }]);
      expect(await handle.db.select({ project: factoryPullRequests.project }).from(factoryPullRequests)).toEqual([{ project: 'Contoso Research' }]);
      expect(await handle.db.select({ project: factoryPushes.project }).from(factoryPushes)).toEqual([{ project: 'Contoso Research' }]);
      expect(await handle.db.select({ project: slackChannels.project }).from(slackChannels)).toEqual([{ project: 'Contoso Research' }]);
      expect(await handle.db.select({ project: featureRuns.project, repo: featureRuns.repo }).from(featureRuns)).toEqual([{ project: 'Contoso Research', repo: 'Acme Factory' }]);
      expect(await handle.db.select({ project: featureProposals.project }).from(featureProposals)).toEqual([{ project: 'Contoso Research' }]);
      expect(await store.get(webhookUrlName('teams', { project: 'Contoso Research', repo: 'Acme Factory' }))).toBe('https://example.test/hook');
      expect(await store.info(webhookUrlName('teams', { project: 'Contoso Labs', repo: 'Acme Factory' }))).toBeNull();
      expect(await settings.resolveRepo('Contoso Research', 'Acme Factory')).toBe('Acme Factory');
    });

    it('is written to the audit log by the factory', async () => {
      await discovery().refresh();

      expect(await handle.db.select({ actor: auditLog.actor, action: auditLog.action, target: auditLog.target, detail: auditLog.detail }).from(auditLog)).toEqual([
        { actor: 'factory', action: 'factory.rename', target: 'Contoso Research', detail: { kind: 'project', from: 'Contoso Labs', adoId: 'p-rt' } },
      ]);
    });

    it('waits while a job in the project is running, and is renamed at a refresh after it finishes', async () => {
      await insertJob('job-2', 'running', 'Elsewhere');

      const waiting = await discovery().refresh();

      expect(waiting).toMatchObject({ renamed: 0, notes: ['The project "Contoso Labs" is called "Contoso Research" in Azure DevOps now. It is renamed at the first refresh after its running job finishes.'] });
      expect((await settings.listProjects()).map((each) => each.name)).toEqual(['Acme Sandbox', 'Contoso Labs']);

      await handle.db.update(jobs).set({ status: 'succeeded' }).where(eq(jobs.id, 'job-2'));
      expect(await discovery().refresh()).toMatchObject({ renamed: 1, notes: [] });
      expect((await settings.listProjects()).map((each) => each.name)).toEqual(['Acme Sandbox', 'Contoso Research']);
    });

    it('is not renamed onto a project the factory already has, which is said on Settings', async () => {
      await settings.addProject('Contoso Research');

      const result = await discovery().refresh();

      expect(result.notes).toEqual(['The project "Contoso Labs" is called "Contoso Research" in Azure DevOps now, but the factory already has a project called "Contoso Research", so it has not been renamed.']);
      expect((await handle.db.select({ name: projects.name, adoId: projects.adoId }).from(projects)).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
        { name: 'Acme Sandbox', adoId: 'p-sandbox' },
        { name: 'Contoso Labs', adoId: 'p-rt' },
        { name: 'Contoso Research', adoId: null },
      ]);
    });
  });

  describe('a repo renamed in Azure DevOps', () => {
    beforeEach(async () => {
      await discovery().refresh();
      await settings.setProjectEnabled('Contoso Labs', true);
      await settings.setRepoEnabled('Contoso Labs', 'Acme Factory', true);
      await settings.setOverrides({ project: 'Contoso Labs', repo: 'Acme Factory' }, { maxCostPerJobUsd: 2 });
      await insertJob('job-1', 'succeeded');
      await handle.db.insert(factoryPullRequests).values({ project: 'Contoso Labs', repo: 'Acme Factory', pullRequestId: 5, workItemId: 7, branch: 'factory/7', openedAt: 1 });
      await store.set(webhookUrlName('slack', { project: 'Contoso Labs', repo: 'Acme Factory' }), 'https://example.test/slack');
      await store.set(webhookUrlName('slack', { project: 'Contoso Labs' }), 'https://example.test/project');
      project('Contoso Labs').repos[0]!.name = 'Factory';
    });

    it('is renamed with its settings and records, and still found by its former name', async () => {
      const result = await discovery().refresh();

      expect(result).toMatchObject({ repos: 1, renamed: 1, notes: [] });
      expect((await settings.listProjects()).find((each) => each.name === 'Contoso Labs')!.repos).toEqual([repoView('Factory', { enabled: true, formerNames: ['Acme Factory'], overrides: { maxCostPerJobUsd: 2 } })]);
      expect(await handle.db.select({ repo: jobs.repo }).from(jobs)).toEqual([{ repo: 'Factory' }]);
      expect(await handle.db.select({ repo: factoryPullRequests.repo }).from(factoryPullRequests)).toEqual([{ repo: 'Factory' }]);
      expect(await store.get(webhookUrlName('slack', { project: 'Contoso Labs', repo: 'Factory' }))).toBe('https://example.test/slack');
      // The project's own webhook stays where it is.
      expect(await store.get(webhookUrlName('slack', { project: 'Contoso Labs' }))).toBe('https://example.test/project');
      expect(await settings.resolveRepo('Contoso Labs', 'acme factory')).toBe('Factory');
      expect(await settings.resolveRepo('Contoso Labs', 'Factory')).toBe('Factory');
    });

    it('keeps every former name when renamed again, and gives one back when renamed to it', async () => {
      await discovery().refresh();
      project('Contoso Labs').repos[0]!.name = 'Factory Server';
      await discovery().refresh();
      expect((await settings.listProjects())[1]!.repos[0]).toMatchObject({ name: 'Factory Server', formerNames: ['Acme Factory', 'Factory'] });

      project('Contoso Labs').repos[0]!.name = 'Acme Factory';
      await discovery().refresh();
      expect((await settings.listProjects())[1]!.repos[0]).toMatchObject({ name: 'Acme Factory', formerNames: ['Factory', 'Factory Server'] });
    });

    it('waits while a job in the repo is running', async () => {
      await insertJob('job-2', 'running');

      const result = await discovery().refresh();

      expect(result.notes).toEqual(['The repo "Acme Factory" in "Contoso Labs" is called "Factory" in Azure DevOps now. It is renamed at the first refresh after its running job finishes.']);
      expect((await settings.listProjects())[1]!.repos.map((each) => each.name)).toEqual(['Acme Factory']);
    });

    it('does not find a former name that another repo has now', async () => {
      await discovery().refresh();
      project('Contoso Labs').repos.push({ id: 'r-new', name: 'Acme Factory', disabled: false });
      await discovery().refresh();
      await settings.setRepoEnabled('Contoso Labs', 'Acme Factory', true);

      expect(await settings.resolveRepo('Contoso Labs', 'Acme Factory')).toBe('Acme Factory');
      expect((await records.known()).find((each) => each.name === 'Contoso Labs')!.repos).toEqual(
        expect.arrayContaining([
          { name: 'Factory', adoId: 'r-factory' },
          { name: 'Acme Factory', adoId: 'r-new' },
        ]),
      );
    });
  });

  it('gives a project deleted and made again under its old name the old one’s settings', async () => {
    await discovery().refresh();
    await settings.setProjectEnabled('Acme Sandbox', true);
    directory[1] = { id: 'p-sandbox-2', name: 'Acme Sandbox', repos: [] };

    await discovery().refresh();

    expect(await handle.db.select({ name: projects.name, adoId: projects.adoId, enabled: projects.enabled }).from(projects).where(eq(projects.name, 'Acme Sandbox'))).toEqual([{ name: 'Acme Sandbox', adoId: 'p-sandbox-2', enabled: true }]);
  });
});
