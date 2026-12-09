// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { stepState, type StepProgress } from './waiting.js';

const progress = (over: Partial<StepProgress> = {}): StepProgress => ({
  jobs: [],
  stages: ['refine', 'plan', 'implement', 'review'],
  tags: ['factory:auto'],
  planApproval: false,
  approved: false,
  timedOut: false,
  ...over,
});

const chain = (statuses: [string, string][]) => statuses.map(([stage, status]) => ({ stage, status }) as StepProgress['jobs'][number]);

describe('stepState', () => {
  it('waits while the trigger tag is still on the work item and no job has started', () => {
    expect(stepState(progress({ tags: ['factory:refine', 'factory:auto'] }))).toEqual({ state: 'waiting' });
  });

  it('waits while a job is queued or running, or the item carries a running tag', () => {
    expect(stepState(progress({ jobs: chain([['refine', 'running']]) }))).toEqual({ state: 'waiting' });
    expect(stepState(progress({ jobs: chain([['refine', 'succeeded'], ['plan', 'queued']]) }))).toEqual({ state: 'waiting' });
    expect(stepState(progress({ jobs: chain([['refine', 'succeeded']]), tags: ['Factory:Planning'] }))).toEqual({ state: 'waiting' });
  });

  it('is done once every stage it waits for has succeeded and nothing is active', () => {
    const jobs = chain([['refine', 'succeeded'], ['plan', 'succeeded'], ['implement', 'succeeded'], ['review', 'succeeded']]);
    expect(stepState(progress({ jobs, tags: ['factory:auto', 'factory:awaiting-review'] }))).toEqual({ state: 'done' });
  });

  it('goes by the last job of a stage that ran twice', () => {
    expect(stepState(progress({ stages: ['test'], jobs: chain([['test', 'failed'], ['test', 'succeeded']]) }))).toEqual({ state: 'done' });
    expect(stepState(progress({ stages: ['test'], jobs: chain([['test', 'succeeded'], ['test', 'cancelled']]) }))).toEqual({ state: 'stopped', why: 'test cancelled' });
  });

  it('stops on a stage that failed', () => {
    expect(stepState(progress({ jobs: chain([['refine', 'succeeded'], ['plan', 'failed']]), tags: ['factory:failed'] }))).toEqual({ state: 'stopped', why: 'plan failed' });
  });

  it('says the trigger was refused when the tag went and no job started', () => {
    expect(stepState(progress())).toEqual({ state: 'stopped', why: 'the factory took the tag off without starting a job, so it refused the trigger: its comment on the work item says why' });
  });

  it('approves the plan, as a person would, while plan approval holds the chain after plan', () => {
    const jobs = chain([['refine', 'succeeded'], ['plan', 'succeeded']]);
    expect(stepState(progress({ jobs, planApproval: true }))).toEqual({ state: 'approve', tag: 'factory:implement' });
    // Once, and only while approval is what holds it.
    expect(stepState(progress({ jobs, planApproval: true, approved: true }))).toEqual({ state: 'stopped', why: 'the chain stopped before implement (refine succeeded, plan succeeded)' });
    expect(stepState(progress({ jobs, planApproval: false }))).toEqual({ state: 'stopped', why: 'the chain stopped before implement (refine succeeded, plan succeeded)' });
  });

  it('stops when the chain stopped before a stage it waits for, which approval does not explain', () => {
    expect(stepState(progress({ jobs: chain([['refine', 'succeeded']]), planApproval: true }))).toEqual({ state: 'stopped', why: 'the chain stopped before plan (refine succeeded)' });
  });

  it('stops when the time is up while something is still under way, saying how far it got', () => {
    expect(stepState(progress({ jobs: chain([['refine', 'succeeded'], ['plan', 'running']]), timedOut: true }))).toEqual({ state: 'stopped', why: 'it did not finish in time (refine succeeded, plan running)' });
    expect(stepState(progress({ tags: ['factory:refine'], timedOut: true }))).toEqual({ state: 'stopped', why: 'it did not finish in time (no job started)' });
  });
});
