// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobWaitingFor } from '../db/schema.js';
import { documentsWritten, sourceCheckNote } from '../discovery/source-check.js';
import type { StageOutcome } from '../orchestrator/ports.js';
import { AUTOMATIC_REVIEW_HEADING } from './definitions.js';
import { findingComment, parseReview, type Finding } from './findings.js';
import { readFailedSteps } from './failed-pipeline.js';
import { conflictFinding } from './merge.js';
import type { Answered, CheckedOut, Gathered, StageRun } from './kind-handlers.js';
import { markRepeats, repeatedNote, type EarlierFinding, type OwnFinding } from './earlier-findings.js';
import { buildRefs, CANCELLED_WAITING_FOR_PIPELINE, pipelineFailureFinding, pipelineFound, pipelineVerdict, PIPELINE_WAIT_POLL_MS, pipelineSeenNote, pipelineWaitingFor, pipelineWaitMs, pipelineWaitStep, sameWaitingFor, stillRunningComment, type ReviewPipeline } from './pipeline.js';
import { findingPlace, postBar, postedFindings, reviewedLead, reviewReport, UNREADABLE_AUTOMATIC_REVIEW_NOTE, WHOLE_REVIEW_NOTE, wholeReviewComment } from './review.js';
import { hasDependencyChanges, NO_DEPENDENCY_CHANGES, type DependencyReport } from './dependency-changes.js';
import type { WatchedHit } from './path-checks.js';
import { checkChange } from './publishing.js';
import type { FactoryStageRunnerDependencies } from './runner.js';
import { readCriteriaVerdict, unmetCriterionFinding, unmetCriterionKey } from './story-build.js';
import { FULL_REVIEW, reviewScope, reviewScopeNote, type ReviewScope } from './review-scope.js';
import type { Workspace } from '../workspace/workspaces.js';
import { stageComment } from './wording.js';

/**
 * The review's own steps in a stage run: what the agent is told of the change once it is
 * checked out, and, once the agent has answered, waiting for the pull request's pipeline run of
 * that commit and posting the findings with what the run came to.
 */

/** Waits `ms`, or until `signal` is aborted when that comes first. It never rejects: the caller reads the signal. */
export function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** When a review starts, on the clock its wait for the pipeline is measured by, so that the time its agent takes counts towards the bound. */
export const reviewStart = (deps: Pick<FactoryStageRunnerDependencies, 'pipelineWait'>): number => (deps.pipelineWait?.now ?? Date.now)();

/**
 * What a review starts from once the change is checked out: the watched files the pull request's
 * change touches, and what it does to the repo's dependencies: its branch, checked out, against
 * the commit it shares with the branch it merges into, as `git diff origin/<target>...HEAD` shows
 * the change to the agent. A review never fails for want of them: a lookup that throws is logged,
 * and the review is told of none. The agent starts at once: the pull request's pipeline is looked
 * at once it has answered (`pipelineAfterReview`), never before.
 *
 * And whether the review is a full one or, after a fix or an address round, a check of the
 * changes since the last review (`reviewScope`, bug 739), for which the branch checked out must
 * still hold the commit that review checked.
 */
export async function checkOutForReview(
  deps: FactoryStageRunnerDependencies,
  run: StageRun,
  workspace: Pick<Workspace, 'commit'>,
  gathered: Pick<Gathered, 'reviewedBefore'>,
): Promise<CheckedOut & { watched: WatchedHit[]; dependencies: DependencyReport; documents: string[]; reviewScope: ReviewScope }> {
  const scope = await scopeOfReview(deps, run, workspace.commit, gathered.reviewedBefore);
  return { ...(await changeUnderReview(deps, run)), reviewScope: scope };
}

/** Whether the review checks only the changes since the last review: the decision is `reviewScope`'s, from what was gathered and whether the branch still holds the commit that review checked. */
async function scopeOfReview(deps: FactoryStageRunnerDependencies, { target, context, log }: StageRun, head: string, before: Gathered['reviewedBefore']): Promise<ReviewScope> {
  if (!before) {
    return FULL_REVIEW;
  }
  const since = 'review' in before.last ? before.last.review.commit : null;
  const holdsLastCommit =
    since === null
      ? false
      : await deps.workspaces.holdsCommit(target, since).catch((error: unknown) => {
          log.warn({ err: error, commit: since }, 'could not tell whether the branch holds the commit the last review checked; the review is a full one');
          return false;
        });
  const scope = reviewScope({ ...before, head, holdsLastCommit, storyReview: context.featureRun?.build?.step === 'review' });
  if (scope.kind === 'changes') {
    log.info({ since: scope.since.commit, lastReview: scope.since.jobId, rounds: scope.since.rounds }, 'a fix or an address round pushed since the last review; the review checks the changes since');
  } else if (scope.why !== 'first') {
    log.info({ why: scope.why }, 'the review is a full one');
  }
  return scope;
}

async function changeUnderReview(deps: FactoryStageRunnerDependencies, { target, settings, pullRequest, log }: StageRun): Promise<{ watched: WatchedHit[]; dependencies: DependencyReport; documents: string[] }> {
  try {
    const base = await deps.workspaces.mergeBase(target, pullRequest!.targetBranch);
    const { changes, watched, dependencies } = await checkChange(deps.workspaces, target, base, { protectedPaths: [], watchedPaths: settings.values.watchedPaths, dependencyFiles: settings.values.dependencyFiles });
    if (watched.length > 0) {
      log.info({ files: watched.map((hit) => hit.path) }, 'the change under review touches watched paths; the review is told');
    }
    if (hasDependencyChanges(dependencies)) {
      log.info({ files: [...dependencies.files, ...dependencies.unread].map((file) => file.path) }, "the change under review touches the repo's dependencies; the review is told");
    }
    // The documents it writes decide whether the review checks them against the plan's sources (story 899).
    return { watched, dependencies, documents: documentsWritten(changes) };
  } catch (error) {
    log.warn({ err: error }, 'could not list the files the pull request changes; the review runs without the watched files and the dependencies');
    return { watched: [], dependencies: NO_DEPENDENCY_CHANGES, documents: [] };
  }
}

/**
 * What the pull request's pipeline made of the commit under review, looked up once the agent has
 * answered: the commit is the one that was checked out, which is what the agent read, and a run
 * of another commit is not its result. The run for that commit is waited for when it is queued
 * or still going, and when the latest run is of another commit, so that this commit's run has not
 * appeared yet: the review looks again at an interval until the run finishes or the one bound,
 * the job's setting `pipelineWaitMinutes`, is reached, counted from when the review started
 * (`startedAt`, `reviewStart`), as `pipelineWaitStep` decides; the time the agent took counts
 * towards it. With no run at all it does not wait. A run that failed has its failed steps read
 * (story 712). A job cancelled meanwhile stops waiting at once, and the answer is `cancelled`. The
 * review never fails for want of a result: a lookup that throws, the first or a later one, is
 * logged, and the result is `unreadable`.
 *
 * While it waits the worker is told so, with the run it waits for (`StageRun.progress`,
 * `pipelineWaitingFor`): the job then takes no place among the jobs running at once, and its page
 * says what it waits for. It is told again when the run changes (the run of this commit appears),
 * and told the wait is over as soon as it is, however it ended, before the failed steps are read.
 * Nothing heavy follows the wait: the run's failed steps are read and the review is posted, with
 * no agent run and none of the repo's commands, which is why the job takes no place back.
 */
export async function pipelineAfterReview(deps: FactoryStageRunnerDependencies, { job, itemBranch: branch, pullRequest, signal, log, settings, progress }: StageRun, commit: string, startedAt: number | null): Promise<ReviewPipeline | 'cancelled'> {
  const { maxWaitMs = pipelineWaitMs(settings.values.pipelineWaitMinutes), pollMs = PIPELINE_WAIT_POLL_MS, now = Date.now, sleep = sleepUnlessAborted } = deps.pipelineWait ?? {};
  const started = startedAt ?? now();
  let waiting = false;
  // What the worker was last told the review waits for; null while it has been told of no wait, or that it is over.
  let told: JobWaitingFor | null = null;
  const waitOver = async () => {
    if (told) {
      told = null;
      await progress?.waiting(null);
    }
  };
  try {
    for (;;) {
      const build = await deps.builds.latest(job.project, buildRefs(branch, pullRequest!.id));
      const elapsedMs = now() - started;
      const step = pipelineWaitStep(build, elapsedMs, signal.aborted, { maxWaitMs, pollMs }, commit);
      if (step.action === 'wait') {
        if (!waiting) {
          log.info({ maxWaitMs, pollMs, elapsedMs, commit }, 'the pipeline run for the commit reviewed has not finished or has not appeared; the review waits for it before it posts');
          waiting = true;
        }
        // A wait is always for a run: with none, the review goes on (`pipelineWaitStep`).
        const waitingFor = pipelineWaitingFor(build!, commit, started + maxWaitMs);
        if (!sameWaitingFor(told, waitingFor)) {
          told = waitingFor;
          await progress?.waiting(waitingFor);
        }
        await sleep(step.ms, signal);
        continue;
      }
      await waitOver();
      if (waiting) {
        log.info({ waitedMs: elapsedMs, outcome: step.action }, 'the review stopped waiting for the pipeline run');
      }
      if (step.action === 'cancelled') {
        return 'cancelled';
      }
      const found = pipelineFound(build, commit, { elapsedMs, waited: waiting });
      if (found.state !== 'finished') {
        return found;
      }
      if (found.unmatched) {
        log.info({ pipelineRun: found.build.number, ref: found.build.ref, commit }, 'the pipeline run could not be matched to the commit reviewed; it is taken as the latest run');
      }
      // A run that failed: its failed steps and the ends of their logs too (story 712), when they can be read.
      const failed = await readFailedSteps(deps, job.project, found.build, log);
      return failed ? { ...found, failed } : found;
    }
  } catch (error) {
    log.warn({ err: error }, 'could not read the pipeline result for the review; it is posted without it');
    await waitOver();
    return { state: 'unreadable' };
  }
}

/**
 * Once the agent has answered: waits for the pull request's pipeline run of the commit reviewed
 * (`pipelineAfterReview`), then posts the review on the pull request, with a failed run as a
 * finding of the factory's own, and says on the work item what reached it and what the pipeline
 * said. A job cancelled while it waits posts nothing.
 */
export async function finishReview(deps: FactoryStageRunnerDependencies, run: StageRun, { workspace, gathered, checkedOut, written, footer, credit, ran, sourceCheck }: Answered): Promise<StageOutcome> {
  const pullRequest = run.pullRequest!;
  const location = { project: run.job.project, repo: run.job.repo, pullRequestId: pullRequest.id };
  const pipeline = await pipelineAfterReview(deps, run, workspace.commit, gathered.reviewStartedAt);
  if (pipeline === 'cancelled') {
    return { status: 'failed', error: CANCELLED_WAITING_FOR_PIPELINE, reason: 'cancelled', ...ran };
  }
  const seen = pipelineSeenNote(pipeline);
  // A run still going when the wait ran out is no result yet, not a finding about the change: the pull request is told, in a thread that asks nothing of anyone, not to merge before it has passed.
  const stillRunning = stillRunningComment(pipeline, run.name, credit);
  if (stillRunning) {
    await deps.pullRequests
      .addThread(location, { content: stillRunning, status: 'closed' })
      .catch((error: unknown) => run.log.warn({ err: error }, 'could not say on the pull request that its pipeline run had no result yet'));
  }
  // A story's review in implement on a Feature gives its verdict on the acceptance criteria first: a criterion it found unmet is a
  // high-severity finding of the factory's own, for an address round to take on.
  const storyReview = run.context.featureRun?.build?.step === 'review';
  const criteria = storyReview ? readCriteriaVerdict(written) : null;
  // A conflict Azure DevOps reports, and a pipeline run of the commit that failed, are the factory's own findings too, added to the agent's: the review changes
  // nothing, and an address round fixes them. Each is known again by its text, its run, or its criterion.
  const failedRun = pipelineFailureFinding(pipeline);
  const own: OwnFinding[] = [
    ...(gathered.conflict ? [conflictFinding(gathered.conflict.targetBranch, gathered.conflict.files)].map((finding) => ({ finding, key: finding.comment })) : []),
    ...(failedRun ? [failedRun] : []),
    ...(criteria ? criteria.unmet.map((unmet) => ({ finding: unmetCriterionFinding(unmet), key: unmetCriterionKey(unmet) })) : []),
  ];
  const posted = await postReview(deps, run, pullRequest, criteria ? criteria.rest : written, credit, own, gathered.earlierFindings);
  // Which kind of check ran (bug 739): after a round, a check of the changes since the last review; said wherever the review's summary goes.
  const scopeNote = reviewScopeNote(checkedOut.reviewScope ?? FULL_REVIEW);
  // Whether the documents the change writes were checked against the plan's sources, and on which (story 899): said after the review's own summary.
  const summary = [scopeNote, posted.summary, sourceCheckNote(sourceCheck ?? null)].filter(Boolean).join('\n\n');
  if (run.context.featureRun?.role === 'pull-request') {
    // The review of a whole Feature: its summary goes on the Feature's pull request as well as on the Feature, closed, so that no address job takes it for a comment to answer.
    await deps.pullRequests
      .addThread(location, { content: wholeReviewComment(summary, run.name, credit), status: 'closed' })
      .catch((error: unknown) => run.log.warn({ err: error }, "could not post the summary of the Feature's review on the pull request"));
  }
  // A finding still open from an earlier review is reported as found again, whether or not a thread was opened for it: it is still to be fixed.
  const found = posted.findings === null ? null : posted.findings.map(({ repeats: _repeats, ...finding }) => finding);
  const bar = postBar(run.settings.values);
  const lead = [reviewedLead(pullRequest, posted.note, seen, bar.everyFinding), '', summary];
  return {
    status: 'succeeded',
    summary: run.job.automatic ? stageComment(AUTOMATIC_REVIEW_HEADING, lead, footer, credit) : stageComment(run.definition.heading, lead, footer, credit),
    branch: run.branch,
    pullRequestId: pullRequest.id,
    ...(criteria ? { story: { review: { findings: found, criteriaMet: criteria.met, conflict: gathered.conflict !== null, postFrom: bar.from } } } : {}),
    // The review of a whole Feature reports the agent's findings and what the pipeline made of the change, for factory:auto to act on.
    ...(run.context.featureRun?.role === 'pull-request'
      ? { story: { review: { findings: found === null ? null : found.slice(own.length), criteriaMet: null, conflict: gathered.conflict !== null, pipeline: pipelineVerdict(pipeline), postFrom: bar.from } } }
      : {}),
    ...ran,
  };
}

/**
 * Posts a review on the pull request: one thread per finding, on its line where it has
 * one, the factory's own findings (`own`: a conflict with the target branch, a failed pipeline
 * run, an unmet acceptance criterion) first. A finding that an open thread of an earlier review already makes (`earlier`,
 * `markRepeats`) gets no new thread: the open one stands for it, and the work item says so.
 * With no readable findings list, the factory's own findings are still posted, each as a thread. A finding whose line Azure DevOps will not accept is posted as a general thread
 * that names the place, and a review without a readable findings list is posted whole,
 * so nothing the agent found is lost. Every review posts only the findings at or above the lowest
 * severity the setting `reviewPostSeverity` names, or every finding when the repo is safety-critical,
 * and lists the rest in its summary (`reviewReport`). An automatic review never posts a whole review.
 * Every thread it starts carries `credit`, the line naming the model that checked the change
 * and the ones that wrote it.
 */
async function postReview(
  deps: FactoryStageRunnerDependencies,
  { job, name, log, settings }: StageRun,
  pullRequest: NonNullable<StageRun['pullRequest']>,
  answer: string,
  credit: string | null,
  own: OwnFinding[],
  earlier: EarlierFinding[],
): Promise<{ summary: string; note: string; findings: Finding[] | null }> {
  const location = { project: job.project, repo: job.repo, pullRequestId: pullRequest.id };
  const review = parseReview(answer);
  // Every review posts by the same bar: the setting, or every finding for a safety-critical repo.
  const bar = postBar(settings.values);
  const findings = markRepeats(own, review.findings ?? [], earlier);

  if (review.findings === null) {
    const ours = findings.slice(0, own.length);
    for (const finding of ours.filter((finding) => finding.repeats === undefined)) {
      await deps.pullRequests
        .addThread(location, { content: findingComment(finding, name, credit) })
        .catch((error: unknown) => log.warn({ err: error }, "could not post the factory's own finding on the pull request"));
    }
    const ownSaid = ours.map((finding) => `- ${finding.comment}`).join('\n');
    const repeated = repeatedNote(ours.filter((finding) => finding.repeats !== undefined));
    const summary = [ownSaid, repeated, answer].filter(Boolean).join('\n\n');
    if (job.automatic) {
      // An automatic review never puts a whole review on the pull request: the work item gets it.
      return { summary, note: UNREADABLE_AUTOMATIC_REVIEW_NOTE, findings: null };
    }
    await deps.pullRequests
      .addThread(location, { content: wholeReviewComment(answer, name, credit) })
      .catch((error: unknown) => log.warn({ err: error }, 'could not post the review on the pull request'));
    return { summary, note: WHOLE_REVIEW_NOTE, findings: null };
  }

  const shown = postedFindings(findings, bar);
  const repeated = shown.filter((finding) => finding.repeats !== undefined);
  let posted = 0;
  for (const finding of shown.filter((finding) => finding.repeats === undefined)) {
    const content = findingComment(finding, name, credit);
    try {
      await deps.pullRequests.addThread(location, { content, filePath: finding.file, line: finding.line });
      posted += 1;
    } catch (error) {
      log.warn({ err: error, file: finding.file, line: finding.line }, 'could not post a finding on its line; posting it as a general comment');
      try {
        await deps.pullRequests.addThread(location, { content: `${findingPlace(finding)}${content}` });
        posted += 1;
      } catch (fallbackError) {
        log.error({ err: fallbackError }, 'could not post a finding on the pull request');
      }
    }
  }
  if (repeated.length > 0) {
    log.info({ threads: repeated.map((finding) => finding.repeats) }, 'findings still open from an earlier review were not posted again');
  }
  const report = reviewReport(review.summary, findings, posted, repeated.length, bar);
  return { summary: report.summary, note: [report.note, repeatedNote(repeated)].filter(Boolean).join(' '), findings };
}
