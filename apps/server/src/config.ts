// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import os from 'node:os';
import { z } from 'zod';
import { deniedPathRules, UnusablePathError } from './agent/denied-paths.js';
import { sandboxPath, type ServiceFolders } from './agent/sandbox.js';
import { defaultWorkDir, pathsOf, workDirProblems } from './work-folder.js';

/**
 * Bootstrap configuration: the few non-secret settings the service needs before it
 * can open its database. Credentials and operational settings (limits, allowlist,
 * enabled projects and repos) live in the database, not here.
 */
const schema = z.object({
  host: z.string().min(1).default('127.0.0.1'),
  port: z.coerce.number().int().min(1).max(65535).default(8787),
  dataDir: z.string().min(1).default('./data'),
  /** Folder for the repo clones and job workspaces. Beside the data folder, with `-work` added to its name, when not set. */
  workDir: z.string().min(1).optional(),
  logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Path of the file holding the master key. The key itself is never read from the environment. */
  masterKeyFile: z.string().min(1).optional(),
  /** Folder holding the built dashboard. Defaults to `apps/web/dist` beside the server. */
  webDir: z.string().min(1).optional(),
  /**
   * `delegated` where the unit delegates the service's cgroup to it (`Delegate=yes`), so that it
   * makes a cgroup of their own for job processes (`workspace/job-cgroup.ts`). Set by the unit.
   */
  jobCgroup: z.enum(['off', 'delegated']).default('off'),
});

export type Config = Omit<z.infer<typeof schema>, 'workDir'> & {
  /** Absolute path of the SQLite database file. */
  databasePath: string;
  /** Absolute path of the folder for repo clones (`repos/`) and job workspaces (`workspaces/`); never in the data folder. */
  workDir: string;
  /**
   * The permission rules that deny the agent's file tools the data folder, the master key
   * file and systemd's credentials folder (`agent/denied-paths.ts`).
   */
  agentDeniedPaths: string[];
  /** The service's folders that the agent's sandbox keeps from the commands the agent runs (`agent/sandbox.ts`). */
  agentSandbox: ServiceFolders;
};

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

const ENV_KEYS = {
  host: 'SIGIL_FACTORY_HOST',
  port: 'SIGIL_FACTORY_PORT',
  dataDir: 'SIGIL_FACTORY_DATA_DIR',
  workDir: 'SIGIL_FACTORY_WORK_DIR',
  logLevel: 'SIGIL_FACTORY_LOG_LEVEL',
  masterKeyFile: 'SIGIL_FACTORY_MASTER_KEY_FILE',
  webDir: 'SIGIL_FACTORY_WEB_DIR',
  jobCgroup: 'SIGIL_FACTORY_JOB_CGROUP',
} as const;

/** `platform` says whose path rules apply; it is the running one's, except in a test of another's. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Config {
  const path = pathsOf(platform);
  const raw: Record<string, string> = {};
  for (const [key, envName] of Object.entries(ENV_KEYS)) {
    const value = env[envName];
    if (value !== undefined && value !== '') {
      raw[key] = value;
    }
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((issue) => {
        const key = String(issue.path[0]) as keyof typeof ENV_KEYS;
        return `${ENV_KEYS[key] ?? key}: ${issue.message}`;
      }),
    );
  }

  const dataDir = path.resolve(parsed.data.dataDir);
  const workDir = parsed.data.workDir ? path.resolve(parsed.data.workDir) : defaultWorkDir(dataDir, platform);
  const masterKeyFile = parsed.data.masterKeyFile ? path.resolve(parsed.data.masterKeyFile) : undefined;
  const webDir = parsed.data.webDir ? path.resolve(parsed.data.webDir) : undefined;
  const problems = workDirProblems({ dataDir, workDir, masterKeyFile }, platform);
  let agentDeniedPaths: string[] = [];
  const credentialsDirectory = env.CREDENTIALS_DIRECTORY || null;
  // The home the sandbox runtime finds for the service, as it finds it, under which it lets every command write two folders.
  const agentSandbox: ServiceFolders = { dataDir, masterKeyFile: masterKeyFile ?? null, credentialsDirectory, workDir, home: os.homedir() };
  try {
    agentDeniedPaths = deniedPathRules({ dataDir, masterKeyFile: masterKeyFile ?? null, credentialsDirectory }, platform);
    // The sandbox names the work folder too, and the folders under it, in a spelling of its own.
    sandboxPath(workDir, platform, 'The work folder');
  } catch (error) {
    if (!(error instanceof UnusablePathError)) {
      throw error;
    }
    problems.push(error.message);
  }
  if (problems.length > 0) {
    throw new ConfigError(problems);
  }
  return { ...parsed.data, dataDir, workDir, masterKeyFile, webDir, agentDeniedPaths, agentSandbox, databasePath: path.join(dataDir, 'factory.db') };
}
