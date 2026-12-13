// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { WarmUp } from '@sigil-factory/shared';
import { blob, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { StoryFinding, StoryStep, StuckReason } from '../orchestrator/feature-implement.js';
import type { ApprovedFeaturePlan } from '../orchestrator/feature-plan.js';
import type { ParkedStory, StoryRetries } from '../orchestrator/feature-stuck.js';
import type { FeaturePhase, FeaturePhaseJob, FeatureProposalStatus, FeatureRunChild, FeatureRunState } from '../orchestrator/feature-runs.js';

/** What a running job waits for while it takes no place among the jobs running at once (`jobs.waiting_for`): its pull request's pipeline run of the commit it reviewed. */
export interface JobWaitingFor {
  kind: 'pipeline';
  /** The run waited for, by its display number such as `20261123.4`; null while the run of the commit reviewed has not appeared yet. */
  run: string | null;
  /** When the wait ends at the latest, whatever the run is doing, in Unix milliseconds. */
  until: number;
}

/**
 * The plan's work item a job wrote or built from (`jobs.plan`): a plan job's own result, with the approved plan it
 * superseded when it wrote a new one beside it; an implement job's source, the plan and revision it built from.
 */
export type JobPlan =
  | {
      role: 'wrote' | 'built';
      id: number;
      type: string;
      rev: number;
      state: string;
      superseded?: { id: number; type: string } | null;
    }
  /** A plan job that succeeded and kept its plan only in the work item's comment: no plan work item was written. */
  | { role: 'comment' };

/** One agent run for one stage of one work item. Timestamps are Unix milliseconds. */
export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    project: text('project').notNull(),
    workItemId: integer('work_item_id').notNull(),
    /** The work item's title when the job was queued, for display. */
    workItemTitle: text('work_item_title'),
    /** The work item's type when the job was queued, such as User Story or Bug, for display. Null for a job from before types were kept. */
    workItemType: text('work_item_type'),
    repo: text('repo').notNull(),
    stage: text('stage').notNull(),
    status: text('status').notNull().default('queued'),

    // Provenance: who and what started the job, and what it ran with.
    triggeredBy: text('triggered_by').notNull(),
    triggerTag: text('trigger_tag').notNull(),
    triggeredAt: integer('triggered_at').notNull(),
    /**
     * True for a job the factory queued by itself: a review after implement, which never posts a
     * whole review, or an address job after a reviewer voted "Waiting for author".
     */
    automatic: integer('automatic', { mode: 'boolean' }).notNull().default(false),
    promptVersion: text('prompt_version'),
    model: text('model'),
    repoCommit: text('repo_commit'),

    // Outputs.
    sessionId: text('session_id'),
    branch: text('branch'),
    pullRequestId: integer('pull_request_id'),
    error: text('error'),

    // Usage. Cost is a client-side estimate at API rates.
    costUsd: real('cost_usd').notNull().default(0),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    numTurns: integer('num_turns').notNull().default(0),
    durationMs: integer('duration_ms'),
    /**
     * What the job's own processes used, measured while it ran (`host/job-meter.ts`): the
     * highest memory they held at once, in MB, and the CPU time they took, in seconds. Null
     * where nothing was measured: off Linux, and for every job from before migration `0029`.
     */
    peakMemoryMb: integer('peak_memory_mb'),
    cpuSeconds: real('cpu_seconds'),

    // Retries after a usage limit: how many times the job was put back, and when it may run again.
    attempts: integer('attempts').notNull().default(0),
    notBefore: integer('not_before'),
    /**
     * How many times the factory stopped while the job was running without cancelling it
     * first: it crashed, or it was killed. Counted at the next start, which runs the job
     * again only while this is within the cap (`orchestrator/interruption.ts`).
     */
    interruptions: integer('interruptions').notNull().default(0),

    createdAt: integer('created_at').notNull(),
    startedAt: integer('started_at'),
    finishedAt: integer('finished_at'),
    /** When the job's transcript was removed under the retention policy; null while it is kept. */
    transcriptRemovedAt: integer('transcript_removed_at'),

    // A rerun with feedback: the factory had completed the stage for the work item before.
    /** How many comments written since the previous result the agent was given; null when the job is not a rerun. */
    feedbackComments: integer('feedback_comments'),
    /** The earlier job of the same stage whose result was revised; null when the factory no longer had its record. */
    previousJobId: text('previous_job_id'),

    // What the job was given and what it said, for its complete record (`records/record.ts`).
    /**
     * What the agent was told, each text by its SHA-256 in `job_texts`: the instructions added
     * to Claude Code's system prompt (the stage's prompt with the guidance as given), and the
     * task message. Written when the agent run starts. Null for a job whose agent never
     * started, and for every job from before migration `0024`.
     */
    instructionsSha256: text('instructions_sha256'),
    taskSha256: text('task_sha256'),
    /** The settings the job ran with (`JobSettings` in `db/job-settings.ts`), as the worker read them when it started the job. */
    settings: text('settings', { mode: 'json' }).$type<Record<string, unknown>>(),
    /** The comment the factory posted on the work item as the job's result, as the job wrote it, before the signature line is added. Null until one is posted. */
    resultComment: text('result_comment'),
    /**
     * The whole output of the repo's holdout commands, for a job whose change failed its
     * holdout suite: shown on the job's page to operators and administrators only, and never
     * posted, put in the job's error or given to an agent. Null for every other job, and once
     * the job's transcript is removed under the retention policy.
     */
    holdoutOutput: text('holdout_output'),
    /**
     * The run of the reference suite the job is part of: set when the job is created, from
     * `reference_run_items`, for a job of a work item the suite created. Null for real work,
     * and for every job from before migration `0028`.
     */
    referenceRunId: text('reference_run_id'),
    /**
     * The Feature run the job is part of (`feature_runs.id`): set when a phase of the run queues
     * the job, for the Feature itself or for one of its stories. Such a job's comment, its work
     * item's tags and what follows it are the run's to settle, not the worker's alone
     * (`orchestrator/feature-refiner.ts`). Null for a job outside a Feature run.
     */
    featureRunId: text('feature_run_id'),
    /**
     * For a job of a Feature run: when the run had dealt with how the job ended, which is after
     * the job's own end is stored here. The run's phase ends once each of its jobs has ended
     * and been dealt with, so that a result still being posted is never left out of the count.
     */
    featureRunReportedAt: integer('feature_run_reported_at'),
    /**
     * While a running job waits for something outside the factory and takes none of the places
     * of Jobs at once: since when (`waiting_since`) and for what (`waiting_for`). A review waits
     * so, once its agent has answered, for its pull request's pipeline run. Both are null at
     * every other time: they are cleared when the wait ends, and whenever the job stops running
     * (`db/jobs.ts`).
     */
    waitingSince: integer('waiting_since'),
    waitingFor: text('waiting_for', { mode: 'json' }).$type<JobWaitingFor>(),
    /**
     * How long the job has waited so in all, in milliseconds. It is part of how long the job ran
     * (`duration_ms`) and none of the time it held a place, which is what the recommendation
     * for Jobs at once divides the job's CPU time by (`usageFiguresSince`).
     */
    waitedMs: integer('waited_ms').notNull().default(0),
    /** The plan's work item the job wrote (a plan job) or built from (implement), for its page. Null for any other job, and for one from before this was kept. */
    plan: text('plan', { mode: 'json' }).$type<JobPlan>(),
  },
  (table) => [
    index('jobs_status_created_idx').on(table.status, table.createdAt),
    index('jobs_work_item_idx').on(table.project, table.workItemId),
    index('jobs_instructions_idx').on(table.instructionsSha256),
    index('jobs_task_idx').on(table.taskSha256),
    index('jobs_reference_run_idx').on(table.referenceRunId),
    index('jobs_feature_run_idx').on(table.featureRunId),
  ],
);

/**
 * The texts the factory gave its agents, each once, by the SHA-256 of its UTF-8 bytes:
 * the instructions of a stage with its guidance, and the task messages. Jobs refer to them
 * (`jobs.instructions_sha256`, `jobs.task_sha256`). The retention policy removes a text with
 * the last job that refers to it.
 */
export const jobTexts = sqliteTable('job_texts', {
  sha256: text('sha256').primaryKey(),
  text: text('text').notNull(),
  createdAt: integer('created_at').notNull(),
  /** When a job was last given it; the retention policy leaves a text used since its cut-off alone. */
  lastUsedAt: integer('last_used_at').notNull(),
});

/**
 * Every pull request the factory opened. This record, and nothing else, says that a pull
 * request is the factory's: not its branch name, and not the label the factory puts on it.
 * A row is written when the implement stage creates a pull request, and is kept for good:
 * the retention policy, which removes job records, never touches this table.
 */
/** A conflict of a pull request with the branch it targets, as the watcher remembers it once it has said so. */
export interface ConflictSeen {
  /** The head of the pull request's branch when Azure DevOps found the conflict; a conflict at another head is a new one. */
  sourceCommit: string | null;
  /** Whether the watcher queued a fix for it by itself. */
  fixQueued: boolean;
}

export const factoryPullRequests = sqliteTable(
  'factory_pull_requests',
  {
    project: text('project').notNull(),
    repo: text('repo').notNull(),
    pullRequestId: integer('pull_request_id').notNull(),
    workItemId: integer('work_item_id').notNull(),
    /** The source branch, without `refs/heads/`. */
    branch: text('branch').notNull(),
    openedAt: integer('opened_at').notNull(),
    /** What Azure DevOps last said of it: `active`, `completed` or `abandoned`. */
    status: text('status').notNull().default('active'),
    /** When the factory last tried to read it from Azure DevOps; null until it has. */
    checkedAt: integer('checked_at'),
    /** How many reads in a row have failed. After a few, the pull request is read less often. */
    failures: integer('failures').notNull().default(0),
    /**
     * When the factory finished with it: the pull request was completed or abandoned and the
     * work item was given its final tag. Null while the factory still watches it.
     */
    settledAt: integer('settled_at'),
    /**
     * Each reviewer's vote as the factory last saw it, by the reviewer's Azure DevOps identity.
     * Null until the pull request has been read once with nothing remembered, so that a vote
     * cast before the factory was watching is never acted on.
     */
    votes: text('votes', { mode: 'json' }).$type<Record<string, number>>(),
    /**
     * The conflict with the branch it targets that the factory last said so of on the work
     * item, while it lasts; null while none is known. Cleared once Azure DevOps says the pull
     * request merges again.
     */
    conflict: text('conflict', { mode: 'json' }).$type<ConflictSeen>(),
  },
  (table) => [
    primaryKey({ columns: [table.project, table.repo, table.pullRequestId] }),
    index('factory_pull_requests_settled_idx').on(table.settledAt),
    index('factory_pull_requests_work_item_idx').on(table.project, table.workItemId),
  ],
);

/**
 * Every branch the factory has pushed, by repo: what implement asks before it pushes onto
 * a branch that is already on the remote. A row is written after each push that succeeds,
 * and is kept for good, like `factory_pull_requests`: the retention policy does not know
 * this table. Pushes made before it existed are found in the audit log instead.
 */
export const factoryPushes = sqliteTable(
  'factory_pushes',
  {
    project: text('project').notNull(),
    repo: text('repo').notNull(),
    /** Without `refs/heads/`. */
    branch: text('branch').notNull(),
    /** The job that pushed it last. */
    jobId: text('job_id').notNull(),
    firstPushedAt: integer('first_pushed_at').notNull(),
    lastPushedAt: integer('last_pushed_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.project, table.repo, table.branch] })],
);

/**
 * A Feature run: one row for each Feature the factory takes from its tags, written when the
 * first phase tag on the Feature is accepted and continued by each later one. A Feature has at
 * most one. The phases add to it as they are built: columns are added, and the row is kept for
 * good, like `factory_pull_requests`: the retention policy does not know this table.
 */
export const featureRuns = sqliteTable(
  'feature_runs',
  {
    id: text('id').primaryKey(),
    project: text('project').notNull(),
    /** The Feature's work item. */
    featureId: integer('feature_id').notNull(),
    /** The Feature's title when the run last read it, for display. */
    featureTitle: text('feature_title').notNull(),
    /** The one repo the run works in: the one the Feature's child stories and bugs name. */
    repo: text('repo').notNull(),
    /** The phase last asked for and accepted: `refine`, `plan`, `implement`, `review`, `address`, `fix` or `release-notes`. */
    phase: text('phase').$type<FeaturePhase>().notNull(),
    /** `running`, `waiting` (for a person), `stopped` or `finished`. */
    state: text('state').$type<FeatureRunState>().notNull(),
    /** Who started the run, as a job records who started it. */
    startedBy: text('started_by').notNull(),
    /** Who asked for the phase the run is in, and when. */
    phaseStartedBy: text('phase_started_by').notNull(),
    phaseStartedAt: integer('phase_started_at').notNull(),
    /** The Feature's child stories and bugs as last read (`orchestrator/feature-runs.ts`), by ID, and when that was. */
    children: text('children', { mode: 'json' }).$type<FeatureRunChild[]>().notNull(),
    childrenReadAt: integer('children_read_at').notNull(),
    /**
     * The jobs the phase the run is in queued, each with the work item it is for: the phase is
     * over once every one of them has ended. Empty for a phase that queues none, and until a
     * phase has queued all of its jobs; a new phase starts with none.
     */
    phaseJobs: text('phase_jobs', { mode: 'json' }).$type<FeaturePhaseJob[]>().notNull().default([]),
    /**
     * The Feature's Plan as it was approved (`orchestrator/feature-plan.ts`): the Plan's work item,
     * the revision it was approved at, the Build order and what to do with a story that gets
     * stuck, which implement builds by. Null until a Plan is approved, and again once plan is
     * started anew on the Feature.
     */
    approvedPlan: text('approved_plan', { mode: 'json' }).$type<ApprovedFeaturePlan>(),
    /**
     * The Feature branch, which the run's stories and bugs are built on and merged into
     * (`orchestrator/feature-branch.ts`), without `refs/heads/`. Null until the run reaches
     * implement; kept from then on, whatever becomes of the Feature's title.
     */
    branch: text('branch'),
    /**
     * When the factory first created the Feature branch on the remote, or found it there. Null
     * until then: a remote without the branch is given it, from the default branch. Once set, a
     * remote without the branch has lost it, and the run stops.
     */
    branchSeenAt: integer('branch_seen_at'),
    /**
     * The Feature's pull request from the Feature branch into the default branch, once the run
     * opened it (`orchestrator/feature-reviewer.ts`), and its address. Null until then. The
     * factory never completes it: a person does.
     */
    pullRequestId: integer('pull_request_id'),
    pullRequestUrl: text('pull_request_url'),
    /**
     * The State the Feature was set to when its pull request was opened; null when its type has
     * no State in the Resolved category, or the move failed, and the Feature kept its State.
     */
    resolvedState: text('resolved_state'),
    /**
     * The fix and address rounds `factory:auto` has started by itself on the Feature's pull request
     * since its last review was asked for (`orchestrator/feature-auto.ts`), held to the setting
     * `fixAndAddressRounds`. Back to 0 each time the pull request is opened or found open for a
     * review: after a bug was built into it, or when `factory:review` is added again.
     */
    autoRounds: integer('auto_rounds').notNull().default(0),
    /**
     * The bugs under the Feature that the run has had triaged, by ID, each once
     * (`orchestrator/feature-run-changes.ts`): a bug is triaged by itself, without a tag, once
     * the run is in implement or a later phase.
     */
    triagedBugs: text('triaged_bugs', { mode: 'json' }).$type<number[]>().notNull().default([]),
    /**
     * The stories added to the Feature after its Plan was approved, by ID, in the order the run
     * found them: each goes to the end of the Build order, and the Feature is told so once.
     */
    appendedStories: text('appended_stories', { mode: 'json' }).$type<number[]>().notNull().default([]),
    /**
     * When the run found its approved Plan no longer Approved, during implement: from then on it
     * starts no new story, and waits for the Plan to be approved again, whose Build order it then
     * reads. Null while the Plan stands as approved, and again once it is approved again.
     */
    planWithdrawnAt: integer('plan_withdrawn_at'),
    /**
     * The stories implement has parked (`orchestrator/feature-stuck.ts`): each stuck story the
     * policy said to skip, with why, and each story after it in the Build order that depends on
     * it. They are not built, and the Feature does not finish, until a person puts
     * `factory:implement` back on the Feature, which empties the list.
     */
    parked: text('parked', { mode: 'json' }).$type<ParkedStory[]>().notNull().default([]),
    /**
     * The default branch's commit the Feature branch was last brought up to, or a catch-up job was
     * last queued for (`orchestrator/feature-catch-up.ts`): between stories, a default branch at
     * any other commit is merged into the Feature branch first. Null until implement first looks.
     */
    caughtUpTo: text('caught_up_to'),
    /** The catch-up job queued for `caughtUpTo`, while the run waits on it; null otherwise. */
    catchUpJobId: text('catch_up_job_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [uniqueIndex('feature_runs_feature_idx').on(table.project, table.featureId)],
);

/**
 * What a Feature run's refine proposes for a story: its new Description and Acceptance
 * Criteria, as Markdown, beside the comment on the story that explains them. One row for each
 * story of a run: a later refine of the story replaces it. Starting plan on the Feature writes
 * the pending ones to their stories (`orchestrator/feature-refiner.ts`). Kept for good, like
 * the run: the retention policy does not know this table.
 */
export const featureProposals = sqliteTable(
  'feature_proposals',
  {
    id: text('id').primaryKey(),
    /** The Feature run (`feature_runs.id`). */
    runId: text('run_id').notNull(),
    project: text('project').notNull(),
    /** The story the proposal is for. */
    storyId: integer('story_id').notNull(),
    /** The refine job that proposed it, whose comment on the story explains it. */
    jobId: text('job_id').notNull(),
    /** The Description proposed, as Markdown; null to leave the story's as it is. */
    description: text('description'),
    /** The Acceptance Criteria proposed, as Markdown; null to leave the story's as they are. */
    acceptanceCriteria: text('acceptance_criteria'),
    /** The story's revision the proposal was written against: the one the job read. A change to its text after it is a person's. */
    rev: integer('rev').notNull(),
    /** When the proposal was made: its job had ended, and its comment was posted straight after. */
    proposedAt: integer('proposed_at').notNull(),
    /** `pending`; `applied` once written to the story; `skipped` when it was not, with `reason`; `withdrawn` when a later refine found the story needs nothing. */
    status: text('status').$type<FeatureProposalStatus>().notNull(),
    /** Why a skipped one was skipped (`ProposalSkip` in `orchestrator/feature-refine.ts`). */
    reason: text('reason'),
    /** When it was applied, skipped or withdrawn. */
    decidedAt: integer('decided_at'),
    /** The story's revision once the proposal was written to it. */
    appliedRev: integer('applied_rev'),
  },
  (table) => [uniqueIndex('feature_proposals_story_idx').on(table.runId, table.storyId), index('feature_proposals_status_idx').on(table.runId, table.status)],
);

/**
 * A story that a Feature run's implement has started (`orchestrator/feature-implement.ts`): one
 * row for each story of a run, from the moment it is started until it is merged into the
 * Feature branch, and kept after. It is where the run's loop is: the step the story is at, the
 * job it waits on, and what its jobs reported, so that a restart of the run or of the service
 * resumes from it, never from memory. Kept for good, like the run.
 */
export const featureRunStories = sqliteTable(
  'feature_run_stories',
  {
    id: text('id').primaryKey(),
    /** The Feature run (`feature_runs.id`). */
    runId: text('run_id').notNull(),
    project: text('project').notNull(),
    storyId: integer('story_id').notNull(),
    /** Its place in the approved Build order when it was started, from 0; -1 for a bug, which is not in the order. */
    position: integer('position').notNull(),
    /** `plan`, `check`, `implement`, `review`, `address`, `fix`, `merge` or `merged`. */
    step: text('step').$type<StoryStep>().notNull(),
    /** The job of the run the story waits on, for its step; null while it waits on none (merging, merged, stuck). */
    jobId: text('job_id'),
    /** The address and fix rounds since the story was started or resumed. */
    rounds: integer('rounds').notNull().default(0),
    /** The story's plan as its plan job wrote it (Markdown), and the model that wrote it, which the independent check is held against. */
    plan: text('plan'),
    planModel: text('plan_model'),
    /** The story's pull request into the Feature branch, once implement opened it. */
    pullRequestId: integer('pull_request_id'),
    /** The commit of the story's branch its last review read: the one a completion is for. */
    reviewedCommit: text('reviewed_commit'),
    /** `passed` or `none`: the repo's verification commands for the last job that changed code. Null before any. */
    verification: text('verification').$type<'passed' | 'none'>(),
    /** Whether the last review found every acceptance criterion met; null before one. */
    criteriaMet: integer('criteria_met', { mode: 'boolean' }),
    /** The findings of the last review at or above the severity it posted from (`reviewPostSeverity`), which send the story back. Named for the default, High. */
    highFindings: integer('high_findings').notNull().default(0),
    /** The findings of the last review below the severity it posted from, which do not block: kept for the review of the whole Feature. */
    lowerFindings: text('lower_findings', { mode: 'json' }).$type<StoryFinding[]>().notNull().default([]),
    /** Why the story cannot go on, while the run is stopped on it; null otherwise. */
    stuck: text('stuck', { mode: 'json' }).$type<StuckReason>(),
    /** How many times each step of the story was retried after it got stuck (`StoryRetries`), since it was started or resumed. */
    retries: text('retries', { mode: 'json' }).$type<StoryRetries>().notNull().default({}),
    /** The independent check's reasons for not approving the story's plan, while the plan is written again for them; null otherwise. */
    planRejection: text('plan_rejection'),
    /** When its pull request was merged into the Feature branch, and the commit merged. */
    mergedAt: integer('merged_at'),
    mergedCommit: text('merged_commit'),
    /** The State the story was set to once merged; null when its type has none in the Resolved category, or the move failed. */
    resolvedState: text('resolved_state'),
    /**
     * When a process of the factory claimed the story's merge (`claimMerge`): one at a time
     * completes its pull request and records it merged. Null while nobody does. A claim older than
     * the merge could take is taken to be a process that died, and is taken over.
     */
    mergingAt: integer('merging_at'),
    startedAt: integer('started_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [uniqueIndex('feature_run_stories_story_idx').on(table.runId, table.storyId), index('feature_run_stories_job_idx').on(table.jobId)],
);

/** Every message, tool call and result an agent produced, in order, for the transcript. */
export const jobEvents = sqliteTable(
  'job_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    payload: text('payload', { mode: 'json' }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [uniqueIndex('job_events_job_seq_idx').on(table.jobId, table.seq)],
);

/** Azure DevOps service-hook deliveries, kept for the health screen and for debugging. */
/**
 * The warm-ups of every repo's cache (story 651): one row each, queued when a repo's key has no
 * cache, run by the worker in the room Jobs at once leaves, and kept to show on the repo. Only the
 * newest few of each repo are kept (`WarmUpRepository`), and every one whose cache is still there.
 */
export const warmUps = sqliteTable(
  'warm_ups',
  {
    id: text('id').primaryKey(),
    project: text('project').notNull(),
    repo: text('repo').notNull(),
    /** The cache's key (`warmUpKey`), a SHA-256 in hex. */
    key: text('key').notNull(),
    /** The commit of its branch the key was worked out at, which the warm-up checks out. */
    commit: text('commit').notNull(),
    /**
     * The Feature branch it fills a cache from, given only to the jobs of that branch's run (bug
     * 708), or null for the default branch, whose caches every job of the repo may be given.
     */
    branch: text('branch'),
    /** queued, running, succeeded, failed or cancelled. */
    status: text('status').notNull(),
    queuedAt: integer('queued_at').notNull(),
    startedAt: integer('started_at'),
    finishedAt: integer('finished_at'),
    /** Why it failed, in a sentence, or null. */
    error: text('error'),
    /** The end of what a failed warm-up's commands printed (`outputTail`), or null. */
    outputTail: text('output_tail'),
    /** The hosts the sandbox refused the commands, or null. */
    refusedHosts: text('refused_hosts', { mode: 'json' }).$type<string[]>(),
    /** The size of the cache a succeeded warm-up filled, in bytes (story 654), or null. */
    sizeBytes: integer('size_bytes'),
    /**
     * When the cache a succeeded warm-up filled was removed, or found gone: by a person, or by the
     * factory for being past the newest kept. Null while the cache is there.
     */
    removedAt: integer('removed_at'),
  },
  (table) => [index('warm_ups_repo_idx').on(table.project, table.repo, table.queuedAt), index('warm_ups_status_idx').on(table.status)],
);

export const webhookDeliveries = sqliteTable(
  'webhook_deliveries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    eventType: text('event_type').notNull(),
    resource: text('resource'),
    result: text('result').notNull(),
    payload: text('payload', { mode: 'json' }),
    receivedAt: integer('received_at').notNull(),
  },
  (table) => [index('webhook_deliveries_received_idx').on(table.receivedAt)],
);

/**
 * Secrets the factory needs (Azure DevOps and Claude credentials), encrypted at rest.
 * Each value is encrypted with its own data key, and that data key is encrypted with
 * the master key, which never enters the database.
 */
export const credentials = sqliteTable('credentials', {
  name: text('name').primaryKey(),
  /** The value, sealed with the data key. */
  sealedValue: text('sealed_value').notNull(),
  /** The data key, sealed with the master key. */
  sealedDataKey: text('sealed_data_key').notNull(),
  /** Fingerprint of the master key that sealed the data key. */
  masterKeyId: text('master_key_id').notNull(),
  /** Last characters of the value, for masked display. Empty for short values. */
  hint: text('hint').notNull().default(''),
  /**
   * What else may be shown about a credential made of several parts, as JSON: for the
   * Azure DevOps service principal, its tenant and client IDs and its certificate's
   * thumbprint. Never a secret. Null for a credential that is one value.
   */
  details: text('details', { mode: 'json' }).$type<CredentialDetails>(),
  expiresAt: integer('expires_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * Azure DevOps projects the factory knows about. A new project starts switched off. Everything
 * the factory keeps about a project refers to it by name; a project renamed in Azure DevOps is
 * renamed here, and in all of those, by discovery (`db/renames.ts`), which knows it by its ID.
 */
export const projects = sqliteTable(
  'projects',
  {
    name: text('name').primaryKey(),
    /** The project's ID in Azure DevOps, which a rename does not change. Null until discovery has seen the project. */
    adoId: text('ado_id'),
    /** The names the project had before it was renamed in Azure DevOps, oldest first. Null when it has had no other. */
    formerNames: text('former_names', { mode: 'json' }).$type<string[]>(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
    /** What the team wants the agent to know in every repo of this project, for every stage or for one. */
    guidance: text('guidance', { mode: 'json' }).$type<Record<string, string>>(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [uniqueIndex('projects_ado_id_idx').on(table.adoId)],
);

/** Repos the factory knows about. A new repo starts switched off. A renamed one is renamed here by discovery, like a project. */
export const repos = sqliteTable(
  'repos',
  {
    project: text('project')
      .notNull()
      .references(() => projects.name, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** The repo's ID in Azure DevOps, which a rename does not change. Null until discovery has seen the repo. */
    adoId: text('ado_id'),
    /**
     * The names the repo had before it was renamed in Azure DevOps, oldest first: a work item
     * that names the repo by one of them still finds it. Null when it has had no other.
     */
    formerNames: text('former_names', { mode: 'json' }).$type<string[]>(),
    /**
     * When discovery first found the repo missing from Azure DevOps, which lists it neither by
     * its ID nor by its name: deleted there, or never there. Null while Azure DevOps lists it.
     * Only a missing repo can be removed from the factory.
     */
    missingSince: integer('missing_since'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
    /**
     * Shell commands that must all succeed in the job's workspace before the factory
     * publishes a change to this repo, in order. Null when none are configured.
     */
    verifyCommands: text('verify_commands', { mode: 'json' }).$type<string[]>(),
    /** Commands run in a fresh workspace before the agent starts, such as installing dependencies. */
    setupCommands: text('setup_commands', { mode: 'json' }).$type<string[]>(),
    /**
     * The repo's holdout commands: run by the factory after the verification commands pass,
     * with the holdout folder's path in `SIGIL_HOLDOUT_DIR`, before a change is pushed. Null
     * when none are set, which leaves the holdout off.
     */
    holdoutCommands: text('holdout_commands', { mode: 'json' }).$type<string[]>(),
    /** The folder on the factory's host that holds the repo's holdout suite, an absolute path no agent may read. Null when none is set. */
    holdoutDir: text('holdout_dir'),
    /**
     * The repo's environment variables for its jobs, one `NAME=value` line each, as
     * `tidyJobEnvironment` (`packages/shared/src/job-environment.ts`) leaves them: given to the
     * agent and to the setup, verification and holdout commands. Null when none are set.
     */
    jobEnvironment: text('job_environment', { mode: 'json' }).$type<string[]>(),
    /**
     * The repo's warm-up (`WarmUp`, `packages/shared/src/warm-up.ts`): the commands that fill a
     * cache its jobs only read, the files it is keyed by, a probe and the paths jobs are given,
     * as `tidyWarmUp` leaves them. Null when there is none.
     */
    warmUp: text('warm_up', { mode: 'json' }).$type<WarmUp>(),
    /** What the team wants the agent to know about this repo, for every stage or for one. */
    guidance: text('guidance', { mode: 'json' }).$type<Record<string, string>>(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.project, table.name] }), uniqueIndex('repos_ado_id_idx').on(table.adoId)],
);

/**
 * Settings a project or a repo sets differently from the level above. `repo` is the
 * empty string for a project's own overrides. A row that is absent means "inherit".
 */
export const settingOverrides = sqliteTable(
  'setting_overrides',
  {
    project: text('project')
      .notNull()
      .references(() => projects.name, { onDelete: 'cascade' }),
    repo: text('repo').notNull().default(''),
    key: text('key').notNull(),
    value: text('value').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.project, table.repo, table.key] })],
);

/** People whose tags may start jobs, by sign-in name in lower case. */
export const allowedUsers = sqliteTable('allowed_users', {
  user: text('user').primaryKey(),
  addedAt: integer('added_at').notNull(),
});

/**
 * The whole factory's configuration, one value per key: the organization URL, the
 * factory's own level of the scoped settings, the branding, the time zone and the rest.
 * What the factory records about its own running is in `operational_state` instead.
 */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * What the factory keeps about its own running, one value per key: whether the queue is
 * held, when the retention policy last ran, how the audit export is doing and the last
 * check of the chain, and the day each credential's coming expiry was last mentioned. Kept
 * apart from `settings` so that reading the configuration never reads it
 * (`db/operational-state.ts`). Migration `0023` moved these rows out of `settings`.
 */
export const operationalState = sqliteTable('operational_state', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * The deployment's own logos, when it has them: at most two rows, `id` 1 for the logo (the
 * light theme's) and `id` 2 for the logo for dark mode (`db/settings.ts`). It has a table
 * of its own because each is a few hundred kilobytes, and several readers of `settings`
 * load every row. The name and the accent colour are in `settings`.
 */
export const brandingLogo = sqliteTable('branding_logo', {
  id: integer('id').primaryKey(),
  /** `png`, `jpeg` or `webp`, as the image's first bytes showed when it was stored. */
  type: text('type').notNull(),
  bytes: blob('bytes', { mode: 'buffer' }).notNull(),
  /** The start of the SHA-256 of the bytes: the version in the logo's address. */
  version: text('version').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** People who may sign in to the dashboard. */
export const users = sqliteTable('users', {
  /** Lower case. */
  username: text('username').primaryKey(),
  /** scrypt, with its parameters and salt: `scrypt$N$r$p$salt$hash`. */
  passwordHash: text('password_hash').notNull(),
  /** `admin`, `operator` or `viewer`. Accounts from before roles existed are administrators. */
  role: text('role').notNull().default('admin'),
  /** The authenticator-app secret, sealed with the master key. */
  sealedTotpSecret: text('sealed_totp_secret').notNull(),
  /** The last time step a code was accepted for, so a code cannot be used twice. */
  lastTotpStep: integer('last_totp_step').notNull().default(0),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  lockedUntil: integer('locked_until'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** Dashboard sessions. Only a hash of the session token is stored. */
export const sessions = sqliteTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    username: text('username')
      .notNull()
      .references(() => users.username, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    /** When the user last gave their password again in this session, for sensitive changes. */
    confirmedAt: integer('confirmed_at'),
  },
  (table) => [index('sessions_expires_idx').on(table.expiresAt)],
);

/**
 * Every run of the reference suite (`reference/`), written by the admin command once its
 * report is written: who ran it where, whether every case passed, the SHA-256 of the report's
 * JSON file, the versions it ran with, and the report itself, which the next run compares
 * itself with. The last run that passed holds the validated versions the Health screen
 * compares the versions in force with. Kept for good: the retention policy does not know
 * this table.
 */
export const referenceRuns = sqliteTable(
  'reference_runs',
  {
    id: text('id').primaryKey(),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at').notNull(),
    /** The name of the person at the terminal, as the admin command was told it. */
    ranBy: text('ran_by').notNull(),
    project: text('project').notNull(),
    repo: text('repo').notNull(),
    passed: integer('passed', { mode: 'boolean' }).notNull(),
    reportSha256: text('report_sha256').notNull(),
    /** `ValidatedVersions` in the shared package: what the run ran with. */
    versions: text('versions', { mode: 'json' }).notNull().$type<Record<string, unknown>>(),
    /** The report as its JSON file holds it (`reference/report.ts`). */
    report: text('report', { mode: 'json' }).notNull().$type<Record<string, unknown>>(),
  },
  (table) => [index('reference_runs_finished_idx').on(table.finishedAt)],
);

export type ReferenceRunRow = typeof referenceRuns.$inferSelect;

/**
 * The work items each run of the reference suite created, written by the admin command as it
 * creates each one, before it adds the tag that starts the work item's first job. Every job
 * the factory creates for one of these work items takes its run from here
 * (`jobs.reference_run_id`). A run with items here and no row in `reference_runs` is still
 * going, or stopped before it wrote its report. Kept for good, like `reference_runs`.
 */
export const referenceRunItems = sqliteTable(
  'reference_run_items',
  {
    runId: text('run_id').notNull(),
    project: text('project').notNull(),
    repo: text('repo').notNull(),
    workItemId: integer('work_item_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.project, table.workItemId] }), index('reference_run_items_work_item_idx').on(table.project, table.workItemId)],
);

export type ReferenceRunItemRow = typeof referenceRunItems.$inferSelect;

/**
 * The Slack app channels: where a level posts to Slack through the factory's Slack app, by
 * the channel's ID, instead of through an incoming webhook. `project` and `repo` are the
 * empty string for the whole factory's level, and `repo` for a project's own. A level has a
 * row here or a webhook address in the credential store, never both. The ID is not a
 * secret, so it is not in the credential store, whose values a job's record is checked for.
 */
export const slackChannels = sqliteTable(
  'slack_channels',
  {
    project: text('project').notNull().default(''),
    repo: text('repo').notNull().default(''),
    channelId: text('channel_id').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.project, table.repo] })],
);

/**
 * The thread each work item has in each Slack app channel: the `ts` of the message that
 * started it, which every later message for the work item replies to. A thread that Slack
 * no longer has is replaced by the next one started (`notify/notifier.ts`).
 */
export const slackThreads = sqliteTable(
  'slack_threads',
  {
    project: text('project').notNull(),
    workItemId: integer('work_item_id').notNull(),
    channelId: text('channel_id').notNull(),
    threadTs: text('thread_ts').notNull(),
    startedAt: integer('started_at').notNull(),
    lastPostedAt: integer('last_posted_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.project, table.workItemId, table.channelId] })],
);

/**
 * Every message the factory posted to a Slack app channel about a work item, by its channel
 * and `ts`: what a later change needs to find a message and update it in place. The job is
 * the one the message is about; a row outlives the job's record under the retention policy.
 */
export const slackMessages = sqliteTable(
  'slack_messages',
  {
    channelId: text('channel_id').notNull(),
    ts: text('ts').notNull(),
    /** The `ts` of the thread's first message; the same as `ts` for that message itself. */
    threadTs: text('thread_ts').notNull(),
    project: text('project').notNull(),
    workItemId: integer('work_item_id').notNull(),
    jobId: text('job_id'),
    /**
     * What the message was for: a notification event such as `job-failed`, `job-started` for
     * the message a running job has, or `plan-changed` for a plan offered again for approval.
     */
    event: text('event').notNull(),
    postedAt: integer('posted_at').notNull(),
    /** The line that replaced its buttons once one was pressed, which a later change to the message keeps; null while it has them, or never had any. */
    note: text('note'),
  },
  (table) => [primaryKey({ columns: [table.channelId, table.ts] }), index('slack_messages_job_idx').on(table.jobId), index('slack_messages_thread_idx').on(table.channelId, table.threadTs)],
);

/**
 * Every plan approved from Slack: who pressed Approve, the person their email was matched to
 * on the list of people allowed to start jobs, the revision of the plan the message showed
 * (`rev`), and the revision the factory's own move to Approved made (`approvedRev`). This
 * record, and not the comment the factory adds to the plan, is what implement's gate trusts
 * when the plan's history shows the factory moved it to Approved
 * (`stages/plan-items.ts`, `planGate`). Kept for good, like `factory_pull_requests`: the
 * retention policy does not know this table. Its audit entry (`chat.approve-plan`) is written
 * with it, in the same transaction.
 */
export const slackPlanApprovals = sqliteTable(
  'slack_plan_approvals',
  {
    project: text('project').notNull(),
    planId: integer('plan_id').notNull(),
    approvedRev: integer('approved_rev').notNull(),
    rev: integer('rev').notNull(),
    workItemId: integer('work_item_id').notNull(),
    /** The plan job whose message was pressed. */
    jobId: text('job_id').notNull(),
    slackTeamId: text('slack_team_id').notNull(),
    slackUserId: text('slack_user_id').notNull(),
    slackUserName: text('slack_user_name').notNull(),
    /** As Slack gave it, in lower case: what was matched against the list. */
    email: text('email').notNull(),
    approvedAt: integer('approved_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.project, table.planId, table.approvedRev] })],
);

export type SlackThreadRow = typeof slackThreads.$inferSelect;
export type SlackMessageRow = typeof slackMessages.$inferSelect;
export type SlackPlanApprovalRow = typeof slackPlanApprovals.$inferSelect;

export type JobRow = typeof jobs.$inferSelect;
export type FactoryPullRequestRow = typeof factoryPullRequests.$inferSelect;
export type FeatureRunRow = typeof featureRuns.$inferSelect;
export type FeatureProposalRow = typeof featureProposals.$inferSelect;
export type FeatureRunStoryRow = typeof featureRunStories.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
export type RepoRow = typeof repos.$inferSelect;
export type CredentialRow = typeof credentials.$inferSelect;
/** What may be shown about a credential beyond its hint: plain values, never a secret. */
export type CredentialDetails = Record<string, string | number | null>;
export type NewJobRow = typeof jobs.$inferInsert;
export type JobEventRow = typeof jobEvents.$inferSelect;
/**
 * What people did through the dashboard. Rows are only ever added, through
 * `appendAuditEntry` so that each joins the hash chain, and only ever removed from the old
 * end by the retention policy (`retention/runner.ts`), which records that it did.
 */
export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: integer('at').notNull(),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    target: text('target'),
    detail: text('detail', { mode: 'json' }).$type<Record<string, unknown>>(),
    /**
     * The hash chain (`audit/chain.ts`): which encoding the hash was made with, the hash of
     * the entry before this one, and this entry's own hash. Null only on entries written
     * before the chain existed, until start-up seals them (`audit/writer.ts`).
     */
    chainVersion: integer('chain_version'),
    prevHash: text('prev_hash'),
    hash: text('hash'),
  },
  (table) => [index('audit_log_at_idx').on(table.at)],
);

export type AuditRow = typeof auditLog.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;
