// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { refusedHosts, refusedHostsNote, type CommandSandboxConfig } from '../agent/sandbox.js';
import { runCommand } from '../workspace/sandboxed-shell.js';
import { cutLongLines } from './long-lines.js';

export interface CommandResult {
  /** Null when the command was killed or could not be started. */
  exitCode: number | null;
  /** Standard output and standard error together, in the order they arrived; for a command that failed in the sandbox, what it refused, at the end. */
  output: string;
  timedOut: boolean;
  /**
   * Set when the command did not run because the sandbox around it could not start: what was
   * wrong (bubblewrap or socat missing, no user namespace). The job then fails as
   * `sandbox_unavailable`, not as a failed command.
   */
  sandboxFailure?: string;
}

export interface CommandOptions {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  /** The sandbox to run the command in (`commandSandboxConfig`). Without it the command runs unconfined. */
  sandbox?: CommandSandboxConfig;
}

/** Runs one shell command to completion. Replaceable in tests. */
export type CommandRunner = (command: string, options: CommandOptions) => Promise<CommandResult>;

export interface VerificationStep {
  command: string;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** The end of the command's output; the whole output when it is short. */
  outputTail: string;
  /** The hosts the sandbox refused the command, read from its whole output (`refusedHosts`). */
  refusedHosts: string[];
  /** True when a process of the command was killed with SIGKILL that the factory did not send (`killedBySignal`); absent otherwise. */
  killed?: true;
}

export interface VerificationResult {
  passed: boolean;
  /** How long each command was given, in milliseconds: the repo's `commandMinutes`. */
  timeoutMs?: number;
  /** The steps that ran. Verification stops at the first failure. */
  steps: VerificationStep[];
  /** Why the last step never ran, when the sandbox around it could not start (`CommandResult.sandboxFailure`). */
  sandboxFailure?: string;
}

const TAIL_LINES = 80;

/**
 * Runs a repo's verification commands in a job's workspace, in order, stopping at the
 * first one that fails. They run with a clean environment: no credential the factory
 * holds is visible to them. Given a sandbox, each runs in it; one the sandbox could not start
 * ends the run with the reason, as `sandboxFailure`.
 */
export async function runVerification(
  commands: string[],
  options: CommandOptions & { run?: CommandRunner; now?: () => number },
): Promise<VerificationResult> {
  const run = options.run ?? runCommand;
  const now = options.now ?? Date.now;
  const steps: VerificationStep[] = [];
  for (const command of commands) {
    const startedAt = now();
    const result = await run(command, options);
    const passed = result.exitCode === 0 && !result.timedOut;
    steps.push({
      command,
      passed,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: now() - startedAt,
      outputTail: tail(result.output),
      refusedHosts: refusedHosts(result.output),
      ...(killedBySignal(result) ? { killed: true as const } : {}),
    });
    if (result.sandboxFailure !== undefined) {
      return { passed: false, timeoutMs: options.timeoutMs, steps, sandboxFailure: result.sandboxFailure };
    }
    if (!passed) {
      return { passed: false, timeoutMs: options.timeoutMs, steps };
    }
  }
  return { passed: true, timeoutMs: options.timeoutMs, steps };
}

/** A Markdown account of a failed verification, for the work item. */
export function describeFailure(result: VerificationResult): string {
  const failed = result.steps.at(-1);
  if (!failed || failed.passed) {
    return 'Verification passed.';
  }
  const how = failed.timedOut
    ? result.timeoutMs !== undefined
      ? `did not finish within ${minutesText(result.timeoutMs)} and was stopped. A repo whose commands need longer can be given it with "Longest a setup or verification command may run"`
      : 'did not finish in time and was stopped'
    : failed.exitCode === null
      ? 'could not be run'
      : `exited with code ${failed.exitCode}`;
  const before = result.steps.slice(0, -1).map((step) => `\`${step.command}\``);
  // A command that failed because the sandbox refused it a host says which, and what lets it through.
  const refused = refusedHostsNote(failed.refusedHosts, 'commands');
  return [
    `\`${failed.command}\` ${how}.${before.length > 0 ? ` Passed before it: ${before.join(', ')}.` : ''}`,
    ...(refused ? ['', refused] : []),
    ...(failed.killed ? ['', KILLED_NOTE] : []),
    '',
    '```',
    failed.outputTail || '(no output)',
    '```',
  ].join('\n');
}

/**
 * Whether a process of a command was killed with SIGKILL that the factory did not send: not on a
 * time-out (the factory stops a command with SIGKILL then), but with the shell's exit code 137
 * (128 + 9), or a line of its output that says so, as bash ("Killed"), cargo ("signal: 9,
 * SIGKILL: kill") and Node ("SIGKILL") write it. On Linux that is most often the kernel's
 * out-of-memory killer; nothing here can tell it for certain, so the note only says so.
 */
export function killedBySignal(result: Pick<CommandResult, 'exitCode' | 'output' | 'timedOut'>): boolean {
  if (result.timedOut) {
    return false;
  }
  if (result.exitCode === 137) {
    return true;
  }
  return /\bSIGKILL\b|\bsignal: 9\b|^.*\d+\s+Killed\b|^Killed$/m.test(result.output.replace(/\r\n/g, '\n'));
}

/** What a failed command whose process was killed (`killedBySignal`) adds to its account. */
export const KILLED_NOTE =
  'A process of this command was killed with SIGKILL, which the factory did not send. On Linux that is most often the kernel stopping it because the machine ran out of memory: `journalctl -k | grep -i "out of memory"` on the factory\'s machine says whether it was. Fewer jobs at once, more memory or swap, or a lighter build help (see "Memory for heavy builds" in the Linux playbook).';

/** A time limit in words: whole minutes as minutes, anything shorter as seconds. */
function minutesText(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) {
    const minutes = ms / 60_000;
    return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  }
  const seconds = Math.round(ms / 1000);
  return seconds === 1 ? '1 second' : `${seconds} seconds`;
}

/** The last `TAIL_LINES` lines of a command's output, each line too long cut short (`cutLongLines`). */
function tail(output: string): string {
  const lines = output.replace(/\r\n/g, '\n').trimEnd().split('\n');
  if (lines.length <= TAIL_LINES) {
    return cutLongLines(lines.join('\n'));
  }
  return cutLongLines([`(the last ${TAIL_LINES} of ${lines.length} lines)`, ...lines.slice(-TAIL_LINES)].join('\n'));
}
