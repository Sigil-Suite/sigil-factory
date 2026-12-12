// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import type { ClaudeModels } from './agent/claude-models.js';
import type { QueryFunction } from './agent/runner.js';
import { registerApi } from './api/routes.js';
import type { MachineReading } from './host/capacity.js';
import { registerWebhooks } from './api/webhooks.js';
import type { Accounts } from './auth/accounts.js';
import { registerAuth } from './auth/http.js';
import type { FirstRunSetup } from './auth/setup.js';
import type { ReaderAccessMonitor } from './credentials/reader-check.js';
import type { CredentialStore } from './credentials/store.js';
import { registerDashboard } from './dashboard.js';
import type { AuditIntegrity } from './audit/integrity.js';
import { AuditLog } from './db/audit.js';
import type { Db } from './db/client.js';
import { FactoryHost, type FactoryStart } from './factory.js';
import { JobRepository } from './db/jobs.js';
import type { Logger } from './logger.js';
import type { SlackConnectionHandle } from './api/route-context.js';
import { RetentionRunner } from './retention/runner.js';
import type { ReferenceSuiteRunner } from './reference/runner.js';
import type { HoldoutHost } from './stages/holdout.js';

export interface AppDependencies {
  db: Db;
  logger: Logger;
  /** Null while no master key is available, which leaves stored credentials unreadable. */
  credentials?: CredentialStore | null;
  /** Whether the poller and worker were started, and if not, why. */
  factory?: FactoryStart | FactoryHost;
  /** Replaceable for tests. */
  fetch?: typeof fetch;
  query?: QueryFunction;
  /** Dashboard accounts. Null while no master key is available; then nobody can sign in. */
  accounts?: Accounts | null;
  /** First-run setup, which lets the first account be created from the dashboard. */
  setup?: FirstRunSetup | null;
  /** Applies the retention policy. The service shares one with its daily schedule; without one, the app makes its own, which leaves workspaces on disk alone. */
  retention?: RetentionRunner;
  /** Checks and exports the audit log. The service shares one with its daily schedule; without one, the API makes its own. */
  integrity?: AuditIntegrity;
  /** The list of Claude models and its refresh. The service shares one with its daily refresh; without one, the list cannot be refreshed. */
  models?: ClaudeModels;
  /** The Socket Mode connection the Slack app's button presses arrive over. The service shares its own; without one, Health says it is not set up. */
  slack?: SlackConnectionHandle;
  /** Folder holding the built dashboard. Nothing is served at the root without it. */
  dashboardDir?: string;
  /** The clock the API counts today and the days of Analytics by. Replaceable for tests. */
  now?: () => number;
  /** Reads what the machine has, for the recommendation of Jobs at once. Replaceable for tests. */
  machine?: () => Promise<MachineReading>;
  /** The service's folders and its platform, which a repo's holdout folder is checked against when it is set. Without them only its being an absolute path is checked. */
  folders?: HoldoutHost;
  /** Runs the reference suite from the Validation screen. Replaceable for tests; without one, the API makes its own. */
  referenceSuite?: ReferenceSuiteRunner;
  /** The check of the reader credential's access. The service shares the one it checks with at start-up; without one, the API makes its own. */
  reader?: ReaderAccessMonitor;
}

export function buildApp({ db, logger, credentials = null, factory, accounts = null, setup = null, retention, integrity, models, slack, dashboardDir, fetch, query, now, machine, folders, referenceSuite, reader }: AppDependencies): FastifyInstance {
  const app: FastifyInstance = Fastify({ loggerInstance: logger as FastifyBaseLogger });
  const jobs = new JobRepository(db);

  // Everything under /api needs a signed-in user; /healthz stays open for monitoring.
  const audit = new AuditLog(db);
  registerAuth(app, accounts, setup, audit);
  const host = factory instanceof FactoryHost ? factory : new FactoryHost(factory);
  registerApi(app, { db, credentials, factory: host, accounts, fetch, query, audit, integrity, retention: retention ?? new RetentionRunner({ db, logger }), models, slack, now, machine, folders, referenceSuite, reader });
  // Azure DevOps notifications carry their own secret instead of a session.
  registerWebhooks(app, { db, credentials, host });

  app.get('/healthz', async () => ({
    status: 'ok',
    queued: await jobs.countByStatus('queued'),
    running: await jobs.countByStatus('running'),
    credentialStore: credentials ? 'unlocked' : 'locked',
    factory: host.current.started
      ? { running: true, lastPoll: host.current.factory.poller.lastResult }
      : { running: false, reason: host.current.reason },
  }));

  if (dashboardDir && !registerDashboard(app, dashboardDir)) {
    logger.warn({ dashboardDir }, 'the dashboard has not been built, so only the API is served; run npm run build');
  }

  return app;
}
