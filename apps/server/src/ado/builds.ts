// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { BuildGateway, BuildInfo, BuildIssue, BuildStepIssues, FailedBuildStep, FailedSteps } from '../orchestrator/ports.js';
import type { AdoClient } from './client.js';
import { stepCommand } from './step-command.js';

const API_VERSION = '7.1';
/** How much of each failed step's log is passed on; build logs can run to many thousands of lines. */
const LOG_TAIL_LINES = 200;
/** At most this many failed steps are included. */
const MAX_FAILED_STEPS = 5;

interface RawBuild {
  id: number;
  buildNumber?: string;
  status?: string;
  result?: string;
  sourceBranch?: string;
  sourceVersion?: string;
  definition?: { name?: string };
  queueTime?: string;
  /** What started the run. For a run started for a pull request, `pr.sourceSha` is the head commit of its branch, when it is there. */
  triggerInfo?: Record<string, string | undefined>;
  /**
   * The run's variables as JSON text. For a run started for a pull request it holds
   * `system.pullRequest.sourceCommitId`, the head commit of its branch, also where
   * `triggerInfo` has no `pr.sourceSha`: seen live on 27 November 2026, on a run cancelled as it
   * started and on one that failed when it was queued.
   */
  parameters?: string;
  /** Why a run stopped before any step ran: the pipeline's YAML, or something it may not use. */
  validationResults?: { result?: string; message?: string }[];
}

interface RawTimelineRecord {
  id?: string;
  /** The record it sits under: a task's is its job, a job's its phase, a phase's its stage. */
  parentId?: string | null;
  type?: string;
  name?: string;
  result?: string;
  log?: { id?: number };
  issues?: { type?: string; message?: string }[];
}

/** Pipeline runs in Azure DevOps, as the fix and review stages need them. */
export class AdoBuilds implements BuildGateway {
  constructor(private readonly client: AdoClient) {}

  /** The most recently queued run on any of the given refs, or null if there is none. */
  async latest(project: string, refs: string[]): Promise<BuildInfo | null> {
    let latest: RawBuild | null = null;
    for (const ref of refs) {
      const page = await this.client.get<{ value: RawBuild[] }>('build/builds', {
        project,
        query: { branchName: ref, $top: 1, queryOrder: 'queueTimeDescending', 'api-version': API_VERSION },
      });
      const build = page.value[0];
      if (build && (!latest || (build.queueTime ?? '') > (latest.queueTime ?? ''))) {
        latest = build;
      }
    }
    if (!latest) {
      return null;
    }
    return {
      id: latest.id,
      number: latest.buildNumber ?? String(latest.id),
      pipeline: latest.definition?.name ?? '',
      finished: latest.status === 'completed',
      succeeded: latest.status === 'completed' && (latest.result === 'succeeded' || latest.result === 'partiallySucceeded'),
      result: latest.result ?? latest.status ?? 'unknown',
      commit: latest.sourceVersion ?? '',
      // Left out when Azure DevOps does not give them, so that a run reads as it always did.
      ...(latest.sourceBranch ? { ref: latest.sourceBranch } : {}),
      ...(sourceCommitOf(latest) ? { sourceCommit: sourceCommitOf(latest)! } : {}),
    };
  }

  /**
   * The run's timeline, or null when it has none: a run that stopped before any step ran, as
   * one does when its pipeline is not valid, is answered with no body at all (seen live on 27
   * November 2026, build 321). Then why it stopped is in the run's `validationResults`.
   */
  private async timeline(project: string, buildId: number, signal?: AbortSignal): Promise<RawTimelineRecord[] | null> {
    const timeline = await this.client.get<{ records?: RawTimelineRecord[] } | undefined>(`build/builds/${buildId}/timeline`, {
      project,
      query: { 'api-version': API_VERSION },
      ...(signal ? { signal } : {}),
    });
    return timeline?.records ?? null;
  }

  /** What Azure DevOps said when it refused to start the run, as errors and warnings. */
  private async validation(project: string, buildId: number): Promise<BuildIssue[]> {
    const build = await this.client.get<RawBuild>(`build/builds/${buildId}`, { project, query: { 'api-version': API_VERSION } });
    return (build.validationResults ?? [])
      .filter((check) => (check.result === 'error' || check.result === 'warning') && check.message)
      .map((check) => ({ type: check.result as BuildIssue['type'], message: check.message! }));
  }

  /**
   * What went wrong in a run, as text for the agent: for each failed step, the errors
   * Azure DevOps recorded, the command it ran as its log shows it (`stepCommand`, bug 738) and
   * the end of its log. Says so where it leaves lines out.
   */
  async failureLog(project: string, buildId: number): Promise<string> {
    const timeline = await this.timeline(project, buildId);
    if (timeline === null) {
      const refused = await this.validation(project, buildId);
      return [
        `The run stopped before any step ran, so it has no steps or logs.${refused.length > 0 ? ' Azure DevOps refused to start it:' : ' Azure DevOps gives no reason.'}`,
        ...refused.map((issue) => `- ${issue.type}: ${issue.message}`),
      ].join('\n');
    }
    const failed = timeline.filter((record) => record.type === 'Task' && record.result === 'failed');
    if (failed.length === 0) {
      return 'Azure DevOps reports no failed step for this run.';
    }

    const sections: string[] = [];
    for (const record of failed.slice(0, MAX_FAILED_STEPS)) {
      const errors = (record.issues ?? [])
        .filter((issue) => issue.type === 'error' && issue.message)
        .map((issue) => `- ${issue.message}`);
      let tail = '(no log is available for this step)';
      let command: string | null = null;
      if (record.log?.id !== undefined) {
        const lines = (await this.logLines(project, buildId, record.log.id)).map(stripTimestamp);
        const kept = lines.slice(-LOG_TAIL_LINES);
        command = stepCommand(lines);
        tail = [lines.length > kept.length ? `(the last ${kept.length} of ${lines.length} log lines)` : `(all ${lines.length} log lines)`, ...kept].join('\n');
      }
      const ran = command === null ? [] : ['Command, as its log shows it:', command];
      sections.push([`### Failed step: ${record.name ?? 'unnamed'}`, ...(errors.length > 0 ? ['Errors:', ...errors] : []), ...ran, 'Log:', tail].join('\n'));
    }
    if (failed.length > MAX_FAILED_STEPS) {
      sections.push(`(${failed.length - MAX_FAILED_STEPS} more failed steps are not shown.)`);
    }
    return sections.join('\n\n');
  }

  /**
   * The failed steps of a run, for review and address (story 712): the failed tasks of its
   * timeline, each with the name of the job record it sits under (`parentId`), the errors
   * recorded on it, the command its log shows it ran (`stepCommand`, bug 738), and the end of
   * its log. Logs are read only for the steps passed on, and not at all when no line is asked for
   * (the discovery tools' setting `discoveryLogLines` at 0, story 994). `signal` gives up every request.
   */
  async failedSteps(project: string, buildId: number, limits: { steps: number; lines: number }, signal?: AbortSignal): Promise<FailedSteps> {
    const timeline = await this.timeline(project, buildId, signal);
    if (timeline === null) {
      return { steps: [], total: 0 };
    }
    const byId = new Map(timeline.filter((record) => record.id).map((record) => [record.id!, record]));
    const failed = timeline.filter((record) => record.type === 'Task' && record.result === 'failed');
    const steps: FailedBuildStep[] = [];
    for (const record of failed.slice(0, limits.steps)) {
      const parent = record.parentId ? byId.get(record.parentId) : undefined;
      const lines = record.log?.id === undefined || limits.lines <= 0 ? [] : await this.logLines(project, buildId, record.log.id, signal);
      steps.push({
        step: record.name ?? 'unnamed',
        job: parent?.type === 'Job' && parent.name ? parent.name : null,
        errors: (record.issues ?? []).filter((issue) => issue.type === 'error' && issue.message).map((issue) => issue.message!),
        logTail: lines.slice(-limits.lines).map(stripTimestamp),
        logLines: lines.length,
        command: stepCommand(lines.map(stripTimestamp)),
      });
    }
    return { steps, total: failed.length };
  }

  /** The lines of one of a run's logs. */
  private async logLines(project: string, buildId: number, logId: number, signal?: AbortSignal): Promise<string[]> {
    const log = await this.client.get<{ value?: string[] }>(`build/builds/${buildId}/logs/${logId}`, { project, query: { 'api-version': API_VERSION }, ...(signal ? { signal } : {}) });
    return log.value ?? [];
  }

  /**
   * The errors and warnings on a run's timeline, for the review stage. Unlike `failureLog`
   * it reads any run, takes warnings as well as errors, reads no logs, and keeps the
   * records of jobs and stages too: what stops a job (a lost agent, a time limit) is
   * recorded on the job, not on a task.
   */
  async issues(project: string, buildId: number): Promise<BuildStepIssues[]> {
    const timeline = await this.timeline(project, buildId);
    if (timeline === null) {
      // A run with no timeline stopped before it started: what refused it is its only issue.
      const refused = await this.validation(project, buildId);
      return refused.length > 0 ? [{ step: VALIDATION_STEP, result: 'failed', issues: refused }] : [];
    }
    const steps: BuildStepIssues[] = [];
    for (const record of timeline) {
      const issues: BuildIssue[] = [];
      for (const issue of record.issues ?? []) {
        if ((issue.type === 'error' || issue.type === 'warning') && issue.message) {
          issues.push({ type: issue.type, message: issue.message });
        }
      }
      if (issues.length > 0) {
        steps.push({ step: record.name ?? 'unnamed', result: record.result ?? '', issues });
      }
    }
    return steps;
  }
}

/** What the issues of a run refused before it started are listed under. */
export const VALIDATION_STEP = 'Starting the run (the pipeline was not valid)';

/** The head commit of a pull request's branch that a run merged, from `triggerInfo` or, failing that, the run's variables. */
function sourceCommitOf(build: RawBuild): string | null {
  const fromTrigger = build.triggerInfo?.['pr.sourceSha'];
  if (fromTrigger) {
    return fromTrigger;
  }
  try {
    const variables: unknown = JSON.parse(build.parameters ?? '');
    const commit = variables && typeof variables === 'object' ? (variables as Record<string, unknown>)['system.pullRequest.sourceCommitId'] : undefined;
    return typeof commit === 'string' && commit ? commit : null;
  } catch {
    return null;
  }
}

/** Pipeline log lines start with an ISO timestamp, which is noise for the reader. */
const stripTimestamp = (line: string) => line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /, '');
