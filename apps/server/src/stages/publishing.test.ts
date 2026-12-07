// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { commandSandboxConfig, commandSandboxFailureMessage } from '../agent/sandbox.js';
import { defaultJobSettings } from '../db/job-settings.js';
import { commandSandboxOutcome, runCommands } from './publishing.js';
import type { CommandOptions } from './verify.js';

const SERVICE = { dataDir: '/srv/data', masterKeyFile: '/etc/sigil/master.key', credentialsDirectory: null, workDir: '/srv/work' };
const WORKSPACE = { path: '/srv/work/workspaces/j1', clone: '/srv/work/repos/p/r.git', home: '/srv/work/homes/j1' };

/** Runs the commands with what is given, and says what each was handed. */
async function run(given: { platform: NodeJS.Platform; allowUnsandboxed?: boolean; serviceFolders?: typeof SERVICE; workspace?: typeof WORKSPACE }) {
  const handed: { command: string; options: CommandOptions }[] = [];
  const defaults = defaultJobSettings();
  const settings = { ...defaults, values: { ...defaults.values, allowUnsandboxedAgents: given.allowUnsandboxed ?? false, allowedHosts: ['registry.npmjs.org'] } };
  const result = await runCommands(
    {
      platform: given.platform,
      ...(given.serviceFolders ? { serviceFolders: given.serviceFolders } : {}),
      verification: {
        env: { PATH: '/usr/bin', HOME: '/srv/data', AZURE_DEVOPS_PAT: 'secret' },
        timeoutMs: 1000,
        run: async (command, options) => {
          handed.push({ command, options });
          return { exitCode: 0, output: '', timedOut: false };
        },
      },
    },
    { settings, signal: new AbortController().signal },
    given.workspace ?? WORKSPACE,
    ['npm ci'],
  );
  return { result, handed };
}

describe('runCommands', () => {
  it("runs them in the sandbox with the job's folders and hosts, its home folder as HOME, and Node's fetch through the proxy", async () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const { result, handed } = await run({ platform, serviceFolders: SERVICE });
      expect(result.passed).toBe(true);
      expect(handed).toHaveLength(1);
      expect(handed[0]!.options).toMatchObject({
        cwd: WORKSPACE.path,
        env: { PATH: '/usr/bin', HOME: WORKSPACE.home, TMPDIR: `${WORKSPACE.home}/tmp`, NODE_USE_ENV_PROXY: '1' },
        timeoutMs: 1000,
        sandbox: commandSandboxConfig({ platform, service: SERVICE, job: { workspace: WORKSPACE.path, clone: WORKSPACE.clone, home: WORKSPACE.home }, allowedHosts: ['registry.npmjs.org'] }),
      });
    }
  });

  it("runs them unconfined, with the service's HOME and no sandbox, where there is none and the setting accepts that", async () => {
    const { result, handed } = await run({ platform: 'win32', allowUnsandboxed: true, serviceFolders: SERVICE });
    expect(result.passed).toBe(true);
    expect(handed[0]!.options.env).toEqual({ PATH: '/usr/bin', HOME: '/srv/data' });
    expect(handed[0]!.options).not.toHaveProperty('sandbox');
  });

  it('runs nothing, and says why, where there is no sandbox and the setting is off', async () => {
    const { result, handed } = await run({ platform: 'win32', serviceFolders: SERVICE });
    expect(result).toEqual({ passed: false, steps: [], sandboxFailure: 'no sandbox runs on win32, and the factory is not set to run commands without one (allow-unsandboxed-agents)' });
    expect(handed).toEqual([]);
  });

  it("runs nothing where the sandbox runs but the factory was not told which folders to keep from them", async () => {
    const { result, handed } = await run({ platform: 'linux' });
    expect(result).toEqual({ passed: false, steps: [], sandboxFailure: "the factory was not told which of its folders to keep from the repo's commands" });
    expect(handed).toEqual([]);
  });

  it('runs nothing for a folder the sandbox could not name', async () => {
    const { result, handed } = await run({ platform: 'linux', serviceFolders: SERVICE, workspace: { ...WORKSPACE, home: 'homes/j1' } });
    expect(result.sandboxFailure).toContain("The job's home folder homes/j1 is not an absolute path");
    expect(handed).toEqual([]);
  });

  it('turns a sandbox that could not start into the failure of the job, with what to install', () => {
    expect(commandSandboxOutcome({ platform: 'linux' }, 'socat not installed')).toEqual({ status: 'failed', error: commandSandboxFailureMessage('socat not installed', 'linux'), reason: 'sandbox_unavailable' });
    expect(commandSandboxOutcome({}, 'socat not installed').error).toBe(commandSandboxFailureMessage('socat not installed', process.platform));
  });

  it("takes the service's own environment and the repo's time limit when given none", async () => {
    const handed: CommandOptions[] = [];
    const defaults = defaultJobSettings();
    await runCommands(
      { platform: 'linux', serviceFolders: SERVICE, verification: { run: async (_command, options) => (handed.push(options), { exitCode: 0, output: '', timedOut: false }) } },
      { settings: defaults, signal: new AbortController().signal },
      WORKSPACE,
      ['true'],
    );
    expect(handed[0]!.timeoutMs).toBe(20 * 60_000);
    expect(handed[0]!.env.HOME).toBe(WORKSPACE.home);
  });

  it("gives each command the repo's own limit, in minutes", async () => {
    const handed: CommandOptions[] = [];
    const defaults = defaultJobSettings();
    const settings = { ...defaults, values: { ...defaults.values, commandMinutes: 45 } };
    await runCommands(
      { platform: 'linux', serviceFolders: SERVICE, verification: { run: async (_command, options) => (handed.push(options), { exitCode: 0, output: '', timedOut: false }) } },
      { settings, signal: new AbortController().signal },
      WORKSPACE,
      ['cargo fetch', 'cargo test'],
    );
    expect(handed.map((options) => options.timeoutMs)).toEqual([45 * 60_000, 45 * 60_000]);
  });

  it("gives the commands the repo's environment, in the sandbox and out of it, under the home the factory sets", async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const handed: CommandOptions[] = [];
      const defaults = defaultJobSettings();
      const settings = { ...defaults, values: { ...defaults.values, allowUnsandboxedAgents: true }, jobEnvironment: ['CARGO_HOME=/opt/rust/cargo', 'HOME=/elsewhere'] };
      await runCommands(
        { platform, serviceFolders: SERVICE, verification: { env: { PATH: '/usr/bin' }, run: async (_command, options) => (handed.push(options), { exitCode: 0, output: '', timedOut: false }) } },
        { settings, signal: new AbortController().signal },
        WORKSPACE,
        ['cargo test'],
      );
      expect(handed[0]!.env, platform).toMatchObject({ PATH: '/usr/bin', CARGO_HOME: '/opt/rust/cargo' });
      expect(handed[0]!.env.HOME, platform).toBe(platform === 'linux' ? WORKSPACE.home : undefined);
    }
  });
});
