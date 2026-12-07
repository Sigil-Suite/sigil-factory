// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// The modules that are pure logic: values in, a value out, no I/O. The unit tier holds each of
// them to 95% of lines and of branches (coverage-thresholds.ts), and lint keeps I/O out of them
// (eslint.config.js). See docs/testing.md.
//
// A module is pure when it is in the shared package, or when its first line is the mark:
//
//   // @coverage pure
//
// So a new pure module is declared once, in the module itself.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PURE_MARK = '// @coverage pure';

/** Every file in the shared package is pure; it is held as one, as the glob says. */
export const PURE_PACKAGE = 'packages/shared/src/**';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Where a marked module may be, outside the shared package. */
const SOURCE_FOLDERS = ['apps/server/src', 'apps/web/src'];
const isSource = (file) => /\.tsx?$/.test(file) && !/\.(test|contract)\.tsx?$/.test(file) && !file.endsWith('.d.ts');

/** The marked modules, as paths from the root of the repo with forward slashes, in order. */
export function markedPureModules() {
  return SOURCE_FOLDERS.flatMap((folder) =>
    readdirSync(path.join(root, folder), { recursive: true })
      .map((file) => `${folder}/${String(file).replaceAll('\\', '/')}`)
      .filter((file) => isSource(file) && readFileSync(path.join(root, file), 'utf8').split('\n', 1)[0]?.trimEnd() === PURE_MARK),
  ).sort();
}
