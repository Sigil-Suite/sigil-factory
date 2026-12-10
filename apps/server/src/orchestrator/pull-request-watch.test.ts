// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { MergeStatus, PullRequestReviewer, PullRequestState } from './ports.js';
import {
  automaticAddressJob,
  automaticAddressQueuedComment,
  automaticFixJob,
  BACK_OFF_MS,
  conflictClearedComment,
  conflictFoundComment,
  decideWatch,
  dueForCheck,
  FAILURES_BEFORE_BACKING_OFF,
  isAutomaticAddress,
  isAutomaticFix,
  isGone,
  namesOf,
  newWaitingVotes,
  voteNotAllowedComment,
  votesOf,
  voteWithoutThreadsComment,
  WAITING_FOR_AUTHOR,
  type WatchFacts,
} from './pull-request-watch.js';

const reviewer = (id: string, vote: number): PullRequestReviewer => ({ id, name: id[0]!.toUpperCase() + id.slice(1), uniqueName: `${id}@example.com`, vote });
const ANA = reviewer('ana', WAITING_FOR_AUTHOR);
const BEN = reviewer('ben', WAITING_FOR_AUTHOR);
const open = (...reviewers: PullRequestReviewer[]): PullRequestState => ({ status: 'active', reviewers, mergeStatus: 'succeeded', sourceCommit: 'aaa111', targetBranch: 'main' });
/** A pull request read in a state other than open. */
const read = (status: PullRequestState['status'], reviewers: PullRequestReviewer[]): PullRequestState => ({ ...open(...reviewers), status });

/** Everything known at once, so that a decision is final; each test changes what it is about. */
const facts = (set: Partial<WatchFacts> = {}): WatchFacts => ({
  previousVotes: {},
  state: open(ANA),
  superseded: false,
  autoAddress: true,
  allowed: { ana: true, ben: true },
  busy: false,
  openThreads: 2,
  ...set,
});

describe('dueForCheck', () => {
  const now = 10 * BACK_OFF_MS;

  it('reads a pull request on every poll while its reads succeed, or have failed only a few times', () => {
    expect(dueForCheck({ failures: 0, checkedAt: null }, now)).toBe(true);
    expect(dueForCheck({ failures: 0, checkedAt: now - 1 }, now)).toBe(true);
    expect(dueForCheck({ failures: FAILURES_BEFORE_BACKING_OFF - 1, checkedAt: now - 1 }, now)).toBe(true);
  });

  it('reads one that keeps failing once an hour, and never gives it up', () => {
    expect(FAILURES_BEFORE_BACKING_OFF).toBe(5);
    expect(BACK_OFF_MS).toBe(3_600_000);
    expect(dueForCheck({ failures: 5, checkedAt: now - 1 }, now)).toBe(false);
    expect(dueForCheck({ failures: 5, checkedAt: now - BACK_OFF_MS + 1 }, now)).toBe(false);
    expect(dueForCheck({ failures: 5, checkedAt: now - BACK_OFF_MS }, now)).toBe(true);
    expect(dueForCheck({ failures: 500, checkedAt: now - BACK_OFF_MS }, now)).toBe(true);
    expect(dueForCheck({ failures: 5, checkedAt: null }, now)).toBe(true);
  });
});

describe('isGone', () => {
  const failed = (status: number) => Object.assign(new Error(`Azure DevOps GET wit/workitems/123 failed with ${status}`), { status });

  it('takes a 404 from Azure DevOps for a thing that does not exist', () => {
    expect(isGone(failed(404))).toBe(true);
  });

  it('takes no other failure for that: the thing may still be there', () => {
    for (const status of [401, 403, 429, 500, 503]) {
      expect(isGone(failed(status)), String(status)).toBe(false);
    }
    // A network error, or anything else that carries no status.
    expect(isGone(new TypeError('fetch failed'))).toBe(false);
    expect(isGone({ status: '404' })).toBe(false);
    expect(isGone('404')).toBe(false);
    expect(isGone(null)).toBe(false);
    expect(isGone(undefined)).toBe(false);
  });
});

describe('newWaitingVotes', () => {
  it('finds a vote that became Waiting for author, from no vote, another vote, or a reviewer not seen before', () => {
    expect(WAITING_FOR_AUTHOR).toBe(-5);
    expect(newWaitingVotes({ ana: 0 }, [ANA])).toEqual([ANA]);
    expect(newWaitingVotes({ ana: 10 }, [ANA])).toEqual([ANA]);
    expect(newWaitingVotes({ ana: -10 }, [ANA])).toEqual([ANA]);
    expect(newWaitingVotes({}, [ANA, BEN])).toEqual([ANA, BEN]);
  });

  it('does not find a vote that was already Waiting for author, or any other vote', () => {
    expect(newWaitingVotes({ ana: -5 }, [ANA])).toEqual([]);
    expect(newWaitingVotes({ ana: -5 }, [reviewer('ana', 10), reviewer('ben', -10), reviewer('cy', 0)])).toEqual([]);
  });

  it('finds nothing while nothing is remembered: a vote from before the factory was watching is not new', () => {
    expect(newWaitingVotes(null, [ANA, BEN])).toEqual([]);
  });

  it("remembers each reviewer's vote by their identity", () => {
    expect(votesOf([ANA, reviewer('ben', 10)])).toEqual({ ana: -5, ben: 10 });
    expect(votesOf([])).toEqual({});
  });
});

describe('decideWatch', () => {
  describe('a pull request or a work item that no longer exists', () => {
    it('stops watching a pull request Azure DevOps does not have, whatever else is known', () => {
      expect(decideWatch({ previousVotes: null, state: null })).toEqual({ action: 'gone', what: 'pull-request' });
      expect(decideWatch({ previousVotes: { ana: 0 }, state: null, gone: 'pull-request', autoAddress: true })).toEqual({ action: 'gone', what: 'pull-request' });
    });

    it('stops watching a pull request whose work item is gone: finished or open, nothing is tagged and nothing queued', () => {
      expect(decideWatch(facts({ state: read('abandoned', []), busy: undefined, gone: 'work-item' }))).toEqual({ action: 'gone', what: 'work-item' });
      expect(decideWatch(facts({ state: read('completed', [ANA]), gone: 'work-item' }))).toEqual({ action: 'gone', what: 'work-item' });
      // A new Waiting for author vote on an open one has no work item to start a job for.
      expect(decideWatch(facts({ busy: undefined, openThreads: undefined, gone: 'work-item' }))).toEqual({ action: 'gone', what: 'work-item' });
    });

    it('does not ask about the work item of an open pull request with nothing new on it, so that one stays watched', () => {
      expect(decideWatch({ previousVotes: {}, state: open() })).toEqual({ action: 'nothing', votes: {}, settled: false });
    });
  });

  describe('a pull request that is completed or abandoned', () => {
    const finished = (status: 'completed' | 'abandoned', set: Partial<WatchFacts> = {}) => facts({ state: read(status, [ANA]), ...set });

    it('gives the work item factory:done when completed, and factory:abandoned when abandoned', () => {
      expect(decideWatch(finished('completed'))).toEqual({ action: 'tag', tag: 'factory:done', votes: { ana: -5 } });
      expect(decideWatch(finished('abandoned'))).toEqual({ action: 'tag', tag: 'factory:abandoned', votes: { ana: -5 } });
    });

    it('asks first whether a newer pull request took its place, then whether the item is busy, and nothing else', () => {
      const known: WatchFacts = { previousVotes: {}, state: read('completed', []) };
      expect(decideWatch(known)).toEqual({ action: 'need', fact: 'superseded' });
      expect(decideWatch({ ...known, superseded: false })).toEqual({ action: 'need', fact: 'busy' });
      expect(decideWatch({ ...known, superseded: false, busy: false })).toEqual({ action: 'tag', tag: 'factory:done', votes: {} });
    });

    it('is settled without a tag when the factory opened a newer pull request for the work item', () => {
      expect(decideWatch(finished('abandoned', { superseded: true, busy: undefined }))).toEqual({ action: 'nothing', votes: { ana: -5 }, settled: true });
    });

    it('waits for a later poll while a job for the work item is queued or running', () => {
      expect(decideWatch(finished('completed', { busy: true, previousVotes: { ana: 0 } }))).toEqual({ action: 'nothing', votes: { ana: 0 }, settled: false });
    });
  });

  describe('a pull request that is still open', () => {
    it('queues an address job when a reviewer who may start jobs votes Waiting for author', () => {
      expect(decideWatch(facts())).toEqual({ action: 'queue-address', voters: [ANA], votes: { ana: -5 } });
    });

    it('does nothing when nobody has voted, a vote is unchanged, or a vote is not Waiting for author', () => {
      expect(decideWatch(facts({ state: open() }))).toEqual({ action: 'nothing', votes: {}, settled: false });
      expect(decideWatch(facts({ previousVotes: { ana: -5 } }))).toEqual({ action: 'nothing', votes: { ana: -5 }, settled: false });
      expect(decideWatch(facts({ state: open(reviewer('ana', 10)) }))).toEqual({ action: 'nothing', votes: { ana: 10 }, settled: false });
    });

    it('does not act on a vote that was there before anything was remembered, and remembers it', () => {
      expect(decideWatch(facts({ previousVotes: null }))).toEqual({ action: 'nothing', votes: { ana: -5 }, settled: false });
    });

    it('does nothing with the setting off, and remembers the vote so that switching it on later starts nothing', () => {
      const off = decideWatch(facts({ autoAddress: false }));
      expect(off).toEqual({ action: 'nothing', votes: { ana: -5 }, settled: false });
      expect(decideWatch(facts({ previousVotes: { ana: -5 }, autoAddress: true }))).toEqual({ action: 'nothing', votes: { ana: -5 }, settled: false });
    });

    it('notes a vote by someone who may not start jobs, once', () => {
      const refused = decideWatch(facts({ allowed: { ana: false } }));
      expect(refused).toEqual({ action: 'note', reason: 'not-allowed', voters: [ANA], votes: { ana: -5 } });
      expect(decideWatch(facts({ previousVotes: { ana: -5 }, allowed: { ana: false } })).action).toBe('nothing');
      // Someone the watcher was told nothing about is not allowed.
      expect(decideWatch(facts({ allowed: {} })).action).toBe('note');
    });

    it('queues for the voters who are allowed when several vote at once, and counts every vote as seen', () => {
      expect(decideWatch(facts({ state: open(ANA, BEN), allowed: { ana: false, ben: true } }))).toEqual({ action: 'queue-address', voters: [BEN], votes: { ana: -5, ben: -5 } });
      expect(decideWatch(facts({ state: open(ANA, BEN) }))).toEqual({ action: 'queue-address', voters: [ANA, BEN], votes: { ana: -5, ben: -5 } });
    });

    it('leaves a vote as new while the work item is busy, so that a later poll acts on it', () => {
      const busy = decideWatch(facts({ busy: true, previousVotes: { ana: 10 }, state: open(ANA, reviewer('ben', 10)) }));
      expect(busy).toEqual({ action: 'nothing', votes: { ana: 10, ben: 10 }, settled: false });
      // A reviewer not seen before is remembered as having had no vote.
      expect(decideWatch(facts({ busy: true }))).toEqual({ action: 'nothing', votes: { ana: 0 }, settled: false });
      expect(decideWatch(facts({ busy: false, previousVotes: { ana: 0 } })).action).toBe('queue-address');
    });

    it('notes a vote on a pull request with no open thread, once', () => {
      const nothing = decideWatch(facts({ openThreads: 0 }));
      expect(nothing).toEqual({ action: 'note', reason: 'no-open-threads', voters: [ANA], votes: { ana: -5 } });
      expect(decideWatch(facts({ openThreads: 0, previousVotes: { ana: -5 } })).action).toBe('nothing');
    });

    it('asks for each fact only when the one before it leaves the decision open', () => {
      const known: WatchFacts = { previousVotes: {}, state: open(ANA) };
      expect(decideWatch(known)).toEqual({ action: 'need', fact: 'setting' });
      expect(decideWatch({ ...known, autoAddress: true })).toEqual({ action: 'need', fact: 'allowed' });
      expect(decideWatch({ ...known, autoAddress: true, allowed: { ana: true } })).toEqual({ action: 'need', fact: 'busy' });
      expect(decideWatch({ ...known, autoAddress: true, allowed: { ana: true }, busy: false })).toEqual({ action: 'need', fact: 'threads' });
      // Off, not allowed and busy each settle it without the next fact.
      expect(decideWatch({ ...known, autoAddress: false }).action).toBe('nothing');
      expect(decideWatch({ ...known, autoAddress: true, allowed: { ana: false } }).action).toBe('note');
      expect(decideWatch({ ...known, autoAddress: true, allowed: { ana: true }, busy: true }).action).toBe('nothing');
    });
  });
});

describe('the address job a vote starts', () => {
  const record = { project: 'Contoso Labs', repo: 'Contoso Web', workItemId: 42 };

  it('is an address job, marked automatic, that names who voted', () => {
    expect(automaticAddressJob(record, { title: 'Add export', type: 'Bug' }, [ANA], 1_000)).toEqual({
      project: 'Contoso Labs',
      workItemId: 42,
      workItemTitle: 'Add export',
      workItemType: 'Bug',
      repo: 'Contoso Web',
      stage: 'address',
      triggeredBy: 'Ana',
      triggerTag: 'factory:address',
      triggeredAt: 1_000,
      automatic: true,
    });
    expect(automaticAddressJob(record, { title: 'Add export', type: 'Bug' }, [ANA, BEN], 1_000).triggeredBy).toBe('Ana and Ben');
  });

  it('is told from an automatic review and from an address job someone asked for', () => {
    expect(isAutomaticAddress({ stage: 'address', automatic: true })).toBe(true);
    expect(isAutomaticAddress({ stage: 'address', automatic: false })).toBe(false);
    expect(isAutomaticAddress({ stage: 'review', automatic: true })).toBe(false);
  });

  it('names one, two or more voters as a phrase', () => {
    expect(namesOf([ANA])).toBe('Ana');
    expect(namesOf([ANA, BEN])).toBe('Ana and Ben');
    expect(namesOf([ANA, BEN, reviewer('cy', -5)])).toBe('Ana, Ben and Cy');
    expect(namesOf([])).toBe('A reviewer');
  });
});

describe('what is said on the work item about a vote', () => {
  it('says that address started by itself, and whose vote started it', () => {
    expect(automaticAddressQueuedComment('Sigil Factory', [ANA], 7)).toBe('Sigil Factory started **address** by itself: Ana voted Waiting for author on pull request 7. Its result will be posted here.');
  });

  it('says that a voter is not allowed to start jobs, and what to do', () => {
    expect(voteNotAllowedComment('Sigil Factory', [ANA], 7)).toBe(
      'Sigil Factory did not start **address**: Ana voted Waiting for author on pull request 7, but is not on the list of people allowed to trigger the factory. Someone on the list can add the `factory:address` tag to have the review comments addressed.',
    );
    expect(voteNotAllowedComment('Sigil Factory', [ANA, BEN], 7)).toContain('Ana and Ben voted Waiting for author on pull request 7, but are not on the list');
  });

  it('says that the pull request has nothing to address, and what to do', () => {
    expect(voteWithoutThreadsComment('Sigil Factory', [ANA], 7)).toBe(
      'Sigil Factory did not start **address**: Ana voted Waiting for author on pull request 7, but the pull request has no open review comments to address. Leave a comment on the pull request saying what to change, then add the `factory:address` tag to have the review comments addressed.',
    );
  });

  it("writes the deployment's name and a reviewer's name as plain text", () => {
    const comment = automaticAddressQueuedComment('Acme_Forge [QA]', [{ name: 'Ana *the* Reviewer' }], 7);
    expect(comment).toContain('Acme\\_Forge \\[QA\\] started **address** by itself');
    expect(comment).toContain('Ana \\*the\\* Reviewer voted Waiting for author');
  });
});

describe('decideConflict, through decideWatch', () => {
  /** An open pull request whose merge Azure DevOps reports as `mergeStatus`, with its branch at `sourceCommit`. */
  const merging = (mergeStatus: MergeStatus, sourceCommit: string | null = 'aaa111', ...reviewers: PullRequestReviewer[]): PullRequestState => ({ ...open(...reviewers), mergeStatus, sourceCommit });
  /** No vote to act on: the merge status decides. */
  const conflictFacts = (set: Partial<WatchFacts> = {}): WatchFacts => facts({ state: merging('conflicts'), previousConflict: null, conflictFiles: ['src/list.ts'], autoFixConflicts: true, ...set });

  it('tags, tells and queues a fix for a conflict it has not said so of, by default', () => {
    expect(decideWatch(conflictFacts())).toEqual({ action: 'conflict', files: ['src/list.ts'], queueFix: true, conflict: { sourceCommit: 'aaa111', fixQueued: true }, votes: {} });
  });

  it('only tags and tells when automatic conflict fixing is off', () => {
    expect(decideWatch(conflictFacts({ autoFixConflicts: false }))).toEqual({ action: 'conflict', files: ['src/list.ts'], queueFix: false, conflict: { sourceCommit: 'aaa111', fixQueued: false }, votes: {} });
  });

  it('tells all the same when the files cannot be read', () => {
    expect(decideWatch(conflictFacts({ conflictFiles: null }))).toMatchObject({ action: 'conflict', files: null });
  });

  it('asks for what it does not know yet, in order: whether the item is busy, the files, then the setting', () => {
    expect(decideWatch(conflictFacts({ busy: undefined }))).toEqual({ action: 'need', fact: 'busy' });
    expect(decideWatch(conflictFacts({ conflictFiles: undefined }))).toEqual({ action: 'need', fact: 'conflicts' });
    expect(decideWatch(conflictFacts({ autoFixConflicts: undefined }))).toEqual({ action: 'need', fact: 'fix-setting' });
  });

  it('says so once: the same conflict, at the head it was said of, is nothing however often it is seen, and reads nothing', () => {
    const said = { previousConflict: { sourceCommit: 'aaa111', fixQueued: true }, busy: undefined, conflictFiles: undefined, autoFixConflicts: undefined };

    expect(decideWatch(conflictFacts(said))).toEqual({ action: 'nothing', votes: {}, settled: false });
  });

  it('takes conflicts at a new head of the branch for a new conflict', () => {
    expect(decideWatch(conflictFacts({ state: merging('conflicts', 'bbb222'), previousConflict: { sourceCommit: 'aaa111', fixQueued: true } }))).toMatchObject({
      action: 'conflict',
      conflict: { sourceCommit: 'bbb222', fixQueued: true },
    });
  });

  it('waits while the item is busy, saying and remembering nothing', () => {
    expect(decideWatch(conflictFacts({ busy: true }))).toEqual({ action: 'nothing', votes: {}, settled: false });
    expect(decideWatch(conflictFacts({ state: merging('succeeded'), previousConflict: { sourceCommit: 'aaa111', fixQueued: false }, busy: true }))).toEqual({ action: 'nothing', votes: {}, settled: false });
  });

  it('clears a conflict it said so of once Azure DevOps says the pull request merges', () => {
    expect(decideWatch(conflictFacts({ state: merging('succeeded', 'bbb222'), previousConflict: { sourceCommit: 'aaa111', fixQueued: true } }))).toEqual({ action: 'conflict-cleared', votes: {} });
  });

  it('does nothing on a merge status that is not settled, such as queued, whether or not a conflict is remembered: it is not sure', () => {
    const busyUnknown = { busy: undefined, conflictFiles: undefined, autoFixConflicts: undefined };
    expect(decideWatch(conflictFacts({ state: merging('queued'), ...busyUnknown }))).toEqual({ action: 'nothing', votes: {}, settled: false });
    expect(decideWatch(conflictFacts({ state: merging('queued'), previousConflict: { sourceCommit: 'aaa111', fixQueued: true }, ...busyUnknown }))).toEqual({ action: 'nothing', votes: {}, settled: false });
  });

  it('does nothing on a merge that succeeds with no conflict remembered', () => {
    expect(decideWatch(conflictFacts({ state: merging('succeeded'), busy: undefined }))).toEqual({ action: 'nothing', votes: {}, settled: false });
  });

  it('leaves a conflict to a later poll while a vote is to be acted on, and decides it with the votes seen when the vote starts nothing', () => {
    const voted = merging('conflicts', 'aaa111', ANA);
    expect(decideWatch(conflictFacts({ state: voted }))).toMatchObject({ action: 'queue-address' });
    expect(decideWatch(conflictFacts({ state: voted, autoAddress: false }))).toMatchObject({ action: 'conflict', votes: { ana: WAITING_FOR_AUTHOR } });
  });

  it('never acts on the merge status of a finished pull request', () => {
    expect(decideWatch(conflictFacts({ state: { ...merging('conflicts'), status: 'completed' } }))).toMatchObject({ action: 'tag' });
  });

  describe('a merge worked out with an earlier head of the target branch (bug 754)', () => {
    /** A merge Azure DevOps worked out with main at main-1, and says nothing new of. */
    const kept = (mergeStatus: MergeStatus): PullRequestState => ({ ...merging(mergeStatus), targetCommit: 'main-1', mergeCommit: 'merge-1' });

    it('asks for the head of the target branch when the merge succeeds with nothing to say, and restarts the merge when the branch has moved on, busy or not', () => {
      expect(decideWatch(conflictFacts({ state: kept('succeeded'), busy: undefined }))).toEqual({ action: 'need', fact: 'target-head' });
      expect(decideWatch(conflictFacts({ state: kept('succeeded'), busy: undefined, targetHead: 'main-2' }))).toEqual({ action: 'restart-merge', votes: {} });
      expect(decideWatch(conflictFacts({ state: kept('succeeded'), busy: true, targetHead: 'main-2' }))).toEqual({ action: 'restart-merge', votes: {} });
    });

    it('restarts a conflict already said so of too, once the target branch moved on, so that a conflict the move resolved is cleared', () => {
      expect(decideWatch(conflictFacts({ state: kept('conflicts'), previousConflict: { sourceCommit: 'aaa111', fixQueued: true }, targetHead: 'main-2' }))).toEqual({ action: 'restart-merge', votes: {} });
    });

    it('does nothing while the target branch is where the merge was worked out, or its head could not be read', () => {
      expect(decideWatch(conflictFacts({ state: kept('succeeded'), targetHead: 'main-1' }))).toEqual({ action: 'nothing', votes: {}, settled: false });
      expect(decideWatch(conflictFacts({ state: kept('succeeded'), targetHead: null }))).toEqual({ action: 'nothing', votes: {}, settled: false });
    });

    it('reads no head while Azure DevOps is still at the merge, or gave no head the merge was worked out with', () => {
      expect(decideWatch(conflictFacts({ state: kept('queued') }))).toEqual({ action: 'nothing', votes: {}, settled: false });
      expect(decideWatch(conflictFacts({ state: { ...kept('succeeded'), targetCommit: null } }))).toEqual({ action: 'nothing', votes: {}, settled: false });
      expect(decideWatch(conflictFacts({ state: merging('succeeded') }))).toEqual({ action: 'nothing', votes: {}, settled: false });
    });

    it('says so of a conflict it has not said so of before anything else, as it always has', () => {
      expect(decideWatch(conflictFacts({ state: kept('conflicts'), targetHead: 'main-2' }))).toMatchObject({ action: 'conflict' });
    });
  });
});

describe('the automatic fix of a conflict', () => {
  it('is a fix job the factory queued itself, with the trigger tag of fix', () => {
    const job = automaticFixJob({ project: 'Contoso Labs', repo: 'Contoso Web', workItemId: 42 }, { title: 'Add export', type: 'User Story' }, 5_000);

    expect(job).toEqual({ project: 'Contoso Labs', workItemId: 42, workItemTitle: 'Add export', workItemType: 'User Story', repo: 'Contoso Web', stage: 'fix', triggeredBy: 'factory', triggerTag: 'factory:fix', triggeredAt: 5_000, automatic: true });
    expect(isAutomaticFix({ stage: 'fix', automatic: true })).toBe(true);
    expect(isAutomaticFix({ stage: 'fix', automatic: false })).toBe(false);
    expect(isAutomaticFix({ stage: 'address', automatic: true })).toBe(false);
  });
});

describe('what the watcher says of a conflict', () => {
  const conflict = { pullRequestId: 7, targetBranch: 'main', branch: 'factory/wi-42', files: ['src/list.ts', 'docs/read me.md'], queued: true };

  it('says a fix was started by itself, the files, how to resolve it by hand, and the tag, by default', () => {
    expect(conflictFoundComment('Acme Forge', conflict)).toBe(
      [
        'Pull request 7 conflicts with `main`, so Azure DevOps cannot complete it as it is. The files in conflict: `src/list.ts`, `docs/read me.md`.',
        '',
        'Acme Forge started **fix** by itself to resolve it: fix merges `main` into the branch `factory/wi-42`, has the conflicts resolved, verifies the result and pushes the merge. Its result will be posted here. A conflict starts a fix by itself unless "Fix conflicts automatically" is switched off for this repo, its project or the factory.',
        '',
        'Or resolve it by hand: merge `main` into `factory/wi-42` and push. The work item is tagged `factory:conflict` until the pull request merges again.',
      ].join('\n'),
    );
  });

  it('says how to have a fix with factory:fix when the setting is off, and that the files were not listed when unknown', () => {
    const said = conflictFoundComment('Sigil Factory', { ...conflict, files: null, queued: false });

    expect(said).toContain('Azure DevOps did not list the files in conflict.');
    expect(said).toContain('"Fix conflicts automatically" is switched off for this repo, so nothing was started. To have Sigil Factory resolve it, add the `factory:fix` tag: fix merges `main`');
    expect(said).not.toContain('started **fix** by itself');
  });

  it('writes a name that holds backticks as code all the same, and keeps the factory name literal', () => {
    expect(conflictFoundComment('*Acme*', { ...conflict, files: ['a`b.ts'], targetBranch: 'release/1.0' })).toContain('The file in conflict: `` a`b.ts ``.');
    expect(conflictFoundComment('*Acme*', conflict)).toContain('\\*Acme\\* started **fix**');
  });

  it('says once the conflict is gone that the tag is taken off', () => {
    expect(conflictClearedComment(7, 'main')).toBe('Pull request 7 no longer conflicts with `main`, so the `factory:conflict` tag is taken off.');
  });
});
