// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { matchingPatterns, PACKAGE_MANIFEST, WATCHED_REASONS, watchedReason } from '@sigil-factory/shared';
import { touchedPaths, type ChangeStatus, type FileChange } from '../workspace/changes.js';
import { untrustedBlock } from './blocks.js';

/**
 * What the factory makes of the files a change touches, with no I/O: which of them a repo
 * protects, so that the change is not committed, and which it watches, so that the pull
 * request, the comment on the work item and the review say so. The files come from git
 * (`workspace/changes.ts`), the patterns from the job's settings (`protectedPaths`,
 * `watchedPaths`), and how they match from `@sigil-factory/shared` (`path-patterns.ts`).
 */

/** A file of the change that protected patterns match. */
export interface ProtectedHit {
  status: ChangeStatus;
  path: string;
  from?: string;
  /** The patterns that match it, or the path it came from, in the setting's order. */
  patterns: string[];
}

/** The files of the change that a protected pattern matches, in the order git listed them. A rename is caught by its old path as well as its new one. */
export function protectedHits(changes: readonly FileChange[], patterns: readonly string[]): ProtectedHit[] {
  return changes.flatMap((change) => {
    const matched = [...new Set(touchedPaths(change).flatMap((path) => matchingPatterns(patterns, path)))];
    return matched.length === 0 ? [] : [{ ...change, patterns: patterns.filter((pattern) => matched.includes(pattern)) }];
  });
}

const isManifest = (path: string) => path === PACKAGE_MANIFEST || path.endsWith(`/${PACKAGE_MANIFEST}`);

/**
 * The `package.json` files of the change that a watched pattern matches: whether each is
 * flagged depends on whether its `scripts` changed, so their text before and after is read.
 */
export function manifestsToRead(changes: readonly FileChange[], watched: readonly string[]): FileChange[] {
  return changes.filter((change) => touchedPaths(change).some((path) => isManifest(path) && matchingPatterns(watched, path).length > 0));
}

/** The `scripts` of a `package.json`, as one string that is the same whatever order they are in; undefined when the text is not JSON. */
function scriptsOf(text: string | null): string | undefined {
  if (text === null) {
    return '{}';
  }
  try {
    const parsed: unknown = JSON.parse(text);
    const scripts = parsed !== null && typeof parsed === 'object' ? (parsed as { scripts?: unknown }).scripts : undefined;
    if (scripts === undefined || scripts === null || typeof scripts !== 'object' || Array.isArray(scripts)) {
      return JSON.stringify(scripts ?? {});
    }
    return JSON.stringify(Object.entries(scripts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  } catch {
    return undefined;
  }
}

/**
 * Whether a `package.json`'s `scripts` differ between its text before the change and after,
 * null where the file was not there. A file that is not JSON on either side counts as changed:
 * the factory cannot tell, and a flag that need not have been raised costs less than one missed.
 */
export function scriptsChanged(before: string | null, after: string | null): boolean {
  const was = scriptsOf(before);
  const is = scriptsOf(after);
  return was === undefined || is === undefined || was !== is;
}

/** A watched file of the change, with why it is watched. */
export interface WatchedHit {
  path: string;
  status: ChangeStatus;
  from?: string;
  /** Why it is watched, each once: the reasons of the default patterns that match it, and "listed in the watched paths" for one a person added. */
  why: string[];
}

/** What a pattern a person added to the watched paths is given as its reason. */
export const LISTED_REASON = 'listed in the watched paths';

/**
 * The files of the change that a watched pattern matches, in the order git listed them. A
 * `package.json` counts only when it is among `manifestsChanged`, the ones whose `scripts`
 * changed, and then for that reason alone: a change of its dependencies is not flagged here.
 */
export function watchedHits(changes: readonly FileChange[], patterns: readonly string[], manifestsChanged: ReadonlySet<string>): WatchedHit[] {
  return changes.flatMap((change) => {
    const reasons = new Set<string>();
    for (const path of touchedPaths(change)) {
      const matched = matchingPatterns(patterns, path);
      if (matched.length === 0) {
        continue;
      }
      if (isManifest(path)) {
        if (manifestsChanged.has(change.path)) {
          reasons.add(WATCHED_REASONS.scripts);
        }
        continue;
      }
      for (const pattern of matched) {
        const why = watchedReason(pattern);
        reasons.add(why === null || why === WATCHED_REASONS.scripts ? LISTED_REASON : why);
      }
    }
    return reasons.size === 0 ? [] : [{ path: change.path, status: change.status, ...(change.from !== undefined ? { from: change.from } : {}), why: [...reasons] }];
  });
}

/** A path on one line: a control character in it, a line break among them, is shown as U+FFFD, the replacement character. */
export const oneLine = (text: string) => [...text].map((char) => (char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f ? '�' : char)).join('');

/** Text as one Markdown code span, whatever backticks or line breaks it holds. */
export function codeSpan(text: string): string {
  const flat = oneLine(text);
  const longest = Math.max(0, ...[...flat.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = flat.startsWith('`') || flat.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${flat}${pad}${fence}`;
}

export const STATUS_WORDS: Record<ChangeStatus, string> = {
  added: 'added',
  modified: 'changed',
  deleted: 'deleted',
  renamed: 'renamed',
  copied: 'copied',
  'type-changed': 'changed',
  unmerged: 'changed',
};

/** A file as a list item: its path, and for a rename the path it came from. */
export const fileItem = (hit: { path: string; status: ChangeStatus; from?: string }) =>
  hit.from !== undefined ? `${codeSpan(hit.path)} (${STATUS_WORDS[hit.status]} from ${codeSpan(hit.from)})` : `${codeSpan(hit.path)} (${STATUS_WORDS[hit.status]})`;

/** Why the job failed when its change touches protected paths: each file and the patterns it matched, then the agent's report. Nothing was committed. */
export function protectedPathsError(hits: readonly ProtectedHit[], answer: string): string {
  return [
    `The change touches ${hits.length === 1 ? 'a path' : 'paths'} this repo protects, so nothing was committed or pushed:`,
    '',
    ...hits.map((hit) => `- ${fileItem(hit)}, protected by ${hit.patterns.map(codeSpan).join(', ')}`),
    '',
    "The protected paths are set for the repo, its project or the whole factory, under What a change may touch. Make a change there by hand, or change the setting, before running the stage again.",
    '',
    "The agent's report:",
    '',
    answer,
  ].join('\n');
}

/** The reasons, once each, in the order the files gave them. */
const reasonsOf = (hits: readonly WatchedHit[]) => [...new Set(hits.flatMap((hit) => hit.why))];

/**
 * What the pull request's description and the work item's comment say first when the change
 * touches watched files: that it does, each file with why it is watched, and to look at them
 * with care. Empty when it touches none.
 */
export function watchedNote(hits: readonly WatchedHit[]): string {
  if (hits.length === 0) {
    return '';
  }
  return [
    `**Check ${hits.length === 1 ? 'this watched file' : `these ${hits.length} watched files`} before approving** (${reasonsOf(hits).join(', ')}): a change to one can make a check pass by weakening it.`,
    '',
    ...hits.map((hit) => `- ${fileItem(hit)}: ${hit.why.join(', ')}`),
  ].join('\n');
}

/**
 * What a review's task says of the watched files the pull request's change touches: that it
 * does, and to check them with particular care, with the files in their own block, since
 * their names come from the change. Empty when it touches none.
 */
export function watchedTask(hits: readonly WatchedHit[]): string {
  if (hits.length === 0) {
    return '';
  }
  return [
    '',
    `This change touches ${hits.length === 1 ? 'a file' : `${hits.length} files`} the factory watches, listed below with why each is watched. Review ${hits.length === 1 ? 'it' : 'them'} with particular care: a change that weakens a test or a gate to make a check pass, such as an assertion loosened or removed, a test skipped or deleted, a threshold or a rule lowered, a pipeline step or a script that no longer runs what it did, or an instruction to an agent that changes what it may do, is a finding unless the work item asks for it.`,
    '',
    untrustedBlock('watched_files', hits.map((hit) => `- ${oneLine(hit.path)}${hit.from !== undefined ? ` (from ${oneLine(hit.from)})` : ''}: ${hit.why.join(', ')}`).join('\n')),
  ].join('\n');
}
