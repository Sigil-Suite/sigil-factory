// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Makes the commit that publishes main to the public mirror, in a folder of its own, and scans
// it. It never pushes and never adds a remote: a person reads what it made and pushes by hand
// (docs/publishing.md says how and when).
//
//   node scripts/public-snapshot.mjs --deny <deny list>                         the first public commit
//   node scripts/public-snapshot.mjs --deny <deny list> --onto <public clone>   the next one, on top of the mirror
//
// Options:
//   --ref <commit>       what to publish; main by default
//   --onto <folder>      a clone of the public repo, already fetched. The new commit's parent is its
//                        HEAD, and the commit lists what changed since the commit named in that
//                        HEAD's Source-Commit line. Without it the commit has no parent: the first one.
//   --author "<name> <<email>>"   who the commit is by; this checkout's git user by default. Use an
//                        address that may be public, such as a GitHub noreply address.
//   --out <folder>       where to make it: a new, empty folder; one under the system's temporary
//                        folder by default
//   --deny <file>        the deny list, or SIGIL_FACTORY_DENY_LIST; required (see scripts/private-scan.mjs)
//
// The tree is the commit's tree exactly as git stores it, so its line endings are the same on
// every machine. Nothing untracked, ignored or built is in it.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CREDENTIAL_PATTERNS, readDenyList, scanFolder, scanText } from './private-scan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(args, options = {}) {
  const result = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout;
}

function parseArguments(argv) {
  const options = { ref: 'main', deny: process.env.SIGIL_FACTORY_DENY_LIST || undefined };
  const names = { '--ref': 'ref', '--onto': 'onto', '--author': 'author', '--out': 'out', '--deny': 'deny' };
  for (let i = 0; i < argv.length; i++) {
    const name = names[argv[i]];
    if (!name || argv[i + 1] === undefined) throw new Error(`unknown option or missing value: ${argv[i]}`);
    options[name] = argv[++i];
  }
  return options;
}

function author(given) {
  if (given) {
    const parsed = /^(.+?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(given.trim());
    if (!parsed) throw new Error(`--author takes "Name <email>", not ${JSON.stringify(given)}`);
    return { name: parsed[1], email: parsed[2] };
  }
  const read = (key) => spawnSync('git', ['config', key], { cwd: root, encoding: 'utf8' }).stdout.trim();
  const name = read('user.name');
  const email = read('user.email');
  if (!name || !email) throw new Error('give --author "Name <email>": this checkout has no git user.name and user.email');
  return { name, email };
}

/** What the previous public commit was made from, by its Source-Commit line. */
const sourceOf = (message) => /^Source-Commit: ([0-9a-f]{40})$/m.exec(message)?.[1];

/**
 * The commit's message. A later commit lists the subjects since the last one, and credits each
 * other author with a Co-authored-by line, unless the deny list matches them (a private address):
 * those are named in `uncredited` for a person to credit by hand. Tools are not authors to credit:
 * the factory's service identity (no mail address) and AI assistants are left out.
 */
const isTool = (name, email) => !email.includes('@') || /@anthropic\.com$/i.test(email) || /^claude\b/i.test(name);

function message(source, previous, by, terms, uncredited) {
  const short = source.slice(0, 7);
  if (!previous) return `Sigil Factory, from ${short} of main\n\nSource-Commit: ${source}\n`;
  const known = spawnSync('git', ['merge-base', '--is-ancestor', previous, source], { cwd: root }).status === 0;
  const lines = [`Sigil Factory, from ${short} of main`, ''];
  if (known) {
    const log = git(['log', '--no-merges', '--reverse', '--format=%s%x09%an%x09%ae', `${previous}..${source}`], { cwd: root }).split('\n').filter(Boolean);
    lines.push(`What changed since ${previous.slice(0, 7)}:`, '', ...log.map((line) => `- ${line.split('\t')[0]}`), '');
    const others = new Map();
    for (const line of log) {
      const [, name, email] = line.split('\t');
      if (name === by.name || email === by.email || isTool(name, email)) continue;
      if (scanText(`${name} <${email}>`, terms).length > 0) uncredited.add(name);
      else others.set(email, name);
    }
    lines.push(...[...others].map(([email, name]) => `Co-authored-by: ${name} <${email}>`));
  } else {
    lines.push(`The last public commit was made from ${previous.slice(0, 7)}, which is not in this checkout's history of ${short}.`, '');
  }
  lines.push(`Source-Commit: ${source}`);
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const options = parseArguments(argv);
  if (!options.deny || !fs.existsSync(options.deny)) throw new Error('give the deny list with --deny <file> or SIGIL_FACTORY_DENY_LIST. It is kept outside the repo; see docs/publishing.md.');
  const terms = readDenyList(fs.readFileSync(options.deny, 'utf8'));
  const by = author(options.author);
  const source = git(['rev-parse', '--verify', `${options.ref}^{commit}`], { cwd: root }).trim();

  const out = path.resolve(options.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-public-')));
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Error(`${out} is not empty`);
  let previous;
  if (options.onto) {
    git(['clone', '--quiet', '--no-hardlinks', path.resolve(options.onto), out]);
    previous = sourceOf(git(['log', '-1', '--format=%B'], { cwd: out }));
    // The clone's origin is the folder it was made from. The new commit is not to be pushed there, nor anywhere by this script.
    git(['remote', 'remove', 'origin'], { cwd: out });
    git(['rm', '-r', '-q', '--ignore-unmatch', '.'], { cwd: out });
  } else {
    git(['init', '--quiet', '--initial-branch=main', out]);
  }
  git(['config', 'core.autocrlf', 'false'], { cwd: out });

  // The commit's tree, written through an index of its own so this checkout's index is not touched.
  const index = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-index-')), 'index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  git(['read-tree', source], { cwd: root, env });
  git(['checkout-index', '--all', `--prefix=${out.split(path.sep).join('/')}/`], { cwd: root, env });
  fs.rmSync(path.dirname(index), { recursive: true, force: true });
  git(['add', '--all'], { cwd: out });
  // A file system without the executable bit (Windows) loses it: give it back from the commit.
  const executable = git(['ls-tree', '-r', '-z', source], { cwd: root }).split('\0').filter((entry) => entry.startsWith('100755 ')).map((entry) => entry.split('\t')[1]);
  if (executable.length > 0) git(['update-index', '--chmod=+x', '--', ...executable], { cwd: out });
  // The same tree, object for object, or nothing is made.
  const tree = git(['write-tree'], { cwd: out }).trim();
  const expected = git(['rev-parse', `${source}^{tree}`], { cwd: root }).trim();
  if (tree !== expected) throw new Error(`the tree made in ${out} (${tree}) is not the tree of ${source.slice(0, 7)} (${expected})`);
  if (options.onto && git(['rev-parse', 'HEAD^{tree}'], { cwd: out }).trim() === tree) {
    console.log(`public-snapshot: the mirror already has the tree of ${source.slice(0, 7)}; nothing to publish.`);
    return 0;
  }

  const uncredited = new Set();
  const text = message(source, previous, by, terms, uncredited);
  const finds = [
    ...scanFolder(out, terms),
    ...scanText(text, terms).map(({ line, what }) => `the commit message:${line}: ${what}`),
    ...scanText(`${by.name} <${by.email}>`, terms).map(({ what }) => `the commit's author: ${what} (give --author)`),
  ];
  if (finds.length > 0) {
    for (const find of finds) console.log(find);
    console.log(`public-snapshot: ${finds.length} found in ${out}, which is left uncommitted. Take each out of main (or give --author) and make it again.`);
    return 1;
  }

  const messageFile = path.join(out, '.git', 'PUBLIC_COMMIT_MESSAGE');
  fs.writeFileSync(messageFile, text);
  execFileSync('git', ['-c', 'core.autocrlf=false', '-c', `user.name=${by.name}`, '-c', `user.email=${by.email}`, 'commit', '--quiet', '--file', messageFile], { cwd: out, stdio: 'inherit' });
  const made = git(['rev-parse', 'HEAD'], { cwd: out }).trim();
  const files = git(['ls-files'], { cwd: out }).split('\n').filter(Boolean).length;

  console.log(`public-snapshot: ${out}`);
  console.log(`  commit ${made}, ${previous ? `on top of the mirror's ${git(['rev-parse', 'HEAD~1'], { cwd: out }).trim().slice(0, 7)}` : 'with no parent'}, by ${by.name} <${by.email}>`);
  console.log(`  ${files} files from ${source.slice(0, 7)} (${options.ref}); nothing found against ${terms.length} deny list terms and ${CREDENTIAL_PATTERNS.length} credential patterns.`);
  if (uncredited.size > 0) console.log(`  not credited, as the deny list matches their address: ${[...uncredited].join(', ')}. Credit them by hand if they are not you.`);
  console.log('Nothing was pushed. Read the commit, then, only with the owner\'s go-ahead, push it by hand:');
  console.log(`  git -C "${out}" push <the GitHub repository's URL> main${previous ? '' : '   (the first push, to an empty repository)'}`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`public-snapshot: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
