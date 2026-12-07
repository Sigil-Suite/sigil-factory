// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Writes the list of the simple settings in docs/settings.md from the registry in
// packages/shared/src/settings-registry.ts. Run with tsx, which reads the TypeScript source.
//
//   npm run settings:docs                          writes the list
//   tsx scripts/settings-reference.mjs --check     fails when the list is not what would be written
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { settingsReference, withReference } from '../packages/shared/src/settings-reference.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, 'docs', 'settings.md');

const current = fs.readFileSync(target, 'utf8');
const written = withReference(current.replace(/\r\n/g, '\n'), settingsReference());
if (written === null) {
  console.error('docs/settings.md has lost the marks the list of settings is written between. Put back <!-- settings-reference:start --> and <!-- settings-reference:end -->.');
  process.exit(1);
}

if (process.argv.includes('--check')) {
  if (current.replace(/\r\n/g, '\n') !== written) {
    console.error('docs/settings.md does not match the settings registry. Run `npm run settings:docs` and commit the file.');
    process.exit(1);
  }
} else {
  fs.writeFileSync(target, written);
  console.log('docs/settings.md: the list of settings is written from the registry.');
}
