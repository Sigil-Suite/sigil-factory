// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { JobRow } from '../db/schema.js';
import {
  directMessageText,
  lookableEmail,
  mentionsOwner,
  noticeForFeatureRun,
  noticeForJob,
  noticeLinks,
  ownerLine,
  payloadFor,
  plainText,
  retryWait,
  slackAppMessage,
  slackChannelProblem,
  slackMarkup,
  threadGone,
  webhookUrlProblem,
  type Notice,
} from './messages.js';

const SLACK = 'https://hooks.slack.com/services/T000/B000/abcdefghijklmnop';
const TEAMS = 'https://prod-12.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=secret';
const PROJECT = 'Contoso Labs';
const ORG = 'https://dev.azure.com/example';
const NO_ADDRESSES = { dashboardUrl: null, organizationUrl: null };

type Card = { attachments: { contentType: string; content: { body: { text: string }[]; actions: { type: string; title: string; url: string }[] } }[] };

const job = (stage: string, status: string, over: Partial<JobRow> = {}) =>
  ({ id: 'j1', stage, status, workItemId: 42, workItemTitle: 'Add export', workItemType: 'User Story', project: PROJECT, repo: 'Contoso Web', pullRequestId: null, error: null, ...over }) as JobRow;

describe('webhook addresses', () => {
  it('accepts only the real webhook hosts, over https', () => {
    expect(webhookUrlProblem('slack', SLACK)).toBeNull();
    expect(webhookUrlProblem('teams', TEAMS)).toBeNull();
    expect(webhookUrlProblem('teams', 'https://example.webhook.office.com/webhookb2/abc')).toBeNull();
    expect(webhookUrlProblem('teams', 'https://prod-01.westus.logic.azure.com/workflows/abc')).toBeNull();
    expect(webhookUrlProblem('teams', 'https://default1234.environment.api.powerplatform.com/powerautomate/abc')).toBeNull();
  });

  it('refuses an address that is not https, carries a user, or is not an address at all', () => {
    for (const url of ['http://hooks.slack.com/services/x', 'https://user:pw@hooks.slack.com/x', 'https://user@hooks.slack.com/x', 'hooks.slack.com/x', '']) {
      expect(webhookUrlProblem('slack', url), url).toBe('Give the full https address of the webhook.');
    }
    expect(webhookUrlProblem('teams', 'http://example.webhook.office.com/webhookb2/abc')).toBe('Give the full https address of the webhook.');
  });

  it('refuses another host, one that only ends or starts like a real one included', () => {
    for (const url of ['https://hooks.slack.com.evil.example/x', 'https://evilhooks.slack.com/x', 'https://a.hooks.slack.com/x', 'https://127.0.0.1/x']) {
      expect(webhookUrlProblem('slack', url), url).toBe('A Slack incoming webhook address starts with https://hooks.slack.com/.');
    }
    for (const url of ['https://evil-logic.azure.com.example/x', 'https://evilwebhook.office.com/x', 'https://notpowerplatform.com/x', SLACK]) {
      expect(webhookUrlProblem('teams', url), url).toBe('A Teams webhook address is on webhook.office.com, logic.azure.com or powerplatform.com.');
    }
  });
});

describe('Slack app channels', () => {
  it('takes a channel by its ID, not its name', () => {
    for (const id of ['C0123456789', 'G01ABCDEF', 'C0FACTORY01']) {
      expect(slackChannelProblem(id), id).toBeNull();
    }
    for (const id of ['#factory', 'factory', 'c0123456789', 'D0123456789', 'C01', 'C0123456789 ', '']) {
      expect(slackChannelProblem(id), id).toContain("Give the channel's ID");
    }
  });
});

describe('what a finished job says', () => {
  it('names the stage of a finished job as the dashboard does', () => {
    const title = (row: JobRow) => plainText(noticeForJob(row, NO_ADDRESSES)!.notice.title);

    expect(title(job('test', 'succeeded'))).toBe('Add tests finished: User Story #42 Add export');
    // A job from before types were kept names its work item as a work item.
    expect(title(job('test', 'succeeded', { workItemType: null }))).toBe('Add tests finished: Work item #42 Add export');
    expect(noticeForJob(job('release-notes', 'failed'), NO_ADDRESSES)).toEqual({ event: 'job-failed', notice: { title: ['Release notes failed: ', 'User Story #42 Add export'], text: 'The job failed.', url: undefined } });
    expect(title(job('address', 'cancelled'))).toBe('Address review cancelled: User Story #42 Add export');
    expect(title(job('test', 'succeeded', { workItemTitle: null }))).toBe('Add tests finished: User Story #42');
    // A stage this version does not know keeps its stored name; a job that is not finished says nothing.
    expect(title(job('deploy', 'succeeded'))).toBe('deploy finished: User Story #42 Add export');
    expect(noticeForJob(job('test', 'running'), NO_ADDRESSES)).toBeNull();
  });

  it('gives the first line of the reason a job failed, at most 300 characters', () => {
    expect(noticeForJob(job('implement', 'failed', { error: 'Verification failed.\nLong log follows' }), NO_ADDRESSES)?.notice.text).toBe('Verification failed.');
    expect(noticeForJob(job('implement', 'failed', { error: 'x'.repeat(400) }), NO_ADDRESSES)?.notice.text).toHaveLength(300);
  });

  it('links the work item and the pull request to Azure DevOps, and the job to the dashboard, each where its address is known', () => {
    const found = noticeForJob(job('implement', 'succeeded', { pullRequestId: 7 }), { dashboardUrl: 'https://factory.example.com', organizationUrl: ORG })!;

    expect(found.event).toBe('job-needs-review');
    expect(found.notice.url).toBe('https://factory.example.com/#/jobs/j1');
    expect(noticeLinks(found.notice)).toEqual([
      { text: 'User Story #42 Add export', url: `${ORG}/Contoso%20Labs/_workitems/edit/42`, button: 'Open User Story #42' },
      { text: 'Pull request 7', url: `${ORG}/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7`, button: 'Open pull request 7' },
    ]);
    expect(plainText(found.notice.text)).toBe('The result is on the work item, in Contoso Labs / Contoso Web. Pull request 7 is ready to look at.');
    // Without the organization's address, the same words with no links; without the dashboard's, no link to the job.
    const plain = noticeForJob(job('implement', 'succeeded', { pullRequestId: 7 }), NO_ADDRESSES)!;
    expect(noticeLinks(plain.notice)).toEqual([]);
    expect(plainText(plain.notice.text)).toBe(plainText(found.notice.text));
    expect(plain.notice.url).toBeUndefined();
    // A job with no pull request names none.
    expect(plainText(noticeForJob(job('plan', 'succeeded'), NO_ADDRESSES)!.notice.text)).toBe('The result is on the work item, in Contoso Labs / Contoso Web.');
    expect(noticeLinks(noticeForJob(job('plan', 'failed'), { dashboardUrl: null, organizationUrl: ORG })!.notice)).toHaveLength(1);
  });
});

describe("what a Feature's own refine and plan say", () => {
  const feature = (stage: string, over: Partial<JobRow> = {}) => job(stage, 'succeeded', { workItemId: 70, workItemType: 'Feature', workItemTitle: 'Export', featureRunId: 'run-1', ...over });

  it('says the refinements are ready, and the Plan waits for approval, to the owner of the Feature', () => {
    const refined = noticeForJob(feature('refine'), NO_ADDRESSES)!;
    expect(refined.event).toBe('job-needs-review');
    expect(plainText(refined.notice.title)).toBe('Refinements ready: Feature #70 Export');
    expect(plainText(refined.notice.text)).toContain('Starting plan on the Feature applies them');
    const planned = noticeForJob(feature('plan'), NO_ADDRESSES)!;
    expect(plainText(planned.notice.title)).toBe('Plan waiting for approval: Feature #70 Export');
    expect(plainText(planned.notice.text)).toContain('Moving it to Approved starts implement');
  });

  it('says that factory:auto carries the run on, not that a person is needed (story 680)', () => {
    const refined = noticeForJob(feature('refine'), NO_ADDRESSES, true)!;
    expect(plainText(refined.notice.title)).toBe('Refine finished: Feature #70 Export');
    expect(plainText(refined.notice.text)).toContain('plan follows by itself');
    expect(plainText(refined.notice.text)).not.toContain('start Plan here');
    const planned = noticeForJob(feature('plan'), NO_ADDRESSES, true)!;
    expect(plainText(planned.notice.title)).toBe('Plan written: Feature #70 Export');
    expect(plainText(planned.notice.text)).toContain('implement starts by itself from the Plan as written');
    expect(plainText(noticeForJob(feature('plan'), NO_ADDRESSES, false)!.notice.title)).toBe('Plan waiting for approval: Feature #70 Export');
  });

  it('says what any job says for a Feature outside a run, a failed one, or another stage', () => {
    expect(plainText(noticeForJob(feature('refine', { featureRunId: null }), NO_ADDRESSES)!.notice.title)).toBe('Refine finished: Feature #70 Export');
    expect(plainText(noticeForJob(feature('plan', { status: 'failed' }), NO_ADDRESSES)!.notice.title)).toBe('Plan failed: Feature #70 Export');
    expect(plainText(noticeForJob(feature('review'), NO_ADDRESSES)!.notice.title)).toBe('Review finished: Feature #70 Export');
  });
});

describe('what a stuck Feature run says', () => {
  const about = {
    kind: 'stopped' as const,
    project: PROJECT,
    repo: 'Contoso Web',
    feature: { id: 70, title: 'Export' },
    story: { id: 71, title: 'Export a plan', type: 'User Story' },
    owner: 'Olga Owner',
    reason: 'its implement step failed',
    dependents: [],
  };

  it("names the Feature's owner, the story with a link to it, and the reason, as a failure in the Feature's thread", () => {
    const found = noticeForFeatureRun(about, { dashboardUrl: null, organizationUrl: ORG });
    expect(found.event).toBe('job-failed');
    expect(plainText(found.notice.title)).toBe('Feature run stopped: Feature #70 Export');
    expect(plainText(found.notice.text)).toBe('Olga Owner, who owns the Feature, is needed. User Story #71 Export a plan is stuck: its implement step failed. Nothing more of the Feature is built until factory:implement is put back on it, or the run is retried.');
    expect(noticeLinks(found.notice)).toEqual([
      { text: 'Feature #70 Export', url: `${ORG}/Contoso%20Labs/_workitems/edit/70`, button: 'Open Feature #70' },
      { text: 'User Story #71 Export a plan', url: `${ORG}/Contoso%20Labs/_workitems/edit/71`, button: 'Open User Story #71' },
    ]);
  });

  it("links to the run's page in the dashboard when the dashboard's address is known", () => {
    expect(noticeForFeatureRun(about, { dashboardUrl: 'https://factory.example.com', organizationUrl: null }).notice.url).toBe('https://factory.example.com/#/feature-runs/Contoso%20Labs/70');
    expect(noticeForFeatureRun(about, NO_ADDRESSES).notice.url).toBeUndefined();
  });

  it('says a run stopped with no story to blame, in which phase and why', () => {
    const stopped = noticeForFeatureRun({ kind: 'run-stopped', project: PROJECT, repo: 'Contoso Web', feature: { id: 70, title: 'Export' }, owner: null, phase: 'implement', reason: 'its Feature branch feature/70-export is not in the repo any more' }, NO_ADDRESSES);
    expect(stopped.event).toBe('job-failed');
    expect(plainText(stopped.notice.title)).toBe('Feature run stopped: Feature #70 Export');
    expect(plainText(stopped.notice.text)).toBe(
      'The Feature has no owner. The run stopped in implement: its Feature branch feature/70-export is not in the repo any more. Nothing more of the Feature is done until factory:implement is put back on it.',
    );
  });

  it("tells the Feature's owner that the pull request into the default branch is open", () => {
    const base = { kind: 'pull-request-open' as const, project: PROJECT, repo: 'Contoso Web', feature: { id: 70, title: 'Export' }, owner: 'Ana Lima', pullRequest: { id: 300, url: 'https://dev.azure.com/acme/pr/300' } };
    const open = noticeForFeatureRun(base, { dashboardUrl: 'https://factory.example.com', organizationUrl: null });
    expect(open.event).toBe('job-needs-review');
    expect(plainText(open.notice.title)).toBe('Feature pull request open: Feature #70 Export');
    expect(plainText(open.notice.text)).toBe(
      "Ana Lima, who owns the Feature: Pull request 300 from the Feature branch into the default branch is open, and the review of the whole Feature follows. Completing it is a person's: the factory never completes it.",
    );
    expect(open.notice.url).toBe('https://factory.example.com/#/feature-runs/Contoso%20Labs/70');
    const nobody = noticeForFeatureRun({ ...base, owner: null, pullRequest: { id: 300, url: '' } }, NO_ADDRESSES);
    expect(plainText(nobody.notice.text)).toMatch(/^The Feature has no owner: Pull request 300 from/);
    expect(nobody.notice.url).toBeUndefined();
  });

  it("tells the Feature's owner that a bug's triage is ready for their decision, linking to the triage job", () => {
    const base = { kind: 'bug-triaged' as const, project: PROJECT, repo: 'Contoso Web', feature: { id: 70, title: 'Export' }, owner: 'Ana Lima', bug: { id: 81, title: 'Crash', type: 'Bug' }, jobId: 'job-1' };
    const ready = noticeForFeatureRun(base, { dashboardUrl: 'https://factory.example.com', organizationUrl: null });
    expect(ready.event).toBe('job-needs-review');
    expect(plainText(ready.notice.title)).toBe('Bug triage ready in a Feature run: Feature #70 Export');
    expect(plainText(ready.notice.text)).toBe(
      'Bug #81 Crash is triaged; the triage is on the bug. Ana Lima, who owns the Feature, decides: set it to Active for the run to fix it after the story in progress, or leave it New and the run leaves it alone.',
    );
    expect(ready.notice.url).toBe('https://factory.example.com/#/jobs/job-1');
    const nobody = noticeForFeatureRun({ ...base, owner: null }, NO_ADDRESSES);
    expect(plainText(nobody.notice.text)).toContain('The Feature has no owner to decide: set it to Active');
    expect(nobody.notice.url).toBeUndefined();
  });

  it('says what was parked with the story, and when the Feature has no owner', () => {
    const parked = noticeForFeatureRun({ ...about, kind: 'parked', owner: null, dependents: [73, 76] }, NO_ADDRESSES);
    expect(plainText(parked.notice.title)).toBe('Story parked in a Feature run: Feature #70 Export');
    expect(plainText(parked.notice.text)).toBe(
      'The Feature has no owner. User Story #71 Export a plan is stuck: its implement step failed. It is parked with 2 stories that depend on it (#73, #76), and the rest of the Feature is built.',
    );
    expect(plainText(noticeForFeatureRun({ ...about, kind: 'parked', dependents: [73] }, NO_ADDRESSES).notice.text)).toContain('It is parked with the story that depends on it (#73), and');
    expect(plainText(noticeForFeatureRun({ ...about, kind: 'parked', story: { ...about.story, title: '' } }, NO_ADDRESSES).notice.text)).toContain('User Story #71 is stuck: its implement step failed. It is parked, and');
  });

  it("says the Feature's pull request into the default branch is left to its owner once factory:auto used its rounds (story 680)", () => {
    const rounds = { kind: 'rounds' as const, project: PROJECT, repo: 'Contoso Web', feature: { id: 70, title: 'Export' }, owner: 'Olga Owner', reason: 'its pipeline run still fails', pullRequest: { id: 501, url: `${ORG}/Contoso%20Labs/_git/Contoso%20Web/pullrequest/501` } };
    const found = noticeForFeatureRun(rounds, NO_ADDRESSES);
    expect(found.event).toBe('job-failed');
    expect(plainText(found.notice.title)).toBe('Feature run stopped: Feature #70 Export');
    expect(plainText(found.notice.text)).toBe(
      'Olga Owner, who owns the Feature, is needed. Pull request 501 into the default branch: its pipeline run still fails. factory:auto has used its fix and address rounds, and nothing more is started by itself.',
    );
    expect(noticeLinks(found.notice)).toContainEqual({ text: 'Pull request 501', url: rounds.pullRequest.url, button: 'Open pull request 501' });
    expect(plainText(noticeForFeatureRun({ ...rounds, pullRequest: { id: 501, url: null } }, NO_ADDRESSES).notice.text)).toContain('Pull request 501 into the default branch');
    expect(plainText(noticeForFeatureRun({ ...rounds, reason: "the address job changed no file and left the review's findings for a person", left: true }, NO_ADDRESSES).notice.text)).toBe(
      "Olga Owner, who owns the Feature, is needed. Pull request 501 into the default branch: the address job changed no file and left the review's findings for a person. A review of the same commit would find the same, and nothing more is started by itself.",
    );
  });
});

describe('the body each service is sent', () => {
  const notice: Notice = { title: 'Plan failed: #42', text: 'Out of turns.', url: 'https://factory.example.com/#/jobs/1' };
  const linked: Notice = {
    title: ['Implement finished: ', { text: 'Bug #42 R&D <export>', url: `${ORG}/P/_workitems/edit/42`, button: 'Open Bug #42' }],
    text: ['The result is on the work item. ', { text: 'Pull request 7', url: `${ORG}/P/_git/R/pullrequest/7`, button: 'Open pull request 7' }, ' is ready to look at.'],
    url: 'https://factory.example.com/#/jobs/1',
  };

  it('builds the body each service expects', () => {
    expect(payloadFor('slack', notice)).toEqual({ text: '*Plan failed: #42*\nOut of turns.\n<https://factory.example.com/#/jobs/1|Open in Sigil Factory>' });
    const card = payloadFor('teams', notice) as Card;
    expect(card.attachments[0]!.contentType).toBe('application/vnd.microsoft.card.adaptive');
    expect(card.attachments[0]!.content.body.map((block) => block.text)).toEqual(['Plan failed: #42', 'Out of turns.']);
    expect(card.attachments[0]!.content.actions).toEqual([{ type: 'Action.OpenUrl', title: 'Open in Sigil Factory', url: notice.url }]);
  });

  it('makes the work item and the pull request links in Slack, and buttons in Teams', () => {
    expect(slackMarkup(linked)).toBe(
      `*Implement finished: <${ORG}/P/_workitems/edit/42|Bug #42 R&amp;D &lt;export&gt;>*\nThe result is on the work item. <${ORG}/P/_git/R/pullrequest/7|Pull request 7> is ready to look at.\n<https://factory.example.com/#/jobs/1|Open in Sigil Factory>`,
    );
    expect(payloadFor('slack', linked)).toEqual({ text: slackMarkup(linked) });
    const card = payloadFor('teams', linked, 'Acme Forge') as Card;
    expect(card.attachments[0]!.content.body.map((block) => block.text)).toEqual(['Implement finished: Bug #42 R&D <export>', 'The result is on the work item. Pull request 7 is ready to look at.']);
    expect(card.attachments[0]!.content.actions.map((action) => [action.title, action.url])).toEqual([
      ['Open Bug #42', `${ORG}/P/_workitems/edit/42`],
      ['Open pull request 7', `${ORG}/P/_git/R/pullrequest/7`],
      ['Open in Acme Forge', notice.url],
    ]);
  });

  it("calls the dashboard by the deployment's own name when it has one", () => {
    expect(payloadFor('slack', notice, 'Acme Forge')).toEqual({ text: '*Plan failed: #42*\nOut of turns.\n<https://factory.example.com/#/jobs/1|Open in Acme Forge>' });
    // A name cannot end the link or start another piece of Slack markup.
    expect(payloadFor('slack', notice, 'R&D <Forge>')).toEqual({ text: '*Plan failed: #42*\nOut of turns.\n<https://factory.example.com/#/jobs/1|Open in R&amp;D &lt;Forge&gt;>' });
    // With no link, nothing is added.
    expect(payloadFor('slack', { title: 'Plan failed: #42', text: 'Out of turns.' }, 'Acme Forge')).toEqual({ text: '*Plan failed: #42*\nOut of turns.' });
    expect((payloadFor('teams', { title: 'Plan failed: #42', text: 'Out of turns.' }) as Card).attachments[0]!.content.actions).toEqual([]);
  });

  it('sends a Slack app channel the same text, with link previews off', () => {
    expect(slackAppMessage(linked, 'Acme Forge')).toEqual({ text: slackMarkup(linked, 'Acme Forge'), unfurl_links: false, unfurl_media: false });
    expect(slackAppMessage(notice).text).toContain('Open in Sigil Factory');
  });
});

describe("how the notifier reads Slack's answers", () => {
  it('starts a new thread only when Slack says the thread is not there', () => {
    for (const error of ['thread_not_found', 'message_not_found', 'cannot_reply_to_message', 'invalid_thread_ts']) {
      expect(threadGone(error), error).toBe(true);
    }
    for (const error of ['channel_not_found', 'not_in_channel', 'invalid_auth', 'ratelimited', 'is_archived']) {
      expect(threadGone(error), error).toBe(false);
    }
  });


  it("waits once for Slack's rate limit when the wait is short, and otherwise gives up", () => {
    expect(retryWait('3', 0)).toBe(3000);
    expect(retryWait('0.5', 0)).toBe(500);
    // Ten seconds is the longest it waits.
    expect(retryWait('10', 0)).toBe(10_000);
    expect(retryWait('10.001', 0)).toBeNull();
    expect(retryWait('30', 0)).toBeNull();
    expect(retryWait('1', 1)).toBeNull();
    // No wait given, or one that cannot be read: a second.
    expect(retryWait(null, 0)).toBe(1000);
    expect(retryWait(' ', 0)).toBe(1000);
    expect(retryWait('soon', 0)).toBe(1000);
    expect(retryWait('-2', 0)).toBe(1000);
  });
});

describe("the owner's mention", () => {
  it('is made in a message with a result to look at and in a failure, and in nothing else', () => {
    expect(mentionsOwner('job-needs-review')).toBe(true);
    expect(mentionsOwner('job-failed')).toBe(true);
    for (const event of ['job-started', 'job-cancelled', 'plan-changed', 'credential-expiring'] as const) {
      expect(mentionsOwner(event), event).toBe(false);
    }
  });

  it('names the owner by their Slack user ID', () => {
    expect(ownerLine('U0ANA')).toBe('Assigned to <@U0ANA>.');
  });

  it("sends the owner the message's text and lines in a direct message, without the mention, with the link to it when there is one", () => {
    expect(directMessageText('*Implement failed: Bug #42*\nVerification failed.', ['<https://example/plan|The plan>'], 'https://example.slack.com/archives/C0FACTORY01/p1764000001000100')).toBe(
      '*Implement failed: Bug #42*\nVerification failed.\n<https://example/plan|The plan>\n<https://example.slack.com/archives/C0FACTORY01/p1764000001000100|See it in its thread>',
    );
    expect(directMessageText('*Implement failed: Bug #42*', [], null)).toBe('*Implement failed: Bug #42*');
  });

  it('looks up only a sign-in name that is an email address', () => {
    for (const signIn of ['ana@example.com', ' Ana.Lima@Example.co.uk ']) {
      expect(lookableEmail(signIn), signIn).toBe(true);
    }
    for (const signIn of ['', 'ana', 'ana@example', '72f988bf\\0a1b2c3d', 'ana lima@example.com', 'a@b@example.com']) {
      expect(lookableEmail(signIn), signIn).toBe(false);
    }
  });
});
