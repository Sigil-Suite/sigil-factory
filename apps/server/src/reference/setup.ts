// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdoClient } from '../ado/client.js';
import { adoCredentialFrom, gitAuthHeader } from '../ado/credential.js';
import { EntraTokens } from '../ado/entra.js';
import { ADO_CREDENTIAL_NAMES } from '../credentials/choices.js';
import type { CredentialStore } from '../credentials/store.js';
import { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import { readFactoryVersion } from '../records/export.js';
import { adoRemoteUrl, WorkspaceManager } from '../workspace/workspaces.js';
import { adoForSuite } from './azure-devops.js';
import { readFixture } from './fixture.js';
import { readAgentPackage } from './in-force.js';
import { runIdAt, type SuiteDeps } from './suite.js';
import { workspaceGit } from './workspace-git.js';

/** How long the suite waits between looks at the factory's database and the work item. */
export const POLL_MS = 15_000;

/** What sets the suite up, from the admin command or in the service for the dashboard. */
export interface SuiteSetup {
  db: Db;
  credentials: CredentialStore;
  fetch?: typeof fetch;
  /** Where the running factory answers, or null when it does not. */
  serviceUrl(): Promise<string | null>;
  ranBy: string;
  actor: string;
  out(line: string): void;
  signal?: AbortSignal;
  cancelJobs?: SuiteDeps['cancelJobs'];
  cwd: string;
  pollMs?: number;
}

/** The suite cannot be set up: the message says what to do. */
export class SuiteSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SuiteSetupError';
  }
}

/**
 * The suite's dependencies, with the factory's own Azure DevOps credential and a work folder of
 * the suite's own, so the service's clones and workspaces are never touched; `dispose` removes
 * the folder. The admin command and the dashboard's runs are set up here alike. `sleep` ends
 * early when `signal` aborts.
 */
export async function setUpSuite(setup: SuiteSetup): Promise<{ deps: SuiteDeps; dispose(): void }> {
  const settings = new SettingsRepository(setup.db);
  const organizationUrl = await settings.getOrganizationUrl();
  if (!organizationUrl) {
    throw new SuiteSetupError('Set the organization URL first (factory set-organization <url>).');
  }
  const choice = await settings.getAdoCredentialChoice();
  const credentialStored = (await setup.credentials.get(ADO_CREDENTIAL_NAMES[choice])) !== null;
  const credential = adoCredentialFrom(setup.credentials, { choice: () => choice, tokens: new EntraTokens() });
  const client = new AdoClient({ organizationUrl, credential, ...(setup.fetch ? { fetch: setup.fetch } : {}) });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-reference-'));
  const workspaces = new WorkspaceManager({ workDir, remoteUrl: (project, repo) => adoRemoteUrl(organizationUrl, project, repo), authHeader: async () => gitAuthHeader(await credential()) });
  const deps: SuiteDeps = {
    db: setup.db,
    settings,
    jobs: new JobRepository(setup.db),
    state: new OperationalState(setup.db),
    audit: new AuditLog(setup.db),
    ado: adoForSuite(client, organizationUrl),
    git: workspaceGit(workspaces, `reference-${runIdAt(Date.now())}`, (await settings.getBrandName()) ?? undefined),
    organizationUrl,
    credential: choice,
    credentialStored,
    serviceUrl: setup.serviceUrl,
    fixture: readFixture(),
    factoryVersion: readFactoryVersion(),
    agentPackage: readAgentPackage(),
    ranBy: setup.ranBy,
    actor: setup.actor,
    out: setup.out,
    now: Date.now,
    sleep: (ms) => abortableSleep(ms, setup.signal),
    pollMs: setup.pollMs ?? POLL_MS,
    cwd: setup.cwd,
    ...(setup.signal ? { signal: setup.signal } : {}),
    ...(setup.cancelJobs ? { cancelJobs: setup.cancelJobs } : {}),
  };
  return { deps, dispose: () => fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) };
}

/** Waits `ms`, or until `signal` aborts, whichever is first. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}
