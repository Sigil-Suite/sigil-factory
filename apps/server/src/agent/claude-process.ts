// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { lowPriorityArgv, type PriorityTools } from '../workspace/priority.js';

/** How long an exit waits for the process's error output to close, as the Agent SDK's own spawn waits. */
const STDERR_GRACE_MS = 200;

/** The event an exit is passed on as, once the process's error output has closed. */
const EXITED = Symbol('exited');

/**
 * Starts Claude Code for the Agent SDK (its `spawnClaudeCodeProcess` option) at a job's
 * priority (`lowPriorityArgv`), so the agent and every command it runs start there. Otherwise
 * it does what the SDK's own spawn does: the same command, arguments, folder, environment and
 * abort signal, three pipes, and an exit passed on only once the error output has closed too
 * (or after a short grace), so the last of it has been read when the SDK reports the exit.
 * That output goes to `onStderr`: the SDK reads it only from a process it spawned itself.
 */
export function lowPriorityClaudeProcess(tools: PriorityTools, onStderr: (text: string) => void): (options: SpawnOptions) => SpawnedProcess {
  return ({ command, args, cwd, env, signal }) => {
    const argv = lowPriorityArgv(command, args, tools);
    const child = spawn(argv.command, argv.args, { cwd, env, signal, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const decoder = new StringDecoder('utf8');
    child.stderr.on('data', (chunk: Buffer) => onStderr(decoder.write(chunk)));
    // A read that fails loses only what was left to read.
    child.stderr.on('error', () => undefined);
    let stderrClosed = false;
    let exited = false;
    let delivered = false;
    let grace: NodeJS.Timeout | undefined;
    const deliver = () => {
      if (delivered) {
        return;
      }
      delivered = true;
      clearTimeout(grace);
      child.emit(EXITED, child.exitCode, child.signalCode);
    };
    child.stderr.once('close', () => {
      const rest = decoder.end();
      if (rest) {
        onStderr(rest);
      }
      stderrClosed = true;
      if (exited) {
        deliver();
      }
    });
    child.once('exit', () => {
      exited = true;
      if (stderrClosed) {
        deliver();
      } else {
        // A process the agent started in the background may hold the error output open after Claude Code has ended.
        grace = setTimeout(deliver, STDERR_GRACE_MS);
      }
    });
    const event = (name: 'exit' | 'error') => (name === 'exit' ? EXITED : name);
    type Listener = ((code: number | null, signal: NodeJS.Signals | null) => void) | ((error: Error) => void);
    return {
      stdin: child.stdin,
      stdout: child.stdout,
      get killed() {
        return child.killed;
      },
      get exitCode() {
        return child.exitCode;
      },
      get signalCode() {
        return child.signalCode;
      },
      kill: (signalName: NodeJS.Signals) => child.kill(signalName),
      on: (name: 'exit' | 'error', listener: Listener) => {
        child.on(event(name), listener);
      },
      once: (name: 'exit' | 'error', listener: Listener) => {
        child.once(event(name), listener);
      },
      off: (name: 'exit' | 'error', listener: Listener) => {
        child.off(event(name), listener);
      },
    };
  };
}
