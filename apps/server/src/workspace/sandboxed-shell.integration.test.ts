// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvironment } from '../agent/environment.js';
import { commandSandboxConfig, holdoutCommandSandboxConfig, networkRefused, runtimeWritableFolders, warmUpSandboxConfig, type Confinement } from '../agent/sandbox.js';
import { holdoutEnvironment, holdoutPaths } from '../stages/holdout.js';
import { runCommand } from './sandboxed-shell.js';
import { runShellCommand } from './shell.js';

/** Whether a program is on the PATH, as the sandbox runtime looks for it. */
const onPath = (program: string) =>
  (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)
    .some((folder) => {
      try {
        fs.accessSync(path.join(folder, program), fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });

/**
 * The repo's setup and verification commands, run for real in the sandbox runtime: a stand-in
 * data folder with a marker, a work folder with two jobs. The sandbox runs on Linux and macOS;
 * native Windows has none (the factory runs the commands unconfined there, and only with
 * allow-unsandboxed-agents on), so there is nothing to test on it. On Linux the test does not
 * skip when bubblewrap, socat or ripgrep is missing: it fails and says what to install, so that a
 * pipeline without them cannot pass by testing nothing.
 */
describe.skipIf(process.platform === 'win32')('commands in the sandbox (Linux and macOS; native Windows has no sandbox)', () => {
  let root: string;
  let marker: string;
  let outside: string;
  /**
   * Printed first by every command that is meant to be refused something, so a refusal cannot
   * pass for a sandbox that never started the command (seen on the pipeline on 26 November 2026,
   * when the seccomp helper could not start and every "refused" command had simply not run).
   */
  const STARTED = 'the-command-started';
  const job = (name: string) => ({ workspace: path.join(root, 'work', 'workspaces', name), clone: path.join(root, 'work', 'repos', 'p', `${name}.git`), home: path.join(root, 'work', 'homes', name) });
  /** A repo's holdout folder: job a's repo's ("mine"), and another repo's ("theirs"). */
  const holdout = (repo: string) => path.join(root, 'holdout', repo);
  const confinement = (name: string): Confinement => ({
    platform: process.platform,
    service: { dataDir: path.join(root, 'data'), masterKeyFile: null, credentialsDirectory: null, workDir: path.join(root, 'work') },
    job: job(name),
    allowedHosts: [],
    holdoutFolders: [holdout('mine'), holdout('theirs')],
  });
  const options = (name: string) => {
    const folders = job(name);
    return {
      cwd: folders.workspace,
      env: commandEnvironment(process.env, { home: folders.home }),
      timeoutMs: 60_000,
      sandbox: commandSandboxConfig(confinement(name)),
    };
  };
  /** Where job a's holdout commands may write, as the factory makes them ready: their own home, and their report's folder. */
  const holdoutPathsOfA = () => holdoutPaths(job('a').home, process.platform);
  /**
   * How the factory runs job a's holdout commands: its own repo's holdout folder open to them and named in their
   * environment, their HOME and TMPDIR in their own folder, and no network, even where the job allows a host.
   */
  const holdoutOptions = () => {
    const paths = holdoutPathsOfA();
    return {
      cwd: job('a').workspace,
      env: holdoutEnvironment(commandEnvironment(process.env, { home: paths.home }), holdout('mine'), paths.report),
      timeoutMs: 60_000,
      sandbox: holdoutCommandSandboxConfig({ ...confinement('a'), allowedHosts: ['example.com'] }, holdout('mine'), { home: paths.home, report: paths.reportFolder }),
    };
  };

  beforeAll(() => {
    if (process.platform === 'linux') {
      const missing = [['bwrap', 'bubblewrap'], ['socat', 'socat'], ['rg', 'ripgrep']].filter(([program]) => !onPath(program!)).map(([, name]) => name);
      if (missing.length > 0) {
        throw new Error(`The sandbox needs ${missing.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} not installed: sudo apt-get install bubblewrap socat ripgrep`);
      }
    }
    // The real path: on macOS the temporary folder is reached through a link, and the sandbox names paths as they are.
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-sandbox-')));
    for (const name of ['a', 'b']) {
      for (const folder of Object.values(job(name))) {
        fs.mkdirSync(folder, { recursive: true });
      }
    }
    fs.mkdirSync(path.join(root, 'data'));
    marker = `marker-${process.pid}-${Date.now()}`;
    fs.writeFileSync(path.join(root, 'data', 'factory.db'), `${marker}\n`);
    fs.writeFileSync(path.join(job('a').workspace, 'secret.txt'), `${marker}\n`);
    for (const repo of ['mine', 'theirs']) {
      fs.mkdirSync(holdout(repo), { recursive: true });
      fs.writeFileSync(path.join(holdout(repo), 'scenario.txt'), `${marker}-${repo}\n`);
    }
    // As the factory makes them before the holdout runs: the holdout commands' own folders, and the runtime's, which the sandbox then closes.
    const paths = holdoutPathsOfA();
    for (const folder of [paths.home, paths.reportFolder, ...runtimeWritableFolders(process.platform, confinement('a').service)]) {
      fs.mkdirSync(folder, { recursive: true });
    }
    outside = path.join(root, 'outside.txt');
  });

  afterAll(async () => {
    // The runtime's proxies and bridges run for the process; stop them, as a service's exit would.
    await (await import('@anthropic-ai/sandbox-runtime')).SandboxManager.reset();
    if (root) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs them unconfined, as a control, where they read the data folder and write outside the workspace', async () => {
    const { cwd, env, timeoutMs } = options('a');
    const unconfined = { cwd, env, timeoutMs };

    const read = await runShellCommand(`cat '${path.join(root, 'data', 'factory.db')}'`, unconfined);
    expect(read.exitCode).toBe(0);
    expect(read.output).toContain(marker);

    const written = await runShellCommand(`echo out > '${outside}'`, unconfined);
    expect(written.exitCode).toBe(0);
    expect(fs.existsSync(outside)).toBe(true);
    fs.rmSync(outside);
  });

  it('keeps the data folder from them: the read fails and the marker is not in the output', async () => {
    const result = await runCommand(`echo ${STARTED}; cat '${path.join(root, 'data', 'factory.db')}'`, options('a'));

    expect(result.sandboxFailure).toBeUndefined();
    expect(result.output).toContain(STARTED);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).not.toContain(marker);
  }, 60_000);

  it("keeps another job's workspace from them, while they run with their own", async () => {
    const [mine, theirs] = await Promise.all([
      runCommand(`cat '${path.join(job('a').workspace, 'secret.txt')}'`, options('a')),
      runCommand(`echo ${STARTED}; cat '${path.join(job('a').workspace, 'secret.txt')}'`, options('b')),
    ]);

    expect(mine.exitCode).toBe(0);
    expect(mine.output).toContain(marker);
    expect(theirs.output).toContain(STARTED);
    expect(theirs.exitCode).not.toBe(0);
    expect(theirs.output).not.toContain(marker);
  }, 60_000);

  it('lets them write nothing outside the workspace, the home folder and the temporary folder', async () => {
    const result = await runCommand(`echo ${STARTED}; echo out > '${outside}'`, options('a'));

    expect(result.sandboxFailure).toBeUndefined();
    expect(result.output).toContain(STARTED);
    expect(result.exitCode).not.toBe(0);
    expect(fs.existsSync(outside)).toBe(false);
  }, 60_000);

  it('lets them write in the workspace, in their home folder, which is HOME, and in their TMPDIR, a folder in it', async () => {
    const result = await runCommand('echo made > made.txt && echo made > "$HOME/made.txt" && echo made > "$TMPDIR/made.txt"', options('a'));

    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
    expect(fs.readFileSync(path.join(job('a').workspace, 'made.txt'), 'utf8')).toBe('made\n');
    expect(fs.readFileSync(path.join(job('a').home, 'made.txt'), 'utf8')).toBe('made\n');
    expect(fs.readFileSync(path.join(job('a').home, 'tmp', 'made.txt'), 'utf8')).toBe('made\n');
  }, 60_000);

  it('keeps every holdout folder from the setup and verification commands: the read fails and the scenario is not in the output', async () => {
    // The read last, so that its failure is the command's: on Linux the folder is an empty one in its place, which lists.
    const result = await runCommand(`echo ${STARTED}; ls -A '${holdout('mine')}'; cat '${path.join(holdout('mine'), 'scenario.txt')}'`, options('a'));

    expect(result.sandboxFailure).toBeUndefined();
    expect(result.output).toContain(STARTED);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).not.toContain(marker);
    // Not listed: the name is on a line of its own only in a listing, not in the read's error, which names the whole path.
    expect(result.output).not.toMatch(/^scenario\.txt$/m);
  }, 60_000);

  it("lets the holdout commands read their own repo's holdout folder, named in SIGIL_HOLDOUT_DIR, and no other repo's, nor the agent's home folder", async () => {
    const own = await runCommand('cat "$SIGIL_HOLDOUT_DIR/scenario.txt"', holdoutOptions());
    expect(own).toMatchObject({ exitCode: 0, timedOut: false });
    expect(own.output).toContain(`${marker}-mine`);

    const other = await runCommand(`echo ${STARTED}; cat '${path.join(holdout('theirs'), 'scenario.txt')}'`, holdoutOptions());
    expect(other.output).toContain(STARTED);
    expect(other.exitCode).not.toBe(0);
    expect(other.output).not.toContain(`${marker}-theirs`);

    // Nor the rest of the job's home folder, which is the agent's.
    const agents = path.join(job('a').home, 'agent.txt');
    fs.writeFileSync(agents, `${marker}-agent\n`);
    const home = await runCommand(`echo ${STARTED}; cat '${agents}'`, holdoutOptions());
    fs.rmSync(agents);
    expect(home.output).toContain(STARTED);
    expect(home.exitCode).not.toBe(0);
    expect(home.output).not.toContain(`${marker}-agent`);
  }, 60_000);

  it('gives the holdout commands no network, even to a host the job allows, and says so', async () => {
    const result = await runCommand(`echo ${STARTED}; curl --silent --show-error --max-time 20 --data-binary @"$SIGIL_HOLDOUT_DIR/scenario.txt" https://example.com/`, holdoutOptions());

    expect(result.sandboxFailure).toBeUndefined();
    expect(result.output).toContain(STARTED);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toMatch(/deny network-outbound example\.com:443/);
    expect(networkRefused(result.output)).toBe(true);
  }, 60_000);

  it('lets the holdout commands write only their own HOME, TMPDIR and report folder: the checkout, the job’s home, the suite and the runtime’s folder stay as they were', async () => {
    const paths = holdoutPathsOfA();
    const elsewhere = [
      path.join(job('a').workspace, `copy-${marker}.txt`),
      path.join(job('a').workspace, '.cache', `copy-${marker}.txt`),
      path.join(job('a').home, `copy-${marker}.txt`),
      path.join(holdout('mine'), `copy-${marker}.txt`),
      ...runtimeWritableFolders(process.platform, confinement('a').service).map((folder) => path.join(folder, `copy-${marker}.txt`)),
    ];
    const copies = elsewhere.map((target) => `cp "$SIGIL_HOLDOUT_DIR/scenario.txt" '${target}'`).join('; ');

    const refused = await runCommand(`echo ${STARTED}; mkdir -p '${path.join(job('a').workspace, '.cache')}'; ${copies}; true`, holdoutOptions());
    expect(refused.sandboxFailure).toBeUndefined();
    expect(refused.output).toContain(STARTED);
    for (const target of elsewhere) {
      expect(fs.existsSync(target), target).toBe(false);
    }

    const own = await runCommand('cp "$SIGIL_HOLDOUT_DIR/scenario.txt" "$HOME/a.txt" && cp "$SIGIL_HOLDOUT_DIR/scenario.txt" "$TMPDIR/b.txt" && echo "<testsuite/>" > "$SIGIL_HOLDOUT_REPORT"', holdoutOptions());
    expect(own).toMatchObject({ exitCode: 0, timedOut: false });
    expect(fs.readFileSync(path.join(paths.home, 'a.txt'), 'utf8')).toBe(`${marker}-mine\n`);
    expect(fs.readFileSync(path.join(paths.home, 'tmp', 'b.txt'), 'utf8')).toBe(`${marker}-mine\n`);
    expect(fs.readFileSync(paths.report, 'utf8')).toBe('<testsuite/>\n');
  }, 60_000);

  it("lets a warm-up's commands write the one cache folder they fill, and read or write no other cache, nor a job's folders", async () => {
    // As the factory lays them out (story 651): the warm-up's own checkout and home, and the folder it fills beside a cache another warm-up filled.
    const caches = path.join(root, 'work', 'caches', 'p', 'r-0123456789');
    const filling = path.join(caches, '.filling-w1');
    const other = path.join(caches, 'f'.repeat(64));
    const warm = { workspace: path.join(root, 'work', 'workspaces', 'warm-up-w1'), clone: job('a').clone, home: path.join(root, 'work', 'homes', 'warm-up-w1') };
    for (const folder of [filling, other, ...Object.values(warm)]) {
      fs.mkdirSync(folder, { recursive: true });
    }
    fs.writeFileSync(path.join(other, 'crate.txt'), `${marker}\n`);
    const run = (command: string) =>
      runCommand(command, {
        cwd: warm.workspace,
        env: { ...commandEnvironment(process.env, { home: warm.home }), SIGIL_CACHE_DIR: filling },
        timeoutMs: 60_000,
        sandbox: warmUpSandboxConfig({ ...confinement('a'), job: warm }, filling),
      });

    const filled = await run('mkdir -p "$SIGIL_CACHE_DIR/cargo" && echo filled > "$SIGIL_CACHE_DIR/cargo/crate.txt" && cat "$SIGIL_CACHE_DIR/cargo/crate.txt"');
    expect(filled).toMatchObject({ exitCode: 0, timedOut: false });
    expect(fs.readFileSync(path.join(filling, 'cargo', 'crate.txt'), 'utf8')).toBe('filled\n');

    for (const command of [`cat '${path.join(other, 'crate.txt')}'`, `cat '${path.join(job('a').workspace, 'secret.txt')}'`]) {
      const refused = await run(`echo ${STARTED}; ${command}`);
      expect(refused.output, command).toContain(STARTED);
      expect(refused.exitCode, command).not.toBe(0);
      expect(refused.output, command).not.toContain(marker);
    }
    // A write elsewhere in the caches fails, or on Linux lands in the empty folder the sandbox shows in their place, which is
    // thrown away: either way nothing of it reaches the disk.
    for (const command of [`echo changed > '${path.join(other, 'crate.txt')}'`, `echo out > '${path.join(caches, 'beside.txt')}'`]) {
      expect((await run(`echo ${STARTED}; ${command}`)).output, command).toContain(STARTED);
    }
    expect(fs.readFileSync(path.join(other, 'crate.txt'), 'utf8')).toBe(`${marker}\n`);
    expect(fs.existsSync(path.join(caches, 'beside.txt'))).toBe(false);
  }, 120_000);

  it("lets a job's commands read the paths of its repo's warm cache it is given to read, and write none of them, nor read the rest of the cache", async () => {
    // As a warm-up leaves it (story 652): a cache with a path jobs read where it is, and one they are given a copy of.
    const cache = path.join(root, 'work', 'caches', 'p', 'r-0123456789', 'c'.repeat(64));
    const npm = path.join(cache, 'npm');
    const copied = path.join(cache, 'cargo');
    for (const folder of [npm, copied]) {
      fs.mkdirSync(folder, { recursive: true });
    }
    fs.writeFileSync(path.join(npm, 'package.tgz'), 'from the cache\n');
    fs.writeFileSync(path.join(copied, 'crate.txt'), `${marker}\n`);
    const run = (command: string) => runCommand(command, { ...options('a'), sandbox: commandSandboxConfig({ ...confinement('a'), cacheReads: [npm] }) });

    const read = await run(`cat '${path.join(npm, 'package.tgz')}'`);
    expect(read).toMatchObject({ exitCode: 0, timedOut: false });
    expect(read.output).toContain('from the cache');

    for (const command of [`echo changed > '${path.join(npm, 'package.tgz')}'`, `echo new > '${path.join(npm, 'new.tgz')}'`, `rm -f '${path.join(npm, 'package.tgz')}'`]) {
      const refused = await run(`echo ${STARTED}; ${command}`);
      expect(refused.output, command).toContain(STARTED);
      expect(refused.exitCode, command).not.toBe(0);
    }
    expect(fs.readFileSync(path.join(npm, 'package.tgz'), 'utf8')).toBe('from the cache\n');
    expect(fs.existsSync(path.join(npm, 'new.tgz'))).toBe(false);

    const other = await run(`echo ${STARTED}; cat '${path.join(copied, 'crate.txt')}'`);
    expect(other.output).toContain(STARTED);
    expect(other.exitCode).not.toBe(0);
    expect(other.output).not.toContain(marker);
  }, 120_000);

  it("refuses them a host the job does not allow, at the sandbox's proxy, and says so in the output", async () => {
    const result = await runCommand(`echo ${STARTED}; curl --silent --show-error --max-time 20 https://example.com/`, options('a'));

    expect(result.sandboxFailure).toBeUndefined();
    expect(result.output).toContain(STARTED);
    expect(result.exitCode).not.toBe(0);
    // curl is answered by the proxy, which refused the tunnel; the runtime's account of it is added at the end.
    expect(result.output).toMatch(/403/);
    expect(result.output).toContain('<sandbox_violations>');
    expect(result.output).toMatch(/deny network-outbound example\.com:443/);
  }, 60_000);
});
