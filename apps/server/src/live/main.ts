// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AdoClient } from '../ado/client.js';
import { ClaudeModels } from '../agent/claude-models.js';
import type { AdoCredentialChoice } from '@sigil-factory/shared';
import { adoCredentialFrom, gitAuthHeader } from '../ado/credential.js';
import { EntraTokens } from '../ado/entra.js';
import { AdoDiscovery, discoveryClients } from '../discovery/ado-discovery.js';
import { ADO_CREDENTIAL_NAMES } from '../credentials/choices.js';
import { readServicePrincipal } from '../credentials/service-principal.js';
import { ConfigError, loadConfig } from '../config.js';
import { loadMasterKey } from '../credentials/master-key.js';
import { CREDENTIAL_NAMES, CredentialStore } from '../credentials/store.js';
import { openDatabase } from '../db/client.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import { SlackStore } from '../db/slack.js';
import { createLogger } from '../logger.js';
import { Notifier } from '../notify/notifier.js';
import { adoRemoteUrl, WorkspaceManager } from '../workspace/workspaces.js';
import { readerCredentialFrom } from '../ado/reader-credential.js';
import { checkReaderAccess } from '../credentials/reader-check.js';
import { azureDevOpsChecks, readerChecks } from './azure-devops.js';
import { forRepo, readReferenceFeature, REFERENCE_FEATURE_FOLDER } from './reference-feature.js';
import { parseArguments, type Options } from './options.js';
import { exitCodeOf, formatPlan, formatReport, PlanError, planProblems, runChecks, type Check } from './runner.js';
import { chatChecks, claudeChecks } from './services.js';

/**
 * The live checks: the factory's own calls to Azure DevOps, Claude, Slack and Teams, run
 * against the real services with the credentials in the local credential store.
 *
 *   npm run test:live -- --project "Contoso Labs" --repo "Contoso Web"          shows the plan
 *   npm run test:live -- --project "Contoso Labs" --repo "Contoso Web" --yes    runs it
 *
 * Never part of a pull request build. See docs/testing.md.
 */

const USAGE = `Usage: npm run test:live -- --project <project> --repo <repo> [--only azure-devops|reader|claude|chat] [--ado-credential pat|service-principal] [--slack-dm <email>] [--yes]

Uses the same settings as the admin command: SIGIL_FACTORY_DATA_DIR and the master key.
The Azure DevOps checks sign in with the credential the factory is set to use, unless
--ado-credential names the other. The service principal's own checks run whenever one is stored,
and so do the reader credential's; --only reader runs the reader's alone.
--slack-dm names, by their email in Slack, the person the Slack app sends a direct message to,
deleted again at the end; without it that check is skipped.
Without --yes it only shows what it would do.`;

const SPEND =
  'the Claude checks make one one-turn request per stored credential, and one more each for the list of models (which itself spends no turn), two requests of at most three turns for the deny rules (one without them, as a control), and on Linux or macOS two of at most eight turns for the sandbox (one without it, as a control), and for the plugins two sessions of at most four turns (one without the plugin whose skill it must use, as a control) and one one-turn request (without the options that keep the hooks and MCP servers of a plugin off, as a control), and for the discovery tools one session of at most four turns, on the smallest model: a fraction of a cent each at API rates; and one session of at most two turns per stored credential for the thinking summaries, on the default model: about $0.006 each at API rates (with a subscription, each is a sliver of its usage). The Azure DevOps and chat checks cost nothing.';

/** The reference Feature the Feature run's checks file, read from its files beside this one, naming the repo the checks run in. */
function referenceFeatureFor(repo: string): ReturnType<typeof readReferenceFeature> {
  const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), REFERENCE_FEATURE_FOLDER);
  const files = Object.fromEntries(fs.readdirSync(folder).filter((file) => file.endsWith('.md')).map((file) => [file, fs.readFileSync(path.join(folder, file), 'utf8')]));
  const read = readReferenceFeature(files);
  return 'problems' in read ? read : { feature: forRepo(read.feature, repo) };
}

async function main(argv: string[]): Promise<number> {
  const options = parseArguments(argv);
  if ('problem' in options) {
    console.error(`${options.problem}\n\n${USAGE}`);
    return 2;
  }
  let config;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    console.error(error instanceof ConfigError ? error.message : String(error));
    return 2;
  }
  const masterKey = loadMasterKey({ file: config.masterKeyFile });
  if (!masterKey) {
    console.error('No master key is available, so the stored credentials cannot be read. Set SIGIL_FACTORY_MASTER_KEY_FILE as for the admin command.');
    return 2;
  }
  const handle = await openDatabase(config.databasePath);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-live-'));
  try {
    const store = new CredentialStore(handle.db, masterKey);
    const settings = new SettingsRepository(handle.db);
    const logger = createLogger('silent');
    const wants = (part: NonNullable<Options['only']>) => options.only === undefined || options.only === part;
    const checks: Check[] = [];

    let adoChoice: AdoCredentialChoice | null = null;
    if (wants('azure-devops') || options.only === 'reader') {
      const organizationUrl = await settings.getOrganizationUrl();
      // The credential the factory is set to use, unless the command names the other.
      const chosen = options.adoCredential ?? (await settings.getAdoCredentialChoice());
      adoChoice = chosen;
      if (!organizationUrl || !(await store.get(ADO_CREDENTIAL_NAMES[chosen]))) {
        console.error(
          `The Azure DevOps checks need the organization URL and ${chosen === 'pat' ? 'an Azure DevOps token' : 'the service principal'} to be stored. Name the other with --ado-credential, or use --only claude or --only chat to run the others.`,
        );
        return 2;
      }
      // One cache of Entra tokens for every client here, as in the factory.
      const tokens = new EntraTokens();
      const credential = adoCredentialFrom(store, { choice: () => chosen, tokens });
      const client = new AdoClient({ organizationUrl, credential });
      const workspaces = new WorkspaceManager({
        workDir,
        remoteUrl: (project, repo) => adoRemoteUrl(organizationUrl, project, repo),
        authHeader: async () => gitAuthHeader(await credential()),
      });
      const storedPrincipal = await store.get(CREDENTIAL_NAMES.azureDevOpsServicePrincipal);
      const principal = storedPrincipal ? readServicePrincipal(storedPrincipal) : null;
      const servicePrincipal = principal
        ? {
            tenantId: principal.tenantId,
            clientId: principal.clientId,
            token: () => tokens.token(principal),
            client: new AdoClient({ organizationUrl, credential: adoCredentialFrom(store, { choice: () => 'service-principal', tokens }) }),
          }
        : null;
      // Seconds since 2026, in base 36: short, and different for every run.
      const runId = Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 1000).toString(36);
      // The discovery checks read as the suite's own identity, whether a reader is stored or not; the reader's own checks read as the reader, as the factory signs it in.
      const discovery = new AdoDiscovery(discoveryClients(organizationUrl, credential));
      const readerSource = readerCredentialFrom(store, { tokens: new EntraTokens() });
      const asReader = async () => {
        const reader = await readerSource();
        if (!reader) {
          throw new Error('the reader credential is no longer stored');
        }
        return reader;
      };
      const reader = (await store.get(CREDENTIAL_NAMES.azureDevOpsReader))
        ? { discovery: new AdoDiscovery(discoveryClients(organizationUrl, asReader)), access: () => checkReaderAccess({ store, organizationUrl: async () => organizationUrl }) }
        : null;
      const target = { client, organizationUrl, project: options.project!, repo: options.repo!, workspaces, discovery, reader, authHeader: async () => gitAuthHeader(await credential()), runId, credential: chosen, servicePrincipal, referenceFeature: referenceFeatureFor(options.repo!) };
      checks.push(...(options.only === 'reader' ? readerChecks(target) : azureDevOpsChecks(target)));
    }
    if (wants('claude')) {
      // The credentials are tested on the cheapest model the factory last listed, as the factory tests them.
      checks.push(...claudeChecks(store, (await new ClaudeModels({ db: handle.db, credentials: null }).stored())?.models ?? null));
    }
    if (wants('chat')) {
      const slack = new SlackStore(handle.db);
      // The thread checks post through a notifier of their own, which keeps their threads in memory, never in the factory's database.
      checks.push(...chatChecks({ store, slack, directMessageTo: options.slackDm, notifier: new Notifier({ credentials: store, settings, state: new OperationalState(handle.db), slack, logger }), threadNotifier: (threads, threadLogger) => new Notifier({ credentials: store, settings, state: new OperationalState(handle.db), slack: threads, logger: threadLogger }) }));
    }

    // A plan whose order cannot work is refused before anything is shown or touched.
    const problems = planProblems(checks);
    if (problems.length > 0) {
      console.error(new PlanError(problems).message);
      return 2;
    }
    console.log(formatPlan(checks, SPEND));
    if (adoChoice) {
      console.log(`\nAzure DevOps target: project "${options.project}", repo "${options.repo}".`);
      console.log(
        `Signed in with: ${adoChoice === 'pat' ? 'the personal access token' : 'the service principal'} (${options.adoCredential ? 'named with --ado-credential' : 'the one the factory is set to use'}). Every check runs as whoever it belongs to.`,
      );
    }
    if (!options.yes) {
      console.log('\nNothing was done. Run again with --yes to go ahead.');
      return 0;
    }
    console.log('\nRunning:\n');
    const run = await runChecks(checks, { log: (line) => console.log(line) });
    console.log(`\n${formatReport(run)}`);
    return exitCodeOf(run);
  } finally {
    handle.close();
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

process.exitCode = await main(process.argv.slice(2));
