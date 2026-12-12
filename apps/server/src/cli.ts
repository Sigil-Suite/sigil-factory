// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Accounts } from './auth/accounts.js';
import { isUserRole } from './auth/roles.js';
import { MIN_PASSWORD_LENGTH } from './auth/passwords.js';
import { terminalQr } from './auth/qr.js';
import { factorySetting, hasNoOverrides, isFactoryCommand, jobsAtOnceLines, modelsStatus, workFolderLine, need, overrideHelp, overrideSetting, setLimitHelp, simpleCommandsHelp, timeZoneSetting, timeZoneStatus, UsageError } from './cli-settings.js';
import { loadConfig } from './config.js';
import { credentials as credentialsTable, users as usersTable } from './db/schema.js';
import { eq } from 'drizzle-orm';
import {
  ADO_CREDENTIAL_TAKEN_UP,
  adoChoiceSaid,
  adoChoiceStatusLine,
  credentialStatusLine,
  keyFileModeProblem,
  parseAdoChoice,
  parseReaderCommand,
  parseServicePrincipalCommand,
  pemFileUnreadableSaid,
  pemPasteComplete,
  readerAccessSaid,
  readerStoredSaid,
  SET_READER_USAGE,
  SET_SERVICE_PRINCIPAL_USAGE,
  servicePrincipalStoredSaid,
  type ServicePrincipalCommand,
} from './cli-service-principal.js';
import { storableReader, type ReaderParts } from './credentials/reader.js';
import { checkReaderAccess } from './credentials/reader-check.js';
import { storableServicePrincipal, type ServicePrincipalParts } from './credentials/service-principal.js';
import { generateKey, keyFingerprint } from './credentials/crypto.js';
import { loadMasterKey, MasterKeyError } from './credentials/master-key.js';
import { checkRotation, rotateMasterKey } from './credentials/rotate-master-key.js';
import { checkReport, parseRotateArguments, refusalReport, ROTATE_USAGE, rotatedReport, serviceAnswers, serviceRunningMessage } from './credentials/rotation.js';
import { buildCommandsOf, buildOutputsOf, buildsOutput, cachePathLine, STAGES, tidyJobEnvironment, tidyWarmUp } from '@sigil-factory/shared';
import { AdoClient } from './ado/client.js';
import { adoCredentialFrom } from './ado/credential.js';
import { parsePlanTypeArgs } from './ado/plan-type.js';
import { createPlanType } from './ado/processes.js';
import { AdoPullRequests } from './ado/pull-requests.js';
import { AdoWorkItemGateway } from './ado/work-items.js';
import { ClaudeModels, type RefreshResult } from './agent/claude-models.js';
import { modelListReport } from './agent/model-list.js';
import { sdkModelSource, type ModelSource } from './agent/model-source.js';
import type { QueryFunction } from './agent/runner.js';
import { sandboxStatus, wslFromKernelRelease, type SandboxHost } from './agent/sandbox.js';
import { parseFactoryPatch, parseOverridesPatch } from './api/scoped-settings.js';
import { createSubscriptions, ensureWebhookSecret, WEBHOOK_PATH, WEBHOOK_SECRET_NAME } from './api/webhooks.js';
import { ADO_CREDENTIAL_NAMES, isClaudeChoice } from './credentials/choices.js';
import { CREDENTIAL_NAMES, CredentialStore } from './credentials/store.js';
import { isSlackToken, namedCredentialProblem, repeatedCopies } from './credentials/validate.js';

export { repeatedCopies };
import { BackupError, backupDatabase, openDatabase } from './db/client.js';
import { JobRepository } from './db/jobs.js';
import { OperationalState } from './db/operational-state.js';
import { SettingsRepository } from './db/settings.js';
import { WarmUpRepository } from './db/warm-ups.js';
import { holdoutFolderProblem, tidyHoldoutFolder } from './stages/holdout.js';
import type { MachineReading } from './host/capacity.js';
import { currentCapacity } from './host/machine.js';
import { messageOf } from './errors.js';
import { runDrainCommand } from './drain/command.js';
import { drainStatusLine } from './drain/decide.js';
import { runAuditCommand } from './audit/command.js';
import { AuditStore } from './audit/store.js';
import { runRetentionCommand } from './retention/command.js';
import { recordSource } from './records/azure-devops.js';
import { runExportRecordCommand } from './records/command.js';
import { runReferenceSuiteCommand } from './reference/command.js';
import { warmCachesStatus } from './warm-up/key.js';

/**
 * The admin command: sets up and looks after the factory from a terminal on the machine
 * it runs on, beside the dashboard's setup and settings screens. It reads and writes the
 * same database as the service; restart the service after changing the organization URL.
 */

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  /**
   * Reads a secret without echoing it and without it appearing in the command line. With
   * `multiline` it reads PEM text, line breaks and all, until a certificate and a private
   * key are both complete.
   */
  readSecret(prompt: string, options?: { multiline?: boolean }): Promise<string>;
  env: NodeJS.ProcessEnv;
  /** Replaceable for tests. */
  fetch?: typeof fetch;
  /** The operating system, for instructions that differ by platform. Replaceable for tests. */
  platform?: NodeJS.Platform;
  /** The folder a file is written to when only its name is given; the process's own without it. Replaceable for tests. */
  cwd?: string;
  /**
   * How to ask Claude which models the factory's credential may use (`source`), and to run the
   * credential's one-turn test first (`query`, the agent SDK's own without it). The command run
   * from a terminal asks through the agent SDK; without `source` the list is never refreshed.
   */
  claude?: { source: ModelSource; query?: QueryFunction };
  /** Reads what the machine has, for the recommendation of Jobs at once. Replaceable for tests; the machine the command runs on without it. */
  machine?: () => Promise<MachineReading>;
  /** The clock and the wait between two looks at the jobs while `drain` waits. Replaceable for tests; the real ones without them. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const USAGE = `Usage: factory <command>

Setup
  generate-master-key <file>          Create a master key file (refuses to overwrite)
  rotate-master-key <new-key-file> [--skip-unreadable]
                                      Make a new master key in a new file and seal every stored credential and
                                      authenticator secret with it. Stop the service first. All or nothing; it ends
                                      by saying what to do next. --skip-unreadable leaves what the current key
                                      cannot read as it is instead of refusing
  rotate-master-key --check           Report what a rotation would do, and change nothing
  set-organization <url>              For example https://dev.azure.com/my-org
  set-dashboard-url <url>             Where people open the dashboard, for links in work item comments; "none" clears it
  set-time-zone <zone|utc>            The factory's time zone, an IANA name such as America/New_York. Every day the
                                      factory counts begins at midnight there: today on the Jobs screen, the daily
                                      cost cap, the Queue's spend today and the days of Analytics. UTC until it is set
  create-webhooks [url]               Have Azure DevOps notify this server when a work item changes, in every
                                      enabled project. Uses the dashboard URL unless a public https URL is given
  disable-webhooks                    Stop accepting notifications (remove the subscriptions in Azure DevOps too)
  create-plan-type --base <Agile|Scrum|Basic|CMMI> [--name <process name>] [--yes]
                                      Make an inherited process from the base with the work item type Plan, which
                                      plans are written into, and its states Draft, Approved and Superseded. Needs an
                                      organization administrator's credential. Without --yes it shows what it would
                                      make and changes nothing; what is already there is left as it is. A project is
                                      then moved onto the process in the web UI
${simpleCommandsHelp()}
  allow-anyone <on|off>               Let a tag from anyone in the organization start a job (off by default)
${overrideHelp()}
  overrides <project> [repo]          Show what a project or repo overrides, and what is in force there
  pause                               Hold the queue: tags are still queued, but no new job starts
  resume                              Let queued jobs start again
  drain [--deadline <minutes>] [--reason <text>]
                                      Before a stop or an upgrade: no queued job starts, running jobs carry on, and
                                      at the deadline (30 minutes; 1 to 240) the service cancels what is still
                                      running. Waits, saying which jobs it waits for, and ends with exit code 0
                                      once none is running, or 1 if the deadline cancelled any. The factory does
                                      not stop by itself; its next start ends the drain
  drain --cancel                      Call the drain off: queued jobs start again
  set-model <stage> <model|default>   The model a stage runs on, for example: set-model review claude-sonnet-5-5
                                      Stages: ${STAGES.join(', ')}
  use-claude <auto|subscription|api-key>
                                      Which Claude credential jobs use; auto prefers the subscription token. The list
                                      of Claude models is fetched again with the credential then in use
  use-azure-devops <pat|service-principal>
                                      Which credential the factory signs in to Azure DevOps with (pat by default).
                                      It applies from the next request; no restart is needed
  set-service-principal <tenant-id> <client-id> secret [--expires YYYY-MM-DD]
                                      Store the app the factory can sign in as, with a client secret read from the
                                      terminal or standard input. --expires is the day the secret runs out, for warnings
  set-service-principal <tenant-id> <client-id> certificate [--key-file <path> --cert-file <path>]
                                      The same with a certificate: its PEM private key and PEM certificate, read from
                                      the two files or pasted at the prompt. Stored encrypted; the files may then go
  set-reader pat [--expires YYYY-MM-DD]
                                      Store the reader discovery reads with: a personal access token with Code
                                      (Read), Work Items (Read), Wiki (Read) and Build (Read), read from the terminal or
                                      standard input. Its access is checked, with a warning if it can write
  set-reader service-principal <tenant-id> <client-id> secret|certificate [...]
                                      The same as a service principal, with the options of set-service-principal.
                                      It replaces a reader token; delete-credential azure-devops-reader removes it
  set-credential <name>               Store a credential; the value is read from the terminal or standard input.
                                      Storing a Claude credential fetches the list of Claude models with it
  delete-credential <name>
  claude-models [--refresh]           Show the list of models Claude offers the factory's credential and when it was
                                      fetched. --refresh fetches it now: the credential is tested with one short
                                      request first, and the list is kept as it was if the test fails. At most once
                                      every 10 minutes; a change of the Claude credential fetches it at any time
  status                              Show what is configured
  backup <file>                       Copy the database to a new file; safe while the service runs

Who may sign in to the dashboard
  add-user <username> [role]          Asks for a password and prints the authenticator-app code once.
                                      The role is admin (the default), operator or viewer
  set-role <username> <role>          Change what an account may do
  reset-password <username>
  remove-user <username>

Who may trigger the factory from Azure DevOps
  allow-user <sign-in name>
  disallow-user <sign-in name>

Where the factory may work (everything starts switched off)
  add-repo <project> <repo>           Record a repo by hand; discovery normally does this
  enable-project <project>            disable-project <project>
  enable-repo <project> <repo>        disable-repo <project> <repo>
  set-verify <project> <repo> <command>...
                                      Commands that must pass before a change to the repo is
                                      published, for example "npm ci" "npm test"; none clears them
  set-setup <project> <repo> <command>...
                                      Commands run before the agent changes code, for example
                                      "npm ci"; none clears them
  set-holdout <project> <repo> <command>...
                                      Holdout commands, run after verification passes and before a
                                      push, with SIGIL_HOLDOUT_DIR set; none clears them (the holdout is off)
  set-holdout-folder <project> <repo> <folder|none>
                                      The folder on this machine that holds the repo's holdout suite,
                                      which no agent may read
  set-environment <project> <repo> <NAME=value>...
                                      Environment variables for the repo's jobs, given to the agent and
                                      to its commands, for example "RUSTUP_HOME=/opt/rust/rustup"; none
                                      clears them. Shown on the dashboard: no place for a credential
  set-warm-up <project> <repo> --run <command>... --key <file>... [--probe <command>] --path <path>...
              [--build <command>... --output <folder>...]
                                      The repo's warm-up: commands that fill a cache its jobs only read,
                                      the files it is keyed by, a probe whose output joins the key, and
                                      the cache's paths jobs get, each "read <path>" or "copy <path> to
                                      home|workspace"; optionally build commands, run after them, and
                                      the output folders they leave, copied into the workspace of each
                                      job that changes code. "set-warm-up <project> <repo> none" clears it

A work item says which repo it is for in its description, for example "Repo: My Repo",
or, on a bug, in its Repro Steps.

Spending limits (estimated at API rates; with a subscription they measure usage, not a bill)
${setLimitHelp()}

Retention (how long records are kept; everything is kept forever until a period is set)
  retention                           Show the periods and what the policy would remove right now
  set-retention <kind> <days|forever> How long to keep one kind: transcripts (at least 7 days), jobs (30),
                                      webhooks (7) or audit (90). The service applies the policy once a day
  purge                               Apply the policy now and say what was removed. It cannot be undone:
                                      export or back up first what you still need
  purge --check                       Say what purge would remove, and change nothing

Audit log tamper evidence (every entry carries a hash of the entry before it)
  verify-audit                        Check the hash chain, and the database against the export folder if one is
                                      set. Ends with exit code 1 if anything is wrong, and says at which entry
  verify-audit --against <folder>     Check against the export in another folder, such as a copy kept elsewhere.
                                      Only this catches a chain that was rewritten from end to end
  set-audit-export <folder|off>       Where the service writes new audit entries once a day; off by default. Use
                                      a folder on other storage than the database, or one that is copied off this
                                      machine. While it is set, retention removes only exported audit entries
  export-audit                        Export what is new now, without waiting for the daily run

The record of a change (every job, what its agent was told, its transcript and the audit entries about it)
  export-record --project <project> --work-item <id> [--out <file>]
  export-record --project <project> --pull-request <id> --repo <repo> [--out <file>]
                                      Write the record of a work item, or of a pull request the factory opened, as
                                      JSON, to <file> or under its own name here, and print its SHA-256. Refused if a
                                      stored credential's value is in it. The export is recorded in the audit log

The reference suite (a few work items with known good outcomes, run through the running factory)
  reference-suite --project <project> --repo <repo> --out <folder> [--timeout <minutes>] [--requirement-field <field>=<value>]... [--bug-field <field>=<value>]... [--keep] [--yes]
                                      Run every stage that needs no person's judgement on fresh work items in the
                                      project, in a repo kept for the suite alone (an empty one is seeded with the
                                      fixture), judge the outcomes, write the report to <folder> as Markdown and JSON,
                                      and print its SHA-256. A run in which every case passed records the validated
                                      versions. Without --yes it shows its plan and stops. --keep leaves the pull
                                      requests and work items open; --timeout is how long each case may take (60 minutes);
                                      --requirement-field and --bug-field set a field the process requires on the
                                      story or the bug it creates, by its reference name, once for each field

Credential names: ${Object.values(CREDENTIAL_NAMES).join(', ')}`;

/** Runs one admin command and returns the process exit code. */
export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const [command, ...args] = argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    io.out(USAGE);
    return command ? 0 : 1;
  }

  try {
    if (command === 'generate-master-key') {
      return generateMasterKey(need(args, 1, 'generate-master-key <file>')[0]!, io);
    }

    const config = loadConfig(io.env);
    const { db, close } = await openDatabase(config.databasePath);
    try {
      const settings = new SettingsRepository(db);
      const masterKey = () => {
        const key = loadMasterKey({ file: config.masterKeyFile, credentialsDirectory: io.env.CREDENTIALS_DIRECTORY });
        if (!key) {
          throw new UsageError('No master key is configured. Set SIGIL_FACTORY_MASTER_KEY_FILE to a key file (see generate-master-key).');
        }
        return key;
      };
      const credentials = () => new CredentialStore(db, masterKey());
      /** The list of Claude models, with the stored credentials when the master key can be read. */
      const claudeModels = (store: CredentialStore | null) => new ClaudeModels({ db, credentials: store, source: io.claude?.source, query: io.claude?.query, env: io.env });
      /**
       * Fetches the list again after the Claude credential jobs use may have changed, and says how that went. Not where
       * the command was given no way to ask Claude, or no master key can be read: the service fetches it when it next starts.
       */
      const refreshAfterChange = async (store?: CredentialStore) => {
        if (!io.claude) {
          return;
        }
        let readable = store;
        if (!readable) {
          try {
            const key = loadMasterKey({ file: config.masterKeyFile, credentialsDirectory: io.env.CREDENTIALS_DIRECTORY });
            readable = key ? new CredentialStore(db, key) : undefined;
          } catch (error) {
            if (!(error instanceof MasterKeyError)) {
              throw error;
            }
          }
        }
        if (readable) {
          io.out(refreshSaid(await claudeModels(readable).refresh('credential')));
        }
      };
      /** Checks a change to the whole factory with the route's parser, as the dashboard's are checked, and stores it by the same path. */
      const changeFactory = async (change: Record<string, unknown>) => {
        const parsed = parseFactoryPatch(change);
        if ('problem' in parsed) {
          throw new UsageError(parsed.problem);
        }
        await settings.setOverrides(null, parsed.patch);
      };

      /** The recommendation for Jobs at once, and a warning, after a change of it: the service reads the new number the next time it looks at the queue. */
      const saidOfJobsAtOnce = async (change: Record<string, unknown> | null) => {
        if (typeof change?.jobsAtOnce === 'number') {
          for (const line of jobsAtOnceLines(change.jobsAtOnce, await currentCapacity({ jobs: new JobRepository(db), now: Date.now(), read: io.machine }))) {
            io.out(line);
          }
        }
      };

      // Every command that changes one of the whole factory's settings. What each takes and says is in cli-settings.ts.
      if (isFactoryCommand(command)) {
        const asked = factorySetting(command, args, await settings.factoryValues(), await settings.dayZone());
        if (asked.change) {
          await changeFactory(asked.change);
        }
        io.out(asked.said);
        await saidOfJobsAtOnce(asked.change);
        return 0;
      }

      switch (command) {
        case 'status': {
          const factory = await settings.factoryValues();
          io.out(`Data folder:      ${config.dataDir}`);
          io.out(workFolderLine(config.workDir, sameFileSystem(config.dataDir, config.workDir)));
          io.out(`Organization URL: ${(await settings.getOrganizationUrl()) ?? '(not set)'}`);
          const hold = await new OperationalState(db).queueHold();
          io.out(`Queue:            ${hold.drain ? 'draining (no new job starts)' : hold.paused ? 'paused (no new job starts)' : 'running'}`);
          if (hold.drain) {
            io.out(drainStatusLine(hold.drain, await settings.dayZone(), (io.now ?? Date.now)()));
          }
          const [recommendation, ...warning] = jobsAtOnceLines(factory.jobsAtOnce, await currentCapacity({ jobs: new JobRepository(db), now: Date.now(), read: io.machine }));
          io.out(`Jobs at once:     ${factory.jobsAtOnce}. ${recommendation}`);
          for (const line of warning) {
            io.out(line);
          }
          io.out(`Plan approval:    ${factory.planApproval ? 'override on: factory:auto items wait for factory:implement too' : 'override off: factory:auto items run on; others wait for factory:implement'}`);
          io.out(`Automatic review: ${factory.autoReview ? 'on: a pull request is reviewed as soon as implement has opened or updated it' : 'off: a review starts when someone adds factory:review'}`);
          io.out(`Automatic address: ${factory.autoAddress ? 'on: a "Waiting for author" vote on a pull request the factory opened starts an address job' : 'off: review comments are addressed when someone adds factory:address'}`);
          io.out(`Automatic conflict fix: ${factory.autoFixConflicts ? 'on: a pull request the factory opened that conflicts with its target branch starts a fix job' : 'off: a conflict is tagged factory:conflict and fixed when someone adds factory:fix'}`);
          io.out(`Claude jobs use:  ${await settings.getClaudeChoice()}`);
          io.out(`Agent sandbox:    ${sandboxStatus(sandboxHost(io.platform ?? process.platform, io.env, factory.allowUnsandboxedAgents))}`);
          io.out(`Agent hosts:      ${factory.allowedHosts.length === 0 ? '(none: sandboxed commands reach no host)' : factory.allowedHosts.join(', ')}; projects and repos may set their own`);
          io.out(`Warm caches:      ${warmCachesStatus(await new WarmUpRepository(db).presentCaches(), factory.warmCachesGb)}`);
          const adoChoice = await settings.getAdoCredentialChoice();
          io.out(`Models:           ${modelsStatus(factory.models, factory.requireExactModels)}`);
          io.out(`Dashboard URL:    ${(await settings.getDashboardUrl()) ?? '(not set; work item comments carry no link to the job)'}`);
          const guidance = Object.keys(await settings.getFactoryGuidance());
          io.out(`Guidance:         ${guidance.length === 0 ? '(none written for every repository)' : `written for every repository (${guidance.join(', ')})`}; projects and repos may have their own, see General settings on the dashboard`);
          let key: Buffer | null = null;
          let locked = 'no master key is configured';
          try {
            key = loadMasterKey({ file: config.masterKeyFile, credentialsDirectory: io.env.CREDENTIALS_DIRECTORY });
          } catch (error) {
            if (!(error instanceof MasterKeyError)) {
              throw error;
            }
            // Status should still show everything else when the key file is missing or damaged.
            locked = error.message;
          }
          if (!key) {
            io.out(`Credentials:      (locked: ${locked})`);
          } else {
            // A fingerprint, never the key: it is what rotate-master-key reports and the audit log records.
            io.out(`Master key:       fingerprint ${keyFingerprint(key)}`);
            const stored = await new CredentialStore(db, key).list();
            io.out(adoChoiceStatusLine(adoChoice, stored.some((item) => item.name === ADO_CREDENTIAL_NAMES[adoChoice] && item.readable)));
            io.out(`Credentials:      ${stored.length === 0 ? '(none stored)' : ''}`);
            for (const item of stored) {
              io.out(credentialStatusLine(item));
            }
          }
          const money = (usd: number | null) => (usd === null ? 'none' : `$${usd.toFixed(2)}`);
          io.out(`Audit export:     ${(await new AuditStore(db).exportFolder()) ?? '(off: the audit log is not exported; see set-audit-export)'}`);
          io.out(`Cost limits:      per job ${money(factory.maxCostPerJobUsd)}, per day ${money(factory.dailyCostCapUsd)}`);
          io.out(`Time zone:        ${timeZoneStatus(await settings.getTimeZone())}`);
          const signIns = await db.select({ username: usersTable.username }).from(usersTable);
          io.out(`Dashboard users:  ${signIns.map((row) => row.username).sort().join(', ') || '(none: nobody can sign in)'}`);
          io.out(`Allowed users:    ${factory.allowAnyone ? 'anyone in the organization' : factory.allowedUsers.join(', ') || '(none: nobody can trigger the factory)'}`);
          const projects = await settings.listProjects();
          io.out(`Projects:         ${projects.length === 0 ? '(none known yet)' : ''}`);
          for (const project of projects) {
            io.out(`  ${onOff(project.enabled)} ${project.name}`);
            for (const repo of project.repos) {
              const verify = repo.verifyCommands.length > 0 ? `verify: ${repo.verifyCommands.join(' && ')}` : 'no verification commands';
              const setup = repo.setupCommands.length > 0 ? `, setup: ${repo.setupCommands.join(' && ')}` : '';
              const holdout = repo.holdoutCommands.length > 0 ? `, holdout: ${repo.holdoutCommands.join(' && ')} in ${repo.holdoutFolder ?? '(no folder set)'}` : '';
              const environment = repo.jobEnvironment.length > 0 ? `, environment: ${repo.jobEnvironment.map((line) => line.slice(0, line.indexOf('='))).join(', ')}` : '';
              const warmUp = repo.warmUp.commands.length > 0 ? `, warm-up: ${repo.warmUp.commands.join(' && ')}${buildsOutput(repo.warmUp) ? `, build: ${buildCommandsOf(repo.warmUp).join(' && ')} (keeps ${buildOutputsOf(repo.warmUp).join(', ')})` : ''}` : '';
              io.out(`    ${onOff(repo.enabled)} ${repo.name} (${verify}${setup}${holdout}${environment}${warmUp})`);
            }
          }
          return 0;
        }
        case 'set-organization': {
          const [url] = need(args, 1, 'set-organization <url>');
          await settings.setOrganizationUrl(url!);
          io.out(`Organization URL set to ${await settings.getOrganizationUrl()}. Restart the service to use it.`);
          return 0;
        }
        case 'create-webhooks': {
          const base = (args[0] ?? (await settings.getDashboardUrl()) ?? '').replace(/\/+$/, '');
          if (!base.startsWith('https://')) {
            throw new UsageError('Azure DevOps only sends notifications to a public https address. Give one (factory create-webhooks https://factory.example.com) or set the dashboard URL first.');
          }
          const organizationUrl = await settings.getOrganizationUrl();
          if (!organizationUrl) {
            throw new UsageError('Set the organization URL first (factory set-organization <url>).');
          }
          const projects = await settings.enabledProjects();
          if (projects.length === 0) {
            throw new UsageError('No project is switched on yet; switch one on first.');
          }
          const store = credentials();
          const client = new AdoClient({ organizationUrl, credential: adoCredentialFrom(store), fetch: io.fetch });
          const results = await createSubscriptions(client, projects, `${base}${WEBHOOK_PATH}`, await ensureWebhookSecret(store));
          for (const result of results) {
            io.out(`${result.project}: ${result.outcome}`);
          }
          io.out(`Azure DevOps will notify ${base}${WEBHOOK_PATH} when a work item changes. The service accepts notifications at once; no restart is needed.`);
          return 0;
        }
        case 'create-plan-type': {
          const asked = parsePlanTypeArgs(args);
          if (!asked.ok) {
            throw new UsageError(asked.problem);
          }
          const organizationUrl = await settings.getOrganizationUrl();
          if (!organizationUrl) {
            throw new UsageError('Set the organization URL first (factory set-organization <url>).');
          }
          // The factory's own credential, which must be an organization administrator's to change a process.
          const client = new AdoClient({ organizationUrl, credential: adoCredentialFrom(credentials(), { choice: () => settings.getAdoCredentialChoice() }), fetch: io.fetch });
          await createPlanType(client, asked.ask, (line) => io.out(line));
          return 0;
        }
        case 'disable-webhooks': {
          io.out(
            (await credentials().delete(WEBHOOK_SECRET_NAME))
              ? 'Notifications are no longer accepted. Remove the subscriptions under Project settings, Service hooks in Azure DevOps.'
              : 'Webhooks were not set up.',
          );
          return 0;
        }
        case 'backup': {
          const [file] = need(args, 1, 'backup <file>');
          try {
            const made = await backupDatabase(db, file!);
            io.out(`Backed up the database to ${made.file} (${Math.max(1, Math.round(made.bytes / 1024))} KB).`);
            io.out('It holds the stored credentials in encrypted form. Keep it apart from the master key: together they are enough to read them.');
          } catch (error) {
            if (error instanceof BackupError) {
              throw new UsageError(`${error.message}.`);
            }
            throw error;
          }
          return 0;
        }
        case 'rotate-master-key': {
          const asked = parseRotateArguments(args);
          if (!asked) {
            throw new UsageError(ROTATE_USAGE);
          }
          const currentKey = masterKey();
          // The service keeps the current key in memory and would go on sealing with it.
          const answering = await serviceAnswers(io.fetch ?? fetch, config.host, config.port);
          if (asked.check) {
            checkReport(await checkRotation(db, currentKey), answering).forEach((line) => io.out(line));
            return 0;
          }
          if (answering) {
            throw new UsageError(serviceRunningMessage(answering));
          }
          const result = await rotateMasterKey({ db, currentKey, newKeyFile: asked.newKeyFile, skipUnreadable: asked.skipUnreadable });
          if (result.outcome === 'refused') {
            refusalReport(result.unreadable).forEach((line) => io.err(line));
            return 1;
          }
          // The current key file is null when the key came from a systemd credential and not from a file.
          rotatedReport(result, { platform: io.platform ?? process.platform, currentKeyFile: config.masterKeyFile ?? null }).forEach((line) => io.out(line));
          return 0;
        }
        case 'override': {
          const [project, repo, setting, value] = need(args, 4, 'override <project> <repo|-> <setting> <value|inherit>');
          // The level and the change are read in cli-settings.ts; the value is checked by the same parser as the dashboard's.
          const asked = overrideSetting(project!, repo!, setting!, value!);
          if (asked.level === null) {
            await changeFactory(asked.change);
          } else {
            const parsed = parseOverridesPatch(asked.change, asked.level.repo ? 'repo' : 'project');
            if ('problem' in parsed) {
              throw new UsageError(parsed.problem);
            }
            await settings.setOverrides(asked.level, parsed.patch);
          }
          io.out(asked.said);
          await saidOfJobsAtOnce(asked.level === null ? asked.change : null);
          return 0;
        }
        case 'overrides': {
          // One argument for a project, two for a repo in it.
          const [project, repoName] = need(args, args.length === 2 ? 2 : 1, 'overrides <project> [repo]');
          const repo = repoName ?? null;
          const overrides = await settings.getOverrides({ project: project!, repo });
          const effective = await settings.effective({ project: project!, repo });
          io.out(hasNoOverrides(overrides) ? 'Nothing is overridden here; every setting is inherited.' : `Overridden here:\n${JSON.stringify(overrides, null, 2)}`);
          io.out(`In force:\n${JSON.stringify(effective, null, 2)}`);
          return 0;
        }
        case 'pause':
        case 'resume': {
          await new OperationalState(db).setQueuePaused(command === 'pause');
          io.out(command === 'pause' ? 'The queue is paused. Running jobs carry on; queued jobs wait until you run: factory resume' : 'The queue is running again.');
          return 0;
        }
        case 'drain':
          return await runDrainCommand(args, { db, out: (line) => io.out(line), now: io.now, sleep: io.sleep });
        case 'use-claude': {
          const [choice] = need(args, 1, 'use-claude <auto|subscription|api-key>');
          if (!isClaudeChoice(choice)) {
            throw new UsageError('Usage: factory use-claude <auto|subscription|api-key>');
          }
          await settings.setClaudeChoice(choice);
          io.out(
            choice === 'auto'
              ? 'Jobs use the Claude subscription token when one is stored, and the API key otherwise.'
              : `Jobs use only the Claude ${choice === 'subscription' ? 'subscription token' : 'API key'} from the next job on.`,
          );
          await refreshAfterChange();
          return 0;
        }
        case 'use-azure-devops': {
          const choice = parseAdoChoice(args);
          await settings.setAdoCredentialChoice(choice);
          // Whether the chosen credential is stored is told from its row alone, so the master key is not needed to switch.
          const [row] = await db.select({ name: credentialsTable.name }).from(credentialsTable).where(eq(credentialsTable.name, ADO_CREDENTIAL_NAMES[choice]));
          io.out(adoChoiceSaid(choice, row !== undefined));
          return 0;
        }
        case 'set-service-principal': {
          const asked = parseServicePrincipalCommand(args);
          const store = credentials();
          const parts = await servicePrincipalParts(asked, io);
          const storable = storableServicePrincipal(parts, Date.now());
          if ('problem' in storable) {
            throw new UsageError(`${storable.problem} Nothing was stored.`);
          }
          const info = await store.set(CREDENTIAL_NAMES.azureDevOpsServicePrincipal, storable.value, { hint: storable.hint, details: storable.details, expiresAt: storable.expiresAt });
          io.out(servicePrincipalStoredSaid(info, await settings.getAdoCredentialChoice()));
          return 0;
        }
        case 'set-reader': {
          const asked = parseReaderCommand(args);
          const store = credentials();
          const parts: ReaderParts =
            asked.kind === 'pat'
              ? { kind: 'pat', token: await io.readSecret('Reader personal access token (Code: Read and Work Items: Read only): '), expiresAt: asked.expiresAt }
              : { kind: 'service-principal', ...(await servicePrincipalParts(asked, io)) };
          const storable = storableReader(parts, Date.now());
          if ('problem' in storable) {
            throw new UsageError(`${storable.problem} Nothing was stored.`);
          }
          const info = await store.set(CREDENTIAL_NAMES.azureDevOpsReader, storable.value, { hint: storable.hint, details: storable.details, expiresAt: storable.expiresAt });
          io.out(readerStoredSaid(info));
          // Checked as the service checks it when it is stored: a reader that can write is kept, with a warning.
          io.out(readerAccessSaid(await checkReaderAccess({ store, organizationUrl: () => settings.getOrganizationUrl(), fetch: io.fetch })));
          return 0;
        }
        case 'set-dashboard-url': {
          const [url] = need(args, 1, 'set-dashboard-url <url>');
          try {
            await settings.setDashboardUrl(url === 'none' ? null : url!);
          } catch (error) {
            throw new UsageError((error as Error).message);
          }
          const stored = await settings.getDashboardUrl();
          io.out(stored ? `Work item comments will link to jobs at ${stored}.` : 'Work item comments will carry no link to the job.');
          return 0;
        }
        case 'set-time-zone': {
          const asked = timeZoneSetting(args);
          await settings.setTimeZone(asked.zone);
          io.out(asked.said);
          return 0;
        }
        case 'set-credential': {
          const [name] = need(args, 1, 'set-credential <name>');
          requireCredentialName(name!);
          if (name === CREDENTIAL_NAMES.azureDevOpsServicePrincipal) {
            throw new UsageError(`The service principal has several parts. Store it with:\n${SET_SERVICE_PRINCIPAL_USAGE}`);
          }
          if (name === CREDENTIAL_NAMES.azureDevOpsReader) {
            throw new UsageError(`The reader is a token or a service principal, stored with its kind. Store it with:\n${SET_READER_USAGE}`);
          }
          const store = credentials();
          const value = (await io.readSecret(`Value for ${name}: `)).trim();
          if (!value) {
            throw new UsageError('No value was entered; nothing was stored.');
          }
          const copies = repeatedCopies(value);
          if (copies > 1) {
            throw new UsageError(
              `The value is the same ${value.length / copies} characters repeated ${copies} times, which usually means it was pasted more than once. Nothing was stored; run the command again and paste once.`,
            );
          }
          // The Slack app's tokens have a form of their own, checked as the Credentials screen checks them.
          const problem = isSlackToken(name!) ? namedCredentialProblem(name!, value) : null;
          if (problem) {
            throw new UsageError(`${problem} Nothing was stored.`);
          }
          await store.set(name!, value);
          // The Azure DevOps credential the factory is set to use starts a factory that was waiting for it, without a restart (story 712).
          const takenUp = name === ADO_CREDENTIAL_NAMES[await settings.getAdoCredentialChoice()] ? ` ${ADO_CREDENTIAL_TAKEN_UP}` : '';
          io.out(`Stored ${name} (${value.length} characters).${takenUp}`);
          if (isClaudeCredential(name!)) {
            await refreshAfterChange(store);
          }
          return 0;
        }
        case 'delete-credential': {
          const [name] = need(args, 1, 'delete-credential <name>');
          requireCredentialName(name!);
          const store = credentials();
          const deleted = await store.delete(name!);
          io.out(deleted ? `Deleted ${name}.` : `${name} was not stored.`);
          if (deleted && isClaudeCredential(name!)) {
            await refreshAfterChange(store);
          }
          return 0;
        }
        case 'claude-models': {
          if (args.length > 1 || (args.length === 1 && args[0] !== '--refresh')) {
            throw new UsageError('Usage: factory claude-models [--refresh]');
          }
          let fetched = true;
          if (args[0] === '--refresh') {
            const result = await claudeModels(credentials()).refresh('asked');
            if (!result.ran) {
              throw new UsageError(result.why);
            }
            io.out(refreshSaid(result));
            fetched = result.record.outcome === 'fetched';
          }
          const models = claudeModels(null);
          modelListReport(await models.stored(), await models.lastRefresh()).forEach((line) => io.out(line));
          // A refresh that did not fetch the list ends with exit code 1, after the list that was kept.
          return fetched ? 0 : 1;
        }
        case 'add-repo': {
          const [project, repo] = need(args, 2, 'add-repo <project> <repo>');
          await settings.addRepo(project!, repo!);
          io.out(`Recorded ${repo} in ${project}. It is switched off until you enable it.`);
          return 0;
        }
        case 'enable-project':
        case 'disable-project': {
          const [project] = need(args, 1, `${command} <project>`);
          await settings.setProjectEnabled(project!, command === 'enable-project');
          io.out(`${project} is now ${command === 'enable-project' ? 'on' : 'off'}.`);
          return 0;
        }
        case 'enable-repo':
        case 'disable-repo': {
          const [project, repo] = need(args, 2, `${command} <project> <repo>`);
          await settings.setRepoEnabled(project!, repo!, command === 'enable-repo');
          io.out(`${repo} in ${project} is now ${command === 'enable-repo' ? 'on' : 'off'}.`);
          return 0;
        }
        case 'set-setup': {
          const [project, repo, ...commands] = args;
          if (!project?.trim() || !repo?.trim()) {
            throw new UsageError('Usage: factory set-setup <project> <repo> <command>...');
          }
          await settings.setSetupCommands(project, repo, commands);
          const stored = await settings.getSetupCommands(project, repo);
          io.out(
            stored.length > 0
              ? `Before the agent changes code in ${repo}, the factory runs, in order: ${stored.map((entry) => `"${entry}"`).join(', ')}.`
              : `${repo} has no setup commands now.`,
          );
          return 0;
        }
        case 'set-holdout': {
          const [project, repo, ...commands] = args;
          if (!project?.trim() || !repo?.trim()) {
            throw new UsageError('Usage: factory set-holdout <project> <repo> <command>...');
          }
          await settings.setHoldoutCommands(project, repo, commands);
          const holdout = await settings.getHoldout(project, repo);
          io.out(
            holdout.commands.length === 0
              ? `${repo} has no holdout commands now; its holdout is off.`
              : `Before a change to ${repo} is pushed, after its verification passes, the factory runs, in order: ${holdout.commands.map((entry) => `"${entry}"`).join(', ')}.${holdout.folder === null ? ' Set its holdout folder with set-holdout-folder: until then its jobs that change code are refused.' : ''}`,
          );
          return 0;
        }
        case 'set-environment': {
          const [project, repo, ...lines] = args;
          if (!project?.trim() || !repo?.trim()) {
            throw new UsageError('Usage: factory set-environment <project> <repo> <NAME=value>...');
          }
          const tidied = tidyJobEnvironment(lines);
          if (tidied.problems.length > 0) {
            throw new UsageError(tidied.problems.join(' '));
          }
          await settings.setJobEnvironment(project, repo, tidied.lines);
          io.out(
            tidied.lines.length > 0
              ? `The agent and the commands of every job in ${repo} are given: ${tidied.lines.map((line) => `"${line}"`).join(', ')}.`
              : `${repo} gives its jobs no variables of its own now.`,
          );
          return 0;
        }
        case 'set-warm-up': {
          const usage = 'Usage: factory set-warm-up <project> <repo> --run <command>... --key <file>... [--probe <command>] --path <path>... [--build <command>... --output <folder>...], or none';
          const [project, repo, ...rest] = args;
          if (!project?.trim() || !repo?.trim() || rest.length === 0) {
            throw new UsageError(usage);
          }
          const given = { commands: [] as string[], keyFiles: [] as string[], probe: null as string | null, paths: [] as string[], build: [] as string[], outputs: [] as string[] };
          if (!(rest.length === 1 && rest[0]!.toLowerCase() === 'none')) {
            for (let index = 0; index < rest.length; index += 2) {
              const [flag, value] = [rest[index], rest[index + 1]];
              if (value === undefined) {
                throw new UsageError(usage);
              }
              if (flag === '--run') {
                given.commands.push(value);
              } else if (flag === '--key') {
                given.keyFiles.push(value);
              } else if (flag === '--path') {
                given.paths.push(value);
              } else if (flag === '--build') {
                given.build.push(value);
              } else if (flag === '--output') {
                given.outputs.push(value);
              } else if (flag === '--probe' && given.probe === null) {
                given.probe = value;
              } else {
                throw new UsageError(usage);
              }
            }
            if (given.commands.length === 0) {
              throw new UsageError(usage);
            }
          }
          const tidied = tidyWarmUp(given);
          if (tidied.problems.length > 0) {
            throw new UsageError(tidied.problems.join(' '));
          }
          await settings.setWarmUp(project, repo, tidied.value);
          const { value } = tidied;
          io.out(
            value.commands.length === 0
              ? `${repo} has no warm-up now.`
              : `The factory fills a cache for ${repo} with ${value.commands.map((command) => `"${command}"`).join(', ')}, keyed by ${value.keyFiles.join(', ')}${value.probe ? ` and the output of "${value.probe}"` : ''}. Its jobs get: ${value.paths.map(cachePathLine).join(', ')}.${
                  buildsOutput(value)
                    ? ` It then builds with ${buildCommandsOf(value).map((command) => `"${command}"`).join(', ')}, running the default branch's build scripts, and keeps ${buildOutputsOf(value).join(', ')} for the workspace of each job that changes code.`
                    : ''
                }`,
          );
          return 0;
        }
        case 'set-holdout-folder': {
          const [project, repo, given] = need(args, 3, 'set-holdout-folder <project> <repo> <folder|none>');
          const host = { platform: io.platform ?? process.platform, service: config.agentSandbox };
          const folder = given!.trim().toLowerCase() === 'none' ? null : given!;
          const problem = folder === null ? null : holdoutFolderProblem(folder, host);
          if (problem) {
            throw new UsageError(problem);
          }
          await settings.setHoldoutFolder(project!, repo!, folder === null ? null : tidyHoldoutFolder(folder, host.platform));
          const holdout = await settings.getHoldout(project!, repo!);
          io.out(
            holdout.folder === null
              ? `${repo} has no holdout folder now.${holdout.commands.length > 0 ? ' Its jobs that change code are refused until one is set, or its holdout commands are cleared.' : ''}`
              : `The holdout suite of ${repo} is in ${holdout.folder}: no agent may read it, and its holdout commands are given it as SIGIL_HOLDOUT_DIR.`,
          );
          return 0;
        }
        case 'set-verify': {
          const [project, repo, ...commands] = args;
          if (!project?.trim() || !repo?.trim()) {
            throw new UsageError('Usage: factory set-verify <project> <repo> <command>...');
          }
          await settings.setVerifyCommands(project, repo, commands);
          const stored = await settings.getVerifyCommands(project, repo);
          io.out(
            stored.length > 0
              ? `Changes to ${repo} are published only after these pass, in order: ${stored.map((entry) => `"${entry}"`).join(', ')}.`
              : `${repo} has no verification commands now; the factory will not check changes itself.`,
          );
          return 0;
        }
        case 'set-role': {
          const [username, role] = need(args, 2, 'set-role <username> <admin|operator|viewer>');
          if (!isUserRole(role)) {
            throw new UsageError('The role is admin, operator or viewer.');
          }
          await new Accounts(db, masterKey()).setRole(username!, role);
          io.out(`${username!.trim().toLowerCase()} is now ${role === 'admin' ? 'an administrator' : role === 'operator' ? 'an operator' : 'a viewer'}.`);
          return 0;
        }
        case 'add-user':
        case 'reset-password': {
          const [username] = need(args, 1, `${command} <username>`);
          const role = command === 'add-user' ? (args[1] ?? 'admin') : 'admin';
          if (!isUserRole(role)) {
            throw new UsageError('The role is admin, operator or viewer.');
          }
          const accounts = new Accounts(db, masterKey());
          const password = (await io.readSecret(`Password for ${username} (at least ${MIN_PASSWORD_LENGTH} characters): `)).replace(/\r?\n$/, '');
          const again = (await io.readSecret('The same password again: ')).replace(/\r?\n$/, '');
          if (password !== again) {
            throw new UsageError('The two passwords were not the same; nothing was changed.');
          }
          if (command === 'reset-password') {
            await accounts.setPassword(username!, password);
            io.out(`Password changed for ${username!.trim().toLowerCase()}. They are signed out everywhere.`);
            return 0;
          }
          const created = await accounts.create(username!, password, role);
          io.out(`Created the user ${created.username} as ${role === 'admin' ? 'an administrator' : role === 'operator' ? 'an operator' : 'a viewer'}.`);
          io.out('Add this account to an authenticator app now by scanning this code; it is not shown again:');
          io.out('');
          for (const line of terminalQr(created.otpauthUrl)) {
            io.out(`  ${line}`);
          }
          io.out('');
          io.out('If the app cannot read it, enter the secret by hand instead:');
          io.out(`  Secret: ${created.totpSecret}`);
          io.out(`  Or as a link: ${created.otpauthUrl}`);
          io.out('Signing in needs the username, the password and a current six-digit code from the app.');
          return 0;
        }
        case 'remove-user': {
          const [username] = need(args, 1, 'remove-user <username>');
          const removed = await new Accounts(db, masterKey()).remove(username!);
          io.out(removed ? `Removed ${username}. They are signed out everywhere.` : `There is no user ${username}.`);
          return 0;
        }
        case 'retention':
        case 'set-retention':
        case 'purge':
          await runRetentionCommand(command, args, { db, workDir: config.workDir, out: (line) => io.out(line) });
          return 0;
        case 'verify-audit':
        case 'set-audit-export':
        case 'export-audit':
          return await runAuditCommand(command, args, { db, out: (line) => io.out(line) });
        case 'export-record': {
          // The stored credentials are read to check the record for them; without a key, any that are stored cannot be checked.
          const key = loadMasterKey({ file: config.masterKeyFile, credentialsDirectory: io.env.CREDENTIALS_DIRECTORY });
          const store = key ? new CredentialStore(db, key) : null;
          // The plans' history and the pull requests' reviewers are read from Azure DevOps with the factory's own credential.
          const organizationUrl = await settings.getOrganizationUrl();
          const azureDevOps = !store
            ? { unavailable: 'no master key is configured, so no Azure DevOps credential could be read' }
            : !organizationUrl
              ? { unavailable: 'no organization URL is set' }
              : (() => {
                  const client = new AdoClient({ organizationUrl, credential: adoCredentialFrom(store, { choice: () => settings.getAdoCredentialChoice() }), fetch: io.fetch });
                  return { gateway: recordSource(new AdoWorkItemGateway(client), new AdoPullRequests(client, organizationUrl)), planType: async (project: string) => (await settings.effective({ project })).planWorkItemType };
                })();
          await runExportRecordCommand(args, { db, credentials: store, out: (line) => io.out(line), cwd: io.cwd, azureDevOps });
          return 0;
        }
        case 'reference-suite': {
          const key = loadMasterKey({ file: config.masterKeyFile, credentialsDirectory: io.env.CREDENTIALS_DIRECTORY });
          return await runReferenceSuiteCommand(args, { db, config, masterKey: key, env: io.env, out: (line) => io.out(line), fetch: io.fetch, cwd: io.cwd });
        }
        default:
          throw new UsageError(`Unknown command "${command}".\n\n${USAGE}`);
      }
    } finally {
      close();
    }
  } catch (error) {
    // Every failure, expected or not, is reported the same way: its message, and exit code 1.
    io.err(messageOf(error));
    return 1;
  }
}

function generateMasterKey(file: string, io: CliIo): number {
  const target = path.resolve(file);
  try {
    // `wx` fails if the file exists: an existing key must never be replaced by accident,
    // because every stored credential would become unreadable.
    fs.writeFileSync(target, `${generateKey().toString('base64')}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      io.err(`${target} already exists and was left alone.`);
      return 1;
    }
    throw error;
  }
  io.out(`Master key written to ${target}.`);
  io.out('Keep it out of the repository and backed up separately from the database: without it the stored credentials cannot be read.');
  io.out(`Point the service at it with SIGIL_FACTORY_MASTER_KEY_FILE=${target}`);
  return 0;
}

const isClaudeCredential = (name: string) => name === CREDENTIAL_NAMES.claudeSubscriptionToken || name === CREDENTIAL_NAMES.claudeApiKey;

/** What is said once the list of Claude models was asked for after a change: how the refresh ended, or why none was made. */
function refreshSaid(result: RefreshResult): string {
  return result.ran ? `Claude models: ${result.record.message}` : `The list of Claude models was not fetched: ${result.why}`;
}

function requireCredentialName(name: string): void {
  const known: string[] = Object.values(CREDENTIAL_NAMES);
  if (!known.includes(name)) {
    throw new UsageError(`Unknown credential "${name}". Known names: ${known.join(', ')}`);
  }
}

const onOff = (enabled: boolean) => (enabled ? '[on] ' : '[off]');

/**
 * What `status` needs to know of this machine to say whether the agent's sandbox can run on
 * it: on Linux, whether `bwrap`, `socat` and `rg` are on this command's PATH, and which WSL the
 * kernel says this is. The decision is `sandboxStatus`'s.
 */
/** Whether two folders are on one file system; null when either cannot be looked at. */
function sameFileSystem(a: string, b: string): boolean | null {
  try {
    return fs.statSync(a).dev === fs.statSync(b).dev;
  } catch {
    return null;
  }
}

function sandboxHost(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, allowUnsandboxed: boolean): SandboxHost {
  const onPath = (program: string) =>
    (env.PATH ?? '')
      .split(path.delimiter)
      .filter(Boolean)
      .some((folder) => {
        try {
          fs.accessSync(path.join(folder, program), fs.constants.X_OK);
          return true;
        } catch {
          return false;
        }
      });
  if (platform !== 'linux') {
    return { platform, wsl: null, bwrap: false, socat: false, ripgrep: false, allowUnsandboxed };
  }
  let release: string | null = null;
  try {
    release = fs.readFileSync('/proc/sys/kernel/osrelease', 'utf8');
  } catch {
    // Not a Linux kernel after all (a test of another platform's answer), or /proc is hidden.
  }
  return { platform, wsl: wslFromKernelRelease(release), bwrap: onPath('bwrap'), socat: onPath('socat'), ripgrep: onPath('rg'), allowUnsandboxed };
}

/** The command whose files are read, for what is said when one cannot be. */
type PemFiles = { tenantId: string; clientId: string; keyFile: string; certFile: string };

/** A service principal's parts as `set-service-principal` or `set-reader service-principal` asked for them: the secret through the hidden prompt, the certificate and key from their files or pasted there. */
async function servicePrincipalParts(asked: ServicePrincipalCommand, io: CliIo): Promise<ServicePrincipalParts> {
  const ids = { tenantId: asked.tenantId, clientId: asked.clientId };
  if (asked.method === 'secret') {
    const secret = await io.readSecret(`Client secret for ${asked.clientId} (its value, not its ID): `);
    return { ...ids, method: 'secret', secret, secretExpiresAt: asked.secretExpiresAt };
  }
  if (asked.keyFile !== null && asked.certFile !== null) {
    const files = { ...ids, keyFile: asked.keyFile, certFile: asked.certFile };
    const platform = io.platform ?? process.platform;
    return { ...ids, method: 'certificate', pem: `${readKeyFile(files, platform)}\n${readPemFile(asked.certFile, 'certificate', files, platform)}` };
  }
  return { ...ids, method: 'certificate', pem: await io.readSecret('Paste the certificate and its private key (PEM). Reading stops after both END lines: ', { multiline: true }) };
}

/** Reads a PEM file for `set-service-principal`. Its contents are never printed, not even in an error. */
function readPemFile(file: string, what: 'private key' | 'certificate', command: PemFiles, platform: NodeJS.Platform): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new UsageError(pemFileUnreadableSaid(what, file, (error as NodeJS.ErrnoException).code, command, platform));
  }
}

/** Reads the private key file, refusing one that other users of the machine can read. */
function readKeyFile(command: PemFiles, platform: NodeJS.Platform): string {
  const file = command.keyFile;
  let mode: number;
  try {
    mode = fs.statSync(file).mode;
  } catch {
    return readPemFile(file, 'private key', command, platform);
  }
  const problem = keyFileModeProblem(file, mode, platform);
  if (problem) {
    throw new UsageError(problem);
  }
  return readPemFile(file, 'private key', command, platform);
}

/**
 * All of what is piped to the command, as text: how a secret, or a certificate and its key
 * (`cat <key-file> <cert-file> | sudo sigil-factory set-service-principal …`), arrives when
 * standard input is not a terminal.
 */
export async function readPiped(input: AsyncIterable<string | Buffer>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Reads a secret from the terminal without echo, or from standard input when it is piped.
 * With `multiline`, a line break is kept as part of the value, and reading stops once a
 * whole certificate and private key have arrived (or at Ctrl+D).
 */
async function readSecretFromTerminal(prompt: string, options: { multiline?: boolean } = {}): Promise<string> {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) {
    return readPiped(stdin);
  }
  stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  try {
    return await new Promise<string>((resolve, reject) => {
      let value = '';
      const onData = (data: Buffer) => {
        for (const char of data.toString('utf8')) {
          if (options.multiline && (char === '\r' || char === '\n')) {
            value += '\n';
            if (pemPasteComplete(value)) {
              stdin.off('data', onData);
              resolve(value);
              return;
            }
            continue;
          }
          if (char === '\r' || char === '\n' || (options.multiline && char === '\u0004')) {
            stdin.off('data', onData);
            resolve(value);
            return;
          }
          if (char === '\u0003') {
            stdin.off('data', onData);
            reject(new UsageError('Cancelled.'));
            return;
          }
          // Show a star per character, so it is visible that typing or a paste arrived.
          if (char === '\u007f' || char === '\b') {
            if (value.length > 0) {
              value = value.slice(0, -1);
              stderr.write('\b \b');
            }
          } else if (char >= ' ') {
            value += char;
            stderr.write('*');
          }
        }
      };
      stdin.on('data', onData);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    stderr.write('\n');
  }
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  void runCli(process.argv.slice(2), {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    readSecret: readSecretFromTerminal,
    env: process.env,
    claude: { source: sdkModelSource() },
  }).then((code) => process.exit(code));
}
