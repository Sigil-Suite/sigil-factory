// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lowPriorityArgv, type PriorityTools } from './priority.js';

const run = promisify(execFile);

/** No nice or ionice, so that only the cgroup step is under test, and it runs wherever there is a /bin/sh. */
const tools = (cgroup: string): PriorityTools => ({ platform: 'linux', nice: null, ionice: null, cgroup });

// A temporary file stands in for the cgroup's procs file: a real one is under /sys/fs/cgroup, and only root or a delegated
// service may write it. Windows has no /bin/sh, so this is skipped there.
describe.skipIf(process.platform === 'win32')("the step that moves a job's process into the jobs' cgroup, in a real shell (bug 699)", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-cgroup-join-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes the id of the process the command then runs as, and hands the command its arguments as they are', async () => {
    const procs = path.join(root, 'cgroup.procs');
    fs.writeFileSync(procs, '');
    const argv = lowPriorityArgv('/bin/sh', ['-c', 'echo "$$" "$1"', 'sh', "it's \"quoted\" $HOME"], tools(procs));

    const { stdout } = await run(argv.command, argv.args);

    const [pid, said] = stdout.split('\n')[0]!.split(/ (.*)/);
    expect(fs.readFileSync(procs, 'utf8')).toBe(`${pid}\n`);
    expect(said).toBe("it's \"quoted\" $HOME");
  });

  it('still runs the command, and says nothing, where the procs file cannot be written', async () => {
    const argv = lowPriorityArgv('/bin/sh', ['-c', 'echo ran'], tools(path.join(root, 'no-such-cgroup', 'cgroup.procs')));

    const { stdout, stderr } = await run(argv.command, argv.args);

    expect(stdout).toBe('ran\n');
    expect(stderr).toBe('');
  });
});
