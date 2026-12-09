// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { FAILED_STEP_LIMITS, runIsForCommit } from '../../stages/pipeline.js';
import type { FailedSteps } from '../../orchestrator/ports.js';
import { Skip, type Check } from '../runner.js';
import { API, service, type AdoLiveContext } from './context.js';

/** Pipeline runs: the latest run of the pushed branch, a failed run's log and its failed steps, and a finished run's errors and warnings. */

export const latestBuild = ({ project, branch, builds, found }: AdoLiveContext): Check => ({
  id: 'builds',
  service,
  title: 'The latest pipeline run of a branch is looked up, and it names the commit that was pushed',
  needs: ['push'],
  run: async () => {
    const { pullRequest, pushedCommit } = found;
    const refs = [`refs/heads/${branch}`, ...(pullRequest ? [`refs/pull/${pullRequest.id}/merge`] : [])];
    // A push starts a run only where the repo's pipeline builds this branch, and not at once: look for a while.
    let build = await builds.latest(project, refs);
    for (let looks = 0; !build && looks < 9; looks += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      build = await builds.latest(project, refs);
    }
    if (!build) {
      return 'no run for the branch after 45 seconds: the repo has no pipeline for it, so the commit a run names was not checked';
    }
    // A review matches a run to the commit it reviews, so the commit a run reports must be the one pushed.
    const matched = runIsForCommit(build, pushedCommit);
    if (matched !== 'yes') {
      throw new Error(
        `run ${build.number} on ${build.ref ?? 'an unknown ref'} reports the commit ${build.commit || '(none)'}${build.sourceCommit ? ` and the head ${build.sourceCommit}` : ''}, which ${matched === 'no' ? 'is not' : 'could not be matched to'} the pushed commit ${pushedCommit}`,
      );
    }
    return `run ${build.number} of "${build.pipeline}" on ${build.ref ?? 'an unknown ref'} names the pushed commit${build.sourceCommit ? ' as its head' : ''}`;
  },
});

export const failureLog = ({ client, project, builds }: AdoLiveContext): Check => ({
  id: 'failure-log',
  service,
  title: "A failed pipeline run's log is read",
  run: async () => {
    const failed = await client.get<{ value: { id: number; buildNumber?: string }[] }>('build/builds', { project, query: { resultFilter: 'failed', $top: 1, 'api-version': API } });
    const build = failed.value[0];
    if (!build) {
      throw new Skip(`no pipeline run has ever failed in ${project}, so there is no log to read`);
    }
    const log = await builds.failureLog(project, build.id);
    if (log.trim().length === 0) {
      throw new Error(`the log of failed run ${build.buildNumber ?? build.id} came back empty`);
    }
    return `run ${build.buildNumber ?? build.id}, ${log.split('\n').length} lines kept`;
  },
});

export const timelineIssues = ({ client, project, builds }: AdoLiveContext): Check => ({
  id: 'timeline-issues',
  service,
  title: "A finished pipeline run's errors and warnings are read from its timeline",
  run: async () => {
    // A run that ended with something to report is the most telling; any finished run will do.
    const finished = (resultFilter?: string) =>
      client.get<{ value: { id: number; buildNumber?: string }[] }>('build/builds', {
        project,
        query: { statusFilter: 'completed', ...(resultFilter ? { resultFilter } : {}), $top: 1, 'api-version': API },
      });
    const failed = (await finished('failed')).value[0];
    const build = failed ?? (await finished()).value[0];
    if (!build) {
      throw new Skip(`no pipeline run has ever finished in ${project}, so there is no timeline to read`);
    }
    const steps = await builds.issues(project, build.id);
    const count = steps.reduce((sum, step) => sum + step.issues.length, 0);
    // A failed run has at least the error of the step that failed. Reading none means the timeline is not shaped as the factory assumes.
    if (failed && !steps.some((step) => step.issues.some((issue) => issue.type === 'error'))) {
      throw new Error(`failed run ${build.buildNumber ?? build.id} was read as having no error on any step (${count} warnings on ${steps.length} steps)`);
    }
    if (steps.some((step) => step.step === 'unnamed')) {
      throw new Error(`run ${build.buildNumber ?? build.id} has issues on a step whose name could not be read`);
    }
    return `run ${build.buildNumber ?? build.id}${failed ? ' (failed)' : ''}, ${count} ${count === 1 ? 'issue' : 'issues'} on ${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`;
  },
});

export const failedSteps = ({ client, project, builds }: AdoLiveContext): Check => ({
  id: 'failed-steps',
  service,
  title: "A failed pipeline run's failed steps are read, each with its job and the end of its log",
  run: async () => {
    const failed = await client.get<{ value: { id: number; buildNumber?: string }[] }>('build/builds', { project, query: { statusFilter: 'completed', resultFilter: 'failed', $top: 10, 'api-version': API } });
    if (failed.value.length === 0) {
      throw new Skip(`no pipeline run has ever failed in ${project}, so there are no failed steps to read`);
    }
    // The latest failed run that has a failed step: one refused before it started has no timeline, and so none, which is read as none.
    let found: { build: (typeof failed.value)[number]; read: FailedSteps } | null = null;
    const withoutSteps: string[] = [];
    for (const build of failed.value) {
      // As a review and an address job read them.
      const read = await builds.failedSteps(project, build.id, FAILED_STEP_LIMITS);
      if (read.total > 0) {
        found = { build, read };
        break;
      }
      withoutSteps.push(String(build.buildNumber ?? build.id));
    }
    if (!found) {
      throw new Skip(`none of the ${failed.value.length} latest failed runs in ${project} has a failed step on its timeline (${withoutSteps.join(', ')})`);
    }
    const { build, read } = found;
    const name = build.buildNumber ?? build.id;
    if (read.steps.length !== Math.min(read.total, FAILED_STEP_LIMITS.steps)) {
      throw new Error(`run ${name} has ${read.total} failed steps, but ${read.steps.length} were read`);
    }
    if (read.steps.some((step) => step.step === 'unnamed')) {
      throw new Error(`run ${name} has a failed step whose name could not be read`);
    }
    if (read.steps.some((step) => step.logTail.length > FAILED_STEP_LIMITS.lines || step.logTail.length > step.logLines)) {
      throw new Error(`run ${name}: more of a step's log was kept than was asked for`);
    }
    // A task's parent on the timeline is the job it ran in. A step with no job means the timeline is not shaped as the factory assumes.
    if (read.steps.some((step) => step.job === null)) {
      throw new Error(`run ${name}: the job of a failed step could not be read from its parent record`);
    }
    if (read.steps.some((step) => step.logTail.some((line) => /^\d{4}-\d{2}-\d{2}T[\d:.]+Z /.test(line)))) {
      throw new Error(`run ${name}: a log line kept its timestamp`);
    }
    const first = read.steps[0]!;
    return `run ${name}: ${read.total} failed ${read.total === 1 ? 'step' : 'steps'}; the first, "${first.step}" in job "${first.job}", with ${first.logTail.length} of ${first.logLines} log lines kept and ${first.errors.length} ${first.errors.length === 1 ? 'error' : 'errors'}`;
  },
});

export const failedStepCommand = ({ client, project, builds }: AdoLiveContext): Check => ({
  id: 'failed-step-command',
  service,
  title: "A failed pipeline step's command is read from the head of its log, where its log shows it (bug 738)",
  run: async () => {
    const failed = await client.get<{ value: { id: number; buildNumber?: string }[] }>('build/builds', { project, query: { statusFilter: 'completed', resultFilter: 'failed', $top: 25, 'api-version': API } });
    const seen: string[] = [];
    for (const build of failed.value) {
      const read = await builds.failedSteps(project, build.id, FAILED_STEP_LIMITS);
      for (const step of read.steps) {
        const name = `run ${build.buildNumber ?? build.id}, "${step.step}"`;
        if (step.command === null) {
          seen.push(`${name}: none shown`);
          continue;
        }
        // What the factory reads must be the script, not the log's own lines around it.
        if (/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /m.test(step.command) || /^(?:\[command\]|=+ Starting Command Output)/m.test(step.command) || /^Script contents:/m.test(step.command)) {
          throw new Error(`${name}: the command read holds the log's own lines: ${JSON.stringify(step.command.slice(0, 200))}`);
        }
        return `${name}: ${JSON.stringify(step.command.split('\n')[0]!.slice(0, 120))}${step.command.includes('\n') ? ' and more lines' : ''}${seen.length > 0 ? `; before it, ${seen.join('; ')}` : ''}`;
      }
    }
    throw new Skip(`no failed step among the ${failed.value.length} latest failed runs in ${project} shows its command in its log${seen.length > 0 ? ` (${seen.join('; ')})` : ''}`);
  },
});
