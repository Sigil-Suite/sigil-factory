// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Assembles the install folder: what an installed factory runs, and nothing that only builds or
// tests it. The three installers copy this folder and nothing else, and the pipeline publishes it.
//
//   node scripts/package.mjs --out <folder>            from this checkout, once `npm run build` has run
//   node scripts/package.mjs --build --out <folder>    builds first, in a temporary copy of the
//                                                      checkout less what git ignores; the checkout is left as it is
//
// The folder holds the built server, shared package and dashboard, the files the server reads at
// run time (the stage prompts and the migrations), the deploy files the installers and the
// services use, the documentation, the licence and the notices, and the server's packages,
// installed with `npm ci --omit=dev`. It is for the platform it was made on: some of those
// packages carry programs built for one operating system and processor.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** What is copied from the built checkout, from its root. A folder is copied whole, less what LEFT_OUT matches. */
export const INCLUDED = [
  // npm ci reads the root manifest and the lock, and the manifest of every workspace the lock names.
  'package.json',
  'package-lock.json',
  'packages/shared/package.json',
  'apps/server/package.json',
  'apps/web/package.json',
  'tools/migrations/package.json',
  // The built code.
  'packages/shared/dist',
  'apps/server/dist',
  'apps/web/dist',
  // What the server reads at run time: stages/prompts.ts and db/client.ts find these beside dist.
  'apps/server/prompts',
  'apps/server/drizzle',
  // The fixture the reference suite seeds its repo with and compares it to (reference/fixture.ts). Its cases are code, in dist.
  'apps/server/reference',
  // The service definitions, the admin command and the settings example, which the installers
  // copy from the installed folder, and the scripts the services run from it.
  'deploy',
  // The playbooks, which the systemd unit names as its documentation.
  'docs',
  'README.md',
  'SECURITY.md',
  'LICENSE',
  'NOTICE',
  'THIRD-PARTY-NOTICES.md',
];

/** What is left out of the included folders, by its path from the root: test code, type declarations, build leftovers. */
export const LEFT_OUT = [
  /\.tsbuildinfo$/,
  /\.d\.ts(\.map)?$/,
  /^(apps\/server|packages\/shared)\/dist\/.*\.js\.map$/,
  // The live checks are a developer's tool, run from a checkout; test helpers are imported by tests only.
  /^apps\/server\/dist\/live($|\/)/,
  // What writes and checks the work item skill, which is in skills/ and is not copied either: an installed factory does not use it.
  /^apps\/server\/dist\/skill($|\/)/,
  // What makes the GitHub wiki from docs/, which is published from a checkout.
  /^apps\/server\/dist\/wiki($|\/)/,
  /^apps\/server\/dist\/(.*\/)?testing\.js$/,
  /^apps\/server\/dist\/orchestrator\/fakes\.js$/,
  // What `npm ci` in the fixture would install, should someone have tried it in the checkout.
  /^apps\/server\/reference\/fixture\/node_modules($|\/)/,
];

/** The workspaces whose packages are installed: the server and what it imports. */
const RUNTIME_WORKSPACES = ['@sigil-factory/shared', '@sigil-factory/server'];
/** The workspaces `npm run build` needs, with the dashboard. */
const BUILD_WORKSPACES = [...RUNTIME_WORKSPACES, '@sigil-factory/web'];

/** Manifests npm ci needs and the installed factory does not: the dashboard is bundled, and the migrations tool is not installed. */
const MANIFESTS_ONLY_FOR_NPM = ['apps/web/package.json', 'tools/migrations/package.json'];

/** Packages that only build or test the factory. The folder must hold none of them. */
export const DEV_TOOLS = ['vitest', '@vitest', 'playwright', 'playwright-core', '@playwright', 'eslint', '@eslint', 'typescript', 'typescript-eslint', '@typescript-eslint', 'drizzle-kit', 'vite', '@vitejs', 'tsx', 'esbuild', '@esbuild', 'jsdom', '@testing-library'];

/** Files that must be in a built checkout. */
const BUILT = ['packages/shared/dist/index.js', 'apps/server/dist/index.js', 'apps/server/dist/cli.js', 'apps/web/dist/index.html'];

/** The file that marks a folder as a package, and says what it was made from and for. */
export const PACKAGE_INFO = 'sigil-factory-package.json';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const posix = (file) => file.split(path.sep).join('/');

/** A reason the package cannot be made, said to the person who ran this. */
class PackageError extends Error {}

function fail(message) {
  throw new PackageError(message);
}

/** Runs npm with the node that runs this script, so that a Windows machine needs no shell to find npm.cmd. */
function npm(args, cwd) {
  const candidates = [process.env.npm_execpath, path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), path.join(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')];
  const cli = candidates.find((file) => file && file.endsWith('.js') && existsSync(file));
  // What `npm run` sets for the checkout it was started in must not steer an install somewhere else.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_(package_|config_(local_prefix|workspace|workspaces|include_workspace_root)$)/i.test(name)));
  console.log(`\n> npm ${args.join(' ')}   (in ${cwd})`);
  const result = cli ? spawnSync(process.execPath, [cli, ...args], { cwd, env, stdio: 'inherit' }) : spawnSync('npm', args, { cwd, env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    fail(`npm ${args.join(' ')} failed${result.error ? `: ${result.error.message}` : ` with exit code ${result.status}`}.`);
  }
}

/** Runs git in the checkout, read only. Root running an installer is not the checkout's owner, so git is told the folder is safe. */
function git(args) {
  const result = spawnSync('git', ['-c', `safe.directory=${posix(root)}`, '-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : null;
}

/** Copies one included path from `from` to `to`, leaving out what LEFT_OUT matches. */
function copyIncluded(from, to, included) {
  const source = path.join(from, included);
  if (!existsSync(source)) {
    fail(`${included} is missing from ${from}.`);
  }
  cpSync(source, path.join(to, included), {
    recursive: true,
    filter: (file) => {
      const relative = posix(path.relative(from, file));
      return !LEFT_OUT.some((pattern) => pattern.test(relative));
    },
  });
}

/** The size in bytes and the number of files under a folder, links not followed. */
function measure(folder) {
  let bytes = 0;
  let files = 0;
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      files += 1;
      bytes += lstatSync(path.join(entry.parentPath, entry.name)).size;
    }
  }
  return { bytes, files };
}

/** Every folder in the package named for a dev tool: node_modules/<name>, at any depth. */
function devToolsIn(folder) {
  const found = [];
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory() && path.basename(entry.parentPath) === 'node_modules' && DEV_TOOLS.includes(entry.name)) {
      found.push(posix(path.relative(folder, path.join(entry.parentPath, entry.name))));
    }
  }
  return found;
}

/** Puts the folder together from a built tree. */
function assemble(built, out, commit) {
  const missing = BUILT.filter((file) => !existsSync(path.join(built, file)));
  if (missing.length > 0) {
    fail(`the checkout has not been built: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing. Run npm run build first, or pass --build.`);
  }
  mkdirSync(out, { recursive: true });
  for (const included of INCLUDED) {
    copyIncluded(built, out, included);
  }

  npm(['ci', '--omit=dev', '--no-audit', '--no-fund', '--prefer-offline', ...RUNTIME_WORKSPACES.flatMap((name) => ['--workspace', name]), '--include-workspace-root'], out);

  // npm links each workspace into node_modules. The shared package becomes a folder of its own,
  // so that the package holds no link that a copy could break; the other links go.
  const scope = path.join(out, 'node_modules', '@sigil-factory');
  for (const name of existsSync(scope) ? readdirSync(scope) : []) {
    rmSync(path.join(scope, name), { recursive: true, force: true });
  }
  mkdirSync(scope, { recursive: true });
  renameSync(path.join(out, 'packages', 'shared'), path.join(scope, 'shared'));
  rmSync(path.join(out, 'packages'), { recursive: true, force: true });
  for (const manifest of MANIFESTS_ONLY_FOR_NPM) {
    rmSync(path.join(out, manifest));
  }
  rmSync(path.join(out, 'tools'), { recursive: true, force: true });

  const tools = devToolsIn(out);
  if (tools.length > 0) {
    fail(`the package holds packages that only build or test the factory: ${tools.join(', ')}. Make them devDependencies.`);
  }

  const manifest = JSON.parse(readFileSync(path.join(built, 'package.json'), 'utf8'));
  const info = { name: manifest.name, version: manifest.version, commit, builtAt: new Date().toISOString(), platform: process.platform, arch: process.arch, node: process.versions.node };
  writeFileSync(path.join(out, PACKAGE_INFO), `${JSON.stringify(info, null, 2)}\n`);
  return info;
}

/** A temporary copy of the checkout's files, less what git ignores, installed and built. */
function buildCopy() {
  const listed = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (listed === null) {
    fail(`${root} is not a git checkout that git can read, so which of its files to build from is not known. Build there (npm ci, npm run build) and run this without --build.`);
  }
  const copy = mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-build-'));
  console.log(`Copying the checkout's files, less what git ignores, to ${copy}`);
  for (const file of listed.split('\0').filter(Boolean)) {
    const source = path.join(root, file);
    // A tracked file deleted in the working tree is not copied.
    if (existsSync(source)) {
      cpSync(source, path.join(copy, file));
    }
  }
  // What the build needs: not the migrations tool, which only writes new migrations.
  npm(['ci', '--no-audit', '--no-fund', '--prefer-offline', ...BUILD_WORKSPACES.flatMap((name) => ['--workspace', name]), '--include-workspace-root'], copy);
  npm(['run', 'build'], copy);
  return copy;
}

function main(args) {
  const usage = 'Usage: node scripts/package.mjs [--build] --out <folder>';
  const at = args.indexOf('--out');
  const build = args.includes('--build');
  const known = args.filter((arg, index) => arg === '--build' || index === at || index === at + 1).length === args.length;
  if (at < 0 || !args[at + 1] || !known) {
    fail(usage);
  }
  const out = path.resolve(args[at + 1]);
  const inside = path.relative(root, out);
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) {
    fail(`give a folder outside the checkout (${out} is inside ${root}), so that lint and the tests never read the package.`);
  }
  if (existsSync(out) && readdirSync(out).length > 0) {
    if (!existsSync(path.join(out, PACKAGE_INFO))) {
      fail(`${out} is not empty and is not an earlier package; give a new or empty folder.`);
    }
    rmSync(out, { recursive: true, force: true });
  }

  const commit = git(['rev-parse', 'HEAD'])?.trim() ?? null;
  const built = build ? buildCopy() : root;
  try {
    const info = assemble(built, out, commit);
    const { bytes, files } = measure(out);
    console.log(`\nPackaged Sigil Factory ${info.version}${commit ? ` (${commit.slice(0, 7)})` : ''} for ${info.platform}-${info.arch} in ${out}`);
    console.log(`${files} files, ${(bytes / 1024 / 1024).toFixed(1)} MB: ${readdirSync(out).sort().join(', ')}`);
  } finally {
    if (built !== root) {
      rmSync(built, { recursive: true, force: true });
    }
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof PackageError)) {
    throw error;
  }
  console.error(`package: ${error.message}`);
  process.exitCode = 1;
}
