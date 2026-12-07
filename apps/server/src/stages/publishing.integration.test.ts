// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunRequest } from '../agent/runner.js';
import { defaultJobSettings, type JobSettings } from '../db/job-settings.js';
import type { JobRow } from '../db/schema.js';
import { createLogger } from '../logger.js';
import { FakePullRequestGateway } from '../orchestrator/fakes.js';
import type { NewPullRequest, WorkItemContext } from '../orchestrator/ports.js';
import { runGit } from '../workspace/git.js';
import { WorkspaceManager } from '../workspace/workspaces.js';
import type { StagePrompt } from './prompts.js';
import { FactoryStageRunner } from './runner.js';

/**
 * The check before the factory commits, on a real repo: the files a change touches come from
 * git, a protected path stops the commit and the push, and a watched path is flagged on the
 * pull request. Only Azure DevOps and the agent are stand-ins; the agent's "work" is a change
 * the test makes in the workspace.
 */

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
const PROJECT = 'Contoso Labs';
const USAGE = { costUsd: 0.1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, numTurns: 1 };
const MANIFEST = { name: 'sandbox', scripts: { test: 'vitest run', lint: 'eslint .' }, dependencies: { react: '18.3.1' } };
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
/** A lockfile of version 3 for the manifest's dependencies, with the packages given by name and version. */
const lockfile = (dependencies: Record<string, string>, packages: Record<string, string>) =>
  json({
    name: 'sandbox',
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: 'sandbox', dependencies }, ...Object.fromEntries(Object.entries(packages).map(([name, version]) => [`node_modules/${name}`, { version, resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz` }])) },
  });
const LOCKFILE = lockfile(MANIFEST.dependencies, { react: '18.3.1', 'loose-envify': '1.4.0' });

/** A repo on `main` with a manifest, a protected folder and some code, made once for the file and copied as each test's remote. */
let template: string;

beforeAll(async () => {
  template = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-publish-template-'));
  await runGit(['init', '--initial-branch', 'main', template]);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(template, file)), { recursive: true });
    fs.writeFileSync(path.join(template, file), text);
  };
  write('package.json', json(MANIFEST));
  write('package-lock.json', LOCKFILE);
  write('docs/legal/terms.md', '# Terms\n');
  write('src/app.ts', 'export const answer = 42;\n');
  write('.gitignore', 'dist/\n');
  await runGit(['add', '.'], { cwd: template });
  await runGit([...IDENTITY, 'commit', '-m', 'Start'], { cwd: template });
});

afterAll(() => fs.rmSync(template, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

/** The fake pull requests, keeping what each pull request was opened with. */
class RecordingPullRequests extends FakePullRequestGateway {
  readonly opened: NewPullRequest[] = [];

  override async ensureOpen(request: NewPullRequest) {
    this.opened.push(request);
    return super.ensureOpen(request);
  }
}

describe('publishing a change on a real repo', () => {
  let root: string;
  let origin: string;
  let pullRequests: RecordingPullRequests;
  let opened: NewPullRequest[];
  /** What the agent does in the workspace, as the test gives it. */
  let work: (cwd: string) => void;

  const job = { id: 'job-1', project: PROJECT, workItemId: 42, workItemTitle: 'Add export', repo: 'Contoso Web', stage: 'implement', status: 'running', triggeredBy: 'owner@example.com', triggerTag: 'factory:implement', triggeredAt: 0, automatic: false } as JobRow;
  const workItem = { project: PROJECT, id: 42, rev: 5, title: 'Add export', type: 'User Story', tags: ['factory:implementing'], description: 'Repo: Contoso Web' };
  const context: WorkItemContext = { workItem, state: 'New', description: 'Repo: Contoso Web', acceptanceCriteria: '', reproSteps: '', systemInfo: '', severity: '', priority: null, comments: [], totalComments: 0, links: [] };

  const settings = (values: Partial<JobSettings['values']>): JobSettings => {
    const defaults = defaultJobSettings();
    return { ...defaults, values: { ...defaults.values, ...values } };
  };

  const run = (values: Partial<JobSettings['values']> = {}, tags: string[] = workItem.tags) => {
    const runner = new FactoryStageRunner({
      prompts: (stage): StagePrompt => ({ stage, version: 'v1', instructions: 'Implement it.' }),
      platform: 'linux',
      context: { getContext: async () => context, listComments: async () => ({ comments: [], totalComments: 0 }) },
      workspaces: new WorkspaceManager({ workDir: path.join(root, 'work'), remoteUrl: () => origin }),
      builds: { latest: async () => null, failureLog: async () => '', issues: async () => [], failedSteps: async () => ({ steps: [], total: 0 }) },
      pullRequests,
      ownership: { isRecorded: () => true, recordOpened: () => undefined, madeBranch: () => true, recordPush: () => undefined },
      agent: {
        run: async (request: AgentRunRequest) => {
          work(request.cwd);
          return { status: 'succeeded', text: 'Added the export.', usage: USAGE, durationMs: 1 };
        },
      },
      logger: createLogger('silent'),
    });
    return runner.run(job, { ...workItem, tags }, new AbortController().signal, settings(values));
  };

  const edit = (cwd: string, file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
  };
  const pushed = () => runGit(['rev-parse', '--verify', '--quiet', 'refs/heads/factory/wi-42'], { cwd: origin }).then(
    () => true,
    () => false,
  );
  const pushedFiles = () => runGit(['diff', '--name-only', 'main', 'factory/wi-42'], { cwd: origin });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-publish-'));
    origin = path.join(root, 'origin');
    fs.cpSync(template, origin, { recursive: true });
    pullRequests = new RecordingPullRequests();
    pullRequests.open = null;
    opened = pullRequests.opened;
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it('commits and pushes nothing when the change touches a protected path, and names the file and the pattern', async () => {
    work = (cwd) => {
      edit(cwd, 'src/app.ts', 'export const answer = 43;\n');
      // Moved out of the protected folder: its old path is what is protected.
      fs.renameSync(path.join(cwd, 'docs/legal/terms.md'), path.join(cwd, 'terms.md'));
    };

    const outcome = await run({ protectedPaths: ['docs/legal'] });

    expect(outcome).toMatchObject({ status: 'failed', reason: 'protected_paths' });
    expect(outcome.status === 'failed' && outcome.error).toContain('- `terms.md` (renamed from `docs/legal/terms.md`), protected by `docs/legal`');
    expect(outcome.status === 'failed' && outcome.error).not.toContain('src/app.ts');
    expect(await pushed()).toBe(false);
    expect(opened).toEqual([]);
  });

  it('catches a protected file the agent deleted, or added where a pattern reaches, ignored files left out', async () => {
    work = (cwd) => {
      fs.rmSync(path.join(cwd, 'docs/legal/terms.md'));
      edit(cwd, 'keys/deploy.pem', 'secret');
      edit(cwd, 'dist/out.pem', 'ignored by the repo');
    };

    const outcome = await run({ protectedPaths: ['**/*.pem', 'docs/legal/**'] });

    expect(outcome.status === 'failed' && outcome.error).toContain('- `docs/legal/terms.md` (deleted), protected by `docs/legal/**`\n- `keys/deploy.pem` (added), protected by `**/*.pem`\n');
    expect(outcome.status === 'failed' && outcome.error).not.toContain('dist/out.pem');
    expect(await pushed()).toBe(false);
  });

  it('pushes a change that touches a watched path, and says so first in the pull request', async () => {
    work = (cwd) => {
      edit(cwd, 'src/app.ts', 'export const answer = 43;\n');
      edit(cwd, 'src/app.test.ts', 'it("answers", () => {});\n');
    };

    const outcome = await run();

    expect(outcome).toMatchObject({ status: 'succeeded', pullRequestId: 7 });
    expect(await pushedFiles()).toBe('src/app.test.ts\nsrc/app.ts');
    expect(opened[0]!.description).toMatch(/^\*\*Check this watched file before approving\*\* \(test\):/);
    expect(opened[0]!.description).toContain('- `src/app.test.ts` (added): test');
    expect(outcome.status === 'succeeded' && outcome.summary).toContain('- `src/app.test.ts` (added): test');
  });

  it('says on the work item when the pull request it opened is not linked to it, and the link could not be added', async () => {
    work = (cwd) => edit(cwd, 'src/app.ts', 'export const answer = 43;\n');
    pullRequests.dropsLinks = true;
    pullRequests.refusesLinks = true;

    const outcome = await run();

    expect(outcome).toMatchObject({ status: 'succeeded', pullRequestId: 7 });
    expect(outcome.status === 'succeeded' && outcome.summary).toContain('Azure DevOps did not link the pull request to this work item, and the factory could not add the link');
  });

  it('says nothing of a link it had to add itself', async () => {
    work = (cwd) => edit(cwd, 'src/app.ts', 'export const answer = 43;\n');
    pullRequests.dropsLinks = true;

    const outcome = await run();

    expect(outcome).toMatchObject({ status: 'succeeded', pullRequestId: 7 });
    expect(outcome.status === 'succeeded' && outcome.summary).not.toContain('did not link');
  });

  it('does not flag a package.json whose dependencies alone changed as watched, and reports the dependencies instead', async () => {
    work = (cwd) => edit(cwd, 'package.json', json({ ...MANIFEST, dependencies: { react: '19.2.0' } }));

    const outcome = await run();

    expect(outcome).toMatchObject({ status: 'succeeded' });
    expect(await pushedFiles()).toBe('package.json');
    expect(opened[0]!.description).not.toContain('watched file');
    expect(opened[0]!.description.startsWith("**This change touches the repo's dependencies**, in `package.json`.")).toBe(true);
    expect(opened[0]!.description).toContain('| `react` | dependencies | `18.3.1` | `19.2.0` | upgraded |');
  });

  describe('that touches the dependencies', () => {
    /** The agent adds left-pad, which brings in a package of its own, and upgrades loose-envify. */
    const addLeftPad = (cwd: string) => {
      const dependencies = { ...MANIFEST.dependencies, 'left-pad': '^1.3.0' };
      edit(cwd, 'package.json', json({ ...MANIFEST, dependencies }));
      edit(cwd, 'package-lock.json', lockfile(dependencies, { react: '18.3.1', 'loose-envify': '1.4.1', 'left-pad': '1.3.0', 'js-tokens': '4.0.0' }));
      edit(cwd, 'requirements.txt', 'requests==2.32.3\n');
    };
    const refuse = { refuseNewDependencies: true };

    it('lists each package added or upgraded, by file, direct and transitive, and the other dependency files, in the pull request and the comment', async () => {
      work = addLeftPad;

      const outcome = await run();

      expect(outcome).toMatchObject({ status: 'succeeded' });
      expect(await pushedFiles()).toBe('package-lock.json\npackage.json\nrequirements.txt');
      const note = [
        "**This change touches the repo's dependencies**, in 3 files. Check each package it adds or upgrades before approving: that the work item asks for it, that no dependency the repo already has would do, and where it comes from.",
        '',
        '`package-lock.json`:',
        '',
        '| Package | Section | Old | New | Change |',
        '| --- | --- | --- | --- | --- |',
        '| `left-pad` | dependencies | none | `1.3.0` | added |',
        '',
        '2 transitive packages: `js-tokens` `4.0.0` (added); `loose-envify` `1.4.0` to `1.4.1` (upgraded).',
        '',
        '`package.json`:',
        '',
        '| Package | Section | Old | New | Change |',
        '| --- | --- | --- | --- | --- |',
        '| `left-pad` | dependencies | none | `^1.3.0` | added |',
        '',
        'Not read by the factory, so read the diff of it:',
        '',
        '- `requirements.txt` (added)',
      ].join('\n');
      expect(opened[0]!.description.startsWith(`${note}\n\n---\n\nAdded the export.`)).toBe(true);
      expect(outcome.status === 'succeeded' && outcome.summary).toContain(note);
    });

    it('commits and pushes nothing of it where new dependencies are refused, and says which packages stopped it', async () => {
      work = addLeftPad;

      const outcome = await run(refuse);

      expect(outcome).toMatchObject({ status: 'failed', reason: 'new_dependencies' });
      const error = outcome.status === 'failed' ? outcome.error : '';
      expect(error).toContain('- `left-pad` `1.3.0` (added), dependencies, in `package-lock.json`\n');
      expect(error).toContain('- `left-pad` `^1.3.0` (added), dependencies, in `package.json`\n');
      expect(error).toContain('- `loose-envify` `1.4.0` to `1.4.1` (upgraded), transitive, in `package-lock.json`\n');
      expect(error).toContain('- `requirements.txt` (added): a dependency file the factory does not read, so it cannot tell what it adds\n');
      expect(error).toContain('add the tag `factory:allow-dependencies` to the work item');
      expect(await pushed()).toBe(false);
      expect(opened).toEqual([]);
    });

    it('pushes it where they are refused when the work item is tagged factory:allow-dependencies', async () => {
      work = addLeftPad;

      const outcome = await run(refuse, ['factory:implementing', 'factory:allow-dependencies']);

      expect(outcome).toMatchObject({ status: 'succeeded' });
      expect(await pushedFiles()).toBe('package-lock.json\npackage.json\nrequirements.txt');
      expect(opened[0]!.description).toContain('| `left-pad` | dependencies | none | `^1.3.0` | added |');
    });

    it('reports a package removed, and never refuses it', async () => {
      work = (cwd) => {
        edit(cwd, 'package.json', json({ ...MANIFEST, dependencies: {} }));
        edit(cwd, 'package-lock.json', lockfile({}, {}));
      };

      const outcome = await run(refuse);

      expect(outcome).toMatchObject({ status: 'succeeded' });
      expect(opened[0]!.description).toContain("**This change touches the repo's dependencies**, in 2 files. It adds and upgrades nothing.");
      expect(opened[0]!.description).toContain('| `react` | dependencies | `18.3.1` | none | removed |');
      expect(opened[0]!.description).toContain('1 transitive package: `loose-envify` `1.4.0` (removed).');
    });

    it('says nothing of dependencies when the change does nothing to them, a package.json and a lockfile touched or not', async () => {
      work = (cwd) => {
        edit(cwd, 'src/app.ts', 'export const answer = 43;\n');
        edit(cwd, 'package.json', json({ ...MANIFEST, description: 'The sandbox.' }));
        edit(cwd, 'package-lock.json', LOCKFILE.replace('"requires": true', '"requires": false'));
      };

      const outcome = await run(refuse);

      expect(outcome).toMatchObject({ status: 'succeeded' });
      expect(await pushedFiles()).toBe('package-lock.json\npackage.json\nsrc/app.ts');
      expect(opened[0]!.description.startsWith('Added the export.')).toBe(true);
      expect(outcome.status === 'succeeded' && outcome.summary).not.toContain('dependencies');
    });
  });

  it('flags a package.json whose scripts changed, as package scripts', async () => {
    work = (cwd) => edit(cwd, 'package.json', json({ ...MANIFEST, scripts: { ...MANIFEST.scripts, test: 'vitest run --passWithNoTests' } }));

    const outcome = await run();

    expect(outcome).toMatchObject({ status: 'succeeded' });
    expect(opened[0]!.description).toContain('- `package.json` (changed): package scripts');
  });
});
