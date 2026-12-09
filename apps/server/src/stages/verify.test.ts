// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { describeFailure, KILLED_NOTE, killedBySignal, runVerification, type CommandResult } from './verify.js';

const options = { cwd: '/work/job-1', env: { PATH: '/usr/bin' } as Record<string, string>, timeoutMs: 30_000 };

function scripted(results: Record<string, Partial<CommandResult>>) {
  const ran: string[] = [];
  return {
    ran,
    run: async (command: string): Promise<CommandResult> => {
      ran.push(command);
      return { exitCode: 0, output: '', timedOut: false, ...results[command] };
    },
  };
}

describe('runVerification', () => {
  it('passes when every command succeeds, in order', async () => {
    const { run, ran } = scripted({});

    const result = await runVerification(['npm ci', 'npm test'], { ...options, run });

    expect(result.passed).toBe(true);
    expect(ran).toEqual(['npm ci', 'npm test']);
    expect(result.steps.map((step) => step.passed)).toEqual([true, true]);
  });

  it('stops at the first failure', async () => {
    const { run, ran } = scripted({ 'npm test': { exitCode: 1, output: 'expected 2 to be 3' } });

    const result = await runVerification(['npm ci', 'npm test', 'npm run build'], { ...options, run });

    expect(result.passed).toBe(false);
    expect(ran).toEqual(['npm ci', 'npm test']);
    expect(describeFailure(result)).toBe('`npm test` exited with code 1. Passed before it: `npm ci`.\n\n```\nexpected 2 to be 3\n```');
  });

  it('stops at a command whose sandbox could not start, with the reason, and runs none after it', async () => {
    const { run, ran } = scripted({ 'npm ci': { exitCode: null, sandboxFailure: 'socat not installed' } });

    const result = await runVerification(['npm ci', 'npm test'], { ...options, run });

    expect(result).toMatchObject({ passed: false, sandboxFailure: 'socat not installed' });
    expect(ran).toEqual(['npm ci']);
  });

  it('names the hosts the sandbox refused a failed command, and the setting that lets them through', async () => {
    const output = 'npm error network\n<sandbox_violations>\ndeny network-outbound registry.example.com:443 (not allowed)\ndeny network-outbound registry.example.com:443 (not allowed)\n</sandbox_violations>';
    const { run } = scripted({ 'npm ci': { exitCode: 1, output } });

    const result = await runVerification(['npm ci'], { ...options, run });

    expect(result.steps[0]!.refusedHosts).toEqual(['registry.example.com']);
    const description = describeFailure(result);
    expect(description.split('\n\n')[0]).toBe('`npm ci` exited with code 1.');
    expect(description.split('\n\n')[1]).toContain("The sandbox refused the repo's setup or verification command the network to `registry.example.com`");
    expect(description).toContain('`allowed-hosts`');
  });

  it('says nothing about the sandbox when a command failed without a refused host', async () => {
    const { run } = scripted({ 'npm test': { exitCode: 1, output: 'expected 2 to be 3' } });

    const result = await runVerification(['npm test'], { ...options, run });

    expect(result.steps[0]!.refusedHosts).toEqual([]);
    expect(describeFailure(result)).not.toContain('sandbox');
  });

  it('treats a timeout as a failure', async () => {
    const { run } = scripted({ 'npm test': { exitCode: null, timedOut: true } });

    const result = await runVerification(['npm test'], { ...options, run });

    expect(result.passed).toBe(false);
    expect(describeFailure(result)).toContain('`npm test` did not finish within 30 seconds and was stopped. A repo whose commands need longer can be given it with "Longest a setup or verification command may run".');
    expect(result.timeoutMs).toBe(30_000);
    expect(describeFailure(result)).toContain('(no output)');
    // Stopped as its shell happened to exit with 0: still not a pass.
    const late = scripted({ 'npm test': { exitCode: 0, timedOut: true } });
    expect((await runVerification(['npm test', 'npm run lint'], { ...options, run: late.run })).passed).toBe(false);
    expect(late.ran).toEqual(['npm test']);
  });

  it('says when a process of a failed command was killed, and how to tell whether memory ran out', async () => {
    const output = 'Compiling wgpu-core v24.0.0\nerror: could not compile `wgpu-core` (lib)\n\nCaused by:\n  process didn\'t exit successfully: `rustc --crate-name wgpu_core` (signal: 9, SIGKILL: kill)';
    const { run } = scripted({ 'cargo test': { exitCode: 101, output } });

    const result = await runVerification(['cargo test'], { ...options, run });

    expect(result.steps[0]!.killed).toBe(true);
    const description = describeFailure(result);
    expect(description).toContain('`cargo test` exited with code 101.\n\n' + KILLED_NOTE + '\n\n```');
    expect(description).toContain('journalctl -k');
  });

  it('says nothing of a kill for an ordinary failure or a time-out, when the factory sent the SIGKILL itself', async () => {
    const { run } = scripted({ 'npm test': { exitCode: 1, output: 'expected 2 to be 3' }, slow: { exitCode: null, timedOut: true, output: 'SIGKILL' } });

    const failed = await runVerification(['npm test'], { ...options, run });
    const slow = await runVerification(['slow'], { ...options, run });

    expect(failed.steps[0]).not.toHaveProperty('killed');
    expect(slow.steps[0]).not.toHaveProperty('killed');
    expect(describeFailure(failed)).not.toContain('SIGKILL');
  });

  it('says how long a command that ran out of time was given, in minutes', async () => {
    const { run } = scripted({ 'cargo test': { exitCode: null, timedOut: true } });

    const one = await runVerification(['cargo test'], { ...options, timeoutMs: 60_000, run });
    const many = await runVerification(['cargo test'], { ...options, timeoutMs: 45 * 60_000, run });

    expect(describeFailure(one)).toContain('did not finish within 1 minute and was stopped.');
    expect(describeFailure(many)).toContain('did not finish within 45 minutes and was stopped.');
    expect(describeFailure({ ...many, timeoutMs: 1_000 })).toContain('within 1 second');
    expect(describeFailure({ passed: false, steps: many.steps })).toContain('did not finish in time and was stopped.');
  });

  it('keeps only the end of long output, and says so', async () => {
    const output = Array.from({ length: 200 }, (_, index) => `line ${index + 1}`).join('\n');
    const { run } = scripted({ build: { exitCode: 2, output } });

    const result = await runVerification(['build'], { ...options, run });

    expect(result.steps[0]!.outputTail.startsWith('(the last 80 of 200 lines)\nline 121\n')).toBe(true);
    expect(result.steps[0]!.outputTail.endsWith('line 200')).toBe(true);
  });

  it('cuts a line of the output too long to read to its start and end, and keeps the lines around it', async () => {
    const rustc = `rustc --crate-name sigil ${'--extern serde=/work/target/debug/deps/libserde-0123.rlib '.repeat(100)}-L dependency=/work/target/debug/deps`;
    const { run } = scripted({ 'cargo test': { exitCode: 101, output: `   Compiling sigil v0.1.0\n${rustc}\nerror: could not write output: No space left on device` } });

    const result = await runVerification(['cargo test'], { ...options, run });

    const lines = result.steps[0]!.outputTail.split('\n');
    expect(lines[0]).toBe('   Compiling sigil v0.1.0');
    expect(lines[1]).toMatch(/^rustc --crate-name sigil --extern serde=.* … \([\d,]+ characters left out\) … .*-L dependency=\/work\/target\/debug\/deps$/);
    expect(lines[1]!.length).toBeLessThan(900);
    expect(lines[2]).toBe('error: could not write output: No space left on device');
  });

  it('passes trivially with no commands', async () => {
    expect(await runVerification([], { ...options, run: scripted({}).run })).toEqual({ passed: true, timeoutMs: 30_000, steps: [] });
  });
});

describe('killedBySignal', () => {
  const result = (exitCode: number | null, output = '', timedOut = false) => ({ exitCode, output, timedOut });

  it("takes the shell's exit code 137 as a kill", () => {
    expect(killedBySignal(result(137))).toBe(true);
  });

  it('reads the kill from what bash, cargo and Node write', () => {
    expect(killedBySignal(result(1, 'bash: line 1:  4242 Killed                  cargo build'))).toBe(true);
    expect(killedBySignal(result(1, 'make: *** [all] Error 1\r\nKilled'))).toBe(true);
    expect(killedBySignal(result(101, '(signal: 9, SIGKILL: kill)'))).toBe(true);
    expect(killedBySignal(result(1, 'Error: worker exited with signal SIGKILL'))).toBe(true);
  });

  it('is not fooled by the word in passing, and never counts a time-out', () => {
    expect(killedBySignal(result(1, 'Killed 3 mutants out of 4'))).toBe(false);
    expect(killedBySignal(result(1, 'signal: 90 received'))).toBe(false);
    expect(killedBySignal(result(137, '', true))).toBe(false);
    expect(killedBySignal(result(null))).toBe(false);
  });
});
