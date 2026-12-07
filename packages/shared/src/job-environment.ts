// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * A repo's environment variables for its jobs, with no I/O: one `NAME=value` line each, given to
 * the agent of every stage and to the repo's setup, verification and holdout commands, the same
 * way. They point a job at a toolchain or a cache (`CARGO_HOME`, `RUSTUP_HOME`, `WGPU_BACKEND`,
 * `PLAYWRIGHT_BROWSERS_PATH`, `npm_config_cache`). Values are taken as written, but for the
 * job's places (`JOB_PLACES`): `$CACHE` (or `${CACHE}`), the repo's warm cache, `$JOB_HOME`, the
 * job's home folder, and `$WORKSPACE`, its checkout. `PATH` may only be added to, as
 * `PATH=$PATH:<folders>`, or `PATH=$PATH;<folders>` as Windows writes it; either way the
 * addition is joined to the service's own with the separator of the platform the job runs on
 * (bug 696). They are shown on the dashboard and in the audit log, so they are no
 * place for a credential.
 *
 * A name is refused when it is one the factory sets itself or one that would change what runs
 * outside the sandbox: Claude Code and the programs it starts unconfined (git, ripgrep), and the
 * shell and the sandbox's own wrapper, all see a job's variables. Names are compared in upper
 * case, since some programs read either spelling (`http_proxy`).
 */

/** The most variables a repo may give its jobs. */
export const MAX_JOB_VARIABLES = 40;
/** The longest value, in characters. */
export const MAX_JOB_VARIABLE_CHARS = 1000;

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Names refused whole, each with why. */
const REFUSED: Record<string, string> = {
  PATH: 'the factory passes the service\'s own; add to it with PATH=$PATH:<folders> (on Windows PATH=$PATH;<folders>), or put a toolchain\'s programs in /usr/local/bin',
  HOME: "it is the job's own home folder",
  TMPDIR: "it is a folder in the job's home",
  TMP: 'the factory sets the temporary folder',
  TEMP: 'the factory sets the temporary folder',
  USER: 'it is the service\'s account',
  LOGNAME: 'it is the service\'s account',
  SHELL: 'it decides which shell runs the commands',
  PWD: 'it is the working directory',
  OLDPWD: 'it is the shell\'s own',
  IFS: 'it changes how every shell command is read',
  CDPATH: 'it changes where the shell\'s cd goes',
  ENV: 'a shell runs the file it names before any command',
  SHELLOPTS: 'it changes how every shell runs',
  PS4: 'a shell expands it, running what it holds',
  PROMPT_COMMAND: 'a shell runs it',
  GLOBIGNORE: 'it changes what the shell\'s patterns match',
  HTTP_PROXY: "the sandbox's proxy is the only way out",
  HTTPS_PROXY: "the sandbox's proxy is the only way out",
  ALL_PROXY: "the sandbox's proxy is the only way out",
  NO_PROXY: "the sandbox's proxy is the only way out",
  FTP_PROXY: "the sandbox's proxy is the only way out",
  SSL_CERT_FILE: 'the factory decides which certificates are trusted',
  SSL_CERT_DIR: 'the factory decides which certificates are trusted',
  CURL_CA_BUNDLE: 'the factory decides which certificates are trusted',
  REQUESTS_CA_BUNDLE: 'the factory decides which certificates are trusted',
  RIPGREP_CONFIG_PATH: 'Claude Code runs ripgrep outside the sandbox',
  PAGER: 'a program the agent starts could run it',
  EDITOR: 'a program the agent starts could run it',
  VISUAL: 'a program the agent starts could run it',
  LESSOPEN: 'less runs it',
  LESSCLOSE: 'less runs it',
};

/** Names refused by how they start, each with why. */
const REFUSED_PREFIXES: [prefix: string, why: string][] = [
  ['SIGIL_', "the factory's own"],
  ['ANTHROPIC_', 'Claude Code reads it, and could send the credential elsewhere'],
  ['CLAUDE_', 'Claude Code reads it'],
  ['BASH_', "the shell or Claude Code's shell limits read it"],
  ['GIT_', 'Claude Code and the factory run git outside the sandbox'],
  ['SSH_', 'git runs ssh outside the sandbox'],
  ['LD_', 'it loads code into every program'],
  ['DYLD_', 'it loads code into every program'],
  ['OTEL_', "it sends Claude Code's telemetry elsewhere"],
  ['AWS_', 'a cloud credential or Claude Code provider setting'],
  ['AZURE_', 'a cloud credential'],
  ['GOOGLE_', 'a cloud credential or Claude Code provider setting'],
  ['CLOUDSDK_', 'a cloud credential'],
  ['VERTEX_', 'a Claude Code provider setting'],
];

/** Names that start like a refused prefix but are let through. */
const LET_THROUGH = new Set(['NODE_ENV']);

/** Why a variable's name may not be given to a job, or null when it may. */
export function jobVariableNameProblem(name: string): string | null {
  if (!NAME.test(name)) {
    return `"${name}" is not a variable name: letters, digits and underscores, not starting with a digit.`;
  }
  const upper = name.toUpperCase();
  if (LET_THROUGH.has(upper)) {
    return null;
  }
  const whole = REFUSED[upper];
  if (whole) {
    return `${name} cannot be set for a job: ${whole}.`;
  }
  if (upper.startsWith('NODE_')) {
    return `${name} cannot be set for a job: Claude Code runs on Node.js, outside the sandbox. NODE_ENV is the one let through.`;
  }
  const prefixed = REFUSED_PREFIXES.find(([prefix]) => upper.startsWith(prefix));
  return prefixed ? `${name} cannot be set for a job (${prefixed[0]}…): ${prefixed[1]}.` : null;
}

/** A line taken apart, or why it cannot be. */
export type JobVariableLine = { ok: true; name: string; value: string } | { ok: false; problem: string };

/** One `NAME=value` line: the name before the first `=`, without spaces around it; the value after it, as written. */
export function parseJobVariable(line: string): JobVariableLine {
  const equals = line.indexOf('=');
  if (equals === -1) {
    return { ok: false, problem: `"${line.trim()}" is not NAME=value.` };
  }
  const name = line.slice(0, equals).trim();
  const value = line.slice(equals + 1);
  const nameProblem = isPathAppend(name, value) ? null : jobVariableNameProblem(name);
  if (nameProblem) {
    return { ok: false, problem: nameProblem };
  }
  if (/[\0\r\n]/.test(value)) {
    return { ok: false, problem: `The value of ${name} holds a line break or a NUL character.` };
  }
  if (value.length > MAX_JOB_VARIABLE_CHARS) {
    return { ok: false, problem: `The value of ${name} is longer than ${MAX_JOB_VARIABLE_CHARS} characters.` };
  }
  return { ok: true, name, value };
}

/**
 * A repo's lines, as stored: each tidied to `NAME=value` without spaces around the name, blank
 * lines dropped. Throws nothing: the problems come back, the first of each line, in order.
 */
export function tidyJobEnvironment(lines: readonly string[]): { lines: string[]; problems: string[] } {
  const tidied: string[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (line.trim() === '') {
      continue;
    }
    const parsed = parseJobVariable(line);
    if (!parsed.ok) {
      problems.push(parsed.problem);
      continue;
    }
    // Some programs read either spelling, so two that differ only in case are one variable.
    const key = parsed.name.toUpperCase();
    if (seen.has(key)) {
      problems.push(`${parsed.name} is given more than once.`);
      continue;
    }
    seen.add(key);
    tidied.push(`${parsed.name}=${parsed.value}`);
  }
  if (tidied.length > MAX_JOB_VARIABLES) {
    problems.push(`A repo may give its jobs at most ${MAX_JOB_VARIABLES} variables.`);
  }
  return { lines: tidied, problems };
}

/** The places a value may name, as `$NAME` or `${NAME}`. */
export const JOB_PLACES = ['CACHE', 'JOB_HOME', 'WORKSPACE'] as const;
export type JobPlace = (typeof JOB_PLACES)[number];

/** `$NAME` or `${NAME}`, not followed by more of a name. */
const reference = (name: string) => new RegExp(`\\$(?:\\{${name}\\}|${name}(?![A-Za-z0-9_]))`, 'g');
const PATH_APPEND = /^\$(?:\{PATH\}|PATH(?![A-Za-z0-9_]))[:;][^:;]/;

/** Whether a line adds to `PATH`: `PATH=$PATH:<folders>` or `PATH=$PATH;<folders>`, and nothing else names `$PATH`. */
function isPathAppend(name: string, value: string): boolean {
  return name === 'PATH' && PATH_APPEND.test(value) && value.replace(PATH_APPEND, '').match(reference('PATH')) === null;
}

/** The places of a job: a folder for each, or none where it has none (no warm cache: it started cold). */
export type JobPlaces = Partial<Record<JobPlace, string>>;

/** What separates the folders of `PATH` on Linux and macOS. Windows' is `;` (Node's `path.delimiter`). */
export const POSIX_PATH_DELIMITER = ':';

/**
 * A value with the job's places in it, and `$PATH` in `PATH` the service's own, joined to what
 * is added with `delimiter`, the separator of the platform the job runs on; or the place it
 * names that the job has none of. Anything else is left as written.
 */
export function expandJobValue(name: string, value: string, places: JobPlaces & { PATH?: string }, delimiter = POSIX_PATH_DELIMITER): { value: string } | { missing: string } {
  let expanded = value;
  for (const place of JOB_PLACES) {
    if (reference(place).test(expanded)) {
      const folder = places[place];
      if (folder === undefined) {
        return { missing: place };
      }
      expanded = expanded.replace(reference(place), () => folder);
    }
  }
  if (name === 'PATH') {
    // A service with no PATH of its own gives the job only what is added.
    expanded = expanded.replace(PATH_APPEND, (match) => (places.PATH ? `${places.PATH}${delimiter}${match.slice(-1)}` : match.slice(-1)));
  }
  return { value: expanded };
}

/**
 * The variables of stored lines, for a job, with its places in them (`expandJobValue`). A line
 * that is no longer one the factory takes (the rules above changed after it was stored) is left
 * out, and named in `skipped`, so the job can say so rather than run with it; one that names a
 * place the job has none of (`$CACHE`, for a job that started cold) is left out and named in
 * `cold`. `delimiter` joins an addition to `PATH` to the service's own (`expandJobValue`).
 */
export function jobEnvironment(
  lines: readonly string[],
  places: JobPlaces & { PATH?: string } = {},
  delimiter = POSIX_PATH_DELIMITER,
): { variables: Record<string, string>; skipped: string[]; cold: string[] } {
  const variables: Record<string, string> = {};
  const skipped: string[] = [];
  const cold: string[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const parsed = parseJobVariable(line);
    if (!parsed.ok || seen.has(parsed.name.toUpperCase())) {
      skipped.push(parsed.ok ? parsed.name : line.slice(0, Math.max(0, line.indexOf('='))).trim() || line.trim());
      continue;
    }
    seen.add(parsed.name.toUpperCase());
    const expanded = expandJobValue(parsed.name, parsed.value, places, delimiter);
    if ('missing' in expanded) {
      // A variable that names the cache is left out of a job that has none: the tool then works as it would with no cache.
      cold.push(parsed.name);
      continue;
    }
    variables[parsed.name] = expanded.value;
  }
  return { variables, skipped, cold };
}
