// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { CredentialsView, CredentialTestResult, CredentialView, ReaderView } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { AdoClient, AdoHttpError, type AdoCredential } from '../ado/client.js';
import { AdoDirectory } from '../ado/directory.js';
import { EntraTokens } from '../ado/entra.js';
import { ADO_CREDENTIAL_CHOICES, CLAUDE_CHOICES } from '@sigil-factory/shared';
import { isAdoCredentialChoice, isClaudeChoice } from '../credentials/choices.js';
import { readServicePrincipal, servicePrincipalView } from '../credentials/service-principal.js';
import type { ClaudeModels } from '../agent/claude-models.js';
import { testClaudeCredential } from '../agent/probe.js';
import type { QueryFunction } from '../agent/runner.js';
import type { Accounts } from '../auth/accounts.js';
import type { AuditLog } from '../db/audit.js';
import { CREDENTIAL_NAMES, CredentialUnreadableError, type CredentialInfo, type CredentialStore } from '../credentials/store.js';
import { isSlackToken } from '../credentials/validate.js';
import { SlackApi, SlackApiError } from '../notify/slack-api.js';
import { afterPassword } from './route-context.js';
import { readerShown } from '../credentials/reader.js';
import { ReaderAccessMonitor } from '../credentials/reader-check.js';
import { parseCredential, parseReader, parseServicePrincipal } from './validation.js';
import { adoCredentialInUse, adoTestResult, readerTestResult } from './views.js';
import type { SettingsRepository } from '../db/settings.js';
import type { FactoryHost } from '../factory.js';

const KNOWN_NAMES = new Set<string>(Object.values(CREDENTIAL_NAMES));
const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=1';

export interface CredentialRouteDependencies {
  credentials: CredentialStore | null;
  accounts: Accounts | null;
  settings: SettingsRepository;
  host: FactoryHost;
  fetch?: typeof fetch;
  /** Replaceable for tests; used to test a subscription token. */
  query?: QueryFunction;
  audit?: AuditLog;
  /** The list of Claude models, refreshed whenever the Claude credential jobs use may have changed, and whose cheapest model a subscription token's test runs on. */
  models?: Pick<ClaudeModels, 'refresh' | 'stored'>;
  /** Told when a Slack token is stored or deleted, which may open or close the connection button presses arrive over. */
  slackChanged?: () => void;
  /** The check of the reader credential's access. The service shares the one that checks at start-up; without one, the routes make their own. */
  reader?: ReaderAccessMonitor;
}

const CLAUDE_NAMES = new Set<string>([CREDENTIAL_NAMES.claudeSubscriptionToken, CREDENTIAL_NAMES.claudeApiKey]);

/** What may be shown about each credential the factory uses. Never a value. */
export async function credentialViews(store: CredentialStore | null): Promise<CredentialView[]> {
  return credentialViewsOf(store ? await store.list() : []);
}

/** The view of every credential the factory uses, given what is stored. One that is not stored is listed as missing. */
export function credentialViewsOf(stored: CredentialInfo[]): CredentialView[] {
  return Object.values(CREDENTIAL_NAMES).map((name) => {
    const found = stored.find((entry) => entry.name === name);
    return {
      name,
      stored: found !== undefined,
      hint: found?.hint ?? '',
      readable: found?.readable ?? false,
      updatedAt: found?.updatedAt ?? null,
      expiresAt: found?.expiresAt ?? null,
    };
  });
}

/**
 * Routes for the credentials screen. A value can be stored, replaced, tested and
 * deleted, but never read back: no response, log line or error carries one. Storing
 * and deleting ask for the signed-in user's password again.
 */
export function registerCredentialRoutes(app: FastifyInstance, deps: CredentialRouteDependencies): void {
  const { credentials: store, accounts, settings, host } = deps;
  const fetcher = deps.fetch ?? fetch;
  /**
   * After a Claude credential is stored, replaced or deleted, or the choice between them changes,
   * the list of models is fetched again with the credential jobs now use, in the background, at
   * once: the 10 minutes between refreshes do not apply.
   */
  const claudeChanged = () => void deps.models?.refresh('credential').catch((error: unknown) => app.log.warn({ err: error }, 'could not refresh the list of Claude models'));
  const reader =
    deps.reader ?? (store ? new ReaderAccessMonitor({ store, organizationUrl: () => settings.getOrganizationUrl(), fetch: deps.fetch, logger: app.log }) : null);

  /** What may be shown of the stored reader, with the last check of its access; null when none is stored or it cannot be read. */
  const readerView = (stored: CredentialInfo[], organizationUrl: string | null): ReaderView | null => {
    const info = stored.find((entry) => entry.name === CREDENTIAL_NAMES.azureDevOpsReader && entry.readable);
    const shown = info ? readerShown(info.details) : null;
    return info && shown && reader ? { ...shown, access: reader.view(info, organizationUrl) } : null;
  };

  const view = async (): Promise<CredentialsView> => {
    const stored = store ? await store.list() : [];
    const list = credentialViewsOf(stored);
    const choice = await settings.getClaudeChoice();
    const azureDevOpsChoice = await settings.getAdoCredentialChoice();
    const usable = (name: string) => list.some((entry) => entry.name === name && entry.stored && entry.readable);
    const principal = stored.find((entry) => entry.name === CREDENTIAL_NAMES.azureDevOpsServicePrincipal && entry.readable);
    return {
      available: store !== null,
      organizationUrl: host.factory?.organizationUrl ?? (await settings.getOrganizationUrl()),
      credentials: list,
      claudeChoice: choice,
      claudeInUse:
        choice !== 'api-key' && usable(CREDENTIAL_NAMES.claudeSubscriptionToken)
          ? CREDENTIAL_NAMES.claudeSubscriptionToken
          : choice !== 'subscription' && usable(CREDENTIAL_NAMES.claudeApiKey)
            ? CREDENTIAL_NAMES.claudeApiKey
            : null,
      azureDevOpsChoice,
      azureDevOpsInUse: adoCredentialInUse(azureDevOpsChoice, list),
      servicePrincipal: principal ? servicePrincipalView(principal.details) : null,
      // The URL the check reads, so a check made before it was set, or with another, is made again.
      reader: readerView(stored, await settings.getOrganizationUrl()),
      factory: { running: host.factory !== null, reason: host.current.started ? null : host.current.reason },
    };
  };

  /** Answers the request itself when it may not go ahead; otherwise returns the store. */
  const guard = async (reply: FastifyReply, name: string, user: string, password: unknown, needPassword: boolean, sessionToken?: string): Promise<CredentialStore | null> => {
    if (!KNOWN_NAMES.has(name)) {
      void reply.code(404).send({ error: 'There is no such credential.' });
      return null;
    }
    if (!store || !accounts) {
      void reply.code(409).send({ error: 'The credential store is locked: the server has no master key.' });
      return null;
    }
    // The password is given with the request, or was given again in the last few minutes.
    const confirmed = typeof password === 'string' && password.length > 0 ? await accounts.confirmPassword(user, password) : await accounts.recentlyConfirmed(sessionToken);
    if (needPassword && !confirmed) {
      await deps.audit?.record({ actor: user, action: 'credential.refused', target: name });
      void reply.code(403).send({ error: 'Your password is not right, or the account is locked for a few minutes. Nothing was changed.' });
      return null;
    }
    return store;
  };

  app.get('/api/credentials', view);

  /** Chooses which Claude credential jobs use. It decides who pays, so it needs the password again. */
  app.post('/api/credentials/claude-choice', async (request, reply): Promise<CredentialsView | FastifyReply> => {
    const use = ((request.body ?? {}) as Record<string, unknown>).use;
    if (!isClaudeChoice(use)) {
      return reply.code(400).send({ error: `Choose one of: ${CLAUDE_CHOICES.join(', ')}.` });
    }
    return afterPassword(accounts, request, reply, async () => {
      // The choice and its audit entry are written together, or neither is.
      await settings.transaction(async (changing, tx) => {
        await changing.setClaudeChoice(use);
        await deps.audit?.record({ actor: request.user!, action: 'credential.claude-choice', target: use }, tx);
      });
      app.log.info({ user: request.user, use }, 'Claude credential choice changed from the dashboard');
      claudeChanged();
      return view();
    });
  });

  /**
   * Chooses which credential the factory signs in to Azure DevOps with. It decides whose
   * name Azure DevOps shows on everything the factory does, so it needs the password again.
   * It applies from the next request, and may be what the factory was waiting for to start.
   */
  app.post('/api/credentials/azure-devops-choice', async (request, reply): Promise<CredentialsView | FastifyReply> => {
    const use = ((request.body ?? {}) as Record<string, unknown>).use;
    if (!isAdoCredentialChoice(use)) {
      return reply.code(400).send({ error: `Choose one of: ${ADO_CREDENTIAL_CHOICES.join(', ')}.` });
    }
    return afterPassword(accounts, request, reply, async () => {
      await settings.transaction(async (changing, tx) => {
        await changing.setAdoCredentialChoice(use);
        await deps.audit?.record({ actor: request.user!, action: 'credential.azure-devops-choice', target: use }, tx);
      });
      app.log.info({ user: request.user, use }, 'Azure DevOps credential choice changed from the dashboard');
      if (!host.factory && store) {
        await host.ensureStarted();
      }
      return view();
    });
  });

  /**
   * Stores or replaces the service principal as one credential: its tenant and client IDs
   * with a client secret or a certificate. Like every credential, it needs the password
   * again, and nothing secret is logged, audited or answered.
   */
  app.post(`/api/credentials/${CREDENTIAL_NAMES.azureDevOpsServicePrincipal}`, async (request, reply): Promise<CredentialsView | FastifyReply> => {
    const name = CREDENTIAL_NAMES.azureDevOpsServicePrincipal;
    const body = (request.body ?? {}) as Record<string, unknown>;
    const target = await guard(reply, name, request.user!, body.password, true, request.sessionToken);
    if (!target) {
      return reply;
    }
    const parsed = parseServicePrincipal(body, Date.now());
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error });
    }
    const { value, hint, details, expiresAt } = parsed.value;
    await target.set(name, value, { hint, details, expiresAt });
    // The details are what may be shown: the tenant and client IDs, and a certificate's thumbprint.
    app.log.info({ user: request.user, credential: name, ...details }, 'service principal stored from the dashboard');
    await deps.audit?.record({ actor: request.user!, action: 'credential.store', target: name, detail: { ...details, expiresAt } });
    if (!host.factory) {
      await host.ensureStarted();
    }
    return view();
  });

  /**
   * Stores or replaces the reader credential, a personal access token or a service principal,
   * as one credential, so the one replaces the other. Like every credential it needs the
   * password again, and nothing secret is logged, audited or answered. Its access is checked
   * before the answer, which says what was found: a reader that can write is stored all the
   * same, with a warning.
   */
  app.post(`/api/credentials/${CREDENTIAL_NAMES.azureDevOpsReader}`, async (request, reply): Promise<CredentialsView | FastifyReply> => {
    const name = CREDENTIAL_NAMES.azureDevOpsReader;
    const body = (request.body ?? {}) as Record<string, unknown>;
    const target = await guard(reply, name, request.user!, body.password, true, request.sessionToken);
    if (!target) {
      return reply;
    }
    const parsed = parseReader(body, Date.now());
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error });
    }
    const { value, hint, details, expiresAt } = parsed.value;
    await target.set(name, value, { hint, details, expiresAt });
    // The details are what may be shown: the kind, and a service principal's IDs and thumbprint.
    app.log.info({ user: request.user, credential: name, ...details }, 'reader credential stored from the dashboard');
    await deps.audit?.record({ actor: request.user!, action: 'credential.store', target: name, detail: { ...details, expiresAt } });
    await reader?.check('stored');
    return view();
  });

  app.post('/api/credentials/:name', async (request, reply): Promise<CredentialsView | FastifyReply> => {
    const { name } = request.params as { name: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const target = await guard(reply, name, request.user!, body.password, true, request.sessionToken);
    if (!target) {
      return reply;
    }
    const parsed = parseCredential(body, name);
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error });
    }
    const { value, expiresAt } = parsed.value;
    await target.set(name, value, { expiresAt });
    app.log.info({ user: request.user, credential: name, length: value.length }, 'credential stored from the dashboard');
    await deps.audit?.record({ actor: request.user!, action: 'credential.store', target: name, detail: { expiresAt } });
    if (CLAUDE_NAMES.has(name)) {
      claudeChanged();
    }
    if (isSlackToken(name)) {
      deps.slackChanged?.();
    }
    // The first Azure DevOps token is what the factory was waiting for.
    if (!host.factory) {
      await host.ensureStarted();
    }
    return view();
  });

  app.post('/api/credentials/:name/delete', async (request, reply): Promise<CredentialsView | FastifyReply> => {
    const { name } = request.params as { name: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const target = await guard(reply, name, request.user!, body.password, true, request.sessionToken);
    if (!target) {
      return reply;
    }
    const deleted = await target.delete(name);
    app.log.info({ user: request.user, credential: name, deleted }, 'credential deleted from the dashboard');
    await deps.audit?.record({ actor: request.user!, action: 'credential.delete', target: name, detail: { deleted } });
    if (deleted && CLAUDE_NAMES.has(name)) {
      claudeChanged();
    }
    if (deleted && isSlackToken(name)) {
      deps.slackChanged?.();
    }
    return view();
  });

  app.post('/api/credentials/:name/test', async (request, reply): Promise<CredentialTestResult | FastifyReply> => {
    const { name } = request.params as { name: string };
    const target = await guard(reply, name, request.user!, undefined, false);
    if (!target) {
      return reply;
    }
    let value: string | null;
    try {
      value = await target.get(name);
    } catch (error) {
      if (error instanceof CredentialUnreadableError) {
        return { outcome: 'failed', message: 'It was stored with a different master key and cannot be read. Enter it again.' };
      }
      throw error;
    }
    if (!value) {
      return { outcome: 'failed', message: 'It is not stored.' };
    }

    // The reader is tested by checking its access again, which the Credentials screen then shows.
    if (name === CREDENTIAL_NAMES.azureDevOpsReader) {
      return readerTestResult((await reader?.check('asked')) ?? null);
    }

    if (name === CREDENTIAL_NAMES.azureDevOpsPat || name === CREDENTIAL_NAMES.azureDevOpsServicePrincipal) {
      const organizationUrl = await settings.getOrganizationUrl();
      if (!organizationUrl) {
        return { outcome: 'failed', message: 'No Azure DevOps organization URL is set, so there is nothing to test against.' };
      }
      const principal = name === CREDENTIAL_NAMES.azureDevOpsServicePrincipal;
      let credential: AdoCredential = { kind: 'pat', token: value };
      if (principal) {
        // A token of its own, never the factory's cached one, so the test asks Microsoft Entra now.
        try {
          credential = { kind: 'bearer', token: await new EntraTokens({ fetch: deps.fetch }).token(readServicePrincipal(value)) };
        } catch (error) {
          return { outcome: 'failed', message: error instanceof Error ? error.message : 'Microsoft Entra did not issue a token.' };
        }
      }
      const which = principal ? 'service-principal' : 'pat';
      try {
        const client = new AdoClient({ organizationUrl, credential: () => credential, fetch: deps.fetch });
        const projects = await new AdoDirectory(client).listProjects();
        return adoTestResult(which, organizationUrl, { projects: projects.length });
      } catch (error) {
        return adoTestResult(which, organizationUrl, { status: error instanceof AdoHttpError ? error.status : null });
      }
    }

    if (name === CREDENTIAL_NAMES.slackBotToken) {
      try {
        const who = await new SlackApi({ token: value, fetch: deps.fetch }).authTest();
        return { outcome: 'passed', message: `Slack accepted the bot token: it is ${who.user ? `the bot user "${who.user}"` : 'a bot'} in the workspace ${who.team || 'it was made in'}.` };
      } catch (error) {
        if (error instanceof SlackApiError) {
          return { outcome: 'failed', message: ['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive'].includes(error.code) ? `Slack refused the bot token (${error.code}).` : `${error.message}.` };
        }
        return { outcome: 'failed', message: 'Slack could not be reached.' };
      }
    }

    if (name === CREDENTIAL_NAMES.slackAppToken) {
      // Asking for a Socket Mode address is the one call an app-level token makes; the address is not connected to.
      try {
        await new SlackApi({ token: value, fetch: deps.fetch }).openConnection();
        return { outcome: 'passed', message: 'Slack accepted the app-level token: it can open the connection button presses arrive over.' };
      } catch (error) {
        if (error instanceof SlackApiError) {
          return {
            outcome: 'failed',
            message: ['invalid_auth', 'not_authed', 'token_revoked', 'not_allowed_token_type', 'missing_scope'].includes(error.code)
              ? `Slack refused the app-level token (${error.code}). It needs the scope connections:write, and Socket Mode on for the app.`
              : `${error.message}.`,
          };
        }
        return { outcome: 'failed', message: 'Slack could not be reached.' };
      }
    }

    if (name === CREDENTIAL_NAMES.claudeApiKey) {
      try {
        const response = await fetcher(ANTHROPIC_MODELS_URL, { headers: { 'x-api-key': value, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(15_000) });
        if (response.ok) {
          return { outcome: 'passed', message: 'Anthropic accepted the API key.' };
        }
        return {
          outcome: 'failed',
          message: response.status === 401 || response.status === 403 ? 'Anthropic refused the API key.' : `Anthropic answered ${response.status}.`,
        };
      } catch {
        return { outcome: 'failed', message: 'Anthropic could not be reached.' };
      }
    }

    // A subscription token has no free check, so run the agent for one short turn with it, on the cheapest model Claude last listed.
    const probe = await testClaudeCredential({ kind: 'subscription-token', value }, { models: (await deps.models?.stored())?.models ?? null, query: deps.query });
    return { outcome: probe.ok ? 'passed' : 'failed', message: probe.ok ? `${probe.message} The test used one short request from your subscription.` : probe.message };
  });
}
