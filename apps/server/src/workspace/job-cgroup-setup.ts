// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { messageOf } from '../errors.js';
import { CGROUP_ROOT, jobCgroupPlan, ownCgroup, processIds, type JobCgroupOutcome } from './job-cgroup.js';

/** The files the setup reads and writes, replaceable in tests. */
export interface CgroupFiles {
  /** A file's text, or null where it cannot be read. */
  read(file: string): Promise<string | null>;
  /** Whether the service may write the file. */
  writable(file: string): Promise<boolean>;
  makeFolder(folder: string): Promise<void>;
  /** Writes one value, as `echo value > file` would; a cgroup file takes one value a write. */
  write(file: string, value: string): Promise<void>;
}

export const cgroupFiles: CgroupFiles = {
  read: (file) => fs.readFile(file, 'utf8').then((text) => text, () => null),
  writable: (file) => fs.access(file, constants.W_OK).then(() => true, () => false),
  makeFolder: async (folder) => {
    await fs.mkdir(folder, { recursive: true });
  },
  write: (file, value) => fs.writeFile(file, `${value}\n`, { flag: 'a' }),
};

export interface JobCgroupSetup {
  /** Whether the unit asks for it (`SIGIL_FACTORY_JOB_CGROUP=delegated`). */
  requested: boolean;
  platform?: NodeJS.Platform;
  root?: string;
  /** Where the service's own cgroup is read from. */
  procSelfCgroup?: string;
  totalMemory?: number;
  files?: CgroupFiles;
}

/**
 * Makes the cgroup kept for job processes (`job-cgroup.ts`, bug 699), once, as the service
 * starts and before any job does, where the unit delegates the service's cgroup to it. It moves
 * the service's own processes into `service`, switches on the memory and I/O controllers for the
 * two, and sets the jobs' limits. Anything it cannot do is said in the outcome; where it cannot
 * make the cgroup at all, job processes stay in the service's, as before. Never throws.
 */
export async function setUpJobCgroup(setup: JobCgroupSetup): Promise<JobCgroupOutcome> {
  if (!setup.requested) {
    return { kind: 'off' };
  }
  const platform = setup.platform ?? process.platform;
  if (platform !== 'linux') {
    return { kind: 'unavailable', why: `cgroups are Linux's, and this is ${platform}` };
  }
  const files = setup.files ?? cgroupFiles;
  try {
    const own = ownCgroup((await files.read(setup.procSelfCgroup ?? '/proc/self/cgroup')) ?? '');
    if (own === null) {
      return { kind: 'unavailable', why: 'the machine has no cgroup v2 (the unified hierarchy) for the service' };
    }
    const folder = path.posix.join(setup.root ?? CGROUP_ROOT, own);
    const controllers = await files.read(path.posix.join(folder, 'cgroup.controllers'));
    const procs = path.posix.join(folder, 'cgroup.procs');
    if (controllers === null || !(await files.writable(procs)) || !(await files.writable(path.posix.join(folder, 'cgroup.subtree_control')))) {
      return { kind: 'unavailable', why: `the service may not change its cgroup ${folder}: the unit needs Delegate=yes, and not ProtectControlGroups=yes (see "The jobs' cgroup" in docs/playbooks/linux.md)` };
    }
    const plan = jobCgroupPlan({ root: setup.root, own, controllers, totalMemory: setup.totalMemory ?? os.totalmem() });
    await files.makeFolder(plan.service);
    await files.makeFolder(plan.jobs);
    // A cgroup that shares out its controllers may hold no process of its own: the service's go into `service`.
    for (const pid of processIds((await files.read(procs)) ?? '')) {
      await files.write(path.posix.join(plan.service, 'cgroup.procs'), pid).catch(() => undefined);
    }
    const problems: string[] = [];
    const enabled: string[] = [];
    for (const controller of plan.enable) {
      try {
        await files.write(path.posix.join(plan.own, 'cgroup.subtree_control'), `+${controller}`);
        enabled.push(controller);
      } catch (error) {
        problems.push(`the ${controller} controller could not be switched on (${messageOf(error)})`);
      }
    }
    const limits: { file: string; value: string }[] = [];
    // A controller's files (`memory.high`, `io.prio.class`) are there only once it is switched on.
    for (const limit of plan.limits.filter((each) => enabled.includes(each.file.split('.')[0]!))) {
      try {
        await files.write(path.posix.join(plan.jobs, limit.file), limit.value);
        limits.push(limit);
      } catch (error) {
        problems.push(`${limit.file} could not be set (${messageOf(error)})`);
      }
    }
    return { kind: 'set-up', jobs: plan.jobs, procs: path.posix.join(plan.jobs, 'cgroup.procs'), enabled, limits, problems };
  } catch (error) {
    return { kind: 'unavailable', why: `its cgroup could not be made: ${messageOf(error)}` };
  }
}
