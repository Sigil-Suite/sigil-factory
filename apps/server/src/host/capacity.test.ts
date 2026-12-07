// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ASSUMED_PER_JOB, LEAST_PER_JOB, machineCapacity, machineResources, MEASURED_JOBS_NEEDED, parseCpuMax, parseMemoryMax, perJobNeeds, RESERVED, type JobFigures, type MachineReading } from './capacity.js';

const GB = 2 ** 30;
const MB = 2 ** 20;

/** A host of `cpus` CPUs and `gb` GB, with no cgroup limit unless one is given. */
const host = (cpus: number, gb: number, cgroup: Partial<Pick<MachineReading, 'cpuMax' | 'memoryMax'>> = {}): MachineReading => ({ hostCpus: cpus, hostMemoryBytes: gb * GB, cpuMax: null, memoryMax: null, ...cgroup });

/** The recommendation for a machine by the starting assumptions. */
const assumed = (reading: MachineReading) => machineCapacity(machineResources(reading), perJobNeeds([]));

/** `count` jobs that each held `memoryMb` at most and used `cpu` of a CPU over a minute. */
const jobs = (count: number, memoryMb: number, cpu: number): JobFigures[] => Array.from({ length: count }, () => ({ peakMemoryMb: memoryMb, cpuSeconds: cpu * 60, durationMs: 60_000 }));

describe("a cgroup's CPU quota", () => {
  it('is its quota over its period', () => {
    expect(parseCpuMax('400000 100000')).toBe(4);
    expect(parseCpuMax('150000 100000\n')).toBe(1.5);
    expect(parseCpuMax('50000 100000')).toBe(0.5);
  });

  it('is none for "max", and for text that is not a quota', () => {
    for (const text of ['max 100000', 'max', '', '100000', '0 100000', '100000 0', 'abc def', '-5 100000', '1.5 100000', null]) {
      expect(parseCpuMax(text), String(text)).toBeNull();
    }
  });
});

describe("a cgroup's memory limit", () => {
  it('is its number of bytes', () => {
    expect(parseMemoryMax('8589934592\n')).toBe(8 * GB);
    expect(parseMemoryMax('  1048576 ')).toBe(MB);
  });

  it('is none for "max", and for text that is not a number of bytes', () => {
    for (const text of ['max', 'max\n', '', '0', '-1', '12 GB', '1e9', '99999999999999999999', null]) {
      expect(parseMemoryMax(text), String(text)).toBeNull();
    }
  });
});

describe('what the factory may use', () => {
  it("is the host's CPUs and memory where no cgroup limits them", () => {
    expect(machineResources(host(8, 16))).toEqual({ cpus: 8, memoryMb: 16_384, hostCpus: 8, hostMemoryMb: 16_384, cgroupCpus: null, cgroupMemoryMb: null });
  });

  it("is a cgroup's limits where they are lower than the host's, as in a container or the WSL VM", () => {
    expect(machineResources(host(24, 64, { cpuMax: '400000 100000', memoryMax: String(6 * GB) }))).toEqual({ cpus: 4, memoryMb: 6144, hostCpus: 24, hostMemoryMb: 65_536, cgroupCpus: 4, cgroupMemoryMb: 6144 });
  });

  it("is the host's where a cgroup's limits are higher, or none", () => {
    expect(machineResources(host(4, 8, { cpuMax: '800000 100000', memoryMax: String(32 * GB) }))).toMatchObject({ cpus: 4, memoryMb: 8192, cgroupCpus: 8, cgroupMemoryMb: 32_768 });
    expect(machineResources(host(4, 8, { cpuMax: 'max 100000', memoryMax: 'max' }))).toMatchObject({ cpus: 4, memoryMb: 8192, cgroupCpus: null, cgroupMemoryMb: null });
  });

  it('ignores files it cannot read as limits', () => {
    expect(machineResources(host(4, 8, { cpuMax: 'garbage', memoryMax: 'garbage' }))).toMatchObject({ cpus: 4, memoryMb: 8192, cgroupCpus: null, cgroupMemoryMb: null });
  });
});

describe('the recommendation by the starting assumptions', () => {
  it('takes a job to need half a CPU and 1 GB, and keeps one CPU and 1 GB', () => {
    expect(ASSUMED_PER_JOB).toEqual({ cpus: 0.5, memoryMb: 1024 });
    expect(RESERVED).toEqual({ cpus: 1, memoryMb: 1024 });
    expect(assumed(host(8, 16))).toMatchObject({ perJob: ASSUMED_PER_JOB, reserved: RESERVED, basis: { kind: 'assumed' } });
  });

  it.each([
    [8, 16, 14],
    [4, 8, 6],
    [24, 15, 14],
    [2, 2, 1],
  ])('is %d CPUs and %d GB: up to %d', (cpus, gb, recommended) => {
    expect(assumed(host(cpus, gb))).toMatchObject({ recommended, tooSmall: false });
  });

  it("follows a cgroup's limits lower than the host's", () => {
    // 4 CPUs of 24 hold 6 jobs; 6 GB of 64 holds 5.
    expect(assumed(host(24, 64, { cpuMax: '400000 100000', memoryMax: String(6 * GB) }))).toMatchObject({ cpus: 4, memoryMb: 6144, recommended: 5 });
    // A quota of a CPU and a half holds one job.
    expect(assumed(host(16, 64, { cpuMax: '150000 100000' }))).toMatchObject({ recommended: 1, tooSmall: false });
  });

  it('is at most 32, however large the machine', () => {
    expect(assumed(host(128, 512))).toMatchObject({ recommended: 32, tooSmall: false });
  });

  it('is at least 1, and says so when the machine is too small even for that', () => {
    expect(assumed(host(1, 16))).toMatchObject({ recommended: 1, tooSmall: true });
    expect(assumed(host(8, 1.5))).toMatchObject({ recommended: 1, tooSmall: true });
    expect(assumed(host(16, 64, { cpuMax: '100000 100000' }))).toMatchObject({ recommended: 1, tooSmall: true });
  });
});

describe('the recommendation from recent jobs', () => {
  it(`keeps to the starting assumptions until ${MEASURED_JOBS_NEEDED} jobs have figures`, () => {
    expect(perJobNeeds(jobs(MEASURED_JOBS_NEEDED - 1, 300, 0.2))).toEqual({ perJob: ASSUMED_PER_JOB, basis: { kind: 'assumed' } });
    expect(perJobNeeds(jobs(MEASURED_JOBS_NEEDED, 300, 0.2)).basis).toEqual({ kind: 'measured', jobs: MEASURED_JOBS_NEEDED });
  });

  it('takes the memory 9 in 10 of them stayed within, and their average CPU use', () => {
    // Nine jobs at 400 to 800 MB, one at 3 GB: 9 in 10 stayed within 800 MB.
    const figures = [...[400, 450, 500, 550, 600, 650, 700, 750, 800].map((peakMemoryMb) => ({ peakMemoryMb, cpuSeconds: 30, durationMs: 60_000 })), { peakMemoryMb: 3072, cpuSeconds: 6, durationMs: 60_000 }];
    const needs = perJobNeeds(figures);
    expect(needs.perJob.memoryMb).toBe(800);
    // Nine at half a CPU and one at a tenth: 0.46 on average.
    expect(needs.perJob.cpus).toBeCloseTo(0.46, 5);
    expect(needs.basis).toEqual({ kind: 'measured', jobs: 10 });
  });

  it('takes a job to need at least 256 MB and a tenth of a CPU, however little they used', () => {
    expect(LEAST_PER_JOB).toEqual({ cpus: 0.1, memoryMb: 256 });
    expect(perJobNeeds(jobs(12, 40, 0.01)).perJob).toEqual({ cpus: 0.1, memoryMb: 256 });
  });

  it('leaves out a job that ran for no time at all', () => {
    const figures = [...jobs(9, 500, 0.2), { peakMemoryMb: 500, cpuSeconds: 1, durationMs: 0 }];
    expect(perJobNeeds(figures).basis).toEqual({ kind: 'assumed' });
  });

  it('recommends by them, and says how many jobs it is based on', () => {
    const needs = perJobNeeds(jobs(37, 600, 0.25));
    // 8 CPUs less 1 hold 28 jobs of a quarter CPU; 16 GB less 1 hold 25 jobs of 600 MB.
    expect(machineCapacity(machineResources(host(8, 16)), needs)).toMatchObject({ recommended: 25, basis: { kind: 'measured', jobs: 37 }, perJob: { cpus: 0.25, memoryMb: 600 } });
  });
});
