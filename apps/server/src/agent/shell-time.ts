// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Stage } from '@sigil-factory/shared';
import { OPEN_SHELL_STAGES } from './sandbox.js';

/**
 * How long the agent's own shell commands may run, with no I/O. Claude Code's Bash tool stops a
 * command after `BASH_DEFAULT_TIMEOUT_MS` unless the agent gives it a time of its own, and never
 * lets it run past `BASH_MAX_TIMEOUT_MS` (2 and 10 minutes when neither is set). The factory sets
 * both, in the settings layer it gives the agent, which ranks above the repo's own
 * `.claude/settings.json`, for the stages that run any command they choose: the most from the
 * setting `agentCommandMinutes`, the default the smaller of that and `SHELL_DEFAULT_MINUTES`.
 * The Bash tool's own description tells the agent both; the stage prompts say what to do about
 * a long build.
 */

/** How long a command given no time of its own may run, at most: long enough for most builds, short enough that a command that hangs does not hold the job for long. */
export const SHELL_DEFAULT_MINUTES = 10;

export interface ShellTimeLimits {
  /** For a command given no time of its own. */
  defaultMinutes: number;
  /** The most any command may be given. */
  maxMinutes: number;
}

/** The limits for a stage, or null for one whose shell runs only some commands (review, release notes) or none, which keep Claude Code's own. */
export function shellTimeLimits(stage: Stage, maxMinutes: number): ShellTimeLimits | null {
  if (!OPEN_SHELL_STAGES.includes(stage)) {
    return null;
  }
  return { defaultMinutes: Math.min(SHELL_DEFAULT_MINUTES, maxMinutes), maxMinutes };
}

const ms = (minutes: number) => String(minutes * 60_000);

/** The variables that set the limits, for the settings layer's `env`; none for a stage without them. */
export function shellTimeEnvironment(limits: ShellTimeLimits | null): Record<string, string> {
  return limits ? { BASH_DEFAULT_TIMEOUT_MS: ms(limits.defaultMinutes), BASH_MAX_TIMEOUT_MS: ms(limits.maxMinutes) } : {};
}
