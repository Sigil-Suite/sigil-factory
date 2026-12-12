// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * The names of the folders the factory keeps under its work folder (`SIGIL_FACTORY_WORK_DIR`)
 * for repos and jobs. Only names are worked out here; nothing is read or written.
 */

/**
 * The folders under the work folder: every repo's bare clone, every job's workspace, home
 * folder, reference folder (the files fetched for it from Azure DevOps, which it may read
 * and not change) and plugins folder (its copies of the plugins its repo's settings turn on,
 * which it may read and not change), every repo's warm caches (`caches/`), which only the
 * factory writes, and the clones of the plugins' marketplaces (`marketplaces/`), which only the
 * factory reads. The sandbox denies every job all of them but its own (`sandboxRules`).
 */
export const WORK_FOLDERS = { repos: 'repos', workspaces: 'workspaces', homes: 'homes', references: 'references', plugins: 'plugins', caches: 'caches', marketplaces: 'marketplaces' } as const;

/** A name made safe for a folder: anything unusual becomes an underscore. Different names can come out the same. */
export function safeName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '_');
  return cleaned.length > 0 ? cleaned : '_';
}

/** The start of a SHA-256 of the project and repo names exactly as given, case and spaces included. */
export function repoHash(project: string, repo: string): string {
  return createHash('sha256').update(`${project}\n${repo}`).digest('hex').slice(0, 10);
}

/**
 * The path functions of a platform: Windows' for `win32`, POSIX's for every other. A name worked
 * out for a platform the factory is told of, not the one it runs on, is made with these (`paths`
 * below), so that a sandbox on Linux is given POSIX folders whatever builds the names.
 */
export const pathsFor = (platform: NodeJS.Platform): typeof path => (platform === 'win32' ? path.win32 : path.posix);

/**
 * The bare clone of a repo, under `repos/`: readable names, then a hash of the names as
 * given. The safe names alone are not enough: "Contoso Web" and "Contoso_Web" both
 * come out as `Contoso_Web`, and names that differ only in case are one folder on Windows
 * and macOS, so two repos would share one clone and each fetch would overwrite the other's
 * branches. The hash keeps every repo apart.
 */
export function clonePath(workDir: string, project: string, repo: string, paths: typeof path = path): string {
  return paths.join(workDir, WORK_FOLDERS.repos, safeName(project), `${safeName(repo)}-${repoHash(project, repo)}.git`);
}

/**
 * Where versions before the hash kept the clone. It is no longer used: the clone is fetched
 * again into `clonePath`, and this folder is removed the first time the repo is checked out.
 */
export function legacyClonePath(workDir: string, project: string, repo: string): string {
  return path.join(workDir, WORK_FOLDERS.repos, safeName(project), `${safeName(repo)}.git`);
}

/** The folder of a repo's warm caches, under `caches/`, named as its clone is, without `.git`: one folder per key in it. */
export function repoCachesPath(workDir: string, project: string, repo: string, paths: typeof path = path): string {
  return paths.join(workDir, WORK_FOLDERS.caches, safeName(project), `${safeName(repo)}-${repoHash(project, repo)}`);
}

/**
 * The folder of one git repo's plugin files under `marketplaces/`, named by a hash of its address
 * (`cloneRule`'s, without a user name): its bare clone is beside it, with `.git` added, and in it
 * one folder of files per commit taken.
 */
export function marketplaceCachePath(workDir: string, url: string, paths: typeof path = path): string {
  return paths.join(workDir, WORK_FOLDERS.marketplaces, createHash('sha256').update(url).digest('hex').slice(0, 16));
}
