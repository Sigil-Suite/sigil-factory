// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The names the agent's sandbox stands in for in a job's checkout, and the lines that keep
 * them out of `git status`.
 *
 * On Linux the sandbox denies writes to a set of protected names in the folder it runs in.
 * For each one the repo does not have, it mounts `/dev/null` over a file it makes there, so
 * while the agent runs the checkout holds `.bashrc`, `.gitconfig`, `.vscode` and the rest,
 * and `git status` lists them as untracked. In reference suite run h059r implement spent a
 * turn finding out what they were. The factory writes these names into the clone's
 * `info/exclude`, which every worktree of it reads, so git ignores them where the repo does
 * not track them. A tracked file of the same name is unaffected: an exclude only hides what
 * is untracked, and the sandbox does not let the agent write to these names anyway.
 *
 * The names are those of `@anthropic-ai/sandbox-runtime` (`DANGEROUS_FILES` and
 * `getDangerousDirectories()` in its `sandbox-utils`), which Claude Code's own sandbox shares,
 * and those Claude Code itself denies writes to in the folder it runs in: its own files under
 * `.claude/` (its settings, skills, hooks and the rest, read from Claude Code 2.1.330, the one
 * the Agent SDK 0.3.330 brings). Without these the checkout shows an untracked `.claude/`
 * folder of stand-ins (bug 705). They are copied, not imported: that module reads the file
 * system, the runtime is loaded only where a command is sandboxed, and Claude Code's list is
 * inside its program. Only the names are excluded, not `.claude/` itself: a file the agent adds
 * there, such as a rule, is still part of the change.
 */

/** The protected files and folders, relative to the folder the sandbox runs in. */
export const SANDBOX_STAND_INS = [
  '.gitconfig',
  '.gitmodules',
  '.bashrc',
  '.bash_profile',
  '.zshrc',
  '.zprofile',
  '.profile',
  '.ripgreprc',
  '.mcp.json',
  '.vscode',
  '.idea',
  '.claude/commands',
  '.claude/agents',
  // Claude Code's own, under the folder it runs in (bug 705).
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/skills',
  '.claude/hooks',
  '.claude/launch.json',
  '.claude/workflows',
  '.claude/routines',
  '.claude/output-styles',
  '.claude/scheduled_tasks.json',
  '.claude/loop.md',
] as const;

/** The comment above the lines the factory adds, so that a person reading the file knows whose they are. */
export const STAND_INS_HEADING = "# Sigil Factory: the names the agent's sandbox stands in for in a checkout where the repo has none.";

/** The exclude patterns: each name anchored at the top of the checkout, so a file of that name deeper in the repo is not hidden. */
export const standInPatterns = (): string[] => SANDBOX_STAND_INS.map((name) => `/${name}`);

/**
 * The clone's `info/exclude` with the stand-in patterns added, or null when it already has
 * every one. What the file held is kept as it was; the missing patterns are added at its end,
 * under the heading, once.
 */
export function excludeWithStandIns(existing: string | null): string | null {
  return excludeWith(existing, STAND_INS_HEADING, standInPatterns());
}

/** The comment above the paths of the repo's warm cache that jobs are given a copy of in their workspace (story 652). */
export const CACHE_COPIES_HEADING = "# Sigil Factory: the paths of the repo's warm cache its jobs are given a copy of in their checkout.";

/**
 * The clone's `info/exclude` with the paths a job is given a copy of in its workspace, from the
 * repo's warm cache, added: each anchored at the top of the checkout, so that the copy is never
 * committed where the repo does not ignore it. Null when it has them all.
 */
export function excludeWithCacheCopies(existing: string | null, paths: readonly string[]): string | null {
  return excludeWith(existing, CACHE_COPIES_HEADING, paths.map((each) => `/${each}`));
}

/** An exclude file with the patterns it lacks added at its end, under the heading, once; null when it has every one. */
function excludeWith(existing: string | null, heading: string, patterns: readonly string[]): string | null {
  const text = existing ?? '';
  const lines = new Set(text.split(/\r?\n/).map((line) => line.trim()));
  const missing = patterns.filter((pattern) => !lines.has(pattern));
  if (missing.length === 0) {
    return null;
  }
  const kept = text === '' || text.endsWith('\n') ? text : `${text}\n`;
  const headed = lines.has(heading) ? [] : [heading];
  return `${kept}${[...headed, ...missing].join('\n')}\n`;
}
