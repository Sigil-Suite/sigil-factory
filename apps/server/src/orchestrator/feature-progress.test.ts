// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import { bugTriageReady, dollars, runRetry, runningTotalLine, runTotals, RUNNING_TOTAL_START, withFeatureRunTotals, withRunningTotal } from './feature-progress.js';

describe('runTotals', () => {
  it('counts the jobs that started, whatever came of them, and adds up their cost', () => {
    expect(runTotals([])).toEqual({ jobs: 0, costUsd: 0 });
    expect(runTotals([{ startedAt: 1, costUsd: 1.25 }, { startedAt: 2, costUsd: 0.5 }, { startedAt: null, costUsd: 0 }])).toEqual({ jobs: 2, costUsd: 1.75 });
  });
});

describe('the running total', () => {
  it('says the jobs and the estimated cost, to the cent, and that a Feature has no limit of its own', () => {
    expect(dollars(2.4)).toBe('$2.40');
    expect(runningTotalLine({ jobs: 1, costUsd: 0.125 })).toBe(`${RUNNING_TOTAL_START} 1 job, at an estimated cost of $0.13 (at API rates). A Feature has no cost limit of its own: each job is held to the limits per job and per day.`);
    expect(runningTotalLine({ jobs: 12, costUsd: 3 })).toContain('12 jobs, at an estimated cost of $3.00');
  });

  it('goes under a comment once', () => {
    const once = withRunningTotal('Story #72 is merged.\n\n', { jobs: 3, costUsd: 1 });
    expect(once).toBe(`Story #72 is merged.\n\n${runningTotalLine({ jobs: 3, costUsd: 1 })}`);
    expect(withRunningTotal(once, { jobs: 4, costUsd: 2 })).toBe(once);
  });
});

describe('withFeatureRunTotals', () => {
  const logger = createLogger('silent');
  const posting = () => {
    const posted: { id: number; markdown: string }[] = [];
    return { posted, gateway: { addComment: async (_project: string, id: number, markdown: string) => void posted.push({ id, markdown }), other: () => 'kept' } };
  };

  it('ends a comment on a Feature with a run with its running total, and leaves any other comment alone', async () => {
    const { posted, gateway } = posting();
    const wrapped = withFeatureRunTotals(gateway, async (_project, id) => (id === 70 ? { jobs: 2, costUsd: 0.5 } : null), logger);
    await wrapped.addComment('P', 70, 'The run waits.');
    await wrapped.addComment('P', 72, 'Merged.');
    expect(posted).toEqual([
      { id: 70, markdown: `The run waits.\n\n${runningTotalLine({ jobs: 2, costUsd: 0.5 })}` },
      { id: 72, markdown: 'Merged.' },
    ]);
    expect(wrapped.other()).toBe('kept');
  });

  it('posts the comment without the total when the total cannot be read', async () => {
    const { posted, gateway } = posting();
    const wrapped = withFeatureRunTotals(gateway, async () => Promise.reject(new Error('database is locked')), logger);
    await wrapped.addComment('P', 70, 'The run stopped.');
    expect(posted).toEqual([{ id: 70, markdown: 'The run stopped.' }]);
  });
});

describe('bugTriageReady', () => {
  it("is a triage that succeeded, of a bug a run that has not finished had triaged", () => {
    const triage = { stage: 'triage', status: 'succeeded' };
    expect(bugTriageReady(triage, { state: 'running' })).toBe(true);
    expect(bugTriageReady(triage, { state: 'waiting' })).toBe(true);
    expect(bugTriageReady(triage, { state: 'finished' })).toBe(false);
    expect(bugTriageReady(triage, undefined)).toBe(false);
    expect(bugTriageReady({ ...triage, status: 'failed' }, { state: 'running' })).toBe(false);
    expect(bugTriageReady({ ...triage, stage: 'implement' }, { state: 'running' })).toBe(false);
  });
});

describe('runRetry', () => {
  const job = { triggerTag: 'factory:implement' };

  it('resumes a run that stopped, from a job of the phase it stopped in', () => {
    expect(runRetry({ phase: 'implement', state: 'stopped' }, job)).toEqual({ resume: true, phase: 'implement', tag: 'factory:implement' });
    expect(runRetry({ phase: 'refine', state: 'stopped' }, { triggerTag: 'factory:refine' })).toEqual({ resume: true, phase: 'refine', tag: 'factory:refine' });
  });

  it('refuses where resuming makes no sense, saying why', () => {
    expect(runRetry(undefined, job)).toMatchObject({ resume: false, reason: expect.stringContaining('not on record') });
    expect(runRetry({ phase: 'implement', state: 'running' }, job)).toMatchObject({ resume: false, reason: expect.stringContaining('carries on by itself') });
    expect(runRetry({ phase: 'plan', state: 'waiting' }, { triggerTag: 'factory:plan' })).toMatchObject({ resume: false, reason: expect.stringContaining('waiting for a person in plan') });
    expect(runRetry({ phase: 'implement', state: 'finished' }, job)).toEqual({ resume: false, reason: 'The Feature run has finished.' });
    expect(runRetry({ phase: 'implement', state: 'stopped' }, { triggerTag: 'factory:refine' })).toMatchObject({ resume: false, reason: expect.stringContaining('put `factory:implement` back') });
  });
});
