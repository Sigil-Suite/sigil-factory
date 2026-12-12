// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { tidyPathPattern } from '@sigil-factory/shared';
import { pathsOf, trimmedPath } from '../work-folder.js';

/**
 * The permission rules that keep the agent's file tools out of the service's secrets: the
 * data folder (`factory.db` and its sealed credentials), the master key file, and the folder
 * systemd decrypts the key into. They go to the Agent SDK as `disallowedTools`, and a deny
 * rule from there wins over every allow rule, the target repo's `.claude/settings.json` and
 * the stage's own `allowedTools` included.
 *
 * The spelling is Claude Code's (code.claude.com/docs/en/permissions, "Read and Edit"): a
 * path is a gitignore pattern, `//` starts an absolute path, and on Windows the path is first
 * put in POSIX form, so `C:\ProgramData\SigilFactory\data` is `//c/ProgramData/SigilFactory/data`.
 * A `Read` deny also covers Grep and Glob (as far as Claude Code can tell what they search)
 * and blocks Edit and Write on the path; an `Edit` deny covers Write and NotebookEdit too.
 * For a folder both the folder itself and `/**` under it are given, since the docs do not
 * say whether `/**` matches the folder.
 *
 * The holdout folders get the same rules, per job (`holdoutPathRules`).
 *
 * These rules bind Claude's own file tools only. A shell command that runs a program, or
 * reads without naming a path, is not bound by them: where the agent's sandbox runs
 * (`sandbox.ts`), it denies such commands the same folders; where it does not, they can read
 * whatever the service's account can. The sandbox does not confine the file tools, so these
 * rules stay for every stage.
 */

export interface ProtectedPaths {
  /** The service's data folder. */
  dataDir: string;
  /** The master key file (`SIGIL_FACTORY_MASTER_KEY_FILE`), or null when none is named. */
  masterKeyFile: string | null;
  /** systemd's `$CREDENTIALS_DIRECTORY`, or null when the service does not run with one. */
  credentialsDirectory: string | null;
}

/** A path that no rule can name exactly. The factory reports it at start-up instead of running with a rule that would not hold. */
export class UnusablePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnusablePathError';
  }
}

/**
 * What a gitignore pattern would read as something other than itself: `*`, `?` and `[ ]` are
 * wildcards and a backslash escapes the next character; control characters (checked apart)
 * cannot be in a rule at all. Claude Code does not escape the rules it is given, and the docs
 * do not say how an escape is written, so such a path is refused rather than escaped.
 */
const WILDCARD = /[*?[\]\\]/;
const isControl = (char: string) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f;

/** The path in the form Claude Code matches rules against, with the `//` that makes it absolute. */
export function rulePath(target: string, platform: NodeJS.Platform, what: string): string {
  const paths = pathsOf(platform);
  if (!paths.isAbsolute(target)) {
    throw new UnusablePathError(`${what} ${target} is not an absolute path, so the agent cannot be kept out of it.`);
  }
  const trimmed = trimmedPath(target, platform);
  let posix: string;
  if (platform === 'win32') {
    const drive = /^([A-Za-z]):\\(.*)$/.exec(trimmed);
    if (!drive) {
      throw new UnusablePathError(`${what} ${target} is not on a drive letter (a network path, say), and the agent's permission rules can only name a path on a drive. Move it to a local drive.`);
    }
    posix = drive[2] === '' ? '/' : `/${drive[1]!.toLowerCase()}/${drive[2]!.replace(/\\/g, '/')}`;
  } else {
    posix = trimmed;
  }
  // A rule for `/` or a drive's root would deny every file the agent might need.
  if (posix === '/') {
    throw new UnusablePathError(`${what} ${target} is the root of a drive; give the factory a folder of its own.`);
  }
  const wildcard = WILDCARD.exec(posix);
  if (wildcard) {
    throw new UnusablePathError(`${what} ${target} holds "${wildcard[0]}", which a permission rule would read as a pattern, so the agent could not be kept out of it. Move it to a path without one.`);
  }
  if ([...posix].some(isControl)) {
    throw new UnusablePathError(`${what} ${target} holds a control character, which a permission rule cannot carry, so the agent could not be kept out of it. Move it to a path without one.`);
  }
  if (!balanced(posix)) {
    throw new UnusablePathError(`${what} ${target} has a parenthesis without its pair, which would end the permission rule early, so the agent could not be kept out of it. Move it to a path without one.`);
  }
  if (/\s$/.test(posix)) {
    throw new UnusablePathError(`${what} ${target} ends in a space, which a permission rule would drop, so the agent could not be kept out of it. Move it to a path without one.`);
  }
  return `/${posix}`;
}

/** Each `)` closes a `(` before it, as in "Finance (2024)", which the docs show working. */
function balanced(text: string): boolean {
  let depth = 0;
  for (const char of text) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;
    if (depth < 0) {
      return false;
    }
  }
  return depth === 0;
}

const folderRules = (spelled: string) => [`Read(${spelled})`, `Read(${spelled}/**)`, `Edit(${spelled})`, `Edit(${spelled}/**)`];
const fileRules = (spelled: string) => [`Read(${spelled})`, `Edit(${spelled})`];

/**
 * The deny rules for the data folder, the master key file and systemd's credentials folder,
 * in that order and each once. Throws `UnusablePathError` for a path no rule can name.
 */
export function deniedPathRules(protect: ProtectedPaths, platform: NodeJS.Platform): string[] {
  const rules = [
    ...folderRules(rulePath(protect.dataDir, platform, 'The data folder')),
    ...(protect.masterKeyFile ? fileRules(rulePath(protect.masterKeyFile, platform, 'The master key file')) : []),
    ...(protect.credentialsDirectory ? folderRules(rulePath(protect.credentialsDirectory, platform, "systemd's credentials folder")) : []),
  ];
  return [...new Set(rules)];
}

/**
 * The deny rules that keep the agent's file tools out of the holdout folders (`holdoutFolder`
 * of every repo the factory knows, `JobSettings.holdoutFolders`): reading and editing each
 * folder and everything in it, for every stage. The holdout is only a holdout while the agent
 * cannot see it; its shell commands are kept out by the sandbox (`sandboxRules`). Throws
 * `UnusablePathError` for a folder no rule can name, which the settings refuse before it is stored.
 */
export function holdoutPathRules(folders: readonly string[], platform: NodeJS.Platform): string[] {
  return [...new Set(folders.flatMap((folder) => folderRules(rulePath(folder, platform, 'The holdout folder'))))];
}

/**
 * The deny rules that keep the agent's file tools from changing the job's reference folder
 * (`Workspace.reference`), the files fetched for it from Azure DevOps: `Edit` rules on the
 * folder and everything in it, which cover Write and NotebookEdit too, and leave reading alone.
 * Its sandboxed commands are kept from writing it by the sandbox (`sandboxRules`). Throws
 * `UnusablePathError` for a folder no rule can name.
 */
export function referenceFolderRules(folder: string, platform: NodeJS.Platform): string[] {
  return readOnlyFolderRules(folder, platform, "The job's reference folder");
}

/**
 * The deny rules that keep the agent's file tools from changing a folder it may read: `Edit`
 * rules on the folder and everything in it, as for the reference folder. The job's plugins folder
 * (`Workspace.plugins`), its copies of the plugins its repo turns on, gets these. `what` names the
 * folder in the error for one no rule can name.
 */
export function readOnlyFolderRules(folder: string, platform: NodeJS.Platform, what: string): string[] {
  const spelled = rulePath(folder, platform, what);
  return [`Edit(${spelled})`, `Edit(${spelled}/**)`];
}

/**
 * The deny rules that keep the agent's file tools from changing a job's protected paths
 * (`protectedPaths`), each a pattern from the root of the repo, resolved against the job's
 * workspace: `Edit` rules, which cover Write and NotebookEdit too, and leave reading alone. A
 * pattern is given as it is, and once more with `/**` after it, since a pattern also covers
 * everything in a folder it names. Claude Code reads a rule's path as a gitignore pattern, which
 * spells `*`, `?`, `[ ]` and `**` as the setting does. The check before the commit
 * (`stages/path-checks.ts`) holds whatever these miss. Throws `UnusablePathError` for a
 * workspace no rule can name.
 */
export function protectedPathRules(workspace: string, patterns: readonly string[], platform: NodeJS.Platform): string[] {
  if (patterns.length === 0) {
    return [];
  }
  const base = rulePath(workspace, platform, "The job's workspace");
  const rules = patterns.flatMap((pattern) => {
    const tidied = tidyPathPattern(pattern);
    return tidied === '**' || tidied.endsWith('/**') ? [`Edit(${base}/${tidied})`] : [`Edit(${base}/${tidied})`, `Edit(${base}/${tidied}/**)`];
  });
  return [...new Set(rules)];
}
