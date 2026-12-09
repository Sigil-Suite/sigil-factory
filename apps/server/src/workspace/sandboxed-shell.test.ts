// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest';
import { commandSandboxConfig, type CommandSandboxConfig } from '../agent/sandbox.js';
import type { CommandOptions, CommandResult } from '../stages/verify.js';
import { SandboxedShell, shellQuoted, type SandboxRuntime } from './sandboxed-shell.js';

const SERVICE = { dataDir: '/srv/data', masterKeyFile: null, credentialsDirectory: null, workDir: '/srv/work' };
const config = (job: string, allowedHosts: string[]): CommandSandboxConfig =>
  commandSandboxConfig({ platform: 'linux', service: SERVICE, job: { workspace: `/srv/work/workspaces/${job}`, clone: '/srv/work/repos/r.git', home: `/srv/work/homes/${job}` }, allowedHosts });

/** A command that runs until the test ends it, and what it was handed. */
interface Held {
  wrapped: string;
  options: CommandOptions;
  finish: (result: CommandResult) => void;
}

describe('SandboxedShell', () => {
  let calls: string[];
  let initializeError: Error | null;
  let wrapError: Error | null;
  let held: Held[];
  let ids: number;
  let platform: NodeJS.Platform;

  const runtime: SandboxRuntime = {
    initialize: async (runtimeConfig, ask, monitor) => {
      calls.push(`initialize ${JSON.stringify(runtimeConfig.network.allowedDomains)} ask=${String(ask)} monitor=${String(monitor)}`);
      if (initializeError) throw initializeError;
    },
    updateConfig: (runtimeConfig) => {
      calls.push(`update ${JSON.stringify(runtimeConfig.network.allowedDomains)}`);
    },
    wrapWithSandbox: async (command, binShell, customConfig, _signal, options) => {
      calls.push(`wrap ${command} as ${options?.commandId} in ${JSON.stringify(customConfig?.filesystem?.allowWrite)} shell=${String(binShell)} text=${options?.commandText}`);
      if (wrapError) throw wrapError;
      return `sandboxed(${command})`;
    },
    annotateStderrWithSandboxFailures: (commandId, stderr) => `${stderr}\n<sandbox_violations>\ndeny network-outbound example.com:443 for ${commandId}\n</sandbox_violations>`,
    cleanupAfterCommand: () => {
      calls.push('cleanup');
    },
  };

  const shell = () =>
    new SandboxedShell({
      runtime: async () => runtime,
      platform,
      commandId: () => `id-${(ids += 1)}`,
      run: (wrapped, options) =>
        new Promise((resolve) => {
          calls.push(`run ${wrapped}`);
          held.push({ wrapped, options, finish: resolve });
        }),
    });

  const options = (sandbox: CommandSandboxConfig, signal?: AbortSignal) => ({ cwd: '/srv/work/workspaces/a', env: { HOME: '/srv/work/homes/a' }, timeoutMs: 1000, sandbox, ...(signal ? { signal } : {}) });
  const ok: CommandResult = { exitCode: 0, output: 'done', timedOut: false };
  /** Until the runner has been handed `count` commands. */
  const handed = async (count: number) => {
    while (held.length < count) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  /** Lets every promise that can settle do so. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  beforeEach(() => {
    calls = [];
    initializeError = null;
    wrapError = null;
    held = [];
    ids = 0;
    platform = 'linux';
  });

  it('sets the runtime up once with the first configuration and no callback to ask, wraps the command with its own rules, and runs the wrapped string', async () => {
    const sandboxed = shell();
    const first = sandboxed.run('npm ci', options(config('a', ['registry.npmjs.org'])));
    await handed(1);
    held[0]!.finish(ok);

    expect(await first).toEqual(ok);
    expect(held[0]!.wrapped).toBe('sandboxed(npm ci)');
    // The runner is handed the rest of the options, without the sandbox, which the wrap has taken.
    expect(held[0]!.options).toEqual({ cwd: '/srv/work/workspaces/a', env: { HOME: '/srv/work/homes/a' }, timeoutMs: 1000 });
    expect(calls).toEqual([
      'initialize ["registry.npmjs.org"] ask=undefined monitor=false',
      'wrap npm ci as id-1 in ["/srv/work/workspaces/a","/srv/work/homes/a"] shell=undefined text=npm ci',
      'run sandboxed(npm ci)',
      'cleanup',
    ]);

    const second = sandboxed.run('npm test', options(config('a', ['registry.npmjs.org'])));
    await handed(2);
    held[1]!.finish(ok);
    await second;
    expect(calls.filter((call) => call.startsWith('initialize') || call.startsWith('update'))).toHaveLength(1);
  });

  it("makes the job's temporary folder and sets it again inside the sandbox, over the runtime's shared one, reporting the command as given", async () => {
    const made: string[] = [];
    const sandboxed = new SandboxedShell({ runtime: async () => runtime, platform, commandId: () => 'id', makeFolder: async (folder) => made.push(folder), run: async (wrapped) => (calls.push(`run ${wrapped}`), ok) });
    const sandbox = config('a', []);

    await sandboxed.run('npm ci', { ...options(sandbox), env: { HOME: '/srv/work/homes/a', TMPDIR: "/srv/work/homes/a/it's tmp" } });

    expect(made).toEqual(["/srv/work/homes/a/it's tmp"]);
    expect(calls).toContain(`wrap export TMPDIR='/srv/work/homes/a/it'\\''s tmp'; npm ci as id in ["/srv/work/workspaces/a","/srv/work/homes/a"] shell=undefined text=npm ci`);
  });

  it('quotes a value for the shell so that it reads it back unchanged', () => {
    expect(shellQuoted('/a b/c')).toBe("'/a b/c'");
    expect(shellQuoted("it's")).toBe("'it'\\''s'");
  });

  it("watches macOS's log for what Seatbelt refused", async () => {
    platform = 'darwin';
    const run = shell().run('true', options(config('a', [])));
    await handed(1);
    held[0]!.finish(ok);
    await run;
    expect(calls[0]).toBe('initialize [] ask=undefined monitor=true');
  });

  it('runs the commands of jobs with the same hosts side by side, each with its own files', async () => {
    const sandboxed = shell();
    const one = sandboxed.run('npm test', options(config('a', ['pypi.org', 'registry.npmjs.org'])));
    const two = sandboxed.run('npm test', options(config('b', ['registry.npmjs.org', 'pypi.org'])));
    await handed(2);
    expect(calls.filter((call) => call.startsWith('wrap'))).toEqual([
      'wrap npm test as id-1 in ["/srv/work/workspaces/a","/srv/work/homes/a"] shell=undefined text=npm test',
      'wrap npm test as id-2 in ["/srv/work/workspaces/b","/srv/work/homes/b"] shell=undefined text=npm test',
    ]);
    held[0]!.finish(ok);
    held[1]!.finish(ok);
    await Promise.all([one, two]);
  });

  it('holds a command whose job allows other hosts until those running have finished, then changes the policy for it, in the order they came', async () => {
    const sandboxed = shell();
    const npm = config('a', ['registry.npmjs.org']);
    const first = sandboxed.run('first', options(npm));
    await handed(1);
    const other = sandboxed.run('other hosts', options(config('b', ['pypi.org'])));
    // Behind the one waiting, though its hosts are those running: it does not overtake.
    const later = sandboxed.run('later', options(config('c', ['registry.npmjs.org'])));
    await settle();
    expect(held.map((command) => command.wrapped)).toEqual(['sandboxed(first)']);

    held[0]!.finish(ok);
    await first;
    await handed(2);
    expect(held[1]!.wrapped).toBe('sandboxed(other hosts)');
    expect(calls).toContain('update ["pypi.org"]');
    held[1]!.finish(ok);
    await other;
    await handed(3);
    expect(held[2]!.wrapped).toBe('sandboxed(later)');
    held[2]!.finish(ok);
    await later;
    expect(calls.filter((call) => call.startsWith('update'))).toEqual(['update ["pypi.org"]', 'update ["registry.npmjs.org"]']);
  });

  it('lets one cancelled while it waits go, and starts those it held up', async () => {
    const sandboxed = shell();
    const first = sandboxed.run('first', options(config('a', ['registry.npmjs.org'])));
    await handed(1);
    const controller = new AbortController();
    const cancelled = sandboxed.run('other hosts', options(config('b', ['pypi.org']), controller.signal));
    const same = sandboxed.run('same hosts', options(config('c', ['registry.npmjs.org'])));
    await settle();
    controller.abort();

    expect(await cancelled).toEqual({ exitCode: null, output: 'The job was cancelled before the command started.', timedOut: false });
    await handed(2);
    expect(held[1]!.wrapped).toBe('sandboxed(same hosts)');
    held[0]!.finish(ok);
    held[1]!.finish(ok);
    await Promise.all([first, same]);
    expect(calls.some((call) => call.includes('other hosts'))).toBe(false);
  });

  it('runs nothing for a job cancelled before its command', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await shell().run('npm ci', options(config('a', []), controller.signal))).toEqual({ exitCode: null, output: 'The job was cancelled before the command started.', timedOut: false });
    expect(calls).toEqual([]);
  });

  it('says why when the runtime cannot be set up, runs nothing, and tries again for the next command', async () => {
    const sandboxed = shell();
    initializeError = new Error('Sandbox dependencies not available: bubblewrap (bwrap) not installed, socat not installed');
    expect(await sandboxed.run('npm ci', options(config('a', [])))).toEqual({
      exitCode: null,
      output: '',
      timedOut: false,
      sandboxFailure: 'Sandbox dependencies not available: bubblewrap (bwrap) not installed, socat not installed',
    });
    expect(calls.some((call) => call.startsWith('run') || call === 'cleanup')).toBe(false);

    initializeError = null;
    const again = sandboxed.run('npm ci', options(config('a', [])));
    await handed(1);
    held[0]!.finish(ok);
    expect(await again).toEqual(ok);
    expect(calls.filter((call) => call.startsWith('initialize'))).toHaveLength(2);
  });

  it('says why when the command cannot be wrapped, and gives back no sandbox it was not handed', async () => {
    wrapError = new Error('Shell bash not found in PATH');
    expect(await shell().run('npm ci', options(config('a', [])))).toEqual({ exitCode: null, output: '', timedOut: false, sandboxFailure: 'Shell bash not found in PATH' });
    expect(calls).not.toContain('cleanup');
  });

  it('takes a wrap that failed because the job was cancelled for the cancel it is', async () => {
    const controller = new AbortController();
    wrapError = new Error('This operation was aborted');
    const sandboxed = new SandboxedShell({
      runtime: async () => ({ ...runtime, wrapWithSandbox: async () => (controller.abort(), Promise.reject(wrapError!)) }),
      platform,
    });
    expect(await sandboxed.run('npm ci', options(config('a', []), controller.signal))).toEqual({ exitCode: null, output: 'The job was cancelled before the command started.', timedOut: false });
  });

  it('adds what the sandbox refused to the output of a command that failed, and takes no sandbox failure from one that ran out of time', async () => {
    const sandboxed = shell();
    const failed = sandboxed.run('curl https://example.com', options(config('a', [])));
    await handed(1);
    held[0]!.finish({ exitCode: 56, output: 'curl: (56) CONNECT tunnel failed, response 403', timedOut: false });
    expect(await failed).toEqual({
      exitCode: 56,
      output: 'curl: (56) CONNECT tunnel failed, response 403\n<sandbox_violations>\ndeny network-outbound example.com:443 for id-1\n</sandbox_violations>',
      timedOut: false,
    });

    const timedOut = sandboxed.run('sleep 100', options(config('a', [])));
    await handed(2);
    held[1]!.finish({ exitCode: null, output: 'bwrap: looks like a start failure, but it ran out of time', timedOut: true });
    expect((await timedOut).sandboxFailure).toBeUndefined();
    expect(calls.filter((call) => call === 'cleanup')).toHaveLength(2);
  });

  it("takes bubblewrap's own error for a sandbox that could not start, not for a failed command", async () => {
    const run = shell().run('npm ci', options(config('a', [])));
    await handed(1);
    held[0]!.finish({ exitCode: 1, output: 'bwrap: setting up uid map: Permission denied\n', timedOut: false });
    expect(await run).toEqual({ exitCode: 1, output: 'bwrap: setting up uid map: Permission denied\n', timedOut: false, sandboxFailure: 'bwrap: setting up uid map: Permission denied' });
  });
});
