// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Writes THIRD-PARTY-NOTICES.md: every package an installed factory runs with, and its licence,
// read from package-lock.json, and the system tools the Linux install script adds (`SYSTEM_TOOLS`).
// Packages used only to build and test are left out.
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

/**
 * The system tools `deploy/install.sh` installs on Debian and Ubuntu from the release's own
 * packages, at the release's version, for the agents to run as commands. None is an npm package,
 * linked into the factory or carried in its install package. Each licence is as the package's
 * copyright file states it; one that is not a common permissive licence is listed in the first
 * table too, with `note`.
 */
const SYSTEM_TOOLS = [
  // GPL-2.0, approved by the owner on 8 December 2026 (story 730): a separate program, run as a command.
  { name: 'poppler-utils', gives: 'pdftotext and pdfinfo, which read a PDF reference file', license: 'GPL-2.0', note: 'installed as a separate system tool, run as a command, not linked' },
  { name: 'qpdf', gives: 'qpdf, which mends, splits and decrypts a PDF', license: 'Apache-2.0' },
  { name: 'python3-pypdf', gives: 'pypdf, which reads a PDF from python3 where pdftotext gives no text', license: 'BSD-3-Clause' },
  // The shared libraries headless Chromium loads (bug 642), for a browser a repo's own checks download and run. The factory loads none of them.
  // Not common permissive licences: to be confirmed by the owner in the pull request of 1.1.1.
  ...[
    { name: 'libasound2, libatk1.0-0, libatk-bridge2.0-0, libatspi2.0-0, libglib2.0-0, libpango-1.0-0', license: 'LGPL-2.1', renamed: true },
    { name: 'libcairo2', license: '(LGPL-2.1 OR MPL-1.1)' },
    { name: 'libnss3, libnspr4', license: 'MPL-2.0' },
    { name: 'libdbus-1-3', license: '(AFL-2.1 OR GPL-2.0)' },
  ].map(({ renamed, ...library }) => ({
    ...library,
    gives: `shared libraries a headless browser of a repo's checks loads${renamed ? ' (the "t64" names of the first five where the release renamed them)' : ''}`,
    note: "a system library loaded by a browser a repo's checks run, not by the factory",
  })),
  { name: 'libcups2', gives: "a shared library a headless browser of a repo's checks loads (libcups2t64 where the release renamed it)", license: 'Apache-2.0' },
  {
    name: 'libdrm2, libgbm1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2',
    gives: "shared libraries a headless browser of a repo's checks loads",
    license: 'MIT',
  },
];
const otherTools = SYSTEM_TOOLS.filter((tool) => !PERMISSIVE.has(tool.license));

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
folder under \`node_modules\` once installed. On Debian and Ubuntu its agents also run the
[system tools](#system-tools) the install script adds from the release's own packages.

This file is written by \`npm run notices\` from \`package-lock.json\` and the list of system
tools in \`scripts/third-party-notices.mjs\`. Do not edit it by hand. Packages used only to
build and test the factory are not listed.

## Packages that are not under a common permissive licence

${
  other.length + otherTools.length === 0
    ? 'None.'
    : `${[table(other), ...otherTools.map((tool) => `| ${tool.name} (system tool) | the release's | ${tool.license}: ${tool.note} |`)].join('\n')}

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

## System tools

\`deploy/install.sh\` installs these on Debian and Ubuntu with apt, at the version the release
has, and adds them on an upgrade too. The agents run them as commands; none is linked into the
factory or carried in its install package, and the other install scripts do not install them.
The licence of each is in \`/usr/share/doc/<package>/copyright\` once installed.

${['| Package | Gives | Licence |', '|---|---|---|', ...SYSTEM_TOOLS.map((tool) => `| ${tool.name} | ${tool.gives} | ${tool.note ? `${tool.license}: ${tool.note}` : tool.license} |`)].join('\n')}

## By licence

${['| Licence | Packages |', '|---|---|', ...[...counts].sort((one, other) => other[1] - one[1] || one[0].localeCompare(other[0], 'en')).map(([license, count]) => `| ${license} | ${count} |`)].join('\n')}

## Every package

${table(listed)}
`;

const sameLines = (one, other) => one.replace(/\r\n/g, '\n') === other.replace(/\r\n/g, '\n');
if (process.argv.includes('--check')) {
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  if (!sameLines(current, text)) {
    console.error('THIRD-PARTY-NOTICES.md does not match package-lock.json and the system tools. Run `npm run notices` and commit the file.');
    process.exit(1);
  }
} else {
  fs.writeFileSync(target, text);
  console.log(`THIRD-PARTY-NOTICES.md: ${listed.length} packages, ${other.length} not under a common permissive licence`);
}
