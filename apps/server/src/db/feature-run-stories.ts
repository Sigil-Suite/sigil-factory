// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull, lt, ne, notInArray, or } from 'drizzle-orm';
import { NEW_STORY, type StoryFinding, type StoryProgress, type StoryStep, type StuckReason } from '../orchestrator/feature-implement.js';
import type { StoryRetries } from '../orchestrator/feature-stuck.js';
import type { Db } from './client.js';
import { featureRuns, featureRunStories, type FeatureRunStoryRow } from './schema.js';

/** What a story's record can be changed by, besides its step and job. */
export interface StoryRecordPatch {
  rounds?: number;
  plan?: string | null;
  planModel?: string | null;
  pullRequestId?: number | null;
  reviewedCommit?: string | null;
  verification?: 'passed' | 'none' | null;
  criteriaMet?: boolean | null;
  highFindings?: number;
  lowerFindings?: StoryFinding[];
  stuck?: StuckReason | null;
  retries?: StoryRetries;
  planRejection?: string | null;
  mergedAt?: number | null;
  mergedCommit?: string | null;
  resolvedState?: string | null;
}

/** A story's record as the decisions read it (`StoryProgress`). */
export const progressOf = (row: FeatureRunStoryRow): StoryProgress => ({
  step: row.step,
  rounds: row.rounds,
  pullRequestId: row.pullRequestId,
  reviewedCommit: row.reviewedCommit,
  verification: row.verification,
  criteriaMet: row.criteriaMet,
  highFindings: row.highFindings,
});

/**
 * The stories a Feature run's implement has started (`feature_run_stories`): where each stands,
 * the job it waits on and what its jobs reported. Every read and write of one goes through this
 * class. The loop of implement is driven from these rows, so that a restart resumes from them.
 */
export class FeatureRunStoryRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /** The run's stories, in the order they were started. */
  async forRun(runId: string): Promise<FeatureRunStoryRow[]> {
    return this.db.select().from(featureRunStories).where(eq(featureRunStories.runId, runId)).orderBy(asc(featureRunStories.startedAt), asc(featureRunStories.position));
  }

  async get(id: string): Promise<FeatureRunStoryRow | undefined> {
    const [row] = await this.db.select().from(featureRunStories).where(eq(featureRunStories.id, id));
    return row;
  }

  /** Whether a run that is building implement has the story in hand, not yet merged nor dropped: the run alone queues its jobs then. */
  async building(project: string, storyId: number): Promise<boolean> {
    const [row] = await this.db
      .select({ id: featureRunStories.id })
      .from(featureRunStories)
      .innerJoin(featureRuns, eq(featureRuns.id, featureRunStories.runId))
      .where(and(eq(featureRunStories.project, project), eq(featureRunStories.storyId, storyId), notInArray(featureRunStories.step, ['merged', 'dropped']), eq(featureRuns.phase, 'implement'), eq(featureRuns.state, 'running')))
      .limit(1);
    return row !== undefined;
  }

  /** The story that waits on a job, when one does. */
  async byJob(jobId: string): Promise<FeatureRunStoryRow | undefined> {
    const [row] = await this.db.select().from(featureRunStories).where(eq(featureRunStories.jobId, jobId));
    return row;
  }

  /** Starts a story of the run at its plan, with nothing done. A story the run has a record of already keeps it, as it stands. */
  async begin(start: { runId: string; project: string; storyId: number; position: number }): Promise<FeatureRunStoryRow> {
    const at = this.now();
    const fresh = {
      position: start.position,
      step: NEW_STORY.step,
      jobId: null,
      rounds: 0,
      plan: null,
      planModel: null,
      pullRequestId: null,
      reviewedCommit: null,
      verification: null,
      criteriaMet: null,
      highFindings: 0,
      lowerFindings: [],
      stuck: null,
      retries: {},
      planRejection: null,
      mergedAt: null,
      mergedCommit: null,
      resolvedState: null,
      mergingAt: null,
      startedAt: at,
      updatedAt: at,
    };
    const [row] = await this.db
      .insert(featureRunStories)
      .values({ id: randomUUID(), runId: start.runId, project: start.project, storyId: start.storyId, ...fresh })
      .onConflictDoNothing({ target: [featureRunStories.runId, featureRunStories.storyId] })
      .returning();
    return row ?? (await this.find(start.runId, start.storyId))!;
  }

  async find(runId: string, storyId: number): Promise<FeatureRunStoryRow | undefined> {
    const [row] = await this.db
      .select()
      .from(featureRunStories)
      .where(and(eq(featureRunStories.runId, runId), eq(featureRunStories.storyId, storyId)));
    return row;
  }

  /** Moves the story to a step, waiting on `jobId` (null for none), with whatever else the patch sets. */
  async moveTo(id: string, step: StoryStep, jobId: string | null, patch: StoryRecordPatch = {}): Promise<FeatureRunStoryRow> {
    const [row] = await this.db
      .update(featureRunStories)
      .set({ ...patch, step, jobId, updatedAt: this.now() })
      .where(eq(featureRunStories.id, id))
      .returning();
    return row!;
  }

  /** Changes what the record holds, leaving its step and job. */
  async record(id: string, patch: StoryRecordPatch): Promise<FeatureRunStoryRow> {
    const [row] = await this.db
      .update(featureRunStories)
      .set({ ...patch, updatedAt: this.now() })
      .where(eq(featureRunStories.id, id))
      .returning();
    return row!;
  }

  /**
   * Moves the story to a step and has it wait on `jobId`, if it waits on no job now: one
   * statement, so that of two callers that would queue the story's next job (two processes, or a
   * restart) only one does. The caller creates the job with that ID after: a story that waits on
   * a job that was never created (the process died in between) has its step queued again, as a
   * job whose end was lost is. Undefined when the story was waiting on a job already.
   */
  async claimStep(id: string, step: StoryStep, jobId: string, patch: StoryRecordPatch = {}): Promise<FeatureRunStoryRow | undefined> {
    const [row] = await this.db
      .update(featureRunStories)
      .set({ ...patch, step, jobId, updatedAt: this.now() })
      .where(and(eq(featureRunStories.id, id), isNull(featureRunStories.jobId), ne(featureRunStories.step, 'merged')))
      .returning();
    return row;
  }

  /**
   * Claims the story's merge for this process: the story is at merge, waits on no job, and no
   * other process claimed its merge since `staleBefore` (an older claim is a process that died
   * part-way, and is taken over). One statement, so that of two callers only one completes the
   * pull request and records it merged. Undefined when it could not be claimed.
   */
  async claimMerge(id: string, at: number, staleBefore: number): Promise<FeatureRunStoryRow | undefined> {
    const [row] = await this.db
      .update(featureRunStories)
      .set({ mergingAt: at, updatedAt: at })
      .where(and(eq(featureRunStories.id, id), eq(featureRunStories.step, 'merge'), isNull(featureRunStories.jobId), or(isNull(featureRunStories.mergingAt), lt(featureRunStories.mergingAt, staleBefore))))
      .returning();
    return row;
  }

  /** Lets go of the story's merge, claimed by `claimMerge`, when it did not end merged. */
  async releaseMerge(id: string): Promise<void> {
    await this.db.update(featureRunStories).set({ mergingAt: null, updatedAt: this.now() }).where(eq(featureRunStories.id, id));
  }

  /**
   * Records the story merged, if it is still at merge: one statement, and the merge's claim is let
   * go with it. Undefined when it was not at merge any more (recorded merged already).
   */
  async markMerged(id: string, patch: StoryRecordPatch): Promise<FeatureRunStoryRow | undefined> {
    const [row] = await this.db
      .update(featureRunStories)
      .set({ ...patch, step: 'merged', jobId: null, mergingAt: null, updatedAt: this.now() })
      .where(and(eq(featureRunStories.id, id), eq(featureRunStories.step, 'merge')))
      .returning();
    return row;
  }

  /**
   * Takes the end of the job the story waits on, once: the story stops waiting on it, in one
   * statement, so that of two callers told of the same end (the worker, and the repair after a
   * restart) only one goes on. Undefined when the story was not waiting on that job any more.
   */
  async takeJob(id: string, jobId: string): Promise<FeatureRunStoryRow | undefined> {
    const [row] = await this.db
      .update(featureRunStories)
      .set({ jobId: null, updatedAt: this.now() })
      .where(and(eq(featureRunStories.id, id), eq(featureRunStories.jobId, jobId)))
      .returning();
    return row;
  }
}
