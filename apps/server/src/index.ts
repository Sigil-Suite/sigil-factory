// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ClaudeModels, scheduleModelRefresh } from './agent/claude-models.js';
import { sdkModelSource } from './agent/model-source.js';
import { buildApp } from './app.js';
import { defaultDashboardDir } from './dashboard.js';
import { Accounts } from './auth/accounts.js';
import { FirstRunSetup } from './auth/setup.js';
import { ConfigError, loadConfig } from './config.js';
import { loadMasterKey, MasterKeyError } from './credentials/master-key.js';
import { ReaderAccessMonitor } from './credentials/reader-check.js';
import { CredentialStore } from './credentials/store.js';
import { AuditIntegrity } from './audit/integrity.js';
import { scheduleAuditExport } from './audit/schedule.js';
import { openDatabase } from './db/client.js';
import { OperationalState } from './db/operational-state.js';
import { SettingsRepository } from './db/settings.js';
import { SlackStore } from './db/slack.js';
import { FactoryHost, SHUTDOWN_DEADLINE_MS, startFactory } from './factory.js';
import { retryWhileWaiting, startReporter } from './factory-waiting.js';
import { createLogger } from './logger.js';
import { Notifier } from './notify/notifier.js';
import { SlackConnection } from './notify/slack-connection.js';
import { SlackPresses } from './notify/slack-presses.js';
import { RetentionRunner } from './retention/runner.js';
import { scheduleRetention } from './retention/schedule.js';
import { removeOldWorkFolders } from './workspace/old-folders.js';
import { jobCgroupWords } from './workspace/job-cgroup.js';
import { setUpJobCgroup } from './workspace/job-cgroup-setup.js';
import { useJobCgroup } from './workspace/shell.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }

  const logger = createLogger(config.logLevel);
  // Before anything starts a process: where the unit delegates the service's cgroup to it, job processes get one of their own (bug 699).
  const jobCgroup = await setUpJobCgroup({ requested: config.jobCgroup === 'delegated' });
  useJobCgroup(jobCgroup.kind === 'set-up' ? jobCgroup.procs : null);
  const cgroupProblem = jobCgroup.kind === 'unavailable' || (jobCgroup.kind === 'set-up' && jobCgroup.problems.length > 0);
  logger[cgroupProblem ? 'warn' : 'info']({ jobCgroup }, jobCgroupWords(jobCgroup));
  const { db, close } = await openDatabase(config.databasePath);
  logger.info({ databasePath: config.databasePath }, 'database ready');
  // Before any job is claimed: older versions kept clones and workspaces in the data folder, where the agent must not work.
  await removeOldWorkFolders(config.dataDir, logger);

  // Jobs a crash or a kill left marked as running are dealt with when the factory starts: see `Worker.recoverInterrupted`.
  let masterKey;
  try {
    masterKey = loadMasterKey({ file: config.masterKeyFile, credentialsDirectory: process.env.CREDENTIALS_DIRECTORY });
  } catch (error) {
    if (error instanceof MasterKeyError) {
      logger.fatal(error.message);
      process.exit(1);
    }
    throw error;
  }
  const credentials = masterKey ? new CredentialStore(db, masterKey) : null;
  if (!credentials) {
    logger.warn('no master key is configured: the credential store is locked and nothing that needs a credential will run');
  }

  const report = startReporter(logger);
  const startNow = async () => {
    const result = await startFactory({ db, logger, workDir: config.workDir, agentDeniedPaths: config.agentDeniedPaths, agentSandbox: config.agentSandbox, credentials });
    report(result);
    return result;
  };
  const host = new FactoryHost(await startNow(), startNow);
  // A credential or setting stored with the admin command is not heard of here, so a waiting factory keeps trying.
  const waiting = retryWhileWaiting(host, (error) => logger.error({ err: error }, 'could not try to start the factory again'));

  const accounts = masterKey ? new Accounts(db, masterKey) : null;
  // With no account yet, the first one is created in the dashboard with this one-time code.
  const setup = accounts
    ? new FirstRunSetup(accounts, (setupCode) =>
        logger.warn({ setupCode }, `no dashboard account exists yet: open the dashboard and enter the setup code ${setupCode} to create the first one`),
      )
    : null;
  await setup?.begin();

  // The retention policy is the service's own job, not the factory's: it runs with or without an Azure DevOps token.
  const retention = new RetentionRunner({ db, workDir: config.workDir, logger });
  const retentionSchedule = scheduleRetention(retention, logger);

  // So is tamper evidence for the audit log: its hash chain is checked, and what is new is exported, a minute after start-up and then daily.
  const integrity = new AuditIntegrity({ db, logger });
  const auditSchedule = scheduleAuditExport(integrity);

  // And so is the list of models Claude offers the factory's credential: fetched shortly after start-up, then daily,
  // and whenever a Claude credential changes. Each refresh tests the credential with one short turn first.
  const models = new ClaudeModels({ db, credentials, source: sdkModelSource(), logger });
  const modelSchedule = scheduleModelRefresh(models, logger);

  // And so is the Socket Mode connection the Slack app's button presses arrive over: open while both of the app's tokens
  // are stored and a level posts to a Slack app channel; a press is acted on by the factory, when it is running.
  const slackStore = new SlackStore(db);
  let slack: SlackConnection | null = null;
  const presses = credentials
    ? new SlackPresses({
        credentials,
        slack: slackStore,
        chat: () => host.factory?.chat ?? null,
        poster: new Notifier({ credentials, settings: new SettingsRepository(db), state: new OperationalState(db), slack: slackStore, logger }),
        connectedApp: () => slack?.connectedApp ?? null,
        logger,
      })
    : null;
  slack = new SlackConnection({ credentials, slack: slackStore, onInteractive: (payload) => presses?.handle(payload), logger });
  await slack.start();

  // And so is the check of the reader credential discovery reads with: whether it can write, said in the log at start-up
  // (a warning when it can) and on the Credentials screen. It is never refused for it.
  const settingsForReader = new SettingsRepository(db);
  const reader = credentials ? new ReaderAccessMonitor({ store: credentials, organizationUrl: () => settingsForReader.getOrganizationUrl(), logger }) : undefined;
  void reader?.check('start-up').catch((error: unknown) => logger.warn({ err: error }, 'could not check the reader credential'));

  const app = buildApp({ db, logger, credentials, factory: host, accounts, setup, retention, integrity, models, slack, reader, dashboardDir: config.webDir ?? defaultDashboardDir(), folders: { platform: process.platform, service: config.agentSandbox } });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'shutting down; cancelling running jobs');
    // Everything stops at once, so that running jobs are cancelled straight away and can say so on
    // their work items; whatever has not finished by the deadline is cut short.
    slack?.stop();
    waiting.stop();
    const stopped = Promise.all([app.close(), retentionSchedule.stop(), auditSchedule.stop(), modelSchedule.stop(), host.stop()]).then(() => true);
    const deadline = new Promise<false>((resolve) => setTimeout(() => resolve(false), SHUTDOWN_DEADLINE_MS).unref());
    if (!(await Promise.race([stopped, deadline]))) {
      logger.warn({ deadlineMs: SHUTDOWN_DEADLINE_MS }, 'shutting down took too long; exiting anyway');
    }
    close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.host, port: config.port });
}

void main();
