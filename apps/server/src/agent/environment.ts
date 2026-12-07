// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { jobEnvironment, type ClaudeChoice, type JobPlaces } from '@sigil-factory/shared';
import { CREDENTIAL_NAMES, type CredentialStore } from '../credentials/store.js';

/** How the agent authenticates to Claude. */
export type ClaudeCredential =
  /** A Claude subscription token, created with `claude setup-token`. */
  | { kind: 'subscription-token'; value: string }
  /** An Anthropic API key. */
  | { kind: 'api-key'; value: string };

export class MissingClaudeCredentialError extends Error {
  constructor(message = 'No Claude credential has been stored yet') {
    super(message);
    this.name = 'MissingClaudeCredentialError';
  }
}

/**
 * Reads the Claude credential from the store. With `auto` a subscription token is used if
 * one is stored, otherwise the API key. With an explicit choice only that credential is
 * used: a job never falls back to the other one, because that would change who pays.
 */
export async function claudeCredentialFrom(store: Pick<CredentialStore, 'get'>, choice: ClaudeChoice = 'auto'): Promise<ClaudeCredential> {
  if (choice !== 'api-key') {
    const token = await store.get(CREDENTIAL_NAMES.claudeSubscriptionToken);
    if (token) {
      return { kind: 'subscription-token', value: token };
    }
    if (choice === 'subscription') {
      throw new MissingClaudeCredentialError('Jobs are set to use the Claude subscription, but no subscription token is stored');
    }
  }
  const apiKey = await store.get(CREDENTIAL_NAMES.claudeApiKey);
  if (apiKey) {
    return { kind: 'api-key', value: apiKey };
  }
  throw new MissingClaudeCredentialError(choice === 'api-key' ? 'Jobs are set to use the Claude API key, but no API key is stored' : undefined);
}

/**
 * Variables the agent process inherits from the service. Everything else is left out,
 * so nothing the service holds (an Azure DevOps token, the master key path, anything a
 * future feature adds) reaches the agent or the commands it runs.
 */
const INHERITED = new Set(
  [
    // Finding programs and a home directory.
    'PATH',
    'PATHEXT',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'USERNAME',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'SYSTEMROOT',
    'SYSTEMDRIVE',
    'WINDIR',
    'COMSPEC',
    // Where Claude Code finds Git Bash on Windows, when it is not in the default place.
    'CLAUDE_CODE_GIT_BASH_PATH',
    // Temporary files, locale and terminal.
    'TMPDIR',
    'TEMP',
    'TMP',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TZ',
    'TERM',
    // Reaching the network from behind a proxy or a private certificate authority.
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
  ].map((name) => name.toUpperCase()),
);

/**
 * The allowlisted part of the service's environment, with no credential in it. Used for
 * anything the factory runs on a job's behalf inside a workspace, such as the repo's own
 * build and test commands.
 */
export function cleanEnvironment(inherited: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(inherited)) {
    if (value !== undefined && INHERITED.has(name.toUpperCase())) {
      env[name] = value;
    }
  }
  return env;
}

/** A repo's variables for one job: its stored lines, and the job's places they may name (`JobPlaces`). */
export interface JobVariables {
  lines: string[];
  places: JobPlaces;
}

/**
 * The places of a job its repo's variables may name: its home folder, its workspace, and its
 * repo's warm cache when it was given one (story 652). A job with none leaves a variable naming
 * `$CACHE` out.
 */
export function jobPlaces(workspace: { path: string; home: string; cache?: { folder: string } | null }): JobPlaces {
  return { JOB_HOME: workspace.home, WORKSPACE: workspace.path, ...(workspace.cache ? { CACHE: workspace.cache.folder } : {}) };
}

/**
 * An environment with the repo's variables laid over it (`jobEnvironment`), the job's places and
 * the environment's own `PATH` in them: the one function the agent's environment and the
 * commands' both use, so that both are given the same. A variable the job is not given (one no
 * longer taken, or one naming a place it has none of) is left out; the stage runner says which.
 * An addition to `PATH` is joined to the environment's own with `delimiter`, the separator of
 * the platform the job runs on, which is the factory's own: `;` on Windows (bug 696).
 */
export function withJobVariables(env: Record<string, string>, job: JobVariables | undefined, delimiter: string = path.delimiter): Record<string, string> {
  if (!job || job.lines.length === 0) {
    return env;
  }
  // On Windows the service's own is spelt Path: the one the job adds to is the one it has.
  const pathKey = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  const { variables } = jobEnvironment(job.lines, { ...job.places, ...(env[pathKey] !== undefined ? { PATH: env[pathKey] } : {}) }, delimiter);
  const { PATH: path, ...rest } = variables;
  return { ...env, ...rest, ...(path !== undefined ? { [pathKey]: path } : {}) };
}

/**
 * The environment of a repo's setup, verification and holdout commands: `cleanEnvironment`'s,
 * with the repo's own variables over it (`withJobVariables`). In the
 * sandbox (`home` given, a POSIX path) `HOME` is the job's home folder, as for the agent, since
 * the service's own home is closed to them; their `TMPDIR` is a folder in it, so that what they
 * leave in temporary files is the job's alone and goes with it; and Node's `fetch` honours the
 * proxy variables the sandbox sets (`NODE_USE_ENV_PROXY=1`), as curl, npm and git already do.
 */
export function commandEnvironment(inherited: Record<string, string | undefined>, options: { home?: string; job?: JobVariables } = {}): Record<string, string> {
  const env = withJobVariables(cleanEnvironment(inherited), options.job);
  if (options.home) {
    env.HOME = options.home;
    env.TMPDIR = `${options.home.replace(/\/+$/, '')}/tmp`;
    env.NODE_USE_ENV_PROXY = '1';
  }
  return env;
}

/**
 * The complete environment of the agent process: an allowlist of harmless inherited
 * variables plus the one Claude credential. The Agent SDK replaces the child's
 * environment with exactly this.
 *
 * `NODE_USE_ENV_PROXY=1` has Node's own `fetch` (Node 24 and later) honour the proxy
 * variables, as curl, npm and git over HTTPS already do, so that a Node program the agent
 * runs in its sandbox goes through the sandbox's proxy too. With `home`, the agent's `HOME`
 * is that folder: where its sandbox runs, the service's own home (the data folder, on Linux)
 * is closed to its commands, and the tools they run need one to keep their caches in. The
 * repo's own variables (`withJobVariables`) go over the inherited ones and under what the
 * factory sets; `jobVariableNameProblem` refuses a name the factory sets in any case.
 */
export function buildAgentEnvironment(
  inherited: Record<string, string | undefined>,
  credential: ClaudeCredential,
  options: { home?: string; job?: JobVariables } = {},
): Record<string, string> {
  const env = withJobVariables(cleanEnvironment(inherited), options.job);
  if (options.home) {
    env.HOME = options.home;
  }
  env.NODE_USE_ENV_PROXY = '1';
  if (credential.kind === 'subscription-token') {
    env.CLAUDE_CODE_OAUTH_TOKEN = credential.value;
  } else {
    env.ANTHROPIC_API_KEY = credential.value;
  }
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'sigil-factory';
  return env;
}
