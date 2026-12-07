// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { SIMPLE_SETTINGS, type CapacityBasis, type MachineCapacityView, type Resources } from '@sigil-factory/shared';

/**
 * How many jobs at once the machine the factory runs on is good for, as functions with no I/O:
 * reading a cgroup's limits from the text of its files, what the factory may use once they are
 * applied, what one job needs, from assumptions or from what recent jobs were measured to use,
 * and the recommendation. `machine.ts` reads the machine and `job-meter.ts` measures the jobs.
 */

const MB = 1024 * 1024;

/**
 * What one job is taken to need before enough jobs have been measured. Most of a job's time is
 * spent waiting on Claude: a reference suite run on WSL, up to 2 jobs at once, peaked at about
 * 611 MB for the whole service and took about 9 CPU-seconds in all. Half a CPU leaves room for
 * the repo's setup and verification commands, which are the busy part of a job, and 1 GB for
 * the agent's Claude Code process with a build or a test run beside it.
 */
export const ASSUMED_PER_JOB: Resources = { cpus: 0.5, memoryMb: 1024 };

/** What is kept for the factory's own process, its database, and the system: one CPU and 1 GB, whatever the jobs need. */
export const RESERVED: Resources = { cpus: 1, memoryMb: 1024 };

/** How many recent jobs with figures it takes before they replace the assumptions: fewer would let one odd job decide. */
export const MEASURED_JOBS_NEEDED = 10;
/** How far back a job counts as recent: long enough to gather jobs, short enough to follow a change in the repos' work. */
export const MEASURED_DAYS = 30;
/** The share of measured jobs whose peak memory the need covers: one job in ten may need more, and the reserve absorbs it. */
export const MEMORY_PERCENTILE = 0.9;
/**
 * The least a job is taken to need, however little the measured jobs used: below these the
 * recommendation would trust a run of small jobs too far.
 */
export const LEAST_PER_JOB: Resources = { cpus: 0.1, memoryMb: 256 };

/** The range the recommendation is kept in, which is the setting's own. */
const { min: LEAST_JOBS, max: MOST_JOBS } = SIMPLE_SETTINGS.jobsAtOnce;

/**
 * The CPUs a cgroup v2 `cpu.max` allows: its quota over its period, `"150000 100000"` being 1.5
 * CPUs. Null for `"max …"`, no quota, and for text that is not one.
 */
export function parseCpuMax(text: string | null): number | null {
  const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(text ?? '');
  if (!match) {
    return null;
  }
  const [quota, period] = [Number(match[1]), Number(match[2])];
  return quota > 0 && period > 0 ? quota / period : null;
}

/** The bytes a cgroup v2 `memory.max` allows. Null for `"max"`, no limit, and for text that is not a number of bytes. */
export function parseMemoryMax(text: string | null): number | null {
  const match = /^\s*(\d+)\s*$/.exec(text ?? '');
  const bytes = match ? Number(match[1]) : 0;
  return bytes > 0 && Number.isSafeInteger(bytes) ? bytes : null;
}

/** What the machine was read as: the host's CPUs and memory, and the text of the cgroup's two files, null where there is none (off Linux, or cgroup v1). */
export interface MachineReading {
  hostCpus: number;
  hostMemoryBytes: number;
  cpuMax: string | null;
  memoryMax: string | null;
}

/** What the factory may use: the host's CPUs and memory, each capped by the cgroup's limit where that is set. */
export type MachineResources = Pick<MachineCapacityView, 'cpus' | 'memoryMb' | 'hostCpus' | 'hostMemoryMb' | 'cgroupCpus' | 'cgroupMemoryMb'>;

export function machineResources(reading: MachineReading): MachineResources {
  const cgroupCpus = parseCpuMax(reading.cpuMax);
  const cgroupBytes = parseMemoryMax(reading.memoryMax);
  const hostMemoryMb = Math.floor(reading.hostMemoryBytes / MB);
  const cgroupMemoryMb = cgroupBytes === null ? null : Math.floor(cgroupBytes / MB);
  return {
    cpus: cgroupCpus === null ? reading.hostCpus : Math.min(reading.hostCpus, cgroupCpus),
    memoryMb: cgroupMemoryMb === null ? hostMemoryMb : Math.min(hostMemoryMb, cgroupMemoryMb),
    hostCpus: reading.hostCpus,
    hostMemoryMb,
    cgroupCpus,
    cgroupMemoryMb,
  };
}

/** What one finished job was measured to use, with how long it ran. */
export interface JobFigures {
  peakMemoryMb: number;
  cpuSeconds: number;
  durationMs: number;
}

/** The value at or below which `share` of the values lie, by nearest rank. The values are not empty. */
function percentile(values: number[], share: number): number {
  const sorted = [...values].sort((one, other) => one - other);
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)]!;
}

/**
 * What one job is taken to need: from the recent jobs' figures once there are enough of them
 * (`MEASURED_JOBS_NEEDED`), the memory that 9 in 10 of them stayed within and their average
 * CPU use (CPU time over how long each ran), each at least `LEAST_PER_JOB`; otherwise the
 * starting assumptions. A job that ran for no time at all is left out.
 */
export function perJobNeeds(figures: readonly JobFigures[]): { perJob: Resources; basis: CapacityBasis } {
  const usable = figures.filter((job) => job.durationMs > 0 && job.peakMemoryMb >= 0 && job.cpuSeconds >= 0);
  if (usable.length < MEASURED_JOBS_NEEDED) {
    return { perJob: ASSUMED_PER_JOB, basis: { kind: 'assumed' } };
  }
  const memoryMb = percentile(
    usable.map((job) => job.peakMemoryMb),
    MEMORY_PERCENTILE,
  );
  const cpus = usable.reduce((sum, job) => sum + job.cpuSeconds / (job.durationMs / 1000), 0) / usable.length;
  return {
    perJob: { cpus: Math.max(LEAST_PER_JOB.cpus, cpus), memoryMb: Math.max(LEAST_PER_JOB.memoryMb, memoryMb) },
    basis: { kind: 'measured', jobs: usable.length },
  };
}

/** How many times `need` fits in what is left of `have` once `kept` is taken out; a hair is added so that 7 / 0.5 is 14 and not 13.999. */
const fits = (have: number, kept: number, need: number) => Math.floor((have - kept) / need + 1e-9);

/**
 * The recommendation for the machine: as many jobs as both its CPUs and its memory hold, once
 * the reserve is kept, from 1 to 32. `tooSmall` says that not even one fits, which the
 * recommendation of 1 does not show.
 */
export function machineCapacity(machine: MachineResources, needs: { perJob: Resources; basis: CapacityBasis }): MachineCapacityView {
  const room = Math.min(fits(machine.cpus, RESERVED.cpus, needs.perJob.cpus), fits(machine.memoryMb, RESERVED.memoryMb, needs.perJob.memoryMb));
  return {
    ...machine,
    perJob: needs.perJob,
    basis: needs.basis,
    reserved: RESERVED,
    recommended: Math.min(MOST_JOBS, Math.max(LEAST_JOBS, room)),
    tooSmall: room < 1,
  };
}
