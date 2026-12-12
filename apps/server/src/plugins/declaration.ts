// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * What a target repo's `.claude/settings.json` declares of plugins: each plugin it turns on
 * (`enabledPlugins`, `"name@marketplace": true`) and where the marketplace it names is
 * (`extraKnownMarketplaces`). Only project settings are read: the factory loads no user or
 * local settings. Nothing is fetched or checked here.
 */

/** Where a marketplace or a plugin is kept: a git repo, at a branch, tag or commit, in a folder of it. */
export interface GitSource {
  /** The repo's address as declared: a `github` source's `owner/repo` is made `https://github.com/owner/repo.git`. */
  url: string;
  /** The branch or tag to take; the remote's default branch when null. */
  ref: string | null;
  /** The commit to take, which wins over `ref`; null to take the commit `ref` is at. */
  sha: string | null;
  /** The folder of the repo the marketplace or plugin is in, a relative path; the repo's root when null. */
  path: string | null;
}

/** A plugin the repo's settings turn on, and where the marketplace that lists it is; or why that cannot be known. */
export interface DeclaredPlugin {
  /** `name@marketplace`, as `enabledPlugins` names it. */
  id: string;
  name: string;
  marketplace: string;
  /** The marketplace's git source, or why the factory has none it can fetch. */
  source: { git: GitSource } | { unusable: string };
}

/** What the repo's settings declare of plugins, and what is wrong with the file when it cannot be read. */
export interface PluginDeclaration {
  plugins: DeclaredPlugin[];
  /** Set when the settings file is there and is not a JSON object: no plugin is read from it. */
  problem: string | null;
}

/** Where a repo keeps the settings that declare its plugins, from its root. */
export const PROJECT_SETTINGS = '.claude/settings.json';

const NOTHING: PluginDeclaration = { plugins: [], problem: null };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : null);

/** A `github` source's repo as its clone address; null for one that is not `owner/repo`. */
export function githubUrl(repo: string): string | null {
  return /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo) ? `https://github.com/${repo.replace(/\.git$/, '')}.git` : null;
}

/**
 * The git source of a source object of a marketplace or a plugin, `{ "source": "github", "repo": … }`
 * or a git address (`git` for a marketplace, `url` and `git-subdir` for a plugin), or why it has
 * none the factory fetches. `kinds` are the types that name a git address in `url`.
 */
export function gitSourceOf(source: Record<string, unknown>, kinds: readonly string[]): { git: GitSource } | { unusable: string } {
  const kind = text(source.source);
  const ref = text(source.ref);
  const sha = text(source.sha);
  const folder = text(source.path);
  if (kind === 'github') {
    const repo = text(source.repo);
    const url = repo === null ? null : githubUrl(repo);
    return url === null ? { unusable: 'its github source names no repo as owner/repo' } : { git: { url, ref, sha, path: folder } };
  }
  if (kind !== null && kinds.includes(kind)) {
    const url = text(source.url);
    if (url === null) {
      return { unusable: `its ${kind} source names no address` };
    }
    // A git-subdir source may name its repo as owner/repo on GitHub.
    return { git: { url: kind === 'git-subdir' ? (githubUrl(url) ?? url) : url, ref, sha, path: folder } };
  }
  const fetched = ['github', ...kinds];
  const named = `${fetched.slice(0, -1).join(', ')} and ${fetched.at(-1)!}`;
  return { unusable: kind === null ? 'its source has no type' : `its source is of type "${kind}", which the factory does not fetch: only ${named} sources are` };
}

/**
 * The plugins `.claude/settings.json` turns on, in the order it lists them, each with its
 * marketplace's source. `text` is the file's content, null when the repo has none. An entry
 * set to anything but `true` is not turned on. A file that is not a JSON object declares
 * nothing, and says so.
 */
export function readDeclaration(content: string | null): PluginDeclaration {
  if (content === null) {
    return NOTHING;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    return { plugins: [], problem: `the repo's ${PROJECT_SETTINGS} is not valid JSON, so no plugin was read from it` };
  }
  if (!isObject(parsed)) {
    return { plugins: [], problem: `the repo's ${PROJECT_SETTINGS} is not a JSON object, so no plugin was read from it` };
  }
  const enabled = isObject(parsed.enabledPlugins) ? parsed.enabledPlugins : {};
  const marketplaces = isObject(parsed.extraKnownMarketplaces) ? parsed.extraKnownMarketplaces : {};
  const plugins = Object.entries(enabled)
    .filter(([, on]) => on === true)
    .map(([id]): DeclaredPlugin => {
      const at = id.lastIndexOf('@');
      const name = at > 0 ? id.slice(0, at) : id;
      const marketplace = at > 0 ? id.slice(at + 1) : '';
      if (marketplace === '') {
        return { id, name, marketplace, source: { unusable: 'it names no marketplace (name@marketplace)' } };
      }
      const declared = Object.hasOwn(marketplaces, marketplace) ? marketplaces[marketplace] : undefined;
      if (!isObject(declared) || !isObject(declared.source)) {
        return { id, name, marketplace, source: { unusable: `its marketplace "${marketplace}" is not declared in extraKnownMarketplaces` } };
      }
      const source = gitSourceOf(declared.source, ['git']);
      return { id, name, marketplace, source: 'git' in source ? source : { unusable: `its marketplace "${marketplace}": ${source.unusable}` } };
    });
  return { plugins, problem: null };
}
