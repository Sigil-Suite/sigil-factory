// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * The priority a job's processes start at, with no I/O. On Linux every process the factory
 * starts for a job (its agent's Claude Code process, and the shell of each setup, verification
 * and warm-up command) is launched through `nice` and `ionice`, so it and everything it starts
 * (cargo, rustc, the sandbox around a command) run at CPU niceness 10 and in the idle I/O class.
 * The service itself keeps its own priority, so its database writes, the dashboard and the
 * polls are not held up behind a job's build (bug 699). Elsewhere, or where a tool is missing,
 * a process starts as before, or with only the tool there is.
 *
 * Where the service runs with its cgroup delegated to it (`job-cgroup.ts`), each such process
 * also moves itself into the cgroup kept for jobs before anything else starts, so that the
 * page cache a build fills is reclaimed from the jobs before the service's memory is.
 */

/** The CPU niceness a job's processes start at. */
export const JOB_NICENESS = 10;

/** The idle I/O class (`ionice -c 3`): the disk serves a job's processes when nothing else waits for it. */
export const IDLE_IO_CLASS = 3;

/** What the machine has to lower a process's priority with: the path of each tool, or null when it has none. */
export interface PriorityTools {
  platform: NodeJS.Platform;
  nice: string | null;
  ionice: string | null;
  /**
   * The `cgroup.procs` file of the cgroup kept for jobs (`setUpJobCgroup`), which each job
   * process writes itself into as it starts; none where the service has no such cgroup.
   */
  cgroup?: string | null;
}

/** The shell that moves a job's process into the jobs' cgroup before it becomes the command. */
export const CGROUP_SHELL = '/bin/sh';

/**
 * What that shell runs: it writes its own process id into the cgroup's `cgroup.procs` (its
 * `$0`), then replaces itself with what follows. A write the kernel refuses (the cgroup gone)
 * leaves the process where it was, and the command still runs.
 */
export const JOIN_CGROUP_SCRIPT = '{ echo $$ > "$0"; } 2>/dev/null; exec "$@"';

/** A program and its arguments, as `spawn` takes them. */
export interface Argv {
  command: string;
  args: string[];
}

/**
 * The tools on this platform, found with `find` (a program's path on the PATH, or null). Only
 * Linux is looked at: macOS has `nice` but no `ionice`, and Windows neither.
 */
export function priorityTools(platform: NodeJS.Platform, find: (program: string) => string | null): PriorityTools {
  if (platform !== 'linux') {
    return { platform, nice: null, ionice: null };
  }
  return { platform, nice: find('nice'), ionice: find('ionice') };
}

/** Whether a job's processes start at a lower priority than the service's on this machine. */
export function lowersPriority(tools: PriorityTools): boolean {
  return tools.platform === 'linux' && (tools.nice !== null || tools.ionice !== null || Boolean(tools.cgroup));
}

/**
 * What to spawn to run `command` with `args` at a job's priority. Each tool sets its priority
 * and replaces itself with what follows (exec), so the process spawned is the command itself:
 * its process id, its signals and its exit code are the command's. `ionice -t` runs the command
 * even where the kernel refuses the class, rather than failing it. With the jobs' cgroup, a
 * shell first moves the process into it (`JOIN_CGROUP_SCRIPT`). Unchanged off Linux.
 */
export function lowPriorityArgv(command: string, args: readonly string[], tools: PriorityTools): Argv {
  if (!lowersPriority(tools)) {
    return { command, args: [...args] };
  }
  const prefix: string[] = [];
  if (tools.cgroup) {
    prefix.push(CGROUP_SHELL, '-c', JOIN_CGROUP_SCRIPT, tools.cgroup);
  }
  if (tools.nice !== null) {
    prefix.push(tools.nice, '-n', String(JOB_NICENESS));
  }
  if (tools.ionice !== null) {
    prefix.push(tools.ionice, '-c', String(IDLE_IO_CLASS), '-t');
  }
  return { command: prefix[0]!, args: [...prefix.slice(1), command, ...args] };
}

/** What a sentence about the priority job processes start at says, for the log at start-up. */
export function priorityWords(tools: PriorityTools): string {
  if (tools.platform !== 'linux') {
    return `job processes start at the service's own priority: lowering it is done on Linux only, and this is ${tools.platform}`;
  }
  const missing = [tools.nice === null ? 'nice' : null, tools.ionice === null ? 'ionice' : null].filter((name) => name !== null);
  const inCgroup = tools.cgroup ? ", in the jobs' own cgroup" : '';
  if (missing.length === 2) {
    return `job processes start at the service's own priority${inCgroup}: neither nice nor ionice is on the PATH`;
  }
  const parts = [tools.nice !== null ? `CPU niceness ${JOB_NICENESS}` : null, tools.ionice !== null ? 'the idle I/O class' : null].filter((part) => part !== null);
  const without = missing.length > 0 ? ` (${missing[0]} is not on the PATH)` : '';
  return `job processes start at ${parts.join(' and ')}${without}${inCgroup}`;
}

/** The most of Claude Code's last words kept, as the Agent SDK keeps them. */
export const STDERR_TAIL_CHARS = 2048;

/** The tail of a process's error output with `chunk` added, no longer than `STDERR_TAIL_CHARS`. */
export function keepStderrTail(tail: string, chunk: string): string {
  const joined = tail + chunk;
  return joined.length > STDERR_TAIL_CHARS ? joined.slice(-STDERR_TAIL_CHARS) : joined;
}

const BARE_EXIT = /^Claude Code process (exited with code|terminated by signal) \S+$/;

/**
 * The Agent SDK's error for a Claude Code process that ended, with the end of its error output
 * added as the SDK's own spawn adds it (". stderr: …"). The SDK keeps that output only for a
 * process it spawned itself, so it is added back for one the factory spawned at a job's
 * priority. Any other message is returned as it is.
 */
export function withStderrTail(message: string, tail: string): string {
  const said = tail.trim();
  return BARE_EXIT.test(message) && said ? `${message}. stderr: ${said}` : message;
}
