// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { readdir, readFile, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from '../logger.js';
import { inFolders, jobProcesses, membersOf, NO_USAGE, observe, parseProcStat, parseVmRssKb, processKey, usageOf, type JobUsageState, type Measured, type ProcStat } from './job-usage.js';

/** What a job's own processes used: the most memory they held at once, in MB, and the CPU time they took, in seconds. */
export interface JobUsage {
  peakMemoryMb: number;
  cpuSeconds: number;
}

/** Measures one job from when it starts until `stop`, which gives what it used, or null where nothing was measured. */
export interface JobMeter {
  start(jobId: string): { stop(): Promise<JobUsage | null> };
}

/** A meter that measures nothing: where there is no `/proc` to read, every job's figures are null. */
export const NO_METER: JobMeter = { start: () => ({ stop: async () => null }) };

/** How often the processes are sampled while a job runs: often enough to catch the peak of a build or a test run, seldom enough to cost nothing. */
export const SAMPLE_INTERVAL_MS = 3_000;

export interface ProcJobMeterOptions {
  /** The folders a job's processes start in: its workspace and its home folder. */
  folders: (jobId: string) => string[];
  logger: Logger;
  intervalMs?: number;
  /** Where `/proc` is, and the factory's own pid. Replaceable for tests. */
  proc?: string;
  pid?: number;
}

/** One job being measured. */
interface Metered {
  folders: string[];
  /** The folders as `/proc/<pid>/cwd` names them, once they exist; until then, as given. */
  resolved: boolean;
  state: JobUsageState;
}

/**
 * Measures jobs on Linux by sampling `/proc` every few seconds while any job runs, one timer for
 * all of them. Each sample finds each job's processes (`jobProcesses`): the factory's children
 * whose working folder is the job's, and everything under them. It adds up the memory they
 * hold and keeps the highest, and keeps each one's CPU time as last seen; `usageOf` adds those
 * up when the job stops. A sample that cannot read a process skips it: it has ended.
 */
export class ProcJobMeter implements JobMeter {
  private readonly jobs = new Map<string, Metered>();
  private readonly proc: string;
  private readonly pid: number;
  private timer: NodeJS.Timeout | null = null;
  private sampling: Promise<void> = Promise.resolve();

  constructor(private readonly options: ProcJobMeterOptions) {
    this.proc = options.proc ?? '/proc';
    this.pid = options.pid ?? process.pid;
  }

  start(jobId: string): { stop(): Promise<JobUsage | null> } {
    this.jobs.set(jobId, { folders: this.options.folders(jobId), resolved: false, state: NO_USAGE });
    if (!this.timer) {
      this.timer = setInterval(() => void this.sample(), this.options.intervalMs ?? SAMPLE_INTERVAL_MS);
      this.timer.unref();
    }
    return {
      stop: async () => {
        // One last look, for whatever is still running as the job ends.
        await this.sample();
        const metered = this.jobs.get(jobId);
        this.jobs.delete(jobId);
        if (this.jobs.size === 0 && this.timer) {
          clearInterval(this.timer);
          this.timer = null;
        }
        return metered ? usageOf(metered.state) : null;
      },
    };
  }

  /** Takes one sample, after the one under way. */
  sample(): Promise<void> {
    this.sampling = this.sampling.then(() => this.take()).catch((error: unknown) => this.options.logger.warn({ err: error }, "could not measure the jobs' processes"));
    return this.sampling;
  }

  private async take(): Promise<void> {
    if (this.jobs.size === 0) {
      return;
    }
    const stats = (await Promise.all((await readdir(this.proc)).filter((name) => /^\d+$/.test(name)).map((name) => this.read(name, 'stat'))))
      .map((text) => (text === null ? null : parseProcStat(text)))
      .filter((stat): stat is ProcStat => stat !== null);
    // The factory's children, by where they work: the agents and the shells of the commands the factory started.
    const children = await Promise.all(stats.filter((stat) => stat.ppid === this.pid).map(async (stat) => ({ stat, cwd: await readlink(path.join(this.proc, String(stat.pid), 'cwd')).catch(() => null) })));
    for (const metered of this.jobs.values()) {
      if (!metered.resolved) {
        const real = await Promise.all(metered.folders.map((folder) => realpath(folder).catch(() => null)));
        if (real.every((folder) => folder !== null)) {
          metered.folders = real;
          metered.resolved = true;
        }
      }
      const roots = new Set(children.filter((child) => child.cwd !== null && inFolders(child.cwd, metered.folders)).map((child) => processKey(child.stat)));
      const keys = jobProcesses(stats, membersOf(metered.state), roots);
      const members: Measured[] = await Promise.all(
        stats.filter((stat) => keys.has(processKey(stat))).map(async (stat) => ({ ...stat, rssKb: parseVmRssKb((await this.read(String(stat.pid), 'status')) ?? '') })),
      );
      metered.state = observe(metered.state, members);
    }
  }

  private read(pid: string, file: string): Promise<string | null> {
    return readFile(path.join(this.proc, pid, file), 'utf8').catch(() => null);
  }
}

/**
 * The meter for the platform: one that samples `/proc` on Linux, the factory's supported
 * platform, and none elsewhere. On Windows and macOS a job's processes would have to be found
 * and measured another way, with a dependency or a command per sample, so their jobs have no
 * figures, and the recommendation stays on its starting assumptions there.
 */
export function jobMeterFor(platform: NodeJS.Platform, options: ProcJobMeterOptions): JobMeter {
  return platform === 'linux' ? new ProcJobMeter(options) : NO_METER;
}
