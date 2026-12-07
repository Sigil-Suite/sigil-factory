// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { FEATURE_BRANCH_PHASES, featureBranchName, hasFeatureBranch } from '../orchestrator/feature-branch.js';
import type { ApprovedFeaturePlan } from '../orchestrator/feature-plan.js';
import type { ParkedStory } from '../orchestrator/feature-stuck.js';
import type { FeaturePhase, FeaturePhaseJob, FeatureRunChild, FeatureRunState } from '../orchestrator/feature-runs.js';
import type { Db } from './client.js';
import { featureRuns, type FeatureRunRow } from './schema.js';

/** A phase of a Feature's run as it is accepted: what the run's record is written from. */
export interface FeatureRunStart {
  project: string;
  featureId: number;
  featureTitle: string;
  repo: string;
  phase: FeaturePhase;
  state: FeatureRunState;
  /** Who asked for the phase. For a Feature's first phase, they started the run. */
  startedBy: string;
  /** The Feature's child stories and bugs as just read. */
  children: FeatureRunChild[];
}

/**
 * The factory's record of its Feature runs: one row for each Feature (`feature_runs`). Every
 * read and write of a run goes through this class. Rows are never removed: the retention
 * policy does not know the table.
 */
export class FeatureRunRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /** The run of a Feature, when it has one. */
  async find(project: string, featureId: number): Promise<FeatureRunRow | undefined> {
    const [row] = await this.db
      .select()
      .from(featureRuns)
      .where(and(eq(featureRuns.project, project), eq(featureRuns.featureId, featureId)));
    return row;
  }

  async get(id: string): Promise<FeatureRunRow | undefined> {
    const [row] = await this.db.select().from(featureRuns).where(eq(featureRuns.id, id));
    return row;
  }

  /** The runs with these IDs, in no order: the jobs list names the run each job is part of. */
  async byIds(ids: readonly string[]): Promise<FeatureRunRow[]> {
    return ids.length === 0 ? [] : this.db.select().from(featureRuns).where(inArray(featureRuns.id, [...ids]));
  }

  /**
   * Records a phase that was accepted for a Feature: creates the Feature's run, or continues
   * the one it has, in one statement, so that two starts at once leave one run. A run that is
   * continued keeps its ID, when it was created and who started it; its phase, its state, its
   * repo and its children are as given, read now, and the phase has queued no job yet. It keeps
   * its approved Plan, except when the phase is plan. A run that reaches implement or a later
   * phase is given its Feature branch's name, from the Feature's title as it is now
   * (`featureBranchName`), and keeps the name it has from then on. A run that was finished (its
   * pull request completed) is started afresh: the remote is taken not to have its branch, and it
   * has no pull request, no State recorded for it and no rounds; its Plan and its stories' records
   * are kept, so what was merged is not built again.
   */
  async start(start: FeatureRunStart): Promise<FeatureRunRow> {
    const at = this.now();
    const branch = hasFeatureBranch(start.phase) ? featureBranchName(start.featureId, start.featureTitle) : null;
    // Plan started anew takes back the Plan approved before it: implement builds only by the Plan approved after it.
    const read = {
      featureTitle: start.featureTitle,
      repo: start.repo,
      phase: start.phase,
      state: start.state,
      phaseStartedBy: start.startedBy,
      phaseStartedAt: at,
      children: start.children,
      childrenReadAt: at,
      phaseJobs: [],
      updatedAt: at,
      // So does what the run noted against that Plan: the stories added after it, and that it was taken back.
      ...(start.phase === 'plan' ? { approvedPlan: null, appendedStories: [], planWithdrawnAt: null } : {}),
    };
    // A run finished once (its pull request completed, its Feature branch deleted) starts afresh: the branch is made again from the default branch, which holds what was merged, and a new pull request is opened.
    const finished = sql`${featureRuns.state} = 'finished'`;
    const afresh = {
      branchSeenAt: sql`case when ${finished} then null else ${featureRuns.branchSeenAt} end`,
      pullRequestId: sql`case when ${finished} then null else ${featureRuns.pullRequestId} end`,
      pullRequestUrl: sql`case when ${finished} then null else ${featureRuns.pullRequestUrl} end`,
      resolvedState: sql`case when ${finished} then null else ${featureRuns.resolvedState} end`,
      autoRounds: sql`case when ${finished} then 0 else ${featureRuns.autoRounds} end`,
      caughtUpTo: sql`case when ${finished} then null else ${featureRuns.caughtUpTo} end`,
      catchUpJobId: sql`case when ${finished} then null else ${featureRuns.catchUpJobId} end`,
    };
    const [row] = await this.db
      .insert(featureRuns)
      .values({ id: randomUUID(), project: start.project, featureId: start.featureId, startedBy: start.startedBy, createdAt: at, branch, ...read })
      .onConflictDoUpdate({ target: [featureRuns.project, featureRuns.featureId], set: { ...read, branch: sql`coalesce(${featureRuns.branch}, ${branch})`, ...afresh } })
      .returning();
    return row!;
  }

  /**
   * Records the Feature's Plan as approved, which implement builds by, if the run still waits for
   * that: in plan, or in implement once the Plan was taken back from Approved (`withdrawPlan`).
   * False when it does not, and nothing was recorded.
   */
  async approvePlan(id: string, plan: ApprovedFeaturePlan): Promise<boolean> {
    const set = await this.db
      .update(featureRuns)
      .set({ approvedPlan: plan, planWithdrawnAt: null, updatedAt: this.now() })
      .where(
        and(
          eq(featureRuns.id, id),
          eq(featureRuns.state, 'waiting'),
          or(eq(featureRuns.phase, 'plan'), and(eq(featureRuns.phase, 'implement'), isNotNull(featureRuns.planWithdrawnAt))),
        ),
      )
      .returning({ id: featureRuns.id });
    return set.length > 0;
  }

  /** Records that the run found its approved Plan taken back from Approved, during implement, unless it is on record already. False when nothing changed. */
  async withdrawPlan(id: string): Promise<boolean> {
    const at = this.now();
    const set = await this.db
      .update(featureRuns)
      .set({ planWithdrawnAt: at, updatedAt: at })
      .where(and(eq(featureRuns.id, id), eq(featureRuns.phase, 'implement'), isNull(featureRuns.planWithdrawnAt)))
      .returning({ id: featureRuns.id });
    return set.length > 0;
  }

  /** The runs whose Feature branch is in use: in implement or a later phase, and not finished. The factory's poll looks at their children. */
  async withFeatureBranch(): Promise<FeatureRunRow[]> {
    return this.db
      .select()
      .from(featureRuns)
      .where(and(inArray(featureRuns.phase, [...FEATURE_BRANCH_PHASES]), ne(featureRuns.state, 'finished')));
  }

  /**
   * Records that the run has a bug triaged, if it had not: one statement, so that of two that find
   * the bug at once only one queues its triage. False when the bug was on record already.
   */
  async claimTriage(id: string, bugId: number): Promise<boolean> {
    return this.addTo('triagedBugs', id, bugId);
  }

  /** The run in the project that had this bug triaged, when one did: a bug's triage is told to its Feature's owner. */
  async triagedBug(project: string, bugId: number): Promise<FeatureRunRow | undefined> {
    const [row] = await this.db
      .select()
      .from(featureRuns)
      .where(and(eq(featureRuns.project, project), sql`exists (select 1 from json_each(${featureRuns.triagedBugs}) where value = ${bugId})`));
    return row;
  }

  /** Takes a bug off the record of those triaged, when its triage could not be queued, so that it is tried again. */
  async releaseTriage(id: string, bugId: number): Promise<void> {
    await this.db
      .update(featureRuns)
      .set({ triagedBugs: sql`(select json_group_array(value) from json_each(${featureRuns.triagedBugs}) where value <> ${bugId})`, updatedAt: this.now() })
      .where(eq(featureRuns.id, id));
  }

  /** Records a story added to the Feature after its Plan was approved, at the end of the Build order, if it is not on record: false when it was, and the Feature has been told. */
  async appendStory(id: string, storyId: number): Promise<boolean> {
    return this.addTo('appendedStories', id, storyId);
  }

  /** Adds a work item ID at the end of one of the run's lists of IDs, unless it is there: false when it was. */
  private async addTo(list: 'triagedBugs' | 'appendedStories', id: string, value: number): Promise<boolean> {
    const column = featureRuns[list];
    const set = await this.db
      .update(featureRuns)
      .set({ [list]: sql`json_insert(${column}, '$[#]', ${value})`, updatedAt: this.now() })
      .where(and(eq(featureRuns.id, id), sql`not exists (select 1 from json_each(${column}) where value = ${value})`))
      .returning({ id: featureRuns.id });
    return set.length > 0;
  }

  /** The runs in a phase and a state: implement's running runs, which the factory resumes when it starts. */
  async inPhase(phase: FeaturePhase, state: FeatureRunState): Promise<FeatureRunRow[]> {
    return this.db
      .select()
      .from(featureRuns)
      .where(and(eq(featureRuns.phase, phase), eq(featureRuns.state, state)));
  }

  /** Records the Feature's children as just read again, during a phase: implement reads them between stories. */
  async recordChildren(id: string, children: FeatureRunChild[]): Promise<void> {
    const at = this.now();
    await this.db.update(featureRuns).set({ children, childrenReadAt: at, updatedAt: at }).where(eq(featureRuns.id, id));
  }

  /** Moves a run to a state. */
  async setState(id: string, state: FeatureRunState): Promise<void> {
    await this.db.update(featureRuns).set({ state, updatedAt: this.now() }).where(eq(featureRuns.id, id));
  }

  /** Records the jobs the run's phase queued, once all of them are queued: the phase is over when each has ended. */
  async setPhaseJobs(id: string, jobs: FeaturePhaseJob[]): Promise<void> {
    await this.db.update(featureRuns).set({ phaseJobs: jobs, updatedAt: this.now() }).where(eq(featureRuns.id, id));
  }

  /**
   * Ends the phase a run is in, moving the run to `state`, if the run is still running that
   * phase: one statement, so that of two jobs that end at once only one ends the phase, and
   * says what it came to. False when the run was not running the phase any more.
   */
  async endPhase(id: string, phase: FeaturePhase, state: Exclude<FeatureRunState, 'running'>): Promise<boolean> {
    const ended = await this.db
      .update(featureRuns)
      .set({ state, updatedAt: this.now() })
      .where(and(eq(featureRuns.id, id), eq(featureRuns.phase, phase), eq(featureRuns.state, 'running')))
      .returning({ id: featureRuns.id });
    return ended.length > 0;
  }

  /**
   * Stores the Feature branch's name for a run that has none, and gives back the name the run
   * has: its own when it had one, or another job stored one first. For a run that reached
   * implement by another way than `start`.
   */
  async ensureBranch(id: string, branch: string): Promise<string> {
    const [row] = await this.db
      .update(featureRuns)
      .set({ branch: sql`coalesce(${featureRuns.branch}, ${branch})` })
      .where(eq(featureRuns.id, id))
      .returning({ branch: featureRuns.branch });
    return row?.branch ?? branch;
  }

  /**
   * Moves a run from one phase to another, running, if it is still in `from` in one of the
   * states given: one statement, so that of two moves at once only one is made. The new phase
   * has queued no job yet. False when the run was not there, and nothing moved. Implement moves
   * to review once every story is merged, and review back to implement for a bug set to Active
   * (`orchestrator/feature-reviewer.ts`).
   */
  async enterPhase(id: string, from: { phase: FeaturePhase; states: readonly FeatureRunState[] }, to: FeaturePhase): Promise<boolean> {
    const at = this.now();
    const moved = await this.db
      .update(featureRuns)
      .set({ phase: to, state: 'running', phaseStartedAt: at, phaseJobs: [], updatedAt: at })
      .where(and(eq(featureRuns.id, id), eq(featureRuns.phase, from.phase), inArray(featureRuns.state, [...from.states])))
      .returning({ id: featureRuns.id });
    return moved.length > 0;
  }

  /** Records the Feature's pull request into the default branch, once it is open. */
  async recordPullRequest(id: string, pullRequest: { id: number; url: string }): Promise<void> {
    await this.db.update(featureRuns).set({ pullRequestId: pullRequest.id, pullRequestUrl: pullRequest.url, updatedAt: this.now() }).where(eq(featureRuns.id, id));
  }

  /** Sets how many fix and address rounds `factory:auto` has started on the Feature's pull request since its last review was asked for. */
  async setAutoRounds(id: string, rounds: number): Promise<void> {
    await this.db.update(featureRuns).set({ autoRounds: rounds, updatedAt: this.now() }).where(eq(featureRuns.id, id));
  }

  /** Records the State the Feature was set to as its pull request opened; null when it kept its State. */
  async recordResolvedState(id: string, state: string | null): Promise<void> {
    await this.db.update(featureRuns).set({ resolvedState: state, updatedAt: this.now() }).where(eq(featureRuns.id, id));
  }

  /** The run whose pull request into the default branch is this one. */
  async byPullRequest(project: string, repo: string, pullRequestId: number): Promise<FeatureRunRow | undefined> {
    const [row] = await this.db
      .select()
      .from(featureRuns)
      .where(and(eq(featureRuns.project, project), eq(featureRuns.repo, repo), eq(featureRuns.pullRequestId, pullRequestId)));
    return row;
  }

  /** Records that the remote has the run's Feature branch, created by the factory or found there. Only the first time is kept. */
  async markBranchSeen(id: string): Promise<void> {
    await this.db
      .update(featureRuns)
      .set({ branchSeenAt: this.now() })
      .where(and(eq(featureRuns.id, id), isNull(featureRuns.branchSeenAt)));
  }

  /** Notes the default branch's commit as caught up to, with no job (`decideCatchUp`). */
  async recordCaughtUp(id: string, commit: string): Promise<void> {
    await this.db.update(featureRuns).set({ caughtUpTo: commit, updatedAt: this.now() }).where(eq(featureRuns.id, id));
  }

  /**
   * Claims the run's catch-up for a job not yet created, at the default branch's `commit`: false
   * when another caller holds one already. The commit is noted at once, so that a catch-up that
   * fails is not queued again until the default branch moves.
   */
  async claimCatchUp(id: string, jobId: string, commit: string): Promise<boolean> {
    const claimed = await this.db
      .update(featureRuns)
      .set({ caughtUpTo: commit, catchUpJobId: jobId, updatedAt: this.now() })
      .where(and(eq(featureRuns.id, id), isNull(featureRuns.catchUpJobId)))
      .returning({ id: featureRuns.id });
    return claimed.length > 0;
  }

  /** Lets go of the run's catch-up job once it has ended (or was never created): true when this caller let it go. */
  async endCatchUp(id: string, jobId: string): Promise<boolean> {
    const ended = await this.db
      .update(featureRuns)
      .set({ catchUpJobId: null, updatedAt: this.now() })
      .where(and(eq(featureRuns.id, id), eq(featureRuns.catchUpJobId, jobId)))
      .returning({ id: featureRuns.id });
    return ended.length > 0;
  }

  /** Adds stories to the run's parked ones (`feature_runs.parked`), leaving out any parked already, and gives back the list as it is now. */
  async park(id: string, stories: readonly ParkedStory[]): Promise<ParkedStory[]> {
    const run = await this.get(id);
    const parked = [...(run?.parked ?? [])];
    for (const story of stories) {
      if (!parked.some((each) => each.storyId === story.storyId)) {
        parked.push(story);
      }
    }
    await this.db.update(featureRuns).set({ parked, updatedAt: this.now() }).where(eq(featureRuns.id, id));
    return parked;
  }

  /** Empties the run's parked stories, so that they are built again, and gives back the ones that were. */
  async unpark(id: string): Promise<ParkedStory[]> {
    const run = await this.get(id);
    await this.db.update(featureRuns).set({ parked: [], updatedAt: this.now() }).where(eq(featureRuns.id, id));
    return run?.parked ?? [];
  }
}
