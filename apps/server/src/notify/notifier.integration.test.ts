// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { Accounts } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { SlackStore } from '../db/slack.js';
import { noticeForJob } from './messages.js';
import { Notifier, WEBHOOK_URL_NAMES } from './notifier.js';

const SLACK = 'https://hooks.slack.com/services/T000/B000/abcdefghijklmnop';
const TEAMS = 'https://prod-12.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=secret';
const PASSWORD = 'correct horse battery';
const DAY = 86_400_000;

describe('notifications', () => {
  let handle: DbHandle;
  let store: CredentialStore;
  let settings: SettingsRepository;
  let jobs: JobRepository;
  let sent: { url: string; body: { text: string }; redirect?: string }[];
  let status: number;
  let now: number;
  let notifier: Notifier;
  let masterKey: Buffer;

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body)), redirect: init?.redirect });
    return new Response('ok', { status });
  }) as typeof fetch;

  beforeEach(async () => {
    handle = await openTestDatabase();
    masterKey = generateKey();
    store = new CredentialStore(handle.db, masterKey);
    settings = new SettingsRepository(handle.db);
    jobs = new JobRepository(handle.db);
    sent = [];
    status = 200;
    now = Date.UTC(2026, 10, 24, 12);
    notifier = new Notifier({ credentials: store, settings, state: new OperationalState(handle.db), slack: new SlackStore(handle.db), logger: createLogger('silent'), fetch: fetchImpl, now: () => now });
  });

  afterEach(() => handle.close());

  const finishedJob = async (result: Parameters<JobRepository['finish']>[1]) => {
    const job = await jobs.create({ project: 'Contoso Labs', workItemId: 42, workItemTitle: 'Add export', workItemType: 'Bug', repo: 'Contoso Web', stage: 'implement', triggeredBy: 'owner@example.com', triggerTag: 'factory:implement', triggeredAt: now });
    await jobs.claimNext();
    return jobs.finish(job.id, result);
  };

  it('words a finished job for chat, with a link when the dashboard address is known', async () => {
    const failed = await finishedJob({ status: 'failed', error: 'Verification failed.\nLong log follows' });
    expect(noticeForJob(failed, { dashboardUrl: 'https://factory.example.com', organizationUrl: null })).toEqual({
      event: 'job-failed',
      notice: { title: ['Implement failed: ', 'Bug #42 Add export'], text: 'Verification failed.', url: `https://factory.example.com/#/jobs/${failed.id}` },
    });

    const done = await finishedJob({ status: 'succeeded', pullRequestId: 7 });
    expect(noticeForJob(done, { dashboardUrl: null, organizationUrl: null })).toMatchObject({
      event: 'job-needs-review',
      notice: { title: ['Implement finished: ', 'Bug #42 Add export'], text: ['The result is on the work item, in Contoso Labs / Contoso Web.', ' ', 'Pull request 7', ' is ready to look at.'], url: undefined },
    });
    expect(noticeForJob(await finishedJob({ status: 'cancelled' }), { dashboardUrl: null, organizationUrl: null })?.event).toBe('job-cancelled');
  });

  it('sends a failed job to every channel that has a webhook, and nothing to one that has none', async () => {
    await store.set(WEBHOOK_URL_NAMES.slack, SLACK);

    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'Verification failed.' }));

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: SLACK, redirect: 'error' });
    expect(sent[0]!.body.text).toContain('*Implement failed: Bug #42 Add export*');

    await store.set(WEBHOOK_URL_NAMES.teams, TEAMS);
    await notifier.notifyJob(await finishedJob({ status: 'succeeded' }));
    expect(sent.map((entry) => entry.url)).toEqual([SLACK, SLACK, TEAMS]);
  });

  it("tells the Feature's owner that its run stopped at a story, as a failure", async () => {
    await store.set(WEBHOOK_URL_NAMES.slack, SLACK);
    await notifier.notifyFeatureRun({
      kind: 'stopped',
      project: 'Contoso Labs',
      repo: 'Contoso Web',
      feature: { id: 70, title: 'Export' },
      story: { id: 71, title: 'Export a plan', type: 'User Story' },
      owner: 'Olga Owner',
      reason: 'its implement step failed',
      dependents: [],
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.text).toContain('*Feature run stopped: Feature #70 Export*');
    expect(sent[0]!.body.text).toContain('Olga Owner, who owns the Feature, is needed. User Story #71 Export a plan is stuck: its implement step failed.');

    // Failures switched off: nothing is sent.
    await settings.setOverrides(null, { notifyEvents: { 'job-failed': false } });
    await notifier.notifyFeatureRun({ kind: 'parked', project: 'Contoso Labs', repo: 'Contoso Web', feature: { id: 70, title: 'Export' }, story: { id: 71, title: '', type: 'User Story' }, owner: null, reason: 'x', dependents: [] });
    expect(sent).toHaveLength(1);
  });

  it('honours which events are switched on', async () => {
    await store.set(WEBHOOK_URL_NAMES.slack, SLACK);

    await notifier.notifyJob(await finishedJob({ status: 'cancelled' }));
    expect(sent).toEqual([]);

    await settings.setOverrides(null, { notifyEvents: { 'job-cancelled': true } });
    await settings.setOverrides(null, { notifyEvents: { 'job-failed': false } });
    await notifier.notifyJob(await finishedJob({ status: 'cancelled' }));
    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'x' }));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.text).toContain('cancelled');
  });

  it('never lets a chat service that is down fail the caller', async () => {
    await store.set(WEBHOOK_URL_NAMES.slack, SLACK);
    await store.set(WEBHOOK_URL_NAMES.teams, TEAMS);
    status = 500;

    await expect(notifier.notifyJob(await finishedJob({ status: 'failed', error: 'x' }))).resolves.toBeUndefined();
    expect(sent).toHaveLength(2);
    await expect(notifier.sendTest('slack')).rejects.toThrow('the slack webhook answered 500');
    await store.delete(WEBHOOK_URL_NAMES.slack);
    await expect(notifier.sendTest('slack')).rejects.toThrow('No webhook address or Slack app channel is stored for this channel.');
  });

  it('mentions a credential that is about to expire once a day, and one that has expired', async () => {
    await store.set(WEBHOOK_URL_NAMES.slack, SLACK);
    await store.set('azure-devops-pat', 'ado-pat-0123456789abcdef-WXYZ', { expiresAt: now + 5 * DAY });
    await store.set('claude-api-key', 'sk-ant-test-0123456789abcdef-KEY1', { expiresAt: now + 60 * DAY });
    await store.set('claude-subscription-token', 'sk-ant-oat-0123456789abcdef-SUB1');

    expect(await notifier.checkCredentialExpiry()).toEqual(['azure-devops-pat']);
    expect(sent[0]!.body.text).toContain('*The Azure DevOps token expires in 5 days*');
    expect(await notifier.checkCredentialExpiry()).toEqual([]);
    expect(sent).toHaveLength(1);

    now += 6 * DAY;
    expect(await notifier.checkCredentialExpiry()).toEqual(['azure-devops-pat']);
    expect(sent[1]!.body.text).toContain('*The Azure DevOps token has expired*');
    // The webhook addresses themselves are never treated as expiring credentials.
    expect(sent).toHaveLength(2);
  });

  it("names the part of the service principal that expires: its certificate, or the day given for its client secret", async () => {
    await store.set(WEBHOOK_URL_NAMES.slack, SLACK);
    const principal = (method: 'secret' | 'certificate') => ({ tenantId: 't', clientId: 'c', method, thumbprint: null, subject: null });
    await store.set('azure-devops-service-principal', '{"sealed":"set"}', { expiresAt: now + 3 * DAY, details: principal('certificate') });

    expect(await notifier.checkCredentialExpiry()).toEqual(['azure-devops-service-principal']);
    expect(sent[0]!.body.text).toContain("*The Azure DevOps service principal's certificate expires in 3 days*");

    now += DAY;
    await store.set('azure-devops-service-principal', '{"sealed":"set"}', { expiresAt: now - DAY, details: principal('secret') });
    expect(await notifier.checkCredentialExpiry()).toEqual(['azure-devops-service-principal']);
    expect(sent[1]!.body.text).toContain("*The Azure DevOps service principal's client secret has expired*");
  });

  describe('over HTTP', () => {
    let app: FastifyInstance;
    let cookie: string;
    const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
    const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload, headers: { cookie, [CSRF_HEADER]: '1' } });

    beforeEach(async () => {
      const accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
      const secret = (await accounts.create('ana', PASSWORD)).totpSecret;
      app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: store, accounts, fetch: fetchImpl });
      const signIn = await app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { username: 'ana', password: PASSWORD, code: totpCode(secret, totpStep(Date.now())) }, headers: { [CSRF_HEADER]: '1' } });
      cookie = String(signIn.headers['set-cookie']).split(';')[0]!;
    });

    afterEach(() => app.close());

    it('stores a webhook address with the password, never sends it back, and tests it', async () => {
      const before = (await get('/api/notifications')).json();
      expect(before).toMatchObject({
        available: true,
        channels: [{ name: 'slack', configured: false }, { name: 'teams', configured: false }],
      });
      // Which events are sent is a scoped setting, sent with the settings, not here.
      expect(before).not.toHaveProperty('events');
      expect((await post('/api/notifications/channels/slack', { url: 'https://example.com/hook' })).statusCode).toBe(400);
      expect((await post('/api/notifications/channels/slack', { url: SLACK })).json().code).toBe('confirm-password');
      expect((await post('/api/notifications/channels/slack/test')).statusCode).toBe(502);

      await post('/api/auth/confirm', { password: PASSWORD });
      const stored = await post('/api/notifications/channels/slack', { url: ` ${SLACK} ` });
      expect(stored.json().channels[0]).toMatchObject({ name: 'slack', configured: true });
      expect(stored.body).not.toContain('hooks.slack.com');
      expect((await get('/api/notifications')).body).not.toContain('hooks.slack.com');
      expect(await store.get(WEBHOOK_URL_NAMES.slack)).toBe(SLACK);

      expect((await post('/api/notifications/channels/slack/test')).json()).toEqual({ sent: true });
      expect(sent[0]!.body.text).toContain('Sigil Factory test message');
      // A deployment with a name of its own signs its messages with it.
      await settings.setBrand({ name: 'Acme Forge', accent: null });
      expect((await post('/api/notifications/channels/slack/test')).json()).toEqual({ sent: true });
      expect(sent[1]!.body.text).toContain('Acme Forge test message');
      expect(sent[1]!.body.text).not.toContain('Sigil Factory');
      await settings.setBrand({ name: null, accent: null });
      status = 404;
      const failed = await post('/api/notifications/channels/slack/test');
      expect(failed.statusCode).toBe(502);
      expect(failed.body).not.toContain('hooks.slack.com');

      expect((await post('/api/notifications/channels/slack', { url: null })).json().channels[0].configured).toBe(false);
      expect((await post('/api/notifications/channels/pager', { url: SLACK })).statusCode).toBe(404);
      // The webhook address is not listed among the credentials people manage.
      expect((await get('/api/credentials')).body).not.toContain('webhook');
    });

    it('switches events on and off and records it', async () => {
      // Which events are sent is a scoped setting of the whole factory, changed like any other.
      expect((await post('/api/settings/overrides', { overrides: { notifyEvents: { 'job-cancelled': true } } })).statusCode).toBe(200);
      expect((await get('/api/settings')).json().factory.notifyEvents['job-cancelled']).toBe(true);
      expect((await post('/api/settings/overrides', { overrides: { notifyEvents: { 'job-exploded': true } } })).statusCode).toBe(400);
      expect((await get('/api/audit')).json().entries[0]).toMatchObject({ action: 'notifications.event', target: 'job-cancelled', detail: { enabled: true } });
    });
  });
});
