// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import type { SandboxManager } from '@anthropic-ai/sandbox-runtime';
import { commandSandboxFailure, networkPolicyKey, type CommandSandboxConfig } from '../agent/sandbox.js';
import { messageOf } from '../errors.js';
import type { CommandOptions, CommandResult, CommandRunner } from '../stages/verify.js';
import { runShellCommand } from './shell.js';

/** The part of the sandbox runtime's `SandboxManager` the factory uses. Tests pass a fake. */
export type SandboxRuntime = Pick<typeof SandboxManager, 'initialize' | 'updateConfig' | 'wrapWithSandbox' | 'annotateStderrWithSandboxFailures' | 'cleanupAfterCommand'>;

export interface SandboxedShellDependencies {
  /** Loads the runtime the first time a command needs it. Defaults to `@anthropic-ai/sandbox-runtime`, which is then loaded only where commands are sandboxed. */
  runtime?: () => Promise<SandboxRuntime>;
  /** Runs the wrapped command, a shell string. Defaults to `runShellCommand`, which stops its whole process tree on a timeout or a cancel. */
  run?: CommandRunner;
  /** The platform, which decides whether the runtime watches macOS's log for what Seatbelt refused. */
  platform?: NodeJS.Platform;
  /** The id each command's violations are kept under. Defaults to 128 random bits, as the runtime asks. */
  commandId?: () => string;
  /** Makes the command's temporary folder, and the folders above it, when it is not there yet. */
  makeFolder?: (folder: string) => Promise<unknown>;
}

/** A value as a POSIX shell reads it back unchanged: in single quotes, each single quote spelled out. */
export const shellQuoted = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * Runs a repo's setup and verification commands inside Anthropic's sandbox runtime, the engine
 * of Claude Code's own sandbox, used as a library: bubblewrap, socat and a seccomp filter on
 * Linux, Seatbelt on macOS. What a command may read, write and reach is its job's
 * (`commandSandboxConfig`).
 *
 * The runtime keeps one manager for the process. A command's file rules are its own, passed
 * with it (`wrapWithSandbox`'s per-command configuration), so the commands of jobs with
 * different workspaces run side by side. Its network rules are not: the proxy that every
 * sandboxed command reaches the network through decides by the manager's configuration alone,
 * and a per-command allow list is ignored under `strictAllowlist` and is no boundary between
 * commands in any case (the runtime's own words). So commands run side by side only while their
 * jobs allow the same hosts; a command whose job allows others waits until those running have
 * finished, and the manager's configuration is changed to its own before it starts. Waiting
 * commands start in the order they came.
 */
export class SandboxedShell {
  private readonly loadRuntime: () => Promise<SandboxRuntime>;
  private readonly runWrapped: CommandRunner;
  private readonly platform: NodeJS.Platform;
  private readonly commandId: () => string;
  private readonly makeFolder: (folder: string) => Promise<unknown>;
  private runtime: Promise<SandboxRuntime> | null = null;
  /** The network policy the manager was last configured with, or null before it was set up. */
  private installed: string | null = null;
  /** The network policy of the commands running now, and how many there are. */
  private current: string | null = null;
  private running = 0;
  private readonly waiting: { key: string; start: () => void }[] = [];

  constructor(deps: SandboxedShellDependencies = {}) {
    this.loadRuntime = deps.runtime ?? (async () => (await import('@anthropic-ai/sandbox-runtime')).SandboxManager);
    this.runWrapped = deps.run ?? runShellCommand;
    this.platform = deps.platform ?? process.platform;
    this.commandId = deps.commandId ?? (() => randomBytes(16).toString('base64url'));
    this.makeFolder = deps.makeFolder ?? ((folder) => mkdir(folder, { recursive: true }));
  }

  /** Runs one command in the sandbox its options give. */
  readonly run = async (command: string, options: CommandOptions & { sandbox: CommandSandboxConfig }): Promise<CommandResult> => {
    const { sandbox, ...rest } = options;
    const key = networkPolicyKey(sandbox);
    if (!(await this.enter(key, options.signal))) {
      return { exitCode: null, output: 'The job was cancelled before the command started.', timedOut: false };
    }
    try {
      let runtime: SandboxRuntime;
      try {
        runtime = await this.ready(sandbox, key);
      } catch (error) {
        return { exitCode: null, output: '', timedOut: false, sandboxFailure: messageOf(error) };
      }
      const commandId = this.commandId();
      let wrapped: string;
      try {
        // The runtime sets the command's TMPDIR to a folder of its own that all commands share; the job's own, in its
        // home folder, is set again inside the sandbox, after it.
        const temporary = rest.env.TMPDIR;
        if (temporary) {
          await this.makeFolder(temporary);
        }
        const inner = temporary ? `export TMPDIR=${shellQuoted(temporary)}; ${command}` : command;
        wrapped = await runtime.wrapWithSandbox(inner, undefined, sandbox, options.signal, { commandId, commandText: command });
      } catch (error) {
        if (options.signal?.aborted) {
          return { exitCode: null, output: 'The job was cancelled before the command started.', timedOut: false };
        }
        return { exitCode: null, output: '', timedOut: false, sandboxFailure: messageOf(error) };
      }
      try {
        const result = await this.runWrapped(wrapped, rest);
        if (result.exitCode === 0 && !result.timedOut) {
          return result;
        }
        const failure = result.timedOut ? null : commandSandboxFailure(result.output);
        if (failure) {
          return { ...result, sandboxFailure: failure };
        }
        // What the sandbox refused the command (a host, and on macOS a read or a write), so a person can see why it failed.
        return { ...result, output: runtime.annotateStderrWithSandboxFailures(commandId, result.output) };
      } finally {
        // Only after a wrap that succeeded: the runtime counts the sandboxes it handed out, and removes the mount points of
        // paths that did not exist (Linux) once none is left running.
        runtime.cleanupAfterCommand();
      }
    } finally {
      this.leave();
    }
  };

  /** The runtime, set up the first time and configured for this command's network policy. A failure is tried again by the next command. */
  private async ready(config: CommandSandboxConfig, key: string): Promise<SandboxRuntime> {
    if (!this.runtime) {
      this.runtime = this.loadRuntime().then(async (runtime) => {
        // No callback to ask about a host: under the strict allow list nothing else is let through.
        await runtime.initialize(config, undefined, this.platform === 'darwin');
        this.installed = key;
        return runtime;
      });
      this.runtime.catch(() => {
        this.runtime = null;
      });
    }
    const runtime = await this.runtime;
    if (this.installed !== key) {
      // Only commands under one policy run at a time (`enter`), so none is running under the one replaced.
      runtime.updateConfig(config);
      this.installed = key;
    }
    return runtime;
  }

  /** Waits until a command under this network policy may start; false when the job was cancelled first. */
  private enter(key: string, signal: AbortSignal | undefined): Promise<boolean> {
    if (signal?.aborted) {
      return Promise.resolve(false);
    }
    if (this.waiting.length === 0 && (this.running === 0 || this.current === key)) {
      this.admit(key);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const entry = {
        key,
        start: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve(true);
        },
      };
      // Only while it waits: `start` takes this listener off before the command is let in.
      const onAbort = () => {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        resolve(false);
        // The one it held up may have been the only one in the way of those behind it.
        this.startWaiting();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(entry);
    });
  }

  private admit(key: string) {
    this.current = key;
    this.running += 1;
  }

  private leave() {
    this.running -= 1;
    this.startWaiting();
  }

  /** Starts the waiting commands from the front that may run with those running now. */
  private startWaiting() {
    while (this.waiting.length > 0 && (this.running === 0 || this.current === this.waiting[0]!.key)) {
      const next = this.waiting.shift()!;
      this.admit(next.key);
      next.start();
    }
  }
}

/** The one shell for the process: the runtime's manager is one for the process too. */
const sandboxedShell = new SandboxedShell();

/** Runs a command in the sandbox its options give, or unconfined without one. */
export const runCommand: CommandRunner = (command, options) => {
  const { sandbox } = options;
  return sandbox ? sandboxedShell.run(command, { ...options, sandbox }) : runShellCommand(command, options);
};
