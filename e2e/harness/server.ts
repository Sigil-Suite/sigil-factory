// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Starts the built factory for the browser tests: the real HTTP app serving the built
 * dashboard, and a real factory whose only replaced parts are those that reach outside
 * services. Azure DevOps is the in-process fake, the agent plays a script, and Claude's list
 * of models is a fixed one (`fake-claude-models.ts`).
 *
 * It also serves a control API on a second local port, through which the tests play the
 * outside world: tag a work item, read what the factory wrote back, script the agent, read
 * the setup code. The control API exists only here; the server under test has no test-only
 * route.
 *
 * Run `npm run build` first. Start it by hand with `npx tsx e2e/harness/server.ts`.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { APP_PORT, APP_URL, CONTROL_PORT, CONTROL_URL, REPO_ROOT, RESULTS_DIR, SERVER_LOG } from './addresses.js';
import { FAKE_OWNER, fakeAzureDevOps, type FakeWorkItem } from './fake-azure-devops.js';
import { FAKE_CLAUDE_MODELS, passingCredentialTest } from './fake-claude-models.js';
import { scriptedAgent, type AgentScript } from './scripted-agent.js';

const PROJECT = 'Contoso Labs';
/** The first repo is switched on at start-up; the second is left off for the settings tests. */
const REPOS = ['Contoso Web', 'Sigil Docs'];
const ROLES = ['viewer', 'operator', 'admin'] as const;

const webDist = path.join(REPO_ROOT, 'apps', 'web', 'dist');
const serverDist = path.join(REPO_ROOT, 'apps', 'server', 'dist');
for (const [file, what] of [
  [path.join(webDist, 'index.html'), 'the dashboard'],
  [path.join(serverDist, 'app.js'), 'the server'],
] as const) {
  if (!fs.existsSync(file)) {
    console.error(`The browser tests run against the built factory, and ${what} has not been built (${file} is missing). Run "npm run build" first.`);
    process.exit(1);
  }
}

// Loaded only now, so that a missing build is reported in plain words above.
const { buildApp } = await import('../../apps/server/dist/app.js');
const { ClaudeModels } = await import('../../apps/server/dist/agent/claude-models.js');
const { deniedPathRules } = await import('../../apps/server/dist/agent/denied-paths.js');
const { sandboxRuns } = await import('../../apps/server/dist/agent/sandbox.js');
const { Accounts } = await import('../../apps/server/dist/auth/accounts.js');
const { FirstRunSetup } = await import('../../apps/server/dist/auth/setup.js');
const { generateKey } = await import('../../apps/server/dist/credentials/crypto.js');
const { loadMasterKey } = await import('../../apps/server/dist/credentials/master-key.js');
const { CREDENTIAL_NAMES, CredentialStore } = await import('../../apps/server/dist/credentials/store.js');
const { openDatabase } = await import('../../apps/server/dist/db/client.js');
const { SettingsRepository } = await import('../../apps/server/dist/db/settings.js');
const { FactoryHost, startFactory } = await import('../../apps/server/dist/factory.js');
const { createLogger } = await import('../../apps/server/dist/logger.js');
const { runGit } = await import('../../apps/server/dist/workspace/git.js');

// The server log goes to a file, so a failed run can keep it.
fs.mkdirSync(RESULTS_DIR, { recursive: true });
fs.writeFileSync(SERVER_LOG, '');
const logger = createLogger('info', { write: (line: string) => fs.appendFileSync(SERVER_LOG, line) });

/** On Windows the database file can stay locked for a moment after it is closed, so a folder may be left behind. */
function removeQuietly(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // It is in the OS temp directory, and the next run clears it.
  }
}

// A temporary folder holding the data folder, a work folder beside it and a master key file, as an installed factory has.
const DATA_PREFIX = 'sigil-factory-browser-';
// Folders an earlier run could not remove. An hour old is long past any run still going.
for (const left of fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(DATA_PREFIX))) {
  const dir = path.join(os.tmpdir(), left);
  if (Date.now() - fs.statSync(dir).mtimeMs > 60 * 60_000) {
    removeQuietly(dir);
  }
}
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), DATA_PREFIX));
const masterKeyFile = path.join(dataDir, 'master.key');
fs.writeFileSync(masterKeyFile, generateKey().toString('base64'));
const masterKey = loadMasterKey({ file: masterKeyFile })!;
const database = await openDatabase(path.join(dataDir, 'data', 'factory.db'));
// The clones and job workspaces, outside the data folder as the factory requires.
const workDir = path.join(dataDir, 'work');
const { db } = database;

const ado = fakeAzureDevOps({ project: PROJECT, repos: REPOS });
const agent = scriptedAgent();

// A real git repo stands in for the Azure DevOps remote of every repo.
const origin = path.join(dataDir, 'origin');
fs.mkdirSync(origin);
await runGit(['init', '--initial-branch', 'main', origin]);
fs.writeFileSync(path.join(origin, 'README.md'), '# Sandbox\n');
await runGit(['add', '.'], { cwd: origin });
await runGit(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Initial'], { cwd: origin });

// What an administrator would have set up already: the organization, both credentials, who
// may tag, and one project and repo switched on. The values are made up; nothing checks them.
const credentials = new CredentialStore(db, masterKey);
const settings = new SettingsRepository(db);
await settings.setOrganizationUrl(ado.organizationUrl);
await credentials.set(CREDENTIAL_NAMES.azureDevOpsPat, 'fake-azure-devops-token-for-tests');
await credentials.set(CREDENTIAL_NAMES.claudeApiKey, 'fake-claude-api-key-for-tests');
await settings.addRepo(PROJECT, REPOS[0]!);
await settings.setProjectEnabled(PROJECT, true);
await settings.setRepoEnabled(PROJECT, REPOS[0]!, true);
await settings.allowUser(FAKE_OWNER);
// Where the agent's sandbox does not run (Windows), an administrator switches on running implement and the other
// stages that run any command without one, or they are refused. The scripted agent runs no command either way.
if (!sandboxRuns(process.platform)) {
  await settings.setOverrides(null, { allowUnsandboxedAgents: true });
}

const startNow = () =>
  startFactory({
    db,
    logger,
    workDir,
    agentDeniedPaths: deniedPathRules({ dataDir: path.join(dataDir, 'data'), masterKeyFile, credentialsDirectory: null }, process.platform),
    agentSandbox: { dataDir: path.join(dataDir, 'data'), masterKeyFile, credentialsDirectory: null, workDir },
    credentials,
    fetch: ado.fetch,
    query: agent.query,
    // Fetch from the local repo instead of the organization's URL.
    git: (args, options) => runGit(args.map((arg) => (arg.startsWith(ado.organizationUrl) ? origin : arg)), options),
    // Short intervals, so a tag becomes a job in well under a second.
    timings: { pollIntervalMs: 250, workerIntervalMs: 100 },
  });
const started = await startNow();
if (!started.started) {
  console.error(`The factory did not start: ${started.reason}`);
  process.exit(1);
}
const host = new FactoryHost(started, startNow);

// The dashboard lists projects and repos once per visit, so they must be there from the start.
const discoveryDeadline = Date.now() + 15_000;
while (started.factory.discovery.lastResult === null) {
  if (Date.now() > discoveryDeadline) {
    console.error('The factory did not list the fake projects and repos in time.');
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 25));
}

// First-run setup as the real server does it, with the code also kept for the tests to read.
const accounts = new Accounts(db, masterKey);
let setupCode: string | null = null;
const setup = new FirstRunSetup(accounts, (code) => {
  setupCode = code;
  logger.warn({ setupCode: code }, `no dashboard account exists yet: open the dashboard and enter the setup code ${code} to create the first one`);
});
await setup.begin();

// The list of Claude models, fetched at start-up as the service does. The credential's test has a query of its own,
// so that it never takes a script meant for a job's agent.
const models = new ClaudeModels({ db, credentials, source: async () => FAKE_CLAUDE_MODELS, query: passingCredentialTest, logger });
await models.refresh('start-up');

const app = buildApp({ db, logger, credentials, factory: host, accounts, setup, models, dashboardDir: webDist, fetch: ado.fetch, query: agent.query });
await app.listen({ host: '127.0.0.1', port: APP_PORT });

// The control API.

class ControlError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const workItemView = (item: FakeWorkItem) => ({
  id: item.id,
  title: item.title,
  rev: item.rev,
  tags: item.tags
    .split(';')
    .map((tag) => tag.trim())
    .filter(Boolean),
  comments: item.comments,
  // Its children, as a person sees them under it: a plan kept in a work item of its own among them.
  children: ado.childrenOf(item.id).map((child) => ({ id: child.id, type: child.type, title: child.title, state: child.state, description: child.description, markdown: child.markdown })),
});
const itemOf = (id: string) => {
  const item = ado.items.get(Number(id));
  if (!item) {
    throw new ControlError(404, `There is no work item ${id}.`);
  }
  return item;
};
const text = (value: unknown, name: string) => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ControlError(400, `Give "${name}" as text.`);
  }
  return value;
};

let accountsMade = 0;
let stopping = false;

async function stop(): Promise<void> {
  if (stopping) {
    return;
  }
  stopping = true;
  logger.info('the harness is stopping');
  // A run left waiting would hold the factory open.
  agent.reset();
  await app.close();
  await models.idle();
  await host.stop();
  database.close();
  control.close();
  removeQuietly(dataDir);
}

async function handle(method: string, route: string, body: Record<string, unknown>): Promise<unknown> {
  const workItem = /^\/work-items\/(\d+)(\/tags)?$/.exec(route);

  if (method === 'GET' && route === '/ready') {
    return { ready: true, app: APP_URL };
  }
  if (method === 'GET' && route === '/setup-code') {
    return { code: setupCode };
  }
  // An account made the way the admin command makes one, for tests that are not about setup.
  if (method === 'POST' && route === '/accounts') {
    const role = ROLES.find((entry) => entry === body.role);
    if (!role) {
      throw new ControlError(400, `Give "role" as one of: ${ROLES.join(', ')}.`);
    }
    accountsMade += 1;
    const created = await accounts.create(`${role}-${accountsMade}`, text(body.password, 'password'), role);
    return { username: created.username, totpSecret: created.totpSecret };
  }
  if (method === 'POST' && route === '/work-items') {
    return workItemView(ado.addWorkItem({ title: text(body.title, 'title'), repo: typeof body.repo === 'string' ? body.repo : undefined }));
  }
  if (method === 'GET' && workItem && !workItem[2]) {
    return workItemView(itemOf(workItem[1]!));
  }
  // A person edits the tags in Azure DevOps.
  if (method === 'POST' && workItem?.[2]) {
    if (!Array.isArray(body.tags) || body.tags.some((tag) => typeof tag !== 'string')) {
      throw new ControlError(400, 'Give "tags" as a list of text.');
    }
    const item = itemOf(workItem[1]!);
    return workItemView(ado.setTags(item.id, body.tags.join('; '), typeof body.by === 'string' ? body.by : FAKE_OWNER));
  }
  if (method === 'POST' && route === '/agent/scripts') {
    agent.enqueue(body as AgentScript);
    return { queued: true };
  }
  if (method === 'POST' && route === '/agent/release') {
    return { released: agent.release() };
  }
  if (method === 'POST' && route === '/agent/reset') {
    agent.reset();
    return { reset: true };
  }
  if (method === 'GET' && route === '/agent') {
    return { runs: agent.runs, waiting: agent.waiting };
  }
  // Calls the fake Azure DevOps had no answer for: a sign the factory asked for something new.
  if (method === 'GET' && route === '/azure-devops/unexpected') {
    return { calls: ado.unexpected };
  }
  if (method === 'POST' && route === '/shutdown') {
    await stop();
    return { stopped: true };
  }
  throw new ControlError(404, `The control API has no ${method} ${route}.`);
}

const control = http.createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const answer = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      // After a shutdown the process ends once its answer has been sent.
      response.end(JSON.stringify(body), () => stopping && process.exit(0));
    };
    const route = new URL(request.url ?? '/', CONTROL_URL).pathname;
    Promise.resolve()
      .then(() => handle(request.method ?? 'GET', route, chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {}))
      .then((body) => answer(200, body))
      .catch((error: unknown) => {
        logger.warn({ err: error, route }, 'the control API refused a request');
        answer(error instanceof ControlError ? error.status : 500, { error: error instanceof Error ? error.message : String(error) });
      });
  });
});
control.listen(CONTROL_PORT, '127.0.0.1');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void stop().finally(() => process.exit(0)));
}
logger.info({ app: APP_URL, control: CONTROL_URL, dataDir }, 'the browser test harness is ready');
