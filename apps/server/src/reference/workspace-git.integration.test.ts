// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runGit } from '../workspace/git.js';
import { NotEmptyRepoError, WorkspaceManager } from '../workspace/workspaces.js';
import { workspaceGit } from './workspace-git.js';

/** The suite's git, through the factory's workspaces, against a real repo on disk standing in for Azure Repos. */
describe("the reference suite's git", () => {
  let root: string;
  let origin: string;
  let workDir: string;
  let manager: WorkspaceManager;

  const PROJECT = 'Contoso Labs';
  const REPO = 'Reference';
  const files = new Map([
    ['.sigil-reference', 'sigil-factory-reference-fixture 1\n'],
    ['package.json', '{\r\n  "name": "fixture"\r\n}\r\n'],
    ['lib/tasks.js', 'export class TaskList {}\n'],
  ]);

  /** A commit on `branch`, pushed the way the factory pushes one, with `file` written. */
  const pushTo = async (branch: string, file: string, text: string) => {
    const target = { jobId: `push-${file.replace(/\W/g, '-')}`, project: PROJECT, repo: REPO };
    const workspace = await manager.prepare(target, { branch });
    fs.mkdirSync(path.dirname(path.join(workspace.path, file)), { recursive: true });
    fs.writeFileSync(path.join(workspace.path, file), text);
    const committed = await manager.commitAll(target, workspace.baseBranch, `Change ${file}`);
    await manager.push(target, branch);
    await manager.remove(target);
    return committed.commit;
  };

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-reference-git-'));
    origin = path.join(root, 'origin.git');
    workDir = path.join(root, 'work');
    await runGit(['init', '--quiet', '--bare', '--initial-branch', 'main', origin]);
    manager = new WorkspaceManager({ workDir, remoteUrl: () => origin });
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it('finds an empty repo empty, seeds it as the first commit of its branch, and then reads the files back', async () => {
    const git = workspaceGit(manager, 'reference-test', 'Sigil Factory');
    expect(await git.inspect(PROJECT, REPO)).toEqual({ empty: true });

    await git.seed(PROJECT, REPO, 'main', files, 'Add the fixture');

    const log = await runGit(['log', '--format=%an|%s', 'main'], { cwd: origin });
    expect(log).toBe('Sigil Factory|Add the fixture');
    // Committed with the line endings git keeps; a checkout may turn them back, as this machine's git is set to.
    expect(await runGit(['show', 'main:package.json'], { cwd: origin })).toBe('{\n  "name": "fixture"\n}');
    const found = await git.inspect(PROJECT, REPO);
    expect(found).toMatchObject({ empty: false, branch: 'main' });
    const lf = (tree: ReadonlyMap<string, string>) => [...tree.entries()].map(([file, text]) => [file, text.replace(/\r\n/g, '\n')]).sort();
    expect('files' in found ? lf(found.files) : null).toEqual(lf(files));
    // Every look was a checkout of its own, removed again.
    expect(fs.readdirSync(path.join(workDir, 'workspaces'))).toEqual([]);
  });

  it('refuses to seed a repo that has a branch, and writes nothing to it', async () => {
    const git = workspaceGit(manager, 'reference-test');
    await git.seed(PROJECT, REPO, 'main', files, 'Add the fixture');
    const before = await runGit(['rev-parse', 'main'], { cwd: origin });

    await expect(git.seed(PROJECT, REPO, 'main', new Map([['other.txt', 'x']]), 'Replace it')).rejects.toBeInstanceOf(NotEmptyRepoError);

    expect(await runGit(['rev-parse', 'main'], { cwd: origin })).toBe(before);
    expect(await runGit(['for-each-ref', '--format=%(refname)'], { cwd: origin })).toBe('refs/heads/main');
  });

  it("reads where a work item's branch is and which files its commits touch", async () => {
    const git = workspaceGit(manager, 'reference-test');
    await git.seed(PROJECT, REPO, 'main', files, 'Add the fixture');
    const seeded = await runGit(['rev-parse', 'main'], { cwd: origin });
    expect(await git.branchHead(PROJECT, REPO, 'factory/wi-41')).toBeNull();

    const first = await pushTo('factory/wi-41', 'lib/tasks.js', 'export class TaskList { remaining() {} }\n');
    expect(await git.branchHead(PROJECT, REPO, 'factory/wi-41')).toEqual({ head: first, mergeBase: seeded });
    const second = await pushTo('factory/wi-41', 'lib/tasks.test.js', 'test\n');

    expect(await git.branchHead(PROJECT, REPO, 'factory/wi-41')).toEqual({ head: second, mergeBase: seeded });
    expect(await git.changedFiles(PROJECT, REPO, 'factory/wi-41', seeded)).toEqual(['lib/tasks.js', 'lib/tasks.test.js']);
    expect(await git.changedFiles(PROJECT, REPO, 'factory/wi-41', first)).toEqual(['lib/tasks.test.js']);
  });

  it('passes on a failure that is not an empty repo', async () => {
    const git = workspaceGit(new WorkspaceManager({ workDir, remoteUrl: () => path.join(root, 'missing.git') }), 'reference-test');
    await expect(git.inspect(PROJECT, REPO)).rejects.toThrow();
  });
});
