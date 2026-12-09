// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Stage } from '@sigil-factory/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog } from '../db/audit.js';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import type { JobRow } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { SlackStore } from '../db/slack.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { personName } from '../notify/buttons.js';
import { defaultJobSettings } from '../db/job-settings.js';
import { gateImplement } from '../stages/plan-run.js';
import type { FactoryStageRunnerDependencies } from '../stages/runner.js';
import { JobActions } from './actions.js';
import { ChatActions, type ChatPress, type ChatPresser } from './chat-actions.js';
import { FakeWorkItemGateway } from './fakes.js';
import { Intake } from './intake.js';
import { PlanApprovals } from './plan-approvals.js';
import type { TagAdder } from './ports.js';

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const T = Date.UTC(2026, 10, 27, 10, 5);
/** The factory's own app, as Azure DevOps records it: what the factory signs in as. */
const APP: TagAdder = { id: 'id-app', name: 'Sigil Factory', displayName: 'Sigil Factory', kind: 'app' };
const ANA: ChatPresser = { person: { teamId: 'T0FAKE', userId: 'U0ANA', name: 'Ana Lima', email: 'ana@example.com' } };
const BEN: ChatPresser = { person: { teamId: 'T0FAKE', userId: 'U0BEN', name: 'Ben', email: 'ben@example.com' } };

/**
 * What a button pressed in Slack does inside the factory, against the database and a fake Azure
 * DevOps: who may press, the checks against the job as it is now, the code paths it shares with
 * the dashboard and the tags, the record of a plan approved from Slack with its audit entry, and
 * implement's gate taking that record for the approval.
 */
describe('a button pressed in Slack, in the factory', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let settings: SettingsRepository;
  let audit: AuditLog;
  let slack: SlackStore;
  let gateway: FakeWorkItemGateway;
  let intake: Intake;
  let approving: Set<string>;
  let polls: number;
  let cancelled: string[];
  let recordFails: boolean;
  let chat: ChatActions;
  const logger = createLogger('silent');

  beforeEach(async () => {
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    settings = new SettingsRepository(handle.db);
    audit = new AuditLog(handle.db);
    slack = new SlackStore(handle.db, () => T);
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('ana@example.com');
    gateway = new FakeWorkItemGateway();
    gateway.actingAs = APP;
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:awaiting-review'] });
    intake = new Intake(
      jobs,
      gateway,
      {
        isAllowedUser: (user, scope) => settings.isAllowedUserFor(user, scope),
        resolveRepo: (project, repo) => settings.resolveRepo(project, repo),
        enabledRepos: (project) => settings.enabledRepos(project),
        allowsFactoryAuto: () => true,
        factoryIdentity: async () => ({ credential: 'service-principal', identity: { id: APP.id, name: APP.name, kind: 'app' } }),
      },
      logger,
    );
    approving = new Set();
    polls = 0;
    cancelled = [];
    recordFails = false;
    chat = new ChatActions({
      jobs,
      settings,
      plans: gateway,
      actions: new JobActions(jobs, gateway, { cancel: (id) => (cancelled.push(id), true) }, logger),
      intake,
      recordApproval: (approval, entry) =>
        handle.db.transaction(async (tx) => {
          await new SlackStore(tx, () => T).recordApproval(approval);
          if (recordFails) {
            throw new Error('the database is full');
          }
          await audit.record(entry, tx);
        }),
      audit: (entry) => audit.record(entry),
      approving,
      poll: () => void (polls += 1),
      logger,
      now: () => T,
    });
  });

  afterEach(() => handle.close());

  /** A job of the work item, finished as `status` unless it is to be left queued or running. */
  const jobOf = async (stage: Stage, status: 'succeeded' | 'failed' | 'cancelled' | 'queued' | 'running', over: { workItemId?: number } = {}): Promise<JobRow> => {
    const job = await jobs.create({ project: PROJECT, workItemId: over.workItemId ?? 42, workItemTitle: 'Add export', repo: REPO, stage, triggeredBy: 'ana@example.com', triggerTag: `factory:${stage}`, triggeredAt: 0 });
    if (status === 'queued') {
      return job;
    }
    await jobs.claimNext((candidate) => candidate.id === job.id);
    return status === 'running' ? (await jobs.get(job.id))! : (await jobs.finish(job.id, { status, ...(status === 'failed' ? { error: 'x' } : {}) }))!;
  };
  const press = (action: ChatPress['action'], job: JobRow, who: ChatPresser = ANA, extra: Partial<ChatPress['value']> = {}) => chat.press({ action, value: { job: job.id, item: job.workItemId, ...extra }, who });
  /** The audit log, oldest first. */
  const entries = async () => (await audit.list({})).entries.reverse().map((entry) => ({ actor: entry.actor, action: entry.action, target: entry.target, detail: entry.detail }));

  it('retries a failed job as the dashboard does, recorded as retried from Slack, with an audit entry naming the Slack user and the match', async () => {
    const failed = await jobOf('implement', 'failed');

    const outcome = await press('retry', failed);

    expect(outcome).toEqual({ kind: 'done', line: 'Ana Lima (ana@example.com) retried it from Slack, 2026-11-27 10:05 UTC.' });
    const retried = (await jobs.listForWorkItem(PROJECT, 42)).at(-1)!;
    expect(retried).toMatchObject({ stage: 'implement', status: 'queued', triggeredBy: 'slack:ana@example.com' });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:implementing']);
    expect(await entries()).toEqual([
      {
        actor: 'ana@example.com',
        action: 'chat.retry',
        target: failed.id,
        detail: { button: 'retry', project: PROJECT, workItemId: 42, slack: { teamId: 'T0FAKE', userId: 'U0ANA', name: 'Ana Lima', email: 'ana@example.com' }, matchedTo: 'ana@example.com', newJob: retried.id },
      },
    ]);
  });

  it('refuses someone whose email is not on the list for the repo, and someone the factory cannot tell, and writes down both', async () => {
    const failed = await jobOf('implement', 'failed');

    expect(await press('retry', failed, BEN)).toEqual({ kind: 'refused', reason: expect.stringContaining("Your Slack account's email, ben@example.com, is not on the list of people allowed to start jobs for Contoso Web") });
    expect(await press('retry', failed, { problem: 'Slack did not give the factory a confirmed email address.', slack: { teamId: 'T0FAKE', userId: 'U0EVE', name: 'Eve' } })).toEqual({ kind: 'refused', reason: 'Slack did not give the factory a confirmed email address.' });

    expect(await jobs.listForWorkItem(PROJECT, 42)).toHaveLength(1);
    expect((await entries()).map((entry) => [entry.actor, entry.action, entry.detail?.matchedTo, entry.detail?.reason])).toEqual([
      ['ben@example.com', 'chat.refused', null, expect.stringContaining('is not on the list')],
      ['slack:U0EVE', 'chat.refused', null, 'Slack did not give the factory a confirmed email address.'],
    ]);
    // The list is the repo's: with anyone allowed there, Ben may.
    await settings.setOverrides({ project: PROJECT, repo: REPO }, { allowAnyone: true });
    expect(await press('retry', failed, BEN)).toMatchObject({ kind: 'done' });
  });

  it('checks the press against the job as it is now', async () => {
    const failed = await jobOf('implement', 'failed');
    await press('retry', failed);

    // Retried already: the button is out of date for everyone.
    expect(await press('retry', failed)).toEqual({ kind: 'refused', reason: expect.stringContaining('another job since'), retire: 'Retried or followed by another job since.' });
    expect(await chat.press({ action: 'retry', value: { job: 'gone', item: 42 }, who: ANA })).toMatchObject({ kind: 'refused', retire: 'The job is no longer on record.' });
    expect((await entries()).filter((entry) => entry.action === 'chat.refused').map((entry) => entry.detail?.matchedTo)).toEqual(['ana@example.com', null]);
  });

  it('cancels a queued job at once and a running one by asking the worker, as the dashboard does', async () => {
    const queued = await jobOf('plan', 'queued');
    expect(await press('cancel', queued)).toEqual({ kind: 'done', line: 'Ana Lima (ana@example.com) cancelled the job from Slack, 2026-11-27 10:05 UTC.' });
    expect((await jobs.get(queued.id))?.status).toBe('cancelled');
    expect(gateway.comments.map((comment) => comment.markdown)).toEqual(['Sigil Factory cancelled the **plan** stage before it started, at the request of ana@example.com (Slack).']);

    const running = await jobOf('implement', 'running', { workItemId: 43 });
    gateway.add({ project: PROJECT, id: 43, title: 'Other', tags: ['factory:implementing'] });
    expect(await press('cancel', running)).toEqual({ kind: 'done', line: 'Ana Lima (ana@example.com) cancelled the job from Slack, 2026-11-27 10:05 UTC: it stops shortly.' });
    expect(cancelled).toEqual([running.id]);
    expect((await entries()).map((entry) => [entry.action, entry.detail?.outcome])).toEqual([
      ['chat.cancel', 'cancelled'],
      ['chat.cancel', 'cancelling'],
    ]);
  });

  it('advances to the next stage as if the person had added its tag, through intake', async () => {
    const refined = await jobOf('refine', 'succeeded');

    const outcome = await press('advance', refined, ANA, { stage: 'plan' });

    expect(outcome).toEqual({ kind: 'done', line: 'Ana Lima (ana@example.com) started Plan from Slack, 2026-11-27 10:05 UTC.' });
    const started = (await jobs.listForWorkItem(PROJECT, 42)).at(-1)!;
    expect(started).toMatchObject({ stage: 'plan', status: 'queued', triggeredBy: 'ana@example.com (Slack)', triggerTag: 'factory:plan' });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:planning']);
    expect((await entries())[0]).toMatchObject({ action: 'chat.advance', target: refined.id, detail: { stage: 'plan', newJob: started.id, matchedTo: 'ana@example.com' } });
  });

  it("says why intake or the dashboard's actions would not, as a refusal", async () => {
    const refined = await jobOf('refine', 'succeeded', { workItemId: 44 });
    gateway.add({ project: PROJECT, id: 44, title: 'No repo', tags: [], description: 'Just words.' });
    expect(await press('advance', refined, ANA, { stage: 'plan' })).toEqual({ kind: 'refused', reason: expect.stringMatching(/^Neither the description nor, on a bug, the Repro Steps say which repo .* Nothing was done\.$/) });

    const odd = await jobs.create({ project: PROJECT, workItemId: 42, repo: REPO, stage: 'deploy' as Stage, triggeredBy: 'x', triggerTag: 'x', triggeredAt: 0 });
    await jobs.claimNext((candidate) => candidate.id === odd.id);
    await jobs.finish(odd.id, { status: 'failed', error: 'x' });
    expect(await press('retry', (await jobs.get(odd.id))!)).toEqual({ kind: 'refused', reason: 'The job has an unknown stage "deploy". Nothing was done.' });
  });

  it('passes on what it does not know how to answer', async () => {
    const failed = await jobOf('implement', 'failed');
    gateway.remove(PROJECT, 42);
    await expect(press('retry', failed)).rejects.toThrow('TF401232: Work item 42 does not exist');
  });

  describe('approve plan', () => {
    const planJob = async () => {
      const job = await jobOf('plan', 'succeeded');
      const plan = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: ['factory:plan-item'] });
      return { job, plan };
    };

    it("moves the plan to Approved, keeps the factory's record of who asked with its audit entry, says so on the plan, and asks for a poll", async () => {
      const { job, plan } = await planJob();

      const outcome = await press('approve-plan', job, ANA, { plan: plan.id, rev: plan.rev });

      expect(outcome).toEqual({ kind: 'done', line: 'Approved in Slack by Ana Lima (ana@example.com) at revision 1, 2026-11-27 10:05 UTC. Implement starts by itself.' });
      const [, approved] = await gateway.changes(PROJECT, plan.id);
      expect(approved).toMatchObject({ rev: 2, by: APP, state: { from: 'Draft', to: 'Approved' } });
      expect(await slack.approvalAt(PROJECT, plan.id, 2)).toEqual({
        project: PROJECT,
        planId: plan.id,
        approvedRev: 2,
        rev: 1,
        workItemId: 42,
        jobId: job.id,
        slackTeamId: 'T0FAKE',
        slackUserId: 'U0ANA',
        slackUserName: 'Ana Lima',
        email: 'ana@example.com',
        approvedAt: T,
      });
      expect(await entries()).toEqual([
        {
          actor: 'ana@example.com',
          action: 'chat.approve-plan',
          target: job.id,
          detail: { button: 'approve-plan', project: PROJECT, workItemId: 42, planId: plan.id, rev: 1, approvedRev: 2, slack: { teamId: 'T0FAKE', userId: 'U0ANA', name: 'Ana Lima', email: 'ana@example.com' }, matchedTo: 'ana@example.com' },
        },
      ]);
      expect(gateway.comments.map((comment) => [comment.id, comment.markdown])).toEqual([[plan.id, 'Approved in Slack by Ana Lima (ana@example.com) at revision 1.']]);
      expect(polls).toBe(1);
      expect(approving.size).toBe(0);
    });

    it("then starts implement under the person who pressed, and implement's gate builds from the plan approved by them", async () => {
      const { job, plan } = await planJob();
      await press('approve-plan', job, ANA, { plan: plan.id, rev: plan.rev });
      const slackApproval = async (project: string, planId: number, approvedRev: number) => {
        const found = await slack.approvalAt(project, planId, approvedRev);
        return found ? { by: personName({ name: found.slackUserName, email: found.email }), rev: found.rev, at: new Date(found.approvedAt).toISOString(), email: found.email } : null;
      };
      const isFactoryApprover = (by: TagAdder) => intake.isFactoryApprover(by);
      const approvals = new PlanApprovals(gateway, jobs, intake, { settingsFor: (project) => settings.effective({ project }), slackApproval, isFactoryApprover, approvingFromSlack: (project, id) => approving.has(`${project}#${id}`) }, logger);

      expect(await approvals.run([PROJECT])).toBe(1);
      const implement = (await jobs.listForWorkItem(PROJECT, 42)).at(-1)!;
      expect(implement).toMatchObject({ stage: 'implement', triggeredBy: 'ana@example.com (Slack)' });

      const current = (await gateway.childrenOfType(PROJECT, 42, 'Plan'))[0]!;
      const deps = { plans: gateway, slackApproval, isFactoryApprover, mayApprove: (approver: TagAdder, scope: { project: string; repo: string }) => intake.mayApprove(approver, scope) } as unknown as FactoryStageRunnerDependencies;
      const gate = await gateImplement(deps, implement, await gateway.getWorkItem(PROJECT, 42), defaultJobSettings(), { target: { kind: 'type', type: 'Plan' }, current, built: null }, logger);
      expect(gate).toEqual({ built: expect.objectContaining({ id: plan.id, approval: { rev: 1, by: 'Ana Lima (ana@example.com)', at: new Date(T).toISOString(), how: 'slack' } }) });

      // Off the list since, Ana's approval no longer starts anything.
      await settings.disallowUser('ana@example.com');
      expect(await gateImplement(deps, implement, await gateway.getWorkItem(PROJECT, 42), defaultJobSettings(), { target: { kind: 'type', type: 'Plan' }, current, built: null }, logger)).toEqual({ error: expect.stringContaining('who is no longer on the list') });
    });

    it('refuses a plan edited since the message, offers it again, and leaves it a Draft', async () => {
      const { job, plan } = await planJob();
      gateway.editPlan(PROJECT, plan.id, '1. Add it, and something else.');

      const outcome = await press('approve-plan', job, ANA, { plan: plan.id, rev: plan.rev });

      expect(outcome).toEqual({
        kind: 'refused',
        reason: `Plan #${plan.id} was edited after this message offered it, at revision 2, so it was not approved: read it again. It is offered again in the thread.`,
        retire: `Plan #${plan.id} was edited at revision 2, after this message: see below.`,
        plan: { id: plan.id, type: 'Plan', rev: 2, url: plan.url, editedAt: 2, job: expect.objectContaining({ id: job.id }) },
      });
      expect((await gateway.childrenOfType(PROJECT, 42, 'Plan'))[0]!.state).toBe('Draft');
      expect(await slack.approvalAt(PROJECT, plan.id, 3)).toBeNull();
    });

    it('refuses a plan already approved, no longer the current one, in another state, or no longer approved by its state', async () => {
      const { job, plan } = await planJob();
      gateway.movePlan(PROJECT, plan.id, 'Approved');
      expect(await press('approve-plan', job, ANA, { plan: plan.id, rev: plan.rev })).toMatchObject({ kind: 'refused', reason: `Plan #${plan.id} is already Approved.` });
      gateway.movePlan(PROJECT, plan.id, 'Closed');
      expect(await press('approve-plan', job, ANA, { plan: plan.id, rev: plan.rev })).toMatchObject({ kind: 'refused', reason: `Plan #${plan.id} is Closed, not Draft, so it was not approved.` });
      expect(await press('approve-plan', job, ANA, { plan: 1, rev: 1 })).toMatchObject({ kind: 'refused', reason: "Plan #1 is no longer the work item's current plan, so it was not approved." });
      gateway.types = ['Bug', 'Task'];
      expect(await press('approve-plan', job, ANA, { plan: plan.id, rev: plan.rev })).toMatchObject({ kind: 'refused', retire: 'The plan is approved another way now.' });
    });

    it('puts the plan back to Draft when its record cannot be written, and passes the failure on', async () => {
      const { job, plan } = await planJob();
      recordFails = true;

      await expect(press('approve-plan', job, ANA, { plan: plan.id, rev: plan.rev })).rejects.toThrow('the database is full');

      expect((await gateway.childrenOfType(PROJECT, 42, 'Plan'))[0]!.state).toBe('Draft');
      expect(await slack.approvalAt(PROJECT, plan.id, 2)).toBeNull();
      expect(await entries()).toEqual([]);
      expect(approving.size).toBe(0);
    });

    it('stands when the comment on the plan cannot be posted', async () => {
      const { job, plan } = await planJob();
      gateway.addComment = () => Promise.reject(new Error('Azure DevOps refused the comment'));
      expect(await press('approve-plan', job, ANA, { plan: plan.id, rev: plan.rev })).toMatchObject({ kind: 'done' });
      expect(await slack.approvalAt(PROJECT, plan.id, 2)).not.toBeNull();
    });

    it('logs a plan it could not put back, and passes on the failure of the record, not of the put-back', async () => {
      const { job, plan } = await planJob();
      recordFails = true;
      const setState = gateway.setState.bind(gateway);
      gateway.setState = (project, id, state) => (state === 'Draft' ? Promise.reject(new Error('Azure DevOps answered 503')) : setState(project, id, state));
      const logged = vi.spyOn(logger, 'error');

      await expect(press('approve-plan', job, ANA, { plan: plan.id, rev: plan.rev })).rejects.toThrow('the database is full');

      expect(logged).toHaveBeenCalledWith({ err: new Error('Azure DevOps answered 503'), planId: plan.id }, 'could not move the plan back to Draft');
      logged.mockRestore();
      expect(await slack.approvalAt(PROJECT, plan.id, 2)).toBeNull();
      expect(approving.size).toBe(0);
    });
  });
});
