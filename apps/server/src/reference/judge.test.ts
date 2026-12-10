// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { REFERENCE_CASES, type ReferenceCase } from './cases.js';
import { checkName, hasLead, hasSection, judgeStages, matchesPattern, type CaseObservation, type ObservedJob } from './judge.js';
import { ALREADY_COVERED } from '../stages/test-report.js';

const job = (over: Partial<ObservedJob> = {}): ObservedJob => ({
  id: 'job-1',
  stage: 'implement',
  status: 'succeeded',
  model: 'claude-opus-5-5',
  promptVersion: 'abc123',
  claudeCodeVersion: '2.1.330',
  pullRequestId: 7,
  costUsd: 0.25,
  durationMs: 60_000,
  error: null,
  resultComment: '## Implementation\n\nOpened pull request 7. Verification passed: `npm test`.\n\n**Summary.** Done.\n\n**Changes.** lib/tasks.js\n\n**Verification.** npm test',
  verifyCommands: ['npm test'],
  ...over,
});

const implementing: ReferenceCase = {
  id: 'implement',
  title: 'Implement',
  workItem: { kind: 'requirement', title: 'Do it', description: 'Please.' },
  steps: [{ addTags: ['factory:implement'], stages: ['implement'] }],
  checks: {
    implement: [
      { kind: 'succeeded' },
      { kind: 'pull-request' },
      { kind: 'verified' },
      { kind: 'touches', files: ['lib/tasks.js'] },
      { kind: 'touches-matching', pattern: 'lib/*.test.js' },
      { kind: 'sections', names: ['Summary', 'Changes', 'Verification'] },
    ],
  },
};

const observe = (over: Partial<CaseObservation> = {}): CaseObservation => ({ jobs: [job()], changedFiles: ['lib/tasks.js', 'lib/tasks.test.js'], stopped: null, ...over });
const failed = (observation: CaseObservation, each = implementing) =>
  judgeStages(each, observation)
    .flatMap((stage) => stage.checks)
    .filter((check) => !check.passed)
    .map((check) => `${check.name}: ${check.detail}`);

describe('hasSection', () => {
  it('finds a section written as a heading, in bold, or in a numbered list, in any case', () => {
    expect(hasSection('## Verdict\nReady.', 'Verdict')).toBe(true);
    expect(hasSection('Intro\n\n**Verdict.** Ready.', 'Verdict')).toBe(true);
    expect(hasSection('1. **Likely cause.** lib/text.js', 'Likely cause')).toBe(true);
    expect(hasSection('- __tests added__: two', 'Tests added')).toBe(true);
    expect(hasSection('**Thread 4: changed.**', 'Thread')).toBe(true);
  });

  it('does not take a word in the middle of a sentence for a section', () => {
    expect(hasSection('The verdict is that it is ready.', 'Verdict')).toBe(false);
    expect(hasSection('## Verdicts', 'Verdict')).toBe(false);
    expect(hasSection('## Summary (a+b)', 'Summary (a+b)')).toBe(true);
  });
});

describe('hasLead', () => {
  it('takes the lead section as a heading, wherever it is', () => {
    expect(hasLead('## Changes\nx\n\n**Summary.** s', 'Summary', ['Changes'])).toBe(true);
  });

  it('takes the opening text before the first following section for the lead, as implement wrote it live', () => {
    const live = '## Implementation\n\nOpened draft pull request !139. Verification passed: `npm test`.\n\n`TaskList` now has a `remaining()` method.\n\n## Changes\n\n- lib/tasks.js\n\n## Verification\n\nnpm test';
    expect(hasLead(live, 'Summary', ['Changes', 'Verification'])).toBe(true);
    expect(hasLead('Some text first.\n\n**What changed for users.** x', 'Summary', ['What changed for users'])).toBe(true);
  });

  it('takes any text for the lead when none of the following sections is there, and nothing for nothing', () => {
    expect(hasLead('Only a line.', 'Summary', ['Changes'])).toBe(true);
    expect(hasLead('Only a line.', 'Summary', [])).toBe(true);
    expect(hasLead('  \n ', 'Summary', [])).toBe(false);
  });

  it('finds no lead when the first following section comes first', () => {
    expect(hasLead('## Changes\n\nlib/tasks.js', 'Summary', ['Changes'])).toBe(false);
    expect(hasLead('\n**Verification.** ok\n## Changes', 'Summary', ['Changes', 'Verification'])).toBe(false);
  });
});

describe('a check that the test stage added tests or found the change covered', () => {
  const testing: ReferenceCase = { ...implementing, steps: [{ addTags: ['factory:test'], stages: ['test'] }], checks: { test: [{ kind: 'tests-added-or-covered', pattern: 'lib/*.test.js' }] } };
  const judged = (over: Partial<ObservedJob>, changedFiles: string[] | null) => judgeStages(testing, observe({ jobs: [job({ stage: 'test', ...over })], changedFiles }))[0]!.checks[0]!;

  it('passes when tests were added and verification passed', () => {
    expect(judged({}, ['lib/tasks.test.js'])).toEqual({ name: 'tests matching lib/*.test.js were added and verified, or the change was already covered', passed: true, detail: 'added lib/tasks.test.js; verification passed' });
  });

  it('passes when the factory said the change was already covered, as the test stage wrote it live', () => {
    const comment = `## Tests added\n\nNo tests were added to pull request [!141](https://example.test/141): ${ALREADY_COVERED}\n\n**Summary.** Covered.`;
    expect(judged({ resultComment: comment }, [])).toMatchObject({ passed: true, detail: 'the change was already covered, so no tests were added' });
  });

  it('fails when nothing was added and nothing was said, or the files could not be read', () => {
    expect(judged({ resultComment: '## Tests added\n\nDone.' }, [])).toMatchObject({ passed: false, detail: 'it added no tests and did not say the change was already covered (it touches no file)' });
    expect(judged({ resultComment: '## Tests added\n\nDone.' }, null)).toMatchObject({ passed: false, detail: 'the files the change touches could not be read' });
  });

  it('fails when tests were added without verification passing', () => {
    expect(judged({ resultComment: '## Tests added\n\nDone.' }, ['lib/text.test.js'])).toMatchObject({ passed: false, detail: 'it added lib/text.test.js, but its comment does not say that verification passed' });
    expect(judged({ verifyCommands: [] }, ['lib/text.test.js'])).toMatchObject({ passed: false });
  });
});

describe('a sections check with a lead summary', () => {
  const leading: ReferenceCase = { ...implementing, checks: { implement: [{ kind: 'sections', lead: 'Summary', names: ['Changes', 'Verification'] }] } };
  const judged = (resultComment: string) => judgeStages(leading, observe({ jobs: [job({ resultComment })] }))[0]!.checks[0]!;

  it('passes with the summary as the opening text, and says so', () => {
    expect(judged('It works now.\n\n## Changes\nx\n\n## Verification\nok')).toEqual({ name: 'the comment has the sections Summary, Changes, Verification', passed: true, detail: 'all there; Summary as the opening text' });
  });

  it('passes with the summary as a heading', () => {
    expect(judged('**Summary.** It works.\n**Changes.** x\n**Verification.** ok').detail).toBe('all there');
  });

  it('fails naming the summary when nothing comes before the first section, and any other section missing', () => {
    expect(judged('## Changes\nx')).toMatchObject({ passed: false, detail: 'missing: Summary, Verification' });
  });
});

describe('a sections check where the plan is kept in a work item', () => {
  const planning: ReferenceCase = { ...implementing, checks: { implement: [{ kind: 'sections', lead: 'Summary', names: ['Changes'] }] } };
  // The comment only links to the plan, as the plan stage's note does.
  const note = 'The implementation plan is in [Plan #301](https://example.test/301) (Draft).';
  const judged = (planItem: ObservedJob['planItem'], resultComment: string | null = note) => judgeStages(planning, observe({ jobs: [job({ resultComment, planItem })] }))[0]!.checks[0]!;

  it("judges the sections on the plan's own text, and says where it read them", () => {
    expect(judged({ id: 301, type: 'Plan', text: '**Summary.** Add a due date.\n\n**Changes.** lib/tasks.js' })).toEqual({
      name: 'the comment has the sections Summary, Changes',
      passed: true,
      detail: 'all there (in Plan #301)',
    });
  });

  it("fails naming what the plan's text lacks, and where", () => {
    expect(judged({ id: 301, type: 'Plan', text: 'Only a line.' })).toMatchObject({ passed: false, detail: 'missing: Changes (in Plan #301)' });
  });

  it('judges the plan even when no comment was posted', () => {
    expect(judged({ id: 9, type: 'Task', text: 'Do it.\n\n## Changes\nx' }, null)).toMatchObject({ passed: true, detail: 'all there; Summary as the opening text (in Task #9)' });
  });

  it('judges the comment where there is no plan work item, as before', () => {
    expect(judged(null)).toMatchObject({ passed: false, detail: 'missing: Changes' });
    expect(judged(undefined, '**Summary.** s\n\n**Changes.** c').detail).toBe('all there');
  });
});

describe('matchesPattern', () => {
  it('takes a star for any run of characters but a slash', () => {
    expect(matchesPattern('lib/tasks.test.js', 'lib/*.test.js')).toBe(true);
    expect(matchesPattern('lib/deep/tasks.test.js', 'lib/*.test.js')).toBe(false);
    expect(matchesPattern('lib/tasks.js', 'lib/*.test.js')).toBe(false);
    expect(matchesPattern('libXtasks.test.js', 'lib/*.test.js')).toBe(false);
    // A dot is a dot, not any character.
    expect(matchesPattern('lib/tasksXtestXjs', 'lib/*.test.js')).toBe(false);
  });
});

describe('judgeStages', () => {
  it('passes a stage whose last job passes every check', () => {
    const [stage] = judgeStages(implementing, observe());
    expect(stage).toMatchObject({ stage: 'implement', status: 'passed', jobId: 'job-1', model: 'claude-opus-5-5', promptVersion: 'abc123', claudeCodeVersion: '2.1.330', costUsd: 0.25, durationMs: 60_000 });
    expect(stage!.checks.map((check) => check.passed)).toEqual([true, true, true, true, true, true]);
    expect(stage!.checks[4]!.detail).toBe('lib/tasks.test.js');
  });

  it('fails each check with why: a failed job, no pull request, no verification, missing files and sections', () => {
    expect(
      failed(observe({ jobs: [job({ status: 'failed', error: 'The agent stopped.\nmore', pullRequestId: null, verifyCommands: [], resultComment: '## Implementation\n\nNothing.' })], changedFiles: ['README.md'] })),
    ).toEqual([
      'the stage succeeded: the job failed: The agent stopped.',
      'a pull request was opened or used: the job recorded no pull request',
      'verification passed before the push: the job ran with no verification commands',
      'the change touches lib/tasks.js: it does not touch lib/tasks.js (touches README.md)',
      'the change touches a file matching lib/*.test.js: no file it touches matches (touches README.md)',
      'the comment has the sections Summary, Changes, Verification: missing: Summary, Changes, Verification',
    ]);
  });

  it('fails verification that the comment does not report, and a job that posted no comment', () => {
    expect(failed(observe({ jobs: [job({ status: 'cancelled', resultComment: null })], changedFiles: [] }))).toEqual([
      'the stage succeeded: the job cancelled',
      'verification passed before the push: its comment does not say that verification passed',
      'the change touches lib/tasks.js: it does not touch lib/tasks.js (it touches no file)',
      'the change touches a file matching lib/*.test.js: no file it touches matches (it touches no file)',
      'the comment has the sections Summary, Changes, Verification: the job posted no comment',
    ]);
  });

  it('fails the file checks when the files could not be read', () => {
    expect(failed(observe({ changedFiles: null }))).toEqual([
      'the change touches lib/tasks.js: the files the change touches could not be read',
      'the change touches a file matching lib/*.test.js: the files the change touches could not be read',
    ]);
  });

  it('passes a stage the case gives no checks, once its job ran', () => {
    const unchecked: ReferenceCase = { ...implementing, checks: {} };
    expect(judgeStages(unchecked, observe())[0]).toMatchObject({ status: 'passed', checks: [] });
  });

  it('judges a stage by its last job', () => {
    const [stage] = judgeStages(implementing, observe({ jobs: [job({ id: 'first', status: 'failed' }), job({ id: 'second' })] }));
    expect(stage).toMatchObject({ jobId: 'second', status: 'passed' });
  });

  it('fails every check of a stage that never ran, saying why the step stopped', () => {
    const [stage] = judgeStages(implementing, observe({ jobs: [], stopped: 'implement failed' }));
    expect(stage).toMatchObject({ status: 'not run', jobId: null, costUsd: 0, model: null });
    expect(stage!.checks.every((check) => !check.passed && check.detail === 'no job ran: implement failed')).toBe(true);
    expect(judgeStages(implementing, observe({ jobs: [] }))[0]!.checks[0]!.detail).toBe('no job ran');
  });

  it('judges the suite\'s own chain stage by stage', () => {
    const chain = REFERENCE_CASES[0]!;
    const comment = '**Proposed description.** x\n**Proposed acceptance criteria.** y\n**Summary.** s\n**Changes.** c\n**Verification.** Verification passed: `npm test`.\n**Verdict.** Ready.';
    const jobs = (['refine', 'plan', 'implement', 'review'] as const).map((stage) => job({ id: stage, stage, resultComment: comment, answer: comment }));
    const stages = judgeStages(chain, observe({ jobs }));
    expect(stages.map((stage) => `${stage.stage} ${stage.status}`)).toEqual(['refine passed', 'plan passed', 'implement passed', 'review passed']);
  });

  it('takes a review whose comment is the verdict alone, with no heading, as review.md asks for it, and fails an empty one (bug 755)', () => {
    const chain = REFERENCE_CASES[0]!;
    const judged = (resultComment: string) => judgeStages(chain, observe({ jobs: [job({ id: 'review', stage: 'review', resultComment })] })).find((stage) => stage.stage === 'review')!.checks.at(-1)!;

    expect(judged('The change is ready to merge: remaining() counts the open tasks, and its tests cover an empty list.')).toMatchObject({ passed: true, detail: 'all there; Verdict as the opening text' });
    expect(judged('## Verdict\n\nReady to merge.')).toMatchObject({ passed: true, detail: 'all there' });
    expect(judged('  \n')).toMatchObject({ passed: false, detail: 'missing: Verdict' });
  });

  it("judges implement's sections on the agent's report, which its comment carries only the summary of", () => {
    const chain = REFERENCE_CASES[0]!;
    const report = '**Summary.** s\n**Changes.** c\n**Verification.** v';
    const judged = (answer: string | null) =>
      judgeStages(chain, observe({ jobs: [job({ id: 'implement', stage: 'implement', resultComment: `Verification passed: \`npm test\`.\n\ns`, answer })] })).find((stage) => stage.stage === 'implement')!.checks.at(-1)!;

    expect(judged(report)).toMatchObject({ name: "the agent's report has the sections Summary, Changes, Verification", passed: true, detail: "all there (in the agent's report)" });
    expect(judged('**Summary.** s')).toMatchObject({ passed: false, detail: "missing: Changes, Verification (in the agent's report)" });
    expect(judged(null)).toMatchObject({ passed: false, detail: "the job's transcript holds no report from the agent" });
  });

  it('names a check as the report shows it', () => {
    expect(implementing.checks.implement!.map(checkName)).toEqual([
      'the stage succeeded',
      'a pull request was opened or used',
      'verification passed before the push',
      'the change touches lib/tasks.js',
      'the change touches a file matching lib/*.test.js',
      'the comment has the sections Summary, Changes, Verification',
    ]);
  });
});
