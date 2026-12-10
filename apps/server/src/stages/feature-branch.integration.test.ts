// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunRequest } from '../agent/runner.js';
import type { DbHandle } from '../db/client.js';
import { FeatureRunRepository } from '../db/feature-runs.js';
import { defaultJobSettings } from '../db/job-settings.js';
import type { JobRow } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { FakePullRequestGateway, FakeWorkItemGateway } from '../orchestrator/fakes.js';
import { featureBranchBlockedComment, featureBranchMissingComment, featureBranchNote, FeatureBranches, type JobFeatureBranch } from '../orchestrator/feature-branch.js';
import type { FeaturePhase } from '../orchestrator/feature-runs.js';
import type { NewPullRequest, WorkItemContext } from '../orchestrator/ports.js';
import { runGit } from '../workspace/git.js';
import { WorkspaceManager } from '../workspace/workspaces.js';
import type { StagePrompt } from './prompts.js';
import { FactoryStageRunner, FEATURE_BRANCH_BLOCKED, FEATURE_BRANCH_MISSING, type TargetBranchRecord } from './runner.js';

/**
 * A story built on its Feature's branch (story 675), from the run's record in the database to
 * the remote: on a real repo whose default branch is `main`, the first job of a run in implement
 * gives the remote the Feature branch, starts its own branch from it and opens its pull request
 * into it; the next story starts from what was merged there; a fix merges the Feature branch and
 * not main; a Feature branch that was deleted fails the job and stops the run; and a story whose
 * Feature has no run in implement works from main as it always did. Only Azure DevOps and the
 * agent are stand-ins.
 */

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];

/**
 * Gives a repo refs whose names are told apart by case, as Azure Repos' are not but a ref store
 * is: on a file system that does not tell names apart by case (Windows, macOS by default), git
 * keeps each branch as a file, so it would read `feature/x` as `Feature/X` (bug 706). The
 * reftable format keeps refs in tables of its own, case and all.
 */
const caseSensitiveRefs = async (repo: string) => {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    await runGit(['refs', 'migrate', '--ref-format=reftable'], { cwd: repo });
  }
};
const PROJECT = 'Contoso Labs';
const REPO = 'Contoso App';
const FEATURE_ID = 670;
const FEATURE = 'feature/670-feature-runs';
const BRANCH = 'factory/wi-42';
const USAGE = { costUsd: 0.1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, numTurns: 1 };

/** The fake pull requests, keeping what each pull request was opened with. */
class RecordingPullRequests extends FakePullRequestGateway {
  readonly opened: NewPullRequest[] = [];

  override async ensureOpen(request: NewPullRequest) {
    this.opened.push(request);
    return super.ensureOpen(request);
  }
}

describe("a story built on its Feature's branch, on a real repo", () => {
  let root: string;
  let origin: string;
  let handle: DbHandle;
  let runs: FeatureRunRepository;
  let workItems: FakeWorkItemGateway;
  let pullRequests: RecordingPullRequests;
  let requests: AgentRunRequest[];
  let recorded: TargetBranchRecord[];
  /** The branch each fetch named for the repo's warm cache. */
  let warmFrom: string[];

  const commitIn = async (file: string, text: string, message: string) => {
    fs.writeFileSync(path.join(origin, file), text);
    await runGit(['add', '.'], { cwd: origin });
    await runGit([...IDENTITY, 'commit', '--quiet', '-m', message], { cwd: origin });
    return runGit(['rev-parse', 'HEAD'], { cwd: origin });
  };
  const head = (ref: string) => runGit(['rev-parse', ref], { cwd: origin });
  const onRemote = (ref: string) =>
    runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`], { cwd: origin }).then(
      () => true,
      () => false,
    );
  /** The remote's Feature branch, one commit ahead of main, as an earlier story of the Feature left it. */
  const featureOnRemote = async () => {
    await runGit(['checkout', '--quiet', '-b', FEATURE], { cwd: origin });
    const commit = await commitIn('FEATURE.md', 'The Feature so far\n', 'An earlier story of the Feature');
    await runGit(['checkout', '--quiet', 'main'], { cwd: origin });
    return commit;
  };
  /** The Feature's run, put into a phase through its record, as implement on a Feature will. */
  const runIn = (phase: FeaturePhase) => runs.start({ project: PROJECT, featureId: FEATURE_ID, featureTitle: 'Feature runs', repo: REPO, phase, state: 'running', startedBy: 'owner@example.com', children: [] });

  const job = (stage: 'implement' | 'fix', id: number) =>
    ({ id: `job-${stage}-${id}`, project: PROJECT, workItemId: id, workItemTitle: 'Add export', repo: REPO, stage, status: 'running', triggeredBy: 'owner@example.com', triggerTag: `factory:${stage}`, triggeredAt: 0, automatic: stage === 'fix' }) as JobRow;
  const story = (id: number, tags: string[]) => ({ project: PROJECT, id, rev: 5, title: 'Add export', type: 'User Story', tags, description: `Repo: ${REPO}` });

  /** Runs a stage on a story under the Feature, with everything real but Azure DevOps and the agent. */
  const run = async (stage: 'implement' | 'fix', options: { id?: number; tags?: string[]; file?: string } = {}) => {
    const workItem = story(options.id ?? 42, options.tags ?? ['factory:implementing']);
    const context: WorkItemContext = {
      workItem,
      state: 'Active',
      description: workItem.description,
      acceptanceCriteria: '',
      reproSteps: '',
      systemInfo: '',
      severity: '',
      priority: null,
      comments: [],
      totalComments: 0,
      links: [],
      parent: { id: FEATURE_ID, type: 'Feature', state: 'Active', title: 'Feature runs', description: '', acceptanceCriteria: '' },
    };
    const runner = new FactoryStageRunner({
      prompts: (asked): StagePrompt => ({ stage: asked, version: 'v1', instructions: 'Do the work.' }),
      platform: 'linux',
      context: { getContext: async () => context, listComments: async () => ({ comments: [], totalComments: 0 }), textAsOf: async () => ({ title: context.workItem.title, description: context.description, acceptanceCriteria: context.acceptanceCriteria }) },
      workspaces: new WorkspaceManager({ workDir: path.join(root, 'work'), remoteUrl: () => origin, onFetched: (_target, fetched) => warmFrom.push(fetched.defaultBranch) }),
      builds: { latest: async () => null, failureLog: async () => '', issues: async () => [], failedSteps: async () => ({ steps: [], total: 0 }) },
      pullRequests,
      ownership: { isRecorded: () => true, recordOpened: () => undefined, madeBranch: () => true, recordPush: () => undefined },
      agent: {
        run: async (request: AgentRunRequest) => {
          requests.push(request);
          fs.writeFileSync(path.join(request.cwd, options.file ?? 'export.ts'), 'export const exported = true;\n');
          return { status: 'succeeded', text: '**Summary.** Added the export.', usage: USAGE, durationMs: 1 };
        },
      },
      featureBranches: new FeatureBranches(runs, workItems, createLogger('silent')),
      recordTargetBranch: (_job, record) => {
        recorded.push(record);
      },
      logger: createLogger('silent'),
    });
    return runner.run(job(stage, workItem.id), workItem, new AbortController().signal, defaultJobSettings());
  };

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-feature-branch-'));
    origin = path.join(root, 'origin');
    await runGit(['init', '--quiet', '--initial-branch', 'main', origin]);
    await runGit(['config', 'core.autocrlf', 'false'], { cwd: origin });
    await commitIn('README.md', '# Contoso App\n', 'Start');
    handle = await openTestDatabase();
    runs = new FeatureRunRepository(handle.db, () => 1_000);
    workItems = new FakeWorkItemGateway();
    workItems.add({ project: PROJECT, id: FEATURE_ID, title: 'Feature runs', type: 'Feature', tags: ['factory:implementing'], description: '' });
    pullRequests = new RecordingPullRequests();
    pullRequests.open = null;
    requests = [];
    recorded = [];
    warmFrom = [];
  });

  afterEach(() => {
    handle.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("creates the Feature branch from main for the run's first story, starts the story's branch from it and opens the pull request into it, and the comment and the records say so", async () => {
    const started = await runIn('implement');
    const main = await head('main');
    expect(started).toMatchObject({ branch: FEATURE, branchSeenAt: null });
    expect(await onRemote(FEATURE)).toBe(false);

    const outcome = await run('implement');

    expect(outcome).toMatchObject({ status: 'succeeded', branch: BRANCH, pullRequestId: 7 });
    // The Feature branch is main's head, and the story's commit is on top of it, on the story's own branch.
    expect(await head(FEATURE)).toBe(main);
    expect(await head(`${BRANCH}^`)).toBe(main);
    expect(pullRequests.opened).toEqual([expect.objectContaining({ sourceBranch: BRANCH, targetBranch: FEATURE })]);
    expect((await pullRequests.getState({ project: PROJECT, repo: REPO, pullRequestId: 7 })).targetBranch).toBe(FEATURE);
    expect(outcome.status === 'succeeded' && outcome.summary).toContain(featureBranchNote(FEATURE, FEATURE_ID, 'main'));
    expect(recorded).toEqual([{ branch: FEATURE, defaultBranch: 'main', featureId: FEATURE_ID, created: true }]);
    expect(await runs.get(started.id)).toMatchObject({ branch: FEATURE, branchSeenAt: 1_000, state: 'running' });
    // Main is as it was, and the repo's warm cache is looked for at main.
    expect(await head('main')).toBe(main);
    expect(warmFrom).toEqual(['main']);
  });

  it('starts the next story from what was merged into the Feature branch, which main does not have, and creates nothing', async () => {
    await runIn('implement');
    await run('implement');
    // The first story's pull request is completed into the Feature branch.
    await runGit(['checkout', '--quiet', FEATURE], { cwd: origin });
    await runGit([...IDENTITY, 'merge', '--quiet', '--no-ff', '-m', 'Merged PR 7', BRANCH], { cwd: origin });
    await runGit(['checkout', '--quiet', 'main'], { cwd: origin });
    const feature = await head(FEATURE);
    pullRequests.open = null;
    recorded = [];

    const outcome = await run('implement', { id: 43, file: 'import.ts' });

    expect(outcome).toMatchObject({ status: 'succeeded', branch: 'factory/wi-43' });
    expect(await head('factory/wi-43^')).toBe(feature);
    expect(await runGit(['ls-tree', '--name-only', 'factory/wi-43'], { cwd: origin })).toContain('export.ts');
    expect(await runGit(['ls-tree', '--name-only', 'main'], { cwd: origin })).not.toContain('export.ts');
    expect(pullRequests.opened.at(-1)).toMatchObject({ sourceBranch: 'factory/wi-43', targetBranch: FEATURE });
    expect(recorded).toEqual([{ branch: FEATURE, defaultBranch: 'main', featureId: FEATURE_ID }]);
    expect(warmFrom).toEqual(['main', 'main']);
  });

  it('takes a Feature branch a person pushed as it is, and carries on a story from the branch it already has', async () => {
    const feature = await featureOnRemote();
    // The story's branch, from an earlier job on it.
    await runGit(['checkout', '--quiet', '-b', BRANCH, FEATURE], { cwd: origin });
    const earlier = await commitIn('NOTES.md', 'The story so far\n', 'The story so far');
    await runGit(['checkout', '--quiet', 'main'], { cwd: origin });
    const started = await runIn('implement');

    const outcome = await run('implement');

    expect(outcome).toMatchObject({ status: 'succeeded', branch: BRANCH });
    expect(await head(FEATURE)).toBe(feature);
    expect(await head(`${BRANCH}^`)).toBe(earlier);
    expect(pullRequests.opened).toEqual([expect.objectContaining({ targetBranch: FEATURE })]);
    expect(recorded).toEqual([{ branch: FEATURE, defaultBranch: 'main', featureId: FEATURE_ID }]);
    expect((await runs.get(started.id))!.branchSeenAt).toBe(1_000);
  });

  it.each([
    ['has no run', null],
    ['has a run that is still in plan', 'plan' as const],
  ])('works from main, exactly as before, for a story whose Feature %s', async (_what, phase) => {
    if (phase) {
      await runIn(phase);
    }

    const outcome = await run('implement');

    expect(outcome).toMatchObject({ status: 'succeeded', branch: BRANCH });
    expect(await head(`${BRANCH}^`)).toBe(await head('main'));
    expect(pullRequests.opened).toEqual([expect.objectContaining({ targetBranch: 'main' })]);
    expect(outcome.status === 'succeeded' && outcome.summary).not.toContain('Feature branch');
    expect(recorded).toEqual([]);
    expect(await onRemote(FEATURE)).toBe(false);
    expect(warmFrom).toEqual(['main']);
  });

  it('merges the Feature branch, not main, into the branch of a pull request in conflict with it', async () => {
    await featureOnRemote();
    await runIn('implement');
    // The story's branch, from the Feature branch; then the Feature branch and main each move on.
    await runGit(['checkout', '--quiet', '-b', BRANCH, FEATURE], { cwd: origin });
    const before = await commitIn('NOTES.md', 'The work item\n', 'The work item');
    await runGit(['checkout', '--quiet', FEATURE], { cwd: origin });
    const feature = await commitIn('LATER.md', 'Another story of the Feature\n', 'Another story of the Feature, merged first');
    await runGit(['checkout', '--quiet', 'main'], { cwd: origin });
    await commitIn('MAIN.md', 'On main only\n', 'A change on main');
    pullRequests.open = { id: 7, url: 'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20App/pullrequest/7', created: false, targetBranch: FEATURE };
    pullRequests.conflictIn(['LATER.md']);

    const outcome = await run('fix', { tags: ['factory:fixing', 'factory:conflict'] });

    expect(outcome).toMatchObject({ status: 'succeeded', mergedTarget: true, pullRequestId: 7, branch: BRANCH });
    expect(requests).toEqual([]);
    const pushed = await head(BRANCH);
    expect(await runGit(['rev-parse', `${pushed}^1`, `${pushed}^2`], { cwd: origin })).toBe(`${before}\n${feature}`);
    expect(await runGit(['log', '-1', '--format=%s', BRANCH], { cwd: origin })).toBe(`Merge ${FEATURE} for: Add export`);
    expect(await runGit(['ls-tree', '--name-only', BRANCH], { cwd: origin })).not.toContain('MAIN.md');
  });

  it('fails the job when the Feature branch was deleted mid-run, naming the Feature and the branch, and stops the run: it neither falls back to main nor makes the branch again', async () => {
    const started = await runIn('implement');
    await run('implement');
    await runGit(['branch', '--quiet', '-D', FEATURE], { cwd: origin });
    pullRequests.open = null;
    const opened = pullRequests.opened.length;

    const outcome = await run('implement', { id: 43 });

    expect(outcome).toMatchObject({ status: 'failed', reason: FEATURE_BRANCH_MISSING });
    const error = outcome.status === 'failed' ? outcome.error : '';
    expect(error).toContain(`The repo "${REPO}" could not be checked out: the Feature branch \`${FEATURE}\` of Feature #${FEATURE_ID} (Feature runs) is not in the remote any more`);
    expect(error).toContain('the factory does not fall back to the default branch');
    expect(requests).toHaveLength(1);
    expect(await onRemote(FEATURE)).toBe(false);
    expect(await onRemote('factory/wi-43')).toBe(false);
    expect(pullRequests.opened).toHaveLength(opened);
    // The run is stopped, and the Feature says why.
    expect((await runs.get(started.id))!.state).toBe('stopped');
    expect((await workItems.getWorkItem(PROJECT, FEATURE_ID)).tags).toEqual(['factory:failed']);
    const lost: Pick<JobFeatureBranch, 'featureId' | 'featureTitle' | 'branch' | 'phase'> = { featureId: FEATURE_ID, featureTitle: 'Feature runs', branch: FEATURE, phase: 'implement' };
    expect(workItems.comments.map((comment) => comment.markdown)).toEqual([featureBranchMissingComment('Sigil Factory', lost, { workItemId: 43, stage: 'implement' })]);

    // Another job of the stopped run fails the same way, and the Feature is not told twice.
    expect(await run('implement', { id: 44 })).toMatchObject({ status: 'failed', reason: FEATURE_BRANCH_MISSING });
    expect(workItems.comments).toHaveLength(1);
  });

  it("fails the job when a branch named `feature` is in the Feature branch's way, naming it, and stops the run once: nothing is retried or made", async () => {
    const started = await runIn('implement');
    await runGit(['branch', '--quiet', 'feature', 'main'], { cwd: origin });

    const outcome = await run('implement');

    expect(outcome).toMatchObject({ status: 'failed', reason: FEATURE_BRANCH_BLOCKED });
    const error = outcome.status === 'failed' ? outcome.error : '';
    expect(error).toContain(`the Feature branch \`${FEATURE}\` of Feature #${FEATURE_ID} (Feature runs) cannot be made, because the branch \`feature\` is in the way`);
    expect(error).toContain('Rename or delete `feature` in Azure Repos');
    expect(requests).toEqual([]);
    expect(await onRemote(FEATURE)).toBe(false);
    expect(await onRemote(BRANCH)).toBe(false);
    expect((await runs.get(started.id))!).toMatchObject({ state: 'stopped', branchSeenAt: null });
    expect((await workItems.getWorkItem(PROJECT, FEATURE_ID)).tags).toEqual(['factory:failed']);
    const blocked: Pick<JobFeatureBranch, 'featureId' | 'featureTitle' | 'branch' | 'phase'> = { featureId: FEATURE_ID, featureTitle: 'Feature runs', branch: FEATURE, phase: 'implement' };
    expect(workItems.comments.map((comment) => comment.markdown)).toEqual([featureBranchBlockedComment('Sigil Factory', blocked, 'feature', { workItemId: 42, stage: 'implement' })]);

    // Another job of the stopped run fails the same way, and the Feature is not told twice.
    expect(await run('implement', { id: 44 })).toMatchObject({ status: 'failed', reason: FEATURE_BRANCH_BLOCKED });
    expect(workItems.comments).toHaveLength(1);
  });

  it('takes a Feature branch the remote spells in another case as the same branch, as Azure Repos does, and works from it by its own spelling', async () => {
    await caseSensitiveRefs(origin);
    await runIn('implement');
    const spelt = 'Feature/670-Feature-Runs';
    await runGit(['checkout', '--quiet', '-b', spelt], { cwd: origin });
    const theirs = await commitIn('FEATURE.md', 'The Feature so far\n', 'An earlier story of the Feature');
    await runGit(['checkout', '--quiet', 'main'], { cwd: origin });

    const outcome = await run('implement');

    expect(outcome).toMatchObject({ status: 'succeeded', branch: BRANCH });
    expect(await onRemote(FEATURE)).toBe(false);
    expect(await head(`${BRANCH}^`)).toBe(theirs);
    expect(recorded).toEqual([{ branch: spelt, defaultBranch: 'main', featureId: FEATURE_ID }]);
  });
});
