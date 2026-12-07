// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Checks a tree for what must not be published: the names on a deny list kept outside the
// repo, and anything shaped like a real credential. It reads every file git tracks in the
// folder (every file under it, less .git and node_modules, where the folder is not a git
// checkout), and each file's path, and names the file and line of each find. It prints the
// deny list's line number, not the term, and never prints what a credential pattern matched.
//
//   node scripts/private-scan.mjs --deny <deny list> [folder]
//   SIGIL_FACTORY_DENY_LIST=<deny list> npm run scan:private [-- folder]
//
// The folder defaults to the checkout this script is in. The deny list is required, so that a
// scan without one cannot pass by accident; it is never committed (see docs/publishing.md).
// One term a line; a line starting with # is a comment. A term matches as plain text, whatever
// its case. A line starting with re: is a regular expression instead, also matched whatever the
// case: re:\bsome[ _-]?name\b.
//
// Exit status: 0 when nothing is found, 1 when something is, 2 when the scan could not run.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Credentials by their real shape. A value that also says it is made up (see MADE_UP) is not one. */
export const CREDENTIAL_PATTERNS = [
  ['an Anthropic API key or Claude token', /sk-ant-[a-z0-9]{2,8}-[A-Za-z0-9_-]{40,}/g],
  ['a Slack token', /\bxox[abposr]-\d{8,}-\d{8,}-[0-9A-Za-z-]{20,}/g],
  ['a Slack app-level token', /\bxapp-\d-[A-Z0-9]{8,}-\d{8,}-[a-f0-9]{40,}/g],
  ['a Slack webhook address', /hooks\.slack\.com\/services\/T[A-Z0-9]{8,}\/B[A-Z0-9]{8,}\/[A-Za-z0-9]{20,}/g],
  ['a Teams workflow address with its signature', /[?&]sig=[A-Za-z0-9_%-]{40,}/g],
  ['a Teams incoming webhook address', /webhook\.office\.com\/webhookb2\/[0-9a-f-]{36}@[0-9a-f-]{36}\/IncomingWebhook\/[0-9a-f]{32}/g],
  ['an Azure DevOps personal access token', /(?<![A-Za-z0-9])[a-z2-7]{52}(?![A-Za-z0-9])|(?<![A-Za-z0-9])[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4}(?![A-Za-z0-9])/g],
  ['a Microsoft Entra client secret', /(?<![A-Za-z0-9_~.-])[A-Za-z0-9_~.-]{3}\dQ~[A-Za-z0-9_~.-]{31,34}(?![A-Za-z0-9_~.-])/g],
  ['a GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{60,}/g],
  ['an AWS access key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/=\s]{200,}/g],
  ['a signed token (JWT)', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}/g],
];

/**
 * A word or run a short random credential does not hold by chance, which the repo's test values
 * carry: "Abc8Q~test-secret-value_0123456789.WXYZ". Not applied to a match as long as a private
 * key, in which one of them could turn up.
 */
export const MADE_UP = /test|example|fake|dummy|placeholder|not-a-real|0123456789/i;
const madeUp = (value) => value.length < 120 && MADE_UP.test(value);

/** The deny list's terms, each with its line number, as case-insensitive expressions. */
export function readDenyList(text) {
  const terms = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const source = line.startsWith('re:') ? line.slice(3) : line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    terms.push({ line: index + 1, pattern: new RegExp(source, 'gi') });
  });
  return terms;
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** Every find in one file's text, as `line: what`, in the order of the lines. */
export function scanText(text, terms) {
  const found = [];
  for (const { line, pattern } of terms) {
    for (const match of text.matchAll(pattern)) found.push({ line: lineOf(text, match.index), what: `deny list line ${line}` });
  }
  for (const [what, pattern] of CREDENTIAL_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      if (!madeUp(match[0])) found.push({ line: lineOf(text, match.index), what: `looks like ${what}` });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

function filesIn(folder) {
  if (fs.existsSync(path.join(folder, '.git'))) {
    const listed = spawnSync('git', ['ls-files', '-z'], { cwd: folder, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (listed.status !== 0) throw new Error(`git could not list the files in ${folder}: ${listed.stderr || listed.error?.message}`);
    return listed.stdout.split('\0').filter(Boolean);
  }
  const files = [];
  const walk = (relative) => {
    for (const entry of fs.readdirSync(path.join(folder, relative), { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== '.git' && entry.name !== 'node_modules') walk(name);
      } else if (entry.isFile()) {
        files.push(name);
      }
    }
  };
  walk('');
  return files;
}

/** Scans a folder; returns the finds as `path:line: what`. */
export function scanFolder(folder, terms) {
  const finds = [];
  for (const file of filesIn(folder)) {
    for (const { pattern, line } of terms) {
      if (file.match(pattern)) finds.push(`${file}: its path, deny list line ${line}`);
    }
    const full = path.join(folder, file);
    if (!fs.existsSync(full)) continue;
    const bytes = fs.readFileSync(full);
    if (bytes.includes(0)) continue;
    for (const { line, what } of scanText(bytes.toString('utf8'), terms)) finds.push(`${file}:${line}: ${what}`);
  }
  return finds;
}

function main(argv) {
  let denyList = process.env.SIGIL_FACTORY_DENY_LIST || undefined;
  let folder;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--deny') denyList = argv[++i];
    else if (argv[i].startsWith('--')) return fail(`unknown option ${argv[i]}`);
    else folder = argv[i];
  }
  if (!denyList) return fail('give the deny list with --deny <file> or SIGIL_FACTORY_DENY_LIST. It is kept outside the repo; see docs/publishing.md.');
  if (!fs.existsSync(denyList)) return fail(`there is no deny list at ${denyList}.`);
  folder = path.resolve(folder ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const terms = readDenyList(fs.readFileSync(denyList, 'utf8'));
  if (terms.length === 0) return fail(`the deny list at ${denyList} has no terms.`);

  const finds = scanFolder(folder, terms);
  for (const find of finds) console.log(find);
  console.log(finds.length === 0
    ? `private-scan: ${folder}: nothing found, against ${terms.length} deny list terms and ${CREDENTIAL_PATTERNS.length} credential patterns.`
    : `private-scan: ${folder}: ${finds.length} found. Take each out of the tree before it is published.`);
  return finds.length === 0 ? 0 : 1;
}

function fail(message) {
  console.error(`private-scan: ${message}`);
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.exitCode = fail(error instanceof Error ? error.message : String(error));
  }
}
