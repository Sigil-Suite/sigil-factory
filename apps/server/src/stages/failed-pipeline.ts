// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Logger } from '../logger.js';
import type { BuildInfo, FailedSteps } from '../orchestrator/ports.js';
import type { Workspace } from '../workspace/workspaces.js';
import type { CheckedOut, StageRun } from './kind-handlers.js';
import { buildRefs, FAILED_STEP_LIMITS, runFailed, runIsForCommit } from './pipeline.js';
import type { FactoryStageRunnerDependencies } from './runner.js';

/**
 * The failed steps of a pull request's pipeline run, with the ends of their logs, as a review and
 * an address job are given them (story 712). What is said of them is decided in `pipeline.ts`.
 */

/**
 * The failed steps of a run that failed: at most `FAILED_STEP_LIMITS.steps`, each with the job it
 * ran in, its errors and the end of its log. Null for a run that did not fail, and for one whose
 * steps could not be read, which is logged: a job never fails for want of them.
 */
export async function readFailedSteps(deps: Pick<FactoryStageRunnerDependencies, 'builds'>, project: string, build: BuildInfo, log: Logger): Promise<FailedSteps | null> {
  if (!runFailed(build)) {
    return null;
  }
  try {
    const failed = await deps.builds.failedSteps(project, build.id, FAILED_STEP_LIMITS);
    log.info({ pipelineRun: build.number, failedSteps: failed.total, read: failed.steps.length }, "read the failed pipeline run's failed steps and the ends of their logs");
    return failed;
  } catch (error) {
    log.warn({ err: error, pipelineRun: build.number }, "could not read the failed pipeline run's steps and logs; the job goes on without them");
    return null;
  }
}

/**
 * What an address job is given of the pull request's latest run once the branch is checked out:
 * its failed steps, when it failed on the commit checked out (or one it cannot be told from), so
 * that a thread about the failure can be fixed from its log. Nothing for a run that passed, is
 * still going, was of another commit, or could not be read: the job goes on as before.
 */
export async function checkOutForAddress(deps: Pick<FactoryStageRunnerDependencies, 'builds'>, run: StageRun, workspace: Workspace): Promise<CheckedOut> {
  const { job, itemBranch, pullRequest, log } = run;
  try {
    const build = await deps.builds.latest(job.project, buildRefs(itemBranch, pullRequest!.id));
    if (!build || !runFailed(build) || runIsForCommit(build, workspace.commit) === 'no') {
      return {};
    }
    const failed = await readFailedSteps(deps, job.project, build, log);
    return failed && failed.steps.length > 0 ? { failedPipeline: { build, failed } } : {};
  } catch (error) {
    log.warn({ err: error }, "could not look up the pull request's latest pipeline run; the address job goes on without it");
    return {};
  }
}
