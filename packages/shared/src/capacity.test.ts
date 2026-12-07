// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { basisWords, capacityFigures, capacityWarning, cpusWords, machineWords, memoryWords, recommendationWords, type MachineCapacityView } from './capacity.js';

/** 8 CPUs and 16 GB with no cgroup limit, by the starting assumptions: up to 14 jobs at once. */
const capacity = (over: Partial<MachineCapacityView> = {}): MachineCapacityView => ({
  cpus: 8,
  memoryMb: 16_384,
  hostCpus: 8,
  hostMemoryMb: 16_384,
  cgroupCpus: null,
  cgroupMemoryMb: null,
  perJob: { cpus: 0.5, memoryMb: 1024 },
  basis: { kind: 'assumed' },
  reserved: { cpus: 1, memoryMb: 1024 },
  recommended: 14,
  tooSmall: false,
  ...over,
});

describe('the words of the machine', () => {
  it('says CPUs and memory as a person reads them', () => {
    expect([cpusWords(1), cpusWords(0.5), cpusWords(1.5), cpusWords(8), cpusWords(0.46)]).toEqual(['1 CPU', '0.5 CPU', '1.5 CPUs', '8 CPUs', '0.5 CPU']);
    expect([memoryWords(512), memoryWords(1024), memoryWords(15_872), memoryWords(16_384)]).toEqual(['512 MB', '1 GB', '15.5 GB', '16 GB']);
    expect(machineWords(capacity())).toBe('8 CPUs and 16 GB available to the factory');
  });

  it('says what the recommendation is based on', () => {
    expect(basisWords({ kind: 'assumed' })).toBe('starting assumptions');
    expect(basisWords({ kind: 'measured', jobs: 37 })).toBe('37 recent jobs');
    expect(basisWords({ kind: 'measured', jobs: 1 })).toBe('1 recent job');
    expect(recommendationWords(capacity())).toBe('Recommended for this machine: up to 14, based on starting assumptions');
    expect(recommendationWords(capacity({ recommended: 9, basis: { kind: 'measured', jobs: 37 } }))).toBe('Recommended for this machine: up to 9, based on 37 recent jobs');
  });

  it('gives the figures behind it: what the factory may use, what a job needs and what is kept', () => {
    expect(capacityFigures(capacity())).toBe(
      '8 CPUs and 16 GB available to the factory. Each job is taken to need 0.5 CPU and 1 GB, the starting assumptions until at least 10 recent jobs have been measured; 1 CPU and 1 GB are kept for the factory and the system. The disk is not counted: jobs that write large build output may need fewer at once on a slow disk.',
    );
    expect(capacityFigures(capacity({ perJob: { cpus: 0.2, memoryMb: 600 }, basis: { kind: 'measured', jobs: 12 } }))).toContain('Each job is taken to need 0.2 CPU and 600 MB, from the 12 recent jobs measured: their average CPU use and the memory 9 in 10 of them stayed within;');
  });

  it("names a cgroup's limits where they are lower than the host's", () => {
    const limited = capacity({ cpus: 4, memoryMb: 6144, hostCpus: 24, hostMemoryMb: 65_536, cgroupCpus: 4, cgroupMemoryMb: 6144 });
    expect(capacityFigures(limited)).toMatch(/^4 CPUs and 6 GB available to the factory \(24 CPUs on the host, limited to 4 CPUs; 64 GB on the host, limited to 6 GB\)\. /);
    expect(capacityFigures(capacity({ cgroupCpus: 16, cgroupMemoryMb: 32_768 }))).toMatch(/^8 CPUs and 16 GB available to the factory\. /);
  });
});

describe('the warning of the machine', () => {
  it('is nothing while the number is within the recommendation', () => {
    expect(capacityWarning(2, capacity())).toBeNull();
    expect(capacityWarning(14, capacity())).toBeNull();
  });

  it('says the number is above the recommendation', () => {
    expect(capacityWarning(15, capacity())).toBe('Jobs at once is 15, above the 14 recommended for this machine (8 CPUs and 16 GB available to the factory). Jobs may run slowly, or fail for lack of memory.');
  });

  it('says the machine is too small even for one job, whatever the number', () => {
    const small = capacity({ cpus: 1, memoryMb: 1536, hostCpus: 1, hostMemoryMb: 1536, recommended: 1, tooSmall: true });
    for (const jobs of [1, 2]) {
      expect(capacityWarning(jobs, small)).toBe('This machine has too little for even one job by starting assumptions: 1 CPU and 1.5 GB available to the factory. Jobs may run slowly, or fail for lack of memory.');
    }
  });
});
