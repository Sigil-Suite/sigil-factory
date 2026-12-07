// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import path from 'node:path';

/** What the clean-up says, which the service's logger does. */
export interface OldFoldersLog {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

/** The folders versions before the work folder kept in the data folder. */
export const OLD_WORK_FOLDERS = ['repos', 'workspaces'] as const;

/**
 * Removes `repos/` and `workspaces/` from the data folder, where versions before the work
 * folder kept the repo clones and job workspaces, and says once what it removed. Run at
 * start-up, before any job is claimed. They hold only caches and what finished jobs left:
 * every clone is fetched again into the work folder, and a job requeued after a crash
 * prepares a new workspace there. A folder that cannot be removed is reported and left.
 * `remove` is replaceable for tests.
 */
export async function removeOldWorkFolders(
  dataDir: string,
  logger: OldFoldersLog,
  remove: (folder: string) => Promise<void> = (folder) => fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
): Promise<string[]> {
  const removed: string[] = [];
  for (const name of OLD_WORK_FOLDERS) {
    const folder = path.join(dataDir, name);
    try {
      await fs.access(folder);
    } catch {
      continue;
    }
    try {
      await remove(folder);
      removed.push(folder);
    } catch (error) {
      logger.warn({ err: error, folder }, 'could not remove a folder that older versions kept in the data folder; remove it by hand');
    }
  }
  if (removed.length > 0) {
    logger.info(
      { removed },
      'removed the repo clones and job workspaces that older versions kept in the data folder: they are kept in the work folder now, every clone is fetched again, and a requeued job prepares a new workspace',
    );
  }
  return removed;
}
