// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Writes THIRD-PARTY-NOTICES.md: every package an installed factory runs with, and its licence,
// read from package-lock.json. Packages used only to build and test are left out.
//
//   node scripts/third-party-notices.mjs           writes the file
//   node scripts/third-party-notices.mjs --check   fails when the file is not what would be written
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, 'THIRD-PARTY-NOTICES.md');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));

/** The licences that ask for nothing but that their notice is kept. Anything else is listed apart, to be read. */
const PERMISSIVE = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0', 'MIT-0', 'Unlicense']);

/**
 * The licence the project has elected for a package offered under a choice of licences, by name.
 * It is applied only when the package's own expression offers it, so a package that changes its
 * terms is listed as it now states them; the file shows both the expression and the choice.
 */
const ELECTED = {
  // "(BSD-3-Clause OR GPL-2.0)", a dependency of @anthropic-ai/sandbox-runtime. Taken under BSD-3-Clause;
  // the owner approved it on 2026-11-26 (story 106).
  'node-forge': 'BSD-3-Clause',
};

/** The licences an SPDX expression offers a choice between: `(A OR B)` gives A and B, anything else only itself. */
const alternatives = (expression) => {
  const inner = expression.replace(/^\((.*)\)$/, '$1');
  return /\sOR\s/.test(inner) && !/[()]|\sAND\s|\sWITH\s/.test(inner) ? inner.split(/\s+OR\s+/) : [expression];
};

/** The licence a package is used under: the elected one where the project has chosen one the package offers, otherwise its own. */
const licenseOf = (name, stated) => {
  const elected = ELECTED[name];
  return elected && alternatives(stated).includes(elected) ? { license: elected, stated } : { license: stated, stated: null };
};

const packages = Object.entries(lock.packages)
  // A path under node_modules is an installed package; `link` is one of this repo's own workspaces.
  .filter(([location, entry]) => location.includes('node_modules/') && !entry.link && !entry.dev && !entry.devOptional)
  .map(([location, entry]) => {
    const name = location.slice(location.lastIndexOf('node_modules/') + 'node_modules/'.length);
    return { name, version: entry.version, ...licenseOf(name, entry.license ?? 'not stated') };
  })
  .sort((one, other) => one.name.localeCompare(other.name, 'en') || one.version.localeCompare(other.version, 'en'));
// The same package at the same version can be installed in more than one place.
const listed = packages.filter((entry, at) => at === 0 || entry.name !== packages[at - 1].name || entry.version !== packages[at - 1].version);

const row = (entry) => `| ${entry.name} | ${entry.version} | ${entry.stated ? `${entry.license}, elected from ${entry.stated}` : entry.license} |`;
const electedEntries = listed.filter((entry) => entry.stated);
const table = (entries) => ['| Package | Version | Licence |', '|---|---|---|', ...entries.map(row)].join('\n');
const other = listed.filter((entry) => !PERMISSIVE.has(entry.license));
const counts = new Map();
for (const entry of listed) {
  counts.set(entry.license, (counts.get(entry.license) ?? 0) + 1);
}

const text = `# Third-party notices

Sigil Factory is licensed under the Apache License 2.0 (see [LICENSE](LICENSE)). An installed
factory also runs with the packages below, each under its own licence. The install scripts
download them from the npm registry; the full text of each licence is in the package's own
folder under \`node_modules\` once installed.

This file is written by \`npm run notices\` from \`package-lock.json\`. Do not edit it by hand.
Packages used only to build and test the factory are not listed.

## Packages that are not under a common permissive licence

${
  other.length === 0
    ? 'None.'
    : `${table(other)}

The Claude Agent SDK (\`@anthropic-ai/claude-agent-sdk\` and its per-platform packages) is not
open source. Anthropic provides it under its own terms, which govern its use; this
project's licence gives no rights to it. Anyone who runs the factory needs their own
agreement with Anthropic and their own credential.`
}

## Packages offered under a choice of licences

${
  electedEntries.length === 0
    ? 'None.'
    : `${['| Package | Version | Offered under | Used under |', '|---|---|---|---|', ...electedEntries.map((entry) => `| ${entry.name} | ${entry.version} | ${entry.stated} | ${entry.license} |`)].join('\n')}

Each is used under the licence named here, which the project has chosen from those the
package offers (\`ELECTED\` in \`scripts/third-party-notices.mjs\`).`
}

## By licence

${['| Licence | Packages |', '|---|---|', ...[...counts].sort((one, other) => other[1] - one[1] || one[0].localeCompare(other[0], 'en')).map(([license, count]) => `| ${license} | ${count} |`)].join('\n')}

## Every package

${table(listed)}
`;

const sameLines = (one, other) => one.replace(/\r\n/g, '\n') === other.replace(/\r\n/g, '\n');
if (process.argv.includes('--check')) {
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  if (!sameLines(current, text)) {
    console.error('THIRD-PARTY-NOTICES.md does not match package-lock.json. Run `npm run notices` and commit the file.');
    process.exit(1);
  }
} else {
  fs.writeFileSync(target, text);
  console.log(`THIRD-PARTY-NOTICES.md: ${listed.length} packages, ${other.length} not under a common permissive licence`);
}
