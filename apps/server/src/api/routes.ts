// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FastifyInstance } from 'fastify';
import { ClaudeModels } from '../agent/claude-models.js';
import type { QueryFunction } from '../agent/runner.js';
import type { Accounts } from '../auth/accounts.js';
import { AuditIntegrity } from '../audit/integrity.js';
import type { CredentialStore } from '../credentials/store.js';
import { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import { SlackStore } from '../db/slack.js';
import { DEFAULT_TIMINGS, FactoryHost, type FactoryStart } from '../factory.js';
import type { MachineReading } from '../host/capacity.js';
import { currentCapacity } from '../host/machine.js';
import type { Logger } from '../logger.js';
import { RetentionRunner } from '../retention/runner.js';
import type { HoldoutHost } from '../stages/holdout.js';
import { registerAuditRoutes } from './audit.js';
import { registerBrandingRoutes } from './branding.js';
import { registerClaudeModelRoutes } from './claude-models.js';
import { registerCredentialRoutes } from './credentials.js';
import type { ReaderAccessMonitor } from '../credentials/reader-check.js';
import { registerFeatureRunRoutes } from './feature-runs.js';
import { registerJobRoutes } from './jobs.js';
import { registerNotificationRoutes } from './notifications.js';
import { registerOverviewRoutes } from './overview.js';
import { registerRecordRoutes } from './records.js';
import { registerReferenceRoutes } from './reference.js';
import { registerReferenceSuiteRoutes } from './reference-suite.js';
import { ReferenceSuiteRunner } from '../reference/runner.js';
import { registerRetentionRoutes } from './retention.js';
import { NO_SLACK_CONNECTION, type ApiContext, type SlackConnectionHandle } from './route-context.js';
import { registerSettingsRoutes, settingsView } from './settings.js';
import { registerUserRoutes } from './users.js';
import { registerWorkItemRoutes } from './work-items.js';

export interface ApiDependencies {
  db: Db;
  credentials: CredentialStore | null;
  /** The factory as it started, or the holder that can start it later. */
  factory?: FactoryStart | FactoryHost;
  /** Needed to ask for the password again before a credential is changed. */
  accounts?: Accounts | null;
  /** Replaceable for tests; used to test credentials. */
  fetch?: typeof fetch;
  /** Replaceable for tests; used to test a Claude subscription token. */
  query?: QueryFunction;
  /** Where dashboard actions are recorded. Defaults to the database's audit log. */
  audit?: AuditLog;
  now?: () => number;
  /** Applies the retention policy. Defaults to one over the same database that leaves workspaces on disk alone. */
  retention?: RetentionRunner;
  /** Checks and exports the audit log. The service shares one with its daily schedule; defaults to one over the same database. */
  integrity?: AuditIntegrity;
  /** How often the live stream of a job looks for new events, in milliseconds. */
  streamIntervalMs?: number;
  /**
   * The list of Claude models and its refresh. The service shares one with its daily refresh;
   * without one, the API makes its own over the same database, which has no way to ask Claude
   * and so keeps the stored list as it is.
   */
  models?: ClaudeModels;
  /** Reads what the machine has. Replaceable for tests; defaults to the machine the service runs on. */
  machine?: () => Promise<MachineReading>;
  /** The service's Socket Mode connection to Slack. Without one, Health says it is not set up, and a change of credentials opens nothing. */
  slack?: SlackConnectionHandle;
  /** The service's folders and its platform, which a repo's holdout folder is checked against when it is set. */
  folders?: HoldoutHost;
  /** Runs the reference suite from the Validation screen. Without one, the API makes its own, which the app stops when it closes. */
  referenceSuite?: ReferenceSuiteRunner;
  /** The check of the reader credential's access. The service shares the one that checks at start-up; without one, the credential routes make their own. */
  reader?: ReaderAccessMonitor;
}

/**
 * The dashboard's API, area by area: each area's routes are in a file of their own, and
 * share the repositories and helpers of one `ApiContext`. Every route here sits behind the
 * sign-in guard registered by `registerAuth`, which also sets `request.user`. The two
 * exceptions are the reads of the deployment's branding (`branding.ts`), which the sign-in
 * page needs.
 */
export function registerApi(app: FastifyInstance, deps: ApiDependencies): void {
  const settings = new SettingsRepository(deps.db);
  const now = deps.now ?? Date.now;
  const host = deps.factory instanceof FactoryHost ? deps.factory : new FactoryHost(deps.factory);
  const factoryState = () => ({ running: host.factory !== null, reason: host.current.started ? null : host.current.reason });
  const jobs = new JobRepository(deps.db);
  const api: ApiContext = {
    db: deps.db,
    credentials: deps.credentials,
    jobs,
    settings,
    state: new OperationalState(deps.db),
    audit: deps.audit ?? new AuditLog(deps.db, now),
    accounts: deps.accounts ?? null,
    integrity: deps.integrity ?? new AuditIntegrity({ db: deps.db, now, logger: app.log }),
    models: deps.models ?? new ClaudeModels({ db: deps.db, credentials: deps.credentials, now }),
    host,
    now,
    factoryState,
    snapshot: async () => ({
      ...factoryState(),
      // The limit as the worker reads it, which follows the Jobs at once setting; the setting itself while the factory is not running.
      concurrency: host.factory ? await host.factory.jobsAtOnce() : await settings.jobsAtOnce(),
      pollIntervalMs: host.factory?.timings.pollIntervalMs ?? DEFAULT_TIMINGS.pollIntervalMs,
      // The jobs that take a place: one that waits for its pull request's pipeline run takes none.
      busy: host.factory?.worker.busyCount ?? 0,
      lastPoll: host.factory?.poller.lastResult ?? null,
      lastDiscovery: host.factory?.discovery.lastResult ?? null,
    }),
    organizationUrl: async () => host.factory?.organizationUrl ?? (await settings.getOrganizationUrl()),
    settingsView: () => settingsView(api),
    // Read again on each request: a cgroup's limits can change, and the jobs measured do.
    capacity: () => currentCapacity({ jobs, now: now(), read: deps.machine }),
    slack: deps.slack ?? NO_SLACK_CONNECTION,
    folders: deps.folders ?? null,
  };
  const { accounts, audit, state } = api;
  // A change of a Slack token or channel may open or close the connection presses arrive over, at once.
  const slackChanged = () => void api.slack.refresh().catch((error: unknown) => app.log.warn({ err: error }, 'could not look at whether the Slack connection is wanted'));

  registerOverviewRoutes(app, api);
  registerJobRoutes(app, api, { streamIntervalMs: deps.streamIntervalMs });
  registerFeatureRunRoutes(app, api);
  registerWorkItemRoutes(app, api);
  registerRecordRoutes(app, api);
  registerSettingsRoutes(app, api);
  registerCredentialRoutes(app, { credentials: deps.credentials, accounts, settings, host, fetch: deps.fetch, query: deps.query, audit, models: api.models, slackChanged, reader: deps.reader });
  registerNotificationRoutes(app, { credentials: deps.credentials, accounts, settings, state, slack: new SlackStore(deps.db, now), audit, logger: app.log as unknown as Logger, fetch: deps.fetch, slackChanged });
  registerUserRoutes(app, { accounts, audit });
  registerBrandingRoutes(app, { settings, audit, settingsView: api.settingsView });
  registerRetentionRoutes(app, { accounts, settings, state, audit, retention: deps.retention ?? new RetentionRunner({ db: deps.db, now }) });
  registerAuditRoutes(app, api);
  registerReferenceRoutes(app, api);
  const referenceSuite =
    deps.referenceSuite ??
    new ReferenceSuiteRunner({
      db: deps.db,
      credentials: deps.credentials,
      factoryRunning: () => host.factory !== null,
      // A job of the run is cancelled as Cancel on the Jobs screen cancels it, and recorded the same way.
      cancelJob: async (id, user) => {
        if (host.factory) {
          await host.factory.actions.cancel(id, user);
          await audit.record({ actor: user, action: 'job.cancel', target: id });
        }
      },
      logger: app.log as unknown as Logger,
      now,
    });
  // A run under way when the service stops is cancelled, and cleans up as far as there is time.
  app.addHook('onClose', () => referenceSuite.stop());
  registerReferenceSuiteRoutes(app, api, referenceSuite);
  registerClaudeModelRoutes(app, api);
}
