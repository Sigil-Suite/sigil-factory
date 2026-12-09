// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { NOT_COVERED } from './cases.js';
import type { StageResult } from './judge.js';
import { buildReport, caseStatus, changesSince, failureReason, readReport, reportJson, reportMarkdown, storedReportJson, validatedVersionsOf, type CaseReport, type ReportInput } from './report.js';

const START = Date.UTC(2026, 10, 26, 9, 0, 0);

const stage = (over: Partial<StageResult> = {}): StageResult => ({
  stage: 'implement',
  status: 'passed',
  jobId: 'job-implement',
  durationMs: 120_000,
  costUsd: 0.5,
  model: 'claude-opus-5-5',
  promptVersion: 'p-implement',
  claudeCodeVersion: '2.1.330',
  checks: [{ name: 'the stage succeeded', passed: true, detail: 'job job-implement' }],
  ...over,
});

const passedCase = (over: Partial<CaseReport> = {}): CaseReport => ({
  id: 'chain',
  title: 'A story',
  status: 'passed',
  reason: null,
  workItem: { id: 41, type: 'User Story' },
  pullRequestId: 7,
  durationMs: 600_000,
  costUsd: 0.75,
  stages: [stage({ stage: 'plan', jobId: 'job-plan', promptVersion: 'p-plan', costUsd: 0.25 }), stage()],
  ...over,
});

const input = (over: Partial<ReportInput> = {}): ReportInput => ({
  runId: 'run-2',
  startedAt: START,
  finishedAt: START + 3_600_000,
  ranBy: 'olga',
  organizationUrl: 'https://dev.azure.com/example',
  project: 'Contoso Labs',
  repo: 'Reference',
  fixtureVersion: '1',
  factory: { version: '0.2.0', commit: 'abcdef0123456789' },
  agentSdk: '0.3.330',
  bundledClaudeCode: '2.1.330',
  cases: [passedCase(), passedCase({ id: 'triage', title: 'A bug', status: 'not covered', reason: 'the project has no Bug type', workItem: null, pullRequestId: null, durationMs: 0, costUsd: 0, stages: [stage({ stage: 'triage', status: 'not run', jobId: null, checks: [], costUsd: 0, durationMs: null, model: null, promptVersion: null, claudeCodeVersion: null })] })],
  neverCovered: NOT_COVERED,
  last: null,
  cleanup: { kept: false, removed: ['pull request 7 in Reference (abandoned)', 'the branch factory/wi-41 in Reference'], leftBehind: [] },
  ...over,
});

describe('caseStatus and failureReason', () => {
  it('passes a case only when every stage passed', () => {
    expect(caseStatus([stage(), stage()])).toBe('passed');
    expect(caseStatus([stage(), stage({ status: 'failed' })])).toBe('failed');
    expect(caseStatus([])).toBe('failed');
  });

  it('says why in a line: the step that stopped and the first check that failed', () => {
    const failing = stage({ status: 'failed', checks: [{ name: 'the stage succeeded', passed: false, detail: 'the job failed' }] });
    expect(failureReason([stage()], null)).toBeNull();
    expect(failureReason([failing], null)).toBe('implement: the stage succeeded: the job failed');
    expect(failureReason([failing], 'implement failed')).toBe('a step stopped: implement failed; implement: the stage succeeded: the job failed');
    expect(failureReason([stage()], 'it did not finish in time')).toBe('a step stopped: it did not finish in time');
  });
});

describe('buildReport', () => {
  it('holds the versions, each case, the totals and what is not covered', () => {
    const report = buildReport(input());
    expect(report).toMatchObject({
      format: 'sigil-factory-reference-report',
      formatVersion: 1,
      runId: 'run-2',
      passed: true,
      versions: {
        factory: { version: '0.2.0', commit: 'abcdef0123456789' },
        agentSdk: '0.3.330',
        claudeCode: { bundled: '2.1.330', reported: ['2.1.330'] },
        stages: { plan: { model: 'claude-opus-5-5', promptVersion: 'p-plan' }, implement: { model: 'claude-opus-5-5', promptVersion: 'p-implement' } },
      },
      totals: { cases: { passed: 1, failed: 0, 'not attempted': 0, 'not covered': 1 }, checks: { passed: 2, failed: 0 }, costUsd: 0.75, durationMs: 600_000 },
      sinceLastRun: null,
    });
    expect(report.versions.stages.triage).toBeUndefined();
    expect(report.notCovered).toEqual([
      { stage: 'triage', reason: 'the project has no Bug type' },
      { stage: 'fix', reason: NOT_COVERED[0]!.reason },
    ]);
  });

  it('does not pass a run with a case that failed or was not attempted, or with no case that passed', () => {
    expect(buildReport(input({ cases: [passedCase(), passedCase({ id: 'tests', status: 'failed' })] })).passed).toBe(false);
    expect(buildReport(input({ cases: [passedCase(), passedCase({ id: 'tests', status: 'not attempted' })] })).passed).toBe(false);
    expect(buildReport(input({ cases: [passedCase({ status: 'not covered', reason: null })] })).passed).toBe(false);
    expect(buildReport(input({ cases: [passedCase({ status: 'not covered', reason: null })] })).notCovered[0]).toEqual({ stage: 'plan', reason: 'it cannot run here' });
  });

  it('compares itself with the last run', () => {
    const last = buildReport(input({ runId: 'run-1', finishedAt: START - 86_400_000 }));
    const report = buildReport(input({ last, factory: { version: '0.2.1', commit: '1234567890abcdef' } }));
    expect(report.sinceLastRun).toEqual({
      runId: 'run-1',
      finishedAt: START - 86_400_000,
      changes: ['Factory version: 0.2.0 then, 0.2.1 now', 'Factory commit: abcdef0123456789 then, 1234567890abcdef now', 'Cost: $0.75 then, $0.75 now', 'Time: 10.0 min then, 10.0 min now'],
    });
  });
});

describe('changesSince', () => {
  it('names changed versions, models, prompts and case statuses, and cases that came or went', () => {
    const last = buildReport(input({ runId: 'run-1' }));
    const now = buildReport(
      input({
        agentSdk: '0.3.331',
        cases: [
          passedCase({ status: 'failed', durationMs: 30_000, costUsd: 1, stages: [stage({ stage: 'plan', jobId: 'p', model: 'claude-sonnet-5-5', promptVersion: 'p-plan-2', claudeCodeVersion: '2.1.331' }), stage({ jobId: 'i' })] }),
          passedCase({ id: 'release-notes', stages: [] }),
        ],
      }),
    );
    expect(changesSince(last, now)).toEqual([
      'Agent SDK: 0.3.330 then, 0.3.331 now',
      'Claude Code: 2.1.330 then, 2.1.330, 2.1.331 now',
      'Model of plan: claude-opus-5-5 then, claude-sonnet-5-5 now',
      'Prompt of plan: p-plan then, p-plan-2 now',
      'Case chain: passed then, failed now',
      'Case release-notes is new',
      'Case triage is no longer in the suite',
      'Cost: $0.75 then, $1.75 now',
      'Time: 10.0 min then, 10.5 min now',
    ]);
  });

  it('says what it does not know as unknown', () => {
    const last = buildReport(input({ runId: 'run-1', factory: { version: null, commit: null }, cases: [] }));
    const now = buildReport(input({ cases: [] }));
    expect(changesSince(last, now).slice(0, 3)).toEqual(['Factory version: unknown then, 0.2.0 now', 'Factory commit: unknown then, abcdef0123456789 now', 'Cost: $0.00 then, $0.00 now']);
  });
});

describe('validatedVersionsOf and readReport', () => {
  it('records what the jobs reported running, and the bundled Claude Code only when none did', () => {
    // The SDK bundles another version than the jobs reported, so the two can be told apart.
    const report = buildReport(input({ bundledClaudeCode: '2.1.300' }));
    expect(validatedVersionsOf(report)).toEqual({ factory: report.versions.factory, agentSdk: '0.3.330', claudeCode: '2.1.330', stages: report.versions.stages });
    const two = buildReport(input({ bundledClaudeCode: '2.1.300', cases: [passedCase({ stages: [stage(), stage({ stage: 'review', claudeCodeVersion: '2.1.331' })] })] }));
    expect(validatedVersionsOf(two).claudeCode).toBe('2.1.330, 2.1.331');
    const silent = buildReport(input({ bundledClaudeCode: '2.1.300', cases: [passedCase({ stages: [stage({ claudeCodeVersion: null })] })] }));
    expect(validatedVersionsOf(silent).claudeCode).toBe('2.1.300');
  });

  it('reads back only a report this factory wrote', () => {
    const report = buildReport(input());
    expect(readReport(JSON.parse(reportJson(report)))).toEqual(report);
    expect(readReport({ format: 'other' })).toBeNull();
    expect(readReport(null)).toBeNull();
    expect(reportJson(report).endsWith('}\n')).toBe(true);
  });

  it('writes the JSON file again, byte for byte, from the report once it has been through JSON, as the database column holds it', () => {
    // A report with what JSON could change: text outside ASCII, a quote and a line break, and fractions of a dollar.
    const report = buildReport(input({ ranBy: 'Zoë "olga" Müller', cases: [passedCase({ title: 'Ein Fall\nmit Umlauten', costUsd: 0.1 + 0.2 })] }));
    const stored = JSON.parse(JSON.stringify(report)) as unknown;
    expect(storedReportJson(stored)).toBe(reportJson(report));
  });
});

describe('reportMarkdown', () => {
  it('shows the versions, the totals, each case and stage with every check, and what was removed', () => {
    const markdown = reportMarkdown(buildReport(input()));
    expect(markdown).toContain('# Reference suite run run-2');
    expect(markdown).toContain('**Passed.** Run by olga in Contoso Labs / Reference (https://dev.azure.com/example), from 2026-11-26T09:00:00.000Z to 2026-11-26T10:00:00.000Z, on version 1 of the fixture.');
    expect(markdown).toContain('Every case passed, so these versions are now the validated versions.');
    expect(markdown).toContain('- Factory: 0.2.0, commit abcdef0123456789');
    expect(markdown).toContain('- Claude Code: 2.1.330 (the SDK bundles 2.1.330)');
    expect(markdown).toContain('| plan | claude-opus-5-5 | p-plan |');
    expect(markdown).toContain('1 passed, 0 failed, 0 not attempted, 1 not covered. 2 checks passed, 0 failed. $0.75 in 10.0 min.');
    expect(markdown).toContain('### chain: passed\n\nA story.\n\nWork item 41 (User Story), pull request 7. $0.75 in 10.0 min.');
    expect(markdown).toContain('#### implement: passed\n\nJob job-implement, 2.0 min, $0.50, model claude-opus-5-5, prompt p-implement.');
    expect(markdown).toContain('| the stage succeeded | passed | job job-implement |');
    expect(markdown).toContain('### triage: not covered\n\nA bug.\n\nWhy: the project has no Bug type.');
    expect(markdown).toContain('#### triage: not run\n\nJob none, –, $0.00, model none reported, prompt none.');
    expect(markdown).toContain('- fix: it starts from a failed pipeline run');
    expect(markdown).toContain('This is the first run.');
    expect(markdown).toContain('- Removed: pull request 7 in Reference (abandoned)\n- Removed: the branch factory/wi-41 in Reference\nNothing was left behind. The work items stay, closed, as the record of the run.');
  });

  it('says a run did not pass, what is unknown, what changed since the last run, and what was left behind', () => {
    const last = buildReport(input({ runId: 'run-1' }));
    const failing = stage({ status: 'failed', model: null, promptVersion: null, checks: [{ name: 'a | b', passed: false, detail: 'line one\nline two' }] });
    const markdown = reportMarkdown(
      buildReport(
        input({
          last,
          factory: { version: null, commit: null },
          agentSdk: null,
          bundledClaudeCode: null,
          cases: [passedCase({ status: 'failed', reason: 'implement: a | b: line one', pullRequestId: null, stages: [failing] })],
          neverCovered: [],
          cleanup: { kept: false, removed: [], leftBehind: [{ what: 'the branch factory/wi-41 in Reference', reason: 'HTTP 403' }] },
        }),
      ),
    );
    expect(markdown).toContain('**Did not pass.**');
    expect(markdown).toContain('Not every case passed, so the validated versions are unchanged.');
    expect(markdown).toContain('- Factory: unknown version, commit unknown (a checkout, not an installed package)');
    expect(markdown).toContain('- Agent SDK: unknown');
    expect(markdown).toContain('- Claude Code: 2.1.330 (the SDK bundles an unknown version)');
    expect(markdown).toContain('| implement | none reported | none |');
    expect(markdown).toContain('Work item 41 (User Story). $0.75');
    expect(markdown).toContain('| a \\| b | FAILED | line one line two |');
    expect(markdown).toContain('Every stage was covered.');
    expect(markdown).toContain('Compared with run run-1, which finished 2026-11-26T10:00:00.000Z:\n\n- Factory version: 0.2.0 then, unknown now');
    expect(markdown).toContain('- LEFT BEHIND, remove by hand: the branch factory/wi-41 in Reference (HTTP 403)');
    // Something was left behind, so neither all-clear is given.
    expect(markdown).not.toContain('Nothing to remove.');
    expect(markdown).not.toContain('Nothing was left behind.');
  });

  it('says what --keep left, and when there was nothing to remove', () => {
    const kept = reportMarkdown(buildReport(input({ cleanup: { kept: true, removed: [], leftBehind: [] } })));
    expect(kept).toContain('Run with --keep: the pull requests and the work items are open, and the branches in place.');
    const none = reportMarkdown(buildReport(input({ cases: [passedCase({ workItem: null, stages: [stage({ checks: [] })] })], cleanup: { kept: false, removed: [], leftBehind: [] } })));
    expect(none).toContain('Nothing to remove.');
    expect(none).not.toContain('| Check |');
    expect(none).toContain('### chain: passed\n\nA story.\n\n#### implement');
  });
});
