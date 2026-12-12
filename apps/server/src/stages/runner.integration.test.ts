// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_ALLOWED_HOSTS, STAGES, type WarmUp } from '@sigil-factory/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunRequest, AgentRunResult } from '../agent/runner.js';
import type { DbHandle } from '../db/client.js';
import { AuditLog } from '../db/audit.js';
import { JobRepository } from '../db/jobs.js';
import { PullRequestRecords } from '../db/pull-requests.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { WarmUpRepository } from '../db/warm-ups.js';
import { createLogger } from '../logger.js';
import { auditedWorkItems } from '../orchestrator/audited.js';
import type { AdoCredential } from '../ado/client.js';
import { DISCOVERY_TOOLS, discoveryToolName } from '../discovery/rules.js';
import { mcpClientOf } from '../discovery/testing.js';
import { DiscoveryTools } from '../discovery/tools.js';
import { FakeDiscoveryGateway, FakePullRequestGateway, FakeWorkItemGateway } from '../orchestrator/fakes.js';
import type { WorkItemContext } from '../orchestrator/ports.js';
import { Worker } from '../orchestrator/worker.js';
import { JobCaches } from '../warm-up/job-caches.js';
import { repoCachesPath } from '../workspace/folders.js';
import { loadStagePrompt, loadWarmCache } from './prompts.js';
import { FactoryStageRunner, type FactoryStageRunnerDependencies } from './runner.js';
import { DEPENDENCIES_COLD_NOTE, withWarmCache } from './warm-start.js';

const PROJECT = 'Contoso Labs';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const USAGE = { costUsd: 0.42, inputTokens: 1200, outputTokens: 340, cacheReadTokens: 9000, cacheWriteTokens: 500, numTurns: 3 };

describe('stage prompts', () => {
  it('returns null for a stage without a prompt', () => {
    expect(loadStagePrompt('plan', os.tmpdir())).toBeNull();
  });

  it('gives the same version whatever the line endings, and a new one when the text changes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-prompts-'));
    try {
      const versionOf = (text: string) => {
        fs.writeFileSync(path.join(dir, 'plan.md'), text);
        return loadStagePrompt('plan', dir)!.version;
      };

      expect(versionOf('Line one\r\nLine two\r\n')).toBe(versionOf('Line one\nLine two\n'));
      expect(versionOf('Line one\nLine 2\n')).not.toBe(versionOf('Line one\nLine two\n'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(STAGES)('tells the %s agent not to credit a tool or a model, among its rules for what to write', (stage) => {
    const { instructions } = loadStagePrompt(stage)!;
    const rule = 'Do not add a line crediting a tool or a model, such as "Generated with …", or a `Co-Authored-By` trailer, anywhere in your message';

    expect(instructions).toContain(rule);
    expect(instructions).toContain('The factory signs what it posts.');
    // The rule stands with the stage's other rules about its answer, after their heading.
    expect(instructions.indexOf(rule)).toBeGreaterThan(instructions.search(/^## What to write/m));
    // And before the block a program reads, which has to come last.
    for (const block of ['```findings', '```outcome']) {
      if (instructions.includes(block)) {
        expect(instructions.indexOf(rule)).toBeLessThan(instructions.indexOf(block));
      }
    }
  });

  it('no longer tells the implement agent that its pull request is a draft, which is now a setting', () => {
    expect(loadStagePrompt('implement')!.instructions).toContain('opens a pull request for a person to review');
    expect(loadStagePrompt('implement')!.instructions).not.toContain('draft');
  });
});

/**
 * The stage runner with the real prompt files, driven by the real worker against a real
 * database. Its own decisions are unit-tested in runner.test.ts and decisions.test.ts;
 * these prove that what it returns is stored and posted.
 */
describe('FactoryStageRunner with the worker', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let records: PullRequestRecords;
  let gateway: FakeWorkItemGateway;
  let pullRequests: FakePullRequestGateway;
  let agentResult: AgentRunResult;
  let agentPrompts: string[];
  let agentRequests: AgentRunRequest[];
  /** What is on the work item, as Azure DevOps would give it back. */
  let comments: WorkItemContext['comments'];
  const logger = createLogger('silent');

  const context: WorkItemContext = {
    workItem: { project: PROJECT, id: 42, rev: 5, title: 'Add export', type: 'User Story', tags: ['mvp'], description: 'Export the plan as PDF.' },
    state: 'New',
    description: 'Export the plan as PDF.',
    acceptanceCriteria: '- Has a button',
    reproSteps: '',
    systemInfo: '',
    severity: '',
    priority: null,
    comments: [],
    totalComments: 0,
    links: [],
  };

  const runner = () =>
    new FactoryStageRunner({
      context: { getContext: async () => ({ ...context, comments, totalComments: comments.length }), listComments: async () => ({ comments, totalComments: comments.length }), textAsOf: async () => ({ title: context.workItem.title, description: context.description, acceptanceCriteria: context.acceptanceCriteria }) },
      previousRun: (job) => jobs.previousRun(job),
      recordRerun: (job, rerun) => jobs.markRerun(job.id, rerun),
      lastPullRequest: (job) => jobs.lastPullRequest(job.project, job.workItemId),
      changeHistory: (job) => records.changeHistory(job),
      workspaces: {
        prepare: async (target, options = {}) => ({ path: `/work/${target.jobId}`, commit: COMMIT, baseBranch: 'main', branch: options.branch ?? null, resumed: false, clone: '/work/repos/sandbox.git', home: `/work/homes/${target.jobId}`, reference: `/work/references/${target.jobId}`, plugins: `/work/plugins/${target.jobId}` }),
        remove: async () => undefined,
        commitAll: async () => ({ commit: 'f'.repeat(40), commitsAhead: 1 }),
        push: async () => undefined,
        changedFiles: async () => [],
        fileAt: async () => null,
        mergeBase: async () => COMMIT,
        holdsCommit: async () => false,
        ensureBranch: async () => ({ created: false }),
        mergeTarget: async () => ({ outcome: 'up-to-date' }),
        stageAll: async () => undefined,
        unmergedPaths: async () => [],
        unstagedChanges: async () => [],
        workingText: async () => null,
      },
      builds: { latest: async () => null, failureLog: async () => '', issues: async () => [], failedSteps: async () => ({ steps: [], total: 0 }) },
      pullRequests,
      ownership: {
        isRecorded: (location) => records.isRecorded(location),
        recordOpened: (opened) => records.recordOpened(opened),
        madeBranch: () => true,
        recordPush: (push) => records.recordPush(push),
      },
      agent: {
        run: async (request) => {
          agentPrompts.push(request.prompt);
          // What the real agent runner stores for a run that succeeded.
          await jobs.appendEvent(request.jobId, 'result', { subtype: 'success', text: agentResult.status === 'succeeded' ? agentResult.text : undefined });
          return agentResult;
        },
      },
      logger,
      platform: 'linux',
    });

  const queue = (stage: 'plan' | 'implement' | 'release-notes' | 'address' | 'test') =>
    jobs.create({ project: PROJECT, workItemId: 42, repo: 'Contoso Web', stage, triggeredBy: 'owner@example.com', triggerTag: `factory:${stage}`, triggeredAt: 0 });

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    records = new PullRequestRecords(handle.db, () => 1_000);
    gateway = new FakeWorkItemGateway();
    // No pull request is open until a job opens one, and nothing is on it.
    pullRequests = new FakePullRequestGateway();
    pullRequests.open = null;
    agentPrompts = [];
    agentRequests = [];
    comments = [];
    agentResult = { status: 'succeeded', text: '  1. Add an export button.  ', sessionId: 'session-1', model: 'claude-opus-5-5', usage: USAGE, durationMs: 5 };
  });

  afterEach(() => handle.close());

  describe('with the settings in the database', () => {
    const REPO = 'Contoso Web';
    let settings: SettingsRepository;
    /** Who the work item is assigned to, as its context gives it. */
    let assignedTo: WorkItemContext['assignedTo'];

    /** The runner as the factory wires it; the worker hands each job the settings read for its repo. */
    const configured = (extra: Partial<FactoryStageRunnerDependencies> = {}) =>
      new FactoryStageRunner({
        context: { getContext: async () => ({ ...context, assignedTo }), listComments: async () => ({ comments: [], totalComments: 0 }), textAsOf: async () => ({ title: context.workItem.title, description: context.description, acceptanceCriteria: context.acceptanceCriteria }) },
        workspaces: {
          prepare: async (target, options = {}) => ({ path: `/work/${target.jobId}`, commit: COMMIT, baseBranch: 'main', branch: options.branch ?? null, resumed: false, clone: '/work/repos/sandbox.git', home: `/work/homes/${target.jobId}`, reference: `/work/references/${target.jobId}`, plugins: `/work/plugins/${target.jobId}` }),
          remove: async () => undefined,
          commitAll: async () => ({ commit: 'f'.repeat(40), commitsAhead: 1 }),
          push: async () => undefined,
          changedFiles: async () => [],
          fileAt: async () => null,
          mergeBase: async () => COMMIT,
          holdsCommit: async () => false,
          ensureBranch: async () => ({ created: false }),
          mergeTarget: async () => ({ outcome: 'up-to-date' }),
          stageAll: async () => undefined,
          unmergedPaths: async () => [],
          unstagedChanges: async () => [],
          workingText: async () => null,
        },
        builds: { latest: async () => null, failureLog: async () => '', issues: async () => [], failedSteps: async () => ({ steps: [], total: 0 }) },
        pullRequests,
        ownership: { isRecorded: (location) => records.isRecorded(location), recordOpened: (opened) => records.recordOpened(opened), madeBranch: () => true, recordPush: (push) => records.recordPush(push) },
        changeHistory: (job) => records.changeHistory(job),
        agent: {
          run: async (request) => {
            agentRequests.push(request);
            return agentResult;
          },
        },
        logger,
        // Where the agent's sandbox runs, so that implement runs whatever machine the tests are on.
        platform: 'linux',
        ...extra,
      });
    /** Runs implement for the work item through the worker, and gives back what it posted on the work item. */
    const implement = async () => {
      await jobs.create({ project: PROJECT, workItemId: 42, repo: REPO, stage: 'implement', triggeredBy: 'owner@example.com', triggerTag: 'factory:implement', triggeredAt: 0 });
      const worker = new Worker(jobs, gateway, configured(), logger, { concurrency: 1, pollIntervalMs: 60_000, settingsFor: (job) => settings.jobSettings(job) });
      await worker.pump();
      await worker.drain();
      return gateway.comments.at(-1)!.markdown;
    };
    const LINK = '[!7](https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7)';

    beforeEach(async () => {
      settings = new SettingsRepository(handle.db);
      await settings.addRepo(PROJECT, REPO);
      assignedTo = { id: 'identity-ana', name: 'Ana Owner' };
      agentResult = { ...agentResult, status: 'succeeded', text: '**Summary.** Added the export button.' };
      gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:implementing'] });
    });

    it("hands the agent the hosts its sandbox lets through, as the job's settings resolve them at the repo, and the factory's switch for a machine with no sandbox", async () => {
      expect(await implement()).toContain('## Implementation');
      expect(agentRequests.at(-1)).toMatchObject({ allowedHosts: [...DEFAULT_ALLOWED_HOSTS], allowUnsandboxed: false });

      await settings.setOverrides(null, { allowedHosts: ['pypi.org'], allowUnsandboxedAgents: true });
      await settings.setOverrides({ project: PROJECT }, { allowedHosts: ['crates.io', 'static.crates.io'] });
      await implement();
      expect(agentRequests.at(-1)).toMatchObject({ allowedHosts: ['crates.io', 'static.crates.io'], allowUnsandboxed: true });

      await settings.setOverrides({ project: PROJECT, repo: REPO }, { allowedHosts: [] });
      await implement();
      expect(agentRequests.at(-1)).toMatchObject({ allowedHosts: [] });
    });

    it('gives plan and implement the discovery tools as a server the agent can call, only while the setting is on for the repo and a reader credential is stored (story 897)', async () => {
      let stored: AdoCredential | null = { kind: 'pat', token: 'reader-test-token' };
      const reads = new FakeDiscoveryGateway(gateway);
      reads.commitFiles(PROJECT, REPO, 'main', { 'docs/format.md': 'Rows are comma separated.\n' });
      // As the factory wires them: the reader credential asked for each job, each call kept as the job's `discovery` event.
      const tools = new DiscoveryTools({ gateway: reads, readerCredential: async () => stored, record: (jobId, payload) => jobs.appendEvent(jobId, 'discovery', payload), logger });
      const run = async (stage: 'plan' | 'implement' | 'refine') => {
        const job = await jobs.create({ project: PROJECT, workItemId: 42, repo: REPO, stage, triggeredBy: 'owner@example.com', triggerTag: `factory:${stage}`, triggeredAt: 0 });
        const before = agentRequests.length;
        const worker = new Worker(jobs, gateway, configured({ discovery: tools }), logger, { concurrency: 1, pollIntervalMs: 60_000, settingsFor: (each) => settings.jobSettings(each) });
        await worker.pump();
        await worker.drain();
        expect(agentRequests, `${stage} ran its agent`).toHaveLength(before + 1);
        return { job, request: agentRequests.at(-1)! };
      };
      const offered = (request: AgentRunRequest) => [request.discovery !== undefined, (request.instructions ?? '').includes('## Discovery tools')];

      // Off by default: nothing is offered.
      expect(offered((await run('implement')).request)).toEqual([false, false]);

      await settings.setOverrides({ project: PROJECT, repo: REPO }, { discovery: true });
      const plan = await run('plan');
      const implemented = await run('implement');
      expect(offered(plan.request)).toEqual([true, true]);
      expect(offered(implemented.request)).toEqual([true, true]);
      expect(implemented.request.discovery!.allowedTools).toEqual(DISCOVERY_TOOLS.map(discoveryToolName));
      // A stage that is not offered them is not given them, whatever the setting.
      expect(offered((await run('refine')).request)).toEqual([false, false]);

      // The server is the job's own: the agent sees its tools, and a call it makes is answered and kept with the job.
      const client = await mcpClientOf(implemented.request.discovery!.server);
      expect((await client.listTools()).map((each) => each.name)).toEqual([...DISCOVERY_TOOLS]);
      expect((await client.callTool('read_file', { repo: REPO, path: 'docs/format.md' })).content[0]!.text).toContain('Rows are comma separated.');
      await client.close();
      expect((await jobs.listEvents(implemented.job.id)).filter((event) => event.type === 'discovery').map((event) => event.payload)).toEqual([
        { tool: 'read_file', arguments: { repo: REPO, path: 'docs/format.md' }, outcome: 'answered', characters: 26, cut: false },
      ]);

      // With no reader credential stored, the setting on gives nothing.
      stored = null;
      expect(offered((await run('implement')).request)).toEqual([false, false]);
      await settings.setOverrides({ project: PROJECT, repo: REPO }, { discovery: false });
      stored = { kind: 'pat', token: 'reader-test-token' };
      expect(offered((await run('plan')).request)).toEqual([false, false]);
    });

    it('opens a pull request that is ready for review when the factory says ready, and does not call it a draft', async () => {
      await settings.setOverrides(null, { prOpenAs: 'ready' });

      const comment = await implement();

      expect(pullRequests.openedAsDraft).toBe(false);
      expect(comment).toContain(`## Implementation\n\nOpened pull request ${LINK} from the branch \`factory/wi-42\`. Ana Owner was added as an optional reviewer.`);
      expect(comment).not.toContain('draft');
      expect(await records.isRecorded({ project: PROJECT, repo: REPO, pullRequestId: 7 })).toBe(true);
      expect(pullRequests.labels).toEqual(['sigil-factory']);
    });

    it('refuses the automatic review on the model that implemented the change, says why on the work item, and reviews on another model once it is chosen', async () => {
      await settings.setOverrides(null, { autoReview: true, independentChecking: true });
      const worker = new Worker(jobs, gateway, configured(), logger, { concurrency: 1, pollIntervalMs: 60_000, settingsFor: (job) => settings.jobSettings(job) });
      const work = async () => {
        await worker.pump();
        await worker.drain();
      };

      // Implement, then the automatic review it queues, both on the default model.
      expect(await implement()).toContain('\n\nWritten by claude-opus-5-5.\n\n---\n');
      await work();

      const [, review] = await jobs.listForWorkItem(PROJECT, 42);
      expect(review).toMatchObject({ stage: 'review', automatic: true, status: 'failed' });
      expect(review!.error).toMatch(/^The automatic review was not started: it would run on the model claude-opus-5-5, which wrote the change it would check on pull request 7\. The change was written by claude-opus-5-5\./);
      expect(agentRequests).toHaveLength(1);
      const refused = gateway.comments.at(-1)!.markdown;
      expect(refused).toContain('Sigil Factory could not finish the automatic review of the pull request.');
      expect(refused).toContain('The automatic review was not started: it would run on the model claude-opus-5-5');
      expect(refused).toContain('Choose another model for the review stage, for example claude-sonnet-5-5 or claude-fable-5-2');

      // With another model chosen for the review, a review someone asks for runs, and names both models.
      await settings.setOverrides(null, { models: { review: 'claude-sonnet-5-5' } });
      agentResult = { ...agentResult, status: 'succeeded', text: '**Verdict.** Ready.', model: 'claude-sonnet-5-5' };
      await jobs.create({ project: PROJECT, workItemId: 42, repo: REPO, stage: 'review', triggeredBy: 'owner@example.com', triggerTag: 'factory:review', triggeredAt: 0 });
      await work();

      expect(agentRequests.at(-1)).toMatchObject({ stage: 'review', model: 'claude-sonnet-5-5' });
      expect(gateway.comments.at(-1)!.markdown).toContain('\n\nChecked by claude-sonnet-5-5; written by claude-opus-5-5.\n\n---\n_Sigil Factory, review stage.');
    });

    /**
     * A repo with a warm-up and a cache it filled, in a real folder, given by the real `JobCaches`
     * from the warm-ups recorded in the database, and recorded with the job as the factory records it.
     */
    describe("the work item's State when implement starts (story 671)", () => {
      let audit: AuditLog;

      /**
       * Runs a stage for the work item through the worker, with the gateway as the factory wires it:
       * every change it makes goes to the audit log in the database, and the stage is given the
       * work item's State as the gateway holds it.
       */
      const run = async (stage: 'implement' | 'plan' = 'implement', featureRunId?: string) => {
        const audited = auditedWorkItems(gateway, (entry) => audit.record(entry), logger);
        const stages = configured({
          context: { getContext: async () => ({ ...context, workItem: await gateway.getWorkItem(PROJECT, 42), state: gateway.stateOf(PROJECT, 42), assignedTo }), listComments: async () => ({ comments: [], totalComments: 0 }), textAsOf: async () => ({ title: context.workItem.title, description: context.description, acceptanceCriteria: context.acceptanceCriteria }) },
          workItemStates: audited,
        });
        // The work item is claimed for the stage, as intake leaves it.
        const claimed = await gateway.getWorkItem(PROJECT, 42);
        await gateway.setTags(PROJECT, 42, claimed.rev, [`factory:${stage === 'plan' ? 'planning' : 'implementing'}`]);
        const job = await jobs.create({ project: PROJECT, workItemId: 42, repo: REPO, stage, triggeredBy: 'owner@example.com', triggerTag: `factory:${stage}`, triggeredAt: 0, ...(featureRunId ? { featureRunId } : {}) });
        const worker = new Worker(jobs, audited, stages, logger, { concurrency: 1, pollIntervalMs: 60_000, settingsFor: (queued) => settings.jobSettings(queued) });
        await worker.pump();
        await worker.drain();
        return (await jobs.get(job.id))!;
      };
      /** The States and owners the factory set, oldest first, as the audit log holds them. */
      const statesSet = async () =>
        (await audit.list({ who: 'factory', limit: 200 })).entries
          .filter((entry) => entry.action === 'factory.state' || entry.action === 'factory.owner')
          .reverse()
          .map((entry) => [entry.action, entry.target, entry.detail]);

      beforeEach(() => {
        audit = new AuditLog(handle.db);
      });

      it('moves a New story to Active once, with one audit entry, and the job still ends with its pull request and its tags', async () => {
        const first = await run();

        expect(first.status).toBe('succeeded');
        expect(gateway.stateOf(PROJECT, 42)).toBe('Active');
        expect(await statesSet()).toEqual([['factory.state', 'Contoso Labs#42', { state: 'Active', type: 'User Story', rev: 3 }]]);
        // The move made a revision of the work item in the middle of the job: the tags are still moved on at its end.
        expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:awaiting-review']);
        expect(gateway.comments.map((comment) => comment.markdown.split('\n')[0])).toEqual(['## Implementation']);

        // Implement again, on the work item now Active: it is left alone, and nothing more is recorded.
        expect((await run()).status).toBe('succeeded');
        expect(gateway.stateOf(PROJECT, 42)).toBe('Active');
        expect(await statesSet()).toHaveLength(1);
      });

      it("leaves a New bug of a Feature run New: only a person puts it in the run's way (story 678)", async () => {
        gateway.add({ project: PROJECT, id: 42, title: 'Export fails', tags: ['factory:implementing'], type: 'Bug' });

        expect((await run('implement', 'run-1')).status).toBe('succeeded');
        expect(gateway.stateOf(PROJECT, 42)).toBe('New');
        expect(await statesSet()).toEqual([]);
      });

    });

    describe('with a warm cache (story 667)', () => {
      const KEY = 'c'.repeat(64);
      // The repo has no Cargo.lock, at the cache's commit as in the job's checkout: the cache matches its branch.
      const noKeyFile = async () => null;
      const WARM_UP: WarmUp = { commands: ['CARGO_HOME=$SIGIL_CACHE_DIR/cargo cargo fetch --locked'], keyFiles: ['Cargo.lock'], probe: null, paths: [{ path: 'cargo', mode: 'read' }] };
      let workDir: string;
      let cache: string;

      /** Runs implement through the worker for a work item with these tags, and gives back the job's warm-cache events, what the agent was handed, and the comment. */
      const implementTagged = async (tags: string[]) => {
        gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags });
        const job = await jobs.create({ project: PROJECT, workItemId: 42, repo: REPO, stage: 'implement', triggeredBy: 'owner@example.com', triggerTag: 'factory:implement', triggeredAt: 0 });
        const warmUps = new WarmUpRepository(handle.db);
        const runner = configured({ jobCaches: new JobCaches({ workDir, repository: warmUps, fileAt: noKeyFile }), recordCache: (each, record) => jobs.appendEvent(each.id, 'warm-cache', record).then(() => undefined) });
        const worker = new Worker(jobs, gateway, runner, logger, { concurrency: 1, pollIntervalMs: 60_000, settingsFor: (each) => settings.jobSettings(each) });
        await worker.pump();
        await worker.drain();
        const events = (await jobs.listEvents(job.id)).filter((event) => event.type === 'warm-cache').map((event) => event.payload);
        return { events, request: agentRequests.at(-1)!, comment: gateway.comments.at(-1)!.markdown };
      };

      beforeEach(async () => {
        workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-runner-cache-'));
        await settings.setWarmUp(PROJECT, REPO, WARM_UP);
        await settings.setJobEnvironment(PROJECT, REPO, ['CARGO_HOME=$CACHE/cargo', 'RUSTUP_HOME=/opt/rust/rustup']);
        const warmUps = new WarmUpRepository(handle.db);
        const { row } = await warmUps.queue({ project: PROJECT, repo: REPO }, KEY, COMMIT);
        await warmUps.claimNext();
        await warmUps.finish(row.id, { status: 'succeeded' });
        cache = path.join(repoCachesPath(workDir, PROJECT, REPO), KEY);
        fs.mkdirSync(path.join(cache, 'cargo', 'registry'), { recursive: true });
      });

      afterEach(() => {
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      });

      it('gives a job on a work item without the tag the cache, and tells its agent what to do when the cache lacks a dependency', async () => {
        const { events, request, comment } = await implementTagged(['factory:implementing']);

        expect(events).toEqual([{ key: KEY, copyMs: expect.any(Number) }]);
        expect(request.cacheReads).toEqual([path.join(cache, 'cargo')]);
        expect(request.environment?.places).toMatchObject({ CACHE: cache });
        expect(request.instructions).toBe(withWarmCache(loadStagePrompt('implement')!, true, loadWarmCache('implement')).instructions);
        expect(comment).not.toContain(DEPENDENCIES_COLD_NOTE);
      });

    });
  });

  it('stores the branch and pull request on the job, through the worker', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:implementing'] });
    const job = await queue('implement');
    const worker = new Worker(jobs, gateway, runner(), logger, { concurrency: 1, pollIntervalMs: 60_000 });

    await worker.pump();
    await worker.drain();

    expect(await jobs.get(job.id)).toMatchObject({ status: 'succeeded', branch: 'factory/wi-42', pullRequestId: 7 });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:awaiting-review']);
  });

  describe('whose pull request it is', () => {
    const KEY = { project: PROJECT, repo: 'Contoso Web', pullRequestId: 7 };
    const run = async (stage: 'implement' | 'review' | 'fix' | 'address' | 'test' | 'release-notes') => {
      const job = await jobs.create({ project: PROJECT, workItemId: 42, repo: 'Contoso Web', stage, triggeredBy: 'owner@example.com', triggerTag: `factory:${stage}`, triggeredAt: 0 });
      const worker = new Worker(jobs, gateway, runner(), logger, { concurrency: 1, pollIntervalMs: 60_000 });
      await worker.pump();
      await worker.drain();
      return (await jobs.get(job.id))!;
    };

    beforeEach(() => {
      gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:implementing'] });
    });

    it('writes the record when implement creates the pull request, and labels it', async () => {
      expect(await records.isRecorded(KEY)).toBe(false);

      await run('implement');

      expect(await records.get(KEY)).toEqual({ ...KEY, workItemId: 42, branch: 'factory/wi-42', openedAt: 1_000, status: 'active', checkedAt: null, failures: 0, settledAt: null, votes: {}, conflict: null });
      expect(pullRequests.labels).toEqual(['sigil-factory']);
    });

    it('does not run review on an open pull request that is not in the record, and says why on the work item', async () => {
      const stage = 'review';
      // Someone opened a pull request from a branch named like the factory's, and even put the factory's label on it.
      pullRequests.open = { id: 7, url: 'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7', created: false, targetBranch: 'main' };
      pullRequests.labels.push('sigil-factory');
      pullRequests.addReviewerThread({ author: 'Ana', text: 'This is off by one.' });

      const job = await run(stage);

      expect(job).toMatchObject({ status: 'failed', pullRequestId: null });
      expect(job.error).toContain('Pull request [!7](https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7) is open on the branch `factory/wi-42` in "Contoso Web", but the factory did not open it');
      expect(agentPrompts).toEqual([]);
      expect(pullRequests.threads).toHaveLength(1);
      expect(gateway.comments).toHaveLength(1);
      expect(gateway.comments[0]!.markdown).toContain(`Sigil Factory could not finish the **${stage}** stage.\n\nPull request [!7](`);
      expect(gateway.comments[0]!.markdown).toContain('abandon pull request 7 and delete or rename the branch `factory/wi-42`, then run the implement stage so that the factory opens a pull request of its own.');
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:failed']);
    });

  });

  it('works end to end with the worker: plan posted, tags moved, provenance stored', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', 'factory:planning'] });
    const job = await queue('plan');
    const worker = new Worker(jobs, gateway, runner(), logger, { concurrency: 1, pollIntervalMs: 60_000 });

    await worker.pump();
    await worker.drain();

    expect(gateway.comments).toHaveLength(1);
    expect(gateway.comments[0]!.markdown).toContain('## Implementation plan\n\n1. Add an export button.');
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
    expect(await jobs.get(job.id)).toMatchObject({
      status: 'succeeded',
      promptVersion: loadStagePrompt('plan')!.version,
      model: 'claude-opus-5-5',
      repoCommit: COMMIT,
      sessionId: 'session-1',
      costUsd: 0.42,
      numTurns: 3,
    });
    expect(await jobs.get(job.id)).toMatchObject({ feedbackComments: null, previousJobId: null });
  });

  it('writes release notes after the pull request is gone: its number comes from the database, the notes are posted, and nothing is stored as published', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:implementing'] });
    const worker = new Worker(jobs, gateway, runner(), logger, { concurrency: 1, pollIntervalMs: 60_000 });
    await queue('implement');
    await worker.pump();
    await worker.drain();

    // The implement job's pull request was completed: it is no longer open.
    pullRequests.open = null;
    agentResult = { ...agentResult, status: 'succeeded', text: '**Summary.** You can now export a plan.' };
    const notes = await queue('release-notes');
    await worker.pump();
    await worker.drain();

    expect(agentPrompts[1]).toContain('is ready for the release-notes stage');
    expect(agentPrompts[1]).toContain('The factory last worked on this item in pull request 7.');
    expect(agentPrompts[1]).toContain('`git log --grep="Merged PR 7"`');
    expect(gateway.comments[1]!.markdown).toContain('## Release notes\n\n**Summary.** You can now export a plan.');
    expect(gateway.comments[1]!.markdown).toContain(`_Sigil Factory, release-notes stage. Prompt ${loadStagePrompt('release-notes')!.version}, repo at 01234567._`);
    expect(await jobs.get(notes.id)).toMatchObject({ status: 'succeeded', stage: 'release-notes', branch: null, pullRequestId: null, promptVersion: loadStagePrompt('release-notes')!.version });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:awaiting-review']);
  });

  it('addresses review comments in their threads: replies land there, what was changed is resolved, and the next run is given only what is still open', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:implementing'] });
    const worker = new Worker(jobs, gateway, runner(), logger, { concurrency: 1, pollIntervalMs: 60_000 });
    const run = async (stage: 'implement' | 'test' | 'address', text: string) => {
      agentResult = { ...agentResult, status: 'succeeded', text };
      const job = await queue(stage);
      await worker.pump();
      await worker.drain();
      return (await jobs.get(job.id))!;
    };
    await run('implement', '**Summary.** Added the export button.');
    // The test stage reports on the pull request before anyone reviews it.
    await run('test', '**Tests added.** `src/app/export.test.ts`: new.\n\n```outcome\nadded\n```');
    const offByOne = pullRequests.addReviewerThread({ author: 'Ana', text: 'This is off by one.', filePath: 'src/app/list.ts', line: 12 });
    const whyService = pullRequests.addReviewerThread({ author: 'Ben', text: 'Why a new service?' });
    const answer = [
      'I changed code for 1 thread, answered 1 and left 0 for a person.',
      '',
      `**Thread ${offByOne.id} (\`src/app/list.ts\`, line 12): changed.** The loop stops one earlier.`,
      '',
      `**Thread ${whyService.id}: answered.** A service keeps the component free of HTTP.`,
      '',
      '**Verification**',
      '- `npm test`: passes.',
    ].join('\n');

    const first = await run('address', answer);

    expect(first).toMatchObject({ status: 'succeeded', stage: 'address', pullRequestId: 7 });
    // The address job was given the two reviewers' threads, and not the test stage's report.
    expect(agentPrompts[2]).toContain(`It has 2 open review threads:\n\n<review_comments>\nThread ${offByOne.id} (src/app/list.ts, line 12)\nAna: This is off by one.\n\nThread ${whyService.id}\nBen: Why a new service?\n</review_comments>`);
    // Each reply is in its reviewer's thread, as an answer to the comment that started it.
    expect(offByOne.comments).toEqual([
      { id: 1, parentCommentId: 0, author: 'Ana', text: 'This is off by one.' },
      { id: 2, parentCommentId: 1, author: 'Sigil Factory', text: '**Changed.**\n\nThe loop stops one earlier.\n\nWritten by claude-opus-5-5.\n\n_Sigil Factory, address stage._' },
    ]);
    expect(whyService.comments).toEqual([
      { id: 1, parentCommentId: 0, author: 'Ben', text: 'Why a new service?' },
      { id: 2, parentCommentId: 1, author: 'Sigil Factory', text: '**Answered.**\n\nA service keeps the component free of HTTP.\n\nWritten by claude-opus-5-5.\n\n_Sigil Factory, address stage._' },
    ]);
    // What was changed is resolved; what was answered waits for the reviewer.
    expect(pullRequests.threads.map((thread) => [thread.comments[0]!.author, thread.status])).toEqual([
      ['Sigil Factory', 'closed'],
      ['Ana', 'fixed'],
      ['Ben', 'active'],
    ]);
    // The only thread the factory started is the test stage's report, and it is closed: no new open thread.
    // The test stage names the model it checked on and, from the records, the one implement wrote on.
    expect(pullRequests.threads[0]!.comments[0]!.text).toBe('**Tests added.** `src/app/export.test.ts`: new.\n\nChecked by claude-opus-5-5; written by claude-opus-5-5.\n\n_Sigil Factory, test stage._');
    expect((await pullRequests.listOpenThreads()).map((thread) => thread.id)).toEqual([whyService.id]);
    // The work item has the whole answer, and says what was done in the threads.
    const comment = gateway.comments.at(-1)!.markdown;
    expect(comment).toContain('## Review comments addressed\n\nPushed changes for 2 open review threads to pull request [!7](');
    expect(comment).toContain('Replied in 2 of 2 threads and resolved 1. A thread that was answered or left for a person stays open.');
    expect(comment).toContain(answer);

    // Ben answers in his thread and asks again: the second run is given that thread and nothing else.
    whyService.comments.push({ id: 3, parentCommentId: 1, author: 'Ben', text: 'Then name it for what it does.' });
    await run('address', `**Thread ${whyService.id}: changed.** Renamed to \`ExportClient\`.`);

    const given = agentPrompts[3]!.slice(agentPrompts[3]!.indexOf('<review_comments>'), agentPrompts[3]!.indexOf('</review_comments>'));
    expect(agentPrompts[3]).toContain('It has 1 open review thread:');
    expect(given.match(/^Thread \d+/gm)).toEqual([`Thread ${whyService.id}`]);
    // The thread is the conversation so far, the factory's own reply in it included. Nothing else it wrote comes back.
    expect(given).toContain('Ben: Why a new service?\nSigil Factory: **Answered.**');
    expect(given).toContain('Ben: Then name it for what it does.');
    expect(given).not.toContain('off by one');
    expect(given).not.toContain('The loop stops one earlier.');
    expect(given).not.toContain('Tests added');
    expect(given).not.toContain('test stage');
    expect(await pullRequests.listOpenThreads()).toEqual([]);
    expect(gateway.comments.at(-1)!.markdown).toContain('Replied in 1 of 1 thread and resolved 1.');
  });

  it('reruns a plan with feedback: the earlier job is found in the database, and the rerun is stored on the new one', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:implementing'] });
    const worker = new Worker(jobs, gateway, runner(), logger, { concurrency: 1, pollIntervalMs: 60_000 });
    const first = await queue('plan');
    await worker.pump();
    await worker.drain();

    // The work item now holds the factory's comment, and a person answers it.
    comments = [
      { author: 'Factory Owner', createdAt: new Date().toISOString(), text: gateway.comments[0]!.markdown },
      { author: 'Ana', createdAt: new Date(Date.now() + 60_000).toISOString(), text: 'Make it a menu entry.' },
    ];
    agentResult = { ...agentResult, status: 'succeeded', text: '## What changed\n\nA menu entry.' };
    const second = await queue('plan');
    await worker.pump();
    await worker.drain();

    expect(agentPrompts[0]).not.toContain('rerun');
    expect(agentPrompts[1]).toContain('This is a rerun of the plan stage with feedback.');
    expect(agentPrompts[1]).toContain('<previous_result>\n1. Add an export button.\n</previous_result>');
    expect(agentPrompts[1]).toContain('<feedback_comments>\nComment 1, by Ana');
    expect(await jobs.get(second.id)).toMatchObject({ status: 'succeeded', feedbackComments: 1, previousJobId: first.id });
    expect(gateway.comments[1]!.markdown).toContain('## Implementation plan\n\n**This is a revision of the earlier result**, taking into account 1 comment written on the work item since it was posted.\n\n## What changed');
    // A revised plan waits for approval exactly as a first plan does.
    expect(gateway.comments[1]!.markdown).toContain('**This plan is waiting for approval.**');
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:awaiting-review']);
  });
});
