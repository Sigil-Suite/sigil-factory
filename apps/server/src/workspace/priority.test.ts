// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { keepStderrTail, lowersPriority, lowPriorityArgv, priorityTools, priorityWords, STDERR_TAIL_CHARS, withStderrTail, type PriorityTools } from './priority.js';

const LINUX: PriorityTools = { platform: 'linux', nice: '/usr/bin/nice', ionice: '/usr/bin/ionice' };

describe('priorityTools', () => {
  it('looks for nice and ionice on Linux', () => {
    const asked: string[] = [];
    const tools = priorityTools('linux', (program) => (asked.push(program), program === 'nice' ? '/usr/bin/nice' : null));

    expect(tools).toEqual({ platform: 'linux', nice: '/usr/bin/nice', ionice: null });
    expect(asked).toEqual(['nice', 'ionice']);
  });

  it('looks for nothing elsewhere', () => {
    const asked: string[] = [];
    for (const platform of ['win32', 'darwin'] as const) {
      expect(priorityTools(platform, (program) => (asked.push(program), `/usr/bin/${program}`))).toEqual({ platform, nice: null, ionice: null });
    }
    expect(asked).toEqual([]);
  });
});

describe('lowPriorityArgv', () => {
  it('starts the command through nice and ionice on Linux, so it runs at niceness 10 in the idle I/O class', () => {
    expect(lowPriorityArgv('/bin/sh', ['-c', 'cargo build --release'], LINUX)).toEqual({
      command: '/usr/bin/nice',
      args: ['-n', '10', '/usr/bin/ionice', '-c', '3', '-t', '/bin/sh', '-c', 'cargo build --release'],
    });
  });

  it('passes the arguments on as they are, with no shell quoting', () => {
    const args = ['--output-format', "it's \"quoted\" $HOME", ''];
    expect(lowPriorityArgv('/opt/claude', args, LINUX).args.slice(-4)).toEqual(['/opt/claude', ...args]);
  });

  it('uses only the tool there is', () => {
    expect(lowPriorityArgv('claude', ['-p'], { ...LINUX, ionice: null })).toEqual({ command: '/usr/bin/nice', args: ['-n', '10', 'claude', '-p'] });
    expect(lowPriorityArgv('claude', ['-p'], { ...LINUX, nice: null })).toEqual({ command: '/usr/bin/ionice', args: ['-c', '3', '-t', 'claude', '-p'] });
  });

  it('leaves the command as it is with neither tool, or off Linux', () => {
    const args = ['-c', 'npm test'];
    expect(lowPriorityArgv('/bin/sh', args, { ...LINUX, nice: null, ionice: null })).toEqual({ command: '/bin/sh', args });
    expect(lowPriorityArgv('/bin/sh', args, { ...LINUX, platform: 'darwin' })).toEqual({ command: '/bin/sh', args });
    expect(lowPriorityArgv('cmd.exe', args, { platform: 'win32', nice: null, ionice: null })).toEqual({ command: 'cmd.exe', args });
  });

  it("moves the process into the jobs' cgroup first, where there is one, and keeps the rest of the chain (bug 699)", () => {
    const procs = '/sys/fs/cgroup/system.slice/sigil-factory.service/jobs/cgroup.procs';
    // A shell writes its own process id to the procs file, given as $0, then becomes nice, nice becomes ionice, and ionice the
    // command: each step replaces itself, so the command keeps that process and its cgroup. That the script does so in a real
    // shell is proven in priority.integration.test.ts.
    const join = '{ echo $$ > "$0"; } 2>/dev/null; exec "$@"';
    expect(lowPriorityArgv('/bin/sh', ['-c', 'cargo build'], { ...LINUX, cgroup: procs })).toEqual({
      command: '/bin/sh',
      args: ['-c', join, procs, '/usr/bin/nice', '-n', '10', '/usr/bin/ionice', '-c', '3', '-t', '/bin/sh', '-c', 'cargo build'],
    });
    expect(lowPriorityArgv('claude', ['-p'], { ...LINUX, nice: null, ionice: null, cgroup: procs })).toEqual({ command: '/bin/sh', args: ['-c', join, procs, 'claude', '-p'] });
  });

  it("leaves the jobs' cgroup out off Linux, and where there is none", () => {
    expect(lowPriorityArgv('claude', ['-p'], { ...LINUX, cgroup: null }).command).toBe('/usr/bin/nice');
    expect(lowPriorityArgv('claude', ['-p'], { platform: 'darwin', nice: null, ionice: null, cgroup: '/x/cgroup.procs' })).toEqual({ command: 'claude', args: ['-p'] });
  });

  it('gives back a copy of the arguments, not the array it was handed', () => {
    const args = ['-p'];
    expect(lowPriorityArgv('claude', args, { platform: 'win32', nice: null, ionice: null }).args).not.toBe(args);
  });
});

describe('lowersPriority', () => {
  it('is true on Linux with either tool, and false otherwise', () => {
    expect(lowersPriority(LINUX)).toBe(true);
    expect(lowersPriority({ ...LINUX, nice: null })).toBe(true);
    expect(lowersPriority({ ...LINUX, ionice: null })).toBe(true);
    expect(lowersPriority({ ...LINUX, nice: null, ionice: null })).toBe(false);
    expect(lowersPriority({ ...LINUX, platform: 'darwin' })).toBe(false);
    expect(lowersPriority({ ...LINUX, nice: null, ionice: null, cgroup: '/x/cgroup.procs' })).toBe(true);
  });
});

describe('priorityWords', () => {
  it('says what job processes start at', () => {
    expect(priorityWords(LINUX)).toBe('job processes start at CPU niceness 10 and the idle I/O class');
    expect(priorityWords({ ...LINUX, ionice: null })).toBe('job processes start at CPU niceness 10 (ionice is not on the PATH)');
    expect(priorityWords({ ...LINUX, nice: null })).toBe('job processes start at the idle I/O class (nice is not on the PATH)');
  });

  it("says when they run in the jobs' own cgroup", () => {
    expect(priorityWords({ ...LINUX, cgroup: '/x/cgroup.procs' })).toBe("job processes start at CPU niceness 10 and the idle I/O class, in the jobs' own cgroup");
    expect(priorityWords({ ...LINUX, nice: null, ionice: null, cgroup: '/x/cgroup.procs' })).toBe("job processes start at the service's own priority, in the jobs' own cgroup: neither nice nor ionice is on the PATH");
  });

  it('says when they start at the service\'s own priority, and why', () => {
    expect(priorityWords({ ...LINUX, nice: null, ionice: null })).toBe("job processes start at the service's own priority: neither nice nor ionice is on the PATH");
    expect(priorityWords({ platform: 'win32', nice: null, ionice: null })).toBe("job processes start at the service's own priority: lowering it is done on Linux only, and this is win32");
  });
});

describe('keepStderrTail', () => {
  it('adds a chunk to the tail', () => {
    expect(keepStderrTail('error: ', 'no such flag')).toBe('error: no such flag');
  });

  it('keeps only the last characters once the tail is longer than the most kept', () => {
    const tail = keepStderrTail('a'.repeat(STDERR_TAIL_CHARS), 'bc');
    expect(tail).toHaveLength(STDERR_TAIL_CHARS);
    expect(tail.endsWith('abc')).toBe(true);
  });
});

describe('withStderrTail', () => {
  it("adds the process's last words to the SDK's error for a process that ended", () => {
    expect(withStderrTail('Claude Code process exited with code 1', 'error: unknown option\n')).toBe('Claude Code process exited with code 1. stderr: error: unknown option');
    expect(withStderrTail('Claude Code process terminated by signal SIGKILL', 'Killed')).toBe('Claude Code process terminated by signal SIGKILL. stderr: Killed');
  });

  it('leaves the message as it is when there is nothing to add, it has its tail already, or it is another error', () => {
    expect(withStderrTail('Claude Code process exited with code 1', ' \n')).toBe('Claude Code process exited with code 1');
    expect(withStderrTail('Claude Code process exited with code 1. stderr: boom', 'boom')).toBe('Claude Code process exited with code 1. stderr: boom');
    expect(withStderrTail('database is locked', 'boom')).toBe('database is locked');
  });
});
