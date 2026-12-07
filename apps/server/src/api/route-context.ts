// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { MachineCapacityView, SettingsView, SlackConnectionView } from '@sigil-factory/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ClaudeModels } from '../agent/claude-models.js';
import type { AuditIntegrity } from '../audit/integrity.js';
import type { Accounts } from '../auth/accounts.js';
import { passwordConfirmed } from '../auth/http.js';
import type { CredentialStore } from '../credentials/store.js';
import type { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import type { JobRepository } from '../db/jobs.js';
import type { OperationalState } from '../db/operational-state.js';
import type { SettingsRepository } from '../db/settings.js';
import type { FactoryHost } from '../factory.js';
import type { HoldoutHost } from '../stages/holdout.js';
import type { FactorySnapshot } from './views.js';

/**
 * What the dashboard's routes share: the repositories, the factory as it is now, and the
 * small steps many routes take the same way. `registerApi` makes one and hands it to each
 * area's routes.
 */
export interface ApiContext {
  db: Db;
  credentials: CredentialStore | null;
  jobs: JobRepository;
  settings: SettingsRepository;
  state: OperationalState;
  audit: AuditLog;
  /** Needed to ask for the password again before a sensitive change. Null while there is no master key. */
  accounts: Accounts | null;
  integrity: AuditIntegrity;
  /** The list of models Claude offers the factory's credential, and its refresh. */
  models: ClaudeModels;
  host: FactoryHost;
  now: () => number;
  /** Whether the factory is running, and why not while it is not. */
  factoryState(): { running: boolean; reason: string | null };
  /** The factory as the views need it, whether or not it is running. */
  snapshot(): Promise<FactorySnapshot>;
  /** The organization the factory works in: the running factory's, or the one stored. */
  organizationUrl(): Promise<string | null>;
  /** The settings as the Settings screen shows them, as they are now. */
  settingsView(): Promise<SettingsView>;
  /** What the machine offers the factory and how many jobs at once it is good for, read now. */
  capacity(): Promise<MachineCapacityView>;
  /** The Socket Mode connection the Slack app's button presses arrive over: where it stands, and a look at whether it is wanted after a change. */
  slack: SlackConnectionHandle;
  /**
   * The service's folders and its platform, which a repo's holdout folder is checked against
   * when it is set (`holdoutFolderProblem`). Null in an API built without them, as tests build
   * it: then only its being an absolute path is checked, and the job checks the rest.
   */
  folders: HoldoutHost | null;
}

/** What the API asks of the service's Slack connection (`notify/slack-connection.ts`). */
export interface SlackConnectionHandle {
  status(): SlackConnectionView;
  /** Opens or closes it to match the credentials and channels stored now. */
  refresh(): Promise<void>;
}

/** The handle of an API built without the service's connection, as tests build it: never set up, and nothing said to be missing. */
export const NO_SLACK_CONNECTION: SlackConnectionHandle = {
  status: () => ({ state: 'not-set-up', missing: [], since: null, lastError: null }),
  refresh: async () => undefined,
};

/** Answers a request that does not parse, with what is wrong with it. */
export const bad = (reply: FastifyReply, message: string) => reply.code(400).send({ error: message });

/** Answers a request the factory cannot act on while it is not running: why it is not, and what it cannot do (`cannot`). */
export const notRunning = (api: Pick<ApiContext, 'factoryState'>, reply: FastifyReply, cannot: string) =>
  reply.code(409).send({ error: `The factory is not running (${api.factoryState().reason}), so ${cannot}.` });

/**
 * Goes on with a sensitive change (`then`) once the user has given their password again in
 * the last few minutes; otherwise answers that it is needed (`passwordConfirmed`) and does
 * not. With `needed` false the change needs no password and goes on at once.
 */
export async function afterPassword<T>(accounts: Accounts | null, request: FastifyRequest, reply: FastifyReply, then: () => Promise<T>, needed = true): Promise<T | FastifyReply> {
  if (needed && !(await passwordConfirmed(request, reply, accounts))) {
    return reply;
  }
  return then();
}
