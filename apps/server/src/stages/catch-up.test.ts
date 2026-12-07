// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { catchUpCommitMessage, catchUpNothingLead, catchUpPushedLead, catchUpResolvedLead, catchUpTask } from './catch-up.js';
import type { MergeDone } from './merge.js';

const BRANCH = 'feature/70-export';
const clean: MergeDone = { state: 'clean', targetBranch: 'main', files: [] };
const conflicts: MergeDone = { state: 'conflicts', targetBranch: 'main', files: ['Cargo.lock', 'src/lib.rs'] };
const upToDate: MergeDone = { state: 'up-to-date', targetBranch: 'main', files: [] };

describe('catch-up wording', () => {
  it('says a clean merge was pushed to the Feature branch with no agent, and why', () => {
    expect(catchUpPushedLead(clean, BRANCH, 'Verification passed.')).toBe(
      'Merged `main` into the Feature branch `feature/70-export`, with no conflicts, so that the stories still to build start from what was merged into it since the Feature branch was made. Pushed the merge to the Feature branch; no agent was run. Verification passed.',
    );
  });

  it('says a Feature branch that already held the default branch was left as it was', () => {
    expect(catchUpNothingLead(upToDate, BRANCH)).toBe('The Feature branch `feature/70-export` already held `main`, so nothing was merged. Nothing was pushed and no agent was run.');
  });

  it("names the files whose conflicts the agent resolved, before the agent's account", () => {
    expect(catchUpResolvedLead(conflicts, BRANCH, 'Verification passed.')).toBe(
      "Merged `main` into the Feature branch `feature/70-export`, so that the stories still to build start from what was merged into it since the Feature branch was made, resolving the conflicts in `Cargo.lock`, `src/lib.rs`: the agent's account of each is below. Pushed the merge to the Feature branch. Verification passed.",
    );
  });

  it('writes a merge commit that names the Feature and how the merge went', () => {
    expect(catchUpCommitMessage({ id: 70, title: 'Export' }, clean, 'Sigil Factory')).toBe(
      'Merge main into the Feature branch of: Export\n\nFeature #70. Brought the Feature branch up to date with main between two stories, with no conflicts. By Sigil Factory.',
    );
    expect(catchUpCommitMessage({ id: 70, title: 'Export' }, { ...conflicts, files: ['Cargo.lock'] }, 'Sigil Factory')).toContain('with the conflicts in 1 file resolved');
    expect(catchUpCommitMessage({ id: 70, title: 'Export' }, conflicts, 'Sigil Factory')).toContain('with the conflicts in 2 files resolved');
  });

  it('gives the agent the files in conflict in a block of their own, and asks it to change nothing else', () => {
    const task = catchUpTask(conflicts, BRANCH);
    expect(task).toContain('The branch checked out here, `feature/70-export`, is the Feature branch');
    expect(task).toContain('merging `origin/main` into it');
    expect(task).toMatch(/<conflicted_files[^>]*>\nCargo\.lock\nsrc\/lib\.rs\n<\/conflicted_files/);
    expect(task).toContain('change nothing else');
  });

  it('gives the agent nothing for a merge without conflicts, which runs no agent', () => {
    expect(catchUpTask(clean, BRANCH)).toBe('');
    expect(catchUpTask(undefined, BRANCH)).toBe('');
  });
});
