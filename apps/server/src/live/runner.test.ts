// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { exitCodeOf, formatPlan, formatReport, PlanError, planProblems, runChecks, Skip, type Check } from './runner.js';

const check = (id: string, run: Check['run'], extra: Partial<Check> = {}): Check => ({ id, service: 'Azure DevOps', title: `does ${id}`, run, ...extra });

describe('runChecks', () => {
  it('runs every check in order and records what each one said', async () => {
    const order: string[] = [];
    const run = await runChecks([
      check('a', async () => void order.push('a')),
      check('b', async () => {
        order.push('b');
        return 'as Ana';
      }),
    ]);

    expect(order).toEqual(['a', 'b']);
    expect(run.results.map(({ id, outcome, detail }) => ({ id, outcome, detail }))).toEqual([
      { id: 'a', outcome: 'passed', detail: '' },
      { id: 'b', outcome: 'passed', detail: 'as Ana' },
    ]);
    expect(exitCodeOf(run)).toBe(0);
  });

  it('carries on after a failure, and does not attempt what needed the failed check', async () => {
    const attempted: string[] = [];
    const run = await runChecks([
      check('create', async () => {
        throw new Error('403 forbidden');
      }),
      check('read', async () => void attempted.push('read'), { needs: ['create'] }),
      check('other', async () => void attempted.push('other')),
    ]);

    expect(attempted).toEqual(['other']);
    expect(run.results.map((result) => result.outcome)).toEqual(['failed', 'not attempted', 'passed']);
    expect(run.results[0]!.detail).toBe('403 forbidden');
    expect(run.results[1]!.detail).toBe('it needs "create", which did not pass');
    expect(exitCodeOf(run)).toBe(1);
  });

  it('treats a skip as neither a pass nor a failure, but holds up what needs it', async () => {
    const run = await runChecks([
      check('slack', async () => {
        throw new Skip('no webhook address is stored');
      }),
      check('after', async () => undefined, { needs: ['slack'] }),
    ]);

    expect(run.results.map((result) => result.outcome)).toEqual(['skipped', 'not attempted']);
    expect(run.results[0]!.detail).toBe('no webhook address is stored');
    // Something that was meant to run did not, so the run is not clean.
    expect(exitCodeOf(run)).toBe(1);
    expect(exitCodeOf(await runChecks([check('slack', async () => Promise.reject(new Skip('not set up')))]))).toBe(0);
  });

  it('cleans up last-created first, also after a later check failed', async () => {
    const undone: string[] = [];
    const run = await runChecks([
      check('item', async (context) => context.cleanup('work item 7', async () => void undone.push('item'))),
      check('branch', async (context) => context.cleanup('branch x', async () => void undone.push('branch'))),
      check('boom', async () => {
        throw new Error('no');
      }),
    ]);

    expect(undone).toEqual(['branch', 'item']);
    expect(run.cleaned).toEqual(['branch x', 'work item 7']);
    expect(run.leftovers).toEqual([]);
  });

  it('lists what could not be cleaned up, keeps cleaning the rest, and fails the run', async () => {
    const run = await runChecks([
      check('item', async (context) => context.cleanup('work item 7', async () => undefined)),
      check('pr', async (context) =>
        context.cleanup('pull request 9', async () => {
          throw new Error('409 conflict');
        }),
      ),
    ]);

    expect(run.results.every((result) => result.outcome === 'passed')).toBe(true);
    expect(run.leftovers).toEqual([{ what: 'pull request 9', reason: '409 conflict' }]);
    expect(run.cleaned).toEqual(['work item 7']);
    expect(exitCodeOf(run)).toBe(1);
  });

  it('registers a cleanup even when the check that asked for it fails afterwards', async () => {
    const undone: string[] = [];
    await runChecks([
      check('half', async (context) => {
        context.cleanup('a thing', async () => void undone.push('a thing'));
        throw new Error('failed after creating');
      }),
    ]);

    expect(undone).toEqual(['a thing']);
  });

  it('logs a line per check and times each one', async () => {
    const lines: string[] = [];
    let clock = 1_000;
    const run = await runChecks(
      [
        check('a', async () => {
          clock += 250;
        }),
        check('b', async () => Promise.reject(new Error('bad'))),
        check('c', async () => Promise.reject(new Skip('not here'))),
        check('d', async () => undefined, { needs: ['b'] }),
        check('e', async () => 'no run, so nothing was compared'),
      ],
      { log: (line) => lines.push(line), now: () => clock },
    );

    expect(run.results[0]!.durationMs).toBe(250);
    // A check that passed says what it found: it may have passed by finding nothing to check.
    expect(lines).toEqual(['  ok    does a', '  FAIL  does b: bad', '  skip  does c: not here', '  -     does d (not attempted)', '  ok    does e: no run, so nothing was compared']);
  });
});

describe('planProblems', () => {
  const none = async () => undefined;

  it('accepts a plan whose checks need only checks before them', () => {
    expect(planProblems([check('a', none), check('b', none, { needs: ['a'] }), check('c', none, { needs: ['a', 'b'] })])).toEqual([]);
    expect(planProblems([])).toEqual([]);
  });

  it('refuses a check that needs one that is not in the plan', () => {
    expect(planProblems([check('a', none), check('b', none, { needs: ['a', 'pushed'] })])).toEqual(['"b" needs "pushed", which is not a check in the plan.']);
  });

  it('refuses a check that needs one that runs after it, or itself', () => {
    expect(planProblems([check('read', none, { needs: ['create'] }), check('create', none), check('loop', none, { needs: ['loop'] })])).toEqual(['"read" needs "create", which runs after it.', '"loop" needs itself.']);
  });

  it('refuses two checks with one name', () => {
    expect(planProblems([check('a', none), check('a', none), check('b', none, { needs: ['a'] })])).toEqual(['Two checks are called "a".']);
  });
});

describe('runChecks with a plan that cannot work', () => {
  it('refuses it before any check runs, and says why', async () => {
    const ran: string[] = [];
    const checks = [check('read', async () => void ran.push('read'), { needs: ['create'] }), check('create', async () => void ran.push('create'))];

    const refused = await runChecks(checks).then(
      () => null,
      (error: unknown) => error,
    );

    expect(refused).toBeInstanceOf(PlanError);
    expect((refused as PlanError).problems).toEqual(['"read" needs "create", which runs after it.']);
    expect((refused as PlanError).message).toBe('The plan of checks is not valid:\n  - "read" needs "create", which runs after it.');
    expect(ran).toEqual([]);
  });
});

describe('formatPlan', () => {
  it('says, per service, what will be checked and what will be created', () => {
    const plan = formatPlan(
      [
        check('item', async () => undefined, { creates: 'a work item' }),
        check('pr', async () => undefined, { creates: 'a draft pull request' }),
        check('probe', async () => undefined, { service: 'Claude' }),
      ],
      'two one-turn requests.',
    );

    expect(plan).toContain('Azure DevOps (2 checks)\n  - does item\n  - does pr\n  Creates: a work item; a draft pull request. Each is removed again at the end.');
    expect(plan).toContain('Claude (1 check)\n  - does probe\n  Creates nothing.');
    expect(plan.endsWith('Spend: two one-turn requests.')).toBe(true);
  });

  it('says what a check leaves behind that cannot be taken back', () => {
    const plan = formatPlan([check('chat', async () => undefined, { service: 'Slack', leaves: 'one test message in the channel' })], 'nothing.');

    expect(plan).toContain('Slack (1 check)\n  - does chat\n  Creates nothing.\n  Leaves behind: one test message in the channel.');
  });
});

describe('formatReport', () => {
  it('lists failures, what they held up and skips, then the counts and what was removed', async () => {
    const run = await runChecks([
      check('ok', async (context) => context.cleanup('work item 7', async () => undefined)),
      check('bad', async () => Promise.reject(new Error('401'))),
      check('held', async () => undefined, { needs: ['bad'] }),
      check('chat', async () => Promise.reject(new Skip('not set up')), { service: 'Slack' }),
    ]);

    expect(formatReport(run)).toBe(
      [
        'Failed:',
        '  - [Azure DevOps] does bad: 401',
        '',
        'Not attempted:',
        '  - [Azure DevOps] does held: it needs "bad", which did not pass',
        '',
        'Skipped:',
        '  - [Slack] does chat: not set up',
        '',
        '1 passed, 1 failed, 1 skipped, 1 not attempted.',
        '',
        'Removed again:',
        '  - work item 7',
        '',
        'Nothing was left behind.',
      ].join('\n'),
    );
  });

  it('says loudly what was left behind', async () => {
    const run = await runChecks([check('pr', async (context) => context.cleanup('pull request 9', async () => Promise.reject(new Error('409'))))]);

    expect(formatReport(run)).toContain('LEFT BEHIND, remove by hand:\n  - pull request 9 (409)');
    expect(formatReport(run)).not.toContain('Nothing was left behind.');
  });
});
