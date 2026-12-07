// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { rulePath } from '../agent/denied-paths.js';
import { sandboxPath, type ServiceFolders } from '../agent/sandbox.js';
import { messageOf } from '../errors.js';
import { isWithin, pathsOf, trimmedPath } from '../work-folder.js';

/**
 * A repo's holdout suite, as functions with no I/O: where its folder may be, what its commands
 * are given, how their JUnit report is read, and what is said when it fails.
 *
 * A holdout is a set of scenario tests kept outside the repo, in a folder on the factory's host
 * that no agent can read (`holdoutPathRules`, and the sandbox's `denyRead`). After the repo's
 * verification commands pass, the factory runs the repo's holdout commands on the committed
 * change, with the folder's path in `SIGIL_HOLDOUT_DIR`, before anything is pushed. A failure
 * is said everywhere a later agent run could read it (the work item, the job's error, a pull
 * request) only as the fact, the exit code and the names of the failing scenarios; the output
 * is kept for people alone (`holdoutOutputText`, shown on the job's page to operators and
 * administrators).
 */

/** The variable that holds the holdout folder's path, for the holdout commands only. */
export const HOLDOUT_DIR_VARIABLE = 'SIGIL_HOLDOUT_DIR';
/** The variable that holds the path the holdout commands may write a JUnit XML report to. */
export const HOLDOUT_REPORT_VARIABLE = 'SIGIL_HOLDOUT_REPORT';
/** At most this many failing scenarios are named; the rest are counted. */
export const MAX_NAMED_SCENARIOS = 20;
/** A scenario's name is cut to this many characters. */
export const MAX_SCENARIO_NAME_CHARS = 160;
/** A report longer than this is not read. */
export const MAX_REPORT_CHARS = 5_000_000;
/** The holdout's output kept for people is cut to its last this many characters. */
export const MAX_HOLDOUT_OUTPUT_CHARS = 1_000_000;

/** The folders of the host a holdout folder is checked against, and the platform whose paths they are. Without the folders, only the path itself is checked. */
export interface HoldoutHost {
  platform: NodeJS.Platform;
  service: ServiceFolders | null;
}

/** A holdout folder as it is stored: without the spaces around it, normalised, and without a trailing separator. */
export const tidyHoldoutFolder = (folder: string, platform: NodeJS.Platform) => trimmedPath(folder.trim(), platform);

/**
 * Why a folder cannot be a repo's holdout folder on this host, in a sentence, or null when it
 * can. It must be an absolute path that the agent's permission rules and its sandbox can both
 * name, and apart from the factory's own folders: not the work folder, which holds every
 * repo's clone and every job's workspace, nor inside it or around it; not the data folder, nor
 * inside it or around it; and it must hold neither the master key nor systemd's credentials
 * folder. A folder around one of those would deny the agent its own workspace or give the
 * holdout commands a way to the factory's secrets.
 */
export function holdoutFolderProblem(folder: string, host: HoldoutHost): string | null {
  const { platform, service } = host;
  const given = folder.trim();
  if (given === '') {
    return 'Give the holdout folder as an absolute path on the factory\'s machine, such as /srv/holdout/my-repo.';
  }
  if (!pathsOf(platform).isAbsolute(given)) {
    return `The holdout folder ${given} is not an absolute path. Give the whole path on the factory's machine, such as /srv/holdout/my-repo.`;
  }
  const tidied = tidyHoldoutFolder(given, platform);
  try {
    rulePath(tidied, platform, 'The holdout folder');
    sandboxPath(tidied, platform, 'The holdout folder');
  } catch (error) {
    // An `UnusablePathError`, which says what is wrong with the path.
    return messageOf(error);
  }
  if (!service) {
    return null;
  }
  const outside = 'Give a folder of its own, outside the factory\'s folders.';
  const apart = (name: string, other: string, why: { inside: string; holds: string }): string | null => {
    if (isWithin(other, tidied, platform)) {
      const where = isWithin(tidied, other, platform) ? 'is' : 'is inside';
      return `The holdout folder ${tidied} ${where} ${name} (${other}). ${why.inside} ${outside}`;
    }
    if (isWithin(tidied, other, platform)) {
      return `The holdout folder ${tidied} holds ${name} (${other}). ${why.holds} ${outside}`;
    }
    return null;
  };
  const secrets = "It holds the factory's secrets, which the holdout commands must not be able to read.";
  const problem =
    apart("the factory's work folder", service.workDir, {
      inside: "Every repo's clone and every job's workspace are there, where the agent works.",
      holds: 'The agent could not be kept out of it without being kept out of its own workspace.',
    }) ??
    apart("the factory's data folder", service.dataDir, { inside: secrets, holds: secrets }) ??
    (service.credentialsDirectory ? apart("systemd's credentials folder", service.credentialsDirectory, { inside: secrets, holds: secrets }) : null);
  if (problem) {
    return problem;
  }
  if (service.masterKeyFile && isWithin(tidied, service.masterKeyFile, platform)) {
    return `The holdout folder ${tidied} holds the master key ${service.masterKeyFile}, which the holdout commands would then be able to read. Give a folder of its own.`;
  }
  return null;
}

/** What a job knows of its repo's holdout: its commands, empty when it has none, and its folder, or null. */
export interface HoldoutSettings {
  holdoutCommands: string[];
  holdoutFolder: string | null;
}

/** Whether the job's repo has a holdout suite to run: it has holdout commands. */
export const hasHoldout = (settings: HoldoutSettings) => settings.holdoutCommands.length > 0;

/**
 * Why a job of a repo with holdout commands cannot run them, before anything is checked out:
 * no folder is set, or the folder is not one the host can keep from the agent (`holdoutFolderProblem`).
 * Null when the repo has no holdout commands, or they can run.
 */
export function holdoutRefusal(repo: string, settings: HoldoutSettings, host: HoldoutHost): string | null {
  if (!hasHoldout(settings)) {
    return null;
  }
  if (settings.holdoutFolder === null) {
    return `${repo} has holdout commands but no holdout folder, so the factory cannot run its holdout suite and did not start. Set the holdout folder in the repo's Commands section, or clear the holdout commands.`;
  }
  const problem = holdoutFolderProblem(settings.holdoutFolder, host);
  return problem ? `The holdout suite of ${repo} cannot run, so the factory did not start: ${problem} Change it in the repo's Commands section.` : null;
}

/** The folders the holdout commands of a job may write, in the job's home folder (`home`), which the factory empties before they run and removes once it has read the report. */
export interface HoldoutPaths {
  /** Their own `HOME`, which holds their `TMPDIR`: none of the job's home folder, where the agent's caches are. */
  home: string;
  /** The folder of their report, and the report's path in it. */
  reportFolder: string;
  report: string;
}

export function holdoutPaths(home: string, platform: NodeJS.Platform): HoldoutPaths {
  const paths = pathsOf(platform);
  const reportFolder = paths.join(home, 'holdout-report');
  return { home: paths.join(home, 'holdout-home'), reportFolder, report: paths.join(reportFolder, 'junit.xml') };
}

/** The environment of the holdout commands: the verification commands' (`env`), with the holdout folder's path and the report's. */
export const holdoutEnvironment = (env: Record<string, string>, folder: string, report: string): Record<string, string> => ({ ...env, [HOLDOUT_DIR_VARIABLE]: folder, [HOLDOUT_REPORT_VARIABLE]: report });

/** What the holdout's report says: there is none, it could not be read, or the failing scenarios it names, each once. */
export type HoldoutReport = { kind: 'none' } | { kind: 'unreadable' } | { kind: 'read'; failed: string[] };

/** Reads the holdout's report, the text of the file or null when it was not written. */
export function parseHoldoutReport(text: string | null): HoldoutReport {
  if (text === null) {
    return { kind: 'none' };
  }
  const failed = failingTestCases(text);
  return failed === null ? { kind: 'unreadable' } : { kind: 'read', failed: [...new Set(failed)] };
}

/** A start or end tag, from `<` on: its name, its attributes and whether it closes itself. Anything else at a `<` is not well formed. */
const TAG = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const ATTRIBUTE = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;
/** What holds no element: a comment, character data, a processing instruction such as the declaration, and a doctype without an internal subset. */
const SKIPPED: [string, string][] = [
  ['<!--', '-->'],
  ['<![CDATA[', ']]>'],
  ['<?', '?>'],
  ['<!DOCTYPE', '>'],
];

/**
 * The names of the test cases a JUnit XML report holds as failed (a `<failure>` or `<error>`
 * in a `<testcase>`), in the order they come, or null when the text is not a well-formed report
 * whose root is `<testsuites>` or `<testsuite>`. Only as much of XML is read as JUnit reports
 * use; anything else is taken as not well formed.
 */
function failingTestCases(xml: string): string[] | null {
  if (xml.length > MAX_REPORT_CHARS) {
    return null;
  }
  // A byte order mark is no text before the root.
  const text = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
  const stack: string[] = [];
  const failed: string[] = [];
  let root: string | null = null;
  let current: { name: string; failed: boolean } | null = null;
  let at = 0;
  for (;;) {
    const lt = text.indexOf('<', at);
    // Text outside the root element may only be white space.
    if (stack.length === 0 && text.slice(at, lt === -1 ? undefined : lt).trim() !== '') {
      return null;
    }
    if (lt === -1) {
      break;
    }
    const skipped = SKIPPED.find(([start]) => text.startsWith(start, lt));
    if (skipped) {
      const end = text.indexOf(skipped[1], lt + skipped[0].length);
      if (end === -1 || (skipped[0] === '<![CDATA[' && stack.length === 0)) {
        return null;
      }
      at = end + skipped[1].length;
      continue;
    }
    TAG.lastIndex = lt;
    const tag = TAG.exec(text);
    if (!tag) {
      return null;
    }
    at = TAG.lastIndex;
    const [, closing, name, attributes, selfClosing] = tag as unknown as [string, string, string, string, string];
    if (closing) {
      if (attributes !== '' || selfClosing !== '' || stack.pop() !== name) {
        return null;
      }
      if (name === 'testcase' && current) {
        if (current.failed) {
          failed.push(current.name);
        }
        current = null;
      }
      continue;
    }
    if (stack.length === 0) {
      if (root !== null || (name !== 'testsuites' && name !== 'testsuite')) {
        return null;
      }
      root = name;
    }
    if (name === 'testcase') {
      if (current) {
        return null;
      }
      const named = scenarioName(attributesOf(attributes));
      if (selfClosing) {
        continue;
      }
      current = { name: named, failed: false };
    } else if ((name === 'failure' || name === 'error') && current && stack.at(-1) === 'testcase') {
      current.failed = true;
    }
    if (!selfClosing) {
      stack.push(name);
    }
  }
  return root !== null && stack.length === 0 ? failed : null;
}

function attributesOf(text: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of text.matchAll(ATTRIBUTE)) {
    found.set(match[1]!, decodeEntities(match[2] ?? match[3] ?? ''));
  }
  return found;
}

const NAMED_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|[A-Za-z]+);/g, (whole, entity: string) => {
    if (entity.startsWith('#')) {
      const code = entity[1] === 'x' ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[entity] ?? whole;
  });
}

/**
 * A test case's name as it is said: `classname.name` as JUnit reports give it, on one line,
 * cut to `MAX_SCENARIO_NAME_CHARS`, with no backtick, since it is said as code.
 */
function scenarioName(attributes: Map<string, string>): string {
  const plain = (value: string | undefined) =>
    [...(value ?? '')]
      .map((char) => (char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f ? ' ' : char))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
  const name = plain(attributes.get('name'));
  const className = plain(attributes.get('classname'));
  const whole = (className && name ? `${className}.${name}` : name || className).replace(/`/g, "'");
  if (whole === '') {
    return '(a test case with no name)';
  }
  return whole.length > MAX_SCENARIO_NAME_CHARS ? `${whole.slice(0, MAX_SCENARIO_NAME_CHARS - 1)}…` : whole;
}

/** How one holdout command ended. */
export interface HoldoutEnd {
  exitCode: number | null;
  timedOut: boolean;
}

/**
 * What is said of a failed holdout, in Markdown, wherever a later agent run could read it:
 * that the suite failed and how its command ended, and the failing scenarios its report names,
 * at most `MAX_NAMED_SCENARIOS` of them; that the report could not be read; or, with no report,
 * nothing more. Never the command, its output or the report's text.
 */
export function holdoutFailure(end: HoldoutEnd & { networkRefused?: boolean }, report: HoldoutReport): string {
  const how = end.timedOut ? 'did not finish in time and was stopped' : end.exitCode === null ? 'could not be run' : `exited with code ${end.exitCode}`;
  const lines = [`The holdout suite failed: a holdout command ${how}.`];
  if (end.networkRefused) {
    lines.push(
      '',
      "The sandbox refused that command the network. Holdout commands have none: whatever they need must already be installed in the checkout by the repo's setup or verification commands.",
    );
  }
  if (report.kind === 'unreadable') {
    lines.push('', 'Its report could not be read, so no scenario is named.');
  } else if (report.kind === 'read' && report.failed.length === 0) {
    lines.push('', 'Its report names no failing scenario.');
  } else if (report.kind === 'read') {
    const named = report.failed.slice(0, MAX_NAMED_SCENARIOS);
    const more = report.failed.length - named.length;
    lines.push('', `Failing scenarios (${report.failed.length}):`, '', ...named.map((name) => `- \`${name}\``), ...(more > 0 ? [`- and ${more} more`] : []));
  }
  lines.push('', "The holdout's output is not shown here, so that no later run can learn the suite from it. Operators and administrators can read it on the job's page.");
  return lines.join('\n');
}

/** The job's error when the change did not pass the holdout suite: what `holdoutFailure` says, and the agent's report. */
export const holdoutFailedError = (failure: string, answer: string) =>
  ["The change did not pass the repo's holdout suite, so nothing was pushed.", '', failure, '', "The agent's report:", '', answer].join('\n');

/** What a published result adds to what it says of verification once the holdout suite passed. */
export const HOLDOUT_PASSED_NOTE = 'The holdout suite passed.';

/**
 * What a published result says of the factory's own checks in a repo with holdout commands and
 * no verification commands, in place of `NO_VERIFICATION_NOTE`, which would say the factory ran
 * nothing.
 */
export const HOLDOUT_ONLY_NOTE =
  "No verification commands are set for this repo; the factory ran only its holdout suite, which passed. What the report below says about other tests or a build is the agent's own account.";

/** One holdout command as it ran, for the output kept for people. */
export interface HoldoutStepOutput extends HoldoutEnd {
  command: string;
  output: string;
}

/**
 * The holdout's whole output as people are shown it on the job's page and in the service's
 * log: each command that ran, what it printed and how it ended, cut to its last
 * `MAX_HOLDOUT_OUTPUT_CHARS` characters.
 */
export function holdoutOutputText(steps: HoldoutStepOutput[]): string {
  const text = steps
    .map((step) => {
      const how = step.timedOut ? 'did not finish in time and was stopped' : step.exitCode === null ? 'could not be run' : `exited with code ${step.exitCode}`;
      return [`$ ${step.command}`, step.output.replace(/\r\n/g, '\n').trimEnd(), `(${how})`].filter((line) => line !== '').join('\n');
    })
    .join('\n\n');
  return text.length > MAX_HOLDOUT_OUTPUT_CHARS ? `(the last ${MAX_HOLDOUT_OUTPUT_CHARS} characters)\n${text.slice(-MAX_HOLDOUT_OUTPUT_CHARS)}` : text;
}
