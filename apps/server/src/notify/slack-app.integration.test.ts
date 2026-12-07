// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CREDENTIAL_NAMES, type SlackConnectionView, type Stage } from '@sigil-factory/shared';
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
import { SlackStore } from '../db/slack.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { Notifier, webhookUrlName } from './notifier.js';
import { ANA, FAKE_APP_TOKEN, FAKE_BOT_TOKEN, FakeSlack } from './testing.js';

type App = FastifyInstance;

const CHANNEL = 'C0FACTORY01';
const PROJECT_CHANNEL = 'C0PROJECT01';
const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const ORG = 'https://dev.azure.com/example';
const TEAMS = 'https://prod-12.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=secret';
const SLACK_WEBHOOK = 'https://hooks.slack.com/services/T000/B000/abcdefghijklmnop';
const PASSWORD = 'correct horse battery';

describe('the Slack app', () => {
  let handle: DbHandle;
  let store: CredentialStore;
  let settings: SettingsRepository;
  let jobs: JobRepository;
  let slackStore: SlackStore;
  let slack: FakeSlack;
  let webhooks: { url: string; body: unknown }[];
  let warnings: { reason?: string; channel?: string; msg: string }[];
  let waits: number[];
  let notifier: Notifier;
  let masterKey: Buffer;

  /** Slack's Web API is the fake; every other address is a webhook, which answers 200. */
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith('https://slack.com/')) {
      return slack.fetch(input, init);
    }
    webhooks.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response('ok');
  }) as typeof fetch;

  beforeEach(async () => {
    handle = await openTestDatabase();
    masterKey = generateKey();
    store = new CredentialStore(handle.db, masterKey);
    settings = new SettingsRepository(handle.db);
    jobs = new JobRepository(handle.db);
    slackStore = new SlackStore(handle.db);
    slack = new FakeSlack();
    slack.channels.add(PROJECT_CHANNEL);
    webhooks = [];
    warnings = [];
    waits = [];
    const logger = createLogger('warn', { write: (line: string) => void warnings.push(JSON.parse(line)) });
    notifier = new Notifier({ credentials: store, settings, state: new OperationalState(handle.db), slack: slackStore, logger, fetch: fetchImpl, sleep: async (ms) => void waits.push(ms) });
    await settings.setOrganizationUrl(ORG);
    await store.set(CREDENTIAL_NAMES.slackBotToken, FAKE_BOT_TOKEN);
    await slackStore.setChannel(null, CHANNEL);
  });

  afterEach(() => handle.close());

  const finishedJob = async (result: Parameters<JobRepository['finish']>[1], over: { workItemId?: number; stage?: Stage; repo?: string } = {}) => {
    const job = await jobs.create({ project: PROJECT, workItemId: over.workItemId ?? 42, workItemTitle: 'Add export', workItemType: 'Bug', repo: over.repo ?? REPO, stage: over.stage ?? 'implement', triggeredBy: 'owner@example.com', triggerTag: 'factory:implement', triggeredAt: Date.now() });
    await jobs.claimNext((candidate) => candidate.id === job.id);
    return jobs.finish(job.id, result);
  };
  const posts = () => slack.calls.filter((call) => call.method === 'chat.postMessage').map((call) => call.body);

  it("keeps a work item's messages in one thread of the channel, with links, and every reply in the thread", async () => {
    await settings.setOverrides(null, { notifyEvents: { 'job-cancelled': true } });
    const plan = await finishedJob({ status: 'succeeded' }, { stage: 'plan' });
    await notifier.notifyJob(plan);
    const implement = await finishedJob({ status: 'failed', error: 'Verification failed.' });
    await notifier.notifyJob(implement);
    await notifier.notifyJob(await finishedJob({ status: 'cancelled' }));
    await notifier.notifyJob(await finishedJob({ status: 'succeeded', pullRequestId: 7 }, { workItemId: 43 }));

    const [first, failed, cancelled, other] = posts();
    expect(first).toEqual({ channel: CHANNEL, text: expect.stringContaining(`*Plan finished: <${ORG}/Contoso%20Labs/_workitems/edit/42|Bug #42 Add export>*`), unfurl_links: false, unfurl_media: false });
    expect(first).not.toHaveProperty('thread_ts');
    const root = slack.messages[0]!.ts;
    expect(failed).toMatchObject({ channel: CHANNEL, thread_ts: root, reply_broadcast: false, text: expect.stringContaining('*Implement failed:') });
    expect(cancelled).toMatchObject({ thread_ts: root, reply_broadcast: false });
    // Another work item starts a thread of its own, and its pull request is a link.
    expect(other).not.toHaveProperty('thread_ts');
    expect(other!.text).toContain(`<${ORG}/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7|Pull request 7> is ready to look at.`);
    expect(slack.thread(CHANNEL, root)).toHaveLength(3);

    // What is kept: the thread of each work item in the channel, and every message by its ts.
    expect(await slackStore.thread(PROJECT, 42, CHANNEL)).toMatchObject({ threadTs: root });
    expect(await slackStore.thread(PROJECT, 43, CHANNEL)).toMatchObject({ threadTs: slack.messages[3]!.ts });
    expect(await slackStore.messagesForJob(implement!.id)).toEqual([
      { channelId: CHANNEL, ts: slack.messages[1]!.ts, threadTs: root, project: PROJECT, workItemId: 42, jobId: implement!.id, event: 'job-failed', postedAt: expect.any(Number), note: null },
    ]);
    expect(await slackStore.messagesForJob(plan!.id)).toMatchObject([{ ts: root, threadTs: root, event: 'job-needs-review' }]);
    expect(webhooks).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('keeps a thread for each channel a work item is posted to', async () => {
    await slackStore.setChannel({ project: PROJECT, repo: REPO }, PROJECT_CHANNEL);
    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'x' }));
    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'y' }, { repo: 'Other repo' }));
    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'z' }));

    expect(posts().map((body) => [body.channel, body.thread_ts ?? null])).toEqual([
      [PROJECT_CHANNEL, null],
      [CHANNEL, null],
      [PROJECT_CHANNEL, slack.messages[0]!.ts],
    ]);
  });

  it('starts a new thread when Slack says the old one is gone', async () => {
    await notifier.notifyJob(await finishedJob({ status: 'succeeded' }, { stage: 'plan' }));
    const old = slack.messages[0]!;
    old.deleted = true;

    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'x' }));
    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'y' }));

    const fresh = slack.messages[1]!;
    expect(posts().map((body) => body.thread_ts ?? null)).toEqual([null, old.ts, null, fresh.ts]);
    expect(await slackStore.thread(PROJECT, 42, CHANNEL)).toMatchObject({ threadTs: fresh.ts });
    expect(warnings).toEqual([]);
  });

  it('starts one thread for a work item whose two messages are sent at once', async () => {
    const [a, b] = [await finishedJob({ status: 'failed', error: 'a' }), await finishedJob({ status: 'failed', error: 'b' })];
    await Promise.all([notifier.notifyJob(a), notifier.notifyJob(b)]);

    expect(posts().map((body) => body.thread_ts ?? null)).toEqual([null, slack.messages[0]!.ts]);
  });

  it('never fails the caller when Slack refuses, has no token or limits the rate, and still sends to Teams', async () => {
    await store.set(webhookUrlName('teams'), TEAMS);
    slack.failNext = 'not_in_channel';
    await expect(notifier.notifyJob(await finishedJob({ status: 'failed', error: 'x' }))).resolves.toBeUndefined();
    expect(warnings.map((entry) => [entry.channel, entry.reason])).toEqual([['slack', 'Slack answered chat.postMessage with not_in_channel']]);
    expect(webhooks.map((entry) => entry.url)).toEqual([TEAMS]);
    // A refused first message starts no thread.
    expect(await slackStore.thread(PROJECT, 42, CHANNEL)).toBeNull();

    slack.rateLimited = 1;
    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'y' }));
    expect(waits).toEqual([1000]);
    expect(slack.messages).toHaveLength(1);

    await store.delete(CREDENTIAL_NAMES.slackBotToken);
    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'z' }));
    expect(warnings.at(-1)).toMatchObject({ channel: 'slack', reason: 'no Slack bot token is stored, which a Slack app channel is posted to with' });
    expect(slack.messages).toHaveLength(1);
    expect(JSON.stringify(warnings)).not.toContain(FAKE_BOT_TOKEN);
  });

  it("posts to the nearest level that has somewhere of its own, a webhook or a Slack app channel", async () => {
    await store.set(webhookUrlName('slack', { project: PROJECT }), SLACK_WEBHOOK);
    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'x' }));
    expect(webhooks.map((entry) => entry.url)).toEqual([SLACK_WEBHOOK]);
    expect(posts()).toEqual([]);

    await slackStore.setChannel({ project: PROJECT, repo: REPO }, PROJECT_CHANNEL);
    await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'y' }));
    expect(posts().map((body) => body.channel)).toEqual([PROJECT_CHANNEL]);
    // A webhook message has the same links.
    expect((webhooks[0]!.body as { text: string }).text).toContain(`<${ORG}/Contoso%20Labs/_workitems/edit/42|Bug #42 Add export>`);
  });

  it('sends a test message to a Slack app channel, in no thread, and says why when it cannot', async () => {
    await notifier.sendTest('slack');
    expect(posts()).toEqual([{ channel: CHANNEL, text: '*Sigil Factory test message*\nNotifications from the factory will appear here.', unfurl_links: false, unfurl_media: false }]);

    await slackStore.setChannel({ project: PROJECT }, 'C0GONE0001');
    await expect(notifier.sendTest('slack', { project: PROJECT })).rejects.toThrow('Slack answered chat.postMessage with channel_not_found');
    await expect(notifier.sendTest('slack', { project: PROJECT, repo: REPO })).rejects.toThrow('No webhook address or Slack app channel is stored for this channel.');
    await expect(notifier.sendTest('teams')).rejects.toThrow('No webhook address is stored for this channel.');
  });

  it('says once a day, in the channel and in no thread, that a credential is about to expire', async () => {
    await store.set(CREDENTIAL_NAMES.azureDevOpsPat, 'ado-pat-0123456789abcdef-WXYZ', { expiresAt: Date.now() + 86_400_000 });
    expect(await notifier.checkCredentialExpiry()).toEqual([CREDENTIAL_NAMES.azureDevOpsPat]);
    expect(posts()).toEqual([expect.objectContaining({ channel: CHANNEL, text: expect.stringContaining('*The Azure DevOps token expires within a day*') })]);
    expect(posts()[0]).not.toHaveProperty('thread_ts');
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
      await post('/api/auth/confirm', { password: PASSWORD });
      await settings.addRepo(PROJECT, REPO);
    });

    afterEach(() => app.close());

    it('makes a level post to a Slack app channel in place of its webhook, says so, and tests it', async () => {
      await slackStore.removeChannel(null);
      await store.set(webhookUrlName('slack'), SLACK_WEBHOOK);
      expect((await get('/api/notifications')).json()).toMatchObject({ slackBotToken: true, channels: [{ name: 'slack', configured: true, slackChannel: null }, { name: 'teams', configured: false, slackChannel: null }] });

      const stored = (await post('/api/notifications/channels/slack', { channelId: ` ${CHANNEL} ` })).json();
      expect(stored.channels[0]).toMatchObject({ name: 'slack', configured: true, slackChannel: CHANNEL });
      expect(await store.get(webhookUrlName('slack'))).toBeNull();
      expect((await post('/api/notifications/channels/slack/test')).json()).toEqual({ sent: true });
      expect(posts()).toHaveLength(1);

      const scoped = (await post('/api/notifications/channels/slack', { project: PROJECT, repo: REPO, channelId: PROJECT_CHANNEL })).json();
      expect(scoped.scopes).toEqual([{ project: PROJECT, repo: REPO, channels: ['slack'], slackChannel: PROJECT_CHANNEL }]);
      // A webhook stored for the level replaces its Slack app channel, and removing takes whichever it has.
      const webhook = (await post('/api/notifications/channels/slack', { project: PROJECT, repo: REPO, url: SLACK_WEBHOOK })).json();
      expect(webhook.scopes).toEqual([{ project: PROJECT, repo: REPO, channels: ['slack'], slackChannel: null }]);
      expect(await slackStore.channelAt({ project: PROJECT, repo: REPO })).toBeNull();
      const teams = (await post('/api/notifications/channels/teams', { project: PROJECT, url: TEAMS })).json();
      expect(teams.scopes).toContainEqual({ project: PROJECT, repo: null, channels: ['teams'], slackChannel: null });
      const removed = (await post('/api/notifications/channels/slack', { url: null })).json();
      expect(removed.channels[0]).toMatchObject({ configured: false, slackChannel: null });
      expect(await slackStore.channelAt(null)).toBeNull();

      const audit = (await get('/api/audit')).json().entries.map((entry: { action: string; target: string; detail: unknown }) => [entry.action, entry.target, entry.detail]);
      expect(audit.slice(0, 5)).toEqual([
        ['notifications.remove-channel', 'slack', null],
        ['notifications.set-channel', `teams for ${PROJECT}`, { connection: 'webhook' }],
        ['notifications.set-channel', `slack for ${PROJECT}/${REPO}`, { connection: 'webhook' }],
        ['notifications.set-channel', `slack for ${PROJECT}/${REPO}`, { connection: 'slack-app', channelId: PROJECT_CHANNEL }],
        ['notifications.set-channel', 'slack', { connection: 'slack-app', channelId: CHANNEL }],
      ]);
    });

    it('refuses a channel name in place of an ID, and an app channel for Teams', async () => {
      const named = await post('/api/notifications/channels/slack', { channelId: '#factory' });
      expect(named.statusCode).toBe(400);
      expect(named.json().error).toContain("Give the channel's ID");
      expect((await post('/api/notifications/channels/slack', { channelId: 7 })).statusCode).toBe(400);
      const teams = await post('/api/notifications/channels/teams', { channelId: CHANNEL });
      expect(teams.statusCode).toBe(400);
      expect(teams.json().error).toBe('Only Slack has app channels; give a webhook address for this channel. Nothing was stored.');
      expect(await slackStore.channelAt(null)).toBe(CHANNEL);
    });

    it('says when no bot token is stored for the Slack app channels', async () => {
      await store.delete(CREDENTIAL_NAMES.slackBotToken);
      expect((await get('/api/notifications')).json()).toMatchObject({ slackBotToken: false, channels: [{ name: 'slack', configured: true, slackChannel: CHANNEL }, { name: 'teams', configured: false }] });
      const test = await post('/api/notifications/channels/slack/test');
      expect(test.statusCode).toBe(502);
      expect(test.json().error).toBe('The test message was not delivered: no Slack bot token is stored, which a Slack app channel is posted to with.');
    });

    it('stores only a bot token as the Slack bot token, and tests it with Slack', async () => {
      const user = await post(`/api/credentials/${CREDENTIAL_NAMES.slackBotToken}`, { value: 'xoxp-1111-2222-a-user-token-value', password: PASSWORD });
      expect(user.statusCode).toBe(400);
      expect(user.json().error).toMatch(/^A Slack bot token starts with xoxb-\..* Nothing was stored\.$/);
      expect(user.body).not.toContain('xoxp-1111');
      expect((await post(`/api/credentials/${CREDENTIAL_NAMES.slackBotToken}`, { value: FAKE_BOT_TOKEN, password: PASSWORD })).statusCode).toBe(200);

      expect((await post(`/api/credentials/${CREDENTIAL_NAMES.slackBotToken}/test`)).json()).toEqual({ outcome: 'passed', message: 'Slack accepted the bot token: it is the bot user "sigil_factory" in the workspace Example.' });
      slack.token = 'xoxb-another';
      expect((await post(`/api/credentials/${CREDENTIAL_NAMES.slackBotToken}/test`)).json()).toEqual({ outcome: 'failed', message: 'Slack refused the bot token (invalid_auth).' });
      slack.token = FAKE_BOT_TOKEN;
      slack.failNext = 'team_access_not_granted';
      expect((await post(`/api/credentials/${CREDENTIAL_NAMES.slackBotToken}/test`)).json()).toEqual({ outcome: 'failed', message: 'Slack answered auth.test with team_access_not_granted.' });
      const unreachable = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: store, accounts: new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST), fetch: (async () => Promise.reject(new TypeError('fetch failed'))) as typeof fetch });
      try {
        const answer = await unreachable.inject({ method: 'POST', url: `/api/credentials/${CREDENTIAL_NAMES.slackBotToken}/test`, headers: { cookie, [CSRF_HEADER]: '1' } });
        expect(answer.json()).toEqual({ outcome: 'failed', message: 'Slack could not be reached.' });
      } finally {
        await unreachable.close();
      }
      expect(JSON.stringify((await get('/api/credentials')).json())).not.toContain(FAKE_BOT_TOKEN);
    });

    describe('with the connection button presses arrive over', () => {
      let refreshes: number;
      let connected: App;
      const as = (url: string, payload: object = {}) => connected.inject({ method: 'POST', url, payload, headers: { cookie, [CSRF_HEADER]: '1' } });

      beforeEach(() => {
        refreshes = 0;
        const status: SlackConnectionView = { state: 'reconnecting', missing: [], since: 1_000, lastError: 'the connection closed (1006)' };
        connected = buildApp({
          db: handle.db,
          logger: createLogger('silent'),
          credentials: store,
          accounts: new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST),
          fetch: fetchImpl,
          slack: { status: () => status, refresh: async () => void (refreshes += 1) },
        });
      });

      afterEach(() => connected.close());

      it('stores only an app-level token as the Slack app-level token, tests it by asking for a connection, and looks again at the connection', async () => {
        const bot = await as(`/api/credentials/${CREDENTIAL_NAMES.slackAppToken}`, { value: FAKE_BOT_TOKEN, password: PASSWORD });
        expect(bot.statusCode).toBe(400);
        expect(bot.json().error).toMatch(/^A Slack app-level token starts with xapp-\..* Nothing was stored\.$/);
        expect(refreshes).toBe(0);

        expect((await as(`/api/credentials/${CREDENTIAL_NAMES.slackAppToken}`, { value: FAKE_APP_TOKEN, password: PASSWORD })).statusCode).toBe(200);
        expect(refreshes).toBe(1);
        expect((await as(`/api/credentials/${CREDENTIAL_NAMES.slackAppToken}/test`)).json()).toEqual({ outcome: 'passed', message: 'Slack accepted the app-level token: it can open the connection button presses arrive over.' });
        // Nothing is connected to by the test.
        expect(slack.calls.filter((call) => call.method === 'apps.connections.open')).toHaveLength(1);
        slack.appToken = 'xapp-another';
        expect((await as(`/api/credentials/${CREDENTIAL_NAMES.slackAppToken}/test`)).json()).toEqual({ outcome: 'failed', message: 'Slack refused the app-level token (invalid_auth). It needs the scope connections:write, and Socket Mode on for the app.' });
        slack.appToken = FAKE_APP_TOKEN;
        slack.failNext = 'team_access_not_granted';
        expect((await as(`/api/credentials/${CREDENTIAL_NAMES.slackAppToken}/test`)).json()).toEqual({ outcome: 'failed', message: 'Slack answered apps.connections.open with team_access_not_granted.' });

        expect((await as(`/api/credentials/${CREDENTIAL_NAMES.slackAppToken}/delete`, { password: PASSWORD })).statusCode).toBe(200);
        expect(refreshes).toBe(2);
        // Deleting what is not stored changes nothing, and a Claude key is not Slack's.
        await as(`/api/credentials/${CREDENTIAL_NAMES.slackAppToken}/delete`, { password: PASSWORD });
        await as(`/api/credentials/${CREDENTIAL_NAMES.claudeApiKey}`, { value: 'sk-ant-api03-a-long-enough-test-key-value', password: PASSWORD });
        expect(refreshes).toBe(2);
        // The bot token is the connection's too.
        await as(`/api/credentials/${CREDENTIAL_NAMES.slackBotToken}`, { value: FAKE_BOT_TOKEN, password: PASSWORD });
        expect(refreshes).toBe(3);
        expect(JSON.stringify((await connected.inject({ method: 'GET', url: '/api/credentials', headers: { cookie } })).json())).not.toContain(FAKE_APP_TOKEN);
      });

      it('says Slack could not be reached when testing the app-level token without it', async () => {
        await store.set(CREDENTIAL_NAMES.slackAppToken, FAKE_APP_TOKEN);
        const unreachable = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: store, accounts: new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST), fetch: (async () => Promise.reject(new TypeError('fetch failed'))) as typeof fetch });
        try {
          const answer = await unreachable.inject({ method: 'POST', url: `/api/credentials/${CREDENTIAL_NAMES.slackAppToken}/test`, headers: { cookie, [CSRF_HEADER]: '1' } });
          expect(answer.json()).toEqual({ outcome: 'failed', message: 'Slack could not be reached.' });
        } finally {
          await unreachable.close();
        }
      });

      it("looks again at the connection when a level's Slack app channel is set or removed, and not for Teams", async () => {
        await as('/api/notifications/channels/slack', { channelId: PROJECT_CHANNEL });
        await as('/api/notifications/channels/slack', { url: null });
        await as('/api/notifications/channels/teams', { url: TEAMS });
        expect(refreshes).toBe(2);
      });

      it('shows where the connection stands on the Health screen', async () => {
        expect((await connected.inject({ method: 'GET', url: '/api/health', headers: { cookie } })).json().slack).toEqual({ state: 'reconnecting', missing: [], since: 1_000, lastError: 'the connection closed (1006)' });
        // An app built without the service's connection says it is not set up.
        expect((await get('/api/health')).json().slack).toEqual({ state: 'not-set-up', missing: [], since: null, lastError: null });
      });
    });
  });

  describe("mentioning the work item's owner", () => {
    let owners: Map<number, string | null>;
    let asked: number;
    const owned = (now: () => number = Date.now, fetcher: typeof fetch = fetchImpl) => {
      const logger = createLogger('warn', { write: (line: string) => void warnings.push(JSON.parse(line)) });
      return new Notifier({
        credentials: store,
        settings,
        state: new OperationalState(handle.db),
        slack: slackStore,
        logger,
        fetch: fetcher,
        now,
        ownerOf: async (_project, workItemId) => {
          asked += 1;
          if (!owners.has(workItemId)) {
            throw new Error('Azure DevOps is unavailable');
          }
          return owners.get(workItemId) ?? null;
        },
      });
    };
    const lookups = () => slack.calls.filter((call) => call.method === 'users.lookupByEmail').map((call) => call.body);
    const lastText = () => String(posts().at(-1)?.text);

    beforeEach(() => {
      owners = new Map([[42, 'ana@example.com']]);
      asked = 0;
    });

    it('mentions the owner, found in Slack by their sign-in email, in a message with a result to look at and in a failure', async () => {
      const notifier = owned();
      await notifier.notifyJob(await finishedJob({ status: 'succeeded', pullRequestId: 7 }));
      expect(lastText()).toContain(`\nAssigned to <@${ANA.id}>.`);
      await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'Verification failed.' }));
      expect(lastText()).toContain(`\nAssigned to <@${ANA.id}>.`);

      // Slack is asked once for the address, whatever its case in Azure DevOps.
      expect(lookups()).toEqual([{ email: 'ana@example.com' }]);
    });

    it('mentions nobody in a message that needs no one: a start or a cancellation', async () => {
      await settings.setOverrides(null, { notifyEvents: { 'job-cancelled': true } });
      const notifier = owned();
      const job = await finishedJob({ status: 'cancelled' });
      await notifier.notifyStarted(job);
      await notifier.notifyJob(job);

      expect(posts().map((post) => String(post.text))).toHaveLength(2);
      expect(posts().every((post) => !String(post.text).includes('<@'))).toBe(true);
      expect(asked).toBe(0);
    });

    it('mentions nobody when nobody is assigned, the sign-in name is not an email, or Slack knows nobody by it', async () => {
      const notifier = owned();
      owners.set(42, null);
      await notifier.notifyJob(await finishedJob({ status: 'failed' }));
      owners.set(43, 'tenant\\0123-object');
      await notifier.notifyJob(await finishedJob({ status: 'failed' }, { workItemId: 43 }));
      owners.set(44, 'someone@elsewhere.example');
      await notifier.notifyJob(await finishedJob({ status: 'failed' }, { workItemId: 44 }));
      await notifier.notifyJob(await finishedJob({ status: 'failed' }, { workItemId: 44 }));

      expect(posts().every((post) => !String(post.text).includes('<@'))).toBe(true);
      // Nobody, once found, is remembered too.
      expect(lookups()).toEqual([{ email: 'someone@elsewhere.example' }]);
      expect(warnings.filter((warning) => warning.msg.includes('owner'))).toEqual([]);
    });

    it('mentions nobody for a bot or a deactivated user', async () => {
      slack.users.set('U0GONE', { id: 'U0GONE', name: 'gone', deleted: true, profile: { email: 'gone@example.com' } });
      slack.users.set('U0BOT', { id: 'U0BOT', name: 'bot', is_bot: true, profile: { email: 'bot@example.com' } });
      const notifier = owned();
      owners.set(43, 'gone@example.com');
      owners.set(44, 'bot@example.com');
      await notifier.notifyJob(await finishedJob({ status: 'failed' }, { workItemId: 43 }));
      await notifier.notifyJob(await finishedJob({ status: 'failed' }, { workItemId: 44 }));

      expect(posts().every((post) => !String(post.text).includes('<@'))).toBe(true);
    });

    it('asks Slack again once an hour has passed', async () => {
      let clock = Date.UTC(2026, 10, 27, 12);
      const notifier = owned(() => clock);
      await notifier.notifyJob(await finishedJob({ status: 'failed' }));
      clock += 59 * 60_000;
      await notifier.notifyJob(await finishedJob({ status: 'failed' }));
      clock += 60_000;
      await notifier.notifyJob(await finishedJob({ status: 'failed' }));

      expect(lookups()).toHaveLength(2);
    });

    it('still posts the message, mentioning nobody, when the owner cannot be read or Slack refuses the lookup', async () => {
      const notifier = owned();
      await notifier.notifyJob(await finishedJob({ status: 'failed' }, { workItemId: 99 }));
      expect(lastText()).not.toContain('<@');

      slack.failNext = 'missing_scope';
      await notifier.notifyJob(await finishedJob({ status: 'failed' }));
      expect(lastText()).not.toContain('<@');
      expect(posts()).toHaveLength(2);
      expect(warnings.filter((warning) => warning.msg.includes("could not find the work item's owner in Slack")).map((warning) => warning.reason)).toEqual(['Azure DevOps is unavailable', expect.stringContaining('missing_scope')]);
    });

    describe('in a direct message', () => {
      const direct = () => posts().filter((post) => post.channel === ANA.id);

      it('sends none unless the setting is on', async () => {
        await owned().notifyJob(await finishedJob({ status: 'failed' }));
        expect(posts()).toHaveLength(1);
        expect(direct()).toEqual([]);
      });

      it('also sends the owner a result to look at and a failure, with a link to it in its thread, and mentions them there all the same', async () => {
        await settings.setOverrides(null, { directMessageOwner: true });
        const notifier = owned();
        await notifier.notifyJob(await finishedJob({ status: 'succeeded', pullRequestId: 7 }));
        const failed = await finishedJob({ status: 'failed', error: 'Verification failed.' });
        await notifier.notifyJob(failed);

        const [result, failure] = direct();
        const [root, reply] = slack.messages.filter((message) => message.channel === CHANNEL);
        expect(result).toEqual({ channel: ANA.id, text: expect.stringContaining('*Implement finished:'), unfurl_links: false, unfurl_media: false });
        expect(String(result!.text)).toContain(`<https://example.slack.com/archives/${CHANNEL}/p${root!.ts.replace('.', '')}|See it in its thread>`);
        expect(String(failure!.text)).toContain(`Verification failed.\n<https://example.slack.com/archives/${CHANNEL}/p${reply!.ts.replace('.', '')}|See it in its thread>`);
        expect(direct().every((post) => !String(post.text).includes('<@'))).toBe(true);
        // Slack puts them in the app's direct message with her, and the thread keeps its two messages, each with the mention.
        expect(slack.messages.filter((message) => message.channel === 'D0ANA')).toHaveLength(2);
        expect(slack.thread(CHANNEL, root!.ts).map((message) => message.text)).toEqual([expect.stringContaining(`Assigned to <@${ANA.id}>.`), expect.stringContaining(`Assigned to <@${ANA.id}>.`)]);
        // A direct message has no buttons, so it is not recorded with the job's messages.
        expect((await slackStore.messagesForJob(failed!.id)).map((message) => message.channelId)).toEqual([CHANNEL]);
        expect(warnings).toEqual([]);
      });

      it('follows the level the job is at, and sends nobody a start, a cancellation or a message that mentions nobody', async () => {
        await settings.addRepo(PROJECT, REPO);
        await settings.setOverrides({ project: PROJECT }, { directMessageOwner: true, notifyEvents: { 'job-cancelled': true } });
        const notifier = owned();
        const cancelled = await finishedJob({ status: 'cancelled' });
        await notifier.notifyStarted(cancelled);
        await notifier.notifyJob(cancelled);
        owners.set(43, null);
        await notifier.notifyJob(await finishedJob({ status: 'failed' }, { workItemId: 43 }));
        expect(direct()).toEqual([]);

        await notifier.notifyJob(await finishedJob({ status: 'failed' }));
        expect(direct()).toHaveLength(1);
        await settings.setOverrides({ project: PROJECT, repo: REPO }, { directMessageOwner: false });
        await notifier.notifyJob(await finishedJob({ status: 'failed' }));
        expect(direct()).toHaveLength(1);
      });

      it("goes without the link when Slack gives none, and a refused one is only logged: the thread's message stands", async () => {
        await settings.setOverrides(null, { directMessageOwner: true });
        let refuse = 'chat.getPermalink';
        const refusing = (async (input: string | URL | Request, init?: RequestInit) =>
          String(input).endsWith(`/${refuse}`) && (refuse !== 'chat.postMessage' || String(init?.body).includes(`"channel":"${ANA.id}"`)) ? Response.json({ ok: false, error: 'not_allowed' }) : fetchImpl(input, init)) as typeof fetch;
        const notifier = owned(Date.now, refusing);
        await notifier.notifyJob(await finishedJob({ status: 'failed', error: 'Verification failed.' }));
        expect(String(direct()[0]?.text)).not.toContain('See it in its thread');
        expect(String(direct()[0]?.text)).toContain('Verification failed.');

        refuse = 'chat.postMessage';
        await notifier.notifyJob(await finishedJob({ status: 'failed' }));
        expect(slack.messages.filter((message) => message.channel === CHANNEL)).toHaveLength(2);
        expect(warnings.map((warning) => warning.msg)).toEqual(["could not find the link to the Slack message; the direct message goes without it", "could not send the work item's owner a direct message in Slack"]);
      });
    });
  });
});
