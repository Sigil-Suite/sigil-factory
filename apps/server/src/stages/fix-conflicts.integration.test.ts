// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunRequest, AgentRunResult } from '../agent/runner.js';
import { defaultJobSettings } from '../db/job-settings.js';
import type { JobRow } from '../db/schema.js';
import { createLogger } from '../logger.js';
import { FakePullRequestGateway } from '../orchestrator/fakes.js';
import type { WorkItemContext } from '../orchestrator/ports.js';
import { runGit } from '../workspace/git.js';
import { WorkspaceManager } from '../workspace/workspaces.js';
import { FactoryStageRunner } from './runner.js';

/**
 * A fix of a pull request in conflict, on a real repo: the factory merges the branch the pull
 * request targets into its branch, hands the conflicts to a scripted agent with the real
 * prompts, checks what it left, makes the merge commit and pushes it with a plain push. Only
 * Azure DevOps and the agent are stand-ins.
 */

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
const PROJECT = 'Contoso Labs';
const BRANCH = 'factory/wi-42';
const USAGE = { costUsd: 0.1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, numTurns: 1 };
const LIST = ['export const items = [', "  'apple',", "  'banana',", '];', ''].join('\n');

/** A repo whose `main` and the work item's branch both changed the same line of `src/list.ts`, made once for the file and copied as each test's remote. */
let template: string;

const commitIn = async (cwd: string, file: string, text: string, message: string) => {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
  await runGit(['add', '.'], { cwd });
  await runGit([...IDENTITY, 'commit', '--quiet', '-m', message], { cwd });
};

beforeAll(async () => {
  template = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-fix-conflicts-'));
  await runGit(['init', '--quiet', '--initial-branch', 'main', template]);
  // Line endings as git keeps them, whatever the machine's settings would check out.
  await runGit(['config', 'core.autocrlf', 'false'], { cwd: template });
  await commitIn(template, 'src/list.ts', LIST, 'Start');
  await runGit(['checkout', '--quiet', '-b', BRANCH], { cwd: template });
  await commitIn(template, 'src/list.ts', LIST.replace("'banana'", "'blueberry'"), 'The work item changes the fruit');
  await runGit(['checkout', '--quiet', 'main'], { cwd: template });
  await commitIn(template, 'src/list.ts', LIST.replace("'banana'", "'cherry'"), 'Another change of the fruit, merged first');
});

afterAll(() => fs.rmSync(template, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('fix on a pull request in conflict, on a real repo', () => {
  let root: string;
  let origin: string;
  let pullRequests: FakePullRequestGateway;
  let requests: AgentRunRequest[];
  /** What the agent does in the workspace, and what it answers. */
  let work: (cwd: string) => void;
  let answer: string;

  const job = { id: 'job-1', project: PROJECT, workItemId: 42, workItemTitle: 'Change the fruit', repo: 'Contoso Web', stage: 'fix', status: 'running', triggeredBy: 'factory', triggerTag: 'factory:fix', triggeredAt: 0, automatic: true } as JobRow;
  const workItem = { project: PROJECT, id: 42, rev: 5, title: 'Change the fruit', type: 'User Story', tags: ['factory:fixing', 'factory:conflict'], description: 'Repo: Contoso Web' };
  const context: WorkItemContext = { workItem, state: 'Active', description: 'Repo: Contoso Web', acceptanceCriteria: '', reproSteps: '', systemInfo: '', severity: '', priority: null, comments: [], totalComments: 0, links: [] };

  const run = () =>
    new FactoryStageRunner({
      // The real prompts, and the real conflict instructions beside them.
      platform: 'linux',
      context: { getContext: async () => context, listComments: async () => ({ comments: [], totalComments: 0 }), textAsOf: async () => ({ title: context.workItem.title, description: context.description, acceptanceCriteria: context.acceptanceCriteria }) },
      workspaces: new WorkspaceManager({ workDir: path.join(root, 'work'), remoteUrl: () => origin }),
      builds: { latest: async () => null, failureLog: async () => '', issues: async () => [], failedSteps: async () => ({ steps: [], total: 0 }) },
      pullRequests,
      ownership: { isRecorded: () => true, recordOpened: () => undefined, madeBranch: () => true, recordPush: () => undefined },
      agent: {
        run: async (request: AgentRunRequest): Promise<AgentRunResult> => {
          requests.push(request);
          work(request.cwd);
          return { status: 'succeeded', text: answer, model: 'claude-opus-5-5', usage: USAGE, durationMs: 1 };
        },
      },
      logger: createLogger('silent'),
    }).run(job, workItem, new AbortController().signal, defaultJobSettings());

  const head = (ref: string) => runGit(['rev-parse', ref], { cwd: origin });
  const write = (cwd: string, file: string, text: string) => fs.writeFileSync(path.join(cwd, file), text);

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-fix-conflicts-run-'));
    origin = path.join(root, 'origin');
    fs.cpSync(template, origin, { recursive: true });
    pullRequests = new FakePullRequestGateway();
    pullRequests.conflictIn(['src/list.ts']);
    requests = [];
    answer = '**Conflicts resolved.**\n\n- `src/list.ts`: kept both fruits.';
    work = (cwd) => write(cwd, 'src/list.ts', LIST.replace("'banana'", "'cherry',\n  'blueberry'"));
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it('hands the conflict to the agent with its markers, and pushes the merge commit with its resolution on top of both branches', async () => {
    const before = await head(BRANCH);
    const main = await head('main');

    const outcome = await run();

    expect(outcome).toMatchObject({ status: 'succeeded', mergedTarget: true, pullRequestId: 7, branch: BRANCH });
    const request = requests[0]!;
    expect(request.instructions).toContain('## Resolving the merge conflicts');
    expect(request.prompt).toContain('<conflicted_files>\nsrc/list.ts\n</conflicted_files>');
    // The merge commit has the branch as it was and main as parents: nothing was rewritten.
    const pushed = await head(BRANCH);
    expect(await runGit(['rev-parse', `${pushed}^1`, `${pushed}^2`], { cwd: origin })).toBe(`${before}\n${main}`);
    expect(await runGit(['show', `${BRANCH}:src/list.ts`], { cwd: origin })).toBe(LIST.replace("'banana'", "'cherry',\n  'blueberry'").trimEnd());
    expect(await runGit(['log', '-1', '--format=%s', BRANCH], { cwd: origin })).toBe('Merge main for: Change the fruit');
    // The agent's account is on the pull request, closed, and the comment names the file.
    expect(pullRequests.threads.map((thread) => thread.status)).toEqual(['closed']);
    expect(outcome.status === 'succeeded' && outcome.summary).toContain("resolving the conflicts in `src/list.ts`: the agent's account of each is below.");
  });

  it('pushes nothing when the agent leaves a conflict marker in the file', async () => {
    const before = await head(BRANCH);
    work = (cwd) => {
      const text = fs.readFileSync(path.join(cwd, 'src/list.ts'), 'utf8');
      // Only the first marker taken out.
      write(cwd, 'src/list.ts', text.replace(/^<<<<<<< .*\r?\n/m, ''));
    };

    const outcome = await run();

    expect(outcome).toMatchObject({ status: 'failed', reason: 'conflict_markers' });
    expect(outcome.status === 'failed' && outcome.error).toContain('conflict markers are still in `src/list.ts` (lines 4, 6)');
    expect(await head(BRANCH)).toBe(before);
  });

  it('merges a target branch that moved on cleanly and pushes the merge, with no agent run', async () => {
    // Main moved on with another file only: the branch merges it with no conflict.
    await runGit(['checkout', '--quiet', 'main'], { cwd: origin });
    await runGit(['reset', '--quiet', '--hard', 'HEAD~1'], { cwd: origin });
    await commitIn(origin, 'README.md', '# Sandbox\n', 'Add a README');
    const before = await head(BRANCH);

    const outcome = await run();

    expect(requests).toEqual([]);
    expect(outcome).toMatchObject({ status: 'succeeded', mergedTarget: true });
    expect(outcome).not.toHaveProperty('model');
    expect(outcome.status === 'succeeded' && outcome.summary).toContain('with no conflicts. Pushed the merge to pull request');
    const pushed = await head(BRANCH);
    expect(await runGit(['rev-parse', `${pushed}^1`], { cwd: origin })).toBe(before);
    expect(await runGit(['show', `${BRANCH}:README.md`], { cwd: origin })).toBe('# Sandbox');
  });
});
