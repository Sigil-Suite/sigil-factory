// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Makes the GitHub wiki from the guides in docs/, or checks that it can be made. What goes into
// it, and how links are pointed, is in apps/server/src/wiki/wiki.ts. Run with tsx, which reads
// the TypeScript source. It never commits or pushes: a person reads what it wrote and pushes by
// hand (docs/publishing.md says how and when).
//
//   npm run wiki -- --out <folder>    writes the wiki into a new, empty folder or into a clone of
//                                     the wiki, replacing everything but .git, and stages it there
//   tsx scripts/wiki.mjs --check      fails when a guide links to something that is not there, a
//                                     screenshot is shown by no guide, or a guide is left out
//
// Options for --out:
//   --deny <file>   the deny list, or SIGIL_FACTORY_DENY_LIST; required. The pages are scanned
//                   with it, as the public snapshot is (scripts/private-scan.mjs), and nothing is
//                   written when anything is found.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWiki } from '../apps/server/src/wiki/wiki.ts';
import { readDenyList, scanText } from './private-scan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(args, cwd = root) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout;
}

function fail(lines) {
  console.error(lines.join('\n'));
  process.exit(1);
}

const argv = process.argv.slice(2);
const option = (name) => {
  const at = argv.indexOf(name);
  return at < 0 ? undefined : argv[at + 1];
};
const check = argv.includes('--check');
const out = option('--out');
if (check === Boolean(out)) {
  fail(['wiki: give --check, or --out <folder>.']);
}

// Every file a guide may link to: what git has, and what is new and not ignored, such as a screenshot not yet committed.
const files = new Set(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter((file) => file && fs.existsSync(path.join(root, file))));
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const guides = Object.fromEntries([...files].filter((file) => file === 'README.md' || (file.startsWith('docs/') && file.endsWith('.md'))).map((file) => [file, read(file)]));
const wiki = buildWiki({ guides, files, commit: git(['rev-parse', 'HEAD']).trim() });

if (wiki.problems.length > 0) {
  fail(['The wiki cannot be made from docs/:', ...wiki.problems.map((problem) => `  ${problem}`)]);
}
if (check) {
  process.exit(0);
}

const deny = option('--deny') ?? process.env.SIGIL_FACTORY_DENY_LIST;
if (!deny || !fs.existsSync(deny)) {
  fail([`wiki: give the deny list with --deny <file> or SIGIL_FACTORY_DENY_LIST${deny ? `; there is none at ${deny}` : ''}. See docs/publishing.md.`]);
}
const terms = readDenyList(fs.readFileSync(deny, 'utf8'));
const finds = Object.entries(wiki.pages).flatMap(([name, text]) => scanText(text, terms).map(({ line, what }) => `  ${name}:${line}: ${what}`));
if (finds.length > 0) {
  fail([`wiki: the pages hold ${finds.length} things the private scan does not allow, and nothing was written:`, ...finds]);
}

const folder = path.resolve(out);
const clone = fs.existsSync(path.join(folder, '.git'));
if (fs.existsSync(folder) && !clone && fs.readdirSync(folder).length > 0) {
  fail([`wiki: ${folder} is neither empty nor a clone of the wiki.`]);
}
fs.mkdirSync(folder, { recursive: true });
// The wiki holds only what is made here, so a page that is gone from docs/ goes from it too.
for (const entry of fs.readdirSync(folder)) {
  if (entry !== '.git') {
    fs.rmSync(path.join(folder, entry), { recursive: true, force: true });
  }
}
for (const [name, text] of Object.entries(wiki.pages)) {
  fs.writeFileSync(path.join(folder, name), text);
}
fs.mkdirSync(path.join(folder, 'images'));
for (const image of wiki.images) {
  fs.copyFileSync(path.join(root, image), path.join(folder, 'images', path.basename(image)));
}
if (clone) {
  git(['add', '--all'], folder);
}
console.log(`wiki: ${Object.keys(wiki.pages).length} pages and ${wiki.images.length} screenshots written to ${folder}, with nothing found against ${terms.length} deny list terms${clone ? ', and staged' : ''}.`);
