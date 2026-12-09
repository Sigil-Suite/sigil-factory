// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * The command a failed pipeline step ran, read from the head of its log, with no I/O (bug 738):
 * a fix or an address job is given it, to run here before it pushes. What a step's log shows of
 * its command depends on its task, as seen live on 8 December 2026:
 * - The Command line task (`script:`) writes `Script contents:`, the script's lines, then the line
 *   that starts its output (build 551 of Sigil Factory CI).
 * - The Bash task (`bash:`) writes no script contents, only `[command]` lines that run the script
 *   it generated under the agent's `_temp` folder, and `pwd` (seen on another repo's Bash task).
 * - Other tasks (npm, dotnet and the like) write each program they start as a `[command]` line.
 * Where the log shows no command of its own, the answer is null, and the agent is told to find
 * the step by its name in the repo's pipeline definition.
 */

/** The most characters of a command passed on; a script longer than this is cut at its end. */
export const MAX_COMMAND_CHARS = 2_000;

/** The line a task writes before its script's output. */
const OUTPUT_START = /^=+ Starting Command Output =+$/;
/** The line the Command line task writes before the script's lines. */
const SCRIPT_CONTENTS = /^Script contents:\s*$/;
/** A program a task starts, as it writes it. */
const COMMAND_LINE = /^\[command\](.*)$/;
/** A script the task generated in the agent's temporary folder, whose name says nothing of what it runs. */
const GENERATED_SCRIPT = /[\\/]_temp[\\/][0-9a-f-]{36}\.(?:sh|ps1|cmd|bat)\b/i;
/** What the Bash task runs to find its working folder. */
const WORKING_FOLDER_PROBE = /\s-c\s+pwd\s*$/;

/** A command within the cap: cut at the end, saying so. */
const capped = (command: string) => (command.length > MAX_COMMAND_CHARS ? `${command.slice(0, MAX_COMMAND_CHARS)}\n(shortened)` : command);

/**
 * The command a step's log shows it ran, from its lines without their timestamps: the script the
 * Command line task shows, or else the last program a task started that is not a script it
 * generated or the Bash task's probe of its folder. Null when the log shows neither.
 */
export function stepCommand(lines: readonly string[]): string | null {
  const contents = lines.findIndex((line) => SCRIPT_CONTENTS.test(line.trim()));
  if (contents !== -1) {
    const after = lines.slice(contents + 1);
    const end = after.findIndex((line) => OUTPUT_START.test(line.trim()));
    const script = (end === -1 ? [] : after.slice(0, end)).join('\n').trim();
    if (script) {
      return capped(script);
    }
  }
  const started = lines
    .map((line) => COMMAND_LINE.exec(line.trim())?.[1]?.trim() ?? '')
    .filter((command) => command && !GENERATED_SCRIPT.test(command) && !WORKING_FOLDER_PROBE.test(command));
  return started.length > 0 ? capped(started.at(-1)!) : null;
}
