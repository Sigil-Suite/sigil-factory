// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { SHUTDOWN_DEADLINE_MS } from './factory.js';
import { DEFAULT_STOP_DEADLINE_MS } from './orchestrator/worker.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const deploy = (file: string) => readFileSync(path.join(repo, 'deploy', file), 'utf8');
const INSTALLERS = ['install.sh', 'install-macos.sh', 'install-windows.ps1'];

/** The `NAME=value` lines of a settings file, as systemd reads them. */
function parseEnvFile(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
}

describe('deployment files', () => {
  it('ships a settings file the service accepts, with no secret in it', () => {
    const env = parseEnvFile(deploy('factory.env.example'));
    const config = loadConfig(env);

    expect(config).toMatchObject({ host: '127.0.0.1', port: 8787, logLevel: 'info', workDir: path.resolve('/var/lib/sigil-factory-work') });
    expect(Object.keys(env).every((name) => name.startsWith('SIGIL_FACTORY_'))).toBe(true);
    expect(Object.keys(env).join(' ')).not.toMatch(/TOKEN|PAT|PASSWORD|API_KEY/);
  });

  it('agrees on paths across the unit, the settings file, the admin command and the install script', () => {
    const env = parseEnvFile(deploy('factory.env.example'));
    const unit = deploy('sigil-factory.service');
    const command = deploy('sigil-factory');
    const install = deploy('install.sh');

    expect(unit).toContain('ExecStart=/usr/bin/node /opt/sigil-factory/apps/server/dist/index.js');
    expect(unit).toContain('EnvironmentFile=/etc/sigil-factory/factory.env');
    expect(unit).toContain(`ReadWritePaths=${env.SIGIL_FACTORY_DATA_DIR} ${env.SIGIL_FACTORY_WORK_DIR}`);
    expect(unit).toContain('User=sigil-factory');
    expect(command).toContain('/opt/sigil-factory/apps/server/dist/cli.js');
    expect(command).toContain('ENV_FILE=/etc/sigil-factory/factory.env');
    expect(install).toContain(`DATA_DIR=${env.SIGIL_FACTORY_DATA_DIR}`);
    expect(install).toContain(`WORK_DIR=${env.SIGIL_FACTORY_WORK_DIR}`);
    expect(install).toContain(`"$ETC_DIR/master.key"`);
    expect(env.SIGIL_FACTORY_MASTER_KEY_FILE).toBe('/etc/sigil-factory/master.key');
    expect(deploy('Caddyfile')).toContain(`reverse_proxy ${env.SIGIL_FACTORY_HOST}:${env.SIGIL_FACTORY_PORT}`);
  });

  it('installs the PDF tools on every run, so that an upgrade adds them too, and says which it installed', () => {
    const install = deploy('install.sh').replace(/\r\n/g, '\n');
    const lines = install.split('\n');
    const at = (start: string) => lines.findIndex((line) => line.startsWith(start));

    // At the top level, beside the sandbox's tools, and not in a branch only a fresh install takes.
    expect(at('pdf_packages=(python3 poppler-utils qpdf)')).toBeGreaterThan(at('apt-get install -y -qq ca-certificates curl git gnupg rsync bubblewrap socat ripgrep'));
    expect(at('apt-get install -y -qq "${pdf_packages[@]}" >/dev/null')).toBeGreaterThan(at('pdf_packages=('));
    // pypdf where the release has it, and a warning where it does not.
    expect(install).toMatch(/^if apt-cache show python3-pypdf >\/dev\/null 2>&1; then\n {2}pdf_packages\+=\(python3-pypdf\)\nfi$/m);
    expect(install).toContain('(pdftotext, pdfinfo) and qpdf $(package_version qpdf) for reading PDF reference files"');
    expect(install).toContain('echo "WARNING: python3-pypdf is not in this release\'s packages');
  });

  describe("headless Chromium's system libraries (bug 642)", () => {
    const install = deploy('install.sh').replace(/\r\n/g, '\n');
    // The installer's own lines, from its list of libraries to the line that counts what it installed, run with
    // apt-cache answering from the packages a release is given here and apt-get saying what it was asked to install.
    const block = (): string => {
      const lines = install.split('\n');
      const start = lines.findIndex((line) => line.startsWith('BROWSER_LIBRARIES=('));
      const end = lines.findIndex((line) => line.startsWith('echo "Installed ${#browser_libraries[@]}'));
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      return lines.slice(start, end + 1).join('\n');
    };
    const installOn = (known: string[]) =>
      spawnSync(
        BASH!,
        ['-c', ['set -euo pipefail', 'exec 3>&1', `apt-cache() { case " ${known.join(' ')} " in *" $2 "*) return 0 ;; *) return 100 ;; esac; }`, 'apt-get() { echo "apt-get $*" >&3; }', block()].join('\n')],
        { encoding: 'utf8' },
      );

    it.skipIf(!BASH)("installs every library Playwright's Chromium loads, by the 64-bit time name where the release has it, and warns of one it lacks", () => {
      // Like Ubuntu 24.04, with the 64-bit time names of six of them, and here with neither name of libdrm2.
      const oldNames = ['libasound2', 'libatk-bridge2.0-0', 'libatk1.0-0', 'libatspi2.0-0', 'libcairo2', 'libcups2', 'libdbus-1-3', 'libgbm1', 'libglib2.0-0', 'libnspr4', 'libnss3', 'libpango-1.0-0', 'libx11-6', 'libxcb1', 'libxcomposite1', 'libxdamage1', 'libxext6', 'libxfixes3', 'libxkbcommon0', 'libxrandr2'];
      const ran = installOn([...oldNames, 'libasound2t64', 'libatk-bridge2.0-0t64', 'libatk1.0-0t64', 'libatspi2.0-0t64', 'libcups2t64', 'libglib2.0-0t64']);

      expect(ran.status, ran.stderr).toBe(0);
      expect(ran.stdout.split('\n').filter(Boolean)).toEqual([
        'apt-get install -y -qq --no-install-recommends libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libgbm1 libglib2.0-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2',
        'Installed 20 of 21 system libraries for a headless browser',
      ]);
      expect(ran.stderr.trim()).toBe("WARNING: neither libdrm2t64 nor libdrm2 is in this release's packages, so a headless browser may not start in a job");
    });

    it.skipIf(!BASH)('asks apt-get for nothing, and does not stop, on a release that has none of them', () => {
      const ran = installOn([]);

      expect(ran.status, ran.stderr).toBe(0);
      expect(ran.stdout.split('\n').filter(Boolean)).toEqual(['Installed 0 of 21 system libraries for a headless browser']);
      expect(ran.stderr.match(/^WARNING: neither /gm)).toHaveLength(21);
    });

    it('installs them at the top level, after the sandbox tools, so that an upgrade adds them too', () => {
      const lines = install.split('\n');

      expect(lines.findIndex((line) => line.startsWith('mapfile -t browser_libraries < <(browser_packages)'))).toBeGreaterThan(lines.findIndex((line) => line.startsWith('apt-get install -y -qq ca-certificates')));
    });
  });

  it("sets the kernel's writeback and swap settings in a file of its own, which the playbook's removal takes away (bug 699)", () => {
    const install = deploy('install.sh');
    const playbook = readFileSync(path.join(repo, 'docs', 'playbooks', 'linux.md'), 'utf8');

    expect(install).toContain('SYSCTL_FILE=/etc/sysctl.d/60-sigil-factory.conf');
    for (const setting of ['vm.swappiness = 10', 'vm.dirty_background_bytes = 67108864', 'vm.dirty_bytes = 268435456']) {
      expect(install).toMatch(new RegExp(`^${setting.replace(/\./g, '\\.')}$`, 'm'));
    }
    expect(install).toContain('sysctl -q -p "$SYSCTL_FILE"');
    expect(playbook.slice(playbook.indexOf('\n## Remove'))).toContain('sudo rm -f /etc/sysctl.d/60-sigil-factory.conf');
  });

  it("sets none of the settings under which the sandbox cannot mount a fresh /proc, and keeps the rest of the hardening", () => {
    const unit = deploy('sigil-factory.service');
    // Each made bubblewrap fail with "Can't mount proc on /newroot/proc" on an Azure VM with Ubuntu 24.04 (see the Linux playbook).
    for (const setting of ['ProtectKernelTunables', 'ProtectKernelLogs', 'ProtectHostname']) {
      expect(unit).not.toMatch(new RegExp(`^${setting}=`, 'm'));
    }
    for (const setting of ['NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes', 'PrivateDevices=yes', 'ProtectKernelModules=yes', 'CapabilityBoundingSet=']) {
      expect(unit).toMatch(new RegExp(`^${setting}$`, 'm'));
    }
  });

  it('turns RestrictSUIDSGID off, under whose filter bubblewrap 0.12 cannot open a bind source (bug 755)', () => {
    const unit = deploy('sigil-factory.service');
    // Its filter answers openat2 with ENOSYS, and bubblewrap 0.12 does not fall back to openat (Debian 13).
    expect(unit.match(/^RestrictSUIDSGID=.*$/gm)).toEqual(['RestrictSUIDSGID=no']);
    // What still keeps the service's processes from gaining privileges through a setuid file.
    expect(unit).toMatch(/^NoNewPrivileges=yes$/m);
  });

  it("delegates its cgroup to the service, which then keeps a job's processes in one of their own (bug 699)", () => {
    const unit = deploy('sigil-factory.service');
    const env = parseEnvFile(unit.split('\n').filter((line) => line.startsWith('Environment=')).map((line) => line.slice('Environment='.length)).join('\n'));

    expect(unit).toMatch(/^Delegate=yes$/m);
    expect(loadConfig({ ...parseEnvFile(deploy('factory.env.example')), ...env })).toMatchObject({ jobCgroup: 'delegated' });
    // With it, /sys/fs/cgroup is read-only to the service, and the cgroup delegated to it cannot be changed (systemd 255).
    expect(unit).not.toMatch(/^ProtectControlGroups=/m);
  });

  it('agrees on paths across the macOS installer, service, run script and admin command', () => {
    const install = deploy('install-macos.sh');
    const plist = deploy('com.sigilfactory.server.plist');
    const run = deploy('run-service-macos');
    const command = deploy('sigil-factory-macos');

    for (const text of [install, plist, command]) {
      expect(text).toContain('_sigilfactory');
    }
    expect(install).toContain('LABEL=com.sigilfactory.server');
    expect(plist).toContain('<string>com.sigilfactory.server</string>');
    expect(plist).toContain('<string>/usr/local/sigil-factory/deploy/run-service-macos</string>');
    expect(plist).toContain('__NODE_DIR__');
    expect(install).toContain('s|__NODE_DIR__|$NODE_DIR|');
    expect(plist).toContain('<string>/usr/local/var/log/sigil-factory.log</string>');
    expect(install).toContain('LOG_FILE=/usr/local/var/log/sigil-factory.log');
    for (const text of [run, command]) {
      expect(text).toContain('ENV_FILE=/usr/local/etc/sigil-factory/factory.env');
    }
    expect(run).toContain('/usr/local/sigil-factory/apps/server/dist/index.js');
    expect(command).toContain('/usr/local/sigil-factory/apps/server/dist/cli.js');
    // Every tag the plist opens is closed.
    for (const tag of ['dict', 'array', 'plist']) {
      expect(plist.match(new RegExp(`<${tag}[ >]`, 'g'))?.length, tag).toBe(plist.match(new RegExp(`</${tag}>`, 'g'))?.length);
    }
  });

  it("keeps the service running when the kernel kills one job's process for want of memory", () => {
    // systemd's default, OOMPolicy=stop, stops the whole unit, and every running job with it.
    expect(deploy('sigil-factory.service')).toMatch(/^OOMPolicy=continue$/m);
  });

  it('gives a stop longer than the service takes to cancel its jobs and exit, on Linux and on macOS', () => {
    const unit = Number(/^TimeoutStopSec=(\d+)$/m.exec(deploy('sigil-factory.service'))?.[1]);
    const plist = Number(/<key>ExitTimeOut<\/key>\s*<integer>(\d+)<\/integer>/.exec(deploy('com.sigilfactory.server.plist'))?.[1]);

    expect(DEFAULT_STOP_DEADLINE_MS).toBeLessThan(SHUTDOWN_DEADLINE_MS);
    for (const seconds of [unit, plist]) {
      expect(seconds * 1_000).toBeGreaterThan(SHUTDOWN_DEADLINE_MS);
    }
  });

  it('turns the example settings into ones the service accepts on macOS', () => {
    // The same substitutions the macOS installer makes with sed, which makes them on every line.
    const text = deploy('factory.env.example')
      .replaceAll('/var/lib/sigil-factory', '/usr/local/var/sigil-factory')
      .replaceAll('/etc/sigil-factory/master.key', '/usr/local/etc/sigil-factory/master.key');
    const config = loadConfig(parseEnvFile(text));

    expect(config.dataDir).toBe(path.resolve('/usr/local/var/sigil-factory'));
    expect(config.workDir).toBe(path.resolve('/usr/local/var/sigil-factory-work'));
    expect(deploy('install-macos.sh')).toContain('WORK_DIR=/usr/local/var/sigil-factory-work');
    expect(config.masterKeyFile).toBe(path.resolve('/usr/local/etc/sigil-factory/master.key'));
  });

  it('writes Windows settings the service accepts, and agrees on file names', () => {
    const install = deploy('install-windows.ps1');
    const lines = [...install.matchAll(/^\s+['"]((?:SIGIL_FACTORY|CLAUDE_CODE)_[A-Z_]+)=(.*)['"]$/gm)].map((match) => [match[1]!, match[2]!] as const);
    const env = Object.fromEntries(lines.map(([name, value]) => [name, value.replace('$DataDir', 'C:\\data').replace('$WorkDir', 'C:\\work').replace('$keyFile', 'C:\\cfg\\master.key').replace('$bash', 'C:\\Git\\bin\\bash.exe')]));

    expect(Object.keys(env)).toEqual(['SIGIL_FACTORY_HOST', 'SIGIL_FACTORY_PORT', 'SIGIL_FACTORY_DATA_DIR', 'SIGIL_FACTORY_WORK_DIR', 'SIGIL_FACTORY_MASTER_KEY_FILE', 'SIGIL_FACTORY_LOG_LEVEL', 'CLAUDE_CODE_GIT_BASH_PATH']);
    // Read as on Windows, wherever the test runs.
    expect(loadConfig(env, 'win32')).toMatchObject({
      host: '127.0.0.1',
      port: 8787,
      logLevel: 'info',
      workDir: 'C:\\work',
      agentDeniedPaths: ['Read(//c/data)', 'Read(//c/data/**)', 'Edit(//c/data)', 'Edit(//c/data/**)', 'Read(//c/cfg/master.key)', 'Edit(//c/cfg/master.key)'],
    });
    expect(install).toContain("if (-not $WorkDir) { $WorkDir = Join-Path $ConfigDir 'work' }");
    for (const file of ['run-service-windows.ps1', 'sigil-factory.ps1']) {
      expect(install).toContain(`deploy\\${file}`);
      expect(deploy(file)).toContain("settings-windows.ps1'");
    }
    expect(deploy('settings-windows.ps1')).toContain('function Import-FactorySettings');
    expect(deploy('run-service-windows.ps1')).toContain('apps\\server\\dist\\index.js');
    expect(deploy('sigil-factory.ps1')).toContain('apps\\server\\dist\\cli.js');
  });

  it('keeps Unix line endings in files that run on Linux or macOS', () => {
    for (const file of ['install.sh', 'sigil-factory', 'sigil-factory.service', 'factory.env.example', 'Caddyfile', 'install-macos.sh', 'run-service-macos', 'sigil-factory-macos', 'com.sigilfactory.server.plist']) {
      expect(deploy(file), file).not.toContain('\r');
    }
  });

  it('has every installer install the package, choosing and building no files of its own', () => {
    for (const file of INSTALLERS) {
      const install = deploy(file);
      expect(install, file).toMatch(/scripts[/\\]package\.mjs['"]?\)? --build --out/);
      expect(install, file).toContain('sigil-factory-package.json');
      expect(install, file).toMatch(/--package|\$Package/);
      expect(install, file).not.toMatch(/npm(\.cmd)? (ci|run build)\b/);
      expect(install, file).not.toMatch(/--exclude|\/XD /);
    }
  });

  it('asks for the Node.js the package declares, everywhere', () => {
    const floor = /^>=(\d+)$/.exec(JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).engines.node)?.[1];

    expect(floor).toBe('24');
    expect(deploy('install.sh')).toContain(`MIN_NODE_MAJOR=${floor}`);
    expect(deploy('install.sh')).toContain(`NODE_MAJOR=${floor}`);
    expect(deploy('install-macos.sh')).toContain(`MIN_NODE_MAJOR=${floor}`);
    expect(deploy('install-windows.ps1')).toContain(`$MinNodeMajor = ${floor}`);
    expect(readFileSync(path.join(repo, 'azure-pipelines.yml'), 'utf8')).toContain(`version: ${floor}.x`);
  });
});

/**
 * A bash that is not WSL's: on Windows, Git for Windows' own, since `bash` there can be WSL's,
 * which would run the test in another machine. Null where there is none.
 */
function findBash(): string | null {
  if (process.platform !== 'win32') {
    return spawnSync('bash', ['--version']).status === 0 ? 'bash' : null;
  }
  return [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe')].find((candidate) => existsSync(candidate)) ?? null;
}
const BASH = findBash();
/** PowerShell 7, or Windows PowerShell where it is the one there is. Null where there is none. */
const POWERSHELL = ['pwsh', ...(process.platform === 'win32' ? ['powershell'] : [])].find((shell) => !spawnSync(shell, ['-NoProfile', '-Command', 'exit 0']).error) ?? null;

/** One function of an installer, by its name, as the script defines it: from its first line to the closing brace at the start of a line. */
function functionOf(script: string, opening: RegExp): string {
  const start = script.search(opening);
  expect(start, String(opening)).toBeGreaterThanOrEqual(0);
  const end = /\r?\n\}\r?\n/.exec(script.slice(start));
  expect(end, String(opening)).not.toBeNull();
  return script.slice(start, start + end!.index + end![0].length);
}

describe("the disks' I/O scheduler (bug 699)", () => {
  // The installer's set_io_scheduler is run on its own, with findmnt, lsblk and udevadm replaced by stand-ins
  // for a data folder on the first partition of sda and a work folder on a btrfs subvolume of sdb.
  let work: string;
  beforeAll(() => {
    work = mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-io-'));
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  const posix = (file: string) => file.split(path.sep).join('/');
  const runWithBash = (name: string, disks: Record<string, string>, serials: Record<string, string>, folders = ['/var/lib/sigil-factory', '/var/lib/sigil-factory-work']) => {
    const root = path.join(work, name);
    for (const [disk, schedulers] of Object.entries(disks)) {
      mkdirSync(path.join(root, 'block', disk, 'queue'), { recursive: true });
      writeFileSync(path.join(root, 'block', disk, 'queue', 'scheduler'), `${schedulers}\n`);
    }
    const rules = posix(path.join(root, 'rules.d', '60-sigil-factory-io.rules'));
    const script = [
      'set -euo pipefail',
      `findmnt() { case "$*" in *sigil-factory-work*) echo '/dev/sdb[/@]' ;; *sigil-factory*) echo /dev/sda1 ;; esac; }`,
      `lsblk() { case "$*" in *sda1*) printf 'sda1 part\\nsda disk\\n' ;; *sdb*) printf 'sdb disk\\n' ;; *sda*) printf 'sda disk\\n' ;; esac; }`,
      `udevadm() { case "$*" in ${Object.entries(serials).map(([disk, serial]) => `*/dev/${disk}*) printf 'DEVNAME=/dev/${disk}\\nID_SERIAL=%s\\n' '${serial}' ;;`).join(' ')} esac; }`,
      functionOf(deploy('install.sh'), /^set_io_scheduler\(\) \{$/m),
      `SYS_BLOCK='${posix(path.join(root, 'block'))}' IO_RULES_FILE='${rules}'`,
      `set_io_scheduler ${folders.map((folder) => `'${folder}'`).join(' ')}`,
    ].join('\n');
    const ran = spawnSync(BASH!, ['-c', script], { encoding: 'utf8' });
    expect(ran.status, ran.stderr).toBe(0);
    const scheduler = (disk: string) => readFileSync(path.join(root, 'block', disk, 'queue', 'scheduler'), 'utf8').trim();
    return { stdout: ran.stdout, rules: existsSync(rules) ? readFileSync(rules, 'utf8') : null, scheduler, rulesFile: rules };
  };
  const rule = (match: string) => `ACTION=="add|change", SUBSYSTEM=="block", ENV{DEVTYPE}=="disk", ${match}, ATTR{queue/scheduler}=="*none]*", ATTR{queue/scheduler}="mq-deadline"`;

  it.skipIf(!BASH)('chooses mq-deadline for each disk at none under the folders, now and by a rule for every boot', () => {
    const { stdout, rules, scheduler } = runWithBash('none', { sda: '[none] mq-deadline', sdb: '[none] mq-deadline kyber' }, { sda: '3600224800c0ffee0001', sdb: '3600224800c0ffee0002' });

    // The stand-in is a plain file, so it holds what was written; the kernel's would show "[mq-deadline] none".
    expect(scheduler('sda')).toBe('mq-deadline');
    expect(scheduler('sdb')).toBe('mq-deadline');
    expect(rules!.split('\n').filter((line) => !line.startsWith('#'))).toEqual([rule('ENV{ID_SERIAL}=="3600224800c0ffee0001"'), rule('ENV{ID_SERIAL}=="3600224800c0ffee0002"'), '']);
    expect(stdout).toContain('Set the I/O scheduler of the disk sda to mq-deadline');
  });

  it.skipIf(!BASH)('names a disk once, by its kernel name where its serial number has a character a rule would misread', () => {
    const { rules } = runWithBash('once', { sda: '[none] mq-deadline' }, { sda: 'Msft Virtual*Disk' }, ['/var/lib/sigil-factory', '/var/lib/sigil-factory']);

    expect(rules!.split('\n').filter((line) => !line.startsWith('#'))).toEqual([rule('KERNEL=="sda"'), '']);
  });

  it.skipIf(!BASH)('leaves a disk at another scheduler as it is, and keeps its rule for the next boot, so that a second run writes the same', () => {
    const first = runWithBash('again', { sda: '[mq-deadline] none', sdb: 'mq-deadline [bfq] none' }, { sda: 'A1', sdb: 'B2' });
    const second = runWithBash('again', { sda: '[mq-deadline] none', sdb: 'mq-deadline [bfq] none' }, { sda: 'A1', sdb: 'B2' });

    expect(first.scheduler('sdb')).toBe('mq-deadline [bfq] none');
    expect(first.stdout).toContain('The disk sdb keeps its I/O scheduler: mq-deadline [bfq] none');
    expect(second.rules).toBe(first.rules);
    expect(first.rules).toContain(rule('ENV{ID_SERIAL}=="A1"'));
  });

  it.skipIf(!BASH)('writes no rule for a disk without mq-deadline, says so, and takes away the rule an earlier run wrote', () => {
    const earlier = runWithBash('without', { sda: '[none] mq-deadline', sdb: '[none] mq-deadline' }, { sda: 'A1', sdb: 'B2' });
    expect(earlier.rules).toContain(rule('ENV{ID_SERIAL}=="A1"'));

    // The same machine, its disks now offering only none: a rule for a scheduler the disk has not got would fail at each boot.
    const { stdout, rules, scheduler } = runWithBash('without', { sda: '[none]', sdb: '[none]' }, {});

    expect(rules).toBeNull();
    expect(scheduler('sda')).toBe('[none]');
    expect(stdout).toContain('the disk sda offers no mq-deadline I/O scheduler ([none])');
  });

  it("is called with the data folder and the work folder, and the playbook's removal takes its rules away", () => {
    const install = deploy('install.sh');
    const playbook = readFileSync(path.join(repo, 'docs', 'playbooks', 'linux.md'), 'utf8');

    expect(install).toMatch(/^set_io_scheduler "\$\{DATA_IN_ENV:-\$DATA_DIR\}" "\$\{WORK_IN_ENV:-\$WORK_DIR\}"$/m);
    expect(install).toContain('IO_RULES_FILE=/etc/udev/rules.d/60-sigil-factory-io.rules');
    expect(install.search(/^set_io_scheduler "/m)).toBeLessThan(install.search(/^systemctl restart sigil-factory.service$/m));
    expect(playbook.slice(playbook.indexOf('\n## Remove'))).toContain('sudo rm -f /etc/udev/rules.d/60-sigil-factory-io.rules');
  });
});

describe('the drain before an upgrade', () => {
  // Each installer's stop is run on its own, with the service manager and the installed admin
  // command replaced by stand-ins that write down what they were asked, in order.
  let work: string;
  beforeAll(() => {
    work = mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-installer-'));
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  const SHELL_INSTALLERS = [
    { file: 'install.sh', manager: 'systemctl', running: 'is-active', stop: 'systemctl stop sigil-factory.service', was: 'WAS_ACTIVE' },
    { file: 'install-macos.sh', manager: 'launchctl', running: 'print', stop: 'launchctl bootout system/com.sigilfactory.server', was: 'WAS_LOADED' },
  ] as const;

  /** Runs an installer's `stop_service` with a service that is running or not, a drain asked for or not, and an admin command that ends with `exit`. */
  const stopWithBash = (installer: (typeof SHELL_INSTALLERS)[number], { running, drain, exit = 0 }: { running: boolean; drain: boolean; exit?: number }) => {
    const log = path.join(work, `${installer.file}-${running}-${drain}-${exit}.log`).split(path.sep).join('/');
    const command = path.join(work, `admin-${exit}`).split(path.sep).join('/');
    const script = [
      'set -euo pipefail',
      `LOG='${log}'`,
      `: > "$LOG"`,
      `printf '#!/usr/bin/env bash\\necho "admin $*" >> "%s"\\necho "Draining: no queued job starts."\\nexit ${exit}\\n' "$LOG" > '${command}'`,
      `chmod +x '${command}'`,
      `${installer.manager}() { echo "${installer.manager} $*" >> "$LOG"; if [ "$1" = ${installer.running} ]; then [ ${running ? 'yes' : 'no'} = yes ]; fi; }`,
      `say() { echo "say $1" >> "$LOG"; }`,
      `LABEL=com.sigilfactory.server DRAIN=${drain ? 'yes' : 'no'} DRAIN_MINUTES=45 ADMIN_COMMAND='${command}'`,
      functionOf(deploy(installer.file), /^stop_service\(\) \{$/m),
      'stop_service',
      `echo "${installer.was}=$${installer.was}" >> "$LOG"`,
    ].join('\n');
    const ran = spawnSync(BASH!, ['-c', script], { encoding: 'utf8' });
    expect(ran.status, ran.stderr).toBe(0);
    return { lines: readFileSync(log, 'utf8').trim().split('\n'), stdout: ran.stdout };
  };

  for (const installer of SHELL_INSTALLERS) {
    describe(installer.file, () => {
      it.skipIf(!BASH)('drains a running service with the installed admin command before it stops it', () => {
        expect(stopWithBash(installer, { running: true, drain: true }).lines).toEqual([
          expect.stringMatching(new RegExp(`^${installer.manager} ${installer.running} `)),
          'say Draining: letting running jobs finish, for up to 45 minutes',
          `admin drain --deadline 45 --reason Upgrade by deploy/${installer.file}`,
          installer.stop,
          `${installer.was}=yes`,
        ]);
      });

      it.skipIf(!BASH)('goes on to the stop when the drain ends with jobs cancelled at its deadline', () => {
        const { lines, stdout } = stopWithBash(installer, { running: true, drain: true, exit: 1 });

        expect(lines.slice(-3)).toEqual([`admin drain --deadline 45 --reason Upgrade by deploy/${installer.file}`, installer.stop, `${installer.was}=yes`]);
        expect(stdout).toContain('The drain did not end with every job finished (see above). The upgrade goes on; the stop cancels whatever is still running.');
      });

      it.skipIf(!BASH)('stops at once with --no-drain', () => {
        const { lines } = stopWithBash(installer, { running: true, drain: false });

        expect(lines.slice(1)).toEqual([installer.stop, `${installer.was}=yes`]);
      });

      it.skipIf(!BASH)('does nothing more on a fresh install, with no service to stop', () => {
        const { lines } = stopWithBash(installer, { running: false, drain: true });

        expect(lines).toEqual([expect.stringMatching(new RegExp(`^${installer.manager} ${installer.running} `)), `${installer.was}=no`]);
      });

      it.skipIf(!BASH)('takes --drain-minutes from 1 to 240, and says so before it needs root', () => {
        const run = (...args: string[]) => spawnSync(BASH!, [path.join(repo, 'deploy', installer.file).split(path.sep).join('/'), ...args], { encoding: 'utf8' });
        for (const minutes of ['0', '241', 'soon', '']) {
          const refused = run('--drain-minutes', minutes);
          expect(refused.status, minutes).toBe(2);
          expect(refused.stderr, minutes).toContain('--drain-minutes is a whole number of minutes from 1 to 240.');
        }
        expect(run('--drain-minutes').stderr).toContain('--drain-minutes needs a number of minutes');
        const help = run('--help');
        expect(help.status).toBe(0);
        expect(help.stdout).toContain('--drain-minutes 60');
        expect(help.stdout).toContain('--no-drain');
      });

      it('calls the stop, with its drain, where it used to stop the service: after the package is made, before the code is replaced', () => {
        const script = deploy(installer.file);
        const made = script.indexOf('is not a Sigil Factory package');
        const call = script.search(/^stop_service$/m);
        const copied = script.indexOf('rsync -a --delete');

        expect(made).toBeGreaterThan(0);
        expect(call).toBeGreaterThan(made);
        expect(copied).toBeGreaterThan(call);
        expect(script.match(new RegExp(`^\\s*${installer.manager} (stop|bootout)`, 'gm'))).toHaveLength(1);
      });
    });
  }

  describe('install-windows.ps1', () => {
    /** Runs the installer's stop with the scheduled task, the server's process and the admin command replaced, and returns what each was asked. */
    const stopWithPowerShell = ({ installed, running, noDrain, exit = 0 }: { installed: boolean; running: boolean; noDrain: boolean; exit?: number }) => {
      const command = path.join(work, `admin-${exit}.ps1`);
      const log = path.join(work, `windows-${installed}-${running}-${noDrain}-${exit}.log`);
      const install = deploy('install-windows.ps1');
      const script = [
        `$log = '${log}'`,
        "Set-Content -Path $log -Value ''",
        `Set-Content -Path '${command}' -Value ('Add-Content -Path ''${log}'' -Value ("admin " + ($args -join '' '')); Write-Output ''Draining: no queued job starts.''; exit ${exit}')`,
        "$TaskName = 'Sigil Factory'",
        `$NoDrain = $${noDrain ? 'true' : 'false'}`,
        '$DrainMinutes = 45',
        'function Say([string]$Text) { Add-Content -Path $log -Value "say $Text" }',
        `function Get-ScheduledTask { param($TaskName, $ErrorAction) Add-Content -Path $log -Value 'Get-ScheduledTask'; if ($${installed ? 'true' : 'false'}) { [pscustomobject]@{ TaskName = $TaskName } } }`,
        "function Stop-ScheduledTask { param($TaskName, $ErrorAction) Add-Content -Path $log -Value 'Stop-ScheduledTask' }",
        `function Get-CimInstance { param($ClassName, $Filter) if ($${running ? 'true' : 'false'}) { [pscustomobject]@{ ProcessId = 7; CommandLine = 'node.exe C:\\Sigil\\apps\\server\\dist\\index.js' } } }`,
        'function Stop-Process { param($Id, [switch]$Force, $ErrorAction) Add-Content -Path $log -Value "Stop-Process $Id" }',
        functionOf(install, /^function Get-FactoryServer\(/m),
        functionOf(install, /^function Stop-FactoryForUpgrade\(/m),
        `$was = Stop-FactoryForUpgrade -Entry 'C:\\Sigil\\apps\\server\\dist\\index.js' -AdminCommand '${command}'`,
        'Add-Content -Path $log -Value "wasInstalled=$was"',
      ].join('\n');
      // Encoded, so that no quoting of the command line can change it.
      const ran = spawnSync(POWERSHELL!, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8' });
      expect(ran.status, ran.stderr).toBe(0);
      return { lines: readFileSync(log, 'utf8').trim().split(/\r?\n/), stdout: ran.stdout };
    };

    it.skipIf(!POWERSHELL)('drains a running server with the installed admin command before it stops the task and the server', () => {
      expect(stopWithPowerShell({ installed: true, running: true, noDrain: false }).lines).toEqual([
        'Get-ScheduledTask',
        'say Draining: letting running jobs finish, for up to 45 minutes',
        'admin drain --deadline 45 --reason Upgrade by deploy\\install-windows.ps1',
        'Stop-ScheduledTask',
        'Stop-Process 7',
        'wasInstalled=True',
      ]);
    });

    it.skipIf(!POWERSHELL)('goes on to the stop when the drain ends with jobs cancelled at its deadline', () => {
      const { lines, stdout } = stopWithPowerShell({ installed: true, running: true, noDrain: false, exit: 1 });

      expect(lines.slice(-3)).toEqual(['Stop-ScheduledTask', 'Stop-Process 7', 'wasInstalled=True']);
      expect(stdout).toContain('The drain did not end with every job finished (see above). The upgrade goes on; the stop cancels whatever is still running.');
    });

    it.skipIf(!POWERSHELL)('stops at once with -NoDrain', () => {
      expect(stopWithPowerShell({ installed: true, running: true, noDrain: true }).lines).toEqual(['Get-ScheduledTask', 'Stop-ScheduledTask', 'Stop-Process 7', 'wasInstalled=True']);
    });

    it.skipIf(!POWERSHELL)('does nothing more on a fresh install, with no task and no server', () => {
      expect(stopWithPowerShell({ installed: false, running: false, noDrain: false }).lines).toEqual(['Get-ScheduledTask', 'wasInstalled=False']);
    });

    it('calls the stop after the package is made and before the code is replaced, and takes -DrainMinutes from 1 to 240', () => {
      const install = deploy('install-windows.ps1');
      const call = install.indexOf('$wasInstalled = Stop-FactoryForUpgrade');

      expect(call).toBeGreaterThan(install.indexOf('$info.platform -ne'));
      expect(install.indexOf('robocopy.exe $packageDir')).toBeGreaterThan(call);
      expect(install).toContain('[ValidateRange(1, 240)][int]$DrainMinutes = 30');
      expect(install).toContain('[switch]$NoDrain');
    });
  });
});

/** Every file under a folder, as paths from it with forward slashes. */
const filesUnder = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));

describe('the install package', () => {
  // scripts/package.mjs, run on this checkout as the pipeline runs it, into a folder of the test's own.
  // It needs `npm run build` to have run, and installs the server's packages from npm's cache.
  let work: string;
  let out: string;
  let made: SpawnSyncReturns<string>;

  beforeAll(() => {
    work = mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-package-'));
    out = path.join(work, 'sigil-factory');
    made = spawnSync(process.execPath, [path.join(repo, 'scripts', 'package.mjs'), '--out', out], { cwd: repo, encoding: 'utf8' });
  }, 300_000);
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it('is made from the built checkout', () => {
    expect(made.status, `${made.stdout}\n${made.stderr}`).toBe(0);
    expect(JSON.parse(readFileSync(path.join(out, 'sigil-factory-package.json'), 'utf8'))).toMatchObject({ name: 'sigil-factory', platform: process.platform, arch: process.arch });
  });

  it('holds what the service reads at run time and the files the installers and services use', () => {
    const files = new Set(filesUnder(out));
    for (const folder of ['apps/server/prompts', 'apps/server/drizzle', 'apps/server/reference', 'apps/web/dist']) {
      for (const file of filesUnder(path.join(repo, folder))) {
        expect(files.has(`${folder}/${file}`), `${folder}/${file}`).toBe(true);
      }
    }
    expect([...files].filter((file) => file.startsWith('apps/server/prompts/'))).not.toHaveLength(0);
    // The reference suite's fixture, its marker file among them.
    expect(files.has('apps/server/reference/fixture/.sigil-reference')).toBe(true);
    for (const file of ['apps/server/dist/index.js', 'apps/server/dist/cli.js', 'apps/server/package.json', 'node_modules/@sigil-factory/shared/dist/index.js', 'node_modules/@sigil-factory/shared/package.json', 'LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES.md', 'docs/playbooks/linux.md']) {
      expect(files.has(file), file).toBe(true);
    }
    // Every deploy file an installer copies from the installed folder, or a service runs from it.
    const used = [
      ...[deploy('install.sh'), deploy('install-macos.sh')].flatMap((text) => [...text.matchAll(/\$APP_DIR\/deploy\/([\w.$-]+)/g)].map((match) => match[1]!.replace('$LABEL', 'com.sigilfactory.server'))),
      ...[...deploy('install-windows.ps1').matchAll(/'deploy\\([\w.-]+)'/g)].map((match) => match[1]!),
      ...[...deploy('com.sigilfactory.server.plist').matchAll(/\/usr\/local\/sigil-factory\/deploy\/([\w.-]+)/g)].map((match) => match[1]!),
    ];
    expect(used.length).toBeGreaterThan(8);
    for (const file of used) {
      expect(files.has(`deploy/${file}`), `deploy/${file}`).toBe(true);
    }
    for (const name of ['fastify', 'drizzle-orm', '@libsql/client', '@anthropic-ai/claude-agent-sdk', 'pino', 'zod', 'qrcode-generator']) {
      expect(existsSync(path.join(out, 'node_modules', name, 'package.json')), name).toBe(true);
    }
  });

  it('holds nothing that only builds or tests the factory', () => {
    const tools = ['vitest', '@vitest', 'playwright', 'playwright-core', '@playwright', 'eslint', 'typescript', 'typescript-eslint', 'drizzle-kit', 'vite', 'tsx', 'jsdom', '@testing-library'];
    for (const tool of tools) {
      expect(existsSync(path.join(out, 'node_modules', tool)), tool).toBe(false);
    }
    const ours = filesUnder(out).filter((file) => !file.includes('node_modules/'));
    expect(ours.filter((file) => /(^|\/)(\.claude|coverage|e2e|src|scripts|tools|packages)\//.test(file))).toEqual([]);
    // The reference suite's fixture is a repo's content, which the factory pushes, and its tests are part of it: they test the fixture, not the factory.
    const fixture = 'apps/server/reference/fixture/';
    expect(ours.filter((file) => !file.startsWith(fixture) && /\.(test|spec|contract)\.[jt]sx?$|\.tsbuildinfo$|\.d\.ts$|\.ts$/.test(file))).toEqual([]);
    expect(ours.filter((file) => file.startsWith(fixture) && /\.ts$/.test(file))).toEqual([]);
    expect(ours.filter((file) => /^apps\/server\/dist\/(live\/|(.*\/)?testing\.js$|orchestrator\/fakes\.js$)/.test(file))).toEqual([]);
    // The work item skill is for people writing work items, and is taken from a checkout: neither it nor what writes it is installed.
    expect(ours.filter((file) => /^(skills\/|apps\/server\/dist\/skill\/)/.test(file))).toEqual([]);
  });

  it('finds every module the server imports', () => {
    const dist = path.join(out, 'apps', 'server', 'dist');
    const modules = filesUnder(dist).filter((file) => file.endsWith('.js'));
    const missing = modules.flatMap((file) =>
      [...readFileSync(path.join(dist, file), 'utf8').matchAll(/(?:from|import\()\s*'(\.{1,2}\/[^']+)'/g)]
        .map((match) => path.join(path.dirname(path.join(dist, file)), match[1]!))
        .filter((target) => !existsSync(target))
        .map((target) => `${file} imports ${path.relative(dist, target)}`),
    );
    expect(missing).toEqual([]);

    // Loading each module, from the package's own node_modules, proves its packages are there and load
    // on this platform. index.js is left out: loading it starts the service.
    const urls = modules.filter((file) => file !== 'index.js').map((file) => pathToFileURL(path.join(dist, file)).href);
    // On standard input, not the command line: Windows ends a command line at 32,767 characters, and the list is longer.
    const loaded = spawnSync(process.execPath, ['--input-type=module'], { cwd: out, encoding: 'utf8', input: `for (const url of ${JSON.stringify(urls)}) await import(url);` });
    expect(loaded.status, loaded.stderr).toBe(0);
  });

  it('runs the admin command from the installed folder', () => {
    const help = spawnSync(process.execPath, [path.join(out, 'apps', 'server', 'dist', 'cli.js'), 'help'], { cwd: out, encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });

    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain('Usage: factory <command>');
    expect(help.stdout).toContain('set-credential');
  });
});

describe('receiving a package from a pipeline (deploy/receive-package.sh)', () => {
  // The script runs as a key's forced command: it reads a tarball on standard input, checks it,
  // and runs the package's installer with sudo. Here sudo is a stand-in that writes down what
  // it was asked to run, and the tarballs are made with bash's tar.
  let work: string;
  beforeAll(() => {
    work = mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-receive-'));
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  const posix = (file: string) => file.split(path.sep).join('/');
  let made = 0;

  /** Makes a tarball with `prepare`, a bash snippet run in an empty folder, of the entries `entries`; returns its path. */
  const tarball = (prepare: string, entries: string, options = '') => {
    made += 1;
    const folder = posix(path.join(work, `make-${made}`));
    const file = posix(path.join(work, `package-${made}.tar.gz`));
    // Written to a relative path: GNU tar takes the "C:" of a Windows path for a remote host.
    const ran = spawnSync(BASH!, ['-c', `set -euo pipefail; mkdir -p '${folder}'; cd '${folder}'; ${prepare}; tar ${options} -czf '../package-${made}.tar.gz' ${entries}`], { encoding: 'utf8' });
    expect(ran.status, ran.stderr).toBe(0);
    return file;
  };
  const PACKAGE = `mkdir -p sigil-factory/deploy; printf '{\n  "commit": "abc123",\n  "platform": "linux"\n}\n' > sigil-factory/sigil-factory-package.json; printf '#!/usr/bin/env bash\n' > sigil-factory/deploy/install.sh`;

  /** Runs the script with `input` (a file, or nothing) on standard input; returns its result and what sudo was asked to run. */
  const receive = (input: string | null, env: Record<string, string> = {}) => {
    made += 1;
    const bin = posix(path.join(work, `bin-${made}`));
    const log = posix(path.join(work, `sudo-${made}.log`));
    const temp = posix(path.join(work, `tmp-${made}`));
    const script = [
      'set -euo pipefail',
      `mkdir -p '${bin}' '${temp}'`,
      // The stand-in sudo: what it was asked, and whether the package it was given is there to install.
      `printf '#!/usr/bin/env bash\necho "sudo $*" >> "%s"\n[ -f "$4/sigil-factory-package.json" ] && echo "package there" >> "%s"\nexit 0\n' '${log}' '${log}' > '${bin}/sudo'`,
      `chmod +x '${bin}/sudo'`,
      `: > '${log}'`,
      // On Windows a folder on the PATH is written /c/..., which cygpath gives; elsewhere there is no cygpath and the path is already that.
      `PATH="$(cygpath -u '${bin}' 2>/dev/null || echo '${bin}')":"$PATH" TMPDIR='${temp}' ${Object.entries(env).map(([name, value]) => `${name}='${value}'`).join(' ')} bash '${posix(path.join(repo, 'deploy', 'receive-package.sh'))}' < ${input ? `'${input}'` : '/dev/null'}`,
    ].join('\n');
    const ran = spawnSync(BASH!, ['-c', script], { encoding: 'utf8' });
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, sudo: readFileSync(log, 'utf8').trim(), left: readdirSync(temp) };
  };

  it.skipIf(!BASH)("installs a package with the installer in it, with sudo and without --domain, and leaves nothing behind", () => {
    const result = receive(tarball(PACKAGE, 'sigil-factory'));

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Received "commit":"abc123" (');
    expect(result.sudo).toMatch(/^sudo -n \S+\/sigil-factory-deploy\.\w+\/sigil-factory\/deploy\/install\.sh --package \S+\/sigil-factory\npackage there$/);
    expect(result.sudo).not.toContain('--domain');
    expect(result.left).toEqual([]);
  });

  // As npm leaves them: a workspace package linked into node_modules, and a command in node_modules/.bin.
  it.skipIf(!BASH || process.platform === 'win32')('installs a package with symbolic links that lead inside it', () => {
    const links = `${PACKAGE}; mkdir -p sigil-factory/packages/shared sigil-factory/node_modules/@sigil-factory sigil-factory/node_modules/.bin sigil-factory/node_modules/tool; printf 'x' > sigil-factory/node_modules/tool/cli.js; ln -s ../../packages/shared sigil-factory/node_modules/@sigil-factory/shared; ln -s ../tool/cli.js sigil-factory/node_modules/.bin/tool`;
    const result = receive(tarball(links, 'sigil-factory'));

    expect(result.status, result.stderr).toBe(0);
    expect(result.sudo).toContain('package there');
  });

  it.skipIf(!BASH)('ignores a command given to ssh, and says so', () => {
    const result = receive(tarball(PACKAGE, 'sigil-factory'), { SSH_ORIGINAL_COMMAND: 'cat /etc/shadow' });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('the command "cat /etc/shadow" was ignored');
    expect(result.sudo).toContain('install.sh --package');
  });

  /** A file that holds `text`, and is no tarball. */
  const plainFile = (text: string) => {
    made += 1;
    const file = path.join(work, `plain-${made}.txt`);
    writeFileSync(file, text);
    return posix(file);
  };

  const refusals: { name: string; input: () => string | null; reason: string; env?: Record<string, string>; posixOnly?: boolean }[] = [
    { name: 'nothing on standard input', input: () => null, reason: 'no package came on standard input' },
    { name: 'a package over the size limit', input: () => tarball(PACKAGE, 'sigil-factory'), reason: 'the package is larger than 0 MB', env: { MAX_PACKAGE_MB: '0' } },
    { name: 'something that is not gzip', input: () => plainFile('not a tarball'), reason: 'what came is not a gzip file' },
    { name: 'something beside the sigil-factory folder', input: () => tarball(`${PACKAGE}; printf 'x' > beside`, 'sigil-factory beside'), reason: 'something beside the sigil-factory folder' },
    { name: 'a path with ..', input: () => tarball(`${PACKAGE}; printf 'x' > evil`, 'sigil-factory evil', `--transform='s,^evil$,sigil-factory/../evil,'`), reason: 'a path with ".."' },
    // Git for Windows cannot make a symbolic link without Developer Mode, so these run on Linux and macOS.
    { name: 'a link to an absolute path', input: () => tarball(`${PACKAGE}; ln -s /etc/passwd sigil-factory/link`, 'sigil-factory'), reason: 'a link to an absolute path (sigil-factory/link)', posixOnly: true },
    { name: 'a link out of the folder', input: () => tarball(`${PACKAGE}; mkdir -p sigil-factory/a; ln -s ../../outside sigil-factory/a/link`, 'sigil-factory'), reason: 'a link that leads out of the sigil-factory folder (sigil-factory/a/link)', posixOnly: true },
    {
      name: 'a file inside a link',
      input: () => tarball(`${PACKAGE}; ln -s deploy sigil-factory/through; printf 'x' > inner`, 'sigil-factory inner', `--transform='s,^inner$,sigil-factory/through/inner,'`),
      reason: 'something inside a link (sigil-factory/through)',
      posixOnly: true,
    },
    { name: 'a hard link', input: () => tarball(`${PACKAGE}; ln sigil-factory/deploy/install.sh sigil-factory/hard`, 'sigil-factory'), reason: 'a hard link, a device or something else', posixOnly: true },
    { name: 'a folder that is not a package', input: () => tarball(`mkdir -p sigil-factory/deploy; printf 'x' > sigil-factory/deploy/install.sh`, 'sigil-factory'), reason: 'it is not a Sigil Factory package' },
  ];
  for (const refusal of refusals) {
    it.skipIf(!BASH || (refusal.posixOnly === true && process.platform === 'win32'))(`refuses ${refusal.name}, and installs nothing`, () => {
      const result = receive(refusal.input(), refusal.env);

      expect(result.status).toBe(2);
      expect(result.stderr).toContain(refusal.reason);
      expect(result.stderr).toContain('Nothing was installed.');
      expect(result.sudo).toBe('');
      expect(result.left).toEqual([]);
    });
  }
});
