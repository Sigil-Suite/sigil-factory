// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import type { SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime';
import { plainPathOf, STAGES, tidyPathPattern, type Stage } from '@sigil-factory/shared';
import { isWithin, pathsOf, trimmedPath } from '../work-folder.js';
import { WORK_FOLDERS } from '../workspace/folders.js';
import { UnusablePathError } from './denied-paths.js';
import { STAGE_POLICIES } from './policy.js';
import { THINKING_SETTINGS } from './thinking.js';

/**
 * The sandbox, as functions with no I/O: whether a stage runs in it, the settings that
 * confine the agent, which go to the Agent SDK as `settings` (the "flag" layer, above the
 * target repo's `.claude/settings.json`), and the configuration that confines the repo's
 * setup and verification commands, which the factory runs itself.
 *
 * The agent's sandbox is Claude Code's own (code.claude.com/docs/en/sandboxing): bubblewrap
 * and socat on Linux and WSL2, Seatbelt on macOS, nothing on native Windows. It confines the
 * shell commands the agent runs and what they start: which files they may read and write, and
 * which hosts they may reach through its proxy. It does not confine Claude's file tools
 * (Read, Edit, Write, Glob, Grep), which the deny rules in `denied-paths.ts` keep out of the
 * data folder and the master key. The factory's own commands run in the engine of that
 * sandbox, Anthropic's sandbox runtime (`@anthropic-ai/sandbox-runtime`), as a library
 * (`workspace/sandboxed-shell.ts`), under the same rules (`sandboxRules`).
 *
 * What the settings say, and why:
 * - `disableAllHooks`: hooks run outside any sandbox, and the target repo's settings can
 *   declare them. A value in this layer wins over the repo's. So do the values that take away
 *   what else a repo's settings could start (`repoSettingsOverrides`), and those that keep the
 *   agent's thinking summaries on (`THINKING_SETTINGS` in `thinking.ts`).
 * - `failIfUnavailable`: a sandbox that cannot start ends the run with an error instead of
 *   running the commands unconfined (the docs disagree on its default, so it is given).
 * - `allowUnsandboxedCommands: false`: the model cannot ask for a command to run outside it.
 *   Set here, it also makes the sandbox "admin-required", so the repo's own lists of hosts,
 *   writable paths and excluded commands are not merged in (Claude Code 2.1.285 or later).
 * - `autoAllowBashIfSandboxed: false`, `excludedCommands: []`: the stage's own permission
 *   rules still decide which commands run, and none runs outside the sandbox.
 * - `network`: only the hosts of the job's settings, deterministically (`strictAllowlist`).
 * - `filesystem`: reads of the data folder, the master key, systemd's credentials folder,
 *   every repo's holdout folder and everything the work folder keeps for other jobs are denied; the job's own workspace, its
 *   repo's clone and its home folder are read again. Writes go to the workspace (the working
 *   directory, by default), the per-user temp folder (by default) and the job's home folder,
 *   except the workspace's `.git` file and the job's protected paths, as far as the sandbox can
 *   name them (`protectedWriteDenies`).
 */

/** The platforms where Claude Code's sandbox runs: Linux (WSL2 included) and macOS. */
export const SANDBOX_PLATFORMS: readonly NodeJS.Platform[] = ['linux', 'darwin'];

export const sandboxRuns = (platform: NodeJS.Platform) => SANDBOX_PLATFORMS.includes(platform);

const hasShell = (stage: Stage) => STAGE_POLICIES[stage].tools.includes('Bash');
/** A stage whose shell runs any command: its permission rules allow `Bash` itself, not only some commands. */
const hasOpenShell = (stage: Stage) => STAGE_POLICIES[stage].allowedTools.includes('Bash');

/** The stages whose agent runs any shell command it chooses: implement, fix, address and test. */
export const OPEN_SHELL_STAGES: readonly Stage[] = STAGES.filter(hasOpenShell);

/**
 * How a stage's agent runs on a platform, given the factory's setting for a machine with no
 * sandbox:
 * - `sandboxed`: the stage has a shell, and the sandbox confines it.
 * - `not-needed`: the stage has no shell (triage, refine, plan), or, where there is no
 *   sandbox, only read-only git commands (review, release notes): it runs as before.
 * - `unsandboxed`: the stage runs any command, there is no sandbox, and the setting accepts
 *   that. The job records that it ran without one.
 * - `refused`: the same, with the setting off. The job is refused before anything starts.
 */
export type SandboxPlan = 'sandboxed' | 'not-needed' | 'unsandboxed' | 'refused';

export function sandboxPlan(stage: Stage, platform: NodeJS.Platform, allowUnsandboxed: boolean): SandboxPlan {
  if (!hasShell(stage)) {
    return 'not-needed';
  }
  if (sandboxRuns(platform)) {
    return 'sandboxed';
  }
  if (!hasOpenShell(stage)) {
    return 'not-needed';
  }
  return allowUnsandboxed ? 'unsandboxed' : 'refused';
}

/** The folders of the service that the sandbox keeps from the agent's commands. */
export interface ServiceFolders {
  /** The data folder: `factory.db` and its sealed credentials. */
  dataDir: string;
  /** The master key file, or null when none is named. */
  masterKeyFile: string | null;
  /** systemd's `$CREDENTIALS_DIRECTORY`, or null when the service runs with none. */
  credentialsDirectory: string | null;
  /** The work folder: every repo's clone, every job's workspace and home folder. */
  workDir: string;
  /**
   * The service's own home folder (`os.homedir()`), under which the sandbox runtime lets every
   * command write two folders of its own accord (`runtimeWritableFolders`). Unknown when not given.
   */
  home?: string | null;
}

/** The folders of one job, as its workspace was prepared. */
export interface JobFolders {
  /** The job's workspace, a git worktree of the clone; the agent's working directory. */
  workspace: string;
  /** The repo's bare clone, which the worktree's git reads its objects, refs and config from. */
  clone: string;
  /** The job's home folder, the agent's `HOME`: where the tools it runs keep their caches. */
  home: string;
  /** The job's reference folder, the files fetched for it from Azure DevOps: read, never written. None for commands that are not the job's own. */
  reference?: string;
  /** The job's plugins folder, its copies of the plugins its repo's settings turn on: read, never written. None for commands that are not the job's own. */
  plugins?: string;
}

/** The settings the agent runs with, as the Agent SDK's `settings` option takes them. */
export type AgentSettings = Exclude<NonNullable<Options['settings']>, string>;

/** What the sandbox runtime is configured with for a repo's setup and verification commands: their network and their files. */
export type CommandSandboxConfig = Pick<SandboxRuntimeConfig, 'network' | 'filesystem'>;

/** What a sandbox path may not hold: the sandbox reads `*`, `?` and `[ ]` as wildcards, and a leading `~` as the home folder. */
const WILDCARD = /[*?[\]]/;

/** An absolute path as the sandbox's settings take it: plain, without the `//` of a permission rule. Throws `UnusablePathError` for one it would misread. */
export function sandboxPath(target: string, platform: NodeJS.Platform, what: string): string {
  const paths = pathsOf(platform);
  if (!paths.isAbsolute(target)) {
    throw new UnusablePathError(`${what} ${target} is not an absolute path, so the agent's sandbox cannot name it.`);
  }
  const trimmed = trimmedPath(target, platform);
  const wildcard = WILDCARD.exec(trimmed);
  if (wildcard) {
    throw new UnusablePathError(`${what} ${target} holds "${wildcard[0]}", which the agent's sandbox would read as a pattern. Move it to a path without one.`);
  }
  return trimmed;
}

/** What the sandbox needs to confine one job's commands: the platform, the service's folders, the job's and the hosts. */
export interface Confinement {
  platform: NodeJS.Platform;
  service: ServiceFolders;
  job: JobFolders;
  allowedHosts: readonly string[];
  /** The job's protected paths (`protectedPaths`), patterns from the root of the repo; none when not given. */
  protectedPaths?: readonly string[];
  /**
   * The holdout folders the commands may not read: for the agent and for the repo's setup and
   * verification commands, every repo's (`JobSettings.holdoutFolders`); for the holdout commands,
   * every one but their own repo's (`holdoutCommandsConfig`). None when not given.
   */
  holdoutFolders?: readonly string[];
  /**
   * The job's paths of its repo's warm cache to read where they are (story 652): each readable,
   * inside `caches/` which stays closed, and never writable. None for a job with no cache.
   */
  cacheReads?: readonly string[];
}

/**
 * The protected paths as the sandbox's write denies, inside the job's workspace, as far as the
 * sandbox on the platform can name them (see the sandbox runtime's "Path Syntax"):
 * - macOS takes git-style patterns, so each is given as it is, and once more with `/**` after
 *   it, since a pattern also covers everything in a folder it names.
 * - Linux takes plain paths only (bubblewrap mounts what exists), so only a pattern with no
 *   wildcard, or none but a trailing `/**`, is given, as the path it names; a path that does not
 *   exist yet is covered too, by an empty read-only placeholder while a command runs. A pattern
 *   with a wildcard cannot be given there.
 * Elsewhere there is no sandbox. What is not given here is held by the deny rules of the file
 * tools (`protectedPathRules`) and, on every platform, by the check before the commit.
 */
export function protectedWriteDenies(platform: NodeJS.Platform, workspace: string, patterns: readonly string[]): string[] {
  const paths = pathsOf(platform);
  const under = (pattern: string) => paths.join(workspace, ...pattern.split('/'));
  const denies = patterns.flatMap((pattern) => {
    const tidied = tidyPathPattern(pattern);
    if (platform === 'darwin') {
      return tidied === '**' || tidied.endsWith('/**') ? [under(tidied)] : [under(tidied), under(`${tidied}/**`)];
    }
    if (platform === 'linux') {
      const plain = plainPathOf(tidied);
      return plain === null ? [] : [under(plain)];
    }
    return [];
  });
  return [...new Set(denies)];
}

/**
 * The rules that confine one job's commands, whichever sandbox applies them: Claude Code's to
 * the agent's shell (`agentSettings`), the sandbox runtime's to the repo's setup and
 * verification commands (`commandSandboxConfig`). Both are built from these, so they cannot
 * drift apart.
 */
export interface SandboxRules {
  /** The data folder, the master key, systemd's credentials folder, the work folder's folders (`WORK_FOLDERS`), and the holdout folders given. */
  denyRead: string[];
  /** The job's own workspace, its repo's clone, its home folder, its reference and plugins folders and its cache's read paths, read again inside what `denyRead` closes. */
  allowRead: string[];
  /** The job's workspace, the commands' working directory. */
  workspace: string;
  /** The job's home folder, their `HOME`. */
  home: string;
  /** The workspace's `.git` file, the job's reference and plugins folders, its cache's read paths, and its protected paths as far as the sandbox can name them (`protectedWriteDenies`). */
  denyWrite: string[];
  /** The only hosts their network reaches, through the sandbox's proxy. */
  allowedHosts: string[];
}

/** The rules for one job's commands. Throws `UnusablePathError` for a folder the sandbox would misread. */
export function sandboxRules(confine: Confinement): SandboxRules {
  const { platform, service, job } = confine;
  const paths = pathsOf(platform);
  const path = (target: string, what: string) => sandboxPath(target, platform, what);
  const work = path(service.workDir, 'The work folder');
  const workspace = path(job.workspace, "The job's workspace");
  const clone = path(job.clone, "The repo's clone");
  const home = path(job.home, "The job's home folder");
  const reference = job.reference === undefined ? [] : [path(job.reference, "The job's reference folder")];
  const plugins = job.plugins === undefined ? [] : [path(job.plugins, "The job's plugins folder")];
  const cacheReads = (confine.cacheReads ?? []).map((folder) => path(folder, "A path of the repo's warm cache"));
  return {
    denyRead: [
      path(service.dataDir, 'The data folder'),
      ...(service.masterKeyFile ? [path(service.masterKeyFile, 'The master key file')] : []),
      ...(service.credentialsDirectory ? [path(service.credentialsDirectory, "systemd's credentials folder")] : []),
      // Every job's workspace, home, reference and plugins folders, every repo's clone and the marketplaces' clones, so that one job cannot read another's.
      ...Object.values(WORK_FOLDERS).map((folder) => paths.join(work, folder)),
      // The holdout suites, which only the factory's holdout commands read.
      ...new Set((confine.holdoutFolders ?? []).map((folder) => path(folder, 'The holdout folder'))),
    ],
    // Git in the workspace reads the clone's objects, refs and config, and the worktree's own folder in it.
    allowRead: [workspace, clone, home, ...reference, ...plugins, ...cacheReads],
    workspace,
    home,
    // Git in the worktree needs no write outside it for what the commands are there for: the factory commits.
    // The clone's worktree folder stays read-only, as does the workspace's `.git` file, which names it: one
    // rewritten could point the factory's own git at a config of the commands'.
    // The reference and plugins folders are the job's to read: what was fetched for it stays as it was fetched.
    // The cache is shared by the repo's jobs, and only a warm-up fills it: what a job reads of it, it may not change.
    denyWrite: [paths.join(workspace, '.git'), ...reference, ...plugins, ...cacheReads, ...protectedWriteDenies(platform, workspace, confine.protectedPaths ?? [])],
    allowedHosts: [...confine.allowedHosts],
  };
}

/**
 * Values in the settings layer the agent runs with (above the target repo's
 * `.claude/settings.json`, which is still loaded) that take away what a repo's settings could
 * otherwise make Claude Code run or reach outside any sandbox. See "Settings a repo still
 * brings" in docs/internals.md for what each is for, and for what this cannot reach.
 *
 * - The credential helpers are commands Claude Code runs itself, outside the sandbox: an empty
 *   string is no helper. `apiKeyHelper` would also outrank a subscription token.
 * - `disableSkillShellExecution`: a skill or command of the repo's runs no inline shell.
 * - `env`: a variable here wins over the same one in the repo's settings. These would send the
 *   credential or the session elsewhere, or load code into what Claude Code starts outside the
 *   sandbox (git, ripgrep). An empty value is no value; the API's own address stands for the
 *   default. With a subscription token, the repo may not supply an API key that outranks it.
 */
export function repoSettingsOverrides(credential: 'subscription-token' | 'api-key'): AgentSettings {
  const none = '';
  return {
    apiKeyHelper: none,
    awsAuthRefresh: none,
    awsCredentialExport: none,
    gcpAuthRefresh: none,
    otelHeadersHelper: none,
    proxyAuthHelper: none,
    disableSkillShellExecution: true,
    env: {
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      ANTHROPIC_AUTH_TOKEN: none,
      ...(credential === 'subscription-token' ? { ANTHROPIC_API_KEY: none } : {}),
      CLAUDE_CODE_USE_BEDROCK: '0',
      CLAUDE_CODE_USE_VERTEX: '0',
      CLAUDE_CODE_USE_FOUNDRY: '0',
      NODE_OPTIONS: none,
      LD_PRELOAD: none,
      LD_AUDIT: none,
      DYLD_INSERT_LIBRARIES: none,
      BASH_ENV: none,
      ENV: none,
    },
  };
}

/**
 * The settings for the agent of one stage. Every stage gets `disableAllHooks`, the overrides
 * of what a repo's settings could start (`repoSettingsOverrides`) and the values that keep its
 * thinking summaries on (`THINKING_SETTINGS`); a stage the plan sandboxes gets the sandbox too,
 * which needs the job's folders, the service's and the hosts its commands may reach.
 */
export function agentSettings(plan: SandboxPlan, confine: Confinement, credential: 'subscription-token' | 'api-key'): AgentSettings {
  const always: AgentSettings = { disableAllHooks: true, ...repoSettingsOverrides(credential), ...THINKING_SETTINGS };
  if (plan !== 'sandboxed') {
    return always;
  }
  const rules = sandboxRules(confine);
  return {
    ...always,
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
      excludedCommands: [],
      network: { allowedDomains: rules.allowedHosts, deniedDomains: [], strictAllowlist: true },
      filesystem: {
        disabled: false,
        denyRead: rules.denyRead,
        allowRead: rules.allowRead,
        // The workspace is the working directory, which Claude Code's sandbox lets the agent write by default.
        allowWrite: [rules.home],
        denyWrite: rules.denyWrite,
      },
    },
  };
}

/**
 * The sandbox runtime's configuration for the repo's setup and verification commands of one
 * job: the same rules as the agent's shell, from `sandboxRules`. The runtime takes nothing as
 * writable by default but its own temporary folder (`/tmp/claude`, the commands' `TMPDIR`), so
 * the workspace is named. No host outside the list is ever asked about: `strictAllowlist`, and
 * the factory gives the runtime no callback to ask with.
 */
export function commandSandboxConfig(confine: Confinement): CommandSandboxConfig {
  const rules = sandboxRules(confine);
  return {
    network: { allowedDomains: rules.allowedHosts, deniedDomains: [], strictAllowlist: true },
    filesystem: { denyRead: rules.denyRead, allowRead: rules.allowRead, allowWrite: [rules.workspace, rules.home], denyWrite: rules.denyWrite },
  };
}

/**
 * The sandbox of a repo's warm-up commands (story 651): a job's (`commandSandboxConfig`), with the
 * checkout of the default branch as its workspace and a home folder of its own, the repo's hosts,
 * and the one cache folder it fills (`cache`), readable and writable. Every other cache, as
 * every other job's folder, stays closed to it (`caches/` is one of `WORK_FOLDERS`).
 */
export function warmUpSandboxConfig(confine: Confinement, cache: string): CommandSandboxConfig {
  const config = commandSandboxConfig(confine);
  const own = sandboxPath(cache, confine.platform, "The warm-up's cache folder");
  return {
    network: config.network,
    filesystem: { ...config.filesystem, allowRead: [...(config.filesystem.allowRead ?? []), own], allowWrite: [...config.filesystem.allowWrite, own] },
  };
}

/** Where a job's holdout commands may write: a fresh folder that is their `HOME` and holds their `TMPDIR`, and the folder of their report. */
export interface HoldoutWritable {
  home: string;
  report: string;
}

/** The folders the sandbox runtime keeps writable for its own use, whatever a command is configured with (its `SANDBOX_OWN_WRITE_PATHS`, less the devices). */
const RUNTIME_TEMP: Partial<Record<NodeJS.Platform, string[]>> = { linux: ['/tmp/claude'], darwin: ['/private/tmp/claude'] };
/** The folders under the service's home the runtime makes writable as a convenience, unless the sandbox closes that home (its `HOME_CONVENIENCE_WRITE_DIRS`). */
const RUNTIME_HOME_FOLDERS = [
  ['.npm', '_logs'],
  ['.claude', 'debug'],
];

/**
 * What the sandbox runtime lets every command write of its own accord, on a platform where it
 * runs: its temporary folder, shared by every command of every job, and, where the service's
 * home is not inside a folder the sandbox closes, two folders under it. Other jobs' commands and
 * agents can read them, so the holdout commands are denied writing them (`holdoutCommandSandboxConfig`).
 * The factory makes each before the holdout runs, so that the runtime binds an existing folder
 * read-only rather than stand a placeholder in for it.
 */
export function runtimeWritableFolders(platform: NodeJS.Platform, service: ServiceFolders): string[] {
  const temp = RUNTIME_TEMP[platform] ?? [];
  const home = service.home;
  if (!home || temp.length === 0) {
    return [...temp];
  }
  const closed = [service.dataDir, service.workDir, ...(service.credentialsDirectory ? [service.credentialsDirectory] : [])];
  const paths = pathsOf(platform);
  return closed.some((folder) => isWithin(folder, home, platform)) ? [...temp] : [...temp, ...RUNTIME_HOME_FOLDERS.map((parts) => paths.join(home, ...parts))];
}

/**
 * The sandbox runtime's configuration for a repo's holdout commands, which the factory runs
 * after the verification commands, and which run the agent's change with the suite readable.
 * From the verification commands' (`commandSandboxConfig`), but:
 * - **No network**, whatever the job's hosts: the proxy lets nothing through, so the suite
 *   cannot be sent anywhere.
 * - **Writes only to `writable`**: a fresh folder that is their `HOME` and holds their `TMPDIR`,
 *   and their report's folder, both emptied before and removed after. The workspace and their
 *   holdout folder are read-only to them, and so is what the runtime would otherwise let every
 *   command write (`runtimeWritableFolders`), so nothing of the suite is left where a later run
 *   could read it. The rest of the job's home folder, the agent's, is closed to them.
 * - **Their own holdout folder readable**: `folder` is not among what they may not read. Every
 *   other repo's stays closed to them, but for one that is the same folder, inside it or around
 *   it, which they could not be kept from without being kept from their own.
 */
export function holdoutCommandSandboxConfig(confine: Confinement, folder: string, writable: HoldoutWritable): CommandSandboxConfig {
  const { platform } = confine;
  const overlaps = (other: string) => isWithin(folder, other, platform) || isWithin(other, folder, platform);
  const config = commandSandboxConfig({ ...confine, allowedHosts: [], holdoutFolders: (confine.holdoutFolders ?? []).filter((other) => !overlaps(other)) });
  const path = (target: string, what: string) => sandboxPath(target, platform, what);
  const jobHome = path(confine.job.home, "The job's home folder");
  const own = [path(writable.home, "The holdout commands' home folder"), path(writable.report, "The holdout report's folder")];
  return {
    network: config.network,
    filesystem: {
      ...config.filesystem,
      // Not the job's home folder: on Linux the runtime binds a folder read again after the writable
      // folders inside it, which it would hide behind a read-only copy (seen on 27 November 2026).
      allowRead: [...(config.filesystem.allowRead ?? []).filter((folder) => folder !== jobHome), ...own],
      allowWrite: own,
      denyWrite: [...config.filesystem.denyWrite, ...runtimeWritableFolders(platform, confine.service)],
    },
  };
}

/**
 * Whether the sandbox runtime says it refused a command the network: the output ends with the
 * account it adds of what it refused (`annotateStderrWithSandboxFailures`, a
 * `<sandbox_violations>` block), and a line of it is a refused connection. Only a refusal at its
 * proxy is recorded there; a command that failed for want of network some other way is not
 * told apart, and nothing is guessed.
 */
export function networkRefused(output: string): boolean {
  const text = output.replace(/\r\n/g, '\n').trimEnd();
  const start = text.lastIndexOf('\n<sandbox_violations>\n');
  if (start === -1 || !text.endsWith('\n</sandbox_violations>')) {
    return false;
  }
  return text
    .slice(start)
    .split('\n')
    .some((line) => line.startsWith('deny network-outbound '));
}

/**
 * The hosts the sandbox's proxy refused, as it says in the account it adds to a command's
 * output (`<sandbox_violations>` blocks, each refused connection a line `deny network-outbound
 * <host>:<port> (<reason>)`): in lower case, without the port, each once, in the order they
 * were refused. Every block in the output is read, since a command's output, or a tool result
 * that holds several commands' output, may go on after one.
 */
export function refusedHosts(output: string): string[] {
  const hosts: string[] = [];
  const blocks = output.replace(/\r\n/g, '\n').split('<sandbox_violations>').slice(1);
  for (const block of blocks) {
    const end = block.indexOf('</sandbox_violations>');
    for (const line of (end === -1 ? block : block.slice(0, end)).split('\n')) {
      const match = /^deny network-outbound (\S+)/.exec(line.trim());
      if (!match) {
        continue;
      }
      const host = withoutPort(match[1]!).toLowerCase();
      if (host && !hosts.includes(host)) {
        hosts.push(host);
      }
    }
  }
  return hosts;
}

/** A host as the proxy names it, without the port it ends with: `example.com:443`, `[::1]:80`. */
function withoutPort(address: string): string {
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(address);
  if (bracketed) {
    return bracketed[1]!;
  }
  return address.replace(/:\d+$/, '');
}

/** The most refused hosts named in one note; the rest are counted. */
export const MAX_REFUSED_HOSTS_NAMED = 10;

/**
 * What a stage's comment or error says when the sandbox refused its commands one or more
 * hosts: which, and the setting that lets them through. Empty for none.
 */
export function refusedHostsNote(hosts: readonly string[], whose: 'agent' | 'commands'): string {
  if (hosts.length === 0) {
    return '';
  }
  const named = hosts.slice(0, MAX_REFUSED_HOSTS_NAMED).map((host) => `\`${host}\``);
  const more = hosts.length - named.length;
  const list = `${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  const who = whose === 'agent' ? "The sandbox refused the agent's commands" : "The sandbox refused the repo's setup or verification command";
  return `${who} the network to ${list}, which ${hosts.length === 1 ? 'is' : 'are'} not among the hosts they may reach. To let ${hosts.length === 1 ? 'it' : 'them'} through, add ${hosts.length === 1 ? 'it' : 'them'} to "Hosts the agent's commands may reach" (\`allowed-hosts\`) under Agent sandbox in Settings, for the repo, its project or the factory.`;
}

/**
 * Which network policy a configuration is under. The runtime's proxy holds one for the whole
 * process, so commands run side by side only under the same one (`workspace/sandboxed-shell.ts`).
 */
export const networkPolicyKey = (config: CommandSandboxConfig) => JSON.stringify([...config.network.allowedDomains].sort());

/**
 * How the factory runs a repo's setup and verification commands on a platform: in the sandbox
 * runtime where it runs, and otherwise unconfined only when the factory's setting for a machine
 * with no sandbox says so. The stages that run them (implement, fix, address, test) are refused
 * there before anything starts when it does not (`sandboxPlan`), so `refused` is a last guard.
 */
export function commandsPlan(platform: NodeJS.Platform, allowUnsandboxed: boolean): 'sandboxed' | 'unsandboxed' | 'refused' {
  if (sandboxRuns(platform)) {
    return 'sandboxed';
  }
  return allowUnsandboxed ? 'unsandboxed' : 'refused';
}

/**
 * How bubblewrap, macOS's sandbox-exec and the sandbox runtime's seccomp helper begin what they
 * say when they cannot start a command. The helper's is the one seen on an Ubuntu build agent
 * (26 November 2026), where AppArmor's `bwrap-userns-restrict` profile kept capabilities from
 * the user namespace it makes inside bubblewrap: "apply-seccomp: write /proc/self/setgroups
 * (nested userns is capability-restricted; …): Permission denied".
 */
const SANDBOX_TOOL_ERROR = /^(bwrap|sandbox-exec|apply-seccomp): /;

/**
 * Why a command that failed never ran, when it was the sandbox around it that failed to start:
 * the first line of its output is bubblewrap's, sandbox-exec's or the seccomp helper's own error
 * (no user namespace, a refused mount). Null for a command that ran and failed, which is the
 * repo's to fix.
 */
export function commandSandboxFailure(output: string): string | null {
  const first = output.replace(/\r\n/g, '\n').trim().split('\n')[0]!;
  return SANDBOX_TOOL_ERROR.test(first) ? first : null;
}

/** What the job says when the sandbox for the repo's setup and verification commands could not run. */
export function commandSandboxFailureMessage(reason: string, platform: NodeJS.Platform): string {
  return [
    `The sandbox for the repo's setup and verification commands could not run, so the command was not run, confined or not. The sandbox said: ${reason}`,
    '',
    sandboxInstallHint(platform),
  ].join('\n');
}

/** What a person can do about a sandbox that would not start, by platform. */
export function sandboxInstallHint(platform: NodeJS.Platform): string {
  return platform === 'darwin'
    ? "On macOS the sandbox is part of the system; the reason above says what stopped it. See docs/playbooks/macos.md."
    : 'On Linux the sandbox needs bubblewrap and socat, and for the repo\'s setup and verification commands ripgrep too: install them with `sudo apt-get install bubblewrap socat ripgrep`. Under WSL it needs WSL2, not WSL1. On Ubuntu 24.04 and later AppArmor can refuse bubblewrap the user namespace it needs, through the setting `kernel.apparmor_restrict_unprivileged_userns` or the profile `bwrap-userns-restrict`. See "The agent\'s sandbox" in docs/playbooks/linux.md.';
}

/** Words in a failure that say it was the sandbox. */
const SANDBOX_WORDS = /sandbox|bubblewrap|bwrap|socat|user namespace/i;
/** How Claude Code begins the result of a command it refused because the sandbox it requires is not working. */
const SANDBOX_REQUIRED = /^Sandbox is required\b/;

/**
 * Why a run that ended in an error ended there, when it was the sandbox: the result's
 * startup failure reason says so (`sandbox_required_unavailable`), or its errors speak of
 * it. Null for any other failure.
 */
export function sandboxStartFailure(result: { startupFailureReason?: string; errors: string[] }): string | null {
  const said = result.errors.join('\n').trim();
  if (result.startupFailureReason !== 'sandbox_required_unavailable' && !SANDBOX_WORDS.test(said)) {
    return null;
  }
  return said || 'Claude Code gave no reason';
}

/** The reason in a command's result when Claude Code refused it because the sandbox it requires stopped working, or null. */
export function sandboxRefusedCommand(output: string): string | null {
  const text = output.trim();
  return SANDBOX_REQUIRED.test(text) ? text.split('\n')[0]! : null;
}

/** What the admin command found on the machine it runs on, for its status line about the sandbox. */
export interface SandboxHost {
  platform: NodeJS.Platform;
  /** Under WSL, which one; null elsewhere, or when it cannot tell. */
  wsl: 'wsl1' | 'wsl2' | null;
  /** On Linux, whether `bwrap`, `socat` and `rg` are on the PATH. Only the sandbox runtime, around the repo's commands, needs `rg`: Claude Code brings its own. */
  bwrap: boolean;
  socat: boolean;
  ripgrep: boolean;
  /** The factory's setting for a machine with no sandbox. */
  allowUnsandboxed: boolean;
}

/** What the admin command's `status` says of the agent's sandbox on this machine. */
export function sandboxStatus(host: SandboxHost): string {
  const shellStages = 'implement, fix, address, test, review and release notes fail';
  if (host.platform === 'darwin') {
    return 'runs here (macOS Seatbelt, part of the system)';
  }
  if (host.platform === 'linux') {
    if (host.wsl === 'wsl1') {
      return `cannot run: this is WSL1, and the sandbox needs WSL2 (wsl --set-version <distribution> 2). Until then ${shellStages}`;
    }
    const missing = [...(host.bwrap ? [] : ['bubblewrap (bwrap)']), ...(host.socat ? [] : ['socat'])];
    if (missing.length > 0) {
      return `cannot run: ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not on the PATH. Install with: sudo apt-get install bubblewrap socat ripgrep. Until then ${shellStages}`;
    }
    if (!host.ripgrep) {
      return "can run for the agent, but not around the repo's setup and verification commands: ripgrep (rg) is not on the PATH. Install with: sudo apt-get install ripgrep. Until then a job of a repo with such commands fails";
    }
    return `can run here: bubblewrap, socat and ripgrep are on the PATH${host.wsl === 'wsl2' ? ' (WSL2)' : ''}; whether the kernel lets bubblewrap make its namespaces shows in the first job`;
  }
  const where = host.platform === 'win32' ? 'native Windows' : host.platform;
  return host.allowUnsandboxed
    ? `does not run on ${where}; allow-unsandboxed-agents is on, so implement, fix, address and test run UNCONFINED, and so do the repo's setup and verification commands`
    : `does not run on ${where}; allow-unsandboxed-agents is off, so implement, fix, address and test are refused`;
}

/** Which WSL a Linux kernel's release string (`/proc/sys/kernel/osrelease`) says this is, or null for none. */
export function wslFromKernelRelease(release: string | null): 'wsl1' | 'wsl2' | null {
  if (!release || !/microsoft/i.test(release)) {
    return null;
  }
  return /WSL2/i.test(release) ? 'wsl2' : 'wsl1';
}

/** What the job says when its sandbox could not start or stopped working: what Claude Code said, and what to install. */
export function sandboxFailureMessage(reason: string, platform: NodeJS.Platform): string {
  return [`The agent's sandbox could not run, so the agent was stopped and no command ran unconfined. Claude Code said: ${reason}`, '', sandboxInstallHint(platform)].join('\n');
}
