// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpJobCgroup } from './job-cgroup-setup.js';

/**
 * The setup against real files: a folder laid out as the kernel lays out a delegated cgroup,
 * with plain files for its control files. What only a real cgroup file system does (moving a
 * process, refusing a controller) is the unit tests' fakes' and the live server's to show.
 */
describe('setUpJobCgroup, on files', () => {
  let root: string;
  const own = () => path.posix.join(root, 'system.slice', 'sigil-factory.service');

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-cgroup-')).split(path.sep).join('/');
    fs.mkdirSync(own(), { recursive: true });
    fs.writeFileSync(path.join(own(), 'cgroup.controllers'), 'cpuset cpu io memory pids\n');
    fs.writeFileSync(path.join(own(), 'cgroup.procs'), '4242\n');
    fs.writeFileSync(path.join(own(), 'cgroup.subtree_control'), '');
    fs.writeFileSync(path.join(root, 'self-cgroup'), '0::/system.slice/sigil-factory.service\n');
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('makes the two cgroups, and writes each value as echo would', async () => {
    const outcome = await setUpJobCgroup({ requested: true, platform: 'linux', root, procSelfCgroup: path.join(root, 'self-cgroup'), totalMemory: 8 * 1024 ** 3 });

    expect(outcome).toMatchObject({ kind: 'set-up', procs: `${own()}/jobs/cgroup.procs`, problems: [] });
    expect(fs.readFileSync(path.join(own(), 'service', 'cgroup.procs'), 'utf8')).toBe('4242\n');
    expect(fs.readFileSync(path.join(own(), 'cgroup.subtree_control'), 'utf8')).toBe('+memory\n+io\n');
    expect(fs.readFileSync(path.join(own(), 'jobs', 'memory.high'), 'utf8')).toBe(`${6 * 1024 ** 3}\n`);
    expect(fs.readFileSync(path.join(own(), 'jobs', 'io.prio.class'), 'utf8')).toBe('idle\n');
  });

  it('makes nothing where the cgroup has no control files to read', async () => {
    fs.rmSync(path.join(own(), 'cgroup.controllers'));

    expect(await setUpJobCgroup({ requested: true, platform: 'linux', root, procSelfCgroup: path.join(root, 'self-cgroup') })).toMatchObject({ kind: 'unavailable' });
    expect(fs.existsSync(path.join(own(), 'jobs'))).toBe(false);
  });
});
