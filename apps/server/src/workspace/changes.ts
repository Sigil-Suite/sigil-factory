// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * The files a change touches, as git lists them, with no I/O: what `git diff --name-status -z`
 * prints, read into one entry per file. A rename or a copy names the path it came from as
 * well, so that moving a file out of a folder counts as touching that folder.
 */

export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'type-changed' | 'unmerged';

export interface FileChange {
  status: ChangeStatus;
  /** The path from the root of the repo, with forward slashes: the new one for a rename or a copy. */
  path: string;
  /** For a rename or a copy, the path it came from. */
  from?: string;
  /** For a rename or a copy, how alike the two files are, in percent, as git scores them: 100 for the text unchanged. */
  similarity?: number;
}

const STATUSES: Record<string, ChangeStatus> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'copied', T: 'type-changed', U: 'unmerged' };

/** The arguments of the diff `parseNameStatus` reads: renames found, paths unquoted and NUL-separated, no external diff tool or text conversion. */
export const NAME_STATUS_ARGS = ['--name-status', '-z', '-M', '--no-ext-diff', '--no-textconv'];

/**
 * The entries of `git diff --name-status -z -M`: a status letter (with a score after R and C),
 * then the path, or for a rename or a copy the old path and the new. A status git may add that
 * is not known here is read as a change to the path, so nothing it lists is left out.
 */
export function parseNameStatus(output: string): FileChange[] {
  const fields = output.split('\0');
  const changes: FileChange[] = [];
  for (let at = 0; at < fields.length; ) {
    const code = fields[at]!.trim();
    at += 1;
    if (code === '') {
      continue;
    }
    const status = STATUSES[code[0]!] ?? 'modified';
    if (status === 'renamed' || status === 'copied') {
      const from = fields[at];
      const path = fields[at + 1];
      at += 2;
      if (from !== undefined && path !== undefined) {
        const score = /^\d+$/.test(code.slice(1)) ? Number(code.slice(1)) : undefined;
        changes.push({ status, path, from, ...(score !== undefined ? { similarity: score } : {}) });
      }
      continue;
    }
    const path = fields[at];
    at += 1;
    if (path !== undefined && path !== '') {
      changes.push({ status, path });
    }
  }
  return changes;
}

/** Every path a change touches: each file's, and for a rename or a copy the one it came from too. */
export const touchedPaths = (change: FileChange): string[] => (change.from !== undefined ? [change.from, change.path] : [change.path]);
