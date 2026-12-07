// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { JobRow } from '../db/schema.js';
import { notAllowedReason, pressRefusal } from './chat-press.js';

const job = (over: Partial<JobRow> = {}): JobRow => ({ id: 'job-1', project: 'Contoso Labs', workItemId: 42, repo: 'Contoso Web', stage: 'implement', status: 'succeeded', ...over }) as JobRow;
const value = { job: 'job-1', item: 42 };

describe('whether a press still asks for something the factory can do', () => {
  it('refuses a press about a job the factory no longer has, or that does not match its button', () => {
    expect(pressRefusal('retry', value, null, null, false)).toEqual({ reason: 'The factory has no record of this job any more, so nothing was done.', retire: 'The job is no longer on record.' });
    expect(pressRefusal('retry', { ...value, item: 43 }, job({ status: 'failed' }), 'job-1', false)).toEqual({ reason: 'This button does not match the job it is about, so nothing was done.' });
  });

  it('cancels a job that is queued or running, and nothing that has ended', () => {
    expect(pressRefusal('cancel', value, job({ status: 'running' }), 'job-1', true)).toBeNull();
    expect(pressRefusal('cancel', value, job({ status: 'queued' }), 'job-1', true)).toBeNull();
    expect(pressRefusal('cancel', value, job({ status: 'succeeded' }), 'job-1', false)).toEqual({ reason: 'The Implement job has already finished, so there is nothing to cancel.', retire: 'The job has finished.' });
    expect(pressRefusal('cancel', value, job({ status: 'failed' }), 'job-1', false)?.retire).toBe('The job has failed.');
    expect(pressRefusal('cancel', value, job({ status: 'cancelled', stage: 'odd' }), 'job-1', false)?.reason).toBe('The odd job has already been cancelled, so there is nothing to cancel.');
  });

  it('retries the latest job of the work item when it failed and nothing else is running', () => {
    expect(pressRefusal('retry', value, job({ status: 'failed' }), 'job-1', false)).toBeNull();
    expect(pressRefusal('retry', value, job({ status: 'running' }), 'job-1', true)).toEqual({ reason: 'The Implement job is running now, not failed, so it was not retried.', retire: 'The job is running now.' });
    expect(pressRefusal('retry', value, job({ status: 'failed' }), 'job-2', false)).toEqual({
      reason: 'The work item has had another job since this one failed, so it was not retried. See its thread for where it stands.',
      retire: 'Retried or followed by another job since.',
    });
    expect(pressRefusal('retry', value, job({ status: 'failed' }), 'job-1', true)).toEqual({ reason: 'The work item already has a job queued or running, so it was not retried.' });
  });

  it('advances or approves only after the latest job, which succeeded, with nothing running', () => {
    const advance = { ...value, stage: 'review' as const };
    expect(pressRefusal('advance', advance, job(), 'job-1', false)).toBeNull();
    expect(pressRefusal('advance', advance, job({ status: 'failed' }), 'job-1', false)).toEqual({ reason: 'This button is for a job that succeeded, and this Implement job is failed, so nothing was done.' });
    expect(pressRefusal('advance', advance, job(), 'job-2', false)).toEqual({ reason: 'The work item has moved on since this message: another job has been queued for it. Nothing was done.', retire: 'The work item has moved on since.' });
    expect(pressRefusal('advance', advance, job(), null, true)).toEqual({ reason: 'The work item has a job queued or running, so nothing was done.' });
    expect(pressRefusal('advance', { ...value, stage: 'plan' }, job(), 'job-1', false)).toEqual({ reason: 'This button asks for a stage that does not follow Implement, so nothing was done.' });
    expect(pressRefusal('advance', value, job(), 'job-1', false)?.reason).toContain('does not follow');

    const approve = { ...value, plan: 901, rev: 3 };
    expect(pressRefusal('approve-plan', approve, job({ stage: 'plan' }), 'job-1', false)).toBeNull();
    expect(pressRefusal('approve-plan', approve, job(), 'job-1', false)?.reason).toContain('succeeded');
  });

  it('says why a person may not, by the list a tag is held to', () => {
    expect(notAllowedReason('ben@example.com', 'Contoso Web')).toBe(
      "Your Slack account's email, ben@example.com, is not on the list of people allowed to start jobs for Contoso Web, so nothing was done. The same list decides who may add the factory's tags.",
    );
  });
});
