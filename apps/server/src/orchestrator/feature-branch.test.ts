// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import { branchNameProblem } from '../workspace/target-branch.js';
import { FakeWorkItemGateway } from './fakes.js';
import {
  FEATURE_BRANCH_PHASES,
  FEATURE_BRANCH_TITLE_CHARS,
  blockedFeatureBranchMessage,
  featureBranchBlockedComment,
  featureBranchMissingComment,
  featureBranchName,
  featureBranchNote,
  FeatureBranches,
  hasFeatureBranch,
  jobFeatureBranch,
  missingFeatureBranchMessage,
  type FeatureBranchStore,
  type JobFeatureBranch,
  type RunBranch,
} from './feature-branch.js';
import { FEATURE_PHASES, type FeatureRunState } from './feature-runs.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso App';

const run = (over: Partial<RunBranch> = {}): RunBranch => ({ id: 'run-1', project: PROJECT, featureId: 670, featureTitle: 'Feature runs', repo: REPO, phase: 'implement', state: 'running', branch: 'feature/670-feature-runs', branchSeenAt: 5, ...over });
const story = { repo: REPO, workItemType: 'User Story' };
const feature = (over: Partial<JobFeatureBranch> = {}): JobFeatureBranch => ({ runId: 'run-1', project: PROJECT, featureId: 670, featureTitle: 'Feature runs', phase: 'implement', state: 'running', branch: 'feature/670-feature-runs', seen: true, stored: true, ...over });

describe('featureBranchName', () => {
  it('is feature/{id}-{title}, the title in lower case with hyphens between its words', () => {
    expect(featureBranchName(670, 'Feature runs')).toBe('feature/670-feature-runs');
    expect(featureBranchName(12, '  Export   to PDF  ')).toBe('feature/12-export-to-pdf');
  });

  it('drops what git refuses in a branch and apostrophes, and puts one hyphen for everything else between words', () => {
    expect(featureBranchName(7, "Don't lose the user's work: retry? [v2] ~ a^b * c\\d")).toBe('feature/7-dont-lose-the-users-work-retry-v2-ab-cd');
    expect(featureBranchName(7, 'Export (PDF/A), v1.2 -- & more…')).toBe('feature/7-export-pdf-a-v1-2-more');
    expect(featureBranchName(7, 'Tabs\tand\nnew lines\x7f stay out')).toBe('feature/7-tabsandnew-lines-stay-out');
    expect(featureBranchName(7, 'a..b.lock/@{x}')).toBe('feature/7-a-b-lock-x');
  });

  it('keeps letters and digits of any script, in lower case', () => {
    expect(featureBranchName(9, 'Über-Größe für Änderungen')).toBe('feature/9-über-größe-für-änderungen');
    expect(featureBranchName(9, '功能 分支 2')).toBe('feature/9-功能-分支-2');
  });

  it('cuts the title to a safe length, by characters, at the end of a word where it has one, and leaves no hyphen at the cut', () => {
    const long = featureBranchName(670, 'Feature runs: the factory takes a whole Feature from its tags on the Feature itself');

    // Fifty characters would end in "fro": the cut goes back to the word before.
    expect(long).toBe('feature/670-feature-runs-the-factory-takes-a-whole-feature');
    // A cut that falls between two words keeps the whole of the first, and loses the hyphen.
    expect(featureBranchName(1, `${'a'.repeat(50)} b`)).toBe(`feature/1-${'a'.repeat(50)}`);
    expect(featureBranchName(1, `${'a'.repeat(49)} bcd`)).toBe(`feature/1-${'a'.repeat(49)}`);
    // One word longer than the cut is cut where it is, by characters and not by UTF-16 units.
    expect(featureBranchName(1, 'a'.repeat(80))).toBe(`feature/1-${'a'.repeat(FEATURE_BRANCH_TITLE_CHARS)}`);
    expect([...featureBranchName(1, '𐐷'.repeat(80)).slice('feature/1-'.length)]).toHaveLength(FEATURE_BRANCH_TITLE_CHARS);
  });

  it('is feature/{id} for a title with no letter or digit', () => {
    expect(featureBranchName(31, '')).toBe('feature/31');
    expect(featureBranchName(31, ' ?? -- !! ')).toBe('feature/31');
  });

  it.each(['Feature runs', '.hidden.lock', '-dash', 'a/b//c/', '@', '@{now}', 'x..y', 'tab\there', '~^:?*[\\', '  ', 'ends with a dot.', 'Ünïcödé — “quoted”', "it's", '🚀 launch', 'a'.repeat(300)])(
    'is a name git takes, whatever the title: %j',
    (title) => {
      expect(branchNameProblem(featureBranchName(42, title))).toBeNull();
    },
  );
});

describe('hasFeatureBranch', () => {
  it('is true from implement on, and false for refine and plan', () => {
    expect(FEATURE_PHASES.filter(hasFeatureBranch)).toEqual(['implement', 'review', 'address', 'fix', 'release-notes']);
    expect(FEATURE_BRANCH_PHASES).toEqual(['implement', 'review', 'address', 'fix', 'release-notes']);
  });
});

describe('jobFeatureBranch', () => {
  it("gives a story or a bug of a run in implement the run's branch, and says whether the remote has had it", () => {
    expect(jobFeatureBranch(run(), story)).toEqual(feature());
    expect(jobFeatureBranch(run({ branchSeenAt: null }), { repo: REPO, workItemType: 'Bug' })).toEqual(feature({ seen: false }));
  });

  it.each(FEATURE_BRANCH_PHASES)('gives it in %s', (phase) => {
    expect(jobFeatureBranch(run({ phase }), story)).toMatchObject({ branch: 'feature/670-feature-runs', phase });
  });

  it.each(['running', 'waiting', 'stopped'] as FeatureRunState[])('gives it while the run is %s', (state) => {
    expect(jobFeatureBranch(run({ state }), story)).toMatchObject({ branch: 'feature/670-feature-runs', state });
  });

  it('gives the default branch (null) where the parent has no run, or its run is in refine or plan, or finished', () => {
    expect(jobFeatureBranch(undefined, story)).toBeNull();
    expect(jobFeatureBranch(run({ phase: 'refine', branch: null, branchSeenAt: null }), story)).toBeNull();
    expect(jobFeatureBranch(run({ phase: 'plan', branch: null, branchSeenAt: null }), story)).toBeNull();
    expect(jobFeatureBranch(run({ phase: 'review', state: 'finished' }), story)).toBeNull();
  });

  it("gives the default branch to a work item that is not one of the run's: neither a story nor a bug", () => {
    expect(jobFeatureBranch(run(), { repo: REPO, workItemType: 'Task' })).toBeNull();
    expect(jobFeatureBranch(run(), { repo: REPO, workItemType: 'Plan' })).toBeNull();
    expect(jobFeatureBranch(run(), { repo: REPO, workItemType: 'product backlog item' })).not.toBeNull();
  });

  it("gives the default branch to a job in another repo than the run's, and takes two spellings of the run's repo as one", () => {
    expect(jobFeatureBranch(run(), { repo: 'Contoso Web', workItemType: 'User Story' })).toBeNull();
    expect(jobFeatureBranch(run(), { repo: ' contoso app ', workItemType: 'User Story' })).not.toBeNull();
  });

  it("works the name out from the Feature's ID and title for a run with none on record, and says it is not stored", () => {
    expect(jobFeatureBranch(run({ branch: null, branchSeenAt: null }), story)).toEqual(feature({ seen: false, stored: false }));
  });
});

describe('what is said of a Feature branch', () => {
  it("ends the job's comment with the branch, the Feature and the default branch", () => {
    expect(featureBranchNote('feature/670-feature-runs', 670, 'main')).toBe('This job worked from the branch `feature/670-feature-runs`, the Feature branch of Feature #670, in place of the default branch `main`.');
  });

  it('fails a job on a missing Feature branch naming the Feature and the branch, that nothing falls back, and how to carry on', () => {
    expect(missingFeatureBranchMessage(feature({ featureTitle: 'Export *fast*' }))).toBe(
      [
        'the Feature branch `feature/670-feature-runs` of Feature #670 (Export \\*fast\\*) is not in the remote any more; it may have been deleted.',
        "The Feature's run is stopped: the factory does not fall back to the default branch, and does not make the branch again, because the stories merged into it would be missing.",
        'Restore the branch in Azure Repos, or push a branch of that name, then add the `factory:implement` tag to the Feature again.',
      ].join(' '),
    );
    expect(missingFeatureBranchMessage(feature({ phase: 'review' }))).toContain('add the `factory:review` tag to the Feature again');
  });

  it('tells the Feature which job found the branch missing, as a phase that failed', () => {
    const comment = featureBranchMissingComment('Sigil Factory', feature(), { workItemId: 675, stage: 'implement' });

    expect(comment).toContain('Sigil Factory could not finish the **implement** stage.');
    expect(comment).toContain('The implement job on #675 could not start: the Feature branch `feature/670-feature-runs` of Feature #670 (Feature runs) is not in the remote any more');
    expect(comment).toContain('Re-add the `factory:implement` tag to retry.');
  });

  it('fails a job whose Feature branch another branch is in the way of, naming both, and what a person does (review B3)', () => {
    expect(blockedFeatureBranchMessage(feature(), 'feature')).toBe(
      [
        'the Feature branch `feature/670-feature-runs` of Feature #670 (Feature runs) cannot be made, because the branch `feature` is in the way: git cannot have a branch and a folder of branches of one name.',
        "The Feature's run is stopped.",
        'Rename or delete `feature` in Azure Repos, then add the `factory:implement` tag to the Feature again.',
      ].join(' '),
    );
    expect(featureBranchBlockedComment('Sigil Factory', feature(), 'feature', { workItemId: 675, stage: 'implement' })).toContain('The implement job on #675 could not start: the Feature branch');
  });
});

describe('FeatureBranches', () => {
  /** The runs kept in memory, as `FeatureRunRepository` keeps them. */
  class Runs implements FeatureBranchStore {
    readonly rows = new Map<string, RunBranch>();
    readonly calls: string[] = [];
    failState = false;

    add(row: RunBranch): RunBranch {
      this.rows.set(row.id, row);
      return row;
    }

    async find(project: string, featureId: number): Promise<RunBranch | undefined> {
      return [...this.rows.values()].find((row) => row.project === project && row.featureId === featureId);
    }

    async ensureBranch(id: string, branch: string): Promise<string> {
      this.calls.push(`ensureBranch ${branch}`);
      const row = this.rows.get(id)!;
      row.branch ??= branch;
      return row.branch;
    }

    async markBranchSeen(id: string): Promise<void> {
      this.calls.push('markBranchSeen');
      this.rows.get(id)!.branchSeenAt ??= 9;
    }

    async setState(id: string, state: FeatureRunState): Promise<void> {
      if (this.failState) {
        throw new Error('the database is locked');
      }
      this.calls.push(`setState ${state}`);
      this.rows.get(id)!.state = state;
    }
  }

  const world = () => {
    const runs = new Runs();
    const gateway = new FakeWorkItemGateway();
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger('info', { write: (line: string) => lines.push(JSON.parse(line) as Record<string, unknown>) });
    return { runs, gateway, lines, branches: new FeatureBranches(runs, gateway, logger) };
  };
  const job = { project: PROJECT, repo: REPO };

  describe('forJob', () => {
    it('asks nothing for a work item with no parent', async () => {
      const { runs, branches } = world();
      runs.add(run());

      expect(await branches.forJob(job, { type: 'User Story' }, null)).toBeNull();
    });

    it("gives the branch of the parent Feature's run, and null for a parent with no run", async () => {
      const { runs, branches } = world();
      runs.add(run());

      expect(await branches.forJob(job, { type: 'User Story' }, 670)).toEqual(feature());
      expect(await branches.forJob(job, { type: 'User Story' }, 671)).toBeNull();
      expect(await branches.forJob({ project: 'Another', repo: REPO }, { type: 'User Story' }, 670)).toBeNull();
      expect(runs.calls).toEqual([]);
    });

    it('stores a name it worked out, and gives the name the run then has', async () => {
      const { runs, branches } = world();
      const row = runs.add(run({ branch: null, branchSeenAt: null }));

      expect(await branches.forJob(job, { type: 'Bug' }, 670)).toEqual(feature({ seen: false }));
      expect(row.branch).toBe('feature/670-feature-runs');
      expect(runs.calls).toEqual(['ensureBranch feature/670-feature-runs']);
    });

    it('takes the name another job stored first', async () => {
      const { runs, branches } = world();
      runs.add(run({ branch: null, branchSeenAt: null }));
      runs.ensureBranch = async () => 'feature/670-as-first-stored';

      expect(await branches.forJob(job, { type: 'User Story' }, 670)).toMatchObject({ branch: 'feature/670-as-first-stored', stored: true });
    });
  });

  describe('seen', () => {
    it('records the first time the remote has the branch, and nothing after that', async () => {
      const { runs, branches } = world();
      const row = runs.add(run({ branchSeenAt: null }));

      await branches.seen(feature({ seen: false }));
      await branches.seen(feature({ seen: true }));

      expect(row.branchSeenAt).toBe(9);
      expect(runs.calls).toEqual(['markBranchSeen']);
    });
  });

  describe('missing', () => {
    const at = { workItemId: 675, stage: 'implement' };

    it('stops the run, tags the Feature as failed and tells it which branch is gone', async () => {
      const { runs, gateway, lines, branches } = world();
      const row = runs.add(run());
      gateway.add({ project: PROJECT, id: 670, title: 'Feature runs', type: 'Feature', tags: ['mvp', 'factory:implementing'], description: '' });

      await branches.missing(feature(), at, 'Sigil Factory');

      expect(row.state).toBe('stopped');
      expect((await gateway.getWorkItem(PROJECT, 670)).tags).toEqual(['mvp', 'factory:failed']);
      expect(gateway.comments.filter((comment) => comment.id === 670).map((comment) => comment.markdown)).toEqual([featureBranchMissingComment('Sigil Factory', feature(), at)]);
      expect(lines.at(-1)).toMatchObject({ level: 50, runId: 'run-1', branch: 'feature/670-feature-runs', msg: "the Feature branch is not in the remote any more; the Feature's run is stopped" });
    });

    it('leaves a run that is stopped already as it is: no second comment', async () => {
      const { runs, gateway, branches } = world();
      runs.add(run({ state: 'stopped' }));
      gateway.add({ project: PROJECT, id: 670, title: 'Feature runs', type: 'Feature', tags: ['factory:failed'], description: '' });

      await branches.missing(feature({ state: 'stopped' }), at, 'Sigil Factory');

      expect(runs.calls).toEqual([]);
      expect(gateway.comments).toEqual([]);
    });

    it('never throws: what could not be done is logged, and the job fails with its own account', async () => {
      const { runs, gateway, lines, branches } = world();
      runs.add(run());
      runs.failState = true;

      await expect(branches.missing(feature(), at, 'Sigil Factory')).resolves.toBeUndefined();

      expect(gateway.comments).toEqual([]);
      expect(lines.at(-1)).toMatchObject({ level: 50, msg: 'could not mark the Feature run as stopped for want of its branch' });
    });
  });

  describe('blocked (review B3)', () => {
    const at = { workItemId: 675, stage: 'implement' };

    it('stops the run once, tags the Feature as failed and names the branch in the way', async () => {
      const { runs, gateway, lines, branches } = world();
      const row = runs.add(run());
      gateway.add({ project: PROJECT, id: 670, title: 'Feature runs', type: 'Feature', tags: ['factory:implementing'], description: '' });

      await branches.blocked(feature(), 'feature', at, 'Sigil Factory');
      await branches.blocked(feature({ state: 'stopped' }), 'feature', at, 'Sigil Factory');

      expect(row.state).toBe('stopped');
      expect((await gateway.getWorkItem(PROJECT, 670)).tags).toEqual(['factory:failed']);
      expect(gateway.comments.map((comment) => comment.markdown)).toEqual([featureBranchBlockedComment('Sigil Factory', feature(), 'feature', at)]);
      expect(lines.at(-1)).toMatchObject({ level: 50, msg: "the Feature branch cannot be made, because another branch is in the way; the Feature's run is stopped" });
    });
  });
});
