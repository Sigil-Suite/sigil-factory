// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type Stage } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import {
  asksForIndependentTest,
  authorsUnreadableError,
  changeAuthors,
  checksTheChange,
  independenceRefusal,
  modelsLine,
  NO_AUTHORS,
  withIndependentTest,
  type ChangeAuthors,
  type JobOnRecord,
} from './independence.js';
import { withFactorySection } from './prompt-sections.js';
import { withSafetyImpact } from './safety-impact.js';

let ids = 0;
/** A job on record: a succeeded implement job on pull request 7 unless told otherwise. */
const job = (overrides: Partial<JobOnRecord> = {}): JobOnRecord => ({ id: `job-${(ids += 1)}`, stage: 'implement', status: 'succeeded', model: 'claude-opus-5-5', pullRequestId: 7, pushRecorded: false, ...overrides });
const authors = (writers: [Stage, string | null][], testers: (string | null)[] = []): ChangeAuthors => ({
  pullRequestId: 7,
  writers: writers.map(([stage, model], at) => ({ jobId: `w-${at}`, stage, model })),
  testers: testers.map((model, at) => ({ jobId: `t-${at}`, stage: 'test', model })),
});

describe('changeAuthors', () => {
  it('finds the implement, fix and address jobs that pushed to the pull request, with their models', () => {
    const implement = job({ model: 'claude-opus-5-5' });
    const fix = job({ stage: 'fix', model: 'claude-fable-5-2' });
    const address = job({ stage: 'address', model: 'claude-opus-5-5[1m]', pushRecorded: true });
    const review = job({ stage: 'review', model: 'claude-sonnet-5-5' });

    expect(changeAuthors([implement, fix, review, address], 'asking')).toEqual({
      pullRequestId: 7,
      writers: [
        { jobId: implement.id, stage: 'implement', model: 'claude-opus-5-5' },
        { jobId: fix.id, stage: 'fix', model: 'claude-fable-5-2' },
        { jobId: address.id, stage: 'address', model: 'claude-opus-5-5[1m]' },
      ],
      testers: [],
    });
  });

  it('counts a test job that pushed tests apart from the writers', () => {
    const tests = job({ stage: 'test', model: 'claude-sonnet-5-5', pushRecorded: true });

    expect(changeAuthors([job(), tests], 'asking').testers).toEqual([{ jobId: tests.id, stage: 'test', model: 'claude-sonnet-5-5' }]);
  });

  it('leaves out an address or a test job that succeeded without pushing, and every job that failed or did not finish', () => {
    const found = changeAuthors(
      [
        job({ model: 'claude-opus-5-5' }),
        job({ stage: 'address', model: 'claude-haiku-5-5' }),
        job({ stage: 'test', model: 'claude-haiku-5-5' }),
        job({ stage: 'implement', status: 'failed', model: 'claude-fable-5-2', pullRequestId: null }),
        job({ stage: 'fix', status: 'failed', model: 'claude-fable-5-2', pushRecorded: true }),
        job({ stage: 'fix', status: 'cancelled', model: 'claude-fable-5-2' }),
        job({ stage: 'fix', status: 'running', model: 'claude-fable-5-2', pullRequestId: null }),
      ],
      'asking',
    );

    expect(found.writers.map((writer) => writer.model)).toEqual(['claude-opus-5-5']);
    expect(found.testers).toEqual([]);
  });

  it('takes the last pull request a job opened or updated, and only the jobs on it', () => {
    const before = job({ model: 'claude-haiku-5-5', pullRequestId: 3 });
    const after = job({ model: 'claude-opus-5-5', pullRequestId: 9 });

    expect(changeAuthors([before, job({ stage: 'review', pullRequestId: 3 }), after], 'asking')).toEqual({ pullRequestId: 9, writers: [{ jobId: after.id, stage: 'implement', model: 'claude-opus-5-5' }], testers: [] });
  });

  it('leaves out the job that asks, and finds nobody where no job has a pull request', () => {
    const asking = job({ stage: 'review', pullRequestId: 11 });

    expect(changeAuthors([job(), asking], asking.id).pullRequestId).toBe(7);
    expect(changeAuthors([], 'asking')).toEqual(NO_AUTHORS);
    expect(changeAuthors([job({ stage: 'plan', pullRequestId: null })], 'asking')).toEqual(NO_AUTHORS);
  });

  it('leaves out a fix that ran no agent: it pushed a clean merge, and wrote nothing of its own', () => {
    const implement = job();
    const merge = job({ stage: 'fix', model: null, agentRan: false });

    expect(changeAuthors([implement, merge], 'asking').writers).toEqual([{ jobId: implement.id, stage: 'implement', model: 'claude-opus-5-5' }]);
    expect(modelsLine('review', 'claude-sonnet-5-5', changeAuthors([implement, merge], 'asking'))).toBe('Checked by claude-sonnet-5-5; written by claude-opus-5-5.');
  });

  it('keeps a writer whose model was not recorded, as unknown', () => {
    expect(changeAuthors([job({ model: null })], 'asking').writers).toEqual([{ jobId: expect.any(String), stage: 'implement', model: null }]);
  });
});

describe('independenceRefusal', () => {
  it('refuses a review on the model that implemented the change, naming the stage, the models and the way out', () => {
    expect(independenceRefusal('review', 'claude-opus-5-5', true, authors([['implement', 'claude-opus-5-5']]))).toBe(
      [
        'The review stage was not started: it would run on the model claude-opus-5-5, which wrote the change it would check on pull request 7. The change was written by claude-opus-5-5. The factory is set to have a change reviewed and tested by a different model from the one that wrote it (Independent checking is on), so that the check is not the same model agreeing with itself.',
        '',
        'Choose another model for the review stage, for example claude-sonnet-5-5 or claude-fable-5-2, on the Settings screen under Models, or with the admin command (`sigil-factory set-model review claude-sonnet-5-5`, or `override` for a project or a repo), then retry the job. Or an administrator can switch off "Independent checking" for this repo, its project or the whole factory.',
      ].join('\n'),
    );
  });

  it.each(['implement', 'fix', 'address'] as const)('refuses a review and a test job on the model of a %s job', (stage) => {
    const wrote = authors([
      ['implement', 'claude-haiku-5-5'],
      [stage, 'claude-fable-5-2'],
    ]);

    for (const checking of ['review', 'test'] as const) {
      expect(independenceRefusal(checking, 'claude-fable-5-2', true, wrote), checking).toContain(`The ${checking} stage was not started: it would run on the model claude-fable-5-2`);
      expect(independenceRefusal(checking, 'claude-sonnet-5-5', true, wrote), checking).toBeNull();
    }
  });

  it('holds a review against the model of a test job that pushed tests, and a test job not', () => {
    const wrote = authors([['implement', 'claude-opus-5-5']], ['claude-sonnet-5-5']);

    const refused = independenceRefusal('review', 'claude-sonnet-5-5', true, wrote);
    expect(refused).toContain('The change was written by claude-opus-5-5, and its tests by claude-sonnet-5-5.');
    // The suggestions leave out every model that wrote something.
    expect(refused).toContain('for example claude-fable-5-2 or claude-haiku-5-5');
    expect(independenceRefusal('test', 'claude-sonnet-5-5', true, wrote)).toBeNull();
  });

  it('compares models without a bracketed suffix, on either side', () => {
    expect(independenceRefusal('review', 'claude-opus-5-5[1m]', true, authors([['implement', 'claude-opus-5-5']]))).toContain('it would run on the model claude-opus-5-5[1m]');
    expect(independenceRefusal('test', 'claude-opus-5-5', true, authors([['implement', 'claude-opus-5-5[1m]']]))).toContain('The change was written by claude-opus-5-5[1m].');
  });

  it('does not count a writer whose model was not recorded as a match, and names it as unknown when another matches', () => {
    expect(independenceRefusal('review', 'claude-opus-5-5', true, authors([['implement', null]]))).toBeNull();
    expect(independenceRefusal('review', 'claude-opus-5-5', true, authors([['implement', null], ['fix', 'claude-opus-5-5']]))).toContain(
      'The change was written by claude-opus-5-5 and a model that was not recorded.',
    );
  });

  it('lets the job run with nobody on record, with the switch off, and for a stage that writes the change', () => {
    expect(independenceRefusal('review', 'claude-opus-5-5', true, NO_AUTHORS)).toBeNull();
    expect(independenceRefusal('review', 'claude-opus-5-5', false, authors([['implement', 'claude-opus-5-5']]))).toBeNull();
    for (const stage of STAGES.filter((stage) => !checksTheChange(stage))) {
      expect(independenceRefusal(stage, 'claude-opus-5-5', true, authors([['implement', 'claude-opus-5-5']])), stage).toBeNull();
    }
  });

  it('says of an automatic review that it was not started, and to ask for the review again', () => {
    const refused = independenceRefusal('review', 'claude-opus-5-5', true, authors([['implement', 'claude-opus-5-5']]), true);

    expect(refused).toMatch(/^The automatic review was not started: it would run on the model claude-opus-5-5/);
    expect(refused).toContain('then ask for the review again.');
  });

  it('still suggests a model when the writers used every suggestion', () => {
    const refused = independenceRefusal('review', 'claude-opus-5-5', true, authors([['implement', 'claude-opus-5-5'], ['fix', 'claude-sonnet-5-5'], ['fix', 'claude-fable-5-2']], ['claude-haiku-5-5']));

    expect(refused).toContain('for example one that did not write the change, on the Settings screen under Models, or with the admin command (`sigil-factory set-model review <model>`');
    expect(independenceRefusal('review', 'claude-opus-5-5', true, authors([['implement', 'claude-opus-5-5'], ['fix', 'claude-sonnet-5-5'], ['fix', 'claude-fable-5-2']]))).toContain('for example claude-haiku-5-5, on the Settings screen');
  });
});

describe('modelsLine', () => {
  it.each(['implement', 'fix', 'address'] as const)('names the model a %s job wrote the change on', (stage) => {
    expect(modelsLine(stage, 'claude-opus-5-5', NO_AUTHORS)).toBe('Written by claude-opus-5-5.');
  });

  it('names the model a review checked the change on, the models that wrote it, each once, and the tests', () => {
    expect(modelsLine('review', 'claude-sonnet-5-5', authors([['implement', 'claude-opus-5-5']]))).toBe('Checked by claude-sonnet-5-5; written by claude-opus-5-5.');
    expect(modelsLine('review', 'claude-sonnet-5-5', authors([['implement', 'claude-opus-5-5'], ['fix', 'claude-fable-5-2'], ['address', 'claude-opus-5-5[1m]'], ['fix', 'claude-haiku-5-5']], ['claude-fable-5-2']))).toBe(
      'Checked by claude-sonnet-5-5; written by claude-opus-5-5, claude-fable-5-2 and claude-haiku-5-5; tests written by claude-fable-5-2.',
    );
  });

  it('names the model a test job checked the change on and the models that wrote it, without the tests', () => {
    expect(modelsLine('test', 'claude-fable-5-2', authors([['implement', 'claude-opus-5-5']], ['claude-sonnet-5-5']))).toBe('Checked by claude-fable-5-2; written by claude-opus-5-5.');
  });

  it('says when a writer’s model was not recorded, and when no writer is on record', () => {
    expect(modelsLine('review', 'claude-sonnet-5-5', authors([['implement', null]]))).toBe('Checked by claude-sonnet-5-5; the model that wrote the change was not recorded.');
    expect(modelsLine('review', 'claude-sonnet-5-5', authors([['implement', null], ['fix', 'claude-opus-5-5']]))).toBe('Checked by claude-sonnet-5-5; written by claude-opus-5-5 and a model that was not recorded.');
    expect(modelsLine('test', 'claude-sonnet-5-5', NO_AUTHORS)).toBe('Checked by claude-sonnet-5-5; the factory has no record of the model that wrote the change.');
    expect(modelsLine('review', 'claude-sonnet-5-5', authors([], [null]))).toBe('Checked by claude-sonnet-5-5; the factory has no record of the model that wrote the change; tests written by a model that was not recorded.');
  });

  it.each(['triage', 'refine', 'plan', 'release-notes'] as const)('names no model for %s', (stage) => {
    expect(modelsLine(stage, 'claude-opus-5-5', authors([['implement', 'claude-opus-5-5']]))).toBeNull();
  });
});

describe('the test stage’s instructions for independent checking', () => {
  const base = { stage: 'test' as const, version: 'v1-test', instructions: 'Instructions for the test stage.' };

  it('are asked for by the test stage alone', () => {
    expect(STAGES.filter(asksForIndependentTest)).toEqual(['test']);
  });

  it('come after the stage’s own, with a version part of their own, while the switch is on', () => {
    const told = withIndependentTest(base, true, 'Read the work item first.\r\n');

    expect(told.instructions).toBe('Instructions for the test stage.\n\nRead the work item first.');
    expect(told.version).toMatch(/^v1-test\+independent-[0-9a-f]{8}$/);
    expect(withIndependentTest(base, true, 'Read the work item first.').version).toBe(told.version);
    expect(withIndependentTest(base, true, 'Read the code first.').version).not.toBe(told.version);
  });

  it('change nothing while the switch is off, or with no text', () => {
    expect(withIndependentTest(base, false, 'Read the work item first.')).toBe(base);
    expect(withIndependentTest(base, true, null)).toBe(base);
    expect(withIndependentTest(base, true, '  \n ')).toBe(base);
  });

  it('follow the safety impact section when both are given, in one order and one version', () => {
    const both = withIndependentTest(withSafetyImpact(base, true, 'Safety.'), true, 'Independent.');

    expect(both.instructions).toBe('Instructions for the test stage.\n\nSafety.\n\nIndependent.');
    expect(both.version).toBe(withFactorySection(withFactorySection(base, 'safety', 'Safety.'), 'independent', 'Independent.').version);
    expect(both.version).toMatch(/^v1-test\+safety-[0-9a-f]{8}\+independent-[0-9a-f]{8}$/);
  });
});

describe('authorsUnreadableError', () => {
  it('says the job did not start, why, and how to go on', () => {
    expect(authorsUnreadableError('review', 'database is locked')).toBe(
      [
        'The review stage was not started: the factory could not read its records of the jobs that wrote the change, so it cannot tell whether the review would run on a model that wrote it (Independent checking is on): database is locked',
        '',
        'Retry the job. Or an administrator can switch off "Independent checking" for this repo, its project or the whole factory.',
      ].join('\n'),
    );
  });
});
