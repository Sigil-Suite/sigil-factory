// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { inFolders, jobProcesses, membersOf, NO_USAGE, observe, parseProcStat, parseVmRssKb, processKey, usageOf, type Measured, type ProcStat } from './job-usage.js';

/** A `/proc/<pid>/stat` line, with the fields the factory reads given and the rest plain. */
const statLine = ({ pid, comm = 'node', ppid, utime = 0, stime = 0, cutime = 0, cstime = 0, start = 1000 }: { pid: number; comm?: string; ppid: number; utime?: number; stime?: number; cutime?: number; cstime?: number; start?: number }) =>
  `${pid} (${comm}) S ${ppid} ${pid} ${pid} 0 -1 4194560 100 0 0 0 ${utime} ${stime} ${cutime} ${cstime} 20 0 1 0 ${start} 1000000 2000 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0\n`;

/** A process in a sample, by its pid and its parent's, with its CPU times and memory. */
const proc = (pid: number, ppid: number, self = 0, children = 0, rssKb = 0, startTime = 1000): Measured => ({ pid, ppid, startTime, selfTicks: self, childTicks: children, rssKb });

describe('a process as /proc gives it', () => {
  it("reads its parent, when it started, its own CPU time and its ended children's", () => {
    expect(parseProcStat(statLine({ pid: 4242, ppid: 1, utime: 150, stime: 50, cutime: 30, cstime: 10, start: 98765 }))).toEqual({ pid: 4242, ppid: 1, startTime: 98765, selfTicks: 200, childTicks: 40 });
  });

  it('counts its fields from the last parenthesis, so that a name with spaces and parentheses is read', () => {
    expect(parseProcStat(statLine({ pid: 7, comm: 'claude (code) x', ppid: 3, utime: 5 }))).toMatchObject({ pid: 7, ppid: 3, selfTicks: 5 });
  });

  it('is nothing for text that is not a stat line', () => {
    for (const text of ['', 'garbage', '12 node S 1 2 3', '12 (node) S 1 2 3', statLine({ pid: 1, ppid: 0 }).replace(' 0 -1 ', ' x -1 ').replace(/ 100 0 0 0 0 0 0 0 /, ' 100 0 0 0 a b c d '), 'x (node) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20']) {
      expect(parseProcStat(text), text).toBeNull();
    }
  });

  it('reads the memory it holds from its status, and none without the line', () => {
    expect(parseVmRssKb('Name:\tclaude\nVmPeak:\t  900000 kB\nVmRSS:\t  612345 kB\nThreads:\t12\n')).toBe(612_345);
    expect(parseVmRssKb('Name:\tkworker\nThreads:\t1\n')).toBe(0);
  });

  it('is told from a later one given the same pid by when it started', () => {
    expect(processKey({ pid: 5, startTime: 10 })).not.toBe(processKey({ pid: 5, startTime: 11 }));
  });
});

describe("a job's folders", () => {
  it('hold the folder itself and what is inside it, and nothing beside it', () => {
    const folders = ['/srv/work/workspaces/job-1', '/srv/work/homes/job-1/'];
    expect(inFolders('/srv/work/workspaces/job-1', folders)).toBe(true);
    expect(inFolders('/srv/work/workspaces/job-1/src', folders)).toBe(true);
    expect(inFolders('/srv/work/homes/job-1/.cache', folders)).toBe(true);
    expect(inFolders('/srv/work/workspaces/job-10', folders)).toBe(false);
    expect(inFolders('/srv/work/clones/repo', folders)).toBe(false);
  });
});

describe("a job's processes", () => {
  // The factory is 100; 200 is the job's agent, with a shell under it and a test run under that; 300 is another job's agent.
  const sample: ProcStat[] = [proc(100, 1), proc(200, 100), proc(210, 200), proc(220, 210), proc(300, 100), proc(310, 300)];

  it('are its roots and everything under them', () => {
    expect(jobProcesses(sample, new Set(), new Set([processKey(proc(200, 100))]))).toEqual(new Set(['200/1000', '210/1000', '220/1000']));
  });

  it("stay the job's after their parent has ended", () => {
    // The shell ended; the test run was given to init.
    const later = [proc(100, 1), proc(220, 1), proc(300, 100)];
    expect(jobProcesses(later, new Set(['200/1000', '210/1000', '220/1000']), new Set())).toEqual(new Set(['220/1000']));
  });

  it('are none without a root', () => {
    expect(jobProcesses(sample, new Set(), new Set())).toEqual(new Set());
  });
});

describe('what a job used', () => {
  it('is nothing measured when none of its processes was ever seen', () => {
    expect(usageOf(NO_USAGE)).toBeNull();
    expect(usageOf(observe(NO_USAGE, []))).toBeNull();
  });

  it('holds the most memory its processes held at once', () => {
    let state = observe(NO_USAGE, [proc(200, 100, 0, 0, 300_000), proc(210, 200, 0, 0, 100_000)]);
    state = observe(state, [proc(200, 100, 0, 0, 350_000), proc(210, 200, 0, 0, 400_000), proc(220, 210, 0, 0, 300_000)]);
    state = observe(state, [proc(200, 100, 0, 0, 320_000)]);
    // 350 000 + 400 000 + 300 000 kB: 1 050 000 kB, 1025.4 MB.
    expect(usageOf(state)?.peakMemoryMb).toBe(1025);
    expect(membersOf(state)).toEqual(new Set(['200/1000', '210/1000', '220/1000']));
  });

  it("counts each process's own time and its ended children's, at 100 ticks a second", () => {
    const state = observe(NO_USAGE, [proc(200, 100, 500, 0), proc(210, 200, 120, 30)]);
    expect(usageOf(state)?.cpuSeconds).toBe(6.5);
  });

  it("does not count twice a child whose parent was seen after it ended: the parent's children's time holds it", () => {
    let state = observe(NO_USAGE, [proc(200, 100, 100, 0), proc(210, 200, 300, 0)]);
    // The shell ended and its parent waited for it: 300 ticks and the last bit of it, 20 more, are now among the parent's children's.
    state = observe(state, [proc(200, 100, 150, 320)]);
    expect(usageOf(state)?.cpuSeconds).toBe(4.7);
  });

  it('counts a child that outlived its parent by its own time', () => {
    let state = observe(NO_USAGE, [proc(200, 100, 100, 0), proc(210, 200, 50, 0)]);
    state = observe(state, [proc(210, 1, 80, 0)]);
    // The parent's last 100 and the orphan's 80.
    expect(usageOf(state)?.cpuSeconds).toBe(1.8);
  });

  it('keeps the parent a process had when it was first seen', () => {
    let state = observe(NO_USAGE, [proc(200, 100, 10, 0), proc(210, 200, 10, 0)]);
    state = observe(state, [proc(200, 100, 10, 0), proc(210, 1, 20, 0)]);
    // Both seen in the last sample: each counted by its own time.
    expect(usageOf(state)?.cpuSeconds).toBe(0.3);
  });
});
