// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { matchingPatterns, PACKAGE_MANIFEST } from '@sigil-factory/shared';
import { ALLOW_DEPENDENCIES_TAG, hasTag } from '../orchestrator/tags.js';
import { touchedPaths, type ChangeStatus, type FileChange } from '../workspace/changes.js';
import { untrustedBlock } from './blocks.js';
import { codeSpan, fileItem, oneLine, STATUS_WORDS } from './path-checks.js';

/**
 * What a change does to the repo's dependencies, with no I/O: the packages each `package.json`
 * and `package-lock.json` it touches adds, removes or changes, read from their text before and
 * after the change, and the other dependency files it touches (`dependencyFiles`), which are
 * named without being read. What is said of them on the pull request, on the work item and in
 * the review, and whether a repo that refuses new dependencies (`refuseNewDependencies`) lets
 * the change through, are decided here too. A `package.json` is also read by `path-checks.ts`,
 * for its `scripts`: each reports its own part.
 */

/** The lockfile the factory reads, beside `package.json`. */
export const PACKAGE_LOCK = 'package-lock.json';

/** The sections of a `package.json` that list dependencies, in the order they are reported. */
export const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;
export type DependencySection = (typeof DEPENDENCY_SECTIONS)[number];

/** The most transitive packages listed for one lockfile; the rest are counted. Direct ones are always listed. */
export const MAX_TRANSITIVE_LISTED = 50;

export type DependencyFileKind = 'manifest' | 'lockfile';

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const kindOf = (path: string): DependencyFileKind | null => (baseName(path) === PACKAGE_MANIFEST ? 'manifest' : baseName(path) === PACKAGE_LOCK ? 'lockfile' : null);

/** A `package.json` or `package-lock.json` the change touches, and where its text before and after it is read. */
export interface DependencyFile {
  /** What it is reported as: its path in the change, or, for one moved to a name that is neither, the path it had. */
  path: string;
  kind: DependencyFileKind;
  /** Its path at the commit the change is measured from, or null where it was not there: added, or copied from another file. */
  was: string | null;
  /** Its path in the change, or null where the change deletes it or moves it to another name. */
  is: string | null;
}

/** The `package.json` and `package-lock.json` files of the change, wherever they are, in the order git listed them. */
export function dependencyFilesToRead(changes: readonly FileChange[]): DependencyFile[] {
  return changes.flatMap((change): DependencyFile[] => {
    const now = kindOf(change.path);
    const before = change.from !== undefined ? kindOf(change.from) : now;
    if (now !== null) {
      // A copy is a new file: what it lists is new, whatever the file it was copied from lists.
      const fresh = change.status === 'added' || change.status === 'copied' || before !== now;
      return [{ path: change.path, kind: now, was: fresh ? null : (change.from ?? change.path), is: change.status === 'deleted' ? null : change.path }];
    }
    // Moved to a name that is neither: what it listed is gone.
    return before !== null ? [{ path: change.from!, kind: before, was: change.from!, is: null }] : [];
  });
}

/** The files of the change that a dependency file pattern matches, other than a `package.json` or a `package-lock.json`. */
export function otherDependencyFiles(changes: readonly FileChange[], patterns: readonly string[]): FileChange[] {
  return changes.filter((change) => touchedPaths(change).every((path) => kindOf(path) === null) && touchedPaths(change).some((path) => matchingPatterns(patterns, path).length > 0));
}

/** A dependency file with its text before the change and after it, null where it was not there or is not now. */
export interface ReadDependencyFile extends DependencyFile {
  before: string | null;
  after: string | null;
}

export type PackageChangeKind = 'added' | 'removed' | 'upgraded' | 'downgraded' | 'changed range' | 'changed';

/** One package a file of the change adds, removes or changes. */
export interface PackageChange {
  name: string;
  /** For a lockfile's copy installed below another package or in a workspace: where, as `a > b` or `apps/web`. */
  under?: string;
  /** The section of the `package.json` that lists it: for a lockfile, the root's (or the workspace's) for a direct package, or "transitive". */
  section: DependencySection | 'transitive';
  /** The range a `package.json` gives, or the version a lockfile resolved; null where there was none, or is none now. */
  before: string | null;
  after: string | null;
  change: PackageChangeKind;
  /** Whether it brings in what the repo did not have: a package added, a version or range raised, a range that admits newer versions, or a change whose direction cannot be told. */
  adds: boolean;
}

/** What one `package.json` or `package-lock.json` of the change adds, removes or changes. */
export interface FileDependencies {
  path: string;
  kind: DependencyFileKind;
  /** Each section's packages in turn, by name. Every package of a `package.json` is direct. */
  direct: PackageChange[];
  /** A lockfile's packages that no `package.json` of it lists, by name. */
  transitive: PackageChange[];
}

/** A dependency file the change touches whose packages the factory did not read. */
export interface UnreadDependencyFile {
  path: string;
  status: ChangeStatus;
  from?: string;
  /** For a `package.json` or a `package-lock.json`: why it could not be read. Absent for a file the factory does not read at all. */
  problem?: string;
}

/** What a change does to the repo's dependencies. Both lists are empty when it does nothing to them. */
export interface DependencyReport {
  files: FileDependencies[];
  unread: UnreadDependencyFile[];
}

export const NO_DEPENDENCY_CHANGES: DependencyReport = { files: [], unread: [] };

export const hasDependencyChanges = (report: DependencyReport) => report.files.length > 0 || report.unread.length > 0;

// Versions and ranges, as npm reads them, as far as is needed to tell a raise from a fall.

/** A version as semantic versioning has it: three numbers, and the identifiers of a prerelease. */
export interface Version {
  core: [number, number, number];
  pre: string[];
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/** A version such as `1.2.3` or `2.0.0-beta.1`, or null for text that is not one. */
export function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text.trim());
  return match ? { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].split('.') : [] } : null;
}

const sign = (difference: number) => (difference > 0 ? 1 : difference < 0 ? -1 : 0);
const isNumeric = (identifier: string) => /^\d+$/.test(identifier);

/** The order of two prereleases: none at all comes after any, and identifiers compare one by one, numbers as numbers and before words. */
function comparePre(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) {
    return sign(b.length - a.length);
  }
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
    const x = a[at];
    const y = b[at];
    if (x === undefined || y === undefined) {
      return x === undefined ? -1 : 1;
    }
    if (isNumeric(x) && isNumeric(y)) {
      if (Number(x) !== Number(y)) {
        return sign(Number(x) - Number(y));
      }
    } else if (isNumeric(x) !== isNumeric(y)) {
      return isNumeric(x) ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** -1, 0 or 1 as `a` comes before `b`, is the same version, or comes after it. */
export function compareVersions(a: Version, b: Version): number {
  for (let at = 0; at < 3; at += 1) {
    if (a.core[at] !== b.core[at]) {
      return sign(a.core[at]! - b.core[at]!);
    }
  }
  return comparePre(a.pre, b.pre);
}

/** One end of the versions a range admits. */
interface Bound {
  at: Version;
  inclusive: boolean;
}

/** The versions a range admits, from its lower end to its upper; null for an end it does not have. */
export interface Interval {
  lower: Bound | null;
  upper: Bound | null;
}

const ANY: Interval = { lower: null, upper: null };
const versionOf = (numbers: readonly number[], pre: string[] = []): Version => ({ core: [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0], pre });
/** The version just past the given numbers, raised at `at`: `1.2` raised at 1 is `1.3.0`. */
const raised = (numbers: readonly number[], at: number) => versionOf([...numbers.slice(0, at), numbers[at]! + 1]);
const below = (at: Version): Bound => ({ at, inclusive: false });
const from = (at: Version): Bound => ({ at, inclusive: true });

const PARTIAL = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** The numbers a version gives before its first wildcard, `1.2.x` being `[1, 2]`, and its prerelease when it gives all three. */
function partialOf(text: string): { numbers: number[]; pre: string[] } | null {
  const match = PARTIAL.exec(text);
  if (!match) {
    return null;
  }
  const numbers: number[] = [];
  for (const part of [match[1], match[2], match[3]]) {
    if (part === undefined || !isNumeric(part)) {
      break;
    }
    numbers.push(Number(part));
  }
  return { numbers, pre: numbers.length === 3 && match[4] ? match[4].split('.') : [] };
}

/** The versions one comparator admits, such as `^1.2.3`, `~1.2`, `>=2.0.0` or `1.x`; null for one the factory does not read. */
function comparatorInterval(text: string): Interval | null {
  const [, op = '', rest = ''] = /^(<=|>=|<|>|=|\^|~>?)?(.*)$/.exec(text)!;
  const partial = partialOf(rest);
  if (!partial) {
    return null;
  }
  const { numbers, pre } = partial;
  const last = numbers.length - 1;
  if (numbers.length === 0) {
    // `*`, `x`, `^x` and `>=*` admit every version; `>*` and `<*` admit none, which is not read.
    return op === '>' || op === '<' ? null : ANY;
  }
  const exact = numbers.length === 3;
  switch (op) {
    case '':
    case '=':
      return { lower: from(versionOf(numbers, pre)), upper: exact ? from(versionOf(numbers, pre)) : below(raised(numbers, last)) };
    case '^': {
      // Up to the next change of the first number that is not zero: `^1.2.3` below 2.0.0, `^0.2.3` below 0.3.0, `^0.0.3` below 0.0.4.
      const first = numbers.findIndex((number) => number !== 0);
      return { lower: from(versionOf(numbers, pre)), upper: below(raised(numbers, first === -1 ? (exact ? 2 : last) : first)) };
    }
    case '~':
    case '~>':
      return { lower: from(versionOf(numbers, pre)), upper: below(raised(numbers, numbers.length === 1 ? 0 : 1)) };
    case '>=':
      return { lower: from(versionOf(numbers, pre)), upper: null };
    case '>':
      return { lower: exact ? below(versionOf(numbers, pre)) : from(raised(numbers, last)), upper: null };
    case '<':
      return { lower: null, upper: below(versionOf(numbers, pre)) };
    default:
      // `<=`
      return { lower: null, upper: exact ? from(versionOf(numbers, pre)) : below(raised(numbers, last)) };
  }
}

/** The order of two lower ends: none is lowest, and of two at one version the one that admits it is lower. */
function compareLower(a: Bound | null, b: Bound | null): number {
  if (a === null || b === null) {
    return a === b ? 0 : a === null ? -1 : 1;
  }
  return compareVersions(a.at, b.at) || (a.inclusive === b.inclusive ? 0 : a.inclusive ? -1 : 1);
}

/** The order of two upper ends: none is highest, and of two at one version the one that admits it is higher. */
function compareUpper(a: Bound | null, b: Bound | null): number {
  if (a === null || b === null) {
    return a === b ? 0 : a === null ? 1 : -1;
  }
  return compareVersions(a.at, b.at) || (a.inclusive === b.inclusive ? 0 : a.inclusive ? 1 : -1);
}

const intersect = (a: Interval, b: Interval): Interval => ({ lower: compareLower(a.lower, b.lower) >= 0 ? a.lower : b.lower, upper: compareUpper(a.upper, b.upper) <= 0 ? a.upper : b.upper });

/**
 * The versions a range of a `package.json` admits: a version, a comparator such as `^1.2.3`,
 * several to be met at once (`>=1.2.0 <2.0.0`), or a hyphen range (`1.2.3 - 2.0.0`). Null for
 * what the factory does not read: a choice of ranges (`||`), a tag other than `latest`, a URL,
 * a path, a git repo, an alias.
 */
export function rangeInterval(range: string): Interval | null {
  const text = range.trim();
  if (text === '' || text === 'latest') {
    return ANY;
  }
  if (text.includes('||')) {
    return null;
  }
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(text);
  if (hyphen) {
    const lower = partialOf(hyphen[1]!);
    const upper = partialOf(hyphen[2]!);
    if (!lower || !upper) {
      return null;
    }
    const last = upper.numbers.length - 1;
    return {
      lower: lower.numbers.length === 0 ? null : from(versionOf(lower.numbers, lower.pre)),
      upper: upper.numbers.length === 0 ? null : upper.numbers.length === 3 ? from(versionOf(upper.numbers, upper.pre)) : below(raised(upper.numbers, last)),
    };
  }
  let interval: Interval = ANY;
  for (const comparator of text.replace(/(<=|>=|<|>|=|\^|~>?)\s+/g, '$1').split(/\s+/)) {
    const admitted = comparatorInterval(comparator);
    if (!admitted) {
      return null;
    }
    interval = intersect(interval, admitted);
  }
  return interval;
}

/**
 * What a change of a range in a `package.json` amounts to. Raising its lowest version without
 * lowering its highest is an upgrade, and the reverse a downgrade. Anything else is a changed
 * range, which brings in more when it admits newer versions than the old one did; so does a
 * change of a range the factory does not read, since it cannot tell.
 */
export function rangeChange(before: string, after: string): { change: 'upgraded' | 'downgraded' | 'changed range'; adds: boolean } {
  const was = rangeInterval(before);
  const is = rangeInterval(after);
  if (was === null || is === null) {
    return { change: 'changed range', adds: true };
  }
  const lower = compareLower(is.lower, was.lower);
  const upper = compareUpper(is.upper, was.upper);
  if (lower > 0 && upper >= 0) {
    return { change: 'upgraded', adds: true };
  }
  if (lower < 0 && upper <= 0) {
    return { change: 'downgraded', adds: false };
  }
  return { change: 'changed range', adds: upper > 0 };
}

/** What a change of the version a lockfile resolved amounts to; a version the factory cannot order brings in more, since it cannot tell. */
export function versionChange(before: string, after: string): { change: 'upgraded' | 'downgraded' | 'changed'; adds: boolean } {
  const was = parseVersion(before);
  const is = parseVersion(after);
  const order = was && is ? compareVersions(is, was) : null;
  return order === null ? { change: 'changed', adds: true } : order > 0 ? { change: 'upgraded', adds: true } : order < 0 ? { change: 'downgraded', adds: false } : { change: 'changed', adds: false };
}

// Reading the files.

type Sections = Record<DependencySection, Map<string, string>>;
type Read<T> = { value: T } | { problem: string };

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function jsonObject(text: string): Read<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { problem: 'it is not JSON' };
  }
  return isObject(parsed) ? { value: parsed } : { problem: 'it is not a JSON object' };
}

/** The dependencies an object lists, section by section, as a `package.json` and a lockfile's own entries hold them. An entry that is not text is left out. */
function sectionsOf(listing: unknown): Sections {
  const object = isObject(listing) ? listing : {};
  return Object.fromEntries(
    DEPENDENCY_SECTIONS.map((section) => {
      const listed = object[section];
      return [section, new Map(isObject(listed) ? Object.entries(listed).filter((entry): entry is [string, string] => typeof entry[1] === 'string') : [])];
    }),
  ) as Sections;
}

const NO_SECTIONS = sectionsOf({});

/** A lockfile as the factory reads it: each package's version by its path, and what its root and each workspace list. */
interface Lock {
  packages: Map<string, string>;
  root: Sections;
  workspaces: Map<string, Sections>;
}

const MODULES = 'node_modules/';

/** Where a key of a lockfile's `packages` puts a package: its name, and the folder it is installed in, empty for the root's. Null for the root itself and a workspace. */
function locate(key: string): { name: string; owner: string } | null {
  const at = key.lastIndexOf(MODULES);
  if (at < 0 || (at > 0 && key[at - 1] !== '/')) {
    return null;
  }
  return { name: key.slice(at + MODULES.length), owner: key.slice(0, Math.max(0, at - 1)) };
}

function readLock(text: string): Read<Lock> {
  const read = jsonObject(text);
  if ('problem' in read) {
    return read;
  }
  const version = read.value.lockfileVersion;
  if (version !== 2 && version !== 3) {
    return { problem: typeof version === 'number' ? `it is lockfile version ${version}, which the factory does not read` : 'it gives no lockfile version' };
  }
  const listed = read.value.packages;
  if (!isObject(listed)) {
    return { problem: 'it has no `packages` map' };
  }
  const lock: Lock = { packages: new Map(), root: NO_SECTIONS, workspaces: new Map() };
  for (const [key, entry] of Object.entries(listed)) {
    if (key === '') {
      lock.root = sectionsOf(entry);
    } else if (locate(key) === null) {
      lock.workspaces.set(key, sectionsOf(entry));
    } else if (!(isObject(entry) && entry.link === true)) {
      // A link is a workspace of the repo's own, not a package from elsewhere.
      lock.packages.set(key, isObject(entry) && typeof entry.version === 'string' ? entry.version : 'unknown');
    }
  }
  return { value: lock };
}

function readManifest(text: string): Read<Sections> {
  const read = jsonObject(text);
  return 'problem' in read ? read : { value: sectionsOf(read.value) };
}

/** Reads both sides of a file: null for a side that is not there, or the first problem met. */
function readBoth<T>(file: ReadDependencyFile, parse: (text: string) => Read<T>): Read<{ before: T | null; after: T | null }> {
  const sides: (T | null)[] = [];
  for (const text of [file.before, file.after]) {
    const read = text === null ? { value: null } : parse(text);
    if ('problem' in read) {
      return read;
    }
    sides.push(read.value);
  }
  return { value: { before: sides[0] ?? null, after: sides[1] ?? null } };
}

const sortedUnion = (a: Iterable<string>, b: Iterable<string>) => [...new Set([...a, ...b])].sort(byText);

/** The packages a `package.json` adds, removes or changes the range of, section by section. One moved to another section is removed from one and added to the other. */
function manifestChanges(was: Sections, is: Sections): PackageChange[] {
  return DEPENDENCY_SECTIONS.flatMap((section) =>
    sortedUnion(was[section].keys(), is[section].keys()).flatMap((name): PackageChange[] => {
      const before = was[section].get(name) ?? null;
      const after = is[section].get(name) ?? null;
      if (before === after) {
        return [];
      }
      if (before === null) {
        // Moved from another section, it brings in more only where its range does.
        const elsewhere = DEPENDENCY_SECTIONS.map((other) => was[other].get(name)).find((range) => range !== undefined);
        return [{ name, section, before, after, change: 'added', adds: elsewhere === undefined || (elsewhere !== after && rangeChange(elsewhere, after!).adds) }];
      }
      if (after === null) {
        return [{ name, section, before, after, change: 'removed', adds: false }];
      }
      return [{ name, section, before, after, ...rangeChange(before, after) }];
    }),
  );
}

/** The section that lists a package where a lockfile installs it: the root's or a workspace's, from either side of the change, or "transitive". */
function sectionFor(name: string, owner: string, locks: readonly (Lock | null)[]): DependencySection | 'transitive' {
  const listedIn = (sections: Sections | undefined) => (sections ? DEPENDENCY_SECTIONS.find((section) => sections[section].has(name)) : undefined);
  for (const lock of locks) {
    // A package in the root's folder serves the root and every workspace that has no copy of its own.
    const found = lock && (owner === '' ? [lock.root, ...lock.workspaces.values()].map(listedIn).find((section) => section !== undefined) : listedIn(lock.workspaces.get(owner)));
    if (found) {
      return found;
    }
  }
  return 'transitive';
}

/** Where a copy is installed, in words: `a > b` below packages, `apps/web` for a workspace. */
const underOf = (owner: string) =>
  `/${owner}`
    .split(`/${MODULES}`)
    .map((part) => part.replace(/^\//, ''))
    .filter((part) => part !== '')
    .join(' > ');

/** The packages a lockfile adds, removes or resolves to another version, direct ones apart from transitive ones, each by name. */
function lockChanges(was: Lock | null, is: Lock | null): Changes {
  const changes = sortedUnion(was?.packages.keys() ?? [], is?.packages.keys() ?? []).flatMap((key): PackageChange[] => {
    const before = was?.packages.get(key) ?? null;
    const after = is?.packages.get(key) ?? null;
    if (before === after) {
      return [];
    }
    const { name, owner } = locate(key)!;
    const where = { name, ...(owner !== '' ? { under: underOf(owner) } : {}), section: sectionFor(name, owner, after !== null ? [is, was] : [was, is]), before, after };
    if (before === null) {
      return [{ ...where, change: 'added', adds: true }];
    }
    if (after === null) {
      return [{ ...where, change: 'removed', adds: false }];
    }
    return [{ ...where, ...versionChange(before, after) }];
  });
  const ordered = changes.sort((a, b) => byText(a.name, b.name) || byText(a.under ?? '', b.under ?? ''));
  return { direct: ordered.filter((change) => change.section !== 'transitive'), transitive: ordered.filter((change) => change.section === 'transitive') };
}

type Changes = Pick<FileDependencies, 'direct' | 'transitive'>;

function manifestFile(file: ReadDependencyFile): Read<Changes> {
  const read = readBoth(file, readManifest);
  return 'problem' in read ? read : { value: { direct: manifestChanges(read.value.before ?? NO_SECTIONS, read.value.after ?? NO_SECTIONS), transitive: [] } };
}

function lockFile(file: ReadDependencyFile): Read<Changes> {
  const read = readBoth(file, readLock);
  return 'problem' in read ? read : { value: lockChanges(read.value.before, read.value.after) };
}

const statusOf = (file: DependencyFile): ChangeStatus => (file.was === null ? 'added' : file.is === null ? 'deleted' : 'modified');

/**
 * What the change does to the repo's dependencies, from the `package.json` and `package-lock.json`
 * files it touches, read on both sides, and the other dependency files it touches. A file that
 * cannot be read, a lockfile of version 1 among them, is named with why, as changed without
 * detail; one whose packages did not change, such as a `package.json` whose `scripts` alone
 * changed, is left out.
 */
export function dependencyReport(files: readonly ReadDependencyFile[], others: readonly FileChange[]): DependencyReport {
  const report: DependencyReport = { files: [], unread: [] };
  for (const file of files) {
    const read = file.kind === 'manifest' ? manifestFile(file) : lockFile(file);
    if ('problem' in read) {
      report.unread.push({ path: file.path, status: statusOf(file), problem: read.problem });
    } else if (read.value.direct.length + read.value.transitive.length > 0) {
      report.files.push({ path: file.path, kind: file.kind, ...read.value });
    }
  }
  report.unread.push(...others.map((change) => ({ path: change.path, status: change.status, ...(change.from !== undefined ? { from: change.from } : {}) })));
  return report;
}

// Refusing new dependencies.

/** What in a change brings in a dependency the repo did not have: the packages, each with its file, and the files whose packages could not be read. */
export interface AddedDependencies {
  packages: (PackageChange & { file: string })[];
  files: UnreadDependencyFile[];
}

/**
 * What stops a change where the job's settings refuse new dependencies (`refuseNewDependencies`):
 * each package it adds or upgrades, directly or not, and each dependency file it adds or changes
 * that the factory could not read, since it cannot tell what that adds. Null when nothing does,
 * when the settings do not refuse, or when the work item is tagged `factory:allow-dependencies`.
 * A package removed or downgraded never stops a change.
 */
export function refusedDependencies(report: DependencyReport, rule: { refuse: boolean; tags: readonly string[] }): AddedDependencies | null {
  if (!rule.refuse || hasTag(rule.tags, ALLOW_DEPENDENCIES_TAG)) {
    return null;
  }
  const added: AddedDependencies = {
    packages: report.files.flatMap((file) => [...file.direct, ...file.transitive].filter((change) => change.adds).map((change) => ({ ...change, file: file.path }))),
    files: report.unread.filter((file) => file.status !== 'deleted'),
  };
  return added.packages.length + added.files.length > 0 ? added : null;
}

// What is said of them.

/** A package in Markdown: its name, and where a lockfile installs a copy below another. */
const packageText = (change: PackageChange) => `${codeSpan(change.name)}${change.under !== undefined ? ` under ${codeSpan(change.under)}` : ''}`;

/** The versions of a package in a sentence: the one it has for an added one, the one it had for a removed one, both for the rest. */
const versionsText = (change: PackageChange) =>
  change.before === null ? `${codeSpan(change.after!)} (${change.change})` : change.after === null ? `${codeSpan(change.before)} (${change.change})` : `${codeSpan(change.before)} to ${codeSpan(change.after)} (${change.change})`;

/** A cell of a Markdown table, whose `|` would end it. */
const cell = (text: string) => text.replace(/\|/g, '\\|');

const TABLE_HEAD = ['| Package | Section | Old | New | Change |', '| --- | --- | --- | --- | --- |'];
const tableRow = (change: PackageChange) =>
  `| ${[packageText(change), change.section, change.before === null ? 'none' : codeSpan(change.before), change.after === null ? 'none' : codeSpan(change.after), change.change].map(cell).join(' | ')} |`;

const packagesWord = (count: number) => (count === 1 ? '1 transitive package' : `${count} transitive packages`);

/** The transitive packages of a lockfile, the first `MAX_TRANSITIVE_LISTED` of them listed and the rest counted. */
const listed = <T extends PackageChange>(transitive: readonly T[]) => ({ shown: transitive.slice(0, MAX_TRANSITIVE_LISTED), rest: Math.max(0, transitive.length - MAX_TRANSITIVE_LISTED) });

function fileSection(file: FileDependencies): string[] {
  const { shown, rest } = listed(file.transitive);
  return [
    '',
    `${codeSpan(file.path)}:`,
    ...(file.direct.length > 0 ? ['', ...TABLE_HEAD, ...file.direct.map(tableRow)] : []),
    ...(shown.length > 0 ? ['', `${packagesWord(file.transitive.length)}: ${shown.map((change) => `${packageText(change)} ${versionsText(change)}`).join('; ')}${rest > 0 ? `; and ${rest} more, not listed` : ''}.`] : []),
  ];
}

const unreadItem = (file: UnreadDependencyFile) => `- ${fileItem(file)}${file.problem !== undefined ? `: could not be read, as ${file.problem}` : ''}`;

/**
 * What the pull request's description and the work item's comment say of the change's
 * dependencies, near the top: each package added, removed or changed in each file, with its
 * section, or "transitive" for a lockfile's package no `package.json` lists, and its old and
 * new version; the transitive ones in a short list after the direct ones, and only the first
 * `MAX_TRANSITIVE_LISTED` of a file; then the dependency files it did not read. Empty when the
 * change does nothing to them.
 */
export function dependencyNote(report: DependencyReport): string {
  if (!hasDependencyChanges(report)) {
    return '';
  }
  const paths = [...report.files.map((file) => file.path), ...report.unread.map((file) => file.path)];
  const adds = report.files.some((file) => [...file.direct, ...file.transitive].some((change) => change.adds)) || report.unread.some((file) => file.status !== 'deleted');
  return [
    `**This change touches the repo's dependencies**, in ${paths.length === 1 ? codeSpan(paths[0]!) : `${paths.length} files`}. ${
      adds ? 'Check each package it adds or upgrades before approving: that the work item asks for it, that no dependency the repo already has would do, and where it comes from.' : 'It adds and upgrades nothing.'
    }`,
    ...report.files.flatMap(fileSection),
    ...(report.unread.length > 0 ? ['', `Not read by the factory, so read the diff of ${report.unread.length === 1 ? 'it' : 'each'}:`, '', ...report.unread.map(unreadItem)] : []),
  ].join('\n');
}

/** A package on one line of plain text, for the review's block. */
const plainPackage = (path: string, change: PackageChange) => {
  const versions = change.before === null ? oneLine(change.after!) : change.after === null ? oneLine(change.before) : `${oneLine(change.before)} to ${oneLine(change.after)}`;
  return `- ${oneLine(path)}: ${oneLine(change.name)}${change.under !== undefined ? ` under ${oneLine(change.under)}` : ''} (${change.section}), ${change.change}, ${versions}`;
};

/**
 * What a review's task says of the dependencies the pull request's change touches: that it does,
 * and to check each package it adds or upgrades, with the packages in their own block, since
 * their names and versions come from the change. Empty when it touches none.
 */
export function dependencyTask(report: DependencyReport): string {
  if (!hasDependencyChanges(report)) {
    return '';
  }
  const lines = [
    ...report.files.flatMap((file) => {
      const { shown, rest } = listed(file.transitive);
      return [...file.direct, ...shown].map((change) => plainPackage(file.path, change)).concat(rest > 0 ? [`- ${oneLine(file.path)}: ${rest} more transitive packages, not listed`] : []);
    }),
    ...report.unread.map(
      (file) =>
        `- ${oneLine(file.path)}${file.from !== undefined ? ` (from ${oneLine(file.from)})` : ''}: ${STATUS_WORDS[file.status]}, not read by the factory${file.problem !== undefined ? `, as ${file.problem}` : ''}: read its diff`,
    ),
  ];
  return [
    '',
    "This change touches the repo's dependencies, listed below by file: each package added, removed or changed, its section or \"transitive\", how it changed, and its versions. For each package it adds or upgrades, check whether the work item asks for it, whether a dependency the repo already has would do, and anything about where it comes from that a reviewer should look at.",
    '',
    untrustedBlock('dependency_changes', lines.join('\n')),
  ].join('\n');
}

/** Why the job failed when the settings refuse new dependencies and its change brings some in: each package and file, how to let it through, then the agent's report. Nothing was committed. */
export function newDependenciesError(added: AddedDependencies, answer: string): string {
  const direct = added.packages.filter((change) => change.section !== 'transitive');
  const transitive = added.packages.filter((change) => change.section === 'transitive');
  const { shown, rest } = listed(transitive);
  const item = (change: PackageChange & { file: string }) => `- ${packageText(change)} ${versionsText(change)}, ${change.section}, in ${codeSpan(change.file)}`;
  return [
    'The change adds or upgrades dependencies, and the factory is set to refuse new dependencies for this repo, so nothing was committed or pushed:',
    '',
    ...direct.map(item),
    ...shown.map(item),
    ...(rest > 0 ? [`- and ${rest} more transitive ${rest === 1 ? 'package' : 'packages'}`] : []),
    ...added.files.map((file) => `- ${fileItem(file)}: ${file.problem !== undefined ? `could not be read, as ${file.problem}` : 'a dependency file the factory does not read'}, so it cannot tell what it adds`),
    '',
    `To let it through, add the tag \`${ALLOW_DEPENDENCIES_TAG}\` to the work item and run the stage again. Or an administrator can switch "A change that adds or upgrades a dependency" off for this repo, its project or the whole factory, under What a change may touch.`,
    '',
    "The agent's report:",
    '',
    answer,
  ].join('\n');
}
