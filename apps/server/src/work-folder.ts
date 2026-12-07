// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';

/**
 * Where the factory keeps its repo clones and job workspaces, and the rules that keep that
 * folder apart from the data folder. Only paths are worked out here; nothing is read or
 * written. Every path given is already absolute.
 *
 * The agent's working directory is a job workspace, and git's files for it are in the clone.
 * Neither may be in the data folder, which holds `factory.db` and the sealed credentials, nor
 * may the master key be in the work folder.
 */

/** The path rules of a platform: Windows paths on Windows, POSIX paths everywhere else. */
export const pathsOf = (platform: NodeJS.Platform) => (platform === 'win32' ? path.win32 : path.posix);

/** Windows and macOS compare file names without regard to case, so `C:\Data` and `c:\data` are one folder. */
const caseInsensitive = (platform: NodeJS.Platform) => platform === 'win32' || platform === 'darwin';

/** A path normalised, without a trailing separator unless it is a root such as `/` or `C:\`. */
export function trimmedPath(target: string, platform: NodeJS.Platform): string {
  const paths = pathsOf(platform);
  const normal = paths.normalize(target);
  // A backslash is a separator only on Windows; elsewhere it can be part of a name.
  return normal.length > paths.parse(normal).root.length ? normal.replace(platform === 'win32' ? /[\\/]+$/ : /\/+$/, '') : normal;
}

/** A path in the form it is compared in: trimmed, and in lower case where case does not count. */
function comparable(target: string, platform: NodeJS.Platform): string {
  const trimmed = trimmedPath(target, platform);
  return caseInsensitive(platform) ? trimmed.toLowerCase() : trimmed;
}

/** True when `child` is `parent` itself or somewhere under it. */
export function isWithin(parent: string, child: string, platform: NodeJS.Platform): boolean {
  const paths = pathsOf(platform);
  const relative = paths.relative(comparable(parent, platform), comparable(child, platform));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative));
}

/**
 * The work folder used when none is set: beside the data folder, named after it with `-work`
 * added. `/var/lib/sigil-factory` gives `/var/lib/sigil-factory-work`.
 */
export function defaultWorkDir(dataDir: string, platform: NodeJS.Platform): string {
  const paths = pathsOf(platform);
  const trimmed = trimmedPath(dataDir, platform);
  return paths.join(paths.dirname(trimmed), `${paths.basename(trimmed)}-work`);
}

export interface FolderLayout {
  dataDir: string;
  workDir: string;
  /** The master key file, when one is named. */
  masterKeyFile?: string;
}

/** What is wrong with where the folders are, as sentences naming the variables; empty when nothing is. */
export function workDirProblems(layout: FolderLayout, platform: NodeJS.Platform): string[] {
  const { dataDir, workDir, masterKeyFile } = layout;
  const problems: string[] = [];
  const apart = 'it holds the agent\'s working directories, so it must be a folder of its own, outside the data folder';
  if (comparable(dataDir, platform) === comparable(workDir, platform)) {
    problems.push(`SIGIL_FACTORY_WORK_DIR: ${workDir} is the data folder (SIGIL_FACTORY_DATA_DIR); ${apart}`);
  } else if (isWithin(dataDir, workDir, platform)) {
    problems.push(`SIGIL_FACTORY_WORK_DIR: ${workDir} is inside the data folder ${dataDir} (SIGIL_FACTORY_DATA_DIR); ${apart}`);
  } else if (isWithin(workDir, dataDir, platform)) {
    problems.push(`SIGIL_FACTORY_WORK_DIR: ${workDir} holds the data folder ${dataDir} (SIGIL_FACTORY_DATA_DIR); ${apart}`);
  }
  if (masterKeyFile && isWithin(workDir, masterKeyFile, platform)) {
    problems.push(`SIGIL_FACTORY_MASTER_KEY_FILE: ${masterKeyFile} is inside the work folder ${workDir} (SIGIL_FACTORY_WORK_DIR), where the agent works; keep the key outside it`);
  }
  return problems;
}
