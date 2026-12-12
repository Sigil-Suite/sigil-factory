// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Stage } from '@sigil-factory/shared';
import type { JobSettings } from '../db/job-settings.js';
import type { JobRow } from '../db/schema.js';
import { withSourcesSection } from '../discovery/sources.js';
import type { SourceCheck } from '../discovery/source-check.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import type { OpenPullRequest, OpenReviewThread, PullRequestState, StageOutcome, StageProgress, TaskCreator, WorkItemContext, WorkItemSnapshot } from '../orchestrator/ports.js';
import type { Workspace, WorkspaceTarget } from '../workspace/workspaces.js';
import { noOpenThreadsComment } from './address.js';
import { earlierFindings, type EarlierFinding } from './earlier-findings.js';
import { checkOutForAddress } from './failed-pipeline.js';
import type { StageDefinition, StageKind } from './definitions.js';
import { NO_CHANGES_ANSWER, proposalNote, storyRefinement } from './feature-refinement.js';
import { literalText, revisionLead, type Rerun } from './feedback.js';
import { writePlan, type PlanRun } from './plan-run.js';
import type { ChangeAuthors } from './independence.js';
import { catchUpNothingLead } from './catch-up.js';
import { afterMerge, alreadyMergedLead, decideFixStart, mergeCommitMessage, mergeFailedError, mergeWorkedOut, outdatedBuild, type MergeDone } from './merge.js';
import { buildRefs } from './pipeline.js';
import { publishAddressed, publishFix, publishImplementation, publishTests, pushMerge } from './publishing.js';
import { publishFailedError } from './publish.js';
import { DEFAULT_MAX_FIX_ATTEMPTS, fixAttemptsRefusal, notFactoryBranchError } from './refusals.js';
import { lastReview, type ScopeInput } from './review-scope.js';
import { checkOutForReview, finishReview, reviewStart, sleepUnlessAborted } from './review-run.js';
import type { FactoryStageRunnerDependencies } from './runner.js';
import { MAX_THREADS, type FailedRun, type TaskParts } from './task.js';
import { plannedTasks, planWithTasks, type TaskResult } from './tasks.js';
import { readPlanCheck } from './story-build.js';
import { stageComment, stageFooter } from './wording.js';

/** The heading of the comment of the independent check of a story's plan, in implement on a Feature. */
export const STORY_PLAN_CHECK_HEADING = "Independent check of the story's plan";

/**
 * What each kind of stage does at each step of `FactoryStageRunner.run`, as a table the
 * compiler holds every kind to: a kind that does not answer a step does not build. The
 * runner does the steps every stage shares, in order, and calls the kind's handler for the
 * rest:
 *
 * 1. `gather`, before the repo is checked out: what the stage starts from beyond the work
 *    item (a fix's failed run and whether its pull request conflicts, an address job's open
 *    threads, a review's conflict), or the outcome when it ends there.
 * 2. `merge`, once the repo is checked out and before the runner chooses its warm cache: a
 *    fix's merge of the target branch into its branch, or the outcome when it fails. The merge
 *    can change a key file the cache is matched by, such as a lock file, so it is made first,
 *    and the cache is matched to the tree the job builds (bug 838). Every other kind changes
 *    nothing here.
 * 3. `checkedOut`, once the job has its cache, or starts cold, and before the agent runs: what
 *    the task adds (the watched files and the dependencies a review's change touches; an address
 *    job's failed pipeline run; where release notes find the change; what a fix's merge of
 *    the target branch came to), or the outcome when it ends there: a fix whose merge was
 *    clean and had nothing else to fix pushes the merge with no agent run.
 * 4. `finish`, once the agent has answered: what is posted or published, and the outcome. A
 *    review waits for the pull request's pipeline run here, before it posts, and tells the worker
 *    so (`StageRun.progress`): it is the one wait a stage makes with nothing heavy after it.
 *
 * What to say and when to stop are decided in the pure modules beside this one; the
 * handlers do the fetching and the acting around those decisions.
 */

/** What a stage's outcome says it was made with: the prompt, the commit, and the agent's session, model and usage. */
export type Provenance = Pick<Extract<StageOutcome, { status: 'succeeded' }>, 'promptVersion' | 'repoCommit' | 'sessionId' | 'model' | 'usage'>;

/** What one run of a stage knows by the time the kind's handler is first called. */
export interface StageRun {
  job: JobRow;
  workItem: WorkItemSnapshot;
  stage: Stage;
  definition: StageDefinition;
  settings: JobSettings;
  signal: AbortSignal;
  log: Logger;
  /** What the deployment calls the factory, read once for the job. */
  name: string;
  target: WorkspaceTarget;
  /** The work item's branch, which its pull request is from. */
  itemBranch: string;
  /**
   * For the catch-up job of a Feature run in implement: a fix with no pull request, which merges
   * the default branch into the Feature branch (`itemBranch`), verifies the merge and pushes it.
   */
  catchUp: boolean;
  context: WorkItemContext;
  rerun: Rerun | null;
  /** The factory's pull request that the stage acts on, open on the work item's branch; null for a kind that does not act on one, or when none is open. */
  pullRequest: OpenPullRequest | null;
  /** Whether a pull request of the factory's is open on the work item's branch, whether the stage acts on it or not. */
  pullRequestOpen: boolean;
  /** The branch checked out, and pushed to; none when the base branch (the Feature branch of the work item's Feature run, or else the repo's default branch) is checked out. */
  branch: string | undefined;
  /** What every outcome carries; the commit is added once the repo is checked out. */
  provenance: Provenance;
  /** Who wrote the change on the pull request, by the factory's records, for a review or a test job; nobody for any other stage. */
  authors: ChangeAuthors;
  /** For a plan or implement where plans are kept in work items of their own: where, the current plan, and what implement builds from; null otherwise. */
  plan: PlanRun | null;
  /** The worker's, told when the stage waits for something outside the factory (a review, for its pull request's pipeline run); none when the runner was given none. */
  progress?: StageProgress;
}

/** What a stage of some kind starts from beyond the work item, found before the repo is checked out. */
export interface Gathered {
  /** The failed pipeline run a fix job starts from. */
  failure: FailedRun | null;
  /** The open review threads an address job starts from. */
  openThreads: OpenReviewThread[];
  /** For release notes with no pull request open: the last one the factory worked on for the item. */
  knownPullRequestId: number | null;
  /** For a fix: whether Azure DevOps reports the pull request in conflict, or its latest run is outdated, so that the fix merges the target branch in first. */
  mergeTarget: boolean;
  /** For a fix that merges the target branch in only because the latest run built it with an earlier head of that branch: that run's number (bug 754). */
  outdatedRun?: string;
  /** For a review: the conflict Azure DevOps reports with the branch the pull request targets, with its files when known; null for none. */
  conflict: { targetBranch: string; files: string[] | null } | null;
  /** For a review: the findings of earlier reviews of the pull request whose threads are still open, which it opens no second thread for. */
  earlierFindings: EarlierFinding[];
  /** For a review: when it started (`reviewStart`), from which its wait for the pipeline run, once its agent has answered, is bounded; null for any other stage. */
  reviewStartedAt: number | null;
  /** For a review: the last review of the pull request and the rounds since (`lastReview`), and the answer of the last review on record, from which it decides whether it checks only the changes since (bug 739); null for any other stage. */
  reviewedBefore: Pick<ScopeInput, 'last' | 'previous'> | null;
}

export const NOTHING_GATHERED: Gathered = { failure: null, openThreads: [], knownPullRequestId: null, mergeTarget: false, conflict: null, earlierFindings: [], reviewStartedAt: null, reviewedBefore: null };

/** What a stage of some kind adds to its task once the repo is checked out. */
export type CheckedOut = Pick<TaskParts, 'failedPipeline' | 'notes' | 'watched' | 'dependencies' | 'merge' | 'reviewScope'> & {
  /** For a review: the documents the pull request's change writes (`documentsWritten`), from which the runner decides whether it is checked against the plan's sources (story 899). */
  documents?: string[];
};

/** What a fix's merge of the target branch came to, made before the job's warm cache is chosen; nothing for any other stage, or a fix that merges nothing. */
export type Merged = Pick<CheckedOut, 'merge'>;

/** What a kind's `finish` is handed: everything found on the way, and the agent's answer. */
export interface Answered {
  workspace: Workspace;
  gathered: Gathered;
  checkedOut: CheckedOut;
  /** The agent's answer, with any credit at its end taken off. Never empty. */
  written: string;
  /** The line under the comment: the stage, the prompt and the commit. */
  footer: string;
  /** The line that closes the comment's body naming the models that wrote and checked the change (`modelsLine`), or null for a stage that names none. */
  credit: string | null;
  /** The provenance with the agent's session, model and usage. */
  ran: Provenance;
  /** For implement given the discovery tools: what it read with them beyond the plan's sources, which its pull request names (story 898); none when it read nothing more. */
  sourcesNote?: string;
  /** For a plan given the discovery tools: the factory's Sources section, added after everything else is done to the plan's text (story 898). */
  planSources?: string;
  /** For a review: whether the documents its change writes were checked against the plan's sources, which its summary says (story 899); none when nothing is said of it. */
  sourceCheck?: SourceCheck;
}

export interface KindHandler {
  gather(run: StageRun): Promise<Partial<Gathered> | StageOutcome>;
  merge(run: StageRun, workspace: Workspace, gathered: Gathered): Promise<Merged | StageOutcome>;
  checkedOut(run: StageRun, workspace: Workspace, gathered: Gathered, merged: Merged): Promise<CheckedOut | StageOutcome>;
  finish(run: StageRun, answered: Answered): Promise<StageOutcome>;
}

/** Whether a step ended the stage, with this outcome, instead of handing on what it found. */
export const isOutcome = (step: object): step is StageOutcome => 'status' in step;

/** Every kind's handler, over the runner's dependencies. */
export function kindHandlers(deps: FactoryStageRunnerDependencies): Record<StageKind, KindHandler> {
  const nothing = async () => ({});
  const report = (run: StageRun, answered: Answered) => postReport(deps, run, answered);
  return {
    read: { gather: nothing, merge: nothing, checkedOut: nothing, finish: report },
    write: { gather: nothing, merge: nothing, checkedOut: (run, workspace) => refuseAnothersBranch(deps, run, workspace), finish: (run, answered) => publishImplementation(deps, run, answered) },
    review: { gather: (run) => startReview(deps, run), merge: nothing, checkedOut: (run, workspace, gathered) => checkOutForReview(deps, run, workspace, gathered), finish: (run, answered) => finishReview(deps, run, answered) },
    fix: {
      gather: (run) => findFixWork(deps, run),
      merge: (run, workspace, gathered) => mergeTarget(deps, run, workspace, gathered),
      checkedOut: (run, workspace, gathered, merged) => afterMergeTarget(deps, run, workspace, gathered, merged),
      finish: (run, answered) => publishFix(deps, run, answered),
    },
    address: { gather: (run) => findOpenThreads(deps, run), merge: nothing, checkedOut: (run, workspace) => checkOutForAddress(deps, run, workspace), finish: (run, answered) => publishAddressed(deps, run, answered) },
    test: { gather: nothing, merge: nothing, checkedOut: nothing, finish: (run, answered) => publishTests(deps, run, answered) },
    notes: {
      gather: async (run) => ({ knownPullRequestId: run.pullRequest ? null : await lastPullRequest(deps, run) }),
      merge: nothing,
      checkedOut: async (run, workspace, gathered) => ({ notes: { workItemId: run.workItem.id, baseBranch: workspace.baseBranch, defaultBranch: workspace.defaultBranch ?? null, knownPullRequestId: gathered.knownPullRequestId } }),
      finish: report,
    },
  };
}

/**
 * The result of a stage that only reports, as the comment on the work item: a revision's
 * lead for a rerun with feedback, and a plan's child tasks when it proposes them and the
 * job's settings say to create them. A plan kept in a work item of its own is written there,
 * and the comment says where, and how to approve it (`writePlan`).
 */
async function postReport(deps: FactoryStageRunnerDependencies, run: StageRun, { written: answer, footer, credit, ran, planSources }: Answered): Promise<StageOutcome> {
  const part = run.context.featureRun;
  // A plan's Sources section is the last thing added to its text, which is defused again first: taking the tasks block
  // out could join the text round it into a block of its own (story 898).
  const sealed = (text: string) => (run.job.stage === 'plan' ? withSourcesSection(text, planSources ?? null) : text);
  const written = sealed(answer);
  // A Feature's plan proposes no Tasks: its stories are its pieces. Nor does a story's plan in implement on a Feature.
  const creator = run.definition.proposesTasks && run.settings.values.planTasks && part?.role !== 'plan' && part?.role !== 'implement' ? deps.taskCreator : undefined;
  const body = creator ? sealed(await createPlanTasks(run, answer, creator)) : written;
  const lead = run.rerun ? revisionLead(run.rerun) : null;
  if (part?.build?.step === 'plan') {
    // A story's plan in implement on a Feature: posted on the story, and kept with the run for its check and implement.
    return { status: 'succeeded', summary: stageComment(run.definition.heading, [written], footer, credit), story: { plan: written }, ...ran };
  }
  if (part?.build?.step === 'check') {
    const check = readPlanCheck(written);
    return { status: 'succeeded', summary: stageComment(STORY_PLAN_CHECK_HEADING, [check.summary], footer, credit), story: { check: { approved: check.approved, reasons: check.reasons } }, ...ran };
  }
  if (part?.role === 'story') {
    // A story of a Feature run: what it proposes is kept for the run to write, and one that needs nothing is not commented on.
    const refined = storyRefinement(written);
    if (refined.kind === 'nothing') {
      return { status: 'succeeded', summary: stageComment(run.definition.heading, [NO_CHANGES_ANSWER], footer, credit), refinement: { comment: false, proposal: null }, ...ran };
    }
    const said = refined.kind === 'proposal' ? `${refined.comment}\n\n${proposalNote(literalText(run.name), part.featureId, refined.text)}` : refined.comment;
    // The revision the story's text was read at: a change to the text after it is somebody else's.
    const proposal = refined.kind === 'proposal' ? { ...refined.text, rev: run.context.workItem.rev } : null;
    return { status: 'succeeded', summary: stageComment(run.definition.heading, lead ? [lead, '', said] : [said], footer, credit), refinement: { comment: true, proposal }, ...ran };
  }
  if (run.plan && run.definition.planItem === 'writes') {
    const kept = await writePlan(deps, run, run.plan, body, lead);
    if ('error' in kept) {
      return { status: 'failed', error: kept.error, ...ran };
    }
    return { status: 'succeeded', summary: stageComment(run.definition.heading, lead ? [lead, '', kept.note] : [kept.note], footer, credit), plan: kept.plan, ...ran };
  }
  return { status: 'succeeded', summary: stageComment(run.definition.heading, lead ? [lead, '', body] : [body], footer, credit), ...ran };
}

/**
 * Creates a child Task for each task the plan proposes, and returns the plan with the
 * proposal replaced by what was created. A failure here never fails the plan: it is
 * said in the comment instead.
 */
async function createPlanTasks({ job, context, log }: StageRun, answer: string, creator: TaskCreator): Promise<string> {
  const planned = plannedTasks(answer, context.links);
  if (!planned) {
    return answer;
  }
  const results: TaskResult[] = [];
  for (const { title, exists } of planned.tasks) {
    if (exists) {
      results.push({ title, outcome: 'exists' });
      continue;
    }
    try {
      const id = await creator.createChildTask(job.project, job.workItemId, title);
      results.push({ title, outcome: 'created', id });
    } catch (error) {
      log.warn({ err: error, title }, 'could not create a child task');
      results.push({ title, outcome: 'failed', reason: messageOf(error) });
    }
  }
  return planWithTasks(planned.plan, results);
}

/**
 * The last pull request the factory worked on for the job's work item, for release notes
 * written after it was completed. A record that cannot be read counts as none: the notes
 * can still be written.
 */
async function lastPullRequest(deps: FactoryStageRunnerDependencies, { job, log }: StageRun): Promise<number | null> {
  try {
    return (await deps.lastPullRequest?.(job)) ?? null;
  } catch (error) {
    log.warn({ err: error }, 'could not look up the last pull request for the work item');
    return null;
  }
}

/**
 * A branch that is already on the remote with no pull request of the factory's may be someone
 * else's work: implement pushes onto it only when the factory's records account for it.
 */
async function refuseAnothersBranch(deps: FactoryStageRunnerDependencies, run: StageRun, workspace: Workspace): Promise<CheckedOut | StageOutcome> {
  if (workspace.resumed && !run.pullRequestOpen && !(await deps.ownership.madeBranch(run.job, run.itemBranch))) {
    run.log.warn({ branch: run.itemBranch }, 'the branch exists on the remote and the factory has no record of it; nothing is pushed');
    return { status: 'failed', error: notFactoryBranchError(run.itemBranch, run.job.repo), ...run.provenance };
  }
  return {};
}

/**
 * What a fix works on, if the factory may still try: the failed pipeline run, and whether the
 * target branch is merged in first. Azure DevOps is asked to work the merge out again first
 * (`freshMerge`), since the merge status it keeps can be older than the target branch (bug 754).
 * A conflict is a reason to merge, and so is a latest run that built the merge with an earlier
 * head of the target branch, when that run gives the only reason not to run (`decideFixStart`).
 * With none of them, the reason the latest run gives not to is the outcome, as it was before fix
 * merged anything.
 */
async function findFixWork(deps: FactoryStageRunnerDependencies, run: StageRun): Promise<Partial<Gathered> | StageOutcome> {
  if (run.catchUp) {
    // A Feature branch brought up to date between stories: there is no pull request or pipeline run, only the merge.
    return { failure: null, mergeTarget: true };
  }
  const { job, itemBranch: branch, provenance } = run;
  const pullRequest = run.pullRequest!;
  const limit = deps.maxFixAttempts ?? DEFAULT_MAX_FIX_ATTEMPTS;
  const earlierAttempts = (await deps.earlierFixAttempts?.(job)) ?? 0;
  const tooMany = fixAttemptsRefusal(earlierAttempts, limit, pullRequest.id);
  if (tooMany) {
    return { status: 'failed', error: tooMany, ...provenance };
  }
  const build = await deps.builds.latest(job.project, buildRefs(branch, pullRequest.id));
  const merge = await freshMerge(deps, run);
  const conflicted = merge?.after.mergeStatus === 'conflicts';
  const outdated = merge !== null && outdatedBuild(build, pullRequest.id, merge.before, merge.after);
  const start = decideFixStart({ earlierAttempts, limit, build, conflicted, outdated, pullRequestId: pullRequest.id, branch });
  if (start.action === 'refuse') {
    return { status: 'failed', error: start.error, ...provenance };
  }
  if (conflicted) {
    run.log.info({ pullRequestId: pullRequest.id, failedRun: start.failedRun }, 'Azure DevOps reports the pull request in conflict; the fix merges the target branch in first');
  }
  const outdatedRun = start.merge && !conflicted && build ? build.number : undefined;
  if (outdatedRun !== undefined) {
    run.log.info({ pullRequestId: pullRequest.id, build: outdatedRun, targetCommit: merge?.after.targetCommit }, 'the latest pipeline run built the merge with an earlier head of the target branch; the fix merges the target branch in, so that the pipeline builds the current one');
  }
  return { failure: start.failedRun && build ? { build, log: await deps.builds.failureLog(job.project, build.id) } : null, mergeTarget: start.merge, ...(outdatedRun !== undefined ? { outdatedRun } : {}) };
}

/** How long a fix waits, at most, for Azure DevOps to work a restarted merge out, and how often it looks meanwhile. */
export const MERGE_RESTART_WAIT_MS = 60_000;
export const MERGE_RESTART_POLL_MS = 3_000;

/**
 * The merge Azure DevOps had worked out when the fix started (`before`), and the one it works out
 * once asked to again with both branches as they are now (`after`, bug 754), waiting for it a
 * bounded time. Null when the pull request cannot be read, which is logged: the fix goes on as
 * it would without a conflict. A restart that is refused, or a merge not worked out in time,
 * leaves what was read last, and is logged.
 */
async function freshMerge(deps: FactoryStageRunnerDependencies, { job, log, pullRequest, signal }: StageRun): Promise<{ before: PullRequestState; after: PullRequestState } | null> {
  const location = { project: job.project, repo: job.repo, pullRequestId: pullRequest!.id };
  const { maxWaitMs = MERGE_RESTART_WAIT_MS, pollMs = MERGE_RESTART_POLL_MS, now = Date.now, sleep = sleepUnlessAborted } = deps.mergeRestart ?? {};
  let before: PullRequestState;
  try {
    before = await deps.pullRequests.getState(location);
  } catch (error) {
    log.warn({ err: error }, 'could not read whether the pull request conflicts with its target branch; the stage goes on as if it does not');
    return null;
  }
  try {
    await deps.pullRequests.restartMerge(location);
  } catch (error) {
    log.warn({ err: error, mergeStatus: before.mergeStatus }, 'could not ask Azure DevOps to work the merge out again; the fix goes on with the merge it last worked out');
    return { before, after: before };
  }
  const started = now();
  let after = before;
  try {
    after = await deps.pullRequests.getState(location);
    while (!mergeWorkedOut(after.mergeStatus) && now() - started < maxWaitMs && !signal.aborted) {
      await sleep(pollMs, signal);
      after = await deps.pullRequests.getState(location);
    }
  } catch (error) {
    log.warn({ err: error }, 'could not read the merge Azure DevOps worked out again; the fix goes on with the last one read');
  }
  if (!mergeWorkedOut(after.mergeStatus)) {
    log.warn({ mergeStatus: after.mergeStatus, waitedMs: now() - started }, 'Azure DevOps had not worked the merge out again in time; the fix goes on as if the pull request does not conflict');
  }
  return { before, after };
}

/**
 * The conflict Azure DevOps reports between the pull request and the branch it targets, with
 * the files when asked for and they can be read, or null when it reports none. Only
 * `conflicts` is a conflict: a merge it has not worked out yet is not. A pull request whose
 * state cannot be read counts as reporting none, and is logged: the stage goes on as it would
 * without a conflict.
 */
async function reportedConflict(deps: FactoryStageRunnerDependencies, { job, log, pullRequest }: StageRun, withFiles = false): Promise<Gathered['conflict']> {
  const location = { project: job.project, repo: job.repo, pullRequestId: pullRequest!.id };
  try {
    const state = await deps.pullRequests.getState(location);
    if (state.mergeStatus !== 'conflicts') {
      return null;
    }
    const files = withFiles
      ? await deps.pullRequests.listConflicts(location).catch((error: unknown) => {
          log.warn({ err: error }, 'could not read the files the pull request conflicts in');
          return null;
        })
      : null;
    return { targetBranch: state.targetBranch || pullRequest!.targetBranch, files };
  } catch (error) {
    log.warn({ err: error }, 'could not read whether the pull request conflicts with its target branch; the stage goes on as if it does not');
    return null;
  }
}

/**
 * What a review starts from beyond the change: the conflict Azure DevOps reports, which is a
 * finding of the factory's own, and the findings of earlier reviews whose threads are still open,
 * so that it opens no second thread for one of them. Open threads that cannot be read count as
 * none, and are logged: the review goes on, and posts every finding as a new thread.
 */
async function startReview(deps: FactoryStageRunnerDependencies, run: StageRun): Promise<Partial<Gathered>> {
  const { job, log } = run;
  // The review's wait for the pipeline, once its agent has answered, is counted from here.
  const reviewStartedAt = reviewStart(deps);
  const conflict = await reportedConflict(deps, run, true);
  const earlier = await deps.pullRequests
    .listOpenThreads({ project: job.project, repo: job.repo, pullRequestId: run.pullRequest!.id })
    .then(earlierFindings)
    .catch((error: unknown) => {
      log.warn({ err: error }, "could not read the pull request's open threads; the review posts every finding as a new thread");
      return [];
    });
  if (earlier.length > 0) {
    log.info({ threads: earlier.map((finding) => finding.threadId) }, 'findings of earlier reviews are still open on the pull request; the review is told');
  }
  return { conflict, earlierFindings: earlier, reviewStartedAt, reviewedBefore: await reviewedBefore(deps, run) };
}

/**
 * The last review of the pull request on record, with the fix and address rounds since, and the
 * answer of the last review the factory has for the work item, for a review to decide whether it
 * checks only the changes since (bug 739). Records that cannot be read count as none: the review
 * is then a full one, and says nothing of earlier ones, as a first review does.
 */
async function reviewedBefore(deps: FactoryStageRunnerDependencies, { job, pullRequest, log }: StageRun): Promise<Pick<ScopeInput, 'last' | 'previous'>> {
  try {
    const last = lastReview((await deps.changeHistory?.(job)) ?? [], job.id, pullRequest!.id);
    const previous = 'review' in last ? ((await deps.previousRun?.(job)) ?? null) : null;
    return { last, previous: previous && { jobId: previous.jobId, result: previous.result } };
  } catch (error) {
    log.warn({ err: error }, 'could not read the earlier reviews of the pull request; the review is a full one');
    return { last: { why: 'first' }, previous: null };
  }
}

/**
 * For a fix of a pull request in conflict: merges the branch it targets into the work item's
 * branch, as just fetched, before the runner chooses the job's warm cache, so that the cache is
 * matched to the key files of the tree the job builds: a merge that changed the lock file starts
 * the job cold, as any job whose key files match no cache does (bug 838). A catch-up job of a
 * Feature run merges the default branch, which is the base checked out, in the same way.
 */
async function mergeTarget(deps: FactoryStageRunnerDependencies, run: StageRun, workspace: Workspace, gathered: Gathered): Promise<Merged | StageOutcome> {
  if (!gathered.mergeTarget) {
    return {};
  }
  const { target, log, provenance } = run;
  const branch = run.branch!;
  const targetBranch = run.catchUp ? workspace.baseBranch : run.pullRequest!.targetBranch;
  let result;
  try {
    result = await deps.workspaces.mergeTarget(target, targetBranch);
  } catch (error) {
    log.warn({ err: error, targetBranch }, 'could not merge the target branch into the branch');
    return { status: 'failed', error: mergeFailedError(targetBranch, branch, messageOf(error)), ...provenance };
  }
  const merge: MergeDone = { state: result.outcome, targetBranch, files: result.outcome === 'conflicts' ? result.files : [], ...(gathered.outdatedRun !== undefined ? { outdatedRun: gathered.outdatedRun } : {}) };
  log.info({ targetBranch, outcome: result.outcome, files: merge.files }, 'merged the target branch into the branch');
  return { merge };
}

/**
 * Once the job has its cache, a fix that merged the target branch in goes on as `afterMerge`
 * says. A clean merge is committed before the agent fixes a failed run on top of it, or verified
 * and pushed with no agent when there is none; a branch that already holds the target branch with
 * nothing else to fix ends here; a merge that stopped on conflicts leaves them, with their markers,
 * to the agent.
 */
async function afterMergeTarget(deps: FactoryStageRunnerDependencies, run: StageRun, workspace: Workspace, gathered: Gathered, { merge }: Merged): Promise<CheckedOut | StageOutcome> {
  if (!merge) {
    return {};
  }
  const { target, provenance, workItem, name, log } = run;
  const pullRequest = run.pullRequest;
  const branch = run.branch!;
  const footer = stageFooter(run.stage, provenance.promptVersion ?? '', workspace.commit, name);
  switch (afterMerge(merge.state, gathered.failure !== null)) {
    case 'nothing':
      return run.catchUp
        ? { status: 'succeeded', summary: stageComment(run.definition.heading, [catchUpNothingLead(merge, branch)], footer), branch, ...provenance }
        : { status: 'succeeded', summary: stageComment(run.definition.heading, [alreadyMergedLead(pullRequest!, merge, branch)], footer), branch, pullRequestId: pullRequest!.id, mergedTarget: true, ...provenance };
    case 'push':
      return pushMerge(deps, run, workspace, merge, footer);
    case 'agent':
      break;
  }
  if (merge.state !== 'clean') {
    return { merge };
  }
  // Committed now, so that the agent's fix of the failed run is measured from the merge and not from the target branch's changes.
  try {
    const committed = await deps.workspaces.commitAll(target, workspace.baseBranch, mergeCommitMessage(workItem, merge, name), name);
    return { merge: { ...merge, commit: committed.commit } };
  } catch (error) {
    log.warn({ err: error }, 'could not commit the merge');
    return { status: 'failed', error: publishFailedError(messageOf(error)), ...provenance };
  }
}

/** The open review threads an address job takes on. With none, there is nothing to do, which is not a failure. */
async function findOpenThreads(deps: FactoryStageRunnerDependencies, run: StageRun): Promise<Partial<Gathered> | StageOutcome> {
  const { job, branch, provenance } = run;
  const pullRequest = run.pullRequest!;
  const openThreads = (await deps.pullRequests.listOpenThreads({ project: job.project, repo: job.repo, pullRequestId: pullRequest.id })).slice(0, MAX_THREADS);
  if (openThreads.length === 0) {
    // Nothing is pushed: a run of a Feature that sent the job for findings stops at the story rather than review the same commit again.
    return { status: 'succeeded', summary: noOpenThreadsComment(run.definition.heading, pullRequest), branch, pullRequestId: pullRequest.id, story: { unchanged: { pullRequestUrl: pullRequest.url, left: [] } }, ...provenance };
  }
  return { openThreads };
}
