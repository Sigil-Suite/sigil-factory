// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * A repo's warm-up, with no I/O: how the factory fills a cache for the repo's jobs, which jobs
 * only read (the warm-start Feature, 649). The factory runs the warm-up commands in a clean
 * checkout of `main`, writing only the cache; the cache is keyed by the content of the key
 * files at `main`, the commands and the probe's output, so a new lockfile or toolchain warms a
 * new cache rather than changing one in place. Jobs are given the cache's paths, each to read
 * where it is, or copied into the job's home folder or workspace first for a tool that writes
 * where it reads (cargo). Nothing here knows an ecosystem.
 *
 * A warm-up may also build (story 653, off unless set): its build commands run after its
 * commands, in the same checkout, and the output folders they leave there (`target`) are kept in
 * the cache, to be copied into the workspace of each job that changes code.
 *
 * Only the settings are here: when a warm-up runs, and what a job is given, is decided where
 * they are used.
 */

/** The most warm-up commands, key files and cache paths a repo may set, each. */
export const MAX_WARM_UP_ENTRIES = 20;
/** The longest command, probe or path, in characters. */
export const MAX_WARM_UP_CHARS = 1000;

/** Where a job finds a path of the cache: read where it is, or copied into the job's own folder first. */
export type CachePath = { path: string; mode: 'read' } | { path: string; mode: 'copy'; to: 'home' | 'workspace' };

/** A repo's warm-up. With no commands there is none, and the rest is empty. */
export interface WarmUp {
  /** The commands that fill the cache, run in order in a checkout of `main`, with `SIGIL_CACHE_DIR` the cache's folder. */
  commands: string[];
  /** The files the cache is keyed by, from the repo's root, such as `Cargo.lock` and `rust-toolchain.toml`. */
  keyFiles: string[];
  /** A command whose output joins the key, such as `rustc -V`, or null for none. */
  probe: string | null;
  /** The paths of the cache jobs are given, from the cache's root. */
  paths: CachePath[];
  /**
   * The build commands (story 653), run after `commands` in the same checkout, with the same
   * environment and sandbox. Set only with `outputs`, and left out of a warm-up without them.
   */
  build?: string[];
  /** The folders of the checkout the build leaves its output in, from the repo's root, such as `target`. Set only with `build`. */
  outputs?: string[];
}

/** The folder of a cache that holds the build output, one folder per output with its path from the repo's root. No cache path may be in it. */
export const BUILD_OUTPUT_FOLDER = '.build-output';

/** A warm-up's build commands, none when it does not build. */
export const buildCommandsOf = (warmUp: WarmUp): string[] => warmUp.build ?? [];

/** The output folders a warm-up's build keeps, none when it does not build. */
export const buildOutputsOf = (warmUp: WarmUp): string[] => warmUp.outputs ?? [];

/** Whether a warm-up builds, and so keeps build output for jobs. */
export const buildsOutput = (warmUp: WarmUp) => buildCommandsOf(warmUp).length > 0;

/** The bytes in a GB, as the cache limits count them. */
export const BYTES_PER_GB = 1024 ** 3;

/** A size in words, in GB to one decimal place, or MB under a tenth of a GB: "4.2 GB", "310 MB". */
export function cacheSizeText(bytes: number): string {
  if (bytes >= BYTES_PER_GB / 10) {
    return `${(bytes / BYTES_PER_GB).toFixed(1)} GB`;
  }
  return `${Math.ceil(bytes / 1024 ** 2)} MB`;
}

/** No warm-up. */
export const NO_WARM_UP: WarmUp = { commands: [], keyFiles: [], probe: null, paths: [] };

/** Why a relative path, of the repo or of the cache, cannot be one, or null when it can. */
export function relativePathProblem(path: string, what: string): string | null {
  if (path === '') {
    return `${what} is empty.`;
  }
  if (path.length > MAX_WARM_UP_CHARS) {
    return `${what} "${path.slice(0, 40)}…" is longer than ${MAX_WARM_UP_CHARS} characters.`;
  }
  if (/[\0\r\n]/.test(path)) {
    return `${what} "${path}" holds a line break or a NUL character.`;
  }
  if (path.startsWith('/') || path.startsWith('~') || /^[A-Za-z]:/.test(path) || path.includes('\\')) {
    return `${what} "${path}" is not a relative path with / between its folders.`;
  }
  if (path.split('/').some((part) => part === '..' || part === '.' || part === '')) {
    return `${what} "${path}" may not hold "..", "." or an empty folder name.`;
  }
  return null;
}

/** One line of the cache's paths taken apart, or why it cannot be: `read <path>`, or `copy <path> to home` or `to workspace`. */
export function parseCachePath(line: string): { ok: true; value: CachePath } | { ok: false; problem: string } {
  const words = line.trim().split(/\s+/);
  const [mode, ...rest] = words;
  const unread = { ok: false as const, problem: `"${line.trim()}" is not "read <path>", "copy <path> to home" or "copy <path> to workspace".` };
  if (mode === 'read' && rest.length === 1) {
    const problem = relativePathProblem(rest[0]!, 'The cache path');
    return problem ? { ok: false, problem } : { ok: true, value: { path: rest[0]!, mode: 'read' } };
  }
  if (mode === 'copy' && rest.length === 3 && rest[1] === 'to' && (rest[2] === 'home' || rest[2] === 'workspace')) {
    const problem = relativePathProblem(rest[0]!, 'The cache path');
    return problem ? { ok: false, problem } : { ok: true, value: { path: rest[0]!, mode: 'copy', to: rest[2] } };
  }
  return unread;
}

/** A cache path as one line, as `parseCachePath` reads it. */
export function cachePathLine(path: CachePath): string {
  return path.mode === 'read' ? `read ${path.path}` : `copy ${path.path} to ${path.to}`;
}

/** What a warm-up is given as, before it is checked: lists of lines, as the dashboard and the admin command send them. */
export interface WarmUpLines {
  commands: string[];
  keyFiles: string[];
  probe: string | null;
  paths: string[];
  /** The build commands, none or absent when the warm-up does not build. */
  build?: string[];
  /** The build's output folders. */
  outputs?: string[];
}

const nonBlank = (lines: readonly string[]) => lines.map((line) => line.trim()).filter((line) => line !== '');

/**
 * A warm-up as it is stored: blank lines dropped, each line without the spaces around it.
 * Throws nothing: every problem comes back, in order. A warm-up with no commands is none, and
 * may set nothing else.
 */
export function tidyWarmUp(given: WarmUpLines): { value: WarmUp; problems: string[] } {
  const commands = nonBlank(given.commands);
  const keyFiles = nonBlank(given.keyFiles);
  const probe = given.probe?.trim() || null;
  const pathLines = nonBlank(given.paths);
  const build = nonBlank(given.build ?? []);
  const outputs = nonBlank(given.outputs ?? []);
  const problems: string[] = [];
  if (commands.length === 0) {
    if (keyFiles.length > 0 || probe !== null || pathLines.length > 0 || build.length > 0 || outputs.length > 0) {
      problems.push('A warm-up needs its commands before its key files, probe, cache paths or build.');
    }
    return { value: NO_WARM_UP, problems };
  }
  for (const [list, what] of [[commands, 'warm-up commands'], [keyFiles, 'key files'], [pathLines, 'cache paths'], [build, 'build commands'], [outputs, 'build output folders']] as const) {
    if (list.length > MAX_WARM_UP_ENTRIES) {
      problems.push(`A repo may set at most ${MAX_WARM_UP_ENTRIES} ${what}.`);
    }
  }
  for (const command of [...commands, ...build, ...(probe === null ? [] : [probe])]) {
    if (command.length > MAX_WARM_UP_CHARS) {
      problems.push(`The command "${command.slice(0, 40)}…" is longer than ${MAX_WARM_UP_CHARS} characters.`);
    } else if (/[\0\r\n]/.test(command)) {
      problems.push(`The command "${command}" holds a line break or a NUL character.`);
    }
  }
  if (keyFiles.length === 0) {
    problems.push('A warm-up needs at least one key file, such as a lockfile: without one its cache would never be refreshed.');
  }
  for (const file of keyFiles) {
    const problem = relativePathProblem(file, 'The key file');
    if (problem) {
      problems.push(problem);
    }
  }
  if (new Set(keyFiles).size < keyFiles.length) {
    problems.push('A key file is given more than once.');
  }
  if (pathLines.length === 0) {
    problems.push('A warm-up needs at least one cache path for its jobs, such as "read ms-playwright" or "copy cargo to home".');
  }
  const paths: CachePath[] = [];
  for (const line of pathLines) {
    const parsed = parseCachePath(line);
    if (!parsed.ok) {
      problems.push(parsed.problem);
    } else if (paths.some((path) => path.path === parsed.value.path)) {
      problems.push(`The cache path ${parsed.value.path} is given more than once.`);
    } else if (within(parsed.value.path, BUILD_OUTPUT_FOLDER)) {
      problems.push(`The cache path ${parsed.value.path} is in ${BUILD_OUTPUT_FOLDER}, which holds the build output.`);
    } else {
      paths.push(parsed.value);
    }
  }
  problems.push(...buildProblems(build, outputs, paths));
  const value: WarmUp = { commands, keyFiles, probe, paths, ...(build.length > 0 ? { build, outputs } : {}) };
  return { value, problems };
}

/** Whether `path` is `folder` or inside it, both relative paths with / between their folders. */
const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** What is wrong with a warm-up's build (story 653): commands without output folders or the other way, and an output that is not a folder of the workspace a job may be given. */
function buildProblems(build: readonly string[], outputs: readonly string[], paths: readonly CachePath[]): string[] {
  const problems: string[] = [];
  if (build.length > 0 && outputs.length === 0) {
    problems.push('A build needs at least one output folder to keep, such as "target".');
  }
  if (build.length === 0 && outputs.length > 0) {
    problems.push('Build output folders need the build commands that make them.');
  }
  const seen: string[] = [];
  for (const output of outputs) {
    const problem = relativePathProblem(output, 'The build output folder');
    if (problem) {
      problems.push(problem);
    } else if (within(output, '.git')) {
      problems.push(`The build output folder ${output} is in .git, which is the checkout's own.`);
    } else if (seen.some((other) => within(output, other) || within(other, output))) {
      problems.push(`The build output folder ${output} is given more than once, or inside another.`);
    } else if (paths.some((path) => path.mode === 'copy' && path.to === 'workspace' && (within(output, path.path) || within(path.path, output)))) {
      problems.push(`The build output folder ${output} overlaps a cache path copied into the workspace.`);
    } else {
      seen.push(output);
    }
  }
  return problems;
}

/** Whether a repo has a warm-up. */
export const hasWarmUp = (warmUp: WarmUp) => warmUp.commands.length > 0;
