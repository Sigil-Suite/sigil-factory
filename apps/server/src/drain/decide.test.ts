// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { DrainState } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { DRAIN_DEADLINE_ERROR } from '../orchestrator/notices.js';
import {
  cancelledAtDeadline,
  DRAIN_GRACE_MS,
  DRAIN_USAGE,
  drainCancelledLine,
  drainEndLines,
  drainExitCode,
  drainProgress,
  drainStartLines,
  drainStatusLine,
  finishedLine,
  HOLD_LOG,
  jobLine,
  joinedLine,
  parseDrainArguments,
  placesTaken,
  takeDecision,
  type EndedJob,
  type RunningJob,
} from './decide.js';

const MINUTE = 60_000;
const START = Date.parse('2026-11-26T09:42:00Z');
const DRAIN: DrainState = { startedAt: START, deadline: START + 30 * MINUTE, by: 'admin-command', reason: 'Upgrade' };
const job = (id: string, over: Partial<RunningJob> = {}): RunningJob => ({ id, stage: 'implement', project: 'Contoso Labs', workItemId: 42, startedAt: START - 12 * MINUTE, ...over });
const ended = (id: string, status: string, error: string | null = null): EndedJob => ({ ...job(id), status, error });

describe('whether the worker takes a job', () => {
  it('takes one while there is room and nothing holds the queue', () => {
    expect(takeDecision({ running: 1, limit: 2, hold: { paused: false, drain: null } })).toBe('take');
    expect(takeDecision({ running: 0, limit: 1, hold: null })).toBe('take');
  });

  it('takes none while as many as the limit run, whatever holds the queue', () => {
    expect(takeDecision({ running: 2, limit: 2, hold: null })).toBe('full');
    expect(takeDecision({ running: 3, limit: 2, hold: { paused: true, drain: DRAIN } })).toBe('full');
  });

  it('takes none while a drain is in force, naming the drain before a pause', () => {
    expect(takeDecision({ running: 0, limit: 2, hold: { paused: false, drain: DRAIN } })).toBe('draining');
    expect(takeDecision({ running: 0, limit: 2, hold: { paused: true, drain: DRAIN } })).toBe('draining');
  });

  it('takes none while the queue is paused', () => {
    expect(takeDecision({ running: 0, limit: 2, hold: { paused: true, drain: null } })).toBe('paused');
  });

  it('counts a place for each running job and each warm-up, and none for a job that gave its place up to wait', () => {
    expect(placesTaken({ running: 0, released: 0, warming: 0 })).toBe(0);
    expect(placesTaken({ running: 2, released: 0, warming: 1 })).toBe(3);
    // A review waiting for its pull request's pipeline run is still running, and takes no place.
    expect(placesTaken({ running: 2, released: 1, warming: 0 })).toBe(1);
    expect(placesTaken({ running: 3, released: 3, warming: 2 })).toBe(2);
    // Never less than none, whatever the counts.
    expect(placesTaken({ running: 1, released: 2, warming: 1 })).toBe(1);
  });

  it('has room for a queued job beside a job that waits, and none beside one that runs', () => {
    const hold = { paused: false, drain: null };
    expect(takeDecision({ running: placesTaken({ running: 2, released: 0, warming: 0 }), limit: 2, hold })).toBe('full');
    expect(takeDecision({ running: placesTaken({ running: 2, released: 1, warming: 0 }), limit: 2, hold })).toBe('take');
    // A drain and a pause hold the place a waiting job left, as they hold any.
    expect(takeDecision({ running: placesTaken({ running: 2, released: 1, warming: 0 }), limit: 2, hold: { paused: false, drain: DRAIN } })).toBe('draining');
    expect(takeDecision({ running: placesTaken({ running: 2, released: 1, warming: 0 }), limit: 2, hold: { paused: true, drain: null } })).toBe('paused');
  });

  it('logs each change in words', () => {
    expect(HOLD_LOG).toEqual({
      take: 'the worker is taking jobs again',
      draining: 'the worker is holding queued jobs for a drain before a stop',
      paused: 'the worker is holding queued jobs while the queue is paused',
    });
  });
});

describe("the admin command's arguments", () => {
  it('drains for 30 minutes with no reason by default', () => {
    expect(parseDrainArguments([])).toEqual({ action: 'start', minutes: 30, reason: null });
  });

  it('takes a deadline and a reason, in either order', () => {
    expect(parseDrainArguments(['--deadline', '45', '--reason', 'Upgrading to 1.4'])).toEqual({ action: 'start', minutes: 45, reason: 'Upgrading to 1.4' });
    expect(parseDrainArguments(['--reason', ' ', '--deadline', '1'])).toEqual({ action: 'start', minutes: 1, reason: null });
  });

  it('calls a drain off', () => {
    expect(parseDrainArguments(['--cancel'])).toEqual({ action: 'cancel' });
  });

  it.each([[['--cancel', '--deadline', '5']], [['--deadline']], [['--then', 'stop']], [['30']]])('refuses %j with the usage', (args) => {
    expect(parseDrainArguments(args)).toEqual({ action: 'problem', problem: DRAIN_USAGE });
  });

  it('says what is wrong with a deadline or a reason', () => {
    expect(parseDrainArguments(['--deadline', '241'])).toEqual({ action: 'problem', problem: 'The deadline is a whole number of minutes from 1 to 240.' });
    expect(parseDrainArguments(['--reason', 'x'.repeat(201)])).toEqual({ action: 'problem', problem: 'The reason is at most 200 characters.' });
  });
});

describe('the wait', () => {
  it('goes on while jobs run before the deadline, and says which finished and which are new', () => {
    expect(drainProgress({ waited: ['a', 'b'], running: [job('b'), job('c')], drain: DRAIN, now: START + MINUTE })).toEqual({ finished: ['a'], joined: [job('c')], outcome: 'wait' });
  });

  it('ends once no job is running', () => {
    expect(drainProgress({ waited: ['a'], running: [], drain: DRAIN, now: START + MINUTE })).toEqual({ finished: ['a'], joined: [], outcome: 'drained' });
    // The deadline passing is no reason to stop waiting while the service may still be cancelling.
    expect(drainProgress({ waited: ['a'], running: [job('a')], drain: DRAIN, now: DRAIN.deadline + DRAIN_GRACE_MS }).outcome).toBe('wait');
  });

  it('ends when the drain is no longer in force', () => {
    expect(drainProgress({ waited: ['a'], running: [job('a')], drain: null, now: START }).outcome).toBe('called-off');
  });

  it('gives up on jobs still marked as running well past the deadline', () => {
    expect(drainProgress({ waited: ['a'], running: [job('a')], drain: DRAIN, now: DRAIN.deadline + DRAIN_GRACE_MS + 1 }).outcome).toBe('stale');
    expect(drainProgress({ waited: ['a'], running: [job('a')], drain: DRAIN, now: DRAIN.deadline + 11, graceMs: 10 }).outcome).toBe('stale');
  });

  it('ends with 0 when every job finished, and 1 otherwise', () => {
    expect(drainExitCode('drained', [ended('a', 'succeeded'), ended('b', 'failed', 'It broke.'), ended('c', 'cancelled')])).toBe(0);
    expect(drainExitCode('drained', [ended('a', 'succeeded'), ended('b', 'cancelled', DRAIN_DEADLINE_ERROR)])).toBe(1);
    expect(drainExitCode('called-off', [])).toBe(1);
    expect(drainExitCode('stale', [])).toBe(1);
    expect(cancelledAtDeadline({ status: 'failed', error: DRAIN_DEADLINE_ERROR })).toBe(false);
  });
});

describe('what the command says', () => {
  it('lists a job by its short ID, stage, work item and how long it has run', () => {
    expect(jobLine(job('0123456789abcdef'), START)).toBe('  01234567 implement for Contoso Labs #42, running 12 minutes');
    expect(jobLine(job('a', { startedAt: START - 61_000 }), START)).toBe('  a implement for Contoso Labs #42, running 1 minute');
    expect(jobLine(job('a', { startedAt: null }), START)).toBe('  a implement for Contoso Labs #42');
    expect(jobLine(job('a', { startedAt: START + 5 }), START)).toBe('  a implement for Contoso Labs #42, running 0 minutes');
  });

  it('says what the drain does and what it waits for', () => {
    expect(drainStartLines({ drain: DRAIN, replaced: null, running: [job('aaaaaaaa-1'), job('bbbbbbbb-2', { stage: 'review', workItemId: 7 })], now: START, zone: 'UTC' })).toEqual([
      'Draining: no queued job starts, and running jobs carry on. At 10:12 (UTC), 30 minutes from now, the service cancels what is still running.',
      'Waiting for 2 jobs (Ctrl+C stops waiting; the drain stays in force):',
      '  aaaaaaaa implement for Contoso Labs #42, running 12 minutes',
      '  bbbbbbbb review for Contoso Labs #7, running 12 minutes',
    ]);
  });

  it('says when nothing is running, and which drain it replaced', () => {
    const replaced = { ...DRAIN, by: 'ana', startedAt: START - 5 * MINUTE };
    expect(drainStartLines({ drain: { ...DRAIN, deadline: START + MINUTE }, replaced, running: [], now: START, zone: 'America/New_York' })).toEqual([
      'Draining: no queued job starts, and running jobs carry on. At 04:43 (America/New_York), 1 minute from now, the service cancels what is still running.',
      'This replaces the drain ana started at 04:37 (America/New_York).',
      'No job is running, so the factory is drained. Stop or upgrade the factory now; until then no queued job starts. To take jobs again instead: factory drain --cancel',
    ]);
  });

  it('says each job as it ends, and how many are left', () => {
    expect(finishedLine(ended('aaaaaaaa-1', 'succeeded'), 1)).toBe('Finished: aaaaaaaa implement for Contoso Labs #42 (succeeded). 1 job still running.');
    expect(finishedLine(ended('aaaaaaaa-1', 'failed'), 2)).toBe('Finished: aaaaaaaa implement for Contoso Labs #42 (failed). 2 jobs still running.');
    expect(finishedLine(ended('aaaaaaaa-1', 'cancelled', DRAIN_DEADLINE_ERROR), 0)).toBe('Cancelled at the deadline: aaaaaaaa implement for Contoso Labs #42. No job is running.');
    expect(joinedLine(job('cccccccc-3'), START)).toBe('Also waiting for:\n  cccccccc implement for Contoso Labs #42, running 12 minutes');
  });

  it('says how the wait ended', () => {
    const now = DRAIN.deadline + 2 * MINUTE;
    expect(drainEndLines({ outcome: 'drained', ended: [ended('a', 'succeeded')], running: 0, drain: DRAIN, now })).toEqual([
      'Drained: every job finished. Stop or upgrade the factory now; until then no queued job starts. To take jobs again instead: factory drain --cancel',
    ]);
    expect(drainEndLines({ outcome: 'drained', ended: [ended('a', 'succeeded'), ended('b', 'cancelled', DRAIN_DEADLINE_ERROR)], running: 0, drain: DRAIN, now })).toEqual([
      'The deadline passed, and the service cancelled 1 job that was still running. The factory is drained. Stop or upgrade the factory now; until then no queued job starts. To take jobs again instead: factory drain --cancel',
    ]);
    expect(drainEndLines({ outcome: 'drained', ended: [ended('a', 'cancelled', DRAIN_DEADLINE_ERROR), ended('b', 'cancelled', DRAIN_DEADLINE_ERROR)], running: 0, drain: DRAIN, now })[0]).toMatch(/^The deadline passed, and the service cancelled 2 jobs that were still running\./);
    expect(drainEndLines({ outcome: 'called-off', ended: [], running: 2, drain: DRAIN, now })).toEqual(['The drain was called off, so the factory takes queued jobs again; 2 jobs still running.']);
    expect(drainEndLines({ outcome: 'called-off', ended: [], running: 0, drain: DRAIN, now })).toEqual(['The drain was called off, so the factory takes queued jobs again.']);
    expect(drainEndLines({ outcome: 'stale', ended: [], running: 1, drain: DRAIN, now })).toEqual([
      'The deadline passed 2 minutes ago, but 1 job is still marked as running.',
      'The service cancels what is running at the deadline, so it is most likely not running; the jobs are dealt with when it next starts.',
    ]);
    expect(drainEndLines({ outcome: 'stale', ended: [], running: 2, drain: DRAIN, now })[0]).toBe('The deadline passed 2 minutes ago, but 2 jobs are still marked as running.');
  });

  it('says whether a drain was called off', () => {
    expect(drainCancelledLine(DRAIN)).toBe('The drain is called off: the factory takes queued jobs again.');
    expect(drainCancelledLine(null)).toBe('No drain is in force.');
  });

  it('shows a drain in the status, before and after its deadline', () => {
    expect(drainStatusLine(DRAIN, 'UTC', START)).toBe(
      'Drain:            in force since 09:42 (UTC), started by admin-command, because "Upgrade"; no queued job starts, and at 10:12 (UTC) the service cancels what is still running. End it with: factory drain --cancel',
    );
    expect(drainStatusLine({ ...DRAIN, reason: null }, 'UTC', DRAIN.deadline)).toBe(
      'Drain:            in force since 09:42 (UTC), started by admin-command; no queued job starts, and its deadline, 10:12 (UTC), has passed. End it with: factory drain --cancel',
    );
  });
});
