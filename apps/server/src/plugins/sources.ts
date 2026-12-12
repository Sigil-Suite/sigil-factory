// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { gitSourceOf, type GitSource } from './declaration.js';

/**
 * Which git addresses the factory clones a marketplace or a plugin from, and with which
 * credential, and where in a marketplace a plugin is. Nothing is fetched here.
 */

/** How the factory may clone an address: anonymously, or with the token it holds for its own Azure DevOps organization. */
export type CloneRule = { allowed: true; url: string; credential: 'none' | 'organization' } | { allowed: false; reason: string };

/**
 * The Azure DevOps organization an address is in, lower-cased, from `dev.azure.com/<org>` or
 * `<org>.visualstudio.com`; an empty name for Azure DevOps' host with no organization in the
 * address; null for another host.
 */
function organizationOf(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === 'dev.azure.com' || host === 'ssh.dev.azure.com') {
    const first = url.pathname.split('/').find((part) => part.length > 0);
    return first ? decodeURIComponent(first).toLowerCase() : '';
  }
  const visualStudio = /^([a-z0-9-]+)\.visualstudio\.com$/.exec(host);
  return visualStudio ? visualStudio[1]! : null;
}

/** Names that only a local network resolves: its own machine, and the suffixes kept for private networks. */
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp', '.localdomain'];

/**
 * Whether a host is not a public one: an IP address of any kind (a public git host is reached by
 * its name), `localhost`, a name with no dot (which only a local network resolves), or a name
 * under a suffix kept for private networks. A public name that resolves to a private address is
 * not caught here: nothing is resolved.
 */
export function localHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.startsWith('[') || name.includes(':') || name === 'localhost' || !name.includes('.') || LOCAL_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/**
 * Whether the factory clones `address`, and how:
 * - an https address in the factory's own Azure DevOps organization (`organizationUrl`), with
 *   the token it holds for it, as its own clones are made;
 * - any other https address, with no credential at all: a public repo on GitHub or elsewhere;
 * - nothing else: SSH and other protocols, plain http, an address that carries a credential of
 *   its own, a host that is an IP address or a name of a local network (`localHost`), and a repo
 *   in another Azure DevOps organization.
 * The address it gives back has any user name taken out, so it can be recorded and logged.
 */
export function cloneRule(address: string, organizationUrl: string | null): CloneRule {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { allowed: false, reason: `"${address}" is not an https address (SSH addresses are not fetched)` };
  }
  if (url.protocol !== 'https:') {
    return { allowed: false, reason: `${url.protocol.replace(/:$/, '')} addresses are not fetched, only https` };
  }
  if (url.password !== '') {
    return { allowed: false, reason: 'its address carries a credential, which the factory does not use' };
  }
  const host = url.hostname.toLowerCase();
  if (localHost(host)) {
    return { allowed: false, reason: `its host ${host} is an IP address or a name of a local network, not a public host` };
  }
  url.username = '';
  url.hash = '';
  const cleaned = url.toString().replace(/\/+$/, '');
  const theirs = organizationOf(url);
  if (theirs === null) {
    return { allowed: true, url: cleaned, credential: 'none' };
  }
  let ours: string | null;
  try {
    ours = organizationUrl === null ? null : organizationOf(new URL(organizationUrl));
  } catch {
    ours = null;
  }
  return theirs !== '' && theirs === ours ? { allowed: true, url: cleaned, credential: 'organization' } : { allowed: false, reason: 'it is in an Azure DevOps organization other than the factory’s own' };
}

/**
 * How a plugin kept in a repo of its own may be cloned, given its address's rule and how its
 * marketplace was cloned: the factory's credential follows only a marketplace that is in the
 * factory's organization itself. Otherwise a public marketplace could name a private repo of the
 * organization as a plugin and have the factory clone it into the job.
 */
export function pluginRule(rule: CloneRule, marketplace: 'none' | 'organization'): CloneRule {
  if (rule.allowed && rule.credential === 'organization' && marketplace !== 'organization') {
    return { allowed: false, reason: "it is in the factory's Azure DevOps organization and its marketplace is not, and only a marketplace there may name a repo there" };
  }
  return rule;
}

/**
 * The git configuration of every command that reaches a marketplace's host, given through the
 * environment for that command alone: no credential helper of the service's account answers (an
 * empty value empties git's list of helpers), so an address with no credential of the factory's
 * is fetched anonymously, whatever the account has stored for its host; and, for the factory's
 * own organization, the header that authenticates it.
 */
export function remoteGitConfig(header: string | null): Record<string, string> {
  const entries: [string, string][] = [['credential.helper', ''], ...(header ? ([['http.extraHeader', header]] as [string, string][]) : [])];
  return Object.fromEntries([['GIT_CONFIG_COUNT', String(entries.length)], ...entries.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value]])]);
}

/** A git ref as `git ls-remote` lists it: a full name and the commit, with a tag peeled to its commit. */
const FULL_SHA = /^[0-9a-f]{40}$/i;

/**
 * The commit `ref` names in `git ls-remote <url> <ref>`'s listing: the remote's `HEAD` when
 * `ref` is null; otherwise the ref of that full name, the branch, or the tag (the commit an
 * annotated tag points at). With the full name to fetch it by. Null when the listing has none.
 */
export function listedCommit(listing: string, ref: string | null): { commit: string; name: string } | null {
  const lines = listing
    .split(/\r?\n/)
    .map((line) => line.split('\t'))
    .filter((parts): parts is [string, string] => parts.length === 2 && FULL_SHA.test(parts[0]!))
    .map(([commit, name]) => ({ commit: commit.toLowerCase(), name: name.trim() }));
  const named = (name: string) => lines.find((line) => line.name === name);
  if (ref === null) {
    return named('HEAD') ?? null;
  }
  const peeled = named(`refs/tags/${ref}^{}`);
  const found = named(ref) ?? named(`refs/heads/${ref}`) ?? (peeled ? { commit: peeled.commit, name: `refs/tags/${ref}` } : named(`refs/tags/${ref}`));
  return found ?? null;
}

/** Whether a ref is a full commit, which is taken as the commit itself. */
export const isCommit = (ref: string | null): ref is string => ref !== null && FULL_SHA.test(ref);

/**
 * A relative path inside a marketplace or a plugin, as `/`-separated parts without `.`; null
 * for one that is absolute, has `..`, or names nothing.
 */
export function insidePath(relative: string): string | null {
  const parts = relative.replace(/\\/g, '/').split('/').filter((part) => part !== '' && part !== '.');
  if (/^([A-Za-z]:|\/)/.test(relative) || parts.some((part) => part === '..') || parts.length === 0) {
    return null;
  }
  return parts.join('/');
}

/** The plugin's entry in a marketplace, as far as the factory reads it: what decides its folder and its manifest. */
export interface MarketplaceEntry {
  name: string;
  /** Whether the plugin's own `plugin.json` is the authority (true, the default), or the entry is. */
  strict: boolean;
  /** The entry itself, for the components it adds (`jobManifest`). */
  fields: Record<string, unknown>;
}

/** Where a plugin of a marketplace is: a folder of the marketplace, or a git repo of its own. */
export type PluginLocation = { inMarketplace: string } | { git: GitSource };

/** Why a plugin of a marketplace cannot be found or fetched. */
export type EntryProblem = { code: 'marketplace-unreadable' | 'not-in-marketplace' | 'source-not-allowed'; reason: string };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Finds the plugin `name` in a marketplace's `.claude-plugin/marketplace.json` (`content`, null
 * when it has none), and where its files are. A string source is a folder of the marketplace:
 * `./…`, or a bare name under `metadata.pluginRoot`. A `github`, `url` or `git-subdir` source is a
 * git repo of its own. Every other kind (npm, an archive, a command) is not fetched.
 */
export function findPlugin(content: string | null, name: string): { entry: MarketplaceEntry; location: PluginLocation } | EntryProblem {
  if (content === null) {
    return { code: 'marketplace-unreadable', reason: 'the marketplace has no .claude-plugin/marketplace.json' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    return { code: 'marketplace-unreadable', reason: "the marketplace's .claude-plugin/marketplace.json is not valid JSON" };
  }
  const plugins = isObject(parsed) && Array.isArray(parsed.plugins) ? parsed.plugins : null;
  if (plugins === null) {
    return { code: 'marketplace-unreadable', reason: "the marketplace's .claude-plugin/marketplace.json lists no plugins" };
  }
  const found = plugins.find((plugin): plugin is Record<string, unknown> => isObject(plugin) && plugin.name === name);
  if (!found) {
    return { code: 'not-in-marketplace', reason: `the marketplace lists no plugin named "${name}"` };
  }
  const entry: MarketplaceEntry = { name, strict: found.strict !== false, fields: found };
  const source = found.source;
  if (typeof source === 'string') {
    const metadata = isObject(parsed) && isObject(parsed.metadata) ? parsed.metadata : {};
    const root = typeof metadata.pluginRoot === 'string' ? metadata.pluginRoot : null;
    // `./x` is from the marketplace's root; a bare name, with no `/`, is under pluginRoot.
    const relative = source.startsWith('./') ? source : !source.includes('/') && root !== null ? `${root.replace(/\/+$/, '')}/${source}` : null;
    const inside = relative === null ? null : insidePath(relative);
    return inside === null ? { code: 'source-not-allowed', reason: `its source "${source}" is not a folder inside the marketplace` } : { entry, location: { inMarketplace: inside } };
  }
  if (!isObject(source)) {
    return { code: 'source-not-allowed', reason: 'its entry in the marketplace has no source' };
  }
  const git = gitSourceOf(source, ['url', 'git-subdir']);
  return 'git' in git ? { entry, location: git } : { code: 'source-not-allowed', reason: git.unusable };
}
