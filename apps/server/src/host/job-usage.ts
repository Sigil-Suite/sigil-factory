// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * What a job's own processes used, worked out from samples of Linux's `/proc`, as functions
 * with no I/O: reading a process's `stat` and `status`, which processes are the job's, and the
 * peak memory and the CPU time of the samples taken. `job-meter.ts` takes the samples.
 *
 * A job's processes are those the factory started for it, its agent's Claude Code process and
 * the shells of its setup and verification commands, which are the factory's own children and
 * run in the job's folders, and every process under them. Once a process is the job's it stays
 * the job's while it lives, even when its parent ends before it.
 */

/** The clock ticks of a second in `/proc`'s CPU times: `USER_HZ`, which Linux keeps at 100 on every architecture. */
export const TICKS_PER_SECOND = 100;

/** One process as its `/proc/<pid>/stat` gives it. */
export interface ProcStat {
  pid: number;
  ppid: number;
  /** When it started, in ticks after boot: with the pid, it tells a process from a later one given the same pid. */
  startTime: number;
  /** Its own CPU time, user and system, in ticks. */
  selfTicks: number;
  /** The CPU time of its children that ended and that it waited for, user and system, in ticks. */
  childTicks: number;
}

/** A process's key: its pid and when it started, so that a pid used again is another process. */
export const processKey = (stat: Pick<ProcStat, 'pid' | 'startTime'>) => `${stat.pid}/${stat.startTime}`;

/**
 * Reads `/proc/<pid>/stat`. Its second field, the command's name in parentheses, may hold
 * spaces and parentheses itself, so the fields are counted from the last `)`. Null for text
 * that is not one.
 */
export function parseProcStat(text: string): ProcStat | null {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) {
    return null;
  }
  const pid = Number(text.slice(0, open).trim());
  // After the name: the state (field 3), then field n at n - 3.
  const fields = text
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  const field = (n: number) => Number(fields[n - 3]);
  const values = [pid, field(4), field(14), field(15), field(16), field(17), field(22)];
  if (fields.length < 20 || !values.every((value) => Number.isSafeInteger(value) && value >= 0)) {
    return null;
  }
  const [, ppid, utime, stime, cutime, cstime, startTime] = values as [number, number, number, number, number, number, number];
  return { pid, ppid, startTime, selfTicks: utime + stime, childTicks: cutime + cstime };
}

/** The memory a process holds, in kB, from the `VmRSS` line of its `/proc/<pid>/status`. Zero without one: a process that has ended, or a kernel thread. */
export function parseVmRssKb(text: string): number {
  const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(text);
  return match ? Number(match[1]) : 0;
}

/** True when a path is one of the folders, or inside one: `/proc/<pid>/cwd` read against a job's workspace and home folder. */
export const inFolders = (path: string, folders: readonly string[]) => folders.some((folder) => path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`));

/**
 * The keys of a job's processes in a sample: those already the job's that are still there, the
 * new roots (the factory's children in the job's folders), and every process under any of them.
 */
export function jobProcesses(sample: readonly ProcStat[], members: ReadonlySet<string>, roots: ReadonlySet<string>): Set<string> {
  const found = new Set(sample.map(processKey).filter((key) => members.has(key) || roots.has(key)));
  const children = new Map<number, ProcStat[]>();
  for (const stat of sample) {
    children.set(stat.ppid, [...(children.get(stat.ppid) ?? []), stat]);
  }
  const pending = sample.filter((stat) => found.has(processKey(stat)));
  for (let next = pending.pop(); next; next = pending.pop()) {
    for (const child of children.get(next.pid) ?? []) {
      if (!found.has(processKey(child))) {
        found.add(processKey(child));
        pending.push(child);
      }
    }
  }
  return found;
}

/** One of a job's processes, as last seen. */
interface Tracked {
  /** Its parent's key, when the parent was the job's too when it was first seen; null for a root. */
  parent: string | null;
  selfTicks: number;
  childTicks: number;
  /** The number of the last sample it was seen in. */
  seen: number;
}

/** What the samples of one job have found so far. */
export interface JobUsageState {
  /** How many samples were taken. */
  samples: number;
  /** The most memory its processes held at once, in kB. */
  peakKb: number;
  processes: ReadonlyMap<string, Tracked>;
}

export const NO_USAGE: JobUsageState = { samples: 0, peakKb: 0, processes: new Map() };

/** A process of the job in one sample, with the memory it held. */
export interface Measured extends ProcStat {
  rssKb: number;
}

/** The state after one more sample, given the job's processes in it. */
export function observe(state: JobUsageState, members: readonly Measured[]): JobUsageState {
  const seen = state.samples + 1;
  const processes = new Map(state.processes);
  const keyOf = new Map(members.map((stat) => [stat.pid, processKey(stat)]));
  for (const stat of members) {
    const key = processKey(stat);
    const parent = processes.get(key)?.parent ?? keyOf.get(stat.ppid) ?? null;
    processes.set(key, { parent, selfTicks: stat.selfTicks, childTicks: stat.childTicks, seen });
  }
  const heldKb = members.reduce((sum, stat) => sum + stat.rssKb, 0);
  return { samples: seen, peakKb: Math.max(state.peakKb, heldKb), processes };
}

/** The keys of the job's processes so far, for the next sample. */
export const membersOf = (state: JobUsageState): Set<string> => new Set(state.processes.keys());

/**
 * The job's peak memory, in MB, and its CPU time, in seconds; null when no process of it was
 * ever seen. A process is counted by its own time and its ended children's, except one whose
 * parent, also the job's, was seen after it ended: the parent's children's time holds all of
 * it by then. What a process used after the last sample it was seen in is not counted, so the
 * CPU time is short by at most a sampling interval's worth for each process that ended.
 */
export function usageOf(state: JobUsageState): { peakMemoryMb: number; cpuSeconds: number } | null {
  if (state.processes.size === 0) {
    return null;
  }
  let ticks = 0;
  for (const tracked of state.processes.values()) {
    const parent = tracked.parent === null ? undefined : state.processes.get(tracked.parent);
    if (!parent || parent.seen <= tracked.seen) {
      ticks += tracked.selfTicks + tracked.childTicks;
    }
  }
  return { peakMemoryMb: Math.round(state.peakKb / 1024), cpuSeconds: ticks / TICKS_PER_SECOND };
}
