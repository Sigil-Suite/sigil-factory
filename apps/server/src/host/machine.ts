// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import type { MachineCapacityView } from '@sigil-factory/shared';
import type { JobRepository } from '../db/jobs.js';
import { machineCapacity, machineResources, MEASURED_DAYS, perJobNeeds, type MachineReading } from './capacity.js';

const DAY_MS = 24 * 60 * 60_000;

/** The cgroup v2 files of the factory's own cgroup, which hold a container's or a service's limits. Cgroup v1 is not read. */
export const CGROUP_CPU_MAX = '/sys/fs/cgroup/cpu.max';
export const CGROUP_MEMORY_MAX = '/sys/fs/cgroup/memory.max';

/** A file's text, or null when it cannot be read. */
const text = (file: string) => readFile(file, 'utf8').catch(() => null);

/**
 * Reads what the machine has: the CPUs Node may use and the memory the system reports, and on
 * Linux the cgroup's CPU quota and memory limit, so that a container or the WSL VM reports
 * what the factory may use and not the physical host. What it means is decided in `capacity.ts`.
 */
export async function readMachine(platform: NodeJS.Platform = process.platform): Promise<MachineReading> {
  const linux = platform === 'linux';
  const [cpuMax, memoryMax] = linux ? await Promise.all([text(CGROUP_CPU_MAX), text(CGROUP_MEMORY_MAX)]) : [null, null];
  return { hostCpus: os.availableParallelism(), hostMemoryBytes: os.totalmem(), cpuMax, memoryMax };
}

/**
 * How many jobs at once the machine is good for now: the machine as read, and what the jobs
 * that finished in the last `MEASURED_DAYS` days were measured to use.
 */
export async function currentCapacity(deps: { jobs: Pick<JobRepository, 'usageFiguresSince'>; now: number; read?: () => Promise<MachineReading> }): Promise<MachineCapacityView> {
  const [reading, figures] = await Promise.all([(deps.read ?? readMachine)(), deps.jobs.usageFiguresSince(deps.now - MEASURED_DAYS * DAY_MS)]);
  return machineCapacity(machineResources(reading), perJobNeeds(figures));
}
