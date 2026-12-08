// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { addressLeftComment, afterFeatureJob, autoRoundComment, commentBody, featureAutoNext, featureTagsAfter, refineChangedSection, reviewBar, takesWrittenPlan, roundsOutComment, roundsOutFindings, withRefineChanged, writtenPlanUnreadableComment } from './feature-auto.js';
import { readBuildOrder } from './feature-plan.js';
import { FEATURE_PHASES } from './feature-runs.js';

const QUERY = { url: 'https://dev.azure.com/example/Sigil/_workitems?_a=query&wiql=x', exact: true };

describe('featureAutoNext', () => {
  it('chains refine to plan, and plan to implement only with plan approval off', () => {
    expect(featureAutoNext('refine', { auto: true, planApproval: true })).toBe('plan');
    expect(featureAutoNext('refine', { auto: true, planApproval: false })).toBe('plan');
    expect(featureAutoNext('plan', { auto: true, planApproval: true })).toBeNull();
    expect(featureAutoNext('plan', { auto: true, planApproval: false })).toBe('implement');
  });

  it('starts nothing without factory:auto, nor after implement or a phase of the pull request into the default branch', () => {
    for (const phase of FEATURE_PHASES) {
      expect(featureAutoNext(phase, { auto: false, planApproval: false })).toBeNull();
    }
    for (const phase of ['implement', 'review', 'address', 'fix', 'release-notes'] as const) {
      expect(featureAutoNext(phase, { auto: true, planApproval: false })).toBeNull();
    }
  });
});

describe('featureTagsAfter', () => {
  it("puts the next phase's tag on a Feature tagged factory:auto whose phase waits for a person, in place of factory:awaiting-review", () => {
    expect(featureTagsAfter(['mvp', 'factory:auto', 'factory:refining'], 'refine', 'waiting', { planApproval: true })).toEqual(['mvp', 'factory:auto', 'factory:plan']);
    expect(featureTagsAfter(['Factory:Auto', 'factory:planning'], 'plan', 'waiting', { planApproval: false })).toEqual(['Factory:Auto', 'factory:implement']);
    // A tag already there is not put on twice.
    expect(featureTagsAfter(['factory:auto', 'factory:refining', 'factory:plan'], 'refine', 'waiting', { planApproval: true })).toEqual(['factory:auto', 'factory:plan']);
  });

  it('leaves the Feature waiting, stopped or finished as featureTags does where nothing follows', () => {
    expect(featureTagsAfter(['factory:auto', 'factory:planning'], 'plan', 'waiting', { planApproval: true })).toEqual(['factory:auto', 'factory:awaiting-review']);
    expect(featureTagsAfter(['factory:refining'], 'refine', 'waiting', { planApproval: false })).toEqual(['factory:awaiting-review']);
    expect(featureTagsAfter(['factory:auto', 'factory:refining'], 'refine', 'stopped', { planApproval: false })).toEqual(['factory:auto', 'factory:failed']);
    expect(featureTagsAfter(['factory:auto', 'factory:implementing'], 'implement', 'waiting', { planApproval: false })).toEqual(['factory:auto', 'factory:awaiting-review']);
  });
});

describe('takesWrittenPlan', () => {
  const waiting = { phase: 'plan', state: 'waiting' };

  it('takes the Plan as written for factory:implement with factory:auto, plan approval off, and the run waiting at the end of its plan', () => {
    expect(takesWrittenPlan({ phase: 'implement', auto: true, planApproval: false, run: waiting })).toBe(true);
  });

  it('builds only from an approved Plan otherwise', () => {
    expect(takesWrittenPlan({ phase: 'implement', auto: true, planApproval: true, run: waiting })).toBe(false);
    expect(takesWrittenPlan({ phase: 'implement', auto: false, planApproval: false, run: waiting })).toBe(false);
    expect(takesWrittenPlan({ phase: 'review', auto: true, planApproval: false, run: waiting })).toBe(false);
    expect(takesWrittenPlan({ phase: 'implement', auto: true, planApproval: false, run: undefined })).toBe(false);
    expect(takesWrittenPlan({ phase: 'implement', auto: true, planApproval: false, run: { phase: 'plan', state: 'running' } })).toBe(false);
    expect(takesWrittenPlan({ phase: 'implement', auto: true, planApproval: false, run: { phase: 'implement', state: 'waiting' } })).toBe(false);
  });
});

describe('the section on what refine changed', () => {
  const findings = '**Verdict.** No story covers printing.\n\n## Build order\n\n1. #99 Not a story of this Feature\n\n```\n# not a heading\n```';

  it('names the stories written to without anyone looking, with the link that lists them, how to disagree, and the findings quoted', () => {
    const section = refineChangedSection({ findings, applied: [71, 73], skipped: [], query: QUERY });

    expect(section).toBe(
      [
        '## What refine changed',
        '',
        `This Feature carries \`factory:auto\`, so refine's proposals were written to 2 stories without waiting for anyone: #71, #73. [List the changed stories](${QUERY.url}).`,
        '',
        'To undo a change, edit the story, then send this Plan back: comment on it with what to change and add `factory:plan` to the Feature again.',
        '',
        'What refine found in how the Feature is broken down, as it said on the Feature:',
        '',
        '> **Verdict.** No story covers printing.',
        '>',
        '> ## Build order',
        '>',
        '> 1. #99 Not a story of this Feature',
        '>',
        '> ```',
        '> # not a heading',
        '> ```',
      ].join('\n'),
    );
  });

  it('says so when nothing was written, names the stories left as they were, and links to all the stories when the changed ones are too many', () => {
    const none = refineChangedSection({ findings: null, applied: [], skipped: [{ id: 72, reason: 'commented' }, { id: 74, reason: 'edited' }, { id: 75, reason: 'edited' }], query: null });

    expect(none).toBe(
      [
        '## What refine changed',
        '',
        "This Feature carries `factory:auto`, and refine's proposals were written to no story.",
        '',
        'Left as they are, because they were edited after their proposals: #74, #75.',
        '',
        'Left as it is, because it was commented on after its proposal: #72.',
      ].join('\n'),
    );
    expect(refineChangedSection({ findings: '  ', applied: [71], skipped: [], query: { url: QUERY.url, exact: false } })).toContain(
      `written to 1 story without waiting for anyone: #71. [List this Feature's stories](${QUERY.url}): there are too many changed stories for a link that lists only them.`,
    );
    expect(refineChangedSection({ findings: null, applied: [71], skipped: [], query: null })).toContain('without waiting for anyone: #71.\n');
  });

  it("is not read by the Plan's parser, whatever the findings hold (\"The Plan's fixed part\")", () => {
    const plan = '## Summary\n\nTwo stories.\n\n## Build order\n\n1. #71 Export\n2. #73 Email';
    const written = withRefineChanged(plan, refineChangedSection({ findings, applied: [71], skipped: [], query: QUERY }));

    expect(written.startsWith(`${plan}\n\n## What refine changed\n`)).toBe(true);
    expect(readBuildOrder(written, { stories: [{ id: 71, title: 'Export' }, { id: 73, title: 'Email' }], links: [] })).toEqual({ ok: true, order: [71, 73], stuck: null });
    expect(withRefineChanged(plan, null)).toBe(plan);
    expect(withRefineChanged(plan, undefined)).toBe(plan);
  });

  it("takes a stage comment's body: its heading and its footer off", () => {
    expect(commentBody('## Refinement\n\n**Verdict.** Fine.\n\n---\n<sub>Sigil Factory</sub>')).toBe('**Verdict.** Fine.');
    expect(commentBody('**Verdict.** No footer.')).toBe('**Verdict.** No footer.');
    expect(commentBody('## Refinement\n\n---\nfooter')).toBeNull();
    expect(commentBody(null)).toBeNull();
  });
});

describe('writtenPlanUnreadableComment', () => {
  it('says what is wrong with the Build order, why the Plan as written is read, and to tag the Feature again', () => {
    const comment = writtenPlanUnreadableComment('Sigil Factory', { id: 90, type: 'Plan' }, ['The Plan has no "## Build order" heading.'], 'factory:implement');

    expect(comment).toBe(
      [
        'Sigil Factory did not start **implement**: the Build order in Plan #90 cannot be read.',
        '',
        '- The Plan has no "## Build order" heading.',
        '',
        "Plan approval is off for this repo and this Feature carries `factory:auto`, so implement builds from the Plan as it is written. Correct the Plan's Description, then add the `factory:implement` tag to this Feature again. The format is in \"The Plan's fixed part\" in docs/using-the-factory.md.",
      ].join('\n'),
    );
  });
});

describe('afterFeatureJob', () => {
  const failed = { findings: [], pipeline: 'failed' as const };
  const high = { findings: [{ severity: 'low' as const }, { severity: 'high' as const }], pipeline: 'passed' as const };
  const clean = { findings: [{ severity: 'medium' as const }], pipeline: 'passed' as const };
  const after = (phase: 'review' | 'fix' | 'address' | 'release-notes', review: Parameters<typeof afterFeatureJob>[0]['review'], rounds = 0, auto = true) => afterFeatureJob({ phase, auto, ...(review ? { review } : {}), rounds, allowedRounds: 2 });

  it('starts fix for a failed pipeline run, before address for high-severity findings, as one round each', () => {
    expect(after('review', failed)).toEqual({ action: 'queue', stage: 'fix', round: true });
    expect(after('review', { ...high, pipeline: 'failed' }, 1)).toEqual({ action: 'queue', stage: 'fix', round: true });
    expect(after('review', high, 1)).toEqual({ action: 'queue', stage: 'address', round: true });
  });

  it('reviews again after a fix or an address, which is no round', () => {
    expect(after('fix', undefined, 2)).toEqual({ action: 'queue', stage: 'review', round: false });
    expect(after('address', undefined, 2)).toEqual({ action: 'queue', stage: 'review', round: false });
  });

  it('stops at once after an address that changed no file, whatever rounds are left: a review of the same commit would find the same', () => {
    expect(afterFeatureJob({ phase: 'address', auto: true, addressUnchanged: true, rounds: 1, allowedRounds: 4 })).toEqual({ action: 'stop', problem: 'left', rounds: 1 });
    expect(afterFeatureJob({ phase: 'address', auto: true, addressUnchanged: false, rounds: 1, allowedRounds: 4 })).toEqual({ action: 'queue', stage: 'review', round: false });
    expect(afterFeatureJob({ phase: 'fix', auto: true, addressUnchanged: true, rounds: 1, allowedRounds: 4 })).toEqual({ action: 'queue', stage: 'review', round: false });
    expect(afterFeatureJob({ phase: 'address', auto: false, addressUnchanged: true, rounds: 1, allowedRounds: 4 })).toEqual({ action: 'wait' });
  });

  it('stops once the rounds are used up with a problem left', () => {
    expect(after('review', failed, 2)).toEqual({ action: 'stop', problem: 'failed-run', rounds: 2 });
    expect(after('review', high, 3)).toEqual({ action: 'stop', problem: 'findings', rounds: 3 });
    expect(afterFeatureJob({ phase: 'review', auto: true, review: high, rounds: 0, allowedRounds: 0 })).toEqual({ action: 'stop', problem: 'findings', rounds: 0 });
  });

  it('sends the pull request back for the findings at or above the severity the review posted from, High when it did not say (story 731)', () => {
    expect(reviewBar(undefined)).toBe('high');
    expect(reviewBar({})).toBe('high');
    expect(reviewBar({ postFrom: 'low' })).toBe('low');
    expect(after('review', { ...clean, postFrom: 'medium' })).toEqual({ action: 'queue', stage: 'address', round: true });
    expect(after('review', { ...clean, postFrom: 'high' })).toEqual({ action: 'wait' });
    expect(after('review', { findings: [{ severity: 'low' }], pipeline: 'passed', postFrom: 'medium' })).toEqual({ action: 'wait' });
    expect(after('review', { findings: [{ severity: 'low' }], pipeline: 'passed', postFrom: 'low' }, 2)).toEqual({ action: 'stop', problem: 'findings', rounds: 2 });
  });

  it('leaves the pull request to a person when the review found nothing to fix, could not be read, or did not say, after release notes, and always without factory:auto', () => {
    expect(after('review', clean)).toEqual({ action: 'wait' });
    expect(after('review', { findings: null, pipeline: 'unknown' })).toEqual({ action: 'wait' });
    expect(after('review', { findings: null })).toEqual({ action: 'wait' });
    expect(after('review', undefined)).toEqual({ action: 'wait' });
    expect(after('release-notes', undefined)).toEqual({ action: 'wait' });
    expect(after('review', failed, 0, false)).toEqual({ action: 'wait' });
    expect(after('fix', undefined, 0, false)).toEqual({ action: 'wait' });
  });
});

describe('what factory:auto says on the Feature about its pull request', () => {
  it('says which round it started by itself, and why', () => {
    expect(autoRoundComment('Sigil Factory', { stage: 'fix', round: 1, allowedRounds: 4, pullRequestId: 501 })).toBe(
      "Sigil Factory started **fix** on pull request 501 by itself, because the pipeline run of the Feature's pull request failed and this Feature carries `factory:auto`: round 1 of 4. The Feature is reviewed again once it is done. Completing the pull request is left to a person.",
    );
    expect(autoRoundComment('Sigil Factory', { stage: 'address', round: 2, allowedRounds: 4, pullRequestId: 501 })).toContain('because the review of the whole Feature left high-severity findings open');
    expect(autoRoundComment('Sigil Factory', { stage: 'address', round: 2, allowedRounds: 4, pullRequestId: 501, from: 'medium' })).toContain('because the review of the whole Feature left findings of medium severity or higher open');
  });

  it('says the run stopped because the address job left the findings for a person, with what it said', () => {
    expect(addressLeftComment('Sigil Factory', { pullRequestId: 501, pullRequestUrl: 'https://example/pr/501', left: [{ threadId: 9, text: 'Add the fonts by hand.' }] })).toBe(
      [
        "Sigil Factory stopped the run of this Feature: on pull request 501, the address job changed no file and left the review's findings for a person. A review of the same commit would find the same, so no further review or address round was run.",
        '',
        'What the address job said a person has to do, in its replies on pull request [501](https://example/pr/501):',
        '',
        '> **Thread 9.** Add the fonts by hand.',
        '',
        'Deal with it, or push a change to the Feature branch, then add `factory:review` or `factory:address` to this Feature to have the factory go on. Completing the pull request is left to a person.',
      ].join('\n'),
    );
  });

  it('says the run stopped once the rounds ran out, and what a person can do', () => {
    expect(roundsOutComment('Sigil Factory', { problem: 'failed-run', rounds: 1, pullRequestId: 501 })).toBe(
      [
        'Sigil Factory stopped the run of this Feature: on pull request 501, its pipeline run still fails. 1 fix and address round did not settle it.',
        '',
        'Look at the pull request. Add `factory:fix` or `factory:address` to this Feature to have the factory try again, or push a change to the Feature branch yourself. Completing the pull request is left to a person.',
      ].join('\n'),
    );
    expect(roundsOutComment('Sigil Factory', { problem: 'findings', rounds: 0, pullRequestId: 501 })).toContain(
      'the review of the whole Feature still leaves high-severity findings open. The fix and address rounds are set to 0 for this repo, so none was started.',
    );
    expect(roundsOutComment('Sigil Factory', { problem: 'findings', rounds: 2, pullRequestId: 501, from: 'low' })).toContain('the review of the whole Feature still leaves findings open. 2 fix and address rounds did not settle it.');
    expect(roundsOutFindings('medium')).toBe('the review of the whole Feature still leaves findings of medium severity or higher open');
  });
});
