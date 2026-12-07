// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ReferenceFieldValue, Stage } from '@sigil-factory/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionIdentity } from '../ado/identity.js';
import { AuditLog } from '../db/audit.js';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { OperationalState } from '../db/operational-state.js';
import { auditLog, jobs as jobsTable, referenceRunItems, referenceRuns, repos } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { RevisionConflictError } from '../orchestrator/ports.js';
import { detectTrigger, tagsOnClaim, tagsOnFailure, tagsOnSuccess } from '../orchestrator/transitions.js';
import { verifiedNote } from '../stages/publish.js';
import { FIXTURE_VERSION, type CaseWorkItem } from './cases.js';
import { readFixture } from './fixture.js';
import type { FileTree } from './fixture-check.js';
import type { SuiteOptions, TypeField } from './plan.js';
import { readReport, storedReportJson, type ReferenceReport } from './report.js';
import { ReferenceRuns } from './store.js';
import { runReferenceSuite, type SuiteAzureDevOps, type SuiteDeps, type SuiteGit } from './suite.js';

/**
 * The reference suite's edge, run against a real database with its migrations, an Azure
 * DevOps kept in memory, a git kept in memory, and a stand-in for the factory: whenever the
 * suite looks at a work item, the stand-in takes a trigger tag off it, writes a finished job
 * for the stage into the database as the factory's worker would, and moves the tags on with
 * the factory's own transitions. The clock moves only when the suite sleeps, so nothing waits.
 */

const PROJECT = 'Contoso Labs';
const REPO = 'Reference';
const START = Date.UTC(2026, 10, 26, 9, 0, 0);
const ME: ConnectionIdentity = { id: 'id-ana', name: 'Ana', signIn: 'ana@example.com', kind: 'person' };

/** What a stage's job posts, with every section its prompt asks for, and the verification line for a stage that pushes. */
const COMMENTS: Record<Stage, string> = {
  triage: '## Triage\n\n**Verdict.** Confirmed.\n\n**Likely cause.** lib/text.js, line 18.',
  refine: '## Refinement\n\n**Proposed description.** Count them.\n\n**Proposed acceptance criteria.**\n- [ ] remaining()',
  plan: '## Implementation plan\n\n**Summary.** Add remaining().\n\n**Changes.** lib/tasks.js',
  implement: `## Implementation\n\n${verifiedNote(['npm test'])}\n\n**Summary.** Done.\n\n**Changes.** lib/tasks.js\n\n**Verification.** npm test passed.`,
  review: '## Review\n\n**Verdict.** Ready to merge.',
  fix: '## Build fix',
  address: `## Review comments addressed\n\n${verifiedNote(['npm test'])}\n\n**Thread 1 (\`lib/tasks.js\`, line 30): changed.** Added the comment.`,
  test: `## Tests added\n\n${verifiedNote(['npm test'])}\n\n**Summary.** Covered.\n\n**Tests added.** lib/tasks.test.js\n\n**Verification.** npm test passed.`,
  'release-notes': '## Release notes\n\n**Summary.** You can now see how many tasks are left.\n\n**What changed for users.**\n- A count of the tasks still to do.',
};

/** The files each stage that pushes touches. */
const PUSHES: Partial<Record<Stage, string[]>> = { implement: ['lib/tasks.js', 'lib/tasks.test.js'], test: ['lib/tasks.test.js'], address: ['lib/tasks.js'] };

class MemoryGit implements SuiteGit {
  files: FileTree | null = null;
  seeded: FileTree | null = null;
  readonly branches = new Map<string, { sha: string; files: string[] }[]>();
  private commits = 0;

  async inspect() {
    return this.files ? { empty: false as const, branch: 'main', files: this.files } : { empty: true as const };
  }
  async seed(_project: string, _repo: string, branch: string, files: FileTree) {
    if (this.files || branch !== 'main') {
      throw new Error('not empty');
    }
    this.files = new Map(files);
    this.seeded = this.files;
  }
  async branchHead(_project: string, _repo: string, branch: string) {
    const commits = this.branches.get(branch);
    return commits ? { head: commits.at(-1)!.sha, mergeBase: 'base' } : null;
  }
  async changedFiles(_project: string, _repo: string, branch: string, from: string) {
    const commits = this.branches.get(branch) ?? [];
    const after = from === 'base' ? commits : commits.slice(commits.findIndex((commit) => commit.sha === from) + 1);
    return [...new Set(after.flatMap((commit) => commit.files))].sort();
  }
  push(branch: string, files: string[]) {
    this.commits += 1;
    this.branches.set(branch, [...(this.branches.get(branch) ?? []), { sha: `commit-${this.commits}`, files }]);
  }
}

interface Item {
  type: string;
  title: string;
  description: string;
  reproSteps?: string;
  /** The fields the run set, besides the suite's own. */
  fields: ReferenceFieldValue[];
  tags: string[];
  rev: number;
}

class MemoryAzureDevOps implements SuiteAzureDevOps {
  readonly items = new Map<number, Item>();
  readonly comments: { pullRequestId: number; text: string }[] = [];
  readonly abandoned: number[] = [];
  readonly deleted: { branch: string; commit: string }[] = [];
  types = ['Bug', 'Epic', 'Feature', 'Task', 'User Story'];
  /** Called whenever the suite reads a work item: the stand-in for the factory. */
  factory: ((id: number, item: Item) => Promise<void>) | null = null;
  private nextId = 41;

  async workItemTypes() {
    return this.types;
  }
  /** No plan here is a work item of its own: the suite approves by the tag. */
  async approvePlan() {
    return null;
  }
  /** Plans kept in work items, by the work item they plan: written by the stand-in when a test keeps plans there. */
  readonly plans = new Map<number, { id: number; type: string; text: string }>();
  async planItem(_project: string, workItemId: number) {
    return this.plans.get(workItemId) ?? null;
  }
  /** Each type's fields, as Azure DevOps lists them; none required unless a test says so. */
  readonly fieldsOf = new Map<string, TypeField[]>();
  async typeFields(_project: string, type: string) {
    return this.fieldsOf.get(type) ?? [{ field: 'System.Title', name: 'Title', required: true }];
  }
  async createWorkItem(_project: string, type: string, item: CaseWorkItem & { title: string }, fields: readonly ReferenceFieldValue[]) {
    const missing = (this.fieldsOf.get(type) ?? []).filter((each) => each.required && !each.field.startsWith('System.') && !fields.some((given) => given.field === each.field));
    if (missing.length > 0) {
      // As Azure DevOps refuses a work item without a field its type requires.
      throw new Error(`TF401320: Rule Error for field ${missing[0]!.name}. Error code: Required, InvalidEmpty.`);
    }
    const id = this.nextId++;
    this.items.set(id, { type, title: item.title, description: item.description, reproSteps: item.reproSteps, fields: [...fields], tags: ['reference-suite'], rev: 1 });
    return id;
  }
  async getWorkItem(_project: string, id: number) {
    const item = this.items.get(id)!;
    await this.factory?.(id, item);
    return { rev: item.rev, tags: [...item.tags] };
  }
  async setTags(project: string, id: number, rev: number, tags: string[]) {
    const item = this.items.get(id)!;
    if (item.rev !== rev) {
      throw new RevisionConflictError(project, id);
    }
    item.tags = [...tags];
    item.rev += 1;
  }
  async addReviewComment(location: { pullRequestId: number }, text: string) {
    this.comments.push({ pullRequestId: location.pullRequestId, text });
  }
  async abandonPullRequest(location: { pullRequestId: number }) {
    this.abandoned.push(location.pullRequestId);
  }
  async deleteBranch(_project: string, _repo: string, branch: string, commit: string) {
    this.deleted.push({ branch, commit });
  }
  /** The work items closed, in order, with the comment each was given. */
  readonly closed: { id: number; note: string }[] = [];
  async closeWorkItem(_project: string, id: number, note: string) {
    const item = this.items.get(id)!;
    this.closed.push({ id, note });
    return [{ id, type: item.type, state: item.type === 'Bug' ? 'Closed' : 'Done' }];
  }
  async whoAmI() {
    return ME;
  }
}

describe('the reference suite, run end to end against stand-ins', () => {
  let handle: DbHandle;
  let root: string;
  let out: string[];
  let clock: number;
  let ado: MemoryAzureDevOps;
  let git: MemoryGit;
  let settings: SettingsRepository;
  let jobs: JobRepository;
  /** Stages whose jobs the stand-in fails, and stages it never picks up. */
  let failing: Set<Stage>;
  let ignored: Set<Stage>;
  /** Whether the stand-in keeps the plan in a work item of its own, posting only a note that links to it, as the factory does where the process has a Plan type. */
  let plansInItems: boolean;

  const options = (over: Partial<SuiteOptions> = {}): SuiteOptions => ({ project: PROJECT, repo: REPO, out: 'reports', timeoutMinutes: 60, keep: false, fields: { requirement: [], bug: [] }, yes: true, ...over });

  /** The factory's worker, as far as the suite can see it: one stage a look, with the factory's own tag transitions. */
  const standIn = async (id: number, item: Item) => {
    const trigger = detectTrigger(item.tags);
    if (!trigger || ignored.has(trigger.stage)) {
      return;
    }
    const { stage } = trigger;
    item.tags = tagsOnClaim(item.tags, stage);
    item.rev += 1;
    const job = await jobs.create({ project: PROJECT, workItemId: id, workItemTitle: item.title, repo: REPO, stage, triggeredBy: ME.signIn, triggerTag: trigger.tag, triggeredAt: clock });
    await jobs.claimNext();
    await jobs.recordSettings(job.id, await settings.jobSettings({ project: PROJECT, repo: REPO }));
    await jobs.appendEvent(job.id, 'init', { claudeCodeVersion: '2.1.330', model: 'claude-opus-5-5' });
    const branch = `factory/wi-${id}`;
    const failed = failing.has(stage);
    if (!failed && PUSHES[stage]) {
      git.push(branch, PUSHES[stage]!);
    }
    const pullRequestId = ['implement', 'review', 'test', 'address', 'release-notes'].includes(stage) && git.branches.has(branch) ? 7 : undefined;
    if (!failed && stage === 'plan' && plansInItems) {
      const planId = 900 + id;
      ado.plans.set(id, { id: planId, type: 'Plan', text: COMMENTS.plan });
      await jobs.recordResultComment(job.id, `The implementation plan is in [Plan #${planId}](https://example.test/${planId}) (Draft).`);
    } else if (!failed) {
      await jobs.recordResultComment(job.id, COMMENTS[stage]);
    }
    if (!failed) {
      // The agent's own report, as the runner records it from the SDK's result.
      await jobs.appendEvent(job.id, 'result', { subtype: 'success', text: COMMENTS[stage] });
    }
    await jobs.finish(job.id, {
      status: failed ? 'failed' : 'succeeded',
      ...(failed ? { error: `The ${stage} agent stopped.` } : {}),
      model: 'claude-opus-5-5',
      promptVersion: `prompt-${stage}`,
      costUsd: 0.1,
      ...(pullRequestId ? { pullRequestId } : {}),
    });
    const values = await settings.effective({ project: PROJECT, repo: REPO });
    item.tags = failed ? tagsOnFailure(item.tags) : tagsOnSuccess(item.tags, stage, { holdAfterPlan: values.planApproval });
    item.rev += 1;
  };

  const deps = (): SuiteDeps => ({
    db: handle.db,
    settings,
    jobs,
    state: new OperationalState(handle.db),
    audit: new AuditLog(handle.db, () => clock),
    ado,
    git,
    organizationUrl: 'https://dev.azure.com/example',
    credential: 'pat',
    credentialStored: true,
    serviceUrl: async () => 'http://127.0.0.1:8787/healthz',
    fixture: readFixture(),
    factoryVersion: { version: '0.2.0', commit: 'abcdef0123456789' },
    agentPackage: { agentSdk: '0.3.330', claudeCode: '2.1.330' },
    ranBy: 'olga',
    actor: 'admin-command',
    out: (line) => out.push(...line.split('\n')),
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    pollMs: 15_000,
    cwd: root,
  });

  const runs = () => handle.db.select().from(referenceRuns);
  const audited = async (action: string) => (await handle.db.select().from(auditLog)).filter((row) => row.action === action);
  const printedHash = () => /SHA-256 of the report \(the JSON file\): ([0-9a-f]{64})/.exec(out.join('\n'))?.[1];
  const reportOf = (runId: string): ReferenceReport => readReport(JSON.parse(fs.readFileSync(path.join(root, 'reports', `reference-suite-${runId}.json`), 'utf8')))!;

  beforeEach(async () => {
    handle = await openTestDatabase();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-reference-'));
    out = [];
    clock = START;
    ado = new MemoryAzureDevOps();
    ado.factory = standIn;
    git = new MemoryGit();
    settings = new SettingsRepository(handle.db, () => clock);
    jobs = new JobRepository(handle.db, () => clock);
    failing = new Set();
    ignored = new Set();
    plansInItems = false;
    await settings.addProject(PROJECT);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.allowUser(ME.signIn);
  });

  afterEach(() => {
    handle.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('without --yes shows its plan and touches nothing', async () => {
    expect(await runReferenceSuite(deps(), options({ yes: false }))).toBe(0);

    expect(out).toContain('  It is empty: the fixture that ships with the factory is pushed as the first commit of its default branch, main.');
    expect(out).toContain('  - record the repo');
    expect(out.at(-1)).toBe('Nothing was done. Run again with --yes to go ahead.');
    expect(ado.items.size).toBe(0);
    expect(git.seeded).toBeNull();
    expect(await runs()).toEqual([]);
    expect(await handle.db.select().from(repos)).toEqual([]);
    expect(await handle.db.select().from(auditLog)).toEqual([]);
    expect(fs.existsSync(path.join(root, 'reports'))).toBe(false);
  });

  it("keeps a dashboard run's report with the run only, and records its changes under the user who started it", async () => {
    expect(await runReferenceSuite({ ...deps(), ranBy: 'Olga Owner', actor: 'olga' }, options({ out: null }))).toBe(0);

    expect(fs.existsSync(path.join(root, 'reports'))).toBe(false);
    expect(out).toContain('Report: kept with the run, and shown on the Validation screen.');
    expect(out.some((line) => line.startsWith('Report: ') && line.includes('reference-suite-'))).toBe(false);
    const [run] = await runs();
    expect(run).toMatchObject({ ranBy: 'Olga Owner', passed: true });
    expect((await audited('settings.repo')).map((row) => row.actor)).toEqual(['olga']);
    expect((await audited('reference-suite.run')).map((row) => [row.actor, (row.detail as { ranBy: string }).ranBy])).toEqual([['olga', 'Olga Owner']]);
  });

  it('stops the case under way when cancelled, cancels its jobs, attempts no more cases, and still cleans up and records the run', async () => {
    // The plan is never picked up, so the first case waits until the run is cancelled.
    ignored = new Set(['plan']);
    const controller = new AbortController();
    const cancelled: [string, number][] = [];
    let looks = 0;
    const cancelling: SuiteDeps = {
      ...deps(),
      signal: controller.signal,
      cancelJobs: async (project, id) => {
        cancelled.push([project, id]);
      },
      sleep: async (ms) => {
        clock += ms;
        looks += 1;
        if (looks === 3) {
          controller.abort();
        }
      },
    };

    expect(await runReferenceSuite(cancelling, options())).toBe(1);

    expect(cancelled).toEqual([[PROJECT, 41]]);
    const [run] = await runs();
    const report = reportOf(run!.id);
    expect(report.passed).toBe(false);
    expect(report.cases.map((each) => [each.id, each.status, each.reason])).toEqual([
      ['chain', 'failed', expect.stringContaining('the run was cancelled')],
      ['tests', 'not attempted', 'the run was cancelled'],
      ['address', 'not attempted', 'the run was cancelled'],
      ['release-notes', 'not attempted', 'the run was cancelled'],
      ['triage', 'not attempted', 'the run was cancelled'],
    ]);
    // Only the first case's work item was made; it was cleaned up as on any run.
    expect(ado.items.size).toBe(1);
    expect(report.cleanup.leftBehind).toEqual([]);
    expect(out).toContain('The run was cancelled: the case under way was stopped and its jobs cancelled, and the cases after it were not attempted.');
  });

  it('refuses to run, changing nothing, when something is in the way', async () => {
    git.files = new Map([['README.md', '# Somebody else']]);
    await new OperationalState(handle.db).setQueuePaused(true);

    expect(await runReferenceSuite(deps(), options())).toBe(1);

    expect(out).toContain('It cannot run as things are:');
    expect(out.join('\n')).toContain('has no .sigil-reference file');
    expect(out.join('\n')).toContain('The queue is paused');
    expect(out.at(-1)).toBe('Nothing was done.');
    expect(ado.items.size).toBe(0);
    expect(await runs()).toEqual([]);
    expect(await handle.db.select().from(auditLog)).toEqual([]);
  });

  it('prepares the repo, seeds it, runs every case, writes the report with the hash it prints, records the run as validated, and cleans up', async () => {
    const factoryBefore = await settings.getOverrides(null);
    expect(await runReferenceSuite(deps(), options())).toBe(0);

    // Only the dedicated repo's settings were changed, and the change is in the audit log.
    const [repo] = await handle.db.select().from(repos);
    expect(repo).toMatchObject({ project: PROJECT, name: REPO, enabled: true, setupCommands: ['npm ci'], verifyCommands: ['npm test'] });
    expect((await audited('settings.repo')).map((row) => [row.actor, row.target, row.detail])).toEqual([
      ['admin-command', `${PROJECT}/${REPO}`, { enabled: true, setupCommands: ['npm ci'], verifyCommands: ['npm test'], for: 'reference-suite' }],
    ]);
    expect(await settings.getOverrides(null)).toEqual(factoryBefore);
    expect(git.seeded).toEqual(readFixture());
    expect(git.seeded!.get('.sigil-reference')).toBe(`sigil-factory-reference-fixture ${FIXTURE_VERSION}\n`);

    // The cases' work items, as the project's types, naming the repo; and the reviewer's comment.
    expect([...ado.items.values()].map((item) => [item.type, item.description.split('\n')[0]])).toEqual([
      ['User Story', `Repo: ${REPO}`],
      ['Bug', `Repo: ${REPO}`],
    ]);
    expect(ado.items.get(42)!.reproSteps).toContain('truncate');
    expect(ado.comments).toEqual([{ pullRequestId: 7, text: expect.stringContaining('remaining()') }]);

    // The report, written as JSON and Markdown, with the hash printed.
    const hash = printedHash()!;
    const [run] = await runs();
    const json = fs.readFileSync(path.join(root, 'reports', `reference-suite-${run!.id}.json`), 'utf8');
    expect(createHash('sha256').update(json, 'utf8').digest('hex')).toBe(hash);
    expect(fs.readFileSync(path.join(root, 'reports', `reference-suite-${run!.id}.md`), 'utf8')).toContain('**Passed.** Run by olga');
    const report = reportOf(run!.id);
    expect(report.cases.map((each) => `${each.id} ${each.status}`)).toEqual(['chain passed', 'tests passed', 'address passed', 'release-notes passed', 'triage passed']);
    expect(report.cases[0]!.stages.map((stage) => stage.stage)).toEqual(['refine', 'plan', 'implement', 'review']);
    expect(report.versions).toMatchObject({ factory: { commit: 'abcdef0123456789' }, agentSdk: '0.3.330', claudeCode: { reported: ['2.1.330'] }, stages: { review: { model: 'claude-opus-5-5', promptVersion: 'prompt-review' } } });
    expect(report.notCovered.map((entry) => entry.stage)).toEqual(['fix']);
    expect(report.totals).toMatchObject({ cases: { passed: 5 }, checks: { failed: 0 }, costUsd: 0.8 });
    expect(report.sinceLastRun).toBeNull();

    // The run is kept, its versions validated, and its audit entry carries the hash.
    expect(run).toMatchObject({ project: PROJECT, repo: REPO, ranBy: 'olga', passed: true, reportSha256: hash });
    const validated = await new ReferenceRuns(handle.db).lastPassed();
    expect(validated!.view.id).toBe(run!.id);
    expect(validated!.versions).toMatchObject({ agentSdk: '0.3.330', claudeCode: '2.1.330', stages: { implement: { model: 'claude-opus-5-5', promptVersion: 'prompt-implement' } } });
    expect((await audited('reference-suite.run')).map((row) => [row.actor, row.target, row.detail])).toEqual([
      ['admin-command', `${PROJECT}/${REPO}`, { runId: run!.id, ranBy: 'olga', passed: true, reportSha256: hash, cases: { passed: 5, failed: 0, 'not attempted': 0, 'not covered': 0 }, costUsd: 0.8 }],
    ]);

    // The pull request is abandoned, never merged, and its branch deleted at its head.
    expect(ado.abandoned).toEqual([7]);
    expect(ado.deleted).toEqual([{ branch: 'factory/wi-41', commit: 'commit-3' }]);
    expect(report.cleanup).toEqual({
      kept: false,
      removed: ['pull request 7 in Reference (abandoned)', 'the branch factory/wi-41 in Reference', 'work item 41 (User Story, moved to Done)', 'work item 42 (Bug, moved to Closed)'],
      leftBehind: [],
    });
    // The work items it created are closed last, each once, saying which run closed them: left open, they sat in the backlog as real work.
    expect(ado.closed).toEqual([41, 42].map((id) => ({ id, note: `Closed by the factory's reference suite at the end of run ${run!.id}.` })));
    expect(out).toContain('Removed: work item 41 (User Story, moved to Done)');
    expect(out).toContain('Recorded as run ' + run!.id + '. Every case passed, so its versions are now the validated versions.');

    // The stored report, written out again, is the file the hash is of, byte for byte: what the Validation screen serves.
    expect(storedReportJson(run!.report)).toBe(json);
  });

  it("refuses to run, changing nothing, while the Bug type requires a field the run does not set, and creates the Bug with it once it is given", async () => {
    ado.fieldsOf.set('Bug', [
      { field: 'System.Title', name: 'Title', required: true },
      { field: 'Custom.Team', name: 'Team', required: true },
    ]);

    expect(await runReferenceSuite(deps(), options())).toBe(1);
    expect(out.join('\n')).toContain('The Bug type requires Team (Custom.Team), which the suite does not set: give it with --bug-field Custom.Team=<value>');
    expect(ado.items.size).toBe(0);

    out.length = 0;
    expect(await runReferenceSuite(deps(), options({ fields: { requirement: [], bug: [{ field: 'Custom.Team', value: 'Platform' }] } }))).toBe(0);
    expect(out.join('\n')).toContain('Each Bug is created with Custom.Team = "Platform"');
    const [story, bug] = [...ado.items.values()];
    expect(story).toMatchObject({ type: 'User Story', fields: [] });
    expect(bug).toMatchObject({ type: 'Bug', fields: [{ field: 'Custom.Team', value: 'Platform' }] });
  });

  it("records each work item it creates as the run's before tagging it, so that every job the factory creates for it carries the run's ID", async () => {
    // Real work in the same project, before and during the run, stays real work.
    const before = await jobs.create({ project: PROJECT, workItemId: 7, repo: REPO, stage: 'plan', triggeredBy: ME.signIn, triggerTag: 'factory:plan', triggeredAt: clock });
    expect(await runReferenceSuite(deps(), options())).toBe(0);
    const after = await jobs.create({ project: PROJECT, workItemId: 7, repo: REPO, stage: 'plan', triggeredBy: ME.signIn, triggerTag: 'factory:plan', triggeredAt: clock });

    const [run] = await runs();
    expect((await handle.db.select().from(referenceRunItems)).map((item) => [item.runId, item.project, item.repo, item.workItemId])).toEqual([
      [run!.id, PROJECT, REPO, 41],
      [run!.id, PROJECT, REPO, 42],
    ]);
    const all = await handle.db.select().from(jobsTable);
    const suiteJobs = all.filter((job) => job.workItemId !== 7);
    expect(suiteJobs.length).toBeGreaterThan(5);
    expect(new Set(suiteJobs.map((job) => job.referenceRunId))).toEqual(new Set([run!.id]));
    expect([before, after].map((job) => job.referenceRunId)).toEqual([null, null]);
  });

  it('records a run that did not pass without changing the validated versions, and compares it with the last run', async () => {
    expect(await runReferenceSuite(deps(), options())).toBe(0);
    const [first] = await runs();

    clock += 86_400_000;
    failing.add('implement');
    ignored.add('triage');
    out = [];
    expect(await runReferenceSuite(deps(), options({ timeoutMinutes: 5 }))).toBe(1);

    const second = (await runs()).find((row) => row.id !== first!.id)!;
    expect(second.passed).toBe(false);
    expect((await new ReferenceRuns(handle.db).lastPassed())!.view.id).toBe(first!.id);
    expect((await new ReferenceRuns(handle.db).last())!.view.id).toBe(second.id);
    // The repo was the fixture already, so it was neither seeded again nor changed.
    expect(out).toContain("  It holds this factory's fixture on main, as seeded. It is not changed.");
    expect(await audited('settings.repo')).toHaveLength(1);

    const report = reportOf(second.id);
    expect(report.cases.map((each) => `${each.id} ${each.status}`)).toEqual(['chain failed', 'tests not attempted', 'address not attempted', 'release-notes not attempted', 'triage failed']);
    expect(report.cases[0]!.reason).toBe('a step stopped: implement failed; implement: the stage succeeded: the job failed: The implement agent stopped.');
    expect(report.cases[4]!.reason).toContain('it did not finish in time (no job started)');
    expect(report.sinceLastRun!.runId).toBe(first!.id);
    expect(report.sinceLastRun!.changes).toContain('Case chain: passed then, failed now');
    expect((await audited('reference-suite.run')).map((row) => row.detail!.passed)).toEqual([true, false]);
    expect(out).toContain(`Recorded as run ${second.id}. Not every case passed, so the validated versions are unchanged.`);
    // Implement pushed nothing, so there is no pull request or branch of this run to remove.
    expect(ado.abandoned).toEqual([7]);
  });

  it('with --keep leaves the pull request open and its branch in place', async () => {
    // Without plan approval the chain runs on by itself, and the suite approves nothing.
    await settings.setOverrides(null, { planApproval: false });
    expect(await runReferenceSuite(deps(), options({ keep: true }))).toBe(0);
    expect(out.join('\n')).not.toContain('approved the plan');

    expect(ado.abandoned).toEqual([]);
    expect(ado.deleted).toEqual([]);
    const [run] = await runs();
    expect(reportOf(run!.id).cleanup).toEqual({ kept: true, removed: [], leftBehind: [] });
    expect(out).toContain('Left open with --keep: the pull requests, their branches and the work items.');
    expect(ado.closed).toEqual([]);
  });

  it('approves the plan as a person would while plan approval holds the chain, and reports the triage not covered where there is no Bug', async () => {
    await settings.setOverrides(null, { planApproval: true });
    ado.types = ['Epic', 'Issue', 'Task'];

    expect(await runReferenceSuite(deps(), options())).toBe(0);

    expect(out).toContain('  chain: approved the plan by adding factory:implement, as a person would');
    const [run] = await runs();
    const report = reportOf(run!.id);
    expect(run!.passed).toBe(true);
    expect(report.cases.map((each) => `${each.id} ${each.status}`)).toEqual(['chain passed', 'tests passed', 'address passed', 'release-notes passed', 'triage not covered']);
    expect([...ado.items.values()].map((item) => item.type)).toEqual(['Issue']);
    expect(report.notCovered.map((entry) => entry.stage)).toEqual(['triage', 'fix']);
  });

  it("switches plan approval off for its own repo when it signs in as the service principal, whose approval of a plan would be the factory's own, and approves nothing", async () => {
    await settings.setOverrides(null, { planApproval: true });

    expect(await runReferenceSuite({ ...deps(), credential: 'service-principal' }, options())).toBe(0);

    const printed = out.join('\n');
    expect(printed).toContain("  - switch its plan approval override off: the suite approves a plan with the factory's own credential");
    expect(printed).not.toContain('approved the plan');
    // Off for the suite's repo alone: the whole factory and the project keep it.
    expect((await settings.effective({ project: PROJECT, repo: REPO })).planApproval).toBe(false);
    expect((await settings.effective({ project: PROJECT, repo: 'Another repo' })).planApproval).toBe(true);
    expect((await audited('settings.repo')).at(-1)!.detail).toMatchObject({ planApproval: false, for: 'reference-suite' });
    const [run] = await runs();
    expect(run!.passed).toBe(true);
  });

  it("judges the plan's sections on its Plan work item, where the plan's comment only links to it", async () => {
    plansInItems = true;

    expect(await runReferenceSuite(deps(), options())).toBe(0);

    const [run] = await runs();
    expect(run!.passed).toBe(true);
    const plan = reportOf(run!.id).cases[0]!.stages.find((stage) => stage.stage === 'plan')!;
    expect(plan.checks.find((check) => check.name === 'the comment has the sections Summary, Changes')).toMatchObject({ passed: true, detail: `all there (in Plan #${900 + [...ado.items.keys()][0]!})` });
  });

  it('refuses to write over a report already there', async () => {
    fs.mkdirSync(path.join(root, 'reports'));
    // The run's ID is the clock in seconds since 2026, in base 36.
    const runId = Math.floor((START - Date.UTC(2026, 0, 1)) / 1000).toString(36);
    fs.writeFileSync(path.join(root, 'reports', `reference-suite-${runId}.md`), 'mine');

    expect(await runReferenceSuite(deps(), options())).toBe(1);

    expect(out.at(-1)).toContain('already exists; nothing was done.');
    expect(ado.items.size).toBe(0);
    expect(await runs()).toEqual([]);
  });

  it('says which work item it could not close, and closes the others', async () => {
    const close = ado.closeWorkItem.bind(ado);
    ado.closeWorkItem = async (project, id, note) => {
      if (id === 41) {
        throw new Error('the type User Story has no state in the Completed category');
      }
      return close(project, id, note);
    };
    expect(await runReferenceSuite(deps(), options())).toBe(1);

    expect(out).toContain('LEFT BEHIND, remove by hand: work item 41, which is still open (the type User Story has no state in the Completed category)');
    expect(out).toContain('Removed: work item 42 (Bug, moved to Closed)');
  });

  it('says what it could not remove', async () => {
    ado.abandonPullRequest = async () => {
      throw new Error('HTTP 403');
    };
    expect(await runReferenceSuite(deps(), options())).toBe(1);

    expect(out).toContain('LEFT BEHIND, remove by hand: pull request 7 in Reference (HTTP 403)');
    const [run] = await runs();
    expect(run!.passed).toBe(true);
    expect(reportOf(run!.id).cleanup.leftBehind).toEqual([{ what: 'pull request 7 in Reference', reason: 'HTTP 403' }]);
    expect((await handle.db.select().from(referenceRuns).where(eq(referenceRuns.id, run!.id))).length).toBe(1);
  });
});
