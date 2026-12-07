// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Makes the commit that publishes the Claude Code plugin to its marketplace, a small GitHub
// repository of its own (MARKETPLACE_REPOSITORY in apps/server/src/skill/plugin-check.ts), in a
// folder of its own, and scans it. It never pushes and never adds a remote: a person reads what
// it made and pushes by hand (docs/claude-plugin.md says how and when). Run with tsx, which
// reads the TypeScript source.
//
//   npm run publish:plugin -- --deny <deny list>                                  the first commit
//   npm run publish:plugin -- --deny <deny list> --onto <clone of the marketplace>   the next one
//
// Options:
//   --ref <commit>       what to publish from; main by default
//   --onto <folder>      a clone of the marketplace repository, already fetched. The new commit's
//                        parent is its HEAD. Without it the commit has no parent: the first one.
//   --author "<name> <<email>>"   who the commit is by; this checkout's git user by default. Use an
//                        address that may be public, such as a GitHub noreply address.
//   --out <folder>       where to make it: a new, empty folder; one under the system's temporary
//                        folder by default
//   --deny <file>        the deny list, or SIGIL_FACTORY_DENY_LIST; required (see scripts/private-scan.mjs)
//
// The commit holds the plugin's folder (skills/ of the commit published from) as
// plugins/sigil-factory, the factory's LICENSE and NOTICE, and the marketplace's manifest and
// README, which marketplaceFiles writes. The files are as git stores them in the factory.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPluginManifest, marketplaceFiles, PLUGIN_FOLDER, PLUGIN_IN_MARKETPLACE, PLUGIN_MANIFEST } from '../apps/server/src/skill/plugin-check.ts';
import { CREDENTIAL_PATTERNS, readDenyList, scanFolder, scanText } from './private-scan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(args, options = {}) {
  const result = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.error?.message || '').toString().trim()}`);
  return result.stdout;
}

/** A file of the commit published from, as the bytes git stores. */
const show = (source, file) => git(['show', `${source}:${file}`], { cwd: root, encoding: 'buffer' });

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

function write(out, file, bytes) {
  const target = path.join(out, ...file.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

function main(argv) {
  const options = parseArguments(argv);
  if (!options.deny || !fs.existsSync(options.deny)) throw new Error('give the deny list with --deny <file> or SIGIL_FACTORY_DENY_LIST. It is kept outside the repo; see docs/publishing.md.');
  const terms = readDenyList(fs.readFileSync(options.deny, 'utf8'));
  const by = author(options.author);
  const source = git(['rev-parse', '--verify', `${options.ref}^{commit}`], { cwd: root }).trim();
  const short = source.slice(0, 7);

  // The plugin as the commit has it, held to the same rules as in lint.
  const version = JSON.parse(show(source, 'package.json').toString('utf8')).version;
  const manifest = show(source, PLUGIN_MANIFEST).toString('utf8');
  const problems = checkPluginManifest(version, manifest);
  if (problems.length > 0) throw new Error(`the plugin in ${short} breaks the rules its manifest is held to:\n  ${problems.join('\n  ')}`);

  const out = path.resolve(options.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-plugin-')));
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Error(`${out} is not empty`);
  if (options.onto) {
    git(['clone', '--quiet', '--no-hardlinks', path.resolve(options.onto), out]);
    // The clone's origin is the folder it was made from. The new commit is not to be pushed there, nor anywhere by this script.
    git(['remote', 'remove', 'origin'], { cwd: out });
    git(['rm', '-r', '-q', '--ignore-unmatch', '.'], { cwd: out });
  } else {
    git(['init', '--quiet', '--initial-branch=main', out]);
  }
  git(['config', 'core.autocrlf', 'false'], { cwd: out });

  const pluginFiles = git(['ls-tree', '-r', '--name-only', source, '--', `${PLUGIN_FOLDER}/`], { cwd: root }).split('\n').filter(Boolean);
  for (const file of pluginFiles) {
    write(out, `${PLUGIN_IN_MARKETPLACE}/${file.slice(PLUGIN_FOLDER.length + 1)}`, show(source, file));
  }
  for (const file of ['LICENSE', 'NOTICE']) write(out, file, show(source, file));
  for (const [file, text] of Object.entries(marketplaceFiles(manifest))) write(out, file, text);
  git(['add', '--all'], { cwd: out });
  if (options.onto && git(['write-tree'], { cwd: out }).trim() === git(['rev-parse', 'HEAD^{tree}'], { cwd: out }).trim()) {
    console.log(`publish-plugin: the marketplace already has the plugin as ${short} has it; nothing to publish.`);
    return 0;
  }

  const text = `Sigil Factory plugin ${version}, from ${short} of main\n\nSource-Commit: ${source}\n`;
  const finds = [
    ...scanFolder(out, terms),
    ...scanText(`${by.name} <${by.email}>`, terms).map(({ what }) => `the commit's author: ${what} (give --author)`),
  ];
  if (finds.length > 0) {
    for (const find of finds) console.log(find);
    console.log(`publish-plugin: ${finds.length} found in ${out}, which is left uncommitted. Take each out of main (or give --author) and make it again.`);
    return 1;
  }

  const messageFile = path.join(out, '.git', 'PLUGIN_COMMIT_MESSAGE');
  fs.writeFileSync(messageFile, text);
  execFileSync('git', ['-c', 'core.autocrlf=false', '-c', `user.name=${by.name}`, '-c', `user.email=${by.email}`, 'commit', '--quiet', '--file', messageFile], { cwd: out, stdio: 'inherit' });
  const made = git(['rev-parse', 'HEAD'], { cwd: out }).trim();
  const files = git(['ls-files'], { cwd: out }).split('\n').filter(Boolean).length;

  console.log(`publish-plugin: ${out}`);
  console.log(`  commit ${made}, ${options.onto ? `on top of the marketplace's ${git(['rev-parse', 'HEAD~1'], { cwd: out }).trim().slice(0, 7)}` : 'with no parent'}, by ${by.name} <${by.email}>`);
  console.log(`  the plugin ${version}, ${files} files from ${short} (${options.ref}); nothing found against ${terms.length} deny list terms and ${CREDENTIAL_PATTERNS.length} credential patterns.`);
  console.log('Nothing was pushed. Read the commit, then, only with the owner\'s go-ahead, push it by hand:');
  console.log(`  git -C "${out}" push <the marketplace repository's URL> main`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`publish-plugin: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
