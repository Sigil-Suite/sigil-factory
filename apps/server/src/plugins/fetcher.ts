// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { messageOf } from '../errors.js';
import { marketplaceCachePath, safeName } from '../workspace/folders.js';
import { gitEnvironment } from '../workspace/git-environment.js';
import { runGit, type GitRunner } from '../workspace/git.js';
import { PROJECT_SETTINGS, readDeclaration, type GitSource } from './declaration.js';
import { allLeftOut, jobManifest, leftOutAs, withoutWideningKeys, type LeftOut } from './job-copy.js';
import { withoutSecret, type LoadedPlugin, type NotLoadedCode, type PluginsRecord } from './record.js';
import { cloneRule, findPlugin, insidePath, isCommit, listedCommit, pluginRule, remoteGitConfig, type CloneRule } from './sources.js';

/** How long one git command that reaches a marketplace's host may run. */
export const PLUGIN_NETWORK_TIMEOUT_MS = 2 * 60_000;
/** How many commits of one repo the cache keeps files of; older ones go once nothing has taken them for a while. */
const KEPT_COMMITS = 5;
/** How long a commit's files are kept after they were last taken, past the newest `KEPT_COMMITS`. */
const KEPT_FOR_MS = 10 * 60_000;
/** How long a repo's clone and files are kept after a job last took any of them. */
export const UNUSED_REPO_MS = 14 * 24 * 60 * 60_000;
/** How often the cache is looked through for repos no job has used for `UNUSED_REPO_MS`. */
const SWEEP_EVERY_MS = 60 * 60_000;

/**
 * The configuration of the commands that write a commit's files into the cache, through
 * `GIT_CONFIG_*` for those commands alone: each symbolic link becomes a file holding its target,
 * and no Git LFS filter of the service's account runs on the plugin's files.
 */
const CHECKOUT_CONFIG: readonly (readonly [string, string])[] = [
  ['core.symlinks', 'false'],
  ['filter.lfs.smudge', ''],
  ['filter.lfs.process', ''],
  ['filter.lfs.required', 'false'],
];

export interface PluginFetcherOptions {
  /** The service's work folder: the clones are kept in `marketplaces/`. */
  workDir: string;
  /** The factory's Azure DevOps organization, whose repos are cloned with its token. Asked once per job. */
  organizationUrl: () => string | null | Promise<string | null>;
  /**
   * The HTTP header that authenticates git to the factory's organization, asked for only when a
   * job needs a repo there. As for the factory's own clones (`WorkspaceManager`), it is given to
   * git in the environment of that one command: never written to a clone's config, the job's
   * folders or the log.
   */
  authHeader?: () => Promise<string | null> | string | null;
  git?: GitRunner;
  /** The service's environment, of which only what git needs reaches it (`gitEnvironment`). */
  env?: Record<string, string | undefined>;
  networkTimeoutMs?: number;
  now?: () => number;
}

/** A job's request for its plugins. */
export interface JobPluginsRequest {
  /** The job's checkout, whose `.claude/settings.json` declares the plugins. */
  workspace: string;
  /** The job's plugins folder, empty and its own: each plugin is copied into a folder in it. */
  folder: string;
  signal?: AbortSignal;
}

/** What a job was given: the record its transcript starts with (null when its repo declares no plugin), and the folders to load. */
export interface JobPlugins {
  record: PluginsRecord | null;
  paths: string[];
}

/** One commit's files of a repo, in the cache. */
interface Tree {
  dir: string;
  commit: string;
}

/** A plugin that could not be given to the job, and why: thrown inside `load`, recorded by `forJob`. */
class NotLoaded extends Error {
  constructor(
    readonly code: NotLoadedCode,
    reason: string,
  ) {
    super(reason);
  }
}

/**
 * Gives each job the plugins its repo's `.claude/settings.json` turns on, outside the agent and
 * its sandbox: the factory clones each marketplace, and each plugin kept in a repo of its own,
 * into a cache in the work folder, and copies each plugin into the job's plugins folder without
 * what would run a program (`job-copy.ts`). The agent is given the copies' folders, and never a
 * credential. What may be fetched, and how, is decided in `sources.ts`; this only runs git and
 * copies files.
 *
 * The cache keeps one bare clone per address and one folder of files per commit taken. Each job
 * asks the remote once which commit a branch or tag is at (`git ls-remote`), and fetches only
 * when the cache does not have that commit's files: a second job at the same commit fetches
 * nothing, and one after the branch moved fetches again.
 */
export class PluginFetcher {
  private readonly git: GitRunner;
  private readonly env: Record<string, string>;
  private readonly now: () => number;
  /** Serialises fetching into one repo's cache folder. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** When the cache was last looked through for unused repos (`sweep`). */
  private sweptAt: number | null = null;

  constructor(private readonly options: PluginFetcherOptions) {
    this.git = options.git ?? runGit;
    this.env = gitEnvironment(options.env ?? process.env);
    this.now = options.now ?? Date.now;
  }

  async forJob(request: JobPluginsRequest): Promise<JobPlugins> {
    const content = await fs.readFile(path.join(request.workspace, ...PROJECT_SETTINGS.split('/')), 'utf8').catch(() => null);
    const declaration = readDeclaration(content);
    if (declaration.problem !== null) {
      return { record: { loaded: [], notLoaded: [], problem: declaration.problem }, paths: [] };
    }
    if (declaration.plugins.length === 0) {
      return { record: null, paths: [] };
    }
    await this.sweep();
    const job = new JobFetch(this, request, await this.options.organizationUrl());
    const record: PluginsRecord = { loaded: [], notLoaded: [] };
    const paths: string[] = [];
    for (const plugin of declaration.plugins) {
      try {
        const loaded = await job.load(plugin.id, plugin.name, 'git' in plugin.source ? plugin.source.git : new NotLoaded('source-not-allowed', plugin.source.unusable));
        record.loaded.push(loaded.record);
        paths.push(loaded.path);
      } catch (error) {
        const reason = withoutSecret(messageOf(error), job.secret);
        record.notLoaded.push({ plugin: plugin.id, code: error instanceof NotLoaded ? error.code : 'plugin-unreadable', reason });
      }
    }
    return { record, paths };
  }

  /**
   * The files of `git` at the commit it names, from the cache, fetched when the cache does not
   * have them. `env` is the environment of the commands that reach the remote.
   */
  async tree(source: GitSource, url: string, env: Record<string, string>, signal: AbortSignal | undefined): Promise<Tree> {
    const base = marketplaceCachePath(this.options.workDir, url);
    const bare = `${base}.git`;
    const remote = { env, signal, timeoutMs: this.options.networkTimeoutMs ?? PLUGIN_NETWORK_TIMEOUT_MS };
    return this.exclusive(base, async () => {
      await fs.mkdir(base, { recursive: true });
      const pinned = source.sha ?? (isCommit(source.ref) ? source.ref : null);
      let commit: string;
      let wanted: string;
      if (pinned !== null) {
        commit = pinned.toLowerCase();
        wanted = commit;
      } else {
        const listed = listedCommit(await this.git(['ls-remote', url, source.ref ?? 'HEAD'], { cwd: base, ...remote }), source.ref);
        if (listed === null) {
          throw new NotLoaded('clone-failed', source.ref === null ? `${url} names no commit as its HEAD; it may be empty` : `${url} has no branch or tag "${source.ref}"`);
        }
        commit = listed.commit;
        wanted = listed.name;
      }
      const cached = await this.cachedTree(base, commit);
      if (cached) {
        return cached;
      }
      if (!(await exists(path.join(bare, 'HEAD')))) {
        await this.git(['init', '--bare', '--quiet', bare], { env: this.env, signal });
      }
      try {
        await this.git(['fetch', '--quiet', '--no-tags', '--depth', '1', url, wanted], { cwd: bare, ...remote });
      } catch (error) {
        if (pinned === null) {
          throw error;
        }
        // A host that does not serve a commit by its name: every branch is fetched, and the commit looked for among them.
        await this.git(['fetch', '--quiet', '--no-tags', url, '+refs/heads/*:refs/heads/*'], { cwd: bare, ...remote });
      }
      // Packs the clone when git thinks it worth it, as a clone of its own would; nothing depends on it.
      await this.git(['gc', '--auto', '--quiet'], { cwd: bare, env: this.env, signal }).catch(() => undefined);
      // A branch that moved between the listing and the fetch: the commit fetched is the one taken.
      const taken = pinned ?? (await this.git(['rev-parse', 'FETCH_HEAD^{commit}'], { cwd: bare, env: this.env, signal })).trim().toLowerCase();
      const known = await this.git(['cat-file', '-e', `${taken}^{commit}`], { cwd: bare, env: this.env, signal }).then(
        () => true,
        () => false,
      );
      if (!known) {
        throw new NotLoaded('clone-failed', `${url} has no commit ${taken}`);
      }
      return (await this.cachedTree(base, taken)) ?? (await this.checkOut(base, bare, taken, signal));
    });
  }

  /** A commit's files in the cache, marked as just taken, or null when the cache does not have them. */
  private async cachedTree(base: string, commit: string): Promise<Tree | null> {
    const dir = path.join(base, commit);
    if (!(await exists(dir))) {
      return null;
    }
    const now = new Date(this.now());
    await fs.utimes(dir, now, now).catch(() => undefined);
    return { dir, commit };
  }

  /**
   * Writes a commit's files into the cache, from the bare clone, through an index of its own, with
   * no symbolic link (each is a file holding its target), then leaves only the newest commits.
   */
  private async checkOut(base: string, bare: string, commit: string, signal: AbortSignal | undefined): Promise<Tree> {
    const partial = path.join(base, `.partial-${randomUUID()}`);
    const index = path.join(base, `.index-${randomUUID()}`);
    const env = {
      ...this.env,
      GIT_INDEX_FILE: index,
      GIT_WORK_TREE: partial,
      GIT_LFS_SKIP_SMUDGE: '1',
      GIT_CONFIG_COUNT: String(CHECKOUT_CONFIG.length),
      ...Object.fromEntries(CHECKOUT_CONFIG.flatMap(([key, value], at) => [[`GIT_CONFIG_KEY_${at}`, key], [`GIT_CONFIG_VALUE_${at}`, value]])),
    };
    try {
      await fs.mkdir(partial, { recursive: true });
      await this.git(['read-tree', commit], { cwd: bare, env, signal });
      await this.git(['checkout-index', '--all', '--force'], { cwd: bare, env, signal });
      await fs.rename(partial, path.join(base, commit));
    } finally {
      await fs.rm(partial, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      await fs.rm(index, { force: true });
    }
    await this.prune(base, commit);
    return { dir: path.join(base, commit), commit };
  }

  /**
   * Removes the files of a repo's older commits: past the newest few, those no job has taken for
   * a while; and what a checkout that never finished left (`.partial-*`, `.index-*`), as none is
   * under way while this one holds the folder.
   */
  private async prune(base: string, kept: string): Promise<void> {
    const entries = await fs.readdir(base, { withFileTypes: true });
    for (const entry of entries.filter((each) => each.name.startsWith('.partial-') || each.name.startsWith('.index-'))) {
      await fs.rm(path.join(base, entry.name), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
    }
    const commits = await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && /^[0-9a-f]{40}$/.test(entry.name) && entry.name !== kept)
        .map(async (entry) => ({ dir: path.join(base, entry.name), at: (await fs.stat(path.join(base, entry.name))).mtimeMs })),
    );
    const old = commits.sort((a, b) => b.at - a.at).slice(KEPT_COMMITS - 1);
    for (const each of old.filter((each) => this.now() - each.at > KEPT_FOR_MS)) {
      await fs.rm(each.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
    }
  }

  /**
   * At most once an hour, removes the clone and files of each repo no job has taken anything of
   * for `UNUSED_REPO_MS`: a repo a settings file no longer names would otherwise stay for good.
   * When a repo was last used is the newest time among its commits' folders, which each job
   * that takes one marks (`cachedTree`), or its clone's when it has none.
   */
  private async sweep(): Promise<void> {
    const now = this.now();
    if (this.sweptAt !== null && now - this.sweptAt < SWEEP_EVERY_MS) {
      return;
    }
    this.sweptAt = now;
    const root = path.join(this.options.workDir, 'marketplaces');
    const names = await fs.readdir(root).catch(() => [] as string[]);
    const bases = [...new Set(names.filter((name) => /^[0-9a-f]{16}(\.git)?$/.test(name)).map((name) => name.replace(/\.git$/, '')))];
    for (const name of bases) {
      const base = path.join(root, name);
      await this.exclusive(base, async () => {
        const commits = await fs.readdir(base).catch(() => [] as string[]);
        const times = await Promise.all([...commits.map((commit) => path.join(base, commit)), `${base}.git`].map((each) => fs.stat(each).then((stat) => stat.mtimeMs, () => 0)));
        if (now - Math.max(...times) > UNUSED_REPO_MS) {
          await fs.rm(base, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
          await fs.rm(`${base}.git`, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        }
      }).catch(() => undefined);
    }
  }

  get localEnv(): Record<string, string> {
    return { ...this.env };
  }

  get authHeader(): () => Promise<string | null> {
    return async () => (await this.options.authHeader?.()) ?? null;
  }

  /** Runs `task` once no other task holds the folder. */
  private exclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.catch(() => undefined);
    this.queues.set(key, settled);
    void settled.then(() => {
      if (this.queues.get(key) === settled) {
        this.queues.delete(key);
      }
    });
    return next;
  }
}

/** One job's fetching: the trees it has asked for, each once, and the header, asked for once and only when needed. */
class JobFetch {
  private readonly trees = new Map<string, Promise<Tree>>();
  private readonly folders = new Set<string>();
  private header: Promise<string | null> | null = null;
  /** The header once asked for, which every reason recorded is cleaned of. */
  secret: string | null = null;

  constructor(
    private readonly fetcher: PluginFetcher,
    private readonly request: JobPluginsRequest,
    private readonly organizationUrl: string | null,
  ) {}

  /** Copies one declared plugin into the job's folder, from its marketplace, or throws why it cannot. */
  async load(id: string, name: string, source: GitSource | NotLoaded): Promise<{ record: LoadedPlugin; path: string }> {
    if (source instanceof NotLoaded) {
      throw source;
    }
    const marketplace = await this.treeOf(source);
    const rootPath = source.path === null ? [] : this.inside(source.path, `the marketplace's folder "${source.path}" is not a folder inside its repo`);
    await noLinks(marketplace.dir, [...rootPath, '.claude-plugin', 'marketplace.json']);
    const root = path.join(marketplace.dir, ...rootPath);
    const found = findPlugin(await readText(path.join(root, '.claude-plugin', 'marketplace.json')), name);
    if ('code' in found) {
      throw new NotLoaded(found.code, found.reason);
    }
    let base: string;
    let parts: string[];
    let from: { url: string; commit: string; path: string | null };
    if ('inMarketplace' in found.location) {
      base = marketplace.dir;
      parts = [...rootPath, ...found.location.inMarketplace.split('/')];
      from = { url: marketplace.url, commit: marketplace.commit, path: parts.join('/') };
    } else {
      const own = await this.treeOf(found.location.git, marketplace.credential);
      base = own.dir;
      parts = found.location.git.path === null ? [] : this.inside(found.location.git.path, `its folder "${found.location.git.path}" is not a folder inside its repo`);
      from = { url: own.url, commit: own.commit, path: found.location.git.path };
    }
    // Every folder on the way to the plugin, and its manifest, is itself, not a link to elsewhere, whatever git wrote.
    await noLinks(base, [...parts, '.claude-plugin', 'plugin.json']);
    const folder = path.join(base, ...parts);
    if (!(await isFolder(folder))) {
      throw new NotLoaded('plugin-unreadable', `its folder ${from.path ?? '(the repo’s root)'} is not in ${from.url} at ${from.commit.slice(0, 12)}`);
    }
    const manifest = jobManifest(await readText(path.join(folder, '.claude-plugin', 'plugin.json')), found.entry);
    if ('problem' in manifest) {
      throw new NotLoaded('plugin-unreadable', manifest.problem);
    }
    const target = this.folderFor(name);
    const fromFiles = await copyWithout(folder, target);
    await fs.mkdir(path.join(target, '.claude-plugin'), { recursive: true });
    await fs.writeFile(path.join(target, '.claude-plugin', 'plugin.json'), `${JSON.stringify(manifest.manifest, null, 2)}\n`);
    const narrowed = (await withoutWideningInFolder(target)) ? ['allowed-tools'] : [];
    const leftOut = allLeftOut([...manifest.leftOut, ...narrowed], fromFiles);
    return {
      record: { plugin: id, from: from.url, commit: from.commit, ...(from.path ? { path: from.path } : {}), ...(leftOut.length > 0 ? { leftOut } : {}) },
      path: target,
    };
  }

  /**
   * The files of a git source, each address and ref asked for once in the job, under the clone
   * rule; for a plugin's own repo (`marketplace` given, how its marketplace was cloned), under
   * `pluginRule` too, so the factory's credential follows only a marketplace of its organization.
   */
  private async treeOf(source: GitSource, marketplace?: 'none' | 'organization'): Promise<Tree & { url: string; credential: 'none' | 'organization' }> {
    const address = cloneRule(source.url, this.organizationUrl);
    const rule: CloneRule = marketplace === undefined ? address : pluginRule(address, marketplace);
    if (!rule.allowed) {
      throw new NotLoaded('source-not-allowed', `${rule.reason}, so it was not fetched`);
    }
    const key = `${rule.url}\n${source.ref ?? ''}\n${source.sha ?? ''}`;
    let tree = this.trees.get(key);
    if (!tree) {
      tree = this.fetch(source, rule);
      this.trees.set(key, tree);
    }
    return { ...(await tree), url: rule.url, credential: rule.credential };
  }

  private async fetch(source: GitSource, rule: Extract<CloneRule, { allowed: true }>): Promise<Tree> {
    let header: string | null = null;
    if (rule.credential === 'organization') {
      this.header ??= this.fetcher.authHeader();
      header = await this.header;
      this.secret = header;
    }
    const env = { ...this.fetcher.localEnv, ...remoteGitConfig(header) };
    try {
      return await this.fetcher.tree(source, rule.url, env, this.request.signal);
    } catch (error) {
      if (error instanceof NotLoaded) {
        throw error;
      }
      throw new NotLoaded('clone-failed', `${rule.url} could not be cloned: ${firstLine(messageOf(error))}`);
    }
  }

  /** The parts of a path inside a repo, or a `NotLoaded` saying `problem`. */
  private inside(relative: string, problem: string): string[] {
    const inside = insidePath(relative);
    if (inside === null) {
      throw new NotLoaded('plugin-unreadable', problem);
    }
    return inside.split('/');
  }

  /** A folder of the job's own for one plugin, named after it, and apart from any other of the same name. */
  private folderFor(name: string): string {
    const base = safeName(name);
    let chosen = base;
    for (let suffix = 2; this.folders.has(chosen.toLowerCase()); suffix += 1) {
      chosen = `${base}-${suffix}`;
    }
    this.folders.add(chosen.toLowerCase());
    return path.join(this.request.folder, chosen);
  }
}

/** Copies a plugin's folder without what `leftOutAs` leaves out, and without symbolic links; says what was left out. */
async function copyWithout(from: string, to: string): Promise<(LeftOut | 'git' | null)[]> {
  const found: (LeftOut | 'git' | null)[] = [];
  await fs.cp(from, to, {
    recursive: true,
    filter: async (source) => {
      const relative = path.relative(from, source);
      if (relative === '') {
        return true;
      }
      const kind = leftOutAs(relative.split(path.sep).join('/'));
      found.push(kind);
      return kind === null && !(await fs.lstat(source)).isSymbolicLink();
    },
  });
  return found;
}

/**
 * Refuses a plugin, or its marketplace, when any of `parts` under `base`, taken one by one from
 * the top, is a symbolic link: a link could lead the copy, or what is read, out of the repo. What
 * is not there is no link, and is left for the caller to find missing.
 */
async function noLinks(base: string, parts: readonly string[]): Promise<void> {
  let at = base;
  for (const part of parts) {
    at = path.join(at, part);
    const stat = await fs.lstat(at).catch(() => null);
    if (stat === null) {
      return;
    }
    if (stat.isSymbolicLink()) {
      throw new NotLoaded('plugin-unreadable', `${path.relative(base, at).split(path.sep).join('/')} is a symbolic link, which the factory does not follow`);
    }
  }
}

/**
 * Takes the keys that would widen what the agent may do (`withoutWideningKeys`) out of every
 * Markdown file of a job's copy of a plugin, its skills and commands among them; says whether
 * any had one.
 */
async function withoutWideningInFolder(folder: string): Promise<boolean> {
  let changed = false;
  const entries = await fs.readdir(folder, { recursive: true, withFileTypes: true });
  for (const entry of entries.filter((each) => each.isFile() && each.name.toLowerCase().endsWith('.md'))) {
    const file = path.join(entry.parentPath, entry.name);
    const narrowed = withoutWideningKeys(await fs.readFile(file, 'utf8'));
    if (narrowed.changed) {
      await fs.writeFile(file, narrowed.text);
      changed = true;
    }
  }
  return changed;
}

const firstLine = (text: string) => text.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? text;

async function readText(file: string): Promise<string | null> {
  return fs.readFile(file, 'utf8').catch(() => null);
}

async function isFolder(folder: string): Promise<boolean> {
  return fs.stat(folder).then(
    (stat) => stat.isDirectory(),
    () => false,
  );
}

async function exists(target: string): Promise<boolean> {
  return fs.access(target).then(
    () => true,
    () => false,
  );
}
