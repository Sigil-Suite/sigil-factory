// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';

/**
 * The cgroup kept for a job's processes, with no I/O (bug 699). Where systemd delegates the
 * service's cgroup to it (`Delegate=yes` in `deploy/sigil-factory.service`), the service makes
 * two cgroups under its own: `service`, which it moves itself into, and `jobs`, which each
 * job process moves itself into as it starts (`JOIN_CGROUP_SCRIPT` in `priority.ts`). Under
 * cgroup v2 a cgroup with processes of its own cannot share out memory or I/O to cgroups under
 * it, hence the two. The `jobs` cgroup gets:
 *
 * - `memory.high`, the machine's memory less a reserve for the service and the system
 *   (`jobsMemoryHigh`). Past it the kernel takes memory back from the jobs first, their page
 *   cache before anything else, and slows them, rather than evicting the service's memory or
 *   swapping it out. A build's page cache, and the copy of a warm cache into a job's
 *   workspace, otherwise fill the whole of memory.
 * - `io.prio.class` `idle`, so that every request of the jobs', the writes the kernel flushes
 *   later from their page cache included, is served after the service's under an I/O
 *   scheduler that honours I/O priorities (`mq-deadline`, `bfq`; the install script chooses
 *   `mq-deadline` for a disk left at `none`). `ionice` gives only a process's own reads and
 *   direct writes that class.
 *
 * Only the memory and I/O controllers are switched on: with the CPU controller too, a job's
 * processes would be weighed against the service as one group, and their niceness, which
 * already keeps them behind it, would count only among themselves.
 */

/** The cgroup v2 file system, where the kernel shows every cgroup. */
export const CGROUP_ROOT = '/sys/fs/cgroup';

/** The names of the two cgroups the service makes under its own. */
export const JOB_CGROUPS = { service: 'service', jobs: 'jobs' } as const;

/** The controllers switched on for them, where the kernel has them. */
export const JOB_CGROUP_CONTROLLERS = ['memory', 'io'] as const;

/** The I/O class of every request of the jobs' cgroup. */
export const JOBS_IO_CLASS = 'idle';

const GIB = 1024 ** 3;
const PAGE = 4096;

/**
 * The memory kept back from the jobs for the service and the system: a quarter of the
 * machine's, but at least 1 GB and at most 4 GB. The service itself uses a few hundred MB.
 */
export function memoryReserve(totalBytes: number): number {
  return Math.min(Math.max(totalBytes / 4, GIB), 4 * GIB);
}

/** The jobs' `memory.high`: the machine's memory less the reserve, in whole pages, and never under 512 MB. */
export function jobsMemoryHigh(totalBytes: number): number {
  const bytes = Math.max(totalBytes - memoryReserve(totalBytes), GIB / 2);
  return Math.floor(bytes / PAGE) * PAGE;
}

/** The service's own cgroup, from `/proc/self/cgroup`: the path after `0::`, cgroup v2's one line, or null under cgroup v1 alone. */
export function ownCgroup(procSelfCgroup: string): string | null {
  const line = procSelfCgroup.split('\n').find((each) => each.startsWith('0::'));
  const own = line?.slice(3).trim();
  return own && own.startsWith('/') ? own : null;
}

/** What the service does to its cgroup: where the two cgroups are, what it switches on, and what the jobs' is set to. */
export interface JobCgroupPlan {
  /** The service's own cgroup's folder, which systemd delegated to it. */
  own: string;
  service: string;
  jobs: string;
  /** The controllers to switch on for the two, as written to the own cgroup's `cgroup.subtree_control`. */
  enable: string[];
  /** Each file of the jobs' cgroup to write, and the value, for the controllers switched on. */
  limits: { file: string; value: string }[];
}

/**
 * The plan for a service in `own` (a path from `ownCgroup`), whose cgroup has `controllers`
 * (its `cgroup.controllers`), on a machine with `totalMemory` bytes.
 */
export function jobCgroupPlan(input: { root?: string; own: string; controllers: string; totalMemory: number }): JobCgroupPlan {
  const folder = path.posix.join(input.root ?? CGROUP_ROOT, input.own);
  const available = new Set(input.controllers.split(/\s+/).filter(Boolean));
  const enable = JOB_CGROUP_CONTROLLERS.filter((controller) => available.has(controller));
  return {
    own: folder,
    service: path.posix.join(folder, JOB_CGROUPS.service),
    jobs: path.posix.join(folder, JOB_CGROUPS.jobs),
    enable: [...enable],
    limits: [
      ...(available.has('memory') ? [{ file: 'memory.high', value: String(jobsMemoryHigh(input.totalMemory)) }] : []),
      ...(available.has('io') ? [{ file: 'io.prio.class', value: JOBS_IO_CLASS }] : []),
    ],
  };
}

/** The process ids in a `cgroup.procs` file, one a line. */
export const processIds = (procs: string) => procs.split('\n').map((line) => line.trim()).filter((line) => /^\d+$/.test(line));

/** How the jobs' cgroup ended up, for the log at start-up. */
export type JobCgroupOutcome =
  | { kind: 'off' }
  | { kind: 'unavailable'; why: string }
  | {
      kind: 'set-up';
      /** The jobs' cgroup's folder. */
      jobs: string;
      /** Its `cgroup.procs`, which a job process writes itself into (`PriorityTools.cgroup`). */
      procs: string;
      /** The controllers switched on, the limits set, and what could not be done. */
      enabled: string[];
      limits: { file: string; value: string }[];
      problems: string[];
    };

/** One sentence about the jobs' cgroup, for the log at start-up. */
export function jobCgroupWords(outcome: JobCgroupOutcome): string {
  switch (outcome.kind) {
    case 'off':
      return "job processes share the service's cgroup: the unit does not delegate its cgroup to the service (SIGIL_FACTORY_JOB_CGROUP is not set)";
    case 'unavailable':
      return `job processes share the service's cgroup: ${outcome.why}`;
    case 'set-up': {
      const limits = outcome.limits.map((limit) => (limit.file === 'memory.high' ? `memory.high ${Math.round(Number(limit.value) / 1024 ** 2)} MB` : `${limit.file} ${limit.value}`));
      const set = limits.length > 0 ? `, with ${limits.join(' and ')}` : ', with no limit set';
      const problems = outcome.problems.length > 0 ? `; ${outcome.problems.join('; ')}` : '';
      return `job processes run in a cgroup of their own, ${outcome.jobs}${set}${problems}`;
    }
  }
}
