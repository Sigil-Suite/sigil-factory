// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobStatus, Stage } from '@sigil-factory/shared';
import { verifiedNote } from '../stages/publish.js';
import { ALREADY_COVERED } from '../stages/test-report.js';
import { caseStages, type Check, type ReferenceCase } from './cases.js';

/**
 * Judges a case from what it left: the jobs its steps started, what each posted, and the
 * files the commits it pushed touched. Every check is structural: whether something is
 * there, never what an agent wrote word for word.
 */

/** A job of the case, as the factory's database holds it, with the Claude Code version its transcript reported. */
export interface ObservedJob {
  id: string;
  stage: Stage;
  status: JobStatus;
  model: string | null;
  promptVersion: string | null;
  claudeCodeVersion: string | null;
  pullRequestId: number | null;
  costUsd: number;
  durationMs: number | null;
  error: string | null;
  /** The comment the job posted on the work item as its result; null when it posted none. */
  resultComment: string | null;
  /** The agent's own final report, as its transcript recorded it; null when it recorded none. */
  answer?: string | null;
  /**
   * For a plan job where plans are kept in work items: the work item the plan is in, with its
   * Description. The comment then only links to it, so the sections are judged on the plan's text.
   */
  planItem?: { id: number; type: string; text: string } | null;
  /** The verification commands the job ran with. */
  verifyCommands: string[];
}

export interface CaseObservation {
  /** The jobs the case's steps started, oldest first. */
  jobs: ObservedJob[];
  /** The files the commits the case pushed touch; null when they could not be read. */
  changedFiles: string[] | null;
  /** Why a step stopped before its stages were done, when one did. */
  stopped: string | null;
}

export interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

export interface StageResult {
  stage: Stage;
  /** `not run`: no job of the stage started. */
  status: 'passed' | 'failed' | 'not run';
  jobId: string | null;
  durationMs: number | null;
  costUsd: number;
  model: string | null;
  promptVersion: string | null;
  claudeCodeVersion: string | null;
  checks: CheckResult[];
}

/** The section headings an answer may give a section: `## Verdict`, `**Verdict.**` or `1. **Verdict**`, in any case. */
export function hasSection(text: string, name: string): boolean {
  return sectionAt(text, name) >= 0;
}

/** Where the heading of section `name` starts in `text`, as `hasSection` finds it, or -1. */
function sectionAt(text: string, name: string): number {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = new RegExp(`(^|\\n)\\s*(?:[-*+]\\s+|\\d+[.)]\\s*)?(?:#{1,6}\\s*)?[*_]{0,3}\\s*${escaped}(?![a-z0-9])`, 'i').exec(text);
  return found ? found.index : -1;
}

/**
 * Whether `text` has its lead section `lead`: as a heading, or as the opening text before the
 * first of the `following` sections it has (before its end when it has none of them). A prompt
 * that opens its answer with a summary is often answered with the summary as a plain first
 * paragraph, which is what the summary is for, so its heading alone is not required. Seen live
 * on 26 November 2026: implement opened with its summary and no "Summary" label.
 */
export function hasLead(text: string, lead: string, following: readonly string[]): boolean {
  if (hasSection(text, lead)) {
    return true;
  }
  const starts = following.map((name) => sectionAt(text, name)).filter((at) => at >= 0);
  const end = starts.length > 0 ? Math.min(...starts) : text.length;
  return /\S/.test(text.slice(0, end));
}

/** Whether `file` matches `pattern`, where `*` stands for any run of characters but `/`. */
export function matchesPattern(file: string, pattern: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`^${source}$`).test(file);
}

const pass = (name: string, detail: string): CheckResult => ({ name, passed: true, detail });
const fail = (name: string, detail: string): CheckResult => ({ name, passed: false, detail });

function judgeCheck(check: Check, job: ObservedJob, changedFiles: string[] | null): CheckResult {
  const name = checkName(check);
  switch (check.kind) {
    case 'succeeded':
      return job.status === 'succeeded' ? pass(name, `job ${job.id}`) : fail(name, `the job ${job.status}${job.error ? `: ${job.error.split('\n')[0]}` : ''}`);
    case 'pull-request':
      return job.pullRequestId !== null ? pass(name, `pull request ${job.pullRequestId}`) : fail(name, 'the job recorded no pull request');
    case 'verified': {
      if (job.verifyCommands.length === 0) {
        return fail(name, 'the job ran with no verification commands');
      }
      const note = verifiedNote(job.verifyCommands);
      return job.resultComment?.includes(note) ? pass(name, job.verifyCommands.join(', ')) : fail(name, 'its comment does not say that verification passed');
    }
    case 'touches': {
      if (changedFiles === null) {
        return fail(name, 'the files the change touches could not be read');
      }
      const missing = check.files.filter((file) => !changedFiles.includes(file));
      return missing.length === 0 ? pass(name, filesText(changedFiles)) : fail(name, `it does not touch ${missing.join(', ')} (${filesText(changedFiles)})`);
    }
    case 'touches-matching': {
      if (changedFiles === null) {
        return fail(name, 'the files the change touches could not be read');
      }
      const matching = changedFiles.filter((file) => matchesPattern(file, check.pattern));
      return matching.length > 0 ? pass(name, matching.join(', ')) : fail(name, `no file it touches matches (${filesText(changedFiles)})`);
    }
    case 'tests-added-or-covered': {
      const comment = job.resultComment ?? '';
      if (comment.includes(ALREADY_COVERED)) {
        return pass(name, 'the change was already covered, so no tests were added');
      }
      const matching = (changedFiles ?? []).filter((file) => matchesPattern(file, check.pattern));
      if (matching.length === 0) {
        return fail(name, changedFiles === null ? 'the files the change touches could not be read' : `it added no tests and did not say the change was already covered (${filesText(changedFiles)})`);
      }
      return job.verifyCommands.length > 0 && comment.includes(verifiedNote(job.verifyCommands))
        ? pass(name, `added ${matching.join(', ')}; verification passed`)
        : fail(name, `it added ${matching.join(', ')}, but its comment does not say that verification passed`);
    }
    case 'sections': {
      if (check.in === 'answer' && !job.answer) {
        return fail(name, "the job's transcript holds no report from the agent");
      }
      const plan = check.in === 'answer' ? null : (job.planItem ?? null);
      if (check.in !== 'answer' && plan === null && job.resultComment === null) {
        return fail(name, 'the job posted no comment');
      }
      const text = check.in === 'answer' ? job.answer! : (plan?.text ?? job.resultComment ?? '');
      const where = plan ? ` (in ${plan.type} #${plan.id})` : check.in === 'answer' ? " (in the agent's report)" : '';
      const missing = [...(check.lead !== undefined && !hasLead(text, check.lead, check.names) ? [check.lead] : []), ...check.names.filter((section) => !hasSection(text, section))];
      const leadNote = check.lead !== undefined && !hasSection(text, check.lead) ? `; ${check.lead} as the opening text` : '';
      return missing.length === 0 ? pass(name, `all there${leadNote}${where}`) : fail(name, `missing: ${missing.join(', ')}${where}`);
    }
  }
}

const filesText = (files: string[]) => (files.length === 0 ? 'it touches no file' : `touches ${files.join(', ')}`);

/** Each stage of the case, judged by its checks against the stage's last job; a stage with no job fails every check. */
export function judgeStages(each: ReferenceCase, observed: CaseObservation): StageResult[] {
  return caseStages(each).map((stage) => {
    const job = observed.jobs.filter((candidate) => candidate.stage === stage).at(-1);
    const checks = each.checks[stage] ?? [];
    if (!job) {
      return {
        stage,
        status: 'not run',
        jobId: null,
        durationMs: null,
        costUsd: 0,
        model: null,
        promptVersion: null,
        claudeCodeVersion: null,
        checks: checks.map((check) => fail(checkName(check), observed.stopped ? `no job ran: ${observed.stopped}` : 'no job ran')),
      };
    }
    const results = checks.map((check) => judgeCheck(check, job, observed.changedFiles));
    return {
      stage,
      status: results.every((result) => result.passed) ? 'passed' : 'failed',
      jobId: job.id,
      durationMs: job.durationMs,
      costUsd: job.costUsd,
      model: job.model,
      promptVersion: job.promptVersion,
      claudeCodeVersion: job.claudeCodeVersion,
      checks: results,
    };
  });
}

/** What a check is called in the report, without the outcome it would be judged against. */
export function checkName(check: Check): string {
  switch (check.kind) {
    case 'succeeded':
      return 'the stage succeeded';
    case 'pull-request':
      return 'a pull request was opened or used';
    case 'verified':
      return 'verification passed before the push';
    case 'touches':
      return `the change touches ${check.files.join(', ')}`;
    case 'touches-matching':
      return `the change touches a file matching ${check.pattern}`;
    case 'tests-added-or-covered':
      return `tests matching ${check.pattern} were added and verified, or the change was already covered`;
    case 'sections':
      return `${check.in === 'answer' ? "the agent's report" : 'the comment'} has the sections ${[...(check.lead !== undefined ? [check.lead] : []), ...check.names].join(', ')}`;
  }
}
