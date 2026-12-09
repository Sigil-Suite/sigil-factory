// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { JobRow } from '../db/schema.js';
import type { FinishedAfter } from '../orchestrator/ports.js';
import {
  actionId,
  advanceStage,
  approveButtons,
  at,
  blocksWithout,
  buttonElement,
  cancelButton,
  encodeValue,
  endedLine,
  featureRunButtons,
  jobButtons,
  messageBlocks,
  personName,
  planLine,
  planOfferedAgain,
  pressedLine,
  readBlockActions,
  readButton,
  responseUrlProblem,
  slackPerson,
  startedNotice,
} from './buttons.js';
import { FakeSlack } from './testing.js';

const job = (over: Partial<JobRow> = {}): JobRow =>
  ({ id: 'job-1', project: 'Contoso Labs', workItemId: 42, workItemTitle: 'Add export', workItemType: 'Bug', repo: 'Contoso Web', stage: 'implement', status: 'succeeded', finishedAt: null, ...over }) as JobRow;
const PLAN = { id: 901, type: 'Plan', rev: 3, url: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/901', approval: 'state' as const };
const T = Date.UTC(2026, 10, 27, 10, 5, 30);

describe('the value a button carries', () => {
  it('is read back as it was written, for each button', () => {
    expect(readButton(actionId('retry'), encodeValue({ job: 'job-1', item: 42 }))).toEqual({ action: 'retry', value: { job: 'job-1', item: 42 } });
    expect(readButton(actionId('cancel'), encodeValue({ job: 'job-1', item: 42 }))).toEqual({ action: 'cancel', value: { job: 'job-1', item: 42 } });
    expect(readButton(actionId('approve-plan'), encodeValue({ job: 'job-1', item: 42, plan: 901, rev: 3 }))).toEqual({ action: 'approve-plan', value: { job: 'job-1', item: 42, plan: 901, rev: 3 } });
    expect(readButton(actionId('advance'), encodeValue({ job: 'job-1', item: 42, stage: 'review' }))).toEqual({ action: 'advance', value: { job: 'job-1', item: 42, stage: 'review' } });
    // The link to the plan carries nothing.
    expect(readButton('factory.open-plan', undefined)).toEqual({ action: 'open-plan', value: null });
  });

  it("is nothing for a button that is not the factory's, and no value for one that is not of its form", () => {
    expect(readButton('someone-else.approve', '{}')).toBeNull();
    expect(readButton(42, '{}')).toBeNull();
    for (const value of ['not json', '{"job":"job-1","item":42}', '{"v":2,"job":"job-1","item":42}', '{"v":1,"job":"","item":42}', '{"v":1,"job":"job-1","item":0}', '{"v":1,"job":"job-1","item":1.5}', 'null', undefined]) {
      expect(readButton(actionId('retry'), value), String(value)).toEqual({ action: 'retry', value: null });
    }
    expect(readButton(actionId('approve-plan'), encodeValue({ job: 'job-1', item: 42, plan: 901 }))).toEqual({ action: 'approve-plan', value: null });
    expect(readButton(actionId('advance'), encodeValue({ job: 'job-1', item: 42 }))).toEqual({ action: 'advance', value: null });
    expect(readButton(actionId('advance'), '{"v":1,"job":"job-1","item":42,"stage":"deploy"}')).toEqual({ action: 'advance', value: null });
  });
});

describe('the blocks of a message', () => {
  it('are its text alone without buttons, and its text and an actions block with them', () => {
    expect(messageBlocks('*Plan finished*', [])).toEqual([{ type: 'section', text: { type: 'mrkdwn', text: '*Plan finished*' } }]);
    const blocks = messageBlocks('*Plan finished*', approveButtons(job({ stage: 'plan' }), PLAN));
    expect(blocks[1]).toEqual({
      type: 'actions',
      block_id: 'factory-actions',
      elements: [
        {
          type: 'button',
          action_id: 'factory.approve-plan',
          text: { type: 'plain_text', text: 'Approve plan' },
          value: '{"v":1,"job":"job-1","item":42,"plan":901,"rev":3}',
          style: 'primary',
          confirm: {
            title: { type: 'plain_text', text: 'Approve the plan?' },
            text: { type: 'plain_text', text: 'Plan #901 is moved to Approved as it stands at revision 3, and Implement starts from it. Read it first: it is in Azure DevOps.' },
            confirm: { type: 'plain_text', text: 'Approve' },
            deny: { type: 'plain_text', text: 'Not now' },
          },
        },
        { type: 'button', action_id: 'factory.open-plan', text: { type: 'plain_text', text: 'Open Plan #901' }, url: PLAN.url },
      ],
    });
    // Slack refuses a section longer than 3,000 characters.
    expect(((messageBlocks('x'.repeat(4000), [])[0]!.text as { text: string }).text)).toHaveLength(3000);
  });

  it('lose their buttons for the lines that say why, and keep the rest as Slack sent it', () => {
    const sent = [{ type: 'section', text: { type: 'mrkdwn', text: 'Plan finished', verbatim: false } }, { type: 'actions', block_id: 'factory-actions', elements: [] }, 'junk', null];
    expect(blocksWithout(sent, 'Plan finished', ['Approved by Ana <ana@example.com> & co'])).toEqual([
      { type: 'section', text: { type: 'mrkdwn', text: 'Plan finished', verbatim: false } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'Approved by Ana &lt;ana@example.com&gt; &amp; co' }] },
    ]);
    // A message Slack sent no blocks of keeps its text.
    expect(blocksWithout(undefined, 'Plan finished', [])).toEqual([{ type: 'section', text: { type: 'mrkdwn', text: 'Plan finished' } }]);
  });

  it('turn a link into a button that opens it, with no value', () => {
    expect(buttonElement({ action: 'open-plan', label: 'Open', url: 'https://x' })).toEqual({ type: 'button', action_id: 'factory.open-plan', text: { type: 'plain_text', text: 'Open' }, url: 'https://x' });
  });
});

describe('which buttons a finished job has', () => {
  const waiting = { awaitingPerson: true, plan: null };

  it('has Retry when it failed, and nothing without the worker’s word', () => {
    expect(jobButtons(job({ status: 'failed', stage: 'review' }), { awaitingPerson: false, plan: null })).toEqual([{ action: 'retry', label: 'Retry Review', value: { job: 'job-1', item: 42 } }]);
    expect(jobButtons(job({ status: 'failed' }), undefined)).toEqual([]);
    expect(jobButtons(job({ status: 'cancelled' }), waiting)).toEqual([]);
  });

  it('has Approve beside the plan’s link for a plan waiting in a Draft Plan', () => {
    const buttons = jobButtons(job({ stage: 'plan' }), { awaitingPerson: true, plan: PLAN });
    expect(buttons.map((button) => [button.action, button.label, button.value ?? button.url])).toEqual([
      ['approve-plan', 'Approve plan', { job: 'job-1', item: 42, plan: 901, rev: 3 }],
      ['open-plan', 'Open Plan #901', PLAN.url],
    ]);
  });

  it('has Advance to the stage factory:auto would start, as adding its tag would', () => {
    const advance = (stage: string, after: FinishedAfter = waiting) => jobButtons(job({ stage }), after).map((button) => [button.label, button.value?.stage]);
    expect(advance('refine')).toEqual([['Start Plan', 'plan']]);
    expect(advance('implement')).toEqual([['Start Review', 'review']]);
    // A plan whose approval is the tag (a Task, or in the comment) is moved on by implement's tag.
    expect(advance('plan', { awaitingPerson: true, plan: { ...PLAN, type: 'Task', approval: 'tag' } })).toEqual([['Start Implement', 'implement']]);
    expect(advance('plan')).toEqual([['Start Implement', 'implement']]);
    for (const stage of ['triage', 'review', 'fix', 'address', 'test', 'release-notes', 'unknown-stage']) {
      expect(advance(stage), stage).toEqual([]);
    }
    // Nothing where the factory carries on by itself.
    expect(advance('implement', { awaitingPerson: false, plan: null })).toEqual([]);
  });

  it('says which stage Advance starts, and none for a plan approved by its state', () => {
    expect(advanceStage(job({ stage: 'refine' }), waiting)).toBe('plan');
    expect(advanceStage(job({ stage: 'plan' }), { awaitingPerson: true, plan: PLAN })).toBeNull();
    expect(advanceStage(job({ stage: 'refine', status: 'failed' }), waiting)).toBeNull();
  });

  it('puts the plan’s link under the message, escaped', () => {
    expect(planLine({ ...PLAN, type: 'Plan <&>' })).toBe(`The plan is <${PLAN.url}|Plan &lt;&amp;&gt; #901>, at revision 3: read it there before you approve it.`);
  });
});

describe('the message of a running job', () => {
  const addresses = { dashboardUrl: 'https://factory.example.com', organizationUrl: 'https://dev.azure.com/example' };

  it('names the stage and the work item with their links, and has Cancel, which asks first', () => {
    expect(startedNotice(job(), addresses)).toEqual({
      title: ['Implement started: ', { text: 'Bug #42 Add export', url: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/42', button: 'Open Bug #42' }],
      text: 'The factory is working on it.',
      url: 'https://factory.example.com/#/jobs/job-1',
    });
    expect(startedNotice(job({ workItemTitle: null, stage: 'odd' }), { dashboardUrl: null, organizationUrl: null })).toEqual({ title: ['odd started: ', 'Bug #42'], text: 'The factory is working on it.', url: undefined });
    expect(cancelButton(job())).toMatchObject({ action: 'cancel', label: 'Cancel Implement', value: { job: 'job-1', item: 42 }, style: 'danger', confirm: { confirm: 'Cancel the job' } });
  });

  it('says how the job ended once it has, and nothing while it runs', () => {
    expect(endedLine(job({ status: 'succeeded', finishedAt: T }))).toBe('The job finished, 2026-11-27 10:05 UTC.');
    expect(endedLine(job({ status: 'failed', finishedAt: null }))).toBe('The job failed.');
    expect(endedLine(job({ status: 'cancelled', finishedAt: T }))).toBe('The job was cancelled, 2026-11-27 10:05 UTC.');
    expect(endedLine(job({ status: 'running' }))).toBeNull();
    expect(at(T)).toBe('2026-11-27 10:05 UTC');
  });
});

describe('who pressed', () => {
  const workspace = { id: 'T1', name: 'Sigil' };
  const user = { id: 'U1', name: 'Ana Lima', email: 'Ana@Example.com', emailConfirmed: true, isBot: false, deleted: false, teamId: 'T1', restricted: false, ultraRestricted: false, stranger: false };
  const members = { problem: "Only full members of Sigil may use the factory's buttons; nothing was done." };

  it('is a person by their confirmed email, in lower case', () => {
    expect(slackPerson(workspace, user)).toEqual({ person: { teamId: 'T1', userId: 'U1', name: 'Ana Lima', email: 'ana@example.com' } });
  });

  it('cannot be told without a confirmed email, nor for a bot or a deactivated account', () => {
    expect(slackPerson(workspace, { ...user, email: null })).toEqual({ problem: 'Slack did not give the factory a confirmed email address for your account, so it cannot tell whether you may do this. Nothing was done.' });
    expect(slackPerson(workspace, { ...user, emailConfirmed: false })).toEqual({
      problem: 'Slack did not give the factory a confirmed email address for your account (it says the address is not confirmed), so it cannot tell whether you may do this. Nothing was done.',
    });
    // Slack saying nothing of the address is no confirmation either.
    expect(slackPerson(workspace, { ...user, emailConfirmed: null })).toEqual({ problem: expect.stringMatching(/^Slack did not give the factory a confirmed email address for your account.*Nothing was done\.$/) });
    expect(slackPerson(workspace, { ...user, isBot: true })).toEqual({ problem: 'A press by a bot is not acted on. Nothing was done.' });
    expect(slackPerson(workspace, { ...user, deleted: true })).toEqual({ problem: 'A press by a deactivated account is not acted on. Nothing was done.' });
  });

  it('is refused, whatever the list says, when not a full member of the workspace', () => {
    expect(slackPerson(workspace, { ...user, restricted: true })).toEqual(members);
    expect(slackPerson(workspace, { ...user, restricted: true, ultraRestricted: true })).toEqual(members);
    expect(slackPerson(workspace, { ...user, ultraRestricted: true })).toEqual(members);
    // Someone of another organisation in a Slack Connect channel: the press came through this workspace, but they are of their own.
    expect(slackPerson(workspace, { ...user, teamId: 'T2' })).toEqual(members);
    expect(slackPerson(workspace, { ...user, stranger: true })).toEqual(members);
    // Before the email is looked at: a guest is told why, not that their email is missing.
    expect(slackPerson(workspace, { ...user, restricted: true, email: null })).toEqual(members);
  });

  it('is refused when Slack did not say whether they are a full member', () => {
    const unsaid = { problem: "Only full members of Sigil may use the factory's buttons, and Slack did not say whether you are one; nothing was done." };
    expect(slackPerson(workspace, { ...user, teamId: null })).toEqual(unsaid);
    expect(slackPerson(workspace, { ...user, restricted: null })).toEqual(unsaid);
    expect(slackPerson(workspace, { ...user, ultraRestricted: null })).toEqual(unsaid);
  });

  it("names the factory's workspace generally when its name is not known", () => {
    expect(slackPerson({ id: 'T1', name: '' }, { ...user, restricted: true })).toEqual({ problem: "Only full members of the factory's Slack workspace may use the factory's buttons; nothing was done." });
  });
  it('is named by their name and email, or the email alone when that is their name', () => {
    expect(personName({ name: 'Ana Lima', email: 'ana@example.com' })).toBe('Ana Lima (ana@example.com)');
    expect(personName({ name: 'ana@example.com', email: 'ana@example.com' })).toBe('ana@example.com');
    expect(personName({ name: '', email: 'ana@example.com' })).toBe('ana@example.com');
  });

  it('is said to have done what they pressed, and when', () => {
    const ana = { name: 'Ana Lima', email: 'ana@example.com' };
    expect(pressedLine('approve-plan', ana, T, { rev: 3 })).toBe('Approved in Slack by Ana Lima (ana@example.com) at revision 3, 2026-11-27 10:05 UTC. Implement starts by itself.');
    expect(pressedLine('approve-plan', ana, T)).toContain('at revision ?');
    expect(pressedLine('advance', ana, T, { stage: 'review' })).toBe('Ana Lima (ana@example.com) started Review from Slack, 2026-11-27 10:05 UTC.');
    expect(pressedLine('advance', ana, T)).toContain('started the next stage');
    expect(pressedLine('retry', ana, T)).toBe('Ana Lima (ana@example.com) retried it from Slack, 2026-11-27 10:05 UTC.');
    expect(pressedLine('cancel', ana, T, { outcome: 'cancelling' })).toBe('Ana Lima (ana@example.com) cancelled the job from Slack, 2026-11-27 10:05 UTC: it stops shortly.');
    expect(pressedLine('cancel', ana, T, { outcome: 'cancelled' })).toBe('Ana Lima (ana@example.com) cancelled the job from Slack, 2026-11-27 10:05 UTC.');
  });
});

describe('reading a press', () => {
  const slack = new FakeSlack();
  const message = { channel: 'C0FACTORY01', ts: '1764000001.000100', threadTs: '1764000000.000100', text: 'Implement failed', blocks: messageBlocks('Implement failed', [{ action: 'retry', label: 'Retry', value: { job: 'job-1', item: 42 } }]), replyBroadcast: true, deleted: false };

  it('takes what a press needs from a block_actions payload as Slack documents it', () => {
    const { payload } = slack.pressEnvelope(message, 'factory.retry');
    expect(readBlockActions(payload)).toEqual({
      teamId: 'T0FAKE',
      appId: 'A0FAKE',
      userId: 'U0ANA',
      channelId: 'C0FACTORY01',
      messageTs: message.ts,
      blocks: message.blocks,
      text: 'Implement failed',
      responseUrl: payload.response_url,
      actionId: 'factory.retry',
      value: '{"v":1,"job":"job-1","item":42}',
    });
  });

  it('falls back on the user’s team and the channel and message as named elsewhere in the payload', () => {
    const { payload } = slack.pressEnvelope(message, 'factory.retry', undefined, { team: null, container: { type: 'message' }, response_url: undefined });
    expect(readBlockActions(payload)).toMatchObject({ teamId: 'T0FAKE', channelId: 'C0FACTORY01', messageTs: message.ts, responseUrl: null });
    const textless = slack.pressEnvelope({ ...message, text: '' }, 'factory.retry').payload;
    expect(readBlockActions(textless)?.text).toBe('');
  });

  it('is nothing for another interaction, a press off a message, or one without who or where', () => {
    expect(readBlockActions({ type: 'view_submission' })).toBeNull();
    expect(readBlockActions(null)).toBeNull();
    expect(readBlockActions('block_actions')).toBeNull();
    expect(readBlockActions(slack.pressEnvelope(message, 'factory.retry', undefined, { container: { type: 'view', message_ts: message.ts, channel_id: 'C1' } }).payload)).toBeNull();
    expect(readBlockActions(slack.pressEnvelope(message, 'factory.retry', undefined, { api_app_id: '' }).payload)).toBeNull();
    expect(readBlockActions(slack.pressEnvelope(message, 'factory.retry', undefined, { actions: [] }).payload)).toBeNull();
    expect(readBlockActions(slack.pressEnvelope(message, 'factory.retry', undefined, { user: null, team: null }).payload)).toBeNull();
  });

  it("answers only through a response address of Slack's", () => {
    expect(responseUrlProblem('https://hooks.slack.com/actions/T1/2/abc')).toBeNull();
    for (const url of ['http://hooks.slack.com/actions/T1/2/abc', 'https://hooks.slack.com/services/T1/2/abc', 'https://hooks.slack.com.example.com/actions/x', 'https://user:pass@hooks.slack.com/actions/x', 'not a url']) {
      expect(responseUrlProblem(url), url).toBe("the press's response address is not one of Slack's");
    }
  });

  it('offers a plan edited since again, with its link', () => {
    expect(planOfferedAgain({ ...PLAN, rev: 5, editedAt: 4 })).toEqual({
      title: 'Plan #901 was edited after it was offered for approval',
      text: ['It was edited at revision 4, so it was not approved. Read it again: ', { text: 'Plan #901', url: PLAN.url, button: 'Open Plan #901' }, ', now at revision 5.'],
    });
  });
});

describe("the buttons on a Feature run's notice", () => {
  const about = { project: 'P', repo: 'R', feature: { id: 70, title: 'Export' }, owner: null, story: { id: 72, title: 'CSV', type: 'User Story' }, reason: 'its implement step failed', dependents: [] };

  it('offers Retry on a run that stopped at a story whose last job failed, for that job', () => {
    expect(featureRunButtons({ ...about, kind: 'stopped', retry: { jobId: 'j9', workItemId: 72, stage: 'implement' } })).toEqual([{ action: 'retry', label: 'Retry the Feature run at #72', value: { job: 'j9', item: 72 } }]);
  });

  it('offers nothing otherwise', () => {
    expect(featureRunButtons({ ...about, kind: 'stopped' })).toEqual([]);
    expect(featureRunButtons({ ...about, kind: 'parked', retry: { jobId: 'j9', workItemId: 72, stage: 'implement' } })).toEqual([]);
    expect(featureRunButtons({ kind: 'run-stopped', project: 'P', repo: 'R', feature: { id: 70, title: 'Export' }, owner: null, phase: 'implement', reason: 'gone' })).toEqual([]);
  });
});
