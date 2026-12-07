// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CREDENTIAL_NAMES, type Stage } from '@sigil-factory/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import { AuditLog } from '../db/audit.js';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { OperationalState } from '../db/operational-state.js';
import type { JobRow } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { SlackStore } from '../db/slack.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { JobActions } from '../orchestrator/actions.js';
import { ChatActions } from '../orchestrator/chat-actions.js';
import { FakeWorkItemGateway } from '../orchestrator/fakes.js';
import { Intake } from '../orchestrator/intake.js';
import { Notifier } from './notifier.js';
import { SlackPresses } from './slack-presses.js';
import { ANA, FAKE_BOT_TOKEN, FAKE_TEAM, FakeSlack, type FakeSlackMessage } from './testing.js';

const CHANNEL = 'C0FACTORY01';
const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const ORG = 'https://dev.azure.com/example';

/**
 * The buttons on the factory's Slack messages, from the message to the press: which messages
 * have which buttons, the message a running job has and what becomes of it when the job ends,
 * and a press handled as Slack sends it, through to what the factory does and what the message
 * says afterwards. Slack is the fake; the database is real.
 */
describe("the buttons on the factory's Slack messages", () => {
  let handle: DbHandle;
  let store: CredentialStore;
  let settings: SettingsRepository;
  let jobs: JobRepository;
  let slackStore: SlackStore;
  let slack: FakeSlack;
  let notifier: Notifier;
  let warnings: { msg: string; reason?: string }[];

  beforeEach(async () => {
    handle = await openTestDatabase();
    store = new CredentialStore(handle.db, generateKey());
    settings = new SettingsRepository(handle.db);
    jobs = new JobRepository(handle.db);
    slackStore = new SlackStore(handle.db);
    slack = new FakeSlack();
    warnings = [];
    notifier = new Notifier({
      credentials: store,
      settings,
      state: new OperationalState(handle.db),
      slack: slackStore,
      logger: createLogger('warn', { write: (line: string) => void warnings.push(JSON.parse(line)) }),
      fetch: slack.fetch,
    });
    await settings.setOrganizationUrl(ORG);
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('ana@example.com');
    await store.set(CREDENTIAL_NAMES.slackBotToken, FAKE_BOT_TOKEN);
    await slackStore.setChannel(null, CHANNEL);
  });

  afterEach(() => handle.close());

  const jobOf = async (stage: Stage, status: 'succeeded' | 'failed' | 'cancelled' | 'running'): Promise<JobRow> => {
    const job = await jobs.create({ project: PROJECT, workItemId: 42, workItemTitle: 'Add export', workItemType: 'Bug', repo: REPO, stage, triggeredBy: 'ana@example.com', triggerTag: `factory:${stage}`, triggeredAt: Date.now() });
    await jobs.claimNext((candidate) => candidate.id === job.id);
    return status === 'running' ? (await jobs.get(job.id))! : (await jobs.finish(job.id, { status, ...(status === 'failed' ? { error: 'Verification failed.' } : {}) }))!;
  };
  /** The action IDs of a message's buttons, in order. */
  const buttonsOf = (message: FakeSlackMessage | undefined) =>
    ((message?.blocks ?? []) as { type: string; elements?: { action_id: string }[] }[]).flatMap((block) => (block.type === 'actions' ? block.elements!.map((element) => element.action_id) : []));
  const NOTHING_AFTER = { awaitingPerson: false, plan: null };
  const plan = { id: 901, type: 'Plan', rev: 2, url: `${ORG}/Contoso%20Labs/_workitems/edit/901`, approval: 'state' as const };

  it('gives each finished job the buttons that move its work item on, and none without the worker’s word', async () => {
    await notifier.notifyJob(await jobOf('plan', 'succeeded'), { awaitingPerson: true, plan });
    await notifier.notifyJob(await jobOf('implement', 'failed'), NOTHING_AFTER);
    await notifier.notifyJob(await jobOf('refine', 'succeeded'), { awaitingPerson: true, plan: null });
    await notifier.notifyJob(await jobOf('review', 'succeeded'), { awaitingPerson: true, plan: null });
    await notifier.notifyJob(await jobOf('implement', 'failed'));

    expect(slack.messages.map(buttonsOf)).toEqual([['factory.approve-plan', 'factory.open-plan'], ['factory.retry'], ['factory.advance'], [], []]);
    // A message with buttons keeps its text for notifications, and the plan's link is under it.
    const [planMessage, , , review, plain] = slack.messages;
    expect(planMessage!.text).toContain(`The plan is <${plan.url}|Plan #901>, at revision 2: read it there before you approve it.`);
    expect((planMessage!.blocks![0] as { text: { text: string } }).text.text).toBe(planMessage!.text);
    // One without buttons is text alone, as before there were buttons.
    expect(review!.blocks).toBeNull();
    expect(plain!.blocks).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("gives a running job a message in its thread with Cancel, and says how it ended in place of the button, even where that event is off", async () => {
    await notifier.notifyJob(await jobOf('plan', 'succeeded'), NOTHING_AFTER);
    const running = await jobOf('implement', 'running');
    await notifier.notifyStarted(running);

    const started = slack.messages[1]!;
    expect(started).toMatchObject({ threadTs: slack.messages[0]!.ts, replyBroadcast: false, text: expect.stringContaining('*Implement started: <') });
    expect(buttonsOf(started)).toEqual(['factory.cancel']);
    expect(await slackStore.messagesForJob(running.id)).toMatchObject([{ ts: started.ts, event: 'job-started' }]);

    // A press is kept on the message and stays when the job ends.
    await slackStore.setNote(CHANNEL, started.ts, 'Ana Lima (ana@example.com) cancelled the job from Slack, 2026-11-27 10:05 UTC.');
    const ended = await jobs.finish(running.id, { status: 'cancelled' });
    await notifier.notifyJob(ended, NOTHING_AFTER);

    expect(started.blocks).toEqual([
      { type: 'section', text: { type: 'mrkdwn', text: expect.stringContaining('*Implement started:') } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'Ana Lima (ana@example.com) cancelled the job from Slack, 2026-11-27 10:05 UTC.' }] },
      { type: 'context', elements: [{ type: 'mrkdwn', text: expect.stringMatching(/^The job was cancelled, \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/) }] },
    ]);
    // The cancellation itself is not announced: that event is off by default.
    expect(slack.messages).toHaveLength(2);
  });

  it('says nothing of a start where the level posts through a webhook, or not at all, and logs what it could not do', async () => {
    await slackStore.removeChannel(null);
    await notifier.notifyStarted(await jobOf('implement', 'running'));
    expect(slack.messages).toEqual([]);

    await slackStore.setChannel(null, 'C0GONE0001');
    await notifier.notifyStarted(await jobOf('implement', 'running'));
    expect(warnings).toContainEqual(expect.objectContaining({ msg: 'could not say in Slack that the job started' }));

    // Its end changes nothing without a bot token, and is logged when Slack refuses.
    await slackStore.setChannel(null, CHANNEL);
    const running = await jobOf('implement', 'running');
    await notifier.notifyStarted(running);
    slack.channels.delete(CHANNEL);
    await notifier.notifyJob(await jobs.finish(running.id, { status: 'succeeded' }), NOTHING_AFTER);
    expect(warnings).toContainEqual(expect.objectContaining({ msg: "could not update the Slack message of the job's start", reason: 'Slack answered chat.update with channel_not_found' }));
    await store.delete(CREDENTIAL_NAMES.slackBotToken);
    await notifier.notifyJob(await jobs.get(running.id), NOTHING_AFTER);
  });

  describe('pressed', () => {
    let gateway: FakeWorkItemGateway;
    let audit: AuditLog;
    let presses: SlackPresses;

    beforeEach(() => {
      gateway = new FakeWorkItemGateway();
      gateway.actingAs = { id: 'id-app', name: 'Sigil Factory', displayName: 'Sigil Factory', kind: 'app' };
      gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:awaiting-review'] });
      audit = new AuditLog(handle.db);
      const logger = createLogger('silent');
      const intake = new Intake(
        jobs,
        gateway,
        { isAllowedUser: (user, scope) => settings.isAllowedUserFor(user, scope), resolveRepo: (project, repo) => settings.resolveRepo(project, repo), enabledRepos: () => [REPO], allowsFactoryAuto: () => true },
        logger,
      );
      const chat = new ChatActions({
        jobs,
        settings,
        plans: gateway,
        actions: new JobActions(jobs, gateway, { cancel: () => false }, logger),
        intake,
        recordApproval: (approval, entry) =>
          handle.db.transaction(async (tx) => {
            await new SlackStore(tx).recordApproval(approval);
            await audit.record(entry, tx);
          }),
        audit: (entry) => audit.record(entry),
        approving: new Set(),
        poll: () => undefined,
        logger,
      });
      presses = new SlackPresses({ credentials: store, slack: slackStore, chat: () => chat, poster: notifier, logger, fetch: slack.fetch });
    });

    it('approves the plan, as Slack sends the press, and replaces the button with who approved it', async () => {
      const planJob = await jobOf('plan', 'succeeded');
      const written = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: ['factory:plan-item'] });
      await notifier.notifyJob(planJob, { awaitingPerson: true, plan: { id: written.id, type: 'Plan', rev: written.rev, url: written.url, approval: 'state' } });
      const message = slack.messages[0]!;

      await presses.handle(slack.pressEnvelope(message, 'factory.approve-plan').payload);

      expect((await gateway.childrenOfType(PROJECT, 42, 'Plan'))[0]!.state).toBe('Approved');
      expect(await slackStore.approvalAt(PROJECT, written.id, 2)).toMatchObject({ email: 'ana@example.com', slackUserName: 'Ana Lima', rev: 1 });
      expect(buttonsOf(message)).toEqual([]);
      expect(message.blocks!.at(-1)).toEqual({ type: 'context', elements: [{ type: 'mrkdwn', text: expect.stringMatching(/^Approved in Slack by Ana Lima \(ana@example\.com\) at revision 1, .* UTC\. Implement starts by itself\.$/) }] });
      expect(slack.private).toEqual([]);
      expect((await slackStore.messageAt(CHANNEL, message.ts))!.note).toContain('Approved in Slack by Ana Lima');
    });

    it('offers a plan edited since again in the thread, and tells the presser alone', async () => {
      const planJob = await jobOf('plan', 'succeeded');
      const written = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: ['factory:plan-item'] });
      await notifier.notifyJob(planJob, { awaitingPerson: true, plan: { id: written.id, type: 'Plan', rev: written.rev, url: written.url, approval: 'state' } });
      gateway.editPlan(PROJECT, written.id, '1. Add it, and more.');

      await presses.handle(slack.pressEnvelope(slack.messages[0]!, 'factory.approve-plan').payload);

      expect(slack.private.map((entry) => entry.body.text)).toEqual([expect.stringContaining('was edited after this message offered it, at revision 2')]);
      const again = slack.messages[1]!;
      expect(again).toMatchObject({ threadTs: slack.messages[0]!.ts, replyBroadcast: false, text: expect.stringContaining(`was edited after it was offered for approval`) });
      expect(buttonsOf(again)).toEqual(['factory.approve-plan', 'factory.open-plan']);
      expect(await slackStore.messagesForJob(planJob.id)).toMatchObject([{ event: 'job-needs-review' }, { event: 'plan-changed' }]);

      // Approve on the plan offered again approves it at the revision it shows.
      await presses.handle(slack.pressEnvelope(again, 'factory.approve-plan').payload);
      expect((await gateway.childrenOfType(PROJECT, 42, 'Plan'))[0]!.state).toBe('Approved');
      expect(await slackStore.approvalAt(PROJECT, written.id, 3)).toMatchObject({ rev: 2 });
    });

    it('retries a failed job, and refuses someone not on the list to them alone', async () => {
      const failed = await jobOf('implement', 'failed');
      await notifier.notifyJob(failed, NOTHING_AFTER);
      const message = slack.messages[0]!;
      slack.users.set('U0BEN', { id: 'U0BEN', name: 'ben', real_name: 'Ben', is_email_confirmed: true, profile: { email: 'ben@example.com' } });

      await presses.handle(slack.pressEnvelope(message, 'factory.retry', { id: 'U0BEN', name: 'ben' }).payload);
      expect(slack.private.map((entry) => entry.body.text)).toEqual([expect.stringContaining('ben@example.com, is not on the list')]);
      expect(buttonsOf(message)).toEqual(['factory.retry']);

      await presses.handle(slack.pressEnvelope(message, 'factory.retry').payload);
      expect((await jobs.listForWorkItem(PROJECT, 42)).at(-1)).toMatchObject({ status: 'queued', triggeredBy: 'slack:ana@example.com' });
      expect(buttonsOf(message)).toEqual([]);
      expect((await audit.list({})).entries.map((entry) => entry.action)).toEqual(['chat.retry', 'chat.refused']);
    });

    it('refuses a guest, and someone of another organisation in a shared channel, though their email is on the list', async () => {
      const failed = await jobOf('implement', 'failed');
      await notifier.notifyJob(failed, NOTHING_AFTER);
      const message = slack.messages[0]!;
      const members = "Only full members of Example may use the factory's buttons; nothing was done.";

      slack.users.set(ANA.id, { ...ANA, is_restricted: true, is_ultra_restricted: true });
      await presses.handle(slack.pressEnvelope(message, 'factory.retry').payload);
      slack.users.set(ANA.id, { ...ANA, team_id: 'T0OTHER' });
      await presses.handle(slack.pressEnvelope(message, 'factory.retry').payload);

      expect(slack.private.map((entry) => entry.body.text)).toEqual([members, members]);
      expect(buttonsOf(message)).toEqual(['factory.retry']);
      expect(await jobs.listForWorkItem(PROJECT, 42)).toHaveLength(1);
      const entries = (await audit.list({})).entries;
      expect(entries.map((entry) => entry.action)).toEqual(['chat.refused', 'chat.refused']);
      expect(entries.map((entry) => entry.detail)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ reason: members, matchedTo: null, slack: expect.objectContaining({ teamId: FAKE_TEAM, userId: ANA.id }) }),
          expect.objectContaining({ reason: members, matchedTo: null, slack: expect.objectContaining({ teamId: 'T0OTHER', userId: ANA.id }) }),
        ]),
      );
    });
  });
});
