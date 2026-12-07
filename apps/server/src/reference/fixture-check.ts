// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { FIXTURE_MARKER } from './cases.js';

/**
 * Whether the repo named for the suite can be used: an empty repo, which the suite seeds with
 * the fixture, or one whose default branch holds this factory's fixture exactly. Anything else
 * is refused with why, and nothing is changed: the suite never force-pushes, and never
 * changes a repo that is not the fixture.
 *
 * A repo seeded by an older factory with an older fixture is refused too, with the advice to
 * give the suite a fresh empty repo. Bringing the old fixture up to date with a commit would
 * change a repo's default branch outside a pull request, and the results of the runs before
 * and after it could no longer be compared: a fresh repo keeps every run's starting point
 * the fixture of the factory that ran it.
 */

/** Files by their path in the repo, with `/` between folders, and their text. */
export type FileTree = ReadonlyMap<string, string>;

export type RepoVerdict = { use: 'seed' } | { use: 'as-it-is'; branch: string } | { use: 'refused'; why: string };

/** The repo as the suite found it: empty, or the files of its default branch. */
export type FoundRepo = { empty: true } | { empty: false; branch: string; files: FileTree };

/** The version in a marker file's text, or null when it is not one. */
export function markerVersion(text: string): string | null {
  return /^sigil-factory-reference-fixture (\S+)\s*$/.exec(text.replace(/\r\n/g, '\n'))?.[1] ?? null;
}

const normalised = (text: string) => text.replace(/\r\n/g, '\n');
const listed = (paths: string[]) => (paths.length > 5 ? `${paths.slice(0, 5).join(', ')} and ${paths.length - 5} more` : paths.join(', '));

export function repoVerdict(repo: string, fixture: FileTree, fixtureVersion: string, found: FoundRepo): RepoVerdict {
  if (found.empty) {
    return { use: 'seed' };
  }
  const fresh = 'Give the suite a fresh, empty repo of its own, and it pushes the fixture there itself.';
  const marker = found.files.get(FIXTURE_MARKER);
  if (marker === undefined) {
    return { use: 'refused', why: `The repo "${repo}" is not empty, and its default branch ${found.branch} has no ${FIXTURE_MARKER} file, so it is not a repo the suite seeded. Nothing was changed. ${fresh}` };
  }
  const version = markerVersion(marker);
  if (version !== fixtureVersion) {
    return {
      use: 'refused',
      why: `The repo "${repo}" holds ${version === null ? 'a fixture whose version cannot be read' : `version ${version} of the fixture`}, and this factory's fixture is version ${fixtureVersion}. Nothing was changed. ${fresh}`,
    };
  }
  const missing = [...fixture.keys()].filter((file) => !found.files.has(file)).sort();
  const extra = [...found.files.keys()].filter((file) => !fixture.has(file)).sort();
  const changed = [...fixture.keys()].filter((file) => found.files.has(file) && normalised(found.files.get(file)!) !== normalised(fixture.get(file)!)).sort();
  if (missing.length + extra.length + changed.length > 0) {
    const parts = [missing.length > 0 ? `is missing ${listed(missing)}` : null, extra.length > 0 ? `has ${listed(extra)} as well` : null, changed.length > 0 ? `has changed ${listed(changed)}` : null].filter(
      (part) => part !== null,
    );
    return {
      use: 'refused',
      why: `The default branch ${found.branch} of "${repo}" is not the fixture as it was seeded: it ${parts.join('; ')}. The suite runs only on the fixture, and never changes it. ${fresh}`,
    };
  }
  return { use: 'as-it-is', branch: found.branch };
}
