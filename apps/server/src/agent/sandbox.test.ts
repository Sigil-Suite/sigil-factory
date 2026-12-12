// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { changesCode, STAGE_DEFINITIONS } from '../stages/definitions.js';
import { UnusablePathError } from './denied-paths.js';
import { THINKING_SETTINGS } from './thinking.js';
import {
  agentSettings,
  commandSandboxConfig,
  commandSandboxFailure,
  commandSandboxFailureMessage,
  commandsPlan,
  holdoutCommandSandboxConfig,
  MAX_REFUSED_HOSTS_NAMED,
  networkPolicyKey,
  networkRefused,
  OPEN_SHELL_STAGES,
  protectedWriteDenies,
  refusedHosts,
  refusedHostsNote,
  repoSettingsOverrides,
  runtimeWritableFolders,
  SANDBOX_PLATFORMS,
  sandboxFailureMessage,
  sandboxInstallHint,
  sandboxPath,
  sandboxPlan,
  sandboxRefusedCommand,
  sandboxRules,
  sandboxRuns,
  sandboxStartFailure,
  sandboxStatus,
  wslFromKernelRelease,
  type ServiceFolders,
} from './sandbox.js';

/** The folders of an install on Linux, as `deploy/install.sh` makes them. */
const LINUX_SERVICE: ServiceFolders = { dataDir: '/var/lib/sigil-factory', masterKeyFile: '/etc/sigil-factory/master.key', credentialsDirectory: null, workDir: '/var/lib/sigil-factory-work' };
const LINUX_JOB = {
  workspace: '/var/lib/sigil-factory-work/workspaces/0b5c7d6e',
  clone: '/var/lib/sigil-factory-work/repos/Contoso_Labs/Contoso_Web-1a2b3c4d5e.git',
  home: '/var/lib/sigil-factory-work/homes/0b5c7d6e',
};
const HOSTS = ['registry.npmjs.org', '*.example.com'];

describe('where the sandbox runs', () => {
  it('runs on Linux, WSL2 included, and macOS, and nowhere else', () => {
    expect(SANDBOX_PLATFORMS).toEqual(['linux', 'darwin']);
    expect(sandboxRuns('linux')).toBe(true);
    expect(sandboxRuns('darwin')).toBe(true);
    expect(sandboxRuns('win32')).toBe(false);
    expect(sandboxRuns('freebsd')).toBe(false);
  });

  it('names implement, fix, address and test as the stages that run any shell command', () => {
    expect(OPEN_SHELL_STAGES).toEqual(['implement', 'fix', 'address', 'test']);
  });
});

describe('sandboxPlan', () => {
  it('sandboxes every stage with a shell where the sandbox runs, whatever the setting', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      for (const allow of [true, false]) {
        expect(STAGES.map((stage) => [stage, sandboxPlan(stage, platform, allow)])).toEqual([
          ['triage', 'not-needed'],
          ['refine', 'not-needed'],
          ['plan', 'not-needed'],
          ['implement', 'sandboxed'],
          ['review', 'sandboxed'],
          ['fix', 'sandboxed'],
          ['address', 'sandboxed'],
          ['test', 'sandboxed'],
          ['release-notes', 'sandboxed'],
        ]);
      }
    }
  });

  it('refuses the stages that run any shell command where there is no sandbox, unless the setting accepts running them unconfined', () => {
    for (const platform of ['win32', 'freebsd'] as const) {
      expect(STAGES.map((stage) => [stage, sandboxPlan(stage, platform, false)])).toEqual([
        ['triage', 'not-needed'],
        ['refine', 'not-needed'],
        ['plan', 'not-needed'],
        ['implement', 'refused'],
        ['review', 'not-needed'],
        ['fix', 'refused'],
        ['address', 'refused'],
        ['test', 'refused'],
        ['release-notes', 'not-needed'],
      ]);
      expect(OPEN_SHELL_STAGES.map((stage) => sandboxPlan(stage, platform, true))).toEqual(['unsandboxed', 'unsandboxed', 'unsandboxed', 'unsandboxed']);
      expect(sandboxPlan('review', platform, true)).toBe('not-needed');
    }
  });
});

describe('agentSettings', () => {
  it('gives the sandbox to a Linux job: hooks off, the sandbox required, its network and its folders', () => {
    expect(agentSettings('sandboxed', { platform: 'linux', service: LINUX_SERVICE, job: LINUX_JOB, allowedHosts: HOSTS }, 'api-key')).toEqual({
      disableAllHooks: true,
      ...repoSettingsOverrides('api-key'),
      ...THINKING_SETTINGS,
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        allowUnsandboxedCommands: false,
        autoAllowBashIfSandboxed: false,
        excludedCommands: [],
        network: { allowedDomains: ['registry.npmjs.org', '*.example.com'], deniedDomains: [], strictAllowlist: true },
        filesystem: {
          disabled: false,
          denyRead: [
            '/var/lib/sigil-factory',
            '/etc/sigil-factory/master.key',
            '/var/lib/sigil-factory-work/repos',
            '/var/lib/sigil-factory-work/workspaces',
            '/var/lib/sigil-factory-work/homes',
            '/var/lib/sigil-factory-work/references',
            '/var/lib/sigil-factory-work/plugins',
            '/var/lib/sigil-factory-work/caches',
            '/var/lib/sigil-factory-work/marketplaces',
          ],
          allowRead: [LINUX_JOB.workspace, LINUX_JOB.clone, LINUX_JOB.home],
          allowWrite: [LINUX_JOB.home],
          denyWrite: ['/var/lib/sigil-factory-work/workspaces/0b5c7d6e/.git'],
        },
      },
    });
  });

  it("lets the agent's commands read the job's reference folder and never write it, and keeps every other job's out", () => {
    const reference = '/var/lib/sigil-factory-work/references/0b5c7d6e';
    const settings = agentSettings('sandboxed', { platform: 'linux', service: LINUX_SERVICE, job: { ...LINUX_JOB, reference }, allowedHosts: HOSTS }, 'api-key');

    expect(settings.sandbox!.filesystem!.denyRead).toContain('/var/lib/sigil-factory-work/references');
    expect(settings.sandbox!.filesystem!.allowRead).toEqual([LINUX_JOB.workspace, LINUX_JOB.clone, LINUX_JOB.home, reference]);
    expect(settings.sandbox!.filesystem!.allowWrite).toEqual([LINUX_JOB.home]);
    expect(settings.sandbox!.filesystem!.denyWrite).toEqual(['/var/lib/sigil-factory-work/workspaces/0b5c7d6e/.git', reference]);
  });

  it('closes none of the system folders the PDF tools and python3 run from, so that a command can read a PDF of the reference folder with them', () => {
    const reference = '/var/lib/sigil-factory-work/references/0b5c7d6e';
    const { denyRead, allowRead } = agentSettings('sandboxed', { platform: 'linux', service: LINUX_SERVICE, job: { ...LINUX_JOB, reference }, allowedHosts: HOSTS }, 'api-key').sandbox!.filesystem!;
    const closed = (file: string) => denyRead!.some((folder) => file === folder || file.startsWith(`${folder}/`));
    const opened = (file: string) => allowRead!.some((folder) => file === folder || file.startsWith(`${folder}/`));

    // Where deploy/install.sh's poppler-utils, qpdf and python3-pypdf put them on Debian and Ubuntu, and what they load.
    for (const file of ['/usr/bin/pdftotext', '/usr/bin/pdfinfo', '/usr/bin/qpdf', '/usr/bin/python3', '/usr/lib/python3/dist-packages/pypdf/__init__.py', '/usr/lib/x86_64-linux-gnu/libpoppler.so', '/usr/share/poppler']) {
      expect(closed(file), file).toBe(false);
    }
    expect(closed(`${reference}/item-42/attachments/spec.pdf`) && opened(`${reference}/item-42/attachments/spec.pdf`)).toBe(true);
  });

  it("denies systemd's credentials folder too when the service has one, and leaves out a master key it has none of", () => {
    const settings = agentSettings('sandboxed', { platform: 'linux', service: { ...LINUX_SERVICE, masterKeyFile: null, credentialsDirectory: '/run/credentials/sigil-factory.service' }, job: LINUX_JOB, allowedHosts: [] }, 'api-key');
    expect(settings.sandbox?.filesystem?.denyRead?.slice(0, 2)).toEqual(['/var/lib/sigil-factory', '/run/credentials/sigil-factory.service']);
    expect(settings.sandbox?.network?.allowedDomains).toEqual([]);
  });

  it('gives the paths in their plain form, without a trailing separator, and a copy of the hosts', () => {
    const hosts = ['pypi.org'];
    const settings = agentSettings('sandboxed', { platform: 'darwin', service: { ...LINUX_SERVICE, workDir: '/Users/factory/work/' }, job: { ...LINUX_JOB, home: '/Users/factory/work/homes/j/' }, allowedHosts: hosts }, 'api-key');
    expect(settings.sandbox?.filesystem?.denyRead).toContain('/Users/factory/work/homes');
    expect(settings.sandbox?.filesystem?.allowWrite).toEqual(['/Users/factory/work/homes/j']);
    expect(settings.sandbox?.network?.allowedDomains).not.toBe(hosts);
  });

  it("gives every other plan only the hooks switched off and the repo's settings overridden", () => {
    for (const plan of ['not-needed', 'unsandboxed', 'refused'] as const) {
      expect(agentSettings(plan, { platform: 'win32', service: LINUX_SERVICE, job: LINUX_JOB, allowedHosts: HOSTS }, 'subscription-token')).toEqual({ disableAllHooks: true, ...repoSettingsOverrides('subscription-token'), ...THINKING_SETTINGS });
    }
  });

  it('refuses a folder the sandbox could not name', () => {
    expect(() => agentSettings('sandboxed', { platform: 'linux', service: LINUX_SERVICE, job: { ...LINUX_JOB, clone: 'repos/x.git' }, allowedHosts: [] }, 'api-key')).toThrow(UnusablePathError);
  });
});

describe("what a repo's settings could start, overridden", () => {
  it('names no credential helper, runs no inline shell from a skill, and pins what would send the session elsewhere or load code', () => {
    expect(repoSettingsOverrides('api-key')).toEqual({
      apiKeyHelper: '',
      awsAuthRefresh: '',
      awsCredentialExport: '',
      gcpAuthRefresh: '',
      otelHeadersHelper: '',
      proxyAuthHelper: '',
      disableSkillShellExecution: true,
      env: {
        ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
        ANTHROPIC_AUTH_TOKEN: '',
        CLAUDE_CODE_USE_BEDROCK: '0',
        CLAUDE_CODE_USE_VERTEX: '0',
        CLAUDE_CODE_USE_FOUNDRY: '0',
        NODE_OPTIONS: '',
        LD_PRELOAD: '',
        LD_AUDIT: '',
        DYLD_INSERT_LIBRARIES: '',
        BASH_ENV: '',
        ENV: '',
      },
    });
  });

  it("lets the agent's commands read the job's plugins folder and never write it, and keeps every other job's and the marketplaces' clones out", () => {
    const plugins = '/var/lib/sigil-factory-work/plugins/0b5c7d6e';
    const filesystem = agentSettings('sandboxed', { platform: 'linux', service: LINUX_SERVICE, job: { ...LINUX_JOB, plugins }, allowedHosts: HOSTS }, 'api-key').sandbox!.filesystem!;

    expect(filesystem.denyRead).toEqual(expect.arrayContaining(['/var/lib/sigil-factory-work/plugins', '/var/lib/sigil-factory-work/marketplaces']));
    expect(filesystem.allowRead).toEqual([LINUX_JOB.workspace, LINUX_JOB.clone, LINUX_JOB.home, plugins]);
    expect(filesystem.allowWrite).toEqual([LINUX_JOB.home]);
    expect(filesystem.denyWrite).toEqual(['/var/lib/sigil-factory-work/workspaces/0b5c7d6e/.git', plugins]);
  });

  it('keeps a repo from supplying an API key that would outrank a subscription token, and leaves the stored API key alone', () => {
    expect(repoSettingsOverrides('subscription-token').env).toMatchObject({ ANTHROPIC_API_KEY: '' });
    expect(repoSettingsOverrides('api-key').env).not.toHaveProperty('ANTHROPIC_API_KEY');
  });
});

describe("the sandbox around the repo's setup and verification commands", () => {
  const confine = { platform: 'linux' as NodeJS.Platform, service: LINUX_SERVICE, job: LINUX_JOB, allowedHosts: HOSTS };

  it("reads, writes and reaches what the agent may: the job's folders and hosts, strictly", () => {
    expect(commandSandboxConfig(confine)).toEqual({
      network: { allowedDomains: ['registry.npmjs.org', '*.example.com'], deniedDomains: [], strictAllowlist: true },
      filesystem: {
        // The repo's own commands are not given the reference folder: it is the agent's to read.
        denyRead: ['/var/lib/sigil-factory', '/etc/sigil-factory/master.key', '/var/lib/sigil-factory-work/repos', '/var/lib/sigil-factory-work/workspaces', '/var/lib/sigil-factory-work/homes', '/var/lib/sigil-factory-work/references', '/var/lib/sigil-factory-work/plugins', '/var/lib/sigil-factory-work/caches', '/var/lib/sigil-factory-work/marketplaces'],
        allowRead: [LINUX_JOB.workspace, LINUX_JOB.clone, LINUX_JOB.home],
        allowWrite: [LINUX_JOB.workspace, LINUX_JOB.home],
        denyWrite: ['/var/lib/sigil-factory-work/workspaces/0b5c7d6e/.git'],
      },
    });
  });

  it("opens the job's cache's read paths to read and never to write, for the agent and the commands alike, holdout commands too, and no other cache", () => {
    const cache = '/var/lib/sigil-factory-work/caches/Sandbox/sandbox-web-0123456789/' + 'b'.repeat(64);
    const reads = [`${cache}/npm`, `${cache}/ms-playwright`];
    const withCache = { ...confine, cacheReads: reads };
    const agent = agentSettings('sandboxed', withCache, 'api-key').sandbox!.filesystem!;
    const commands = commandSandboxConfig(withCache).filesystem;
    const holdout = holdoutCommandSandboxConfig(withCache, '/srv/holdout/sandbox-web', { home: '/var/lib/sigil-factory-work/homes/0b5c7d6e-holdout', report: '/var/lib/sigil-factory-work/homes/0b5c7d6e-report' }).filesystem;
    for (const filesystem of [agent, commands, holdout]) {
      expect(filesystem.allowRead).toEqual(expect.arrayContaining(reads));
      expect(filesystem.denyWrite).toEqual(expect.arrayContaining(reads));
      // The rest of the caches, the cache's own folder and every other repo's among them, stay closed.
      expect(filesystem.denyRead).toContain('/var/lib/sigil-factory-work/caches');
      expect(filesystem.allowRead).not.toContain(cache);
      expect(filesystem.allowWrite ?? []).not.toEqual(expect.arrayContaining([expect.stringContaining('/caches')]));
    }
    expect(() => commandSandboxConfig({ ...confine, cacheReads: ['caches/x'] })).toThrow(UnusablePathError);
  });

  it("agrees with the agent's sandbox on every path and host, the workspace named where the runtime writes nothing by default", () => {
    for (const service of [LINUX_SERVICE, { ...LINUX_SERVICE, masterKeyFile: null, credentialsDirectory: '/run/credentials/sigil-factory.service' }]) {
      const job = { ...confine, service };
      const agent = agentSettings('sandboxed', job, 'api-key').sandbox!;
      const commands = commandSandboxConfig(job);
      const rules = sandboxRules(job);
      expect(commands.network).toEqual(agent.network);
      expect(commands.filesystem.denyRead).toEqual(agent.filesystem!.denyRead);
      expect(commands.filesystem.allowRead).toEqual(agent.filesystem!.allowRead);
      expect(commands.filesystem.denyWrite).toEqual(agent.filesystem!.denyWrite);
      expect(commands.filesystem.allowWrite).toEqual([rules.workspace, ...agent.filesystem!.allowWrite!]);
      expect(rules.workspace).toBe(LINUX_JOB.workspace);
    }
  });

  it('refuses a folder the sandbox could not name, as for the agent', () => {
    expect(() => commandSandboxConfig({ ...confine, job: { ...LINUX_JOB, home: '/work/homes/*' } })).toThrow(UnusablePathError);
  });

  it("denies writing the job's protected paths as far as the sandbox can name them, for the agent and the commands alike", () => {
    const job = { ...confine, protectedPaths: ['docs/legal', 'secrets/**', '**/*.pem'] };
    const denied = ['/var/lib/sigil-factory-work/workspaces/0b5c7d6e/.git', '/var/lib/sigil-factory-work/workspaces/0b5c7d6e/docs/legal', '/var/lib/sigil-factory-work/workspaces/0b5c7d6e/secrets'];
    expect(commandSandboxConfig(job).filesystem.denyWrite).toEqual(denied);
    expect(agentSettings('sandboxed', job, 'api-key').sandbox!.filesystem!.denyWrite).toEqual(denied);
  });

  it('keeps every holdout folder from the agent and from the setup and verification commands alike, each once', () => {
    const job = { ...confine, holdoutFolders: ['/srv/holdout/api/', '/srv/holdout/api', '/srv/holdout/web'] };
    const holdouts = ['/srv/holdout/api', '/srv/holdout/web'];
    expect(commandSandboxConfig(job).filesystem.denyRead.slice(-2)).toEqual(holdouts);
    expect(agentSettings('sandboxed', job, 'api-key').sandbox!.filesystem!.denyRead!.slice(-2)).toEqual(holdouts);
    expect(() => commandSandboxConfig({ ...confine, holdoutFolders: ['/srv/holdout/*'] })).toThrow(UnusablePathError);
  });

  describe('the sandbox around the holdout commands', () => {
    const WRITABLE = { home: `${LINUX_JOB.home}/holdout-home`, report: `${LINUX_JOB.home}/holdout-report` };

    it("lets them read their own repo's holdout folder, and no other", () => {
      const job = { ...confine, holdoutFolders: ['/srv/holdout/api', '/srv/holdout/web', '/srv/holdout/api/nested', '/srv'] };
      const config = holdoutCommandSandboxConfig(job, '/srv/holdout/api', WRITABLE);
      expect(config.filesystem.denyRead.filter((folder) => typeof folder === 'string' && folder.startsWith('/srv'))).toEqual(['/srv/holdout/web']);
      expect(holdoutCommandSandboxConfig(confine, '/srv/holdout/api', WRITABLE).filesystem.denyRead).toEqual(commandSandboxConfig(confine).filesystem.denyRead);
    });

    it("lets them read the workspace, the clone and their own two folders, but not the rest of the job's home folder", () => {
      const config = holdoutCommandSandboxConfig(confine, '/srv/holdout/api', WRITABLE);
      expect(config.filesystem.allowRead).toEqual([LINUX_JOB.workspace, LINUX_JOB.clone, WRITABLE.home, WRITABLE.report]);
      expect(commandSandboxConfig(confine).filesystem.allowRead).toContain(LINUX_JOB.home);
    });

    it('gives them no network at all, whatever hosts the job allows its other commands', () => {
      const config = holdoutCommandSandboxConfig(confine, '/srv/holdout/api', WRITABLE);
      expect(commandSandboxConfig(confine).network.allowedDomains).toEqual(HOSTS);
      expect(config.network).toEqual({ allowedDomains: [], deniedDomains: [], strictAllowlist: true });
      expect(networkPolicyKey(config)).toBe('[]');
    });

    it('lets them write only their own home folder and their report’s, not the workspace, and closes what the runtime would let every command write', () => {
      const service = { ...LINUX_SERVICE, home: '/home/factory' };
      const config = holdoutCommandSandboxConfig({ ...confine, service }, '/srv/holdout/api', { home: `${WRITABLE.home}/`, report: WRITABLE.report });
      expect(config.filesystem.allowWrite).toEqual([WRITABLE.home, WRITABLE.report]);
      expect(config.filesystem.allowWrite).not.toContain(LINUX_JOB.workspace);
      expect(config.filesystem.denyWrite).toEqual([...commandSandboxConfig(confine).filesystem.denyWrite, '/tmp/claude', '/home/factory/.npm/_logs', '/home/factory/.claude/debug']);
      expect(() => holdoutCommandSandboxConfig(confine, '/srv/holdout/api', { ...WRITABLE, report: '/work/*' })).toThrow(UnusablePathError);
    });
  });

  describe('runtimeWritableFolders', () => {
    it("is the runtime's temporary folder, and the two folders under the service's home where the sandbox leaves that home open", () => {
      expect(runtimeWritableFolders('linux', { ...LINUX_SERVICE, home: '/home/factory' })).toEqual(['/tmp/claude', '/home/factory/.npm/_logs', '/home/factory/.claude/debug']);
      expect(runtimeWritableFolders('darwin', { ...LINUX_SERVICE, home: '/Users/factory' })).toEqual(['/private/tmp/claude', '/Users/factory/.npm/_logs', '/Users/factory/.claude/debug']);
    });

    it('leaves out the home folders where the service’s home is in a folder the sandbox closes, or not known', () => {
      expect(runtimeWritableFolders('linux', { ...LINUX_SERVICE, home: '/var/lib/sigil-factory' })).toEqual(['/tmp/claude']);
      expect(runtimeWritableFolders('linux', { ...LINUX_SERVICE, home: '/var/lib/sigil-factory-work/x' })).toEqual(['/tmp/claude']);
      expect(runtimeWritableFolders('linux', { ...LINUX_SERVICE, credentialsDirectory: '/run/credentials', home: '/run/credentials/home' })).toEqual(['/tmp/claude']);
      expect(runtimeWritableFolders('linux', LINUX_SERVICE)).toEqual(['/tmp/claude']);
    });

    it('is nothing where no sandbox runs', () => {
      expect(runtimeWritableFolders('win32', { ...LINUX_SERVICE, home: 'C:\\Users\\factory' })).toEqual([]);
    });
  });

  describe('networkRefused', () => {
    const refused = 'curl: (56) CONNECT tunnel failed, response 403\n<sandbox_violations>\ndeny network-outbound pypi.org:443 (not in the allowed hosts)\n</sandbox_violations>';

    it("is true when the runtime's account at the end of the output has a refused connection", () => {
      expect(networkRefused(refused)).toBe(true);
      expect(networkRefused(`${refused.replace(/\n/g, '\r\n')}\r\n`)).toBe(true);
      expect(networkRefused('\n<sandbox_violations>\ndeny file-write /etc/x\ndeny network-outbound a.example:80\n</sandbox_violations>')).toBe(true);
    });

    it('is false with no account, an account of something else, or one that is not at the end', () => {
      expect(networkRefused('npm ERR! network request failed')).toBe(false);
      expect(networkRefused('x\n<sandbox_violations>\ndeny file-write /etc/x\n</sandbox_violations>')).toBe(false);
      expect(networkRefused(`${refused}\nand then more output`)).toBe(false);
      expect(networkRefused('')).toBe(false);
    });
  });

  describe('refusedHosts', () => {
    it('reads each refused host, without its port, in lower case and once, from every account in the output', () => {
      const output = [
        'Error: download failed',
        '<sandbox_violations>',
        'deny file-write /etc/x',
        'deny network-outbound CDN.Playwright.dev:443 (not in the allowed hosts)',
        'deny network-outbound cdn.playwright.dev:443 (not in the allowed hosts)',
        '</sandbox_violations>',
        'and more output after it',
        '<sandbox_violations>\r\ndeny network-outbound [::1]:8080 (not allowed)\r\ndeny network-outbound example.com (no port)\r\n</sandbox_violations>',
      ].join('\n');

      expect(refusedHosts(output)).toEqual(['cdn.playwright.dev', '::1', 'example.com']);
    });

    it('reads an account that is not closed, as an output cut short would leave it', () => {
      expect(refusedHosts('x\n<sandbox_violations>\ndeny network-outbound pypi.org:443 (not allowed)')).toEqual(['pypi.org']);
    });

    it('finds nothing without an account, or in one with no refused connection', () => {
      expect(refusedHosts('npm ERR! network request failed: deny network-outbound pypi.org:443')).toEqual([]);
      expect(refusedHosts('<sandbox_violations>\ndeny file-write /etc/x\n</sandbox_violations>')).toEqual([]);
      expect(refusedHosts('')).toEqual([]);
    });
  });

  describe('refusedHostsNote', () => {
    it('names the host and the setting that lets it through', () => {
      expect(refusedHostsNote(['cdn.playwright.dev'], 'agent')).toBe(
        'The sandbox refused the agent\'s commands the network to `cdn.playwright.dev`, which is not among the hosts they may reach. To let it through, add it to "Hosts the agent\'s commands may reach" (`allowed-hosts`) under Agent sandbox in Settings, for the repo, its project or the factory.',
      );
      expect(refusedHostsNote(['a.example', 'b.example'], 'commands')).toBe(
        'The sandbox refused the repo\'s setup or verification command the network to `a.example`, `b.example`, which are not among the hosts they may reach. To let them through, add them to "Hosts the agent\'s commands may reach" (`allowed-hosts`) under Agent sandbox in Settings, for the repo, its project or the factory.',
      );
    });

    it('names at most ten and counts the rest, and says nothing for none', () => {
      const hosts = Array.from({ length: MAX_REFUSED_HOSTS_NAMED + 2 }, (_, index) => `h${index}.example`);

      expect(MAX_REFUSED_HOSTS_NAMED).toBe(10);
      expect(refusedHostsNote(hosts, 'agent')).toContain('`h9.example` and 2 more, which are not');
      expect(refusedHostsNote(hosts, 'agent')).not.toContain('h10.example');
      expect(refusedHostsNote([], 'agent')).toBe('');
    });
  });

  it('keys the network policy by the hosts, in any order', () => {
    const one = commandSandboxConfig(confine);
    expect(networkPolicyKey(one)).toBe(networkPolicyKey(commandSandboxConfig({ ...confine, allowedHosts: [...HOSTS].reverse(), job: { ...LINUX_JOB, workspace: '/w/other' } })));
    expect(networkPolicyKey(one)).not.toBe(networkPolicyKey(commandSandboxConfig({ ...confine, allowedHosts: ['pypi.org'] })));
    expect(networkPolicyKey(commandSandboxConfig({ ...confine, allowedHosts: [] }))).toBe('[]');
  });

  it('runs them sandboxed where the sandbox runs, and elsewhere unconfined only when the setting says so', () => {
    for (const allow of [true, false]) {
      expect(commandsPlan('linux', allow)).toBe('sandboxed');
      expect(commandsPlan('darwin', allow)).toBe('sandboxed');
    }
    expect(commandsPlan('win32', true)).toBe('unsandboxed');
    expect(commandsPlan('win32', false)).toBe('refused');
  });

  it('runs them only for stages the factory refuses where there is no sandbox and the setting is off', () => {
    const changingCode = STAGES.filter((stage) => changesCode(STAGE_DEFINITIONS[stage].kind));
    expect(changingCode).toEqual(OPEN_SHELL_STAGES);
  });

  it("tells a sandbox that could not start from a command that ran and failed, by bubblewrap's or sandbox-exec's own first line", () => {
    expect(commandSandboxFailure('bwrap: setting up uid map: Permission denied\n')).toBe('bwrap: setting up uid map: Permission denied');
    expect(commandSandboxFailure('\r\nsandbox-exec: sandbox_apply: Operation not permitted\r\nmore')).toBe('sandbox-exec: sandbox_apply: Operation not permitted');
    expect(commandSandboxFailure('npm ERR! test failed\nbwrap: later')).toBeNull();
    expect(commandSandboxFailure('apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied\n')).toBe(
      'apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied',
    );
    expect(commandSandboxFailure('')).toBeNull();
  });

  it('is reported with what the sandbox said and what to install', () => {
    expect(commandSandboxFailureMessage('Sandbox dependencies not available: socat not installed', 'linux')).toBe(
      `The sandbox for the repo's setup and verification commands could not run, so the command was not run, confined or not. The sandbox said: Sandbox dependencies not available: socat not installed\n\n${sandboxInstallHint('linux')}`,
    );
  });
});

describe('protectedWriteDenies', () => {
  const WORKSPACE = '/work/workspaces/j';

  it('gives macOS every pattern, and once more with /** for what is in a folder it names', () => {
    expect(protectedWriteDenies('darwin', WORKSPACE, ['docs/legal', ' secrets/** ', '**/*.pem', '**'])).toEqual([
      '/work/workspaces/j/docs/legal',
      '/work/workspaces/j/docs/legal/**',
      '/work/workspaces/j/secrets/**',
      '/work/workspaces/j/**/*.pem',
      '/work/workspaces/j/**/*.pem/**',
      '/work/workspaces/j/**',
    ]);
  });

  it('gives Linux only the patterns that name a plain path, as that path, each once', () => {
    expect(protectedWriteDenies('linux', WORKSPACE, ['docs/legal', 'docs/legal/**', '**/*.pem', 'src/*/gen', '.claude/**'])).toEqual(['/work/workspaces/j/docs/legal', '/work/workspaces/j/.claude']);
  });

  it('gives nothing where there is no sandbox, or no protected path', () => {
    expect(protectedWriteDenies('win32', 'C:\\work\\workspaces\\j', ['docs/legal'])).toEqual([]);
    expect(protectedWriteDenies('linux', WORKSPACE, [])).toEqual([]);
  });
});

describe('sandboxPath', () => {
  it('takes an absolute path as it is, trimmed', () => {
    expect(sandboxPath('/var/lib/sigil-factory/', 'linux', 'The data folder')).toBe('/var/lib/sigil-factory');
    expect(sandboxPath('/var/lib/sigil factory (2)', 'linux', 'The data folder')).toBe('/var/lib/sigil factory (2)');
  });

  it('refuses a relative path, and one the sandbox would read as a pattern', () => {
    expect(() => sandboxPath('data', 'linux', 'The data folder')).toThrow('The data folder data is not an absolute path, so the agent\'s sandbox cannot name it.');
    for (const [target, char] of [['/srv/f*', '*'], ['/srv/f?', '?'], ['/srv/[f]', '[']] as const) {
      expect(() => sandboxPath(target, 'linux', 'The work folder')).toThrow(`The work folder ${target} holds "${char}", which the agent's sandbox would read as a pattern. Move it to a path without one.`);
    }
  });
});

describe('what the admin command says of the sandbox', () => {
  const host = { platform: 'linux' as NodeJS.Platform, wsl: null, bwrap: true, socat: true, ripgrep: true, allowUnsandboxed: false };

  it('says it can run on Linux with all three programs, and under WSL2 which it is', () => {
    expect(sandboxStatus(host)).toBe('can run here: bubblewrap, socat and ripgrep are on the PATH; whether the kernel lets bubblewrap make its namespaces shows in the first job');
    expect(sandboxStatus({ ...host, wsl: 'wsl2' })).toContain('on the PATH (WSL2);');
  });

  it('says what is missing on Linux and how to install it, and that WSL1 will not do', () => {
    expect(sandboxStatus({ ...host, bwrap: false })).toBe(
      'cannot run: bubblewrap (bwrap) is not on the PATH. Install with: sudo apt-get install bubblewrap socat ripgrep. Until then implement, fix, address, test, review and release notes fail',
    );
    expect(sandboxStatus({ ...host, ripgrep: false })).toBe(
      "can run for the agent, but not around the repo's setup and verification commands: ripgrep (rg) is not on the PATH. Install with: sudo apt-get install ripgrep. Until then a job of a repo with such commands fails",
    );
    expect(sandboxStatus({ ...host, bwrap: false, socat: false })).toContain('bubblewrap (bwrap) and socat are not on the PATH');
    expect(sandboxStatus({ ...host, socat: false })).toContain('cannot run: socat is not on the PATH');
    expect(sandboxStatus({ ...host, wsl: 'wsl1' })).toContain('cannot run: this is WSL1, and the sandbox needs WSL2');
  });

  it('says it runs on macOS, and that it does not on Windows, with what the setting makes of that', () => {
    expect(sandboxStatus({ ...host, platform: 'darwin' })).toBe('runs here (macOS Seatbelt, part of the system)');
    expect(sandboxStatus({ ...host, platform: 'win32' })).toBe('does not run on native Windows; allow-unsandboxed-agents is off, so implement, fix, address and test are refused');
    expect(sandboxStatus({ ...host, platform: 'win32', allowUnsandboxed: true })).toBe("does not run on native Windows; allow-unsandboxed-agents is on, so implement, fix, address and test run UNCONFINED, and so do the repo's setup and verification commands");
    expect(sandboxStatus({ ...host, platform: 'freebsd' })).toContain('does not run on freebsd');
  });

  it('tells WSL1 from WSL2 by the kernel release, and neither from another Linux', () => {
    expect(wslFromKernelRelease('5.15.167.4-microsoft-standard-WSL2')).toBe('wsl2');
    expect(wslFromKernelRelease('4.4.0-19041-Microsoft')).toBe('wsl1');
    expect(wslFromKernelRelease('6.8.0-49-generic')).toBeNull();
    expect(wslFromKernelRelease(null)).toBeNull();
  });
});

describe('a sandbox that cannot run', () => {
  it('is found by the startup failure Claude Code names, or by what its errors say', () => {
    expect(sandboxStartFailure({ startupFailureReason: 'sandbox_required_unavailable', errors: ['bwrap is not installed'] })).toBe('bwrap is not installed');
    expect(sandboxStartFailure({ startupFailureReason: 'sandbox_required_unavailable', errors: [] })).toBe('Claude Code gave no reason');
    expect(sandboxStartFailure({ errors: ['Sandboxing requires WSL2'] })).toBe('Sandboxing requires WSL2');
    expect(sandboxStartFailure({ errors: ['socat: not found', 'and more'] })).toBe('socat: not found\nand more');
    expect(sandboxStartFailure({ errors: ['The process crashed'] })).toBeNull();
    expect(sandboxStartFailure({ startupFailureReason: 'cwd_unavailable', errors: ['The working directory was deleted'] })).toBeNull();
  });

  it("is found in a command's result when Claude Code refused it for want of the sandbox", () => {
    expect(sandboxRefusedCommand('  Sandbox is required but failed to initialize: no socat\nRestart to retry.')).toBe('Sandbox is required but failed to initialize: no socat');
    expect(sandboxRefusedCommand('Sandbox is required (sandbox.failIfUnavailable) and stopped being available in this session: bwrap missing')).toContain('stopped being available');
    expect(sandboxRefusedCommand('Exit code 1\nSandbox is required')).toBeNull();
    expect(sandboxRefusedCommand('')).toBeNull();
  });

  it('is reported with what Claude Code said and what to install', () => {
    expect(sandboxInstallHint('linux')).toContain('sudo apt-get install bubblewrap socat');
    expect(sandboxInstallHint('linux')).toContain('WSL2');
    expect(sandboxInstallHint('darwin')).toContain('On macOS the sandbox is part of the system');
    expect(sandboxFailureMessage('bwrap is not installed', 'linux')).toBe(
      `The agent's sandbox could not run, so the agent was stopped and no command ran unconfined. Claude Code said: bwrap is not installed\n\n${sandboxInstallHint('linux')}`,
    );
  });
});
