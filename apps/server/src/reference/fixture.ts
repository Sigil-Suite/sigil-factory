// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FileTree } from './fixture-check.js';

/**
 * The fixture the reference suite runs on: a small library with its tests, which ships with
 * the factory in `apps/server/reference/fixture`, next to `src` and `dist`, and which the
 * install package carries (`INCLUDED` in `scripts/package.mjs`).
 */
export const FIXTURE_FOLDER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../reference/fixture');

/** Folders that are never part of a tree: git's own, and what `npm ci` installs. */
const NOT_PART = new Set(['.git', 'node_modules']);

/** Every file under `folder`, by its path from it with `/` between folders, and its text. */
export function readTree(folder: string): FileTree {
  const files = new Map<string, string>();
  const walk = (relative: string) => {
    for (const entry of fs.readdirSync(path.join(folder, relative), { withFileTypes: true })) {
      if (NOT_PART.has(entry.name)) {
        continue;
      }
      const inside = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(inside);
      } else if (entry.isFile()) {
        files.set(inside, fs.readFileSync(path.join(folder, inside), 'utf8'));
      }
    }
  };
  walk('');
  return new Map([...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * The fixture as this factory ships it, with Unix line endings whatever the checkout it was
 * installed from gave its files: it is pushed, and compared with the repo, as git keeps it.
 */
export const readFixture = (folder: string = FIXTURE_FOLDER): FileTree => new Map([...readTree(folder)].map(([file, text]) => [file, text.replace(/\r\n/g, '\n')]));
