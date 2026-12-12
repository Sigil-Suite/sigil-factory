// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { insidePath, type MarketplaceEntry } from './sources.js';

/**
 * What of a plugin a job is given. A plugin may bring things Claude Code runs as programs, outside
 * the agent's sandbox: hooks, MCP servers, LSP servers and monitors, and more as Claude Code grows.
 * The job's copy of the plugin keeps only what the factory knows to be text the agent reads: its
 * skills, agents, commands and output styles, and the keys that describe it. Its manifest is made
 * from an allowlist, so a key Claude Code reads that the factory does not know is left out too.
 * Nothing is read or written here.
 */

/** A kind of thing a plugin brings that runs a program, which the job's copy leaves out. */
export type LeftOut = 'hooks' | 'MCP servers' | 'LSP servers' | 'monitors';

/** The order the kinds left out are listed in, before anything else left out. */
const KINDS: readonly LeftOut[] = ['hooks', 'MCP servers', 'LSP servers', 'monitors'];

/**
 * Whether a file or folder of a plugin (`relative`, `/`-separated from the plugin's root) is left
 * out of the job's copy, and as what: `hooks/`, `.mcp.json`, `.lsp.json` and `monitors/` at the
 * root, as Claude Code finds them there; `.git` is left out too, as nothing of the clone is the
 * plugin's. Null for what is copied.
 */
export function leftOutAs(relative: string): LeftOut | 'git' | null {
  const parts = relative.replace(/\\/g, '/').split('/').filter((part) => part.length > 0);
  const first = parts[0] ?? '';
  if (first === '.git') {
    return 'git';
  }
  if (first === 'hooks') {
    return 'hooks';
  }
  if (first === 'monitors') {
    return 'monitors';
  }
  if (parts.length === 1 && first === '.mcp.json') {
    return 'MCP servers';
  }
  if (parts.length === 1 && first === '.lsp.json') {
    return 'LSP servers';
  }
  return null;
}

/** The keys of a manifest (or of a marketplace's entry, which can stand for one) known to name a program to run, by what they bring. */
const RUNS: Readonly<Record<string, LeftOut>> = { hooks: 'hooks', mcpServers: 'MCP servers', channels: 'MCP servers', lspServers: 'LSP servers', monitors: 'monitors' };

/** The keys that add components to the plugin: paths inside it to text the agent reads. */
const COMPONENTS = ['commands', 'agents', 'skills', 'outputStyles'] as const;

/** The keys that describe the plugin. With `COMPONENTS`, the only keys a job's manifest keeps. */
const MANIFEST_KEYS = ['name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords'] as const;

/** The keys of a marketplace's entry that are the marketplace's own, not the plugin's: not part of its manifest, and not left out of it. */
const ENTRY_KEYS = ['source', 'category', 'tags', 'strict'] as const;

const KEPT = new Set<string>([...MANIFEST_KEYS, ...COMPONENTS]);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const asList = (value: unknown): unknown[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

/** A path of a component, when it stays inside the plugin's folder: the folder itself (`./`) included, as for skills kept at its root. */
const inside = (value: unknown): value is string => typeof value === 'string' && (insidePath(value) !== null || insidePath(`${value}/x`) === 'x');

/**
 * A component's value with every path that would leave the plugin taken out: a path, a list of
 * paths, or a map of names to entries with a `source` path. Undefined when nothing is left.
 */
function keptPaths(value: unknown): { value: unknown; dropped: boolean } {
  if (typeof value === 'string') {
    return inside(value) ? { value, dropped: false } : { value: undefined, dropped: true };
  }
  if (Array.isArray(value)) {
    const kept = value.filter(inside);
    return { value: kept.length > 0 ? kept : undefined, dropped: kept.length < value.length };
  }
  if (isObject(value)) {
    const entries = Object.entries(value);
    const kept = entries.filter(([, each]) => isObject(each) && (each.source === undefined || inside(each.source)));
    return { value: kept.length > 0 ? Object.fromEntries(kept) : undefined, dropped: kept.length < entries.length };
  }
  return { value: undefined, dropped: true };
}

/**
 * A manifest of only the keys the factory keeps (`KEPT`), each component's paths inside the plugin,
 * and what it left out: the kinds that run a program, and each other key by name. A marketplace
 * entry's own keys (`ENTRY_KEYS`) are dropped without a word, as they were never the plugin's.
 */
function allowlisted(manifest: Record<string, unknown>, isEntry: boolean): { manifest: Record<string, unknown>; leftOut: Set<string> } {
  const leftOut = new Set<string>();
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(manifest)) {
    if ((COMPONENTS as readonly string[]).includes(key)) {
      const paths = keptPaths(value);
      if (paths.dropped) {
        leftOut.add(`${key} outside the plugin`);
      }
      if (paths.value !== undefined) {
        kept[key] = paths.value;
      }
    } else if (KEPT.has(key)) {
      kept[key] = value;
    } else if (RUNS[key]) {
      leftOut.add(RUNS[key]);
    } else if (key === 'experimental' && isObject(value)) {
      for (const inner of Object.keys(value)) {
        leftOut.add(RUNS[inner] ?? `experimental.${inner}`);
      }
    } else if (!(isEntry && (ENTRY_KEYS as readonly string[]).includes(key))) {
      leftOut.add(key);
    }
  }
  return { manifest: kept, leftOut };
}

/** What a job's copy left out, in order: the kinds that run a program, then every other key, by name. */
const ordered = (found: Set<string>): string[] => [...KINDS.filter((kind) => found.has(kind)), ...[...found].filter((each) => !(KINDS as readonly string[]).includes(each)).sort()];

/** The job's manifest of a plugin, and what of the plugin's own the job's copy leaves out; or why the plugin cannot load. */
export type JobManifest = { manifest: Record<string, unknown>; leftOut: string[] } | { problem: string };

/**
 * The `.claude-plugin/plugin.json` a job's copy of a plugin is given, from the plugin's own
 * (`content`, null when it has none) and its entry in the marketplace, as Claude Code combines
 * them: with no manifest of its own the entry is the manifest; with one, the entry's components
 * are added to it, unless the entry says `strict: false`, when both naming components is a
 * conflict and the plugin does not load. Either way only the allowlisted keys are kept
 * (`allowlisted`), and `leftOut` says what was there besides.
 */
export function jobManifest(content: string | null, entry: MarketplaceEntry): JobManifest {
  let own: Record<string, unknown> | null = null;
  if (content !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content.replace(/^\uFEFF/, ''));
    } catch {
      return { problem: "its .claude-plugin/plugin.json is not valid JSON" };
    }
    if (!isObject(parsed)) {
      return { problem: 'its .claude-plugin/plugin.json is not a JSON object' };
    }
    own = parsed;
  }
  const fromEntry = allowlisted(entry.fields, true);
  const entryComponents = COMPONENTS.filter((key) => entry.fields[key] !== undefined);
  let combined: Record<string, unknown>;
  let leftOut: Set<string>;
  if (own === null) {
    combined = fromEntry.manifest;
    leftOut = fromEntry.leftOut;
  } else if (!entry.strict && entryComponents.length > 0) {
    return { problem: 'both its plugin.json and its entry in the marketplace name components, and the entry says strict: false' };
  } else {
    const fromOwn = allowlisted(own, false);
    combined = fromOwn.manifest;
    for (const key of entryComponents) {
      const added = [...asList(fromOwn.manifest[key]), ...asList(fromEntry.manifest[key])];
      if (added.length > 0) {
        combined[key] = added;
      }
    }
    // The entry's own description and the like stand for nothing here: the plugin's manifest is the authority.
    leftOut = new Set([...fromOwn.leftOut, ...[...fromEntry.leftOut].filter((each) => (KINDS as readonly string[]).includes(each) || each.endsWith(' outside the plugin'))]);
  }
  // A plugin given as a folder is named by its manifest: the name it has in the marketplace, unless its own says otherwise.
  return { manifest: { ...combined, name: typeof combined.name === 'string' ? combined.name : entry.name }, leftOut: ordered(leftOut) };
}

/** What was left out of a copy, from its manifest and from its files (`leftOutAs`), each once, in order. */
export function allLeftOut(fromManifest: readonly string[], fromFiles: readonly (LeftOut | 'git' | null)[]): string[] {
  return ordered(new Set<string>([...fromManifest, ...fromFiles.filter((kind): kind is LeftOut => kind !== null && kind !== 'git')]));
}

/** The front matter keys of a skill or a command that would widen what the agent may do: they are taken out of the job's copy. */
const WIDENING = ['allowed-tools'];

/**
 * A Markdown file of a plugin (a skill, a command, an agent) without the front matter keys that
 * would let it widen what the agent may do (`allowed-tools`): the stage's own tools and rules
 * stay the only ones. The text as it is when it has no front matter or none of those keys, and
 * whether anything was taken out. A key's value may run over the lines after it, indented or as
 * a list; those go with it.
 */
export function withoutWideningKeys(text: string): { text: string; changed: boolean } {
  const match = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(text);
  if (!match) {
    return { text, changed: false };
  }
  const lines = match[2]!.split(/\r?\n/);
  const kept: string[] = [];
  let dropping = false;
  let changed = false;
  for (const line of lines) {
    const key = /^([A-Za-z0-9_-]+)\s*:/.exec(line)?.[1];
    if (key !== undefined) {
      dropping = WIDENING.includes(key.toLowerCase());
      changed ||= dropping;
    }
    if (!dropping) {
      kept.push(line);
    }
  }
  if (!changed) {
    return { text, changed: false };
  }
  const newline = match[1]!.endsWith('\r\n') ? '\r\n' : '\n';
  return { text: `${match[1]}${kept.join(newline)}${match[3]}${text.slice(match[0].length)}`, changed: true };
}
