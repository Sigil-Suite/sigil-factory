// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clonePath, legacyClonePath } from './folders.js';
import { GitError, runGit, type GitOptions } from './git.js';
import { BranchInTheWayError, MissingTargetBranchError } from './target-branch.js';
import { adoRemoteUrl, EmptyRepoError, NETWORK_TIMEOUT_MS, WorkspaceManager } from './workspaces.js';

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];

/**
 * A repo with one commit on `trunk`, "Add README.md" by Test, made once for the file. Each
 * test copies its folder as the remote, which is the same repo and far quicker than making
 * one with git each time: git starts slowly, on Windows most of all.
 */
let template: string;
let templateHead: string;

beforeAll(async () => {
  template = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-ws-template-'));
  await runGit(['init', '--initial-branch', 'trunk', template]);
  fs.writeFileSync(path.join(template, 'README.md'), '# Sandbox');
  await runGit(['add', '.'], { cwd: template });
  await runGit([...IDENTITY, 'commit', '-m', 'Add README.md'], { cwd: template });
  templateHead = await runGit(['rev-parse', 'HEAD'], { cwd: template });
});

afterAll(() => fs.rmSync(template, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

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

describe('WorkspaceManager', () => {
  let root: string;
  let origin: string;
  let workDir: string;
  let manager: WorkspaceManager;
  let gitCalls: { args: string[]; options?: GitOptions }[];

  const commit = async (file: string, content: string) => {
    fs.writeFileSync(path.join(origin, file), content);
    await runGit(['add', '.'], { cwd: origin });
    await runGit([...IDENTITY, 'commit', '-m', `Add ${file}`], { cwd: origin });
    return runGit(['rev-parse', 'HEAD'], { cwd: origin });
  };

  const target = (jobId: string) => ({ jobId, project: 'Contoso Labs', repo: 'Contoso Web' });

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-ws-'));
    origin = path.join(root, 'origin');
    workDir = path.join(root, 'work');
    fs.cpSync(template, origin, { recursive: true });
    gitCalls = [];
    manager = new WorkspaceManager({
      workDir,
      remoteUrl: () => origin,
      authHeader: () => 'Authorization: Basic c2VjcmV0',
      git: (args, options) => {
        gitCalls.push({ args, options });
        return runGit(args, options);
      },
    });
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it('checks out the default branch into a workspace for the job', async () => {
    const workspace = await manager.prepare(target('job-1'));

    expect(workspace).toEqual({
      path: path.join(workDir, 'workspaces', 'job-1'),
      commit: templateHead,
      baseBranch: 'trunk',
      defaultBranch: 'trunk',
      branch: null,
      resumed: false,
      clone: clonePath(workDir, 'Contoso Labs', 'Contoso Web'),
      home: path.join(workDir, 'homes', 'job-1'),
      reference: path.join(workDir, 'references', 'job-1'),
      plugins: path.join(workDir, 'plugins', 'job-1'),
    });
    expect(fs.readFileSync(path.join(workspace.path, 'README.md'), 'utf8')).toBe('# Sandbox');
    // The job's home, reference and plugins folders are made empty, outside the workspace, so nothing in them is committed.
    expect(fs.readdirSync(workspace.home)).toEqual([]);
    expect(fs.readdirSync(workspace.reference)).toEqual([]);
    expect(fs.readdirSync(workspace.plugins)).toEqual([]);
    // The workspace is a worktree of the clone: git there reads the clone, and the worktree's own folder in it.
    const gitDir = await runGit(['rev-parse', '--absolute-git-dir'], { cwd: workspace.path });
    expect(path.resolve(gitDir)).toBe(path.join(workspace.clone, 'worktrees', 'job-1'));
    expect(path.resolve(workspace.path, await runGit(['rev-parse', '--git-common-dir'], { cwd: workspace.path }))).toBe(workspace.clone);
  });

  it('picks up new commits on the next job', async () => {
    await manager.prepare(target('job-1'));
    const second = await commit('NOTES.md', 'two');

    const workspace = await manager.prepare(target('job-2'));

    expect(workspace.commit).toBe(second);
    expect(fs.existsSync(path.join(workspace.path, 'NOTES.md'))).toBe(true);
    expect(fs.existsSync(path.join(workDir, 'workspaces', 'job-1', 'NOTES.md'))).toBe(false);
  });

  it("keeps the agent's sandbox's stand-ins out of git status and the commit, but not a tracked file of the same name or one deeper in the repo", async () => {
    await commit('.gitmodules', '');
    const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-1' });
    // As the sandbox leaves them while the agent runs: files where the repo has none.
    for (const name of ['.bashrc', '.gitconfig', '.mcp.json', '.vscode', '.claude/commands', '.claude/settings.json', '.claude/settings.local.json', '.claude/skills']) {
      fs.mkdirSync(path.dirname(path.join(workspace.path, name)), { recursive: true });
      fs.writeFileSync(path.join(workspace.path, name), '');
    }
    fs.writeFileSync(path.join(workspace.path, '.gitmodules'), 'changed');
    fs.mkdirSync(path.join(workspace.path, 'lib'));
    fs.writeFileSync(path.join(workspace.path, 'lib', '.bashrc'), 'deeper');
    // A file of the agent's own in .claude/, which the sandbox does not stand in for, is still the change's (bug 705).
    fs.mkdirSync(path.join(workspace.path, '.claude', 'rules'));
    fs.writeFileSync(path.join(workspace.path, '.claude', 'rules', 'style.md'), 'Short sentences.');

    const status = await runGit(['status', '--porcelain', '--untracked-files=all'], { cwd: workspace.path });
    expect(status.split('\n').map((line) => line.trim()).sort()).toEqual(['?? .claude/rules/style.md', '?? lib/.bashrc', 'M .gitmodules']);
    await manager.commitAll(target('job-1'), 'trunk', 'The change');
    expect((await runGit(['show', '--name-only', '--format=', 'HEAD'], { cwd: workspace.path })).split('\n').sort()).toEqual(['.claude/rules/style.md', '.gitmodules', 'lib/.bashrc']);

    // Written to the clone once, whatever the number of jobs.
    const exclude = fs.readFileSync(path.join(workspace.clone, 'info', 'exclude'), 'utf8');
    await manager.prepare(target('job-2'));
    expect(fs.readFileSync(path.join(workspace.clone, 'info', 'exclude'), 'utf8')).toBe(exclude);
  });

  it("leaves the reference folder out of what a stage that runs git add -A stages, and out of the commit", async () => {
    const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-1' });
    fs.mkdirSync(path.join(workspace.reference, 'item-1', 'attachments'), { recursive: true });
    fs.writeFileSync(path.join(workspace.reference, 'item-1', 'attachments', 'mockup.png'), 'png');
    fs.writeFileSync(path.join(workspace.path, 'header.html'), '<header></header>');

    await runGit(['add', '-A'], { cwd: workspace.path });
    const staged = await runGit(['diff', '--cached', '--name-only'], { cwd: workspace.path });
    await manager.commitAll(target('job-1'), 'trunk', 'The change');

    expect(staged.split('\n')).toEqual(['header.html']);
    expect((await runGit(['show', '--name-only', '--format=', 'HEAD'], { cwd: workspace.path })).split('\n')).toEqual(['header.html']);
  });

  it('gives concurrent jobs on one repo separate workspaces', async () => {
    const [first, second] = await Promise.all([manager.prepare(target('job-1')), manager.prepare(target('job-2'))]);
    fs.writeFileSync(path.join(first.path, 'README.md'), 'changed by job 1');

    expect(fs.readFileSync(path.join(second.path, 'README.md'), 'utf8')).toBe('# Sandbox');
  });

  it('replaces a workspace left behind by an earlier attempt at the same job', async () => {
    const first = await manager.prepare(target('job-1'));
    fs.writeFileSync(path.join(first.path, 'leftover.txt'), 'from a crashed run');

    fs.writeFileSync(path.join(workDir, 'homes', 'job-1', 'leftover.txt'), 'from the first run');
    fs.writeFileSync(path.join(workDir, 'references', 'job-1', 'leftover.png'), 'from the first run');
    fs.mkdirSync(path.join(workDir, 'plugins', 'job-1', 'leftover'));
    const again = await manager.prepare(target('job-1'));

    expect(fs.existsSync(path.join(again.path, 'leftover.txt'))).toBe(false);
    expect(fs.readdirSync(again.home)).toEqual([]);
    expect(fs.readdirSync(again.reference)).toEqual([]);
    expect(fs.readdirSync(again.plugins)).toEqual([]);
    expect(fs.readFileSync(path.join(again.path, 'README.md'), 'utf8')).toBe('# Sandbox');
  });

  it('removes a workspace, its home folder, its reference folder and its plugins folder, and tolerates removing them twice', async () => {
    const workspace = await manager.prepare(target('job-1'));
    fs.mkdirSync(path.join(workspace.home, '.npm'));
    fs.mkdirSync(path.join(workspace.reference, 'item-1'));
    fs.mkdirSync(path.join(workspace.plugins, 'core'));

    await manager.remove(target('job-1'));
    await manager.remove(target('job-1'));

    expect(fs.existsSync(workspace.path)).toBe(false);
    expect(fs.existsSync(workspace.home)).toBe(false);
    expect(fs.existsSync(workspace.reference)).toBe(false);
    expect(fs.existsSync(workspace.plugins)).toBe(false);
    expect(await runGit(['worktree', 'list'], { cwd: clonePath(workDir, 'Contoso Labs', 'Contoso Web') })).not.toContain('job-1');
  });

  it('reports an empty repo clearly', async () => {
    fs.rmSync(origin, { recursive: true, force: true });
    await runGit(['init', '--initial-branch', 'trunk', origin]);

    await expect(manager.prepare(target('job-1'))).rejects.toBeInstanceOf(EmptyRepoError);
  });

  describe('working on a branch', () => {
    const originLog = (ref: string) => runGit(['log', '--format=%an|%s', ref], { cwd: origin });

    it('starts a new branch at the default branch, commits the changes and pushes them', async () => {
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });
      expect(workspace).toMatchObject({ commit: templateHead, branch: 'factory/wi-42', resumed: false });
      fs.writeFileSync(path.join(workspace.path, 'feature.txt'), 'new');
      fs.writeFileSync(path.join(workspace.path, 'README.md'), 'changed');

      const result = await manager.commitAll(target('job-1'), 'trunk', 'Add the feature (#42)');
      await manager.push(target('job-1'), 'factory/wi-42');

      expect(result.commitsAhead).toBe(1);
      expect(await originLog('factory/wi-42')).toBe('Sigil Factory|Add the feature (#42)\nTest|Add README.md');
      expect(await runGit(['rev-parse', 'factory/wi-42'], { cwd: origin })).toBe(result.commit);
      expect(await runGit(['rev-parse', 'trunk'], { cwd: origin })).toBe(templateHead);
    });

    it("commits as the deployment's name, at the factory's unchanging address", async () => {
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });
      fs.writeFileSync(path.join(workspace.path, 'feature.txt'), 'done');

      await manager.commitAll(target('job-1'), 'trunk', 'Add the feature (#42)', 'Acme Forge');

      expect(await runGit(['log', '-1', '--format=%an|%ae|%cn|%ce|%s'], { cwd: workspace.path })).toBe('Acme Forge|sigil-factory@noreply.invalid|Acme Forge|sigil-factory@noreply.invalid|Add the feature (#42)');
    });

    it('commits under each name as one argument to git, which cannot break the command or set anything else', async () => {
      const names = [
        // What git would refuse or drop is gone before git sees it; the rest is the author as typed.
        ['...', 'Sigil Factory'],
        ['<>', 'Sigil Factory'],
        ['Acme <evil@example.com>', 'Acme evil@example.com'],
        ['"Acme"; rm -rf . #', 'Acme"; rm -rf . #'],
        ['$(whoami) `id` %USERNAME% & echo x', '$(whoami) `id` %USERNAME% & echo x'],
        ['x -c user.email=evil@example.com --author=Mallory', 'x -c user.email=evil@example.com --author=Mallory'],
        ['user.email=evil@example.com', 'user.email=evil@example.com'],
      ] as const;
      // One workspace, with a commit of its own under each name.
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });

      for (const [index, [name, author]] of names.entries()) {
        const file = `feature-${index}.txt`;
        fs.writeFileSync(path.join(workspace.path, file), 'done');

        const result = await manager.commitAll(target('job-1'), 'trunk', 'Add the feature (#42)', name);

        expect(result.commitsAhead, name).toBe(index + 1);
        expect(await runGit(['log', '-1', '--format=%an|%ae|%s'], { cwd: workspace.path }), name).toBe(`${author}|sigil-factory@noreply.invalid|Add the feature (#42)`);
        // Only the one file was committed, and nothing else in the workspace was touched.
        expect(await runGit(['show', '--name-only', '--format=', 'HEAD'], { cwd: workspace.path }), name).toBe(file);
        const identity = gitCalls.filter((call) => call.args.includes('commit')).at(-1)!.args;
        expect(identity.slice(0, 6), name).toEqual(['-c', `user.name=${author}`, '-c', 'user.email=sigil-factory@noreply.invalid', '-c', 'commit.gpgsign=false']);
      }
    });

    it('reports nothing ahead when the job changed nothing', async () => {
      await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });

      expect(await manager.commitAll(target('job-1'), 'trunk', 'Nothing')).toEqual({ commit: templateHead, commitsAhead: 0 });
    });

    it('keeps commits the agent made itself and adds what it left uncommitted', async () => {
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });
      fs.writeFileSync(path.join(workspace.path, 'a.txt'), 'a');
      await runGit(['add', '.'], { cwd: workspace.path });
      await runGit([...IDENTITY, 'commit', '-m', 'Agent commit'], { cwd: workspace.path });
      fs.writeFileSync(path.join(workspace.path, 'b.txt'), 'b');

      const result = await manager.commitAll(target('job-1'), 'trunk', 'Remaining changes');

      expect(result.commitsAhead).toBe(2);
    });

    it('leaves ignored files out of the commit', async () => {
      await commit('.gitignore', 'node_modules/\n');
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });
      fs.mkdirSync(path.join(workspace.path, 'node_modules'));
      fs.writeFileSync(path.join(workspace.path, 'node_modules', 'dep.js'), 'x');
      fs.writeFileSync(path.join(workspace.path, 'src.txt'), 'x');

      await manager.commitAll(target('job-1'), 'trunk', 'Add src');

      expect(await runGit(['show', '--name-only', '--format=', 'HEAD'], { cwd: workspace.path })).toBe('src.txt');
    });

    it('continues from the branch when it already exists on the remote', async () => {
      const first = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });
      fs.writeFileSync(path.join(first.path, 'feature.txt'), 'first attempt');
      const pushed = await manager.commitAll(target('job-1'), 'trunk', 'First attempt');
      await manager.push(target('job-1'), 'factory/wi-42');
      await manager.remove(target('job-1'));

      const second = await manager.prepare(target('job-2'), { branch: 'factory/wi-42' });

      expect(second).toMatchObject({ commit: pushed.commit, branch: 'factory/wi-42', resumed: true });
      expect(fs.readFileSync(path.join(second.path, 'feature.txt'), 'utf8')).toBe('first attempt');
    });
  });

  describe("working from a target branch: a Feature run's branch", () => {
    /** A Feature branch on the remote, one commit ahead of trunk, which trunk does not have. */
    const featureBranch = async () => {
      await runGit(['checkout', '--quiet', '-b', 'feature/export'], { cwd: origin });
      const head = await commit('EXPORT.md', 'the Feature');
      await runGit(['checkout', '--quiet', 'trunk'], { cwd: origin });
      return head;
    };

    it('checks out the target branch, starts a new branch from it and counts the commits ahead of it, with the default branch named beside it', async () => {
      const feature = await featureBranch();

      const read = await manager.prepare(target('job-1'), { targetBranch: 'feature/export' });
      const workspace = await manager.prepare(target('job-2'), { branch: 'factory/wi-42', targetBranch: 'feature/export' });

      expect(read).toMatchObject({ commit: feature, baseBranch: 'feature/export', defaultBranch: 'trunk', branch: null });
      expect(workspace).toMatchObject({ commit: feature, baseBranch: 'feature/export', defaultBranch: 'trunk', branch: 'factory/wi-42', resumed: false });
      fs.writeFileSync(path.join(workspace.path, 'feature.txt'), 'new');
      expect((await manager.commitAll(target('job-2'), workspace.baseBranch, 'Add the feature (#42)')).commitsAhead).toBe(1);
      // Every branch is listed beside the default branch, so that the target is found whatever its case.
      expect(gitCalls.find((call) => call.args[0] === 'ls-remote')!.args).toEqual(['ls-remote', '--symref', origin, 'HEAD', 'refs/heads/*']);
    });

    it('fails a target branch the remote does not have, and checks out nothing: it does not fall back to the default branch', async () => {
      await featureBranch();
      await runGit(['branch', '--quiet', '-D', 'feature/export'], { cwd: origin });

      const failed = manager.prepare(target('job-1'), { branch: 'factory/wi-42', targetBranch: 'feature/export' });

      await expect(failed).rejects.toBeInstanceOf(MissingTargetBranchError);
      await expect(failed).rejects.toThrow('the branch `feature/export` is not in the remote of "Contoso Web" in "Contoso Labs"');
      expect(gitCalls.map((call) => call.args[0])).not.toContain('fetch');
      expect(fs.existsSync(path.join(workDir, 'workspaces', 'job-1'))).toBe(false);
    });
  });

  describe('giving the remote a branch the factory makes itself: a Feature branch', () => {
    const onRemote = (branch: string) =>
      runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: origin }).then(
        (commit) => commit,
        () => null,
      );

    it("creates a branch the remote lacks at the head of its default branch, in a clone that is new, and a job can then work from it", async () => {
      const made = await manager.ensureBranch(target('job-1'), 'feature/670-feature-runs');

      expect(made).toEqual({ created: true, from: 'trunk', commit: templateHead });
      expect(await onRemote('feature/670-feature-runs')).toBe(templateHead);
      // The push names the remote and the commit, takes the branch not to be there, and carries the credential as every command to the remote does.
      const push = gitCalls.find((call) => call.args[0] === 'push')!;
      expect(push.args).toEqual(['push', '--quiet', '--force-with-lease=refs/heads/feature/670-feature-runs:', origin, `${templateHead}:refs/heads/feature/670-feature-runs`]);
      expect(push.options?.env?.GIT_CONFIG_VALUE_0).toBe('Authorization: Basic c2VjcmV0');
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42', targetBranch: 'feature/670-feature-runs' });
      expect(workspace).toMatchObject({ commit: templateHead, baseBranch: 'feature/670-feature-runs', defaultBranch: 'trunk', branch: 'factory/wi-42' });
    });

    it('creates it at the default branch as it is now, not as the clone last fetched it', async () => {
      await manager.prepare(target('job-1'));
      const moved = await commit('NOTES.md', 'two');

      expect(await manager.ensureBranch(target('job-2'), 'feature/670-feature-runs')).toEqual({ created: true, from: 'trunk', commit: moved });
      expect(await onRemote('feature/670-feature-runs')).toBe(moved);
    });

    it('never moves a branch that appeared between the look and the push: the push is refused, and theirs is taken', async () => {
      let theirs = '';
      const racing = new WorkspaceManager({
        workDir,
        remoteUrl: () => origin,
        git: async (args, options) => {
          if (args[0] === 'push') {
            // Someone else makes the branch, with a commit of their own, just before the push.
            await runGit(['checkout', '--quiet', '-b', 'feature/670-feature-runs'], { cwd: origin });
            theirs = await commit('THEIRS.md', 'theirs');
            await runGit(['checkout', '--quiet', 'trunk'], { cwd: origin });
          }
          return runGit(args, options);
        },
      });

      expect(await racing.ensureBranch(target('job-1'), 'feature/670-feature-runs')).toEqual({ created: false });
      expect(await onRemote('feature/670-feature-runs')).toBe(theirs);
    });

    it('fails when the push is refused and the branch is still not there', async () => {
      const refused = new WorkspaceManager({
        workDir,
        remoteUrl: () => origin,
        git: async (args, options) => {
          if (args[0] === 'push') {
            throw new GitError(args, 1, "remote: TF401027: You need the Git 'CreateBranch' permission to perform this action.");
          }
          return runGit(args, options);
        },
      });

      await expect(refused.ensureBranch(target('job-1'), 'feature/670-feature-runs')).rejects.toThrow('CreateBranch');
      expect(await onRemote('feature/670-feature-runs')).toBeNull();
    });

    it('has nothing to create it from in an empty repo', async () => {
      const empty = path.join(root, 'empty');
      await runGit(['init', '--quiet', '--bare', empty]);
      const onEmpty = new WorkspaceManager({ workDir, remoteUrl: () => empty });

      await expect(onEmpty.ensureBranch(target('job-1'), 'feature/670-feature-runs')).rejects.toBeInstanceOf(EmptyRepoError);
    });

    it('takes a branch the remote spells in another case as the one asked for, as Azure Repos does: nothing is made, and its head is read (review B4)', async () => {
      await caseSensitiveRefs(origin);
      await runGit(['push', '--quiet', origin, `${templateHead}:refs/heads/Feature/670-Feature-Runs`], { cwd: origin });

      expect(await manager.ensureBranch(target('job-1'), 'feature/670-feature-runs')).toEqual({ created: false });
      expect(await onRemote('feature/670-feature-runs')).toBeNull();
      expect(await manager.remoteHeads('Contoso Labs', 'Contoso Web', 'feature/670-feature-runs')).toEqual({ defaultBranch: 'trunk', head: templateHead });
    });

    it('fails with the branch in the way named when a branch `feature` stands where the Feature branch would go (review B3)', async () => {
      await runGit(['push', '--quiet', origin, `${templateHead}:refs/heads/feature`], { cwd: origin });

      const made = manager.ensureBranch(target('job-1'), 'feature/670-feature-runs');

      await expect(made).rejects.toBeInstanceOf(BranchInTheWayError);
      await expect(made).rejects.toMatchObject({ branch: 'feature/670-feature-runs', inTheWay: 'feature' });
      expect(gitCalls.filter((call) => call.args[0] === 'push')).toEqual([]);
    });

    it("reads the default branch and the Feature branch's head from the remote, and deletes the branch only while it is at the commit given", async () => {
      expect(await manager.remoteHeads('Contoso Labs', 'Contoso Web', 'feature/670-feature-runs')).toEqual({ defaultBranch: 'trunk', head: null });
      await manager.ensureBranch(target('job-1'), 'feature/670-feature-runs');
      expect(await manager.remoteHeads('Contoso Labs', 'Contoso Web', 'feature/670-feature-runs')).toEqual({ defaultBranch: 'trunk', head: templateHead });

      // Someone moved it since: the lease refuses the delete, and the branch stays.
      expect(await manager.deleteBranch('Contoso Labs', 'Contoso Web', 'feature/670-feature-runs', 'f'.repeat(40))).toBe(false);
      expect(await onRemote('feature/670-feature-runs')).toBe(templateHead);

      expect(await manager.deleteBranch('Contoso Labs', 'Contoso Web', 'feature/670-feature-runs', templateHead)).toBe(true);
      expect(await onRemote('feature/670-feature-runs')).toBeNull();
      const push = gitCalls.filter((call) => call.args[0] === 'push').at(-1)!;
      expect(push.args).toEqual(['push', '--quiet', `--force-with-lease=refs/heads/feature/670-feature-runs:${templateHead}`, origin, ':refs/heads/feature/670-feature-runs']);
    });
  });

  describe('merging the branch a pull request targets', () => {
    /** Commits a file on a branch of the remote, made from trunk when it is new, and goes back to trunk. */
    const commitOn = async (branch: string, file: string, content: string) => {
      const exists = await runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: origin }).then(
        () => true,
        () => false,
      );
      await runGit(['checkout', '--quiet', ...(exists ? [] : ['-b']), branch], { cwd: origin });
      await commit(file, content);
      await runGit(['checkout', '--quiet', 'trunk'], { cwd: origin });
    };
    const parents = (cwd: string, ref = 'HEAD') => runGit(['rev-list', '--parents', '-n', '1', ref], { cwd }).then((line) => line.split(' ').length - 1);

    it('merges a trunk that moved on cleanly, and commits the merge with both parents, ready for a plain push', async () => {
      await commitOn('factory/wi-42', 'feature.txt', 'the feature\n');
      const trunkHead = await commit('other.txt', 'on trunk\n');
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });

      expect(await manager.mergeTarget(target('job-1'), 'trunk')).toEqual({ outcome: 'clean' });
      const result = await manager.commitAll(target('job-1'), 'trunk', 'Merge trunk', 'Acme Forge');
      await manager.push(target('job-1'), 'factory/wi-42');

      expect(result.commitsAhead).toBe(2);
      expect(await parents(workspace.path)).toBe(2);
      expect(await runGit(['rev-parse', 'HEAD^2'], { cwd: workspace.path })).toBe(trunkHead);
      expect(await runGit(['rev-parse', 'factory/wi-42'], { cwd: origin })).toBe(result.commit);
      expect(await runGit(['show', 'factory/wi-42:other.txt'], { cwd: origin })).toBe('on trunk');
      expect(await runGit(['log', '-1', '--format=%an|%s', 'factory/wi-42'], { cwd: origin })).toBe('Acme Forge|Merge trunk');
    });

    it('stops on conflicts, with git markers in the files and the paths unmerged, and commits the merge once they are resolved', async () => {
      await commitOn('factory/wi-42', 'README.md', '# Sandbox, from the branch\n');
      await commit('README.md', '# Sandbox, from trunk\n');
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });

      expect(await manager.mergeTarget(target('job-1'), 'trunk')).toEqual({ outcome: 'conflicts', files: ['README.md'] });
      const conflicted = await manager.workingText(target('job-1'), 'README.md');
      // As checked out: with the line endings the machine's git settings give it.
      expect(conflicted?.replace(/\r\n/g, '\n')).toMatch(/^<<<<<<< HEAD\n# Sandbox, from the branch\n=======\n# Sandbox, from trunk\n>>>>>>> refs\/remotes\/origin\/trunk\n$/);
      expect(await manager.unmergedPaths(target('job-1'))).toEqual(['README.md']);
      expect(await manager.fileAt(target('job-1'), 'MERGE_HEAD', 'README.md')).toBe('# Sandbox, from trunk');

      // The agent resolves the file and adds one; the factory sees both as touched, and stages them.
      fs.writeFileSync(path.join(workspace.path, 'README.md'), '# Sandbox, from both\n');
      fs.writeFileSync(path.join(workspace.path, 'notes.txt'), 'why\n');
      expect((await manager.unstagedChanges(target('job-1'))).map((change) => [change.status, change.path])).toEqual([
        ['unmerged', 'README.md'],
        ['added', 'notes.txt'],
      ]);
      await manager.stageAll(target('job-1'));
      expect(await manager.unmergedPaths(target('job-1'))).toEqual([]);

      const result = await manager.commitAll(target('job-1'), 'trunk', 'Merge trunk');
      expect(await parents(workspace.path)).toBe(2);
      expect(result.commit).not.toBe(workspace.commit);
      expect(fs.readFileSync(path.join(workspace.path, 'README.md'), 'utf8')).toBe('# Sandbox, from both\n');
    });

    it('commits the merge even when the resolution keeps the branch as it was', async () => {
      await commitOn('factory/wi-42', 'README.md', '# Sandbox, from the branch\n');
      await commit('README.md', '# Sandbox, from trunk\n');
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });
      await manager.mergeTarget(target('job-1'), 'trunk');

      fs.writeFileSync(path.join(workspace.path, 'README.md'), '# Sandbox, from the branch\n');
      const result = await manager.commitAll(target('job-1'), 'trunk', 'Merge trunk, keeping the branch');

      expect(result.commit).not.toBe(workspace.commit);
      expect(await parents(workspace.path)).toBe(2);
    });

    it('merges nothing when the branch already holds the target branch', async () => {
      await commitOn('factory/wi-42', 'feature.txt', 'the feature\n');
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });

      expect(await manager.mergeTarget(target('job-1'), 'trunk')).toEqual({ outcome: 'up-to-date' });
      expect(await manager.commitAll(target('job-1'), 'trunk', 'Nothing')).toEqual({ commit: workspace.commit, commitsAhead: 1 });
    });

    it('throws for a merge that stops for a reason other than conflicts, and for a branch the remote does not have', async () => {
      await commitOn('factory/wi-42', 'feature.txt', 'the feature\n');
      await commit('other.txt', 'on trunk\n');
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });
      // An untracked file the merge would overwrite.
      fs.writeFileSync(path.join(workspace.path, 'other.txt'), 'in the way\n');

      await expect(manager.mergeTarget(target('job-1'), 'trunk')).rejects.toBeInstanceOf(GitError);
      await expect(manager.mergeTarget(target('job-1'), 'no-such-branch')).rejects.toBeInstanceOf(GitError);
    });
  });

  it('passes the credential to git only for commands that reach the remote, and never stores it', async () => {
    const workspace = await manager.prepare(target('job-1'));

    for (const call of gitCalls) {
      const reachesRemote = call.args[0] === 'ls-remote' || call.args[0] === 'fetch';
      expect(call.options?.env?.GIT_CONFIG_VALUE_0).toBe(reachesRemote ? 'Authorization: Basic c2VjcmV0' : undefined);
      expect(call.args.join(' ')).not.toContain('c2VjcmV0');
    }
    const clone = clonePath(workDir, 'Contoso Labs', 'Contoso Web');
    expect(fs.readFileSync(path.join(clone, 'config'), 'utf8')).not.toContain('c2VjcmV0');
    expect(await runGit(['config', '--list'], { cwd: workspace.path })).not.toContain('c2VjcmV0');
  });

  it('keeps a clone of its own for each of two repos whose names make the same safe name', async () => {
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    await runGit(['init', '--initial-branch', 'trunk', other]);
    fs.writeFileSync(path.join(other, 'OTHER.md'), 'other');
    await runGit(['add', '.'], { cwd: other });
    await runGit([...IDENTITY, 'commit', '-m', 'Other'], { cwd: other });
    const both = new WorkspaceManager({ workDir, remoteUrl: (_project, repo) => (repo === 'Contoso_Web' ? other : origin) });

    const spaced = await both.prepare({ jobId: 'job-1', project: 'Contoso Labs', repo: 'Contoso Web' });
    const underscored = await both.prepare({ jobId: 'job-2', project: 'Contoso Labs', repo: 'Contoso_Web' });

    expect(clonePath(workDir, 'Contoso Labs', 'Contoso Web')).not.toBe(clonePath(workDir, 'Contoso Labs', 'Contoso_Web'));
    expect(fs.existsSync(path.join(spaced.path, 'README.md'))).toBe(true);
    expect(fs.existsSync(path.join(underscored.path, 'OTHER.md'))).toBe(true);
    expect(fs.existsSync(path.join(underscored.path, 'README.md'))).toBe(false);
  });

  it('removes the clone an older version kept under the name without a hash, and fetches the repo again', async () => {
    const legacy = legacyClonePath(workDir, 'Contoso Labs', 'Contoso Web');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'HEAD'), 'ref: refs/heads/trunk\n');

    const workspace = await manager.prepare(target('job-1'));

    expect(fs.existsSync(legacy)).toBe(false);
    expect(fs.existsSync(path.join(clonePath(workDir, 'Contoso Labs', 'Contoso Web'), 'HEAD'))).toBe(true);
    expect(fs.readFileSync(path.join(workspace.path, 'README.md'), 'utf8')).toBe('# Sandbox');
  });

  it('gives the commands that reach the remote a time limit and the job’s signal, and the others the signal', async () => {
    const signal = new AbortController().signal;

    const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-1', signal });
    fs.writeFileSync(path.join(workspace.path, 'change.txt'), 'x');
    await manager.commitAll(target('job-1'), 'trunk', 'Change');
    await manager.push(target('job-1'), 'factory/wi-1', signal);

    const network = gitCalls.filter((call) => ['ls-remote', 'fetch', 'push'].includes(call.args[0]!));
    expect(network.map((call) => call.args[0])).toEqual(['ls-remote', 'fetch', 'push']);
    for (const call of network) {
      expect(call.options).toMatchObject({ timeoutMs: NETWORK_TIMEOUT_MS, signal });
    }
    const checkout = gitCalls.find((call) => call.args[0] === 'worktree' && call.args[1] === 'add');
    expect(checkout?.options?.signal).toBe(signal);
    expect(checkout?.options?.timeoutMs).toBeUndefined();
  });

  it('does not start the checkout of a job cancelled while it waited for the clone', async () => {
    const cancelled = new AbortController();
    cancelled.abort();

    await expect(manager.prepare(target('job-1'), { signal: cancelled.signal })).rejects.toThrow('The job was cancelled before the repo could be checked out.');
    expect(gitCalls).toEqual([]);
  });

  describe('the files a change touches', () => {
    it('lists what the workspace changed against a commit, renames and deletions included, ignored files left out, and commits nothing', async () => {
      await commit('.gitignore', 'dist/\n');
      await commit('LICENSE', 'Apache-2.0, the whole text of it, so that a rename of it is found by its content\n'.repeat(5));
      const workspace = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });
      fs.writeFileSync(path.join(workspace.path, 'README.md'), 'changed');
      fs.renameSync(path.join(workspace.path, 'LICENSE'), path.join(workspace.path, 'LICENSE.txt'));
      fs.rmSync(path.join(workspace.path, '.gitignore'));
      fs.mkdirSync(path.join(workspace.path, 'dir with space'));
      fs.writeFileSync(path.join(workspace.path, 'dir with space', "new 'file'.md"), 'new');

      const changes = await manager.changedFiles(target('job-1'), workspace.commit);

      expect(changes).toEqual(
        expect.arrayContaining([
          { status: 'deleted', path: '.gitignore' },
          { status: 'renamed', path: 'LICENSE.txt', from: 'LICENSE', similarity: 100 },
          { status: 'modified', path: 'README.md' },
          { status: 'added', path: "dir with space/new 'file'.md" },
        ]),
      );
      expect(changes).toHaveLength(4);
      expect(await runGit(['rev-parse', 'HEAD'], { cwd: workspace.path })).toBe(workspace.commit);
    });

    it('leaves out what the repo ignores', async () => {
      await commit('.gitignore', 'dist/\n');
      const workspace = await manager.prepare(target('job-1'));
      fs.mkdirSync(path.join(workspace.path, 'dist'));
      fs.writeFileSync(path.join(workspace.path, 'dist', 'out.js'), 'built');

      expect(await manager.changedFiles(target('job-1'), workspace.commit)).toEqual([]);
    });

    it('reads a file at a commit and as it is staged, and gives null for one that is not there', async () => {
      const workspace = await manager.prepare(target('job-1'));
      fs.writeFileSync(path.join(workspace.path, 'README.md'), '# Changed');
      await manager.changedFiles(target('job-1'), workspace.commit);

      expect(await manager.fileAt(target('job-1'), workspace.commit, 'README.md')).toBe('# Sandbox');
      expect(await manager.fileAt(target('job-1'), null, 'README.md')).toBe('# Changed');
      expect(await manager.fileAt(target('job-1'), workspace.commit, 'missing.json')).toBeNull();
      expect(await manager.fileAt(target('job-1'), null, '--help')).toBeNull();
    });

    it("finds where a pull request's branch leaves the branch it merges into", async () => {
      const first = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });
      fs.writeFileSync(path.join(first.path, 'feature.txt'), 'new');
      await manager.commitAll(target('job-1'), 'trunk', 'Add the feature');
      await manager.push(target('job-1'), 'factory/wi-42');
      await manager.remove(target('job-1'));
      await commit('NOTES.md', 'later on trunk');

      const review = await manager.prepare(target('job-2'), { branch: 'factory/wi-42' });
      const base = await manager.mergeBase(target('job-2'), 'trunk');

      expect(base).toBe(templateHead);
      expect(await manager.changedFiles(target('job-2'), base)).toEqual([{ status: 'added', path: 'feature.txt' }]);
      expect(review.resumed).toBe(true);
    });

    it('tells whether the branch still holds the commit an earlier review checked, after a round and after a rewrite (bug 739)', async () => {
      const reviewed = await manager.prepare(target('job-1'), { branch: 'factory/wi-42' });
      fs.writeFileSync(path.join(reviewed.path, 'feature.txt'), 'new');
      const { commit: checked } = await manager.commitAll(target('job-1'), 'trunk', 'Add the feature');
      await manager.push(target('job-1'), 'factory/wi-42');
      await manager.remove(target('job-1'));
      const round = await manager.prepare(target('job-2'), { branch: 'factory/wi-42' });
      fs.writeFileSync(path.join(round.path, 'feature.txt'), 'fixed');
      await manager.commitAll(target('job-2'), 'trunk', 'Fix the feature');
      await manager.push(target('job-2'), 'factory/wi-42');
      await manager.remove(target('job-2'));

      await manager.prepare(target('job-3'), { branch: 'factory/wi-42' });
      expect(await manager.holdsCommit(target('job-3'), checked)).toBe(true);
      expect(await manager.holdsCommit(target('job-3'), 'f'.repeat(40))).toBe(false);
      await manager.remove(target('job-3'));

      // The branch rewritten from trunk: the commit reviewed is no longer on it.
      await runGit(['branch', '-f', 'factory/wi-42', 'trunk'], { cwd: origin });
      await commit('OTHER.md', 'on trunk');
      await runGit(['branch', '-f', 'factory/wi-42', 'trunk'], { cwd: origin });
      await manager.prepare(target('job-4'), { branch: 'factory/wi-42' });
      expect(await manager.holdsCommit(target('job-4'), checked)).toBe(false);
    });
  });
});

describe('runGit', () => {
  // `hash-object --stdin` waits for its input, which never comes: a command that hangs.
  it('stops a command that runs past its time limit, and says so', async () => {
    const error = await runGit(['hash-object', '--stdin'], { timeoutMs: 300 }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GitError);
    expect(error).toMatchObject({ stopped: 'timeout', message: 'git hash-object timed out after 300 ms and was stopped' });
  });

  it('kills a command when its job is cancelled', async () => {
    const controller = new AbortController();
    const running = runGit(['hash-object', '--stdin'], { signal: controller.signal }).catch((caught: unknown) => caught);
    setTimeout(() => controller.abort(), 100);

    expect(await running).toMatchObject({ name: 'GitError', stopped: 'aborted', message: 'git hash-object was stopped because its job was cancelled' });
  });

  it('reports git failing by itself with its exit code', async () => {
    const error = await runGit(['rev-parse', '--verify', 'no-such-ref'], { cwd: os.tmpdir() }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'GitError', stopped: null });
    expect((error as GitError).exitCode).not.toBeNull();
  });
});

describe("WorkspaceManager for a repo's warm-up", () => {
  let root: string;
  let workDir: string;
  let fetched: { target: { project: string; repo: string }; fetched: { clone: string; defaultBranch: string; featureBranch: string | null } }[];
  let manager: WorkspaceManager;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-ws-warm-'));
    const origin = path.join(root, 'origin');
    workDir = path.join(root, 'work');
    fs.cpSync(template, origin, { recursive: true });
    fetched = [];
    manager = new WorkspaceManager({
      workDir,
      remoteUrl: () => origin,
      authHeader: () => 'Authorization: Basic c2VjcmV0',
      onFetched: (target, what) => fetched.push({ target, fetched: what }),
    });
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it('says when it has fetched, and reads the default branch and its files from the clone', async () => {
    const clone = clonePath(workDir, 'Contoso Labs', 'Contoso Web');
    expect(await manager.fetchedHead('Contoso Labs', 'Contoso Web', 'trunk')).toBeNull();

    await manager.prepare({ jobId: 'job-1', project: 'Contoso Labs', repo: 'Contoso Web' });

    expect(fetched).toEqual([{ target: { project: 'Contoso Labs', repo: 'Contoso Web' }, fetched: { clone, defaultBranch: 'trunk', featureBranch: null } }]);
    expect(await manager.fetchedHead('Contoso Labs', 'Contoso Web', 'trunk')).toBe(templateHead);
    expect(await manager.fetchedHead('Contoso Labs', 'Contoso Web', 'no-such-branch')).toBeNull();
    expect(await manager.fileInClone('Contoso Labs', 'Contoso Web', templateHead, 'README.md')).toBe('# Sandbox');
    expect(await manager.fileInClone('Contoso Labs', 'Contoso Web', templateHead, 'Cargo.lock')).toBeNull();
    expect(await manager.fileInClone('Contoso Labs', 'Contoso Web', templateHead, '--output=/tmp/x')).toBeNull();
  });

  it('names the default branch for a job that works from a Feature branch too, and the Feature branch as the remote spells it (bug 708)', async () => {
    const origin = path.join(root, 'origin');
    await runGit(['checkout', '--quiet', '-b', 'feature/export'], { cwd: origin });
    fs.writeFileSync(path.join(origin, 'EXPORT.md'), 'the Feature');
    await runGit(['add', '.'], { cwd: origin });
    await runGit([...IDENTITY, 'commit', '--quiet', '-m', 'A story of the Feature'], { cwd: origin });
    await runGit(['checkout', '--quiet', 'trunk'], { cwd: origin });

    const workspace = await manager.prepare({ jobId: 'job-1', project: 'Contoso Labs', repo: 'Contoso Web' }, { targetBranch: 'feature/export' });

    expect(workspace).toMatchObject({ baseBranch: 'feature/export', defaultBranch: 'trunk' });
    expect(workspace.commit).not.toBe(templateHead);
    expect(fetched.map((each) => [each.fetched.defaultBranch, each.fetched.featureBranch])).toEqual([['trunk', 'feature/export']]);
    // What a warm-up of the default branch reads is its head, which the Feature's commit is not on; one of the Feature branch reads the Feature's.
    expect(await manager.fetchedHead('Contoso Labs', 'Contoso Web', fetched[0]!.fetched.defaultBranch)).toBe(templateHead);
    expect(await manager.fetchedHead('Contoso Labs', 'Contoso Web', 'feature/export')).toBe(workspace.commit);

    // A job on the Feature's pull request works from the default branch, checked out on the Feature branch, which its fetch names.
    fetched = [];
    const onPullRequest = await manager.prepare({ jobId: 'job-2', project: 'Contoso Labs', repo: 'Contoso Web' }, { branch: 'feature/export', featureBranch: 'feature/export' });
    expect(onPullRequest).toMatchObject({ baseBranch: 'trunk', branch: 'feature/export', resumed: true, commit: workspace.commit });
    expect(fetched.map((each) => [each.fetched.defaultBranch, each.fetched.featureBranch])).toEqual([['trunk', 'feature/export']]);
  });

  it("fetches outside any job only when the default branch has moved, and says so as a job's fetch does (bug 708)", async () => {
    const origin = path.join(root, 'origin');
    const clone = clonePath(workDir, 'Contoso Labs', 'Contoso Web');
    // A repo no job has fetched is left for its first job.
    expect(await manager.refresh('Contoso Labs', 'Contoso Web')).toBe(false);
    expect(fs.existsSync(clone)).toBe(false);

    await manager.prepare({ jobId: 'job-1', project: 'Contoso Labs', repo: 'Contoso Web' });
    fetched = [];
    expect(await manager.refresh('Contoso Labs', 'Contoso Web')).toBe(false);
    // A branch other than the default moving is not a reason to fetch.
    await runGit(['checkout', '--quiet', '-b', 'feature/export'], { cwd: origin });
    fs.writeFileSync(path.join(origin, 'EXPORT.md'), 'the Feature');
    await runGit(['add', '.'], { cwd: origin });
    await runGit([...IDENTITY, 'commit', '--quiet', '-m', 'A story of the Feature'], { cwd: origin });
    // The origin is a checkout, whose HEAD names the branch checked out there: back to the default branch.
    await runGit(['checkout', '--quiet', 'trunk'], { cwd: origin });
    expect(await manager.refresh('Contoso Labs', 'Contoso Web')).toBe(false);
    expect(fetched).toEqual([]);

    // The default branch moves, as when a Feature is merged into it.
    await runGit([...IDENTITY, 'merge', '--quiet', '--no-ff', '-m', 'Merge the Feature', 'feature/export'], { cwd: origin });
    const merged = await runGit(['rev-parse', 'HEAD'], { cwd: origin });

    expect(await manager.refresh('Contoso Labs', 'Contoso Web')).toBe(true);
    expect(fetched).toEqual([{ target: { project: 'Contoso Labs', repo: 'Contoso Web' }, fetched: { clone, defaultBranch: 'trunk', featureBranch: null } }]);
    expect(await manager.fetchedHead('Contoso Labs', 'Contoso Web', 'trunk')).toBe(merged);
    expect(await manager.refresh('Contoso Labs', 'Contoso Web')).toBe(false);
  });

  it('checks a commit out into a folder of its own, and removes it with its worktree entry', async () => {
    await manager.prepare({ jobId: 'job-1', project: 'Contoso Labs', repo: 'Contoso Web' });
    const folder = path.join(workDir, 'workspaces', 'warm-up-w1');

    await manager.checkOut('Contoso Labs', 'Contoso Web', templateHead, folder);

    expect(fs.readFileSync(path.join(folder, 'README.md'), 'utf8')).toBe('# Sandbox');
    expect(await runGit(['rev-parse', 'HEAD'], { cwd: folder })).toBe(templateHead);

    await manager.removeCheckout('Contoso Labs', 'Contoso Web', folder);
    await manager.removeCheckout('Contoso Labs', 'Contoso Web', folder);

    expect(fs.existsSync(folder)).toBe(false);
    expect(await runGit(['worktree', 'list'], { cwd: clonePath(workDir, 'Contoso Labs', 'Contoso Web') })).not.toContain('warm-up-w1');
  });
});

describe('Azure DevOps git helpers', () => {
  it('builds the clone URL, encoding names with spaces', () => {
    expect(adoRemoteUrl('https://dev.azure.com/example/', 'Contoso Labs', 'Contoso Web')).toBe(
      'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web',
    );
  });

});

describe('WorkspaceManager with a credential that changes during a job', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-ws-renew-'));
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it('asks for the header again for the push, so a token renewed since the fetch is the one sent', async () => {
    const origin = path.join(root, 'origin');
    fs.cpSync(template, origin, { recursive: true });
    let issued = 0;
    const sent: { command: string; header: string | undefined }[] = [];
    const manager = new WorkspaceManager({
      workDir: path.join(root, 'work'),
      remoteUrl: () => origin,
      authHeader: () => `Authorization: Bearer token-${(issued += 1)}`,
      git: (args, options) => {
        if (['ls-remote', 'fetch', 'push'].includes(args[0]!)) {
          sent.push({ command: args[0]!, header: options?.env?.GIT_CONFIG_VALUE_0 });
        }
        return runGit(args, options);
      },
    });
    const job = { jobId: 'job-1', project: 'Contoso Labs', repo: 'Contoso Web' };

    const workspace = await manager.prepare(job, { branch: 'factory/wi-1' });
    fs.writeFileSync(path.join(workspace.path, 'change.txt'), 'x');
    await manager.commitAll(job, 'trunk', 'Change');
    await manager.push(job, 'factory/wi-1');

    expect(sent).toEqual([
      { command: 'ls-remote', header: 'Authorization: Bearer token-1' },
      { command: 'fetch', header: 'Authorization: Bearer token-1' },
      { command: 'push', header: 'Authorization: Bearer token-2' },
    ]);
  });
});
