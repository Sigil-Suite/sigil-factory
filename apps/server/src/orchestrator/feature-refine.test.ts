// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { FACTORY_COMMENT_MARKER } from '../stages/feedback.js';
import {
  decideProposal,
  featureRefineComment,
  LISTED_IDS_CAP,
  proposalsAppliedComment,
  refineCountNote,
  refinedStories,
  summarizeRefine,
  type RefineJob,
} from './feature-refine.js';
import type { FeatureRunChild } from './feature-runs.js';
import type { PlanItemChange } from './ports.js';

const child = (id: number, over: Partial<FeatureRunChild> = {}): FeatureRunChild => ({ id, type: 'User Story', kind: 'story', title: `Story ${id}`, state: 'New', open: true, repo: 'Contoso Web', assignedTo: null, ...over });
const job = (id: string, workItemId: number, status = 'succeeded', resultComment: string | null = null): RefineJob => ({ id, workItemId, status, resultComment, featureRunReportedAt: 1_000 });
const QUERY = { url: 'https://dev.azure.com/example/Contoso%20Labs/_workitems?_a=query&wiql=x', exact: true };

describe('refinedStories', () => {
  it('keeps the stories still to be built: not one that is Closed, Removed or Resolved, and not a bug', () => {
    const children = [child(71), child(72, { state: 'Active' }), child(73, { state: 'Closed', open: false }), child(74, { state: 'Resolved', resolved: true }), child(75, { type: 'Bug', kind: 'bug' }), child(76, { state: 'Removed', open: false })];

    expect(refinedStories(children).map((each) => each.id)).toEqual([71, 72]);
  });
});

describe('summarizeRefine', () => {
  const phaseJobs = [
    { workItemId: 70, jobId: 'own' },
    { workItemId: 73, jobId: 'c' },
    { workItemId: 71, jobId: 'a' },
    { workItemId: 72, jobId: 'b' },
    { workItemId: 74, jobId: 'd' },
    { workItemId: 75, jobId: 'e' },
  ];
  const ended = [job('own', 70, 'succeeded', '## Refinement'), job('a', 71, 'succeeded', 'proposal'), job('b', 72, 'succeeded', 'questions'), job('c', 73), job('d', 74, 'failed'), job('e', 75, 'cancelled')];

  it('has no answer while the phase is still being queued, or while one of its jobs is queued or running', () => {
    expect(summarizeRefine({ featureId: 70, phaseJobs: [], jobs: ended, proposals: [] })).toBeNull();
    expect(summarizeRefine({ featureId: 70, phaseJobs, jobs: [...ended.slice(0, 5), job('e', 75, 'running')], proposals: [] })).toBeNull();
    expect(summarizeRefine({ featureId: 70, phaseJobs, jobs: [job('own', 70, 'queued'), ...ended.slice(1)], proposals: [] })).toBeNull();
  });

  it('has no answer while a job that has ended is still being dealt with, unless nothing is at work on the phase any more', () => {
    const posting = [...ended.slice(0, 5), { ...job('e', 75, 'succeeded'), featureRunReportedAt: null }];

    expect(summarizeRefine({ featureId: 70, phaseJobs, jobs: posting, proposals: [] })).toBeNull();
    expect(summarizeRefine({ featureId: 70, phaseJobs, jobs: posting, proposals: [], abandoned: true })).toMatchObject({ stories: 5, failed: [74] });
    // A job that is still queued or running is not over, whoever asks.
    expect(summarizeRefine({ featureId: 70, phaseJobs, jobs: [...ended.slice(0, 5), { ...job('e', 75, 'running'), featureRunReportedAt: null }], proposals: [], abandoned: true })).toBeNull();
  });

  it("counts the stories by what their jobs came to, by ID: a proposal, a comment alone, nothing, or a job that did not finish", () => {
    const summary = summarizeRefine({ featureId: 70, phaseJobs, jobs: ended, proposals: [{ storyId: 71, jobId: 'a' }] });

    expect(summary).toEqual({ feature: ended[0], state: 'waiting', stories: 5, proposed: [71], commented: [72], failed: [74, 75] });
  });

  it('counts a proposal only when a job of this phase made it, and leaves the jobs of an earlier phase out', () => {
    const earlier = [job('old', 71, 'succeeded', 'an earlier proposal'), job('old-own', 70, 'failed')];

    const summary = summarizeRefine({ featureId: 70, phaseJobs: phaseJobs.slice(0, 3), jobs: [...earlier, ...ended], proposals: [{ storyId: 73, jobId: 'older' }, { storyId: 71, jobId: 'old' }] });

    expect(summary).toMatchObject({ stories: 2, proposed: [], commented: [71], failed: [], feature: { id: 'own' } });
  });

  it("stops the run when the Feature's own job did not succeed, or its record is gone, and counts a story's job whose record is gone as one that failed", () => {
    expect(summarizeRefine({ featureId: 70, phaseJobs, jobs: [job('own', 70, 'failed', 'could not finish'), ...ended.slice(1)], proposals: [] })).toMatchObject({ state: 'stopped', feature: { status: 'failed' } });
    expect(summarizeRefine({ featureId: 70, phaseJobs, jobs: [job('own', 70, 'cancelled'), ...ended.slice(1)], proposals: [] })).toMatchObject({ state: 'stopped' });
    expect(summarizeRefine({ featureId: 70, phaseJobs: phaseJobs.slice(0, 2), jobs: [], proposals: [] })).toEqual({ feature: null, state: 'stopped', stories: 1, proposed: [], commented: [], failed: [73] });
  });
});

describe('refineCountNote', () => {
  it('says how many stories have proposed changes, with the link to the query that lists them and what writes them to the stories', () => {
    expect(refineCountNote({ stories: 100, proposed: Array.from({ length: 23 }, (_, index) => 100 + index), commented: [], failed: [] }, QUERY, 'factory:refine')).toBe(
      [
        `**23 of 100 stories have proposed changes.** [List them](${QUERY.url}). Each proposal is a comment on its story.`,
        '',
        'Adding `factory:plan` to this Feature first writes each proposal to its story. A story that someone edits or comments on before then is left as it is.',
      ].join('\n'),
    );
    expect(refineCountNote({ stories: 1, proposed: [71], commented: [], failed: [] }, QUERY, 'factory:refine')).toContain('**1 of 1 story has proposed changes.**');
  });

  it('says that plan follows by itself on a Feature tagged factory:auto (story 680)', () => {
    const note = refineCountNote({ stories: 3, proposed: [71], commented: [], failed: [] }, QUERY, 'factory:refine', true);

    expect(note).toContain('This Feature carries `factory:auto`, so plan follows by itself and first writes each proposal to its story, without waiting for anyone.');
    expect(note).not.toContain('Adding `factory:plan`');
  });

  it("says so when the link lists all the Feature's stories, because those with proposals are too many for one", () => {
    const note = refineCountNote({ stories: 3, proposed: [71, 72], commented: [], failed: [] }, { url: QUERY.url, exact: false }, 'factory:refine');

    expect(note).toContain(`**2 of 3 stories have proposed changes.** [List this Feature's stories](${QUERY.url}): there are too many with proposals for a link that lists only them. Each proposal is a comment on its story.`);
  });

  it('says so when no story has proposed changes, or when there is no story, with no link', () => {
    expect(refineCountNote({ stories: 3, proposed: [], commented: [], failed: [] }, QUERY, 'factory:refine')).toBe('**None of the 3 stories have proposed changes.**');
    expect(refineCountNote({ stories: 1, proposed: [], commented: [], failed: [] }, QUERY, 'factory:refine')).toBe('**None of the 1 story has proposed changes.**');
    expect(refineCountNote({ stories: 0, proposed: [], commented: [], failed: [] }, QUERY, 'factory:refine')).toBe('**Stories.** This Feature has no open story to refine.');
  });

  it('names the stories with a comment and no proposed text, and those that could not be refined, and never what is proposed for one', () => {
    const note = refineCountNote({ stories: 5, proposed: [71], commented: [72], failed: [74, 75] }, QUERY, 'Factory:Refine');

    expect(note.split('\n').slice(3)).toEqual([
      '',
      '1 story has a comment with no proposed text: #72.',
      '',
      '2 stories could not be refined, because their jobs failed or were cancelled: #74, #75. Re-add the `Factory:Refine` tag to this Feature to refine again.',
    ]);
    const one = refineCountNote({ stories: 5, proposed: [], commented: [72, 73], failed: [74] }, QUERY, 'factory:refine');
    expect(one).toContain('2 stories have a comment with no proposed text: #72, #73.');
    expect(one).toContain('1 story could not be refined, because its job failed or was cancelled: #74.');
  });

  it('lists so many stories by number and counts the rest', () => {
    const failed = Array.from({ length: LISTED_IDS_CAP + 3 }, (_, index) => 100 + index);

    expect(refineCountNote({ stories: 60, proposed: [], commented: [], failed }, QUERY, 'factory:refine')).toContain(`#${100 + LISTED_IDS_CAP - 1} and 3 more. Re-add`);
  });
});

describe('featureRefineComment', () => {
  it("puts the note at the end of what the Feature's own job found, above the footer and the link to the job", () => {
    const result = '## Refinement\n\n**Verdict.** One story is missing.\n\n---\n_Sigil Factory, refine stage. Prompt abc, repo at 01234567._\n\n[Open this job in Sigil Factory](https://factory.example/#/jobs/own)';

    expect(featureRefineComment({ name: 'Sigil Factory', feature: job('own', 70, 'succeeded', result), note: '**None of the 2 stories have proposed changes.**', triggerTag: 'factory:refine' })).toBe(
      '## Refinement\n\n**Verdict.** One story is missing.\n\n**None of the 2 stories have proposed changes.**\n\n---\n_Sigil Factory, refine stage. Prompt abc, repo at 01234567._\n\n[Open this job in Sigil Factory](https://factory.example/#/jobs/own)',
    );
  });

  it("puts it under the notice when the Feature's own job did not finish, and says so itself when that job left nothing", () => {
    const failed = 'Sigil Factory could not finish the **refine** stage.\n\nThe agent stopped.\n\nRe-add the `factory:refine` tag to retry.';
    expect(featureRefineComment({ name: 'Sigil Factory', feature: job('own', 70, 'failed', failed), note: 'The note.', triggerTag: 'factory:refine' })).toBe(`${failed}\n\nThe note.`);

    for (const feature of [null, job('own', 70, 'failed', null)]) {
      expect(featureRefineComment({ name: 'Acme Factory', feature, note: 'The note.', triggerTag: 'Factory:Refine' })).toBe(
        'Acme Factory could not finish the **refine** stage: the job that checks how this Feature is broken down into stories left no result.\n\nRe-add the `Factory:Refine` tag to retry.\n\nThe note.',
      );
    }
  });
});

describe('decideProposal', () => {
  const proposal = { rev: 5, jobId: 'a', proposedAt: Date.parse('2026-12-01T10:00:00Z') };
  const change = (rev: number, over: Partial<PlanItemChange> = {}): PlanItemChange => ({ rev, at: '', by: null, state: null, edited: false, ...over });
  const refinement = `## Refinement\n\nA proposal.\n\n---\n_Sigil Factory, refine stage. Prompt abc, repo at 01234567._\n\n${FACTORY_COMMENT_MARKER}`;
  const posted = { author: 'Olga Owner', createdAt: '2026-12-01T10:00:01Z', text: refinement };
  const said = (text: string, createdAt = '2026-12-01T11:00:00Z') => ({ author: 'Ana', createdAt, text });
  const none = { comments: [posted], totalComments: 1 };

  it('applies a proposal to a story nobody edited or commented on since', () => {
    expect(decideProposal({ proposal, story: child(71), changes: [change(4, { edited: true, criteria: true }), change(5, { edited: true }), change(6), change(7, { state: { from: 'New', to: 'Active' } })], comments: none })).toEqual({ apply: true });
    expect(decideProposal({ proposal, story: child(71), changes: [], comments: { comments: [], totalComments: 0 } })).toEqual({ apply: true });
  });

  it('leaves alone a story that is no longer one to build, or no longer under the Feature', () => {
    for (const story of [undefined, child(71, { state: 'Closed', open: false }), child(71, { state: 'Resolved', resolved: true }), child(71, { type: 'Bug', kind: 'bug' as const })]) {
      expect(decideProposal({ proposal, story, changes: [], comments: none })).toEqual({ apply: false, reason: 'not-open' });
    }
  });

  it('leaves alone a story whose Description, Title or Acceptance Criteria changed after the revision the proposal was written against', () => {
    expect(decideProposal({ proposal, story: child(71), changes: [change(5, { edited: true }), change(6, { edited: true })], comments: none })).toEqual({ apply: false, reason: 'edited' });
    expect(decideProposal({ proposal, story: child(71), changes: [change(9, { criteria: true })], comments: none })).toEqual({ apply: false, reason: 'edited' });
  });

  it("leaves alone a story a person commented on after the proposal's comment, and tells the factory's own comments from a person's by their marker, not their author", () => {
    const before = said('Please refine this.', '2026-12-01T09:00:00Z');
    const own = { author: 'Olga Owner', createdAt: '2026-12-01T12:00:00Z', text: `Sigil Factory wrote something.\n\n${FACTORY_COMMENT_MARKER}` };

    expect(decideProposal({ proposal, story: child(71), changes: [], comments: { comments: [before, posted, own], totalComments: 3 } })).toEqual({ apply: true });
    expect(decideProposal({ proposal, story: child(71), changes: [], comments: { comments: [before, posted, said('Keep the old criteria.')], totalComments: 3 } })).toEqual({ apply: false, reason: 'commented' });
    // The author is the token's owner for the factory's comments and may be the same person: the marker decides.
    expect(decideProposal({ proposal, story: child(71), changes: [], comments: { comments: [posted, { ...own, text: 'No, keep it.' }], totalComments: 2 } })).toEqual({ apply: false, reason: 'commented' });
  });

  it("goes by the time the proposal was made when its comment is not among those read, and takes comments that could not be read for a person's", () => {
    const later = { comments: [said('Much later.')], totalComments: 1 };
    expect(decideProposal({ proposal, story: child(71), changes: [], comments: later })).toEqual({ apply: false, reason: 'commented' });

    const earlier = { comments: [said('Before the proposal.', '2026-12-01T09:00:00Z')], totalComments: 1 };
    expect(decideProposal({ proposal, story: child(71), changes: [], comments: earlier })).toEqual({ apply: true });

    // The newest comments read start after the proposal, and none is a person's; older ones were not read.
    const unread = { comments: [{ author: 'Olga Owner', createdAt: '2026-12-01T12:00:00Z', text: `A notice.\n\n${FACTORY_COMMENT_MARKER}` }], totalComments: 300 };
    expect(decideProposal({ proposal, story: child(71), changes: [], comments: unread })).toEqual({ apply: false, reason: 'commented' });
  });

  it('checks the edit before the comments', () => {
    expect(decideProposal({ proposal, story: child(71), changes: [change(6, { edited: true })], comments: { comments: [posted, said('And a comment.')], totalComments: 2 } })).toEqual({ apply: false, reason: 'edited' });
  });
});

describe('proposalsAppliedComment', () => {
  it('says nothing when there was no proposal to write', () => {
    expect(proposalsAppliedComment('Sigil Factory', { applied: [], skipped: [], failed: [] })).toBeNull();
  });

  it('says how many stories the proposed text was written to, by number', () => {
    expect(proposalsAppliedComment('Sigil Factory', { applied: [71, 73], skipped: [], failed: [] })).toBe('Sigil Factory wrote the proposed Description and Acceptance Criteria to 2 stories: #71, #73.');
    expect(proposalsAppliedComment('Acme *Factory*', { applied: [71], skipped: [], failed: [] })).toBe('Acme \\*Factory\\* wrote the proposed Description and Acceptance Criteria to 1 story: #71.');
  });

  it('lists the stories left as they are, by why, and those Azure DevOps refused', () => {
    const comment = proposalsAppliedComment('Sigil Factory', {
      applied: [71],
      skipped: [
        { id: 72, reason: 'edited' },
        { id: 73, reason: 'commented' },
        { id: 74, reason: 'commented' },
        { id: 75, reason: 'not-open' },
      ],
      failed: [{ id: 76, error: 'TF51535: Cannot find field Microsoft.VSTS.Common.AcceptanceCriteria.' }],
    });

    expect(comment!.split('\n')).toEqual([
      'Sigil Factory wrote the proposed Description and Acceptance Criteria to 1 story: #71.',
      '',
      '4 stories with a proposal were left as they are:',
      '',
      '- #75: it is no longer an open story under this Feature.',
      '- #72: it was edited after its proposal.',
      '- #73, #74: they were commented on after their proposals.',
      '',
      'Their proposals are still in the comments on them.',
      '',
      'Azure DevOps refused the proposed text of 1 story, and its proposal still waits:',
      '',
      '- #76: TF51535: Cannot find field Microsoft.VSTS.Common.AcceptanceCriteria.',
    ]);
  });

  it('says so when nothing was written', () => {
    const comment = proposalsAppliedComment('Sigil Factory', { applied: [], skipped: [{ id: 72, reason: 'edited' }], failed: [{ id: 76, error: 'Refused.' }, { id: 77, error: 'Refused.' }] });

    expect(comment!.split('\n').slice(0, 7)).toEqual(['Sigil Factory wrote none of the proposed changes to the stories of this Feature.', '', '1 story with a proposal was left as it is:', '', '- #72: it was edited after its proposal.', '', 'Its proposal is still in the comment on it.']);
    expect(comment).toContain('Azure DevOps refused the proposed text of 2 stories, and their proposals still wait:');
  });
});
