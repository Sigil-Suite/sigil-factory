// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Stage } from '@sigil-factory/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunRequest } from '../agent/runner.js';
import type { DbHandle } from '../db/client.js';
import { defaultJobSettings } from '../db/job-settings.js';
import { JobRepository } from '../db/jobs.js';
import { jobEvents } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { PlanSources, sourcesOfLastPlan } from '../discovery/source-fetch.js';
import type { DiscoveryCall } from '../discovery/sources.js';
import { DiscoveryTools, type JobDiscovery } from '../discovery/tools.js';
import { createLogger } from '../logger.js';
import { FakeDiscoveryGateway, fakePerson, FakePullRequestGateway, FakeWorkItemGateway } from '../orchestrator/fakes.js';
import { Intake } from '../orchestrator/intake.js';
import { PlanApprovals } from '../orchestrator/plan-approvals.js';
import type { NewPullRequest } from '../orchestrator/ports.js';
import { Worker } from '../orchestrator/worker.js';
import { runGit } from '../workspace/git.js';
import { WorkspaceManager } from '../workspace/workspaces.js';
import { planSha256 } from './plan-items.js';
import type { StagePrompt } from './prompts.js';
import { FactoryStageRunner } from './runner.js';

/**
 * Plans as work items, through the stages: intake, the worker and the stage runner over the
 * factory's database and a real repo, with Azure DevOps and the agent as stand-ins. The plan is
 * written into a Plan, a person edits and approves it there, the approval starts implement, which
 * records the revision it built from; an edit after approval is refused, a rerun after approval
 * supersedes the approved plan, and a project without the type falls back to a Task.
 */

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const USAGE = { costUsd: 0.1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, numTurns: 1 };
const logger = createLogger('silent');
const ana = fakePerson('ana@example.com');

let template: string;

beforeAll(async () => {
  template = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-plans-template-'));
  await runGit(['init', '--initial-branch', 'main', template]);
  fs.writeFileSync(path.join(template, 'README.md'), '# Sandbox\n');
  await runGit(['add', '.'], { cwd: template });
  await runGit([...IDENTITY, 'commit', '-m', 'Start'], { cwd: template });
});

afterAll(() => fs.rmSync(template, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

/** The fake pull requests, keeping what each was opened with. */
class RecordingPullRequests extends FakePullRequestGateway {
  readonly opened: NewPullRequest[] = [];

  override async ensureOpen(request: NewPullRequest) {
    this.opened.push(request);
    return super.ensureOpen(request);
  }
}

describe('plans as work items, through the stages', () => {
  let root: string;
  let origin: string;
  let handle: DbHandle;
  let jobs: JobRepository;
  let gateway: FakeWorkItemGateway;
  let pullRequests: RecordingPullRequests;
  let intake: Intake;
  let worker: Worker;
  let approvals: PlanApprovals;
  /** What the agent answers, by stage, and every task it was given. */
  let answers: Partial<Record<Stage, string[]>>;
  let tasks: { stage: Stage; prompt: string }[];
  let allowed: Set<string>;
  /** What the discovery tools read, whether the setting gives them to the jobs, and what implement's agent found in its reference folder. */
  let discovery: FakeDiscoveryGateway;
  let discoveryOn: boolean;
  let copied: Record<string, string>;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-plans-'));
    origin = path.join(root, 'origin');
    fs.cpSync(template, origin, { recursive: true });
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    gateway.actingAs = fakePerson('factory-service@example.com');
    pullRequests = new RecordingPullRequests();
    pullRequests.open = null;
    answers = { plan: ['1. Add the export button.'], implement: ['**Summary.** Added the export.'] };
    tasks = [];
    allowed = new Set(['owner@example.com', 'ana@example.com']);
    discovery = new FakeDiscoveryGateway(gateway);
    discoveryOn = false;
    copied = {};
    const readerCredential = async () => ({ kind: 'pat' as const, token: 'reader-test' });
    intake = new Intake(
      jobs,
      gateway,
      {
        isAllowedUser: (user) => allowed.has(user),
        resolveRepo: () => REPO,
        enabledRepos: () => [REPO],
        allowsFactoryAuto: () => true,
      },
      logger,
    );
    const runner = new FactoryStageRunner({
      prompts: (stage): StagePrompt => ({ stage, version: `v1-${stage}`, instructions: `The ${stage} stage.` }),
      platform: 'linux',
      context: gateway,
      plans: gateway,
      mayApprove: (approver, scope) => intake.mayApprove(approver, scope),
      recordPlan: (job, built) => jobs.appendEvent(job.id, 'plan', { id: built.id, rev: built.rev, sha256: built.sha256 }).then(() => undefined),
      // The discovery tools and the plan's sources, as the factory wires them, over the in-memory Azure DevOps (story 898).
      discovery: new DiscoveryTools({ gateway: discovery, readerCredential, record: (jobId, payload) => jobs.appendEvent(jobId, 'discovery', payload), logger }),
      discoveryPrompt: () => 'Discovery instructions.',
      sources: new PlanSources({ gateway: discovery, readerCredential }),
      recordSources: (job, record) => jobs.appendEvent(job.id, 'sources', record).then(() => undefined),
      plannedSources: (job, plan) => sourcesOfLastPlan(jobs, job, plan),
      discoveryCalls: async (job) => (await jobs.listEvents(job.id)).filter((event) => event.type === 'discovery').map((event) => event.payload as DiscoveryCall),
      workspaces: new WorkspaceManager({ workDir: path.join(root, 'work'), remoteUrl: () => origin }),
      builds: { latest: async () => null, failureLog: async () => '', issues: async () => [], failedSteps: async () => ({ steps: [], total: 0 }) },
      pullRequests,
      ownership: { isRecorded: () => true, recordOpened: () => undefined, madeBranch: () => true, recordPush: () => undefined },
      previousRun: (job) => jobs.previousRun(job),
      recordRerun: (job, rerun) => jobs.markRerun(job.id, rerun),
      agent: {
        run: async (request: AgentRunRequest) => {
          tasks.push({ stage: request.stage as Stage, prompt: request.prompt });
          if (request.stage === 'implement') {
            fs.writeFileSync(path.join(request.cwd, 'export.ts'), `export const exported = ${tasks.length};\n`);
            // What is in the job's reference folder while the agent runs, and a read with the tools beyond it.
            const sources = path.join(request.reference ?? '', 'sources');
            for (const file of fs.existsSync(sources) ? fs.readdirSync(sources, { recursive: true, withFileTypes: true }).filter((each) => each.isFile()) : []) {
              const full = path.join(file.parentPath, file.name);
              copied[path.relative(request.reference!, full).split(path.sep).join('/')] = fs.readFileSync(full, 'utf8');
            }
            if (request.discovery) {
              await (request.discovery as JobDiscovery).call('read_file', { repo: 'Contoso Api', path: 'src/client.ts' });
            }
          }
          const text = answers[request.stage as Stage]!.shift()!;
          return { status: 'succeeded', text, usage: USAGE, durationMs: 1 };
        },
      },
      logger,
    });
    worker = new Worker(jobs, gateway, runner, logger, { concurrency: 1, pollIntervalMs: 60_000, settingsFor: () => {
        const settings = defaultJobSettings();
        return { ...settings, values: { ...settings.values, discovery: discoveryOn } };
      },
    });
    approvals = new PlanApprovals(gateway, jobs, intake, { settingsFor: () => ({ planWorkItemType: 'Plan', planFallbackToTask: true }) }, logger);
  });

  afterEach(async () => {
    handle.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /** Intake takes the work item's trigger, and the worker runs every job queued, to the end. */
  const work = async (id: number) => {
    await intake.consider(await gateway.getWorkItem(PROJECT, id));
    await runQueued();
  };
  const runQueued = async () => {
    while ((await worker.pump()) > 0) {
      await worker.drain();
    }
  };
  const plansOf = (id: number) => gateway.childrenOfType(PROJECT, id, 'Plan');
  const commentsOn = (id: number) => gateway.comments.filter((comment) => comment.id === id).map((comment) => comment.markdown);
  const lastJob = async (id: number) => (await jobs.listForWorkItem(PROJECT, id)).at(-1)!;

  it('writes the plan into a Plan; a person edits and approves it there; the approval starts implement, which builds from that revision and records it', async () => {
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:plan'] });

    await work(42);

    const [plan] = await plansOf(42);
    expect(plan).toMatchObject({ title: 'Plan: Add export', state: 'Draft', description: '1. Add the export button.', markdown: true, tags: ['factory:plan-item'] });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:awaiting-review']);
    expect(commentsOn(42)[0]).toContain(`The implementation plan is in [Plan #${plan!.id}]`);
    expect(commentsOn(42)[0]).toContain(`**This plan is waiting for approval.** Move Plan #${plan!.id} to Approved`);

    // A person edits the plan where it is: still a Draft, so nothing starts.
    gateway.editPlan(PROJECT, plan!.id, '1. Add the export button.\n2. Test it.', ana);
    expect(await approvals.run([PROJECT])).toBe(0);

    // Ana approves it by its state: the next poll starts implement under her name.
    gateway.movePlan(PROJECT, plan!.id, 'Approved', ana);
    expect(await approvals.run([PROJECT])).toBe(1);
    expect(await approvals.run([PROJECT])).toBe(0);
    expect(await lastJob(42)).toMatchObject({ stage: 'implement', status: 'queued', triggeredBy: 'ana@example.com', triggerTag: 'factory:implement' });
    await runQueued();

    const implement = await lastJob(42);
    expect(implement).toMatchObject({ stage: 'implement', status: 'succeeded' });
    const text = '1. Add the export button.\n2. Test it.';
    // The agent built from the approved text, in its block.
    expect(tasks.at(-1)!.prompt).toContain(`The plan to build from is Plan #${plan!.id}, revision 3 (Approved)`);
    expect(tasks.at(-1)!.prompt).toContain(`<plan_item>\n${text}\n</plan_item>`);
    // What it built from is in the commit, on the pull request, in the comment and on the job.
    const log = await runGit(['log', '-1', '--format=%B', 'factory/wi-42'], { cwd: origin });
    expect(log).toContain(`Work-Item: #42\nPlan: #${plan!.id}\nPlan-Revision: 3\nPlan-SHA256: ${planSha256(text)}\nJob: ${implement.id}\nTriggered-By: ana@example.com\nApproved-By: ana@example.com`);
    const builtFrom = `Built from [Plan #${plan!.id}](${plan!.url}), revision 3, approved by ana@example.com,`;
    expect(pullRequests.opened[0]!.description).toContain(builtFrom);
    expect(commentsOn(42).at(-1)).toContain(builtFrom);
    expect((await jobs.listEvents(implement.id)).filter((event) => event.type === 'plan').map((event) => event.payload)).toEqual([{ id: plan!.id, rev: 3, sha256: planSha256(text) }]);
  });

  it("pins the plan's sources when it is written, and copies them for implement on its approval, which names on its pull request what it read beyond them (story 898)", async () => {
    discoveryOn = true;
    const pinned = discovery.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'docs/format.md': 'Rows are comma separated.\n' });
    discovery.commitFiles(PROJECT, 'Contoso Api', 'main', { 'src/client.ts': 'export {};\n' });
    answers.plan = [['1. Add the export button.', '', '```sources', 'Contoso Docs@main docs/format.md docs/gone.md', '```'].join('\n')];
    gateway.add({ project: PROJECT, id: 46, title: 'Add export', tags: ['factory:plan'] });

    await work(46);

    // The plan is written with the branch pinned to its commit, and what could not be pinned, with why.
    const [plan] = await plansOf(46);
    const line = `${PROJECT}/Contoso Docs@${pinned} /docs/format.md`;
    expect(plan!.description).toContain(`## Sources\n\n`);
    expect(plan!.description).toContain(`\`\`\`sources\n${line}\n\`\`\``);
    expect(plan!.description).toContain('there is no /docs/gone.md at that commit');
    // What was pinned is kept with the plan job, with the Plan it wrote them into and the revision it wrote, which implement finds it by.
    const planJob = (await jobs.listForWorkItem(PROJECT, 46)).find((each) => each.stage === 'plan')!;
    expect((await jobs.listEvents(planJob.id)).filter((event) => event.type === 'sources').map((event) => event.payload)).toEqual([
      { stage: 'plan', pinned: [line], notPinned: [expect.objectContaining({ why: 'there is no /docs/gone.md at that commit' })], plan: { id: plan!.id, rev: 1 } },
    ]);
    // The branch moves on after the plan: implement is given the copy at the commit approved.
    discovery.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'docs/format.md': 'Rows are tab separated.\n' });
    gateway.movePlan(PROJECT, plan!.id, 'Approved', ana);
    expect(await approvals.run([PROJECT])).toBe(1);
    await runQueued();

    const implement = await lastJob(46);
    expect(implement).toMatchObject({ stage: 'implement', status: 'succeeded' });
    const at = `sources/${PROJECT}/Contoso Docs-${pinned.slice(0, 12)}/docs/format.md`;
    expect(copied).toEqual({ [at]: 'Rows are comma separated.\n' });
    expect(tasks.at(-1)!.prompt).toContain('## Sources from the plan');
    expect(tasks.at(-1)!.prompt).toContain(`- ${at}: 26 bytes`);
    // The copy goes with the job: its reference folder is removed after it.
    expect(fs.existsSync(path.join(root, 'work', 'references', implement.id))).toBe(false);
    expect((await jobs.listEvents(implement.id)).filter((event) => event.type === 'sources').map((event) => event.payload)).toEqual([{ stage: 'implement', pinned: [line], files: [{ path: at, size: 26, source: expect.stringContaining('/docs/format.md') }], skipped: [] }]);
    expect(pullRequests.opened[0]!.description).toContain('**Read beyond the plan’s sources.**');
    expect(pullRequests.opened[0]!.description).toContain(`- \`/src/client.ts\` of "Contoso Api" in "${PROJECT}", on its default branch`);
  });

  it("gives implement only the sources the plan job recorded as pinned, whatever the approved plan's block says, and none without that record (story 898)", async () => {
    discoveryOn = true;
    const docs = discovery.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'docs/format.md': 'Rows are comma separated.\n' });
    const api = discovery.commitFiles(PROJECT, 'Contoso Api', 'main', { 'src/keys.ts': 'export const key = 1;\n' });
    const sources = ['1. Add the export button.', '', '```sources', 'Contoso Docs@main docs/format.md', '```'].join('\n');
    answers.plan = [sources, sources];
    answers.implement = ['**Summary.** Added the export.', '**Summary.** Added the export.'];
    gateway.add({ project: PROJECT, id: 47, title: 'Add export', tags: ['factory:plan'] });
    await work(47);
    const [plan] = await plansOf(47);
    const pinned = `${PROJECT}/Contoso Docs@${docs} /docs/format.md`;
    const added = `${PROJECT}/Contoso Api@${api} /src/keys.ts`;

    // A line put into the factory's block, pinned to a real commit, is not one the plan job pinned.
    gateway.editPlan(PROJECT, plan!.id, plan!.description.replace(`${pinned}\n`, `${pinned}\n${added}\n`), ana);
    gateway.movePlan(PROJECT, plan!.id, 'Approved', ana);
    expect(await approvals.run([PROJECT])).toBe(1);
    await runQueued();

    expect(await lastJob(47)).toMatchObject({ stage: 'implement', status: 'succeeded' });
    expect(Object.keys(copied)).toEqual([`sources/${PROJECT}/Contoso Docs-${docs.slice(0, 12)}/docs/format.md`]);
    expect(tasks.at(-1)!.prompt).toContain(`- ${added}: not among the sources the plan job pinned, as the factory's record of that job holds them, so not given`);

    // Without the plan job's record, nothing in the plan is given, and the task says so.
    copied = {};
    const planJob = (await jobs.listForWorkItem(PROJECT, 47)).find((each) => each.stage === 'plan')!;
    await handle.db.delete(jobEvents).where(and(eq(jobEvents.jobId, planJob.id), eq(jobEvents.type, 'sources')));
    gateway.add({ project: PROJECT, id: 47, title: 'Add export', tags: ['factory:implement'], addedBy: 'owner@example.com' });
    await work(47);

    expect(copied).toEqual({});
    expect(tasks.at(-1)!.prompt).toContain(`- ${pinned}: not among the sources the plan job pinned, as the factory's record of that job holds them, so not given: the factory has no record of the plan job's pinned sources`);
  });

  it("records a plan written again with no sources as pinning none, so implement does not take the sources of the job that wrote that Plan before (story 900)", async () => {
    discoveryOn = true;
    const docs = discovery.commitFiles(PROJECT, 'Contoso Docs', 'main', { 'docs/format.md': 'Rows are comma separated.\n' });
    answers.plan = [['1. Add the export button.', '', '```sources', 'Contoso Docs@main docs/format.md', '```'].join('\n'), '1. Add an export menu entry, which needs nothing from elsewhere.'];
    gateway.add({ project: PROJECT, id: 48, title: 'Add export', tags: ['factory:plan'] });
    await work(48);
    gateway.add({ project: PROJECT, id: 48, title: 'Add export', tags: ['factory:plan'] });
    await work(48);

    const plans = await plansOf(48);
    expect(plans).toHaveLength(1);
    const [first, second] = (await jobs.listForWorkItem(PROJECT, 48)).filter((each) => each.stage === 'plan');
    const recorded = async (jobId: string) => (await jobs.listEvents(jobId)).filter((event) => event.type === 'sources').map((event) => event.payload as { pinned: string[]; plan?: { id: number; rev: number } });
    const [firstRecord] = await recorded(first!.id);
    const [secondRecord] = await recorded(second!.id);
    expect(firstRecord).toMatchObject({ pinned: [`${PROJECT}/Contoso Docs@${docs} /docs/format.md`], plan: { id: plans[0]!.id } });
    expect(secondRecord).toEqual({ stage: 'plan', pinned: [], notPinned: [], plan: { id: plans[0]!.id, rev: expect.any(Number) } });
    expect(secondRecord!.plan!.rev).toBeGreaterThan(firstRecord!.plan!.rev);
    const implement = await jobs.create({ project: PROJECT, workItemId: 48, repo: REPO, stage: 'implement', triggeredBy: 'owner@example.com', triggerTag: 'factory:implement', triggeredAt: 0 });
    expect(await sourcesOfLastPlan(jobs, implement, { id: plans[0]!.id, rev: secondRecord!.plan!.rev })).toEqual([]);
  });

  it('refuses implement from a plan edited after its approval, naming both revisions, until it is approved again', async () => {
    gateway.add({ project: PROJECT, id: 43, title: 'Add import', tags: ['factory:plan'] });
    await work(43);
    const [plan] = await plansOf(43);
    gateway.movePlan(PROJECT, plan!.id, 'Approved', ana);
    gateway.editPlan(PROJECT, plan!.id, '1. Something else.', fakePerson('ben@example.com'));

    // The poll says why, once, and starts nothing.
    expect(await approvals.run([PROJECT])).toBe(0);
    const why = `Plan #${plan!.id} was approved at revision 2 and edited after that, at revision 3; it is at revision 3 now.`;
    expect(commentsOn(43).at(-1)).toContain(why);

    // Someone adds the tag anyway: the job starts, and the gate refuses it before the agent runs.
    gateway.add({ project: PROJECT, id: 43, title: 'Add import', tags: ['factory:implement'] });
    await work(43);
    expect(await lastJob(43)).toMatchObject({ stage: 'implement', status: 'failed', error: expect.stringContaining(why) });
    expect(tasks.filter((task) => task.stage === 'implement')).toEqual([]);
  });

  it('supersedes an approved plan when the plan stage runs again, leaving the approved text as it was', async () => {
    answers.plan = ['1. Add the export button.', '## What changed\n\nA menu entry.\n\n1. Add an export menu entry.'];
    gateway.add({ project: PROJECT, id: 44, title: 'Add export', tags: ['factory:plan'] });
    await work(44);
    const [approved] = await plansOf(44);
    gateway.movePlan(PROJECT, approved!.id, 'Approved', ana);
    gateway.addPersonComment(approved!.id, 'Ana', 'Make it a menu entry.');

    gateway.add({ project: PROJECT, id: 44, title: 'Add export', tags: ['factory:plan'] });
    await work(44);

    // The rerun read the approved plan as it stands, with the comment on it.
    expect(tasks.at(-1)!.prompt).toContain(`It is the plan as it stands now in Plan #${approved!.id}`);
    expect(tasks.at(-1)!.prompt).toContain(`Comment 1, by Ana (on Plan #${approved!.id})`);
    const plans = await plansOf(44);
    expect(plans.map((each) => [each.id === approved!.id, each.state, each.description])).toEqual([
      [true, 'Superseded', '1. Add the export button.'],
      [false, 'Draft', '## What changed\n\nA menu entry.\n\n1. Add an export menu entry.'],
    ]);
    expect(commentsOn(44).at(-1)).toContain(`was approved, so it was left as it was and moved to Superseded`);
    expect(await lastJob(44)).toMatchObject({ stage: 'plan', status: 'succeeded', feedbackComments: 1 });
  });

  it('writes the plan into a child Task where the process has no Plan type, approved by the tag, and records that', async () => {
    gateway.types = ['Bug', 'Task', 'User Story'];
    gateway.add({ project: PROJECT, id: 45, title: 'Add export', tags: ['factory:plan'] });
    await work(45);

    const [task] = await gateway.childrenOfType(PROJECT, 45, 'Task');
    expect(task).toMatchObject({ title: 'Plan: Add export', state: 'New', tags: ['factory:plan-item'], description: '1. Add the export button.' });
    expect(commentsOn(45)[0]).toContain(`The implementation plan is in [Task #${task!.id}]`);
    expect(commentsOn(45)[0]).toContain('**This plan is waiting for approval.** Add the `factory:implement` tag to start implement.');
    expect(await approvals.run([PROJECT])).toBe(0);

    gateway.add({ project: PROJECT, id: 45, title: 'Add export', tags: ['factory:implement'], addedBy: 'owner@example.com' });
    await work(45);

    expect(await lastJob(45)).toMatchObject({ stage: 'implement', status: 'succeeded' });
    expect(pullRequests.opened.at(-1)!.description).toContain(`Built from [Task #${task!.id}](${task!.url}), revision 1, approved by owner@example.com with the \`factory:implement\` tag`);
  });
});
