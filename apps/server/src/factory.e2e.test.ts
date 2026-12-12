// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpSdkServerConfigWithInstance, Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { DEFAULT_ALLOWED_HOSTS, newDrain, SIMPLE_SETTINGS } from '@sigil-factory/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { referenceFolderRules } from './agent/denied-paths.js';
import { agentSettings, sandboxPlan, sandboxRuns, type ServiceFolders } from './agent/sandbox.js';
import { shellTimeEnvironment, shellTimeLimits } from './agent/shell-time.js';
import { authorizationHeader } from './ado/client.js';
import { buildApp } from './app.js';
import { generateKey } from './credentials/crypto.js';
import { storableReader } from './credentials/reader.js';
import { ReaderAccessMonitor } from './credentials/reader-check.js';
import { storableServicePrincipal } from './credentials/service-principal.js';
import { CREDENTIAL_NAMES, CredentialStore } from './credentials/store.js';
import type { DbHandle } from './db/client.js';
import { AuditLog } from './db/audit.js';
import { FeatureRunStoryRepository } from './db/feature-run-stories.js';
import { FeatureRunRepository } from './db/feature-runs.js';
import { JobRepository } from './db/jobs.js';
import { OperationalState } from './db/operational-state.js';
import { PullRequestRecords } from './db/pull-requests.js';
import { jobs as jobsTable } from './db/schema.js';
import { SettingsRepository } from './db/settings.js';
import { openTestDatabase, recordingDatabase } from './db/testing.js';
import { startDrain } from './drain/actions.js';
import { DISCOVERY_TOOLS, discoveryToolName } from './discovery/rules.js';
import { mcpClientOf } from './discovery/testing.js';
import { FactoryHost, startFactory, type Factory } from './factory.js';
import { retryWhileWaiting } from './factory-waiting.js';
import { createLogger } from './logger.js';
import { planApprovalNote } from './stages/plan-items.js';
import { clonePath } from './workspace/folders.js';
import { runGit } from './workspace/git.js';
import { FAKE_APP, fakeAzureDevOps } from '../../../e2e/harness/fake-azure-devops.js';
import { resultMessage } from '../../../e2e/harness/scripted-agent.js';

const ORG = 'https://dev.azure.com/example';
const PAT = 'ado-pat-0123456789abcdef';
const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const logger = createLogger('silent');
/** A statement that reads or writes the factory's settings or its operational state. */
const SETTINGS_TABLES = /\b(?:from|into|update)\s+"(?:settings|setting_overrides|allowed_users|projects|repos|operational_state)"/i;

/** The fake Azure DevOps shared with the browser tests, holding the one work item these tests use. */
function azureDevOpsWithOneItem() {
  const ado = fakeAzureDevOps({ organizationUrl: ORG, project: PROJECT, repos: [REPO] });
  const item = ado.addWorkItem({ id: 42, title: 'Add export', tags: 'factory:plan' });
  return { ...ado, item };
}

/** Waits for `condition`, for at most `ms`: 15 seconds, well inside the tier's 20 for a case, unless the case says otherwise. */
async function waitFor(condition: () => boolean | Promise<boolean>, what: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * A real git repo standing in for the Azure DevOps remote: `main` with a README, made once
 * for the file. A test copies its folder, which is the same repo and quicker than making one
 * with git each time.
 */
let template: string;

beforeAll(async () => {
  template = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-origin-'));
  await runGit(['init', '--initial-branch', 'main', template]);
  fs.writeFileSync(path.join(template, 'README.md'), '# Sandbox');
  await runGit(['add', '.'], { cwd: template });
  await runGit(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Initial'], { cwd: template });
});

afterAll(() => fs.rmSync(template, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('startFactory', () => {
  let handle: DbHandle & { file: string };
  let root: string;
  let credentials: CredentialStore;
  let settings: SettingsRepository;
  let factory: Factory | null;

  /** A copy of the remote for this test, at `<root>/origin`. */
  const copyOrigin = () => {
    const origin = path.join(root, 'origin');
    fs.cpSync(template, origin, { recursive: true });
    return origin;
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-run-'));
    credentials = new CredentialStore(handle.db, generateKey());
    settings = new SettingsRepository(handle.db);
    factory = null;
  });

  afterEach(async () => {
    await factory?.stop();
    handle.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /** Rules of the shape `deniedPathRules` makes; the factory hands them to the agent as they are. */
  const DENIED = ['Read(//srv/sigil-factory)', 'Read(//srv/sigil-factory/**)', 'Edit(//srv/sigil-factory)', 'Edit(//srv/sigil-factory/**)'];

  /** The folders the agent's sandbox keeps from the agent's commands: a data folder and a work folder of the test's own. */
  const sandboxFolders = (): ServiceFolders => ({ dataDir: path.join(root, 'data'), masterKeyFile: null, credentialsDirectory: null, workDir: path.join(root, 'work') });

  /**
   * Starts the factory on the machine the tests run on. Where its agent's sandbox does not run (Windows), the
   * factory's setting for that is switched on first, as an administrator there would, so that implement runs.
   */
  const start = async (overrides: Partial<Parameters<typeof startFactory>[0]> = {}) => {
    if (!sandboxRuns(process.platform)) {
      await settings.setOverrides(null, { allowUnsandboxedAgents: true });
    }
    return startFactory({ db: handle.db, logger, workDir: path.join(root, 'work'), agentDeniedPaths: DENIED, agentSandbox: sandboxFolders(), credentials, ...overrides });
  };

  it('does not start while the credential store is locked', async () => {
    expect(await start({ credentials: null })).toEqual({ started: false, reason: 'the credential store is locked (no master key)' });
  });

  it('does not start without an organization URL', async () => {
    expect(await start()).toEqual({ started: false, reason: 'no Azure DevOps organization URL is set' });
  });

  it('signs in as the service principal when it is chosen, with one Entra token for everything, and waits while none is stored', async () => {
    const ado = azureDevOpsWithOneItem();
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await settings.setAdoCredentialChoice('service-principal');
    expect(await start()).toEqual({ started: false, reason: 'Azure DevOps is set to use the service principal, but none is stored' });

    const principal = { tenantId: '11111111-2222-4333-8444-555555555555', clientId: '66666666-7777-4888-9999-000000000000', method: 'secret' as const, secret: 'test-secret-value', secretExpiresAt: null };
    const storable = storableServicePrincipal(principal, Date.now());
    if ('problem' in storable) throw new Error(storable.problem);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsServicePrincipal, storable.value, { hint: storable.hint, details: storable.details });
    const tokenRequests: string[] = [];
    // A fake Entra in front of the fake Azure DevOps.
    const fetchBoth = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith('https://login.microsoftonline.com/')) {
        tokenRequests.push(String(init?.body));
        return new Response(JSON.stringify({ token_type: 'Bearer', expires_in: 3599, access_token: 'entra-access-token' }), { status: 200 });
      }
      return ado.fetch(input, init);
    }) as typeof fetch;

    const result = await start({ fetch: fetchBoth });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;
    await waitFor(() => factory!.discovery.lastResult !== null && factory!.poller.lastResult !== null, 'the first discovery and poll');

    expect([...ado.authorizations]).toEqual(['Bearer entra-access-token']);
    expect(tokenRequests).toHaveLength(1);
    expect(new URLSearchParams(tokenRequests[0]).get('client_id')).toBe(principal.clientId);
  });

  it('chains factory:auto as the service principal with only the person on the list: the next trigger, added by its own app, is trusted', async () => {
    const origin = copyOrigin();

    const ado = fakeAzureDevOps({ organizationUrl: ORG, project: PROJECT, repos: [REPO] });
    // The owner, who is on the list, starts refine; with factory:auto the factory adds factory:plan itself when it is done.
    const item = ado.addWorkItem({ id: 42, title: 'Add export', tags: 'factory:auto; factory:refine' });
    await settings.setOrganizationUrl(ORG);
    const storable = storableServicePrincipal({ tenantId: '11111111-2222-4333-8444-555555555555', clientId: '66666666-7777-4888-9999-000000000000', method: 'secret', secret: 'test-secret-value', secretExpiresAt: null }, Date.now());
    if ('problem' in storable) throw new Error(storable.problem);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsServicePrincipal, storable.value, { hint: storable.hint, details: storable.details });
    await settings.setAdoCredentialChoice('service-principal');
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');
    const fetchBoth = (async (input: string | URL | Request, init?: RequestInit) =>
      String(input).startsWith('https://login.microsoftonline.com/')
        ? new Response(JSON.stringify({ token_type: 'Bearer', expires_in: 3599, access_token: 'entra-access-token' }), { status: 200 })
        : ado.fetch(input, init)) as typeof fetch;

    const answers = ['## Refined\n\nThe story is clear.', '1. Add an export button.'];
    let runs = 0;
    const result = await start({
      fetch: fetchBoth,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50 },
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: () =>
        (async function* (): AsyncGenerator<SDKMessage> {
          runs += 1;
          yield resultMessage(answers[runs - 1]!, `session-${runs}`);
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;

    await waitFor(() => item.comments.length === 2 && item.tags.includes('awaiting-review'), 'refine and then plan to be posted');

    const [plan, refine] = await new JobRepository(handle.db).list();
    expect(refine).toMatchObject({ stage: 'refine', status: 'succeeded', triggeredBy: 'owner@example.com' });
    // The app added factory:plan and is not on the list; the job says the app started it.
    expect(plan).toMatchObject({ stage: 'plan', status: 'succeeded', triggeredBy: FAKE_APP.displayName, triggerTag: 'factory:plan' });
    expect(item.updates.find((update) => update.newTags.includes('factory:plan') && !update.oldTags.includes('factory:plan'))?.by).toEqual(FAKE_APP);
    expect(item.tags).toBe('factory:auto; factory:awaiting-review');
    expect(item.comments.some((comment) => comment.includes('is not on the list'))).toBe(false);
    expect(ado.unexpected).toEqual([]);
  });

  it('starts once the admin command stores the credential it was waiting for, without a restart, and says so on the health endpoint', async () => {
    const ado = azureDevOpsWithOneItem();
    await settings.setOrganizationUrl(ORG);
    const key = generateKey();
    credentials = new CredentialStore(handle.db, key);
    const startNow = () => start({ fetch: ado.fetch });
    const host = new FactoryHost(await startNow(), startNow);
    // The service's timer, run by hand: each tick is one look, as every 30 seconds.
    let tick: (() => void) | null = null;
    const waiting = retryWhileWaiting(host, (error) => {
      throw error;
    }, { timers: { setInterval: (callback) => (tick = callback), clearInterval: () => (tick = null) } });
    const app = buildApp({ db: handle.db, logger, credentials, factory: host });
    const health = async () => (await app.inject({ method: 'GET', url: '/healthz' })).json().factory;

    // A look while nothing is stored: still waiting. Asking the host meanwhile joins the look under way.
    tick!();
    expect((await host.ensureStarted()).started).toBe(false);
    expect(await health()).toEqual({ running: false, reason: 'no Azure DevOps credential is stored' });

    // The admin command stores the token from a process of its own: a store of its own, with the same key and database.
    await new CredentialStore(handle.db, key).set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    tick!();
    expect((await host.ensureStarted()).started).toBe(true);
    factory = host.factory;
    expect(await health()).toMatchObject({ running: true });
    // Once it runs it stops looking.
    expect(tick).toBeNull();
    waiting.stop();
    await app.close();
  });

  it('starts when configured, discovers projects, and leaves everything alone while they are switched off', async () => {
    const ado = azureDevOpsWithOneItem();
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);

    const result = await start({ fetch: ado.fetch });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;
    await waitFor(() => factory!.discovery.lastResult !== null && factory!.poller.lastResult !== null, 'the first discovery and poll');

    expect(await settings.listProjects()).toEqual([
      { name: PROJECT, formerNames: [], enabled: false, overrides: {}, guidance: {}, repos: [{ name: REPO, formerNames: [], missingSince: null, enabled: false, verifyCommands: [], setupCommands: [], holdoutCommands: [], holdoutFolder: null, jobEnvironment: [], warmUp: { commands: [], keyFiles: [], probe: null, paths: [] }, lastWarmUp: null, warmCaches: [], guidance: {}, overrides: {} }] },
    ]);
    expect(factory.poller.lastResult).toMatchObject({ projects: 0, seen: 0 });
    expect(ado.item.tags).toBe('factory:plan');
    expect([...ado.authorizations]).toEqual([`Basic ${Buffer.from(`:${PAT}`).toString('base64')}`]);
  });

  it('holds a tagged work item while paused, then takes it from trigger to a posted plan', async () => {
    // A real git repo stands in for the Azure DevOps remote.
    const origin = copyOrigin();

    const ado = azureDevOpsWithOneItem();
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');

    // The queue starts out paused: the tag is picked up, but nothing runs yet.
    await new OperationalState(handle.db).setQueuePaused(true);

    let agentSawReadme = false;
    let agentOptions: { cwd?: string; disallowedTools?: string[] } = {};
    const result = await start({
      fetch: ado.fetch,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50 },
      // Fetch from the local repo instead of the organization's URL.
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: ({ options }) =>
        (async function* (): AsyncGenerator<SDKMessage> {
          agentSawReadme = fs.existsSync(path.join(options!.cwd!, 'README.md'));
          agentOptions = { cwd: options!.cwd, disallowedTools: options!.disallowedTools };
          yield resultMessage('1. Add an export button.', 'session-1');
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;

    const queued = new JobRepository(handle.db);
    await waitFor(async () => (await queued.countByStatus('queued')) === 1, 'the tagged work item to be queued');
    // The worker looks at the queue, twice since the job was queued, and starts nothing while it is paused.
    expect(await factory.worker.pump()).toBe(0);
    expect(await factory.worker.pump()).toBe(0);
    expect(await queued.countByStatus('queued')).toBe(1);
    expect(ado.item.comments).toEqual([]);
    expect(agentSawReadme).toBe(false);

    await new OperationalState(handle.db).setQueuePaused(false);
    await waitFor(() => ado.item.comments.length > 0 && ado.item.tags.includes('awaiting-review'), 'the plan to be posted');

    expect(agentSawReadme).toBe(true);
    // The plan is written into a Plan of its own under the work item, as Markdown, in Draft; the comment says where, and how to approve it.
    const [plan] = ado.childrenOf(ado.item.id, 'Plan');
    expect(plan).toMatchObject({ title: 'Plan: Add export', state: 'Draft', markdown: true, description: '1. Add an export button.', tags: 'factory:plan-item' });
    expect(ado.item.comments[0]).toContain(`## Implementation plan\n\nThe implementation plan is in [Plan #${plan!.id}](${ORG}/${encodeURIComponent(PROJECT)}/_workitems/edit/${plan!.id}) (Draft).`);
    expect(ado.item.comments[0]).toContain(`**This plan is waiting for approval.** Move Plan #${plan!.id} to Approved to start implement.`);
    expect(ado.item.tags).toBe('factory:awaiting-review');
    const [job] = await new JobRepository(handle.db).list();
    expect(job).toMatchObject({ status: 'succeeded', stage: 'plan', repo: REPO, triggeredBy: 'owner@example.com', costUsd: 0.1 });
    expect(job!.repoCommit).toMatch(/^[0-9a-f]{40}$/);
    // The agent worked in the work folder, denied what the configuration names, and changing the job's reference folder.
    const reference = path.join(root, 'work', 'references', job!.id);
    expect(agentOptions).toEqual({ cwd: path.join(root, 'work', 'workspaces', job!.id), disallowedTools: [...DENIED, ...referenceFolderRules(reference, process.platform)] });
    expect(fs.existsSync(path.join(root, 'work', 'workspaces', job!.id))).toBe(false);
    expect(fs.existsSync(reference)).toBe(false);

    // Everything the factory did to the work item is in the audit log, under its own name.
    const audit = await new AuditLog(handle.db).list({ who: 'factory' });
    expect(audit.entries.map((entry) => entry.action).reverse()).toEqual(['factory.tags', 'factory.plan', 'factory.comment', 'factory.tags']);
    expect(audit.entries[2]).toMatchObject({ target: `${PROJECT}#${plan!.id}`, detail: { did: 'created', parent: ado.item.id, type: 'Plan', rev: 1 } });
    expect(audit.entries.at(-1)).toMatchObject({ actor: 'factory', target: `${PROJECT}#${ado.item.id}`, detail: { tags: ['factory:planning'] } });
    expect(audit.entries[0]).toMatchObject({ detail: { tags: ['factory:awaiting-review'] } });
    expect((await new AuditLog(handle.db).list({ who: 'people' })).total).toBe(0);
  });

  it("never gives the reader credential to an agent, or writes it in the log, a job's events or the work item, while its check runs and a job runs beside it (story 896)", async () => {
    const origin = copyOrigin();
    const ado = azureDevOpsWithOneItem();
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    const READER = 'reader-pat-fedcba9876543210-QRST';
    const reader = storableReader({ kind: 'pat', token: READER, expiresAt: null }, Date.now());
    if ('problem' in reader) throw new Error(reader.problem);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsReader, reader.value, { hint: reader.hint, details: reader.details });
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');
    // Everything the service logs, at every level.
    const lines: string[] = [];
    const logged = createLogger('trace', { write: (line: string) => void lines.push(line) });

    // As the service checks the reader at start-up, through the same log. Its requests are held until the job's agent has started, so the two run at once.
    let jobUnderWay!: () => void;
    const jobStarted = new Promise<void>((resolve) => (jobUnderWay = resolve));
    const heldFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      await jobStarted;
      return ado.fetch(input, init);
    }) as typeof fetch;
    // Its deadline is the test's, not the service's 15 seconds, which start before the factory does: a slow run must not turn what it finds into a timeout.
    const monitor = new ReaderAccessMonitor({ store: credentials, organizationUrl: () => settings.getOrganizationUrl(), fetch: heldFetch, logger: logged, deadlineMs: 120_000 });
    const checked = monitor.check('start-up');

    const given: string[] = [];
    const result = await start({
      logger: logged,
      fetch: ado.fetch,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50 },
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: ({ prompt, options }) =>
        (async function* (): AsyncGenerator<SDKMessage> {
          // What the agent is started with: its prompt, its options with their environment and settings, and the process environment it inherits.
          given.push(JSON.stringify({ prompt, options }), JSON.stringify(process.env));
          jobUnderWay();
          yield resultMessage('1. Add an export button.', 'session-1');
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;
    await waitFor(() => ado.item.comments.length > 0 && ado.item.tags.includes('awaiting-review'), 'the plan to be posted');
    expect((await checked)?.state).toBe('can-write');

    expect(given.length).toBeGreaterThan(0);
    const [job] = await new JobRepository(handle.db).list();
    const events = JSON.stringify(await new JobRepository(handle.db).listEvents(job!.id));
    for (const [where, text] of [['agent', given.join('\n')], ['log', lines.join('\n')], ['job events', events], ['work item', JSON.stringify(ado.item)]] as const) {
      expect(text, where).not.toContain(READER);
    }
    // The check did log, warning of a reader that can write. Nor was the agent given the factory's own token.
    expect(lines.some((line) => line.includes('the reader token can write'))).toBe(true);
    expect(given.join('\n')).not.toContain(PAT);
  });

  it('gives a job the discovery tools, signed in as the stored reader, once the setting is on for its repo (stories 896 and 897)', async () => {
    const origin = copyOrigin();
    const ado = azureDevOpsWithOneItem();
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    const READER = 'reader-pat-0123456789abcdef-WXYZ';
    const reader = storableReader({ kind: 'pat', token: READER, expiresAt: null }, Date.now());
    if ('problem' in reader) throw new Error(reader.problem);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsReader, reader.value, { hint: reader.hint, details: reader.details });
    const readerHeader = authorizationHeader({ kind: 'pat', token: READER });
    ado.addReader(readerHeader);
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.setOverrides({ project: PROJECT, repo: REPO }, { discovery: true });
    await settings.allowUser('owner@example.com');

    const offered: { allowed: string[]; answer: string }[] = [];
    const result = await start({
      fetch: ado.fetch,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50 },
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: ({ options }) =>
        (async function* (): AsyncGenerator<SDKMessage> {
          // As the agent would: list the repos with the tool it was given, while its job runs.
          const server = Object.values(options?.mcpServers ?? {})[0] as McpSdkServerConfigWithInstance | undefined;
          if (server) {
            const client = await mcpClientOf(server);
            offered.push({ allowed: [...(options?.allowedTools ?? [])], answer: (await client.callTool('list_repos', {})).content[0]!.text });
            await client.close();
          }
          yield resultMessage('1. Add an export button.', 'session-1');
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;
    await waitFor(() => ado.item.comments.length > 0 && ado.item.tags.includes('awaiting-review'), 'the plan to be posted');

    expect(offered).toHaveLength(1);
    expect(offered[0]!.allowed).toEqual(expect.arrayContaining(DISCOVERY_TOOLS.map(discoveryToolName)));
    expect(offered[0]!.answer).toContain(REPO);
    // The tool read Azure DevOps as the reader, whose token the agent was never given.
    expect(ado.authorizations.has(readerHeader)).toBe(true);
  });

  it("walks discovery's whole path: the plan finds code in another repo and lists it, the factory pins it, implement writes a document from the pinned copy, and review checks it against it (Feature 895)", async () => {
    const origin = copyOrigin();
    const DOCS = 'Contoso Docs';
    const ado = fakeAzureDevOps({ organizationUrl: ORG, project: PROJECT, repos: [REPO] });
    const item = ado.addWorkItem({ id: 42, title: 'Document the export format', tags: 'factory:plan' });
    // The code the work item needs is in a second repo, which the work item does not name: only a search finds it.
    const pinnedCommit = ado.commitFiles(DOCS, 'main', { 'docs/format.md': 'Rows are comma separated.\n', 'README.md': 'Docs\n' });
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    const READER = 'reader-pat-0123456789abcdef-DISC';
    const reader = storableReader({ kind: 'pat', token: READER, expiresAt: null }, Date.now());
    if ('problem' in reader) throw new Error(reader.problem);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsReader, reader.value, { hint: reader.hint, details: reader.details });
    const readerHeader = authorizationHeader({ kind: 'pat', token: READER });
    ado.addReader(readerHeader);
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    // Discovery on for the work item's repo; a review follows implement by itself.
    await settings.setOverrides({ project: PROJECT, repo: REPO }, { discovery: true, autoReview: true });
    await settings.allowUser('owner@example.com');

    /** Each job's stage, its task and instructions, and what its agent found with the tools and in its reference folder. */
    const ran: { stage: string; task: string; instructions: string; found: string[] }[] = [];
    const sourcesLine = `${PROJECT}/${DOCS}@${pinnedCommit} /docs/format.md`;
    const result = await start({
      fetch: ado.fetch,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50, pullRequestPollIntervalMs: 50 },
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: ({ prompt, options }) =>
        (async function* (): AsyncGenerator<SDKMessage> {
          const stage = /is ready for the (\w+) stage\./.exec(prompt)?.[1] ?? 'unknown';
          const found: string[] = [];
          ran.push({ stage, task: prompt, instructions: (options!.systemPrompt as { append: string }).append, found });
          const server = (options?.mcpServers as Record<string, McpSdkServerConfigWithInstance> | undefined)?.discovery;
          if (stage === 'plan') {
            // As an agent would: search for what the work item needs, and read the file found.
            const client = await mcpClientOf(server!);
            found.push((await client.callTool('search_code', { query: 'comma separated' })).content[0]!.text);
            found.push((await client.callTool('read_file', { repo: DOCS, path: '/docs/format.md' })).content[0]!.text);
            await client.close();
            yield resultMessage(['1. Write docs/export.md, describing the rows as the docs repo does.', '', '```sources', `${DOCS}@main docs/format.md`, '```'].join('\n'), 'session-plan');
            return;
          }
          if (stage === 'implement') {
            // The pinned copy, in the folder the task names, outside the repo.
            const folder = /in the folder (.+?), outside the repo/.exec(prompt)![1]!;
            const copy = path.join(folder, 'sources', PROJECT, `${DOCS}-${pinnedCommit.slice(0, 12)}`, 'docs', 'format.md');
            const text = fs.readFileSync(copy, 'utf8');
            found.push(text);
            fs.mkdirSync(path.join(options!.cwd!, 'docs'), { recursive: true });
            fs.writeFileSync(path.join(options!.cwd!, 'docs', 'export.md'), `# Export\n\n${text.trim()} (from /docs/format.md of "${DOCS}").\n`);
            yield resultMessage('**Summary.** Wrote docs/export.md from the format the docs repo describes.', 'session-implement');
            return;
          }
          yield resultMessage('**Verdict.** The document says what its source says.\n\n```criteria\n{"met": true, "unmet": []}\n```\n\n```findings\n[]\n```', `session-${stage}`);
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;
    await waitFor(() => item.comments.length > 0 && item.tags.includes('awaiting-review'), 'the plan to be posted');

    // The plan found the file in the other repo with the tools, read as the reader, and listed it: the factory pinned the branch to its commit.
    expect(ran.map((each) => each.stage)).toEqual(['plan']);
    expect(ran[0]!.found[0]).toContain(`- /docs/format.md in the repo "${DOCS}" of "${PROJECT}", branch main at commit ${pinnedCommit}: 1 match`);
    expect(ran[0]!.found[1]).toContain('Rows are comma separated.');
    expect(ado.authorizations.has(readerHeader)).toBe(true);
    const [plan] = ado.childrenOf(item.id, 'Plan');
    expect(plan!.description).toContain(`\`\`\`sources\n${sourcesLine}\n\`\`\``);

    // The docs repo moves on after the plan; the owner approves the Plan, and implement is given the copy at the commit approved.
    ado.commitFiles(DOCS, 'main', { 'docs/format.md': 'Rows are tab separated.\n' });
    ado.moveTo(plan!.id, 'Approved');
    await waitFor(async () => (await new JobRepository(handle.db).list()).some((job) => job.stage === 'review' && job.status === 'succeeded'), 'implement, then its review, to finish');

    expect(ran.map((each) => each.stage)).toEqual(['plan', 'implement', 'review']);
    expect(ran[1]!.task).toContain('## Sources from the plan');
    expect(ran[1]!.found).toEqual(['Rows are comma separated.\n']);
    // The document is on the pull request's branch, and the pull request names nothing read beyond the plan's sources.
    expect(await runGit(['show', 'factory/wi-42:docs/export.md'], { cwd: origin })).toContain(`Rows are comma separated. (from /docs/format.md of "${DOCS}")`);
    const [pullRequest] = [...ado.pullRequests.values()];
    expect(pullRequest!.description).not.toContain('Read beyond');
    // The review read the same pinned copy, was told to check the document against it, and its summary says it did.
    expect(ran[2]!.task).toContain(`${DOCS}-${pinnedCommit.slice(0, 12)}/docs/format.md`);
    expect(ran[2]!.instructions).toContain("## Claims checked against the plan's sources");
    const review = item.comments.at(-1)!;
    expect(review).toContain("**Checked against the plan's sources.** This change writes documents, so the review checked what they say about other repos and work items against the source from the plan that it was given and could be copied:");
    expect(review).toContain(`- \`/docs/format.md\` of "${DOCS}" in "${PROJECT}" at commit \`${pinnedCommit.slice(0, 12)}\``);
    // The reader's token went to no agent.
    expect(ran.map((each) => each.task + each.instructions).join('\n')).not.toContain(READER);
    expect(ado.unexpected).toEqual([]);
  });

  it("takes a phase tag on a Feature as its run: recorded in the repo its stories name, the Feature Active, its children its owner's, and the tag answered", async () => {
    const ado = fakeAzureDevOps({ organizationUrl: ORG, project: PROJECT, repos: [REPO] });
    const olga = { id: 'id-olga', uniqueName: 'olga@example.com', displayName: 'Olga Owner', descriptor: 'aad.olga' };
    const feature = ado.addWorkItem({ id: 70, type: 'Feature', title: 'Feature runs', description: '<div>The whole Feature.</div>', tags: 'mvp; factory:implement' });
    const story = ado.addWorkItem({ id: 71, title: 'A story', parent: 70 });
    const bug = ado.addWorkItem({ id: 72, type: 'Bug', title: 'A bug', description: '', reproSteps: `<div>Open it.</div><div>Repo: ${REPO}</div>`, parent: 70 });
    ado.assign(70, olga);
    ado.assign(71, { id: 'id-ben', uniqueName: 'ben@example.com', displayName: 'Ben', descriptor: 'aad.ben' });
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');

    const result = await start({ fetch: ado.fetch, timings: { pollIntervalMs: 50, workerIntervalMs: 50 } });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;
    await waitFor(() => feature.comments.length > 0, 'the tag on the Feature to be answered');

    // Implement on a Feature builds by an approved Plan, and this Feature has none: the run is on record, and the Feature is told how to get one.
    expect(feature.comments).toEqual([expect.stringContaining("Implement on a Feature builds its stories in the order of the Feature's approved Plan, and Feature #70 has none.")]);
    expect(await new FeatureRunRepository(handle.db).find(PROJECT, 70)).toMatchObject({
      featureTitle: 'Feature runs',
      repo: REPO,
      phase: 'implement',
      state: 'stopped',
      startedBy: 'owner@example.com',
      children: [
        { id: 71, kind: 'story', state: 'New', open: true, repo: REPO, assignedTo: 'ben@example.com' },
        { id: 72, kind: 'bug', state: 'New', open: true, repo: REPO, assignedTo: null },
      ],
    });
    expect(feature.tags).toBe('mvp; factory:failed');
    expect(feature.state).toBe('Active');
    expect([feature, story, bug].map((item) => item.assignedTo?.uniqueName)).toEqual(['olga@example.com', 'olga@example.com', 'olga@example.com']);
    expect([story.state, bug.state]).toEqual(['New', 'New']);
    expect(await new JobRepository(handle.db).list()).toEqual([]);
    // Everything the factory changed is in the audit log, and it asked Azure DevOps for nothing the fake does not know.
    const audit = await new AuditLog(handle.db).list({ who: 'factory' });
    expect(audit.entries.map((entry) => [entry.action, entry.target]).reverse()).toEqual([
      ['factory.tags', `${PROJECT}#70`],
      ['factory.state', `${PROJECT}#70`],
      ['factory.owner', `${PROJECT}#71`],
      ['factory.owner', `${PROJECT}#72`],
      ['factory.tags', `${PROJECT}#70`],
      ['factory.comment', `${PROJECT}#70`],
    ]);
    expect(ado.unexpected).toEqual([]);
    // The next polls find no trigger on the Feature, and start nothing more.
    const polled = factory.poller.lastResult!.finishedAt;
    await waitFor(() => factory!.poller.lastResult!.finishedAt > polled, 'another poll');
    expect(feature.comments).toHaveLength(1);
  });

  it('refines a Feature with a job for it and one for each open story, posts each proposal on its story and one comment on the Feature, writes the proposals to the stories when plan is asked for, and plans the Feature into a Plan whose approval starts implement', async () => {
    const origin = copyOrigin();
    const ado = fakeAzureDevOps({ organizationUrl: ORG, project: PROJECT, repos: [REPO] });
    const feature = ado.addWorkItem({ id: 70, type: 'Feature', title: 'Export', description: '<div>Everyone can export a plan.</div>', tags: 'mvp; factory:refine' });
    const first = ado.addWorkItem({ id: 71, title: 'Export as PDF', parent: 70, tags: 'mvp' });
    const ready = ado.addWorkItem({ id: 72, title: 'Export as CSV', parent: 70 });
    const discussed = ado.addWorkItem({ id: 73, title: 'Export by email', parent: 70 });
    const closed = ado.addWorkItem({ id: 74, title: 'Export button', parent: 70, state: 'Closed' });
    // Export by email needs the PDF: #71 is its Predecessor.
    ado.link(73, 71, { rel: 'System.LinkTypes.Dependency-Reverse', name: 'Predecessor' });
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');

    const description = `## Goal\n\nExport the plan as a PDF, for \`a < b\` & more.\n\nRepo: ${REPO}`;
    const answers: Record<number, string> = {
      70: '**Verdict.** No story covers printing.',
      71: `**Verdict.** The criteria are missing.\n\n~~~~description\n${description}\n~~~~\n\n~~~~acceptance-criteria\n- [ ] A PDF is downloaded.\n~~~~`,
      72: 'No changes proposed.',
      73: '**Verdict.** One criterion to add.\n\n~~~~acceptance-criteria\n- [ ] The email has the plan attached.\n~~~~',
    };
    const featurePlan = '## Summary\n\nThree ways to export.\n\n## Build order\n\n1. #72 Export as CSV\n2. #71 Export as PDF\n3. #73 Export by email\n\n## If a story gets stuck\n\nskip, retries: 1';
    const featureReview = '**Verdict.** The stories fit together.\n\n```findings\n[]\n```';
    /** What each job's agent was given, by its work item. */
    const given = new Map<number, { task: string; instructions: string }>();
    /** The steps of the stories' builds, in the order their jobs ran, and what each step answers. */
    const built: [number, string][] = [];
    const storyAnswers: Record<'plan' | 'check' | 'implement' | 'review', (id: number) => string> = {
      plan: (id) => `1. Add story-${id}.ts.`,
      check: () => '**Verdict.** The plan covers the story.\n\n```check\n{"approved": true, "reasons": ""}\n```',
      implement: (id) => `**Summary.** Added story-${id}.ts.`,
      review: (id) =>
        `**Verdict.** Ready.\n\n\`\`\`criteria\n{"met": true, "unmet": []}\n\`\`\`\n\n\`\`\`findings\n[{"severity": "low", "file": "story-${id}.ts", "line": 1, "comment": "Name the constant after the story."}]\n\`\`\``,
    };
    const result = await start({
      fetch: ado.fetch,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50 },
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: ({ prompt, options }) =>
        (async function* (): AsyncGenerator<SDKMessage> {
          const id = Number(/^Work item (\d+) /.exec(prompt)![1]);
          const instructions = (options!.systemPrompt as { append: string }).append;
          // Once every story is merged, the whole Feature is reviewed on its pull request into the default branch.
          if (instructions.includes('## This pull request is a whole Feature')) {
            given.set(-7000, { task: prompt, instructions });
            yield resultMessage(featureReview, 'session-feature-review');
            return;
          }
          // Once the Plan is approved, each story is built in steps: its plan, the plan's check, implement and review.
          const step = prompt.includes("## The story's plan to check")
            ? 'check'
            : prompt.includes("## The story's plan\n")
              ? 'implement'
              : instructions.includes("## This story is reviewed as part of its Feature's run")
                ? 'review'
                : prompt.includes("## The Feature's Plan")
                  ? 'plan'
                  : null;
          if (step !== null) {
            built.push([id, step]);
            given.set(id * 100 + built.length, { task: prompt, instructions });
            if (step === 'implement') {
              fs.writeFileSync(path.join(options!.cwd!, `story-${id}.ts`), `export const story = ${id};\n`);
            }
            yield resultMessage(storyAnswers[step](id), `session-${id}-${built.length}`);
            return;
          }
          const plan = prompt.includes('## Stories to build');
          given.set(plan ? -id : id, { task: prompt, instructions });
          yield resultMessage(plan ? featurePlan : answers[id]!, `session-${plan ? 'plan' : id}`);
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;
    await waitFor(() => feature.tags.includes('awaiting-review'), "the Feature's refine to end");

    // One job for the Feature and one for each story that is not closed, all in the run.
    const jobs = new JobRepository(handle.db);
    const run = (await new FeatureRunRepository(handle.db).find(PROJECT, 70))!;
    const all = await jobs.list();
    expect(all.map((job) => [job.workItemId, job.stage, job.status, job.featureRunId]).sort()).toEqual([70, 71, 72, 73].map((id) => [id, 'refine', 'succeeded', run.id]));
    expect(run).toMatchObject({ phase: 'refine', state: 'waiting', repo: REPO });
    // The Feature's job checks the breakdown, with the stories' text; a story's job refines the story, told what else the Feature holds.
    expect(given.get(70)!.instructions).toContain('to check how the Feature is broken down into stories');
    expect(given.get(70)!.task).toContain('## Stories under this Feature');
    expect(given.get(70)!.task).toContain('### #71 [User Story, New] Export as PDF\n\nDescription:\nExport as PDF.');
    expect(given.get(70)!.task).toContain('### #74 [User Story, Closed] Export button\n');
    expect(given.get(71)!.instructions).toContain('## This story is refined as part of its Feature');
    expect(given.get(71)!.task).toContain('## Parent work item\n#70 [Feature, Active] Export');
    expect(given.get(71)!.task).toContain('## Sibling stories');
    expect(given.get(71)!.task).toContain('- #72 [User Story, New] Export as CSV');
    expect(given.get(71)!.task).not.toContain('- #71 [');

    // A story's proposal is a comment on the story, its text shown as a quote; a story that needs nothing has none, nor has a closed one.
    expect(first.comments).toHaveLength(1);
    expect(first.comments[0]).toContain('## Refinement\n\n**Verdict.** The criteria are missing.\n\n> ## Goal\n>\n> Export the plan as a PDF, for `a &lt; b` &amp; more.');
    expect(first.comments[0]).toContain("**What happens to this proposal.** Sigil Factory keeps the quoted text for this story's Description and Acceptance Criteria. Adding `factory:plan` to Feature #70 writes it to this story before planning.");
    expect([ready.comments, closed.comments]).toEqual([[], []]);
    expect(discussed.comments).toHaveLength(1);
    // The stories keep their tags and their text: nothing is written before plan is asked for.
    expect([first.tags, ready.tags, discussed.tags]).toEqual(['mvp', '', '']);
    expect(first.markdown).toBe(false);

    // The Feature gets one comment: the breakdown, the count and the link to the query; never a story's changes.
    expect(feature.comments).toHaveLength(1);
    expect(feature.comments[0]).toContain('## Refinement\n\n**Verdict.** No story covers printing.\n\n**2 of 3 stories have proposed changes.** [List them](');
    const link = /\[List them\]\(([^)]+)\)/.exec(feature.comments[0]!)![1]!.replaceAll('&amp;', '&');
    expect(link.startsWith(`${ORG}/Contoso%20Labs/_workitems?_a=query&wiql=`)).toBe(true);
    expect(new URL(link).searchParams.get('wiql')).toBe('SELECT [System.Id], [System.WorkItemType], [System.Title], [System.State] FROM WorkItems WHERE [System.Id] IN (71, 73) ORDER BY [System.Id]');
    expect(feature.comments[0]).not.toContain('A PDF is downloaded');
    // Every comment on the Feature ends with the run's running total; a story's comments do not.
    expect(feature.comments[0]).toMatch(/So far this Feature run has run 4 jobs, at an estimated cost of \$\d+\.\d\d \(at API rates\)\./);
    expect(first.comments[0]).not.toContain('So far this Feature run');
    expect(feature.tags).toBe('mvp; factory:awaiting-review');

    // A person comments on one story, then asks for plan on the Feature.
    ado.addPersonComment(73, 'Ana', 'Leave the criteria as they are, please.');
    ado.setTags(70, 'mvp; factory:awaiting-review; factory:plan');
    await waitFor(() => feature.comments.length >= 3, 'the plan tag on the Feature to be answered');

    // The proposal nobody objected to is written to its story as Markdown, at the revision read; the other story is left alone and named.
    // Kept escaped, as Azure DevOps keeps Markdown the factory writes.
    expect(first.description).toBe(description.replace('&', '&amp;').replace('<', '&lt;'));
    expect(first.markdown).toBe(true);
    expect(first.fields?.['Microsoft.VSTS.Common.AcceptanceCriteria']).toBe('- [ ] A PDF is downloaded.');
    expect(first.criteriaMarkdown).toBe(true);
    expect(first.tags).toBe('mvp');
    expect(discussed.fields?.['Microsoft.VSTS.Common.AcceptanceCriteria']).toBeUndefined();
    expect(discussed.markdown).toBe(false);
    expect(feature.comments[1]).toContain('Sigil Factory wrote the proposed Description and Acceptance Criteria to 1 story: #71.\n\n1 story with a proposal was left as it is:\n\n- #73: it was commented on after its proposal.');
    // The write is in the audit log, without the text.
    const audit = await new AuditLog(handle.db).list({ who: 'factory' });
    expect(audit.entries.filter((entry) => entry.action === 'factory.story-text')).toMatchObject([{ target: `${PROJECT}#71`, detail: { description: description.length, acceptanceCriteria: 26 } }]);

    // One plan job for the Feature, given the open stories as written now and the Predecessor link; its plan goes into a Plan in Draft.
    expect(given.get(-70)!.task).toContain('### #71 [User Story, New] Export as PDF\n\nDescription:\n## Goal');
    expect(given.get(-70)!.task).toContain('### #73 [User Story, New] Export by email\n\nComes after: #71\n');
    expect(given.get(-70)!.task).not.toContain('### #74 [');
    const [plan] = ado.childrenOf(70, 'Plan');
    expect(plan).toMatchObject({ state: 'Draft', markdown: true, description: featurePlan });
    expect(feature.comments[2]).toContain(`[Plan #${plan!.id}]`);
    expect(feature.tags).toBe('mvp; factory:awaiting-review');
    expect(await new FeatureRunRepository(handle.db).find(PROJECT, 70)).toMatchObject({ phase: 'plan', state: 'waiting', approvedPlan: null });

    // The owner approves the Plan: its Build order is kept with the run, and implement builds the stories in that order.
    ado.moveTo(plan!.id, 'Approved');
    // Thirteen jobs, one after another: 15 to 16 seconds alone on Windows, and more on a busy machine, so this wait has most of the case's minute.
    await waitFor(
      async () => {
        const now = await new FeatureRunRepository(handle.db).find(PROJECT, 70);
        return now?.phase === 'review' && now.state !== 'running';
      },
      'every story to be built and the whole Feature reviewed',
      50_000,
    );
    const implemented = (await new FeatureRunRepository(handle.db).find(PROJECT, 70))!;
    expect(implemented).toMatchObject({
      phase: 'review',
      state: 'waiting',
      approvedPlan: { planId: plan!.id, order: [72, 71, 73], stuck: { action: 'skip', retries: 1 }, approvedBy: 'owner@example.com' },
    });
    // One story at a time, each through its plan, the check of the plan, implement and review, in the Plan's order.
    expect(built).toEqual([72, 71, 73].flatMap((id) => ['plan', 'check', 'implement', 'review'].map((step) => [id, step])));
    // A story's plan is given the Feature's Plan; its check and implement are given the story's plan.
    expect(given.get(7201)!.task).toContain("## The Feature's Plan");
    expect(given.get(7201)!.task).toContain('## Build order');
    expect(given.get(7202)!.task).toContain("## The story's plan to check\nThe plan another agent wrote for this story, which you check:\n\n1. Add story-72.ts.");
    expect(given.get(7203)!.task).toContain("## The story's plan\n");
    // Each story's pull request went into the Feature branch, was published and completed at the commit reviewed, its branch deleted and its work items left alone.
    const branch = implemented.branch!;
    const stories = [...ado.pullRequests.values()].filter((each) => each.targetRefName === `refs/heads/${branch}`);
    expect(stories.map((each) => [each.sourceRefName, each.isDraft, each.status])).toEqual([72, 71, 73].map((id) => [`refs/heads/factory/wi-${id}`, false, 'completed']));
    expect(stories.map((each) => each.completion?.options)).toEqual([72, 71, 73].map(() => expect.objectContaining({ transitionWorkItems: false, deleteSourceBranch: true })));
    // Each story is Resolved and told so; the Feature is told of each merge, then that its pull request is open, then of its review, and waits.
    expect([ready.state, first.state, discussed.state, closed.state]).toEqual(['Resolved', 'Resolved', 'Resolved', 'Closed']);
    expect(ready.comments.at(-1)).toContain(`into the Feature branch \`${branch}\``);
    expect(feature.comments.slice(3, 7).map((comment) => comment.split('\n')[0])).toEqual([
      expect.stringContaining('#72'),
      expect.stringContaining('#71'),
      expect.stringContaining('#73'),
      expect.stringContaining(`from the Feature branch \`${branch}\` into \`main\``),
    ]);
    expect(feature.tags).toBe('mvp; factory:awaiting-review');
    // The Feature's own pull request, from the Feature branch into the default branch, is open and never completed; the Feature is Resolved.
    const featurePullRequests = [...ado.pullRequests.values()].filter((each) => each.sourceRefName === `refs/heads/${branch}`);
    expect(featurePullRequests.map((each) => [each.targetRefName, each.isDraft, each.status])).toEqual([['refs/heads/main', false, 'active']]);
    expect(implemented.pullRequestId).toBe(featurePullRequests[0]!.id);
    expect(feature.state).toBe('Resolved');
    // Its review is given the Feature's Plan and the stories' lower findings.
    expect(given.get(-7000)!.task).toContain("## The Feature's Plan");
    expect(given.get(-7000)!.task).toContain('Name the constant after the story.');
    // The review's lower findings are kept on the run by story, not posted.
    const records = await new FeatureRunStoryRepository(handle.db).forRun(implemented.id);
    expect(records.map((row) => [row.storyId, row.step, row.rounds, row.lowerFindings.length])).toEqual([72, 71, 73].map((id) => [id, 'merged', 0, 1]));
    expect(ado.unexpected).toEqual([]);
    // A whole Feature run, from refine to its review, is many jobs: more than the tier's 20 seconds when every tier runs at once with coverage.
  }, 60_000);

  it('ends a drain left in force when it starts, and records that it did', async () => {
    const ado = azureDevOpsWithOneItem();
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    const audit = new AuditLog(handle.db);
    await startDrain(handle.db, audit, newDrain(Date.now(), 30, 'admin-command', 'Upgrade'));

    const result = await start({ fetch: ado.fetch });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;

    expect(await new OperationalState(handle.db).getDrain()).toBeNull();
    const entries = (await audit.list()).entries;
    expect(entries.map((entry) => [entry.actor, entry.action])).toEqual([
      ['factory', 'drain.clear'],
      ['admin-command', 'drain.start'],
    ]);
    expect(entries[0]!.detail).toMatchObject({ startedBy: 'admin-command', reason: 'Upgrade' });
  });

  it('addresses review comments in their threads on the pull request: signed replies, the changed thread resolved, and only the open thread given to the next run', async () => {
    // The remote already holds the work item's branch, as after the implement stage.
    const origin = copyOrigin();
    const commit = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m'];
    await runGit(['checkout', '--quiet', '-b', 'factory/wi-42'], { cwd: origin });
    fs.writeFileSync(path.join(origin, 'list.ts'), 'export const last = (items: string[]) => items[items.length];\n');
    await runGit(['add', '.'], { cwd: origin });
    await runGit([...commit, 'Add export'], { cwd: origin });
    await runGit(['checkout', '--quiet', 'main'], { cwd: origin });

    const ado = fakeAzureDevOps({ organizationUrl: ORG, project: PROJECT, repos: [REPO] });
    const item = ado.addWorkItem({ id: 42, title: 'Add export', tags: 'factory:address' });
    const pullRequest = ado.addPullRequest({ sourceBranch: 'factory/wi-42' });
    // The factory opened that pull request itself, as its record says.
    await new PullRequestRecords(handle.db).recordOpened({ project: PROJECT, repo: REPO, pullRequestId: pullRequest.id, workItemId: 42, branch: 'factory/wi-42' });
    const offByOne = ado.addThread(pullRequest.id, { author: 'Ana', content: 'This is off by one.', filePath: 'list.ts', line: 1 });
    const whyConst = ado.addThread(pullRequest.id, { author: 'Ben', content: 'Why a constant and not a function?' });
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');
    await settings.setBrand({ name: null, accent: null, signature: 'Ask the platform team' });

    const answers = [
      [
        'I changed code for 1 thread, answered 1 and left 0 for a person.',
        '',
        `**Thread ${offByOne.id} (\`list.ts\`, line 1): changed.** It reads the last item now, not one past it.`,
        '',
        `**Thread ${whyConst.id}: answered.** It is passed around as a value.`,
        '',
        '**Verification**',
        '- Nothing to run.',
      ].join('\n'),
      `**Thread ${whyConst.id}: changed.** It is a function now.`,
    ];
    const prompts: string[] = [];
    const result = await start({
      fetch: ado.fetch,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50 },
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: ({ prompt, options }) =>
        (async function* (): AsyncGenerator<SDKMessage> {
          prompts.push(prompt);
          // The agent changes a file in the checkout of the pull request's branch.
          fs.writeFileSync(path.join(options!.cwd!, 'list.ts'), `// Changed in run ${prompts.length}.\nexport const last = (items: string[]) => items[items.length - 1];\n`);
          yield resultMessage(answers[prompts.length - 1]!, `session-${prompts.length}`);
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;

    await waitFor(() => item.comments.length === 1 && item.tags.includes('awaiting-review'), 'the review comments to be addressed');

    const signature = '_— Ask the platform team_';
    // The agent was given both threads.
    expect(prompts[0]).toContain(`<review_comments>\nThread ${offByOne.id} (list.ts, line 1)\nAna: This is off by one.\n\nThread ${whyConst.id}\nBen: Why a constant and not a function?\n</review_comments>`);
    // The change was pushed to the pull request's branch.
    expect(await runGit(['show', 'factory/wi-42:list.ts'], { cwd: origin })).toContain('Changed in run 1.');
    // Each reply is in the reviewer's own thread, as an answer to its first comment, and signed.
    expect(offByOne.comments).toEqual([
      { id: 1, parentCommentId: 0, author: 'Ana', content: 'This is off by one.' },
      { id: 2, parentCommentId: 1, author: 'Sigil Factory', content: `**Changed.**\n\nIt reads the last item now, not one past it.\n\nWritten by claude-opus-5-5.\n\n_Sigil Factory, address stage._\n\n${signature}` },
    ]);
    expect(whyConst.comments).toEqual([
      { id: 1, parentCommentId: 0, author: 'Ben', content: 'Why a constant and not a function?' },
      { id: 2, parentCommentId: 1, author: 'Sigil Factory', content: `**Answered.**\n\nIt is passed around as a value.\n\nWritten by claude-opus-5-5.\n\n_Sigil Factory, address stage._\n\n${signature}` },
    ]);
    // What was changed is resolved, what was answered stays open, and the factory started no thread of its own.
    expect(pullRequest.threads.map((thread) => [thread.id, thread.status])).toEqual([
      [offByOne.id, 'fixed'],
      [whyConst.id, 'active'],
    ]);
    expect(item.comments[0]).toContain('## Review comments addressed\n\nPushed changes for 2 open review threads to pull request [!7](');
    expect(item.comments[0]).toContain('Replied in 2 of 2 threads and resolved 1. A thread that was answered or left for a person stays open.');
    expect(item.comments[0]).toContain(answers[0]);
    // The replies and the resolved thread are in the audit log, under the factory's name.
    const audit = await new AuditLog(handle.db).list({ who: 'factory' });
    const onPullRequest = audit.entries.filter((entry) => entry.action.startsWith('factory.pull-request')).reverse();
    expect(onPullRequest.map((entry) => [entry.action, entry.detail])).toEqual([
      ['factory.pull-request-comment', { thread: offByOne.id }],
      ['factory.pull-request-thread', { thread: offByOne.id, status: 'fixed' }],
      ['factory.pull-request-comment', { thread: whyConst.id }],
    ]);

    // The reviewer asks again: the next run is given the thread that is still open, and nothing the factory started.
    ado.setTags(item.id, 'factory:address');
    await waitFor(() => item.comments.length === 2 && item.tags.includes('awaiting-review'), 'the second address run');

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('It has 1 open review thread:');
    const given = prompts[1]!.slice(prompts[1]!.indexOf('<review_comments>'), prompts[1]!.indexOf('</review_comments>'));
    expect(given.match(/^Thread \d+/gm)).toEqual([`Thread ${whyConst.id}`]);
    expect(given).not.toContain('off by one');
    expect(pullRequest.threads.map((thread) => [thread.id, thread.status])).toEqual([
      [offByOne.id, 'fixed'],
      [whyConst.id, 'fixed'],
    ]);
    expect(item.comments[1]).toContain('Replied in 1 of 1 thread and resolved 1.');
    expect(ado.unexpected).toEqual([]);
  });

  it('follows its own pull request: opened, labelled and recorded by implement, addressed by itself on a Waiting for author vote, and the work item done once it is completed', async () => {
    const origin = copyOrigin();

    const ado = fakeAzureDevOps({ organizationUrl: ORG, project: PROJECT, repos: [REPO] });
    const item = ado.addWorkItem({ id: 42, title: 'Add export', tags: 'mvp; factory:implement' });
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');
    await settings.setOverrides(null, { autoAddress: true });

    // The agent's two runs: the implementation, then the answer to the reviewer. The second is written once the thread exists.
    const answers = ['**Summary.** Added the export.'];
    const prompts: string[] = [];
    const result = await start({
      fetch: ado.fetch,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50, pullRequestPollIntervalMs: 50 },
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: ({ prompt, options }) =>
        (async function* (): AsyncGenerator<SDKMessage> {
          prompts.push(prompt);
          fs.writeFileSync(path.join(options!.cwd!, 'list.ts'), `// Written in run ${prompts.length}.\nexport const last = (items: string[]) => items[items.length${prompts.length > 1 ? ' - 1' : ''}];\n`);
          yield resultMessage(answers[prompts.length - 1]!, `session-${prompts.length}`);
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;
    const jobs = new JobRepository(handle.db);
    const records = new PullRequestRecords(handle.db);
    const tags = () => item.tags.split(';').map((tag) => tag.trim());

    // Implement opens the pull request: a draft, labelled, and on the factory's record.
    await waitFor(() => item.comments.length === 1 && item.tags.includes('awaiting-review'), 'the pull request to be opened');
    const [pullRequest] = [...ado.pullRequests.values()];
    expect(pullRequest).toMatchObject({ repo: REPO, sourceRefName: 'refs/heads/factory/wi-42', isDraft: true, status: 'active', labels: ['sigil-factory'] });
    const key = { project: PROJECT, repo: REPO, pullRequestId: pullRequest!.id };
    expect(await records.get(key)).toMatchObject({ workItemId: 42, branch: 'factory/wi-42', status: 'active', settledAt: null });
    // The work item is assigned to nobody and the reviewer setting is Optional, as it comes: the comment says why there is no reviewer.
    expect(item.comments[0]).toContain(
      '## Implementation\n\nOpened draft pull request [!7](https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7) from the branch `factory/wi-42`. No reviewer was added: the work item is assigned to nobody.',
    );

    // A reviewer comments. A comment alone starts nothing, however long the factory watches.
    const thread = ado.addThread(pullRequest!.id, { author: 'Ana Reviewer', content: 'This is off by one.', filePath: 'list.ts', line: 2 });
    answers.push(`**Thread ${thread.id} (\`list.ts\`, line 2): changed.** It reads the last item now.`);
    const before = factory.pullRequestWatcher.lastResult;
    await waitFor(() => factory!.pullRequestWatcher.lastResult !== before, 'another look at the pull request');
    expect(await jobs.list()).toHaveLength(1);

    // Then the reviewer votes Waiting for author: an address job runs by itself.
    ado.vote(pullRequest!.id, { id: 'id-ana', displayName: 'Ana Reviewer', uniqueName: 'Owner@Example.com' }, -5);
    await waitFor(() => item.comments.length === 3 && item.tags.includes('awaiting-review'), 'the review comment to be addressed');

    const [address, implement] = await jobs.list();
    expect(implement).toMatchObject({ stage: 'implement', status: 'succeeded', automatic: false, pullRequestId: pullRequest!.id, triggeredBy: 'owner@example.com' });
    expect(address).toMatchObject({ stage: 'address', status: 'succeeded', automatic: true, triggeredBy: 'Ana Reviewer', triggerTag: 'factory:address', pullRequestId: pullRequest!.id });
    expect(item.comments[1]).toContain('Sigil Factory started **address** by itself: Ana Reviewer voted Waiting for author on pull request 7. Its result will be posted here.');
    expect(item.comments[2]).toContain('## Review comments addressed\n\nPushed changes for 1 open review thread to pull request [!7](');
    // The reply is in the reviewer's thread, which is resolved, and the change is on the branch.
    expect(thread.comments.map((comment) => [comment.parentCommentId, comment.author, comment.content.split('\n')[0]])).toEqual([
      [0, 'Ana Reviewer', 'This is off by one.'],
      [1, 'Sigil Factory', '**Changed.**'],
    ]);
    expect(thread.status).toBe('fixed');
    expect(await runGit(['show', 'factory/wi-42:list.ts'], { cwd: origin })).toContain('Written in run 2.');
    expect(prompts[1]).toContain('Ana Reviewer: This is off by one.');

    // The vote is still there, and so is the factory: it is acted on once.
    const settledLook = factory.pullRequestWatcher.lastResult;
    await waitFor(() => factory!.pullRequestWatcher.lastResult !== settledLook && factory!.pullRequestWatcher.lastResult!.queued === 0, 'another look at the pull request');
    expect(await jobs.list()).toHaveLength(2);
    expect(tags()).toEqual(['mvp', 'factory:awaiting-review']);

    // The pull request is completed: the work item gets its final tag and keeps its others.
    ado.finishPullRequest(pullRequest!.id, 'completed');
    await waitFor(() => item.tags.includes('factory:done'), 'the final tag');
    expect(tags()).toEqual(['mvp', 'factory:done']);
    await waitFor(async () => (await records.get(key))!.settledAt !== null, 'the record to be settled');
    expect(await records.get(key)).toMatchObject({ status: 'completed', votes: { 'id-ana': -5 } });
    expect(item.comments).toHaveLength(3);

    // What the factory did on its own is in the audit log.
    const audit = (await new AuditLog(handle.db).list({ who: 'factory', limit: 200 })).entries.reverse();
    expect(audit.filter((entry) => ['factory.pull-request', 'factory.pull-request-label', 'factory.auto-address'].includes(entry.action)).map((entry) => [entry.action, entry.target, entry.detail])).toEqual([
      ['factory.pull-request', `${PROJECT}/${REPO}!7`, { branch: 'factory/wi-42', workItemId: 42 }],
      ['factory.pull-request-label', `${PROJECT}/${REPO}!7`, { label: 'sigil-factory' }],
      ['factory.auto-address', `${PROJECT}#42`, { job: address!.id, stage: 'address', vote: 'Ana Reviewer' }],
    ]);
    expect(audit.filter((entry) => entry.action === 'factory.tags').map((entry) => (entry.detail as { tags: string[] }).tags)).toEqual([
      ['factory:implementing'],
      ['factory:awaiting-review'],
      ['factory:addressing'],
      ['factory:awaiting-review'],
      ['factory:done'],
    ]);
    // Implement moved the work item, which was New, to Active as it started, once: address starts no work and left it there.
    expect(item.state).toBe('Active');
    expect(audit.filter((entry) => entry.action === 'factory.state').map((entry) => [entry.target, entry.detail])).toEqual([[`${PROJECT}#42`, { state: 'Active', type: 'User Story', rev: 3 }]]);
    expect(ado.unexpected).toEqual([]);
  });

  it('opens a pull request that is ready for review for a repo set to ready, under the implementing tag, and posts the answer without the tool attribution it ended with', async () => {
    const origin = copyOrigin();

    const ado = fakeAzureDevOps({ organizationUrl: ORG, project: PROJECT, repos: [REPO] });
    const item = ado.addWorkItem({ id: 42, title: 'Add export', tags: 'mvp; factory:implement' });
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');
    // The factory opens drafts; this repo alone opens pull requests that are ready.
    await settings.setOverrides({ project: PROJECT, repo: REPO }, { prOpenAs: 'ready' });

    // The agent is held until the test has seen the tag the work item carries while it runs.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    /** What the agent was started with, and whether its home folder was there while it ran. */
    let agentOptions: Options | undefined;
    let homeExisted = false;
    const result = await start({
      fetch: ado.fetch,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50, pullRequestPollIntervalMs: 60_000 },
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: ({ options }) =>
        (async function* (): AsyncGenerator<SDKMessage> {
          agentOptions = options;
          homeExisted = fs.existsSync(path.join(root, 'work', 'homes'));
          fs.writeFileSync(path.join(options!.cwd!, 'export.ts'), 'export const exported = true;\n');
          await held;
          // As the implement agent ended its answer in a live run.
          yield resultMessage('**Summary.** Added the export.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n\nCo-Authored-By: Claude <noreply@anthropic.com>', 'session-1');
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;

    await waitFor(() => item.tags.includes('factory:implementing'), 'the work item to be claimed for implement');
    expect(item.tags).toBe('mvp; factory:implementing');
    release();
    await waitFor(() => item.comments.length === 1 && item.tags.includes('awaiting-review'), 'the pull request to be opened');

    const [pullRequest] = [...ado.pullRequests.values()];
    expect(pullRequest).toMatchObject({ sourceRefName: 'refs/heads/factory/wi-42', isDraft: false, status: 'active', labels: ['sigil-factory'] });
    expect(pullRequest!.description).toMatch(/^\*\*Summary\.\*\* Added the export\.\n\nWritten by claude-opus-5-5\.\n\n---\nWork item #42\. _Sigil Factory, implement stage\./);
    expect(item.comments[0]).toContain(
      '## Implementation\n\nOpened pull request [!7](https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7) from the branch `factory/wi-42`. No reviewer was added: the work item is assigned to nobody.',
    );
    expect(item.comments[0]).toContain('\n\n**Summary.** Added the export.\n\nWritten by claude-opus-5-5.\n\n---\n_Sigil Factory, implement stage.');
    for (const written of [item.comments[0]!, pullRequest!.description]) {
      expect(written).not.toContain('Generated with');
      expect(written).not.toContain('Co-Authored-By');
      expect(written).not.toContain('draft');
    }
    // The commit the factory made carries no such trailer either.
    expect(await runGit(['log', '-1', '--format=%B', 'factory/wi-42'], { cwd: origin })).not.toMatch(/Co-Authored-By|Generated with/i);
    expect(item.tags).toBe('mvp; factory:awaiting-review');
    expect(await new PullRequestRecords(handle.db).isRecorded({ project: PROJECT, repo: REPO, pullRequestId: pullRequest!.id })).toBe(true);
    expect(ado.unexpected).toEqual([]);
    // The agent ran with the repo's hooks off, in the sandbox where it runs, with the job's own folders (its reference folder read-only) and the default hosts; the job's home and reference folders are gone.
    // Where no sandbox runs (native Windows) the settings name no folder, so this compares the folders only on Linux and macOS.
    const [job] = await new JobRepository(handle.db).list();
    const folders = { workspace: agentOptions!.cwd!, clone: clonePath(path.join(root, 'work'), PROJECT, REPO), home: path.join(root, 'work', 'homes', job!.id), reference: path.join(root, 'work', 'references', job!.id) };
    const plan = sandboxPlan('implement', process.platform, !sandboxRuns(process.platform));
    // With how long its shell commands may run, from the default setting, beside the overrides of the repo's settings.
    const expected = agentSettings(plan, { platform: process.platform, service: sandboxFolders(), job: folders, allowedHosts: DEFAULT_ALLOWED_HOSTS }, 'api-key');
    const shellTime = shellTimeEnvironment(shellTimeLimits('implement', SIMPLE_SETTINGS.agentCommandMinutes.default));
    expect(agentOptions!.settings).toEqual({ ...expected, env: { ...expected.env, ...shellTime } });
    expect(homeExisted).toBe(true);
    expect(fs.existsSync(folders.home)).toBe(false);
    expect(fs.existsSync(folders.reference)).toBe(false);
    const sandboxEvents = (await new JobRepository(handle.db).listEvents(job!.id)).filter((event) => event.type === 'sandbox');
    expect(sandboxEvents.map((event) => (event.payload as { sandboxed: boolean }).sandboxed)).toEqual([plan === 'sandboxed']);
  });

  it('reads the settings a job runs with a small, fixed number of times', async () => {
    const origin = copyOrigin();
    const ado = fakeAzureDevOps({ organizationUrl: ORG, project: PROJECT, repos: [REPO] });
    const item = ado.addWorkItem({ id: 42, title: 'Add export', tags: 'factory:implement' });
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');
    await settings.setOverrides({ project: PROJECT }, { maxCostPerJobUsd: 5, dailyCostCapUsd: 50 });
    // Held until the counting starts, so that only the worker takes the job.
    await new OperationalState(handle.db).setQueuePaused(true);

    // The factory reads through a handle that records every statement; the test writes through its own.
    const recorded = recordingDatabase(handle.file);
    try {
      const result = await start({
        db: recorded.db,
        fetch: ado.fetch,
        // Nothing runs on a timer while the job is counted: the worker is pumped by hand.
        timings: { pollIntervalMs: 60_000, workerIntervalMs: 60_000, pullRequestPollIntervalMs: 60_000, stuckTagRepairIntervalMs: 60_000 },
        git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
        query: ({ options }) =>
          (async function* (): AsyncGenerator<SDKMessage> {
            fs.writeFileSync(path.join(options!.cwd!, 'export.ts'), 'export const exported = true;\n');
            yield resultMessage('**Summary.** Added the export.', 'session-1');
          })(),
      });
      expect(result.started).toBe(true);
      if (!result.started) return;
      factory = result.factory;
      await waitFor(async () => factory!.discovery.lastResult !== null && factory!.poller.lastResult !== null && (await new JobRepository(handle.db).countByStatus('queued')) === 1, 'the job to be queued');
      expect(await factory.worker.pump()).toBe(0);
      await new OperationalState(handle.db).setQueuePaused(false);

      recorded.statements.length = 0;
      expect(await factory.worker.pump()).toBe(1);
      await factory.worker.drain();
      expect(item.tags).toBe('factory:awaiting-review');
      // Implement moved the work item, which was New, to Active as it started (story 671).
      expect(item.state).toBe('Active');

      const settingsReads = recorded.statements.filter((statement) => SETTINGS_TABLES.test(statement));
      // The job's own settings are read once, as one batch of six statements, and the cap is decided on that read.
      expect(settingsReads.filter((statement) => /"setting_overrides"\."repo" in \(/.test(statement))).toHaveLength(1);
      // The rest are read live, by design (docs/internals.md, "A job's settings"): the queue's hold and Jobs at once at each
      // look at the queue (2 each), the Azure DevOps credential choice for each request and git command (17, two of them for the project's
      // work item types and the work item's plan, two for the States of the work item's type and its move to Active as implement starts,
      // and one for the check that the new pull request is linked to the work item), the Claude credential choice (1), the factory's name for the stage and
      // for the worker (2), the signature on the one comment (1), the dashboard address for the job's link and the
      // notification's (2), the organization's address for the notification's links (1), and the events the notification
      // goes by (4), and the repo's warm-up after the fetch, for its warm cache (1). It was 52 before a job's settings were
      // read once, 34 before they held every repo's holdout folder, 35 before the pull request's link to the work item was
      // checked, 36 before the warm cache was looked at after a fetch, and 37 before implement moved a New work item to Active.
      expect(settingsReads).toHaveLength(39);
    } finally {
      await factory?.stop();
      factory = null;
      recorded.close();
    }
  });

  it('does not push onto a branch named like its own that it has no record of, nor adopt a pull request it did not open', async () => {
    // Someone made the branch the factory would use, with work of their own on it.
    const origin = copyOrigin();
    const commit = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m'];
    await runGit(['checkout', '--quiet', '-b', 'factory/wi-42'], { cwd: origin });
    fs.writeFileSync(path.join(origin, 'mine.ts'), 'export const mine = true;\n');
    await runGit(['add', '.'], { cwd: origin });
    await runGit([...commit, 'Work of my own'], { cwd: origin });
    await runGit(['checkout', '--quiet', 'main'], { cwd: origin });
    const theirs = await runGit(['rev-parse', 'factory/wi-42'], { cwd: origin });

    const ado = fakeAzureDevOps({ organizationUrl: ORG, project: PROJECT, repos: [REPO] });
    const item = ado.addWorkItem({ id: 42, title: 'Add export', tags: 'factory:implement' });
    await settings.setOrganizationUrl(ORG);
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');

    let agentRuns = 0;
    const result = await start({
      fetch: ado.fetch,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50, pullRequestPollIntervalMs: 50 },
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: () =>
        (async function* (): AsyncGenerator<SDKMessage> {
          agentRuns += 1;
          yield resultMessage('**Summary.** Added the export.', 'session-1');
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;

    await waitFor(() => item.comments.length === 1 && item.tags.includes('factory:failed'), 'implement to refuse the branch');
    expect(item.comments[0]).toContain(
      'Sigil Factory could not finish the **implement** stage.\n\nThe branch `factory/wi-42` already exists in "Contoso Web", and the factory has no record of pushing it or of opening a pull request from it, so nothing was pushed onto it.',
    );
    expect(agentRuns).toBe(0);
    expect(await runGit(['rev-parse', 'factory/wi-42'], { cwd: origin })).toBe(theirs);
    expect(ado.pullRequests.size).toBe(0);

    // They open a pull request from it, and put the factory's label on it. Implement, asked again, leaves both alone.
    const pullRequest = ado.addPullRequest({ sourceBranch: 'factory/wi-42' });
    pullRequest.labels.push('sigil-factory');
    ado.setTags(item.id, 'factory:implement');
    await waitFor(() => item.comments.length === 2 && item.tags.includes('factory:failed'), 'implement to refuse the pull request');
    expect(item.comments[1]).toContain('Pull request [!7](https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7) is open on the branch `factory/wi-42` in "Contoso Web", but the factory did not open it, so the factory pushes nothing to it.');
    // And so does review.
    ado.setTags(item.id, 'factory:review');
    await waitFor(() => item.comments.length === 3 && item.tags.includes('factory:failed'), 'review to refuse the pull request');
    expect(item.comments[2]).toContain('but the factory did not open it, so the factory does not review it.');

    expect(agentRuns).toBe(0);
    expect(await runGit(['rev-parse', 'factory/wi-42'], { cwd: origin })).toBe(theirs);
    expect(pullRequest.threads).toEqual([]);
    expect(await new PullRequestRecords(handle.db).watched()).toEqual([]);
    expect(ado.unexpected).toEqual([]);
  });

  it("posts under the deployment's own name with its signature, and a rerun reads that comment back as its own", async () => {
    const origin = copyOrigin();

    const ado = azureDevOpsWithOneItem();
    await settings.setOrganizationUrl(ORG);
    await settings.setDashboardUrl('https://factory.example.com');
    await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, PAT);
    await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'sk-ant-api-test-0123456789');
    await settings.addRepo(PROJECT, REPO);
    await settings.setProjectEnabled(PROJECT, true);
    await settings.setRepoEnabled(PROJECT, REPO, true);
    await settings.allowUser('owner@example.com');
    // A name and a signature full of what would be markup, or one of the factory's own shapes, if written as typed.
    await settings.setBrand({ name: 'Acme_Forge [QA] <b>', accent: null, signature: 'Ask <platform@example.com> & see [the wiki](https://example.com) _now_' });

    const answers = ['1. Add an export button.', '## What changed\n\nIt is a menu entry now.\n\n1. Add an export menu entry.'];
    const prompts: string[] = [];
    const result = await start({
      fetch: ado.fetch,
      timings: { pollIntervalMs: 50, workerIntervalMs: 50 },
      git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ORG) ? origin : arg)), options),
      query: ({ prompt }) =>
        (async function* (): AsyncGenerator<SDKMessage> {
          prompts.push(prompt);
          yield resultMessage(answers[prompts.length - 1]!, `session-${prompts.length}`);
        })(),
    });
    expect(result.started).toBe(true);
    if (!result.started) return;
    factory = result.factory;
    const jobs = new JobRepository(handle.db);

    await waitFor(() => ado.item.comments.length === 1 && ado.item.tags.includes('awaiting-review'), 'the plan to be posted');
    const [first] = await jobs.list();
    const [plan] = ado.childrenOf(ado.item.id, 'Plan');
    expect(plan).toMatchObject({ description: '1. Add an export button.', state: 'Draft' });
    const name = 'Acme\\_Forge \\[QA\\] \\&lt;b\\>';
    // The comment as Azure DevOps was sent it: the name in the footer and in the link, the signature last, the marker under it.
    expect(ado.item.comments[0]).toBe(
      [
        '## Implementation plan',
        '',
        `The implementation plan is in [Plan #${plan!.id}](${ORG}/${encodeURIComponent(PROJECT)}/_workitems/edit/${plan!.id}) (Draft).`,
        '',
        '---',
        `_${name}, plan stage. Prompt ${first!.promptVersion}, repo at ${first!.repoCommit!.slice(0, 8)}._`,
        '',
        planApprovalNote({ id: plan!.id, type: 'Plan', approval: 'state' }),
        '',
        `[Open this job in ${name}](https://factory.example.com/#/jobs/${first!.id})`,
        '',
        '_— Ask \\&lt;platform\\@example\\.com\\> \\&amp; see \\[the wiki\\]\\(https\\:\\/\\/example\\.com\\) \\_now\\__',
        '',
        '[//]: # (sigil-factory)',
      ].join('\n'),
    );

    // Retention removes the first job, so the rerun has the Plan and the comment to go by. The name and the signature change
    // too: the comment must be known for the factory's own without either.
    await handle.db.delete(jobsTable);
    await settings.setBrand({ name: 'Forge Two', accent: null, signature: 'A different line' });
    // A person answers on the work item and asks for the plan again.
    ado.item.comments.push('Make it a menu entry, not a button.');
    ado.setTags(ado.item.id, 'factory:plan');

    await waitFor(() => ado.item.comments.length === 3 && ado.item.tags.includes('awaiting-review'), 'the revised plan to be posted');
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toContain('rerun');
    expect(prompts[1]).toContain('This is a rerun of the plan stage with feedback.');
    // The earlier result is the plan as it stands in its Plan, without the comment's footer, note, link, signature or marker.
    expect(prompts[1]).toContain('<previous_result>\n1. Add an export button.\n</previous_result>');
    expect(prompts[1]).toContain(`It is the plan as it stands now in Plan #${plan!.id}`);
    // The person's comment is the feedback; the factory's own comment is not.
    expect(prompts[1]).toContain('People wrote 1 comment on the work item after it was posted');
    expect(prompts[1]).toMatch(/<feedback_comments>\nComment 1, by [^\n]+:\nMake it a menu entry, not a button\.\n<\/feedback_comments>/);
    // The work item's own block lists every comment as it stands; what the rerun adds after it holds none of the trailers.
    const added = prompts[1]!.slice(prompts[1]!.indexOf('</work_item>'));
    for (const trailer of ['Acme', 'plan stage. Prompt', 'waiting for approval', 'Open this job', 'platform', 'sigil-factory']) {
      expect(added, trailer).not.toContain(trailer);
    }
    const [second] = await jobs.list();
    expect(second).toMatchObject({ status: 'succeeded', stage: 'plan', feedbackComments: 1, previousJobId: null });
    // The revision is written into the same Plan, which was still a Draft, and said on it; the comment is posted under the name and the signature as they are now.
    expect(ado.childrenOf(ado.item.id, 'Plan').map((each) => [each.id, each.description.startsWith('## What changed')])).toEqual([[plan!.id, true]]);
    expect(plan!.comments[0]).toContain('The plan stage revised this plan. This is a revision of the earlier result, taking into account 1 comment');
    expect(ado.item.comments[2]).toContain(`## Implementation plan\n\n**This is a revision of the earlier result**, taking into account 1 comment written on the work item since it was posted.\n\nThe implementation plan is in [Plan #${plan!.id}]`);
    expect(ado.item.comments[2]).toContain(`---\n_Forge Two, plan stage. Prompt ${second!.promptVersion}, repo at `);
    expect(ado.item.comments[2]!.endsWith(`[Open this job in Forge Two](https://factory.example.com/#/jobs/${second!.id})\n\n_— A different line_\n\n[//]: # (sigil-factory)`)).toBe(true);
    expect(ado.unexpected).toEqual([]);
  });
});
