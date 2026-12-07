// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { BranchInTheWayError, branchNameProblem, cacheBranches, chooseBaseBranch, featurePullRequestBranch, listedDefaultHead, MissingTargetBranchError, parseListedHeads, remoteBranchStep, worksFromTargetBranch } from './target-branch.js';

const LISTED = ['ref: refs/heads/main\tHEAD', '1111111111111111111111111111111111111111\tHEAD', '2222222222222222222222222222222222222222\trefs/heads/feature/export', ''].join('\n');

describe('branchNameProblem', () => {
  it.each(['main', 'feature/668-target-branch', 'Feature/Contoso.App', 'release-1.2'])('takes %j', (name) => {
    expect(branchNameProblem(name)).toBeNull();
  });

  it('refuses a name with nothing in it', () => {
    expect(branchNameProblem('')).toBe('A branch has a name.');
  });

  it.each([
    ['a tab', 'feature\texport', 'no spaces'],
    ['a delete character', 'feature\x7fexport', 'no spaces'],
    ['a colon', 'feature:export', 'none of ~ ^ : ? * [ \\'],
    ['two dots', 'feature..export', 'no ".."'],
    ['"@{"', 'feature@{1}', 'no "@{"'],
    ['"@" alone', '@', 'is not "@"'],
    ['a leading dash', '-feature', 'does not start with "-"'],
    ['a leading slash', '/feature', 'does not start with "-" or "/"'],
    ['a trailing slash', 'feature/', 'end with "/"'],
    ['a trailing dot', 'feature.', 'end with "/" or "."'],
    ['a double slash', 'feature//export', 'have "//"'],
    ['a part that starts with a dot', 'feature/.export', 'starts with "."'],
    ['a part that ends with .lock', 'feature.lock/export', 'ends with ".lock"'],
  ])('refuses a name with %s', (_what, name, said) => {
    expect(branchNameProblem(name)).toContain(said);
  });
});

describe('parseListedHeads', () => {
  it('reads the default branch, and whether the target branch is listed', () => {
    expect(parseListedHeads(LISTED, 'feature/export')).toEqual({ defaultBranch: 'main', targetListed: true, targetName: 'feature/export' });
    expect(parseListedHeads(LISTED.replace(/\n/g, '\r\n'), 'feature/export')).toEqual({ defaultBranch: 'main', targetListed: true, targetName: 'feature/export' });
  });

  it("finds the target branch without regard to case, as Azure Repos does, and names it as the remote spells it: the exact name first", () => {
    const listed = ['ref: refs/heads/main\tHEAD', 'aaa\trefs/heads/Feature/Export', ''].join('\n');
    expect(parseListedHeads(listed, 'feature/export')).toEqual({ defaultBranch: 'main', targetListed: true, targetName: 'Feature/Export' });
    expect(parseListedHeads(`${listed}\nbbb\trefs/heads/feature/export`, 'feature/export').targetName).toBe('feature/export');
  });

  it('names a branch in the way of the target branch: one the target would sit in as a folder, or one in the folder the target would be', () => {
    const listed = (...heads: string[]) => ['ref: refs/heads/main\tHEAD', ...heads.map((name) => `aaa\trefs/heads/${name}`)].join('\n');
    expect(parseListedHeads(listed('feature'), 'feature/12-export')).toEqual({ defaultBranch: 'main', targetListed: false, inTheWay: 'feature' });
    expect(parseListedHeads(listed('Feature'), 'feature/12-export').inTheWay).toBe('Feature');
    expect(parseListedHeads(listed('feature/12-export/old'), 'feature/12-export').inTheWay).toBe('feature/12-export/old');
    expect(parseListedHeads(listed('feature/12', 'feature/12-export-v2', 'features', 'feature/11-import'), 'feature/12-export')).toEqual({ defaultBranch: 'main', targetListed: false });
  });

  it('takes no other ref for the target branch: a longer one, a remote-tracking one or HEAD', () => {
    const others = ['ref: refs/heads/main\tHEAD', 'aaa\trefs/heads/feature/export-v2', 'bbb\trefs/remotes/origin/refs/heads/feature/export'].join('\n');
    expect(parseListedHeads(others, 'feature/export')).toEqual({ defaultBranch: 'main', targetListed: false });
    expect(parseListedHeads(LISTED, 'HEAD').targetListed).toBe(false);
  });

  it('lists no target branch when none was asked for, and no default branch for a repo whose HEAD names none', () => {
    expect(parseListedHeads(LISTED, null)).toEqual({ defaultBranch: 'main', targetListed: false });
    expect(parseListedHeads('', null)).toEqual({ defaultBranch: null, targetListed: false });
  });
});

describe('chooseBaseBranch', () => {
  it('works from the default branch for a job with no target branch', () => {
    expect(chooseBaseBranch({ defaultBranch: 'main', targetListed: false }, null)).toEqual({ branch: 'main', defaultBranch: 'main' });
  });

  it('works from the target branch when the remote has it, and keeps the default branch to name it', () => {
    expect(chooseBaseBranch({ defaultBranch: 'main', targetListed: true }, 'feature/export')).toEqual({ branch: 'feature/export', defaultBranch: 'main' });
    expect(chooseBaseBranch({ defaultBranch: null, targetListed: true }, 'feature/export')).toEqual({ branch: 'feature/export', defaultBranch: null });
    expect(chooseBaseBranch({ defaultBranch: 'main', targetListed: true, targetName: 'Feature/Export' }, 'feature/export')).toEqual({ branch: 'Feature/Export', defaultBranch: 'main' });
  });

  it('never falls back to the default branch for a target branch the remote does not have', () => {
    expect(chooseBaseBranch({ defaultBranch: 'main', targetListed: false }, 'feature/export')).toEqual({ missing: 'target', branch: 'feature/export' });
    expect(chooseBaseBranch({ defaultBranch: null, targetListed: false }, 'feature/export')).toEqual({ missing: 'target', branch: 'feature/export' });
  });

  it('finds no branch in a repo with no default branch and no target branch', () => {
    expect(chooseBaseBranch({ defaultBranch: null, targetListed: false }, null)).toEqual({ missing: 'default' });
  });
});

describe('remoteBranchStep', () => {
  it('leaves a branch the remote has as it is', () => {
    expect(remoteBranchStep({ defaultBranch: 'main', targetListed: true })).toEqual({ create: false });
    expect(remoteBranchStep({ defaultBranch: null, targetListed: true })).toEqual({ create: false });
  });

  it('creates a branch the remote lacks from its default branch', () => {
    expect(remoteBranchStep({ defaultBranch: 'trunk', targetListed: false })).toEqual({ create: true, from: 'trunk' });
  });

  it('has nothing to create it from in a repo with no default branch', () => {
    expect(remoteBranchStep({ defaultBranch: null, targetListed: false })).toEqual({ missing: 'default' });
  });

  it('cannot create it while another branch is in its way', () => {
    expect(remoteBranchStep({ defaultBranch: 'main', targetListed: false, inTheWay: 'feature' })).toEqual({ blocked: 'feature' });
  });
});

describe('what is said of a target branch', () => {
  it('fails a job on a missing target branch naming the branch and the repo, and that nothing falls back', () => {
    const error = new MissingTargetBranchError('Contoso Labs', 'Contoso App', 'feature/export');

    expect(error).toMatchObject({
      name: 'MissingTargetBranchError',
      branch: 'feature/export',
      message: 'the branch `feature/export` is not in the remote of "Contoso App" in "Contoso Labs"; it may have been deleted. The factory does not fall back to the default branch on its own.',
    });
  });

  it('fails the making of a branch with another in its way, naming both, the repo, and what a person does', () => {
    expect(new BranchInTheWayError('Contoso Labs', 'Contoso App', 'feature/12-export', 'feature')).toMatchObject({
      name: 'BranchInTheWayError',
      inTheWay: 'feature',
      message:
        'the branch `feature/12-export` cannot be made in "Contoso App" in "Contoso Labs", because the branch `feature` is in the way: git cannot have a branch and a folder of branches of one name. Rename or delete `feature`, then start the run again.',
    });
  });

  it('notes a target branch only where it is not the default branch, and the default branch is known', () => {
    expect(worksFromTargetBranch('feature/export', 'main')).toBe(true);
    expect(worksFromTargetBranch('main', 'main')).toBe(false);
    expect(worksFromTargetBranch('feature/export', null)).toBe(false);
    expect(worksFromTargetBranch('feature/export', undefined)).toBe(false);
  });
});

describe('listedDefaultHead', () => {
  it("reads the default branch and its commit from `git ls-remote --symref <url> HEAD`", () => {
    expect(listedDefaultHead(LISTED)).toEqual({ branch: 'main', commit: '1111111111111111111111111111111111111111' });
    expect(listedDefaultHead('ref: refs/heads/develop\tHEAD\r\n2222222222222222222222222222222222222222\tHEAD\r\n')).toEqual({ branch: 'develop', commit: '2222222222222222222222222222222222222222' });
  });

  it('is null for a remote whose HEAD names no branch, or no commit', () => {
    expect(listedDefaultHead('')).toBeNull();
    expect(listedDefaultHead('1111111111111111111111111111111111111111\tHEAD\n')).toBeNull();
    expect(listedDefaultHead('ref: refs/heads/main\tHEAD\n')).toBeNull();
  });
});

describe('cacheBranches (bug 708)', () => {
  it('names the Feature branch a job works from, and the one it is checked out on, never the default branch', () => {
    // A story's job: on its own branch, from the Feature branch.
    expect(cacheBranches({ baseBranch: 'feature/418-f4', defaultBranch: 'main', branch: 'story/449-tree' })).toEqual(['feature/418-f4', 'story/449-tree']);
    // A job on the Feature's pull request: on the Feature branch, from the default branch.
    expect(cacheBranches({ baseBranch: 'main', defaultBranch: 'main', branch: 'feature/418-f4' })).toEqual(['feature/418-f4']);
    expect(cacheBranches({ baseBranch: 'feature/418-f4', defaultBranch: 'main', branch: 'feature/418-f4' })).toEqual(['feature/418-f4']);
  });

  it('names none for a job of the default branch, or where the default branch is not known', () => {
    expect(cacheBranches({ baseBranch: 'main', defaultBranch: 'main', branch: null })).toEqual([]);
    expect(cacheBranches({ baseBranch: 'main', defaultBranch: 'main', branch: 'main' })).toEqual([]);
    expect(cacheBranches({ baseBranch: 'feature/418-f4', defaultBranch: null, branch: null })).toEqual([]);
    expect(cacheBranches({ baseBranch: 'feature/418-f4', branch: null })).toEqual([]);
  });
});

describe('featurePullRequestBranch (bug 708)', () => {
  it("names the Feature branch for the Feature's own jobs on its pull request", () => {
    expect(featurePullRequestBranch({ role: 'pull-request', pullRequest: { branch: 'feature/419-f5' } })).toBe('feature/419-f5');
  });

  it("names none for any other job: a story's, the run's catch-up, a Feature's job before its pull request, or a job of no run", () => {
    expect(featurePullRequestBranch({ role: 'implement' })).toBeNull();
    expect(featurePullRequestBranch({ role: 'story' })).toBeNull();
    // The catch-up checks the Feature branch out too, but between two stories, whose next fetch names it as its target.
    expect(featurePullRequestBranch({ role: 'implement', pullRequest: { branch: 'feature/419-f5' } })).toBeNull();
    expect(featurePullRequestBranch({ role: 'pull-request' })).toBeNull();
    expect(featurePullRequestBranch(null)).toBeNull();
    expect(featurePullRequestBranch(undefined)).toBeNull();
  });
});
