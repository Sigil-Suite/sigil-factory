// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { jobCgroupPlan, jobCgroupWords, jobsMemoryHigh, memoryReserve, ownCgroup, processIds } from './job-cgroup.js';

const GIB = 1024 ** 3;

describe('ownCgroup', () => {
  it("reads the service's cgroup from cgroup v2's line", () => {
    expect(ownCgroup('0::/system.slice/sigil-factory.service\n')).toBe('/system.slice/sigil-factory.service');
    // A hybrid machine lists the v1 hierarchies too.
    expect(ownCgroup('12:pids:/system.slice/x.service\n1:name=systemd:/system.slice/x.service\n0::/system.slice/x.service')).toBe('/system.slice/x.service');
  });

  it('finds none under cgroup v1 alone, or in what is not a path', () => {
    expect(ownCgroup('12:pids:/system.slice/x.service\n1:name=systemd:/system.slice/x.service\n')).toBeNull();
    expect(ownCgroup('')).toBeNull();
    expect(ownCgroup('0::\n')).toBeNull();
  });
});

describe('the memory kept from the jobs', () => {
  it('keeps a quarter of memory for the service and the system, between 1 and 4 GB', () => {
    expect(memoryReserve(16 * GIB)).toBe(4 * GIB);
    expect(memoryReserve(8 * GIB)).toBe(2 * GIB);
    expect(memoryReserve(2 * GIB)).toBe(GIB);
    expect(memoryReserve(64 * GIB)).toBe(4 * GIB);
  });

  it('gives the jobs the rest, in whole pages, and never less than 512 MB', () => {
    expect(jobsMemoryHigh(16 * GIB)).toBe(12 * GIB);
    expect(jobsMemoryHigh(64 * GIB)).toBe(60 * GIB);
    expect(jobsMemoryHigh(GIB)).toBe(GIB / 2);
    expect(jobsMemoryHigh(8 * GIB + 1001) % 4096).toBe(0);
  });
});

describe('jobCgroupPlan', () => {
  it('makes service and jobs under the delegated cgroup, and switches on memory and I/O only', () => {
    expect(jobCgroupPlan({ own: '/system.slice/sigil-factory.service', controllers: 'cpuset cpu io memory pids\n', totalMemory: 16 * GIB })).toEqual({
      own: '/sys/fs/cgroup/system.slice/sigil-factory.service',
      service: '/sys/fs/cgroup/system.slice/sigil-factory.service/service',
      jobs: '/sys/fs/cgroup/system.slice/sigil-factory.service/jobs',
      enable: ['memory', 'io'],
      limits: [
        { file: 'memory.high', value: String(12 * GIB) },
        { file: 'io.prio.class', value: 'idle' },
      ],
    });
  });

  it('sets only what the controllers there allow, under the root it is given', () => {
    expect(jobCgroupPlan({ root: '/tmp/cg', own: '/a.service', controllers: 'cpu memory', totalMemory: 8 * GIB })).toMatchObject({ jobs: '/tmp/cg/a.service/jobs', enable: ['memory'], limits: [{ file: 'memory.high' }] });
    expect(jobCgroupPlan({ own: '/a.service', controllers: '', totalMemory: 8 * GIB })).toMatchObject({ enable: [], limits: [] });
  });
});

describe('processIds', () => {
  it('reads one process id a line', () => {
    expect(processIds('812\n977\n\n')).toEqual(['812', '977']);
    expect(processIds('')).toEqual([]);
  });
});

describe('jobCgroupWords', () => {
  it('says why job processes share the service cgroup', () => {
    expect(jobCgroupWords({ kind: 'off' })).toContain('SIGIL_FACTORY_JOB_CGROUP is not set');
    expect(jobCgroupWords({ kind: 'unavailable', why: 'the unit needs Delegate=yes' })).toBe("job processes share the service's cgroup: the unit needs Delegate=yes");
  });

  it('names the cgroup, its limits and what could not be done', () => {
    const jobs = '/sys/fs/cgroup/system.slice/sigil-factory.service/jobs';
    const limits = [
      { file: 'memory.high', value: String(12 * GIB) },
      { file: 'io.prio.class', value: 'idle' },
    ];
    expect(jobCgroupWords({ kind: 'set-up', jobs, procs: `${jobs}/cgroup.procs`, enabled: ['memory', 'io'], limits, problems: [] })).toBe(`job processes run in a cgroup of their own, ${jobs}, with memory.high 12288 MB and io.prio.class idle`);
    expect(jobCgroupWords({ kind: 'set-up', jobs, procs: `${jobs}/cgroup.procs`, enabled: [], limits: [], problems: ['the io controller could not be switched on (EBUSY)'] })).toBe(
      `job processes run in a cgroup of their own, ${jobs}, with no limit set; the io controller could not be switched on (EBUSY)`,
    );
  });
});
