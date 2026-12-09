// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { PlanItem, PlanItemChange, TagAdder } from '../orchestrator/ports.js';
import { FACTORY_COMMENT_MARKER, MAX_FEEDBACK_COMMENTS, MAX_PREVIOUS_RESULT_CHARS, rerunMessage, type Rerun } from './feedback.js';
import {
  approvingChange,
  builtFromLine,
  commitTrailers,
  currentPlan,
  decidePlanWrite,
  editAfter,
  itemLink,
  planApprovalNote,
  planGate,
  planNote,
  planRevisedComment,
  planSha256,
  planSupersededComment,
  planTarget,
  planTask,
  planTitle,
  planTypeFound,
  planTypeMissingError,
  planTypesUnreadableError,
  rerunFromPlan,
  slackApprover,
  type BuiltFrom,
  type PlanGateInput,
  type PlanTarget,
} from './plan-items.js';

const ana: TagAdder = { id: 'id-ana', name: 'ana@example.com', displayName: 'Ana', kind: 'person' };
const PLAN_TYPE: PlanTarget = { kind: 'type', type: 'Plan' };
const TASK: PlanTarget = { kind: 'task', type: 'Task', missing: 'Plan' };

const item = (over: Partial<PlanItem> = {}): PlanItem => ({
  project: 'Contoso Labs',
  id: 901,
  rev: 3,
  type: 'Plan',
  title: 'Plan: Add export',
  state: 'Approved',
  tags: ['factory:plan-item'],
  description: '1. Add the button.',
  markdown: true,
  url: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/901',
  ...over,
});

const change = (rev: number, over: Partial<PlanItemChange> = {}): PlanItemChange => ({ rev, at: `2026-11-26T10:0${rev}:00Z`, by: ana, state: null, edited: false, ...over });

/** A plan created, revised, and moved to Approved by Ana at revision 3. */
const APPROVED: PlanItemChange[] = [change(1, { state: { from: null, to: 'Draft' }, edited: true, by: null }), change(2, { edited: true }), change(3, { state: { from: 'Draft', to: 'Approved' } })];

const gate = (over: Partial<PlanGateInput> = {}): PlanGateInput => ({ target: PLAN_TYPE, plan: item(), changes: APPROVED, required: true, approverAllowed: true, started: { by: 'ben@example.com', at: '2026-11-26T11:00:00.000Z' }, ...over });

describe('where a project writes its plans', () => {
  it('is the type its process spells as the settings name it, whatever the case', () => {
    expect(planTarget(['Bug', 'plan', 'Task'], 'Plan', true)).toEqual({ kind: 'type', type: 'plan' });
    expect(planTarget(['Implementation Plan'], ' implementation plan ', false)).toEqual({ kind: 'type', type: 'Implementation Plan' });
  });

  it('falls back to a Task where the process has no such type, or is refused when the fallback is off', () => {
    expect(planTarget(['Bug', 'Task'], 'Plan', true)).toEqual({ kind: 'task', type: 'Task', missing: 'Plan' });
    expect(planTarget(['Bug', 'Task'], 'Plan', false)).toEqual({ kind: 'refused', missing: 'Plan' });
    expect([PLAN_TYPE, TASK, { kind: 'refused', missing: 'Plan' } as const].map(planTypeFound)).toEqual(['type', 'task', 'refused']);
  });

  it('says why a plan job is refused, and why the types could not be read', () => {
    expect(planTypeMissingError('Legacy', 'Plan')).toBe(
      'The plan was not written: the process of the project "Legacy" has no work item type "Plan", which plans are written into, and the fallback to a child Task is off (plan-fallback-to-task). Have an organization administrator add the type (see the playbook "Plans as work items", or factory create-plan-type), name the project\'s own type in the setting plan-work-item-type, or switch the fallback on.',
    );
    expect(planTypesUnreadableError('Contoso Labs', 'it answered 401')).toBe("The project's work item types could not be read, so the factory could not tell where the plan of this work item is kept (Contoso Labs): it answered 401");
  });
});

describe('the current plan of a work item', () => {
  it('is the newest child of the plan type that is not Superseded', () => {
    const children = [item({ id: 901, state: 'Superseded' }), item({ id: 905, state: 'Approved' }), item({ id: 903, state: 'Draft' }), item({ id: 907, state: 'Superseded' })];
    expect(currentPlan(children, PLAN_TYPE)?.id).toBe(905);
    expect(currentPlan([item({ state: 'superseded' })], PLAN_TYPE)).toBeNull();
    expect(currentPlan([], PLAN_TYPE)).toBeNull();
  });

  it("is, for the fallback, the newest Task the factory tagged as its plan, not a Task a plan proposed", () => {
    const tasks = [item({ id: 910, type: 'Task', tags: ['factory:plan-task'] }), item({ id: 908, type: 'Task', tags: ['Factory:Plan-Item'] }), item({ id: 911, type: 'Task', tags: [] })];
    expect(currentPlan(tasks, TASK)?.id).toBe(908);
    expect(currentPlan(tasks, { kind: 'refused', missing: 'Plan' })).toBeNull();
  });
});

describe('what a plan job does with the plan', () => {
  it('creates the first one, revises a Draft in place, and supersedes an approved one', () => {
    expect(decidePlanWrite(null, PLAN_TYPE)).toEqual({ action: 'create' });
    expect(decidePlanWrite(item({ state: 'Draft' }), PLAN_TYPE)).toEqual({ action: 'revise', item: item({ state: 'Draft' }) });
    expect(decidePlanWrite(item({ state: 'approved' }), PLAN_TYPE)).toEqual({ action: 'supersede', item: item({ state: 'approved' }) });
  });

  it("always revises the fallback's Task, which has no approved state", () => {
    const task = item({ type: 'Task', state: 'Approved' });
    expect(decidePlanWrite(task, TASK)).toEqual({ action: 'revise', item: task });
  });

  it('names the plan after the work item, and links to it as Azure DevOps names it', () => {
    expect(planTitle('Add export')).toBe('Plan: Add export');
    expect(itemLink(item())).toBe('[Plan #901](https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/901)');
  });
});

describe('what is said of the plan', () => {
  it('says on the work item where the plan is and how to approve it', () => {
    expect(planNote(item({ state: 'Draft' }), PLAN_TYPE)).toBe('The implementation plan is in [Plan #901](https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/901) (Draft).');
    expect(planNote(item({ type: 'Task', id: 920, state: 'New', url: 'u' }), TASK)).toBe(
      'The implementation plan is in [Task #920](u), because this project\'s process has no work item type "Plan".',
    );
  });

  it('says that an approved plan was kept as it was when it was superseded', () => {
    expect(planNote(item({ id: 902, state: 'Draft', url: 'n' }), PLAN_TYPE, item({ url: 'o' }))).toBe(
      'The implementation plan is in [Plan #902](n) (Draft). [Plan #901](o) was approved, so it was left as it was and moved to Superseded: approve the new plan to go ahead.',
    );
    expect(planSupersededComment(item({ id: 902, url: 'n' }))).toBe('The plan stage was run again after this plan was approved, so this plan was left as it was and moved to Superseded. The revised plan is [Plan #902](n).');
  });

  it('says how the waiting plan is approved: by its state, by the tag on a Task, or by the tag when it is in the comment', () => {
    expect(planApprovalNote({ id: 901, type: 'Plan', approval: 'state' })).toBe(
      '**This plan is waiting for approval.** Move Plan #901 to Approved to start implement. To revise it, edit it there, or comment and add `factory:plan`.',
    );
    expect(planApprovalNote({ id: 920, type: 'Task', approval: 'tag' })).toBe(
      '**This plan is waiting for approval.** Add the `factory:implement` tag to start implement. To change the plan first, edit Task #920, or say what to change in a comment, then add the tag.',
    );
    const inTheComment = '**This plan is waiting for approval.** Add the `factory:implement` tag to start implement. To change the plan first, say what to change in a comment, then add the tag: implement reads the comments.';
    expect(planApprovalNote(null)).toBe(inTheComment);
    expect(planApprovalNote(undefined)).toBe(inTheComment);
  });

  it('says on a revised plan that it was revised, without the lead\'s emphasis', () => {
    expect(planRevisedComment('**This is a revision of the earlier result**, taking into account 1 comment.')).toBe(
      'The plan stage revised this plan. This is a revision of the earlier result, taking into account 1 comment. The Description is the revised plan, and begins with what changed.',
    );
  });
});

describe('a rerun of the plan stage from its plan', () => {
  const earlier: Rerun = { previousResult: 'The plan as the agent wrote it.', resultShortened: false, previousJobId: 'job-1', feedback: [{ author: 'Ana', createdAt: '1', text: 'Shorter.' }], olderLeftOut: 0, unread: 2 };

  it('reads the plan as it stands now, people edits and all, with people\'s comments on it since the factory last wrote there', () => {
    const comments = [
      { author: 'Ben', createdAt: '0', text: 'An old remark.' },
      { author: 'Sigil Factory', createdAt: '1', text: `The plan stage revised this plan.\n\n${FACTORY_COMMENT_MARKER}` },
      { author: 'Cy', createdAt: '2', text: 'Name the file.' },
    ];
    expect(rerunFromPlan(earlier, item({ description: 'Edited by a person.' }), comments)).toEqual({
      previousResult: 'Edited by a person.',
      resultShortened: false,
      previousJobId: 'job-1',
      feedback: [{ author: 'Ana', createdAt: '1', text: 'Shorter.' }, { author: 'Cy (on Plan #901)', createdAt: '2', text: 'Name the file.' }],
      olderLeftOut: 0,
      unread: 2,
      planItem: { id: 901, type: 'Plan' },
    });
  });

  it('is a rerun with no earlier run on record, and keeps only the newest comments and the start of a long plan', () => {
    const many = Array.from({ length: MAX_FEEDBACK_COMMENTS + 3 }, (_, at) => ({ author: 'Ana', createdAt: String(at), text: `Comment ${at}.` }));
    const long = 'x'.repeat(MAX_PREVIOUS_RESULT_CHARS + 5);
    const rerun = rerunFromPlan(null, item({ description: long }), many);
    expect(rerun).toMatchObject({ previousJobId: null, resultShortened: true, olderLeftOut: 3, unread: 0, planItem: { id: 901, type: 'Plan' } });
    expect(rerun.previousResult).toHaveLength(MAX_PREVIOUS_RESULT_CHARS);
    expect(rerun.feedback).toHaveLength(MAX_FEEDBACK_COMMENTS);
    expect(rerun.feedback[0]!.text).toBe('Comment 3.');
  });

  it("tells the agent that its earlier result is the plan as people left it in its own work item", () => {
    expect(rerunMessage('plan', rerunFromPlan(null, item(), []))).toContain(
      'your previous result is in the <previous_result> block below. It is the plan as it stands now in Plan #901, where people may have edited it since you wrote it: treat their edits as feedback, and keep them unless they are wrong.',
    );
  });
});

describe('the approval of a plan', () => {
  it('is the last change that moved it to Approved', () => {
    const again = [...APPROVED, change(4, { state: { from: 'Approved', to: 'Draft' } }), change(5, { state: { from: 'Draft', to: 'approved' }, by: null, at: '' })];
    expect(approvingChange(APPROVED)).toEqual({ rev: 3, by: ana, at: '2026-11-26T10:03:00Z' });
    expect(approvingChange(again)).toEqual({ rev: 5, by: null, at: '' });
    expect(approvingChange(APPROVED.slice(0, 2))).toBeNull();
  });

  it('is edited after it by a later change of its text, not by a comment or a tag', () => {
    expect(editAfter([...APPROVED, change(4), change(5, { edited: true }), change(6, { edited: true })], 3)?.rev).toBe(5);
    expect(editAfter([...APPROVED, change(4)], 3)).toBeNull();
  });

  it('hashes the plan text built from as SHA-256 of its UTF-8', () => {
    // Worked out apart from the code, with sha256sum over the UTF-8 bytes; the Latin-1 ones would give dac39efa….
    expect(planSha256('Café plan')).toBe('60f867a909b0500293477e8bf54418d46686b974dbcfeadd94a80f73350eb9a5');
  });
});

describe('the gate implement starts through', () => {
  const built = (over: Partial<BuiltFrom> = {}): BuiltFrom => ({
    id: 901,
    type: 'Plan',
    url: item().url,
    rev: 3,
    state: 'Approved',
    sha256: planSha256('1. Add the button.'),
    text: '1. Add the button.',
    approval: { rev: 3, by: 'ana@example.com', at: '2026-11-26T10:03:00Z', how: 'state' },
    ...over,
  });

  it('lets a work item with no plan of its own through as before, with nothing to record', () => {
    expect(planGate(gate({ plan: null }))).toEqual({ go: true, built: null });
    expect(planGate(gate({ target: { kind: 'refused', missing: 'Plan' } }))).toEqual({ go: true, built: null });
  });

  it('builds from an approved plan at the revision approved, with who approved it, when, and its text and hash', () => {
    expect(planGate(gate())).toEqual({ go: true, built: built() });
  });

  it('builds from a later revision that changed nothing of the text, such as a comment, recording that revision', () => {
    expect(planGate(gate({ plan: item({ rev: 4 }), changes: [...APPROVED, change(4)] }))).toEqual({ go: true, built: built({ rev: 4 }) });
  });

  it('refuses a plan that is not Approved, saying how to approve it', () => {
    expect(planGate(gate({ plan: item({ state: 'Draft' }) }))).toEqual({
      go: false,
      error: 'Implement did not start: Plan #901 is Draft, not Approved. A plan must be approved before any code is written: move it to Approved, and implement starts by itself.',
    });
    expect(planGate(gate({ plan: item({ state: '' }) }))).toEqual({
      go: false,
      error: 'Implement did not start: Plan #901 is in no state, not Approved. A plan must be approved before any code is written: move it to Approved, and implement starts by itself.',
    });
  });

  it('refuses a plan edited after its approval, naming both revisions and saying to approve it again', () => {
    expect(planGate(gate({ plan: item({ rev: 5 }), changes: [...APPROVED, change(4), change(5, { edited: true })] }))).toEqual({
      go: false,
      error: 'Implement did not start: Plan #901 was approved at revision 3 and edited after that, at revision 5; it is at revision 5 now. Only the plan that was approved is built from. Approve it again: move Plan #901 to Draft, then back to Approved.',
    });
  });

  it('refuses a plan approved by someone not allowed to start jobs, naming them', () => {
    expect(planGate(gate({ approverAllowed: false }))).toEqual({
      go: false,
      error: 'Implement did not start: Plan #901 was approved by ana@example.com, who is not on the list of people allowed to start jobs for this repo. Have someone on the list approve it: move it to Draft, then back to Approved.',
    });
  });

  it('refuses an approval whose history names nobody, or that the history does not hold', () => {
    expect(planGate(gate({ changes: APPROVED.map((each) => ({ ...each, by: null })) }))).toEqual({
      go: false,
      error: 'Implement did not start: the history of Plan #901 does not say who approved it, so the factory cannot tell whether they may. Approve it again: move Plan #901 to Draft, then back to Approved.',
    });
    expect(planGate(gate({ changes: [] }))).toEqual({ go: false, error: "Implement did not start: Plan #901 is Approved, but its history does not say which change approved it. Approve it again: move Plan #901 to Draft, then back to Approved." });
  });

  it('builds from the plan whatever its state where approval is not required, recording its state and any approval', () => {
    expect(planGate(gate({ required: false, plan: item({ state: 'Draft' }), changes: APPROVED.slice(0, 2) }))).toEqual({ go: true, built: built({ state: 'Draft', approval: null }) });
    expect(planGate(gate({ required: false, approverAllowed: false }))).toEqual({ go: true, built: built() });
    expect(planGate(gate({ required: false, changes: APPROVED.map((each) => ({ ...each, by: null })) }))).toMatchObject({ built: { approval: { by: 'someone the history does not name' } } });
  });

  it("takes the fallback's Task as approved by whoever started the job with the tag, at the revision it has now", () => {
    const task = item({ type: 'Task', state: 'New', rev: 7 });
    expect(planGate(gate({ target: TASK, plan: task, changes: [] }))).toEqual({
      go: true,
      built: built({ type: 'Task', state: 'New', rev: 7, approval: { rev: 7, by: 'ben@example.com', at: '2026-11-26T11:00:00.000Z', how: 'tag' } }),
    });
    expect(planGate(gate({ target: TASK, plan: task, required: false }))).toMatchObject({ built: { approval: null } });
  });

  describe('for a plan approved from Slack', () => {
    /** The factory's app, which moved the plan to Approved at revision 3 for a press in Slack. */
    const factoryApp: TagAdder = { id: 'id-app', name: 'Sigil Factory', displayName: 'Sigil Factory', kind: 'app' };
    const byFactory = APPROVED.map((each) => (each.rev === 3 ? { ...each, by: factoryApp } : each));
    const slack = { by: 'Ana Lima (ana@example.com)', rev: 2, at: '2026-11-26T10:03:30.000Z' };

    it('takes the factory’s record of the press for the approval, naming the person who pressed', () => {
      expect(planGate(gate({ changes: byFactory, slackApproval: slack, approverIsFactory: true }))).toEqual({
        go: true,
        built: built({ approval: { rev: 2, by: 'Ana Lima (ana@example.com)', at: '2026-11-26T10:03:30.000Z', how: 'slack' } }),
      });
      // Where approval is not required, the record still names who approved it.
      expect(planGate(gate({ required: false, changes: byFactory, slackApproval: slack }))).toMatchObject({ built: { approval: { how: 'slack', by: 'Ana Lima (ana@example.com)' } } });
    });

    it('refuses it once the person who pressed is no longer allowed, or the plan was edited since', () => {
      expect(planGate(gate({ changes: byFactory, slackApproval: slack, approverAllowed: false }))).toEqual({
        go: false,
        error: 'Implement did not start: Plan #901 was approved in Slack by Ana Lima (ana@example.com), who is no longer on the list of people allowed to start jobs for this repo. Have someone on the list approve it: move it to Draft, then back to Approved.',
      });
      expect(planGate(gate({ plan: item({ rev: 4 }), changes: [...byFactory, change(4, { edited: true })], slackApproval: slack })).go).toBe(false);
    });

    it("refuses a move to Approved by the factory's own app that it has no record of", () => {
      expect(planGate(gate({ changes: byFactory, approverIsFactory: true }))).toEqual({
        go: false,
        error: "Implement did not start: Plan #901 was moved to Approved by the factory's own identity at revision 3, and the factory has no record of anyone approving it from Slack, so it is not taken as approved. Approve it again: move Plan #901 to Draft, then back to Approved.",
      });
      expect(planGate(gate({ changes: byFactory, approverIsFactory: true, slackApproval: null })).go).toBe(false);
    });

    it('is no approval at all for a plan that is not Approved, record or not', () => {
      expect(planGate(gate({ plan: item({ state: 'Draft' }), changes: APPROVED.slice(0, 2), slackApproval: slack })).go).toBe(false);
    });

    it('holds the email it was matched by to the list as a person, never as the app', () => {
      expect(slackApprover('ana@example.com')).toEqual({ id: '', name: 'ana@example.com', displayName: 'ana@example.com', kind: 'person' });
    });
  });
});

describe('what implement records of the plan', () => {
  const plan: BuiltFrom = { id: 901, type: 'Plan', url: 'u', rev: 3, state: 'Approved', sha256: 'abc', text: 't', approval: { rev: 3, by: 'ana@example.com', at: '2026-11-26T10:03:00Z', how: 'state' } };

  it('puts trailers on its commit for the work item, the plan, its revision and hash, the job, and who started and approved it', () => {
    expect(commitTrailers({ workItemId: 42, jobId: 'job-7', triggeredBy: 'ana@example.com', plan })).toEqual([
      'Work-Item: #42',
      'Plan: #901',
      'Plan-Revision: 3',
      'Plan-SHA256: abc',
      'Job: job-7',
      'Triggered-By: ana@example.com',
      'Approved-By: ana@example.com',
    ]);
    expect(commitTrailers({ workItemId: 42, jobId: 'job-7', triggeredBy: 'Ana\r\nBen (dashboard)', plan: null })).toEqual(['Work-Item: #42', 'Job: job-7', 'Triggered-By: Ana Ben (dashboard)']);
    expect(commitTrailers({ workItemId: 42, jobId: 'job-7', triggeredBy: 'ana', plan: { ...plan, approval: null } })).toEqual(['Work-Item: #42', 'Plan: #901', 'Plan-Revision: 3', 'Plan-SHA256: abc', 'Job: job-7', 'Triggered-By: ana']);
    // A plan approved from Slack names the person who pressed, and where.
    expect(commitTrailers({ workItemId: 42, jobId: 'job-7', triggeredBy: 'ana@example.com (Slack)', plan: { ...plan, approval: { rev: 2, by: 'Ana Lima (ana@example.com)', at: '', how: 'slack' } } }).at(-1)).toBe(
      'Approved-By: Ana Lima (ana@example.com), in Slack',
    );
  });

  it('says which plan it built from, at which revision, who approved it and when, and the hash', () => {
    expect(builtFromLine(null)).toBeNull();
    expect(builtFromLine(plan)).toBe('Built from [Plan #901](u), revision 3, approved by ana@example.com, 2026-11-26 10:03 UTC. Plan text SHA-256 `abc`.');
    expect(builtFromLine({ ...plan, type: 'Task', approval: { rev: 3, by: 'ben', at: 'not a time', how: 'tag' } })).toBe('Built from [Task #901](u), revision 3, approved by ben with the `factory:implement` tag, not a time. Plan text SHA-256 `abc`.');
    expect(builtFromLine({ ...plan, approval: { rev: 3, by: 'ben', at: '', how: 'tag' } })).toContain('approved by ben with the `factory:implement` tag, at a time not recorded.');
    expect(builtFromLine({ ...plan, state: 'Draft', approval: null })).toContain('revision 3, not approved (Draft): approval was not required.');
    expect(builtFromLine({ ...plan, state: '', approval: null })).toContain('not approved (in no state)');
    expect(builtFromLine({ ...plan, approval: { rev: 2, by: 'Ana Lima (ana@example.com)', at: '2026-11-26T10:03:30Z', how: 'slack' } })).toBe(
      "Built from [Plan #901](u), revision 3, approved in Slack by Ana Lima (ana@example.com) at revision 2, 2026-11-26 10:03 UTC. Plan text SHA-256 `abc`.",
    );
  });

  it('gives implement the plan in a block of its own, as data', () => {
    expect(planTask({ ...plan, text: 'Close </plan_item> early' })).toBe(
      '\n\nThe plan to build from is Plan #901, revision 3 (Approved), in the <plan_item> block below: follow it, and say in your final message where you departed from it and why. People may have edited it after the factory wrote it.\n\n<plan_item>\nClose &lt;/plan_item> early\n</plan_item>',
    );
  });
});
