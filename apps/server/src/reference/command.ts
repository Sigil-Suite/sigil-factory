// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Config } from '../config.js';
import { ADMIN_COMMAND_ACTOR } from '../credentials/rotate-master-key.js';
import { serviceAnswers } from '../credentials/rotation.js';
import { CredentialStore } from '../credentials/store.js';
import type { Db } from '../db/client.js';
import { parseSuiteArgs } from './plan.js';
import { POLL_MS, setUpSuite, SuiteSetupError } from './setup.js';
import { runReferenceSuite } from './suite.js';

export { POLL_MS };

/** What was typed cannot be done. The message is for the person at the terminal. */
export class ReferenceSuiteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReferenceSuiteError';
  }
}

/** The person at the terminal, by the name the system knows them by: under sudo, the one who ran it. */
export const terminalUser = (env: NodeJS.ProcessEnv) => env.SUDO_USER || env.USER || env.USERNAME || 'someone at the terminal';

export interface ReferenceCommandDeps {
  db: Db;
  config: Pick<Config, 'host' | 'port'>;
  masterKey: Buffer | null;
  env: NodeJS.ProcessEnv;
  out(line: string): void;
  fetch?: typeof fetch;
  cwd?: string;
}

/**
 * The admin command's `reference-suite`: the suite run on the factory's host, against the
 * running factory, with the factory's own Azure DevOps credential. Without `--yes` it shows
 * its plan and stops. It is set up as the dashboard's runs are (`setup.ts`).
 */
export async function runReferenceSuiteCommand(args: string[], deps: ReferenceCommandDeps): Promise<number> {
  const asked = parseSuiteArgs(args);
  if (!asked.ok) {
    throw new ReferenceSuiteError(asked.problem);
  }
  if (!deps.masterKey) {
    throw new ReferenceSuiteError('No master key is configured, so the factory\'s Azure DevOps credential cannot be read. Set SIGIL_FACTORY_MASTER_KEY_FILE as for the service.');
  }
  let suite: Awaited<ReturnType<typeof setUpSuite>>;
  try {
    suite = await setUpSuite({
      db: deps.db,
      credentials: new CredentialStore(deps.db, deps.masterKey),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      serviceUrl: () => serviceAnswers(deps.fetch ?? fetch, deps.config.host, deps.config.port),
      ranBy: terminalUser(deps.env),
      actor: ADMIN_COMMAND_ACTOR,
      out: deps.out,
      cwd: deps.cwd ?? process.cwd(),
    });
  } catch (error) {
    throw error instanceof SuiteSetupError ? new ReferenceSuiteError(error.message) : error;
  }
  try {
    return await runReferenceSuite(suite.deps, asked.options);
  } finally {
    suite.dispose();
  }
}
