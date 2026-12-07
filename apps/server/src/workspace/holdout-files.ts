// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { MAX_REPORT_CHARS } from '../stages/holdout.js';

/**
 * Where the factory touches the file system for a holdout suite: it empties the folders the
 * holdout commands may write before they run (their own home and their report's folder), makes
 * the folders the sandbox runtime keeps writable so that the sandbox can close them, reads the
 * report once they have failed, and removes the folders they wrote once it is done, however
 * they ended. Which folders, and what the report says, is decided in `stages/holdout.ts` and
 * `agent/sandbox.ts`. Replaceable in tests.
 */
export interface HoldoutFiles {
  /** Empties each folder, making it when it is not there, so that nothing is left in it from before. */
  prepare(folders: readonly string[]): Promise<void>;
  /** Makes each folder that is not there yet, and leaves what is in one that is. */
  ensure(folders: readonly string[]): Promise<void>;
  /**
   * The report's text, cut after `MAX_REPORT_CHARS` bytes, or null when none was written. A
   * path that is not a plain file, such as a link the commands left there to a file of their
   * choosing, is not followed: it reads as the empty text, which is no report.
   */
  read(file: string): Promise<string | null>;
  /** Removes each folder and everything in it. */
  discard(folders: readonly string[]): Promise<void>;
}

const remove = (folder: string) => fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });

export const holdoutFiles: HoldoutFiles = {
  prepare: async (folders) => {
    for (const folder of folders) {
      await remove(folder);
      await fs.mkdir(folder, { recursive: true });
    }
  },
  ensure: async (folders) => {
    for (const folder of folders) {
      await fs.mkdir(folder, { recursive: true });
    }
  },
  read: async (file) => {
    let handle: fs.FileHandle;
    try {
      // Not through a link: on Windows there is no such flag, and only a plain file is read in any case.
      handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : '';
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) {
        return '';
      }
      const buffer = Buffer.alloc(Math.min(stat.size, MAX_REPORT_CHARS + 1));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return buffer.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
  },
  discard: async (folders) => {
    for (const folder of folders) {
      await remove(folder);
    }
  },
};
