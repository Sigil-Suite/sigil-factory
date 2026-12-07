// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * What the machine the factory runs on offers it, how many jobs at once that is good for, and
 * the words the Settings and Health screens and the admin command say it in. The server reads
 * the machine and works out the recommendation (`apps/server/src/host/capacity.ts`); these are
 * only its shape and its words, so that every place says it the same way.
 */

/** CPUs and memory, as one job needs them or as the factory keeps for itself. */
export interface Resources {
  cpus: number;
  memoryMb: number;
}

/** Where what one job needs was taken from: the starting assumptions, or the figures of recent jobs. */
export type CapacityBasis = { kind: 'assumed' } | { kind: 'measured'; jobs: number };

export interface MachineCapacityView {
  /** The CPUs the factory may use: the host's, or a cgroup's CPU quota where that is lower. */
  cpus: number;
  /** The memory the factory may use, in MB: the host's, or a cgroup's memory limit where that is lower. */
  memoryMb: number;
  /** What the host has, before any cgroup limit. */
  hostCpus: number;
  hostMemoryMb: number;
  /** A cgroup's CPU quota and memory limit where one is set, otherwise null. */
  cgroupCpus: number | null;
  cgroupMemoryMb: number | null;
  /** What one job is taken to need, and where that comes from. */
  perJob: Resources;
  basis: CapacityBasis;
  /** What is kept for the factory itself and the system. */
  reserved: Resources;
  /** The most jobs at once recommended for the machine, from 1 to 32. */
  recommended: number;
  /** True when the machine has too little even for one job, by what a job is taken to need. */
  tooSmall: boolean;
}

/** A number with at most one decimal, without a trailing `.0`: 1.5, 16. */
const short = (value: number) => String(Math.round(value * 10) / 10);

/** CPUs in words: `1 CPU`, `0.5 CPU`, `8 CPUs`. */
export const cpusWords = (cpus: number) => `${short(cpus)} ${cpus > 1 ? 'CPUs' : 'CPU'}`;

/** Memory in words: `512 MB` below a GB, and `16 GB` or `15.5 GB` from one GB on. */
export const memoryWords = (memoryMb: number) => (memoryMb < 1024 ? `${Math.round(memoryMb)} MB` : `${short(memoryMb / 1024)} GB`);

/** What the factory may use, in words: "8 CPUs and 16 GB available to the factory". */
export const machineWords = (capacity: Pick<MachineCapacityView, 'cpus' | 'memoryMb'>) => `${cpusWords(capacity.cpus)} and ${memoryWords(capacity.memoryMb)} available to the factory`;

/** Where the needs of a job come from, in words: "starting assumptions", or "37 recent jobs". */
export const basisWords = (basis: CapacityBasis) => (basis.kind === 'assumed' ? 'starting assumptions' : `${basis.jobs} recent ${basis.jobs === 1 ? 'job' : 'jobs'}`);

/** The recommendation in words: "Recommended for this machine: up to 14, based on starting assumptions". */
export const recommendationWords = (capacity: Pick<MachineCapacityView, 'recommended' | 'basis'>) => `Recommended for this machine: up to ${capacity.recommended}, based on ${basisWords(capacity.basis)}`;

/**
 * How the recommendation is worked out, in words, for behind an Info button and for the admin
 * command: what the factory may use, a cgroup's limits where they are lower than the host's,
 * what one job is taken to need and what is kept for the factory and the system, and that the
 * disk is not counted: a slow disk can hold jobs back while CPU and memory are spare.
 */
export function capacityFigures(capacity: MachineCapacityView): string {
  const capped = [
    capacity.cgroupCpus !== null && capacity.cgroupCpus < capacity.hostCpus ? `${cpusWords(capacity.hostCpus)} on the host, limited to ${cpusWords(capacity.cgroupCpus)}` : null,
    capacity.cgroupMemoryMb !== null && capacity.cgroupMemoryMb < capacity.hostMemoryMb ? `${memoryWords(capacity.hostMemoryMb)} on the host, limited to ${memoryWords(capacity.cgroupMemoryMb)}` : null,
  ].filter((part) => part !== null);
  const limits = capped.length > 0 ? ` (${capped.join('; ')})` : '';
  const needs =
    capacity.basis.kind === 'assumed'
      ? `Each job is taken to need ${cpusWords(capacity.perJob.cpus)} and ${memoryWords(capacity.perJob.memoryMb)}, the starting assumptions until at least 10 recent jobs have been measured`
      : `Each job is taken to need ${cpusWords(capacity.perJob.cpus)} and ${memoryWords(capacity.perJob.memoryMb)}, from the ${basisWords(capacity.basis)} measured: their average CPU use and the memory 9 in 10 of them stayed within`;
  return `${machineWords(capacity)}${limits}. ${needs}; ${cpusWords(capacity.reserved.cpus)} and ${memoryWords(capacity.reserved.memoryMb)} are kept for the factory and the system. The disk is not counted: jobs that write large build output may need fewer at once on a slow disk.`;
}

/**
 * What is to be warned of, given the number of jobs at once set: that the machine has too
 * little even for one job, or that the number is above the recommendation. Null when neither.
 */
export function capacityWarning(jobsAtOnce: number, capacity: MachineCapacityView): string | null {
  if (capacity.tooSmall) {
    return `This machine has too little for even one job by ${basisWords(capacity.basis)}: ${machineWords(capacity)}. Jobs may run slowly, or fail for lack of memory.`;
  }
  if (jobsAtOnce > capacity.recommended) {
    return `Jobs at once is ${jobsAtOnce}, above the ${capacity.recommended} recommended for this machine (${machineWords(capacity)}). Jobs may run slowly, or fail for lack of memory.`;
  }
  return null;
}
