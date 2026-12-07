// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import { jobMeterFor, NO_METER, ProcJobMeter } from './job-meter.js';

/**
 * The meter against a `/proc` laid out in a temporary folder: each process a folder with its
 * `stat`, its `status`, and its `cwd` as a link to the folder it works in, as Linux has them.
 */
describe('the job meter', () => {
  let root: string;
  let proc: string;
  let workspace: string;
  let elsewhere: string;
  const FACTORY = 100;

  /** Writes one process: its CPU times in ticks, the memory it holds in kB, and where it works. */
  const running = async (pid: number, ppid: number, { self = 0, children = 0, rssKb = 0, cwd }: { self?: number; children?: number; rssKb?: number; cwd?: string }) => {
    const folder = path.join(proc, String(pid));
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'stat'), `${pid} (proc ${pid}) S ${ppid} ${pid} ${pid} 0 -1 4194560 100 0 0 0 ${self} 0 ${children} 0 20 0 1 0 5000 1000000 2000 0 0 0\n`);
    await writeFile(path.join(folder, 'status'), `Name:\tproc\nVmRSS:\t${rssKb} kB\n`);
    if (cwd) {
      // A junction on Windows, which needs no privilege; a link elsewhere, as Linux's own is.
      await symlink(cwd, path.join(folder, 'cwd'), process.platform === 'win32' ? 'junction' : 'dir').catch(() => undefined);
    }
  };
  const ended = (pid: number) => rm(path.join(proc, String(pid)), { recursive: true, force: true });

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'sf-meter-'));
    proc = path.join(root, 'proc');
    workspace = path.join(root, 'work', 'workspaces', 'job-1');
    elsewhere = path.join(root, 'work', 'clones', 'repo');
    await mkdir(workspace, { recursive: true });
    await mkdir(elsewhere, { recursive: true });
    await mkdir(proc, { recursive: true });
    await running(FACTORY, 1, { rssKb: 200_000 });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const meter = () => new ProcJobMeter({ folders: () => [workspace], logger: createLogger('silent'), proc, pid: FACTORY, intervalMs: 60_000 });

  it("adds up the job's own processes, its agent and everything under it, and leaves out the factory's other children", async () => {
    // The agent works in the job's workspace, with a shell and a test run under it; git works in the clone.
    await running(200, FACTORY, { self: 300, rssKb: 400_000, cwd: workspace });
    await running(210, 200, { self: 50, rssKb: 100_000 });
    await running(220, 210, { self: 150, rssKb: 300_000 });
    await running(300, FACTORY, { self: 999, rssKb: 900_000, cwd: elsewhere });
    const measuring = meter();
    const job = measuring.start('job-1');
    await measuring.sample();

    // The test run ends, and the shell waited for it; then the shell ends and the agent waited for it.
    await ended(220);
    await running(210, 200, { self: 60, children: 160, rssKb: 100_000 });
    await measuring.sample();
    await ended(210);
    await running(200, FACTORY, { self: 400, children: 220, rssKb: 450_000, cwd: workspace });

    const used = await job.stop();
    // At most 400 000 + 100 000 + 300 000 kB at once; 400 ticks of its own and 220 of its children's.
    expect(used).toEqual({ peakMemoryMb: Math.round(800_000 / 1024), cpuSeconds: 6.2 });
  });

  it('measures nothing for a job none of whose processes it saw', async () => {
    await running(300, FACTORY, { self: 999, rssKb: 900_000, cwd: elsewhere });
    const measuring = meter();
    const job = measuring.start('job-1');
    expect(await job.stop()).toBeNull();
  });

  it('measures each of two jobs by its own folder', async () => {
    const other = path.join(root, 'work', 'workspaces', 'job-2');
    await mkdir(other, { recursive: true });
    await running(200, FACTORY, { self: 100, rssKb: 1024, cwd: workspace });
    await running(300, FACTORY, { self: 300, rssKb: 2048, cwd: other });
    const measuring = new ProcJobMeter({ folders: (jobId) => [jobId === 'job-1' ? workspace : other], logger: createLogger('silent'), proc, pid: FACTORY, intervalMs: 60_000 });
    const first = measuring.start('job-1');
    const second = measuring.start('job-2');

    expect(await first.stop()).toEqual({ peakMemoryMb: 1, cpuSeconds: 1 });
    expect(await second.stop()).toEqual({ peakMemoryMb: 2, cpuSeconds: 3 });
  });

  it('measures nothing off Linux', async () => {
    expect(jobMeterFor('win32', { folders: () => [], logger: createLogger('silent') })).toBe(NO_METER);
    expect(jobMeterFor('darwin', { folders: () => [], logger: createLogger('silent') })).toBe(NO_METER);
    expect(jobMeterFor('linux', { folders: () => [], logger: createLogger('silent') })).toBeInstanceOf(ProcJobMeter);
    expect(await NO_METER.start('job-1').stop()).toBeNull();
  });
});
