// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type Stage, type ValidatedVersions } from '@sigil-factory/shared';
import type { FactoryVersion } from '../records/record.js';
import type { StageResult } from './judge.js';

/**
 * The report of a run of the reference suite: one JSON file, and the same as Markdown for
 * people. It holds the versions the run ran with, each case and stage with its status, time,
 * cost and every check, the totals, and what changed since the last run. Building it is pure;
 * the edge writes the files and hashes the JSON.
 */

export const REPORT_FORMAT = 'sigil-factory-reference-report';

export type CaseStatus = 'passed' | 'failed' | 'not attempted' | 'not covered';

export interface CaseReport {
  id: string;
  title: string;
  status: CaseStatus;
  /** Why a case did not pass, or why it was not attempted or not covered; null for one that passed. */
  reason: string | null;
  workItem: { id: number; type: string } | null;
  pullRequestId: number | null;
  durationMs: number;
  costUsd: number;
  stages: StageResult[];
}

export interface ReportVersions {
  factory: FactoryVersion;
  agentSdk: string | null;
  /** The Claude Code version the agent SDK package bundles, and the ones the jobs' transcripts reported. */
  claudeCode: { bundled: string | null; reported: string[] };
  /** The model each stage reported, and the version of the prompt it ran with: from the stage's last job. */
  stages: Partial<Record<Stage, { model: string | null; promptVersion: string | null }>>;
}

export interface ReferenceReport {
  format: typeof REPORT_FORMAT;
  formatVersion: 1;
  runId: string;
  startedAt: number;
  finishedAt: number;
  ranBy: string;
  organizationUrl: string;
  project: string;
  repo: string;
  fixtureVersion: string;
  versions: ReportVersions;
  /** True when every case passed, apart from the ones this project cannot run. Only such a run validates the versions. */
  passed: boolean;
  totals: {
    cases: Record<CaseStatus, number>;
    checks: { passed: number; failed: number };
    costUsd: number;
    durationMs: number;
  };
  cases: CaseReport[];
  /** The stages no case covered in this run, with why. */
  notCovered: { stage: Stage; reason: string }[];
  /** What changed since the last run; null when there was none. */
  sinceLastRun: { runId: string; finishedAt: number; changes: string[] } | null;
  cleanup: { kept: boolean; removed: string[]; leftBehind: { what: string; reason: string }[] };
}

/** A case's status from its stages: passed when every stage passed. */
export function caseStatus(stages: StageResult[]): 'passed' | 'failed' {
  return stages.length > 0 && stages.every((stage) => stage.status === 'passed') ? 'passed' : 'failed';
}

/** Why a case that ran did not pass, in a line: the first check that failed, and the step that stopped. */
export function failureReason(stages: StageResult[], stopped: string | null): string | null {
  const failed = stages.flatMap((stage) => stage.checks.filter((check) => !check.passed).map((check) => `${stage.stage}: ${check.name}: ${check.detail}`));
  if (failed.length === 0 && !stopped) {
    return null;
  }
  return [stopped ? `a step stopped: ${stopped}` : null, failed[0] ?? null].filter((part) => part !== null).join('; ');
}

export interface ReportInput {
  runId: string;
  startedAt: number;
  finishedAt: number;
  ranBy: string;
  organizationUrl: string;
  project: string;
  repo: string;
  fixtureVersion: string;
  factory: FactoryVersion;
  agentSdk: string | null;
  bundledClaudeCode: string | null;
  cases: CaseReport[];
  /** The stages no case runs anywhere (`NOT_COVERED`). */
  neverCovered: readonly { stage: Stage; reason: string }[];
  last: ReferenceReport | null;
  cleanup: ReferenceReport['cleanup'];
}

export function buildReport(input: ReportInput): ReferenceReport {
  const { cases } = input;
  const stages: ReportVersions['stages'] = {};
  for (const result of cases.flatMap((each) => each.stages)) {
    if (result.jobId !== null) {
      stages[result.stage] = { model: result.model, promptVersion: result.promptVersion };
    }
  }
  const reported = [...new Set(cases.flatMap((each) => each.stages.map((stage) => stage.claudeCodeVersion)).filter((version): version is string => version !== null))].sort();
  const versions: ReportVersions = { factory: input.factory, agentSdk: input.agentSdk, claudeCode: { bundled: input.bundledClaudeCode, reported }, stages };
  const count = (status: CaseStatus) => cases.filter((each) => each.status === status).length;
  const checks = cases.flatMap((each) => each.stages.flatMap((stage) => stage.checks));
  const notCovered = [
    ...input.neverCovered,
    ...cases.filter((each) => each.status === 'not covered').flatMap((each) => each.stages.map((stage) => ({ stage: stage.stage, reason: each.reason ?? 'it cannot run here' }))),
  ].sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage));
  const report: ReferenceReport = {
    format: REPORT_FORMAT,
    formatVersion: 1,
    runId: input.runId,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    ranBy: input.ranBy,
    organizationUrl: input.organizationUrl,
    project: input.project,
    repo: input.repo,
    fixtureVersion: input.fixtureVersion,
    versions,
    passed: count('passed') > 0 && count('failed') === 0 && count('not attempted') === 0,
    totals: {
      cases: { passed: count('passed'), failed: count('failed'), 'not attempted': count('not attempted'), 'not covered': count('not covered') },
      checks: { passed: checks.filter((check) => check.passed).length, failed: checks.filter((check) => !check.passed).length },
      costUsd: round(cases.reduce((sum, each) => sum + each.costUsd, 0)),
      durationMs: cases.reduce((sum, each) => sum + each.durationMs, 0),
    },
    cases,
    notCovered,
    sinceLastRun: null,
    cleanup: input.cleanup,
  };
  return { ...report, sinceLastRun: input.last ? { runId: input.last.runId, finishedAt: input.last.finishedAt, changes: changesSince(input.last, report) } : null };
}

const round = (usd: number) => Math.round(usd * 1e6) / 1e6;

/** What changed between the last run and this one, in words: versions, each case's status, and the totals. */
export function changesSince(last: ReferenceReport, now: ReferenceReport): string[] {
  const changes: string[] = [];
  const changed = (what: string, before: string | null, after: string | null) => {
    if (before !== after) {
      changes.push(`${what}: ${before ?? 'unknown'} then, ${after ?? 'unknown'} now`);
    }
  };
  changed('Factory version', last.versions.factory.version, now.versions.factory.version);
  changed('Factory commit', last.versions.factory.commit, now.versions.factory.commit);
  changed('Agent SDK', last.versions.agentSdk, now.versions.agentSdk);
  changed('Claude Code', last.versions.claudeCode.reported.join(', ') || null, now.versions.claudeCode.reported.join(', ') || null);
  for (const stage of STAGES) {
    const before = last.versions.stages[stage];
    const after = now.versions.stages[stage];
    if (before && after) {
      changed(`Model of ${stage}`, before.model, after.model);
      changed(`Prompt of ${stage}`, before.promptVersion, after.promptVersion);
    }
  }
  for (const each of now.cases) {
    const before = last.cases.find((other) => other.id === each.id);
    if (!before) {
      changes.push(`Case ${each.id} is new`);
    } else if (before.status !== each.status) {
      changes.push(`Case ${each.id}: ${before.status} then, ${each.status} now`);
    }
  }
  for (const gone of last.cases.filter((each) => !now.cases.some((other) => other.id === each.id))) {
    changes.push(`Case ${gone.id} is no longer in the suite`);
  }
  changes.push(`Cost: ${money(last.totals.costUsd)} then, ${money(now.totals.costUsd)} now`, `Time: ${minutes(last.totals.durationMs)} then, ${minutes(now.totals.durationMs)} now`);
  return changes;
}

const money = (usd: number) => `$${usd.toFixed(2)}`;
const minutes = (ms: number | null) => (ms === null ? '–' : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${(ms / 60_000).toFixed(1)} min`);
const iso = (at: number) => new Date(at).toISOString();

/** The report as its JSON file holds it: the bytes whose SHA-256 is printed and recorded. */
export const reportJson = (report: ReferenceReport) => storedReportJson(report);

/**
 * The JSON file again, from the report as `reference_runs` stores it. The column holds the
 * report as JSON, and reading JSON back and writing it out again keeps every key in its order
 * and every number and string as it was, so these are the bytes the file had, and their
 * SHA-256 is the one the run recorded. The Validation screen's download serves them, and says
 * so if they ever do not hash to it.
 */
export const storedReportJson = (stored: unknown) => `${JSON.stringify(stored, null, 2)}\n`;

/** The versions a run records, which become the validated versions when it passed. */
export function validatedVersionsOf(report: ReferenceReport): ValidatedVersions {
  const { versions } = report;
  return {
    factory: versions.factory,
    agentSdk: versions.agentSdk,
    // What the jobs reported running is what was validated; the bundled version stands in only when no transcript said.
    claudeCode: versions.claudeCode.reported.length > 0 ? versions.claudeCode.reported.join(', ') : versions.claudeCode.bundled,
    stages: versions.stages,
  };
}

/** Reads a stored report back, or null when what is stored is not one this factory wrote. */
export function readReport(value: unknown): ReferenceReport | null {
  return value !== null && typeof value === 'object' && (value as { format?: unknown }).format === REPORT_FORMAT ? (value as ReferenceReport) : null;
}

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** The report for people, from the same report as the JSON. */
export function reportMarkdown(report: ReferenceReport): string {
  const { versions, totals } = report;
  const lines = [
    `# Reference suite run ${report.runId}`,
    '',
    `**${report.passed ? 'Passed' : 'Did not pass'}.** Run by ${report.ranBy} in ${report.project} / ${report.repo} (${report.organizationUrl}), from ${iso(report.startedAt)} to ${iso(report.finishedAt)}, on version ${report.fixtureVersion} of the fixture.`,
    report.passed ? 'Every case passed, so these versions are now the validated versions.' : 'Not every case passed, so the validated versions are unchanged.',
    '',
    '## Versions',
    '',
    `- Factory: ${versions.factory.version ?? 'unknown version'}, commit ${versions.factory.commit ?? 'unknown (a checkout, not an installed package)'}`,
    `- Agent SDK: ${versions.agentSdk ?? 'unknown'}`,
    `- Claude Code: ${versions.claudeCode.reported.join(', ') || 'no job reported one'} (the SDK bundles ${versions.claudeCode.bundled ?? 'an unknown version'})`,
    '',
    '| Stage | Model reported | Prompt version |',
    '|---|---|---|',
    ...STAGES.filter((stage) => versions.stages[stage]).map((stage) => `| ${stage} | ${versions.stages[stage]!.model ?? 'none reported'} | ${versions.stages[stage]!.promptVersion ?? 'none'} |`),
    '',
    '## Totals',
    '',
    `${totals.cases.passed} passed, ${totals.cases.failed} failed, ${totals.cases['not attempted']} not attempted, ${totals.cases['not covered']} not covered. ${totals.checks.passed} checks passed, ${totals.checks.failed} failed. ${money(totals.costUsd)} in ${minutes(totals.durationMs)}.`,
    '',
    '## Cases',
  ];
  for (const each of report.cases) {
    lines.push(
      '',
      `### ${each.id}: ${each.status}`,
      '',
      each.title + '.',
      ...(each.reason ? ['', `Why: ${each.reason}.`] : []),
      ...(each.workItem ? ['', `Work item ${each.workItem.id} (${each.workItem.type})${each.pullRequestId !== null ? `, pull request ${each.pullRequestId}` : ''}. ${money(each.costUsd)} in ${minutes(each.durationMs)}.`] : []),
    );
    for (const stage of each.stages) {
      lines.push('', `#### ${stage.stage}: ${stage.status}`, '', `Job ${stage.jobId ?? 'none'}, ${minutes(stage.durationMs)}, ${money(stage.costUsd)}, model ${stage.model ?? 'none reported'}, prompt ${stage.promptVersion ?? 'none'}.`);
      if (stage.checks.length > 0) {
        lines.push('', '| Check | Result | Detail |', '|---|---|---|', ...stage.checks.map((check) => `| ${cell(check.name)} | ${check.passed ? 'passed' : 'FAILED'} | ${cell(check.detail)} |`));
      }
    }
  }
  lines.push('', '## Not covered', '', ...(report.notCovered.length === 0 ? ['Every stage was covered.'] : report.notCovered.map((entry) => `- ${entry.stage}: ${entry.reason}.`)));
  lines.push('', '## Since the last run', '');
  if (!report.sinceLastRun) {
    lines.push('This is the first run.');
  } else {
    lines.push(`Compared with run ${report.sinceLastRun.runId}, which finished ${iso(report.sinceLastRun.finishedAt)}:`, '', ...report.sinceLastRun.changes.map((change) => `- ${change}`));
  }
  const { cleanup } = report;
  lines.push('', '## Left behind', '');
  if (cleanup.kept) {
    lines.push('Run with --keep: the pull requests and the work items are open, and the branches in place.');
  }
  lines.push(...cleanup.removed.map((what) => `- Removed: ${what}`), ...cleanup.leftBehind.map((left) => `- LEFT BEHIND, remove by hand: ${left.what} (${left.reason})`));
  if (!cleanup.kept && cleanup.leftBehind.length === 0) {
    lines.push(cleanup.removed.length === 0 ? 'Nothing to remove.' : 'Nothing was left behind. The work items stay, closed, as the record of the run.');
  }
  return `${lines.join('\n')}\n`;
}
