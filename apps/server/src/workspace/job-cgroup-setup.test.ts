// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { setUpJobCgroup, type CgroupFiles } from './job-cgroup-setup.js';

const GIB = 1024 ** 3;
const OWN = '/sys/fs/cgroup/system.slice/sigil-factory.service';

/** A cgroup file system in memory: each write is recorded; `refuse` names files whose writes fail, `readOnly` those the service may not write. */
function fakeCgroups(options: { procs?: string; controllers?: string | null; readOnly?: string[]; refuse?: string[]; self?: string } = {}) {
  const writes: [string, string][] = [];
  const folders: string[] = [];
  const files: CgroupFiles = {
    read: async (file) => {
      if (file === '/proc/self/cgroup') {
        return options.self ?? '0::/system.slice/sigil-factory.service\n';
      }
      if (file === `${OWN}/cgroup.controllers`) {
        return options.controllers === undefined ? 'cpuset cpu io memory pids\n' : options.controllers;
      }
      return file === `${OWN}/cgroup.procs` ? (options.procs ?? '812\n') : null;
    },
    writable: async (file) => !(options.readOnly ?? []).includes(file),
    makeFolder: async (folder) => {
      folders.push(folder);
    },
    write: async (file, value) => {
      if ((options.refuse ?? []).includes(file)) {
        throw new Error('EBUSY: resource busy');
      }
      writes.push([file, value]);
    },
  };
  return { files, writes, folders };
}

const setUp = (files: CgroupFiles) => setUpJobCgroup({ requested: true, platform: 'linux', totalMemory: 16 * GIB, files });

describe('setUpJobCgroup', () => {
  it('moves the service into its own cgroup, switches on memory and I/O for both, and limits the jobs', async () => {
    const { files, writes, folders } = fakeCgroups({ procs: '812\n977\n' });

    const outcome = await setUp(files);

    expect(outcome).toEqual({
      kind: 'set-up',
      jobs: `${OWN}/jobs`,
      procs: `${OWN}/jobs/cgroup.procs`,
      enabled: ['memory', 'io'],
      limits: [
        { file: 'memory.high', value: String(12 * GIB) },
        { file: 'io.prio.class', value: 'idle' },
      ],
      problems: [],
    });
    expect(folders).toEqual([`${OWN}/service`, `${OWN}/jobs`]);
    // In this order: no controller can be shared out while the service's own cgroup holds a process.
    expect(writes).toEqual([
      [`${OWN}/service/cgroup.procs`, '812'],
      [`${OWN}/service/cgroup.procs`, '977'],
      [`${OWN}/cgroup.subtree_control`, '+memory'],
      [`${OWN}/cgroup.subtree_control`, '+io'],
      [`${OWN}/jobs/memory.high`, String(12 * GIB)],
      [`${OWN}/jobs/io.prio.class`, 'idle'],
    ]);
  });

  it('does nothing unless the unit asks for it, and nothing off Linux', async () => {
    const { files, writes } = fakeCgroups();

    expect(await setUpJobCgroup({ requested: false, platform: 'linux', files })).toEqual({ kind: 'off' });
    expect(await setUpJobCgroup({ requested: true, platform: 'darwin', files })).toEqual({ kind: 'unavailable', why: "cgroups are Linux's, and this is darwin" });
    expect(writes).toEqual([]);
  });

  it('leaves job processes in the service cgroup where systemd did not delegate it, and says what the unit needs', async () => {
    for (const readOnly of [`${OWN}/cgroup.procs`, `${OWN}/cgroup.subtree_control`]) {
      const { files, writes, folders } = fakeCgroups({ readOnly: [readOnly] });

      const outcome = await setUp(files);

      expect(outcome).toMatchObject({ kind: 'unavailable', why: expect.stringContaining('Delegate=yes') });
      expect([...writes, ...folders]).toEqual([]);
    }
    expect(await setUp(fakeCgroups({ controllers: null }).files)).toMatchObject({ kind: 'unavailable' });
  });

  it('leaves them there under cgroup v1 alone', async () => {
    expect(await setUp(fakeCgroups({ self: '1:name=systemd:/system.slice/sigil-factory.service\n' }).files)).toEqual({
      kind: 'unavailable',
      why: 'the machine has no cgroup v2 (the unified hierarchy) for the service',
    });
  });

  it('says what it could not switch on or set, and still gives the jobs their cgroup', async () => {
    const { files } = fakeCgroups({ refuse: [`${OWN}/jobs/io.prio.class`], controllers: 'memory io' });

    const outcome = await setUp(files);

    expect(outcome).toMatchObject({ kind: 'set-up', procs: `${OWN}/jobs/cgroup.procs`, enabled: ['memory', 'io'], limits: [{ file: 'memory.high' }], problems: ['io.prio.class could not be set (EBUSY: resource busy)'] });
  });

  it('records a controller that would not switch on', async () => {
    const { files } = fakeCgroups({ refuse: [`${OWN}/cgroup.subtree_control`] });

    expect(await setUp(files)).toMatchObject({ enabled: [], limits: [], problems: [expect.stringContaining('the memory controller could not be switched on'), expect.stringContaining('the io controller')] });
  });

  it('never throws: a folder it cannot make is a cgroup it does not have', async () => {
    const { files } = fakeCgroups();

    const outcome = await setUp({ ...files, makeFolder: async () => Promise.reject(new Error('EACCES: permission denied')) });

    expect(outcome).toEqual({ kind: 'unavailable', why: 'its cgroup could not be made: EACCES: permission denied' });
  });
});
